//! Later (card R6-41, `docs/specs/2026-12-25-later-and-decisions.md`): the
//! person sets a thing of the brief aside until a day, and brings it back.
//!
//! A thing is away while its row in `later` is not ended, its day is after
//! today in the time zone of the owner, no newer event came ([`newest`]),
//! and it still waits ([`waits`]). Each read computes these conditions, so
//! no writer of mail, jobs or changes must bring a thing back.
//! A decision on a conversation, a sender or an action of a change ends its
//! row (the triggers of migration 76), so the thing shows when it waits
//! again. [`settle_later`] makes the return after a new event final.
//!
//! A commitment has no row: Later calls its verb `defer`, and lists each
//! deferred commitment.

use iris_store::{parse_id, Kind, Store};
use rusqlite::{params, types::Value as SqlValue, Connection, OptionalExtension};
use serde::Serialize;

use crate::read::{check_limit, decode_cursor, encode_cursor, rfc3339, section_sql, FROM_HOSTILE};
use crate::verbs::VerbBody;
use crate::{Error, Result};

/// The most things of Later in the brief. `/api/later` gives all.
pub const LATER_IN_BRIEF: u32 = 20;

/// The kinds with a row in `later`, as ID prefixes.
const KINDS: [&str; 7] = ["v", "cs", "j", "p", "g", "rp", "w"];

/// The kinds that the client reads from an endpoint of their own:
/// [`Later::away`] names those that are away. A sender is in the brief itself
/// (`gate`), which leaves it out. Its ID is here for a client that also has an
/// older answer of `/api/gate`.
const AWAY_KINDS: &str = "'cs', 'j', 'p', 'g', 'rp', 'w'";

/// The day of a conversation that is done: it is away until a new mail
/// comes ([`rest`]). It is no day of Later, so the lists leave it out.
pub const NO_DAY: &str = "9999-12-31";

/// One thing that is away.
#[derive(Debug, Serialize, PartialEq)]
pub struct Thing {
    pub id: String,
    /// The title of the item or the topic, the reason of the change, the
    /// goal of the job, the name or the address of the sender, the text of
    /// the watch, or the name of the rule.
    pub title: Option<String>,
    /// The day on which the thing comes back (`YYYY-MM-DD`).
    pub until: String,
    /// When it was set aside. `None` for a commitment with no `defer` entry
    /// in the ledger.
    pub since: Option<String>,
    /// For a commitment: `you_owe` or `owed_to_you`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
}

/// The answer of [`set_later`].
#[derive(Debug, Serialize, PartialEq)]
pub struct SetAside {
    #[serde(flatten)]
    pub thing: Thing,
    /// The record that this request made, for [`take_back`]. `None`: the thing was
    /// away until this day already, so this request has nothing to take back. A
    /// commitment has none too: its decision is in the ledger.
    pub record: Option<i64>,
}

/// One page of Later: the first day first.
#[derive(Debug, Serialize, PartialEq, Default)]
pub struct LaterPage {
    /// The count of all things that are away.
    pub count: i64,
    pub things: Vec<Thing>,
    /// The `after` value of the next page, or `None` on the last page.
    pub next: Option<String>,
}

/// Later in the brief.
#[derive(Debug, Serialize, PartialEq, Default)]
pub struct Later {
    #[serde(flatten)]
    pub page: LaterPage,
    /// The day of each change, job, sender, matter, rule proposal and watch
    /// that is away, by ID.
    pub away: serde_json::Map<String, serde_json::Value>,
}

/// The kind (an ID prefix, `c` for a commitment) and the row of `id`.
fn parse(id: &str) -> Option<(&'static str, i64)> {
    if let Some(row) = iris_changeset::parse_changeset_id(id) {
        return Some(("cs", row));
    }
    if let Some(row) = iris_job::parse_job_id(id) {
        return Some(("j", row));
    }
    if let Some(n) = id.strip_prefix("rp-") {
        return crate::review::parse_after(n).map(|row| ("rp", row));
    }
    let (kind, row) = parse_id(id)?;
    let kind = match kind {
        Kind::Conversation => "v",
        Kind::Sender => "p",
        Kind::Matter => "g",
        Kind::Watch => "w",
        Kind::Commitment => "c",
        _ => return None,
    };
    Some((kind, row))
}

/// The SQL of the newest event of the thing `id` (an SQL term) of `kind`.
/// The value grows with each event that brings the thing back.
fn newest(kind: &str, id: &str) -> String {
    match kind {
        "v" => format!(
            "coalesce((SELECT max(m.id) FROM message m
               WHERE m.thread_id = (SELECT om.thread_id FROM item_source os
                       JOIN message om ON om.id = os.message_id
                      WHERE os.item_id = {id} AND os.role = 'origin')
                 AND NOT {}), 0)",
            iris_store::draft_or_copy!("m")
        ),
        "cs" => format!("(SELECT nc.revision FROM changeset nc WHERE nc.id = {id})"),
        // Events and sessions are never deleted, so the count only grows.
        "j" => format!(
            "((SELECT count(*) FROM job_event ne WHERE ne.job_id = {id})
              + (SELECT count(*) FROM job_session ns WHERE ns.job_id = {id}))"
        ),
        "p" => format!(
            "coalesce((SELECT max(nh.message_id) FROM header nh
               WHERE nh.from_addr = (SELECT lower(address) FROM sender WHERE id = {id})), 0)"
        ),
        "w" => format!("coalesce((SELECT nw.message_id FROM watch nw WHERE nw.id = {id}), 0)"),
        _ => "0".into(),
    }
}

/// The newest mail of the sender `row`, as the mark of Later counts it.
pub(crate) fn newest_mail(c: &Connection, row: i64) -> rusqlite::Result<Option<i64>> {
    let id: i64 = c.query_row(&format!("SELECT {}", newest("p", "?1")), [row], |r| {
        r.get(0)
    })?;
    Ok((id > 0).then_some(id))
}

/// The SQL condition "the row `l` of `later` hides its thing on the day
/// `today`". The thing can still be decided: [`waits`] says that.
fn hides(kind: &str, today: &str) -> String {
    format!(
        "(l.ended_at IS NULL AND l.until > '{today}' AND {})",
        unchanged(kind)
    )
}

/// The SQL condition "no event of the thing came after the row `l` of
/// `later`".
fn unchanged(kind: &str) -> String {
    // A watch can match again on a mail with a smaller ID.
    let same = if kind == "w" { "=" } else { "<=" };
    format!("({} {same} l.mark)", newest(kind, "l.row_id"))
}

/// Make the return of each thing final: end each row with an event after its
/// mark. [`newest`] can fall later, when a mail is deleted or moves to
/// another thread, and the thing must not go away again (issue 1243). The
/// engine calls it at each step. Gives the count of the ended rows.
pub fn settle_later(store: &Store, now: i64) -> iris_store::Result<usize> {
    let came: String = KINDS
        .iter()
        .map(|k| format!(" WHEN '{k}' THEN NOT {}", unchanged(k)))
        .collect();
    let came = format!("l.ended_at IS NULL AND CASE l.kind{came} END");
    // The write lock only when a row must change.
    let any: bool = store.read(|c| {
        Ok(c.query_row(
            &format!("SELECT EXISTS (SELECT 1 FROM later l WHERE {came})"),
            [],
            |r| r.get(0),
        )?)
    })?;
    if !any {
        return Ok(0);
    }
    store.write(|tx| {
        Ok(tx.execute(
            &format!("UPDATE later AS l SET ended_at = ?1 WHERE {came}"),
            [now],
        )?)
    })
}

/// The SQL condition "the thing `id` (an SQL term) of `kind` is not hidden
/// on the day `today`", for a list whose rows all wait. `today` comes from
/// [`iris_store::today`], so the literal is safe.
pub(crate) fn not_away(kind: &str, id: &str, today: &str) -> String {
    format!(
        "NOT EXISTS (SELECT 1 FROM later l WHERE l.kind = '{kind}' AND l.row_id = {id} AND {})",
        hides(kind, today)
    )
}

/// The SQL condition "the thing `id` (an SQL term) of `kind` waits at the
/// time `now`": the brief shows it, or Later hides it.
fn waits(kind: &str, id: &str, now: i64) -> String {
    match kind {
        "v" => format!(
            "EXISTS (SELECT 1 FROM item WHERE item.id = {id} AND ({}))",
            section_sql(now)[2].0
        ),
        "cs" => format!(
            "EXISTS (SELECT 1 FROM changeset c JOIN changeset_action a ON a.changeset_id = c.id
               WHERE c.id = {id} AND {} AND a.state IN ('proposed', 'in_review'))",
            crate::review::OPEN
        ),
        "j" => format!(
            "EXISTS (SELECT 1 FROM job j WHERE j.id = {id} AND (j.state = 'needs_you'
               OR (j.state = 'working' AND
                   (SELECT s.ended_at IS NOT NULL FROM job_session s WHERE s.job_id = j.id
                     ORDER BY s.id DESC LIMIT 1))))"
        ),
        "p" => format!("{id} IN ({})", crate::gate::waiting_sql(now)),
        // As the list of matters: 2 or more members that are not hostile mail.
        "g" => format!(
            "({id} IN (SELECT matter_id FROM matter_valid)
              AND (SELECT count(*) FROM matter_live ml JOIN item ON item.id = ml.item_id
                    WHERE ml.matter_id = {id} AND NOT {FROM_HOSTILE}) >= 2)"
        ),
        "rp" => format!(
            "EXISTS (SELECT 1 FROM rule_proposal rp WHERE rp.id = {id} AND rp.state = 'open')"
        ),
        _ => format!(
            "EXISTS (SELECT 1 FROM watch WHERE watch.id = {id} AND {})",
            iris_store::ARRIVED
        ),
    }
}

fn waits_now(c: &Connection, kind: &str, row: i64, now: i64) -> iris_store::Result<bool> {
    Ok(
        c.query_row(&format!("SELECT {}", waits(kind, "?1", now)), [row], |r| {
            r.get(0)
        })?,
    )
}

/// The SQL of each row of `later` whose thing is away now: `until`, `src`,
/// `row`, `kind`, `row_id` and `since`.
fn away_sql(now: i64, today: &str) -> String {
    let cases: String = KINDS
        .iter()
        .map(|k| {
            format!(
                " WHEN '{k}' THEN {} AND {}",
                hides(k, today),
                waits(k, "l.row_id", now)
            )
        })
        .collect();
    format!(
        "SELECT l.until AS until, 0 AS src, l.id AS row, l.kind AS kind, l.row_id AS row_id,
                l.since AS since
           FROM later l WHERE l.ended_at IS NULL AND CASE l.kind{cases} END"
    )
}

/// The deferred commitments, with the columns of [`away_sql`].
fn deferred_sql() -> String {
    format!(
        "SELECT coalesce(json_extract(doc, '$.deferred_until'), '') AS until, 1 AS src, id AS row,
                'c' AS kind, id AS row_id,
                (SELECT max(e.at) FROM action_item ai JOIN changeset_action a ON a.id = ai.action_id
                   JOIN ledger e ON e.action_id = a.id
                  WHERE ai.item_id = item.id AND a.verb = 'defer' AND e.state = 'applied') AS since
           FROM item WHERE form = 'commitment' AND status = 'deferred' AND NOT {FROM_HOSTILE}"
    )
}

/// The title of the thing `row` of `kind`. An item from hostile mail has none
/// (issue 112): a decision on it stays in the list of decisions.
pub(crate) fn title(c: &Connection, kind: &str, row: i64) -> iris_store::Result<Option<String>> {
    let sql = match kind {
        "v" | "c" => {
            concat!(
                "SELECT CASE WHEN json_type(doc, '$.title') = 'text' AND NOT ",
                iris_store::from_hostile_mail!("item"),
                " THEN json_extract(doc, '$.title') END FROM item WHERE id = ?1"
            )
        }
        "cs" => "SELECT why FROM changeset WHERE id = ?1",
        "j" => "SELECT goal FROM job WHERE id = ?1",
        "p" => "SELECT coalesce(nullif(trim(name), ''), address) FROM sender WHERE id = ?1",
        "g" => "SELECT title FROM matter WHERE id = ?1",
        "w" => "SELECT text FROM watch WHERE id = ?1",
        _ => {
            return iris_policy::propose::rule_name(c, row);
        }
    };
    let t: Option<Option<String>> = c.query_row(sql, [row], |r| r.get(0)).optional()?;
    // The words of a mail can be long: a page of 200 things stays small.
    Ok(t.flatten().map(|t| t.chars().take(2000).collect()))
}

/// Who owes the commitment `row`. `None` for each other kind.
fn direction(c: &Connection, kind: &str, row: i64) -> iris_store::Result<Option<String>> {
    if kind != "c" {
        return Ok(None);
    }
    let sql = "SELECT doc ->> '$.direction' FROM item WHERE id = ?1";
    Ok(c.query_row(sql, [row], |r| r.get(0)).optional()?.flatten())
}

/// The ID of the thing `row` of `kind`.
pub(crate) fn id_of(kind: &str, row: i64) -> String {
    format!("{kind}-{row}")
}

/// The row `id` of `later` hides its thing at the time `now`.
pub(crate) fn is_away(c: &Connection, now: i64, id: i64) -> iris_store::Result<bool> {
    let today = iris_store::today(c, now)?;
    Ok(c.query_row(
        &format!(
            "SELECT EXISTS (SELECT 1 FROM ({}) WHERE row = ?1)",
            away_sql(now, &today)
        ),
        [id],
        |r| r.get(0),
    )?)
}

/// One page of the things that are away at the time `now`.
fn read_later(
    c: &Connection,
    now: i64,
    limit: u32,
    after: Option<&[SqlValue]>,
) -> iris_store::Result<LaterPage> {
    let today = iris_store::today(c, now)?;
    let all = format!(
        "SELECT * FROM ({}) WHERE until < '{NO_DAY}' UNION ALL {}",
        away_sql(now, &today),
        deferred_sql()
    );
    let count = c.query_row(&format!("SELECT count(*) FROM ({all})"), [], |r| r.get(0))?;
    let seek = if after.is_some() {
        "(until, src, row) > (?1, ?2, ?3)"
    } else {
        "1"
    };
    type Row = (String, i64, i64, String, i64, Option<i64>);
    let mut rows: Vec<Row> = c
        .prepare(&format!(
            "SELECT until, src, row, kind, row_id, since FROM ({all}) WHERE {seek}
             ORDER BY until, src, row LIMIT {}",
            limit + 1
        ))?
        .query_map(rusqlite::params_from_iter(after.unwrap_or_default()), |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    let next = more.then(|| rows.last()).flatten().map(|r| {
        encode_cursor(
            "later",
            &[
                SqlValue::Text(r.0.clone()),
                SqlValue::Integer(r.1),
                SqlValue::Integer(r.2),
            ],
        )
    });
    let mut things = Vec::with_capacity(rows.len());
    for (until, _, _, kind, row, since) in rows {
        things.push(Thing {
            id: id_of(&kind, row),
            title: title(c, &kind, row)?,
            until,
            since: since.map(rfc3339),
            direction: direction(c, &kind, row)?,
        });
    }
    Ok(LaterPage {
        count,
        things,
        next,
    })
}

/// The day of each thing of `kinds` (`'j', 'w'`) that is away at the time
/// `now`, by ID. The list of a kind gives it too (`away`), so that a client
/// knows what is set aside with no answer of the brief (issue 1345).
pub(crate) fn away(
    c: &Connection,
    kinds: &str,
    now: i64,
) -> iris_store::Result<serde_json::Map<String, serde_json::Value>> {
    let today = iris_store::today(c, now)?;
    let mut away = serde_json::Map::new();
    let mut st = c.prepare(&format!(
        "SELECT kind, row_id, until FROM ({}) WHERE kind IN ({kinds}) ORDER BY row",
        away_sql(now, &today)
    ))?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        let kind: String = r.get(0)?;
        away.insert(id_of(&kind, r.get(1)?), r.get::<_, String>(2)?.into());
    }
    Ok(away)
}

/// Later in the brief at the time `now`.
pub(crate) fn in_brief(c: &Connection, now: i64) -> iris_store::Result<Later> {
    Ok(Later {
        page: read_later(c, now, LATER_IN_BRIEF, None)?,
        away: away(c, AWAY_KINDS, now)?,
    })
}

/// One page of the things that are away at the time `now`, the first day
/// first. `after` is the `next` value of the page before.
pub fn later(store: &Store, now: i64, limit: u32, after: Option<&str>) -> Result<LaterPage> {
    check_limit(limit)?;
    let after = after.map(|t| decode_cursor(t, "later", 3)).transpose()?;
    Ok(store.read_snapshot(|c| read_later(c, now, limit, after.as_deref()))?)
}

const PAST: &str = "until must be a day after today";

fn bad_id(id: &str) -> Error {
    Error::Query(format!("{id:?} is not a thing that can go to Later"))
}

/// The person sets the thing `id` aside until the day `until`. Gives the
/// thing, or `None` when no such thing exists. A day that is not after
/// today, or an ID of another kind, is [`Error::Query`]. A thing that does
/// not wait now is [`Error::Conflict`]. A second request with the same day
/// changes nothing, and the answer says so.
pub fn set_later(store: &Store, id: &str, until: &str, now: i64) -> Result<Option<SetAside>> {
    set_later_if(store, id, until, None, now)
}

/// [`set_later`] for a person who saw the mails `seen` (`m-103`) of a
/// conversation or of a sender. It is [`Error::Conflict`] when the thing has a mail
/// that the person did not see, so such a mail never goes away with the thing. For
/// a conversation the rule is that of [`rest`]. A sender has too many mails to name,
/// so `seen` holds the newest one (`newest` of the gate and of the page).
pub fn set_later_if(
    store: &Store,
    id: &str,
    until: &str,
    seen: Option<&[String]>,
    now: i64,
) -> Result<Option<SetAside>> {
    let (kind, row) = parse(id).ok_or_else(|| bad_id(id))?;
    let seen = seen.map(seen_mails).transpose()?;
    if seen.is_some() && !matches!(kind, "v" | "p") {
        return Err(Error::Query(
            "seen is for a conversation or a sender".into(),
        ));
    }
    if !iris_changeset::is_date(until) {
        return Err(Error::Query("until must be a day (YYYY-MM-DD)".into()));
    }
    if until >= NO_DAY {
        return Err(Error::Query("until is too far away".into()));
    }
    if kind == "c" {
        return one_write(store, |tx| defer_in(tx, id, row, until, now));
    }
    // One write transaction: the checks, the mark and the row. The mark is
    // the newest event of the store at the write.
    store.write(|tx| {
        let today = iris_store::today(tx, now)?;
        if until <= today.as_str() {
            return Ok(Err(Error::Query(PAST.into())));
        }
        if !exists(tx, kind, row)? {
            return Ok(Ok(None));
        }
        if !waits_now(tx, kind, row, now)? {
            return Ok(Err(Error::Conflict(
                "This does not wait for you now. Look at the brief again.".into(),
            )));
        }
        let news = match &seen {
            None => false,
            Some(seen) if kind == "v" => crate::write::unseen_mail(tx, row, seen)?,
            Some(seen) => newest_mail(tx, row)? > seen.iter().max().copied(),
        };
        if news {
            return Ok(Err(Error::Conflict(
                "This has a mail that you did not see. Look at it first.".into(),
            )));
        }
        let same: Option<i64> = tx
            .query_row(
                &format!(
                    "SELECT l.since FROM later l WHERE l.kind = ?1 AND l.row_id = ?2
                        AND l.until = ?3 AND {}",
                    hides(kind, &today)
                ),
                params![kind, row, until],
                |r| r.get(0),
            )
            .optional()?;
        let record = match same {
            Some(_) => None,
            None => Some(put(tx, kind, row, until, None, now)?),
        };
        Ok(Ok(Some(SetAside {
            thing: Thing {
                id: id.into(),
                title: title(tx, kind, row)?,
                until: until.into(),
                since: Some(rfc3339(same.unwrap_or(now))),
                direction: None,
            },
            record,
        })))
    })?
}

/// A new row for the thing, in place of the one that is not ended. `entry`: the
/// ledger entry of the answer that it is a part of. Gives the ID of the row.
fn put(
    tx: &Connection,
    kind: &str,
    row: i64,
    until: &str,
    entry: Option<i64>,
    now: i64,
) -> iris_store::Result<i64> {
    end(tx, kind, row, now)?;
    tx.execute(
        &format!(
            "INSERT INTO later(kind, row_id, until, mark, since, entry) SELECT ?1, ?2, ?3, {}, ?4, ?5",
            newest(kind, "?2")
        ),
        params![kind, row, until, now, entry],
    )?;
    Ok(tx.last_insert_rowid())
}

/// The person is done with the conversation `id` (`v-88`): it is away until
/// a new mail comes. `seen` has each mail of it that the person saw (`m-103`).
/// Another mail of another person is [`Error::Conflict`]. Gives the record of
/// this request, for [`take_back`], and `Some(None)` when nothing changed: it is
/// done already, or it does not wait now. `None`: no such conversation exists.
pub fn rest(store: &Store, id: &str, seen: &[String], now: i64) -> Result<Option<Option<i64>>> {
    let Some((Kind::Conversation, row)) = parse_id(id) else {
        return Err(Error::Query(format!("{id:?} is not a conversation")));
    };
    let seen = seen_mails(seen)?;
    one_write(store, |tx| {
        if !exists(tx, "v", row)? {
            return Ok(None);
        }
        match away_day(tx, "v", row, now)? {
            Some(day) if day == NO_DAY => return Ok(Some(None)),
            Some(_) => {}
            // It is not in the brief, so there is nothing to end.
            None if !waits_now(tx, "v", row, now)? => return Ok(Some(None)),
            None => {}
        }
        // A mail that the person did not see never goes away with the conversation.
        if crate::write::unseen_mail(tx, row, &seen)? {
            return Err(Error::Conflict(
                "This conversation has a mail that you did not see. Look at it first.".into(),
            ));
        }
        Ok(Some(Some(put(tx, "v", row, NO_DAY, None, now)?)))
    })
}

/// The rows of the mails `seen` (`m-103`).
pub(crate) fn seen_mails(seen: &[String]) -> Result<Vec<i64>> {
    seen.iter()
        .map(|m| match parse_id(m) {
            Some((Kind::Message, row)) => Ok(row),
            _ => Err(Error::Query("seen must hold messages (m-103)".into())),
        })
        .collect()
}

/// The person answered the commitment `item` with the ledger entry `entry`.
/// The brief shows a commitment that you owe and the conversation of its mail
/// as one row, so [`rest`] of this conversation is a part of the answer, and
/// the undo of the entry brings it back (migration 80). A conversation with a
/// mail that is not in `seen` stays: it is a row of its own now. So does one
/// with another task that waits: the brief shows them as one row now, and the
/// answer to the last task ends it. One that is away, or that does not wait,
/// stays as it is.
pub(crate) fn rest_with(
    tx: &Connection,
    item: i64,
    entry: i64,
    seen: &[i64],
    now: i64,
) -> iris_store::Result<()> {
    let tasks = &section_sql(now)[0].0;
    let talks: Vec<i64> = tx
        .prepare(&format!(
            "SELECT DISTINCT v.id FROM item c
               JOIN item_source cs ON cs.item_id = c.id
               JOIN message cm ON cm.id = cs.message_id
               JOIN message vm ON vm.thread_id = cm.thread_id
               JOIN item_source vs ON vs.message_id = vm.id AND vs.role = 'origin'
               JOIN item v ON v.id = vs.item_id AND v.form = 'conversation'
              WHERE c.id = ?1 AND c.form = 'commitment' AND c.doc ->> '$.direction' = 'you_owe'
                AND NOT EXISTS (
                  SELECT 1 FROM item_source os JOIN message om ON om.id = os.message_id
                   WHERE om.thread_id = cm.thread_id AND os.item_id != c.id
                     AND EXISTS (SELECT 1 FROM item WHERE id = os.item_id AND ({tasks})))"
        ))?
        .query_map([item], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for talk in talks {
        if waits_now(tx, "v", talk, now)?
            && away_day(tx, "v", talk, now)?.is_none()
            && !crate::write::unseen_mail(tx, talk, seen)?
        {
            put(tx, "v", talk, NO_DAY, Some(entry), now)?;
        }
    }
    Ok(())
}

/// How a thing is away now: until a day, or until something new comes.
/// `record` is the decision that hides it, for [`take_back`].
#[derive(Debug, Serialize, serde::Deserialize, PartialEq)]
pub struct Away {
    pub until: Option<String>,
    pub record: i64,
}

/// How the thing `row` of `kind` is away at the time `now` (milliseconds), or
/// `None`. Not for a commitment: its own document says it.
pub(crate) fn away_now(
    c: &Connection,
    kind: &str,
    row: i64,
    now: i64,
) -> iris_store::Result<Option<Away>> {
    let day = away_day(c, kind, row, now)?;
    let record = away_row(c, kind, row, now)?;
    Ok(day.zip(record).map(|(day, record)| Away {
        until: (day != NO_DAY).then_some(day),
        record,
    }))
}

/// The person takes back one step: the thing `id` comes back only when `record`
/// hides it. The person, or another window, can have set it aside again since
/// then: that is [`Error::Conflict`]. The same step again changes nothing, and
/// so does a thing that came back by itself. Gives false when no such thing
/// exists.
pub fn take_back(store: &Store, id: &str, record: i64, now: i64) -> Result<bool> {
    let (kind, row) = parse(id).ok_or_else(|| bad_id(id))?;
    one_write(store, |tx| {
        let ours: Option<bool> = tx
            .query_row(
                "SELECT back = 1 FROM later WHERE id = ?1 AND kind = ?2 AND row_id = ?3",
                params![record, kind, row],
                |r| r.get(0),
            )
            .optional()
            .map_err(iris_store::Error::from)?;
        let Some(back) = ours else {
            return Err(Error::Query("record is not a record of this thing".into()));
        };
        let away = away_row(tx, kind, row, now)?;
        if !back && away.is_some_and(|l| l != record) {
            return Err(Error::Conflict(
                "You set this aside again since then. Look at it again.".into(),
            ));
        }
        if away == Some(record) {
            end_by_person(tx, record, now)?;
        }
        Ok(exists(tx, kind, row)?)
    })
}

/// The person brought back what the row `later` hid. A conversation that ended
/// with the answer to a task is one decision with it ([`rest_with`]), so the
/// answer goes back too. When the task changed after the answer, the answer
/// stands, and only the conversation comes back.
fn end_by_person(tx: &rusqlite::Transaction, later: i64, now: i64) -> Result<()> {
    let answer: Option<(i64, i64)> = tx
        .query_row(
            "SELECT ai.item_id, l.id FROM later t JOIN ledger l ON l.id = t.entry
               JOIN action_item ai ON ai.action_id = l.action_id WHERE t.id = ?1",
            [later],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(iris_store::Error::from)?;
    if let Some((item, entry)) = answer {
        if iris_apply::last_decision(tx, item)? == Some(entry)
            && !iris_apply::undo_last_in(tx, item, entry, now)?
        {
            return Err(Error::Conflict(
                "Iris cannot take back the answer to the task of this conversation now.".into(),
            ));
        }
    }
    // The undo of the answer ended the row already (migration 80).
    let sql = "UPDATE later SET ended_at = ?2, back = 1 WHERE id = ?1 AND ended_at IS NULL";
    tx.execute(sql, [later, now])
        .map_err(iris_store::Error::from)?;
    Ok(())
}

/// The person brings the thing `id` back now, whatever set it aside. Gives false when no such
/// thing exists. A thing that is not away is a success with no change. An
/// undo of `defer` that the ledger refuses is [`Error::Conflict`].
pub fn remove_later(store: &Store, id: &str, now: i64) -> Result<bool> {
    let (kind, row) = parse(id).ok_or_else(|| bad_id(id))?;
    if kind == "c" {
        return one_write(store, |tx| {
            if commitment_day(tx, row)?.is_none() {
                return Ok(false);
            }
            iris_apply::undo_defer_in(tx, row, now)?.map_err(Error::Conflict)?;
            Ok(true)
        });
    }
    one_write(store, |tx| {
        // A thing that came back by itself was not brought back by the
        // person: its record does not change.
        if let Some(l) = away_row(tx, kind, row, now)? {
            end_by_person(tx, l, now)?;
        }
        Ok(exists(tx, kind, row)?)
    })
}

/// The row of `later` that hides the thing now, if there is one.
fn away_row(c: &Connection, kind: &str, row: i64, now: i64) -> iris_store::Result<Option<i64>> {
    away_of(c, "row", kind, row, now)
}

/// The day of that row.
fn away_day(c: &Connection, kind: &str, row: i64, now: i64) -> iris_store::Result<Option<String>> {
    away_of(c, "until", kind, row, now)
}

fn away_of<T: rusqlite::types::FromSql>(
    c: &Connection,
    column: &str,
    kind: &str,
    row: i64,
    now: i64,
) -> iris_store::Result<Option<T>> {
    let today = iris_store::today(c, now)?;
    Ok(c.query_row(
        &format!(
            "SELECT {column} FROM ({}) WHERE kind = ?1 AND row_id = ?2",
            away_sql(now, &today)
        ),
        params![kind, row],
        |r| r.get(0),
    )
    .optional()?)
}

/// End the row of the thing that is not ended, if there is one, for a new
/// row.
fn end(tx: &Connection, kind: &str, row: i64, now: i64) -> iris_store::Result<()> {
    tx.execute(
        "UPDATE later SET ended_at = ?3 WHERE kind = ?1 AND row_id = ?2 AND ended_at IS NULL",
        params![kind, row, now],
    )?;
    Ok(())
}

fn exists(c: &Connection, kind: &str, row: i64) -> iris_store::Result<bool> {
    let table = match kind {
        "v" => "item WHERE form = 'conversation' AND id = ?1",
        "cs" => "changeset WHERE id = ?1",
        "j" => "job WHERE id = ?1",
        "p" => "sender WHERE id = ?1",
        "g" => "matter WHERE id = ?1",
        "rp" => "rule_proposal WHERE id = ?1",
        _ => "watch WHERE id = ?1 AND removed_at IS NULL",
    };
    Ok(c.query_row(
        &format!("SELECT EXISTS (SELECT 1 FROM {table})"),
        [row],
        |r| r.get(0),
    )?)
}

/// `f` in one write transaction. An `Err` of `f` rolls it back.
fn one_write<T>(store: &Store, f: impl FnOnce(&rusqlite::Transaction) -> Result<T>) -> Result<T> {
    let mut refused = None;
    let done = store.write(|tx| {
        f(tx).map_err(|e| match e {
            Error::Store(e) => e,
            e => {
                refused = Some(e);
                // An `Err` rolls the transaction back. The caller gets `e`.
                iris_store::Error::Query(String::new())
            }
        })
    });
    match (refused, done) {
        (Some(e), _) => Err(e),
        (None, done) => Ok(done?),
    }
}

/// The day of the commitment `row`, `Some(None)` if it is not deferred, or
/// `None` if it is not there. An item of hostile mail is not there, as for
/// each read of an item.
fn commitment_day(c: &Connection, row: i64) -> iris_store::Result<Option<Option<String>>> {
    Ok(c.query_row(
        &format!(
            "SELECT CASE WHEN status = 'deferred' THEN json_extract(doc, '$.deferred_until') END
               FROM item WHERE id = ?1 AND form = 'commitment' AND NOT {FROM_HOSTILE}"
        ),
        [row],
        |r| r.get(0),
    )
    .optional()?)
}

/// The ledger entry that defers the commitment `row` to the day `until`, if
/// this decision stands and the person can take it back. So the same `defer`
/// again, after a lost answer, needs no second entry: its undo would only give
/// back the first one.
pub(crate) fn deferred_by(
    c: &Connection,
    row: i64,
    until: &str,
    now: i64,
) -> iris_store::Result<Option<i64>> {
    if until <= iris_store::today(c, now)?.as_str()
        || commitment_day(c, row)?.flatten().as_deref() != Some(until)
    {
        return Ok(None);
    }
    iris_apply::last_decision(c, row)
}

/// The verb `defer` of the person on the commitment `row`, in the write
/// transaction that also applies it. So of two requests with the same day,
/// also at the same time, only one adds a ledger entry.
fn defer_in(
    tx: &rusqlite::Transaction,
    id: &str,
    row: i64,
    until: &str,
    now: i64,
) -> Result<Option<SetAside>> {
    if until
        <= iris_store::today(tx, now)
            .map_err(iris_store::Error::from)?
            .as_str()
    {
        return Err(Error::Query(PAST.into()));
    }
    let Some(day) = commitment_day(tx, row)? else {
        return Ok(None);
    };
    if day.as_deref() != Some(until) {
        let body = VerbBody {
            reason: None,
            date: Some(until.into()),
            ..VerbBody::default()
        };
        let (verb, args, why) = crate::verbs::parse("defer", &body)?;
        let (_, actions) =
            crate::verbs::approve_in(tx, &[id], verb, &args, &why, now).map_err(|e| match e {
                iris_changeset::Error::Store(e) => Error::Store(e),
                e => Error::Conflict(e.to_string()),
            })?;
        use iris_apply::Outcome::{Applied, Denied, Failed};
        for action in actions {
            match iris_apply::apply_state_in(tx, action) {
                Ok(Applied(_)) => {}
                Err(iris_apply::Error::Store(e)) => return Err(Error::Store(e)),
                Ok(Failed { error: why, .. } | Denied(why)) => return Err(Error::Conflict(why)),
                _ => return Err(Error::Conflict("the change did not apply".into())),
            }
        }
    }
    let since: Option<Option<i64>> = tx
        .query_row(
            &format!("SELECT since FROM ({}) WHERE row_id = ?1", deferred_sql()),
            [row],
            |r| r.get(0),
        )
        .optional()
        .map_err(iris_store::Error::from)?;
    Ok(Some(SetAside {
        thing: Thing {
            id: id.into(),
            title: title(tx, "c", row)?,
            until: until.into(),
            since: since.flatten().map(rfc3339),
            direction: direction(tx, "c", row)?,
        },
        record: None,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use iris_store::format_id;

    /// Each kind of `later` has an ID that comes back from its text, and no
    /// other ID form is a thing.
    #[test]
    fn an_id_is_a_thing_or_not() {
        for kind in KINDS.iter().chain(&["c"]) {
            assert_eq!(parse(&id_of(kind, 42)), Some((*kind, 42)));
            for bad in [
                "",
                "0",
                "042",
                "+4",
                "-4",
                "4 ",
                "x",
                "99999999999999999999",
            ] {
                assert_eq!(parse(&format!("{kind}-{bad}")), None, "{kind}-{bad}");
            }
        }
        // Random text: only a prefix of a thing, `-`, and a positive row ID in
        // its one canonical form.
        let alphabet: Vec<char> = "vcpgjrswmnfl--00123456789+ .é".chars().collect();
        let mut seed: u64 = 0x5EED;
        let mut things = 0;
        for _ in 0..300_000 {
            let mut next = |n: usize| {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                (seed % n as u64) as usize
            };
            let len = next(7);
            let mut text: String = (0..len).map(|_| alphabet[next(alphabet.len())]).collect();
            if next(2) == 0 {
                let all = ["v", "c", "p", "g", "cs", "j", "rp", "w", "m", "s", "r", "f"];
                text = format!("{}-{text}", all[next(all.len())]);
            }
            let want = text.split_once('-').and_then(|(kind, n)| {
                let kind = KINDS.iter().chain(&["c"]).find(|k| **k == kind)?;
                let digits = !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit());
                (digits && !n.starts_with('0')).then(|| (*kind, n.parse().unwrap()))
            });
            things += usize::from(want.is_some());
            assert_eq!(parse(&text), want, "{text:?}");
        }
        assert!(things > 1000, "{things}");
        for other in [
            "m-1", "t-1", "s-1", "f-1", "r-1", "n-1", "d-1", "a-1", "l-1", "", "rp",
        ] {
            assert_eq!(parse(other), None, "{other}");
        }
        assert_eq!(id_of("p", 7), format_id(Kind::Sender, 7));
    }
}
