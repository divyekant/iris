//! What the person decided (card R6-41,
//! `docs/specs/2026-12-25-later-and-decisions.md`): one list of the
//! decisions of the person, newest first, each with the call that takes it
//! back. Each decision has its record in its own table. This module only
//! reads them.

use iris_policy::{Active, FileState};
use iris_store::{format_id, Kind, Store};
use rusqlite::{params_from_iter, types::Value as SqlValue, Connection};
use serde::Serialize;
use serde_json::{json, Value};

use crate::read::{check_limit, decode_cursor, encode_cursor, rfc3339};
use crate::Result;

/// One decision of the person.
#[derive(Debug, Serialize, PartialEq)]
pub struct Decided {
    /// `item`, `sender`, `change`, `topic`, `rule`, `watch` or `later`.
    pub kind: &'static str,
    /// The state verb of an item, or `accept`, `decline`, `trust`,
    /// `reopen`, `deny`, `dismiss`, `close`, `later` or `done`.
    pub decision: String,
    /// The thing, or `None` for an item or a topic that is gone.
    pub id: Option<String>,
    pub title: Option<String>,
    /// The ledger entry of a state verb, also with no way back.
    pub entry: Option<String>,
    /// The rule that an accepted proposal made, while the active policy has
    /// it.
    pub rule: Option<u32>,
    pub at: String,
    /// The count of the items of a state verb, or of the denied actions of a
    /// change. 1 for each other decision.
    pub count: i64,
    /// The day of a `later` or a `defer`.
    pub until: Option<String>,
    /// The person took the decision back.
    pub undone: bool,
    /// The call that takes the decision back now, or `None`.
    pub undo: Option<WayBack>,
}

/// A POST to the local API.
#[derive(Debug, Serialize, PartialEq)]
pub struct WayBack {
    pub path: String,
    /// The JSON body, or `None` for a request with no body.
    pub body: Option<Value>,
}

/// One page of [`decisions`].
#[derive(Debug, Serialize, PartialEq)]
pub struct DecisionPage {
    pub decisions: Vec<Decided>,
    /// The `after` value of the next page, or `None` on the last page.
    pub next: Option<String>,
}

/// The sources of the list, as (kind, the SQL of the columns `at` and `row`).
/// The place in this list is the second sort key, so a new source goes to
/// the end.
fn sources() -> [(&'static str, String); 8] {
    [
        (
            "item",
            format!(
                "SELECT l.at AS at, l.id AS row FROM ledger l
                   JOIN changeset_action a ON a.id = l.action_id
                  WHERE a.decided_by = 'person' AND l.state IN ('applied', 'undone')
                    AND a.verb IN ({})",
                iris_changeset::sql_list(&iris_changeset::STATE_VERBS)
            ),
        ),
        (
            "sender",
            "SELECT at, id AS row FROM sender_decision".to_string(),
        ),
        (
            // One "no" of the person to more actions is one decision.
            "change",
            "SELECT decided_at AS at, min(id) AS row FROM changeset_action
              WHERE state = 'denied' AND decided_by = 'person'
              GROUP BY changeset_id, decided_at"
                .to_string(),
        ),
        (
            "topic",
            "SELECT at, id AS row FROM matter_decision".to_string(),
        ),
        (
            // `updated_at` is in seconds. A decided proposal does not change.
            "rule",
            "SELECT updated_at * 1000 AS at, id AS row FROM rule_proposal WHERE state <> 'open'"
                .to_string(),
        ),
        (
            "watch",
            "SELECT removed_at AS at, id AS row FROM watch WHERE removed_at IS NOT NULL"
                .to_string(),
        ),
        (
            "later",
            // A row with an entry is a part of the answer in `item`.
            "SELECT since AS at, id AS row FROM later WHERE entry IS NULL".to_string(),
        ),
        // A withdraw of the person. An old one can have no time (migration 87).
        (
            "withdraw",
            "SELECT w.at AS at, c.id AS row FROM changeset_withdrawal w
               JOIN changeset c ON c.id = w.changeset_id WHERE c.withdrawn_by = 'person'"
                .to_string(),
        ),
    ]
}

/// The decisions of the person, newest first. `after` is the `next` value of
/// the page before. A keyset on the time, the source and the row ID: no
/// decision with the same time is lost at the end of a page.
pub fn decisions(store: &Store, now: i64, limit: u32, after: Option<&str>) -> Result<DecisionPage> {
    check_limit(limit)?;
    let after = after
        .map(|t| decode_cursor(t, "decisions", 3))
        .transpose()?;
    let sources = sources();
    let policy = iris_policy::state(store)?;
    let all: Vec<String> = sources
        .iter()
        .enumerate()
        .map(|(n, (_, sql))| format!("SELECT at, {n} AS src, row FROM ({sql})"))
        .collect();
    let seek = if after.is_some() {
        "(at, src, row) < (?1, ?2, ?3)"
    } else {
        "1"
    };
    let sql = format!(
        "SELECT at, src, row FROM ({}) WHERE {seek} ORDER BY at DESC, src DESC, row DESC LIMIT {}",
        all.join(" UNION ALL "),
        limit + 1
    );
    Ok(store.read_snapshot(|c| {
        let mut keys: Vec<(i64, i64, i64)> = c
            .prepare(&sql)?
            .query_map(params_from_iter(after.unwrap_or_default()), |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let more = keys.len() > limit as usize;
        keys.truncate(limit as usize);
        let next = more.then(|| keys.last()).flatten().map(|&(at, src, row)| {
            encode_cursor("decisions", &[at, src, row].map(SqlValue::Integer))
        });
        let decisions = keys
            .into_iter()
            .map(|(at, src, row)| one(c, now, &policy, sources[src as usize].0, at, row))
            .collect::<iris_store::Result<_>>()?;
        Ok(DecisionPage { decisions, next })
    })?)
}

/// The way back of the decision with the number `decision`.
fn take_back(path: String, decision: i64) -> WayBack {
    let body = Some(json!({ "decision": decision }));
    WayBack { path, body }
}

/// A call with no body.
fn call(path: String) -> WayBack {
    WayBack { path, body: None }
}

/// The decision `row` of the source `kind`.
fn one(
    c: &Connection,
    now: i64,
    (active, file): &(Active, FileState),
    kind: &'static str,
    at: i64,
    row: i64,
) -> iris_store::Result<Decided> {
    let base = Decided {
        kind,
        decision: String::new(),
        id: None,
        title: None,
        entry: None,
        rule: None,
        at: rfc3339(at),
        count: 1,
        until: None,
        undone: false,
        undo: None,
    };
    Ok(match kind {
        "item" => c.query_row(
            &format!(
                "SELECT a.verb, json_extract(i.doc, '$.id'),
                        CASE WHEN json_type(i.doc, '$.title') = 'text' AND NOT {}
                             THEN substr(json_extract(i.doc, '$.title'), 1, 2000) END,
                        (SELECT count(*) FROM action_item ai WHERE ai.action_id = a.id),
                        CASE WHEN a.verb = 'defer' THEN json_extract(a.args, '$.date') END,
                        l.state = 'undone',
                        EXISTS (SELECT 1 FROM ledger_can_undo v WHERE v.ledger_id = l.id)
                   FROM ledger l JOIN changeset_action a ON a.id = l.action_id
                   LEFT JOIN item i ON i.id = (SELECT min(ai.item_id) FROM action_item ai
                                                WHERE ai.action_id = a.id)
                  WHERE l.id = ?1",
                iris_store::from_hostile_mail!("i")
            ),
            [row],
            |r| {
                Ok(Decided {
                    decision: r.get(0)?,
                    id: r.get(1)?,
                    title: r.get(2)?,
                    entry: Some(format!("l-{row}")),
                    count: r.get(3)?,
                    until: r.get(4)?,
                    undone: r.get(5)?,
                    undo: r
                        .get::<_, bool>(6)?
                        .then(|| call(format!("/api/ledger/l-{row}/undo"))),
                    ..base
                })
            },
        )?,
        "sender" => c.query_row(
            // The decision after this one of the same sender, if there is one.
            "SELECT d.decision, d.sender_id, coalesce(nullif(trim(s.name), ''), s.address),
                    (SELECT n.decision FROM sender_decision n
                      WHERE n.sender_id = d.sender_id AND n.id > d.id ORDER BY n.id LIMIT 1)
               FROM sender_decision d JOIN sender s ON s.id = d.sender_id WHERE d.id = ?1",
            [row],
            |r| {
                let decision: String = r.get(0)?;
                let id = format_id(Kind::Sender, r.get(1)?);
                let then: Option<String> = r.get(3)?;
                Ok(Decided {
                    undone: decision != "reopen" && then.as_deref() == Some("reopen"),
                    undo: (decision != "reopen" && then.is_none())
                        .then(|| call(format!("/api/senders/{id}/reopen?decision={row}"))),
                    decision,
                    id: Some(id),
                    title: r.get(2)?,
                    ..base
                })
            },
        )?,
        "change" => {
            let (id, title, count): (i64, Option<String>, i64) = c.query_row(
                "SELECT a.changeset_id, (SELECT r.why FROM changeset_revision r
                       WHERE r.changeset_id = a.changeset_id AND r.revision = a.revision),
                    (SELECT count(*) FROM changeset_action b
                      WHERE b.changeset_id = a.changeset_id AND b.decided_at = a.decided_at
                        AND b.state = 'denied' AND b.decided_by = 'person')
               FROM changeset_action a WHERE a.id = ?1",
                [row],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            let back = match iris_changeset::reopen_denied(c, id, at, now) {
                Ok(why) => why.is_none(),
                Err(iris_changeset::Error::Store(e)) => return Err(e),
                Err(_) => false,
            };
            let id = iris_changeset::format_changeset_id(id);
            Decided {
                decision: "deny".into(),
                title,
                count,
                undo: back.then(|| take_back(format!("/api/changesets/{id}/reopen"), at)),
                id: Some(id),
                ..base
            }
        }
        // A withdraw is final: the author got the answer, and can propose
        // the change again.
        "withdraw" => c.query_row(
            "SELECT id, why, (SELECT count(*) FROM changeset_action a
                               WHERE a.changeset_id = c.id AND a.state = 'cancelled')
               FROM changeset c WHERE id = ?1",
            [row],
            |r| {
                Ok(Decided {
                    kind: "change",
                    decision: "withdraw".into(),
                    id: Some(iris_changeset::format_changeset_id(r.get(0)?)),
                    title: r.get(1)?,
                    count: r.get(2)?,
                    ..base
                })
            },
        )?,
        "topic" => c.query_row(
            // Only the person deletes a topic that they accepted.
            "SELECT d.decision, m.id, m.title,
                    d.decision = 'accept' AND m.status IS NOT 'confirmed',
                    EXISTS (SELECT 1 FROM matter_can_reopen v WHERE v.decision = d.id)
               FROM matter_decision d LEFT JOIN matter m ON m.id = d.matter_id WHERE d.id = ?1",
            [row],
            |r| {
                let id = r
                    .get::<_, Option<i64>>(1)?
                    .map(|m| format_id(Kind::Matter, m));
                let can: bool = r.get(4)?;
                let back = id.as_ref().filter(|_| can);
                Ok(Decided {
                    decision: r.get(0)?,
                    undo: back.map(|id| take_back(format!("/api/matters/{id}/reopen"), row)),
                    title: r.get(2)?,
                    undone: r.get(3)?,
                    id,
                    ..base
                })
            },
        )?,
        "rule" => {
            let rule: Option<u32> =
                c.query_row("SELECT rule FROM rule_proposal WHERE id = ?1", [row], |r| {
                    r.get(0)
                })?;
            let there = rule.filter(|n| active.policy.rules.iter().any(|x| x.id == *n));
            Decided {
                decision: if rule.is_some() { "accept" } else { "dismiss" }.into(),
                id: Some(format!("rp-{row}")),
                title: crate::later::title(c, "rp", row)?,
                rule: there,
                // A policy that Iris cannot read has no rule: then the list
                // does not say that the person removed the rule.
                undone: rule.is_some() && there.is_none() && active.error.is_none(),
                // The remove refuses while the file differs from the policy.
                undo: match rule {
                    None => Some(WayBack {
                        path: "/api/policy/reopen".into(),
                        body: Some(json!({ "id": row, "decision": at / 1000 })),
                    }),
                    Some(_) => there.filter(|_| *file == FileState::Same).map(|n| WayBack {
                        path: "/api/policy/remove".into(),
                        body: Some(json!({ "version": active.version, "id": n })),
                    }),
                },
                ..base
            }
        }
        "watch" => {
            // The restore refuses one more watch that waits when 100 wait.
            let room = iris_store::can_restore_watch(c, row)? == Some(true);
            c.query_row("SELECT text FROM watch WHERE id = ?1", [row], |r| {
                let id = format_id(Kind::Watch, row);
                Ok(Decided {
                    decision: "close".into(),
                    title: r.get(0)?,
                    undo: room.then(|| call(format!("/api/watches/{id}/restore"))),
                    id: Some(id),
                    ..base
                })
            })?
        }
        _ => {
            let (kind, thing, until, back): (String, i64, String, bool) = c.query_row(
                "SELECT kind, row_id, until, back FROM later WHERE id = ?1",
                [row],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?;
            let id = crate::later::id_of(&kind, thing);
            // A conversation that is done waits for a new mail, not for a day.
            let day = (until != crate::later::NO_DAY).then_some(until);
            Decided {
                decision: if day.is_some() { "later" } else { "done" }.into(),
                title: crate::later::title(c, &kind, thing)?,
                until: day,
                undone: back,
                undo: crate::later::is_away(c, now, row)?.then(|| WayBack {
                    path: "/api/later/remove".into(),
                    body: Some(json!({ "id": id, "record": row })),
                }),
                id: Some(id),
                ..base
            }
        }
    })
}
