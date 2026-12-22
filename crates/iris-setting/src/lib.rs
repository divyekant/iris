//! The model setting (docs/specs/2026-11-16-cost-control.md): the one row of
//! `model_setting`. It saves a model and its key, asks the provider if they
//! are valid, lists models, and approves a budget. `iris model`, `iris
//! understand` and the local API all use it, so the rules are the same.
//!
//! No result and no error holds a key.

mod amount;
pub mod jobs;
mod local;

use std::fmt;
use std::io::Read;
use std::time::Duration;

pub use amount::{parse_usd, usd};
use iris_model::{known_price, ModelInfo, Price};
use iris_store::Store;
use iris_understand::batch::{self, Estimate};
use iris_understand::budget::{model_row, ModelRow};
pub use local::local_host;
use rusqlite::{params, OptionalExtension};

/// The most USD for one million tokens.
pub const MAX_PRICE_USD: u64 = 1_000;
/// The most USD of one budget.
pub const MAX_BUDGET_USD: u64 = 100_000;
/// How long an estimate receipt approves a budget.
pub const RECEIPT_MS: i64 = 24 * 60 * 60 * 1000;
pub const DEFAULT_MAX_TOKENS: u32 = 4096;
pub const DEFAULT_TIMEOUT_S: u32 = 120;
/// The time limit of a request that reads the models of a server.
const CHECK_TIMEOUT: Duration = Duration::from_secs(20);
/// The most characters of a model ID.
const MAX_MODEL: usize = 200;

/// The input that an [`Error::Input`] is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Field {
    Key,
    Model,
    Price,
    BaseUrl,
    Budget,
    Limit,
}

impl Field {
    /// The name of the field in the API.
    pub fn name(self) -> &'static str {
        match self {
            Field::Key => "key",
            Field::Model => "model",
            Field::Price => "price",
            Field::BaseUrl => "base_url",
            Field::Budget => "budget",
            Field::Limit => "limit_usd",
        }
    }
}

/// Why nothing changed.
#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    /// This input is not valid, or the provider refused it.
    Input(Field, String),
    /// The run lock stayed busy.
    Busy,
    /// The setting is not the one that the caller saw, or there is none.
    Conflict(String),
    /// The server gave no usable answer.
    Server(String),
    Store(String),
}

pub type Result<T> = std::result::Result<T, Error>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Busy => write!(f, "a run is in progress"),
            Error::Input(_, e) | Error::Conflict(e) | Error::Server(e) | Error::Store(e) => {
                f.write_str(e)
            }
        }
    }
}

impl std::error::Error for Error {}

impl From<Error> for String {
    fn from(e: Error) -> String {
        e.to_string()
    }
}

impl From<iris_store::Error> for Error {
    fn from(e: iris_store::Error) -> Error {
        Error::Store(e.to_string())
    }
}

impl From<batch::Error> for Error {
    fn from(e: batch::Error) -> Error {
        match e {
            batch::Error::Busy => Error::Busy,
            e => Error::Store(e.to_string()),
        }
    }
}

fn input<T>(field: Field, why: impl Into<String>) -> Result<T> {
    Err(Error::Input(field, why.into()))
}

/// The row of the setting, or `None` with no model.
pub fn current(store: &Store) -> Result<Option<ModelRow>> {
    Ok(store.read(|c| Ok(model_row(c)?))?)
}

/// The key of a hosted model. It has no `Debug`, so no log can hold it.
pub enum Key {
    /// A key that the person gave.
    New(String),
    /// The key of the row, from [`stored_key`].
    Stored(StoredKey),
}

impl Key {
    pub fn text(&self) -> &str {
        match self {
            Key::New(k) => k,
            Key::Stored(k) => &k.text,
        }
    }
}

/// A key as the row held it. A write keeps it only if the row still holds the
/// same key, so the key that the check used is always the key of the new row.
pub struct StoredKey {
    pub sealed: Vec<u8>,
    pub text: String,
}

/// What a save writes.
pub struct NewModel {
    pub local: bool,
    pub base_url: String,
    pub model: String,
    /// Micro-USD for one million tokens; `None` for a local model.
    pub price: Option<(u64, u64)>,
    /// The key that the check used. `None` only for a local model.
    pub api_key: Option<Key>,
    pub max_tokens: u32,
    pub timeout_s: u32,
}

/// Refuses a text that is not a model ID. Each function that takes a model
/// from the person calls it first, so a bad ID never shows as a wrong price.
fn check_id(model: &str) -> Result<()> {
    let long = model.chars().count() > MAX_MODEL;
    if model.trim().is_empty() || long || model.chars().any(char::is_control) {
        return input(Field::Model, "the model ID is empty, too long or not text");
    }
    Ok(())
}

/// The price of a hosted model, in micro-USD: the two amounts that the person
/// gave, or the price that Iris knows.
pub fn price(model: &str, given: Option<(&str, &str)>) -> Result<(u64, u64)> {
    check_id(model)?;
    if let Some((i, o)) = given {
        let parse = |t| parse_usd(t, MAX_PRICE_USD).or_else(|e| input(Field::Price, e));
        return Ok((parse(i)?, parse(o)?));
    }
    match known_price(model) {
        Some(p) => Ok((p.input_micro_usd_per_mtok, p.output_micro_usd_per_mtok)),
        None => input(
            Field::Price,
            format!(
                "Iris does not know the price of {model:?}: give the price of the input and of \
                 the output (`--price-in` and `--price-out`) from {}",
                iris_model::PRICES_URL
            ),
        ),
    }
}

/// Refuses a key that an HTTP header cannot hold.
pub fn check_key(key: &str) -> Result<()> {
    if key.is_empty() {
        return input(Field::Key, "the API key is empty");
    }
    if !key.bytes().all(|b| b.is_ascii_graphic()) {
        return input(
            Field::Key,
            "the API key has a space or a character that is not ASCII",
        );
    }
    Ok(())
}

/// With `check`, asks the server about the key and the model. Then writes the
/// row with [`set_model`]. Gives the new version, and why the server did not
/// confirm the setting. Only a definite refusal of a hosted model stops the
/// save: a local server can start later.
pub fn save(
    store: &Store,
    m: &NewModel,
    check: bool,
    wait: Duration,
) -> Result<(i64, Option<String>)> {
    check_id(&m.model)?;
    let mut unchecked = None;
    if !m.local {
        let key = m.api_key.as_ref().ok_or_else(no_key)?;
        check_key(key.text())?;
        if check {
            unchecked = check_hosted(&m.base_url, &m.model, key.text())?;
        }
    } else if check {
        unchecked = match local_models(&m.base_url) {
            Ok(l) if l.iter().any(|(i, _)| i.id == m.model) => None,
            Ok(_) => Some(format!("the server does not list the model {:?}", m.model)),
            Err(Error::Server(why)) => Some(why),
            Err(e) => return Err(e),
        };
    }
    Ok((set_model(store, m, wait)?, unchecked))
}

fn no_key() -> Error {
    Error::Input(
        Field::Key,
        "no API key is stored for this provider: give the key".into(),
    )
}

/// Writes the model row with a larger version and no budget. It takes the
/// run lock as a waiter: a run stops before its next message, and the wait
/// ends after `wait`. A stored key stays only if the old row still has it,
/// with the same provider and URL: a key goes to no other server, and a
/// change of the key after the check stops the write.
pub fn set_model(store: &Store, m: &NewModel, wait: Duration) -> Result<i64> {
    if m.local {
        local_host(&m.base_url).or_else(|e| input(Field::BaseUrl, e))?;
    }
    check_id(&m.model)?;
    let _lock = batch::lock_wait(store, wait)?;
    let (sealed, stored) = match &m.api_key {
        None if m.local => (None, false),
        Some(_) if m.local => return input(Field::Key, "a local model uses no key"),
        None => return Err(no_key()),
        Some(Key::New(k)) => (Some(store.seal(k.as_bytes())?), false),
        Some(Key::Stored(k)) => (Some(k.sealed.clone()), true),
    };
    store
        .write(|tx| {
            let old = model_row(tx)?;
            let kept = old.as_ref().and_then(|o| kept_key(o, &m.base_url));
            if stored && kept != sealed.as_deref() {
                return Ok(None);
            }
            let version = old.map_or(0, |o| o.version) + 1;
            tx.execute(
                "INSERT OR REPLACE INTO model_setting(id, provider, base_url, model, version,
                   price_in, price_out, api_key, max_tokens, timeout_s, budget_micro_usd)
                 VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL)",
                params![
                    if m.local { "local" } else { "anthropic" },
                    m.base_url,
                    m.model,
                    version,
                    m.price.map(|(i, _)| i as i64),
                    m.price.map(|(_, o)| o as i64),
                    sealed,
                    m.max_tokens,
                    m.timeout_s
                ],
            )?;
            Ok(Some(version))
        })?
        .ok_or_else(|| {
            Error::Conflict(
                "the API key changed during this command: nothing changed. Run it again".into(),
            )
        })
}

/// The sealed key of `row`, if a hosted model at `base_url` can use it.
fn kept_key<'a>(row: &'a ModelRow, base_url: &str) -> Option<&'a [u8]> {
    (row.provider == "anthropic" && row.base_url == base_url)
        .then_some(row.api_key.as_deref())
        .flatten()
}

/// The stored key for a hosted model at `base_url`.
pub fn stored_key(store: &Store, base_url: &str) -> Result<Option<StoredKey>> {
    match current(store)?.as_ref().and_then(|r| kept_key(r, base_url)) {
        Some(k) => Ok(Some(StoredKey {
            sealed: k.to_vec(),
            text: plain_key(store, k)?,
        })),
        None => Ok(None),
    }
}

fn plain_key(store: &Store, sealed: &[u8]) -> Result<String> {
    String::from_utf8(store.unseal(sealed)?)
        .map_err(|_| Error::Store("the stored key is not text".into()))
}

/// Asks the provider about `key` with the model of the row (with `check`),
/// then writes it with [`set_key`]. Gives why the check gave no answer.
pub fn change_key(
    store: &Store,
    key: &str,
    check: bool,
    wait: Duration,
    clock: &dyn Fn() -> i64,
) -> Result<Option<String>> {
    let row = hosted_row(store)?;
    check_key(key)?;
    let unchecked = match check {
        true => check_hosted(&row.base_url, &row.model, key)?,
        false => None,
    };
    set_key(store, key, &row, wait, clock)?;
    Ok(unchecked)
}

/// Puts `key` in the row that the check used. If the model or the key of the
/// row changed after it, nothing is written. The model, the price, the
/// version and the budget stay. The wait after a model error ends, because
/// the old key can be its cause.
pub fn set_key(
    store: &Store,
    key: &str,
    checked: &ModelRow,
    wait: Duration,
    clock: &dyn Fn() -> i64,
) -> Result<()> {
    let _lock = batch::lock_wait(store, wait)?;
    let sealed = store.seal(key.as_bytes())?;
    let now = clock();
    let changed = store.write(|tx| {
        let n = tx.execute(
            "UPDATE model_setting SET api_key = ?1, retry_failures = 0
             WHERE provider = 'anthropic' AND version = ?2 AND api_key IS ?3",
            params![sealed, checked.version, checked.api_key],
        )?;
        if n == 1 {
            iris_matters::propose::try_now(tx, now)?;
        }
        Ok(n == 1)
    })?;
    if changed {
        Ok(())
    } else {
        Err(Error::Conflict(
            "the model changed during this command: nothing changed. Run it again".into(),
        ))
    }
}

/// The row of the hosted model, or why it takes no key.
pub fn hosted_row(store: &Store) -> Result<ModelRow> {
    match current(store)? {
        Some(r) if r.provider == "local" => {
            Err(Error::Conflict("a local model uses no key".into()))
        }
        Some(r) => Ok(r),
        None => Err(no_model()),
    }
}

fn no_model() -> Error {
    Error::Conflict("No model is set. Use `iris model set`.".into())
}

fn refused_key() -> Error {
    Error::Input(
        Field::Key,
        "Anthropic refused the API key: nothing changed".into(),
    )
}

/// Asks Anthropic if `key` can use `model`. It sends no mail text and has no
/// charge. An error is a definite answer: a wrong key or an unknown model.
/// `Ok(Some(why))`: the check gave no answer, for example with no network.
pub fn check_hosted(base_url: &str, model: &str, key: &str) -> Result<Option<String>> {
    said(
        model,
        hosted_client(base_url, model, key).check_model().err(),
    )
}

/// [`check_hosted`] for a model that `key` must be able to use now: a 403 is
/// an error too.
pub fn check_access(base_url: &str, model: &str, key: &str) -> Result<Option<String>> {
    match hosted_client(base_url, model, key).check_model().err() {
        Some(iris_model::Error::Rejected { status: 403, .. }) => input(
            Field::Model,
            format!("the API key has no access to the model {model:?} (HTTP 403): nothing changed"),
        ),
        e => said(model, e),
    }
}

/// What the error of the model check says, or `None` with no error.
fn said(model: &str, e: Option<iris_model::Error>) -> Result<Option<String>> {
    match e {
        None => Ok(None),
        Some(iris_model::Error::Rejected { status: 401, .. }) => Err(refused_key()),
        Some(iris_model::Error::Rejected { status: 404, .. }) => input(
            Field::Model,
            format!(
                "Anthropic has no model {model:?} for this key: nothing changed. \
                 After a model is set, `iris model list` shows the models"
            ),
        ),
        // Also a 403: a proxy can give it, and the key can be good. The
        // setting is saved with this text.
        Some(e) => Ok(Some(e.to_string())),
    }
}

fn hosted_client(base_url: &str, model: &str, key: &str) -> iris_model::Client {
    iris_model::Client::new(iris_model::Config {
        base_url: base_url.into(),
        timeout: CHECK_TIMEOUT,
        ..iris_model::Config::anthropic(model, iris_model::ApiKey::new(key))
    })
}

/// A model of a server, with the price that Iris knows (hosted only).
pub type Listed = (ModelInfo, Option<Price>);

/// The models of the server of `row`. It sends no mail text and has no
/// charge.
pub fn models_of(store: &Store, row: &ModelRow) -> Result<Vec<Listed>> {
    let mut config = config(store, row)?;
    config.timeout = CHECK_TIMEOUT;
    listed(iris_model::Client::new(config), row.provider != "local")
}

/// The models of the server of the setting.
pub fn models(store: &Store) -> Result<Vec<Listed>> {
    models_of(store, &current(store)?.ok_or_else(no_model)?)
}

/// The models of Anthropic at `base_url` for `key`, or for the stored key.
pub fn hosted_models(store: &Store, base_url: &str, key: Option<&str>) -> Result<Vec<Listed>> {
    let key = match key {
        Some(k) => {
            check_key(k)?;
            k.to_string()
        }
        None => stored_key(store, base_url)?.ok_or_else(no_key)?.text,
    };
    listed(hosted_client(base_url, "", &key), true)
}

/// The models of a local server, before it is saved.
pub fn local_models(base_url: &str) -> Result<Vec<Listed>> {
    let url = local::pin_local_url(base_url).or_else(|e| input(Field::BaseUrl, e))?;
    let mut config = iris_model::Config::local(&url, "");
    config.timeout = CHECK_TIMEOUT;
    listed(iris_model::Client::new(config), false)
}

fn listed(client: iris_model::Client, hosted: bool) -> Result<Vec<Listed>> {
    match client.models() {
        Ok(l) => Ok(l
            .into_iter()
            .map(|m| {
                let p = hosted.then(|| known_price(&m.id)).flatten();
                (m, p)
            })
            .collect()),
        Err(iris_model::Error::Rejected { status: 401, .. }) if hosted => Err(refused_key()),
        Err(iris_model::Error::Rejected { status: 403, .. }) if hosted => input(
            Field::Key,
            "Anthropic does not give the models for this API key (HTTP 403)",
        ),
        Err(e) => Err(Error::Server(e.to_string())),
    }
}

/// Makes the `iris-model` client of the row. A local model must be on this
/// machine, also after the name lookup.
pub fn connect(
    store: &Store,
    row: &ModelRow,
) -> std::result::Result<Box<dyn iris_understand::Model>, String> {
    Ok(Box::new(iris_understand::Named {
        client: iris_model::Client::new(config(store, row)?),
        name: row.model.clone(),
    }))
}

fn config(store: &Store, row: &ModelRow) -> Result<iris_model::Config> {
    let local = row.provider == "local";
    let base_url = if local {
        local::pin_local_url(&row.base_url).or_else(|e| input(Field::BaseUrl, e))?
    } else {
        row.base_url.clone()
    };
    let api_key = match &row.api_key {
        Some(sealed) => Some(iris_model::ApiKey::new(plain_key(store, sealed)?)),
        None => None,
    };
    Ok(iris_model::Config {
        provider: if local {
            iris_model::Provider::OpenAiCompatible
        } else {
            iris_model::Provider::Anthropic
        },
        base_url,
        model: row.model.clone(),
        api_key,
        max_tokens: row.max_tokens,
        timeout: Duration::from_secs(row.timeout_s.max(1) as u64),
        price: row.price,
    })
}

/// 16 random bytes as hex, from the random device of the system.
fn random_code() -> Result<String> {
    let mut b = [0u8; 16];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut b))
        .map_err(|e| Error::Store(format!("no random bytes: {e}")))?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// The estimate of the pending mail, and the code of its receipt. The code
/// approves a budget for this model version for 24 hours. `None` with no
/// model or no price: no budget is necessary. No model call.
pub fn estimate(store: &Store, now_ms: i64) -> Result<(Estimate, Option<String>)> {
    let e = batch::estimate(store, now_ms)?;
    let (Some(cost), Some(version)) = (e.cost_micro_usd, e.model_version) else {
        return Ok((e, None));
    };
    let code = random_code()?;
    store.write(|tx| {
        tx.execute(
            "DELETE FROM understand_estimate WHERE created_at < ?1",
            [now_ms - RECEIPT_MS],
        )?;
        tx.execute(
            "INSERT INTO understand_estimate(code, model_version, messages, input_tokens,
               output_tokens, cost_micro_usd, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                code,
                version,
                e.messages as i64,
                e.input_tokens as i64,
                e.output_tokens as i64,
                cost as i64,
                now_ms
            ],
        )?;
        Ok(())
    })?;
    Ok((e, Some(code)))
}

/// A receipt of [`estimate`].
#[derive(Debug)]
pub struct Receipt {
    pub messages: i64,
    pub cost_micro_usd: i64,
    pub budget_left: Option<i64>,
}

/// The receipt of `code`, if it approves now: it exists, its model version
/// is the version of the row, and it is not older than 24 hours.
fn receipt(c: &rusqlite::Connection, code: &str, now_ms: i64) -> rusqlite::Result<Option<Receipt>> {
    c.query_row(
        "SELECT e.messages, coalesce(e.cost_micro_usd, 0), m.budget_micro_usd
         FROM understand_estimate e JOIN model_setting m ON m.version = e.model_version
         WHERE e.code = ?1 AND e.created_at >= ?2",
        params![code, now_ms - RECEIPT_MS],
        |r| {
            Ok(Receipt {
                messages: r.get(0)?,
                cost_micro_usd: r.get(1)?,
                budget_left: r.get(2)?,
            })
        },
    )
    .optional()
}

/// Reads the receipt of `code` for the confirmation, or refuses.
pub fn check_receipt(store: &Store, code: &str, now_ms: i64) -> Result<Receipt> {
    store
        .read(|c| Ok(receipt(c, code, now_ms)?))?
        .ok_or_else(refused_code)
}

fn refused_code() -> Error {
    Error::Conflict(
        "no estimate approves this code: it is unknown, used, older than 24 hours, or for another \
         model version. Run `iris understand --estimate` again"
            .into(),
    )
}

/// Sets the budget to `budget` (it replaces what is left) and deletes the
/// receipt, in one write, under the run lock. The checks of the receipt run
/// in the write, with the time after the wait for the lock.
pub fn approve(
    store: &Store,
    code: &str,
    budget: u64,
    wait: Duration,
    clock: &dyn Fn() -> i64,
) -> Result<()> {
    let _lock = batch::lock_wait(store, wait)?;
    let now = clock();
    let ok = store.write(|tx| {
        if receipt(tx, code, now)?.is_none() {
            return Ok(false);
        }
        tx.execute(
            "UPDATE model_setting SET budget_micro_usd = ?1 WHERE id = 1",
            [budget as i64],
        )?;
        tx.execute("DELETE FROM understand_estimate WHERE code = ?1", [code])?;
        // The approval is the new input of each call that the budget
        // refused.
        batch::clear_waiting(tx)?;
        Ok(true)
    })?;
    if ok {
        Ok(())
    } else {
        Err(refused_code())
    }
}
