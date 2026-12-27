//! The model setting for the web client (card R6-30): show it, save a model
//! or a key, list the models of a server, and approve a budget. The rules
//! are in `iris-setting`, which `iris model` uses too. No answer holds a key.

use std::sync::Arc;

use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use iris_model::{Price, ANTHROPIC_URL};
use iris_setting::{self as setting, usd, Error as E, Field, Key, NewModel};
use iris_store::Store;
use iris_understand::batch;
use serde_json::{json, Map, Value};

use crate::{body, error, now_ms, read::rfc3339};

type Answer = Result<Response, Refusal>;
type Input = std::result::Result<Json<Value>, JsonRejection>;

pub(crate) enum Refusal {
    /// The body of the request is wrong: the field, if one field is the
    /// cause, and why.
    Body(Option<String>, String),
    Setting(E),
    Api(crate::Error),
}

impl From<crate::Error> for Refusal {
    fn from(e: crate::Error) -> Refusal {
        Refusal::Api(e)
    }
}

impl From<E> for Refusal {
    fn from(e: E) -> Refusal {
        Refusal::Setting(e)
    }
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        let bad = |field: Option<&str>, text: &str| {
            let v = json!({ "error": text, "field": field });
            (StatusCode::BAD_REQUEST, Json(v)).into_response()
        };
        let e = match self {
            Refusal::Body(field, why) => return bad(field.as_deref(), &why),
            Refusal::Api(e) => return e.into_response(),
            Refusal::Setting(e) => e,
        };
        let text = e.to_string();
        let code = match e {
            E::Input(field, _) => return bad(Some(field.name()), &text),
            E::Busy | E::Conflict(_) => StatusCode::CONFLICT,
            E::Server(_) => StatusCode::BAD_GATEWAY,
            E::Store(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        error(code, &text)
    }
}

/// The fields of a request body. Each refusal names the field, so the client
/// can show it at the right place. Serde gives only a text.
struct Fields(Map<String, Value>);

impl Fields {
    /// Refuses a body that is not a JSON object with only `known` fields.
    fn read(b: Input, known: &[&str]) -> Result<Fields, Refusal> {
        let map = match body(b) {
            Ok(Value::Object(map)) => map,
            Ok(_) => return Err(Refusal::Body(None, "the body is not a JSON object".into())),
            Err(e) => return Err(Refusal::Body(None, e.to_string())),
        };
        match map.keys().find(|k| !known.contains(&k.as_str())) {
            Some(k) => Err(refuse(k, "is not a field of this request")),
            None => Ok(Fields(map)),
        }
    }

    /// The text of a field, or none if it is absent or null.
    fn text(&mut self, name: &str) -> Result<Option<String>, Refusal> {
        match self.0.remove(name) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(t)) => Ok(Some(t)),
            Some(_) => Err(refuse(name, "is not a text")),
        }
    }

    /// True or false. False when the body does not have it.
    fn flag(&mut self, name: &str) -> Result<bool, Refusal> {
        match self.0.remove(name) {
            None => Ok(false),
            Some(Value::Bool(b)) => Ok(b),
            Some(_) => Err(refuse(name, "is not true or false")),
        }
    }

    fn need(&mut self, name: &str) -> Result<String, Refusal> {
        self.text(name)?.ok_or_else(|| refuse(name, "is missing"))
    }

    fn provider(&mut self) -> Result<Provider, Refusal> {
        match self.need("provider")?.as_str() {
            "anthropic" => Ok(Provider::Anthropic),
            "local" => Ok(Provider::Local),
            _ => Err(refuse("provider", "is not `anthropic` or `local`")),
        }
    }
}

/// The two prices have one name in each refusal, `price`, as in
/// `iris-setting`.
fn refuse(name: &str, why: &str) -> Refusal {
    let field = match name {
        "price_in" | "price_out" => Field::Price.name(),
        name => name,
    };
    Refusal::Body(Some(field.into()), format!("`{name}` {why}"))
}

/// The setting, with no key: `{"model": null, "jobs"}` or
/// `{"model": {...}, "jobs"}`. `jobs` is the setting of the agent `iris`.
fn view(store: &Store) -> Result<Value, E> {
    let j = iris_job::cost::setting(store).map_err(|e| E::Store(e.to_string()))?;
    let jobs = json!({ "model": j.model, "limit_usd": usd(j.limit_micro_usd) });
    let Some(r) = setting::current(store)? else {
        return Ok(json!({ "model": null, "jobs": jobs }));
    };
    let now = now_ms();
    let retry_at = store
        .read(|c| Ok(batch::retry_after(c)?))?
        .filter(|&t| t > now)
        .map(rfc3339);
    let (price_in, price_out) = price_text(r.price);
    Ok(json!({ "model": {
        "provider": r.provider,
        "base_url": r.base_url,
        "model": r.model,
        "version": r.version,
        "has_key": r.api_key.is_some(),
        "price_in": price_in,
        "price_out": price_out,
        "budget_left": r.budget_micro_usd.map(usd),
        "retry_at": retry_at,
    }, "jobs": jobs }))
}

fn price_text(p: Option<Price>) -> (Option<String>, Option<String>) {
    let text = |micro: u64| usd(micro as i64);
    (
        p.map(|p| text(p.input_micro_usd_per_mtok)),
        p.map(|p| text(p.output_micro_usd_per_mtok)),
    )
}

/// The setting after a save, and `unchecked`: why the provider did not
/// confirm the key and the model, or null.
fn saved(store: &Store, unchecked: Option<String>) -> Answer {
    let mut v = view(store)?;
    v["unchecked"] = unchecked.into();
    Ok(Json(v).into_response())
}

pub(crate) async fn get(State(s): State<Arc<Store>>) -> Answer {
    Ok(Json(view(&s)?).into_response())
}

/// The server of a request. `local` needs `base_url`; `anthropic` takes none.
#[derive(Clone, Copy, PartialEq)]
enum Provider {
    Anthropic,
    Local,
}

/// The base URL of the request, and its key without the spaces around it.
fn server(
    provider: Provider,
    base_url: Option<String>,
    key: Option<String>,
) -> Result<(String, Option<String>), E> {
    let refuse = |f, why: &str| Err(E::Input(f, why.into()));
    match (provider, base_url) {
        (Provider::Anthropic, Some(_)) => refuse(Field::BaseUrl, "Anthropic takes no `base_url`"),
        (Provider::Anthropic, None) => {
            Ok((ANTHROPIC_URL.into(), key.map(|k| k.trim().to_string())))
        }
        (Provider::Local, _) if key.is_some() => refuse(Field::Key, "a local model uses no key"),
        (Provider::Local, None) => refuse(Field::BaseUrl, "a local model needs `base_url`"),
        (Provider::Local, Some(url)) => Ok((url, None)),
    }
}

/// Saves the model. The wait for a run and the check of the provider run on
/// the blocking thread of the request.
pub(crate) async fn save(State(s): State<Arc<Store>>, b: Input) -> Answer {
    let known = [
        "provider",
        "model",
        "base_url",
        "key",
        "price_in",
        "price_out",
    ];
    let mut b = Fields::read(b, &known)?;
    let (provider, model) = (b.provider()?, b.need("model")?);
    let local = provider == Provider::Local;
    let (base_url, key) = (b.text("base_url")?, b.text("key")?);
    // USD for one million tokens, as text. Both or none.
    let prices = (b.text("price_in")?, b.text("price_out")?);
    // Each field has its form now. The rules come after it.
    let (base_url, api_key) = server(provider, base_url, key)?;
    let given = match (&prices.0, &prices.1) {
        (Some(i), Some(o)) if !local => Some((i.as_str(), o.as_str())),
        (None, None) => None,
        _ => {
            let why = "give `price_in` and `price_out` together, and only for Anthropic";
            return Err(E::Input(Field::Price, why.into()).into());
        }
    };
    let price = match local {
        true => None,
        false => Some(setting::price(&model, given)?),
    };
    // With no key in the request, the stored key of the same server stays.
    let api_key = match api_key {
        Some(k) => Some(Key::New(k)),
        None if local => None,
        None => setting::stored_key(&s, &base_url)?.map(Key::Stored),
    };
    let m = NewModel {
        local,
        base_url,
        model,
        price,
        api_key,
        max_tokens: setting::DEFAULT_MAX_TOKENS,
        timeout_s: setting::DEFAULT_TIMEOUT_S,
    };
    let (_, unchecked) = setting::save(&s, &m, true, batch::WAIT)?;
    saved(&s, unchecked)
}

/// Changes only the key. The model and the budget stay.
pub(crate) async fn key(State(s): State<Arc<Store>>, b: Input) -> Answer {
    let key = Fields::read(b, &["key"])?.need("key")?;
    let unchecked = setting::change_key(&s, key.trim(), true, batch::WAIT, &now_ms)?;
    saved(&s, unchecked)
}

/// Changes the model or the limit of the agent `iris` of a job, or both.
pub(crate) async fn jobs(State(s): State<Arc<Store>>, b: Input) -> Answer {
    let mut b = Fields::read(b, &["model", "limit_usd"])?;
    let (model, limit) = (b.text("model")?, b.text("limit_usd")?);
    if model.is_none() && limit.is_none() {
        return Err(Refusal::Body(None, "give `model` or `limit_usd`".into()));
    }
    let unchecked = setting::jobs::change(&s, model.as_deref(), limit.as_deref())?;
    saved(&s, unchecked)
}

/// Sets the limit of one job. The answer is the job page.
pub(crate) async fn job_limit(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: Input,
) -> Answer {
    let mut b = Fields::read(b, &["limit_usd", "unstarted"])?;
    let (limit, unstarted) = (b.need("limit_usd")?, b.flag("unstarted")?);
    let Some(row) = crate::job_row(&s, &id)? else {
        return Ok(crate::not_found());
    };
    setting::jobs::set_limit(&s, row, &limit, unstarted)?;
    Ok(crate::get_job(State(s), Path(id)).await?)
}

/// The models of a server, before a save. It is a `POST` because the body
/// can hold a key. It saves nothing.
pub(crate) async fn list(State(s): State<Arc<Store>>, b: Input) -> Answer {
    let mut b = Fields::read(b, &["provider", "base_url", "key"])?;
    let provider = b.provider()?;
    let (url, key) = server(provider, b.text("base_url")?, b.text("key")?)?;
    let models = match provider {
        Provider::Anthropic => setting::hosted_models(&s, &url, key.as_deref())?,
        Provider::Local => setting::local_models(&url)?,
    };
    let models: Vec<Value> = models
        .into_iter()
        .map(|(m, p)| {
            let (price_in, price_out) = price_text(p);
            json!({ "id": m.id, "name": m.name, "price_in": price_in, "price_out": price_out })
        })
        .collect();
    let v = json!({ "models": models, "prices_from": iris_model::PRICES_DATE });
    Ok(Json(v).into_response())
}

/// The estimate of the mail that waits, and the code that approves a budget.
pub(crate) async fn estimate(State(s): State<Arc<Store>>, b: Input) -> Answer {
    Fields::read(b, &[])?;
    let (e, code) = setting::estimate(&s, now_ms())?;
    Ok(Json(json!({
        "messages": e.messages,
        "recent": e.recent,
        "input_tokens": e.input_tokens,
        "output_tokens": e.output_tokens,
        "cost": e.cost_micro_usd.map(|c| usd(c as i64)),
        "code": code,
    }))
    .into_response())
}

/// Approves a budget: USD as text. It replaces the budget that is left.
pub(crate) async fn budget(State(s): State<Arc<Store>>, b: Input) -> Answer {
    let mut b = Fields::read(b, &["code", "budget"])?;
    let (code, budget) = (b.need("code")?, b.need("budget")?);
    let budget = setting::parse_usd(&budget, setting::MAX_BUDGET_USD)
        .map_err(|e| E::Input(Field::Budget, e))?;
    setting::approve(&s, &code, budget, batch::WAIT, &now_ms)?;
    Ok(Json(view(&s)?).into_response())
}
