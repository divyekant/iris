//! The stranger gate of the web client (specification 1, section 6.7): the
//! senders whose items wait at the gate, the senders that the person
//! declined, and the answers of the person.
//!
//! The gate is the `strangers` section of the brief, by sender. A `hide` or a
//! `bundle` rule that matches an item takes it out of the section, so a rule
//! decides before the gate asks the person.

use iris_senders::gate::{self, Answer};
use iris_store::{format_id, Kind, Store};
use rusqlite::{types::Value as SqlValue, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

use crate::read::{
    declined_list_sql, decode_cursor, encode_cursor, head, ready_columns, ready_doc_of, rfc3339,
    row_of, section_sql, FROM_HOSTILE, MATTER, MAX_LIMIT, SHOWN,
};
use crate::{Error, Result};

/// The most senders of the gate in the brief. `/api/gate` gives all. As many
/// as a section has: the client reads the senders and their count only from the
/// brief, in one answer with what the person set aside (issue 1348).
pub const GATE_IN_BRIEF: u32 = MAX_LIMIT;

/// The newest items of each sender in a page of the gate.
pub const GATE_ITEMS: usize = 3;

/// One sender at the gate.
#[derive(Debug, Serialize, PartialEq)]
pub struct GateSender {
    /// The `p-` ID of the sender row.
    pub id: String,
    pub address: String,
    pub name: Option<String>,
    /// The address of a known person with the same display name (no case),
    /// or `None`. A new address under a known name can be the person on a
    /// new service, or a fraud that uses the name (issue #370). The client
    /// warns before an accept.
    pub known_as: Option<String>,
    /// The count of items of the sender at the gate (or declined).
    pub count: i64,
    /// The date of the newest mail of the sender on the list, or `None` when
    /// no mail of its items has a date (card R6-41).
    pub latest: Option<String>,
    /// The mail of the address that came last (`m-12`), also one that Iris did not
    /// read yet: `seen` of [`crate::set_later_if`].
    pub newest: Option<String>,
    /// The number of the newest answer of the person to the sender, or `None`:
    /// `decision` of [`answer_if`].
    pub decision: Option<i64>,
    /// The newest [`GATE_ITEMS`] items, newest first.
    pub items: Vec<Value>,
}

/// One page of the gate.
#[derive(Debug, Serialize, PartialEq, Default)]
pub struct GatePage {
    /// The count of all senders of the list.
    pub count: i64,
    pub senders: Vec<GateSender>,
    /// The `after` value of the next page, or `None` on the last page.
    pub next: Option<String>,
}

/// The date of the newest mail of an item: the newest message of a
/// conversation, else the origin message. The order of the gate uses the time
/// the item was made (`created_at`) when this is NULL.
const MAILED: &str = "coalesce(
    CASE WHEN form = 'conversation'
         THEN CAST(unixepoch(json_extract(doc, '$.latest.at'), 'subsec') * 1000 AS INTEGER) END,
    (SELECT m.internal_date FROM item_source s JOIN message m ON m.id = s.message_id
      WHERE s.item_id = item.id AND s.role = 'origin'))";

/// The date of the newest mail of an item that the person sees: as
/// [`MAILED`], but with the `Date` header of a mail that has no internal
/// date, and with no date for a conversation whose mail has no date (its
/// `latest.at` is then the year 1970, `iris-talk`).
const DATED: &str = "coalesce(
    CASE WHEN form = 'conversation'
         THEN nullif(CAST(unixepoch(json_extract(doc, '$.latest.at'), 'subsec') * 1000 AS INTEGER), 0) END,
    (SELECT coalesce(m.internal_date, h.date)
       FROM item_source s JOIN message m ON m.id = s.message_id
       LEFT JOIN header h ON h.message_id = m.id
      WHERE s.item_id = item.id AND s.role = 'origin'))";

/// The items and their senders of the list: the items of the `strangers`
/// section and their stranger parties, or (with `declined`) the items of
/// declined senders and these senders. A conversation of a declined sender
/// with a known person is in Conversations and on the declined list. Gives the common table expressions
/// `g(id, form, doc, dated, mailed, at)` and `party(item, sender)`. Both are materialized:
/// each query reads them more than one time.
fn parties(now: i64, declined: bool) -> String {
    let base = if declined {
        // A conversation with a known person is in Conversations too, so
        // each declined sender with an item stays on the list.
        format!("{} AND {SHOWN}", head(&declined_list_sql()))
    } else {
        section_sql(now)[5].0.clone()
    };
    let state = if declined { "NOT NULL" } else { "NULL" };
    format!(
        "g AS MATERIALIZED (SELECT *, coalesce(mailed, made) AS at FROM
           (SELECT id, form, doc, {DATED} AS dated, {MAILED} AS mailed, created_at AS made FROM item WHERE {base})),
         cand(item, sender) AS (
           SELECT id, CAST(substr(json_extract(doc, '$.counterparty.sender'), 3) AS INTEGER)
             FROM g WHERE form = 'commitment' AND json_extract(doc, '$.direction') = 'you_owe'
           UNION
           SELECT id, CAST(substr(json_extract(doc, '$.owner.sender'), 3) AS INTEGER)
             FROM g WHERE form = 'commitment' AND json_extract(doc, '$.direction') = 'owed_to_you'
           UNION
           SELECT g.id, CAST(substr(json_extract(p.value, '$.sender'), 3) AS INTEGER)
             FROM g, json_each(g.doc, '$.participants') p
            WHERE g.form = 'conversation' AND json_extract(p.value, '$.kind') = 'sender'),
         party(item, sender) AS MATERIALIZED (
           SELECT cand.item, cand.sender FROM cand JOIN sender s ON s.id = cand.sender
            WHERE coalesce(s.kind, 'stranger') = 'stranger' AND s.declined_at IS {state})"
    )
}

/// The SQL of the senders with an item at the gate at the time `now`, also
/// those that the person set aside (`crate::later`).
pub(crate) fn waiting_sql(now: i64) -> String {
    format!("WITH {} SELECT sender FROM party", parties(now, false))
}

/// The common table expressions of the gate, with `given(doc)`: the documents of
/// the newest [`GATE_ITEMS`] items of each sender that waits, as [`read_gate`]
/// gives them.
pub(crate) fn given_items_sql(c: &Connection, now: i64) -> rusqlite::Result<String> {
    Ok(format!(
        "{},
         given(doc) AS (
           SELECT doc FROM (SELECT g.doc, row_number() OVER
                              (PARTITION BY party.sender ORDER BY g.at DESC, g.id DESC) AS k
                              FROM party JOIN g ON g.id = party.item WHERE {})
            WHERE k <= {GATE_ITEMS})",
        parties(now, false),
        shown(c, now, false)?
    ))
}

/// The filter of the rows of `party` that a list shows: the gate leaves out
/// a sender that the person set aside until a later day (card R6-41).
fn shown(c: &Connection, now: i64, declined: bool) -> rusqlite::Result<String> {
    if declined {
        return Ok("1".into());
    }
    let today = iris_store::today(c, now)?;
    Ok(crate::later::not_away("p", "party.sender", &today))
}

/// The count of senders of the gate (or of the declined senders).
pub(crate) fn count_gate(c: &Connection, now: i64, declined: bool) -> rusqlite::Result<i64> {
    c.query_row(
        &format!(
            "WITH {} SELECT count(DISTINCT sender) FROM party WHERE {}",
            parties(now, declined),
            shown(c, now, declined)?
        ),
        [],
        |r| r.get(0),
    )
}

/// The sender row `sender` has an item on the list: at the gate, or (with
/// `declined`) on the list of declined senders. A sender that the person set
/// aside is at the gate, so the person can answer it from Later.
fn on_list(c: &Connection, now: i64, declined: bool, sender: i64) -> rusqlite::Result<bool> {
    c.query_row(
        &format!(
            "WITH {} SELECT EXISTS (SELECT 1 FROM party WHERE sender = ?1)",
            parties(now, declined)
        ),
        [sender],
        |r| r.get(0),
    )
}

/// The address of a person that you know with the name of the sender `s`, or
/// NULL. An index search: `sender_person_name_nocase` (migration 68).
const KNOWN_AS: &str = "(SELECT k.address FROM sender k
    WHERE k.kind = 'person' AND k.id != s.id AND trim(s.name) != ''
      AND k.name = s.name COLLATE NOCASE ORDER BY k.id LIMIT 1)";

/// One page of `limit` senders after the sort keys `after`: newest first by
/// the newest item of each sender.
pub(crate) fn read_gate(
    c: &Connection,
    now: i64,
    declined: bool,
    limit: u32,
    after: Option<&[SqlValue]>,
) -> iris_store::Result<GatePage> {
    let with = parties(now, declined);
    let shown = shown(c, now, declined)?;
    let seek = if after.is_some() {
        "(at, id) < (?1, ?2)"
    } else {
        "1"
    };
    let mut st = c.prepare(&format!(
        "WITH {with},
         s AS (SELECT sender.id, sender.address, sender.name, count(*) AS n, max(g.at) AS at,
                      max(g.dated) AS dated
                 FROM party JOIN sender ON sender.id = party.sender JOIN g ON g.id = party.item
                WHERE {shown} GROUP BY sender.id)
         SELECT id, address, name, n, at,
                {KNOWN_AS},
                dated
           FROM s WHERE {seek}
         ORDER BY at DESC, id DESC LIMIT {}",
        limit + 1
    ))?;
    type Row = (
        i64,
        String,
        Option<String>,
        i64,
        i64,
        Option<String>,
        Option<i64>,
    );
    let mut rows: Vec<Row> = st
        .query_map(rusqlite::params_from_iter(after.unwrap_or_default()), |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    let name = if declined { "declined" } else { "gate" };
    let next = more
        .then(|| rows.last())
        .flatten()
        .map(|r| encode_cursor(name, &[SqlValue::Integer(r.4), SqlValue::Integer(r.0)]));

    // The newest items of each sender of the page, in one query.
    let ids = rows
        .iter()
        .map(|r| r.0.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let mut items: std::collections::HashMap<i64, Vec<Value>> = Default::default();
    if !ids.is_empty() {
        let mut st = c.prepare(&format!(
            "WITH {with},
             r AS (SELECT party.sender AS sid, g.id, g.at,
                          row_number() OVER (PARTITION BY party.sender ORDER BY g.at DESC, g.id DESC) AS k
                     FROM party JOIN g ON g.id = party.item WHERE party.sender IN ({ids}))
             SELECT item.id, item.form, item.status, item.doc, r.sid, {MATTER}, {} FROM r JOIN item ON item.id = r.id
              WHERE r.k <= {GATE_ITEMS} ORDER BY r.sid, r.at DESC, r.id DESC",
            ready_columns(c)?
        ))?;
        for row in st.query_map([], |r| Ok((r.get::<_, i64>(4)?, ready_doc_of(r)?)))? {
            let (sid, doc) = row?;
            items.entry(sid).or_default().push(doc);
        }
    }
    let mut newest = Vec::with_capacity(rows.len());
    for r in &rows {
        newest.push((newest_mail(c, r.0)?, gate::last_decision(c, r.0)?));
    }
    Ok(GatePage {
        count: count_gate(c, now, declined)?,
        senders: rows
            .into_iter()
            .zip(newest)
            .map(
                |((id, address, name, count, _, known_as, dated), (newest, decision))| GateSender {
                    id: format_id(Kind::Sender, id),
                    address,
                    name,
                    known_as,
                    count,
                    latest: dated.map(rfc3339),
                    newest,
                    decision,
                    items: items.remove(&id).unwrap_or_default(),
                },
            )
            .collect(),
        next,
    })
}

/// One page of the senders that wait at the gate, or (with `declined`) of the
/// declined senders, at the time `now`. `after` is the `next` value of the
/// page before.
pub fn gate_page(
    store: &Store,
    now: i64,
    declined: bool,
    limit: u32,
    after: Option<&str>,
) -> Result<GatePage> {
    if !(1..=MAX_LIMIT).contains(&limit) {
        return Err(Error::Query(format!("limit must be 1 to {MAX_LIMIT}")));
    }
    let name = if declined { "declined" } else { "gate" };
    let after = after.map(|t| decode_cursor(t, name, 2)).transpose()?;
    Ok(store.read_snapshot(|c| read_gate(c, now, declined, limit, after.as_deref()))?)
}

/// The newest mails of a sender that [`one`] gives.
pub const SENDER_MAILS: usize = 5;

/// The newest letters of a sender that [`one`] gives: 3 more next to an open one.
pub const SENDER_LETTERS: usize = 4;

/// The sender `id` with its answer of the gate now, for the page of the
/// sender. It is there also when the sender is on no list: after an accept,
/// or when a rule took its items out. The fields of the sender row, and:
///
/// - `answer`: `waiting` (at the gate now), `accepted`, `declined` or `trusted`
///   (an answer of the person that `reopen` takes back), or null: the person has
///   nothing to answer.
/// - `away`: `{"until"}` while the person set the sender aside, or null.
/// - `known_as`, as in [`GateSender`].
/// - `count` and `first`: the count and the first date of the live mail that
///   came from the address. `mails`: the IDs of the newest [`SENDER_MAILS`],
///   oldest first.
/// - `items`: the newest [`GATE_ITEMS`] items that this mail made, that no
///   rule hides or bundles and that are not from hostile mail, in the order of
///   the gate.
/// - `letters`: the same for the newest [`SENDER_LETTERS`] items to read
///   (`feed`), also those that a rule bundles.
///
/// `None` when no sender has the ID.
pub fn one(store: &Store, id: &str, now: i64) -> Result<Option<Value>> {
    let row = row_of(id, Kind::Sender)?;
    // The mail of the sender `?1` (`sender.address` has any case).
    let mail = format!(
        "SELECT m.id, coalesce(m.internal_date, h.date) AS at
           FROM sender s JOIN header h ON h.from_addr = lower(s.address) JOIN message m ON m.id = h.message_id
          WHERE s.id = ?1 AND m.gone_at IS NULL AND NOT {}",
        iris_store::draft_or_copy!("m")
    );
    Ok(store.read_snapshot(|c| {
        let Some(mut doc) = sender(c, row).optional()? else {
            return Ok(None);
        };
        doc["answer"] = answer_now(c, now, row, &doc)?.into();
        let known_as: Option<String> = c.query_row(
            &format!("SELECT {KNOWN_AS} FROM sender s WHERE s.id = ?1"),
            [row],
            |r| r.get(0),
        )?;
        doc["away"] = json!(crate::later::away_now(c, "p", row, now)?);
        // A person that you know has the name by right.
        doc["known_as"] = known_as.filter(|_| doc["kind"] != "person").into();
        let (count, first): (i64, Option<i64>) = c.query_row(
            &format!("SELECT count(*), min(at) FROM ({mail})"),
            [row],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        doc["count"] = count.into();
        doc["first"] = first.map(rfc3339).into();
        let mut mails: Vec<String> = c
            .prepare(&format!("{mail} ORDER BY at DESC, m.id DESC LIMIT {SENDER_MAILS}"))?
            .query_map([row], |r| Ok(format_id(Kind::Message, r.get(0)?)))?
            .collect::<rusqlite::Result<_>>()?;
        mails.reverse();
        doc["mails"] = mails.into();
        doc["newest"] = newest_mail(c, row)?.into();
        let bundled = "json_extract(doc, '$.attention.state') = 'bundled'";
        for (name, filter, most) in [
            ("items", SHOWN.to_string(), GATE_ITEMS),
            (
                "letters",
                format!("form = 'feed' AND ({SHOWN} OR {bundled})"),
                SENDER_LETTERS,
            ),
        ] {
            let items: Vec<Value> = c
                .prepare(&format!(
                    "SELECT id, form, status, doc, {MATTER}, {} FROM item
                      WHERE id IN (SELECT i.item_id FROM item_source i JOIN ({mail}) x ON x.id = i.message_id)
                        AND status != 'gone' AND {filter} AND NOT {FROM_HOSTILE}
                      ORDER BY coalesce({MAILED}, created_at) DESC, id DESC LIMIT {most}",
                    ready_columns(c)?
                ))?
                .query_map([row], ready_doc_of)?
                .collect::<rusqlite::Result<_>>()?;
            doc[name] = items.into();
        }
        Ok(Some(doc))
    })?)
}

/// The ID of the newest mail of the sender `row`.
fn newest_mail(c: &Connection, row: i64) -> rusqlite::Result<Option<String>> {
    Ok(crate::later::newest_mail(c, row)?.map(|m| format_id(Kind::Message, m)))
}

/// The answer of the person to the sender `row` now (`doc`: its [`sender`]
/// row): `accepted`, `trusted`, `declined`, `waiting`, or `None` when the
/// person has nothing to answer.
fn answer_now(
    c: &Connection,
    now: i64,
    row: i64,
    doc: &Value,
) -> rusqlite::Result<Option<&'static str>> {
    Ok(if let Some(yes) = gate::accepted(c, row)? {
        Some(yes)
    } else if doc["kind"] == "stranger" && doc["declined"] == true {
        Some("declined")
    } else {
        on_list(c, now, false, row)?.then_some("waiting")
    })
}

/// [`answer_if`] for a caller that did not see an answer before.
pub fn answer(store: &Store, id: &str, answer: &str, now_ms: i64) -> Result<Option<Value>> {
    answer_if(store, id, answer, None, None, now_ms)
}

/// The answer `answer` (`accept`, `decline`, `reopen` or `trust`) of the
/// person to the sender `id`. `trust` takes a sender out of quarantine that
/// only the near-copy rule marks hostile (issue #49); `reopen` undoes it. Gives the sender row after the answer, or `None` when no
/// sender has the ID or the answer is not known. An accept or a decline of a
/// sender that is not at the gate now (its kind is not `stranger`, or a rule
/// took its items out) is [`Error::Conflict`].
///
/// `was`: the answer that the person saw, as [`one`] says it. If the sender has
/// another answer now, for example from another window, nothing changes and it
/// is [`Error::Conflict`]. If the sender has the wanted answer already, that is
/// no conflict. `changed` of the row says if this call changed the answer.
///
/// `decision`: the number of the newest answer that the person saw (`decision`
/// of the sender row). `was` compares only the words, and another window can take
/// an answer back and give the same one again. So a way back names the
/// decision, and it never takes back a newer one (issue 1388).
///
/// The answer, and the mark for understanding again of the mail of each
/// sender whose hostile state changed, are one transaction (specification 1,
/// section 6.7). The understanding worker runs the model later.
pub fn answer_if(
    store: &Store,
    id: &str,
    answer: &str,
    was: Option<&str>,
    decision: Option<i64>,
    now_ms: i64,
) -> Result<Option<Value>> {
    if was.is_some_and(|w| !matches!(w, "waiting" | "accepted" | "declined" | "trusted")) {
        return Err(Error::Query("`was` is not an answer to a sender".into()));
    }
    if !matches!(answer, "accept" | "decline" | "reopen" | "trust") {
        return Ok(None);
    }
    let row = row_of(id, Kind::Sender)?;
    let result = store.write(|tx| {
        // A rule decides before the gate: the answer needs the sender on the
        // list of the gate in the same transaction.
        let at = |declined| on_list(tx, now_ms, declined, row);
        let Some(doc) = sender(tx, row).optional()? else {
            return Ok(Ok(None));
        };
        let before = answer_now(tx, now_ms, row, &doc)?;
        let has = match answer {
            "accept" => before == Some("accepted"),
            "decline" => before == Some("declined"),
            "trust" => before == Some("trusted"),
            _ => matches!(before, None | Some("waiting")),
        };
        let other = (was.is_some() && was != before)
            || (decision.is_some() && decision != gate::last_decision(tx, row)?);
        if other && !has {
            return Ok(Err("This sender has another answer now. Look at it again."));
        }
        let done = match answer {
            "accept" => gate::accept(tx, row, now_ms, at(false)? || at(true)?)?,
            "decline" => gate::decline(tx, row, now_ms, at(false)?)?,
            "trust" => gate::trust(tx, row, now_ms)?,
            _ => gate::reopen(tx, row, now_ms)?,
        };
        Ok(match done {
            Answer::Done { rerun } => {
                iris_understand::store::rerun_senders(tx, &rerun, now_ms)?;
                let mut doc = sender(tx, row)?;
                doc["changed"] = (answer_now(tx, now_ms, row, &doc)? != before).into();
                Ok(Some(doc))
            }
            Answer::NoSender => Ok(None),
            Answer::NotStranger(Some(iris_senders::Kind::Hostile)) => {
                Err("Iris marks this sender as hostile. Its mail stays in quarantine.")
            }
            Answer::NotHostile(_) => {
                Err("Iris does not hold this sender as a near copy now. Look at the mail again.")
            }
            Answer::NotStranger(_) | Answer::NotAtGate => {
                Err("This sender is not at the gate now. Look at the brief again.")
            }
        })
    })?;
    result.map_err(|e| Error::Conflict(e.into()))
}

/// The person releases the message `id` from quarantine (`on`), or ends
/// the release (issues 369, 373 and 374). A release covers the marks
/// `dmarc`, `spoof` and `link` of the current content
/// (`iris_understand::store::release`); the understanding worker reads the
/// message again. Gives the message after the change, or `None` when no
/// message has the ID. [`Error::Conflict`] when the message is gone, has no
/// mark that the person can release, or has no release to end.
pub fn release(store: &Store, id: &str, on: bool) -> Result<Option<crate::read::Message>> {
    use iris_understand::store::{release, unrelease, Release};
    let row = row_of(id, Kind::Message)?;
    let result = store.write(|tx| {
        let exists: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM message WHERE id = ?1)",
            [row],
            |r| r.get(0),
        )?;
        if !exists {
            return Ok(Ok(None));
        }
        let done = match if on {
            release(tx, row)?
        } else {
            unrelease(tx, row)?
        } {
            Release::Done { .. } => Ok(()),
            Release::NoMessage => Err("This mail is gone."),
            Release::Reading => Err("Iris reads this mail again now. Try again in a moment."),
            Release::Nothing if on => {
                Err("Iris holds this mail for a reason that you cannot release here.")
            }
            Release::Nothing => Err("You did not release this mail."),
        };
        Ok(match done {
            Ok(()) => Ok(crate::read::message_in(tx, row)?),
            Err(e) => Err(e),
        })
    })?;
    result.map_err(|e| Error::Conflict(e.into()))
}

/// The sender row `row` as the answer of the API.
fn sender(c: &Connection, row: i64) -> rusqlite::Result<Value> {
    let decision = gate::last_decision(c, row)?;
    c.query_row(
        "SELECT address, name, coalesce(kind, 'stranger'), decided_by, declined_at IS NOT NULL
           FROM sender WHERE id = ?1",
        [row],
        |r| {
            Ok(json!({
                "id": format_id(Kind::Sender, row),
                "address": r.get::<_, String>(0)?,
                "name": r.get::<_, Option<String>>(1)?,
                "kind": r.get::<_, String>(2)?,
                "decided_by": r.get::<_, Option<String>>(3)?,
                "declined": r.get::<_, bool>(4)?,
                "decision": decision,
            }))
        },
    )
}
