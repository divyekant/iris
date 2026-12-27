//! The sign-in at Google or Microsoft: the calls under `/api/sign-ins`, and the
//! redirect of the provider.
//!
//! The redirect comes to the port of the engine, so there is no listener.
//! The sign-ins that wait are in memory only.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard};

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, RawQuery, State};
use axum::http::{header, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use iris_auth::{Client, Error as Auth, Pending, Reply, Tokens};
use iris_store::Store;
use serde::{Deserialize, Serialize};

use super::{
    bad, conflict, gone, new_account, not_saved, read, Answer, Failure, Refusal, BODY_LIMIT,
};
use crate::engine::{self, OwnClient};

/// The life of a sign-in from its start, in milliseconds.
const LIFE_MS: i64 = 60 * 60 * 1000;
/// A second start gives the sign-in that waits, if it has this much time.
const REUSE_MS: i64 = 30 * 60 * 1000;
/// The most sign-ins in the list.
const MAX: usize = 8;
/// The largest query of an answer of a provider.
const QUERY_LIMIT: usize = 8 * 1024;

/// What the person asked for. "Try again" uses it a second time.
#[derive(Clone, PartialEq, Eq)]
struct Ask {
    client: OwnClient,
    /// The account of a sign-in again, with its address.
    account: Option<(i64, String)>,
    write: bool,
}

enum Step {
    Waits(Box<Pending>),
    /// One request took the [`Pending`] and exchanges the code.
    Checks,
    Done {
        account: i64,
        address: String,
        testing: bool,
    },
    Failed(Failure),
}

struct Entry {
    /// Names the sign-in in the calls. It is not the OAuth `state`.
    id: String,
    /// The OAuth `state`. It stays after the answer, so that the page of the
    /// redirect can say again how the sign-in ended.
    state: String,
    ask: Ask,
    ends: i64,
    step: Step,
}

/// One sign-in for the page.
#[derive(Serialize)]
struct View {
    state: &'static str,
    provider: &'static str,
    account: Option<i64>,
    address: Option<String>,
    /// Google gave a sign-in that ends after 7 days.
    testing: bool,
    why: Option<String>,
}

impl Entry {
    fn view(&self) -> View {
        let known = self.ask.account.clone();
        let mut v = View {
            state: "waits",
            provider: provider(&self.ask.client),
            account: known.as_ref().map(|a| a.0),
            address: known.map(|a| a.1),
            testing: false,
            why: None,
        };
        match &self.step {
            Step::Waits(_) => {}
            Step::Checks => v.state = "checks",
            Step::Done {
                account,
                address,
                testing,
            } => {
                v.state = "done";
                v.account = Some(*account);
                v.address = Some(address.clone());
                v.testing = *testing;
            }
            Step::Failed(f) => {
                v.state = "failed";
                v.account = v.account.or(f.account);
                v.why = Some(f.why.clone());
            }
        }
        v
    }
}

/// The sign-in to open in the browser.
#[derive(Serialize)]
struct Started {
    id: String,
    url: String,
    ends: String,
}

fn unknown() -> Refusal {
    Refusal(StatusCode::NOT_FOUND, "this sign-in ended".into())
}

/// What the answer of a provider belongs to.
enum Taken {
    /// No sign-in has this `state`.
    Unknown,
    /// The sign-in has its answer already.
    Before(View),
    /// This request has the answer: exchange it.
    Now {
        id: String,
        ask: Ask,
        pending: Box<Pending>,
    },
}

/// The sign-ins of the page.
pub struct SignIns {
    store: Arc<Store>,
    addr: SocketAddr,
    list: Mutex<Vec<Entry>>,
}

impl SignIns {
    /// `addr` is the address that the engine is bound to.
    pub fn new(store: Arc<Store>, addr: SocketAddr) -> SignIns {
        SignIns {
            store,
            addr,
            list: Mutex::default(),
        }
    }

    /// The list with no sign-in that ended. One that checks stays, because
    /// its request still writes the result.
    fn list(&self, now: i64) -> MutexGuard<'_, Vec<Entry>> {
        let mut list = self.list.lock().unwrap_or_else(|e| e.into_inner());
        list.retain(|e| now < e.ends || matches!(e.step, Step::Checks));
        list
    }

    /// The redirect to the engine. A provider comes back only to `127.0.0.1`,
    /// `[::1]` and `localhost`.
    fn redirect(&self, client: &Client) -> Result<String, Refusal> {
        let ip = self.addr.ip();
        if ip != IpAddr::V4(Ipv4Addr::LOCALHOST) && ip != IpAddr::V6(Ipv6Addr::LOCALHOST) {
            return Err(conflict(format!(
                "Iris runs at {ip}, and the sign-in can come back only to 127.0.0.1. Use the command `iris account` in a terminal.",
            )));
        }
        Ok(match client.is_microsoft() {
            true => format!(
                "http://localhost:{}{}",
                self.addr.port(),
                iris_auth::CALLBACK
            ),
            false => format!("http://{}{}", self.addr, iris_auth::CALLBACK),
        })
    }

    /// Starts a sign-in, or gives the one that waits for the same account.
    fn start(&self, ask: Ask, now: i64) -> Result<Started, Refusal> {
        let client = client(&ask).map_err(bad)?;
        // A bad setting of a test fails before a token exists, as in the command.
        settings(&ask.client).map_err(bad)?;
        let hint = ask.account.as_ref().map(|a| a.1.as_str());
        let failed = |e: Auth| Refusal(StatusCode::INTERNAL_SERVER_ERROR, e.to_string().into());
        let pending = client
            .pending(self.redirect(&client)?, hint)
            .map_err(failed)?;
        let id = iris_auth::random_text().map_err(failed)?;
        let mut list = self.list(now);
        if ask.account.is_some() {
            let same = |e: &&Entry| e.ask == ask && e.ends - now >= REUSE_MS;
            for e in list.iter().filter(same) {
                if let Step::Waits(p) = &e.step {
                    return Ok(started(&e.id, p, e.ends));
                }
            }
        }
        if list.len() >= MAX {
            match list.iter().position(|e| !matches!(e.step, Step::Checks)) {
                Some(oldest) => drop(list.remove(oldest)),
                None => {
                    return Err(conflict(
                        "Iris checks other sign-ins now. Try again in a minute.",
                    ))
                }
            }
        }
        let ends = now + LIFE_MS;
        let out = started(&id, &pending, ends);
        list.push(Entry {
            id,
            state: pending.state().to_string(),
            ask,
            ends,
            step: Step::Waits(Box::new(pending)),
        });
        Ok(out)
    }

    /// Takes the sign-in of an answer out of the list, for one request only.
    fn take(&self, reply: &Reply, now: i64) -> Taken {
        let mut list = self.list(now);
        let Some(e) = list.iter_mut().find(|e| reply.is_for(&e.state)) else {
            return Taken::Unknown;
        };
        match std::mem::replace(&mut e.step, Step::Checks) {
            Step::Waits(pending) => Taken::Now {
                id: e.id.clone(),
                ask: e.ask.clone(),
                pending,
            },
            step => {
                e.step = step;
                Taken::Before(e.view())
            }
        }
    }

    /// Exchanges an answer and saves the account. `None` for an answer of no
    /// sign-in.
    fn answer(&self, reply: Reply) -> Option<View> {
        let (id, ask, pending) = match self.take(&reply, engine::now_ms()) {
            Taken::Unknown => return None,
            Taken::Before(v) => return Some(v),
            Taken::Now { id, ask, pending } => (id, ask, pending),
        };
        // Also after a panic, the sign-in does not check for ever.
        let mut end = End {
            of: self,
            id: &id,
            step: Some(Step::Failed(
                "Iris stopped in the middle. Try again.".into(),
            )),
        };
        end.step = Some(match save(&self.store, &ask, &pending, reply) {
            Ok(done) => done,
            Err(f) => Step::Failed(f),
        });
        end.now()
    }
}

/// Writes the end of a sign-in that checks.
struct End<'a> {
    of: &'a SignIns,
    id: &'a str,
    step: Option<Step>,
}

impl End<'_> {
    fn now(&mut self) -> Option<View> {
        let step = self.step.take()?;
        // An entry that checks is always in the list.
        let mut list = self.of.list.lock().unwrap_or_else(|e| e.into_inner());
        let e = list.iter_mut().find(|e| e.id == self.id)?;
        e.step = step;
        Some(e.view())
    }
}

impl Drop for End<'_> {
    fn drop(&mut self) {
        self.now();
    }
}

fn started(id: &str, pending: &Pending, ends: i64) -> Started {
    Started {
        id: id.to_string(),
        url: pending.url(),
        ends: iris_api::rfc3339(ends),
    }
}

fn provider(client: &OwnClient) -> &'static str {
    match client {
        OwnClient::Gmail(_) => "gmail",
        OwnClient::Outlook { .. } => "outlook",
    }
}

/// The name of the company that the person signs in to.
fn company(client: &OwnClient) -> &'static str {
    match client {
        OwnClient::Gmail(_) => "Google",
        OwnClient::Outlook { .. } => "Microsoft",
    }
}

/// The OAuth client of `ask`, with its access.
fn client(ask: &Ask) -> Result<Client, String> {
    let client = match &ask.client {
        OwnClient::Gmail(file) => Client::from_json(file),
        OwnClient::Outlook { client_id, tenant } => Client::microsoft(client_id, tenant),
    }
    .map_err(|e| match e {
        // The reason alone: the page has no "file" for Outlook.
        Auth::ClientFile(why) => format!("Iris cannot use this: {why}."),
        e => e.to_string(),
    })?;
    let client = crate::test_token_uri(client)?;
    Ok(if ask.write {
        client.with_write()
    } else {
        client
    })
}

/// The mail API of the provider.
fn settings(client: &OwnClient) -> Result<Box<dyn iris_provider::Provider>, String> {
    match client {
        OwnClient::Gmail(_) => Ok(Box::new(crate::gmail()?)),
        OwnClient::Outlook { .. } => {
            engine::outlook_provider(Vec::new()).map_err(|e| e.to_string())
        }
    }
}

/// Section 5 of the spec: the exchange, the address of the mailbox, and the
/// save in one transaction with its check.
fn save(store: &Store, ask: &Ask, pending: &Pending, reply: Reply) -> Result<Step, Failure> {
    let company = company(&ask.client);
    let tokens = pending.complete(reply).map_err(|e| why(company, e))?;
    let address = settings(&ask.client)?
        .profile(tokens.access.token.expose())
        .map_err(|e| no_address(company, &e))?
        .email_address;
    let own = ask.account.as_ref();
    if let Some((_, own)) = own.filter(|(_, own)| !own.eq_ignore_ascii_case(&address)) {
        return Err(format!("You signed in as {address}. This account is {own}.").into());
    }
    let (sealed, state) = seal(store, &ask.client, &tokens).map_err(|e| not_saved(e).1)?;
    let _lock = engine::wait_for_apply(store, tokens.write)
        .map_err(|_| "Iris makes a change in a mailbox now. Try again in a minute.")?;
    let account = match own {
        Some(&(id, _)) => {
            // An older sign-in with read access only can end after a newer one
            // that lets Iris change mail. It never takes that access away.
            let mut newer = false;
            let may = |now: &[u8]| {
                newer = !tokens.write && engine::gmail_writes(store, now);
                !newer
            };
            match store.renew_account_secret_if(id, &sealed, state, may) {
            Ok(true) => id,
            Ok(false) if newer => return Err(
                "You signed in again in the meantime, and that sign-in stays: it lets Iris change mail. This one does not.".into(),
            ),
            Ok(false) => return Err(gone().into()),
            Err(e) => return Err(not_saved(e.into()).1),
        }
        }
        None => new_account(
            store.add_account_secret(provider(&ask.client), &address, None, &sealed, state),
            &address,
        )
        .map_err(|r| r.1)?,
    };
    Ok(Step::Done {
        account,
        address,
        testing: tokens.refresh_expires_in.is_some(),
    })
}

fn seal(
    store: &Store,
    client: &OwnClient,
    tokens: &Tokens,
) -> engine::Result<(Vec<u8>, &'static str)> {
    match client {
        OwnClient::Gmail(file) => engine::seal_gmail(store, file, tokens),
        OwnClient::Outlook { client_id, tenant } => {
            let sealed = engine::seal_outlook(store, client_id, tenant, &tokens.refresh)?;
            Ok((sealed, engine::STATE_OK))
        }
    }
}

/// Why the exchange failed, in words for the page. A code of the provider is
/// letters and `_` only (`iris-auth`).
fn why(company: &str, e: Auth) -> Failure {
    match e {
        Auth::Denied(code) if code == "access_denied" => {
            format!("{company} says that you did not agree. Nothing changed.")
        }
        Auth::Denied(code) => format!("{company} stopped the sign-in ({code})."),
        Auth::ScopeMissing => {
            "Iris did not get read access. Try again, and select the Gmail box at Google.".into()
        }
        Auth::WriteScopeMissing => "Iris did not get the permission to change mail. Try again, and select the box at Google. If there is no box, add the scope gmail.modify on the page Data Access of your Google project.".into(),
        Auth::PermissionMissing(p) => {
            format!("Iris did not get the permission {p}. Try again, and accept it at Microsoft.")
        }
        Auth::NoRefreshToken => format!("{company} gave no lasting sign-in. Try again."),
        Auth::Token { code, .. } => match code.as_str() {
            "invalid_client" => format!("{company} does not know this client, or its secret is not valid any more."),
            "invalid_grant" => format!("{company} did not take the answer, because it is too old or was used before. Try again."),
            code => format!("{company} refused the sign-in ({code})."),
        },
        Auth::Transport(_) | Auth::BadAnswer => {
            format!("Iris got no clear answer from {company}. Nothing is saved. Try again.")
        }
        e => format!("The sign-in failed: {e}."),
    }
    .into()
}

/// Why the provider gave no address after a good sign-in.
fn no_address(company: &str, e: &iris_provider::Error) -> Failure {
    match e {
        iris_provider::Error::Api { status: 403, reason, .. }
            if reason == "accessNotConfigured" || reason == "SERVICE_DISABLED" =>
        {
            "The Gmail API is off in your Google project. Turn it on, wait a few minutes, then try again.".into()
        }
        iris_provider::Error::Api { status, .. } => {
            format!("{company} did not let Iris read the mailbox (HTTP {status}). Nothing is saved.").into()
        }
        _ => format!("Iris could not read the address of the mailbox at {company}. Nothing is saved. Try again.").into(),
    }
}

type Shared = State<Arc<SignIns>>;

/// The calls under `/api`, for `iris_api::router_with_engine`.
pub fn calls(s: Arc<SignIns>) -> Router {
    Router::new()
        .route("/api/sign-ins", post(start))
        .route("/api/sign-ins/{id}", get(show))
        .route("/api/sign-ins/{id}/answer", post(paste))
        .route("/api/sign-ins/{id}/cancel", post(cancel))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .with_state(s)
}

/// The redirect of the provider, for `iris_api::with_no_token`: the proof is
/// the `state`.
pub fn callback(s: Arc<SignIns>) -> Router {
    Router::new()
        .route(iris_auth::CALLBACK, get(redirected))
        .with_state(s)
}

/// The four forms of a start.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    provider: Option<String>,
    client: Option<String>,
    client_id: Option<String>,
    tenant: Option<String>,
    account: Option<i64>,
    #[serde(default)]
    write: bool,
    again: Option<String>,
}

async fn start(State(s): Shared, body: Bytes) -> Answer {
    let b: Start = read(&body)?;
    let now = engine::now_ms();
    let new = |client| Ask {
        client,
        account: None,
        write: false,
    };
    let ask = match b {
        Start {
            provider: Some(p),
            client: Some(file),
            client_id: None,
            tenant: None,
            account: None,
            write,
            again: None,
        } if p == "gmail" => Ask {
            write,
            ..new(OwnClient::Gmail(file.into_bytes()))
        },
        Start {
            provider: Some(p),
            client: None,
            client_id: Some(id),
            tenant,
            account: None,
            write: false,
            again: None,
        } if p == "outlook" => new(OwnClient::Outlook {
            client_id: id.trim().to_string(),
            tenant: match tenant.as_deref().map(str::trim) {
                None | Some("") => "common".into(),
                Some(t) => t.to_string(),
            },
        }),
        Start {
            provider: None,
            client: None,
            client_id: None,
            tenant: None,
            account: Some(id),
            write,
            again: None,
        } => {
            let own = engine::own_sign_in(&s.store, id)
                .map_err(not_saved)?
                .ok_or_else(|| conflict("this account has no sign-in at Google or Microsoft"))?;
            Ask {
                // A sign-in again never takes write access away.
                write: write || own.write,
                client: own.client,
                account: Some((id, own.address)),
            }
        }
        Start {
            provider: None,
            client: None,
            client_id: None,
            tenant: None,
            account: None,
            write: false,
            again: Some(id),
        } => {
            let list = s.list(now);
            let e = list.iter().find(|e| e.id == id).ok_or_else(unknown)?;
            match e.step {
                Step::Failed(_) => e.ask.clone(),
                _ => return Err(conflict("this sign-in did not fail")),
            }
        }
        _ => return Err(bad("the body of the request is not valid")),
    };
    Ok(Json(s.start(ask, now)?).into_response())
}

async fn show(State(s): Shared, Path(id): Path<String>) -> Answer {
    let list = s.list(engine::now_ms());
    let e = list.iter().find(|e| e.id == id).ok_or_else(unknown)?;
    Ok(Json(e.view()).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Paste {
    address: String,
}

/// The address that the person copied from a browser that cannot reach Iris.
async fn paste(State(s): Shared, Path(id): Path<String>, body: Bytes) -> Answer {
    let b: Paste = read(&body)?;
    let not_it = || {
        bad("This address is not the answer of this sign-in. Copy the complete address of the page that did not open.")
    };
    if b.address.len() > QUERY_LIMIT {
        return Err(not_it());
    }
    let reply = Reply::from_address(b.address.trim()).map_err(|_| not_it())?;
    {
        let list = s.list(engine::now_ms());
        let e = list.iter().find(|e| e.id == id).ok_or_else(unknown)?;
        if !reply.is_for(&e.state) {
            return Err(not_it());
        }
    }
    let v = s.answer(reply).ok_or_else(unknown)?;
    Ok(Json(v).into_response())
}

/// Ends a sign-in that waits. One that checks goes on: its code is used.
async fn cancel(State(s): Shared, Path(id): Path<String>) -> Answer {
    let mut list = s.list(engine::now_ms());
    let i = list.iter().position(|e| e.id == id).ok_or_else(unknown)?;
    if !matches!(list[i].step, Step::Waits(_)) {
        return Err(conflict("this sign-in has its answer already"));
    }
    list.remove(i);
    Ok(Json(serde_json::json!({})).into_response())
}

/// `GET /oauth/callback`: the provider sends the browser of the person here.
async fn redirected(State(s): Shared, RawQuery(query): RawQuery) -> Response {
    let query = query.unwrap_or_default();
    let reply = match query.len() {
        n if n > QUERY_LIMIT => None,
        _ => Reply::from_query(&query).ok(),
    };
    let (status, title, text) = match reply.and_then(|r| s.answer(r)) {
        None => (
            StatusCode::BAD_REQUEST,
            "This is not a sign-in of Iris",
            "It ended, or it is not complete. Go back to Iris and start again.".to_string(),
        ),
        Some(v) => match v.state {
            "done" => (
                StatusCode::OK,
                "You are signed in",
                format!(
                    "Iris is connected to {}. Go back to Iris. You can close this page.",
                    v.address.unwrap_or_default()
                ),
            ),
            "failed" => (
                StatusCode::OK,
                "The sign-in did not work",
                format!("{} Go back to Iris.", v.why.unwrap_or_default()),
            ),
            _ => (
                StatusCode::OK,
                "Iris checks your sign-in",
                "Go back to Iris. You can close this page.".to_string(),
            ),
        },
    };
    let headers = [
        (header::REFERRER_POLICY, "no-referrer"),
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        ),
    ];
    (status, headers, Html(page(title, &text))).into_response()
}

/// The page after the redirect: two lines, no script.
fn page(title: &str, text: &str) -> String {
    format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
         <title>Iris</title><style>{STYLE}</style>\
         <main><h1>{}</h1><p>{}</p></main></html>",
        escape(title),
        escape(text)
    )
}

/// The colors of the client (page, text and muted text of `.kalos.yaml`), which
/// this page cannot load.
const STYLE: &str = ":root{color-scheme:light dark}\
    body{margin:0;min-height:100vh;display:grid;place-items:center;\
    font:16px/1.5 Inter,system-ui,sans-serif;background:#ffffff;color:#1a1533}\
    main{max-width:28rem;padding:24px}\
    h1{font:400 28px/1.2 'Hedvig Letters Serif',ui-serif,Georgia,serif;margin:0 0 12px}\
    p{margin:0;overflow-wrap:anywhere;color:#524b74}\
    @media(prefers-color-scheme:dark){body{background:#14121f;color:#f1eefc}p{color:#b9b3d4}}";

fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sign_ins(name: &str, addr: &str) -> SignIns {
        let dir = std::env::temp_dir().join(format!("iris-sign-ins-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        SignIns::new(Arc::new(Store::open(&dir).unwrap()), addr.parse().unwrap())
    }

    /// The account `id`, or a new account for 0.
    fn ask(id: i64) -> Ask {
        Ask {
            client: OwnClient::Outlook {
                client_id: "11111111-2222-3333-4444-555555555555".into(),
                tenant: "common".into(),
            },
            account: (id > 0).then(|| (id, format!("a{id}@example.com"))),
            write: false,
        }
    }

    fn ids(s: &SignIns, now: i64) -> Vec<String> {
        s.list(now).iter().map(|e| e.id.clone()).collect()
    }

    fn started(s: &SignIns, id: i64, now: i64) -> String {
        s.start(ask(id), now).ok().unwrap().id
    }

    /// The answer of the provider for the sign-in `id`.
    fn reply(s: &SignIns, id: &str) -> Reply {
        let list = s.list(0);
        let e = list.iter().find(|e| e.id == id).unwrap();
        Reply::from_query(&format!("state={}&code=c", e.state)).unwrap()
    }

    #[test]
    fn a_sign_in_ends_after_an_hour_and_one_that_checks_stays() {
        let s = sign_ins("life", "127.0.0.1:4800");
        let (a, b) = (started(&s, 0, 0), started(&s, 0, 0));
        assert_ne!(a, b, "a new account has no address to compare");
        assert!(matches!(s.take(&reply(&s, &a), 1), Taken::Now { .. }));
        assert_eq!(ids(&s, LIFE_MS - 1), [a.clone(), b.clone()]);
        let late = reply(&s, &b);
        assert_eq!(ids(&s, LIFE_MS), [a]);
        assert!(matches!(s.take(&late, LIFE_MS), Taken::Unknown));
    }

    #[test]
    fn an_account_has_one_sign_in_with_time_to_use_it() {
        let s = sign_ins("reuse", "127.0.0.1:4800");
        let first = started(&s, 1, 0);
        assert_eq!(started(&s, 1, LIFE_MS - REUSE_MS), first);
        assert_ne!(started(&s, 2, 0), first);
        let mut write = ask(1);
        write.write = true;
        assert_ne!(s.start(write, 0).ok().unwrap().id, first);
        let second = started(&s, 1, LIFE_MS - REUSE_MS + 1);
        assert_ne!(second, first);
        // One that has its answer is not given again.
        s.take(&reply(&s, &second), 1);
        assert_ne!(started(&s, 1, LIFE_MS - REUSE_MS + 1), second);
    }

    #[test]
    fn the_oldest_that_does_not_check_goes_away() {
        let s = sign_ins("many", "127.0.0.1:4800");
        let all: Vec<String> = (0..MAX).map(|_| started(&s, 0, 0)).collect();
        s.take(&reply(&s, &all[0]), 1);
        let new = started(&s, 0, 1);
        let now = ids(&s, 1);
        assert_eq!(now.len(), MAX);
        assert!(now.contains(&all[0]) && !now.contains(&all[1]) && now.contains(&new));
        for id in &now[1..] {
            s.take(&reply(&s, id), 1);
        }
        let Err(Refusal(code, _)) = s.start(ask(0), 1) else {
            panic!("each one checks")
        };
        assert_eq!(code, StatusCode::CONFLICT);
        // The end of one makes a place.
        End {
            of: &s,
            id: &new,
            step: Some(Step::Failed("no".into())),
        }
        .now();
        started(&s, 0, 1);
        assert!(!ids(&s, 1).contains(&new));
    }

    #[test]
    fn a_provider_comes_back_only_to_the_usual_addresses() {
        let to = |addr: &str, google: bool| {
            let mut a = ask(0);
            if google {
                a.client = OwnClient::Gmail(
                    br#"{"installed":{"client_id":"c","client_secret":"s"}}"#.to_vec(),
                );
            }
            let client = client(&a).unwrap();
            sign_ins("address", addr)
                .redirect(&client)
                .map_err(|r| r.1.why)
        };
        let ok = |t: &str| Ok(format!("http://{t}/oauth/callback"));
        assert_eq!(to("127.0.0.1:4800", true), ok("127.0.0.1:4800"));
        assert_eq!(to("[::1]:4800", true), ok("[::1]:4800"));
        assert_eq!(to("[::1]:4800", false), ok("localhost:4800"));
        assert!(to("127.0.0.2:4800", true)
            .unwrap_err()
            .contains("iris account"));
        assert!(to("127.0.0.2:4800", false).is_err());
    }

    #[test]
    fn a_panic_ends_a_check() {
        let s = sign_ins("panic", "127.0.0.1:4800");
        let id = started(&s, 0, 0);
        s.take(&reply(&s, &id), 1);
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _end = End {
                of: &s,
                id: &id,
                step: Some(Step::Failed("stopped".into())),
            };
            panic!("in the save");
        }));
        assert!(r.is_err());
        assert_eq!(s.list(1)[0].view().state, "failed");
    }

    #[test]
    fn the_page_escapes_each_text() {
        let p = page("a<b", "\"x\" & 'y' <script>");
        assert!(
            p.contains("a&lt;b") && p.contains("&quot;x&quot; &amp; &#39;y&#39; &lt;script&gt;")
        );
    }
}
