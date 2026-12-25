//! Watches (card R5-07, `docs/specs/2026-11-16-watch.md`): a search text
//! that gives one notice when a new message matches.

use rusqlite::{params, OptionalExtension};

use crate::{Error, Query, Result, Store};

/// The most characters of the text of a watch.
pub const TEXT_MAX: usize = 500;
/// The most watches that wait at one time. Each check of the engine runs
/// one search for each.
// shortcut: a fixed number, so the check stays small. Make it a setting if a
// person needs more.
pub const WAIT_MAX: i64 = 100;
/// A match must have a date at most this long before the watch. Mail that
/// Gmail got just before the watch, and that was not in the mirror yet, can
/// match. Old mail that a first sync or a full resync adds cannot.
pub const SINCE_MARGIN_MS: i64 = 3_600_000;

/// The SQL condition "the watch `watch` has a match that is still a safe
/// arrival": the same rule as a new arrival (`not_received!`), so not
/// hostile mail now, not your own sent mail, and not a draft or a copy. A match that
/// became hostile mail after the check (a model `phishing` mark, a `hostile`
/// sender, the label `SPAM`) gives no notice: the watch waits again, and a
/// later safe arrival can match (decision D33).
macro_rules! safe_match {
    () => {
        concat!(
            "(watch.message_id IS NOT NULL AND NOT EXISTS (
               SELECT 1 FROM message m WHERE m.id = watch.message_id AND ",
            not_received!(),
            "))"
        )
    };
}

/// The columns of a [`Watch`]: the match and its time only when it is safe.
const COLUMNS: &str = concat!(
    "id, text, created_at, CASE WHEN ",
    safe_match!(),
    " THEN message_id END, CASE WHEN ",
    safe_match!(),
    " THEN arrived_at END"
);

/// The SQL condition "the watch `watch` arrived": its match is safe now.
pub const ARRIVED: &str = safe_match!();

/// One watch, as `iris watch list` and the API show it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Watch {
    pub id: i64,
    pub text: String,
    pub created_at: i64,
    /// The first new message that matched. `None` while the watch waits,
    /// also when the match is hostile mail now.
    pub message: Option<i64>,
    pub arrived_at: Option<i64>,
}

impl Store {
    /// Add a watch for `text` (the search syntax of specification 1,
    /// section 5.6). Only a message that the mirror gets after this call
    /// can match. Gives the row ID. When a watch waits for the same words
    /// already (capital letters do not count), it gives that one: two
    /// watches would give two notices for one mail. The check and the write
    /// are one transaction, so two windows cannot add both.
    pub fn add_watch(&self, text: &str, now_ms: i64) -> Result<i64> {
        let text = text.trim();
        if text.is_empty() {
            return Err(Error::Watch("the watch has no search text"));
        }
        if text.chars().count() > TEXT_MAX {
            return Err(Error::Watch("the search text has more than 500 characters"));
        }
        Query::parse(text)?;
        self.write(|tx| {
            let waiting: Vec<(i64, String)> = tx
                .prepare(concat!(
                    "SELECT id, text FROM watch WHERE NOT ",
                    safe_match!(),
                    " ORDER BY id"
                ))?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            let words = text.to_lowercase();
            if let Some((id, _)) = waiting.iter().find(|(_, t)| t.to_lowercase() == words) {
                return Ok(*id);
            }
            if waiting.len() as i64 >= WAIT_MAX {
                return Err(Error::Watch("100 watches wait already: remove one first"));
            }
            tx.execute(
                "INSERT INTO watch(text, created_at, after_message)
                 VALUES (?1, ?2, (SELECT coalesce(max(id), 0) FROM message))",
                params![text, now_ms],
            )?;
            Ok(tx.last_insert_rowid())
        })
    }

    /// Each watch, newest first.
    pub fn watches(&self) -> Result<Vec<Watch>> {
        self.read(|c| {
            let mut st = c.prepare(&format!("SELECT {COLUMNS} FROM watch ORDER BY id DESC"))?;
            let rows = st.query_map([], |r| {
                Ok(Watch {
                    id: r.get(0)?,
                    text: r.get(1)?,
                    created_at: r.get(2)?,
                    message: r.get(3)?,
                    arrived_at: r.get(4)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }

    /// Remove a watch: one that waits, or one whose notice the person saw.
    /// Gives false if there is no such watch.
    pub fn remove_watch(&self, id: i64) -> Result<bool> {
        self.write(|tx| Ok(tx.execute("DELETE FROM watch WHERE id = ?1", [id])? > 0))
    }

    /// Find the first new match of each watch that waits, and keep it. Each
    /// watch matches one time only. A watch whose match became hostile mail
    /// waits again. Gives the pairs (watch, message) that matched in this
    /// call.
    pub fn check_watches(&self, now_ms: i64) -> Result<Vec<(i64, i64)>> {
        let waiting: Vec<(i64, String, i64, i64)> = self.read(|c| {
            let mut st = c.prepare(concat!(
                "SELECT id, text, created_at, after_message FROM watch
                 WHERE NOT ",
                safe_match!(),
                " ORDER BY id"
            ))?;
            let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })?;
        let mut found = Vec::new();
        for (id, text, created_at, after) in waiting {
            // The text was valid at the add. If a later version of the
            // syntax refuses it, the watch waits, and the list shows it.
            let Ok(q) = Query::parse(&text) else { continue };
            // The search and the write are one transaction, so a message
            // that goes gone between the two cannot match.
            let hit = self.write(|tx| {
                let Some(m) = q.first_arrival(tx, after, created_at - SINCE_MARGIN_MS)? else {
                    return Ok(None);
                };
                let set = tx.execute(
                    concat!(
                        "UPDATE watch SET message_id = ?2, arrived_at = ?3
                         WHERE id = ?1 AND NOT ",
                        safe_match!()
                    ),
                    params![id, m, now_ms],
                )?;
                Ok((set > 0).then_some(m))
            })?;
            if let Some(m) = hit {
                found.push((id, m));
            }
        }
        Ok(found)
    }

    /// One watch by row ID.
    pub fn watch(&self, id: i64) -> Result<Option<Watch>> {
        self.read(|c| {
            Ok(c.query_row(
                &format!("SELECT {COLUMNS} FROM watch WHERE id = ?1"),
                [id],
                |r| {
                    Ok(Watch {
                        id: r.get(0)?,
                        text: r.get(1)?,
                        created_at: r.get(2)?,
                        message: r.get(3)?,
                        arrived_at: r.get(4)?,
                    })
                },
            )
            .optional()?)
        })
    }
}
