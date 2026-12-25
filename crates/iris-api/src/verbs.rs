//! The state verbs of the web client (specification 2, section 4): the
//! person closes, declines or defers one commitment, skips a feed item,
//! mutes a conversation or dismisses a signal. As for an undo
//! (section 7.4), the engine makes a changeset with the author `person` and
//! one action, and the choice of the person is the approval. The action
//! applies in the same request, through the one apply path
//! (`iris_apply::apply_state`) and its ledger entry.

use iris_changeset::{ActionId, Author, AuthorKind, Verb};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::{item, Error, Result};

/// The body of a verb request. `reason` is optional for each verb but
/// `defer`, which needs `date` (`YYYY-MM-DD`).
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VerbBody {
    pub reason: Option<String>,
    pub date: Option<String>,
    /// For a commitment that you owe: the mails (`m-103`) that the person saw.
    /// The conversation of the same mail ends with it ([`crate::later::rest_with`]).
    pub seen: Option<Vec<String>>,
}

/// The most characters of a reason: the limit of submit.
pub use iris_changeset::MAX_REASON;

/// Apply the verb `verb` (`close`, `decline`, `defer`, `skip`, `mute` or `dismiss`) of the person to
/// the item `id`. Gives the item after the change, or `None` when no item
/// has the ID. A body that is not valid is [`Error::Query`]. An item that
/// the verb cannot change (for example, a commitment that is `done`) is
/// [`Error::Conflict`] with the reason of the failed ledger entry. `entry` of
/// the answer is the ledger entry (`l-<n>`) of this change: [`undo_decision`]
/// takes it back. `changed` is false when the item had this decision already
/// (the same `defer` again): then `entry` can be the decision of another window.
pub fn apply_verb(
    store: &iris_store::Store,
    id: &str,
    verb: &str,
    b: &VerbBody,
    now_ms: i64,
) -> Result<Option<Value>> {
    let (verb, args, why) = parse(verb, b)?;
    let seen = crate::later::seen_mails(b.seen.as_deref().unwrap_or_default())?;
    let Some(row) = row(store, id)? else {
        return Ok(None);
    };
    // One transaction: the changeset, the submit, the approval, the change and
    // what ends with it. If the submit denies the action, nothing stays. An
    // entry that failed stays.
    let mut refused = None;
    let done = store.write(|tx| {
        // An `Err` rolls back what each step wrote.
        let no = || iris_store::Error::Query(String::new());
        // A reason is new words of the person, so it makes a new entry.
        if let (Verb::Defer, Some(day), None) = (verb, &b.date, &b.reason) {
            if let Some(entry) = crate::later::deferred_by(tx, row, day, now_ms)? {
                return Ok(Ok((entry, false)));
            }
        }
        let (_, actions) = match approve_in(tx, &[id], verb, &args, &why, now_ms) {
            Ok(made) => made,
            Err(iris_changeset::Error::Store(e)) => return Err(e),
            Err(e) => {
                refused = Some(Error::Query(e.to_string()));
                return Err(no());
            }
        };
        let action = actions[0];
        match iris_apply::apply_state_in(tx, action) {
            Ok(_) | Err(iris_apply::Error::NotApproved(_)) => {}
            Err(iris_apply::Error::Store(e)) => return Err(e),
            Err(e) => return Err(iris_store::Error::Query(e.to_string())),
        }
        let entry: Option<(i64, String, Option<String>)> = tx
            .query_row(
                "SELECT id, state, error FROM ledger WHERE action_id = ?1",
                [action],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        Ok(match entry {
            Some((entry, state, _)) if state == "applied" => {
                if b.seen.is_some() {
                    crate::later::rest_with(tx, row, entry, &seen, now_ms)?;
                }
                Ok((entry, true))
            }
            Some((_, _, error)) => Err(error.unwrap_or_else(|| "the change failed".into())),
            None => Err(tx
                .query_row(
                    "SELECT reason FROM changeset_action WHERE id = ?1",
                    [action],
                    |r| r.get::<_, Option<String>>(0),
                )?
                .unwrap_or_else(|| "the change did not apply".into())),
        })
    });
    if let Some(e) = refused {
        return Err(e);
    }
    let (entry, changed) = done?.map_err(Error::Conflict)?;
    Ok(item(store, id)?.map(|mut doc| {
        doc["entry"] = format!("l-{entry}").into();
        doc["changed"] = changed.into();
        doc
    }))
}

/// The row of the item `id`, or `None` when [`item`] does not show it.
fn row(store: &iris_store::Store, id: &str) -> Result<Option<i64>> {
    Ok(item(store, id)?
        .and(iris_store::parse_id(id))
        .map(|(_, row)| row))
}

/// The ledger entry (`l-<n>`) of the last decision on the item `id`, if the
/// person can take it back now (`iris_apply::last_decision`), in `entry`. The
/// outer `None`: no item has the ID.
pub fn last_decision(store: &iris_store::Store, id: &str, now: i64) -> Result<Option<Back>> {
    let Some(row) = row(store, id)? else {
        return Ok(None);
    };
    let (entry, away) = store.read_snapshot(|c| {
        Ok((
            iris_apply::last_decision(c, row)?,
            crate::later::away_now(c, "v", row, now)?,
        ))
    })?;
    Ok(Some(Back {
        entry: entry.map(|n| format!("l-{n}")),
        away,
    }))
}

/// The answer of `GET /api/items/{id}/undo`: the ways back from what the
/// person did with the item. `away`: the person set the conversation aside,
/// and `POST /api/later/remove` brings it back.
#[derive(Debug, Serialize)]
pub struct Back {
    pub entry: Option<String>,
    pub away: Option<crate::later::Away>,
}

/// The body of `POST /api/items/{id}/undo`.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Undo {
    pub entry: Option<String>,
}

/// Take back the decision `entry` on the item `id`, in one transaction. Gives
/// the item after it, or `None` when no item has the ID. An entry that is
/// undone changes nothing. An entry that is not the last decision is
/// [`Error::Conflict`], and nothing is written.
pub fn undo_decision(
    store: &iris_store::Store,
    id: &str,
    undo: &Undo,
    now_ms: i64,
) -> Result<Option<Value>> {
    let entry = entry_of(undo)?;
    let Some(row) = row(store, id)? else {
        return Ok(None);
    };
    take_back(store, |tx| iris_apply::undo_last_in(tx, row, entry, now_ms))?;
    item(store, id)
}

/// The body of `POST /api/brief/bundle-<rule>/skip`: the item at the top of the
/// bundle that the person saw, and the count of things that the bundle had then.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SkipBody {
    pub newest: String,
    pub count: Option<i64>,
}

/// The answer of a skip of a bundle: the changeset (`cs-<n>`) with one `skip`
/// for each item. [`undo_skips`] takes it back.
#[derive(Debug, Serialize)]
pub struct Skipped {
    pub changeset: Option<String>,
}

/// The reason of the changeset that skips the bundle of `rule`. Only
/// [`skip_bundle`] writes it, so [`bundle_done`] finds the changeset by it.
fn bundle_reason(rule: u32) -> String {
    format!("You read the bundle of rule {rule}.")
}

/// The newest changeset of the person that skipped the bundle of `rule` and has
/// a skip that can go back ([`undo_skips`]). An item that changed after its skip
/// cannot.
pub(crate) fn bundle_done(c: &rusqlite::Connection, rule: u32) -> rusqlite::Result<Option<String>> {
    use rusqlite::OptionalExtension as _;
    c.query_row(
        "SELECT c.id FROM changeset c WHERE c.author_kind = 'person' AND c.why = ?1
            AND EXISTS (SELECT 1 FROM changeset_action a JOIN ledger l ON l.action_id = a.id
                          JOIN ledger_can_undo u ON u.ledger_id = l.id
                          JOIN action_item ai ON ai.action_id = a.id
                          JOIN item i ON i.id = ai.item_id AND i.status = 'skipped'
                         WHERE a.changeset_id = c.id AND a.verb = 'skip')
          ORDER BY c.id DESC LIMIT 1",
        [bundle_reason(rule)],
        |r| r.get(0).map(iris_changeset::format_changeset_id),
    )
    .optional()
}

/// Skip each feed item of the bundle `name` from the item `newest` on, in one
/// changeset and one transaction. An item of another form stays: it needs an
/// answer of its own. Gives the changeset (`null` when no item was there to
/// skip, or when `newest` left the bundle), or `None` when `name` is no bundle.
/// With `count`, it is [`Error::Conflict`] when the bundle has more things from
/// `newest` on: a change of the rules can put an older thing in the bundle.
pub fn skip_bundle(
    store: &iris_store::Store,
    name: &str,
    b: &SkipBody,
    now_ms: i64,
) -> Result<Option<Skipped>> {
    use iris_store::Kind::{Commitment, Conversation, Feed, Record, Signal};
    let newest = match iris_store::parse_id(&b.newest) {
        Some((Commitment | Conversation | Feed | Record | Signal, row)) => row,
        _ => return Err(Error::Query("newest is not an item ID".into())),
    };
    let Some(rule) = crate::read::bundle_rule(name) else {
        return Ok(None);
    };
    let reason = VerbBody {
        reason: Some(bundle_reason(rule)),
        ..VerbBody::default()
    };
    let (verb, args, why) = parse("skip", &reason)?;
    let mut refused = None;
    let done = store.write(|tx| {
        // An `Err` rolls back what each step wrote.
        let no = || iris_store::Error::Query(String::new());
        let (ids, from) = crate::read::unread_of_bundle(tx, rule, newest, now_ms)?;
        if b.count.is_some_and(|saw| from > saw) {
            refused = Some("This has a thing that you did not see. Look at it first.".into());
            return Err(no());
        }
        if ids.is_empty() {
            return Ok(Skipped { changeset: None });
        }
        let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
        let (cs, actions) = match approve_in(tx, &ids, verb, &args, &why, now_ms) {
            Ok(made) => made,
            Err(iris_changeset::Error::Store(e)) => return Err(e),
            Err(e) => {
                refused = Some(e.to_string());
                return Err(no());
            }
        };
        for action in actions {
            match iris_apply::apply_state_in(tx, action) {
                Ok(iris_apply::Outcome::Applied(_)) => {}
                Err(iris_apply::Error::Store(e)) => return Err(e),
                _ => {
                    refused = Some("Iris cannot do this now.".into());
                    return Err(no());
                }
            }
        }
        Ok(Skipped {
            changeset: Some(iris_changeset::format_changeset_id(cs)),
        })
    });
    match refused {
        Some(reason) => Err(Error::Conflict(reason)),
        None => Ok(Some(done?)),
    }
}

/// Take back each `skip` of the changeset with the row ID `changeset`, in one
/// transaction. A skip that is undone changes nothing. A changeset that is not
/// of the person, or with no skip that can go back, is [`Error::Conflict`],
/// and nothing is written.
pub(crate) fn undo_skips(store: &iris_store::Store, changeset: i64, now_ms: i64) -> Result<()> {
    take_back(store, |tx| iris_apply::undo_skips_in(tx, changeset, now_ms))
}

fn entry_of(undo: &Undo) -> Result<i64> {
    undo.entry
        .as_deref()
        .and_then(crate::ledger::parse_id)
        .ok_or_else(|| Error::Query("entry is not a ledger ID".into()))
}

/// Run one undo in a write transaction. When it says no, nothing is written.
fn take_back(
    store: &iris_store::Store,
    undo: impl Fn(&rusqlite::Transaction) -> iris_store::Result<bool>,
) -> Result<()> {
    let mut refused = false;
    let done = store.write(|tx| {
        refused = !undo(tx)?;
        if refused {
            // An `Err` rolls back what the undo wrote.
            return Err(iris_store::Error::Query(String::new()));
        }
        Ok(())
    });
    if refused {
        return Err(Error::Conflict("Iris cannot take this back now.".into()));
    }
    Ok(done?)
}

/// Make a changeset of the person with the action `verb` on each of the items
/// `ids`, approved by the person, in the write transaction of the caller.
/// Gives the row IDs of the changeset and of the actions.
pub(crate) fn approve_in(
    c: &rusqlite::Connection,
    ids: &[&str],
    verb: Verb,
    args: &Map<String, Value>,
    why: &str,
    now_ms: i64,
) -> iris_changeset::Result<(i64, Vec<i64>)> {
    let person = Author {
        kind: AuthorKind::Person,
        name: None,
        session: None,
        job: None,
    };
    let cs = iris_changeset::create_in(c, &person, now_ms)?;
    for id in ids {
        iris_changeset::add_action_in(c, cs, &person, verb, &[id], args, None)?;
    }
    iris_changeset::submit_in(c, cs, &person, why, now_ms)?;
    type Row = (i64, i64, Option<String>, Option<String>, i64);
    let rows: Vec<Row> = c
        .prepare(
            "SELECT id, n, state, reason, revision FROM changeset_action
              WHERE changeset_id = ?1 ORDER BY n",
        )?
        .query_map([cs], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut actions = Vec::with_capacity(rows.len());
    for (row, n, state, reason, revision) in rows {
        if state.as_deref() != Some("proposed") {
            return Err(iris_changeset::Error::Refused(
                reason.unwrap_or_else(|| "the submit did not propose the action".into()),
            ));
        }
        let (_, hash) = iris_changeset::hash(c, row)?;
        let action = ActionId {
            changeset: cs,
            revision,
            n,
        };
        iris_changeset::approve_in(c, action, &hash, now_ms)?;
        actions.push(row);
    }
    Ok((cs, actions))
}

/// The verb, its arguments and the reason of the changeset.
pub(crate) fn parse(verb: &str, b: &VerbBody) -> Result<(Verb, Map<String, Value>, String)> {
    let mut args = Map::new();
    let reason = match b.reason.as_deref().map(str::trim) {
        Some("") => return Err(Error::Query("the reason is blank".into())),
        Some(r) if r.chars().count() > MAX_REASON => {
            return Err(Error::Query(format!(
                "the reason is longer than {MAX_REASON} characters"
            )))
        }
        r => r.map(str::to_string),
    };
    let (verb, why) = match verb {
        "close" | "decline" | "skip" | "mute" | "dismiss" => {
            if b.date.is_some() {
                return Err(Error::Query(format!("{verb} takes no date")));
            }
            let (v, default) = match verb {
                "close" => (Verb::Close, "Done."),
                "decline" => (Verb::Decline, "Declined."),
                "skip" => (Verb::Skip, "Skipped."),
                "mute" => (Verb::Mute, "Muted."),
                _ => (Verb::Dismiss, "Dismissed."),
            };
            let why = reason.unwrap_or_else(|| default.into());
            args.insert("reason".into(), why.clone().into());
            (v, why)
        }
        "defer" => {
            let Some(date) = &b.date else {
                return Err(Error::Query("defer needs a date (YYYY-MM-DD)".into()));
            };
            args.insert("date".into(), date.clone().into());
            (
                Verb::Defer,
                reason.unwrap_or_else(|| format!("Later, on {date}.")),
            )
        }
        other => return Err(Error::Query(format!("unknown verb {other}"))),
    };
    Ok((verb, args, why))
}
