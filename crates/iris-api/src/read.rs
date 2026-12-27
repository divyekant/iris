//! The read functions of the local API. The HTTP handlers and the read verbs
//! of the `iris` program call the same functions, so both give the same data.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::{collections::BTreeMap, path::PathBuf};

use iris_store::{format_id, parse_id, Kind, Query, Store};
use rusqlite::{params, types::Value as SqlValue, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use crate::{Error, Result};

/// The largest page of a list, and the largest list of a brief section.
pub const MAX_LIMIT: u32 = 200;

const FORMS: [(&str, Kind); 5] = [
    ("commitment", Kind::Commitment),
    ("conversation", Kind::Conversation),
    ("record", Kind::Record),
    ("feed", Kind::Feed),
    ("signal", Kind::Signal),
];

/// The status values of each form (the schemas of `docs/spec/schema/`).
const STATUSES: [(&str, &[&str]); 5] = [
    (
        "commitment",
        &["open", "done", "declined", "deferred", "cancelled", "gone"],
    ),
    ("conversation", &["active", "quiet", "muted", "gone"]),
    ("record", &["kept", "corrected", "gone"]),
    ("feed", &["new", "read", "skipped", "gone"]),
    (
        "signal",
        &["active", "used", "dismissed", "expired", "gone"],
    ),
];

const RECORD_TYPES: [&str; 7] = [
    "receipt",
    "booking",
    "statement",
    "ticket",
    "contract",
    "event",
    "other",
];

const DAY_MS: i64 = 86_400_000;

/// A limit must be 1 to [`MAX_LIMIT`].
pub(crate) fn check_limit(limit: u32) -> Result<()> {
    if (1..=MAX_LIMIT).contains(&limit) {
        Ok(())
    } else {
        Err(Error::Query(format!("limit must be 1 to {MAX_LIMIT}")))
    }
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Status {
    /// The mode of the active policy (specification 2, section 6).
    pub mode: &'static str,
    pub accounts: Vec<Account>,
    pub messages: Counts,
    /// True if a model is set. With no model, only the fixed rules read
    /// the mail (`iris model set`).
    pub model: bool,
    /// The live messages that the understanding step marked as waiting for
    /// a model or a budget (`waits_model` = `WAITS_INPUT`). A draft, a copy
    /// and gone mail never count.
    pub waits_model: i64,
    /// The IANA name of the time zone of defer dates and due dates
    /// (`iris zone`, decision D1). `None` when the time zone of the computer
    /// has no IANA name: then a client uses its own.
    pub time_zone: Option<String>,
    /// True when the owner set the time zone (`iris zone <name>`, or the
    /// web client, issue 891). False when it is the zone of the computer.
    pub time_zone_set: bool,
    /// The end of the wait after model errors (RFC 3339), while it runs.
    /// No model call runs before it, unless the person asks for a try now
    /// (`POST /api/model/try`, issue #136).
    pub model_retry_at: Option<String>,
    /// True while the last call with this key and model failed. It stays
    /// true after the wait (`model_retry_at`). A call that works, a new key
    /// or a new model ends it, so `false` does not prove that a call worked.
    pub model_fails: bool,
    /// The part of an `iris` command that names the data folder of this engine,
    /// `--data '/srv/my mail'`, or `None` for the folder that a command uses
    /// by itself. A client keeps it for the commands that it shows while the
    /// engine does not answer (issue 1273).
    pub data: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Account {
    pub id: i64,
    pub address: String,
    pub provider: String,
    pub state: Option<String>,
    /// When the first sync ended. `None` while the mirror is not ready.
    pub mirror_ready_at: Option<String>,
    /// The unfinished first sync or full resync, if there is one.
    pub sync: Option<SyncState>,
    pub last_sync: Option<SyncRun>,
    /// The messages of this account.
    pub messages: Counts,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct SyncState {
    pub kind: String,
    pub step: Option<i64>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct SyncRun {
    pub kind: String,
    pub started: String,
    pub ended: Option<String>,
    pub result: Option<String>,
    /// True when the sync row before this one failed or stopped: a running
    /// row is then a new try after a failure (issue #716).
    pub after_failure: bool,
}

/// The newest sync row of account `?1`, with the outcome of the row before
/// it. A `fetch` row is the failure of one message, not a sync. A row before
/// with no end is of a process that stopped. The marks are the ones of the
/// client: `error:` anywhere, or [`iris_store::SYNC_STOPPED`] at the start.
const NEWEST_RUN: &str = "SELECT s.id, s.kind, s.started_at, s.ended_at, s.result,
       coalesce((SELECT p.ended_at IS NULL OR instr(p.result, 'error:') > 0
                        OR substr(p.result, 1, 8) = 'stopped:'
                 FROM sync_log p
                 WHERE p.account_id = s.account_id AND p.kind <> 'fetch' AND p.id < s.id
                 ORDER BY p.id DESC LIMIT 1), 0)
     FROM sync_log s
     WHERE s.account_id = ?1 AND s.kind <> 'fetch' ORDER BY s.id DESC LIMIT 1";

fn newest_run(r: &rusqlite::Row) -> rusqlite::Result<(i64, SyncRun)> {
    Ok((
        r.get(0)?,
        SyncRun {
            kind: r.get(1)?,
            started: rfc3339(r.get(2)?),
            ended: r.get::<_, Option<i64>>(3)?.map(rfc3339),
            result: r.get(4)?,
            after_failure: r.get(5)?,
        },
    ))
}

#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Counts {
    pub total: i64,
    pub fetched: i64,
    pub understood: i64,
    pub gone: i64,
    /// The messages that are at the provider and that Iris does not have
    /// (specification 1, section 4.7). In a first sync, the ones to come.
    pub missing: i64,
}

impl Counts {
    fn add(&mut self, fetched: bool, understood: bool, gone: bool) {
        self.total += 1;
        self.fetched += i64::from(fetched);
        self.understood += i64::from(understood);
        self.gone += i64::from(gone);
        self.missing += i64::from(!fetched && !gone);
    }
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Address {
    pub name: Option<String>,
    pub address: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct MessageSummary {
    pub id: String,
    pub thread: String,
    /// The date of the header. The sender chooses it, so a screen shows
    /// `received`.
    pub date: Option<String>,
    /// The date of the mail provider. `None` when the provider gave none.
    /// Each list has it, so a list and the page of the mail show the same day
    /// (issue #1372).
    pub received: Option<String>,
    pub from: Address,
    pub subject: Option<String>,
    pub labels: Vec<String>,
    /// The kind of the sender row of the `From` address: `person`,
    /// `service`, `stranger` or `hostile` (specification 1, section 6.7). A
    /// sender with no row or no kind yet is a `stranger`. A hostile sender can
    /// send a message with no hostile mark. Each list has it, so a list shows a
    /// company and a person as the page of the mail does (issue #1402).
    pub sender_kind: String,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Message {
    #[serde(flatten)]
    pub summary: MessageSummary,
    /// The account that has the message (`a-1`).
    pub account: String,
    pub to: Option<String>,
    pub cc: Option<String>,
    /// The clean text (specification 1, section 7.2). `None` before the
    /// understanding step cleaned the message. The text is data: show it as
    /// text, never as markup.
    pub text: Option<String>,
    pub gone: bool,
    /// Iris reads the message now, for the first time or again: its marks can
    /// be of an older content. A release is not possible until that ends
    /// (`iris_understand::store::release`).
    pub reading: bool,
    /// The hostile marks of the message (specification 1, section 6.7).
    pub hostile: Vec<String>,
    /// Why Iris keeps the message out now, with no reason that the person
    /// released. Empty: the message is not held. See [`holds`].
    pub holds: Vec<String>,
    /// The trust offer: the sender row of `sender_kind` when only the
    /// near-copy rule makes it hostile, so the person can trust it (`POST
    /// /api/senders/{id}/trust`, issue #49). `None` for each other sender.
    pub near_copy: Option<NearCopy>,
    /// The hostile marks that the person released for the current content
    /// (`POST /api/messages/{id}/release`, issues 369, 373 and 374). Each
    /// leaves `hostile` after the fixed check reads the message again.
    /// `POST /api/messages/{id}/unrelease` ends the release.
    pub released: Vec<String>,
    /// The Undo of a trust: the `p-` ID of a sender row of the `From`
    /// address, in any case, that the person trusted, so the person can
    /// undo the trust (`reopen`, issue #1043). Rows can differ only in
    /// case, so a mail can have a trust offer for one row and an Undo for
    /// another. `None` with no trusted row.
    pub trusted_sender: Option<String>,
    /// The items that are not gone and that have this message as a source.
    pub items: Vec<String>,
}

/// A sender that the near-copy rule marks hostile.
#[derive(Debug, Serialize, PartialEq)]
pub struct NearCopy {
    /// The `p-` ID of the sender row.
    pub sender: String,
    /// The known domain that the domain of the sender looks like.
    pub of: String,
}

/// One section of the brief: the full count, and at most [`MAX_LIMIT`] items.
#[derive(Debug, Serialize, PartialEq, Default)]
pub struct Section {
    pub count: i64,
    pub items: Vec<Value>,
    /// Possible duplicates (specification 1, section 7.5): for an item of
    /// `items`, the IDs of the newer items with `duplicate_of` set to it, or to
    /// one of these. The brief shows them once, so the newer items are not in
    /// `items`.
    #[serde(skip_serializing_if = "serde_json::Map::is_empty")]
    pub duplicates: serde_json::Map<String, Value>,
    /// For each signal of `items`, the date of the mail that made it, also when
    /// the mail left the mailbox. When the store does not have the mail any
    /// more: the time when Iris made the signal. The document of a
    /// signal has only the time when Iris made it, and Iris does not read the
    /// mails of different threads in the order of their dates.
    #[serde(skip_serializing_if = "serde_json::Map::is_empty")]
    pub mailed: serde_json::Map<String, Value>,
}

/// A count of messages, in total and for each verb of their actions.
#[derive(Debug, Serialize, PartialEq, Default)]
pub struct Proposal {
    pub count: i64,
    pub verbs: serde_json::Map<String, Value>,
}

/// The work that Iris did without the person: the items that a `hide` rule
/// leaves out of the brief, and the messages of the actions that a rule
/// decided ([`BY_RULE`], specification 2, sections 5.4 and 6.4).
#[derive(Debug, Serialize, PartialEq, Default)]
pub struct Handled {
    /// `hidden` and the messages of `verbs` together.
    pub count: i64,
    /// The count of messages of each verb.
    pub verbs: serde_json::Map<String, Value>,
    /// The mails of the changes of today ([`changed_today`]).
    pub today: i64,
}

/// The count of the mails that an action of a rule changed, for each change that
/// started on the day of `now` in the time zone of the owner. A change belongs
/// to the day of its entry (`ledger.at`), as in the ledger list, so the count
/// agrees with the group "Today" of Activity. A change that starts before
/// midnight and ends after it belongs to the day before. `verbs` also counts
/// the actions that wait, that a rule refused and that failed (issue #1315).
/// Here a mail counts one time, only when the provider confirmed its change,
/// and only while no undo brought it back. The order of the entry IDs is not
/// the order of time, because the clock of the computer can go back.
fn changed_today(c: &Connection, now: i64) -> rusqlite::Result<i64> {
    let day = iris_store::day_of(c, now)?;
    c.query_row(
        "SELECT count(DISTINCT lm.message_id) FROM ledger l
         JOIN changeset_action a ON a.id = l.action_id AND a.decided_by = 'rule'
         JOIN ledger_message_back lm ON lm.ledger_id = l.id AND lm.done = 1 AND lm.back = 0
         WHERE l.at >= ?1 AND l.at < ?2",
        [day.start, day.end],
        |r| r.get(0),
    )
}

/// The message counts of each verb of the actions that `filter` selects
/// (columns of `changeset_action a` and `changeset c`).
fn verb_counts(c: &Connection, filter: &str) -> rusqlite::Result<Proposal> {
    let mut out = Proposal::default();
    let mut st = c.prepare_cached(&format!(
        "SELECT a.verb, count(*) FROM changeset_action a
         JOIN changeset c ON c.id = a.changeset_id
         JOIN action_message m ON m.action_id = a.id
         WHERE {filter} GROUP BY 1 ORDER BY 1"
    ))?;
    for row in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (verb, n) = row?;
        out.count += n;
        out.verbs.insert(verb, n.into());
    }
    Ok(out)
}

/// The triage actions that wait for a person: `proposed` or `in_review` in
/// the open triage changesets.
const TRIAGE_OPEN: &str =
    "c.author_kind = 'triage' AND c.state = 'open' AND a.state IN ('proposed', 'in_review')";

/// The actions that a rule decided without the person, in each later state:
/// `approved`, `held`, `applied`, `failed` (some messages can have changed),
/// `undone` and `denied`. The apply keeps the decision of the rule on
/// `applied` and `failed` (schema 7, trigger `action_state`). An action in
/// `in_review` waits for the person, so the review counts it, not this.
/// An approved action that expires or is cancelled gets the decision of
/// `expiry` or `author`, and changed nothing, so it leaves this set.
pub(crate) const BY_RULE: &str = "a.decided_by = 'rule'
    AND a.state IN ('approved', 'held', 'applied', 'failed', 'undone', 'denied')";

/// The first brief (specification 1, section 8).
#[derive(Debug, Serialize, PartialEq, Default)]
pub struct Brief {
    pub you_owe: Section,
    pub owed_to_you: Section,
    pub conversations: Section,
    /// The count of each record type.
    pub records: serde_json::Map<String, Value>,
    pub feed: Section,
    pub signals: Section,
    pub strangers: Section,
    /// The senders that wait at the stranger gate, newest first, with their
    /// items of `strangers` (specification 1, section 6.7).
    pub gate: crate::gate::GatePage,
    /// The count of declined senders with items that would wait at the gate.
    pub declined: i64,
    /// The count of hostile mail of the last 7 days.
    pub hostile: i64,
    /// The count of messages that the model failed 3 times.
    pub not_understood: i64,
    /// The ledger entries with messages that the recovery cannot confirm,
    /// until the person dismisses them (specification 2, section 7.3).
    pub unconfirmed: crate::ledger::Unconfirmed,
    /// The date of the oldest fetched message that is not gone: the brief
    /// covers the mail from this date (specification 1, section 4.2).
    pub oldest_fetched: Option<String>,
    /// The triage proposal: the messages of the actions of the stored
    /// triage changesets that wait for a person (specification 2, section 5.4).
    pub proposal: Option<Proposal>,
    /// What Iris did without the person.
    pub handled: Handled,
    /// The items of each `bundle` rule (specification 2, section 6.4), by
    /// rule ID. A bundled item is in no other section and in no count.
    pub bundles: Vec<Bundle>,
    /// The count of items that a `hide` rule leaves out of the brief.
    pub hidden: i64,
    /// The open changesets and their actions that wait for a person
    /// (specification 2, section 5.5).
    pub review: crate::review::Review,
    /// The things that the person set aside until a day (card R6-41).
    pub later: crate::later::Later,
    /// The count of the rows that `you_owe`, `gate`, `conversations`, the open
    /// notices and the arrived watches make together ([`waits`], issue 1257).
    pub waits: i64,
}

/// The items of one `bundle` rule: the count, and the newest
/// [`BUNDLE_ITEMS`] items.
#[derive(Debug, Serialize, PartialEq)]
pub struct Bundle {
    pub rule: u32,
    /// The name of the rule in the active policy.
    pub name: String,
    /// What "Done" takes: the `takes` of [`crate::SkipBody`].
    pub takes: String,
    #[serde(flatten)]
    pub section: Section,
}

/// The most items of each bundle in the brief: enough for the client to
/// name who sent them. `/api/brief/bundle-<rule>` gives all.
pub const BUNDLE_ITEMS: u32 = 20;

#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Page {
    pub items: Vec<Value>,
    /// The `before` value of the next page, or `None` on the last page.
    pub next: Option<String>,
    /// For each item, the date that orders the list without `latest`: the
    /// date that the mail provider gives to the origin message, also after
    /// the mail left the mailbox (when the store does not have the message any
    /// more: the time when Iris made the item). The sender chooses the
    /// date of the header, so a list by date must not use that one.
    pub mailed: serde_json::Map<String, Value>,
    /// Possible duplicates (specification 1, section 7.5): for an item, the
    /// IDs of the newer items of this page with `duplicate_of` set to it. The
    /// brief shows such a pair once. This list has each of them, so a screen
    /// can say which one is there again (issue #1331).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub duplicates: BTreeMap<String, Vec<Value>>,
}

/// A filter of [`items`]. Each field that is `None` matches each item.
#[derive(Debug, Default, Clone)]
pub struct Filter<'a> {
    pub form: Option<&'a str>,
    pub status: Option<&'a str>,
    /// The record type. Only for the form `record`.
    pub kind: Option<&'a str>,
    /// Give only items older than this item ID.
    pub before: Option<&'a str>,
    /// Order conversations by the date of their latest message. Only for the
    /// form `conversation`.
    pub latest: bool,
}

/// [`Status::data`] of the folder `dir`. `usual`: the folder that a command in a
/// new terminal uses. The variable `IRIS_DATA` of the engine is not there.
/// `None` also for a folder that a command line cannot name: a path that
/// is not Unicode, or one with a control character.
fn data_part(dir: &std::path::Path, usual: Option<std::path::PathBuf>) -> Option<String> {
    let real = |p: &std::path::Path| {
        p.canonicalize()
            .or_else(|_| std::path::absolute(p))
            .unwrap_or_else(|_| p.to_path_buf())
    };
    if usual.is_some_and(|u| real(&u) == real(dir)) {
        return None;
    }
    let path = std::path::absolute(dir).ok()?;
    let path = path.to_str().filter(|p| !p.chars().any(char::is_control))?;
    let plain = |c: char| c.is_ascii_alphanumeric() || "/._-+@".contains(c);
    Some(match path.chars().all(plain) {
        true => format!("--data {path}"),
        // In single quotes, a shell takes each character as it is.
        false => format!("--data '{}'", path.replace('\'', r"'\''")),
    })
}

pub fn status(store: &Store) -> Result<Status> {
    let mut status = store.read(|c| {
        let mut st = c.prepare(
            // A removed account is a tombstone: not an account of the person.
            // A removing one shows until its mail is gone.
            "SELECT id, address, provider, state, mirror_ready_at, sync_kind, sync_step
             FROM account WHERE state IS NOT 'removed' ORDER BY id",
        )?;
        let rows = st.query_map([], |r| {
            let kind: Option<String> = r.get(5)?;
            let step: Option<i64> = r.get(6)?;
            Ok(Account {
                id: r.get(0)?,
                address: r.get(1)?,
                provider: r.get(2)?,
                state: r.get(3)?,
                mirror_ready_at: r.get::<_, Option<i64>>(4)?.map(rfc3339),
                sync: kind.map(|kind| SyncState { kind, step }),
                last_sync: None,
                messages: Counts::default(),
            })
        })?;
        let mut accounts = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        for a in &mut accounts {
            a.last_sync = c
                .query_row(NEWEST_RUN, [a.id], newest_run)
                .optional()?
                .map(|(_, run)| run);
        }
        let messages = counts(c, &mut accounts)?;
        let model = c.query_row(
            "SELECT EXISTS (SELECT 1 FROM model_setting WHERE id = 1)",
            [],
            |r| r.get(0),
        )?;
        let waits_model = c.query_row(
            concat!(
                "SELECT count(*) FROM message m
                 WHERE m.gone_at IS NULL AND m.understood_at IS NULL AND m.waits_model = ?1
                   AND NOT ",
                iris_store::draft_or_copy!("m")
            ),
            [iris_understand::batch::WAITS_INPUT],
            |r| r.get(0),
        )?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as i64);
        let model_retry_at = iris_understand::batch::retry_after(c)?
            .filter(|&t| t > now)
            .map(rfc3339);
        let model_fails = iris_understand::batch::failing(c)?;
        let (time_zone, time_zone_set) = zone_of(c)?;
        Ok(Status {
            mode: iris_policy::active(c)?.policy.mode.name(),
            accounts,
            messages,
            model,
            waits_model,
            time_zone,
            time_zone_set,
            model_retry_at,
            model_fails,
            data: data_part(store.dir(), iris_store::system_data_dir()),
        })
    })?;
    settle_runs(store, &mut status.accounts)?;
    Ok(status)
}

/// Counts the messages of each account and of all accounts, in one pass over
/// the table. No `GROUP BY`: it sorts each row, or reads the table in the
/// order of an index.
fn counts(c: &rusqlite::Connection, accounts: &mut [Account]) -> rusqlite::Result<Counts> {
    let mut all = Counts::default();
    let mut st = c.prepare_cached(
        "SELECT account_id, fetched_at IS NOT NULL, understood_at IS NOT NULL, gone_at IS NOT NULL
         FROM message",
    )?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        let id: i64 = r.get(0)?;
        let (fetched, understood, gone) = (r.get(1)?, r.get(2)?, r.get(3)?);
        all.add(fetched, understood, gone);
        if let Some(a) = accounts.iter_mut().find(|a| a.id == id) {
            a.messages.add(fetched, understood, gone);
        }
    }
    Ok(all)
}

/// Settle the last sync of each account in a status snapshot. A row with no
/// end whose run lock is free is of a process that stopped: it shows the
/// result `SYNC_STOPPED` (issue #710). Only the sync of a row takes its run
/// lock, so this probe never stops a sync. The newest row is read again
/// while the probe holds the lock, so a sync that ended in between shows its
/// own end. The read writes nothing: no store row and no file. The next
/// sync of the account closes the row.
fn settle_runs(store: &Store, accounts: &mut [Account]) -> Result<()> {
    for a in accounts {
        if a.last_sync.as_ref().is_none_or(|r| r.ended.is_some()) {
            continue;
        }
        let newest = || -> Result<(i64, SyncRun)> {
            Ok(store.read(|c| Ok(c.query_row(NEWEST_RUN, [a.id], newest_run)?))?)
        };
        // A sync can start or end at each step: follow the newest row until
        // the probe and the read agree. Three tries are enough for each
        // case except a new sync at each step; then the snapshot stays.
        for _ in 0..3 {
            let (row, mut run) = newest()?;
            if run.ended.is_some() {
                a.last_sync = Some(run);
                break;
            }
            // A visible row with no end and no lock file: its sync stopped
            // before this program had run locks, or the data folder came
            // from a backup. The sync of a row creates the file before the
            // row is visible.
            let _probe = match store.sync_run_probe(row)? {
                iris_store::Probe::Held => {
                    a.last_sync = Some(run);
                    break;
                }
                iris_store::Probe::Missing => None,
                iris_store::Probe::Free(l) => Some(l),
            };
            let (again, again_run) = newest()?;
            if again != row {
                continue;
            }
            run = again_run;
            if run.ended.is_none() {
                run.result = Some(iris_store::SYNC_STOPPED.into());
            }
            a.last_sync = Some(run);
            break;
        }
    }
    Ok(())
}

/// Search the messages that are not gone, newest first (specification 1,
/// section 5.6). A search text that is not valid gives [`Error::Query`].
pub fn search(store: &Store, text: &str, limit: u32) -> Result<Vec<MessageSummary>> {
    check_limit(limit)?;
    let ids = store.search(text, limit)?;
    Ok(store.read(|c| Ok(summaries(c, &ids)?))?)
}

/// The answer of `GET /api/search`.
#[derive(Debug, Serialize)]
pub struct Found {
    pub messages: Vec<MessageSummary>,
    /// The IDs of the hits that are hostile mail (`hostile_mail!`). A screen
    /// must not show the name that such a sender gives itself.
    pub hostile: Vec<String>,
    /// The watch that waits for the same search. An add of a watch for this
    /// text gives this one.
    pub watch: Option<String>,
    /// For each mail whose text has the words, by its ID: the sentence with
    /// them ([`iris_store::Query::sentence`]). A mail with the words only in its
    /// subject or its sender has none. A hostile mail never has one. It is mail
    /// text: show it as text.
    pub said: BTreeMap<String, String>,
    /// The things of the person that have the words (issue 1293): the title or
    /// a name of a commitment, a record or an alert that is not over, the newest
    /// first. No thing of a hostile mail. Empty for a text with a filter.
    pub things: Page,
    /// The jobs whose goal has the words, the newest first.
    pub jobs: crate::JobPage,
}

/// [`search`] for the screen, with the hits that are hostile mail, the
/// sentence of each hit, the watch for this search, and at most `things` things
/// and `things` jobs. With `open`, the person still types: the last word can be
/// the start of a word. A watch takes the full words.
pub fn find(
    store: &Store,
    text: &str,
    open: bool,
    limit: u32,
    things: u32,
    now: i64,
) -> Result<Found> {
    check_limit(limit)?;
    if things != 0 {
        check_limit(things)?;
    }
    let query = match open {
        true => Query::parse_open(text)?,
        false => Query::parse(text)?,
    };
    let words = query.words().filter(|_| things != 0);
    // One snapshot: a hit, its danger and its sentence are of the same moment.
    store.read_snapshot(|c| {
        let ids = query.run(c, limit)?;
        let mut st = c.prepare_cached(concat!(
            "SELECT EXISTS (SELECT 1 FROM message m
               WHERE m.id = ?1 AND m.gone_at IS NULL AND ",
            iris_store::hostile_mail!(),
            "), (SELECT text FROM body WHERE message_id = ?1)"
        ))?;
        let mut hostile = Vec::new();
        let mut said = BTreeMap::new();
        for id in &ids {
            let (bad, body): (bool, Option<String>) =
                st.query_row([id], |r| Ok((r.get(0)?, r.get(1)?)))?;
            let mail = format_id(Kind::Message, *id);
            if bad {
                hostile.push(mail);
            } else if let Some(sentence) =
                body.map(|b| query.sentence(c, &b)).transpose()?.flatten()
            {
                said.insert(mail, sentence);
            }
        }
        let messages = summaries(c, &ids)?;
        let watch = iris_store::waiting_watch(c, text)?.map(|id| format!("w-{id}"));
        let (things, jobs) = match &words {
            Some(w) => (
                items_in(c, &Filter::default(), None, things, Some((w, now)))?,
                crate::jobs::matching(c, w, things),
            ),
            None => (Page::default(), Ok(crate::JobPage::default())),
        };
        Ok(jobs.map(|jobs| Found {
            messages,
            hostile,
            watch,
            said,
            things,
            jobs,
        }))
    })?
}

/// One page of [`held`].
#[derive(Debug, Serialize)]
pub struct HeldList {
    /// The count of all hostile mail that is not gone, of any age.
    pub count: i64,
    pub messages: Vec<MessageSummary>,
    /// The `after` value of the next page (an `m-` ID), or `None` on the last
    /// page.
    pub next: Option<String>,
}

/// The messages that are not gone, with no mark in `hostile` when the person
/// released each one: the engine takes the marks away only when it reads the
/// message again. [`iris_store::hostile_mail!`] reads its rows as `m`.
const NOT_RELEASED: &str = "(SELECT id, internal_date,
    CASE WHEN released IS NOT NULL AND json_valid(hostile) AND NOT EXISTS (
        SELECT 1 FROM json_each(message.hostile) h
         WHERE h.value NOT IN (SELECT value FROM json_each(message.released)))
      THEN '[]' ELSE hostile END AS hostile
  FROM message WHERE gone_at IS NULL) m";

/// The hostile mail that is not gone, newest first (card R6-38): the mail
/// that `hostile` of the brief counts, with no limit of 7 days. A mail that
/// the person released is not there, and a mail that only waits for its link
/// check is not known to be hostile. The order is `received`, because the sender
/// chooses the date of the header. `after` is the `next` value of the page before. That mail can
/// leave the list (it is gone, or the person released it), and the next page
/// still starts after its place.
pub fn held(store: &Store, limit: u32, after: Option<&str>) -> Result<HeldList> {
    check_limit(limit)?;
    let bad = || Error::Query("after is not the next value of a page".into());
    let after = match after.map(parse_id) {
        None => None,
        Some(Some((Kind::Message, row))) => Some(row),
        Some(_) => return Err(bad()),
    };
    store.read_snapshot(|c| {
        let place = |row| {
            c.query_row(
                "SELECT coalesce(internal_date, 0), id FROM message WHERE id = ?1",
                [row],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()
        };
        let (date, id) = match after {
            None => (i64::MAX, i64::MAX),
            Some(row) => match place(row)? {
                Some(place) => place,
                None => return Ok(Err(bad())),
            },
        };
        let count = c.query_row(
            &format!(
                "SELECT count(*) FROM {NOT_RELEASED} WHERE {}",
                iris_store::hostile_mail!()
            ),
            [],
            |r| r.get(0),
        )?;
        let mut st = c.prepare(&format!(
            "SELECT m.id FROM {NOT_RELEASED}
             WHERE (coalesce(m.internal_date, 0), m.id) < (?1, ?2) AND {}
             ORDER BY coalesce(m.internal_date, 0) DESC, m.id DESC LIMIT ?3",
            iris_store::hostile_mail!()
        ))?;
        let mut page: Vec<i64> = st
            .query_map(params![date, id, i64::from(limit) + 1], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let more = page.len() > limit as usize;
        page.truncate(limit as usize);
        Ok(Ok(HeldList {
            count,
            messages: summaries(c, &page)?,
            next: page
                .last()
                .filter(|_| more)
                .map(|&row| format_id(Kind::Message, row)),
        }))
    })?
}

/// The summaries of the messages `ids`, in order. A message that the sync
/// marked gone after the search is left out.
pub(crate) fn summaries(c: &Connection, ids: &[i64]) -> rusqlite::Result<Vec<MessageSummary>> {
    let mut out = Vec::with_capacity(ids.len());
    for &id in ids {
        if let Some((summary, more)) = message_row(c, id)? {
            if !more.gone {
                out.push(summary);
            }
        }
    }
    Ok(out)
}

/// One message by its `m-` ID, also when it is gone.
pub fn message(store: &Store, id: &str) -> Result<Option<Message>> {
    let row = row_of(id, Kind::Message)?;
    Ok(store.read(|c| Ok(message_in(c, row)?))?)
}

/// The reasons that hold message `row` now: each mark of `hostile` that the
/// person did not release, `spam` for the label `SPAM` (also before the
/// engine sets the mark), `sender` for a `hostile` sender, and `check` while
/// the message waits for its link check. A reason that has no name here is
/// `other`, so the list is empty only when no gate of hostile mail
/// ([`iris_store::hostile_mail!`], [`iris_store::may_be_hostile!`]) holds the
/// message, or when the person released each mark that holds it.
fn holds(
    c: &Connection,
    row: i64,
    m: &Message,
    sender_kind: &str,
) -> rusqlite::Result<Vec<String>> {
    let (held, spam, check): (bool, bool, bool) = c
        .prepare_cached(concat!(
            "SELECT ",
            iris_store::hostile_mail!(),
            " OR ",
            iris_store::may_be_hostile!(),
            ", EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
                 WHERE ml.message_id = m.id AND l.provider_id = 'SPAM'),
               EXISTS (SELECT 1 FROM link_check lc WHERE lc.message_id = m.id)
             FROM message m WHERE m.id = ?1"
        ))?
        .query_row([row], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let mut all = m.hostile.clone();
    if spam && !all.iter().any(|mark| mark == "spam") {
        all.push("spam".into());
    }
    if sender_kind == "hostile" {
        all.push("sender".into());
    }
    if check {
        all.push("check".into());
    }
    if held && all.is_empty() {
        all.push("other".into());
    }
    all.retain(|reason| !m.released.contains(reason));
    Ok(all)
}

/// One message by its row ID, in the transaction of `c`.
pub(crate) fn message_in(c: &Connection, row: i64) -> rusqlite::Result<Option<Message>> {
    let Some((summary, mut more)) = message_row(c, row)? else {
        return Ok(None);
    };
    more.near_copy = near_copy(c, summary.from.address.as_deref())?;
    more.trusted_sender = trusted_sender(c, summary.from.address.as_deref())?;
    more.holds = holds(c, row, &more, &summary.sender_kind)?;
    // The same items as `GET /api/items/{id}` shows: none of hostile mail.
    let mut st = c.prepare_cached(concat!(
        "SELECT i.id, i.form FROM item_source s JOIN item i ON i.id = s.item_id
         WHERE s.message_id = ?1 AND i.status != 'gone' AND NOT ",
        iris_store::from_hostile_mail!("i"),
        " ORDER BY i.id"
    ))?;
    let items = st
        .query_map([row], |r| Ok(item_id(r.get(0)?, &r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Some(Message {
        summary,
        items: items.into_iter().flatten().collect(),
        ..more
    }))
}

/// The path of the raw source (RFC 5322) of one message, or `None` if the
/// message or its content file is not there. Iris does not have a mail with no
/// `fetched_at`: its old file can be damaged (spec 1 section 4.8).
pub fn raw(store: &Store, id: &str) -> Result<Option<PathBuf>> {
    let row = row_of(id, Kind::Message)?;
    let sha: Option<String> = store.read(|c| {
        Ok(c.query_row(
            "SELECT content_sha256 FROM message WHERE id = ?1 AND fetched_at IS NOT NULL",
            [row],
            |r| r.get(0),
        )
        .optional()?
        .flatten())
    })?;
    Ok(sha
        .and_then(|s| store.content_path(&s))
        .filter(|p| p.is_file()))
}

/// One item by its ID (`c-`, `v-`, `r-`, `f-` or `s-`), also when it is gone.
/// An item that comes from hostile mail is not there (issue 112).
pub fn item(store: &Store, id: &str) -> Result<Option<Value>> {
    let (kind, row) = parse_id(id).ok_or_else(|| bad_id(id))?;
    let form = FORMS
        .iter()
        .find(|(_, k)| *k == kind)
        .map(|(f, _)| *f)
        .ok_or_else(|| bad_id(id))?;
    Ok(store.read(|c| {
        Ok(c.query_row(
            &format!(
                "SELECT id, form, status, doc, {MATTER} FROM item
                 WHERE id = ?1 AND form = ?2 AND NOT {FROM_HOSTILE}"
            ),
            params![row, form],
            doc_of,
        )
        .optional()?)
    })?)
}

/// The items that match `filter`, newest first by the date of the origin
/// message, or of the latest message with `latest`. Items with the status
/// `gone` are left out, unless the filter asks for that status.
pub fn items(store: &Store, filter: &Filter, limit: u32) -> Result<Page> {
    if let Some(form) = filter.form {
        if !FORMS.iter().any(|(f, _)| *f == form) {
            return Err(Error::Query(format!("unknown form {form}")));
        }
    }
    if let Some(status) = filter.status {
        let known = STATUSES
            .iter()
            .filter(|(f, _)| filter.form.is_none_or(|form| form == *f))
            .any(|(_, list)| list.contains(&status));
        if !known {
            return Err(Error::Query(format!("unknown status {status}")));
        }
    }
    if let Some(kind) = filter.kind {
        if filter.form != Some("record") {
            return Err(Error::Query("type needs form=record".into()));
        }
        if !RECORD_TYPES.contains(&kind) {
            return Err(Error::Query(format!("unknown record type {kind}")));
        }
    }
    if filter.latest && filter.form != Some("conversation") {
        return Err(Error::Query("sort needs form=conversation".into()));
    }
    check_limit(limit)?;
    let before = match filter.before {
        // The cursor is an item ID of the form of the filter.
        Some(id) => match parse_id(id) {
            Some((kind, row))
                if FORMS
                    .iter()
                    .any(|(f, k)| *k == kind && filter.form.is_none_or(|form| form == *f)) =>
            {
                Some(row)
            }
            _ => return Err(bad_id(id)),
        },
        None => None,
    };
    Ok(store.read_snapshot(|c| items_in(c, filter, before, limit, None))?)
}

/// The page of [`items`] in the transaction `c`, for a filter that is valid.
/// `before` is the row of its cursor. With `words` (an FTS5 query of
/// [`iris_store::Query::words`], and the time of now), only the things that have them, and no
/// alert or code that is over: its mail is a result of the search too. An alert can still be
/// `active` some time after its end.
fn items_in(
    c: &Connection,
    filter: &Filter,
    before: Option<i64>,
    limit: u32,
    words: Option<(&str, i64)>,
) -> iris_store::Result<Page> {
    // Newest by the date of the origin message: the first sync fetches newest
    // first, so the row order is not the mail order.
    let date = |t: &str| {
        if filter.latest {
            format!("coalesce(unixepoch(json_extract({t}.doc, '$.latest.at'), 'subsec'), 0)")
        } else {
            mailed_sql(t)
        }
    };
    let (outer, inner) = (date("item"), date("i"));
    let found = match words {
        Some((_, now)) => format!(
            "id IN (SELECT rowid FROM thing_fts WHERE thing_fts MATCH ?6)
             AND (form != 'signal' OR status = 'active'
                  AND (json_extract(doc, '$.expires') IS NULL
                       OR unixepoch(json_extract(doc, '$.expires'), 'subsec') * 1000 > {now}))"
        ),
        None => "?6 IS NULL".into(),
    };
    let ids: Vec<i64> = c
        .prepare(&format!(
            "SELECT id FROM item
             WHERE {found}
               AND (?1 IS NULL OR form = ?1)
               AND (status = ?2 OR (?2 IS NULL AND status != 'gone'))
               AND (?3 IS NULL OR json_extract(doc, '$.type') = ?3)
               AND NOT {FROM_HOSTILE}
               AND (?4 IS NULL OR ({outer}, id) <
                    (SELECT {inner}, i.id FROM item i WHERE i.id = ?4))
             ORDER BY {outer} DESC, id DESC LIMIT ?5"
        ))?
        .query_map(
            params![
                filter.form,
                filter.status,
                filter.kind,
                before,
                limit + 1,
                words.map(|(w, _)| w)
            ],
            |r| r.get(0),
        )?
        .collect::<rusqlite::Result<_>>()?;
    page_of(c, &ids, limit)
}

/// The page of the items `ids`, in this order, in the transaction `c`. `ids` has
/// one item more than `limit` when there is a next page.
pub(crate) fn page_of(c: &Connection, ids: &[i64], limit: u32) -> iris_store::Result<Page> {
    let shown = &ids[..ids.len().min(limit as usize)];
    // One statement for all, because `ready` reads all items that need the
    // person one time for each statement.
    let mut st = c.prepare(&format!(
        "SELECT id, form, status, doc, {MATTER}, {ready}, {mailed} AS mailed, {original} AS original
         FROM item WHERE id IN (SELECT value FROM json_each(?1))",
        ready = ready_columns(c)?,
        mailed = mailed_sql("item"),
        original = original_sql()
    ))?;
    let mut rows = st
        .query_map([Value::from(shown).to_string()], |r| {
            // A pair has one form.
            let form: String = r.get("form")?;
            let original = r
                .get::<_, Option<i64>>("original")?
                .and_then(|row| item_id(row, &form));
            let row = (ready_doc_of(r)?, r.get::<_, i64>("mailed")?, original);
            Ok((r.get("id")?, row))
        })?
        .collect::<rusqlite::Result<BTreeMap<i64, _>>>()?;
    let mut page = Page::default();
    for (doc, mailed, original) in shown.iter().filter_map(|id| rows.remove(id)) {
        let id = doc["id"].as_str().unwrap_or_default().to_string();
        page.mailed.insert(id.clone(), rfc3339(mailed).into());
        if let Some(original) = original {
            let all = page.duplicates.entry(original).or_default();
            all.push(id.clone().into());
        }
        if ids.len() > shown.len() {
            page.next = Some(id);
        }
        page.items.push(doc);
    }
    Ok(page)
}

/// The row ID of the older item that the row `item` is a possible duplicate of, when the
/// person can see it.
pub(crate) fn original_sql() -> String {
    format!(
        "(SELECT o.id FROM item o WHERE o.id = item.duplicate_of
            AND o.status != 'gone' AND NOT {})",
        iris_store::from_hostile_mail!("o")
    )
}

/// The date of the origin message of the item row `t`, also when the message
/// left the mailbox (`gone_at`), or the time when Iris made the item when the
/// store does not have the message any more (milliseconds since the Unix epoch).
pub(crate) fn mailed_sql(t: &str) -> String {
    format!(
        "coalesce((SELECT m.internal_date FROM item_source s JOIN message m ON m.id = s.message_id
           WHERE s.item_id = {t}.id AND s.role = 'origin'), {t}.created_at)"
    )
}

/// The kind of the sender row of the `p-` ID at the JSON path `path` of the
/// item document `doc`. A sender with no row or no kind yet is a stranger.
/// A stranger that the person declined at the gate is `declined`.
pub(crate) fn kind_sql(doc: &str, path: &str) -> String {
    format!(
        "coalesce((SELECT CASE WHEN coalesce(kind, 'stranger') = 'stranger'
                                AND declined_at IS NOT NULL THEN 'declined' ELSE kind END
                   FROM sender WHERE id =
           CAST(substr(json_extract({doc}, '{path}'), 3) AS INTEGER)), 'stranger')"
    )
}

/// The first brief at the time `now` (milliseconds since the Unix epoch).
/// The names of the list sections of the brief, as in [`Brief`].
pub const SECTIONS: [&str; 6] = [
    "you_owe",
    "owed_to_you",
    "conversations",
    "feed",
    "signals",
    "strangers",
];

/// The condition of an item that the brief shows in its section: no `hide`
/// or `bundle` rule matches it (specification 2, section 6.4). An item with
/// no `attention` field yet counts as shown.
pub(crate) const SHOWN: &str =
    "coalesce(json_extract(doc, '$.attention.state'), 'shown') = 'shown'";

/// The filter and the order of each list section of the brief, in the
/// order of [`SECTIONS`]. Each filter leaves out hidden and bundled items.
pub(crate) fn section_sql(now: i64) -> [(String, String); 6] {
    base_sql(now).map(|(filter, order)| (format!("{} AND {SHOWN}", head(&filter)), order))
}

/// The filter of each record that the brief counts: not gone.
const RECORD: &str = concat!(
    "form = 'record' AND status != 'gone' AND NOT ",
    iris_store::from_hostile_mail!("item")
);

/// The filter of the items that need the person at the time `now`: the
/// items that the brief shows in You owe, Owed to you and Conversations
/// ([`section_sql`]: the head of each pair, attention `shown`, from no
/// hostile mail, and no item at the stranger gate). The thread summary
/// (issue 478) reads it for its candidates and for `ready`, so the two use
/// one rule.
pub fn needs_you_sql(now: i64) -> String {
    let [you_owe, owed, conversations, ..] = section_sql(now);
    format!("(({}) OR ({}) OR ({}))", you_owe.0, owed.0, conversations.0)
}

/// The filter of the head of each pair in the place `filter`: an item of the
/// place that is not a possible duplicate of an item of the same place
/// (specification 1, section 7.5). The attention of the head decides where
/// the pair goes, so a pair counts once in the brief, whatever the attention
/// of the duplicate. The inner `item` of the subquery is the original.
pub(crate) fn head(filter: &str) -> String {
    format!(
        "(({filter}) AND NOT (duplicate_of IS NOT NULL
             AND duplicate_of IN (SELECT id FROM item WHERE {filter})))"
    )
}

/// The places of the brief before the attention: the list sections, the
/// records and the items of declined senders. No item is in two places.
fn places(now: i64) -> Vec<String> {
    base_sql(now)
        .into_iter()
        .map(|(filter, _)| filter)
        .chain([RECORD.to_string(), declined_sql()])
        .collect()
}

/// The filter of the items that would wait at the stranger gate, but whose
/// strangers the person declined: an open commitment whose counterparty
/// (you owe) or owner (owed to you) is declined, or an active conversation
/// with a declined participant and no stranger that waits. These items are
/// the list of declined senders (specification 1, section 6.7), so each
/// declined sender with an item keeps "Ask again" and "Accept".
pub(crate) fn declined_list_sql() -> String {
    declined_with("1")
}

/// The items of [`declined_list_sql`] that are in no section of the brief:
/// a conversation with a known person is in Conversations (decision D30).
pub(crate) fn declined_sql() -> String {
    declined_with(&format!("NOT {}", participant_sql("= 'person'")))
}

/// [`declined_list_sql`] with the extra condition `talk` on a conversation.
fn declined_with(talk: &str) -> String {
    let counter = kind_sql("doc", "$.counterparty.sender");
    let owner = kind_sql("doc", "$.owner.sender");
    format!(
        "NOT {FROM_HOSTILE} AND ((form = 'commitment' AND status = 'open' AND (
             (json_extract(doc, '$.direction') = 'you_owe' AND {counter} = 'declined')
          OR (json_extract(doc, '$.direction') = 'owed_to_you' AND {owner} = 'declined')))
          OR (form = 'conversation' AND status = 'active'
              AND {} AND NOT {} AND {talk}))",
        participant_sql("= 'declined'"),
        participant_sql("= 'stranger'"),
    )
}

/// True when the conversation document `doc` has a participant sender whose
/// kind (as [`kind_sql`] gives it) matches `test`.
fn participant_sql(test: &str) -> String {
    format!(
        "EXISTS (SELECT 1 FROM json_each(doc, '$.participants') p
           WHERE json_extract(p.value, '$.kind') = 'sender'
             AND {} {test})",
        kind_sql("p.value", "$.sender")
    )
}

/// The filter of the head of each pair of the brief, in any place.
fn heads(now: i64) -> String {
    places(now)
        .iter()
        .map(|f| head(f.as_str()))
        .collect::<Vec<_>>()
        .join(" OR ")
}

/// The filter of each possible duplicate that goes with its original: an
/// item of the brief that is not a head.
pub(crate) fn tails(now: i64) -> String {
    let all = places(now)
        .iter()
        .map(|f| format!("({f})"))
        .collect::<Vec<_>>()
        .join(" OR ");
    format!("({all}) AND NOT ({})", heads(now))
}

/// The step of a recursive query from the item row `{of}.id` to each possible
/// duplicate of it that shows in the same row of the brief: `d` is that item.
/// `tails` is [`tails`]. A duplicate can have a duplicate too, and the row has
/// all of them. A page and "Done" on a bundle both use this step, so "Done"
/// takes no item that the page does not have.
fn twins_of(of: &str, tails: &str) -> String {
    format!(
        "JOIN item d ON d.duplicate_of = {of}.id
           AND EXISTS (SELECT 1 FROM item WHERE id = d.id AND ({tails}))"
    )
}

/// The filter and the order of the bundle of rule `rule`: newest first.
fn bundle_sql(now: i64, rule: u32) -> (String, String) {
    (
        format!(
            "({}) AND json_extract(doc, '$.attention.state') = 'bundled'
             AND json_extract(doc, '$.attention.rule') = {rule}",
            heads(now)
        ),
        "created_at DESC, id DESC".to_string(),
    )
}

/// The most letters that one "Done" on a bundle takes. The text of [`takes`] is then
/// at most about 10 KB.
pub const BUNDLE_DONE: usize = 1000;

/// The rows of the letters (`feed`) of the bundle of `rule`, in the order of the
/// bundle, at most [`BUNDLE_DONE`]. A possible duplicate shows in the row of its
/// original, so it comes with it. `only`: no letter that is not one of these.
pub(crate) fn letters_of_bundle(
    c: &rusqlite::Connection,
    rule: u32,
    only: Option<&[i64]>,
    now: i64,
) -> iris_store::Result<Vec<i64>> {
    let (filter, order) = bundle_sql(now, rule);
    let twins = twins_of("done", &tails(now));
    let mut st = c.prepare(&format!(
        "WITH RECURSIVE
           done(id, place) AS (
             SELECT id, place FROM
               (SELECT id, form, row_number() OVER (ORDER BY {order}) AS place FROM item WHERE {filter})
              WHERE form = 'feed'
             UNION
             SELECT d.id, done.place FROM done {twins})
         SELECT item.id FROM done JOIN item ON item.id = done.id
          WHERE item.form = 'feed' AND (?1 IS NULL OR item.id IN (SELECT value FROM json_each(?1)))
          ORDER BY done.place, done.id LIMIT {BUNDLE_DONE}"
    ))?;
    let only = only.map(|ids| serde_json::json!(ids).to_string());
    let ids = st.query_map([only], |r| r.get(0))?;
    Ok(ids.collect::<rusqlite::Result<_>>()?)
}

/// What "Done" takes of the bundle as it is now: a text that the client gives back
/// to [`crate::skip_bundle`]. So "Done" never takes a letter that came into the
/// bundle after the read, also not an older one that a change of the rules moved.
fn takes(c: &rusqlite::Connection, rule: u32, now: i64) -> iris_store::Result<String> {
    Ok(rows_text(&letters_of_bundle(c, rule, None, now)?))
}

/// Rows as the text of [`takes`]: `14,13,9`. No row is an empty text.
fn rows_text(ids: &[i64]) -> String {
    ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",")
}

/// The rows of a text of [`takes`], or `None` when it is no such text: it has a
/// number that is no row, more than [`BUNDLE_DONE`] rows, or other writing (`+1`,
/// `01`, a space). So each text that this takes is one that [`rows_text`] gives.
pub(crate) fn taken(text: &str) -> Option<Vec<i64>> {
    let ids: Vec<i64> = match text {
        "" => Vec::new(),
        _ => text
            .split(',')
            .take(BUNDLE_DONE + 1)
            .map(|n| n.parse().ok().filter(|id: &i64| *id > 0))
            .collect::<Option<_>>()?,
    };
    (ids.len() <= BUNDLE_DONE && rows_text(&ids) == text).then_some(ids)
}

/// The section name of the items that a `hide` rule leaves out of the brief.
pub const HIDDEN: &str = "hidden";

/// The filter and the order of the hidden items: newest first. Each item
/// has the rule and the reason in its `attention` field.
fn hidden_sql(now: i64) -> (String, String) {
    (
        format!(
            "({}) AND json_extract(doc, '$.attention.state') = 'hidden'",
            heads(now)
        ),
        "created_at DESC, id DESC".to_string(),
    )
}

/// The rule of a bundle section name: `bundle-3` is rule 3.
pub(crate) fn bundle_rule(name: &str) -> Option<u32> {
    let n = name.strip_prefix("bundle-")?;
    // Only the canonical form, so one bundle has one cursor name.
    n.parse().ok().filter(|r: &u32| r.to_string() == n)
}

/// The filter and the order of each list section of the brief, with no
/// attention condition.
fn base_sql(now: i64) -> [(String, String); 6] {
    sections_of(now).map(|(filter, order)| (format!("({filter}) AND NOT {FROM_HOSTILE}"), order))
}

/// The SQL condition "item `item` comes from hostile mail". Each read of
/// items in this file leaves such an item out (issue 112).
pub(crate) const FROM_HOSTILE: &str = iris_store::from_hostile_mail!("item");

/// When a commitment is due. Times are compared as instants: RFC 3339 text with
/// an offset does not sort in time order. A date with no time is midnight UTC.
pub(crate) const DUE: &str =
    "unixepoch(coalesce(json_extract(doc, '$.due.at'), json_extract(doc, '$.due.date')), 'subsec')";

/// [`base_sql`] with no hostile condition.
fn sections_of(now: i64) -> [(String, String); 6] {
    let counter = kind_sql("doc", "$.counterparty.sender");
    let owner = kind_sql("doc", "$.owner.sender");
    let known = "IN ('person', 'service')";
    let stranger_participant = participant_sql("= 'stranger'");
    let commitment = "form = 'commitment' AND status = 'open'";
    let due = DUE;
    let you_owe = (
        format!(
            "{commitment} AND json_extract(doc, '$.direction') = 'you_owe' AND {counter} {known}"
        ),
        format!("{due} IS NULL, {due}, created_at, id"),
    );
    let owed = (
        format!(
            "{commitment} AND json_extract(doc, '$.direction') = 'owed_to_you' AND {owner} {known}"
        ),
        "created_at, id".to_string(),
    );
    let conversations = (
        // A conversation with a stranger is only in `strangers` (dk, 2026-11-16).
        // A conversation with a declined stranger is in no section, unless a
        // known person is in it too (decision D30, issue 264).
        format!(
            "form = 'conversation' AND status = 'active'
             AND (json_extract(doc, '$.new') > 0 OR json_extract(doc, '$.your_turn') = 1)
             AND NOT {stranger_participant} AND NOT ({} AND NOT {})",
            participant_sql("= 'declined'"),
            participant_sql("= 'person'")
        ),
        "unixepoch(json_extract(doc, '$.latest.at'), 'subsec') DESC, id DESC".to_string(),
    );
    // Group by the address of the sender row of the publisher (the address of
    // the document when there is no row), then by the sender ID.
    let feed = (
        "form = 'feed' AND status = 'new'".to_string(),
        "coalesce((SELECT address FROM sender WHERE id =
            CAST(substr(json_extract(doc, '$.publisher.sender'), 3) AS INTEGER)),
            json_extract(doc, '$.publisher.address')),
         json_extract(doc, '$.publisher.sender'),
         unixepoch(json_extract(doc, '$.published'), 'subsec') DESC, id DESC"
            .to_string(),
    );
    let signals = (
        format!(
            "form = 'signal' AND status = 'active'
             AND unixepoch(json_extract(doc, '$.expires'), 'subsec') * 1000 > {now}"
        ),
        "unixepoch(json_extract(doc, '$.expires'), 'subsec'), id".to_string(),
    );
    let strangers = (
        format!(
            "(({commitment} AND (
                 (json_extract(doc, '$.direction') = 'you_owe' AND {counter} = 'stranger')
              OR (json_extract(doc, '$.direction') = 'owed_to_you' AND {owner} = 'stranger')))
              OR (form = 'conversation' AND status = 'active' AND {stranger_participant}))"
        ),
        "created_at DESC, id DESC".to_string(),
    );
    [you_owe, owed, conversations, feed, signals, strangers]
}

/// The `next` value of a page of section `name`: the name and the sort keys
/// of the last item of the page, as hexadecimal text of a JSON array.
pub(crate) fn encode_cursor(name: &str, keys: &[SqlValue]) -> String {
    let list: Vec<Value> = std::iter::once(Value::from(name))
        .chain(keys.iter().map(|k| match k {
            SqlValue::Integer(n) => (*n).into(),
            SqlValue::Real(x) => (*x).into(),
            SqlValue::Text(t) => t.clone().into(),
            SqlValue::Null | SqlValue::Blob(_) => Value::Null,
        }))
        .collect();
    Value::from(list)
        .to_string()
        .bytes()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The sort keys in an `after` value. A value that is empty, or that is not
/// a cursor of section `name` with `count` keys, gives [`Error::Query`].
pub(crate) fn decode_cursor(token: &str, name: &str, count: usize) -> Result<Vec<SqlValue>> {
    let bad = || Error::Query(format!("after {token} is not the next value of a page"));
    if token.is_empty() || !token.len().is_multiple_of(2) || !token.is_ascii() {
        return Err(bad());
    }
    let bytes = (0..token.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&token[i..i + 2], 16))
        .collect::<std::result::Result<Vec<u8>, _>>()
        .map_err(|_| bad())?;
    let list: Vec<Value> = serde_json::from_slice(&bytes).map_err(|_| bad())?;
    if list.len() != count + 1 || list[0] != name {
        return Err(bad());
    }
    list.into_iter()
        .skip(1)
        .map(|v| match v {
            Value::Null => Ok(SqlValue::Null),
            Value::String(t) => Ok(SqlValue::Text(t)),
            Value::Number(n) => match (n.as_i64(), n.as_f64()) {
                (Some(i), _) => Ok(SqlValue::Integer(i)),
                (None, Some(x)) => Ok(SqlValue::Real(x)),
                _ => Err(bad()),
            },
            _ => Err(bad()),
        })
        .collect()
}

/// The terms of an `ORDER BY` list: each expression, and true for `DESC`.
/// A comma inside parentheses is part of its term.
fn sort_keys(order: &str) -> Vec<(String, bool)> {
    let (mut keys, mut depth, mut start) = (Vec::new(), 0, 0);
    let mut push = |term: &str| {
        let term = term.trim();
        keys.push(match term.strip_suffix(" DESC") {
            Some(k) => (k.trim().to_string(), true),
            None => (term.to_string(), false),
        });
    };
    for (i, ch) in order.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' if depth == 0 => {
                push(&order[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    push(&order[start..]);
    keys
}

/// A condition true for a row that sorts after the row whose sort keys are
/// the parameters `?1`, `?2`, ... In SQLite, NULL sorts first with `ASC`
/// and last with `DESC`.
fn seek_sql(keys: &[(String, bool)]) -> String {
    (0..keys.len())
        .map(|i| {
            let mut terms: Vec<String> = keys[..i]
                .iter()
                .enumerate()
                .map(|(j, (k, _))| format!("({k}) IS ?{}", j + 1))
                .collect();
            let (k, desc) = &keys[i];
            let n = i + 1;
            terms.push(if *desc {
                format!("(({k}) IS NULL AND ?{n} IS NOT NULL OR ({k}) < ?{n})")
            } else {
                format!("(?{n} IS NULL AND ({k}) IS NOT NULL OR ({k}) > ?{n})")
            });
            format!("({})", terms.join(" AND "))
        })
        .collect::<Vec<_>>()
        .join(" OR ")
}

/// One page of a list section of the brief: `limit` items after the sort
/// keys `after` (from the start with `None`), in the order of the brief. Also
/// gives the sort keys of each item of the page.
fn read_section(
    c: &Connection,
    (shown, order): &(String, String),
    tails: &str,
    limit: u32,
    after: Option<&[SqlValue]>,
) -> iris_store::Result<(Section, Vec<Vec<SqlValue>>)> {
    let count = c.query_row(
        &format!("SELECT count(*) FROM item WHERE {shown}"),
        [],
        |r| r.get(0),
    )?;
    // Seek past the sort keys of the last item of the page before, so SQLite
    // keeps only `limit` rows in its sort. An item whose key moves across
    // these keys between two pages can show twice or not show.
    let keys = sort_keys(order);
    let list = keys
        .iter()
        .map(|(k, _)| k.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    let seek = after.map_or_else(|| "1".to_string(), |_| seek_sql(&keys));
    let mut st = c.prepare(&format!(
        "SELECT id, form, status, doc, {list}, {MATTER}, {} FROM item
         WHERE ({shown}) AND ({seek})
         ORDER BY {order} LIMIT {limit}",
        ready_columns(c)?
    ))?;
    let (items, page_keys): (Vec<_>, Vec<_>) = st
        .query_map(rusqlite::params_from_iter(after.unwrap_or_default()), |r| {
            let row_keys = (4..4 + keys.len())
                .map(|i| r.get::<_, SqlValue>(i))
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok((ready_doc_of(r)?, row_keys))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .unzip();
    let mut mailed = serde_json::Map::new();
    let mut st = c.prepare(&format!(
        "SELECT {} FROM item WHERE id = ?1 AND form = 'signal'",
        mailed_sql("item")
    ))?;
    for id in items.iter().filter_map(|doc| doc["id"].as_str()) {
        let Some((_, row)) = parse_id(id) else {
            continue;
        };
        if let Some(at) = st.query_row([row], |r| r.get(0)).optional()? {
            mailed.insert(id.to_string(), rfc3339(at).into());
        }
    }
    let mut duplicates = serde_json::Map::new();
    // A possible duplicate whose original is in the same place shows with
    // the original, not as a line of its own.
    let mut st = c.prepare(&format!(
        "WITH RECURSIVE twin(id) AS (VALUES (?1) UNION SELECT d.id FROM twin {})
         SELECT id, form FROM item WHERE id IN (SELECT id FROM twin) AND id != ?1 ORDER BY id",
        twins_of("twin", tails)
    ))?;
    for doc in &items {
        let Some(id) = doc["id"].as_str() else {
            continue;
        };
        let Some((_, row)) = parse_id(id) else {
            continue;
        };
        let dups: Vec<Value> = st
            .query_map([row], |r| Ok(item_id(r.get(0)?, &r.get::<_, String>(1)?)))?
            .filter_map(|d| d.transpose())
            .map(|d| d.map(Value::String))
            .collect::<rusqlite::Result<_>>()?;
        if !dups.is_empty() {
            duplicates.insert(id.to_string(), dups.into());
        }
    }
    Ok((
        Section {
            count,
            items,
            duplicates,
            mailed,
        },
        page_keys,
    ))
}

/// The count of each record type of the records that match `filter`.
fn count_records(
    c: &Connection,
    filter: &str,
) -> iris_store::Result<serde_json::Map<String, Value>> {
    let mut records = serde_json::Map::new();
    let mut st = c.prepare(&format!(
        "SELECT json_extract(doc, '$.type'), count(*) FROM item
         WHERE {filter}
         GROUP BY 1 ORDER BY 1"
    ))?;
    for row in st.query_map([], |r| {
        Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?))
    })? {
        let (kind, n) = row?;
        records.insert(kind.unwrap_or_else(|| "other".into()), n.into());
    }
    Ok(records)
}

/// The count of each record type that is not gone, also of the records
/// that a rule hides or bundles: the counts of the Records view. Its tables
/// come from [`items`], which gives each record of a possible duplicate pair,
/// so each one counts here.
pub fn records(store: &Store) -> Result<serde_json::Map<String, Value>> {
    Ok(store.read(|c| count_records(c, RECORD))?)
}

pub fn brief(store: &Store, now: i64) -> Result<Brief> {
    let [you_owe, owed, conversations, feed, signals, strangers] = section_sql(now);
    let tails = tails(now);
    let brief = store.read_snapshot(|c| {
        let section =
            |sql: &(String, String)| read_section(c, sql, &tails, MAX_LIMIT, None).map(|(s, _)| s);
        // A possible duplicate pair counts once (specification 1, section 7.5).
        let records = count_records(c, &format!("{} AND {SHOWN}", head(RECORD)))?;
        // The same mails as in `held`, so that the brief never leads to an
        // empty list.
        let hostile = c.query_row(
            &format!(
                "SELECT count(*) FROM {NOT_RELEASED} WHERE m.internal_date >= ?1 AND {}",
                iris_store::hostile_mail!()
            ),
            [now - 7 * DAY_MS],
            |r| r.get(0),
        )?;
        let not_understood = c.query_row(
            "SELECT count(*) FROM message
             WHERE gone_at IS NULL AND understood_at IS NULL AND tries >= 3",
            [],
            |r| r.get(0),
        )?;
        let oldest_fetched = c
            .query_row(
                "SELECT min(internal_date) FROM message
                 WHERE fetched_at IS NOT NULL AND gone_at IS NULL",
                [],
                |r| r.get::<_, Option<i64>>(0),
            )?
            .map(rfc3339);
        // The same filter as the list of `/api/brief/hidden`.
        let hidden = c.query_row(
            &format!("SELECT count(*) FROM item WHERE {}", hidden_sql(now).0),
            [],
            |r| r.get(0),
        )?;
        let bundles = bundles(c, now, &tails)?;
        let by_rule = verb_counts(c, BY_RULE)?;
        let talks = not_later(c, now, conversations)?;
        let owe = section(&you_owe)?;
        let gate = crate::gate::read_gate(c, now, false, crate::gate::GATE_IN_BRIEF, None)?;
        Ok(Brief {
            waits: waits(c, now, (owe.count, gate.count), (&you_owe.0, &talks.0))?,
            you_owe: owe,
            owed_to_you: section(&owed)?,
            conversations: section(&talks)?,
            records,
            feed: section(&feed)?,
            signals: section(&signals)?,
            strangers: section(&strangers)?,
            gate,
            declined: crate::gate::count_gate(c, now, true)?,
            hostile,
            not_understood,
            unconfirmed: crate::ledger::unconfirmed(c)?,
            oldest_fetched,
            proposal: Some(verb_counts(
                c,
                &format!(
                    "{TRIAGE_OPEN} AND {}",
                    crate::later::not_away("cs", "c.id", &iris_store::today(c, now)?)
                ),
            )?),
            handled: Handled {
                count: hidden + by_rule.count,
                verbs: by_rule.verbs,
                today: changed_today(c, now)?,
            },
            bundles,
            hidden,
            review: crate::review::review_counts(c, now)?,
            later: crate::later::in_brief(c, now)?,
        })
    })?;
    Ok(brief)
}

/// How many rows the brief of a client has for the things that a mail brings:
/// each item of `you_owe`, each sender at the gate, and each conversation, notice
/// and arrived watch whose mail thread has no row yet. A client reads at most 200
/// of each, so it cannot count the others itself: two of them can be about one
/// thread. A thread has a row when it is the origin of an item of `you_owe` or of
/// one of the [`crate::gate::GATE_ITEMS`] items that the gate gives for a sender,
/// or when it has a conversation. A mail of another thread can change an item, and
/// that thread keeps its own row. After that, each mail
/// with a notice or a watch is one row, so two mails of one thread are two rows. Of a mail that is gone, each one is a row: the
/// lists give no mail for them, so a client cannot know that two had the same one.
/// `promised` and `senders` are the counts of the first two, `owe` and `talks`
/// the filters of the sections.
fn waits(
    c: &Connection,
    now: i64,
    (promised, senders): (i64, i64),
    (owe, talks): (&str, &str),
) -> iris_store::Result<i64> {
    let today = iris_store::today(c, now)?;
    let gate = crate::gate::given_items_sql(c, now)?;
    let watch = format!(
        "{} AND {}",
        iris_store::ARRIVED,
        crate::later::not_away("w", "watch.id", &today)
    );
    let notice = iris_policy::notice::OPEN;
    let others: i64 = c.query_row(
        &format!(
            "WITH {gate},
             taken(thread) AS MATERIALIZED (
               SELECT json_extract(s.value, '$.thread')
                 FROM (SELECT doc FROM item WHERE {owe} UNION ALL SELECT doc FROM given) i,
                      json_each(i.doc, '$.sources') s
                WHERE json_extract(s.value, '$.role') = 'origin'),
             talk(thread) AS MATERIALIZED (
               SELECT DISTINCT coalesce(json_extract(doc, '$.thread'), 'v-' || id)
                 FROM item WHERE {talks}),
             came(message) AS (
               SELECT message_id FROM notice WHERE {notice} AND message_id IS NOT NULL
               UNION SELECT message_id FROM watch WHERE {watch}),
             gone(message) AS (
               SELECT message_id FROM notice WHERE {notice} AND job_event_id IS NULL
               UNION ALL SELECT message_id FROM watch WHERE {watch})
             SELECT (SELECT count(*) FROM talk WHERE NOT EXISTS (SELECT 1 FROM taken t WHERE t.thread = talk.thread))
                  + (SELECT count(*) FROM came JOIN message m ON m.id = came.message
                      WHERE m.gone_at IS NULL
                        AND NOT EXISTS (SELECT 1 FROM taken t WHERE t.thread = 't-' || m.thread_id)
                        AND NOT EXISTS (SELECT 1 FROM talk t WHERE t.thread = 't-' || m.thread_id))
                  + (SELECT count(*) FROM gone LEFT JOIN message m ON m.id = gone.message
                      WHERE m.id IS NULL OR m.gone_at IS NOT NULL)"
        ),
        [],
        |r| r.get(0),
    )?;
    Ok(promised + senders + others)
}

/// The bundles of the brief at the time `now`: one for each `bundle` rule that has an
/// item. `tails` is [`tails`].
fn bundles(c: &Connection, now: i64, tails: &str) -> iris_store::Result<Vec<Bundle>> {
    let mut bundles = Vec::new();
    each_bundle(c, now, tails, &bundle_rules(c, now)?, |bundle| {
        bundles.push(bundle);
        Ok(())
    })?;
    Ok(bundles)
}

/// The rules that have a bundle at the time `now`, in the order of the bundles.
pub(crate) fn bundle_rules(c: &Connection, now: i64) -> iris_store::Result<Vec<u32>> {
    Ok(c.prepare(&format!(
        "SELECT DISTINCT json_extract(doc, '$.attention.rule') FROM item
             WHERE ({}) AND json_extract(doc, '$.attention.state') = 'bundled'
               AND json_extract(doc, '$.attention.rule') IS NOT NULL
             ORDER BY 1",
        heads(now)
    ))?
    .query_map([], |r| r.get(0))?
    .collect::<rusqlite::Result<_>>()?)
}

/// Give the bundle of each of `rules` to `f`, one at a time: a policy can have many rules.
pub(crate) fn each_bundle(
    c: &Connection,
    now: i64,
    tails: &str,
    rules: &[u32],
    mut f: impl FnMut(Bundle) -> iris_store::Result<()>,
) -> iris_store::Result<()> {
    let policy = iris_policy::active(c)?.policy;
    for &rule in rules {
        let (section, _) = read_section(c, &bundle_sql(now, rule), tails, BUNDLE_ITEMS, None)?;
        f(Bundle {
            rule,
            name: rule_name(&policy, rule),
            takes: takes(c, rule, now)?,
            section,
        })?;
    }
    Ok(())
}

/// A text that changes when something goes into a bundle of `rules`, leaves it or goes to
/// another one. `count` and [`takes`] do not show it when a letter after the first
/// [`BUNDLE_DONE`] goes away and a different one comes. The text is a hash, so the memory for it does not
/// grow with the bundles. It has a letter also when only the shelf `new` of
/// [`crate::lists`] leaves it out.
pub(crate) fn grouped(c: &Connection, now: i64, rules: &[u32]) -> iris_store::Result<String> {
    let rules = rules.iter().map(u32::to_string).collect::<Vec<_>>();
    let mut st = c.prepare(&format!(
        "SELECT id, json_extract(doc, '$.attention.rule') FROM item
         WHERE ({} OR form = 'feed' AND status = 'new') AND NOT {FROM_HOSTILE}
           AND json_extract(doc, '$.attention.state') = 'bundled'
           AND json_extract(doc, '$.attention.rule') IN ({}) ORDER BY id",
        heads(now),
        rules.join(", ")
    ))?;
    let mut rows = st.query([])?;
    let mut hash = DefaultHasher::new();
    while let Some(r) = rows.next()? {
        (r.get::<_, i64>(0)?, r.get::<_, i64>(1)?).hash(&mut hash);
    }
    Ok(format!("{:016x}", hash.finish()))
}

/// The section `sql` of the conversations with no conversation that the
/// person set aside until a later day (card R6-41). [`needs_you_sql`] keeps
/// these conversations, so a summary stays ready for Later.
fn not_later(
    c: &Connection,
    now: i64,
    (filter, order): (String, String),
) -> iris_store::Result<(String, String)> {
    let today = iris_store::today(c, now)?;
    let shown = crate::later::not_away("v", "item.id", &today);
    Ok((format!("({filter}) AND {shown}"), order))
}

/// One page of a list section of the brief.
#[derive(Debug, Serialize, PartialEq)]
pub struct SectionPage {
    #[serde(flatten)]
    pub section: Section,
    /// The `after` value of the next page: an encoded cursor (see
    /// `encode_cursor`) with the section name and the sort keys of the
    /// last item, not an item ID. `None` on the last page.
    pub next: Option<String>,
    /// Only on a page of a bundle.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bundle: Option<BundleState>,
}

/// A bundle, also when nothing is in it.
#[derive(Debug, Serialize, PartialEq)]
pub struct BundleState {
    /// The name of its rule, as in [`Bundle`].
    pub name: String,
    /// The changeset of the last `skip` of the bundle, while the person can
    /// take it back.
    pub undo: Option<String>,
    /// As in [`Bundle`].
    pub takes: String,
}

/// The name of the rule `rule`, or `Rule <id>` when the policy has no such rule.
fn rule_name(policy: &iris_policy::Policy, rule: u32) -> String {
    policy
        .rules
        .iter()
        .find(|r| r.id == rule)
        .map_or_else(|| format!("Rule {rule}"), |r| r.name.clone())
}

/// One page of the list section `name` (one of [`SECTIONS`], or
/// `bundle-<rule>` for the bundle of a rule) of the brief at the time `now`,
/// with the same filter and order as [`brief`]. `after` is the `next`
/// value of the page before: an encoded cursor with the section name and
/// the sort keys of its last item, not an item ID. The page starts after
/// these keys in the order, also when that item left the section. An
/// `after` that is not a cursor of section `name` gives [`Error::Query`].
pub fn brief_section(
    store: &Store,
    now: i64,
    name: &str,
    limit: u32,
    after: Option<&str>,
) -> Result<Option<SectionPage>> {
    check_limit(limit)?;
    let sql = match (SECTIONS.iter().position(|n| *n == name), bundle_rule(name)) {
        (Some(index), _) => section_sql(now)[index].clone(),
        (None, Some(rule)) => bundle_sql(now, rule),
        (None, None) if name == HIDDEN => hidden_sql(now),
        (None, None) => return Ok(None),
    };
    let after = after
        .map(|token| decode_cursor(token, name, sort_keys(&sql.1).len()))
        .transpose()?;
    let rule = bundle_rule(name);
    let read = store.read_snapshot(|c| {
        let sql = match name {
            "conversations" => &not_later(c, now, sql.clone())?,
            _ => &sql,
        };
        let page = read_section(c, sql, &tails(now), limit + 1, after.as_deref())?;
        let Some(r) = rule else {
            return Ok(Some((page, None)));
        };
        let policy = iris_policy::active(c)?.policy;
        // A bundle is there while the active policy has its `bundle` rule,
        // or while an item is in it (until the next attention refresh).
        let of_policy = policy
            .rules
            .iter()
            .any(|x| x.id == r && x.effect == iris_policy::Effect::Bundle);
        if page.0.count == 0 && !of_policy {
            return Ok(None);
        }
        let state = BundleState {
            name: rule_name(&policy, r),
            undo: crate::verbs::bundle_done(c, r)?,
            takes: takes(c, r, now)?,
        };
        Ok(Some((page, Some(state))))
    })?;
    let Some(((mut section, mut page_keys), bundle)) = read else {
        return Ok(None);
    };
    let more = section.items.len() > limit as usize;
    section.items.truncate(limit as usize);
    page_keys.truncate(limit as usize);
    let shown: Vec<&str> = section
        .items
        .iter()
        .filter_map(|d| d["id"].as_str())
        .collect();
    // The page read one item more than `limit`. Each map has only the items of the page.
    let in_page = |k: &String, _: &mut Value| shown.contains(&k.as_str());
    section.duplicates.retain(in_page);
    section.mailed.retain(in_page);
    let next = more
        .then(|| page_keys.last().map(|k| encode_cursor(name, k)))
        .flatten();
    Ok(Some(SectionPage {
        section,
        next,
        bundle,
    }))
}

/// True if the message has the label `SENT`: the owner sent it.
pub(crate) fn is_sent(c: &Connection, message: i64) -> rusqlite::Result<bool> {
    c.query_row(
        "SELECT EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
                         WHERE ml.message_id = ?1 AND l.provider_id = 'SENT')",
        [message],
        |r| r.get(0),
    )
}

/// The kind of the sender row of an address, as SQL: `stranger` for a row with
/// no kind, and no row with no sender row. Rows can differ only in case: the
/// most cautious kind wins. Each face asks this one query, so a mail and the
/// thing that it made show the same face. It uses the index
/// `sender_address_nocase`.
macro_rules! sender_kind_of {
    ($address:literal) => {
        concat!(
            "SELECT coalesce(kind, 'stranger') AS k FROM sender WHERE address = ",
            $address,
            " COLLATE NOCASE
             ORDER BY CASE k WHEN 'hostile' THEN 0 WHEN 'stranger' THEN 1
                      WHEN 'service' THEN 2 WHEN 'person' THEN 3 ELSE 4 END
             LIMIT 1"
        )
    };
}

/// The kind of the sender row of `address` ([`sender_kind_of`]), or `stranger`
/// with no row. Each mail of a list asks this.
fn sender_kind(c: &Connection, address: Option<&str>) -> rusqlite::Result<String> {
    let Some(address) = address else {
        return Ok("stranger".into());
    };
    let kind: Option<String> = c
        .prepare_cached(sender_kind_of!("?1"))?
        .query_row([address], |r| r.get(0))
        .optional()?;
    Ok(kind.unwrap_or_else(|| "stranger".into()))
}

/// The trust offer of `address`: the row of [`sender_kind`] (the most
/// cautious kind, then the lowest ID) when it has the kind `hostile` from
/// the engine with a near-copy basis. The near-copy rule is the only engine
/// rule that gives `hostile`. So the offer is always for the row that makes
/// the mail hostile.
fn near_copy(c: &Connection, address: Option<&str>) -> rusqlite::Result<Option<NearCopy>> {
    let Some(address) = address else {
        return Ok(None);
    };
    let row: Option<(i64, Option<String>, bool, Option<String>)> = c
        .query_row(
            "SELECT id, kind, decided_by IS 'person', basis FROM sender
              WHERE address = ?1 COLLATE NOCASE
              ORDER BY CASE coalesce(kind, 'stranger') WHEN 'hostile' THEN 0 WHEN 'stranger' THEN 1
                       WHEN 'service' THEN 2 WHEN 'person' THEN 3 ELSE 4 END, id
              LIMIT 1",
            [address],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    Ok(row.and_then(|(id, kind, by_person, basis)| {
        let of = basis?.strip_prefix("near copy of ")?.to_string();
        (kind.as_deref() == Some("hostile") && !by_person).then(|| NearCopy {
            sender: format_id(Kind::Sender, id),
            of,
        })
    }))
}

/// The trusted row of `address` in any case, with the lowest ID.
fn trusted_sender(c: &Connection, address: Option<&str>) -> rusqlite::Result<Option<String>> {
    let Some(address) = address else {
        return Ok(None);
    };
    c.query_row(
        "SELECT id FROM sender WHERE address = ?1 COLLATE NOCASE
            AND kind = 'person' AND decided_by = 'person' AND basis = ?2
          ORDER BY id LIMIT 1",
        rusqlite::params![address, iris_senders::gate::TRUSTED],
        |r| Ok(format_id(Kind::Sender, r.get(0)?)),
    )
    .optional()
}

/// The summary of message `row`, and the other fields of [`Message`]
/// with no summary and no items.
pub(crate) fn message_row(
    c: &Connection,
    row: i64,
) -> rusqlite::Result<Option<(MessageSummary, Message)>> {
    let found = c
        .query_row(
            "SELECT m.thread_id, coalesce(h.date, m.internal_date), h.from_name, h.from_addr,
                    h.subject, h.to_addrs, h.cc_addrs, b.text, m.gone_at IS NOT NULL, m.hostile,
                    m.released, m.gone_at IS NULL AND m.understood_at IS NULL,
                    m.internal_date, m.account_id
             FROM message m LEFT JOIN header h ON h.message_id = m.id
             LEFT JOIN body b ON b.message_id = m.id WHERE m.id = ?1",
            [row],
            |r| {
                let hostile: Option<String> = r.get(9)?;
                let released: Option<String> = r.get(10)?;
                Ok((
                    MessageSummary {
                        id: format_id(Kind::Message, row),
                        thread: format_id(Kind::Thread, r.get(0)?),
                        date: r.get::<_, Option<i64>>(1)?.map(rfc3339),
                        received: r.get::<_, Option<i64>>(12)?.map(rfc3339),
                        from: Address {
                            name: r.get(2)?,
                            address: r.get(3)?,
                        },
                        subject: r.get(4)?,
                        labels: Vec::new(),
                        sender_kind: String::new(),
                    },
                    Message {
                        summary: empty_summary(),
                        account: format_id(Kind::Account, r.get(13)?),
                        to: r.get(5)?,
                        cc: r.get(6)?,
                        text: r.get(7)?,
                        gone: r.get(8)?,
                        reading: r.get(11)?,
                        hostile: hostile
                            .and_then(|h| serde_json::from_str(&h).ok())
                            .unwrap_or_default(),
                        holds: Vec::new(),
                        near_copy: None,
                        released: released
                            .and_then(|h| serde_json::from_str(&h).ok())
                            .unwrap_or_default(),
                        trusted_sender: None,
                        items: Vec::new(),
                    },
                ))
            },
        )
        .optional()?;
    let Some((mut summary, more)) = found else {
        return Ok(None);
    };
    let mut st = c.prepare_cached(
        "SELECT l.name FROM message_label ml JOIN label l ON l.id = ml.label_id
         WHERE ml.message_id = ?1 ORDER BY l.kind, l.name",
    )?;
    summary.labels = st
        .query_map([row], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    summary.sender_kind = sender_kind(c, summary.from.address.as_deref())?;
    Ok(Some((summary, more)))
}

fn empty_summary() -> MessageSummary {
    MessageSummary {
        id: String::new(),
        thread: String::new(),
        date: None,
        received: None,
        from: Address {
            name: None,
            address: None,
        },
        subject: None,
        labels: Vec::new(),
        sender_kind: String::new(),
    }
}

/// The columns `matter`, `account` and `service` of an item row: the row ID of
/// the confirmed matter that keeps the item, or NULL, the row ID of the
/// account of the item, and if the other side of a commitment or of a
/// conversation is a company or a service now (the kind of its address, as
/// for a mail: [`sender_kind_of`]).
/// The other side of a conversation is the sender of the newest mail, or the
/// first other participant when the owner wrote that mail. The query must name
/// the table `item`.
pub(crate) const MATTER: &str = concat!(
    "(SELECT mi.matter_id FROM matter_item mi
      JOIN matter m ON m.id = mi.matter_id
     WHERE mi.item_id = item.id AND mi.kept = 1 AND m.status = 'confirmed') AS matter,
     item.account_id AS account,
     EXISTS (SELECT 1 FROM sender o WHERE (",
    sender_kind_of!("o.address"),
    ") = 'service' AND o.id = CAST(substr(CASE item.form
       WHEN 'commitment' THEN coalesce(json_extract(item.doc, '$.counterparty.sender'),
                                       json_extract(item.doc, '$.owner.sender'))
       WHEN 'conversation' THEN coalesce(json_extract(item.doc, '$.latest.from.sender'),
         (SELECT json_extract(p.value, '$.sender') FROM json_each(item.doc, '$.participants') p
           WHERE json_extract(p.value, '$.kind') = 'sender' ORDER BY p.key LIMIT 1))
       END, 3) AS INTEGER)) AS service"
);

/// The SQL of the thread of the origin message of the outer `item` row.
const ORIGIN_THREAD: &str =
    "SELECT om.thread_id FROM item_source os JOIN message om ON om.id = os.message_id
     WHERE os.item_id = item.id AND os.role = 'origin'";

/// The columns `ready_draft` and `ready_summary` of an item row.
/// `ready_draft` is true when the thread of the mail that made the item has
/// a reply draft that the person can use now (card R3-09,
/// [`iris_voice::ready_item_sql`]). A nudge (card R3-07) marks only the
/// commitments of its key, at the time of this read. `ready_summary` is
/// true when the item needs the person ([`needs_you_sql`]) and the thread
/// of its origin has a summary that is ready (issue 478,
/// [`iris_summary::ready_sql`]). So an item at the stranger gate never
/// shows a summary.
pub(crate) fn ready_columns(c: &Connection) -> iris_store::Result<String> {
    let now = crate::now_ms();
    // `today` gives `YYYY-MM-DD`, so the quoted literal is safe.
    let today = format!("'{}'", iris_store::today(c, now)?);
    Ok(format!(
        "{} AS ready_draft, {} AS ready_summary",
        iris_voice::ready_item_sql(ORIGIN_THREAD, "item.id", (&now.to_string(), &today)),
        summary_sql(now)
    ))
}

/// The condition of a ready summary on the outer `item` row at the time
/// `now`. The inner `item` of the subquery hides the outer one, so the
/// filter of [`needs_you_sql`] reads the same row by its ID, with no
/// ambiguous column in a join.
fn summary_sql(now: i64) -> String {
    format!(
        "(item.id IN (SELECT id FROM item WHERE {}) AND {})",
        needs_you_sql(now),
        iris_summary::ready_sql(ORIGIN_THREAD)
    )
}

/// As [`doc_of`], with `ready` from the columns [`ready_columns`] of the
/// row. Each list whose items show as brief lines (the sections and the
/// gate) reads its items with this function, so a prepared draft or summary
/// shows on each. The lists: the sections and bundles of the brief, the
/// gate, and the lists of one form (`/api/items`).
pub(crate) fn ready_doc_of(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    let mut doc = doc_of(r)?;
    ready_into(r, &mut doc)?;
    Ok(doc)
}

/// Sets `ready` of `doc` from the columns [`ready_columns`] of the row `r`.
/// The members of a matter use it too (issue #1015).
pub(crate) fn ready_into(r: &rusqlite::Row, doc: &mut Value) -> rusqlite::Result<()> {
    let ready: Vec<&str> = [("ready_draft", "draft"), ("ready_summary", "summary")]
        .into_iter()
        .filter_map(|(col, name)| r.get::<_, bool>(col).map(|b| b.then_some(name)).transpose())
        .collect::<rusqlite::Result<_>>()?;
    if !ready.is_empty() {
        doc["ready"] = Value::from(ready);
    }
    Ok(())
}

/// The summary of the thread of the origin of the item `id` that is ready,
/// with the same two conditions as `ready` ([`ready_columns`]). `None` for
/// an unknown item, an item that does not need the person, or no ready
/// summary.
pub fn summary(store: &Store, id: &str, now: i64) -> Result<Option<Value>> {
    let (kind, row) = parse_id(id).ok_or_else(|| bad_id(id))?;
    let Some(form) = FORMS.iter().find(|(_, k)| *k == kind).map(|(f, _)| *f) else {
        return Err(bad_id(id));
    };
    // One statement reads the item and the summary: one snapshot.
    let threads = format!(
        "SELECT ({ORIGIN_THREAD}) FROM item WHERE id = ?1 AND form = ?2 AND {}",
        summary_sql(now)
    );
    Ok(store.read(|c| {
        Ok(
            iris_summary::ready_in(c, &threads, params![row, form])?.map(|s| {
                serde_json::json!({
                    "text": s.text,
                    "based_on": iris_store::format_id(iris_store::Kind::Message, s.based_on),
                    "created": rfc3339(s.created_at),
                    "model": s.model,
                })
            }),
        )
    })?)
}

/// The document of an item row (id, form, status, doc, and the columns
/// [`MATTER`] by name). The row is the true copy of the ID, the status,
/// the matter, the account and `service`, so they replace the values of the document. A stored `ready`
/// is removed: only [`ready_doc_of`] sets it, from the store. Each output of
/// an item (the API, the read verbs, the export) uses this function.
pub(crate) fn doc_of(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    doc_at(r, 0)
}

/// As [`doc_of`], with the columns id, form, status and doc from `at`.
pub(crate) fn doc_at(r: &rusqlite::Row, at: usize) -> rusqlite::Result<Value> {
    let id: i64 = r.get(at)?;
    let form: String = r.get(at + 1)?;
    let text: String = r.get(at + 3)?;
    let mut doc: Value = serde_json::from_str(&text).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(at + 3, rusqlite::types::Type::Text, Box::new(e))
    })?;
    if let Some(map) = doc.as_object_mut() {
        if let Some(id) = item_id(id, &form) {
            map.insert("id".into(), id.into());
        }
        map.insert("status".into(), Value::String(r.get(at + 2)?));
        // The engine computes `ready` on each brief read: a stored value is never shown.
        map.remove("ready");
        let matter: Option<i64> = r.get("matter")?;
        map.insert(
            "matter".into(),
            matter.map_or(Value::Null, |m| format_id(Kind::Matter, m).into()),
        );
        let account: i64 = r.get("account")?;
        map.insert("account".into(), format_id(Kind::Account, account).into());
        // The kind of a sender can change, so a stored value is never shown.
        if r.get::<_, bool>("service")? {
            map.insert("service".into(), true.into());
        } else {
            map.remove("service");
        }
        // `service` is a field of model 1.6: the document claims that version.
        map.insert("model".into(), iris_store::MODEL.into());
    }
    Ok(doc)
}

pub(crate) fn item_id(row: i64, form: &str) -> Option<String> {
    FORMS
        .iter()
        .find(|(f, _)| *f == form)
        .map(|(_, k)| format_id(*k, row))
}

pub(crate) fn row_of(id: &str, kind: Kind) -> Result<i64> {
    match parse_id(id) {
        Some((k, row)) if k == kind => Ok(row),
        _ => Err(bad_id(id)),
    }
}

fn bad_id(id: &str) -> Error {
    Error::Query(format!("not a valid ID: {id}"))
}

/// Milliseconds since the Unix epoch as RFC 3339 in UTC, to the second.
pub fn rfc3339(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let rem = secs.rem_euclid(86_400);
    // Days since 1970-01-01 to the civil date: H. Hinnant's `civil_from_days`.
    let z = secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

/// The time zone of the owner and if the owner set it (decision D1), from
/// one read of `owner_setting`, so the two values always agree. A saved
/// name that the computer no longer knows gives the zone of the computer,
/// as [`iris_store::time_zone`] does, so it counts as not set.
fn zone_of(c: &Connection) -> rusqlite::Result<(Option<String>, bool)> {
    let (zone, set) = iris_store::time_zone_and_set(c)?;
    Ok((zone.iana_name().map(str::to_string), set))
}

/// The time zone of the owner after a change from the web client (issue
/// 891): `{"time_zone", "time_zone_set"}`, as in the status.
pub fn zone(store: &Store) -> Result<serde_json::Value> {
    let (time_zone, time_zone_set) = store.read(|c| Ok(zone_of(c)?))?;
    Ok(serde_json::json!({ "time_zone": time_zone, "time_zone_set": time_zone_set }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_names_a_folder_that_is_not_the_usual_one() {
        let part = |dir: &str| data_part(dir.as_ref(), Some("/home/a/.local/share/iris".into()));
        assert_eq!(part("/home/a/.local/share/iris"), None);
        assert_eq!(part("/home/a/.local/share/iris/"), None);
        assert_eq!(part("/srv/iris").unwrap(), "--data /srv/iris");
        assert_eq!(part("/srv/my mail").unwrap(), "--data '/srv/my mail'");
        assert_eq!(part("/a/$(id)`x`").unwrap(), "--data '/a/$(id)`x`'");
        assert_eq!(part("/a/it's").unwrap(), r"--data '/a/it'\''s'");
        assert_eq!(part("/a/b\nc"), None);
        assert_eq!(
            data_part("/srv/iris".as_ref(), None).unwrap(),
            "--data /srv/iris"
        );
    }

    /// A running sync says if the sync row before it failed or stopped, for
    /// each outcome of that row (issue #716). A `fetch` row never counts.
    #[test]
    fn a_running_sync_says_if_the_try_before_it_failed() {
        // The rows before the running row (kind and result), and the answer.
        type Rows<'a> = &'a [(&'a str, Option<&'a str>)];
        let cases: [(Rows, bool); 7] = [
            (&[], false),
            (&[("incremental", Some("ok: history 1"))], false),
            (&[("incremental", Some("error: HTTP 500"))], true),
            (
                &[("verify", Some("2 differences, 0 skipped, then error: x"))],
                true,
            ),
            (&[("first", Some(iris_store::SYNC_STOPPED))], true),
            (&[("incremental", None)], true),
            (
                &[
                    ("incremental", Some("error: x")),
                    ("fetch", Some("failed 18a: HTTP 500")),
                ],
                true,
            ),
        ];
        for (n, (before, want)) in cases.into_iter().enumerate() {
            let dir =
                std::env::temp_dir().join(format!("iris-after-failure-{}-{n}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            let store = Store::open(&dir).unwrap();
            let account = store.add_account("gmail", "a@example.com").unwrap();
            let row = store
                .write(|tx| {
                    for (i, (kind, result)) in before.iter().enumerate() {
                        tx.execute(
                            "INSERT INTO sync_log(account_id, kind, started_at, ended_at, result)
                             VALUES (?1, ?2, ?3, CASE WHEN ?4 IS NULL THEN NULL ELSE ?3 END, ?4)",
                            rusqlite::params![account, kind, i as i64, result],
                        )?;
                    }
                    tx.execute(
                        "INSERT INTO sync_log(account_id, kind, started_at) VALUES (?1, 'incremental', 100)",
                        [account],
                    )?;
                    Ok(tx.last_insert_rowid())
                })
                .unwrap();
            let _live = store.sync_run_lock(row).unwrap().unwrap();
            let s = status(&store).unwrap();
            let run = s.accounts[0].last_sync.as_ref().unwrap();
            assert_eq!(
                (run.ended.as_deref(), run.result.as_deref()),
                (None, None),
                "case {n}"
            );
            assert_eq!(run.after_failure, want, "case {n}");
            drop(_live);
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    /// A new sync that starts between the snapshot and the settle shows as
    /// the running sync, not the row that it closed (issue #710).
    #[test]
    fn a_sync_that_starts_after_the_snapshot_shows_as_running() {
        let dir = std::env::temp_dir().join(format!("iris-settle-new-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::open(&dir).unwrap();
        let account = store.add_account("gmail", "a@example.com").unwrap();
        let open_row = |started: i64| {
            store
                .write(|tx| {
                    tx.execute(
                        "UPDATE sync_log SET ended_at = ?2, result = ?3
                         WHERE account_id = ?1 AND ended_at IS NULL",
                        rusqlite::params![account, started, iris_store::SYNC_STOPPED],
                    )?;
                    tx.execute(
                        "INSERT INTO sync_log(account_id, kind, started_at) VALUES (?1, 'incremental', ?2)",
                        rusqlite::params![account, started],
                    )?;
                    Ok(tx.last_insert_rowid())
                })
                .unwrap()
        };
        let stale = open_row(1_000);
        let _held_stale = store.sync_run_lock(stale).unwrap().unwrap();
        let mut snapshot = status(&store).unwrap().accounts;
        drop(_held_stale);
        // The new sync closes the stale row and holds the lock of its own.
        let new = open_row(2_000);
        let _live = store.sync_run_lock(new).unwrap().unwrap();
        settle_runs(&store, &mut snapshot).unwrap();
        let run = snapshot[0].last_sync.as_ref().unwrap();
        assert_eq!(run.started, rfc3339(2_000));
        assert_eq!((run.ended.as_deref(), run.result.as_deref()), (None, None));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A row with no end and no lock file, as in a restored backup, shows
    /// as stopped, and the status creates no file (issue #710).
    #[test]
    fn a_row_with_no_lock_file_shows_as_stopped_and_gets_no_file() {
        let dir = std::env::temp_dir().join(format!("iris-settle-backup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::open(&dir).unwrap();
        let account = store.add_account("gmail", "a@example.com").unwrap();
        let row = store
            .write(|tx| {
                tx.execute(
                    "INSERT INTO sync_log(account_id, kind, started_at) VALUES (?1, 'incremental', 1)",
                    [account],
                )?;
                Ok(tx.last_insert_rowid())
            })
            .unwrap();
        let s = status(&store).unwrap();
        let run = s.accounts[0].last_sync.as_ref().unwrap();
        assert_eq!(run.result.as_deref(), Some(iris_store::SYNC_STOPPED));
        assert!(!store.sync_run_path(row).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A sync that ends between the snapshot and the probe of its run lock
    /// shows its own end, not the stopped result (issue #710).
    #[test]
    fn a_sync_that_ends_after_the_snapshot_shows_its_end() {
        let dir = std::env::temp_dir().join(format!("iris-settle-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::open(&dir).unwrap();
        let account = store.add_account("gmail", "a@example.com").unwrap();
        let row = store
            .write(|tx| {
                tx.execute(
                    "INSERT INTO sync_log(account_id, kind, started_at) VALUES (?1, 'incremental', 1)",
                    [account],
                )?;
                Ok(tx.last_insert_rowid())
            })
            .unwrap();
        let live = store.sync_run_lock(row).unwrap().unwrap();
        // The snapshot of a status read: the sync runs.
        let mut snapshot = status(&store).unwrap().accounts;
        assert_eq!(snapshot[0].last_sync.as_ref().unwrap().result, None);
        // The sync ends and drops its lock before the probe.
        store
            .write(|tx| {
                tx.execute(
                    "UPDATE sync_log SET ended_at = 2, result = 'ok: done' WHERE id = ?1",
                    [row],
                )?;
                Ok(())
            })
            .unwrap();
        drop(live);
        settle_runs(&store, &mut snapshot).unwrap();
        let run = snapshot[0].last_sync.as_ref().unwrap();
        assert_eq!(run.result.as_deref(), Some("ok: done"));
        assert!(run.ended.is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The body of "Done" on a bundle can hold any text. Only a text that the engine
    /// gives is one: rows with a comma between them, at most `BUNDLE_DONE`.
    #[test]
    fn what_done_takes_is_a_text_of_rows_or_nothing() {
        let mut seed = 7_u64;
        let mut any = |n: usize| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            usize::try_from(seed >> 33).unwrap() % n
        };
        // The grammar in other words than `taken`: digits with no zero before them.
        let high = i64::MAX.to_string();
        let row = |n: &str| {
            !n.is_empty()
                && !n.starts_with('0')
                && n.chars().all(|c| c.is_ascii_digit())
                && (n.len(), n) <= (high.len(), high.as_str())
        };
        let parts = [
            "1",
            "12",
            "9007",
            "+1",
            "-1",
            "0",
            "01",
            "",
            " 1",
            "1 ",
            "1.5",
            "1e3",
            "f-1",
            "\u{661}",
            "\0",
            "9223372036854775807",
            "9223372036854775808",
            "99999999999999999999",
        ];
        let (mut yes, mut no) = (0, 0);
        for turn in 0..20_000 {
            let text = if turn % 2 == 0 {
                // Rows, and at times one part that is no row.
                let many = [any(6), BUNDLE_DONE, BUNDLE_DONE + 1]
                    [if any(200) == 0 { 1 + any(2) } else { 0 }];
                let mut list: Vec<String> =
                    (0..many).map(|_| (any(5000) + 1).to_string()).collect();
                if many > 0 && any(2) == 0 {
                    let at = any(many);
                    list[at] = parts[any(parts.len())].to_string();
                }
                list.join(",")
            } else {
                // Any characters, most of them near the grammar.
                let near: Vec<char> = "0123456789,,,+- \n\u{e9}\u{ff11}".chars().collect();
                (0..any(8)).map(|_| near[any(near.len())]).collect()
            };
            let list: Vec<&str> = text.split(',').collect();
            let good =
                text.is_empty() || (list.len() <= BUNDLE_DONE && list.iter().all(|n| row(n)));
            let got = taken(&text);
            assert_eq!(got.is_some(), good, "{text:?}");
            if let Some(ids) = got {
                assert_eq!(rows_text(&ids), text);
                yes += 1;
            } else {
                no += 1;
            }
        }
        assert!(yes > 2000 && no > 2000, "{yes} {no}");
    }

    #[test]
    fn a_bundle_name_is_canonical_or_no_bundle() {
        // Property: `bundle_rule(s)` is `Some(r)` exactly when `s` is
        // `bundle-{r}` for a `u32` `r`. Each rule has one name.
        for r in [0, 1, 9, 10, 99, u32::MAX - 1, u32::MAX] {
            assert_eq!(bundle_rule(&format!("bundle-{r}")), Some(r));
        }
        let parts = [
            "bundle-",
            "bundle",
            "-",
            "+",
            "0",
            "1",
            "9",
            "42",
            "4294967295",
            "4294967296",
            " ",
            "\u{0663}",
            "é",
            "%33",
            "x",
            "/",
            "",
        ];
        let mut x = 0x9E37_79B9_7F4A_7C15u64;
        for _ in 0..20_000 {
            let mut name = String::new();
            for _ in 0..(x % 5) {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                name.push_str(parts[(x % parts.len() as u64) as usize]);
            }
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            let canonical = name
                .strip_prefix("bundle-")
                .and_then(|n| n.parse::<u32>().ok())
                .filter(|r| format!("bundle-{r}") == name);
            assert_eq!(bundle_rule(&name), canonical, "{name:?}");
            if let Some(r) = bundle_rule(&name) {
                assert_eq!(format!("bundle-{r}"), name);
            }
        }
    }

    #[test]
    fn summaries_leave_out_a_message_that_became_gone() {
        let dir = std::env::temp_dir().join(format!("iris-api-gone-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::open(&dir).unwrap();
        let acc = store.add_account("gmail", "owner@example.com").unwrap();
        let msg = |id: &str| iris_store::NewMessage {
            provider_id: id.into(),
            thread_provider_id: "t".into(),
            ..Default::default()
        };
        let ids = store.put_messages(acc, &[msg("a"), msg("b")]).unwrap();
        // As if the sync marked `a` gone between the search and the read.
        store
            .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [ids[0]])?))
            .unwrap();
        let got = store.read(|c| Ok(summaries(c, &ids)?)).unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].id, format_id(Kind::Message, ids[1]));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rfc3339_gives_utc_dates() {
        assert_eq!(rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339(951_782_400_000), "2000-02-29T00:00:00Z");
        assert_eq!(rfc3339(1_763_283_731_999), "2025-11-16T09:02:11Z");
        assert_eq!(rfc3339(-1000), "1969-12-31T23:59:59Z");
    }
}
