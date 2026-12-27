//! Watches (card R5-07): the routes `/api/watches` and the verb
//! `iris watch` call these functions.

use iris_store::{format_id, parse_id, Kind, Store};
use serde::Serialize;

use crate::read::{rfc3339, summaries};
use crate::{Error, MessageSummary, Result};

#[derive(Debug, Serialize, PartialEq)]
pub struct Watch {
    /// The `w-` ID.
    pub id: String,
    /// The search text (specification 1, section 5.6).
    pub text: String,
    pub created: String,
    /// `waits`, or `arrived` after the one notice.
    pub state: &'static str,
    /// The time when the engine found the message.
    pub arrived: Option<String>,
    /// The first new message that matched. `None` while the watch waits, and
    /// after the sync marked the message gone.
    pub message: Option<MessageSummary>,
    /// The day until which the person set the watch aside, while it is away
    /// (`crate::later`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub away: Option<String>,
}

/// Each watch, newest first.
pub fn watches(store: &Store) -> Result<Vec<Watch>> {
    let rows = store.watches()?;
    Ok(store.read(|c| {
        let away = crate::later::away(c, "'w'", crate::now_ms())?;
        let mut out = Vec::with_capacity(rows.len());
        for w in rows {
            let message = match w.message {
                Some(m) => summaries(c, &[m])?.pop(),
                None => None,
            };
            let id = format_id(Kind::Watch, w.id);
            out.push(Watch {
                away: away.get(&id).and_then(|d| d.as_str()).map(String::from),
                id,
                text: w.text,
                created: rfc3339(w.created_at),
                state: if w.message.is_some() {
                    "arrived"
                } else {
                    "waits"
                },
                arrived: w.arrived_at.map(rfc3339),
                message,
            });
        }
        Ok(out)
    })?)
}

/// Add a watch. Gives its `w-` ID.
pub fn add_watch(store: &Store, text: &str, now_ms: i64) -> Result<String> {
    Ok(format_id(Kind::Watch, store.add_watch(text, now_ms)?))
}

/// Remove a watch by its `w-` ID. `person_at` is the time of a removal by
/// the person, or `None` when an agent can be the caller
/// ([`Store::end_watch`]). Gives the IDs of what ended, and none if there is no such
/// watch.
pub fn remove_watch(store: &Store, id: &str, person_at: Option<i64>) -> Result<Vec<String>> {
    end_watch(store, id, person_at, None)
}

/// [`remove_watch`], and `seen` is the `m-` ID of the mail that the person saw with the
/// watch: the person is done with this mail, so all that it came with ends too.
/// [`Error::Conflict`] when the watch has another mail now.
pub fn end_watch(
    store: &Store,
    id: &str,
    person_at: Option<i64>,
    seen: Option<&str>,
) -> Result<Vec<String>> {
    let seen = match seen.map(|m| (m, parse_id(m))) {
        None => None,
        Some((_, Some((Kind::Message, row)))) => Some(row),
        Some((m, _)) => return Err(Error::Query(format!("not a message ID: {m:?}"))),
    };
    let ended = store.end_watch(row_of(id)?, person_at, seen);
    Ok(crate::notice::ids(ended.map_err(refused)?))
}

/// The store refuses a step on a watch, because of what is there now: a 409.
pub(crate) fn refused(e: iris_store::Error) -> Error {
    match e {
        iris_store::Error::Watch(why) => Error::Conflict(why.into()),
        e => e.into(),
    }
}

/// Bring back a watch that the person removed (card R6-41). Gives false if
/// there is no such watch. [`Error::Conflict`] when 100 watches wait already.
pub fn restore_watch(store: &Store, id: &str) -> Result<bool> {
    store.restore_watch(row_of(id)?).map_err(refused)
}

fn row_of(id: &str) -> Result<i64> {
    match parse_id(id) {
        Some((Kind::Watch, row)) => Ok(row),
        _ => Err(Error::Query(format!("not a watch ID: {id:?}"))),
    }
}
