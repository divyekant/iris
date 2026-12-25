//! The model, the limit and the cost of the API sessions of a job
//! (docs/specs/2026-12-22-jobs-through-the-api.md, "Settings and data" and
//! "Cost"). All amounts are micro-USD.
//!
//! The invariant: the cost, the unknown cost and the reservations of all API
//! sessions of a job are together at most its limit at each [`reserve`]. So a
//! crash or a lost answer cannot make a job cost more than its limit.

use iris_store::Store;
use rusqlite::{params, Connection, OptionalExtension};

use crate::{get_in, read, register_in, session_in, transaction, Error, Result};

/// The smallest and the largest limit: 0.01 and 100 USD.
pub const LIMIT_MIN: i64 = 10_000;
pub const LIMIT_MAX: i64 = 100_000_000;

/// The model of the agent `iris`, and the limit of a job with no own limit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Setting {
    pub model: String,
    pub limit_micro_usd: i64,
}

pub fn setting(store: &Store) -> Result<Setting> {
    read(store, setting_in)
}

pub fn setting_in(c: &Connection) -> Result<Setting> {
    Ok(c.query_row(
        "SELECT model, limit_micro_usd FROM job_setting WHERE id = 1",
        [],
        |r| {
            Ok(Setting {
                model: r.get(0)?,
                limit_micro_usd: r.get(1)?,
            })
        },
    )?)
}

/// Change the model, the default limit, or both. The caller checks that Iris
/// knows the prices of the model. `key` is the sealed key that has access to
/// the model: if the key of the model setting changed after that check, nothing
/// is written.
pub fn change_setting(
    store: &Store,
    model: Option<&str>,
    key: Option<&[u8]>,
    limit: Option<i64>,
) -> Result<()> {
    transaction(store, |c| {
        let n = c.execute(
            "UPDATE job_setting SET model = coalesce(?1, model),
               limit_micro_usd = coalesce(?2, limit_micro_usd)
             WHERE id = 1 AND (?3 IS NULL OR
               EXISTS (SELECT 1 FROM model_setting WHERE api_key = ?3))",
            params![model, limit, key],
        )?;
        if n == 0 {
            return Err(Error::Refused(
                "the API key changed during the check of the model, so nothing changed. Try again"
                    .into(),
            ));
        }
        Ok(())
    })
}

/// The API sessions of a job together, and its limit.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct JobCost {
    pub limit_micro_usd: i64,
    pub sessions: i64,
    pub calls: i64,
    pub cost_micro_usd: i64,
    /// The worst case of the calls whose real cost is not known.
    pub unknown_micro_usd: i64,
    /// The worst case of a call that runs now.
    pub reserved_micro_usd: i64,
}

impl JobCost {
    /// What the next call can cost at most. 0 when a new limit is below the
    /// cost.
    pub fn left(&self) -> i64 {
        (self.limit_micro_usd
            - self.cost_micro_usd
            - self.unknown_micro_usd
            - self.reserved_micro_usd)
            .max(0)
    }
}

pub fn job_cost(store: &Store, job: i64) -> Result<JobCost> {
    read(store, |c| job_cost_in(c, job))
}

pub fn job_cost_in(c: &Connection, job: i64) -> Result<JobCost> {
    get_in(c, job)?;
    Ok(c.query_row(
        "SELECT coalesce((SELECT limit_micro_usd FROM job_limit WHERE job_id = ?1),
             (SELECT limit_micro_usd FROM job_setting WHERE id = 1)),
           count(a.session_id), coalesce(sum(a.calls), 0), coalesce(sum(a.cost_micro_usd), 0),
           coalesce(sum(a.unknown_micro_usd), 0), coalesce(sum(a.reserved_micro_usd), 0)
         FROM job_session s JOIN job_api_session a ON a.session_id = s.id
         WHERE s.job_id = ?1",
        [job],
        |r| {
            Ok(JobCost {
                limit_micro_usd: r.get(0)?,
                sessions: r.get(1)?,
                calls: r.get(2)?,
                cost_micro_usd: r.get(3)?,
                unknown_micro_usd: r.get(4)?,
                reserved_micro_usd: r.get(5)?,
            })
        },
    )?)
}

/// Set the limit of one job. It can be below the cost so far: then no call
/// starts.
pub fn set_limit(store: &Store, job: i64, limit: i64) -> Result<()> {
    transaction(store, |c| set_limit_in(c, job, limit))
}

/// [`set_limit`] for a job that no agent had yet ([`crate::unstarted_in`]).
pub fn set_first_limit(store: &Store, job: i64, limit: i64) -> Result<()> {
    transaction(store, |c| {
        crate::unstarted_in(c, job)?;
        set_limit_in(c, job, limit)
    })
}

fn set_limit_in(c: &Connection, job: i64, limit: i64) -> Result<()> {
    get_in(c, job)?;
    c.execute(
        "INSERT INTO job_limit (job_id, limit_micro_usd) VALUES (?1, ?2)
         ON CONFLICT (job_id) DO UPDATE SET limit_micro_usd = excluded.limit_micro_usd",
        params![job, limit],
    )?;
    Ok(())
}

/// Register an API session of `agent` on `job` with the model of the setting
/// ([`crate::register`]). The job keeps the default limit of now, if it has no
/// limit. Gives the session and its model.
pub fn register_api(store: &Store, job: i64, agent: &str, now_ms: i64) -> Result<(i64, String)> {
    register_api_limit(store, job, agent, None, false, now_ms)
}

/// [`register_api`] with the limit that the person saw at the start. If the
/// session cannot start, the limit of the job stays as it was. `unstarted`:
/// only if no agent had the job yet ([`crate::unstarted_in`]).
pub fn register_api_limit(
    store: &Store,
    job: i64,
    agent: &str,
    limit: Option<i64>,
    unstarted: bool,
    now_ms: i64,
) -> Result<(i64, String)> {
    transaction(store, |c| {
        if unstarted {
            crate::unstarted_in(c, job)?;
        }
        let session = register_in(c, job, agent, now_ms)?;
        if let Some(limit) = limit {
            set_limit_in(c, job, limit)?;
        }
        let set = setting_in(c)?;
        c.execute(
            "INSERT OR IGNORE INTO job_limit (job_id, limit_micro_usd) VALUES (?1, ?2)",
            params![job, set.limit_micro_usd],
        )?;
        c.execute(
            "INSERT INTO job_api_session (session_id, model) VALUES (?1, ?2)",
            params![session, set.model],
        )?;
        Ok((session, set.model))
    })
}

/// The model of an API session. `None` for a session with a process.
pub fn api_model(store: &Store, session: i64) -> Result<Option<String>> {
    read(store, |c| {
        Ok(c.query_row(
            "SELECT model FROM job_api_session WHERE session_id = ?1",
            [session],
            |r| r.get(0),
        )
        .optional()?)
    })
}

/// The result of [`reserve`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reserve {
    /// The call can start. [`settle`] must follow.
    Done,
    /// The limit of the job cannot pay the worst case.
    OverLimit,
    /// The session ended.
    Ended,
}

/// Reserve the worst case of one call of `session`, before the call. One
/// conditional write, so no other writer comes between the check and the
/// reservation. It also counts the call, so a crash before [`settle`] loses
/// neither the cost nor the call.
pub fn reserve(store: &Store, session: i64, worst: u64) -> Result<Reserve> {
    // A larger number is above each limit.
    let worst = i64::try_from(worst).unwrap_or(i64::MAX);
    transaction(store, |c| {
        let n = c.execute(
            "UPDATE job_api_session SET calls = calls + 1,
               reserved_micro_usd = reserved_micro_usd + ?2
             WHERE session_id = ?1
               AND EXISTS (SELECT 1 FROM job_session WHERE id = ?1 AND ended_at IS NULL)
               AND ?2 <= (SELECT l.limit_micro_usd - (
                   SELECT sum(a.cost_micro_usd + a.unknown_micro_usd + a.reserved_micro_usd)
                   FROM job_session s JOIN job_api_session a ON a.session_id = s.id
                   WHERE s.job_id = l.job_id)
                 FROM job_limit l JOIN job_session me ON me.job_id = l.job_id
                 WHERE me.id = ?1)",
            params![session, worst],
        )?;
        Ok(match n {
            1 => Reserve::Done,
            _ if session_in(c, session)?.ended_ms.is_some() => Reserve::Ended,
            _ => Reserve::OverLimit,
        })
    })
}

/// What one call used, for [`settle`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Used {
    pub input_tokens: u64,
    pub cache_write_tokens: u64,
    pub cache_read_tokens: u64,
    pub output_tokens: u64,
    pub cost_micro_usd: u64,
}

/// The end of one call, for [`settle`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Spent {
    /// The answer gave each token count.
    Known(Used),
    /// The provider did not charge: a definite rejection, or no request.
    Nothing,
    /// The provider can charge: the worst case stays counted.
    Unknown,
}

/// Replace the reservation of the call by what it cost.
pub fn settle(store: &Store, session: i64, worst: u64, spent: Spent) -> Result<()> {
    let worst = i64::try_from(worst).unwrap_or(i64::MAX);
    // No sum of these numbers can overflow in SQLite.
    let n = |v: u64| v.min(1 << 50) as i64;
    let (used, unknown) = match spent {
        Spent::Known(u) => (u, 0),
        Spent::Nothing => (Used::default(), 0),
        Spent::Unknown => (Used::default(), worst),
    };
    transaction(store, |c| {
        let changed = c.execute(
            "UPDATE job_api_session SET
               reserved_micro_usd = reserved_micro_usd - ?2,
               input_tokens = input_tokens + ?3,
               cache_write_tokens = cache_write_tokens + ?4,
               cache_read_tokens = cache_read_tokens + ?5,
               output_tokens = output_tokens + ?6,
               cost_micro_usd = cost_micro_usd + ?7,
               unknown_micro_usd = unknown_micro_usd + ?8
             WHERE session_id = ?1",
            params![
                session,
                worst,
                n(used.input_tokens),
                n(used.cache_write_tokens),
                n(used.cache_read_tokens),
                n(used.output_tokens),
                n(used.cost_micro_usd),
                unknown
            ],
        )?;
        match changed {
            1 => Ok(()),
            _ => Err(Error::NotFound),
        }
    })
}

/// A reservation that no [`settle`] took (a crash during the call) becomes
/// unknown cost. The reap calls it: no call of the session runs then.
pub(crate) fn close_in(c: &Connection, session: i64) -> Result<()> {
    c.execute(
        "UPDATE job_api_session SET unknown_micro_usd = unknown_micro_usd + reserved_micro_usd,
           reserved_micro_usd = 0
         WHERE session_id = ?1 AND reserved_micro_usd > 0",
        [session],
    )?;
    Ok(())
}
