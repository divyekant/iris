//! The write view of the web client (docs/specs/2026-11-17-write.md): the
//! press of Send (`POST /api/write`), the state of a write
//! (`GET /api/write/{cs}`) and the start values of a reply
//! (`GET /api/threads/{t}/reply`). The engine makes the draft and the send
//! (`iris_changeset::write_mail`, `iris_changeset::send_written`).

use iris_changeset::{Alike, Mail, Press, Refusal, Written};
use iris_store::{format_id, parse_id, Kind, Store};
use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::read::{message_in, rfc3339};
use crate::review::changeset_error;
use crate::{Error, Result};

/// The body of `POST /api/write` (section 2).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WriteBody {
    pub account: Option<String>,
    pub thread: Option<String>,
    pub parent: Option<String>,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    /// Send content spec, section 6.1: can be absent.
    #[serde(default)]
    pub bcc: Vec<String>,
    #[serde(default)]
    pub attachments: Vec<iris_compose::Attachment>,
    pub subject: Option<String>,
    pub body: String,
    pub key: String,
    pub flags: Vec<String>,
    /// The draft (`d-N`) that the press changes, or whose place its new
    /// draft takes (draft change spec, section 5). Its account and thread
    /// must be `account` or `thread`.
    #[serde(default)]
    pub draft: Option<String>,
    /// The `version` of `draft` that the person saw. A draft with another
    /// version gives a 409 with `stale`.
    #[serde(default)]
    pub version: Option<String>,
}

/// The answer of a press.
#[derive(Debug, PartialEq)]
pub enum Pressed {
    /// 201: a new write, `cs-N`.
    New(String),
    /// 200: an earlier try of the same press, `cs-N`.
    Again(String),
    /// 409: the text, the flags to show (empty if none), the addresses that
    /// give the flag `new_recipient`, and the addresses that look like
    /// another one.
    Conflict(String, Vec<String>, Vec<String>, Vec<Alike>),
    /// 409: the draft has another version than the one that the person saw.
    Stale,
}

/// The text of a 409 for a reply whose parent is not the newest mail.
pub const NEW_PARENT: &str = "A new mail came into this thread. Read it, then send again.";
/// The text of a 409 for warnings that the person did not see.
pub const LOOK: &str = "Look at the warnings, then press Send again.";
/// The text of a 409 for a draft that changed after the person saw it.
pub const STALE: &str = "This draft changed in another place. Look at it, then send again.";
/// The text of a 409 for a key of another mail.
pub const KEY_TAKEN: &str = "This key belongs to another mail.";

fn valid_key(k: &str) -> bool {
    (16..=64).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// The press of Send (section 2). A body that is not valid, and a mail
/// that the submit denies, are [`Error::Query`] (400): nothing is written.
pub fn write(store: &Store, b: &WriteBody, now_ms: i64) -> Result<Pressed> {
    if !valid_key(&b.key) {
        return Err(Error::Query(
            "key must be 16 to 64 letters, digits or hyphens".into(),
        ));
    }
    let mut args = Map::new();
    args.insert("to".into(), json!(b.to));
    args.insert("cc".into(), json!(b.cc));
    args.insert("body".into(), json!(b.body));
    // Only a field that is not empty: the args (and the request hash) of a
    // mail with no Bcc and no file stay as before.
    if !b.bcc.is_empty() {
        args.insert("bcc".into(), json!(b.bcc));
    }
    if !b.attachments.is_empty() {
        args.insert("attachments".into(), json!(b.attachments));
    }
    let mail = match (&b.account, &b.thread) {
        (Some(account), None) => {
            if b.parent.is_some() {
                return Err(Error::Query("a new mail has no parent".into()));
            }
            let Some(subject) = &b.subject else {
                return Err(Error::Query("a new mail needs a subject".into()));
            };
            args.insert("subject".into(), json!(subject));
            Mail::New { account }
        }
        (None, Some(thread)) => {
            if b.subject.is_some() {
                return Err(Error::Query("a reply has no subject: Iris sets it".into()));
            }
            let parent = match b.parent.as_deref().and_then(parse_id) {
                Some((Kind::Message, row)) => row,
                _ => return Err(Error::Query("a reply needs its parent, m-N".into())),
            };
            Mail::Reply { thread, parent }
        }
        _ => {
            return Err(Error::Query(
                "give one of account (a new mail) or thread (a reply)".into(),
            ))
        }
    };
    let press = Press {
        mail,
        args: &args,
        key: &b.key,
        flags: &b.flags,
        draft: b.draft.as_deref(),
        version: b.version.as_deref(),
    };
    let cs = iris_changeset::format_changeset_id;
    // A refusal of the store is a refusal of the input of the press (for
    // example a target that is not an ID of its kind): 400, nothing written.
    let written = iris_changeset::write_mail(store, &press, now_ms).map_err(|e| match e {
        iris_changeset::Error::Refused(why) => Error::Query(why),
        e => changeset_error(e),
    })?;
    match written {
        Ok(Written::New(row)) => Ok(Pressed::New(cs(row))),
        Ok(Written::Again(row)) => Ok(Pressed::Again(cs(row))),
        Err(Refusal::Denied(why)) => Err(Error::Query(why)),
        Err(Refusal::NewParent) => Ok(Pressed::Conflict(NEW_PARENT.into(), vec![], vec![], vec![])),
        Err(Refusal::Flags { flags, new, alike }) => {
            Ok(Pressed::Conflict(LOOK.into(), flags, new, alike))
        }
        Err(Refusal::Stale) => Ok(Pressed::Stale),
        Err(Refusal::KeyTaken) => Ok(Pressed::Conflict(KEY_TAKEN.into(), vec![], vec![], vec![])),
    }
}

/// The text of a write whose mark got no send in [`iris_changeset::MARK_MS`].
pub const TOO_OLD: &str =
    "Iris did not send this mail in 24 hours, so it stopped. Look for the draft in your Gmail drafts.";

/// The state of the write `cs` (a changeset row ID) at `now_ms`, section 4.
/// `None` if the changeset has no send mark.
pub fn state(store: &Store, cs: i64, now_ms: i64) -> Result<Option<Value>> {
    Ok(store.read(|conn| {
        // One snapshot: the engine moves the write at the same time.
        let tx = conn.unchecked_transaction()?;
        let mut v = state_in(&tx, cs, now_ms)?;
        if let Some(v) = v.as_mut().filter(|v| v["state"] == "stopped") {
            if let Some((Kind::Draft, d)) = v["draft"].as_str().and_then(parse_id) {
                change(store, &tx, d, 0, now_ms)?.tell(v);
            }
        }
        tx.finish()?;
        Ok(v)
    })?)
}

type Mark = (
    String,
    Option<String>,
    Option<i64>,
    Option<i64>,
    bool,
    bool,
    String,
    i64,
);

/// The state of the write `cs`. A stopped one does not say here how its draft
/// can change ([`change`]): that check reads the files of the draft.
fn state_in(c: &Connection, cs: i64, now_ms: i64) -> rusqlite::Result<Option<Value>> {
    let mark: Option<Mark> = c
        .query_row(
            concat!(
                "SELECT a.state, coalesce(a.reason, l.error), w.send_action_id, d.id,
                    d.foreign_at IS NOT NULL, d.sent_at IS NOT NULL, c.state, w.created_at
             FROM write_send w
             JOIN changeset_action a ON a.id = w.action_id
             JOIN changeset c ON c.id = a.changeset_id
             LEFT JOIN draft d ON ",
                iris_changeset::draft_of_action!(),
                "
             LEFT JOIN ledger l ON l.action_id = a.id
             WHERE a.changeset_id = ?1"
            ),
            [cs],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                ))
            },
        )
        .optional()?;
    let Some((state, reason, send, draft, foreign, sent, changeset, pressed)) = mark else {
        return Ok(None);
    };
    let stopped = |why: &str| stopped(c, draft, why);
    if let Some(send) = send {
        return Ok(Some(send_state(c, send, draft, changeset == "withdrawn")?));
    }
    // Step 2a makes no send for this mark any more, whatever the state of
    // its draft action (spec section 4).
    if pressed <= now_ms - iris_changeset::MARK_MS {
        return Ok(Some(stopped(TOO_OLD)?));
    }
    Ok(Some(match state.as_str() {
        "cancelled" => stopped("You stopped this mail.")?,
        "applied" if changeset == "withdrawn" => stopped(WITHDRAWN)?,
        "applied" if sent => stopped("The mail went out from Gmail.")?,
        "applied" if foreign => stopped("The draft changed in Gmail. Send it from Gmail.")?,
        "approved" | "applied" => json!({"state": "saving"}),
        _ => stopped(reason.as_deref().unwrap_or("Iris could not save the mail."))?,
    }))
}

/// The reason of a mail that the person stopped after the draft was made.
const WITHDRAWN: &str = "You stopped this mail. The draft stays in your Gmail drafts.";

/// The state `stopped` of a mail with the draft `draft`, with the reason `why`.
fn stopped(c: &Connection, draft: Option<i64>, why: &str) -> rusqlite::Result<Value> {
    let mut v = json!({"state": "stopped", "reason": why,
                       "draft": draft.map(|d| format_id(Kind::Draft, d))});
    let Some(d) = draft else {
        return Ok(v);
    };
    // `left` keeps the client from a second mail: "yes" when the draft went
    // out, and "maybe" while the claim of a send has no definite end.
    let sent: bool = c.query_row(
        "SELECT sent_at IS NOT NULL FROM draft WHERE id = ?1",
        [d],
        |r| r.get(0),
    )?;
    if sent {
        v["left"] = json!("yes");
    } else if claimed(c, d)? {
        v["left"] = json!("maybe");
    }
    Ok(v)
}

/// The state of the `send` action `send` of the draft `draft`, section 4.
/// `withdrawn`: the person stopped its changeset.
fn send_state(
    c: &Connection,
    send: i64,
    draft: Option<i64>,
    withdrawn: bool,
) -> rusqlite::Result<Value> {
    // A send with Bcc waits for the gate of its provider, also after the hold.
    let bcc_check = match draft {
        Some(d) => iris_apply::bcc_waits(c, d)?,
        None => None,
    };
    let draft_id = draft.map(|d| format_id(Kind::Draft, d));
    let (s, why, decided_at): (String, Option<String>, Option<i64>) = c.query_row(
        "SELECT a.state, coalesce(a.reason, l.error), a.decided_at FROM changeset_action a
             LEFT JOIN ledger l ON l.action_id = a.id WHERE a.id = ?1",
        [send],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let on: Option<i64> = c.query_row("SELECT on_at FROM send_switch WHERE id = 1", [], |r| {
        r.get(0)
    })?;
    Ok(match s.as_str() {
        "approved" | "held" => json!({
            "state": "waiting",
            "draft": draft_id,
            "sending": on.is_some(),
            "bcc_check": bcc_check,
            "account": match draft {
                Some(d) => draft_account(c, d)?,
                None => Value::Null,
            },
            "leaves_at": on.zip(decided_at)
                .map(|(on, at)| rfc3339(at.max(on) + iris_apply::HOLD_MS)),
        }),
        "in_review" => json!({"state": "review", "draft": draft_id, "reason": why}),
        "applied" => json!({"state": "sent", "draft": draft_id}),
        "cancelled" if withdrawn => stopped(c, draft, WITHDRAWN)?,
        _ => stopped(c, draft, why.as_deref().unwrap_or("The send stopped."))?,
    })
}

/// The account of a draft that waits: `{"address", "state"}`. The state says
/// why no mail of the account leaves now (issue 1369): `read_only` (Iris can
/// only read it), `needs_sign_in`, or null.
pub(crate) fn draft_account(c: &Connection, draft: i64) -> rusqlite::Result<Value> {
    c.query_row(
        "SELECT a.address, CASE WHEN a.state IN ('read_only', 'needs_sign_in') THEN a.state END
         FROM draft d JOIN account a ON a.id = d.account_id WHERE d.id = ?1",
        [draft],
        |r| {
            Ok(json!({"address": r.get::<_, String>(0)?,
                      "state": r.get::<_, Option<String>>(1)?}))
        },
    )
}

/// The state of the newest send of `draft`, and the content of its press when
/// the draft does not have that content: Iris saves it now, or the press
/// stopped before Iris saved it. The newest words of the mail are the ones of
/// the press then, for each window. After a change of the draft at the
/// provider, the draft has the newest words.
///
/// A press on Send is a send from the start to the end: its state is always
/// the state of its write (`state_in`). So the page of the draft and the
/// page of the press agree, also before step 2a makes the `send` action and
/// after submit refused that action (it has no `action_draft` row then).
/// While Iris saves the mail, `write` is the changeset to withdraw, because
/// the outbox has nothing to cancel yet. An action of an agent that no rule
/// and no person looked at yet, or that submit refused, is not a send.
///
/// A send that can still leave comes before each newer one that stopped, as
/// in `iris_changeset::send_of_draft`, which the cancel uses.
///
/// A press that takes the words of the draft into a new draft is a press of
/// this draft until the new one exists (`iris_changeset::newer_draft`).
///
/// The caller adds how a stopped mail can change ([`Change::tell`]).
pub(crate) fn newest_send(
    c: &Connection,
    draft: i64,
    now_ms: i64,
) -> iris_store::Result<Option<(Value, Option<iris_compose::Content>)>> {
    let send: Option<(i64, bool, bool)> = c
        .query_row(
            "SELECT a.id, c.state = 'withdrawn', a.state IN ('approved', 'held') AS open
             FROM action_draft ad
             JOIN changeset_action a ON a.id = ad.action_id
             JOIN changeset c ON c.id = a.changeset_id
             WHERE ad.draft_id = ?1 AND a.verb = 'send'
               AND (a.decided_at IS NOT NULL OR a.state = 'in_review')
             ORDER BY open DESC, a.id DESC LIMIT 1",
            [draft],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    // The newest press, whose own `send` action is no newer send.
    let press: Option<(i64, i64, bool)> = c
        .query_row(
            "SELECT a.id, a.changeset_id, a.state <> 'applied' AND a.id >
                      coalesce((SELECT action_id FROM draft_press WHERE draft_id = ?1), 0)
             FROM write_send w
             JOIN changeset_action a ON a.id = w.action_id
             WHERE coalesce(w.send_action_id, a.id) >= ?2 AND NOT ?3
               AND a.id IN (SELECT action_id FROM draft WHERE id = ?1
                            UNION ALL SELECT action_id FROM action_draft WHERE draft_id = ?1
                            UNION ALL SELECT f.action_id FROM write_from f WHERE f.draft_id = ?1
                              AND NOT EXISTS (SELECT 1 FROM draft d
                                              WHERE d.action_id = f.action_id))
             ORDER BY a.id DESC LIMIT 1",
            rusqlite::params![
                draft,
                send.map_or(0, |(id, ..)| id),
                send.is_some_and(|(_, _, open)| open)
            ],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((action, cs, newer)) = press else {
        return Ok(match send {
            Some((send, withdrawn, _)) => {
                Some((send_state(c, send, Some(draft), withdrawn)?, None))
            }
            None => None,
        });
    };
    let Some(mut v) = state_in(c, cs, now_ms)? else {
        return Ok(None);
    };
    if v["state"] == "saving" {
        v["write"] = json!(iris_changeset::format_changeset_id(cs));
    } else if v["state"] == "stopped" {
        // A change that stopped before its apply names no draft: it is this one.
        let why = v["reason"].as_str().unwrap_or_default();
        v = stopped(c, Some(draft), why)?;
    }
    let content = match newer {
        true => iris_changeset::action_content(c, action).map_err(|e| match e {
            iris_changeset::Error::Store(e) => e,
            e => iris_store::Error::Query(e.to_string()),
        })?,
        false => None,
    };
    Ok(Some((v, content.map(|(_, content)| content))))
}

/// True if a send claimed the draft and no answer proves that it did not run.
fn claimed(c: &Connection, draft: i64) -> rusqlite::Result<bool> {
    c.query_row(
        "SELECT EXISTS (SELECT 1 FROM ledger_send WHERE draft_id = ?1)",
        [draft],
        |r| r.get(0),
    )
}

/// How the next press of Send writes a draft (draft change spec, section 5).
#[derive(Debug, Default)]
pub(crate) struct Change {
    /// `update` changes the draft in place, `new` makes a new draft (an
    /// account that is not Gmail), `None` offers no "Change and send".
    how: Option<&'static str>,
    /// Only a newer mail in the thread of a reply stops the change (issue 1077).
    newer_mail: bool,
    /// The newest draft that has the words of this one now (issue 1342).
    next: Option<i64>,
}

impl Change {
    /// Put the fields into `v`: `change`, and `newer_mail` and `next` only
    /// when they say something.
    pub(crate) fn tell(&self, v: &mut Value) {
        v["change"] = json!(self.how);
        if self.newer_mail {
            v["newer_mail"] = json!(true);
        }
        if let Some(d) = self.next {
            v["next"] = json!(format_id(Kind::Draft, d));
        }
    }
}

/// How the next press of Send writes the draft `draft`. The value is the outcome that the apply of the next
/// press gives: the checks of a change in place for Gmail (section 1, the
/// files included), and the checks of a create for another provider.
/// `after_deny` is a waiting send of the draft
/// that counts as denied, or 0 (issue 1104, see
/// [`iris_changeset::change_blocked`]).
pub(crate) fn change(
    store: &Store,
    c: &Connection,
    draft: i64,
    after_deny: i64,
    now_ms: i64,
) -> rusqlite::Result<Change> {
    let none = Change::default;
    let row: Option<(String, Option<i64>, String)> = c
        .query_row(
            "SELECT a.provider, d.thread_id, d.content FROM draft d
             JOIN account a ON a.id = d.account_id WHERE d.id = ?1",
            [draft],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((provider, thread, content)) = row else {
        return Ok(none());
    };
    let db = |e| match e {
        iris_changeset::Error::Store(iris_store::Error::Db(e)) => e,
        e => rusqlite::Error::ToSqlConversionFailure(e.to_string().into()),
    };
    if iris_changeset::change_blocked(c, draft, after_deny, now_ms)
        .map_err(db)?
        .is_some()
    {
        return Ok(Change {
            next: iris_changeset::newer_draft(c, draft)?,
            ..none()
        });
    }
    // A reply: the newest eligible message of the thread is still the
    // message that the draft answers.
    if let Some(thread) = thread {
        let answers = iris_changeset::draft_parent(c, draft).map_err(db)?;
        if answers.is_none() {
            return Ok(none());
        }
        let newest = iris_changeset::reply_parent(c, thread)?;
        if answers != newest {
            // Only a message that sorts after the parent is a new mail: a
            // gone parent with an older message left is not. A NULL date
            // sorts first, as in `reply_parent`.
            let newer = c
                .query_row(
                    "SELECT (coalesce(n.internal_date, -9223372036854775808), n.id)
                      > (coalesce(p.internal_date, -9223372036854775808), p.id)
                 FROM message n, message p WHERE n.id = ?1 AND p.id = ?2",
                    rusqlite::params![newest, answers],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(false);
            return Ok(Change {
                newer_mail: newer,
                ..none()
            });
        }
    }
    if provider != "gmail" {
        // The next press makes a new draft from the form: the apply of a
        // create does not read the files of the old draft.
        return Ok(Change {
            how: Some("new"),
            ..none()
        });
    }
    // The next press changes the draft in place: its apply denies the
    // change when a file of the old draft is gone (section 1).
    let files = match written(&content) {
        Some(content) => iris_apply::has_files(store, c, &content)
            .map_err(|e| rusqlite::Error::ToSqlConversionFailure(e.to_string().into()))?,
        None => false,
    };
    Ok(Change {
        how: files.then_some("update"),
        ..none()
    })
}

/// The mail in the column `content` of a draft, or `None` for content that
/// Iris does not write.
pub(crate) fn written(content: &str) -> Option<iris_compose::Content> {
    let v = serde_json::from_str::<Value>(content).ok()?;
    serde_json::from_value(v["content"].clone()).ok()
}

/// The content of the draft `d-N` for the form of a change (draft change
/// spec, section 5): `to`, `cc`, `bcc`, `subject`, `body`, `attachments`,
/// the account and the thread, and `change`: how the next press of Send
/// writes the draft, `newer_mail`, and `next`: the draft that took its place.
/// These three are the same values as in the state of a stopped write. The Outbox reads it after a cancel (issue 941). `send` is
/// the state of the newest send of the draft, with the values of the
/// state of a write, or null (`newest_send`). `version` is the version of
/// these words, for the next press. `trashed` is true when the draft is in
/// the trash, or on its way there. `None` for a draft that does not exist,
/// of an account that Iris removes, or with content that Iris does not write.
pub fn draft_content(store: &Store, id: &str, now_ms: i64) -> Result<Option<Value>> {
    let Some((Kind::Draft, row)) = parse_id(id) else {
        return Ok(None);
    };
    type Found = (
        i64,
        Option<i64>,
        String,
        Change,
        Option<(Value, Option<iris_compose::Content>)>,
        Option<String>,
        bool,
    );
    let found: Option<Found> = store.read(|c| {
        let tx = c.unchecked_transaction()?;
        let found = tx
            .query_row(
                "SELECT d.account_id, d.thread_id, d.content FROM draft d
             JOIN account a ON a.id = d.account_id
             WHERE d.id = ?1 AND d.foreign_at IS NULL AND (a.state IS NULL OR a.state NOT IN ('removing', 'removed'))",
                [row],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        Ok(match found {
            Some((account, thread, content)) => {
                let changed = change(store, &tx, row, 0, now_ms)?;
                let send = newest_send(&tx, row, now_ms)?;
                let version = iris_changeset::draft_version(&tx, row)?;
                let trashed = iris_changeset::draft_trashed(&tx, row).map_err(|e| match e {
                    iris_changeset::Error::Store(e) => e,
                    e => iris_store::Error::Query(e.to_string()),
                })?;
                Some((account, thread, content, changed, send, version, trashed))
            }
            None => None,
        })
    })?;
    let Some((account, thread, content, change, send, version, trashed)) = found else {
        return Ok(None);
    };
    let (mut send, words) = send.unzip();
    let Some(m) = words.flatten().or_else(|| written(&content)) else {
        return Ok(None);
    };
    if let Some(send) = send.as_mut().filter(|s| s["state"] == "stopped") {
        change.tell(send);
    }
    let mut v = json!({
        "draft": format_id(Kind::Draft, row),
        "account": format_id(Kind::Account, account),
        "thread": thread.map(|t| format_id(Kind::Thread, t)),
        "to": m.to,
        "cc": m.cc,
        "bcc": m.bcc,
        "subject": m.subject,
        "body": m.body,
        "attachments": m.attachments,
        "send": send,
        "version": version,
    });
    change.tell(&mut v);
    if trashed {
        v["trashed"] = json!(true);
    }
    Ok(Some(v))
}

/// A Message-ID with no angle brackets, in lower case.
/// The most characters of the parent text in the reply form.
pub const PARENT_TEXT: usize = 600;

/// The most mails of the conversation above the reply form (layout C): the
/// newest ones, up to and with the parent. The start values give the count
/// of the older mails.
pub const CONVERSATION: usize = 20;

/// The most late mails that the conversation has more than these. Each person can send mail
/// with an old date, so the answer needs a limit.
pub const LATE: usize = 100;

/// The most characters of the text of one mail of the conversation. The
/// mail view shows the full text.
pub const MAIL_TEXT: usize = 4000;

/// The first `n` characters of `t`, with `…` if the text is longer.
fn cut(t: &str, n: usize) -> String {
    match t.char_indices().nth(n) {
        Some((i, _)) => format!("{}…", &t[..i]),
        None => t.to_string(),
    }
}

/// The mails of the thread `?1` that are in the mailbox. The bin is a part of it.
const LIVE: &str = concat!(
    "FROM message m WHERE m.thread_id = ?1 AND m.gone_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
     WHERE ml.message_id = m.id AND l.provider_id = 'SPAM')
   AND NOT ",
    iris_store::draft_or_copy!("m")
);

/// The mail `m` is in the bin.
const BINNED: &str = "EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
     WHERE ml.message_id = m.id AND l.provider_id = 'TRASH')";

/// The mails of the thread that a reply can answer (the filter of
/// `iris_changeset::reply_parent`).
fn answerable() -> String {
    format!("{LIVE} AND NOT {BINNED}")
}

/// Why the conversation `item` cannot go away with an answer of the person: its thread has
/// a mail of another person that they did not see. `None`: they saw each one. `seen` has the mails
/// that they saw. A mail with no text here is not seen, also when `seen` names it: a page shows
/// only who wrote it. It counts the mails of the
/// conversation, and the mails that Iris did not read yet. It looks at no date
/// and no order: the sender chooses the date of a mail, and an old mail can
/// come late. A mail of the conversation counts also in the bin, because its words
/// are still in the brief. The person knows their own mail. Dangerous mail
/// ([`iris_store::hostile_mail!`]) does not count in any state: no list shows
/// its items. The brief itself counts the mail that Iris cannot read after its
/// 3 tries.
pub(crate) fn unseen_mail(
    c: &Connection,
    item: i64,
    seen: &[i64],
) -> iris_store::Result<Option<&'static str>> {
    let thread: i64 = c.query_row(
        "SELECT m.thread_id FROM item_source s JOIN message m ON m.id = s.message_id
          WHERE s.item_id = ?1 AND s.role = 'origin'",
        [item],
        |r| r.get(0),
    )?;
    let waits = "m.understood_at IS NULL AND m.tries < 3";
    let text = "EXISTS (SELECT 1 FROM body b WHERE b.message_id = m.id)";
    // One of them has its text: the person can look at it now.
    let there: Option<bool> = c.query_row(
        &format!(
            "SELECT max({text}) {LIVE}
               AND (m.id NOT IN (SELECT value FROM json_each(?3)) OR ({waits} AND NOT {text}))
               AND NOT EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
                                WHERE ml.message_id = m.id AND l.provider_id = 'SENT')
               AND NOT {}
               AND (({waits} AND NOT {BINNED})
                 OR EXISTS (SELECT 1 FROM item_source s
                             WHERE s.item_id = ?2 AND s.message_id = m.id))",
            iris_store::hostile_mail!()
        ),
        rusqlite::params![thread, item, json!(seen).to_string()],
        |r| r.get(0),
    )?;
    Ok(there.map(|text| match text {
        true => "This conversation has a mail that you did not see. Look at it first.",
        false => {
            "Iris does not have the text of each mail of this conversation yet. Try again later."
        }
    }))
}

/// The mail that the person had when they last answered the conversation of the
/// thread: the mark of their last Done or Later. Their own mail is no such answer: they can
/// write it in another program that shows no late mail. With no answer, the first mail that
/// came, also when it is gone or its row is deleted: then each late mail shows, because nothing says that the person saw it.
/// The rows of the store only grow, so a mail with a larger one came later,
/// with any date.
fn last_seen(c: &Connection, thread: i64) -> rusqlite::Result<i64> {
    c.query_row(
        "SELECT coalesce(
           (SELECT max(l.mark) FROM later l
              JOIN item_source s ON s.item_id = l.row_id AND s.role = 'origin'
              JOIN message o ON o.id = s.message_id AND o.thread_id = ?1
             WHERE l.kind = 'v'),
           (SELECT min(id) FROM (SELECT id FROM message WHERE thread_id = ?1
              UNION ALL SELECT id FROM message_past WHERE thread_id = ?1)), 0)",
        [thread],
        |r| r.get(0),
    )
}

/// The mail `m` has the label `SENT`: the person wrote it.
const SENT: &str = "EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
     WHERE ml.message_id = m.id AND l.provider_id = 'SENT')";

/// The conversation above the reply form: the newest [`CONVERSATION`]
/// answerable mails of the thread by their date, oldest first, and the count of the
/// ones that it leaves out. The last mail is the parent. Mail text is data: the client
/// shows it as text.
///
/// A mail can come late, with a date before mails that are here already (issue #1367).
/// Then it is not one of the newest. So the conversation also has the late mails
/// that came after the row `since`, with `late`: the [`LATE`] that came last. The first
/// copy of a mailbox brings old mails after new ones, and none of these is late: each one has
/// a row up to `first_copy.last_row`. The order of the rows is the order in
/// which the mails came the first time. So a mail that Iris loads again, or that was gone and
/// comes back, is not late. And a late mail stays late when the newer one that came before it
/// goes away, also after the cleanup deleted its row (`message_past`). A mail that another program
/// moved in an IMAP mailbox gets a new row. It is not late: an earlier row has its `Message-ID` and
/// its date, and is gone. When that row is still in the mailbox, these are two mails: each sender
/// chooses the `Message-ID`, so it alone does not hide a mail.
fn conversation(c: &Connection, thread: i64, since: i64) -> rusqlite::Result<(Vec<Value>, i64)> {
    let answerable = answerable();
    let total: i64 = c.query_row(&format!("SELECT count(*) {answerable}"), [thread], |r| {
        r.get(0)
    })?;
    let mut st = c.prepare(&format!(
        "WITH came AS (
           -- A mail that came back has no date before its fetch: its old date counts.
           SELECT m.id, coalesce(m.internal_date,
                    (SELECT p.internal_date FROM message_past p WHERE p.id = m.id)) AS at,
                  m.gone_at IS NOT NULL AS gone,
                  (SELECT h.message_id_hdr FROM header h WHERE h.message_id = m.id) AS name
             FROM message m WHERE m.thread_id = ?1 AND NOT {}
           UNION ALL SELECT p.id, p.internal_date, 1, NULL FROM message_past p
            WHERE p.thread_id = ?1 AND NOT EXISTS (SELECT 1 FROM message o WHERE o.id = p.id)),
         -- One pass over the thread: the newest date before each mail, and the mails that moved.
         came_late AS MATERIALIZED (
           SELECT id FROM (
             SELECT id, at, name, max(gone) OVER (PARTITION BY name, at ORDER BY id
                      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS moved,
                    max(at) OVER (ORDER BY id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
                      AS newest FROM came)
            WHERE newest > at AND (name IS NULL OR moved IS NOT 1)),
         mail AS MATERIALIZED (
           SELECT m.id, m.internal_date AS at, {SENT} AS sent,
                  m.id > ?3 AND NOT {SENT}
                  AND EXISTS (SELECT 1 FROM first_copy f
                    WHERE f.account_id = m.account_id AND f.last_row < m.id)
                  AND m.id IN (SELECT id FROM came_late) AS late
           {answerable})
         SELECT m.id, mail.sent, {}, mail.late FROM mail JOIN message m ON m.id = mail.id
          WHERE m.id IN (SELECT id FROM mail ORDER BY at DESC, id DESC LIMIT ?2)
             OR m.id IN (SELECT id FROM mail WHERE late ORDER BY id DESC LIMIT ?4)
          ORDER BY mail.at, m.id",
        iris_store::draft_or_copy!("m"),
        iris_store::may_be_hostile!()
    ))?;
    let rows = st
        .query_map(
            rusqlite::params![thread, CONVERSATION as i64, since, LATE as i64],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, bool>(1)?,
                    r.get::<_, bool>(2)?,
                    r.get::<_, bool>(3)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::with_capacity(rows.len());
    for (row, you, marked, late) in rows {
        let Some(m) = message_in(c, row)? else {
            continue;
        };
        let text = m.text.as_deref();
        out.push(json!({
            "id": m.summary.id,
            "from": m.summary.from,
            "sender_kind": m.summary.sender_kind,
            "date": m.summary.date,
            "received": m.summary.received,
            "to": m.to,
            // The label `SENT` says that the person wrote the mail (section 5).
            "you": you,
            // A hostile mark, a link check that waits, or a hostile sender.
            "hostile": marked || m.summary.sender_kind == "hostile",
            "text": text.map(|t| cut(t, MAIL_TEXT)),
            "cut": text.is_some_and(|t| t.chars().nth(MAIL_TEXT).is_some()),
        }));
        let it = out.last_mut().expect("the mail of now");
        if late {
            it["late"] = json!(true);
        }
        // Its text comes later. So the person did not see this mail yet ([`unseen_mail`]).
        if text.is_none() && m.reading {
            it["reading"] = json!(true);
        }
    }
    let earlier = total - out.len() as i64;
    Ok((out, earlier.max(0)))
}

/// The start values of a reply in the thread `t-N` (section 5). `None` if
/// the thread does not exist. [`Error::Conflict`] if it has no parent. `since` is the
/// `since` of the first answer that the page got: a mail that came late after it is in
/// each answer, also when the person answered the conversation in between.
pub fn reply(store: &Store, thread: &str, since: Option<&str>) -> Result<Option<Value>> {
    let Some((Kind::Thread, row)) = parse_id(thread) else {
        return Ok(None);
    };
    let since = match since.map(|id| (id, parse_id(id))) {
        None => None,
        Some((_, Some((Kind::Message, row)))) => Some(row),
        Some((id, _)) => return Err(Error::Query(format!("since {id} is not a message"))),
    };
    store
        .read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let v = reply_in(store, &tx, row, since);
            tx.finish()?;
            Ok(v)
        })
        .map_err(Error::from)?
}

/// The `Reply-To` addresses of the raw content `sha`, comma-separated, as
/// understanding writes them, or `None` if it has no such header. An error
/// if the file cannot be read (issue #1174).
fn head_reply_to(store: &Store, sha: &str) -> std::io::Result<Option<String>> {
    use std::io::Read as _;
    let path = store
        .content_path(sha)
        .ok_or_else(|| std::io::Error::other("not a content hash"))?;
    let mut raw = Vec::new();
    std::fs::File::open(path)?
        .take(iris_understand::head::HEAD_LIMIT as u64)
        .read_to_end(&mut raw)?;
    let h = iris_understand::Head::parse(&raw, None);
    Ok((!h.reply_to.is_empty()).then(|| h.reply_to.join(",")))
}

fn reply_in(
    store: &Store,
    c: &Connection,
    thread: i64,
    since: Option<i64>,
) -> Result<Option<Value>> {
    let exists: bool = c
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM thread WHERE id = ?1)",
            [thread],
            |r| r.get(0),
        )
        .map_err(iris_store::Error::from)?;
    if !exists {
        return Ok(None);
    }
    let Some(parent) = iris_changeset::reply_parent(c, thread).map_err(iris_store::Error::from)?
    else {
        return Err(Error::Conflict(
            "This thread has no mail to reply to.".into(),
        ));
    };
    // `sent`: the label `SENT` is the evidence that the person wrote the
    // mail. From is not: anyone can put the address of the person there.
    type Row = (
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
        bool,
        bool,
        Option<String>,
    );
    let (account, subject, to, cc, reply_to, me, sent, current, sha): Row = c
        .query_row(
            "SELECT m.account_id, h.subject, h.to_addrs, h.cc_addrs, h.reply_to, a.address,
                    EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
                            WHERE ml.message_id = m.id AND l.provider_id = 'SENT'),
                    coalesce(m.content_sha256 IS NOT NULL AND h.content_sha256 = m.content_sha256, 0),
                    -- A damaged file waits for a new fetch (`iris_store::content_sha`):
                    -- an empty hash gives the refusal below.
                    iif(m.fetched_at IS NULL, '', m.content_sha256)
             FROM message m JOIN account a ON a.id = m.account_id
             LEFT JOIN header h ON h.message_id = m.id WHERE m.id = ?1",
            [parent],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            },
        )
        .map_err(iris_store::Error::from)?;
    // The recipients come from the header row. After a sync of new content
    // and before understanding reads it, the row is empty or of the old
    // content (migration 70). A message with no raw content has no parsed
    // header at all.
    if !current {
        return Err(Error::Conflict(
            "Iris has not read the newest mail of this thread yet. Try again in a moment.".into(),
        ));
    }
    let m = message_in(c, parent)
        .map_err(iris_store::Error::from)?
        .expect("reply_parent gives a message");
    let list = |v: Option<&str>| {
        let mut out = vec![];
        iris_senders::head::each_address(v.unwrap_or(""), |a, _| out.push(a));
        out.into_iter()
            .filter(|a| valid_address(a))
            .collect::<Vec<String>>()
    };
    let from = m.summary.from.address.clone().unwrap_or_default();
    // `to`: the person wrote the newest mail, so the reply goes to its
    // recipients. Else the `Reply-To` addresses of the parent, or its
    // `From` address (issue #455). `others`: the other people of the
    // parent, for reply all.
    let (to, others) = if sent {
        (list(to.as_deref()), list(cc.as_deref()))
    } else {
        // A header row of an older build has no `reply_to` (migration
        // 70, issue #1131): read it from the head of the raw content.
        // If that file cannot be read, the form does not open: the reply
        // must not go to `From` in place of a `Reply-To` (issue #1174).
        let reply_to = match (reply_to, sha.as_deref()) {
            (Some(r), _) => Some(r),
            (None, Some(h)) => head_reply_to(store, h).map_err(|_| {
                Error::Conflict(
                    "Iris cannot read the newest mail of this thread from the data folder, \
                     so it cannot find who gets the reply."
                        .into(),
                )
            })?,
            (None, None) => None,
        };
        let wanted = list(reply_to.as_deref());
        let to_list = if wanted.is_empty() {
            list(Some(&from))
        } else {
            wanted
        };
        let mut others = list(Some(&from));
        others.extend(list(to.as_deref()));
        others.extend(list(cc.as_deref()));
        (to_list, others)
    };
    // Reply all adds each other address once, and never the address of
    // the account or an address that `to` has.
    let mut seen: std::collections::HashSet<String> = to.iter().map(|a| a.to_lowercase()).collect();
    seen.insert(me.to_lowercase());
    let all: Vec<String> = others
        .into_iter()
        .filter(|a| seen.insert(a.to_lowercase()))
        .collect();
    let text = m.text.as_deref().map(|t| cut(t, PARENT_TEXT));
    let since = match since {
        Some(row) => row,
        None => last_seen(c, thread).map_err(iris_store::Error::from)?,
    };
    let (mails, earlier) = conversation(c, thread, since).map_err(iris_store::Error::from)?;
    Ok(Some(json!({
        "account": format_id(Kind::Account, account),
        "parent": {
            "id": m.summary.id,
            "from": m.summary.from,
            "date": m.summary.date,
            "text": text,
        },
        "to": to,
        "cc": [],
        "all": all,
        "subject": iris_compose::reply_subject(subject.as_deref().unwrap_or("")),
        "topic": subject.unwrap_or_default(),
        "conversation": mails,
        "earlier": earlier,
        "since": format_id(Kind::Message, since),
    })))
}

/// True if the address passes the address check of a draft (R3-01).
fn valid_address(a: &str) -> bool {
    !a.is_empty()
        && iris_compose::Content {
            to: vec![a.to_string()],
            cc: vec![],
            subject: "s".into(),
            body: "b".into(),
            ..Default::default()
        }
        .check()
        .is_ok()
}

/// A draft of the reply to the thread `t-N` in the voice of the person, from
/// `intent` (R3-04 intent path). One model call through the budget of
/// understanding (`iris_voice::draft`). `None` if the thread does not exist.
/// The person reads and edits the text before Send: the draft sends nothing.
pub fn draft(
    store: &Store,
    connect: &crate::Connect,
    thread: &str,
    parent: &str,
    intent: &str,
    to: &[String],
    now_ms: fn() -> i64,
) -> Result<Option<Value>> {
    use iris_voice::{Error as V, Failure as F};
    let Some((Kind::Thread, row)) = parse_id(thread) else {
        return Ok(None);
    };
    let (exists, now_parent): (bool, Option<i64>) = store.read(|c| {
        let exists = c.query_row(
            "SELECT EXISTS (SELECT 1 FROM thread WHERE id = ?1)",
            [row],
            |r| r.get(0),
        )?;
        Ok((exists, iris_changeset::reply_parent(c, row)?))
    })?;
    if !exists {
        return Ok(None);
    }
    // The person of the reply is the first recipient of the form (issue 535).
    if let Some(a) = to.iter().find(|a| !valid_address(a)) {
        return Err(Error::Query(format!("{a} is not a valid address.")));
    }
    // The draft answers the mail that the form shows. A newer parent costs
    // no call: the person reads the new mail first. The draft gives
    // `based_on`, so the client can check it again after the call.
    if now_parent.map(|m| format_id(Kind::Message, m)).as_deref() != Some(parent) {
        return Err(Error::Conflict(
            "A new mail came into this thread. Read it, then ask again.".into(),
        ));
    }
    let form = iris_voice::Form {
        intent: (!intent.trim().is_empty()).then_some(intent),
        // The voice crate checks the parent again against the thread that it
        // reads: a mail that arrives after the check above saves nothing (issue 576).
        parent: now_parent,
        to: to.first().map(String::as_str),
    };
    let d = iris_voice::draft(store, row, form, &|r| connect(r), now_ms(), &now_ms).map_err(
        |e| match e {
            F::Busy => Error::Unavailable(
                "Iris reads mail with the model now. Try again in a minute.".into(),
            ),
            F::NoModel => {
                Error::Unavailable("No model is set. Set one with `iris model set`.".into())
            }
            F::Connect(why) => Error::Unavailable(why),
            F::Budget(_) => Error::Unavailable(
                "The model budget is used. Approve a new budget with `iris understand --estimate`, then `--approve`.".into(),
            ),
            F::Draft(V::NoThread(_)) | F::Draft(V::NotReady) => Error::Conflict(
                "Iris did not read each mail of this thread yet. Try again in a few minutes.".into(),
            ),
            F::Draft(V::Hostile) => Error::Conflict(
                "This thread has hostile mail. Iris writes no draft for it.".into(),
            ),
            F::Draft(V::LongIntent) => Error::Query(format!(
                "Write the intent in {} characters or fewer.",
                iris_voice::MAX_INTENT
            )),
            F::Draft(V::Changed) => Error::Conflict(
                "A new mail came into this thread while Iris wrote. Try again.".into(),
            ),
            F::Draft(V::BadAnswer(why)) => Error::Model(format!("The model gave no valid draft: {why}.")),
            F::Draft(V::Model(e)) => Error::Model(e.to_string()),
            F::Draft(V::Store(e)) | F::Store(e) => Error::Store(e),
        },
    )?;
    Ok(Some(json!({
        "body": d.saved.body,
        "based_on": format_id(Kind::Message, d.saved.based_on),
        "samples": d.saved.samples,
        "unknown_cost": d.unknown_cost,
        "overrun": d.overrun,
    })))
}
