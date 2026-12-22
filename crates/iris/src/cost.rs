//! The commands of cost control (docs/specs/2026-11-16-cost-control.md,
//! "Commands"): `iris model set`, `iris model key`, `iris model list`,
//! `iris model show`, and `iris understand` with the estimate, the approval of
//! a budget and the run. The crate `iris-setting` holds the rules; this module
//! holds the text and the terminal.

use std::io::{BufRead, IsTerminal, Write};

pub use iris_setting::{
    approve, change_key, check_access, check_hosted, check_receipt, connect, hosted_row,
    local_host, parse_usd, price, save, set_key, set_model, stored_key, usd, Key, NewModel,
    DEFAULT_MAX_TOKENS, DEFAULT_TIMEOUT_S, MAX_BUDGET_USD, RECEIPT_MS,
};
use iris_store::Store;
use iris_understand::batch::{self, Limits, Report};
use iris_understand::budget::{model_row, ModelRow};

/// A note that each command that shows a cost prints.
const PRICE_NOTE: &str = "Iris computes the cost from the price of the model setting. \
If the price is too low, the provider can charge more.";

/// `iris model list`: the models of the server of the row, with the prices
/// that Iris knows.
pub fn list_models(store: &Store) -> Result<String, String> {
    let row = iris_setting::current(store)?;
    let used = row.map(|r| r.model).unwrap_or_default();
    let models = iris_setting::models(store)?;
    let mut out = String::new();
    for (m, price) in &models {
        let mark = if m.id == used { "* " } else { "  " };
        out += &format!("{mark}{}", m.id);
        if m.name != m.id {
            out += &format!("  {}", m.name);
        }
        if let Some(p) = price {
            out += &format!(
                "  {} USD in, {} USD out",
                usd(p.input_micro_usd_per_mtok as i64),
                usd(p.output_micro_usd_per_mtok as i64)
            );
        }
        out += "\n";
    }
    if models.is_empty() {
        out += "The server gives no model.\n";
    }
    out += "* is the model that Iris uses.";
    if models.iter().any(|(_, p)| p.is_some()) {
        out += &format!(
            "\nThe prices are for one million tokens, from {} on {}.",
            iris_model::PRICES_URL,
            iris_model::PRICES_DATE
        );
    }
    Ok(out)
}

/// A job limit from its text in USD.
fn job_limit(text: &str) -> Result<i64, String> {
    let micro = parse_usd(text, iris_job::cost::LIMIT_MAX as u64 / 1_000_000)? as i64;
    match micro >= iris_job::cost::LIMIT_MIN {
        true => Ok(micro),
        false => Err("the smallest limit is 0.01 USD".into()),
    }
}

/// `iris model jobs`: shows the model and the limit of the agent `iris`, after
/// a change if one is given. The key of the model setting must have access to
/// a new model; no answer of the provider is a note, not an error.
pub fn jobs(store: &Store, model: Option<&str>, limit: Option<&str>) -> Result<String, String> {
    let limit = limit.map(job_limit).transpose()?;
    let mut out = String::new();
    let mut checked = None;
    if let Some(m) = model {
        if iris_model::TurnPrice::known(m).is_none() {
            return Err(format!(
                "Iris does not know the prices of {m:?}, so it cannot hold a limit: nothing \
                 changed. `iris model list` shows a price for each model that it knows"
            ));
        }
        let row = hosted_row(store)?;
        let key = stored_key(store, &row.base_url)?.ok_or("no API key is set")?;
        if let Some(why) = check_access(&row.base_url, m, &key.text)? {
            out += &format!("The model was not checked: {why}\n");
        }
        checked = Some(key.sealed);
    }
    if model.is_some() || limit.is_some() {
        iris_job::cost::change_setting(store, model, checked.as_deref(), limit)
            .map_err(|e| e.to_string())?;
    }
    let s = iris_job::cost::setting(store).map_err(|e| e.to_string())?;
    out += &format!(
        "Model for jobs: {}\nLimit of each new job: {} USD",
        s.model,
        usd(s.limit_micro_usd)
    );
    Ok(out)
}

/// `iris job limit`.
pub fn set_job_limit(store: &Store, job: i64, limit: &str) -> Result<String, String> {
    iris_job::cost::set_limit(store, job, job_limit(limit)?).map_err(|e| e.to_string())?;
    let c = iris_job::cost::job_cost(store, job).map_err(|e| e.to_string())?;
    Ok(format!(
        "{}: the limit is {} USD. {} USD is left.",
        iris_job::format_job_id(job),
        usd(c.limit_micro_usd),
        usd(c.left())
    ))
}

/// The lines of `iris job session` for a job with an API session: the cost of
/// the job, also after a later session of another agent, and the model if
/// `session` is an API session. `None` for a job with no API session.
pub fn session_cost(store: &Store, job: i64, session: i64) -> Result<Option<String>, String> {
    let text = |e: iris_job::Error| e.to_string();
    let c = iris_job::cost::job_cost(store, job).map_err(text)?;
    if c.sessions == 0 {
        return Ok(None);
    }
    let model = iris_job::cost::api_model(store, session).map_err(text)?;
    let mut out = model.map_or(String::new(), |m| format!("Model: {m}\n"));
    out += &format!(
        "Cost of the job: {} USD of {} USD, {} calls",
        usd(c.cost_micro_usd),
        usd(c.limit_micro_usd),
        c.calls
    );
    let unknown = c.unknown_micro_usd + c.reserved_micro_usd;
    if unknown > 0 {
        out += &format!(
            "\nCalls with an unknown cost: at most {} USD. The limit counts them",
            usd(unknown)
        );
    }
    Ok(Some(out))
}

/// `iris model set` and `iris model key`: reads the key from standard input,
/// with no echo on a terminal. The key is never an argument.
pub fn read_key() -> Result<String, String> {
    let stdin = std::io::stdin();
    // The guard turns the echo on again on each path out of this function.
    let _echo_off = if stdin.is_terminal() {
        let _ = write!(std::io::stderr(), "API key (no echo): ");
        let _ = std::io::stderr().flush();
        Some(EchoOff::new()?)
    } else {
        None
    };
    let mut line = String::new();
    stdin
        .lock()
        .read_line(&mut line)
        .map_err(|e| e.to_string())?;
    let key = line.trim().to_string();
    if key.is_empty() {
        return Err("no API key on standard input".into());
    }
    iris_setting::check_key(&key)?;
    Ok(key)
}

/// The echo of the terminal is off while this value lives. It uses `stty`
/// (macOS and Linux). If `stty` fails, no key is read.
struct EchoOff;

impl EchoOff {
    fn new() -> Result<EchoOff, String> {
        if stty("-echo") {
            Ok(EchoOff)
        } else {
            Err("cannot turn off the echo of the terminal, so the key is not read".into())
        }
    }
}

impl Drop for EchoOff {
    fn drop(&mut self) {
        stty("echo");
        let _ = writeln!(std::io::stderr());
    }
}

fn stty(arg: &str) -> bool {
    std::process::Command::new("stty")
        .arg(arg)
        .stdin(std::process::Stdio::inherit())
        .status()
        .is_ok_and(|s| s.success())
}

/// `iris model show`: the settings and the budget left, never the key.
pub fn show_model(store: &Store) -> Result<String, String> {
    let Some(r) = iris_setting::current(store)? else {
        return Ok("No model is set. Use `iris model set`.".into());
    };
    let mut out = format!(
        "Model: {} ({})\nURL: {}\nVersion: {}\nMax tokens: {}\nTime limit: {} s\nKey: {}\n",
        r.model,
        r.provider,
        r.base_url,
        r.version,
        r.max_tokens,
        r.timeout_s,
        if r.api_key.is_some() { "set" } else { "none" },
    );
    match r.price {
        Some(p) => {
            out += &format!(
                "Price: {} USD in, {} USD out, for one million tokens\n",
                usd(p.input_micro_usd_per_mtok as i64),
                usd(p.output_micro_usd_per_mtok as i64)
            );
            out += &match r.budget_micro_usd {
                Some(b) => format!("Budget left: {} USD\n", usd(b)),
                None => "Budget: none approved. Paid calls are refused.\n".into(),
            };
            out += PRICE_NOTE;
        }
        None => out += "Price: none (a local model needs no budget)",
    }
    Ok(out)
}

/// `iris understand --estimate`: the estimate, and a receipt whose code
/// approves a budget for this model version for 24 hours. No model call.
pub fn estimate(store: &Store, now_ms: i64) -> Result<String, String> {
    let (e, code) = iris_setting::estimate(store, now_ms)?;
    let mut out = format!(
        "Messages to understand: {} ({} in the last 90 days)\nTokens: about {} in, {} out\n",
        e.messages, e.recent, e.input_tokens, e.output_tokens
    );
    let (Some(cost), Some(code)) = (e.cost_micro_usd, code) else {
        out += if e.model_version.is_some() {
            "Cost: none (a local model needs no budget)"
        } else {
            "No model is set. Use `iris model set`."
        };
        return Ok(out);
    };
    out += &format!(
        "Cost: about {} USD (one call for each message)\n{PRICE_NOTE}\n\n\
         To approve a budget, type in a terminal:\n  iris understand --approve {code} --budget <usd>\n\
         The code works one time, for 24 hours, for this model version.",
        usd(cost as i64)
    );
    Ok(out)
}

/// `iris understand --approve`: needs a terminal, shows the receipt and the
/// budget left, and asks for the budget again.
pub fn approve_command(store: &Store, code: &str, budget: &str) -> Result<String, String> {
    if !std::io::stdin().is_terminal() {
        return Err(
            "the approval of a budget needs a terminal: standard input is not a TTY".into(),
        );
    }
    let stdin = std::io::stdin();
    confirm(
        store,
        code,
        budget,
        &mut stdin.lock(),
        &mut std::io::stderr(),
        &crate::engine::now_ms,
    )
}

/// The confirmation of `approve_command`, with its input, output and clock.
/// The final check reads the clock again after the input, so a receipt
/// that gets too old while the prompt waits does not approve.
pub fn confirm(
    store: &Store,
    code: &str,
    budget: &str,
    input: &mut dyn BufRead,
    out: &mut dyn Write,
    clock: &dyn Fn() -> i64,
) -> Result<String, String> {
    let new = parse_usd(budget, MAX_BUDGET_USD)?;
    let r = check_receipt(store, code, clock())?;
    let _ = writeln!(
        out,
        "Estimate: {} messages, about {} USD.\nBudget left now: {}\nNew budget: {} USD\n{PRICE_NOTE}\nType the new budget again to approve:",
        r.messages,
        usd(r.cost_micro_usd),
        r.budget_left.map_or("none".into(), |b| format!("{} USD", usd(b))),
        usd(new as i64),
    );
    let mut line = String::new();
    input.read_line(&mut line).map_err(|e| e.to_string())?;
    if parse_usd(line.trim(), MAX_BUDGET_USD) != Ok(new) {
        return Err("the two budgets are not the same: nothing changed".into());
    }
    approve(store, code, new, batch::WAIT, clock)?;
    Ok(format!("Budget approved: {} USD.", usd(new as i64)))
}

/// `iris understand`: one run of the batch runner with the budget left.
pub fn run(store: &Store, limits: &Limits, now_ms: i64) -> Result<String, String> {
    let connect = |row: &ModelRow| connect(store, row);
    let r = batch::run(store, &connect, limits, now_ms).map_err(|e| e.to_string())?;
    report_of(store, &r)
}

/// The result of [`after_sync`].
#[derive(Debug, PartialEq, Eq)]
pub enum AfterSync {
    /// The report of a run that read a message or made a call. `retry` is
    /// true if the run stopped on a model, unknown-cost or store error, so
    /// the same pending mail can need a later run.
    Ran { report: String, retry: bool },
    /// Nothing to do: the run deleted its row.
    Idle,
    /// Another run holds the lock. Run again after it.
    Busy,
}

/// The run after a sync (R1-28), in `iris serve` and `iris mirror sync`:
/// the batch runner with no limit but the budget. An idle run leaves no
/// row. After a run that stopped on a model error, the runner honors the
/// wait of [`batch::retry_after`] for that model version, under its lock
/// (`Limits::wait_after_error`).
pub fn after_sync(store: &Store, now_ms: i64) -> Result<AfterSync, String> {
    let connect = |row: &ModelRow| connect(store, row);
    let limits = Limits {
        keep_idle: false,
        wait_after_error: true,
        ..Limits::default()
    };
    match batch::run(store, &connect, &limits, now_ms) {
        Ok(r) if r.is_idle() => Ok(AfterSync::Idle),
        Ok(r) => Ok(AfterSync::Ran {
            retry: matches!(r.stop.as_deref(), Some("model" | "unknown" | "error")),
            report: report_of(store, &r)?,
        }),
        Err(batch::Error::Busy) => Ok(AfterSync::Busy),
        Err(e) => Err(e.to_string()),
    }
}

/// The proposal step of matters (`docs/specs/2026-11-16-matters.md`):
/// `Gate::Hourly` from `iris serve`, `Gate::Now` from `iris matters
/// propose`. The text says what the step did; `None` when an
/// understanding run holds the lock, so the step did nothing.
pub fn propose_matters(
    store: &Store,
    gate: iris_matters::Gate,
    now_ms: i64,
) -> Result<Option<String>, String> {
    let connect = |row: &ModelRow| connect(store, row);
    let o = match iris_matters::propose(store, &connect, gate, now_ms) {
        Ok(o) => o,
        Err(iris_matters::Error::Busy) => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    Ok(Some(matters_line(&o)))
}

/// The line that `iris matters propose` and `iris serve` print for one
/// step: what it did, with the counts of proposals and additions.
fn matters_line(o: &iris_matters::Outcome) -> String {
    use iris_matters::Skip;
    let what = match o.skip {
        Some(Skip::NoModel) => "no model is set".to_string(),
        Some(Skip::Wait) => "the wait after a model error is not over".into(),
        Some(Skip::Hourly) => "the last call is less than 1 hour old".into(),
        Some(Skip::Few) => "the candidates come from fewer than 2 threads".into(),
        Some(Skip::Same) => "the candidates did not change since the last answer".into(),
        Some(Skip::Budget) => "the budget cannot pay the call; approve a budget to go on".into(),
        None if o.failed => "the model call failed; the step tries again after the wait".into(),
        None => format!(
            "{} new proposals, {} items to add, {} dropped",
            o.proposed, o.added, o.dropped
        ),
    };
    format!(
        "Matters: {what}. {} proposals that were not valid now are gone.",
        o.cleaned
    )
}

fn report_of(store: &Store, r: &Report) -> Result<String, String> {
    let left = store
        .read(|c| Ok(model_row(c)?))
        .map_err(|e| e.to_string())?
        .and_then(|m| m.price.and(Some(m.budget_micro_usd)));
    Ok(report_text(r, left))
}

fn report_text(r: &Report, left: Option<Option<i64>>) -> String {
    let stop = r.stop.as_deref().unwrap_or("error");
    let why = match stop {
        "done" => "no message is left that this run could reach",
        "budget" => "the budget cannot pay the next call; approve a budget to go on",
        "no_model" => "no model is set; the free steps ran",
        "cost" => "the --max-cost limit",
        "messages" => "the --max-messages limit",
        "model" => "the model refused the key or the local server failed",
        "unknown" => "a call had an unknown cost; its worst case stays counted",
        "yield" => "a draft or a question needed the model; the next run goes on",
        _ => "an error",
    };
    let mut out = format!(
        "Run {}: {} messages, {} calls, {} tokens in, {} tokens out\n",
        r.run, r.messages, r.calls, r.input_tokens, r.output_tokens
    );
    if let Some(cost) = r.cost_micro_usd {
        let unknown = r.unknown_cost_micro_usd.unwrap_or(0);
        out += &format!(
            "Cost: {} USD, and {} calls with an unknown cost (at most {} USD)\n",
            usd(cost),
            r.unknown_calls,
            usd(unknown)
        );
    } else if r.unknown_calls > 0 {
        out += &format!("{} calls gave no token counts\n", r.unknown_calls);
    }
    match left {
        Some(Some(b)) if b < 0 => {
            out += &format!(
                "Budget left: {} USD (the provider billed more than the bound)\n",
                usd(b)
            )
        }
        Some(Some(b)) => out += &format!("Budget left: {} USD\n", usd(b)),
        Some(None) => out += "Budget: none approved\n",
        None => {}
    }
    out += &format!("Stop: {stop} ({why})");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_matters_line_counts_the_additions() {
        let o = iris_matters::Outcome {
            proposed: 1,
            added: 3,
            dropped: 2,
            cleaned: 4,
            ..Default::default()
        };
        assert_eq!(
            matters_line(&o),
            "Matters: 1 new proposals, 3 items to add, 2 dropped. \
             4 proposals that were not valid now are gone."
        );
    }
}
