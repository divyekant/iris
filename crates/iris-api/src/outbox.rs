//! The outbox of the web client (docs/specs/2026-11-17-held-outbox.md,
//! section 6): each approved and held send, the state of the send switch,
//! and the cancel of the person. The API reads the switch, but it cannot
//! change it: only `iris sending on|off` at the terminal changes it.

use iris_store::{format_id, Kind, Store};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

use crate::read::rfc3339;
use crate::review::changeset_error;
use crate::write::{draft_account, newest_send, written};
use crate::Result;

/// The most sends in one page. A next page gives the rest: each send that
/// waits is reachable (`next` and `count`), so no send leaves unseen.
pub const MAX_SENDS: u32 = 200;

/// `GET /api/outbox?limit=&after=`: `{"sending": {"on": bool, "since":
/// time|null}, "count": n, "sends": [...], "next": cursor|null}`. `count`
/// is the number of all sends that wait. The sends come in the order of
/// their action ID, `limit` (1 to 200, default 200) at a time; `next` is
/// the `after` of the next page. Each send has the draft ID, the state
/// (`approved` or `held`), the time of the approval, the time that it can
/// leave (`null` while the switch is off), the flags, and the recipients
/// and subject of its draft. The recipients and the subject come from the
/// stored raw bytes of the draft, the bytes that Gmail gets. `bcc_check`
/// is the provider (`gmail` or `outlook`) whose closed Bcc gate keeps the
/// send held, or `null`. `account` is the address of its account, and why no
/// mail of the account leaves now (`read_only`, `needs_sign_in` or `null`,
/// issue 1369). A send whose bytes Iris cannot read has `"readable": false`.
pub fn outbox(store: &Store, limit: u32, after: Option<&str>) -> Result<Value> {
    if !(1..=MAX_SENDS).contains(&limit) {
        return Err(crate::Error::Query(format!(
            "limit must be 1 to {MAX_SENDS}"
        )));
    }
    let after: i64 = match after {
        None | Some("") => 0,
        Some(t) => t.parse().ok().filter(|n: &i64| *n >= 0).ok_or_else(|| {
            crate::Error::Query(format!("after {t} is not the next value of a page"))
        })?,
    };
    // One read transaction: the switch, the count, the page and each draft
    // come from one snapshot, as the engine changes sends at the same time.
    Ok(store.read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let c: &Connection = &tx;
        let on: Option<i64> =
            c.query_row("SELECT on_at FROM send_switch WHERE id = 1", [], |r| {
                r.get(0)
            })?;
        const OPEN: &str = "FROM changeset_action a JOIN action_draft ad ON ad.action_id = a.id
             WHERE a.verb = 'send' AND a.state IN ('approved', 'held')";
        let count: i64 = c.query_row(&format!("SELECT count(*) {OPEN}"), [], |r| r.get(0))?;
        let mut st = c.prepare(&format!(
            "SELECT a.id, ad.draft_id, a.state, a.decided_at, a.flags {OPEN}
               AND a.id > ?1 ORDER BY a.id LIMIT ?2"
        ))?;
        let rows: Vec<(i64, i64, String, i64, Option<String>)> = st
            .query_map(params![after, i64::from(limit) + 1], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let more = rows.len() > limit as usize;
        let rows = &rows[..rows.len().min(limit as usize)];
        let next = if more {
            rows.last().map(|r| r.0.to_string())
        } else {
            None
        };
        let mut sends = Vec::with_capacity(rows.len());
        for (action, draft, state, decided_at, flags) in rows.iter().cloned() {
            sends.push(send(c, action, draft, &state, decided_at, flags, on)?);
        }
        drop(st);
        tx.finish()?;
        Ok(json!({
            "sending": {"on": on.is_some(), "since": on.map(rfc3339)},
            "count": count,
            "sends": sends,
            "next": next,
        }))
    })?)
}

fn send(
    c: &Connection,
    action: i64,
    draft: i64,
    state: &str,
    decided_at: i64,
    flags: Option<String>,
    on: Option<i64>,
) -> iris_store::Result<Value> {
    let flags: Vec<String> =
        serde_json::from_str(flags.as_deref().unwrap_or("[]")).unwrap_or_default();
    let leaves = on.map(|on| rfc3339(decided_at.max(on) + iris_apply::HOLD_MS));
    let mut v = json!({
        "draft": format_id(Kind::Draft, draft),
        "state": state,
        "approved": rfc3339(decided_at),
        "leaves": leaves,
        "flags": flags,
        // The provider whose Bcc gate keeps the send held (send content
        // spec, section 6.2), or null.
        "bcc_check": iris_apply::bcc_waits(c, draft)?,
        "account": draft_account(c, draft)?,
    });
    match iris_changeset::action_content(c, action).map_err(|e| match changeset_error(e) {
        crate::Error::Store(e) => e,
        other => iris_store::Error::Query(other.to_string()),
    })? {
        Some((_, content)) => mail(&mut v, Some(content)),
        None => mail(&mut v, None),
    }
    Ok(v)
}

/// Put the recipients, the subject and the files of a mail into its row.
/// With `None`, Iris cannot read the mail.
fn mail(v: &mut Value, content: Option<iris_compose::Content>) {
    v["readable"] = content.is_some().into();
    if let Some(m) = content {
        v["to"] = m.to.into();
        v["cc"] = m.cc.into();
        v["bcc"] = m.bcc.into();
        v["subject"] = m.subject.into();
        v["attachments"] = crate::drafts::files(&m.attachments).into();
    }
}

/// Which mails [`ended`] gives.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Ended {
    /// The send or the press on Send stopped, and the person can look at the
    /// mail again.
    Stopped,
    /// The mail left.
    Sent,
}

/// A draft whose words the API can show: Iris writes its form, and the
/// person did not remove its account.
const SHOWN: &str = "d.foreign_at IS NULL
   AND EXISTS (SELECT 1 FROM account a WHERE a.id = d.account_id
               AND (a.state IS NULL OR a.state NOT IN ('removing', 'removed')))";

/// `id`, `at` and `content` of each draft with a send or a press on Send that
/// can be a stopped one, with no newer draft. `at` is the last decision or
/// the last provider call of these. A press that got no send stops 24 hours
/// after it.
fn stopped_sql(now_ms: i64) -> String {
    format!(
        "SELECT d.id, d.content,
                max(max(coalesce(b.decided_at, 0),
                        coalesce((SELECT l.at FROM ledger l WHERE l.action_id = b.id), 0),
                        coalesce((SELECT w.created_at + {mark} FROM write_send w
                                  WHERE w.action_id = b.id AND w.send_action_id IS NULL
                                    AND b.state IN ('approved', 'held', 'applied')
                                    AND w.created_at + {mark} <= {now_ms}), 0))) AS at
         FROM (SELECT ad.draft_id AS draft, ad.action_id AS action FROM action_draft ad
               UNION SELECT id, action_id FROM draft
               UNION SELECT draft_id, action_id FROM write_from) s
         JOIN changeset_action b ON b.id = s.action
         JOIN draft d ON d.id = s.draft
         WHERE d.sent_at IS NULL AND {SHOWN}
           AND (b.verb = 'send' AND b.decided_at IS NOT NULL
                OR EXISTS (SELECT 1 FROM write_send w WHERE w.action_id = b.id))
           AND NOT EXISTS (SELECT 1 FROM write_from f JOIN draft n ON n.action_id = f.action_id
                           WHERE f.draft_id = d.id)
         GROUP BY d.id",
        mark = iris_changeset::MARK_MS
    )
}

/// `id`, `at` and `content` of each draft that left, also with a newer draft.
fn sent_sql() -> String {
    format!(
        "SELECT d.id, d.content, d.sent_at AS at FROM draft d
         WHERE d.sent_at IS NOT NULL AND {SHOWN}"
    )
}

/// `GET /api/outbox/ended?state=stopped|sent&limit=&after=` (issue 1271):
/// `{"mails": [...], "next": cursor|null}`, the mails that stopped or left,
/// the newest end first, `limit` (1 to 200, default 200) at a time. Each mail
/// has its draft ID, the time `at` of its end, and the recipients, the subject
/// and the files. A stopped one has the `reason` too, and `left` (`maybe`) when
/// Iris does not know if it left, as in the state of a write. Its words are the
/// ones of the draft page. A press that made no draft is in no list: only its
/// own form has the words. A draft in the trash is in no list of the stopped
/// mails.
pub fn ended(
    store: &Store,
    which: Ended,
    limit: u32,
    after: Option<&str>,
    now_ms: i64,
) -> Result<Value> {
    if !(1..=MAX_SENDS).contains(&limit) {
        return Err(crate::Error::Query(format!(
            "limit must be 1 to {MAX_SENDS}"
        )));
    }
    let before = match after {
        None | Some("") => (i64::MAX, i64::MAX),
        Some(t) => crate::review::parse_decided(t).ok_or_else(|| {
            crate::Error::Query(format!("after {t} is not the next value of a page"))
        })?,
    };
    Ok(store.read_snapshot(|c| {
        let list = match which {
            Ended::Stopped => stopped_sql(now_ms),
            Ended::Sent => sent_sql(),
        };
        // Read only when the page has a stopped mail.
        let mut trashed = None;
        let mut st = c.prepare(&format!(
            "SELECT id, at, content FROM ({list})
             WHERE (at, id) < (?1, ?2) ORDER BY at DESC, id DESC"
        ))?;
        let mut rows = st.query(params![before.0, before.1])?;
        let mut mails: Vec<Value> = Vec::new();
        let mut last = (0, 0);
        while let Some(r) = rows.next()? {
            let (id, at, content): (i64, i64, String) = (r.get(0)?, r.get(1)?, r.get(2)?);
            let mut v = json!({"draft": format_id(Kind::Draft, id), "at": rfc3339(at)});
            let mut words = None;
            if which == Ended::Stopped {
                // The page of the draft reads the same state, so the two agree.
                let Some((send, press)) = newest_send(c, id, now_ms)? else {
                    continue;
                };
                if send["state"] != "stopped" {
                    continue;
                }
                let gone: &std::collections::HashSet<i64> = match &mut trashed {
                    Some(t) => t,
                    none => {
                        none.insert(iris_changeset::trashed_drafts(c).map_err(|e| match e {
                            iris_changeset::Error::Store(e) => e,
                            e => iris_store::Error::Query(e.to_string()),
                        })?)
                    }
                };
                if gone.contains(&id) {
                    continue;
                }
                v["reason"] = send["reason"].clone();
                if !send["left"].is_null() {
                    v["left"] = send["left"].clone();
                }
                words = press;
            }
            if mails.len() == limit as usize {
                let next = format!("{}-{}", last.0, last.1);
                return Ok(json!({"mails": mails, "next": next}));
            }
            mail(&mut v, words.or_else(|| written(&content)));
            mails.push(v);
            last = (at, id);
        }
        Ok(json!({"mails": mails, "next": null}))
    })?)
}

/// The answer of `POST /api/outbox/{d-N}/cancel`.
#[derive(Debug, PartialEq, Eq)]
pub enum Cancelled {
    /// The send is cancelled, and it does not leave.
    Done,
    /// The release claimed the send: it cannot be cancelled.
    Started,
    /// The draft has no send that waits.
    NotOpen,
}

/// The cancel of the person in the outbox: the open send of the draft
/// `draft` (a row ID) becomes `denied` by `person`.
pub fn cancel_send(store: &Store, draft: i64, now_ms: i64) -> Result<Cancelled> {
    Ok(
        match iris_changeset::cancel_draft(store, draft, now_ms).map_err(changeset_error)? {
            Some(iris_changeset::Cancel::Done) => Cancelled::Done,
            Some(iris_changeset::Cancel::Started) => Cancelled::Started,
            Some(iris_changeset::Cancel::NotOpen) | None => Cancelled::NotOpen,
        },
    )
}
