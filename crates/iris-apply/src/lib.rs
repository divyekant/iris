//! The apply of one approved changeset action to Gmail, with its ledger
//! entry (specification 2, sections 7.1 to 7.4), for the verbs `archive`,
//! `inbox`, `read`, `unread`, `trash`, `label` and `unlabel`, and
//! `untrash` of an undo. [`undo`] makes the undo of a ledger entry.
//!
//! The steps of [`apply`]:
//!
//! 1. Expire an action 14 days after its submit. Wait while the active
//!    policy has the mode `observe` (not for an undo). Evaluate an action
//!    that a rule approved again, with the `bulk` count of the last hour
//!    ([`recheck_rule`]). Deny an action whose hash does not agree with
//!    its rows. Before these checks, run the recovery of each ledger row
//!    of the account in `writing`. For `label` and `unlabel`, find the
//!    user label of the name at Gmail, and make it for `label` if Gmail
//!    does not have it (no ledger entry: the label stays after an undo).
//! 2. Read the labels of each message at Gmail (`format=minimal`). Skip a
//!    gone message and a message that already has the target state.
//! 3. In one transaction, claim the action: the ledger row in `writing`,
//!    with one row for each other message, its `pre`, `post` and call.
//! 4. For each call: save its number, call Gmail (one `batchModify` call
//!    for each 1,000 messages, or one `trash` or `untrash` call for each
//!    message), save
//!    `done` for its messages and write the change to the mirror.
//! 5. Set the state `applied`, or `failed`. The trigger `ledger_state`
//!    moves the action to the same state.
//!
//! No provider call is made two times. After an unknown result, and for a
//! row in `writing` of an apply that stopped, the recovery of section 7.3
//! reads the labels at Gmail. See the failure list in specification 2,
//! section 7.2.

mod send;
mod state;
mod step;
mod stop;

pub use send::{
    bcc_open, bcc_test, bcc_waits, has_files, is_sent_by_iris, release, sending, sent_by_iris,
    set_sending, CHANGE_CHANGED, CHANGE_DURING, CHANGE_GONE, CHANGE_NEW_MAIL, CHANGE_OLD_FILE,
    CHANGE_UNDO_FILE, CHANGE_UNKNOWN, HOLD_MS, NO_BCC, OFF_WAIT, SENT_OTHER, SENT_OTHER_END,
};
pub use state::{
    apply_state, apply_state_in, apply_states, last_decision, undo_defer_in, undo_last_in,
    undo_skips_in,
};
pub use step::{recover_step, step, step_clock, Step};
pub use stop::{
    measure_now as stop_measure, resume, state as stop_state, stop, stop_wait, Stopped,
    STOPPED_CALL,
};

use iris_policy::Mode;
use iris_provider::{Minimal, Move, Provider, BATCH_LIMIT};
use iris_store::Store;
use rusqlite::{params, Connection, OptionalExtension};
use unicase::UniCase;

mod undo;
pub use undo::{restore_draft, undo, undo_messages, Restored, CHANGE_LATER};

#[derive(Debug)]
pub enum Error {
    Store(iris_store::Error),
    /// A Gmail call failed before the first write call, and the action
    /// stays as it was: HTTP 401 with no new token, or a read that failed.
    /// An apply again does each check again.
    Provider(iris_provider::Error),
    /// The action is not `approved`: it does not exist, or another write
    /// changed its state before its first provider call (for example a
    /// withdraw), or another apply of the action has the mark.
    NotApproved(i64),
    /// The token is of another mailbox than the account. The action stays
    /// as it was.
    OtherMailbox,
    /// Another apply, or a sync of the account, runs now, in this process
    /// or in another. The action
    /// stays as it was. Apply again after the other apply.
    Busy,
    /// The verb has no Gmail apply: a state verb applies with
    /// [`apply_state`], and a `send` with [`release`].
    Verb(String),
    /// The ledger entry has no undo now, with the reason ([`undo`]).
    Undo(String),
    /// A sent copy had other content than the approved content (ledger
    /// error that ends with [`SENT_OTHER_END`]). Each release stops until the owner checks
    /// assumption 6 of the send spec. The action stays as it was.
    SendStopped,
    /// The test addresses of the `Bcc` gate cannot test it, with the
    /// reason ([`bcc_test`]). Nothing changed.
    BccTest(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Store(e) => write!(f, "store: {e}"),
            Error::Provider(e) => write!(f, "mail provider: {e}"),
            Error::NotApproved(a) => write!(f, "action {a} is not approved"),
            Error::Busy => write!(f, "another apply runs now"),
            Error::OtherMailbox => write!(f, "the token is of another mailbox"),
            Error::Verb(v) => write!(f, "the verb {v} has no Gmail apply"),
            Error::Undo(why) => write!(f, "no undo: {why}"),
            Error::BccTest(why) => write!(f, "{why}"),
            Error::SendStopped => write!(
                f,
                "a mail provider {SENT_OTHER_END}: each send stops until the owner checks"
            ),
        }
    }
}

impl std::error::Error for Error {}

impl From<iris_store::Error> for Error {
    fn from(e: iris_store::Error) -> Error {
        Error::Store(e)
    }
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Error {
        Error::Store(e.into())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// The messages of an apply.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    /// Messages that a provider call changed.
    pub changed: u64,
    /// Messages that already had the target state.
    pub unchanged: u64,
    /// Message row IDs that are gone: not in the mirror, or HTTP 404.
    pub gone: Vec<i64>,
    /// Message row IDs whose call started and whose change the recovery
    /// cannot confirm (section 7.3). Iris does not call Gmail again for
    /// them, and the person decides.
    pub unknown: Vec<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The state is `applied`.
    Applied(Counts),
    /// The state is `failed`: Gmail refused a call. The changed messages
    /// keep the change.
    Failed { counts: Counts, error: String },
    /// The state is `denied` by `engine`, with this reason.
    Denied(String),
    /// The state is `in_review` by `engine`, with this reason: a rule
    /// approved the action.
    Review(String),
    /// The mode is `observe`, or the action is step 2 of an undo and step 1
    /// did not end. The action stays `approved` and waits.
    Waiting,
    /// 14 days passed after the submit: the state is `expired`.
    Expired,
    /// A send waits for its hold delay until this time, in milliseconds
    /// since 1970. The action stays `held`.
    Hold(i64),
    /// The send switch is off (`iris sending on` turns it on). The send
    /// stays `held`, and no call is made.
    SendingOff,
    /// The draft has `bcc`, and the `Bcc` gate of the provider is closed
    /// (send content spec, section 6.2). The send stays `held`, and no
    /// call is made.
    BccUnchecked,
    /// Iris is stopped (`iris resume` ends the stop). The action stays
    /// `approved` or `held`, and no call is made.
    Stopped,
    /// The account has read access only (`account.state` `read_only`), for
    /// example after a sign-in without `--write` during the step (issue
    /// #683). The action stays `approved` or `held`, and no call is made.
    ReadOnly,
    /// The result of a `drafts.create` or `drafts.send` call is not known
    /// yet. The ledger row stays in `writing`, and the recovery decides
    /// later. No call is made again.
    Pending,
}

/// True if the result of one action is a Gmail scope refusal
/// ([`iris_provider::Error::is_scope_refusal`]): the account has read
/// access only. A failed action keeps the error as text, so this reads
/// [`iris_provider::SCOPE_REFUSAL`], the only text of that error.
pub fn scope_refused(r: &Result<Outcome>) -> bool {
    match r {
        Ok(Outcome::Failed { error, .. }) => error.contains(iris_provider::SCOPE_REFUSAL),
        Err(Error::Provider(e)) => e.is_scope_refusal(),
        Err(e) => e.to_string().contains(iris_provider::SCOPE_REFUSAL),
        Ok(_) => false,
    }
}

/// The name of the `batchModify` call in `ops`.
const BATCH: &str = "batchModify";

/// An open action expires 14 days after its submit (section 5.5).
const EXPIRY_MS: i64 = 14 * 24 * 60 * 60 * 1000;

/// The label change of an action, with Gmail label IDs.
struct Change {
    add: Vec<String>,
    remove: Vec<String>,
    /// The provider call: `batchModify` for each 1,000 messages, or
    /// `trash` or `untrash` for each message.
    call: &'static str,
}

impl Change {
    /// The change of a verb with no label argument.
    fn of(verb: &str) -> Option<Change> {
        let (add, remove, call): (&[&str], &[&str], &str) = match verb {
            "archive" => (&[], &["INBOX"], BATCH),
            "inbox" => (&["INBOX"], &[], BATCH),
            "read" => (&[], &["UNREAD"], BATCH),
            "unread" => (&["UNREAD"], &[], BATCH),
            "trash" => (&["TRASH"], &[], "trash"),
            // Only an undo makes it (section 7.4).
            "untrash" => (&[], &["TRASH"], "untrash"),
            _ => return None,
        };
        let own = |v: &[&str]| v.iter().map(|l| l.to_string()).collect();
        Some(Change {
            add: own(add),
            remove: own(remove),
            call: Change::call_of(call)?,
        })
    }

    /// The static name of a provider call.
    fn call_of(call: &str) -> Option<&'static str> {
        [BATCH, "trash", "untrash"].into_iter().find(|c| *c == call)
    }

    /// A change of `INBOX`. On a provider that moves folders (Outlook) it
    /// moves the message, so its folder label changes too, and `add` and
    /// `remove` do not name that label.
    fn moves(&self) -> bool {
        self.add.iter().chain(&self.remove).any(|l| l == "INBOX")
    }

    /// One provider call for each message.
    fn single(&self) -> bool {
        self.call != BATCH
    }

    /// The folder move of the change, on a provider with location IDs
    /// (IMAP moves spec, section 3). Works on a change of the ledger too.
    fn mv(&self) -> Option<Move> {
        let inbox = |v: &[String]| v.len() == 1 && v[0] == "INBOX";
        match self.call {
            "trash" => Some(Move::Trash),
            "untrash" => Some(Move::Untrash),
            _ if self.add.is_empty() && inbox(&self.remove) => Some(Move::Archive),
            _ if self.remove.is_empty() && inbox(&self.add) => Some(Move::Inbox),
            _ => None,
        }
    }

    /// The change that a ledger row recorded in `ops` (see [`Change::ops`]).
    /// The recovery uses it: the label IDs of `label` and `unlabel` are
    /// known only at the claim.
    fn of_ledger(c: &Connection, ledger: i64) -> rusqlite::Result<Change> {
        let call: String = c.query_row(
            "SELECT json_extract(ops, '$.call') FROM ledger WHERE id = ?1",
            [ledger],
            |r| r.get(0),
        )?;
        // The claim wrote one of the names of `call_of`.
        let call = Change::call_of(&call).ok_or(rusqlite::Error::InvalidQuery)?;
        let list = |key: &str| -> rusqlite::Result<Vec<String>> {
            let mut st = c.prepare(&format!(
                "SELECT value FROM ledger, json_each(ledger.ops, '$.{key}')
                 WHERE ledger.id = ?1 ORDER BY key"
            ))?;
            let rows = st.query_map([ledger], |r| r.get(0))?;
            rows.collect()
        };
        Ok(Change {
            add: list("add")?,
            remove: list("remove")?,
            call,
        })
    }

    /// The labels that the action changes, that a message with `labels`
    /// has before the action, as a JSON array. For `trash`, also `INBOX`
    /// (section 7.1).
    fn pre(&self, labels: &[String]) -> String {
        let inbox = ["INBOX".to_string()];
        let watched: Vec<&String> = self
            .add
            .iter()
            .chain(&self.remove)
            .chain(if self.call == "trash" {
                &inbox[..]
            } else {
                &[]
            })
            .filter(|w| labels.contains(w))
            .collect();
        labels_json(watched)
    }

    /// The `ops` of the ledger row: the call, the labels to add and remove,
    /// and the number of calls.
    fn ops(&self, calls: i64) -> String {
        serde_json::json!({
            "call": self.call,
            "add": self.add,
            "remove": self.remove,
            "calls": calls,
        })
        .to_string()
    }

    /// True if a message with `labels` does not have the target state.
    fn needed(&self, labels: &[String]) -> bool {
        self.add.iter().any(|l| !labels.contains(l))
            || self.remove.iter().any(|l| labels.contains(l))
    }
}

/// True if the undo of a `trash` has nothing to change on a message with
/// `labels`: it is out of the trash (step 1) and out of the inbox (step 2). A
/// message in the trash has no `INBOX` too, so no `INBOX` alone is not
/// evidence (issue 1251).
///
/// A message that the person moved to a different place between the steps
/// (spam, or a folder of Outlook) is in place too: a new undo changes nothing
/// on it, so an entry that waits for it never ends.
fn in_place(labels: &[String]) -> bool {
    !labels.iter().any(|l| l == "INBOX" || l == "TRASH")
}

/// True if the message had `INBOX` before the entry that the undo entry
/// `ledger` reverses (`pre` of a `trash`, section 7.1).
fn was_in_inbox(c: &Connection, ledger: i64, message: i64) -> rusqlite::Result<bool> {
    c.query_row(
        "SELECT EXISTS (
           SELECT 1 FROM ledger n JOIN ledger_undo u ON u.action_id = n.action_id
           JOIN ledger_message o ON o.ledger_id = u.ledger_id AND o.message_id = ?2
           JOIN json_each(o.pre) l
           WHERE n.id = ?1 AND l.value = 'INBOX')",
        [ledger, message],
        |r| r.get(0),
    )
}

/// The user label of the name `name` in `labels` (the labels of Gmail).
/// Gmail refuses two labels whose names differ only in case, so the match
/// has no regard to case, with the Unicode case folding of submit
/// (`unicase`, as `iris-changeset`). `Err` gives the reason of a denial:
/// the name is the name or the ID of a system label.
fn find_label<'l>(
    labels: &'l [iris_provider::Label],
    name: &str,
) -> std::result::Result<Option<&'l iris_provider::Label>, String> {
    let name = UniCase::new(name);
    let mut found = None;
    for l in labels {
        let same_name = UniCase::new(l.name.as_str()) == name;
        if (same_name || UniCase::new(l.id.as_str()) == name) && l.kind == "system" {
            return Err(format!(
                "{} is a system label at Gmail: use its own verb.",
                l.name
            ));
        }
        if same_name {
            found = Some(l);
        }
    }
    Ok(found)
}

/// True if `token` is a token of the mailbox `address` (Gmail profile).
fn owns(mail: &dyn Provider, token: &str, address: &str) -> iris_provider::Result<bool> {
    Ok(mail
        .profile(token)?
        .email_address
        .eq_ignore_ascii_case(address))
}

/// The file lock `apply.lock` in the data folder. The operating system
/// frees it when the process ends.
fn lock(store: &Store) -> Result<std::fs::File> {
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(store.dir().join(LOCK_FILE))
        .map_err(iris_store::Error::Io)?;
    // flock on Linux and macOS: two opens of the file conflict, also in one process.
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(std::fs::TryLockError::WouldBlock) => Err(Error::Busy),
        Err(std::fs::TryLockError::Error(e)) => Err(iris_store::Error::Io(e).into()),
    }
}

/// The name of the apply lock in the data folder.
pub const LOCK_FILE: &str = "apply.lock";

/// Wait up to `wait` for the apply lock, and give it. An apply holds the
/// lock from its first gate to the end of its write calls, so while the
/// caller holds it no write call runs and none starts. After `wait`, gives
/// [`Error::Busy`].
pub fn wait_lock(store: &Store, wait: std::time::Duration) -> Result<std::fs::File> {
    let start = std::time::Instant::now();
    loop {
        match lock(store) {
            Err(Error::Busy) if start.elapsed() < wait => {
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            r => return r,
        }
    }
}

/// The access token of the mailbox. `renew` gives a new token after HTTP
/// 401, or `None` if there is none (the account needs a sign-in).
pub struct Token<'a> {
    pub token: String,
    pub renew: &'a mut dyn FnMut() -> Option<String>,
    /// Set by the apply when Gmail refused the new token too, or there is
    /// no new token. The caller then sets the account to "needs sign-in"
    /// (section 7.2), as the engine does after a sync.
    pub refused: bool,
}

/// Apply the approved action `action` to the mailbox `account` at Gmail,
/// with its ledger entry (section 7.2). One apply runs at a time: a second
/// apply gets [`Error::Busy`].
///
/// If the action has a ledger row in `writing`, an earlier apply stopped:
/// the apply runs the recovery of section 7.3 for the row, also in the
/// mode `observe`. Else, before its own claim, the apply runs the recovery
/// of each row of the account in `writing`, so no two rows in `writing`
/// share a message.
///
/// No provider call is made two times. Before the claim, an error leaves
/// the action as it was, and the next apply does each check again. After
/// the claim, an unknown result starts the recovery at once. If a read of
/// the recovery fails, the apply gives the error, the row stays in
/// `writing`, and the next apply of an action of the account continues the
/// recovery.
pub fn apply(
    store: &Store,
    mail: &dyn Provider,
    token: &mut Token<'_>,
    account: i64,
    action: i64,
) -> Result<Outcome> {
    // One apply at a time. While the lock lives, a row in `writing` is the
    // row of an apply that stopped, not of one that runs.
    let _lock = lock(store)?;
    // No sync of the account runs while the apply reads labels and writes
    // them to the mirror, so no label that a sync saved is lost.
    let _sync = sync_lock(store, account)?;
    #[allow(clippy::type_complexity)]
    let head: Option<(String, Option<String>, Option<i64>, Option<i64>)> = store.read(|c| {
        Ok(c.query_row(
            "SELECT a.verb, a.hash, l.id, l.account_id
                 FROM changeset_action a
                 LEFT JOIN ledger l ON l.action_id = a.id AND l.state = 'writing'
                 WHERE a.id = ?1 AND a.state = 'approved'",
            [action],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?)
    })?;
    let (verb, approved_hash, writing, writing_account) = head.ok_or(Error::NotApproved(action))?;
    let write_verb = verb == "draft" || verb == "send";
    // The label name of `label` and `unlabel`; submit checked the argument.
    let label: Option<String> = match verb.as_str() {
        "label" | "unlabel" => store.read(|c| {
            Ok(c.query_row(
                "SELECT json_extract(args, '$.label') FROM changeset_action WHERE id = ?1",
                [action],
                |r| r.get(0),
            )?)
        })?,
        _ => None,
    };
    let mut change = match (verb.as_str(), &label) {
        ("label" | "unlabel", Some(_)) => Change {
            add: Vec::new(),
            remove: Vec::new(),
            call: BATCH,
        },
        _ if write_verb => Change {
            add: Vec::new(),
            remove: Vec::new(),
            call: BATCH,
        },
        _ => Change::of(&verb).ok_or(Error::Verb(verb.clone()))?,
    };
    if let Some(ledger) = writing {
        // The Gmail IDs of the row are of its own mailbox.
        if writing_account != Some(account) {
            return Err(Error::OtherMailbox);
        }
        let mut run = Run::new(store, mail, token, account)?;
        run.mailbox()?;
        return run.recover(ledger);
    }
    // The rows in `writing` of the account end before any outcome of this
    // action, also when this action waits or is refused (section 7.3).
    let mut run = None;
    if writing_rows(store, account)? {
        let mut r = Run::new(store, mail, token, account)?;
        r.mailbox()?;
        r.recover_account()?;
        run = Some(r);
    }
    // A send leaves only through the release, after its hold.
    if verb == "send" {
        return Err(Error::Verb(verb));
    }
    if let Some(o) = check(store, account, action, approved_hash)? {
        return Ok(o);
    }
    let mut run = match run {
        Some(r) => r,
        None => {
            let mut r = Run::new(store, mail, token, account)?;
            r.mailbox()?;
            r
        }
    };
    if verb == "draft" {
        return send::draft(&mut run, action);
    }
    // The undo of `label` or `unlabel` changes the label of the entry, by
    // its ID: a rename at Gmail after the entry does not change it.
    let undo_label: Option<String> = match &label {
        Some(_) => store.read(|c| {
            Ok(c.query_row(
                "SELECT coalesce(json_extract(l.ops, '$.add[0]'), json_extract(l.ops, '$.remove[0]'))
                 FROM ledger_undo u JOIN ledger l ON l.id = u.ledger_id WHERE u.action_id = ?1",
                [action],
                |r| r.get(0),
            )
            .optional()?
            .flatten())
        })?,
        None => None,
    };
    if let Some(id) = undo_label {
        // A label that the person deleted at Gmail stays deleted: the undo
        // is denied, with no write call. An Outlook category that is not on
        // the master list is there only while a message has it: the undo of
        // its last `unlabel` makes it again.
        let named = [id.clone()];
        let labels = run
            .call(|g, t| iris_sync::label_list(store, g, account, t, &named))
            .map_err(Error::Provider)?;
        let Some(l) = labels.iter().find(|l| l.id == id) else {
            let reason = "The label of the entry is not at Gmail now.";
            decide(store, action, "denied", reason)?;
            return Ok(Outcome::Denied(reason.into()));
        };
        // The mirror gets the name of now, also after a rename at Gmail.
        store.put_labels(account, &[(&l.id, &l.name, "user")])?;
        match verb.as_str() {
            "label" => change.add.push(id),
            _ => change.remove.push(id),
        }
    }
    // Step 1: the user label of `label` and `unlabel`. A label that Gmail
    // does not have is made now, with no ledger entry: it stays after an
    // undo (section 7.2).
    let label = label.filter(|_| change.add.is_empty() && change.remove.is_empty());
    if let Some(name) = &label {
        let labels = run
            .call(|g, t| iris_sync::label_list(store, g, account, t, &[]))
            .map_err(Error::Provider)?;
        let id = match find_label(&labels, name) {
            Err(reason) => {
                decide(store, action, "denied", &reason)?;
                return Ok(Outcome::Denied(reason));
            }
            Ok(Some(l)) => {
                // The mirror needs the label row to show the change.
                store.put_labels(account, &[(&l.id, &l.name, "user")])?;
                Some(l.id.clone())
            }
            Ok(None) if verb == "label" => {
                // The create is a write call before the claim. A policy change
                // during that call cannot stop it, so only a person approval
                // makes a new label (section 5.4).
                let by_rule: bool = store.read(|c| {
                    Ok(c.query_row(
                        "SELECT decided_by = 'rule' FROM changeset_action WHERE id = ?1",
                        [action],
                        |r| r.get(0),
                    )?)
                })?;
                if by_rule {
                    let reason = "A rule does not make a new label at Gmail: approve the \
                                  first use of the label.";
                    decide(store, action, "in_review", reason)?;
                    return Ok(Outcome::Review(reason.into()));
                }
                // The reads before the create take time: check the action
                // again just before the write call, as the claim does (#223).
                if let Some(o) = run.recheck(action)? {
                    return Ok(o);
                }
                match run.create_label(name)? {
                    Ok(id) => Some(id),
                    // The create was a write call: the action ends, with its
                    // ledger entry and no message (section 7.2, step 1).
                    Err(error) => return run.fail_unclaimed(action, &change, error),
                }
            }
            Ok(None) => None,
        };
        match (verb.as_str(), id) {
            ("label", Some(id)) => change.add.push(id),
            (_, Some(id)) => change.remove.push(id),
            // No message has a label that Gmail does not have.
            (_, None) => {}
        }
    }

    // Step 2: the labels at Gmail. The mirror gets the labels of each
    // message as Gmail gave them. The messages to change wait in a table
    // of the write connection, page by page (section 9), until the claim.
    store.write(|tx| {
        tx.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS apply_todo(
               message_id INTEGER PRIMARY KEY, pre TEXT NOT NULL);
             DELETE FROM temp.apply_todo;
             CREATE TEMP TABLE IF NOT EXISTS apply_in_place(message_id INTEGER PRIMARY KEY);
             DELETE FROM temp.apply_in_place;",
        )?;
        Ok(())
    })?;
    let mv = run.relocates(&change);
    let mut after = 0;
    loop {
        // A gone message has no provider ID here. An undo of the entry `o`
        // changes a message only if `o` changed it, it is not back
        // (`ledger_message_back`), and no later change of the message
        // stands ([`later_change_stands`]). Step 2 of the undo of a `trash`
        // changes only a message that an `untrash` of an undo of `o`
        // changed (section 7.4). Step 2 also reads a message on which a later
        // change stands, and does not change it: the read shows if the
        // message is in place ([`in_place`], issue 1251).
        let page: Vec<(i64, Option<String>, Eligible)> = store.read(|c| {
            let mut st = c.prepare_cached(
                "SELECT am.message_id, m.provider_id, u.ledger_id, coalesce(u.step = 2, 0),
                   u.ledger_id IS NULL
                   OR (EXISTS (SELECT 1 FROM ledger_message_back lm
                               WHERE lm.ledger_id = u.ledger_id
                                 AND lm.message_id = am.message_id AND lm.done = 1
                                 AND lm.back = 0)
                       AND (u.step = 1 OR EXISTS (
                         SELECT 1 FROM ledger_undo f JOIN ledger l ON l.action_id = f.action_id
                         JOIN ledger_message lm ON lm.ledger_id = l.id
                         WHERE f.ledger_id = u.ledger_id AND f.step = 1
                           AND lm.message_id = am.message_id AND lm.done = 1)))
                 FROM action_message am
                 LEFT JOIN ledger_undo u ON u.action_id = am.action_id
                 LEFT JOIN message m ON m.id = am.message_id AND m.gone_at IS NULL
                 WHERE am.action_id = ?1 AND am.message_id > ?2
                 ORDER BY am.message_id LIMIT ?3",
            )?;
            let rows = st.query_map(params![action, after, BATCH_LIMIT as i64], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, bool>(3)?,
                    r.get::<_, bool>(4)?,
                ))
            })?;
            let rows: Vec<_> = rows.collect::<rusqlite::Result<_>>()?;
            let mut page = Vec::with_capacity(rows.len());
            for (id, provider_id, undo_of, step_2, eligible) in rows {
                let eligible = match undo_of {
                    _ if !eligible => Eligible::No,
                    Some(o) if later_change_stands(c, o, id)? => match step_2 {
                        true => Eligible::ReadOnly,
                        false => Eligible::No,
                    },
                    _ if step_2 => Eligible::Step2,
                    _ => Eligible::Yes,
                };
                page.push((id, provider_id, eligible));
            }
            Ok(page)
        })?;
        let Some(&(last, ..)) = page.last() else {
            break;
        };
        after = last;
        let mut seen: Vec<(i64, Minimal)> = Vec::new();
        let mut todo: Vec<(i64, String)> = Vec::new();
        // A move with location IDs: the messages for `move_plan`, with
        // their `pre` labels. The last value: step 2 read it in place.
        let mut plan: Vec<(i64, String, String, bool)> = Vec::new();
        // The messages that step 2 of an undo does not change, because the
        // read found them in place.
        let mut kept: Vec<i64> = Vec::new();
        for (id, provider_id, eligible) in page {
            if eligible == Eligible::No {
                run.counts.unchanged += 1;
                continue;
            }
            let Some(provider_id) = provider_id else {
                run.counts.gone.push(id);
                continue;
            };
            match run.call(|g, t| g.minimal(t, &provider_id)) {
                Ok(m) => {
                    let keep = eligible != Eligible::Yes && in_place(&m.label_ids);
                    if eligible == Eligible::ReadOnly {
                        run.counts.unchanged += 1;
                        if keep {
                            kept.push(id);
                        }
                    } else if mv.is_some() {
                        plan.push((id, provider_id, change.pre(&m.label_ids), keep));
                    } else if change.needed(&m.label_ids) {
                        todo.push((id, change.pre(&m.label_ids)));
                    } else {
                        run.counts.unchanged += 1;
                        if keep {
                            kept.push(id);
                        }
                    }
                    seen.push((id, m));
                }
                Err(iris_provider::Error::NotFound) => run.counts.gone.push(id),
                Err(e) => {
                    mirror(store, account, &seen);
                    return Err(Error::Provider(e));
                }
            }
        }
        mirror(store, account, &seen);
        if let (Some(mv), false) = (mv, plan.is_empty()) {
            // The folder of each ID decides; the plan only reads.
            let ids: Vec<&str> = plan.iter().map(|(_, p, ..)| p.as_str()).collect();
            match run.call(|g, t| g.move_plan(t, &ids, mv)) {
                Ok(moves) if moves.len() == plan.len() => {
                    for ((id, _, pre, keep), m) in plan.into_iter().zip(moves) {
                        if m {
                            todo.push((id, pre));
                        } else {
                            run.counts.unchanged += 1;
                            if keep {
                                kept.push(id);
                            }
                        }
                    }
                }
                Ok(_) => {
                    let e = iris_provider::Error::Transport("move plan: wrong length".into());
                    return Err(Error::Provider(e));
                }
                // Nothing was written: the next apply reads again.
                Err(e)
                    if e.write_result_unknown()
                        || matches!(e, iris_provider::Error::Unauthorized) =>
                {
                    return Err(Error::Provider(e))
                }
                // A definite refusal: no message moves (section 3).
                Err(e) => return run.fail_unclaimed(action, &change, e.to_string()),
            }
        }
        store.write(|tx| {
            let mut add =
                tx.prepare_cached("INSERT INTO temp.apply_todo(message_id, pre) VALUES (?1, ?2)")?;
            for (id, pre) in &todo {
                add.execute(params![id, pre])?;
            }
            let mut add =
                tx.prepare_cached("INSERT INTO temp.apply_in_place(message_id) VALUES (?1)")?;
            for id in &kept {
                add.execute([id])?;
            }
            Ok(())
        })?;
    }
    // Step 3: the claim, with the ledger row in `writing`.
    match run.claim(action, &change)? {
        Ok(ledger) => run.calls(ledger, &change),
        Err(o) => Ok(o),
    }
}

/// The recovery of section 7.3 for each ledger row in `writing` of the
/// account. The engine runs it at start. It holds the same locks as
/// [`apply`]. Gives true if Gmail refused a call for a missing scope
/// ([`scope_refused`]): the recovery stopped there.
pub fn recover(
    store: &Store,
    mail: &dyn Provider,
    token: &mut Token<'_>,
    account: i64,
) -> Result<bool> {
    let _lock = lock(store)?;
    let _sync = sync_lock(store, account)?;
    let mut run = Run::new(store, mail, token, account)?;
    run.mailbox()?;
    run.recover_account()
}

/// [`recover`] for an account with read access only: it reads each row in
/// `writing` and ends what the reads decide, but starts no call that never
/// started. Such a row stays in `writing` until a write sign-in.
pub fn recover_read_only(
    store: &Store,
    mail: &dyn Provider,
    token: &mut Token<'_>,
    account: i64,
) -> Result<bool> {
    let _lock = lock(store)?;
    let _sync = sync_lock(store, account)?;
    let mut run = Run::new(store, mail, token, account)?;
    run.read_only = true;
    run.mailbox()?;
    run.recover_account()
}

fn sync_lock(store: &Store, account: i64) -> Result<iris_sync::SyncLock> {
    match iris_sync::lock(store, account) {
        Ok(l) => Ok(l),
        Err(iris_sync::Error::Store(e)) => Err(Error::Store(e)),
        // The lock gives only a store error or OtherSync.
        Err(_) => Err(Error::Busy),
    }
}

/// What step 2 of the apply does with a message.
#[derive(Clone, Copy, PartialEq)]
enum Eligible {
    /// Change it, if the change is necessary.
    Yes,
    /// The same, for step 2 of the undo of a `trash`: also save that the
    /// message is in place (`ledger_undo_in_place`, [`in_place`]).
    Step2,
    /// Step 2 of the undo of a `trash`, and a later change stands on the
    /// message: only save that the message is in place.
    ReadOnly,
    /// Do not read it.
    No,
}

/// One apply in progress.
struct Run<'a, 'b> {
    store: &'a Store,
    mail: &'a dyn Provider,
    token: &'a mut Token<'b>,
    renewed: bool,
    /// The address of the account: each token must be of this mailbox.
    address: String,
    account: i64,
    /// The messages of step 2 that have no ledger message row.
    counts: Counts,
    /// The account has read access only (docs/specs/2026-11-18-gmail-write-access.md):
    /// the run reads, and [`Run::calls`] makes no write call.
    read_only: bool,
}

/// What the recovery learned of one message (section 7.3).
enum Found {
    Done,
    Listed(&'static str),
    Pre(String),
}

impl<'a, 'b> Run<'a, 'b> {
    fn new(
        store: &'a Store,
        mail: &'a dyn Provider,
        token: &'a mut Token<'b>,
        account: i64,
    ) -> Result<Run<'a, 'b>> {
        let address: String = store.read(|c| {
            Ok(c.query_row(
                "SELECT address FROM account WHERE id = ?1",
                [account],
                |r| r.get(0),
            )?)
        })?;
        Ok(Run {
            store,
            mail,
            token,
            renewed: false,
            address,
            account,
            counts: Counts::default(),
            read_only: false,
        })
    }

    /// The move of `change` if the provider gives a moved message a new
    /// ID: the apply then uses `move_plan` and `relocate`.
    fn relocates(&self, change: &Change) -> Option<Move> {
        self.mail.location_ids().then(|| change.mv()).flatten()
    }

    /// Gmail message IDs belong to one mailbox: the token must be of the
    /// mailbox of the account.
    fn mailbox(&mut self) -> Result<()> {
        let address = self.address.clone();
        match self.call(|g, t| owns(g, t, &address)) {
            Ok(true) => Ok(()),
            Ok(false) => Err(Error::OtherMailbox),
            Err(e) => Err(Error::Provider(e)),
        }
    }

    /// One Gmail call. After HTTP 401, Gmail did not run the call: get a
    /// new token one time for the apply, and call one time again.
    fn call<T>(
        &mut self,
        f: impl Fn(&dyn Provider, &str) -> iris_provider::Result<T>,
    ) -> iris_provider::Result<T> {
        let mut r = f(self.mail, &self.token.token);
        if matches!(r, Err(iris_provider::Error::Unauthorized)) && !self.renewed {
            self.renewed = true;
            r = match (self.token.renew)() {
                // A token of another mailbox is no token for this one.
                Some(t) => match owns(self.mail, &t, &self.address) {
                    Ok(true) => {
                        self.token.token = t;
                        f(self.mail, &self.token.token)
                    }
                    Ok(false) => Err(iris_provider::Error::Unauthorized),
                    Err(e) => Err(e),
                },
                None => Err(iris_provider::Error::Unauthorized),
            };
        }
        if matches!(r, Err(iris_provider::Error::Unauthorized)) {
            self.token.refused = true;
        }
        r
    }

    /// Step 3: in one transaction, the ledger row in `writing` and one
    /// message row for each message to change, with its call. The same
    /// transaction checks the expiry and the mode again, because the reads
    /// of step 2 take time. Gives the ledger row, or the outcome of the
    /// expiry or the mode.
    fn claim(&mut self, action: i64, change: &Change) -> Result<std::result::Result<i64, Outcome>> {
        let account = self.account;
        // A move with location IDs is one call for each batch.
        let single = change.single() && self.relocates(change).is_none();
        let claimed = self.store.write(|tx| {
            if let Some(o) = gate(tx, action, account)? {
                return Ok(Err(o));
            }
            let approved: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM changeset_action WHERE id = ?1 AND state = 'approved')",
                [action],
                |r| r.get(0),
            )?;
            if !approved {
                return Ok(Ok(None));
            }
            let n: i64 = tx.query_row("SELECT count(*) FROM temp.apply_todo", [], |r| r.get(0))?;
            let calls = if single {
                n
            } else {
                (n + BATCH_LIMIT as i64 - 1) / BATCH_LIMIT as i64
            };
            tx.execute(
                "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
                 VALUES (?1, ?2, ?3, 'writing', 'inverse', ?4)",
                params![action, account, change.ops(calls), now()],
            )?;
            let ledger = tx.last_insert_rowid();
            // One trash call for each message, one batchModify call for
            // each 1,000 messages, in the order of the message IDs.
            tx.execute(
                "INSERT INTO ledger_message(ledger_id, message_id, call, pre, post)
                 SELECT ?1, message_id, CASE WHEN ?2 THEN n ELSE (n - 1) / ?3 + 1 END, pre, ?4
                 FROM (SELECT message_id, pre, row_number() OVER (ORDER BY message_id) AS n
                       FROM temp.apply_todo)",
                params![ledger, single, BATCH_LIMIT as i64, labels_json(&change.add)],
            )?;
            tx.execute("DELETE FROM temp.apply_todo", [])?;
            tx.execute(
                "INSERT INTO ledger_undo_in_place(action_id, message_id)
                 SELECT ?1, message_id FROM temp.apply_in_place",
                [action],
            )?;
            tx.execute("DELETE FROM temp.apply_in_place", [])?;
            Ok(Ok(Some(ledger)))
        })?;
        match claimed {
            Ok(Some(ledger)) => Ok(Ok(ledger)),
            Ok(None) => Err(Error::NotApproved(action)),
            Err(o) => Ok(Err(o)),
        }
    }

    /// Step 4: each call that did not start, in order. Each call first
    /// saves its number, then calls, then saves `done` for its messages.
    fn calls(&mut self, ledger: i64, change: &Change) -> Result<Outcome> {
        let (from, last): (i64, i64) = self.store.read(|c| {
            Ok(c.query_row(
                "SELECT call, coalesce((SELECT max(call) FROM ledger_message
                                        WHERE ledger_id = l.id), 0)
                 FROM ledger l WHERE id = ?1",
                [ledger],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })?;
        // A read-only run starts no call: the row stays in `writing`, and
        // the calls continue after a write sign-in. A row with no call left
        // ends as usual.
        if self.read_only && from < last {
            return Ok(Outcome::Pending);
        }
        for k in from + 1..=last {
            let messages: Vec<(i64, Option<String>)> = self.store.read(|c| {
                let mut st = c.prepare_cached(
                    "SELECT lm.message_id, m.provider_id FROM ledger_message lm
                     LEFT JOIN message m ON m.id = lm.message_id AND m.gone_at IS NULL
                     WHERE lm.ledger_id = ?1 AND lm.call = ?2 AND lm.done = 0
                       AND lm.listed IS NULL
                     ORDER BY 1",
                )?;
                let rows = st.query_map(params![ledger, k], |r| Ok((r.get(0)?, r.get(1)?)))?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })?;
            let live: Vec<(i64, String)> = messages
                .iter()
                .filter_map(|(id, p)| p.clone().map(|p| (*id, p)))
                .collect();
            // The cutoff: a revoke or a stop that commits before this
            // transaction stops the call and each later call of the action.
            let action = self.store.read(|c| {
                Ok(c.query_row(
                    "SELECT action_id FROM ledger WHERE id = ?1",
                    [ledger],
                    |r| r.get::<_, i64>(0),
                )?)
            })?;
            // A move changes the address of a mail. So the old one goes before the call, in one
            // transaction with its number, and only an answer of the provider brings one back:
            // whatever comes later, no old address stays.
            let moves = self.mail.moves_folders() && (change.moves() || change.single());
            let outside = self.store.write(|tx| {
                if iris_store::stopped(tx)?.is_some() {
                    return Ok(Some(STOPPED_CALL.to_string()));
                }
                if let Some(why) = outside_grant(tx, action)? {
                    return Ok(Some(why));
                }
                for (id, _) in live.iter().filter(|_| moves) {
                    set_link(tx, *id, None)?;
                }
                tx.execute(
                    "UPDATE ledger SET call = ?2 WHERE id = ?1",
                    params![ledger, k],
                )?;
                // Gone in the mirror after the claim: no call for it.
                for (id, _) in messages.iter().filter(|(_, p)| p.is_none()) {
                    set_listed(tx, ledger, *id, "gone")?;
                }
                Ok(None)
            })?;
            if let Some(why) = outside {
                // The calls that ran stay done; the rest never run.
                return self.end(ledger, Some(why));
            }
            if live.is_empty() {
                continue;
            }
            if let Some(mv) = self.relocates(change) {
                let ids: Vec<&str> = live.iter().map(|(_, p)| p.as_str()).collect();
                match self.call(|g, t| g.relocate(t, &ids, mv)) {
                    Ok(new) if new.len() == live.len() => {
                        // `done` and the rebind in one transaction (section 3).
                        self.store.write(|tx| {
                            tx.execute(
                                "UPDATE ledger_message SET done = 1
                                 WHERE ledger_id = ?1 AND call = ?2 AND listed IS NULL",
                                params![ledger, k],
                            )?;
                            for ((id, _), n) in live.iter().zip(&new) {
                                iris_store::rebind(tx, *id, n)?;
                            }
                            Ok(())
                        })?;
                        let moved: Vec<(i64, String)> =
                            live.iter().map(|(id, _)| *id).zip(new).collect();
                        self.mirror_read(&moved);
                        continue;
                    }
                    // The server moved, but the new IDs are not known.
                    Ok(_) => return self.recover(ledger),
                    Err(e) if e.write_result_unknown() => return self.recover(ledger),
                    Err(e) => return self.end(ledger, Some(e.to_string())),
                }
            }
            let result = if change.single() {
                let (id, p) = &live[0];
                // Only an undo makes an `untrash`: the entry of the trash says
                // if the message was in the inbox.
                let inbox = (change.call == "untrash")
                    .then(|| self.store.read(|c| Ok(was_in_inbox(c, ledger, *id)?)))
                    .transpose()?;
                self.call(|g, t| match inbox {
                    Some(inbox) => g.untrash(t, p, inbox),
                    None => g.trash(t, p),
                })
                .map(|m| vec![(*id, m)])
            } else {
                let ids: Vec<&str> = live.iter().map(|(_, p)| p.as_str()).collect();
                let add: Vec<&str> = change.add.iter().map(String::as_str).collect();
                let remove: Vec<&str> = change.remove.iter().map(String::as_str).collect();
                self.call(|g, t| g.modify(t, &ids, &add, &remove))
                    .map(|()| Vec::new())
            };
            match result {
                Ok(seen) => {
                    self.store.write(|tx| {
                        Ok(tx.execute(
                            "UPDATE ledger_message SET done = 1
                             WHERE ledger_id = ?1 AND call = ?2 AND listed IS NULL",
                            params![ledger, k],
                        )?)
                    })?;
                    if change.single() {
                        mirror(self.store, self.account, &seen);
                    } else {
                        if moves {
                            self.mirror_read(&live);
                        } else {
                            let ids: Vec<i64> = live.iter().map(|(id, _)| *id).collect();
                            mirror_change(self.store, self.account, &ids, change);
                        }
                    }
                }
                // Gmail can have applied the call: read, never call again.
                Err(e) if e.write_result_unknown() => return self.recover(ledger),
                // A clear refusal, or a second 401: no later call. It can come from a move of
                // another program, so only the reads give the address of now.
                Err(e) => {
                    if moves {
                        self.mirror_read(&live);
                    }
                    return self.end(ledger, Some(e.to_string()));
                }
            }
        }
        self.end(ledger, None)
    }

    /// The mirror gets the labels that the provider gives now for each of
    /// `messages`, after a successful move. The write is done, so a failed
    /// read stops only these reads. A message with no read keeps its
    /// complete labels from before the move (one folder label) and has no
    /// address, and the next sync writes the new ones.
    fn mirror_read(&mut self, messages: &[(i64, String)]) {
        let mut seen = Vec::with_capacity(messages.len());
        for (id, provider_id) in messages {
            match self.call(|g, t| g.minimal(t, provider_id)) {
                Ok(m) => seen.push((*id, m)),
                Err(_) => break,
            }
        }
        mirror(self.store, self.account, &seen);
    }

    /// Step 5: `applied` when no message is `unknown`, else `failed`. The
    /// trigger ledger_state moves the action to the same state.
    fn end(&mut self, ledger: i64, error: Option<String>) -> Result<Outcome> {
        let (call, unknown): (i64, bool) = self.store.read(|c| {
            Ok(c.query_row(
                "SELECT call, EXISTS (SELECT 1 FROM ledger_message
                                      WHERE ledger_id = l.id AND listed = 'unknown')
                 FROM ledger l WHERE id = ?1",
                [ledger],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })?;
        // The history ID is a note for the person: a failed read leaves it out.
        let history = if call > 0 {
            self.call(|g, t| g.profile(t)).ok().map(|p| p.cursor)
        } else {
            None
        };
        let error = error.or_else(|| {
            unknown.then(|| {
                "Iris cannot confirm the change of one or more messages, and does not call \
                 Gmail again for them."
                    .to_string()
            })
        });
        let state = if error.is_some() { "failed" } else { "applied" };
        self.store.write(|tx| {
            tx.execute(
                "UPDATE ledger SET state = ?2, error = ?3, history_id = ?4
                 WHERE id = ?1 AND state = 'writing'",
                params![ledger, state, error, history],
            )?;
            // An undo whose actions are each `applied`, and that changed one
            // or more messages, makes its entry `undone`, with the entry of
            // step 1 (section 7.4; step 6 for an entry with a part undo). After a failed action of the undo, or an
            // undo that skipped each message (decision D18, issue #463), the
            // entry keeps its state, and the person can undo it again: the
            // next undo skips each message that is back.
            if state == "applied" {
                tx.execute(
                    "UPDATE ledger SET state = 'undone', undone_by = (
                       SELECT l1.id FROM ledger n
                       JOIN changeset_action a ON a.id = n.action_id
                       JOIN changeset_action a1 ON a1.changeset_id = a.changeset_id
                       JOIN ledger_undo u1 ON u1.action_id = a1.id AND u1.step = 1
                       JOIN ledger l1 ON l1.action_id = a1.id
                       WHERE n.id = ?1)
                     WHERE id = (SELECT u.ledger_id FROM ledger_undo u
                                 JOIN ledger n ON n.action_id = u.action_id WHERE n.id = ?1)
                       AND state IN ('applied', 'failed')
                       AND NOT EXISTS (
                         SELECT 1 FROM ledger n JOIN changeset_action a ON a.id = n.action_id
                         JOIN changeset_action x ON x.changeset_id = a.changeset_id
                         WHERE n.id = ?1 AND x.state IS NOT 'applied')
                       AND CASE WHEN NOT EXISTS (
                              SELECT 1 FROM ledger_undo u
                              JOIN ledger_undo_part p ON p.action_id = u.action_id
                              WHERE u.ledger_id = ledger.id)
                       -- An undo that changed no message does not use up
                       -- the undo of the entry. A retry whose step 2 read a
                       -- message in place ends the undo before it.
                       THEN (EXISTS (
                         SELECT 1 FROM ledger n JOIN changeset_action a ON a.id = n.action_id
                         JOIN changeset_action x ON x.changeset_id = a.changeset_id
                         JOIN ledger_undo_in_place p ON p.action_id = x.id
                         WHERE n.id = ?1)
                         OR EXISTS (
                         SELECT 1 FROM ledger n JOIN changeset_action a ON a.id = n.action_id
                         JOIN changeset_action x ON x.changeset_id = a.changeset_id
                         JOIN ledger lx ON lx.action_id = x.id
                         JOIN ledger_message lm ON lm.ledger_id = lx.id AND lm.done = 1
                         WHERE n.id = ?1))
                         -- A message that step 1 of this undo or of an
                         -- earlier undo took out of the trash, and that is not
                         -- back, keeps the undo (issue 1251). `u1` is each
                         -- undo of the entry, not only the one of `u2`.
                         AND NOT EXISTS (
                           SELECT 1 FROM ledger_undo u2
                           JOIN ledger_undo u1 ON u1.ledger_id = u2.ledger_id AND u1.step = 1
                           JOIN ledger l1 ON l1.action_id = u1.action_id
                           JOIN ledger_message x ON x.ledger_id = l1.id AND x.done = 1
                           JOIN message m ON m.id = x.message_id AND m.gone_at IS NULL
                           JOIN ledger_message_back b ON b.ledger_id = u2.ledger_id
                             AND b.message_id = x.message_id AND b.back = 0
                           WHERE u2.ledger_id = ledger.id AND u2.step = 2)
                       -- An entry that had a part undo: a message is back,
                       -- each other one that it changed is back or gone, and
                       -- no undo is open. So a message that an undo skips
                       -- keeps its undo.
                       ELSE EXISTS (
                              SELECT 1 FROM ledger_message_back b
                              WHERE b.ledger_id = ledger.id AND b.done = 1 AND b.back = 1)
                            AND NOT EXISTS (
                              SELECT 1 FROM ledger_message_back b
                              JOIN message m ON m.id = b.message_id AND m.gone_at IS NULL
                              WHERE b.ledger_id = ledger.id AND b.done = 1 AND b.back = 0)
                            AND NOT EXISTS (
                              SELECT 1 FROM ledger_undo u
                              JOIN changeset_action o ON o.id = u.action_id
                              WHERE u.ledger_id = ledger.id
                                AND coalesce(o.state, 'proposed')
                                    IN ('proposed', 'in_review', 'approved')) END
                       -- No step 1 entry: no undo to record, and the end of
                       -- this entry must not fail.
                       AND EXISTS (
                         SELECT 1 FROM ledger n
                         JOIN changeset_action a ON a.id = n.action_id
                         JOIN changeset_action a1 ON a1.changeset_id = a.changeset_id
                         JOIN ledger_undo u1 ON u1.action_id = a1.id AND u1.step = 1
                         JOIN ledger l1 ON l1.action_id = a1.id
                         WHERE n.id = ?1)",
                    [ledger],
                )?;
            }
            Ok(())
        })?;
        let counts = self.counts(ledger)?;
        Ok(match error {
            None => Outcome::Applied(counts),
            Some(error) => Outcome::Failed { counts, error },
        })
    }

    /// The counts of step 2 with the messages of the ledger row. Only the
    /// listed messages come back as IDs.
    fn counts(&self, ledger: i64) -> Result<Counts> {
        let mut counts = self.counts.clone();
        let (changed, skipped): (i64, i64) = self.store.read(|c| {
            Ok(c.query_row(
                "SELECT count(*) FILTER (WHERE done = 1),
                        count(*) FILTER (WHERE listed = 'skipped')
                 FROM ledger_message WHERE ledger_id = ?1",
                [ledger],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })?;
        counts.changed += changed as u64;
        counts.unchanged += skipped as u64;
        let listed: Vec<(i64, String)> = self.store.read(|c| {
            let mut st = c.prepare(
                "SELECT message_id, listed FROM ledger_message
                 WHERE ledger_id = ?1 AND listed IN ('gone', 'unknown') ORDER BY 1",
            )?;
            let rows = st.query_map([ledger], |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })?;
        for (id, why) in listed {
            if why == "gone" {
                counts.gone.push(id);
            } else {
                counts.unknown.push(id);
            }
        }
        counts.gone.sort_unstable();
        Ok(counts)
    }

    /// The recovery of section 7.3 for one row in `writing`. Each message
    /// whose call started is read: `done` if it has the `post` state, else
    /// `unknown`, and no call is made again for it. Each message whose call
    /// never started is read again for its `pre`. Then the calls that never
    /// started continue.
    fn recover(&mut self, ledger: i64) -> Result<Outcome> {
        if send::is_write(self.store, ledger)? {
            return send::recover(self, ledger);
        }
        let (call, step_2, change) = self.store.read(|c| {
            let (call, step_2): (i64, bool) = c.query_row(
                "SELECT call, EXISTS (SELECT 1 FROM ledger_undo u
                                      WHERE u.action_id = ledger.action_id AND u.step = 2)
                 FROM ledger WHERE id = ?1",
                [ledger],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            Ok((call, step_2, Change::of_ledger(c, ledger)?))
        })?;
        // A started move with location IDs is never confirmed by a read:
        // the old ID is not found after a move too (section 4).
        let relocates = self.relocates(&change).is_some();
        let mut after = 0;
        loop {
            let page: Vec<(i64, Option<String>, i64)> = self.store.read(|c| {
                let mut st = c.prepare_cached(
                    "SELECT lm.message_id, m.provider_id, lm.call FROM ledger_message lm
                     LEFT JOIN message m ON m.id = lm.message_id AND m.gone_at IS NULL
                     WHERE lm.ledger_id = ?1 AND lm.done = 0 AND lm.listed IS NULL
                       AND lm.message_id > ?2
                     ORDER BY 1 LIMIT ?3",
                )?;
                let rows = st.query_map(params![ledger, after, BATCH_LIMIT as i64], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })?;
            let Some(&(last, _, _)) = page.last() else {
                break;
            };
            after = last;
            let mut found: Vec<(i64, Found)> = Vec::new();
            // As `kept` in `apply`, for the messages that no call changed.
            let mut kept: Vec<i64> = Vec::new();
            let mut seen: Vec<(i64, Minimal)> = Vec::new();
            let mut failure = None;
            for (id, provider_id, message_call) in page {
                let started = message_call <= call;
                // A read-only run starts no call, so it does not read the
                // messages of a call that never started: the recovery after
                // a write sign-in reads them (Run::calls).
                if self.read_only && !started {
                    continue;
                }
                if started && relocates {
                    found.push((id, Found::Listed("unknown")));
                    continue;
                }
                let Some(provider_id) = provider_id else {
                    found.push((id, Found::Listed("gone")));
                    continue;
                };
                match self.call(|g, t| g.minimal(t, &provider_id)) {
                    Ok(m) => {
                        let post = !change.needed(&m.label_ids);
                        let keep = step_2 && in_place(&m.label_ids);
                        if keep && !started {
                            kept.push(id);
                        }
                        found.push((
                            id,
                            match (started, post) {
                                // In the trash: the read does not show that
                                // step 2 archived it.
                                (true, true) if step_2 && !keep => Found::Listed("unknown"),
                                (true, true) => Found::Done,
                                (true, false) => Found::Listed("unknown"),
                                (false, true) => Found::Listed("skipped"),
                                (false, false) => Found::Pre(change.pre(&m.label_ids)),
                            },
                        ));
                        seen.push((id, m));
                    }
                    Err(iris_provider::Error::NotFound) => found.push((id, Found::Listed("gone"))),
                    Err(e) => {
                        failure = Some(e);
                        break;
                    }
                }
            }
            // Keep what the reads confirmed, also before a read that failed.
            self.store.write(|tx| {
                for id in &kept {
                    tx.execute(
                        "INSERT OR IGNORE INTO ledger_undo_in_place(action_id, message_id)
                         SELECT action_id, ?2 FROM ledger WHERE id = ?1",
                        params![ledger, id],
                    )?;
                }
                for (id, f) in &found {
                    match f {
                        Found::Done => {
                            tx.execute(
                                "UPDATE ledger_message SET done = 1
                                 WHERE ledger_id = ?1 AND message_id = ?2",
                                params![ledger, id],
                            )?;
                        }
                        Found::Listed(why) => set_listed(tx, ledger, *id, why)?,
                        Found::Pre(pre) => {
                            tx.execute(
                                "UPDATE ledger_message SET pre = ?3
                                 WHERE ledger_id = ?1 AND message_id = ?2",
                                params![ledger, id, pre],
                            )?;
                        }
                    }
                }
                Ok(())
            })?;
            mirror(self.store, self.account, &seen);
            if let Some(e) = failure {
                return Err(Error::Provider(e));
            }
        }
        self.calls(ledger, &change)
    }

    /// The recovery of each row of the account in `writing`. Gives true at
    /// the first scope refusal, and recovers no other row then.
    fn recover_account(&mut self) -> Result<bool> {
        let account = self.account;
        let rows: Vec<i64> = self.store.read(|c| {
            let mut st = c.prepare(
                "SELECT id FROM ledger WHERE state = 'writing' AND account_id = ?1 ORDER BY id",
            )?;
            let rows = st.query_map([account], |r| r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })?;
        for ledger in rows {
            let r = self.recover(ledger);
            if scope_refused(&r) {
                return Ok(true);
            }
            r?;
        }
        Ok(false)
    }
}

impl Run<'_, '_> {
    /// In one transaction: the stop, the expiry, the mode and the grant of
    /// [`gate`], and the state `approved`. Gives the outcome if the action
    /// does not apply now, and [`Error::NotApproved`] if it is not approved.
    fn recheck(&mut self, action: i64) -> Result<Option<Outcome>> {
        let account = self.account;
        let checked = self.store.write(|tx| {
            if let Some(o) = gate(tx, action, account)? {
                return Ok(Some(Some(o)));
            }
            let approved: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM changeset_action WHERE id = ?1 AND state = 'approved')",
                [action],
                |r| r.get(0),
            )?;
            Ok(approved.then_some(None))
        })?;
        checked.ok_or(Error::NotApproved(action))
    }

    /// Make the user label `name` at Gmail, and save it in the store.
    /// Gives its ID. After each error (for example HTTP 409: a label with
    /// the name exists now, or an unknown result), the apply reads the
    /// labels: the user label of the name is the label to use. Else the
    /// action stays as it was, and no message changed (section 7.2, step 1).
    fn create_label(&mut self, name: &str) -> Result<std::result::Result<String, String>> {
        let label = match self.call(|g, t| g.create_label(t, name)) {
            Ok(l) => l,
            Err(e) => {
                let (store, account) = (self.store, self.account);
                let labels = self
                    .call(|g, t| iris_sync::label_list(store, g, account, t, &[]))
                    .map_err(Error::Provider)?;
                match find_label(&labels, name) {
                    Ok(Some(l)) => l.clone(),
                    _ => {
                        return Ok(Err(format!(
                            "Gmail did not make the label, and has no user label of the name: {e}"
                        )))
                    }
                }
            }
        };
        // A store error loses only the mirror rows: the next sync writes them.
        let _ = self
            .store
            .put_labels(self.account, &[(&label.id, &label.name, "user")]);
        Ok(Ok(label.id))
    }

    /// End an action as `failed` with a ledger entry of no message, after
    /// a write call before its claim (the label create).
    fn fail_unclaimed(&mut self, action: i64, change: &Change, error: String) -> Result<Outcome> {
        let account = self.account;
        let ended = self.store.write(|tx| {
            // The mode and the expiry, as in the claim: an action that
            // waits or expires does not fail.
            if let Some(o) = gate(tx, action, account)? {
                return Ok(Err(o));
            }
            let n = tx.execute(
                "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
                 SELECT ?1, ?2, ?3, 'writing', 'inverse', ?4
                 WHERE EXISTS (SELECT 1 FROM changeset_action WHERE id = ?1 AND state = 'approved')",
                params![action, account, change.ops(0), now()],
            )?;
            if n == 1 {
                tx.execute(
                    "UPDATE ledger SET state = 'failed', error = ?2 WHERE id = ?1",
                    params![tx.last_insert_rowid(), error],
                )?;
            }
            Ok(Ok(n == 1))
        })?;
        match ended {
            Err(o) => return Ok(o),
            Ok(false) => return Err(Error::NotApproved(action)),
            Ok(true) => {}
        }
        Ok(Outcome::Failed {
            counts: self.counts.clone(),
            error,
        })
    }
}

/// True if a change of `message` by Iris after the ledger entry `o` still
/// stands, so an undo of `o` must not change the message (section 7.4).
///
/// Each later entry with a `done` row of the message is a change. An undo
/// entry (a link in `ledger_undo`) reverses the change of its target on the
/// message when its own change stands: a change stands if no undo of it
/// with a `done` row of the message stands. So an undo of an undo makes
/// the first change stand again, and a retry of an undo counts as each
/// other undo. Only an entry that is not the undo of an entry from `o` on
/// is a root: its chain gives its net change. The undos of `o`, and their
/// undos, are not later changes. A row with an unknown result outside the
/// undos of `o` blocks, because its effect is not known.
///
/// The history stays in SQLite (section 9): a temporary table holds the
/// later rows of the message, and one statement for each level of the
/// undo chains decides `stands`, from the newest level to the oldest.
fn later_change_stands(c: &Connection, o: i64, message: i64) -> iris_store::Result<bool> {
    c.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS undo_guard(
           id INTEGER PRIMARY KEY, target INTEGER, done INTEGER NOT NULL,
           unknown INTEGER NOT NULL, stands INTEGER);
         CREATE INDEX IF NOT EXISTS temp.undo_guard_target ON undo_guard(target);
         DELETE FROM temp.undo_guard;",
    )?;
    // An undo changes only messages that its target changed, so each undo
    // chain of the message is in these rows.
    c.prepare_cached(
        "INSERT INTO temp.undo_guard(id, target, done, unknown)
         SELECT lm.ledger_id,
                (SELECT x.ledger_id FROM ledger l JOIN ledger_undo x ON x.action_id = l.action_id
                 WHERE l.id = lm.ledger_id AND x.ledger_id >= ?2),
                lm.done, coalesce(lm.listed = 'unknown', 0)
         FROM ledger_message lm WHERE lm.message_id = ?1 AND lm.ledger_id > ?2",
    )?
    .execute(params![message, o])?;
    // Each undo is newer than its target, so each pass decides at least
    // the entries whose undos are all decided, and the loop ends.
    let mut decide = c.prepare_cached(
        "UPDATE temp.undo_guard SET stands = done AND NOT EXISTS (
           SELECT 1 FROM temp.undo_guard u WHERE u.target = undo_guard.id AND u.stands)
         WHERE stands IS NULL AND NOT EXISTS (
           SELECT 1 FROM temp.undo_guard u WHERE u.target = undo_guard.id AND u.stands IS NULL)",
    )?;
    while decide.execute([])? > 0 {}
    Ok(c.prepare_cached(
        "WITH RECURSIVE under_o(id) AS (
           SELECT id FROM temp.undo_guard WHERE target = ?1
           UNION SELECT g.id FROM temp.undo_guard g JOIN under_o ON g.target = under_o.id)
         SELECT EXISTS (SELECT 1 FROM temp.undo_guard
                        WHERE id NOT IN (SELECT id FROM under_o)
                          AND (unknown OR (target IS NULL AND stands)))",
    )?
    .query_row([o], |r| r.get(0))?)
}

fn set_listed(tx: &Connection, ledger: i64, message: i64, why: &str) -> iris_store::Result<()> {
    tx.execute(
        "UPDATE ledger_message SET listed = ?3 WHERE ledger_id = ?1 AND message_id = ?2",
        params![ledger, message, why],
    )?;
    Ok(())
}

/// Milliseconds since the Unix epoch.
pub(crate) fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// A JSON array of label IDs (serde_json writes the escapes).
fn labels_json<S: AsRef<str>>(labels: impl IntoIterator<Item = S>) -> String {
    serde_json::Value::from(
        labels
            .into_iter()
            .map(|l| l.as_ref().to_string())
            .collect::<Vec<String>>(),
    )
    .to_string()
}

/// True if the account has a ledger row in `writing`.
fn writing_rows(store: &Store, account: i64) -> Result<bool> {
    Ok(store.read(|c| {
        Ok(c.query_row(
            "SELECT EXISTS (SELECT 1 FROM ledger WHERE state = 'writing' AND account_id = ?1)",
            [account],
            |r| r.get(0),
        )?)
    })?)
}

/// The stop, the read-only state of `account`, the expiry and the mode, in
/// the transaction of the caller: `expired` 14 days after the submit
/// (section 5.5), and a wait in the mode `observe` (section 5.4). Gives the outcome if the action does not apply
/// now.
fn gate(tx: &Connection, action: i64, account: i64) -> iris_store::Result<Option<Outcome>> {
    // The stop comes first: while stopped, nothing about the action changes.
    if iris_store::stopped(tx)?.is_some() {
        return Ok(Some(Outcome::Stopped));
    }
    // A read-only sign-in saves its token and the state in one write, so a
    // write claim never starts after it, also within a step (issue #683).
    let read_only: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM account WHERE id = ?1 AND state = 'read_only')",
        [account],
        |r| r.get(0),
    )?;
    if read_only {
        return Ok(Some(Outcome::ReadOnly));
    }
    if expire(tx, action)? {
        return Ok(Some(Outcome::Expired));
    }
    // The mode `observe` does not hold an undo (section 7.4). Step 2 of the
    // undo of a `trash` waits for the end of step 1.
    let (undo, first_open): (bool, bool) = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM ledger_undo WHERE action_id = ?1),
                EXISTS (SELECT 1 FROM undo_pair p JOIN changeset_action a ON a.id = p.first
                        WHERE p.second = ?1 AND a.state IN ('proposed', 'in_review', 'approved'))",
        [action],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if first_open || (!undo && iris_policy::active(tx)?.policy.mode == Mode::Observe) {
        return Ok(Some(Outcome::Waiting));
    }
    if let Some(why) = deny_outside_grant(tx, action)? {
        return Ok(Some(Outcome::Denied(why)));
    }
    recheck_rule(tx, action)
}

/// Section 5.4: before the apply of an action that a rule approved, the
/// engine computes the flag `bulk` again, with the count of the last hour,
/// and evaluates the action again against the active policy, in the
/// transaction of the caller. If the result is not `allow`, the action gets
/// the new result, by `engine`, and the outcome tells the caller. An action
/// with a ledger row in `writing` continues to its end (section 7.3).
pub(crate) fn recheck_rule(tx: &Connection, action: i64) -> iris_store::Result<Option<Outcome>> {
    let row: Option<(String, Option<String>, String)> = tx
        .query_row(
            "SELECT c.author_kind, c.author_job, a.verb FROM changeset_action a
             JOIN changeset c ON c.id = a.changeset_id
             WHERE a.id = ?1 AND a.state = 'approved' AND a.decided_by = 'rule'
               AND NOT EXISTS (SELECT 1 FROM ledger WHERE action_id = ?1 AND state = 'writing')",
            [action],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((kind, job, verb)) = row else {
        return Ok(None);
    };
    let author = iris_policy::Author::from_name(&kind).expect("the CHECK of the table");
    let now = now();
    // More than BULK messages of the same author kind that a rule approved
    // in the last hour, with this action (section 5.3). An entry that an
    // undo reversed later still changed its messages. Only a verb that
    // changes messages gets `bulk`, as at submit: not a state verb, a
    // `restore`, a draft or a send.
    let mailbox = !iris_changeset::STATE_VERBS.contains(&verb.as_str())
        && !iris_changeset::WRITE_VERBS.contains(&verb.as_str())
        && verb != "restore";
    let hour_bulk = mailbox
        && tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM action_message WHERE action_id = ?1)
               AND (SELECT count(*) FROM action_message WHERE action_id = ?1)
                 + (SELECT count(*) FROM ledger l
                    JOIN ledger_message lm ON lm.ledger_id = l.id
                    JOIN changeset_action a ON a.id = l.action_id
                    JOIN changeset c ON c.id = a.changeset_id
                    WHERE l.at > ?2 AND l.action_id <> ?1 AND a.decided_by = 'rule'
                      AND c.author_kind = ?3) > ?4",
            params![action, now - HOUR_MS, kind, iris_changeset::BULK],
            |r| r.get::<_, bool>(0),
        )?;
    let active = iris_policy::active(tx)?;
    let decision = iris_triage::evaluate(
        tx,
        &active.policy,
        action,
        author,
        job.as_deref(),
        hour_bulk,
        now.div_euclid(1000),
    )
    .map_err(|e| match e {
        iris_changeset::Error::Store(e) => e,
        other => iris_store::Error::Query(other.to_string()),
    })?
    .decision;
    let (state, reason) = match decision {
        Some(d) if d.outcome == iris_policy::Outcome::Allow && d.rule.is_some() => return Ok(None),
        Some(d) if d.outcome == iris_policy::Outcome::Deny => ("denied", d.reason),
        Some(d) => ("in_review", d.reason),
        None => (
            "in_review",
            "No rule can allow this verb: a person decides.".into(),
        ),
    };
    let reason = format!("Checked again before the apply: {reason}");
    // The flag `bulk` of the count of the last hour stays on the action
    // (section 5.3), so the review shows why it came back.
    // Before the move: the trigger action_flags allows a new flag only on
    // an open action.
    if hour_bulk {
        tx.execute(
            "UPDATE changeset_action SET flags = json_insert(flags, '$[#]', 'bulk')
             WHERE id = ?1 AND state = 'approved'
               AND NOT EXISTS (SELECT 1 FROM json_each(flags) WHERE value = 'bulk')",
            [action],
        )?;
    }
    tx.execute(
        "UPDATE changeset_action SET state = ?2, decided_by = 'engine', rule = NULL,
           policy = NULL, reason = ?3, decided_at = ?4
         WHERE id = ?1 AND state = 'approved'",
        params![action, state, reason, now],
    )?;
    Ok(Some(if state == "denied" {
        Outcome::Denied(reason)
    } else {
        Outcome::Review(reason)
    }))
}

/// One hour, the window of the `bulk` count of section 5.4.
const HOUR_MS: i64 = 3_600_000;

/// Why an action of a job session is outside the grant of its job now
/// (docs/specs/2026-11-17-job-verbs.md, section 4), or `None`.
pub(crate) fn outside_grant(tx: &Connection, action: i64) -> iris_store::Result<Option<String>> {
    iris_changeset::grant_denial(tx, action).map_err(|e| match e {
        iris_changeset::Error::Store(e) => e,
        other => iris_store::Error::Query(other.to_string()),
    })
}

/// Deny an approved action that is outside the grant of its job, in the
/// transaction of the caller, before any provider call of the action. An
/// action with a ledger row in `writing` is not denied here: the check
/// before each of its calls stops it.
pub(crate) fn deny_outside_grant(
    tx: &Connection,
    action: i64,
) -> iris_store::Result<Option<String>> {
    let writing: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM ledger WHERE action_id = ?1 AND state = 'writing')",
        [action],
        |r| r.get(0),
    )?;
    if writing {
        return Ok(None);
    }
    let Some(why) = outside_grant(tx, action)? else {
        return Ok(None);
    };
    tx.execute(
        "UPDATE changeset_action SET state = 'denied', decided_by = 'engine', rule = NULL,
           policy = NULL, reason = ?2, decided_at = ?3
         WHERE id = ?1 AND state IN ('approved', 'held')",
        params![action, why, now()],
    )?;
    Ok(Some(why))
}

/// Expire an approved action or a held send 14 days after its submit (section 5.5), if it
/// has no ledger row in `writing`. Gives `true` if it expired.
fn expire(tx: &Connection, action: i64) -> iris_store::Result<bool> {
    let expired = tx.execute(
        "UPDATE changeset_action SET state = 'expired', decided_by = 'expiry', rule = NULL,
           policy = NULL, reason = NULL,
           decided_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
         WHERE id = ?1 AND state IN ('approved', 'held')
           AND NOT EXISTS (SELECT 1 FROM ledger WHERE action_id = ?1 AND state = 'writing')
           AND NOT EXISTS (SELECT 1 FROM ledger_undo WHERE action_id = ?1)
           AND CAST(unixepoch('subsec') * 1000 AS INTEGER) - submitted_at >= ?2",
        params![action, EXPIRY_MS],
    )?;
    Ok(expired > 0)
}

/// The checks before the first provider call of an action. Gives the
/// outcome if the action does not apply now.
fn check(
    store: &Store,
    account: i64,
    action: i64,
    approved_hash: Option<String>,
) -> Result<Option<Outcome>> {
    if let Some(o) = store.write(|tx| gate(tx, action, account))? {
        return Ok(Some(o));
    }
    // Each mailbox that the action names: the account of each message,
    // of its draft, and each account target of a new mail. All must be the
    // mailbox of this apply.
    let other_account: bool = store.read(|c| {
        Ok(c.query_row(
            "SELECT EXISTS (SELECT 1 FROM action_message am JOIN message m ON m.id = am.message_id
               WHERE am.action_id = ?1 AND m.account_id <> ?2)
             OR EXISTS (SELECT 1 FROM action_draft ad JOIN draft d ON d.id = ad.draft_id
               WHERE ad.action_id = ?1 AND d.account_id <> ?2)
             OR EXISTS (SELECT 1 FROM changeset_action a, json_each(a.targets, '$.accounts') t
               WHERE a.id = ?1 AND t.value <> 'a-' || ?2)",
            params![action, account],
            |r| r.get(0),
        )?)
    })?;
    // The hash of submit (iris-changeset), from the rows of now.
    let now_hash = store.read(|c| {
        iris_changeset::hash(c, action).map_err(|e| match e {
            iris_changeset::Error::Store(e) => e,
            other => iris_store::Error::Query(other.to_string()),
        })
    })?;
    let reason = if now_hash.1 != approved_hash.unwrap_or_default() {
        Some("The action changed after its approval.")
    } else if other_account {
        Some("The action names another account.")
    } else {
        None
    };
    if let Some(reason) = reason {
        decide(store, action, "denied", reason)?;
        return Ok(Some(Outcome::Denied(reason.into())));
    }

    Ok(None)
}

/// Write the labels of messages to the mirror, in one transaction. A label
/// that the store does not have adds no row (specification 1, section
/// 4.3). The provider made the change, so a store error here loses only
/// the mirror write: the next sync writes the labels from Gmail.
fn mirror(store: &Store, account: i64, messages: &[(i64, Minimal)]) {
    if messages.is_empty() {
        return;
    }
    // Only the rows that differ change, so the triggers on message_label
    // (the model wait, the attention) see only real changes.
    let _ = store.write(|tx| {
        let mut now = tx.prepare_cached(
            "SELECT l.id, l.provider_id FROM message_label ml JOIN label l ON l.id = ml.label_id
             WHERE ml.message_id = ?1",
        )?;
        let mut remove =
            tx.prepare_cached("DELETE FROM message_label WHERE message_id = ?1 AND label_id = ?2")?;
        let mut add = tx.prepare_cached(
            "INSERT OR IGNORE INTO message_label(message_id, label_id)
             SELECT ?1, id FROM label WHERE account_id = ?2 AND provider_id = ?3",
        )?;
        for (id, m) in messages {
            let labels = &m.label_ids;
            let have: Vec<(i64, String)> = now
                .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            for (label, provider_id) in &have {
                if !labels.contains(provider_id) {
                    remove.execute(params![id, label])?;
                }
            }
            for l in labels {
                if !have.iter().any(|(_, p)| p == l) {
                    add.execute(params![id, account, l])?;
                }
            }
            set_link(tx, *id, m.web_link.as_deref())?;
        }
        Ok(())
    });
}

/// Write the change of a `batchModify` call to the mirror: the labels of
/// step 2 (or of the recovery) are in the mirror, so only the labels of the
/// change differ. As [`mirror`], a store error loses only the mirror write.
fn mirror_change(store: &Store, account: i64, messages: &[i64], change: &Change) {
    let _ = store.write(|tx| {
        let mut remove = tx.prepare_cached(
            "DELETE FROM message_label WHERE message_id = ?1 AND label_id =
               (SELECT id FROM label WHERE account_id = ?2 AND provider_id = ?3)",
        )?;
        let mut add = tx.prepare_cached(
            "INSERT OR IGNORE INTO message_label(message_id, label_id)
             SELECT ?1, id FROM label WHERE account_id = ?2 AND provider_id = ?3",
        )?;
        for id in messages {
            for l in &change.remove {
                remove.execute(params![id, account, l])?;
            }
            for l in &change.add {
                add.execute(params![id, account, l])?;
            }
        }
        Ok(())
    });
}

/// Write the address of a message on the web, from an answer of the provider. An answer with no
/// address leaves none, because a move can make the old one wrong.
fn set_link(
    tx: &rusqlite::Transaction,
    message: i64,
    link: Option<&str>,
) -> rusqlite::Result<usize> {
    tx.prepare_cached("UPDATE message SET web_link = ?2 WHERE id = ?1 AND web_link IS NOT ?2")?
        .execute(params![message, link])
}

/// A decision of the engine on an approved action: `denied` or `in_review`.
fn decide(store: &Store, action: i64, state: &str, reason: &str) -> Result<()> {
    let now = now();
    let n = store.write(|tx| {
        Ok(tx.execute(
            "UPDATE changeset_action SET state = ?2, decided_by = 'engine', rule = NULL,
               policy = NULL, reason = ?3, decided_at = ?4
             WHERE id = ?1 AND state IN ('approved', 'held')",
            params![action, state, reason, now],
        )?)
    })?;
    if n == 0 {
        return Err(Error::NotApproved(action));
    }
    Ok(())
}
