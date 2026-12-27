//! The local API of Iris (tracker item R1-17): JSON from the store
//! for the web client and the read verbs. `crates/iris-api/README.md` gives
//! the endpoints.
//!
//! The guard of [`Auth`] refuses each request whose `Host` is not the bound
//! address, or that has no bearer token of the sign-in.

use std::fmt;
use std::sync::Arc;

use axum::{
    body::{Body, Bytes},
    extract::{
        rejection::{JsonRejection, QueryRejection},
        DefaultBodyLimit, Path, Query, State,
    },
    http::{header, StatusCode},
    middleware,
    response::{IntoResponse, Response},
    routing::{any, get, post},
    Json, Router,
};
use iris_store::Store;
use serde::Deserialize;

mod ask;
mod auth;
mod decisions;
mod drafts;
mod export;
mod files;
pub mod gate;
mod jobs;
mod later;
mod ledger;
mod lists;
mod matters;
pub mod measures;
mod model;
mod notice;
mod outbox;
pub mod policy;
mod read;
mod review;
mod trash;
mod verbs;
mod watch;
mod write;
pub use ask::{answer, AskAnswer, AskSource, Connect};
pub use auth::{Auth, CODE_LIFE, SIGN_IN};
pub use decisions::{decisions, Decided, DecisionPage, WayBack};
pub use drafts::write_drafts;
pub use export::{export, Exported};
pub use files::{mail_file, mail_files, MailFile, MailFiles};
pub use jobs::*;
pub use later::{
    later, remove_later, rest, set_later, set_later_if, settle_later, take_back, Later, LaterPage,
    SetAside, Thing, LATER_IN_BRIEF,
};
pub use ledger::{
    dismiss_unconfirmed, entry_messages, ledger, ledger_entry, undo_entry, unknown_messages,
    LedgerEntry, LedgerPage, Unconfirmed,
};
pub use lists::write_list;
pub use matters::{
    confirm_matter, create_matter, decline_matter, delete_matter, edit_matter, matter, matters,
    reopen_matter,
};
pub use notice::*;
pub use outbox::{cancel_send, ended, outbox, Cancelled, Ended, MAX_SENDS};
pub use read::*;
pub use review::*;
pub use verbs::*;
pub use watch::*;

#[derive(Debug)]
pub enum Error {
    Store(iris_store::Error),
    /// The input is not valid: a search text, an ID or a filter.
    Query(String),
    /// The request cannot apply to the state of now, for example a policy
    /// that changed after the person saw it.
    Conflict(String),
    /// The engine cannot do the request now, for example with no model or
    /// no budget.
    Unavailable(String),
    /// The model failed or gave an answer that is not valid.
    Model(String),
}

pub type Result<T> = std::result::Result<T, Error>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Error::Store(e) => write!(f, "{e}"),
            Error::Query(why)
            | Error::Conflict(why)
            | Error::Unavailable(why)
            | Error::Model(why) => write!(f, "{why}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<iris_store::Error> for Error {
    fn from(e: iris_store::Error) -> Error {
        match e {
            iris_store::Error::Query(why) => Error::Query(why),
            e @ iris_store::Error::Watch(_) => Error::Query(e.to_string()),
            e => Error::Store(e),
        }
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let code = match self {
            Error::Query(_) => StatusCode::BAD_REQUEST,
            Error::Conflict(_) => StatusCode::CONFLICT,
            Error::Unavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
            Error::Model(_) => StatusCode::BAD_GATEWAY,
            Error::Store(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        error(code, &self.to_string())
    }
}

pub(crate) fn error(code: StatusCode, text: &str) -> Response {
    (code, Json(serde_json::json!({ "error": text }))).into_response()
}

fn not_found() -> Response {
    error(StatusCode::NOT_FOUND, "not found")
}

/// The routes of the API, under `/api`, with no model: `POST /api/ask`
/// answers 503. See [`router_with_model`].
pub fn router(store: Arc<Store>, auth: Arc<Auth>) -> Router {
    routes(store, auth, None, None, Router::new())
}

/// The routes of the API, under `/api`. Merge them before the fallback of
/// `iris_web::router()`. Each request needs the bearer token of the sign-in
/// of `auth` (see [`Auth`]). `connect` makes the model client of
/// `POST /api/ask`.
pub fn router_with_model(store: Arc<Store>, auth: Arc<Auth>, connect: Connect) -> Router {
    routes(store, auth, Some(connect), None, Router::new())
}

/// Starts a session of the agent `iris` on a job, and gives the session. The
/// second value is the new limit of the job in millionths of a USD, if there is
/// one. A start that fails does not change the limit. The third value is true
/// if the start must fail for a job that an agent had already.
pub type RunJob =
    Arc<dyn Fn(i64, Option<i64>, bool) -> std::result::Result<i64, String> + Send + Sync>;

/// [`router_with_model`] of the engine: `run` starts the sessions of
/// `POST /api/jobs/{id}/run`. With the other routers, it answers 503. `more`
/// has the calls under `/api` that the engine answers itself, with the same
/// guards as each other call.
pub fn router_with_engine(
    store: Arc<Store>,
    auth: Arc<Auth>,
    connect: Connect,
    run: RunJob,
    more: Router,
) -> Router {
    routes(store, auth, Some(connect), Some(run), more)
}

/// Routes that a request can reach with no bearer token: the redirect of a
/// provider. Only the `Host` is checked, so each handler needs a proof of
/// its own. The handlers run in the slots of the API.
pub fn with_no_token(auth: Arc<Auth>, routes: Router) -> Router {
    routes
        .layer(middleware::from_fn(off_runtime))
        .layer(middleware::from_fn_with_state(auth, auth::host_guard))
}

fn routes(
    store: Arc<Store>,
    auth: Arc<Auth>,
    connect: Option<Connect>,
    run: Option<RunJob>,
    more: Router,
) -> Router {
    let engine = Router::new()
        .route("/api/jobs/{id}/run", post(post_job_run))
        .with_state((store.clone(), run));
    let ask = Router::new()
        .route("/api/ask", post(post_ask))
        .route("/api/threads/{id}/draft", post(post_draft))
        .with_state((store.clone(), connect));
    Router::new()
        .route("/api/status", get(get_status))
        .route("/api/brief", get(get_brief))
        .route("/api/brief/{section}", get(get_brief_section))
        .route("/api/brief/{section}/skip", post(post_skip))
        .route("/api/handled", get(get_handled))
        .route("/api/ledger", get(get_ledger))
        .route("/api/ledger/{id}", get(get_ledger_entry))
        .route("/api/ledger/{id}/undo", post(post_undo))
        .route("/api/ledger/{id}/unknown", get(get_unknown))
        .route("/api/ledger/{id}/messages", get(get_entry_messages))
        .route(
            "/api/ledger/unconfirmed/dismiss",
            post(post_dismiss_unconfirmed),
        )
        .route("/api/decisions", get(get_decisions))
        .route("/api/later", get(get_later).post(post_later))
        .route("/api/later/remove", post(post_later_remove))
        .route("/api/gate", get(get_gate))
        .route("/api/gate/declined", get(get_declined))
        .route("/api/senders/{id}", get(get_sender))
        .route("/api/senders/{id}/{answer}", post(post_answer))
        .route("/api/records", get(get_records))
        .route("/api/items", get(get_items))
        .route("/api/lists/{name}", get(get_list))
        .route("/api/items/{id}", get(get_item))
        .route("/api/items/{id}/job", get(get_start))
        .route("/api/items/{id}/summary", get(get_summary))
        .route("/api/items/{id}/joinable", get(get_joinable))
        .route(
            "/api/items/{id}/undo",
            get(get_item_undo).post(post_item_undo),
        )
        .route("/api/items/{id}/done", post(post_done))
        .route("/api/items/{id}/{verb}", post(post_verb))
        .route("/api/search", get(get_search))
        .route("/api/people", get(get_people))
        .route("/api/held", get(get_held))
        .route("/api/changesets", get(get_changesets))
        .route("/api/changesets/{id}", get(get_changeset))
        .route("/api/changesets/{id}/drafts", get(get_drafts))
        .route("/api/changesets/{id}/revisions", get(get_revisions))
        .route("/api/changesets/{id}/would", get(get_would))
        .route("/api/changesets/{id}/decide", post(post_decide))
        .route("/api/changesets/{id}/withdraw", post(post_withdraw))
        .route("/api/changesets/{id}/reopen", post(post_change_reopen))
        .route("/api/changesets/{id}/unskip", post(post_unskip))
        .route(
            "/api/changesets/{id}/comments",
            get(get_comments).post(post_comment),
        )
        .route("/api/messages", get(get_messages))
        .route("/api/messages/{id}", get(get_message))
        .route("/api/messages/{id}/raw", get(get_raw))
        .route("/api/messages/{id}/files", get(get_files))
        .route("/api/messages/{id}/files/{index}", get(get_file))
        .route("/api/messages/{id}/release", post(post_release))
        .route("/api/messages/{id}/unrelease", post(post_unrelease))
        .route("/api/measures", get(get_measures))
        .route("/api/policy", get(get_policy))
        .route("/api/policy/confirm", post(post_confirm))
        .route("/api/policy/discard", post(post_discard))
        .route("/api/policy/mode", post(post_mode))
        .route("/api/policy/add", post(post_add))
        .route("/api/policy/edit", post(post_edit))
        .route("/api/policy/remove", post(post_remove))
        .route("/api/policy/grant", post(post_grant))
        .route("/api/jobs", get(get_jobs).post(post_job))
        .route("/api/jobs/{id}", get(get_job))
        .route("/api/jobs/{id}/answer", post(post_job_answer))
        .route("/api/jobs/{id}/finish", post(post_job_finish))
        .route("/api/jobs/{id}/wake", post(post_job_wake))
        .route("/api/jobs/{id}/limit", post(model::job_limit))
        .route("/api/jobs/{id}/edit", post(post_job_edit))
        .route("/api/jobs/{id}/scope", post(post_scope_add))
        .route("/api/jobs/{id}/scope/remove", post(post_scope_remove))
        .route("/api/jobs/{id}/scope/{thread}", get(get_scope_preview))
        .route("/api/policy/accept", post(post_accept))
        .route("/api/policy/dismiss", post(post_dismiss))
        .route("/api/policy/reopen", post(post_rule_reopen))
        .route("/api/notices", get(get_notices))
        .route("/api/notices/{id}", get(get_notice))
        .route("/api/notices/{id}/done", post(post_notice_done))
        .route("/api/notices/{id}/reopen", post(post_notice_reopen))
        .route("/api/watches", get(get_watches).post(post_watch))
        .route("/api/watches/{id}/remove", post(post_watch_remove))
        .route("/api/watches/{id}/restore", post(post_watch_restore))
        .route("/api/accounts/{id}/remove", post(post_account_remove))
        .route("/api/stop", get(get_stop).post(post_stop))
        .route("/api/resume", post(post_resume))
        .route("/api/model", get(model::get).post(model::save))
        .route("/api/model/key", post(model::key))
        .route("/api/model/jobs", post(model::jobs))
        .route("/api/model/list", post(model::list))
        .route("/api/model/estimate", post(model::estimate))
        .route("/api/model/budget", post(model::budget))
        .route("/api/model/try", post(post_model_try))
        .route("/api/zone", post(post_zone))
        .route("/api/outbox", get(get_outbox))
        .route("/api/outbox/ended", get(get_outbox_ended))
        .route("/api/outbox/{draft}/cancel", post(post_outbox_cancel))
        .route("/api/write", post(post_write))
        .route(
            "/api/attachments",
            post(post_attachment).layer(DefaultBodyLimit::max(ATTACHMENT_LIMIT)),
        )
        .route("/api/write/{id}", get(get_write))
        .route("/api/drafts/{id}", get(get_draft_content))
        .route("/api/drafts/{id}/delete", post(post_draft_delete))
        .route("/api/drafts/{id}/restore", post(post_draft_restore))
        .route("/api/threads/{id}/reply", get(get_reply))
        .route("/api/threads/{id}/draft", get(get_draft))
        .route("/api/matters", get(get_matters).post(post_matter_create))
        .route("/api/matters/{id}", get(get_matter))
        .route("/api/matters/{id}/confirm", post(post_matter_confirm))
        .route("/api/matters/{id}/decline", post(post_matter_decline))
        .route("/api/matters/{id}/reopen", post(post_matter_reopen))
        .route("/api/matters/{id}/edit", post(post_matter_edit))
        .route("/api/matters/{id}/delete", post(post_matter_delete))
        // No fallback: `iris_web::router()` has the fallback of the server.
        .route("/api", any(|| async { not_found() }))
        .route("/api/{*rest}", any(|| async { not_found() }))
        .with_state(store.clone())
        .merge(ask)
        .merge(engine)
        .merge(more)
        // The code exchange has no handler: the guard answers it.
        .route(SIGN_IN, any(|| async { not_found() }))
        // Inside the guard: only a request with the sign-in counts.
        .layer(middleware::from_fn_with_state(
            measures::Counter::new(store),
            measures::count,
        ))
        // Outside each layer that uses the store, so no store call runs on
        // the runtime thread.
        .layer(middleware::from_fn(off_runtime))
        .layer(middleware::from_fn_with_state(auth, auth::guard))
}

/// The most API requests that run at the same time. The others wait on the
/// runtime thread, with no blocking thread.
pub const MAX_REQUESTS: usize = 64;

/// The blocking threads that the API can hold: one for each request in
/// progress, and one for the writer of each streamed answer ([`stream`]).
/// The runtime of the API needs at least this many blocking threads, or a
/// streamed answer can wait for a thread that never comes (#814).
pub const BLOCKING_THREADS: usize = 2 * MAX_REQUESTS;

/// The slots of [`MAX_REQUESTS`]: one for `POST /api/stop` alone, so that
/// the Stop control of the web client answers when the other requests hold
/// each other slot (`docs/specs/2026-11-17-stop.md`), and the rest for all
/// other requests. One static for each process.
static SLOTS: std::sync::OnceLock<[Arc<tokio::sync::Semaphore>; 2]> = std::sync::OnceLock::new();

/// Runs the rest of the request (the measure count and the handler) on a
/// blocking thread. `iris serve` has one runtime thread, which also answers
/// the command socket: a handler that waits for a store connection there
/// stops each other request (#700). The runtime thread keeps the drivers of
/// I/O and time, so the handler can still await them. The request holds one
/// of the [`MAX_REQUESTS`] slots until its handler ends and its body ends,
/// so the requests and their stream writers never hold more than
/// [`BLOCKING_THREADS`]. A client that goes away does not free the slot
/// while the handler still runs.
async fn off_runtime(req: axum::extract::Request, next: middleware::Next) -> Response {
    let [stop, other] = SLOTS.get_or_init(|| {
        [
            Arc::new(tokio::sync::Semaphore::new(1)),
            Arc::new(tokio::sync::Semaphore::new(MAX_REQUESTS - 1)),
        ]
    });
    let slots = if req.method() == axum::http::Method::POST && req.uri().path() == "/api/stop" {
        stop
    } else {
        other
    };
    let Ok(slot) = slots.clone().acquire_owned().await else {
        return error(StatusCode::INTERNAL_SERVER_ERROR, "the request failed");
    };
    let rt = tokio::runtime::Handle::current();
    // The slot goes into the blocking task: it stays held until the handler
    // ends, also when the client goes away and this future drops.
    let task = tokio::task::spawn_blocking(move || {
        let res = rt.block_on(next.run(req));
        res.map(|body| Body::new(Held { body, _slot: slot }))
    });
    task.await
        .unwrap_or_else(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "the request failed"))
}

/// A body that holds the slot of its request until the body ends or drops.
struct Held {
    body: Body,
    _slot: tokio::sync::OwnedSemaphorePermit,
}

impl http_body::Body for Held {
    type Data = axum::body::Bytes;
    type Error = axum::Error;

    fn poll_frame(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<std::result::Result<http_body::Frame<Self::Data>, Self::Error>>>
    {
        std::pin::Pin::new(&mut self.body).poll_frame(cx)
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }

    fn size_hint(&self) -> http_body::SizeHint {
        self.body.size_hint()
    }
}

async fn get_status(State(s): State<Arc<Store>>) -> Result<Response> {
    Ok(Json(status(&s)?).into_response())
}

async fn get_records(State(s): State<Arc<Store>>) -> Result<Response> {
    Ok(Json(records(&s)?).into_response())
}

async fn get_brief(State(s): State<Arc<Store>>) -> Result<Response> {
    let now = now_ms();
    let b = brief(&s, now)?;
    // The first brief with content ends the measure "time to the first brief".
    measures::mark_brief(&s, &b, now)?;
    Ok(Json(b).into_response())
}

async fn get_handled(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    let page = handled(&s, q.limit.unwrap_or(50), q.after.as_deref())?;
    Ok(Json(page).into_response())
}

async fn get_ledger(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<LedgerQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    let page = ledger(&s, q.limit.unwrap_or(50), q.after.as_deref(), q.rule)?;
    Ok(Json(page).into_response())
}

/// The messages of a ledger entry that the recovery cannot confirm
/// (specification 2, section 7.3), a page at a time.
async fn get_unknown(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    q: std::result::Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    Ok(
        unknown_messages(&s, &id, q.limit.unwrap_or(50), q.after.as_deref())?
            .map_or_else(not_found, |v| Json(v).into_response()),
    )
}

/// One ledger entry (card R6-39).
async fn get_ledger_entry(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    Ok(ledger_entry(&s, &id)?.map_or_else(not_found, |e| Json(e).into_response()))
}

/// The messages of a ledger entry, with the ones that are back (card R6-42).
async fn get_entry_messages(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    q: std::result::Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    Ok(
        entry_messages(&s, &id, q.limit.unwrap_or(50), q.after.as_deref())?
            .map_or_else(not_found, |v| Json(v).into_response()),
    )
}

/// The body of an undo: none or `{}` for the whole entry, or
/// `{"messages": ["m-4"]}` for a part of it. Each other body, `null` as
/// `messages` too, is a 400, so a wrong body never undoes the whole entry.
struct UndoBody(Option<Vec<String>>);

/// The longest body of an undo: 200 IDs of 22 characters, with their quotes.
const UNDO_BODY_MAX: usize = 8 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UndoPart {
    messages: Vec<String>,
}

impl<S: Send + Sync> axum::extract::FromRequest<S> for UndoBody {
    type Rejection = Error;

    async fn from_request(req: axum::extract::Request, _: &S) -> Result<Self> {
        let b = axum::body::to_bytes(req.into_body(), UNDO_BODY_MAX)
            .await
            .map_err(|_| Error::Query("the body is too long".into()))?;
        if is_no_body(&b) {
            return Ok(UndoBody(None));
        }
        let part: UndoPart = serde_json::from_slice(&b).map_err(|e| Error::Query(e.to_string()))?;
        Ok(UndoBody(Some(part.messages)))
    }
}

/// The person undoes a ledger entry, or some of its messages (specification
/// 2, section 7.4).
async fn post_undo(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    UndoBody(messages): UndoBody,
) -> Result<Response> {
    Ok(undo_entry(&s, &id, messages.as_deref(), now_ms())?
        .map_or_else(not_found, |e| Json(e).into_response()))
}

#[derive(Deserialize)]
struct UnconfirmedBody {
    entries: Vec<String>,
}

/// The person dismisses the line of the brief for the entries that it
/// showed (specification 2, section 7.3).
async fn post_dismiss_unconfirmed(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<UnconfirmedBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let n = dismiss_unconfirmed(&s, &b.entries, now_ms())?;
    Ok(Json(serde_json::json!({ "dismissed": n })).into_response())
}

async fn get_changesets(State(s): State<Arc<Store>>) -> Response {
    stream(move |w| write_open_changesets(&s, w)).await
}

async fn get_changeset(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    let Some(row) = changeset_row(&s, &id)? else {
        return Ok(not_found());
    };
    Ok(
        stream(move |w| {
            iris_changeset::write_document(&s, row, w).map_err(review::changeset_error)
        })
        .await,
    )
}

/// The draft of each `draft` and `send` action that waits, with the parts
/// that gave its flags (card R4-07).
async fn get_drafts(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    let Some(row) = changeset_row(&s, &id)? else {
        return Ok(not_found());
    };
    Ok(stream(move |w| drafts::write_drafts(&s, row, now_ms(), w)).await)
}

/// The reason of each submitted revision (issue 189).
async fn get_revisions(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    let Some(row) = changeset_row(&s, &id)? else {
        return Ok(not_found());
    };
    Ok(Json(review::revisions(&s, row)?).into_response())
}

/// What a rule would decide for each proposed action, in the mode
/// `observe` (decision D10, issue #193).
async fn get_would(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    let Some(row) = changeset_row(&s, &id)? else {
        return Ok(not_found());
    };
    Ok(stream(move |w| review::write_would(&s, row, now_ms(), w)).await)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DecideBody {
    actions: Vec<Decision>,
}

/// The decision of the person on one changeset. The answer is the
/// changeset after the decision.
async fn post_decide(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<DecideBody>, JsonRejection>,
) -> Result<Response> {
    let Some(row) = changeset_row(&s, &id)? else {
        return Ok(not_found());
    };
    let b = body(b)?;
    decide(&s, row, &b.actions, now_ms())?;
    Ok(
        stream(move |w| {
            iris_changeset::write_document(&s, row, w).map_err(review::changeset_error)
        })
        .await,
    )
}

/// The number of the decision that a way back takes back, from `undo` of
/// `GET /api/decisions`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TakeBack {
    decision: i64,
}

/// The person takes back a "no" to a change. The answer is the changeset
/// after it.
async fn post_change_reopen(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<TakeBack>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let Some(row) = changeset_row(&s, &id)? else {
        return Ok(not_found());
    };
    review::reopen(&s, row, b.decision, now_ms())?;
    Ok(
        stream(move |w| {
            iris_changeset::write_document(&s, row, w).map_err(review::changeset_error)
        })
        .await,
    )
}

/// The withdraw of the person (section 5.5). The answer is the changeset
/// after the withdraw. The request has no body.
async fn post_withdraw(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    _: NoBody,
) -> Result<Response> {
    let Some(row) = changeset_row(&s, &id)? else {
        return Ok(not_found());
    };
    review::withdraw(&s, row)?;
    Ok(
        stream(move |w| {
            iris_changeset::write_document(&s, row, w).map_err(review::changeset_error)
        })
        .await,
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CommentBody {
    revision: i64,
    text: String,
    key: String,
}

/// A review comment of the person on the newest revision of a changeset of
/// a job (docs/specs/2026-11-17-review-comments.md). The answer is the
/// comment. A retry with the same key gives the same comment.
async fn post_comment(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<CommentBody>, JsonRejection>,
) -> Result<Response> {
    let Some(row) = changeset_row(&s, &id)? else {
        return Ok(not_found());
    };
    let b = body(b)?;
    let c = review::comment(&s, row, b.revision, &b.text, &b.key, now_ms())?;
    Ok(Json(c).into_response())
}

/// Each review comment of a changeset, oldest first.
async fn get_comments(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    let Some(row) = changeset_row(&s, &id)? else {
        return Ok(not_found());
    };
    Ok(Json(review::comments(&s, row)?).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AskBody {
    question: String,
}

/// One question of the person. The model call runs on the blocking thread
/// of the request (see [`off_runtime`]), so the other requests go on.
async fn post_ask(
    State((s, connect)): State<(Arc<Store>, Option<Connect>)>,
    b: std::result::Result<Json<AskBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let connect =
        connect.ok_or_else(|| Error::Unavailable("This engine has no model client.".into()))?;
    let a = answer(&s, &connect, &b.question, now_ms())?;
    Ok(Json(a).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DraftBody {
    /// What the reply must say, in the words of the person. Empty: Iris
    /// writes the reply from the thread alone.
    #[serde(default)]
    intent: String,
    /// The mail that the form answers (`m-N`, the `parent` of the reply
    /// start values). A newer parent makes a 409 before the call.
    parent: String,
    /// The recipients of the form. The first one is the person of the
    /// reply. Empty: the person of the newest mail of the thread.
    #[serde(default)]
    to: Vec<String>,
}

/// A draft of the reply in the voice of the person (R3-04 intent path,
/// R3-05). The model call runs on the blocking thread of the request, so
/// the other requests go on. The draft is saved in the store; nothing goes to Gmail.
async fn post_draft(
    State((s, connect)): State<(Arc<Store>, Option<Connect>)>,
    Path(id): Path<String>,
    b: std::result::Result<Json<DraftBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let connect =
        connect.ok_or_else(|| Error::Unavailable("This engine has no model client.".into()))?;
    let d = write::draft(&s, &connect, &id, &b.parent, &b.intent, &b.to, now_ms)?;
    Ok(d.map_or_else(not_found, |v| Json(v).into_response()))
}

#[derive(Deserialize)]
struct IdsQuery {
    ids: String,
}

async fn get_messages(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<IdsQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    let messages = messages_by_id(&s, &q.ids)?;
    Ok(Json(serde_json::json!({ "messages": messages })).into_response())
}

/// Stream the JSON that `write` makes from a blocking thread, through a
/// channel of a few parts, so memory stays flat for a large answer.
async fn stream<F>(write: F) -> Response
where
    F: FnOnce(&mut ChanWriter) -> Result<()> + Send + 'static,
{
    let (tx, rx) = tokio::sync::mpsc::channel(4);
    tokio::task::spawn_blocking(move || {
        let mut w = ChanWriter {
            buf: Vec::with_capacity(CHUNK),
            tx,
        };
        let res = write(&mut w)
            .and_then(|()| std::io::Write::flush(&mut w).map_err(|e| Error::Store(e.into())));
        if let Err(e) = res {
            // The status is sent; an error ends the body, so the JSON is cut.
            let _ =
                w.tx.blocking_send(Err(std::io::Error::other(e.to_string())));
        }
    });
    // The status waits for the first part: an error before it is a 500.
    let mut rx = rx;
    let first = match rx.recv().await {
        Some(Ok(part)) => part,
        Some(Err(e)) => return error(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
        None => return error(StatusCode::INTERNAL_SERVER_ERROR, "the answer stopped"),
    };
    let rest = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|part| (part, rx))
    });
    let parts = futures_util::StreamExt::chain(futures_util::stream::iter([Ok(first)]), rest);
    (
        [(header::CONTENT_TYPE, "application/json")],
        Body::from_stream(parts),
    )
        .into_response()
}

/// The size of one part of a streamed answer.
const CHUNK: usize = 64 * 1024;

/// A writer that sends parts of [`CHUNK`] bytes to a channel.
struct ChanWriter {
    buf: Vec<u8>,
    tx: tokio::sync::mpsc::Sender<std::io::Result<Bytes>>,
}

impl std::io::Write for ChanWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.buf.extend_from_slice(data);
        if self.buf.len() >= CHUNK {
            self.flush()?;
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        if self.buf.is_empty() {
            return Ok(());
        }
        let part = Bytes::from(std::mem::replace(&mut self.buf, Vec::with_capacity(CHUNK)));
        self.tx
            .blocking_send(Ok(part))
            .map_err(|_| std::io::Error::other("the client closed the connection"))
    }
}

#[derive(Deserialize)]
struct PageQuery {
    limit: Option<u32>,
    after: Option<String>,
}

#[derive(Deserialize)]
struct LedgerQuery {
    limit: Option<u32>,
    after: Option<String>,
    rule: Option<u32>,
}

async fn get_brief_section(
    State(s): State<Arc<Store>>,
    Path(section): Path<String>,
    q: std::result::Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    let page = brief_section(
        &s,
        now_ms(),
        &section,
        q.limit.unwrap_or(50),
        q.after.as_deref(),
    )?;
    Ok(page.map_or_else(not_found, |p| Json(p).into_response()))
}

#[derive(Deserialize)]
struct ItemsQuery {
    form: Option<String>,
    status: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    before: Option<String>,
    sort: Option<String>,
    limit: Option<u32>,
}

/// A query string that does not parse gives the JSON error of the API.
fn query<T>(q: std::result::Result<Query<T>, QueryRejection>) -> Result<T> {
    q.map(|Query(v)| v).map_err(|e| Error::Query(e.body_text()))
}

async fn get_items(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<ItemsQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    if let Some(sort) = q.sort.as_deref().filter(|s| *s != "latest") {
        return Err(Error::Query(format!("unknown sort {sort}")));
    }
    let filter = Filter {
        form: q.form.as_deref(),
        status: q.status.as_deref(),
        kind: q.kind.as_deref(),
        before: q.before.as_deref(),
        latest: q.sort.is_some(),
    };
    Ok(Json(items(&s, &filter, q.limit.unwrap_or(50))?).into_response())
}

#[derive(Deserialize)]
struct ListQuery {
    rows: String,
}

/// One full list of the web client. `rows` has a number for each shelf: `13,13,49,13`.
async fn get_list(
    State(s): State<Arc<Store>>,
    Path(name): Path<String>,
    q: std::result::Result<Query<ListQuery>, QueryRejection>,
) -> Result<Response> {
    let rows = lists::rows(&query(q)?.rows)?;
    if !lists::check(&name, &rows)? {
        return Ok(not_found());
    }
    Ok(stream(move |w| write_list(&s, now_ms(), &name, &rows, w).map(drop)).await)
}

async fn get_item(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    Ok(item(&s, &id)?.map_or_else(not_found, |d| Json(d).into_response()))
}

/// The ready summary of the thread of the item (issue 478): text, the
/// newest message that it reads, the time and the model. 404 when the item
/// does not need the person, or its thread has no summary that is ready.
async fn get_summary(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    Ok(read::summary(&s, &id, now_ms())?.map_or_else(not_found, |d| Json(d).into_response()))
}

/// A state verb of the person on one item: `close`, `decline`, `defer`,
/// `skip`, `mute` or `dismiss` (specification 2, section 4). The answer is the item after the change.
async fn post_verb(
    State(s): State<Arc<Store>>,
    Path((id, verb)): Path<(String, String)>,
    b: std::result::Result<Json<VerbBody>, JsonRejection>,
) -> Result<Response> {
    if !matches!(
        verb.as_str(),
        "close" | "decline" | "defer" | "skip" | "mute" | "dismiss"
    ) {
        return Ok(not_found());
    }
    let b = body(b)?;
    Ok(apply_verb(&s, &id, &verb, &b, now_ms())?
        .map_or_else(not_found, |d| Json(d).into_response()))
}

/// The ledger entry of the last decision on the item, if the person can take
/// it back now.
async fn get_item_undo(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    Ok(last_decision(&s, &id, now_ms())?.map_or_else(not_found, |u| Json(u).into_response()))
}

/// The person takes back a decision on the item. The answer is the item after it.
async fn post_item_undo(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<Undo>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    Ok(undo_decision(&s, &id, &b, now_ms())?.map_or_else(not_found, |d| Json(d).into_response()))
}

/// The person read a bundle: skip the letters that it had when the person saw it.
async fn post_skip(
    State(s): State<Arc<Store>>,
    Path(section): Path<String>,
    b: std::result::Result<Json<SkipBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    Ok(
        skip_bundle(&s, &section, &b, now_ms())?
            .map_or_else(not_found, |u| Json(u).into_response()),
    )
}

/// The person takes back each skip of their changeset. The answer is `{}`.
async fn post_unskip(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    _: NoBody,
) -> Result<Response> {
    let Some(row) = changeset_row(&s, &id)? else {
        return Ok(not_found());
    };
    undo_skips(&s, row, now_ms())?;
    Ok(Json(serde_json::json!({})).into_response())
}

/// The senders that wait at the stranger gate.
async fn get_gate(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    let page = gate::gate_page(
        &s,
        now_ms(),
        false,
        q.limit.unwrap_or(50),
        q.after.as_deref(),
    )?;
    Ok(Json(page).into_response())
}

/// The senders that the person declined at the gate.
async fn get_declined(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    let page = gate::gate_page(
        &s,
        now_ms(),
        true,
        q.limit.unwrap_or(50),
        q.after.as_deref(),
    )?;
    Ok(Json(page).into_response())
}

async fn get_sender(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    Ok(gate::one(&s, &id, now_ms())?.map_or_else(not_found, |d| Json(d).into_response()))
}

/// The answer of the person at the stranger gate: `accept`, `decline` or
/// `reopen` (specification 1, section 6.7). The answer is the sender row.
/// `was` and `decision`: the answer that the person saw ([`gate::answer_if`]).
async fn post_answer(
    State(s): State<Arc<Store>>,
    Path((id, answer)): Path<(String, String)>,
    q: std::result::Result<Query<AnswerQuery>, QueryRejection>,
    _: NoBody,
) -> Result<Response> {
    let q = query(q)?;
    Ok(
        gate::answer_if(&s, &id, &answer, q.was.as_deref(), q.decision, now_ms())?
            .map_or_else(not_found, |d| Json(d).into_response()),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AnswerQuery {
    was: Option<String>,
    decision: Option<i64>,
}

async fn post_release(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    _: NoBody,
) -> Result<Response> {
    Ok(gate::release(&s, &id, true)?.map_or_else(not_found, |m| Json(m).into_response()))
}

async fn post_unrelease(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    _: NoBody,
) -> Result<Response> {
    Ok(gate::release(&s, &id, false)?.map_or_else(not_found, |m| Json(m).into_response()))
}

#[derive(Deserialize)]
struct SearchQuery {
    q: String,
    limit: Option<u32>,
    #[serde(default)]
    open: bool,
    /// The most things, and the most jobs, of the answer. With no value, the
    /// search gives mail only.
    #[serde(default)]
    things: u32,
}

async fn get_search(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<SearchQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    let found = find(&s, &q.q, q.open, q.limit.unwrap_or(50), q.things, now_ms())?;
    Ok(Json(found).into_response())
}

#[derive(Deserialize)]
struct PeopleQuery {
    q: String,
    /// The addresses that are in the mail now, with a comma between them.
    #[serde(default)]
    without: String,
}

/// The most people that `GET /api/people` gives.
const MAX_PEOPLE: usize = 6;

/// The known people for a line of recipients, by the start of a word.
async fn get_people(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<PeopleQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    let without: Vec<&str> = q.without.split(',').map(str::trim).collect();
    let people: Vec<_> = s
        .read(|c| Ok(iris_senders::find(c, &q.q, &without, MAX_PEOPLE)?))?
        .into_iter()
        .map(|(address, name)| serde_json::json!({ "address": address, "name": name }))
        .collect();
    Ok(Json(serde_json::json!({ "people": people })).into_response())
}

async fn get_held(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    Ok(Json(held(&s, q.limit.unwrap_or(50), q.after.as_deref())?).into_response())
}

async fn get_message(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    Ok(message(&s, &id)?.map_or_else(not_found, |m| Json(m).into_response()))
}

async fn get_raw(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    let Some(path) = raw(&s, &id)? else {
        return Ok(not_found());
    };
    let file = std::fs::File::open(path).map_err(|e| Error::Store(e.into()))?;
    // Stream in parts of 64 KiB: a raw message can be tens of MB.
    let parts = futures_util::stream::unfold(file, |mut f| async move {
        let mut buf = vec![0; 64 * 1024];
        match std::io::Read::read(&mut f, &mut buf) {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                Some((Ok(Bytes::from(buf)), f))
            }
            Err(e) => Some((Err(e), f)),
        }
    });
    // A download, never a page: mail text must not run in the origin of Iris.
    let headers = [
        (header::CONTENT_TYPE, "message/rfc822".to_string()),
        (
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{id}.eml\""),
        ),
    ];
    Ok((headers, Body::from_stream(parts)).into_response())
}

/// The files of a mail (card R6-42).
async fn get_files(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    Ok(mail_files(&s, &id)?.map_or_else(not_found, |v| Json(v).into_response()))
}

#[derive(Deserialize)]
struct FileQuery {
    version: String,
}

/// One file of a mail. Always a download with no type of the mail: a file
/// must not run in the origin of Iris.
async fn get_file(
    State(s): State<Arc<Store>>,
    Path((id, index)): Path<(String, String)>,
    q: std::result::Result<Query<FileQuery>, QueryRejection>,
) -> Result<Response> {
    let Some((file, bytes)) = mail_file(&s, &id, &index, &query(q)?.version)? else {
        return Ok(not_found());
    };
    let parts = futures_util::stream::unfold(bytes, |mut b| async move {
        match b.next_chunk() {
            Ok(None) => None,
            Ok(Some(part)) => Some((Ok(Bytes::from(part)), b)),
            Err(e) => Some((Err(e), b)),
        }
    });
    let headers = [
        (header::CONTENT_TYPE, "application/octet-stream".to_string()),
        (header::CONTENT_DISPOSITION, files::disposition(&file.name)),
        (header::CONTENT_LENGTH, file.size.to_string()),
    ];
    Ok((headers, Body::from_stream(parts)).into_response())
}

async fn get_measures(State(s): State<Arc<Store>>) -> Result<Response> {
    Ok(Json(measures::measures(&s, measures::rss_kib())?).into_response())
}

async fn get_policy(State(s): State<Arc<Store>>) -> Result<Response> {
    // The file state can wait for the backup lock (issue #141).
    Ok(Json(blocking(move || policy::policy(&s)).await?).into_response())
}

/// The body of a route that takes none: zero bytes, or a JSON text that is
/// the empty object `{}` (the web client sends `{}`). `serde_json` parses
/// the JSON. Any other body, a body of only spaces too, gives 400 before the
/// route changes anything. The read stops at the first frame past
/// `NO_BODY_MAX` bytes, so a large body does not stay in memory.
struct NoBody;

/// The longest body that a route with no body reads: `{}` with some space.
const NO_BODY_MAX: usize = 64;

impl<S: Send + Sync> axum::extract::FromRequest<S> for NoBody {
    type Rejection = Error;

    async fn from_request(req: axum::extract::Request, _: &S) -> Result<Self> {
        let b = axum::body::to_bytes(req.into_body(), NO_BODY_MAX)
            .await
            .map_err(|_| Error::Query("this route takes no body".into()))?;
        if is_no_body(&b) {
            Ok(NoBody)
        } else {
            Err(Error::Query("this route takes no body".into()))
        }
    }
}

/// `seen` names the file that the person saw.
#[derive(Deserialize)]
struct DiscardBody {
    seen: String,
}

/// True for zero bytes, and for the empty JSON object.
fn is_no_body(b: &[u8]) -> bool {
    b.is_empty()
        || serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(b)
            .is_ok_and(|m| m.is_empty())
}

/// A JSON body that does not parse gives the JSON error of the API.
fn body<T>(b: std::result::Result<Json<T>, JsonRejection>) -> Result<T> {
    b.map(|Json(v)| v).map_err(|e| Error::Query(e.body_text()))
}

#[derive(Deserialize)]
struct ConfirmBody {
    sha256: String,
}

/// Runs `f` in place. Each policy writer waits for the backup lock (a
/// backup can hold it for minutes), and the server has one runtime thread:
/// a wait there stops each other request (issue 143). [`off_runtime`] runs
/// each handler on a blocking thread already, so `f` needs no second thread
/// (#814, #817).
async fn blocking<T>(f: impl FnOnce() -> Result<T>) -> Result<T> {
    f()
}

/// [`policy::change`] on a blocking thread, see [`blocking`].
async fn change_blocking(
    s: Arc<Store>,
    version: Option<i64>,
    change: iris_policy::Change,
) -> Result<serde_json::Value> {
    blocking(move || policy::change(&s, version, change, now_s())).await
}

async fn post_confirm(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<ConfirmBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let v = blocking(move || policy::confirm(&s, &b.sha256, now_s())).await?;
    Ok(Json(v).into_response())
}

async fn post_discard(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<DiscardBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let v = blocking(move || policy::discard(&s, &b.seen)).await?;
    Ok(Json(v).into_response())
}

/// A field that must be in the body, also when its value is `null`: with
/// `deserialize_with`, serde gives no default for an omitted `Option` (#145).
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Option<i64>, D::Error> {
    Option::deserialize(d)
}

/// As [`present`], for a text: the key must be in the body, with a text or
/// null.
fn present_text<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<String>, D::Error> {
    Option::deserialize(d)
}

/// `version` is the active version that the person saw, `null` for the
/// policy of the first start. A body with no `version` field is refused.
#[derive(Deserialize)]
struct ModeBody {
    #[serde(deserialize_with = "present")]
    version: Option<i64>,
    mode: String,
}

async fn post_mode(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<ModeBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let change = iris_policy::Change::Mode(policy::mode(&b.mode)?);
    Ok(Json(change_blocking(s, b.version, change).await?).into_response())
}

/// The time zone of the owner (issue 891): an IANA name, or null for the
/// time zone of the computer.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ZoneBody {
    #[serde(deserialize_with = "present_text")]
    zone: Option<String>,
}

/// The person sets the time zone of the owner, as `iris zone` does
/// (decision D1). A name that the computer does not know is a 400, and
/// nothing is written.
async fn post_zone(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<ZoneBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    s.set_time_zone(b.zone.as_deref()).map_err(|e| match e {
        iris_store::Error::TimeZone(name) => Error::Query(format!("not a time zone: {name:?}")),
        e => e.into(),
    })?;
    Ok(Json(read::zone(&s)?).into_response())
}

/// A rule that the person wrote in the page
/// (`docs/specs/2026-12-27-write-a-rule-in-the-page.md`). The checks of the
/// policy file read it, so a rule that the file refuses is a 400.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AddRuleBody {
    #[serde(deserialize_with = "present")]
    version: Option<i64>,
    rule: iris_policy::RuleBody,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditRuleBody {
    #[serde(deserialize_with = "present")]
    version: Option<i64>,
    id: u32,
    rule: iris_policy::RuleBody,
}

async fn post_add(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<AddRuleBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    write_rule(s, b.version, iris_policy::Change::Add(b.rule)).await
}

async fn post_edit(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<EditRuleBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    write_rule(s, b.version, iris_policy::Change::Edit(b.id, b.rule)).await
}

async fn write_rule(
    s: Arc<Store>,
    version: Option<i64>,
    change: iris_policy::Change,
) -> Result<Response> {
    let v = blocking(move || policy::write(&s, version, change, now_s())).await?;
    Ok(match v {
        Ok(v) => Json(v).into_response(),
        Err(v) => (StatusCode::CONFLICT, Json(v)).into_response(),
    })
}

#[derive(Deserialize)]
struct RemoveBody {
    #[serde(deserialize_with = "present")]
    version: Option<i64>,
    id: u32,
}

async fn post_remove(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<RemoveBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let change = iris_policy::Change::Remove(b.id);
    Ok(Json(change_blocking(s, b.version, change).await?).into_response())
}

#[derive(Deserialize)]
struct JobsQuery {
    state: Option<String>,
    limit: Option<u32>,
    after: Option<String>,
}

async fn get_jobs(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<JobsQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    let state = q.state.as_deref().unwrap_or("open");
    let page = jobs(&s, state, q.limit.unwrap_or(50), q.after.as_deref())?;
    Ok(Json(page).into_response())
}

/// The mail that a start from the item grants now.
async fn get_start(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    Ok(start_preview(&s, &id)?.map_or_else(not_found, |v| Json(v).into_response()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StartBody {
    #[serde(default, deserialize_with = "field")]
    item: Option<Option<String>>,
    goal: String,
    due: Option<String>,
    #[serde(default, deserialize_with = "field")]
    messages: Option<Option<Vec<String>>>,
    #[serde(default, deserialize_with = "field")]
    request: Option<Option<String>>,
}

/// A field whose presence counts: `None` when the key is not in the body,
/// `Some(None)` for a null. The kind of a start depends on the keys, so a
/// null key is not the same as no key.
fn field<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> std::result::Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

/// Start a job. With `item` and `messages`: from one item ("Handle this"),
/// also with `request`.
/// With `request` and no item: from a typed goal, with no mail (decision
/// D25). The answer is 201 with the job document. If an open job has the
/// item, or the request ID has a job, 409 names that job. `same` is true for
/// the request ID: only then this form made the job.
async fn post_job(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<StartBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let due = b.due.as_deref();
    let started = match (&b.item, &b.messages, &b.request) {
        (Some(Some(item)), Some(Some(messages)), None) => {
            start_job(&s, item, &b.goal, due, messages, None, now_ms())?
        }
        (Some(Some(item)), Some(Some(messages)), Some(Some(request))) => {
            start_job(&s, item, &b.goal, due, messages, Some(request), now_ms())?
        }
        (None, None, Some(Some(request))) => start_typed_job(&s, &b.goal, due, request, now_ms())?,
        _ => {
            return Err(Error::Query(
                "give item and messages, or request with no item".into(),
            ))
        }
    };
    let taken = |error: &str, job: String, same: bool| {
        let answer = serde_json::json!({ "error": error, "job": job, "same": same });
        (StatusCode::CONFLICT, Json(answer)).into_response()
    };
    Ok(match started {
        Started::Created(doc) => (StatusCode::CREATED, Json(doc)).into_response(),
        Started::NotFound => not_found(),
        Started::Open(job) => taken("A job that is not done has this item already.", job, false),
        Started::Same(job) => taken("This start made a job already.", job, true),
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditBody {
    goal: String,
    /// Required: null for no due date.
    #[serde(deserialize_with = "present_text")]
    due: Option<String>,
}

/// The person changes the goal and the due date of an open job (decision
/// D25). The answer is the job document.
async fn post_job_edit(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<EditBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let due = b.due.as_deref();
    Ok(edit_job(&s, &id, &b.goal, due, now_ms())?
        .map_or_else(not_found, |d| Json(d).into_response()))
}

/// The mail that an add of the thread to the scope of the job grants now.
async fn get_scope_preview(
    State(s): State<Arc<Store>>,
    Path((id, thread)): Path<(String, String)>,
) -> Result<Response> {
    Ok(scope_preview(&s, &id, &thread)?.map_or_else(not_found, |v| Json(v).into_response()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScopeAddBody {
    thread: String,
    messages: Vec<String>,
}

/// Add a thread to the scope of a job (decision D25). The answer is the
/// job page.
async fn post_scope_add(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<ScopeAddBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    if !add_thread(&s, &id, &b.thread, &b.messages, now_ms())? {
        return Ok(not_found());
    }
    get_job(State(s), Path(id)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScopeRemoveBody {
    #[serde(rename = "ref")]
    what: String,
}

/// Take a thread or an item out of the scope of a job (decision D25). The
/// answer is the job page.
async fn post_scope_remove(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<ScopeRemoveBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    if !remove_ref(&s, &id, &b.what, now_ms())? {
        return Ok(not_found());
    }
    get_job(State(s), Path(id)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GrantBody {
    #[serde(deserialize_with = "present")]
    version: Option<i64>,
    job: String,
    verbs: Vec<String>,
}

/// A grant inside one open job: one `allow` rule with `job`.
async fn post_grant(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<GrantBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    Ok(
        blocking(move || policy::grant(&s, &b.job, &b.verbs, b.version, now_s()))
            .await?
            .map_or_else(not_found, |v| Json(v).into_response()),
    )
}

async fn get_job(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    let Some(row) = job_row(&s, &id)? else {
        return Ok(not_found());
    };
    Ok(stream(move |w| write_job(&s, row, w)).await)
}

#[derive(Deserialize)]
struct JobAnswerBody {
    answer: String,
    /// The question that the person answers, and the `updated` of the job
    /// when the person saw it. An answer to an older question gets 409.
    question: String,
    updated: String,
}

/// The answer of the person to the question of a job (card R5-05). The
/// answer is the job document.
async fn post_job_answer(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<JobAnswerBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let Some(row) = job_row(&s, &id)? else {
        return Ok(not_found());
    };
    let asked = iris_job::Asked {
        question: &b.question,
        updated: &b.updated,
    };
    answer_job(&s, row, &b.answer, Some(asked), now_ms())?;
    Ok(stream(move |w| write_job(&s, row, w)).await)
}

#[derive(Deserialize)]
struct JobFinishBody {
    /// `complete` or `cancel`.
    end: String,
}

/// The person ends a job. The answer is the job document.
async fn post_job_finish(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<JobFinishBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let end = iris_job::End::parse(&b.end)
        .ok_or_else(|| Error::Query("end must be complete or cancel".into()))?;
    let Some(row) = job_row(&s, &id)? else {
        return Ok(not_found());
    };
    finish_job(&s, row, end, now_ms())?;
    Ok(stream(move |w| write_job(&s, row, w)).await)
}

#[derive(Deserialize)]
struct JobWakeBody {
    /// The number of events of the job document that the person saw. Events
    /// are never removed, so the count names one state of the job, also when
    /// two events have the same time. A wake of another wait, or of a job
    /// that does not wait, gets 409.
    events: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RunBody {
    agent: String,
    limit_usd: Option<String>,
    /// Refuse a job that is not `working` or had a session.
    #[serde(default)]
    unstarted: bool,
}

/// Start a session of the agent `iris` on a job, with the key and the limit of
/// the person. The web client starts no other agent. 409 with the reason if no
/// session can start now, and then the limit of the job stays as it was. The
/// answer is the job page.
async fn post_job_run(
    State((s, run)): State<(Arc<Store>, Option<RunJob>)>,
    Path(id): Path<String>,
    b: std::result::Result<Json<RunBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    if b.agent != "iris" {
        return Err(Error::Query("`agent` must be `iris`".into()));
    }
    let limit = b.limit_usd.as_deref().map(iris_setting::jobs::limit);
    let limit = limit.transpose().map_err(|e| Error::Query(e.to_string()))?;
    let Some(row) = job_row(&s, &id)? else {
        return Ok(not_found());
    };
    let run = run.ok_or_else(|| Error::Unavailable("The engine starts no session here.".into()))?;
    run(row, limit, b.unstarted).map_err(Error::Conflict)?;
    get_job(State(s), Path(id)).await
}

/// The person ends the wait of a job early (issue #959). The answer is the
/// job document.
async fn post_job_wake(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<JobWakeBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let Some(row) = job_row(&s, &id)? else {
        return Ok(not_found());
    };
    wake_job(&s, row, b.events, now_ms())?;
    Ok(stream(move |w| write_job(&s, row, w)).await)
}

/// `id` is the ID of an open proposal (spec 2, section 6.6).
#[derive(Deserialize)]
struct ProposalBody {
    #[serde(deserialize_with = "present")]
    version: Option<i64>,
    id: i64,
}

async fn post_accept(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<ProposalBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let change = iris_policy::Change::Accept(b.id);
    Ok(Json(change_blocking(s, b.version, change).await?).into_response())
}

#[derive(Deserialize)]
struct DismissBody {
    id: i64,
}

async fn post_dismiss(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<DismissBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    Ok(Json(blocking(move || policy::dismiss(&s, b.id, now_s())).await?).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuleReopen {
    id: i64,
    decision: i64,
}

/// The person takes back the dismiss of a rule proposal.
async fn post_rule_reopen(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<RuleReopen>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let done = blocking(move || policy::reopen(&s, b.id, b.decision, now_s())).await?;
    Ok(Json(done).into_response())
}

/// What the person decided (card R6-41).
async fn get_decisions(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    // The state of the policy file can wait for the backup lock (issue #141).
    let page = blocking(move || decisions(&s, now_ms(), q.limit.unwrap_or(50), q.after.as_deref()));
    Ok(Json(page.await?).into_response())
}

/// The things that the person set aside (card R6-41).
async fn get_later(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    let page = later(&s, now_ms(), q.limit.unwrap_or(50), q.after.as_deref())?;
    Ok(Json(page).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LaterBody {
    id: String,
    until: String,
    seen: Option<Vec<String>>,
}

/// Set a thing aside until a day. The answer is the thing.
async fn post_later(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<LaterBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let done = set_later_if(&s, &b.id, &b.until, b.seen.as_deref(), now_ms())?;
    Ok(done.map_or_else(not_found, |t| Json(t).into_response()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DoneBody {
    seen: Vec<String>,
}

/// The person is done with a conversation until a new mail comes.
async fn post_done(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<DoneBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let Some(done) = rest(&s, &id, &b.seen, now_ms())? else {
        return Ok(not_found());
    };
    Ok(
        Json(serde_json::json!({ "id": id, "done": done.is_some(), "record": done }))
            .into_response(),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LaterRemoveBody {
    id: String,
    /// Take back only this step.
    record: Option<i64>,
}

/// Bring a thing back now.
async fn post_later_remove(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<LaterRemoveBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let back = match b.record {
        Some(record) => take_back(&s, &b.id, record, now_ms())?,
        None => remove_later(&s, &b.id, now_ms())?,
    };
    if !back {
        return Ok(not_found());
    }
    Ok(Json(serde_json::json!({ "id": b.id })).into_response())
}

async fn get_notices(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    Ok(Json(notices(&s, q.limit.unwrap_or(50), q.after.as_deref())?).into_response())
}

async fn get_notice(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    Ok(notice(&s, &id)?.map_or_else(not_found, |n| Json(n).into_response()))
}

/// The person takes back "done". The answer is the notice after it.
async fn post_notice_reopen(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    _: NoBody,
) -> Result<Response> {
    Ok(notice_reopen(&s, &id)?.map_or_else(not_found, |n| Json(n).into_response()))
}

async fn post_notice_done(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    _: NoBody,
) -> Result<Response> {
    let Some(ended) = notice_done(&s, &id, now_ms())? else {
        return Ok(not_found());
    };
    let changed = !ended.is_empty();
    Ok(Json(serde_json::json!({ "done": id, "changed": changed, "ended": ended })).into_response())
}

async fn get_outbox(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    Ok(Json(outbox(
        &s,
        q.limit.unwrap_or(MAX_SENDS),
        q.after.as_deref(),
    )?)
    .into_response())
}

/// The query of `GET /api/outbox/ended`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct EndedQuery {
    state: Ended,
    limit: Option<u32>,
    after: Option<String>,
}

async fn get_outbox_ended(
    State(s): State<Arc<Store>>,
    q: std::result::Result<Query<EndedQuery>, QueryRejection>,
) -> Result<Response> {
    let q = query(q)?;
    Ok(Json(ended(
        &s,
        q.state,
        q.limit.unwrap_or(MAX_SENDS),
        q.after.as_deref(),
        now_ms(),
    )?)
    .into_response())
}

/// `GET /api/stop`: `{"stopped": bool, "since": time|null, "sessions": 0,
/// "live": n, "busy": bool}` (docs/specs/2026-11-17-stop.md, section 5).
/// `live` and `busy` are measured now, also while Iris runs, so a client
/// says that no mail leaves only for a complete stop.
async fn get_stop(State(s): State<Arc<Store>>) -> Result<Response> {
    let since = s.read(iris_store::stopped)?;
    Ok(Json(stop_answer(&s, since)?).into_response())
}

/// The answer of each Stop route with no stop in it: `sessions` is 0, and
/// `live` and `busy` are measured now (issue 569).
fn stop_answer(s: &Store, since: Option<i64>) -> Result<serde_json::Value> {
    let (live, busy) = iris_apply::stop_measure(s).map_err(apply_error)?;
    Ok(serde_json::json!({
        "stopped": since.is_some(),
        "since": since.map(rfc3339),
        "sessions": 0,
        "live": live,
        "busy": busy,
    }))
}

/// Delete the mail of each removed account (`Store::delete_removed`,
/// docs/specs/2026-11-24-remove-account.md), for the engine tick, the
/// command and the API call. Step 0 builds the workspace of each job with
/// mail of the account again (a job with no folder has nothing to delete).
/// Step 5 derives the sender kinds again from the evidence that stays, and
/// runs understanding again on the mail of a sender whose hostile kind
/// changed, as the understanding batch does. With `only`, the delete of
/// that one account, which waits for its locks. With no `only` (the engine
/// tick): `None` while a backup runs, and an account whose sync lock is
/// held waits for a later call.
pub fn delete_removed(
    store: &Store,
    only: Option<i64>,
) -> iris_store::Result<Option<iris_store::Deleted>> {
    store.delete_removed(
        only,
        &mut |job| {
            let dir = iris_workspace::default_dir(store.dir(), job);
            let out = if dir.exists() {
                iris_workspace::build(store, job, &dir).map(|_| ())
            } else {
                // No workspace, but a stopped build can leave mail beside it.
                iris_workspace::clear_beside(&dir).map(|_| ())
            };
            out.map_err(|e| std::io::Error::other(e.to_string()))
        },
        &mut |tx| {
            let now = now_ms();
            let rows = iris_senders::refresh(tx, now)?;
            iris_understand::store::rerun_senders(tx, &rows, now)?;
            Ok(())
        },
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AccountRemoveBody {
    address: String,
}

/// `POST /api/accounts/{id}/remove` (decision D34,
/// docs/specs/2026-11-24-remove-account.md): remove the account and delete
/// its mail from Iris. Nothing changes at the provider. The address must be
/// the address of the account `a-<id>`, so a stale page cannot remove
/// another account. The delete waits for the locks of a sync and a backup,
/// on a blocking thread. The answer is the status: the account is gone from
/// it when the delete ended, or it has the state `removing`.
async fn post_account_remove(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<AccountRemoveBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let row = id
        .strip_prefix("a-")
        .unwrap_or(&id)
        .parse::<i64>()
        .map_err(|_| Error::Query(format!("not an account ID: {id}")))?;
    let address: Option<String> = s.read(|c| {
        Ok(
            c.query_row("SELECT address FROM account WHERE id = ?1", [row], |r| {
                r.get(0)
            })
            .map_or_else(
                |e| match e {
                    rusqlite::Error::QueryReturnedNoRows => Ok(None),
                    e => Err(e),
                },
                |a| Ok(Some(a)),
            )?,
        )
    })?;
    if address.as_deref() != Some(b.address.as_str()) {
        return Err(Error::Query(
            "The address is not the address of this account.".into(),
        ));
    }
    let id = s
        .remove_account_id(row, &b.address, now_ms())
        .map_err(|e| match e {
            iris_store::Error::Account(why) => Error::Conflict(why.into()),
            e => e.into(),
        })?;
    delete_removed(&s, Some(id))?;
    Ok(Json(read::status(&s)?).into_response())
}

/// `POST /api/stop`: Stop all agent work. The answer adds `sessions` (the
/// sessions that this stop ended), `live` (the sessions that are not reaped
/// yet) and `busy` (a Gmail call still ran). The stop is complete only when
/// `live` is 0 and `busy` is false. The wait of up to 20 seconds runs on the
/// blocking thread of the request, so the other routes still answer.
async fn post_stop(State(s): State<Arc<Store>>, _: NoBody) -> Result<Response> {
    let done = iris_apply::stop(&s).map_err(apply_error)?;
    Ok(Json(serde_json::json!({
        "stopped": true,
        "since": rfc3339(done.since),
        "sessions": done.sessions,
        "live": done.live,
        "busy": done.busy,
    }))
    .into_response())
}

/// `POST /api/resume`: end the stop, with the fields of [`stop_answer`].
/// `resumed` is false if Iris was not stopped; then nothing changed.
async fn post_resume(State(s): State<Arc<Store>>, _: NoBody) -> Result<Response> {
    let resumed = iris_apply::resume(&s).map_err(apply_error)?;
    let mut v = stop_answer(&s, None)?;
    v["resumed"] = resumed.into();
    Ok(Json(v).into_response())
}

/// "Try now" (decision D35, issue #136): end the wait after model errors,
/// so the next understanding turn (within 10 seconds) calls the model. The
/// backoff stays: a new error starts a longer wait. The answer is the
/// status.
async fn post_model_try(State(s): State<Arc<Store>>, _: NoBody) -> Result<Response> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64);
    s.write(|tx| Ok(iris_matters::propose::try_now(tx, now)?))?;
    Ok(Json(read::status(&s)?).into_response())
}

fn apply_error(e: iris_apply::Error) -> Error {
    match e {
        iris_apply::Error::Store(e) => Error::Store(e),
        other => Error::Unavailable(other.to_string()),
    }
}

/// Cancel the send of a draft (`d-N`) in the outbox. 409 if the release
/// claimed it, 404 if the draft has no send that waits.
async fn post_outbox_cancel(
    State(s): State<Arc<Store>>,
    Path(draft): Path<String>,
    _: NoBody,
) -> Result<Response> {
    let Some((iris_store::Kind::Draft, row)) = iris_store::parse_id(&draft) else {
        return Ok(not_found());
    };
    Ok(match cancel_send(&s, row, now_ms())? {
        Cancelled::Done => Json(serde_json::json!({ "cancelled": draft })).into_response(),
        Cancelled::Started => error(
            StatusCode::CONFLICT,
            "The send started. It cannot be cancelled.",
        ),
        Cancelled::NotOpen => not_found(),
    })
}

/// The most bytes of a request to `POST /api/attachments`: the limit of
/// the largest message (send content spec, section 5). A larger body gets
/// 413.
pub const ATTACHMENT_LIMIT: usize = iris_compose::MAX_MESSAGE as usize;

/// One file for a draft (send content spec, section 2): the request body
/// is the file. 201 with `{"sha256", "size"}`. The client puts the entry,
/// with the name and the type, into the draft.
async fn post_attachment(State(s): State<Arc<Store>>, body: Bytes) -> Result<Response> {
    if body.is_empty() {
        return Err(Error::Query("a file has 1 or more bytes".into()));
    }
    let sha = s.put_attachment(&body)?;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({ "sha256": sha, "size": body.len() })),
    )
        .into_response())
}

/// The press of Send in the write view (docs/specs/2026-11-17-write.md,
/// section 2): 201 for a new write, 200 for an earlier try of the same
/// press, 409 with `flags` for warnings that the person did not see, with
/// `new_recipients`, the addresses that the person never wrote to, and with
/// `alike`, each address with the one that it looks like (`like`).
async fn post_write(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<write::WriteBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    Ok(match write::write(&s, &b, now_ms())? {
        write::Pressed::New(cs) => (
            StatusCode::CREATED,
            Json(serde_json::json!({ "write": cs })),
        )
            .into_response(),
        write::Pressed::Again(cs) => Json(serde_json::json!({ "write": cs })).into_response(),
        write::Pressed::Stale => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": write::STALE, "stale": true })),
        )
            .into_response(),
        write::Pressed::Conflict(text, flags, new, alike) => {
            let alike: Vec<_> = alike
                .iter()
                .map(|a| serde_json::json!({ "address": a.address, "like": a.like }))
                .collect();
            (
                StatusCode::CONFLICT,
                Json(serde_json::json!({
                    "error": text, "flags": flags, "new_recipients": new, "alike": alike
                })),
            )
                .into_response()
        }
    })
}

/// The state of a write (`cs-N`), section 4. 404 for a changeset that is
/// not a write.
async fn get_write(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    let Some(row) = iris_changeset::parse_changeset_id(&id) else {
        return Ok(not_found());
    };
    Ok(match write::state(&s, row, now_ms())? {
        Some(v) => Json(v).into_response(),
        None => not_found(),
    })
}

/// The content of a draft (`d-N`) for the form of a change (draft change
/// spec, section 5). 404 when Iris cannot give it.
async fn get_draft_content(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
) -> Result<Response> {
    Ok(match write::draft_content(&s, &id, now_ms())? {
        Some(v) => Json(v).into_response(),
        None => not_found(),
    })
}

/// The person deletes a draft: it goes to the trash of the mailbox
/// (docs/specs/2026-12-27-delete-a-draft.md). 409 with `stale` when the draft
/// changed since the person saw it.
async fn post_draft_delete(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<trash::DeleteBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    Ok(match trash::delete(&s, &id, &b, now_ms())? {
        None => not_found(),
        Some(trash::Deleted::Trash(v)) => Json(v).into_response(),
        Some(trash::Deleted::Stale) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": write::STALE, "stale": true })),
        )
            .into_response(),
    })
}

/// The person takes back the delete `changeset` of a draft.
async fn post_draft_restore(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<trash::RestoreBody>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    Ok(trash::restore(&s, &id, &b, now_ms())?.map_or_else(not_found, |v| Json(v).into_response()))
}

/// The draft of a thread (`t-N`) that the person can use now: a reply in
/// the voice of the owner (R3-05) or a nudge (R3-07), with the address of
/// the person that owes (`to`) and its late commitments (`items`). 404 when there is none, or when it is
/// stale ([`iris_voice::ready_sql`]): a newer mail, or for a nudge, a
/// change of its commitment or its person. Nothing is sent.
async fn get_draft(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    let Some((iris_store::Kind::Thread, thread)) = iris_store::parse_id(&id) else {
        return Ok(not_found());
    };
    let draft = s
        .read(|c| Ok(iris_voice::ready(c, thread, now_ms())?))
        .map_err(Error::from)?;
    Ok(match draft {
        Some(d) => Json(serde_json::json!({
            "thread": id,
            "based_on": iris_store::format_id(iris_store::Kind::Message, d.based_on),
            "nudge": d.to.is_some(),
            "to": d.to,
            "items": d.items.iter()
                .map(|&i| iris_store::format_id(iris_store::Kind::Commitment, i))
                .collect::<Vec<_>>(),
            "body": d.body,
        }))
        .into_response(),
        None => not_found(),
    })
}

#[derive(Deserialize)]
struct ReplyQuery {
    since: Option<String>,
}

/// The start values of a reply in a thread (`t-N`), section 5.
async fn get_reply(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    q: std::result::Result<Query<ReplyQuery>, QueryRejection>,
) -> Result<Response> {
    Ok(match write::reply(&s, &id, query(q)?.since.as_deref())? {
        Some(v) => Json(v).into_response(),
        None => not_found(),
    })
}

async fn get_watches(State(s): State<Arc<Store>>) -> Result<Response> {
    Ok(Json(watches(&s)?).into_response())
}

#[derive(Deserialize)]
struct WatchBody {
    text: String,
}

/// Add a watch. The answer is the new watch.
async fn post_watch(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<WatchBody>, JsonRejection>,
) -> Result<Response> {
    let id = add_watch(&s, &body(b)?.text, now_ms())?;
    let new = watches(&s)?.into_iter().find(|w| w.id == id);
    Ok((StatusCode::CREATED, Json(new)).into_response())
}

/// `mail` is the mail of the watch that the person saw.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SeenQuery {
    mail: Option<String>,
}

async fn post_watch_remove(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    q: std::result::Result<Query<SeenQuery>, QueryRejection>,
    _: NoBody,
) -> Result<Response> {
    let ended = watch::end_watch(&s, &id, Some(now_ms()), query(q)?.mail.as_deref())?;
    if ended.is_empty() {
        return Ok(not_found());
    }
    Ok(Json(serde_json::json!({ "removed": id, "ended": ended })).into_response())
}

/// Bring back a watch that the person removed (card R6-41).
async fn post_watch_restore(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    _: NoBody,
) -> Result<Response> {
    if !restore_watch(&s, &id)? {
        return Ok(not_found());
    }
    Ok(Json(serde_json::json!({ "restored": id })).into_response())
}

/// `{"joinable": bool}`: the item can join a matter now.
async fn get_joinable(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    Ok(Json(serde_json::json!({ "joinable": matters::joinable(&s, &id)? })).into_response())
}

/// The valid proposals and the confirmed matters.
async fn get_matters(State(s): State<Arc<Store>>) -> Result<Response> {
    Ok(Json(matters(&s)?).into_response())
}

/// One matter with its members. A proposal that is not valid now is 404.
async fn get_matter(State(s): State<Arc<Store>>, Path(id): Path<String>) -> Result<Response> {
    Ok(matter(&s, &id)?.map_or_else(not_found, |d| Json(d).into_response()))
}

#[derive(Deserialize)]
struct MatterConfirm {
    title: String,
    items: Vec<String>,
}

/// The person confirms a proposal: the title and the members to keep.
async fn post_matter_confirm(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<MatterConfirm>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    Ok(confirm_matter(&s, &id, &b.title, &b.items, now_ms())?
        .map_or_else(not_found, |d| Json(d).into_response()))
}

/// The person declines a proposal.
async fn post_matter_decline(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    _: NoBody,
) -> Result<Response> {
    Ok(decline_matter(&s, &id, now_ms())?.map_or_else(not_found, |d| Json(d).into_response()))
}

/// The person takes back the answer to a proposal.
async fn post_matter_reopen(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<TakeBack>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    Ok(reopen_matter(&s, &id, b.decision, now_ms())?
        .map_or_else(not_found, |d| Json(d).into_response()))
}

/// The person makes a matter by hand.
/// The body of a matter by hand: a title and its items, nothing else (#909).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MatterCreate {
    title: String,
    items: Vec<String>,
}

async fn post_matter_create(
    State(s): State<Arc<Store>>,
    b: std::result::Result<Json<MatterCreate>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    let view = create_matter(&s, &b.title, &b.items, now_ms())?;
    Ok((StatusCode::CREATED, Json(view)).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MatterEdit {
    title: Option<String>,
    #[serde(default)]
    add: Vec<String>,
    #[serde(default)]
    remove: Vec<String>,
}

/// The person edits a confirmed matter: title, items to add, items to
/// remove (a member, or an addition that the person refuses).
async fn post_matter_edit(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    b: std::result::Result<Json<MatterEdit>, JsonRejection>,
) -> Result<Response> {
    let b = body(b)?;
    Ok(edit_matter(&s, &id, b.title, &b.add, &b.remove, now_ms())?
        .map_or_else(not_found, |d| Json(d).into_response()))
}

/// The person deletes a confirmed matter. 204 with no body.
async fn post_matter_delete(
    State(s): State<Arc<Store>>,
    Path(id): Path<String>,
    _: NoBody,
) -> Result<Response> {
    Ok(if delete_matter(&s, &id, now_ms())? {
        StatusCode::NO_CONTENT.into_response()
    } else {
        not_found()
    })
}

fn now_s() -> i64 {
    now_ms() / 1000
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chan_writer_sends_parts_of_chunk_size() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(64);
        let data: Vec<u8> = (0..CHUNK * 3 + 100).map(|i| i as u8).collect();
        std::thread::spawn(move || {
            let mut w = ChanWriter {
                buf: Vec::new(),
                tx,
            };
            for part in data.chunks(1000) {
                std::io::Write::write_all(&mut w, part).unwrap();
            }
            std::io::Write::flush(&mut w).unwrap();
        })
        .join()
        .unwrap();
        let mut got = Vec::new();
        let mut parts = 0;
        while let Ok(part) = rx.try_recv() {
            let part = part.unwrap();
            assert!(part.len() < CHUNK + 1000);
            got.extend_from_slice(&part);
            parts += 1;
        }
        assert!(parts >= 3, "{parts}");
        assert_eq!(
            got,
            (0..CHUNK * 3 + 100).map(|i| i as u8).collect::<Vec<u8>>()
        );
    }
}
