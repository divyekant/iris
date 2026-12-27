//! The undo of a ledger entry (specification 2, section 7.4).

use iris_changeset::{ActionId, Author, AuthorKind, Verb, DELETED_DRAFT, ONLY_ONE, SAME_ID};
use iris_store::Store;
use rusqlite::{params, Connection, OptionalExtension};

use crate::{Error, Result};

/// The verb that reverses `verb`. `label` and `unlabel` keep the label
/// name of the entry.
fn inverse(verb: &str) -> Option<Verb> {
    Some(match verb {
        "archive" => Verb::Inbox,
        "inbox" => Verb::Archive,
        "read" => Verb::Unread,
        "unread" => Verb::Read,
        "label" => Verb::Unlabel,
        "unlabel" => Verb::Label,
        "trash" => Verb::Untrash,
        "untrash" => Verb::Trash,
        // A change of a draft: a change back to the content of `pre`.
        "draft" => Verb::Draft,
        // A state entry: `restore` sets its `pre` values again.
        v if iris_changeset::STATE_VERBS.contains(&v) => Verb::Restore,
        _ => return None,
    })
}

/// Make the undo of the ledger entry `ledger` (the row ID of `l-N`): a
/// changeset of the person, submitted and approved by the person in one
/// transaction (section 7.4). The choice of the person is the approval, so
/// call this only for an undo that the person selected.
///
/// Gives the row IDs of the actions, in order. Apply each one with
/// [`crate::apply`]: the mode `observe` does not hold them, and step 2
/// waits for step 1. The undo of `trash` has two actions: `untrash`, then
/// `archive` of each message that had no `INBOX` before the trash. The undo
/// of a state entry (`close`, `decline`, `defer`, `correct`) has one action,
/// `restore`: apply it with [`crate::apply_state`].
///
/// The target of each action is the entry (`{"ledger": ["l-N"]}`): submit
/// resolves the messages with `done` that are not gone. The apply
/// reads the labels at Gmail again, and skips each message that changed
/// after the entry. When each action of the undo applies and the undo
/// changed one or more messages or items, the entry becomes `undone`. An
/// undo that changed nothing keeps the entry open (decision D18).
///
/// While part undos of the entry are open ([`undo_messages`]), this is a part
/// undo of each message that none of them has.
///
/// Gives [`Error::Undo`] if the entry has no undo now: it is in `writing`,
/// final or undone, it changed no message, or an open undo has each message.
pub fn undo(store: &Store, ledger: i64, now_ms: i64) -> Result<Vec<i64>> {
    start(store, ledger, |c| make(c, ledger, None, now_ms))
}

/// [`undo`] for the messages `messages` (row IDs) of a mailbox entry only: a
/// part undo (`docs/specs/2026-12-25-one-mail-undo-and-files.md`). The other
/// messages of the entry keep their undo. Two part undos of one entry can be
/// open at the same time, for different messages.
///
/// A message that is back, or that an open undo of the entry has, needs no
/// undo. If that is each message, this gives no action and writes nothing.
/// So the same call again is safe, also after the entry became `undone`.
///
/// Gives [`Error::Undo`], and writes nothing, if `messages` is empty, if the
/// entry did not change one of the messages, if one is gone, or if the entry
/// has no undo now for a message that is not back.
pub fn undo_messages(
    store: &Store,
    ledger: i64,
    messages: &[i64],
    now_ms: i64,
) -> Result<Vec<i64>> {
    start(store, ledger, |c| {
        if messages.is_empty() {
            // An empty part must never become a whole undo.
            return Err(iris_changeset::Error::Refused("no message to undo".into()));
        }
        let part = part(c, ledger, messages)?;
        if part.is_empty() {
            return Ok(Vec::new());
        }
        make(c, ledger, Some(&part), now_ms)
    })
}

/// The result of [`restore_draft`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Restored {
    /// The delete is taken back, or it left nothing in the trash.
    Done,
    /// The provider call of the delete goes out now.
    Writing,
    /// The delete moved nothing: the draft was in the trash before.
    Elsewhere,
    /// The person deleted the draft again after this delete.
    Newer,
    /// The delete moved the draft to the trash, and it is not there any more.
    Gone,
}

/// Take back the delete of the draft `draft` that the changeset `changeset`
/// made (docs/specs/2026-12-27-delete-a-draft.md, section 3), in one
/// transaction: the withdraw of a delete that did not go out, or the undo of
/// its ledger entry. The same call again changes nothing. `None` if the
/// changeset is no delete by the person of this draft alone
/// ([`iris_changeset::ONLY_ONE`]), so no other mail comes back with it.
pub fn restore_draft(
    store: &Store,
    draft: i64,
    changeset: i64,
    now_ms: i64,
) -> Result<Option<Restored>> {
    start(store, 0, |c| {
        type Row = (i64, bool, bool, Option<String>, Option<i64>, Option<String>);
        let found: Option<Row> = c
            .query_row(
                &format!(
                    "SELECT am.message_id, m.gone_at IS NOT NULL, cs.why IS ?3, a.state, l.id, l.state
                 FROM changeset cs JOIN changeset_action a ON a.changeset_id = cs.id
                 JOIN action_message am ON am.action_id = a.id
                 JOIN message m ON m.id = am.message_id
                 JOIN header h ON h.message_id = m.id
                 JOIN draft d ON d.account_id = m.account_id
                   AND {SAME_ID}
                 LEFT JOIN ledger l ON l.action_id = a.id
                 WHERE cs.id = ?1 AND d.id = ?2 AND cs.author_kind = 'person'
                   AND a.verb = 'trash' AND {ONLY_ONE}"
                ),
                params![changeset, draft, DELETED_DRAFT],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()?;
        let Some((message, gone, page, state, ledger, entry)) = found else {
            return Ok(None);
        };
        // Another mail can have the same `Message-ID`: its delete is not the
        // one of the draft. The mirror cannot tell for a message that is gone, so
        // only a delete from the page of the draft counts then.
        let now = iris_changeset::draft_message(c, draft)?;
        if if gone {
            !page
        } else {
            now.is_none_or(|n| n.message != message)
        } {
            return Ok(None);
        }
        let newer: bool = c.query_row(
            "SELECT EXISTS (SELECT 1 FROM action_message am
               JOIN changeset_action a ON a.id = am.action_id
               WHERE am.message_id = ?1 AND a.verb = 'trash' AND a.changeset_id > ?2
                 AND a.state IN ('approved', 'applied'))",
            [message, changeset],
            |r| r.get(0),
        )?;
        if newer {
            return Ok(Some(Restored::Newer));
        }
        let Some(ledger) = ledger else {
            if state.as_deref() == Some("approved") {
                iris_changeset::withdraw_in(c, changeset, None)?;
            }
            // The person can move the draft to the trash before Iris does.
            return Ok(Some(match now {
                Some(n) if n.trashed => Restored::Elsewhere,
                _ => Restored::Done,
            }));
        };
        if entry.as_deref() == Some("writing") {
            return Ok(Some(Restored::Writing));
        }
        if free(c, ledger)? {
            make(c, ledger, None, now_ms)?;
            return Ok(Some(Restored::Done));
        }
        // No undo can start. The delete moved the mail and it did not come
        // back, or it is back or on its way, or the delete moved nothing.
        let moved: Option<bool> = c
            .query_row(
                "SELECT back OR open FROM ledger_message_back WHERE ledger_id = ?1 AND done = 1",
                [ledger],
                |r| r.get(0),
            )
            .optional()?;
        Ok(Some(match moved {
            Some(true) => Restored::Done,
            Some(false) if now.is_some_and(|n| !n.trashed) => Restored::Done,
            Some(false) => Restored::Gone,
            None if now.is_some_and(|n| n.trashed) => Restored::Elsewhere,
            None => Restored::Done,
        }))
    })
}

fn start<T>(
    store: &Store,
    ledger: i64,
    f: impl FnOnce(&Connection) -> iris_changeset::Result<T>,
) -> Result<T> {
    iris_changeset::transaction(store, f).map_err(|e| match e {
        iris_changeset::Error::Store(e) => Error::Store(e),
        iris_changeset::Error::NotFound => Error::Undo(format!("l-{ledger} is not in the ledger")),
        iris_changeset::Error::Refused(why) | iris_changeset::Error::Denied(why) => {
            Error::Undo(why)
        }
    })
}

/// The messages of `messages` that need an undo of the entry now: not back,
/// and in no open undo of the entry.
fn part(c: &Connection, ledger: i64, messages: &[i64]) -> iris_changeset::Result<Vec<i64>> {
    let refused = |why: String| iris_changeset::Error::Refused(why);
    let mut st = c.prepare(
        "SELECT lm.back, m.id IS NULL, lm.open
         FROM ledger_message_back lm
         LEFT JOIN message m ON m.id = lm.message_id AND m.gone_at IS NULL
         WHERE lm.ledger_id = ?1 AND lm.message_id = ?2 AND lm.done = 1",
    )?;
    let mut part = Vec::with_capacity(messages.len());
    for &m in messages {
        let row: Option<(bool, bool, bool)> = st
            .query_row([ledger, m], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()?;
        match row {
            None => return Err(refused(format!("l-{ledger} did not change m-{m}"))),
            Some((_, true, _)) => {
                return Err(refused(format!("m-{m} is not in the mailbox now")));
            }
            Some((back, _, open)) if back || open => {}
            Some(_) if part.contains(&m) => {}
            Some(_) => part.push(m),
        }
    }
    Ok(part)
}

/// Make the undo of the messages `part` of the entry ([`part`]), or of the
/// entry: each message, or the messages that no open undo has.
pub(crate) fn make(
    c: &Connection,
    ledger: i64,
    part: Option<&[i64]>,
    now_ms: i64,
) -> iris_changeset::Result<Vec<i64>> {
    let author = &Author {
        kind: AuthorKind::Person,
        name: None,
        session: None,
        job: None,
    };
    let refused = |why: String| iris_changeset::Error::Refused(why);
    let entry: Option<(String, String, String, String, bool)> = c
        .query_row(
            "SELECT a.verb, a.args, l.state, l.undo,
                    EXISTS (SELECT 1 FROM ledger_undo u JOIN changeset_action o ON o.id = u.action_id
                            WHERE u.ledger_id = l.id
                              AND coalesce(o.state, 'proposed')
                                  IN ('proposed', 'in_review', 'approved'))
             FROM ledger l JOIN changeset_action a ON a.id = l.action_id WHERE l.id = ?1",
            [ledger],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let (verb, args, state, undo, open) = entry.ok_or(iris_changeset::Error::NotFound)?;
    if !matches!(state.as_str(), "applied" | "failed") || undo != "inverse" {
        return Err(refused(format!("l-{ledger} has no undo: it is {state}")));
    }
    // While part undos are open, only a message that is free can start one. An
    // entry with no messages has none, so one undo of it is open at a time.
    if open && !free(c, ledger)? {
        return Err(refused(format!("an undo of l-{ledger} is open")));
    }
    let verb_back = inverse(&verb).ok_or_else(|| refused(format!("{verb} has no undo")))?;
    // A state entry changes items: submit resolves them, and refuses an
    // entry with no item in the store.
    let restore = verb_back == Verb::Restore;
    let args = if verb == "draft" {
        change_args(c, ledger)?
    } else {
        if !restore && !free(c, ledger)? {
            return Err(refused(format!(
                "l-{ledger} changed no message that is in the mirror and not back"
            )));
        }
        // The same arguments: none, or the label name. `restore` takes none.
        if restore {
            "{}".into()
        } else {
            args
        }
    };
    let why = format!("Undo of l-{ledger}");
    let cs = iris_changeset::create_in(c, author, now_ms)?;
    let first = add(c, cs, 1, verb_back, &args, &why, ledger)?;
    match part {
        Some(part) => {
            for m in part {
                c.execute(
                    "INSERT INTO ledger_undo_part(action_id, message_id) VALUES (?1, ?2)",
                    [first, *m],
                )?;
            }
        }
        // The rest can have many messages: their IDs stay in SQLite.
        None if open => {
            c.execute(
                "INSERT INTO ledger_undo_part(action_id, message_id)
                 SELECT ?2, lm.message_id FROM ledger_message_back lm
                 JOIN message m ON m.id = lm.message_id AND m.gone_at IS NULL
                 WHERE lm.ledger_id = ?1 AND lm.done = 1 AND lm.back = 0 AND lm.open = 0",
                [ledger, first],
            )?;
        }
        None => {}
    }
    link(c, first, ledger, 1)?;
    if verb == "trash" && no_inbox(c, ledger, first)? {
        let second = add(c, cs, 2, Verb::Archive, "{}", &why, ledger)?;
        c.execute(
            "INSERT INTO ledger_undo_part(action_id, message_id)
             SELECT ?2, message_id FROM ledger_undo_part WHERE action_id = ?1",
            [first, second],
        )?;
        link(c, second, ledger, 2)?;
    }
    iris_changeset::submit_in(c, cs, author, &why, now_ms)?;
    #[allow(clippy::type_complexity)]
    let actions: Vec<(i64, i64, i64, String, Option<String>, Option<String>)> = {
        let mut st = c.prepare(
            "SELECT id, revision, n, state, hash, reason FROM changeset_action
             WHERE changeset_id = ?1 ORDER BY n",
        )?;
        let rows = st.query_map([cs], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut ids = Vec::with_capacity(actions.len());
    for (id, revision, n, state, hash, reason) in actions {
        // A denial of submit rolls the undo back.
        if state != "proposed" {
            return Err(refused(format!(
                "the undo is {state}: {}",
                reason.unwrap_or_default()
            )));
        }
        let action = ActionId {
            changeset: cs,
            revision,
            n,
        };
        iris_changeset::approve_in(c, action, &hash.unwrap_or_default(), now_ms)?;
        ids.push(id);
    }
    Ok(ids)
}

/// The draft change entry has a later entry of its draft, or its draft is
/// sent or has a claimed send (change spec, section 3).
pub const CHANGE_LATER: &str =
    "The draft changed or went out after this change. Iris cannot undo it.";

/// The arguments of the undo of the draft change entry `ledger`: the
/// content before the change, with no subject for a reply (the draft keeps
/// its subject). The same expression as the trigger `ledger_undo_insert`
/// (migration 60). Refuses an entry that is not the newest entry of its
/// draft (view `ledger_can_undo`).
fn change_args(c: &Connection, ledger: i64) -> iris_changeset::Result<String> {
    let args: Option<Option<String>> = c
        .query_row(
            "SELECT CASE WHEN EXISTS (SELECT 1 FROM ledger_can_undo v WHERE v.ledger_id = l.id)
                    THEN CASE WHEN json_extract(l.ops, '$.thread') IS NULL
                           THEN json(json_extract(l.pre, '$.draft.content'))
                         ELSE json_remove(json_extract(l.pre, '$.draft.content'), '$.subject') END
                    END
             FROM ledger l WHERE l.id = ?1 AND json_extract(l.ops, '$.call') = 'drafts.update'",
            [ledger],
            |r| r.get(0),
        )
        .optional()?;
    match args {
        None => Err(iris_changeset::Error::Refused(format!(
            "l-{ledger} has no undo: it made no change of a draft"
        ))),
        Some(None) => Err(iris_changeset::Error::Refused(CHANGE_LATER.into())),
        Some(Some(a)) => Ok(a),
    }
}

/// True if an undo of a message of the entry can start now: with `done`, not
/// gone, not back, and in no open undo.
fn free(c: &Connection, ledger: i64) -> rusqlite::Result<bool> {
    c.query_row(
        "SELECT EXISTS (SELECT 1 FROM ledger_message_back lm
           JOIN message m ON m.id = lm.message_id AND m.gone_at IS NULL
           WHERE lm.ledger_id = ?1 AND lm.done = 1 AND lm.back = 0 AND lm.open = 0)",
        [ledger],
        |r| r.get(0),
    )
}

/// True if step 1 (`first`) of the undo of a `trash` has a message with no
/// `INBOX` before the trash, so the undo needs step 2.
fn no_inbox(c: &Connection, ledger: i64, first: i64) -> rusqlite::Result<bool> {
    c.query_row(
        "SELECT EXISTS (SELECT 1 FROM ledger_message_back lm
           JOIN message m ON m.id = lm.message_id AND m.gone_at IS NULL
           WHERE lm.ledger_id = ?1 AND lm.done = 1 AND lm.back = 0
             AND NOT EXISTS (SELECT 1 FROM json_each(lm.pre) WHERE value = 'INBOX')
             AND (NOT EXISTS (SELECT 1 FROM ledger_undo_part WHERE action_id = ?2)
                  OR EXISTS (SELECT 1 FROM ledger_undo_part p
                             WHERE p.action_id = ?2 AND p.message_id = lm.message_id)))",
        [ledger, first],
        |r| r.get(0),
    )
}

/// Add action `n` of the undo to the draft `cs`, and give its row ID. The
/// target is the entry `ledger`: submit takes its messages from the ledger, so
/// no list of message IDs is in memory (section 9). The rows of
/// `ledger_undo_part` limit it to a part (migration 75). They come before the
/// link ([`link`]).
fn add(
    c: &Connection,
    cs: i64,
    n: i64,
    verb: Verb,
    args: &str,
    why: &str,
    ledger: i64,
) -> rusqlite::Result<i64> {
    let targets = serde_json::json!({ "ledger": [format!("l-{ledger}")] }).to_string();
    c.execute(
        "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args, why)
         VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6)",
        params![cs, n, verb.as_str(), targets, args, why],
    )?;
    Ok(c.last_insert_rowid())
}

/// Link the action to the entry that it undoes (migration 23).
fn link(c: &Connection, action: i64, ledger: i64, step: i64) -> rusqlite::Result<()> {
    c.execute(
        "INSERT INTO ledger_undo(action_id, ledger_id, step) VALUES (?1, ?2, ?3)",
        params![action, ledger, step],
    )?;
    Ok(())
}
