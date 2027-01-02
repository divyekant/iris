//! The sync of the Iris mirror (specification 1, sections 4.2 to 4.7): the
//! first sync, the incremental sync and the full resync of one Gmail mailbox.
//!
//! [`sync`] is the entry point. It continues an unfinished first sync or
//! full resync from its saved step, then runs one incremental sync. If the
//! saved history ID is too old, it starts a full resync.
//!
//! Each step saves its state in the `account` row. If a sync stops (crash,
//! network loss, restart), call [`sync`] again: it continues from the saved
//! step. The sync writes `account.history_id` and `mirror_ready_at` only
//! after the last change of its incremental sync.
//!
//! A message that gives an error that is not retried (for example a bad
//! answer) does not stop the sync. The sync records the message as failed in
//! `sync_log`, keeps it as "known, not fetched", and continues. A later
//! sync tries such a message again ([`fetch_missing`]), and so does verify.

use std::collections::BTreeSet;
use std::fmt;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use iris_provider::{Change, Provider, MAX_GETS};
use iris_store::{NewMessage, Store};
use rusqlite::{params, OptionalExtension, Transaction};

mod verify;
pub use verify::{verify, verify_held, Difference, Report, LISTED};

/// `account.sync_kind` of a first sync.
pub const KIND_FIRST: &str = "first";
/// `account.sync_kind` of a full resync (specification 1, section 4.4).
pub const KIND_RESYNC: &str = "resync";
/// `account.sync_step` of a first sync: list the labels and the messages
/// (steps 1 to 3).
pub const STEP_LIST: i64 = 1;
/// `account.sync_step` of a first sync: fetch each message that is not
/// fetched (step 4).
pub const STEP_FETCH: i64 = 2;
/// `account.sync_step` of a first sync: each message is fetched, gone or
/// failed. The incremental sync from `account.sync_start` (step 5) is next.
pub const STEP_INCREMENTAL: i64 = 3;
/// `account.sync_step` of a full resync: list the messages (steps 2 and 3).
pub const RESYNC_LIST: i64 = 1;
/// `account.sync_step` of a full resync: bring back the listed messages
/// that are gone, and fetch the new messages (steps 4 and 6).
pub const RESYNC_FETCH: i64 = 2;
/// `account.sync_step` of a full resync: check each message of the mirror
/// that the list does not have (step 5).
pub const RESYNC_GONE: i64 = 3;
/// `account.sync_step` of a full resync: get and correct the label sets
/// (step 7).
pub const RESYNC_LABELS: i64 = 4;
/// `account.sync_step` of a full resync: the incremental sync from
/// `account.sync_start` (step 8) is next.
pub const RESYNC_INCREMENTAL: i64 = 5;

/// The messages that the fetch step reads from the store at one time. The
/// fetches of one chunk are written in one transaction.
const CHUNK: usize = 64;

#[derive(Debug)]
pub enum Error {
    Provider(iris_provider::Error),
    Store(iris_store::Error),
    /// The account row does not exist.
    NoAccount,
    /// The token gives a mailbox with another address than the account.
    WrongMailbox,
    /// Another sync of the account runs, or a full resync is not complete.
    /// Only one sync of an account runs at one time (specification 1,
    /// section 4.2).
    OtherSync,
    /// The saved sync state is not valid.
    BadState(&'static str),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Provider(e) => write!(f, "mail provider: {e}"),
            Error::Store(e) => write!(f, "store: {e}"),
            Error::NoAccount => write!(f, "the account does not exist"),
            Error::WrongMailbox => write!(f, "the access token is for another mailbox"),
            Error::OtherSync => write!(f, "another sync of the account runs"),
            Error::BadState(why) => write!(f, "sync state: {why}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<iris_provider::Error> for Error {
    fn from(e: iris_provider::Error) -> Self {
        Error::Provider(e)
    }
}

impl From<iris_store::Error> for Error {
    fn from(e: iris_store::Error) -> Self {
        Error::Store(e)
    }
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Error::Store(e.into())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// The result of a first sync.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Done {
    /// `H0`: the history ID before the list. The incremental sync starts here.
    pub history_start: String,
    /// The messages that this call fetched.
    pub fetched: u64,
    /// The messages that Gmail deleted after the list (HTTP 404), in this call.
    pub gone: u64,
    /// The messages that gave an error that is not retried, in this call.
    /// The first failure of each one is in `sync_log` with the kind `fetch`.
    pub failed: u64,
}

/// The result of [`sync`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Synced {
    /// The history ID of the mirror after the sync.
    pub history_id: String,
    /// The messages that this call fetched.
    pub fetched: u64,
    /// The messages that this call marked as gone.
    pub gone: u64,
    /// The messages that gave an error that is not retried, in this call.
    pub failed: u64,
    /// True if this call ran a full resync, or a part of one.
    pub resync: bool,
}

struct State {
    address: String,
    history_id: Option<String>,
    kind: Option<String>,
    start: Option<String>,
    step: Option<i64>,
}

/// The sync lock of one account: while a value lives, no other sync of the
/// account runs, in this process or in another (specification 1, section
/// 4.2). Each sync of the account takes it first. The operating system
/// frees the lock when the process ends.
pub struct SyncLock(#[allow(dead_code)] iris_store::FileLock);

/// Take the sync lock of `account`, or give [`Error::OtherSync`] if another
/// sync holds it.
pub fn lock(store: &Store, account: i64) -> Result<SyncLock> {
    match iris_store::FileLock::try_take(&lock_path(store, account))
        .map_err(iris_store::Error::Io)?
    {
        Some(l) => Ok(SyncLock(l)),
        None => Err(Error::OtherSync),
    }
}

fn lock_path(store: &Store, account: i64) -> std::path::PathBuf {
    store.sync_lock_path(account)
}

/// Sync `account` with Gmail: continue an unfinished first sync or full
/// resync, then run one incremental sync (specification 1, section 4.3).
/// A new account gets its first sync. `token` is the access token. On
/// [`iris_provider::Error::Unauthorized`], get a new token and call again: the
/// sync continues where it stopped.
///
/// If Gmail does not have the history of the saved history ID any more,
/// the call starts a full resync (section 4.4) and runs it to the end.
/// Each call adds one row to `sync_log` when it starts, with no result
/// while it runs, and writes the result at its end.
pub fn sync(store: &Store, mail: &dyn Provider, account: i64, token: &str) -> Result<Synced> {
    let _lock = lock(store, account)?;
    sync_locked(store, mail, account, token, true)
}

/// [`sync`] for a caller that holds the sync lock. `missing` is false for
/// verify, which fetches a missing message by itself and reports it.
fn sync_locked(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    missing: bool,
) -> Result<Synced> {
    let s = state(store, account)?;
    let kind = match (s.kind.as_deref(), &s.history_id) {
        (Some(KIND_RESYNC), _) => KIND_RESYNC,
        (None, Some(_)) => "incremental",
        _ => KIND_FIRST,
    };
    // The row of a running sync is the newest row, so a reader of the log
    // does not take the error row of an earlier call (for example a 401 of
    // a token that ran out) as the state of this call.
    let (row, live) = log_start(store, account, kind, now_ms())?;
    let mut log = Running { row, kind };
    let result = run(store, mail, account, token, missing, &mut log);
    let text = match &result {
        Ok(s) => format!(
            "ok: history {}, fetched {}, gone {}, failed {}",
            s.history_id, s.fetched, s.gone, s.failed
        ),
        Err(e) => format!("error: {e}"),
    };
    let logged = log_end(store, log.row, log.kind, &text);
    // The run lock goes after the result: a reader that takes it then reads
    // the end of the row.
    drop(live);
    if logged.is_ok() {
        let _ = std::fs::remove_file(store.sync_run_path(log.row));
    }
    let synced = result?;
    logged?;
    Ok(synced)
}

fn run(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    missing: bool,
    log: &mut Running,
) -> Result<Synced> {
    // On each call: history of another mailbox would change the mirror of this one.
    let profile = mail.profile(token)?;
    let mut done = Done::default();
    let mut resync = false;
    // True after a resync of this call began from a new H1.
    let mut fresh = false;
    loop {
        let s = state(store, account)?;
        if !profile.email_address.eq_ignore_ascii_case(&s.address) {
            return Err(Error::WrongMailbox);
        }
        let from = match (s.kind.as_deref(), s.history_id.as_deref()) {
            (None, Some(h)) => h.to_string(),
            (None, None) | (Some(KIND_FIRST), _) => {
                log.set(store, KIND_FIRST)?;
                first_steps(store, mail, account, token, &s, &mut done)?
            }
            (Some(KIND_RESYNC), _) => {
                log.set(store, KIND_RESYNC)?;
                resync = true;
                fresh |= s.start.is_none();
                resync_steps(store, mail, account, token, &s, &mut done)?
            }
            (Some(_), _) => return Err(Error::BadState("unknown sync kind")),
        };
        match incremental(store, mail, account, token, &from, &mut done) {
            Err(Error::Provider(iris_provider::Error::HistoryExpired)) => {
                // Section 4.4: the next turn of the loop, or the next call,
                // starts a full resync from a new H1. A saved H1 can be too
                // old after a long stop, so it does not stay.
                store.write(|tx| {
                    tx.execute(
                        "UPDATE account SET sync_kind = ?2, sync_start = NULL, sync_step = NULL
                         WHERE id = ?1",
                        params![account, KIND_RESYNC],
                    )?;
                    Ok(())
                })?;
                // A new H1 of this call is too old too: stop, do not loop.
                if fresh {
                    return Err(iris_provider::Error::HistoryExpired.into());
                }
            }
            r => {
                let history_id = r?;
                if missing {
                    fetch_missing(store, mail, account, token, &mut done)?;
                }
                return Ok(Synced {
                    history_id,
                    fetched: done.fetched,
                    gone: done.gone,
                    failed: done.failed,
                    resync,
                });
            }
        }
    }
}

/// Run or continue only the first sync of `account` (specification 1,
/// section 4.2, steps 1 to 4). It ends at [`STEP_INCREMENTAL`], with `H0` in
/// `account.sync_start`. [`sync`] does the rest. `token` is the access
/// token.
///
/// An account at [`STEP_INCREMENTAL`] or with a complete sync gives `Done`
/// with zero counts and calls Gmail for nothing.
pub fn first_sync(store: &Store, mail: &dyn Provider, account: i64, token: &str) -> Result<Done> {
    let _lock = lock(store, account)?;
    let s = state(store, account)?;
    match (s.kind.as_deref(), s.start.as_deref(), s.step) {
        (Some(KIND_FIRST), Some(h0), Some(STEP_INCREMENTAL)) => {
            return Ok(Done {
                history_start: h0.to_string(),
                ..Done::default()
            })
        }
        (Some(KIND_FIRST), Some(_), Some(_)) => {}
        (Some(_), _, _) => return Err(Error::OtherSync),
        (None, _, _) if s.history_id.is_some() => {
            return Ok(Done {
                history_start: s.history_id.clone().unwrap_or_default(),
                ..Done::default()
            })
        }
        (None, _, _) => {}
    }
    let mut done = Done::default();
    done.history_start = first_steps(store, mail, account, token, &s, &mut done)?;
    Ok(done)
}

/// Steps 1 to 4 of the first sync, from the saved step. Gives `H0`.
fn first_steps(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    s: &State,
    done: &mut Done,
) -> Result<String> {
    // On each call, also a resume: a token of another mailbox gives 404 for
    // each fetch, and the sync would mark the messages of the account gone.
    let profile = mail.profile(token)?;
    if !profile.email_address.eq_ignore_ascii_case(&s.address) {
        return Err(Error::WrongMailbox);
    }
    let start = match s.start.as_deref() {
        Some(h0) => h0.to_string(),
        None => {
            // Step 1: H0 before the list, so that no change after it is lost.
            begin(store, account, KIND_FIRST, &profile.cursor, STEP_LIST)?;
            profile.cursor
        }
    };
    let mut step = s.step.unwrap_or(STEP_LIST);

    // Step 2 on each call: a label made after the last call must be known
    // before a message that has it is saved.
    save_labels(store, mail, account, token, &[], false)?;

    if step == STEP_LIST {
        list(store, mail, account, token)?;
        set_step(store, account, STEP_FETCH)?;
        step = STEP_FETCH;
    }
    if step == STEP_FETCH {
        fetch(store, mail, account, token, done)?;
        set_step(store, account, STEP_INCREMENTAL)?;
    }
    Ok(start)
}

/// Steps 1 to 7 of the full resync (specification 1, section 4.4), from the
/// saved step. Gives `H1`.
fn resync_steps(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    s: &State,
    done: &mut Done,
) -> Result<String> {
    let (start, mut step) = match s.start.as_deref() {
        Some(h1) => (h1.to_string(), s.step.unwrap_or(RESYNC_LIST)),
        None => {
            // Step 1: H1 before the list, as H0 of the first sync.
            let h1 = mail.profile(token)?.cursor;
            begin(store, account, KIND_RESYNC, &h1, RESYNC_LIST)?;
            (h1, RESYNC_LIST)
        }
    };
    // Step 2 on each call, as in the first sync.
    save_labels(store, mail, account, token, &[], true)?;

    if step == RESYNC_LIST {
        // Step 3. A list that stopped starts again, so its marks go first.
        store.write(|tx| {
            tx.execute("DELETE FROM sync_seen WHERE account_id = ?1", [account])?;
            Ok(())
        })?;
        list_pages(store, mail, account, token, None, Mark::KnownAndSeen)?;
        set_step(store, account, RESYNC_FETCH)?;
        step = RESYNC_FETCH;
    }
    if step == RESYNC_FETCH {
        come_back(store, account)?;
        // Step 4. A 404 marks the new row gone: the row stays as a tombstone.
        fetch(store, mail, account, token, done)?;
        set_step(store, account, RESYNC_GONE)?;
        step = RESYNC_GONE;
    }
    if step == RESYNC_GONE {
        check_unlisted(store, mail, account, token, done)?;
        set_step(store, account, RESYNC_LABELS)?;
        step = RESYNC_LABELS;
    }
    if step == RESYNC_LABELS {
        let labels: Vec<String> = store.read(|c| {
            let mut st =
                c.prepare("SELECT provider_id FROM label WHERE account_id = ?1 ORDER BY id")?;
            let rows = st.query_map([account], |r| r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })?;
        label_sets(store, mail, account, token, &labels)?;
        store.write(|tx| {
            // Step 7: the label set of each listed message is the set of
            // the label lists that name it (section 4.10).
            let listed = "SELECT m.id FROM message m JOIN sync_seen s
                ON s.account_id = m.account_id AND s.message_id = m.provider_id
                WHERE m.account_id = ?1 AND m.gone_at IS NULL";
            // Only the rows that differ change, so the triggers on
            // message_label (SENT and DRAFT clear `understood_at`) see only
            // real changes.
            tx.execute(
                &format!(
                    "DELETE FROM message_label WHERE message_id IN ({listed})
                       AND NOT EXISTS (SELECT 1 FROM message m
                         JOIN sync_seen s ON s.account_id = m.account_id AND s.message_id = m.provider_id
                         JOIN json_each(s.labels) j
                         JOIN label l ON l.account_id = s.account_id AND l.provider_id = j.value
                         WHERE m.id = message_label.message_id AND l.id = message_label.label_id)"
                ),
                [account],
            )?;
            tx.execute(
                "INSERT OR IGNORE INTO message_label(message_id, label_id)
                 SELECT m.id, l.id FROM sync_seen s
                 JOIN message m ON m.account_id = s.account_id AND m.provider_id = s.message_id
                 JOIN json_each(s.labels) j
                 JOIN label l ON l.account_id = s.account_id AND l.provider_id = j.value
                 WHERE s.account_id = ?1 AND m.gone_at IS NULL",
                [account],
            )?;
            tx.execute(
                "UPDATE account SET sync_step = ?2 WHERE id = ?1",
                params![account, RESYNC_INCREMENTAL],
            )?;
            Ok(())
        })?;
    }
    Ok(start)
}

/// Step 6 of the full resync: each listed message that is gone comes back,
/// and understanding runs on it again. If its content file is not there, the
/// fetch step fetches it again.
fn come_back(store: &Store, account: i64) -> Result<()> {
    loop {
        let rows: Vec<(i64, Option<String>)> = store.read(|c| {
            let mut st = c.prepare_cached(
                "SELECT m.id, m.content_sha256 FROM message m JOIN sync_seen s
                   ON s.account_id = m.account_id AND s.message_id = m.provider_id
                 WHERE m.account_id = ?1 AND m.gone_at IS NOT NULL LIMIT ?2",
            )?;
            let rows = st.query_map(params![account, CHUNK as i64], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })?;
        if rows.is_empty() {
            return Ok(());
        }
        store.write(|tx| {
            for (id, sha) in &rows {
                // Section 4.5: the items of the message get their saved status again.
                tx.execute(
                    "UPDATE item SET status = status_before_gone, status_before_gone = NULL
                     WHERE status = 'gone' AND status_before_gone IS NOT NULL
                       AND id IN (SELECT item_id FROM item_source WHERE message_id = ?1)",
                    [id],
                )?;
                let kept = sha
                    .as_deref()
                    .and_then(|s| store.content_path(s))
                    .is_some_and(|p| p.is_file());
                if kept {
                    tx.execute(
                        "UPDATE message SET gone_at = NULL, understood_at = NULL WHERE id = ?1",
                        [id],
                    )?;
                } else {
                    tx.execute(
                        "UPDATE message SET gone_at = NULL, understood_at = NULL,
                           fetched_at = NULL, content_sha256 = NULL WHERE id = ?1",
                        [id],
                    )?;
                }
            }
            Ok(())
        })?;
    }
}

/// Step 5 of the full resync, and the end of a [`Provider::lists_all`] sync:
/// a message of the mirror that the list does not have is gone only if the
/// provider gives HTTP 404 for it. Else its labels come from the answer. If the
/// provider refuses the answer, the mirror cannot know the state of the message:
/// it is missing until a new fetch ([`fetch_missing`]) says it.
fn check_unlisted(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    done: &mut Done,
) -> Result<()> {
    let mut after = 0i64;
    let now = now_ms();
    loop {
        let rows: Vec<(i64, String)> = store.read(|c| {
            let mut st = c.prepare_cached(&format!(
                "SELECT m.id, m.provider_id FROM message m
                 WHERE m.account_id = ?3 AND m.gone_at IS NULL AND m.id > ?4 AND {NOT_TRIED}
                   AND NOT EXISTS (SELECT 1 FROM sync_seen s
                     WHERE s.account_id = m.account_id AND s.message_id = m.provider_id)
                 ORDER BY m.id LIMIT ?5",
            ))?;
            let rows = st.query_map(
                params![now, MISSING_EVERY_MS, account, after, CHUNK as i64],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })?;
        let Some(last) = rows.last() else {
            return Ok(());
        };
        after = last.0;
        for (id, provider_id) in rows {
            match mail.minimal(token, &provider_id) {
                Ok(m) => {
                    // No page named this message, so no page added a label
                    // that only this message has (issue #656).
                    let missing = unknown_labels(store, account, &m.label_ids)?;
                    if !missing.is_empty() {
                        save_labels(store, mail, account, token, &missing, false)?;
                    }
                    store.write(|tx| set_full(tx, account, id, &m.label_ids, &m.web_link))?
                }
                Err(iris_provider::Error::NotFound) => {
                    done.gone += mark_gone(store, account, &[provider_id])?;
                }
                Err(e) if of_one_message(mail, token, &e) => {
                    fetch_failed(store, account, &provider_id, &e.into())?;
                    done.failed += 1;
                }
                Err(e) => return Err(e.into()),
            }
        }
    }
}

/// Step 7 of the full resync, and step 4 of verify: mark in `sync_seen` the
/// labels of each listed message, from one list with all label sets
/// ([`Provider::labelled`]) or from one list for each label (section 4.10).
/// A list that stopped starts again from no labels.
fn label_sets(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    labels: &[String],
) -> Result<()> {
    store.write(|tx| {
        tx.execute(
            "UPDATE sync_seen SET labels = '[]' WHERE account_id = ?1",
            [account],
        )?;
        Ok(())
    })?;
    let Some(mut page) = mail.labelled(token, None)? else {
        for label in labels {
            list_pages(store, mail, account, token, Some(label), Mark::Label(label))?;
        }
        return Ok(());
    };
    loop {
        store.write(|tx| {
            // A message that moved during the list can be on two pages: the
            // later page has its later labels.
            let mut set = tx.prepare_cached(
                "UPDATE sync_seen SET labels = ?3 WHERE account_id = ?1 AND message_id = ?2",
            )?;
            for m in &page.messages {
                let labels = serde_json::Value::from(m.label_ids.clone()).to_string();
                set.execute(params![account, m.id, labels])?;
            }
            Ok(())
        })?;
        let Some(next) = page.next_page_token else {
            return Ok(());
        };
        page = mail.labelled(token, Some(&next))?.ok_or(Error::BadState(
            "the provider stopped its list of label sets",
        ))?;
    }
}

/// Save the step.
fn set_step(store: &Store, account: i64, step: i64) -> Result<()> {
    store.write(|tx| {
        tx.execute(
            "UPDATE account SET sync_step = ?2 WHERE id = ?1",
            params![account, step],
        )?;
        Ok(())
    })?;
    Ok(())
}

/// Begin a first sync or a full resync from the history ID `start`.
fn begin(store: &Store, account: i64, kind: &str, start: &str, step: i64) -> Result<()> {
    store.write(|tx| {
        tx.execute(
            "UPDATE account SET sync_kind = ?2, sync_start = ?3, sync_step = ?4 WHERE id = ?1",
            params![account, kind, start, step],
        )?;
        Ok(())
    })?;
    Ok(())
}

/// Each of `labels` that the store does not have.
fn unknown_labels(store: &Store, account: i64, labels: &[String]) -> Result<Vec<String>> {
    Ok(store.read(|c| {
        let mut st = c.prepare_cached(
            "SELECT EXISTS (SELECT 1 FROM label WHERE account_id = ?1 AND provider_id = ?2)",
        )?;
        let mut missing = Vec::new();
        for l in labels {
            if !st.query_row(params![account, l], |r| r.get::<_, bool>(0))? {
                missing.push(l.clone());
            }
        }
        Ok(missing)
    })?)
}

/// The label IDs that `changes` name, each one time.
fn labels_of<'c>(changes: impl IntoIterator<Item = &'c Change>) -> Vec<String> {
    let mut ids = BTreeSet::new();
    for change in changes {
        if let Change::Added(m) = change {
            ids.extend(m.label_ids.iter().cloned());
        }
    }
    ids.into_iter().collect()
}

/// The labels of the mailbox, with each label that only a message names
/// ([`Provider::labels_with`]): a message of the mirror that is not gone, or
/// the caller with `named` (a change that the mirror does not have yet, or the
/// label of an undo).
pub fn label_list(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    named: &[String],
) -> iris_provider::Result<Vec<iris_provider::Label>> {
    let store_error = |e: iris_store::Error| iris_provider::Error::Transport(e.to_string());
    let mut mirror: Vec<String> = store
        .read(|c| {
            let mut st = c.prepare_cached("SELECT provider_id FROM label WHERE account_id = ?1")?;
            let rows = st.query_map([account], |r| r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .map_err(store_error)?;
    mirror.extend(named.iter().cloned());
    let failed = std::cell::RefCell::new(None);
    let used = |id: &str| {
        named.iter().any(|n| n == id)
            || store
                .read(|c| {
                    Ok(c.query_row(
                        "SELECT EXISTS (SELECT 1 FROM label l JOIN message_label ml ON ml.label_id = l.id
                           JOIN message m ON m.id = ml.message_id AND m.gone_at IS NULL
                         WHERE l.account_id = ?1 AND l.provider_id = ?2)",
                        params![account, id],
                        |r| r.get(0),
                    )?)
                })
                .unwrap_or_else(|e| {
                    failed.borrow_mut().get_or_insert(e);
                    true
                })
    };
    let labels = mail.labels_with(token, &mirror, &used)?;
    match failed.into_inner() {
        Some(e) => Err(store_error(e)),
        None => Ok(labels),
    }
}

/// Save each label of [`label_list`] with its name. With `delete`, also
/// delete each label row, and its `message_label` rows, that the answer
/// does not have (specification 1, section 4.3).
fn save_labels(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    named: &[String],
    delete: bool,
) -> Result<()> {
    let labels = label_list(store, mail, account, token, named)?;
    store.write(|tx| {
        let mut put = tx.prepare_cached(
            "INSERT INTO label(account_id, provider_id, name, kind) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(account_id, provider_id) DO UPDATE SET name = excluded.name, kind = excluded.kind",
        )?;
        for l in &labels {
            let kind = if l.kind == "system" { "system" } else { "user" };
            put.execute(params![account, l.id, l.name, kind])?;
        }
        if delete {
            let have: Vec<(i64, String)> = {
                let mut st = tx.prepare_cached("SELECT id, provider_id FROM label WHERE account_id = ?1")?;
                let rows = st.query_map([account], |r| Ok((r.get(0)?, r.get(1)?)))?;
                rows.collect::<rusqlite::Result<_>>()?
            };
            for (id, provider_id) in have {
                if !labels.iter().any(|l| l.id == provider_id) {
                    // ON DELETE CASCADE removes its message_label rows.
                    tx.execute("DELETE FROM label WHERE id = ?1", [id])?;
                }
            }
        }
        Ok(())
    })?;
    Ok(())
}

/// The incremental sync from the history ID `from` (specification 1,
/// section 4.3). Its last transaction writes the history ID and
/// `mirror_ready_at`, and clears the `sync_` columns. Gives the new history
/// ID.
///
/// A sync that stops before its end leaves the old history ID. The next
/// call applies the same records again from the old history ID, and gets
/// the same mirror: each record sets a state, and a later record of a
/// message sets its later state.
///
/// The IDs of [`Change::Left`] wait in `sync_seen` for the last page, on
/// disk, so memory stays flat with any number of them (issue #761). If the
/// provider gives the full mailbox in place of the changes
/// ([`Provider::lists_all`]), the pages name each message in `sync_seen`, and
/// the sync then reads each other message of the mirror by ID: it was
/// deleted after the list of the first sync or of the full resync (issue
/// #654).
fn incremental(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    from: &str,
    done: &mut Done,
) -> Result<String> {
    let mut page_token: Option<String> = None;
    let all = mail.lists_all(from);
    if all {
        // An ID of an earlier list would hide a deleted message.
        store.write(|tx| {
            tx.execute("DELETE FROM sync_seen WHERE account_id = ?1", [account])?;
            Ok(())
        })?;
    }
    let mut left = false;
    loop {
        let page = mail.changes(token, from, page_token.as_deref())?;
        // After history.list: Gmail makes no history record for a new name
        // or a delete of a label. A label that a record of this page names
        // was made before this call.
        let named = labels_of(page.history.iter().flat_map(|h| &h.changes));
        save_labels(store, mail, account, token, &named, true)?;
        left |= mark_page(store, account, &page, all)?;
        for record in &page.history {
            for change in &record.changes {
                apply(store, mail, account, token, change, done)?;
            }
        }
        match page.next_page_token {
            Some(t) => page_token = Some(t),
            None => {
                if left {
                    read_left(store, mail, account, token, done)?;
                }
                if all {
                    check_unlisted(store, mail, account, token, done)?;
                }
                let now = now_ms();
                store.write(|tx| {
                    tx.execute(
                        "UPDATE account SET history_id = ?2,
                           mirror_ready_at = coalesce(mirror_ready_at, ?3),
                           sync_kind = NULL, sync_start = NULL, sync_step = NULL
                         WHERE id = ?1",
                        params![account, page.cursor, now],
                    )?;
                    tx.execute("DELETE FROM sync_seen WHERE account_id = ?1", [account])?;
                    Ok(())
                })?;
                return Ok(page.cursor);
            }
        }
    }
}

/// The prefix of a `sync_seen` row that holds the ID of a [`Change::Left`].
const LEFT_MARK: &str = "left:";

/// Save the IDs of [`Change::Left`] of `page` for [`read_left`]. With `all`,
/// also save each other ID of the page as listed. Gives true if the page has
/// a [`Change::Left`].
fn mark_page(
    store: &Store,
    account: i64,
    page: &iris_provider::HistoryPage,
    all: bool,
) -> Result<bool> {
    let mut left = false;
    let mut ids = Vec::new();
    for change in page.history.iter().flat_map(|h| &h.changes) {
        match change {
            Change::Left(id) => {
                left = true;
                ids.push(format!("{LEFT_MARK}{id}"));
            }
            Change::Added(m) if all => ids.push(m.id.clone()),
            _ => {}
        }
    }
    if !ids.is_empty() {
        store.write(|tx| {
            let mut put = tx.prepare_cached(
                "INSERT INTO sync_seen(account_id, message_id, labels) VALUES (?1, ?2, '[]')
                 ON CONFLICT(account_id, message_id) DO NOTHING",
            )?;
            for id in &ids {
                put.execute(params![account, id])?;
            }
            Ok(())
        })?;
    }
    Ok(left)
}

/// Read each message of a [`Change::Left`] by ID, after the last page, and
/// apply its state now. So a message that moved more than one time in the
/// sync ends in its last folder. A message that the provider refuses is
/// missing, and in its hour nobody asks for it: its new fetch ([`fetch_missing`])
/// gives its labels, or says that it is gone.
fn read_left(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    done: &mut Done,
) -> Result<()> {
    let mut after = LEFT_MARK.to_string();
    let now = now_ms();
    loop {
        let ids: Vec<String> = store.read(|c| {
            // `;` is the character after `:`, and the ID starts at character 6.
            let mut st = c.prepare_cached(&format!(
                "SELECT s.message_id FROM sync_seen s LEFT JOIN message m
                   ON m.account_id = s.account_id AND m.provider_id = substr(s.message_id, 6)
                 WHERE s.account_id = ?3 AND s.message_id > ?4 AND s.message_id < 'left;'
                   AND {NOT_TRIED}
                 ORDER BY s.message_id LIMIT ?5",
            ))?;
            let rows = st.query_map(
                params![now, MISSING_EVERY_MS, account, after, CHUNK as i64],
                |r| r.get(0),
            )?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })?;
        let Some(last) = ids.last() else {
            return Ok(());
        };
        after = last.clone();
        let mut changes = Vec::new();
        for id in ids.iter().map(|id| &id[LEFT_MARK.len()..]) {
            match mail.after_left(token, id) {
                Ok(change) => changes.push(change),
                Err(e) if of_one_message(mail, token, &e) => {
                    fetch_failed(store, account, id, &e.into())?;
                    done.failed += 1;
                }
                Err(e) => return Err(e.into()),
            }
        }
        // A message can be in a folder that is newer than the last page.
        save_labels(store, mail, account, token, &labels_of(&changes), true)?;
        for change in &changes {
            apply(store, mail, account, token, change, done)?;
        }
    }
}

#[derive(Clone, Copy)]
enum Op {
    Set,
    Add,
    Remove,
}

/// Apply one change of a history record.
fn apply(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    change: &Change,
    done: &mut Done,
) -> Result<()> {
    let (m, labels, op) = match change {
        Change::Deleted(m) => {
            // A message that the mirror does not have changes nothing.
            done.gone += mark_gone(store, account, std::slice::from_ref(&m.id))?;
            return Ok(());
        }
        Change::Added(m) => (m, &m.label_ids, Op::Set),
        Change::LabelsAdded(m, l) => (m, l, Op::Add),
        Change::LabelsRemoved(m, l) => (m, l, Op::Remove),
        // `read_left` reads it after the last page.
        Change::Left(_) => return Ok(()),
    };
    // The row of a message whose labels the mirror has: it is fetched, or it was
    // and verify could not repair its file. `wait` is true for a message that
    // the mirror does not have, with a try in the last hour.
    let (row, wait): (Option<i64>, bool) = store.read(|c| {
        Ok(c.query_row(
            &format!(
                "SELECT iif(m.fetched_at IS NULL AND (m.content_sha256 IS NULL OR {NOT_TRIED}),
                   NULL, m.id), NOT {NOT_TRIED}
                 FROM message m WHERE m.account_id = ?3 AND m.provider_id = ?4"
            ),
            params![now_ms(), MISSING_EVERY_MS, account, m.id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or_default())
    })?;
    let Some(row) = row else {
        if wait {
            // The next try gets the labels of its time.
            return Ok(());
        }
        // The mirror does not have the message: fetch it, with the labels of now.
        return match fetch_one(store, mail, token, &m.id, &m.thread_id)? {
            Fetched::Message(msg) => {
                save(store, mail, token, account, vec![*msg], done)?;
                Ok(())
            }
            // Gmail deleted the message after the record. A known row of
            // the first sync becomes gone.
            Fetched::Gone(id) => {
                done.gone += mark_gone(store, account, &[id])?;
                Ok(())
            }
            Fetched::Failed(id, e) => {
                store.write(|tx| insert_known(tx, account, &id, &m.thread_id))?;
                fetch_failed(store, account, &id, &e)?;
                done.failed += 1;
                Ok(())
            }
        };
    };
    Ok(store.write(|tx| match op {
        Op::Set => set_full(tx, account, row, labels, &m.web_link),
        _ => set_labels(tx, account, row, labels, op),
    })?)
}

/// Write a full read of the message row `message`: the label set and the address. With no
/// address in it, the mirror has none too: an old one can be wrong after a move.
fn set_full(
    tx: &Transaction,
    account: i64,
    message: i64,
    labels: &[String],
    web_link: &Option<String>,
) -> iris_store::Result<()> {
    tx.prepare_cached("UPDATE message SET web_link = ?2 WHERE id = ?1 AND web_link IS NOT ?2")?
        .execute(params![message, web_link])?;
    set_labels(tx, account, message, labels, Op::Set)
}

/// Change the label set of the message row `message`. A label that the
/// store does not have changes nothing (specification 1, section 4.3).
fn set_labels(
    tx: &Transaction,
    account: i64,
    message: i64,
    labels: &[String],
    op: Op,
) -> iris_store::Result<()> {
    // Only the rows that differ change, so the triggers on message_label
    // (SENT and DRAFT clear `understood_at`) see only real changes.
    if let Op::Set = op {
        let have: Vec<(i64, String)> = {
            let mut st = tx.prepare_cached(
                "SELECT l.id, l.provider_id FROM message_label ml JOIN label l ON l.id = ml.label_id
                 WHERE ml.message_id = ?1",
            )?;
            let rows = st.query_map([message], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        for (label, provider_id) in have {
            if !labels.contains(&provider_id) {
                tx.execute(
                    "DELETE FROM message_label WHERE message_id = ?1 AND label_id = ?2",
                    params![message, label],
                )?;
            }
        }
    }
    let sql = match op {
        Op::Set | Op::Add => {
            "INSERT OR IGNORE INTO message_label(message_id, label_id)
             SELECT ?1, id FROM label WHERE account_id = ?2 AND provider_id = ?3"
        }
        Op::Remove => {
            "DELETE FROM message_label WHERE message_id = ?1 AND label_id IN
               (SELECT id FROM label WHERE account_id = ?2 AND provider_id = ?3)"
        }
    };
    let mut st = tx.prepare_cached(sql)?;
    for l in labels {
        st.execute(params![message, account, l])?;
    }
    Ok(())
}

/// Mark the messages as gone (specification 1, section 4.5). Gives the
/// count of messages that were not gone. A message that is gone has no hour to
/// wait ([`NOT_TRIED`]): if the provider names it again, the sync fetches it.
fn mark_gone(store: &Store, account: i64, ids: &[String]) -> Result<u64> {
    if ids.is_empty() {
        return Ok(0);
    }
    let now = now_ms();
    Ok(store.write(|tx| {
        let mut st = tx.prepare_cached(
            "UPDATE message SET gone_at = ?3
             WHERE account_id = ?1 AND provider_id = ?2 AND gone_at IS NULL",
        )?;
        let mut tried = tx.prepare_cached(
            "DELETE FROM missing_try WHERE message_id =
               (SELECT id FROM message WHERE account_id = ?1 AND provider_id = ?2)",
        )?;
        // Section 4.5: an item whose sources are all gone gets the status
        // `gone`, and keeps its status before it.
        let mut items = tx.prepare_cached(
            "UPDATE item SET status_before_gone = status, status = 'gone'
             WHERE status <> 'gone'
               AND id IN (SELECT s.item_id FROM item_source s JOIN message m ON m.id = s.message_id
                          WHERE m.account_id = ?1 AND m.provider_id = ?2)
               AND NOT EXISTS (SELECT 1 FROM item_source s JOIN message m ON m.id = s.message_id
                               WHERE s.item_id = item.id AND m.gone_at IS NULL)",
        )?;
        let mut n = 0;
        for id in ids {
            let changed = st.execute(params![account, id, now])? as u64;
            if changed > 0 {
                tried.execute(params![account, id])?;
                items.execute(params![account, id])?;
            }
            n += changed;
        }
        Ok(n)
    })?)
}

fn insert_known(tx: &Transaction, account: i64, id: &str, thread: &str) -> iris_store::Result<()> {
    let mut t = tx.prepare_cached(
        "INSERT INTO thread(account_id, provider_id) VALUES (?1, ?2)
         ON CONFLICT(account_id, provider_id) DO UPDATE SET provider_id = provider_id
         RETURNING id",
    )?;
    let mut m = tx.prepare_cached(concat!(
        "INSERT INTO message(id, account_id, thread_id, provider_id) VALUES (",
        iris_store::past_id!("?1", "?3"),
        ", ?1, ?2, ?3) ON CONFLICT(account_id, provider_id) DO NOTHING",
    ))?;
    let thread: i64 = t.query_row(params![account, thread], |r| r.get(0))?;
    m.execute(params![account, thread, id])?;
    Ok(())
}

fn failure(id: &str, e: &Error) -> String {
    format!("failed {id}: {e}")
}

/// The one place for a message whose fetch failed: it is "known, not fetched",
/// also if it had an older content, it keeps the time of the try
/// ([`fetch_missing`]), and the log gets the first failure only. All of this is
/// one write, so a stop loses no failure. A message with no row (only
/// [`read_left`]) gets the log row only. It was in no folder at the end of the
/// rounds, so it is gone or in a new folder, and the next sync lists that folder.
fn fetch_failed(store: &Store, account: i64, id: &str, e: &Error) -> Result<()> {
    let now = now_ms();
    store.write(|tx| {
        let known = tx.query_row(
            "SELECT id, NOT EXISTS (SELECT 1 FROM missing_try t WHERE t.message_id = message.id)
             FROM message WHERE account_id = ?1 AND provider_id = ?2",
            params![account, id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        );
        let (row, first): (Option<i64>, bool) = known.optional()?.unwrap_or((None, true));
        if let Some(row) = row {
            tx.execute(
                "INSERT INTO missing_try(message_id, tried_at) VALUES (?1, ?2)
                 ON CONFLICT(message_id) DO UPDATE SET tried_at = excluded.tried_at",
                params![row, now],
            )?;
            // The address of the message can be an old one: it can have moved.
            tx.execute(
                "UPDATE message SET fetched_at = NULL, web_link = NULL WHERE id = ?1",
                [row],
            )?;
        }
        if first {
            log_row(tx, account, "fetch", now, &failure(id, e))?;
        }
        Ok(())
    })?;
    Ok(())
}

/// Add one row to `sync_log`.
fn log(store: &Store, account: i64, kind: &str, started: i64, result: &str) -> Result<()> {
    Ok(store.write(|tx| Ok(log_row(tx, account, kind, started, result)?))?)
}

/// [`log`] in the write of the caller.
fn log_row(
    c: &rusqlite::Connection,
    account: i64,
    kind: &str,
    started: i64,
    result: &str,
) -> rusqlite::Result<()> {
    c.execute(
        "INSERT INTO sync_log(account_id, kind, started_at, ended_at, result)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![account, kind, started, now_ms(), result],
    )?;
    Ok(())
}

/// The open `sync_log` row of a running call and its kind.
struct Running {
    row: i64,
    kind: &'static str,
}

impl Running {
    /// Set the kind of the call. The open row gets it at once, so a reader
    /// of the log sees the kind of the running call (for example a full
    /// resync that starts after an expired history ID).
    fn set(&mut self, store: &Store, kind: &'static str) -> Result<()> {
        if self.kind != kind {
            store.write(|tx| {
                tx.execute(
                    "UPDATE sync_log SET kind = ?2 WHERE id = ?1",
                    params![self.row, kind],
                )?;
                Ok(())
            })?;
            self.kind = kind;
        }
        Ok(())
    }
}

/// The result of a sync row whose process ended before the sync ended.
pub use iris_store::SYNC_STOPPED as STOPPED;

/// Add the row of a sync that starts, with no end and no result, and take
/// its run lock before the row is visible (`Store::sync_run_lock`). Gives
/// its ID and the lock. The caller holds the sync lock of the account, so
/// no other sync of the account runs: each row of the account with no end
/// is of a process that stopped, and gets [`STOPPED`] first (issue #710).
fn log_start(
    store: &Store,
    account: i64,
    kind: &str,
    started: i64,
) -> Result<(i64, iris_store::FileLock)> {
    let (row, live, stopped) = store.write(|tx| {
        let stopped: Vec<i64> = tx
            .prepare("SELECT id FROM sync_log WHERE account_id = ?1 AND ended_at IS NULL")?
            .query_map([account], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        tx.execute(
            "UPDATE sync_log SET ended_at = ?2, result = ?3 WHERE account_id = ?1 AND ended_at IS NULL",
            params![account, started, STOPPED],
        )?;
        tx.execute(
            "INSERT INTO sync_log(account_id, kind, started_at) VALUES (?1, ?2, ?3)",
            params![account, kind, started],
        )?;
        let row = tx.last_insert_rowid();
        // A new row has no other holder. A status read takes the lock only
        // for a row that it saw, so if one holds it now, the transaction
        // rolls back and the sync fails with this error.
        let live = store.sync_run_lock(row)?.ok_or_else(|| {
            iris_store::Error::Io(std::io::Error::other(format!(
                "the run lock of sync row {row} is held"
            )))
        })?;
        Ok((row, live, stopped))
    })?;
    for old in stopped {
        let _ = std::fs::remove_file(store.sync_run_path(old));
    }
    Ok((row, live))
}

/// Write the kind, the end and the result of the sync row `row`.
fn log_end(store: &Store, row: i64, kind: &str, result: &str) -> Result<()> {
    store.write(|tx| {
        tx.execute(
            "UPDATE sync_log SET kind = ?2, ended_at = ?3, result = ?4 WHERE id = ?1",
            params![row, kind, now_ms(), result],
        )?;
        Ok(())
    })?;
    Ok(())
}

fn state(store: &Store, account: i64) -> Result<State> {
    store
        .read(|c| {
            Ok(c.query_row(
                // A tombstone is no account to sync (issue 910): the sync
                // stops before any provider call. The triggers of migration
                // 56 refuse a write of a sync that read the state before.
                "SELECT address, history_id, sync_kind, sync_start, sync_step
                 FROM account WHERE id = ?1
                   AND (state IS NULL OR state NOT IN ('removing', 'removed'))",
                [account],
                |r| {
                    Ok(State {
                        address: r.get(0)?,
                        history_id: r.get(1)?,
                        kind: r.get(2)?,
                        start: r.get(3)?,
                        step: r.get(4)?,
                    })
                },
            )
            .optional()?)
        })?
        .ok_or(Error::NoAccount)
}

/// Step 3 of the first sync: save each listed message as "known, not
/// fetched", one page in each transaction. A message that the store has
/// stays as it is. The `AUTOINCREMENT` row IDs keep the list order (newest
/// first) for the fetch step.
///
/// A list that stopped starts again from the first page. In the list step no
/// message is fetched yet, so the rows of the stopped list go first: new
/// rows then follow the order of the new list, also for mail that came in
/// a new thread after the stop.
fn list(store: &Store, mail: &dyn Provider, account: i64, token: &str) -> Result<()> {
    store.write(|tx| {
        tx.execute(
            "DELETE FROM message WHERE account_id = ?1 AND fetched_at IS NULL AND gone_at IS NULL",
            [account],
        )?;
        tx.execute(
            "DELETE FROM thread WHERE account_id = ?1
             AND NOT EXISTS (SELECT 1 FROM message m WHERE m.thread_id = thread.id)",
            [account],
        )?;
        Ok(())
    })?;
    list_pages(store, mail, account, token, None, Mark::Known)?;
    Ok(())
}

/// What [`list_pages`] writes for each listed message.
#[derive(Clone, Copy)]
enum Mark<'a> {
    /// A "known, not fetched" row, if the store does not have the message.
    Known,
    /// A known row, and a `sync_seen` row.
    KnownAndSeen,
    /// The label in the `sync_seen` row of the message, if it has one.
    Label(&'a str),
    /// Only a `sync_seen` row (verify: the mirror does not change).
    Seen,
}

/// List each message (with `includeSpamTrash`) that has each label of
/// `labels`, page by page, one transaction for each page. With
/// [`Mark::Seen`], a listed message that the mirror has (not gone) in
/// another thread also gets a `sync_seen` row with the ID
/// [`verify::THREAD_MARK`] + its ID.
fn list_pages(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    label: Option<&str>,
    mark: Mark,
) -> Result<()> {
    let mut page_token: Option<String> = None;

    loop {
        let page = mail.messages(token, label, page_token.as_deref())?;
        store.write(|tx| {
            let mut seen = tx.prepare_cached(
                "INSERT INTO sync_seen(account_id, message_id, labels) VALUES (?1, ?2, '[]')
                 ON CONFLICT(account_id, message_id) DO NOTHING",
            )?;
            let mut label = tx.prepare_cached(
                "UPDATE sync_seen SET labels = json_insert(labels, '$[#]', ?3)
                 WHERE account_id = ?1 AND message_id = ?2",
            )?;
            let mut thread = tx.prepare_cached(
                "SELECT t.provider_id FROM message m JOIN thread t ON t.id = m.thread_id
                 WHERE m.account_id = ?1 AND m.provider_id = ?2 AND m.gone_at IS NULL",
            )?;
            for m in &page.messages {
                match mark {
                    Mark::Seen => {
                        seen.execute(params![account, m.id])?;
                        let t: Option<String> = thread
                            .query_row(params![account, m.id], |r| r.get(0))
                            .optional()?;
                        if t.is_some_and(|t| t != m.thread_id) {
                            // On disk, so memory stays flat. Gmail IDs are
                            // hex, so the prefix cannot meet a message ID.
                            seen.execute(params![
                                account,
                                format!("{}{}", verify::THREAD_MARK, m.id)
                            ])?;
                        }
                    }
                    Mark::Known => insert_known(tx, account, &m.id, &m.thread_id)?,
                    Mark::KnownAndSeen => {
                        insert_known(tx, account, &m.id, &m.thread_id)?;
                        seen.execute(params![account, m.id])?;
                    }
                    Mark::Label(l) => {
                        label.execute(params![account, m.id, l])?;
                    }
                }
            }
            Ok(())
        })?;
        match page.next_page_token {
            Some(t) => page_token = Some(t),
            None => return Ok(()),
        }
    }
}

enum Fetched {
    Message(Box<NewMessage>),
    Gone(String),
    /// An error of this message that a new try does not fix.
    Failed(String, Error),
}

/// The time between two tries to fetch one message that the mirror does not
/// have. Each part of a sync keeps it. Verify does not: a person starts it.
const MISSING_EVERY_MS: i64 = 60 * 60 * 1000;

/// True for a message `m` with no try in the hour before `?1` (`?2` is
/// [`MISSING_EVERY_MS`]). A time after now (the clock went back) does not stop
/// a try. A trigger of the store deletes the time when the message comes.
const NOT_TRIED: &str = "NOT EXISTS (SELECT 1 FROM missing_try t
     WHERE t.message_id = m.id AND t.tried_at BETWEEN ?1 - ?2 AND ?1)";

/// Try the messages that are "known, not fetched" again (section 4.7), each
/// one at most one time in an hour, after the incremental sync saved its
/// history ID. So a message that failed once does not stay missing until a
/// person runs verify, and an error here never keeps new mail away.
fn fetch_missing(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    done: &mut Done,
) -> Result<()> {
    // The index of the missing messages answers this at once.
    let due: bool = store.read(|c| {
        Ok(c.query_row(
            &format!(
                "SELECT EXISTS (SELECT 1 FROM message m WHERE m.account_id = ?3
                   AND m.fetched_at IS NULL AND m.gone_at IS NULL AND {NOT_TRIED})"
            ),
            params![now_ms(), MISSING_EVERY_MS, account],
            |r| r.get(0),
        )?)
    })?;
    match due {
        true => fetch(store, mail, account, token, done),
        false => Ok(()),
    }
}

/// Step 4: fetch by thread, newest thread first. The thread row IDs keep
/// the order in which the newest-first list named each thread first. A
/// message that fails stays "known, not fetched": the loop goes on after it.
fn fetch(
    store: &Store,
    mail: &dyn Provider,
    account: i64,
    token: &str,
    done: &mut Done,
) -> Result<()> {
    let mut after = (0i64, 0i64);
    let now = now_ms();
    loop {
        let ids: Vec<(i64, i64, String, String)> = store.read(|c| {
            let mut st = c.prepare_cached(&format!(
                "SELECT m.thread_id, m.id, m.provider_id, p.provider_id
                 FROM message m JOIN thread p ON p.id = m.thread_id
                 WHERE m.account_id = ?3 AND m.fetched_at IS NULL AND m.gone_at IS NULL
                   AND (m.thread_id, m.id) > (?5, ?6) AND {NOT_TRIED}
                 ORDER BY m.thread_id, m.id LIMIT ?4",
            ))?;
            let rows = st.query_map(
                params![
                    now,
                    MISSING_EVERY_MS,
                    account,
                    CHUNK as i64,
                    after.0,
                    after.1
                ],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })?;
        let Some(last) = ids.last() else {
            return Ok(());
        };
        after = (last.0, last.1);
        let ids: Vec<(String, String)> = ids.into_iter().map(|(_, _, m, t)| (m, t)).collect();
        let (results, error) = fetch_chunk(store, mail, token, &ids);
        // Save the fetches of the chunk also when one of them failed.
        let mut messages = Vec::new();
        let mut gone = Vec::new();
        let mut failed = Vec::new();
        for r in results {
            match r {
                Fetched::Message(m) => messages.push(*m),
                Fetched::Gone(id) => gone.push(id),
                Fetched::Failed(id, e) => failed.push((id, e)),
            }
        }
        for (id, e) in &failed {
            fetch_failed(store, account, id, e)?;
            done.failed += 1;
        }
        save(store, mail, token, account, messages, done)?;
        done.gone += mark_gone(store, account, &gone)?;
        if let Some(e) = error {
            return Err(e);
        }
    }
}

/// Fetch the messages of one chunk, with at most [`MAX_GETS`] fetches at
/// the same time. After the first error that stops the sync, no new fetch
/// starts. Gives the fetches that ended, and the first such error.
fn fetch_chunk(
    store: &Store,
    mail: &dyn Provider,
    token: &str,
    ids: &[(String, String)],
) -> (Vec<Fetched>, Option<Error>) {
    let next = AtomicUsize::new(0);
    let stop = std::sync::atomic::AtomicBool::new(false);
    let results = Mutex::new(Vec::with_capacity(ids.len()));
    let error = Mutex::new(None);
    std::thread::scope(|s| {
        for _ in 0..MAX_GETS.min(ids.len()) {
            s.spawn(|| {
                while !stop.load(Ordering::Relaxed) {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some((id, thread)) = ids.get(i) else {
                        return;
                    };
                    match fetch_one(store, mail, token, id, thread) {
                        Ok(f) => results.lock().unwrap_or_else(|e| e.into_inner()).push(f),
                        Err(e) => {
                            stop.store(true, Ordering::Relaxed);
                            error
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .get_or_insert(e);
                        }
                    }
                }
            });
        }
    });
    (
        results.into_inner().unwrap_or_else(|e| e.into_inner()),
        error.into_inner().unwrap_or_else(|e| e.into_inner()),
    )
}

/// True if `e`, the error of a read of one message, is of this message and not
/// of the provider: a bad answer, or a refusal of the request (HTTP 400), which
/// a new try of the same call does not fix, and another refusal (HTTP 4xx)
/// while the provider still answers another call. Another error is never of one
/// message: a refused token, a missing permission (HTTP 403), a rate limit, a
/// server error (HTTP 5xx), the network and the local disk.
fn of_one_message(mail: &dyn Provider, token: &str, e: &iris_provider::Error) -> bool {
    match e {
        iris_provider::Error::Decode(_) => true,
        iris_provider::Error::Api { status, .. } => match status {
            400 => true,
            401 | 403 | 429 => false,
            402..=499 => mail.profile(token).is_ok(),
            _ => false,
        },
        _ => false,
    }
}

/// Stream one raw message to the content folder. The sync stores bytes and
/// never parses them (specification 1, section 4.7). An error stops the sync
/// only when it is not of this message ([`of_one_message`]). So one message
/// that the provider never gives cannot stop each sync at the same place.
fn fetch_one(
    store: &Store,
    mail: &dyn Provider,
    token: &str,
    id: &str,
    thread: &str,
) -> Result<Fetched> {
    // If the fetch fails, the writer drops and deletes its temporary file.
    let mut w = store.content_writer()?;
    let raw = match mail.raw(token, id, &mut w) {
        Ok(raw) => raw,
        Err(iris_provider::Error::NotFound) => return Ok(Fetched::Gone(id.to_string())),
        Err(e) if of_one_message(mail, token, &e) => {
            return Ok(Fetched::Failed(id.to_string(), e.into()))
        }
        Err(e) => return Err(e.into()),
    };
    let sha = w.finish()?;
    Ok(Fetched::Message(Box::new(NewMessage {
        provider_id: id.to_string(),
        // Gmail does not move a message to another thread. Keep the listed
        // thread if the answer has none.
        thread_provider_id: if raw.thread_id.is_empty() {
            thread.to_string()
        } else {
            raw.thread_id
        },
        content_sha256: Some(sha),
        size: Some(raw.size as i64),
        internal_date: Some(raw.internal_date),
        fetched_at: Some(now_ms()),
        web_link: raw.web_link,
        labels: raw.label_ids,
        ..NewMessage::default()
    })))
}

/// Write fetched messages. If the content cleanup deleted a content file
/// after its fetch (the store gives `MissingContent`), fetch the messages of
/// that file again, and write again. The last try gives its error. A
/// message whose new fetch fails stays "known, not fetched". Adds the
/// counts to `done`.
fn save(
    store: &Store,
    mail: &dyn Provider,
    token: &str,
    account: i64,
    mut batch: Vec<NewMessage>,
    done: &mut Done,
) -> Result<()> {
    // Each new fetch removes one missing file, so the batch size plus 2
    // writes is enough unless the cleanup deletes files again and again.
    let mut tries = batch.len() + 2;
    loop {
        let sha = match store.put_messages(account, &batch) {
            Err(iris_store::Error::MissingContent(sha)) if tries > 1 => sha,
            r => {
                r?;
                done.fetched += batch.len() as u64;
                return Ok(());
            }
        };
        tries -= 1;
        let (stale, keep): (Vec<NewMessage>, Vec<NewMessage>) = batch
            .into_iter()
            .partition(|m| m.content_sha256.as_deref() == Some(sha.as_str()));
        batch = keep;
        for m in stale {
            match fetch_one(store, mail, token, &m.provider_id, &m.thread_provider_id)? {
                Fetched::Message(new) => batch.push(*new),
                Fetched::Gone(id) => done.gone += mark_gone(store, account, &[id])?,
                Fetched::Failed(id, e) => {
                    store.write(|tx| insert_known(tx, account, &id, &m.thread_provider_id))?;
                    fetch_failed(store, account, &id, &e)?;
                    done.failed += 1;
                }
            }
        }
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use iris_fakegmail::FakeGmail;
    use iris_gmail::Gmail;
    use iris_synth::Mailbox;

    /// The file of a fetch can go away before its row, and then the second
    /// fetch can fail. That is a try too, and the log has the first failure only.
    #[test]
    fn a_failed_second_fetch_is_a_try() {
        let fake = FakeGmail::start(Mailbox::new(1, 3)).unwrap();
        let gmail = Gmail::new(iris_gmail::Config {
            base_url: fake.base_url(),
            ..iris_gmail::Config::default()
        });
        let dir = std::env::temp_dir().join(format!("iris-sync-again-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::open(&dir).unwrap();
        let account = store.add_account("gmail", iris_synth::OWNER).unwrap();
        let count = |sql: &str| -> i64 {
            store
                .read(|c| Ok(c.query_row(sql, [], |r| r.get(0))?))
                .unwrap()
        };
        let lost = || NewMessage {
            provider_id: FakeGmail::id_of(0),
            thread_provider_id: "t".into(),
            content_sha256: Some("0".repeat(64)),
            fetched_at: Some(1),
            ..NewMessage::default()
        };
        let mut done = Done::default();
        for n in 1..=2 {
            fake.fail_next_matching("format=raw", 400);
            save(&store, &gmail, "token", account, vec![lost()], &mut done).unwrap();
            assert_eq!(done.failed, n);
            assert_eq!(count("SELECT count(*) FROM missing_try"), 1);
            let logged = count("SELECT count(*) FROM sync_log WHERE kind = 'fetch'");
            assert_eq!(logged, 1, "the first failure only");
        }
        // The message comes, and its time goes.
        save(&store, &gmail, "token", account, vec![lost()], &mut done).unwrap();
        assert_eq!((done.fetched, done.failed), (1, 2));
        assert_eq!(count("SELECT count(*) FROM missing_try"), 0);
        // Its new content does not come: a later sync tries it again.
        fake.fail_next_matching("format=raw", 400);
        save(&store, &gmail, "token", account, vec![lost()], &mut done).unwrap();
        let missing = "SELECT count(*) FROM message JOIN missing_try ON message_id = id
                       WHERE fetched_at IS NULL";
        assert_eq!((done.failed, count(missing)), (3, 1));
    }

    /// A message that failed, went away and comes back in the same hour is a
    /// message to fetch, with and without an older content.
    #[test]
    fn a_message_that_comes_back_waits_for_no_hour() {
        let fake = FakeGmail::start(Mailbox::new(1, 3)).unwrap();
        let gmail = Gmail::new(iris_gmail::Config {
            base_url: fake.base_url(),
            ..iris_gmail::Config::default()
        });
        let dir = std::env::temp_dir().join(format!("iris-sync-back-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::open(&dir).unwrap();
        let account = store.add_account("gmail", iris_synth::OWNER).unwrap();
        let message = iris_provider::HistoryMessage {
            id: FakeGmail::id_of(0),
            thread_id: "t".into(),
            label_ids: vec![],
            web_link: None,
        };
        let mut done = Done::default();
        let add = |done: &mut Done| {
            let change = Change::Added(message.clone());
            apply(&store, &gmail, account, "token", &change, done).unwrap()
        };
        let here = || -> bool {
            store
                .read(|c| {
                    let sql = "SELECT fetched_at IS NOT NULL AND gone_at IS NULL FROM message";
                    Ok(c.query_row(sql, [], |r| r.get(0))?)
                })
                .unwrap()
        };
        fake.fail_next_matching("format=raw", 400);
        add(&mut done);
        add(&mut done);
        assert!(!here(), "its hour did not end");
        for _ in 0..2 {
            assert_eq!(
                mark_gone(&store, account, std::slice::from_ref(&message.id)).unwrap(),
                1
            );
            add(&mut done);
            assert!(here());
            // The next round: it has a content, and its file is lost.
            let lost = Error::Provider(iris_provider::Error::Decode(String::new()));
            fetch_failed(&store, account, &message.id, &lost).unwrap();
            assert!(!here());
        }
        assert_eq!((done.fetched, done.failed), (2, 1));
    }

    /// The SHA-256 of the message of [`Answers`].
    const SHA_X: &str = "d4637ae71525a8a07a95495b6015587da3e5cca794a75018df884a75c2457364";

    /// A provider whose raw reads give `raw`, one after the other, then a
    /// message. `up`: another call gets an answer.
    struct Answers {
        raw: Mutex<Vec<iris_provider::Error>>,
        up: bool,
    }

    impl Provider for Answers {
        fn name(&self) -> &'static str {
            "gmail"
        }
        fn profile(&self, _: &str) -> iris_provider::Result<iris_provider::Profile> {
            match self.up {
                true => Ok(iris_provider::Profile {
                    email_address: "me@example.com".into(),
                    messages_total: 0,
                    threads_total: 0,
                    cursor: "1".into(),
                }),
                false => Err(iris_provider::Error::Transport("no network".into())),
            }
        }
        fn raw(
            &self,
            _: &str,
            id: &str,
            sink: &mut dyn std::io::Write,
        ) -> iris_provider::Result<iris_provider::RawMessage> {
            // A part of the answer comes also before an error.
            sink.write_all(b"Subject: x\r\n\r\n").unwrap();
            let mut left = self.raw.lock().unwrap();
            match left.is_empty() {
                false => Err(left.remove(0)),
                true => Ok(iris_provider::RawMessage {
                    id: id.into(),
                    thread_id: "t".into(),
                    label_ids: Vec::new(),
                    internal_date: 1,
                    size: 14,
                    web_link: None,
                }),
            }
        }
        fn labels(&self, _: &str) -> iris_provider::Result<Vec<iris_provider::Label>> {
            unimplemented!()
        }
        fn messages(
            &self,
            _: &str,
            _: Option<&str>,
            _: Option<&str>,
        ) -> iris_provider::Result<iris_provider::MessagePage> {
            unimplemented!()
        }
        fn changes(
            &self,
            _: &str,
            _: &str,
            _: Option<&str>,
        ) -> iris_provider::Result<iris_provider::HistoryPage> {
            unimplemented!()
        }
        fn minimal(&self, _: &str, _: &str) -> iris_provider::Result<iris_provider::Minimal> {
            unimplemented!()
        }
        fn metadata(
            &self,
            _: &str,
            _: &str,
            _: &[&str],
        ) -> iris_provider::Result<iris_provider::Metadata> {
            unimplemented!()
        }
        fn messages_with_id(
            &self,
            _: &str,
            _: &str,
        ) -> iris_provider::Result<Vec<iris_provider::MessageRef>> {
            unimplemented!()
        }
        fn modify(&self, _: &str, _: &[&str], _: &[&str], _: &[&str]) -> iris_provider::Result<()> {
            unimplemented!()
        }
        fn trash(&self, _: &str, _: &str) -> iris_provider::Result<iris_provider::Minimal> {
            unimplemented!()
        }
        fn untrash(
            &self,
            _: &str,
            _: &str,
            _: bool,
        ) -> iris_provider::Result<iris_provider::Minimal> {
            unimplemented!()
        }
        fn create_label(&self, _: &str, _: &str) -> iris_provider::Result<iris_provider::Label> {
            unimplemented!()
        }
        fn drafts_with_id(
            &self,
            _: &str,
            _: &str,
        ) -> iris_provider::Result<Vec<iris_provider::Draft>> {
            unimplemented!()
        }
        fn draft_raw(&self, _: &str, _: &str) -> iris_provider::Result<iris_provider::DraftRaw> {
            unimplemented!()
        }
        fn create_draft(
            &self,
            _: &str,
            _: &[u8],
            _: Option<&str>,
        ) -> iris_provider::Result<iris_provider::Draft> {
            unimplemented!()
        }
        fn send_draft(
            &self,
            _: &str,
            _: &str,
            _: &[u8],
            _: Option<&str>,
        ) -> iris_provider::Result<iris_provider::Sent> {
            unimplemented!()
        }
    }

    /// An error stops the sync only when it is not of the one message: the
    /// provider gives no other answer, or the error says it.
    #[test]
    fn an_error_of_one_message_stops_no_sync() {
        use iris_provider::Error as E;
        let api = |status: u16, reason: &str| E::Api {
            status,
            reason: reason.into(),
            message: String::new(),
        };
        let cut = || E::Transport("the answer stopped".into());
        let full = || E::Sink(std::io::Error::other("the disk is full"));
        let dir = std::env::temp_dir().join(format!("iris-sync-one-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::open(&dir).unwrap();
        for (raw, up, want) in [
            (vec![], true, "message"),
            (vec![E::NotFound], true, "gone"),
            (vec![api(400, "")], false, "failed"),
            (vec![E::Decode(String::new())], false, "failed"),
            (vec![api(410, "")], true, "failed"),
            (vec![api(410, "")], false, "stop"),
            (vec![cut()], true, "stop"),
            (vec![E::Unauthorized], true, "stop"),
            (vec![api(401, "")], true, "stop"),
            (vec![api(429, "")], true, "stop"),
            (vec![api(503, "")], true, "stop"),
            // Mail access can go away while the profile still answers.
            (vec![api(403, "ErrorAccessDenied")], true, "stop"),
            (vec![full()], true, "stop"),
        ] {
            let case = format!("{raw:?} {up}");
            let mail = Answers {
                raw: Mutex::new(raw),
                up,
            };
            let got = match fetch_one(&store, &mail, "token", "m", "t") {
                Ok(Fetched::Message(m)) => {
                    assert_eq!(m.content_sha256.as_deref(), Some(SHA_X), "{case}");
                    "message"
                }
                Ok(Fetched::Gone(_)) => "gone",
                Ok(Fetched::Failed(..)) => "failed",
                Err(_) => "stop",
            };
            assert_eq!(got, want, "{case}");
        }
    }

    #[test]
    fn a_missing_content_file_makes_a_new_fetch() {
        let fake = FakeGmail::start(Mailbox::new(1, 3)).unwrap();
        let gmail = Gmail::new(iris_gmail::Config {
            base_url: fake.base_url(),
            ..iris_gmail::Config::default()
        });
        let dir = std::env::temp_dir().join(format!("iris-sync-missing-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::open(&dir).unwrap();
        let account = store.add_account("gmail", iris_synth::OWNER).unwrap();
        // As if the content cleanup deleted the file after the fetch.
        let lost = NewMessage {
            provider_id: FakeGmail::id_of(0),
            thread_provider_id: "t".into(),
            content_sha256: Some("0".repeat(64)),
            fetched_at: Some(1),
            ..NewMessage::default()
        };
        save(
            &store,
            &gmail,
            "token",
            account,
            vec![lost],
            &mut Done::default(),
        )
        .unwrap();
        let sha: String = store
            .read(|c| Ok(c.query_row("SELECT content_sha256 FROM message", [], |r| r.get(0))?))
            .unwrap();
        assert!(store.content_path(&sha).unwrap().is_file());
        assert_eq!(
            fake.requests()
                .iter()
                .filter(|r| r.contains("format=raw"))
                .count(),
            1
        );
    }

    #[test]
    fn three_missing_content_files_are_each_fetched_and_saved() {
        let fake = FakeGmail::start(Mailbox::new(1, 3)).unwrap();
        let gmail = Gmail::new(iris_gmail::Config {
            base_url: fake.base_url(),
            ..iris_gmail::Config::default()
        });
        let dir = std::env::temp_dir().join(format!("iris-sync-missing3-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::open(&dir).unwrap();
        let account = store.add_account("gmail", iris_synth::OWNER).unwrap();
        // Three files that are not there: three new fetches, then one write.
        let lost: Vec<NewMessage> = (0..3)
            .map(|i| NewMessage {
                provider_id: FakeGmail::id_of(i),
                thread_provider_id: "t".into(),
                content_sha256: Some(i.to_string().repeat(64)),
                fetched_at: Some(1),
                ..NewMessage::default()
            })
            .collect();
        save(&store, &gmail, "token", account, lost, &mut Done::default()).unwrap();
        let fetched: i64 = store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT count(*) FROM message WHERE content_sha256 IS NOT NULL",
                    [],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(fetched, 3);
    }

    #[test]
    fn a_new_fetch_that_fails_keeps_the_message_known() {
        let fake = FakeGmail::start(Mailbox::new(1, 3)).unwrap();
        let gmail = Gmail::new(iris_gmail::Config {
            base_url: fake.base_url(),
            ..iris_gmail::Config::default()
        });
        let dir = std::env::temp_dir().join(format!("iris-sync-missing400-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::open(&dir).unwrap();
        let account = store.add_account("gmail", iris_synth::OWNER).unwrap();
        let lost = NewMessage {
            provider_id: FakeGmail::id_of(0),
            thread_provider_id: "t".into(),
            content_sha256: Some("0".repeat(64)),
            fetched_at: Some(1),
            ..NewMessage::default()
        };
        // The new fetch gets HTTP 400.
        fake.fail_next(&[400]);
        let mut done = Done::default();
        save(&store, &gmail, "token", account, vec![lost], &mut done).unwrap();
        assert_eq!((done.fetched, done.failed), (0, 1));
        let unfetched: i64 = store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT count(*) FROM message WHERE fetched_at IS NULL AND content_sha256 IS NULL",
                    [],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(unfetched, 1, "known, not fetched");
    }
}
