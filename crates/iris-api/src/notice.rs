//! Notices by rule (card R5-08) and job notices
//! (`docs/specs/2026-11-25-job-notices.md`): the routes `/api/notices`.

use iris_store::{format_id, parse_id, Kind, Store};
use serde::Serialize;

use crate::read::{check_limit, rfc3339, summaries};
use crate::{Error, MessageSummary, Result};

#[derive(Debug, Serialize, PartialEq)]
pub struct Notice {
    /// The `n-` ID.
    pub id: String,
    /// The rule and its name at the time of the notice. `None` for a job
    /// notice, whose name is `Job due` or `Job question`.
    pub rule: Option<u32>,
    /// The `j-` ID of the job of a job notice, or `None`.
    pub job: Option<String>,
    pub rule_name: String,
    /// The sender and the subject, or `j-<n>` and the goal, one line each.
    pub title: String,
    pub text: String,
    pub created: String,
    /// The model read the mail, or no model is set. When false, `title` and
    /// `text` are words of Iris, and the mail can still be phishing. Always
    /// true for a job notice.
    pub checked: bool,
    /// The mail. `None` for a job notice, and after the sync marked it gone.
    /// For a mail that is not checked yet (issue #1045), the sender and the
    /// subject are empty: the notice shows no words of such a mail.
    pub message: Option<MessageSummary>,
    /// The job of an open job notice, with its question of now: the job document
    /// without `events`, as `/api/jobs` gives it (issue 1335).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asks: Option<serde_json::Value>,
    /// The day until which the person set the job of the notice aside.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub away: Option<String>,
}

/// One page of [`notices`].
#[derive(Debug, Serialize, PartialEq)]
pub struct NoticeList {
    /// The count of all notices that are open.
    pub count: i64,
    pub notices: Vec<Notice>,
    /// The `after` value of the next page (an `n-` ID), or `None` on the last
    /// page.
    pub next: Option<String>,
}

/// The notices that are not done, newest first. `after` is the `next` value
/// of the page before. Keyset on the row ID: a row ID never changes, so a new
/// notice, or a notice that is done, does not repeat or skip another one.
pub fn notices(store: &Store, limit: u32, after: Option<&str>) -> Result<NoticeList> {
    check_limit(limit)?;
    let before = match after.map(parse_id) {
        None => i64::MAX,
        Some(Some((Kind::Notice, row))) => row,
        Some(_) => return Err(Error::Query("after is not the next value of a page".into())),
    };
    Ok(store.read_snapshot(|c| {
        let mut page = iris_policy::notice::before(c, before, i64::from(limit) + 1)?;
        let more = page.len() > limit as usize;
        page.truncate(limit as usize);
        let next = more
            .then(|| page.last().map(|n| format_id(Kind::Notice, n.id)))
            .flatten();
        Ok(NoticeList {
            count: iris_policy::notice::counts(c)?.0,
            notices: shape(c, page)?,
            next,
        })
    })?)
}

/// One page of [`notices_after`].
pub struct NoticePage {
    /// Each notice with its row ID, oldest first.
    pub notices: Vec<(i64, Notice)>,
    /// The count of notices that are not done.
    pub open: i64,
    /// The largest row ID of all notices, or 0.
    pub max: i64,
}

/// One page of the notices for the Mac app (`docs/specs/2026-11-17-mac-app.md`):
/// the open notices that interrupt (no `Job question`), with a row ID larger
/// than `after`, oldest first, at most `limit`. Also the count of all open
/// notices, and
/// the largest row ID of all notices. One snapshot.
pub fn notices_after(store: &Store, after: i64, limit: i64) -> Result<NoticePage> {
    Ok(store.read_snapshot(|c| {
        let page = iris_policy::notice::after(c, after, limit)?;
        let rows: Vec<i64> = page.iter().map(|n| n.id).collect();
        let (open, max) = iris_policy::notice::counts(c)?;
        Ok(NoticePage {
            notices: rows.into_iter().zip(shape(c, page)?).collect(),
            open,
            max,
        })
    })?)
}

fn job_error(e: iris_job::Error) -> iris_store::Error {
    match e {
        iris_job::Error::Store(e) => e,
        e => iris_store::Error::Query(e.to_string()),
    }
}

fn shape(
    c: &rusqlite::Connection,
    list: Vec<iris_policy::notice::Notice>,
) -> iris_store::Result<Vec<Notice>> {
    let mut out = Vec::new();
    let away = match list.iter().any(|n| n.job_id.is_some()) {
        true => crate::later::away(c, "'j'", crate::now_ms())?,
        false => Default::default(),
    };
    for n in list {
        let asks = match n.job_id {
            Some(j) => Some(iris_job::get_in(c, j).map_err(job_error)?),
            None => None,
        }
        .filter(|j| j.state == iris_job::State::NeedsYou && j.question.is_some());
        let job = n.job_id.map(iris_job::format_job_id);
        out.push(Notice {
            asks: asks.as_ref().map(iris_job::job_json),
            away: job
                .as_ref()
                .and_then(|j| away.get(j)?.as_str())
                .map(String::from),
            id: format_id(Kind::Notice, n.id),
            rule: n.rule,
            job,
            rule_name: n.rule_name,
            title: n.title,
            text: n.text,
            created: rfc3339(n.created_at),
            checked: n.checked,
            message: match n.message_id {
                Some(m) => summaries(c, &[m])?.pop().map(|mut s| {
                    if !n.checked {
                        s.from.name = None;
                        s.from.address = None;
                        s.subject = None;
                    }
                    s
                }),
                None => None,
            },
        });
    }
    Ok(out)
}

/// One notice, with `done`.
#[derive(Debug, Serialize, PartialEq)]
pub struct OneNotice {
    #[serde(flatten)]
    pub notice: Notice,
    /// The person marked it done.
    pub done: bool,
}

/// One notice by its `n-` ID, also when it is done. `None` if no notice has
/// the ID, or if Iris does not show it (`iris_policy::notice::get`).
pub fn notice(store: &Store, id: &str) -> Result<Option<OneNotice>> {
    let row = row(id)?;
    Ok(store.read_snapshot(|c| {
        let Some((n, done)) = iris_policy::notice::get(c, row)? else {
            return Ok(None);
        };
        Ok(shape(c, vec![n])?
            .pop()
            .map(|notice| OneNotice { notice, done }))
    })?)
}

/// Takes back [`notice_done`]. Gives the notice, or `None` as [`notice`] does.
/// [`Error::Conflict`] when its watches would wait again and 100 watches wait already.
pub fn notice_reopen(store: &Store, id: &str) -> Result<Option<OneNotice>> {
    let there = iris_policy::notice::reopen(store, row(id)?);
    if !there.map_err(crate::watch::refused)? {
        return Ok(None);
    }
    notice(store, id)
}

fn row(id: &str) -> Result<i64> {
    match parse_id(id) {
        Some((Kind::Notice, row)) => Ok(row),
        _ => Err(Error::Query(format!("not a notice ID: {id:?}"))),
    }
}

/// Marks a notice done by its `n-` ID, with each watch of its mail. Gives the IDs of what
/// this call ended, or `None` if there is no such notice.
pub fn notice_done(store: &Store, id: &str, now_ms: i64) -> Result<Option<Vec<String>>> {
    Ok(iris_policy::notice::done(store, row(id)?, now_ms)?.map(ids))
}

/// The ID of each thing that an answer of the person ended.
pub(crate) fn ids(ended: Vec<(Kind, i64)>) -> Vec<String> {
    let id = |(kind, row)| format_id(kind, row);
    ended.into_iter().map(id).collect()
}
