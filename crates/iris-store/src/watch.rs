//! Watches (card R5-07, `docs/specs/2026-11-16-watch.md`): a search text
//! that gives one notice when a new message matches.

use std::collections::BTreeMap;

use rusqlite::{params, OptionalExtension};

use crate::{Error, Kind, Query, Result, Store};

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

/// The SQL condition "the watch `watch` arrived": its match is safe now, and
/// the person did not remove it.
pub const ARRIVED: &str = concat!("(watch.removed_at IS NULL AND ", safe_match!(), ")");

/// The SQL condition "the watch `watch` waits for its mail".
const WAITS: &str = concat!("(watch.removed_at IS NULL AND NOT ", safe_match!(), ")");

const FULL: Error = Error::Watch("100 watches wait already: remove one first");

/// The number of a search (column `watch.search`): the same for each watch
/// whose text has the same [`Query::key`]. It looks at the watches with the SQL
/// condition `among`, and gives `None` when none of them has this search.
fn number_of(c: &rusqlite::Connection, search: &Query, among: &str) -> Result<Option<i64>> {
    let key = search.key(c)?;
    // One text of each search is enough, because all of them have one key.
    let all: Vec<(i64, String)> = c
        .prepare(&format!(
            "SELECT search, text FROM watch WHERE {among} GROUP BY search"
        ))?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (number, text) in all {
        // A text that a later version refuses is no search.
        if let Ok(other) = Query::parse(&text) {
            if other.key(c)? == key {
                return Ok(Some(number));
            }
        }
    }
    Ok(None)
}

/// The first watch that waits and has the search number `number`.
fn waits_with(c: &rusqlite::Connection, number: Option<i64>) -> Result<Option<i64>> {
    Ok(c.query_row(
        &format!("SELECT id FROM watch WHERE search = ?1 AND {WAITS} ORDER BY id LIMIT 1"),
        [number],
        |r| r.get(0),
    )
    .optional()?)
}

/// The watch that waits for the same search as `text`: [`Store::add_watch`]
/// gives this one, and makes no new watch.
pub fn waiting_watch(c: &rusqlite::Connection, text: &str) -> Result<Option<i64>> {
    waits_with(c, number_of(c, &Query::parse(text)?, WAITS)?)
}

/// Migration 81: give each watch the number of its search, and write the
/// mails that the watches have now to `watch_mail`. SQL cannot say which
/// texts are the same search.
///
/// An older store does not know the mails that a watch had before the one that
/// it has now. Each of them was in the store when the watch got a mail last. So
/// a watch that was there at that time takes no mail that is in the store now. A
/// watch that came after that time takes only later mail from its start.
pub(crate) fn number_all(tx: &rusqlite::Connection) -> Result<()> {
    let all: Vec<(i64, String)> = tx
        .prepare("SELECT id, text FROM watch ORDER BY id")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut numbers = BTreeMap::new();
    let mut set = tx.prepare("UPDATE watch SET search = ?2 WHERE id = ?1")?;
    for (id, text) in all {
        let number = match Query::parse(&text) {
            Ok(q) => *numbers.entry(q.key(tx)?).or_insert(id),
            Err(_) => id,
        };
        set.execute([id, number])?;
    }
    tx.execute(
        "INSERT OR IGNORE INTO watch_mail(search, message_id)
         SELECT search, message_id FROM watch WHERE message_id IS NOT NULL",
        [],
    )?;
    tx.execute(
        "UPDATE watch SET after_message =
             max(after_message, (SELECT coalesce(max(id), 0) FROM message))
           FROM (SELECT search AS number, max(arrived_at) AS last FROM watch
                  WHERE message_id IS NOT NULL GROUP BY search)
          WHERE search = number AND created_at <= last",
        [],
    )?;
    Ok(())
}

/// Each watch that waits: its row ID, its text, the time of its start and the
/// newest message of that time.
fn waiting(c: &rusqlite::Connection) -> Result<Vec<(i64, String, i64, i64)>> {
    let mut st = c.prepare(&format!(
        "SELECT id, text, created_at, after_message FROM watch
         WHERE {WAITS} ORDER BY id"
    ))?;
    let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The count of the watches that wait.
fn count(c: &rusqlite::Connection) -> Result<i64> {
    let sql = format!("SELECT count(*) FROM watch WHERE {WAITS}");
    Ok(c.query_row(&sql, [], |r| r.get(0))?)
}

/// Refuse one more watch that waits when [`WAIT_MAX`] watches wait.
fn check_room(tx: &rusqlite::Connection) -> Result<()> {
    if count(tx)? >= WAIT_MAX {
        return Err(FULL);
    }
    Ok(())
}

/// Do `step`, and refuse it when it makes more watches wait than [`WAIT_MAX`]. `step` can bring back
/// more than one watch, and a watch whose mail is hostile now waits too.
fn with_room<T>(tx: &rusqlite::Connection, step: impl FnOnce() -> Result<T>) -> Result<T> {
    let was = count(tx)?;
    let done = step()?;
    let now = count(tx)?;
    if now > was && now > WAIT_MAX {
        return Err(FULL);
    }
    Ok(done)
}

/// The SQL condition "the person was done with the mail of the watch `watch` at another time than
/// the end of this watch". So Undo of this end does not bring the mail back.
const DONE_ELSEWHERE: &str = "EXISTS (SELECT 1 FROM mail_done d
    WHERE d.message_id = watch.message_id AND d.at IS NOT watch.removed_at)";

/// True if [`Store::restore_watch`] can bring the watch back now: no more than [`WAIT_MAX`] watches
/// wait after it. It counts each watch that comes back with this one ([`reopen_mail`]): these
/// wait when their mail is not safe now. `None` if there is no such watch.
pub fn can_restore_watch(c: &rusqlite::Connection, id: i64) -> Result<Option<bool>> {
    Ok(c.query_row(
        &format!(
            "SELECT removed_at IS NULL OR more = 0
                 OR (SELECT count(*) FROM watch WHERE {WAITS}) + more <= ?2
               FROM (SELECT removed_at, CASE WHEN {safe} THEN {DONE_ELSEWHERE}
                       ELSE 1 + (SELECT count(*) FROM watch w WHERE w.id != watch.id
                          AND w.message_id = watch.message_id AND w.removed_at = watch.removed_at)
                       END AS more
                       FROM watch WHERE id = ?1)",
            safe = safe_match!()
        ),
        [id, WAIT_MAX],
        |r| r.get(0),
    )
    .optional()?)
}

/// The person is done with the mail `message` at the time `at`. For the person, a mail is
/// one notice: each watch that has it and the notice of a rule about it end together. That
/// is also so while the mail is hostile for a time and no screen shows it: it can come back
/// later. The table `mail_done` keeps the answer, so a rule that comes later gives no notice.
/// Gives what ended.
pub fn end_mail(c: &rusqlite::Connection, message: i64, at: i64) -> Result<Vec<(Kind, i64)>> {
    let mut ended = Vec::new();
    for (kind, sql) in [
        (
            Kind::Watch,
            "UPDATE watch SET removed_at = ?2
              WHERE message_id = ?1 AND removed_at IS NULL RETURNING id",
        ),
        (
            Kind::Notice,
            "UPDATE notice SET done_at = ?2
              WHERE message_id = ?1 AND done_at IS NULL RETURNING id",
        ),
    ] {
        let mut st = c.prepare(sql)?;
        for id in st.query_map([message, at], |r| r.get(0))? {
            ended.push((kind, id?));
        }
    }
    // The row of a gone mail can be away. Then no notice can come.
    c.execute(
        "INSERT OR REPLACE INTO mail_done(message_id, at) SELECT id, ?2 FROM message WHERE id = ?1",
        [message, at],
    )?;
    Ok(ended)
}

/// Take back [`end_mail`] of the time `at`. What ended at another time stays as it is.
///
/// While the mail is hostile, each watch that comes back waits. [`Error::Watch`] when more than
/// [`WAIT_MAX`] watches would wait: the caller must then leave its transaction with this error.
pub fn reopen_mail(c: &rusqlite::Connection, message: i64, at: i64) -> Result<()> {
    with_room(c, || {
        for sql in [
            "UPDATE watch SET removed_at = NULL WHERE message_id = ?1 AND removed_at = ?2",
            "UPDATE notice SET done_at = NULL WHERE message_id = ?1 AND done_at = ?2",
            "DELETE FROM mail_done WHERE message_id = ?1 AND at = ?2",
        ] {
            c.execute(sql, [message, at])?;
        }
        Ok(())
    })
}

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
    /// already ([`Query::key`]), it gives that one: two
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
        let search = Query::parse(text)?;
        self.write(|tx| {
            let number = number_of(tx, &search, "search IS NOT NULL")?;
            if let Some(id) = waits_with(tx, number)? {
                return Ok(id);
            }
            check_room(tx)?;
            // The largest row ID that a message had until now. The cleanup can delete that
            // message, and it gets the same ID when it comes back (`message_past`).
            tx.execute(
                "INSERT INTO watch(text, created_at, after_message, search)
                 VALUES (?1, ?2,
                   coalesce((SELECT seq FROM sqlite_sequence WHERE name = 'message'), 0), ?3)",
                params![text, now_ms, number],
            )?;
            let id = tx.last_insert_rowid();
            tx.execute(
                "UPDATE watch SET search = id WHERE id = ?1 AND search IS NULL",
                [id],
            )?;
            Ok(id)
        })
    }

    /// Each watch, newest first.
    pub fn watches(&self) -> Result<Vec<Watch>> {
        self.read(|c| {
            let mut st = c.prepare(&format!(
                "SELECT {COLUMNS} FROM watch WHERE removed_at IS NULL ORDER BY id DESC"
            ))?;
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
    /// With `person_at`, the time of a removal by the person, its row stays,
    /// so [`Store::restore_watch`] can bring it back. Without, an agent can
    /// be the caller, and the row goes: it is no decision of the person.
    /// Gives false if there is no such watch.
    pub fn remove_watch(&self, id: i64, person_at: Option<i64>) -> Result<bool> {
        Ok(!self.end_watch(id, person_at, None)?.is_empty())
    }

    /// [`Store::remove_watch`], with what ended. Empty if there is no such watch.
    ///
    /// `seen` is the mail of the watch that the person saw. Then the person is done with this
    /// mail ([`end_mail`]), also when it is hostile since then, so that the watch waits. When the
    /// watch has another mail now, it is an error, because the person did not see that one.
    ///
    /// Without `seen`, the person stops the search, and only this watch ends. That says nothing
    /// about a mail: it can have come after the person pressed, or be hostile now.
    pub fn end_watch(
        &self,
        id: i64,
        person_at: Option<i64>,
        seen: Option<i64>,
    ) -> Result<Vec<(Kind, i64)>> {
        self.write(|tx| {
            let now: Option<Option<i64>> = tx
                .query_row(
                    "SELECT message_id FROM watch WHERE id = ?1 AND removed_at IS NULL",
                    [id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(has) = now else {
                return Ok(Vec::new());
            };
            if seen.is_some() && seen != has {
                return Err(Error::Watch("the watch has another mail now"));
            }
            let ended = match (person_at, seen) {
                (Some(at), Some(mail)) => end_mail(tx, mail, at)?,
                (Some(at), None) => {
                    tx.execute("UPDATE watch SET removed_at = ?2 WHERE id = ?1", [id, at])?;
                    vec![(Kind::Watch, id)]
                }
                (None, _) => {
                    tx.execute("DELETE FROM watch WHERE id = ?1", [id])?;
                    vec![(Kind::Watch, id)]
                }
            };
            // A watch finds only the mail that comes after its start. So a mail
            // stays here while a watch that started before it is there, for any
            // search.
            tx.execute(
                "DELETE FROM watch_mail WHERE NOT EXISTS
                   (SELECT 1 FROM watch w WHERE w.after_message < watch_mail.message_id)",
                [],
            )?;
            Ok(ended)
        })
    }

    /// Bring back a watch that the person removed. A watch that waited waits
    /// again, and also finds the mail that came after its start. When its mail came, what
    /// ended with it comes back too ([`reopen_mail`]). When the person was done with this mail at
    /// another time, the watch waits for the next one. A watch that is not
    /// removed stays as it is. Gives false if there is no such watch.
    pub fn restore_watch(&self, id: i64) -> Result<bool> {
        self.write(|tx| {
            match can_restore_watch(tx, id)? {
                None => return Ok(false),
                Some(false) => return Err(FULL),
                Some(true) => {}
            }
            with_room(tx, || {
                let mail: Option<(i64, i64)> = tx
                    .query_row(
                        "SELECT message_id, removed_at FROM watch
                          WHERE id = ?1 AND removed_at IS NOT NULL AND message_id IS NOT NULL",
                        [id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                if let Some((mail, at)) = mail {
                    tx.execute(
                        &format!(
                            "UPDATE watch SET message_id = NULL, arrived_at = NULL
                              WHERE id = ?1 AND {DONE_ELSEWHERE}"
                        ),
                        [id],
                    )?;
                    reopen_mail(tx, mail, at)?;
                }
                tx.execute("UPDATE watch SET removed_at = NULL WHERE id = ?1", [id])?;
                Ok(true)
            })
        })
    }

    /// Find the first new match of each watch that waits, and keep it. Each
    /// watch matches one time only. A watch whose match became hostile mail
    /// waits again. One mail gives one notice. So a mail that gave a notice
    /// before is not a match, and the watch looks at the next mail. Watches for
    /// other searches that find one mail share its notice: each one has the
    /// mail, and a screen shows them as one. Gives the pairs (watch, message) that matched in this call.
    ///
    /// The whole check is one transaction. So no person can answer the mail
    /// of one watch before the other watches of this mail have it, and a
    /// message that goes gone cannot match.
    pub fn check_watches(&self, now_ms: i64) -> Result<Vec<(i64, i64)>> {
        // Most checks have nothing to look for. They do not wait for a writer.
        if self.read(waiting)?.is_empty() {
            return Ok(Vec::new());
        }
        self.write(|tx| {
            let mut found = Vec::new();
            for (id, text, created_at, after) in waiting(tx)? {
                // The text was valid at the add. If a later version of the
                // syntax refuses it, the watch waits, and the list shows it.
                let Ok(q) = Query::parse(&text) else { continue };
                let since = created_at - SINCE_MARGIN_MS;
                let Some(m) = q.first_arrival(tx, id, after, since)? else {
                    continue;
                };
                let set = tx.execute(
                    &format!(
                        "UPDATE watch SET message_id = ?2, arrived_at = ?3
                         WHERE id = ?1 AND {WAITS}"
                    ),
                    params![id, m, now_ms],
                )?;
                if set == 0 {
                    continue;
                }
                tx.execute(
                    "INSERT INTO watch_mail(search, message_id)
                     SELECT search, ?2 FROM watch WHERE id = ?1",
                    [id, m],
                )?;
                found.push((id, m));
            }
            Ok(found)
        })
    }

    /// One watch by row ID.
    pub fn watch(&self, id: i64) -> Result<Option<Watch>> {
        self.read(|c| {
            Ok(c.query_row(
                &format!("SELECT {COLUMNS} FROM watch WHERE id = ?1 AND removed_at IS NULL"),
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
