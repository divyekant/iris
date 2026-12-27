//! The delete of a draft of Iris and its way back
//! (docs/specs/2026-12-27-delete-a-draft.md, section 3). The delete is the
//! verb `trash` on the message of the draft, approved by the person. The
//! engine applies it at its next step, as each approved action.

use iris_apply::Restored;
use iris_changeset::{format_changeset_id, parse_changeset_id, Verb, ONLY_ONE};
use iris_store::{format_id, parse_id, Kind, Store};
use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::{verbs::approve_in, Error, Result};

const WHY: &str = "You deleted the draft.";
/// The mirror has no message of the draft, or more than one.
pub const NOT_SEEN: &str =
    "Iris does not see this draft in your mailbox yet. Try again in a minute.";
pub const COMES_BACK: &str = "Iris brings the draft back now. Try again in a minute.";
pub const GOES_NOW: &str = "Iris deletes the draft now. Try again in a minute.";
pub const ELSEWHERE: &str = "Take the draft out of the trash in your mail program.";
pub const NEWER: &str = "You deleted this draft again after that. This does not bring it back.";

pub const GONE: &str = "The draft is not in the trash of your mailbox any more.";

/// The body of `POST /api/drafts/{d-N}/delete`: the version of the draft that
/// the person saw.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeleteBody {
    pub version: String,
}

/// The body of `POST /api/drafts/{d-N}/restore`: the `changeset` that the
/// delete gave.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RestoreBody {
    pub changeset: String,
}

/// The answer of a delete.
pub enum Deleted {
    /// 200: the draft and the changeset of the delete. `null` when the person
    /// moved the draft to the trash in the mail program.
    Trash(Value),
    /// 409: the draft has another version than the one that the person saw.
    Stale,
}

/// Delete the draft `id`. A second try gives the first answer. `None` if there
/// is no such draft. A refusal is [`Error::Conflict`], and nothing is written.
pub fn delete(store: &Store, id: &str, b: &DeleteBody, now_ms: i64) -> Result<Option<Deleted>> {
    let Some((Kind::Draft, draft)) = parse_id(id) else {
        return Ok(None);
    };
    let refused = std::cell::Cell::new(None);
    let refuse = |why: &str| {
        refused.set(Some(why.to_string()));
        // It rolls back what each step wrote.
        iris_changeset::Error::Refused(String::new())
    };
    let done = iris_changeset::transaction(store, |c| {
        let exists: bool = c.query_row(
            "SELECT EXISTS (SELECT 1 FROM draft d JOIN account a ON a.id = d.account_id
               WHERE d.id = ?1 AND (a.state IS NULL OR a.state NOT IN ('removing', 'removed')))",
            [draft],
            |r| r.get(0),
        )?;
        if !exists {
            return Ok(None);
        }
        let answer = |changeset: Option<i64>| {
            Some(Deleted::Trash(json!({
                "draft": format_id(Kind::Draft, draft),
                "changeset": changeset.map(format_changeset_id),
            })))
        };
        let message = iris_changeset::draft_message(c, draft)?;
        if let Some(m) = message {
            // An undo has two steps. After the first one the draft is not in the
            // trash, and the second one can still wait.
            let first = earlier(c, m.message)?;
            if matches!(first, Some((_, true))) {
                return Err(refuse(COMES_BACK));
            }
            if iris_changeset::draft_trashed(c, draft)? {
                return Ok(answer(first.and_then(|(cs, _)| cs)));
            }
        }
        if iris_changeset::draft_version(c, draft)?.as_deref() != Some(b.version.as_str()) {
            return Ok(Some(Deleted::Stale));
        }
        if let Some(why) = iris_changeset::change_blocked(c, draft, 0, now_ms)? {
            return Err(refuse(&why));
        }
        let Some(m) = message else {
            return Err(refuse(NOT_SEEN));
        };
        let target = format_id(Kind::Message, m.message);
        let (cs, _) = approve_in(c, &[&target], Verb::Trash, &Map::new(), WHY, now_ms).map_err(
            |e| match e {
                iris_changeset::Error::Store(_) => e,
                e => refuse(&e.to_string()),
            },
        )?;
        Ok(answer(Some(cs)))
    });
    match (done, refused.into_inner()) {
        (_, Some(why)) => Err(Error::Conflict(why)),
        (Ok(v), None) => Ok(v),
        (Err(iris_changeset::Error::Store(e)), None) => Err(Error::Store(e)),
        (Err(e), None) => Err(Error::Conflict(e.to_string())),
    }
}

/// The changeset of the person that moved `message` to the trash, or that
/// waits to do it, and if its undo is open. The changeset is `None` if it has
/// other mail too: only Activity can take back such a delete.
fn earlier(c: &Connection, message: i64) -> rusqlite::Result<Option<(Option<i64>, bool)>> {
    c.query_row(
        &format!(
            "SELECT CASE WHEN {ONLY_ONE} THEN a.changeset_id END, coalesce(b.open, 0)
         FROM action_message am
         JOIN changeset_action a ON a.id = am.action_id
         JOIN changeset cs ON cs.id = a.changeset_id
         LEFT JOIN ledger l ON l.action_id = a.id
         LEFT JOIN ledger_message_back b ON b.ledger_id = l.id AND b.message_id = am.message_id
         WHERE am.message_id = ?1 AND a.verb = 'trash' AND cs.author_kind = 'person'
           AND (a.state = 'approved' OR l.state = 'writing' OR (b.done = 1 AND b.back = 0))
         ORDER BY a.id DESC LIMIT 1"
        ),
        [message],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
}

/// Take back the delete `changeset` of the draft `id`. Gives the answer of the
/// delete again, and `back`: `false` while the undo waits for the engine, as the
/// provider can still refuse it. `None` if the changeset is no delete of this draft.
pub fn restore(store: &Store, id: &str, b: &RestoreBody, now_ms: i64) -> Result<Option<Value>> {
    let (Some((Kind::Draft, draft)), Some(cs)) = (parse_id(id), parse_changeset_id(&b.changeset))
    else {
        return Ok(None);
    };
    let no = |why: &str| Err(Error::Conflict(why.into()));
    match iris_apply::restore_draft(store, draft, cs, now_ms) {
        Ok(None) => Ok(None),
        Ok(Some(done @ (Restored::Done | Restored::Starts))) => Ok(Some(
            json!({"draft": id, "changeset": b.changeset, "back": done == Restored::Done}),
        )),
        Ok(Some(Restored::Writing)) => no(GOES_NOW),
        Ok(Some(Restored::Elsewhere)) => no(ELSEWHERE),
        Ok(Some(Restored::Newer)) => no(NEWER),
        Ok(Some(Restored::Gone)) => no(GONE),
        Err(iris_apply::Error::Store(e)) => Err(Error::Store(e)),
        Err(iris_apply::Error::Undo(why)) => Err(Error::Conflict(why)),
        Err(e) => Err(Error::Store(iris_store::Error::Query(e.to_string()))),
    }
}
