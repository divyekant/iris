//! The model and the limit of the agent `iris` of a job
//! (docs/specs/2026-12-22-jobs-through-the-api.md, "Settings and data").

use iris_job::cost::{self, LIMIT_MAX, LIMIT_MIN};
use iris_store::Store;

use crate::{check_access, hosted_row, input, no_key, parse_usd, stored_key, Error, Field, Result};

/// A limit from its text in USD, 0.01 to 100, in millionths of a USD.
pub fn limit(text: &str) -> Result<i64> {
    let micro =
        parse_usd(text, LIMIT_MAX as u64 / 1_000_000).or_else(|e| input(Field::Limit, e))? as i64;
    match micro >= LIMIT_MIN {
        true => Ok(micro),
        false => input(Field::Limit, "the smallest limit is 0.01 USD"),
    }
}

/// Changes the model of the next sessions and the limit of the next jobs, one
/// or both. The key of the model setting must have access to a new model.
/// Gives why the provider did not confirm it.
pub fn change(store: &Store, model: Option<&str>, usd: Option<&str>) -> Result<Option<String>> {
    let micro = usd.map(limit).transpose()?;
    let (mut unchecked, mut checked) = (None, None);
    if let Some(m) = model {
        if iris_model::TurnPrice::known(m).is_none() {
            return input(
                Field::Model,
                format!(
                    "Iris does not know the prices of {m:?}, so it cannot hold a limit: nothing \
                     changed. `iris model list` shows a price for each model that it knows"
                ),
            );
        }
        let row = hosted_row(store)?;
        let key = stored_key(store, &row.base_url)?.ok_or_else(no_key)?;
        unchecked = check_access(&row.base_url, m, &key.text)?;
        checked = Some(key.sealed);
    }
    if model.is_some() || micro.is_some() {
        cost::change_setting(store, model, checked.as_deref(), micro).map_err(job_error)?;
    }
    Ok(unchecked)
}

/// Sets the limit of one job. `unstarted`: only if no agent had the job yet.
pub fn set_limit(store: &Store, job: i64, usd: &str, unstarted: bool) -> Result<()> {
    let set = if unstarted {
        cost::set_first_limit
    } else {
        cost::set_limit
    };
    set(store, job, limit(usd)?).map_err(job_error)
}

fn job_error(e: iris_job::Error) -> Error {
    match e {
        iris_job::Error::Refused(why) => Error::Conflict(why),
        e => Error::Store(e.to_string()),
    }
}
