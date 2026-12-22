//! The model setting for the web client (card R6-30): show it, save a model
//! or a key, list the models of a server, and approve a budget. The rules
//! are in `iris-setting`, which `iris model` uses too. No answer holds a key.

use std::sync::Arc;

use axum::extract::rejection::JsonRejection;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use iris_model::{Price, ANTHROPIC_URL};
use iris_setting::{self as setting, usd, Error as E, Field, Key, NewModel};
use iris_store::Store;
use iris_understand::batch;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{body, error, now_ms, read::rfc3339, NoBody};

type Answer = Result<Response, Refusal>;
type Input<T> = std::result::Result<Json<T>, JsonRejection>;

pub(crate) enum Refusal {
    Api(crate::Error),
    Setting(E),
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
        let e = match self {
            Refusal::Api(e) => return e.into_response(),
            Refusal::Setting(e) => e,
        };
        let text = e.to_string();
        let code = match e {
            E::Input(field, _) => {
                let v = json!({ "error": text, "field": field.name() });
                return (StatusCode::BAD_REQUEST, Json(v)).into_response();
            }
            E::Busy | E::Conflict(_) => StatusCode::CONFLICT,
            E::Server(_) => StatusCode::BAD_GATEWAY,
            E::Store(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        error(code, &text)
    }
}

/// The setting, with no key: `{"model": null}` or `{"model": {...}}`.
fn view(store: &Store) -> Result<Value, E> {
    let Some(r) = setting::current(store)? else {
        return Ok(json!({ "model": null }));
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
    }}))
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
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SaveBody {
    provider: Provider,
    model: String,
    base_url: Option<String>,
    key: Option<String>,
    /// USD for one million tokens, as text. Both or none.
    price_in: Option<String>,
    price_out: Option<String>,
}

/// Saves the model. The wait for a run and the check of the provider run on
/// the blocking thread of the request.
pub(crate) async fn save(State(s): State<Arc<Store>>, b: Input<SaveBody>) -> Answer {
    let b = body(b)?;
    let local = b.provider == Provider::Local;
    let (base_url, api_key) = server(b.provider, b.base_url, b.key)?;
    let given = match (&b.price_in, &b.price_out) {
        (Some(i), Some(o)) if !local => Some((i.as_str(), o.as_str())),
        (None, None) => None,
        _ => {
            let why = "give `price_in` and `price_out` together, and only for Anthropic";
            return Err(E::Input(Field::Price, why.into()).into());
        }
    };
    let price = match local {
        true => None,
        false => Some(setting::price(&b.model, given)?),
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
        model: b.model,
        price,
        api_key,
        max_tokens: setting::DEFAULT_MAX_TOKENS,
        timeout_s: setting::DEFAULT_TIMEOUT_S,
    };
    let (_, unchecked) = setting::save(&s, &m, true, batch::WAIT)?;
    saved(&s, unchecked)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct KeyBody {
    key: String,
}

/// Changes only the key. The model and the budget stay.
pub(crate) async fn key(State(s): State<Arc<Store>>, b: Input<KeyBody>) -> Answer {
    let b = body(b)?;
    let unchecked = setting::change_key(&s, b.key.trim(), true, batch::WAIT, &now_ms)?;
    saved(&s, unchecked)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ListBody {
    provider: Provider,
    base_url: Option<String>,
    key: Option<String>,
}

/// The models of a server, before a save. It is a `POST` because the body
/// can hold a key. It saves nothing.
pub(crate) async fn list(State(s): State<Arc<Store>>, b: Input<ListBody>) -> Answer {
    let b = body(b)?;
    let (url, key) = server(b.provider, b.base_url, b.key)?;
    let models = match b.provider {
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
pub(crate) async fn estimate(State(s): State<Arc<Store>>, _: NoBody) -> Answer {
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BudgetBody {
    code: String,
    /// USD as text. It replaces the budget that is left.
    budget: String,
}

pub(crate) async fn budget(State(s): State<Arc<Store>>, b: Input<BudgetBody>) -> Answer {
    let b = body(b)?;
    let budget = setting::parse_usd(&b.budget, setting::MAX_BUDGET_USD)
        .map_err(|e| E::Input(Field::Budget, e))?;
    setting::approve(&s, &b.code, budget, batch::WAIT, &now_ms)?;
    Ok(Json(view(&s)?).into_response())
}
