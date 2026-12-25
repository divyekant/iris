//! The measures of the manifesto, "How we measure Iris" (card R5-12). The
//! engine computes each measure from the store on this machine. Nothing
//! leaves the machine.

use std::ops::Range;
use std::sync::{Arc, Mutex};

use axum::extract::{Request, State};
use axum::http::Method;
use axum::middleware::Next;
use axum::response::Response;
use iris_store::Store;
use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use crate::{rfc3339, Error, Result};

/// The header of each request of the web client while the person is active:
/// the date of the browser, `YYYY-MM-DD`. It says that the person is active.
/// The day that counts is the one of the owner ([`day_of_use`]).
pub const DAY: &str = "x-iris-day";

/// The number of the newest days of use that [`measures`] gives.
pub const DAYS: u32 = 28;

#[derive(Debug, Serialize, PartialEq)]
pub struct Measures {
    /// Today in the time zone of the owner, `YYYY-MM-DD`. The client counts
    /// its days back from it, so it never needs the zone or its own clock.
    pub today: String,
    /// The newest days of use, the newest first. A day with no row is a
    /// day on which the person did not use the web client.
    pub days: Vec<Day>,
    /// From the first account to the first brief with content, or `null`
    /// before that brief. Each field is `null` when the store is older than
    /// the measure, so the times are not known.
    pub first_brief: Option<FirstBrief>,
    /// The last mirror check of each account. An account with no check
    /// has `checked: null`.
    pub mirror: Vec<Check>,
    pub memory: Memory,
    /// The decisions of the person on the actions of an agent or of triage.
    pub approvals: Approvals,
    /// The applied actions, and the actions of them that an undo reversed.
    pub undo: Undo,
    /// The sent mail, and the sends of them that no person approved after
    /// hostile mail came in the thread (issue #472).
    pub sends: Sends,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Day {
    /// The local date of the person, `YYYY-MM-DD`.
    pub day: String,
    /// The source mails that the person opened on that day. A mail that
    /// the person opened twice on one day counts once.
    pub opens: i64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct FirstBrief {
    /// The time of the first account (the connect step).
    pub connect: Option<String>,
    /// The time of the first brief with content.
    pub brief: Option<String>,
    pub seconds: Option<i64>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Check {
    pub account: String,
    /// The time of the last check, or `null` when the account has none.
    pub checked: Option<String>,
    /// The differences that the check found, or `null` when there is no
    /// check or the text of the log row has no count.
    pub differences: Option<i64>,
    /// `false` when there is no check, when an error stopped the check
    /// before its end, or when the check skipped a message.
    pub complete: bool,
    /// The messages that the check skipped because they changed during the
    /// check, or `null` when there is no check or the log has no count.
    pub skipped: Option<i64>,
    /// `true` when an error stopped the check before its end.
    pub stopped: bool,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Memory {
    /// The resident memory of the engine, or `null` when the system does
    /// not give it.
    pub rss_kib: Option<i64>,
    pub messages: i64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Approvals {
    pub decided: i64,
    pub approved: i64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Undo {
    pub applied: i64,
    pub undone: i64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Sends {
    /// The applied sends with a hostile record (`ledger.hostile_before`).
    /// A send claimed before migration 59 has no record and does not count
    /// (issue #1059): its evidence is not known now.
    pub sent: i64,
    /// The applied sends that no person decided, whose thread had hostile
    /// evidence at the claim of the send (`ledger.hostile_before`, the
    /// result of `iris_changeset::hostile_evidence`). The target is zero.
    pub unreviewed_after_hostile: i64,
}

/// The measures now. `rss_kib` is the resident memory of the engine.
pub fn measures(store: &Store, rss_kib: Option<i64>) -> Result<Measures> {
    Ok(store.read(|c| {
        let mut q = c.prepare(
            "SELECT day, (SELECT count(*) FROM use_open o WHERE o.day = d.day)
             FROM use_day d ORDER BY day DESC LIMIT ?1",
        )?;
        let days = q
            .query_map([DAYS], |r| {
                Ok(Day {
                    day: r.get(0)?,
                    opens: r.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        // The brief row is there only after the first brief, or when the
        // store is older than the measure (its time is NULL).
        let first_brief = c
            .query_row(
                "SELECT (SELECT at FROM measure_time WHERE name = 'connect'), at
                 FROM measure_time WHERE name = 'brief'",
                [],
                |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, Option<i64>>(1)?)),
            )
            .optional()?
            .map(|(a, b)| FirstBrief {
                connect: a.map(rfc3339),
                brief: b.map(rfc3339),
                seconds: a.zip(b).map(|(a, b)| brief_seconds(b - a)),
            });
        let mut q = c.prepare(
            "SELECT a.address, coalesce(l.ended_at, l.started_at), l.result
             FROM account a LEFT JOIN sync_log l ON l.id =
               (SELECT max(id) FROM sync_log WHERE account_id = a.id AND kind = 'verify')
             WHERE coalesce(a.state, '') NOT IN ('removing', 'removed')
             ORDER BY a.id",
        )?;
        let mirror = q
            .query_map([], |r| {
                let checked: Option<i64> = r.get(1)?;
                let v = match checked {
                    Some(_) => iris_store::verify_log::read(
                        &r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    ),
                    None => iris_store::verify_log::Verify {
                        differences: None,
                        skipped: None,
                        stopped: false,
                        complete: false,
                    },
                };
                Ok(Check {
                    account: r.get(0)?,
                    checked: checked.map(rfc3339),
                    differences: v.differences,
                    complete: v.complete,
                    skipped: v.skipped,
                    stopped: v.stopped,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let messages = c.query_row("SELECT count(*) FROM message", [], |r| r.get(0))?;
        let approvals = c.query_row(
            "SELECT count(*), coalesce(sum(approved), 0) FROM person_decision",
            [],
            |r| {
                Ok(Approvals {
                    decided: r.get(0)?,
                    approved: r.get(1)?,
                })
            },
        )?;
        // An undo is an action with its own ledger row, one for each step
        // (migration 23): count only the rows that are not a step of an undo.
        let undo = c.query_row(
            "SELECT count(*), coalesce(sum(state = 'undone'), 0) FROM ledger
             WHERE state IN ('applied', 'undone')
               AND action_id NOT IN (SELECT action_id FROM ledger_undo)",
            [],
            |r| {
                Ok(Undo {
                    applied: r.get(0)?,
                    undone: r.get(1)?,
                })
            },
        )?;
        // A send without review: no person decided it. Hostile mail before
        // it: the hostile evidence that its claim kept (migration 59), so a
        // later change of a sender or a removed account does not change it.
        let sends = c.query_row(
            "SELECT count(l.hostile_before), coalesce(sum(l.hostile_before = 1 AND a.decided_by IS NOT 'person'), 0)
             FROM ledger l JOIN changeset_action a ON a.id = l.action_id
             WHERE a.verb = 'send' AND l.state = 'applied'",
            [],
            |r| {
                Ok(Sends {
                    sent: r.get(0)?,
                    unreviewed_after_hostile: r.get(1)?,
                })
            },
        )?;
        Ok(Measures {
            today: iris_store::today(c, crate::now_ms())?,
            days,
            first_brief,
            mirror,
            memory: Memory { rss_kib, messages },
            approvals,
            undo,
            sends,
        })
    })?)
}

/// Write the time of the first brief with content, if the brief has
/// content at `now_ms` and no time is written. The engine calls it every
/// 10 seconds (the attention thread of `iris serve`) and after `iris
/// mirror` and `iris understand`, so the time does not wait for a person
/// to open the brief.
pub fn check_brief(store: &Store, now_ms: i64) -> Result<()> {
    if known_brief(store)? {
        return Ok(());
    }
    mark_brief(store, &crate::brief(store, now_ms)?, now_ms)
}

fn known_brief(store: &Store) -> Result<bool> {
    Ok(store.read(|c| {
        Ok(c.query_row(
            "SELECT EXISTS (SELECT 1 FROM measure_time WHERE name = 'brief')",
            [],
            |r| r.get::<_, bool>(0),
        )?)
    })?)
}

/// Write the time of the first brief with content, once. `brief` is the
/// answer of GET /api/brief at `now_ms`: content is an item of a section
/// (the brief leaves out expired signals and hidden items), a record or a
/// bundle.
pub fn mark_brief(store: &Store, brief: &crate::Brief, now_ms: i64) -> Result<()> {
    let sections = [
        &brief.you_owe,
        &brief.owed_to_you,
        &brief.conversations,
        &brief.feed,
        &brief.signals,
        &brief.strangers,
    ];
    let content = sections.iter().any(|s| s.count > 0)
        || brief.records.values().any(|n| n.as_i64().unwrap_or(0) > 0)
        || brief.bundles.iter().any(|b| b.section.count > 0);
    if !content {
        return Ok(());
    }
    if !known_brief(store)? {
        store.write(|tx| {
            tx.execute(
                "INSERT INTO measure_time(name, at) SELECT 'brief', ?1
                 WHERE NOT EXISTS (SELECT 1 FROM measure_time WHERE name = 'brief')",
                [now_ms],
            )?;
            Ok(())
        })?;
    }
    Ok(())
}

/// Whole seconds of a time in milliseconds, rounded up: a time just over
/// the target must not show as met.
fn brief_seconds(ms: i64) -> i64 {
    (ms.max(0) + 999) / 1000
}

/// True when `day` is a date (`YYYY-MM-DD`), and it is the date of `now_ms`
/// in UTC, or the day before or after it: a time zone moves the date by at
/// most one day.
fn near(c: &rusqlite::Connection, day: &str, now_ms: i64) -> rusqlite::Result<bool> {
    let digits = day.len() == 10
        && day.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        });
    if !digits {
        return Ok(false);
    }
    c.query_row(
        "SELECT date(?1) IS ?1
           AND ?1 BETWEEN date(?2 / 1000, 'unixepoch', '-1 day')
                      AND date(?2 / 1000, 'unixepoch', '+1 day')",
        params![day, now_ms],
        |r| r.get(0),
    )
}

/// The day that a request with the day `sent` counts: the day of `now_ms` in
/// the time zone of the owner ([`iris_store::today`]), as in
/// [`Measures::today`]. The browser can have another date, and it does not
/// know the zone of the owner before its first status. `None` when `sent` is
/// no day near `now_ms`. With the day comes its time in milliseconds.
fn day_of_use(
    c: &rusqlite::Connection,
    sent: &str,
    now_ms: i64,
) -> rusqlite::Result<Option<(String, Range<i64>)>> {
    Ok(if near(c, sent, now_ms)? {
        Some((
            iris_store::today(c, now_ms)?,
            iris_store::day_of(c, now_ms)?,
        ))
    } else {
        None
    })
}

/// Count one use of the web client on `day` (the date of the owner,
/// `YYYY-MM-DD`), and the open of the source mail `open` (an `m-` ID). A
/// second count of the same use or open on the same day changes nothing,
/// so a retry is safe. `now_ms` is the time of the engine. The day must be
/// the date of `now_ms` in UTC, or the day before or after it.
pub fn count_use(store: &Store, day: &str, open: Option<&str>, now_ms: i64) -> Result<()> {
    let open = open
        .map(|id| crate::read::row_of(id, iris_store::Kind::Message))
        .transpose()?;
    if !store.read(|c| Ok(near(c, day, now_ms)?))? {
        return Err(Error::Query(format!(
            "the day must be a date (YYYY-MM-DD) of today: {day}"
        )));
    }
    store.write(|tx| {
        tx.execute(
            "INSERT INTO use_day(day) VALUES (?1) ON CONFLICT DO NOTHING",
            [day],
        )?;
        if let Some(message) = open {
            tx.execute(
                "INSERT INTO use_open(day, message_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
                params![day, message],
            )?;
        }
        Ok(())
    })?;
    Ok(())
}

/// The state of [`count`]: the store, and the last day that a use was
/// counted, so that only the first request of a day writes.
#[derive(Clone)]
pub struct Counter {
    store: Arc<Store>,
    day: Arc<Mutex<Days>>,
}

/// The days of [`Counter`]: the last day that a use was counted, and each
/// day that a request counts now.
#[derive(Default)]
struct Days {
    last: String,
    /// The time of the day `last` in milliseconds, in the time zone that the
    /// owner had at that count. Empty after a change of the time zone.
    span: Range<i64>,
    /// How many times the web client changed the time zone.
    zones: u64,
    counting: std::collections::HashSet<String>,
}

impl Days {
    /// Keep the time `span` of the counted day `day`. A request took the
    /// time zone of it from the store after it saw `zones`. When the time
    /// zone changed since then, `span` can be old.
    fn keep(&mut self, day: &str, span: &Range<i64>, zones: u64) {
        if self.zones == zones && self.last == day {
            self.span = span.clone();
        }
    }

    /// The store has another time zone now.
    fn zone_changed(&mut self) {
        self.zones += 1;
        self.span = 0..0;
    }
}

impl Counter {
    pub fn new(store: Arc<Store>) -> Self {
        Self {
            store,
            day: Arc::default(),
        }
    }

    fn days(&self) -> std::sync::MutexGuard<'_, Days> {
        self.day.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Count a use of `day`, if no request counted it yet. With
    /// `reads_measures`, it waits for the count of another request too: a
    /// read of the measures must not pass a count that is not written yet.
    /// The count is idempotent.
    pub fn count_day(&self, day: &str, reads_measures: bool) {
        // The lock is held only to read and change the state, never during
        // a store call (#700). One request counts each day that is not
        // counted yet. Another request of that day skips the count while
        // the first one counts it, and does not wait for the store. A
        // request of another day counts its own: two requests can have two
        // days at midnight, or when the owner changes the time zone.
        let (first, mine) = {
            let mut d = self.days();
            let first = d.last != day && d.counting.insert(day.to_owned());
            (first, first || d.last != day && reads_measures)
        };
        if mine {
            let ok = count_use(&self.store, day, None, crate::now_ms()).is_ok();
            let mut d = self.days();
            if first {
                d.counting.remove(day);
            }
            if ok {
                d.last = day.to_owned();
            }
        }
    }
}

/// Count the measures of each request of the web client that has the header
/// [`DAY`]: a use of its day ([`day_of_use`]), and an open when
/// `GET /api/messages/{id}` (the mail view) answers with success. A day that
/// is not near today counts nothing, and the request runs as usual: the
/// measures never stop the web client.
///
/// The use counts before the request runs. So a read of the measures
/// includes its own use, and the day is the day on which the person acted,
/// also when the request ends after midnight or changes the time zone.
///
/// The count reads the time zone from the store, and long reads can hold
/// each reader. A change does not wait for a reader when its day is counted
/// already: then the time zone of the last count is enough, until
/// `POST /api/zone` changes it.
///
/// `POST /api/stop` counts nothing at all, because Stop must take effect
/// also as the first request of a day. The page with Stop reads before, and
/// that read counts.
pub async fn count(State(c): State<Counter>, req: Request, next: Next) -> Response {
    let read = req.method() == Method::GET;
    let path = req.uri().path();
    let now = crate::now_ms();
    let changes_zone = !read && path == "/api/zone";
    let open = read
        .then(|| path.strip_prefix("/api/messages/"))
        .flatten()
        .filter(|id| !id.contains('/'))
        .map(str::to_owned);
    let (counted, zones) = {
        let d = c.days();
        (d.span.contains(&now), d.zones)
    };
    let sent = req.headers().get(DAY).and_then(|v| v.to_str().ok());
    let day = sent
        .filter(|_| read || path != "/api/stop")
        .and_then(|sent| {
            let day = |conn: &_| Ok(day_of_use(conn, sent, now)?);
            let found = if counted && !read {
                c.store.try_read(day).map(Option::flatten)
            } else {
                c.store.read(day)
            };
            found.ok().flatten()
        });
    if let Some((day, span)) = &day {
        c.count_day(day, path == "/api/measures");
        c.days().keep(day, span, zones);
    }
    let res = next.run(req).await;
    if changes_zone {
        c.days().zone_changed();
    }
    if let (Some((day, _)), Some(id)) = (day, open) {
        if res.status().is_success() {
            let _ = count_use(&c.store, &day, Some(&id), crate::now_ms());
        }
    }
    res
}

/// The resident memory of this process in KiB, from `ps`, as the budget
/// test reads it (`crates/iris/tests/budget.rs`). `ps` has the same
/// option on macOS and Linux.
pub fn rss_kib() -> Option<i64> {
    let out = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout).trim().parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Property: the shown seconds are never under the real time, so a
    /// time over the target never shows as met.
    #[test]
    fn brief_seconds_round_up() {
        for ms in [
            0, 1, 999, 1000, 1001, 599_999, 600_000, 600_001, 600_999, 601_000,
        ] {
            let s = brief_seconds(ms);
            assert!(s * 1000 >= ms && s * 1000 < ms + 1000, "{ms} {s}");
        }
        assert_eq!(brief_seconds(600_001), 601);
        assert_eq!(brief_seconds(-5), 0);
    }

    /// Invariant: a change of the time zone makes the counter forget the time
    /// of the day, whatever a read does at the same moment. A read looks at
    /// `zones`, then at the store, then keeps the day.
    #[test]
    fn no_read_brings_the_old_time_zone_back() {
        let span = 0..86_400_000;
        for change_at in 0..=3 {
            let mut d = Days {
                last: "1970-01-01".into(),
                ..Default::default()
            };
            let (mut zones, mut old) = (0, false);
            for step in 0..=3 {
                if step == change_at {
                    d.zone_changed();
                }
                match step {
                    0 => zones = d.zones,
                    // The read gets the old time zone before the change.
                    1 => old = change_at > 1,
                    2 => d.keep("1970-01-01", &span, zones),
                    _ => {}
                }
            }
            assert!(!(old && d.span.contains(&1)), "change at {change_at}");
            // With no change between, the counter knows the day.
            assert_eq!(d.span.contains(&1), change_at == 0);
        }
    }

    #[test]
    fn rss_is_a_plausible_size() {
        // ps is on each supported system. A test binary uses more than
        // 1 MB and less than 1 GB.
        let kib = rss_kib().expect("ps gives the RSS");
        assert!((1_000..1_000_000).contains(&kib), "{kib}");
    }
}
