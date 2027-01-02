//! A fake Microsoft Graph mail server for tests, on top of the synthetic
//! mailbox (spec `docs/specs/2026-11-17-outlook-provider.md`).
//!
//! `FakeGraph::start(mailbox)` serves on `127.0.0.1` at a random port, in a
//! background thread with its own runtime. It needs no network and no
//! credentials. It accepts any `Authorization: Bearer` token.
//!
//! Supported, under `/v1.0`: `GET /me`, `GET /me/mailFolders` (paging with
//! `$top` and `$skip`), `GET /me/mailFolders/{id or well-known name}`,
//! `GET /me/mailFolders/{id}/childFolders`,
//! `GET /me/mailFolders/{id}/messages/delta` (paging, delta links) and
//! `GET /me/messages/{id}` and `GET /me/messages/{id}/$value`.
//!
//! Each request must send `Prefer: IdType="ImmutableId"`: the fake answers
//! HTTP 400 without it, because the real IDs then change on a move.
//!
//! Delta, as the Learn pages say (spec, A1): a round with no token lists the
//! messages of the folder; a round with a token gives each message that
//! changed in the folder since the token, and `@removed` for each message
//! that left the folder (a move or a delete). A move keeps the ID (A3). A
//! token below the floor of [`FakeGraph::expire_delta_before`] gives HTTP 410.

// Handlers return a full `Response` as the error. The size does not matter in a test server.
#![allow(clippy::result_large_err)]

use std::collections::{BTreeMap, VecDeque};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use iris_synth::{Form, Mailbox, Sender, OWNER};
use serde_json::{json, Value};

/// The folders of a new fake: (id, display name, parent id, well-known name).
/// `Projects` is a child of `Receipts`, and `Old` a child of `Projects`, so
/// that the tree has three levels. `Hidden` is a hidden child folder, and
/// `Unread mail` a search folder.
const FOLDERS: [(&str, &str, Option<&str>, Option<&str>); 11] = [
    ("F-inbox", "Inbox", None, Some("inbox")),
    ("F-sent", "Sent Items", None, Some("sentitems")),
    ("F-drafts", "Drafts", None, Some("drafts")),
    ("F-deleted", "Deleted Items", None, Some("deleteditems")),
    ("F-junk", "Junk Email", None, Some("junkemail")),
    ("F-archive", "Archive", None, Some("archive")),
    ("F-receipts", "Receipts", None, None),
    ("F-projects", "Projects", Some("F-receipts"), None),
    ("F-old", "Old", Some("F-projects"), None),
    ("F-hidden", "Hidden", Some("F-receipts"), None),
    ("F-search", "Unread mail", None, None),
];

/// Graph lists a hidden folder only with `includeHiddenFolders=true`.
const HIDDEN: &str = "F-hidden";
/// A search folder: a view of messages in other folders.
const SEARCH: &str = "F-search";

/// The largest page of the fake, and the page with no `Prefer` size.
const PAGE_MAX: usize = 1000;

struct Msg {
    folder: String,
    thread: u32,
    date: i64,
    categories: Vec<String>,
    read: bool,
    flagged: bool,
    /// `isDraft`. It does not follow the folder: a received message moved
    /// to Drafts stays `false` (spec section 5).
    draft: bool,
    /// The sequence number of the last change: the etag.
    version: u64,
    /// The `Message-ID` header, with no angle brackets.
    mid: String,
    /// `None`: the raw message comes from the synthetic mailbox.
    raw: Option<Vec<u8>>,
    deleted: bool,
}

/// One change of a message. `from` is the folder of the message before the
/// change, `None` for a new message.
struct Event {
    seq: u64,
    msg: usize,
    from: Option<String>,
}

struct Store {
    mailbox: Mailbox,
    msgs: Vec<Msg>,
    events: Vec<Event>,
    seq: u64,
    /// Delta tokens below this value are expired.
    floor: u64,
    page_limit: usize,
    failures: VecDeque<(u16, Option<u64>)>,
    /// Status and body of answers in place of the real answers.
    bodies: VecDeque<(u16, String)>,
    /// The MIME text of each `sendMail`.
    sent: Vec<Vec<u8>>,
    /// True: a `sendMail` copy waits in `late` until `deliver_copies`.
    hold_copies: bool,
    /// True: Graph gives no `webLink`.
    no_web_links: bool,
    late: Vec<Vec<u8>>,
    /// The categories that are not in the master list.
    unlisted: Vec<String>,
    requests: Vec<String>,
    running: usize,
    most_running: usize,
    delay: Duration,
    /// The `displayName` of `GET /me`.
    display_name: Option<String>,
    /// The host of the links in the answers, if not the fake itself.
    link_host: Option<String>,
}

impl Store {
    fn new(mailbox: Mailbox) -> Store {
        let n = mailbox.len();
        let msgs = (0..n)
            .map(|i| {
                let t = mailbox.truth(i);
                Msg {
                    folder: first_folder(i, t.form, t.sender).into(),
                    thread: t.thread,
                    date: t.date,
                    categories: first_categories(i, t.form),
                    read: !i.is_multiple_of(3),
                    flagged: i % 30 == 2,
                    draft: first_folder(i, t.form, t.sender) == "F-drafts",
                    version: 0,
                    mid: t.message_id,
                    raw: None,
                    deleted: false,
                }
            })
            .collect();
        let events = (0..n)
            .map(|i| Event {
                seq: i as u64 + 1,
                msg: i,
                from: None,
            })
            .collect();
        Store {
            mailbox,
            msgs,
            events,
            seq: n as u64,
            floor: 0,
            page_limit: PAGE_MAX,
            failures: VecDeque::new(),
            bodies: VecDeque::new(),
            sent: Vec::new(),
            hold_copies: false,
            no_web_links: false,
            late: Vec::new(),
            unlisted: Vec::new(),
            requests: Vec::new(),
            running: 0,
            most_running: 0,
            delay: Duration::ZERO,
            display_name: None,
            link_host: None,
        }
    }

    /// Add a message, as a delivery, a draft or a sent copy does.
    /// The sent copy of a `sendMail` in Sent Items, with a new ID.
    fn copy(&mut self, raw: Vec<u8>) {
        let i = self.add(raw, "F-sent", false);
        self.msgs[i].read = true;
    }

    fn add(&mut self, raw: Vec<u8>, folder: &str, draft: bool) -> usize {
        let i = self.msgs.len();
        let mid = header(&raw, "message-id")
            .map(|v| {
                v.trim_matches(|c| c == '<' || c == '>' || c == ' ')
                    .to_string()
            })
            .unwrap_or_else(|| format!("added-{i}@fake.example"));
        self.seq += 1;
        self.msgs.push(Msg {
            folder: folder.to_string(),
            thread: u32::MAX - i as u32,
            date: 1_767_225_600,
            categories: Vec::new(),
            read: false,
            flagged: false,
            draft,
            version: self.seq,
            mid,
            raw: Some(raw),
            deleted: false,
        });
        self.events.push(Event {
            seq: self.seq,
            msg: i,
            from: None,
        });
        i
    }

    /// Record a change of message `i`, before the change.
    fn touch(&mut self, i: usize) {
        self.seq += 1;
        self.msgs[i].version = self.seq;
        let from = Some(self.msgs[i].folder.clone());
        self.events.push(Event {
            seq: self.seq,
            msg: i,
            from,
        });
    }

    fn index(&self, id: &str) -> Option<usize> {
        let i = id.strip_prefix("AAMk")?;
        let i = usize::from_str_radix(i, 16).ok()?.checked_sub(1)?;
        (i < self.msgs.len() && !self.msgs[i].deleted).then_some(i)
    }

    fn raw(&self, i: usize) -> Vec<u8> {
        match &self.msgs[i].raw {
            Some(r) => r.clone(),
            None => self.mailbox.raw(i),
        }
    }

    fn message_json(&self, i: usize) -> Value {
        let m = &self.msgs[i];
        let date = chrono_utc(m.date);
        json!({
            "id": message_id(i),
            "conversationId": format!("AAQk{:08x}", m.thread),
            "parentFolderId": m.folder,
            "categories": m.categories,
            "isRead": m.read,
            "flag": { "flagStatus": if m.flagged { "flagged" } else { "notFlagged" } },
            "isDraft": m.draft,
            "@odata.etag": etag(m),
            "sentDateTime": if m.draft { Value::Null } else { date.clone().into() },
            "receivedDateTime": date,
            "createdDateTime": date,
            "internetMessageId": format!("<{}>", m.mid),
            // The address of Outlook names the folder item, so a move changes it.
            "webLink": (!self.no_web_links)
                .then(|| format!("https://outlook.example/owa/?ItemID={}-{}", message_id(i), m.folder)),
        })
    }

    fn link(&self, base: &str, rest: &str) -> String {
        match &self.link_host {
            Some(h) => format!("{h}/v1.0{rest}"),
            None => format!("{base}/v1.0{rest}"),
        }
    }
}

/// The folder of message `i` of the synthetic mailbox.
fn first_folder(i: usize, form: Form, sender: Sender) -> &'static str {
    if sender == Sender::Owner {
        // Each 25th message of the owner is a draft, not sent mail.
        return if i % 25 == 3 { "F-drafts" } else { "F-sent" };
    }
    if sender == Sender::Hostile && i.is_multiple_of(2) {
        return "F-junk";
    }
    match i % 40 {
        1 => "F-deleted",
        5 => "F-archive",
        9 if form == Form::Record => "F-receipts",
        13 if form == Form::Conversation => "F-projects",
        17 => "F-old",
        21 => "F-hidden",
        _ => "F-inbox",
    }
}

fn first_categories(i: usize, form: Form) -> Vec<String> {
    let mut c = Vec::new();
    if form == Form::Record {
        c.push("Receipts".to_string());
    }
    if i.is_multiple_of(7) {
        c.push("Blue category".to_string());
    }
    c
}

/// Message `i` has the immutable ID `AAMk` and the hex of `i + 1`.
fn message_id(i: usize) -> String {
    format!("AAMk{:08x}", i + 1)
}

/// Seconds since 1970 as `YYYY-MM-DDTHH:MM:SSZ`.
fn chrono_utc(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rest = secs.rem_euclid(86_400);
    // Civil from days (H. Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

type Shared = Arc<Mutex<Store>>;

/// A running fake server. The server stops when the process ends.
#[derive(Clone)]
pub struct FakeGraph {
    addr: SocketAddr,
    store: Shared,
}

impl FakeGraph {
    /// Start the server on a random port of `127.0.0.1`.
    pub fn start(mailbox: Mailbox) -> std::io::Result<FakeGraph> {
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        listener.set_nonblocking(true)?;
        let addr = listener.local_addr()?;
        let store = Arc::new(Mutex::new(Store::new(mailbox)));
        let app = router(store.clone());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_io()
            .enable_time()
            .build()?;
        // shortcut: the thread runs until the process ends; add a shutdown if a test needs one.
        std::thread::spawn(move || {
            runtime.block_on(async move {
                let listener = tokio::net::TcpListener::from_std(listener).expect("listener");
                axum::serve(listener, app).await.expect("fake Graph server");
            })
        });
        Ok(FakeGraph { addr, store })
    }

    /// The API root, for example `http://127.0.0.1:41234/v1.0`.
    pub fn base_url(&self) -> String {
        format!("http://{}/v1.0", self.addr)
    }

    /// The immutable ID of message `index` of the synthetic mailbox.
    pub fn id_of(index: usize) -> String {
        message_id(index)
    }

    /// The ID of the folder with this display name. Panics on an unknown name.
    pub fn folder_id(name: &str) -> &'static str {
        FOLDERS
            .iter()
            .find(|f| f.1 == name)
            .map(|f| f.0)
            .expect("a folder of the fake")
    }

    /// The folder of each message that is not deleted: (ID, folder ID).
    pub fn messages(&self) -> BTreeMap<String, String> {
        let s = self.store.lock().unwrap();
        s.msgs
            .iter()
            .enumerate()
            .filter(|(_, m)| !m.deleted)
            .map(|(i, m)| (message_id(i), m.folder.clone()))
            .collect()
    }

    /// Add a message to a folder, as a delivery does. Returns the ID.
    pub fn add_message(&self, raw: &[u8], folder: &str) -> String {
        let mut s = self.store.lock().unwrap();
        let draft = folder == "F-drafts";
        message_id(s.add(raw.to_vec(), folder, draft))
    }

    /// While `hold` is true, a `sendMail` makes no sent copy until
    /// [`FakeGraph::deliver_copies`], as Graph saves the copy later.
    pub fn hold_copies(&self, hold: bool) {
        self.store.lock().unwrap().hold_copies = hold;
    }

    /// Put each held sent copy in Sent Items.
    pub fn deliver_copies(&self) {
        let mut s = self.store.lock().unwrap();
        for raw in std::mem::take(&mut s.late) {
            s.copy(raw);
        }
    }

    /// The MIME text of each `sendMail` so far.
    pub fn sent_mail(&self) -> Vec<Vec<u8>> {
        self.store.lock().unwrap().sent.clone()
    }

    /// The etag of a message, as Graph gives it in `@odata.etag`.
    pub fn etag_of(&self, id: &str) -> Option<String> {
        let s = self.store.lock().unwrap();
        s.index(id).map(|i| etag(&s.msgs[i]))
    }

    /// Move a message to a folder. The ID stays (spec, A3).
    pub fn move_message(&self, id: &str, folder: &str) -> bool {
        self.change(id, |m| m.folder = folder.to_string())
    }

    pub fn delete_message(&self, id: &str) -> bool {
        self.change(id, |m| m.deleted = true)
    }

    pub fn set_read(&self, id: &str, read: bool) -> bool {
        self.change(id, |m| m.read = read)
    }

    /// The master category list does not have `name`, as for a category that
    /// another app set through the API.
    pub fn unlist_category(&self, name: &str) {
        self.store.lock().unwrap().unlisted.push(name.to_string());
    }

    pub fn set_categories(&self, id: &str, categories: &[&str]) -> bool {
        self.change(id, |m| {
            m.categories = categories.iter().map(|c| c.to_string()).collect()
        })
    }

    fn change(&self, id: &str, f: impl FnOnce(&mut Msg)) -> bool {
        let mut s = self.store.lock().unwrap();
        let Some(i) = s.index(id) else {
            return false;
        };
        s.touch(i);
        f(&mut s.msgs[i]);
        true
    }

    /// The sequence number of the last change. A delta link of the fake
    /// holds such a number.
    pub fn seq(&self) -> u64 {
        self.store.lock().unwrap().seq
    }

    /// Make each delta token below `seq` expired: HTTP 410.
    pub fn expire_delta_before(&self, seq: u64) {
        self.store.lock().unwrap().floor = seq;
    }

    /// The most items in one page, below the `Prefer` size of the client.
    pub fn set_page_limit(&self, n: usize) {
        self.store.lock().unwrap().page_limit = n.max(1);
    }

    /// The next requests get these HTTP status codes, each with an optional
    /// `Retry-After` in seconds, in place of an answer. Status 0 lets that
    /// request through.
    pub fn fail_next(&self, failures: &[(u16, Option<u64>)]) {
        self.store.lock().unwrap().failures.extend(failures);
    }

    /// The next requests get a 200 answer with these JSON bodies, in place
    /// of the real answers. A test sends answers in a wrong shape this way.
    pub fn answer_next(&self, bodies: &[&str]) {
        let mut s = self.store.lock().unwrap();
        s.bodies.extend(bodies.iter().map(|b| (200, b.to_string())));
    }

    /// The next request gets an answer with this 2xx status and JSON body,
    /// in place of the real answer, for example 201 for a write.
    pub fn answer_next_status(&self, status: u16, body: &str) {
        let mut s = self.store.lock().unwrap();
        s.bodies.push_back((status, body.to_string()));
    }

    /// Give no `webLink` for a message from now on, or give it again.
    pub fn hide_web_links(&self, hide: bool) {
        self.store.lock().unwrap().no_web_links = hide;
    }

    /// The `displayName` of the owner in `GET /me`.
    pub fn set_display_name(&self, name: Option<&str>) {
        self.store.lock().unwrap().display_name = name.map(String::from);
    }

    /// Each request waits this long before its answer, so that a test sees
    /// the requests that run at the same time.
    pub fn set_delay(&self, delay: Duration) {
        self.store.lock().unwrap().delay = delay;
    }

    /// The links of the answers point to this host, for example
    /// `http://127.0.0.1:1`.
    pub fn set_link_host(&self, host: &str) {
        self.store.lock().unwrap().link_host = Some(host.to_string());
    }

    /// Each request so far, as `GET /v1.0/me/...`.
    pub fn requests(&self) -> Vec<String> {
        self.store.lock().unwrap().requests.clone()
    }

    /// The most requests that ran at the same time.
    pub fn most_running(&self) -> usize {
        self.store.lock().unwrap().most_running
    }
}

fn router(store: Shared) -> Router {
    Router::new()
        .route("/v1.0/me", get(me))
        .route("/v1.0/me/outlook/masterCategories", get(categories))
        .route("/v1.0/me/mailFolders", get(top_folders))
        .route("/v1.0/me/mailFolders/{id}", get(folder))
        .route("/v1.0/me/mailFolders/{id}/childFolders", get(child_folders))
        .route("/v1.0/me/mailFolders/{id}/messages/delta", get(delta))
        .route("/v1.0/me/messages", get(by_message_id).post(create_draft))
        .route("/v1.0/me/sendMail", post(send_mail))
        .route("/v1.0/me/messages/{id}", get(message).patch(patch_message))
        .route("/v1.0/me/messages/{id}/move", post(move_to))
        .route("/v1.0/me/messages/{id}/$value", get(value))
        .layer(middleware::from_fn_with_state(store.clone(), gate))
        .with_state(store)
}

/// Log, count, check the token and the `Prefer` header, and answer with an
/// injected failure if one is queued.
async fn gate(State(s): State<Shared>, req: Request, next: Next) -> Response {
    let (failure, body, delay) = {
        let mut s = s.lock().unwrap();
        s.requests.push(format!("{} {}", req.method(), req.uri()));
        s.running += 1;
        s.most_running = s.most_running.max(s.running);
        // Status 0 lets one request through.
        let failure = s.failures.pop_front().filter(|f| f.0 != 0);
        let body = if failure.is_none() {
            s.bodies.pop_front()
        } else {
            None
        };
        (failure, body, s.delay)
    };
    if !delay.is_zero() {
        tokio::time::sleep(delay).await;
    }
    let answer = check(req.headers()).err();
    // A server that answers before it reads the request body closes the
    // connection, and the next request of the pooled connection fails at
    // transport (issue #883). So each injected answer reads the body first.
    let req = if answer.is_some() || failure.is_some() || body.is_some() {
        let (parts, b) = req.into_parts();
        let _ = axum::body::to_bytes(b, usize::MAX).await;
        Request::from_parts(parts, axum::body::Body::empty())
    } else {
        req
    };
    let response = match (answer, failure) {
        (Some(e), _) => e,
        (None, Some((status, after))) => {
            let mut r = error(
                StatusCode::from_u16(status).unwrap(),
                "Injected",
                "an injected failure",
            );
            if (300..400).contains(&status) {
                r.headers_mut().insert(
                    "Location",
                    HeaderValue::from_static("http://127.0.0.1:1/v1.0/me"),
                );
            }
            if let Some(a) = after {
                r.headers_mut().insert("Retry-After", HeaderValue::from(a));
            }
            r
        }
        (None, None) => match body {
            Some((status, b)) => (
                StatusCode::from_u16(status).unwrap(),
                [("Content-Type", "application/json")],
                b,
            )
                .into_response(),
            None => next.run(req).await,
        },
    };
    s.lock().unwrap().running -= 1;
    response
}

fn check(h: &HeaderMap) -> Result<(), Response> {
    let auth = h.get("authorization").and_then(|v| v.to_str().ok());
    if auth
        .and_then(|a| a.strip_prefix("Bearer "))
        .is_none_or(|t| t.trim().is_empty())
    {
        return Err(error(
            StatusCode::UNAUTHORIZED,
            "InvalidAuthenticationToken",
            "Access token is empty.",
        ));
    }
    let prefer = h.get("prefer").and_then(|v| v.to_str().ok()).unwrap_or("");
    if !prefer.contains("IdType=\"ImmutableId\"") {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "FakeNeedsImmutableId",
            "the fake answers only with immutable IDs",
        ));
    }
    Ok(())
}

/// A Graph error body (spec, A8).
fn error(status: StatusCode, code: &str, message: &str) -> Response {
    let body = json!({ "error": { "code": code, "message": message } });
    (status, Json(body)).into_response()
}

fn not_found() -> Response {
    error(
        StatusCode::NOT_FOUND,
        "ErrorItemNotFound",
        "The specified object was not found in the store.",
    )
}

fn base(h: &HeaderMap) -> String {
    let host = h.get("host").and_then(|v| v.to_str().ok()).unwrap_or("");
    format!("http://{host}")
}

/// The page size: the `Prefer: odata.maxpagesize` of the client, at most
/// the page limit of the fake.
fn page_size(h: &HeaderMap, limit: usize) -> usize {
    let prefer = h.get("prefer").and_then(|v| v.to_str().ok()).unwrap_or("");
    let asked = prefer
        .split(',')
        .find_map(|p| p.trim().strip_prefix("odata.maxpagesize="))
        .and_then(|n| n.parse().ok())
        .unwrap_or(PAGE_MAX);
    asked.min(limit).max(1)
}

async fn me(State(s): State<Shared>) -> Response {
    let name = s.lock().unwrap().display_name.clone();
    Json(json!({ "id": "fake-user", "mail": OWNER, "userPrincipalName": OWNER, "displayName": name }))
        .into_response()
}

/// The master list: each category of a message that is not deleted, but not
/// the names of [`FakeGraph::unlist_category`].
async fn categories(State(s): State<Shared>) -> Response {
    let s = s.lock().unwrap();
    let names: std::collections::BTreeSet<&str> = s
        .msgs
        .iter()
        .filter(|m| !m.deleted)
        .flat_map(|m| m.categories.iter().map(String::as_str))
        .filter(|c| !s.unlisted.iter().any(|u| u == c))
        .collect();
    let value: Vec<Value> = names
        .iter()
        .map(|n| json!({ "id": format!("cat-{n}"), "displayName": n, "color": "preset0" }))
        .collect();
    Json(json!({ "value": value })).into_response()
}

fn folder_json(s: &Store, f: &(&str, &str, Option<&str>, Option<&str>)) -> Value {
    let live = s.msgs.iter().filter(|m| !m.deleted && m.folder == f.0);
    let (total, unread) = live.fold((0, 0), |(t, u), m| (t + 1, u + usize::from(!m.read)));
    let children = FOLDERS.iter().filter(|c| c.2 == Some(f.0)).count();
    let mut v = json!({
        "id": f.0,
        "displayName": f.1,
        "parentFolderId": f.2.unwrap_or("F-root"),
        "childFolderCount": children,
        "totalItemCount": total,
        "unreadItemCount": unread,
    });
    if f.0 == SEARCH {
        v["@odata.type"] = "#microsoft.graph.mailSearchFolder".into();
    }
    v
}

async fn folder(State(s): State<Shared>, Path(id): Path<String>) -> Response {
    let s = s.lock().unwrap();
    match FOLDERS
        .iter()
        .find(|f| f.0 == id || f.3 == Some(id.as_str()))
    {
        Some(f) => Json(folder_json(&s, f)).into_response(),
        None => not_found(),
    }
}

async fn top_folders(
    State(s): State<Shared>,
    Query(q): Query<BTreeMap<String, String>>,
    h: HeaderMap,
) -> Response {
    folder_page(&s, None, &q, &h, "/me/mailFolders")
}

async fn child_folders(
    State(s): State<Shared>,
    Path(id): Path<String>,
    Query(q): Query<BTreeMap<String, String>>,
    h: HeaderMap,
) -> Response {
    if !FOLDERS.iter().any(|f| f.0 == id) {
        return not_found();
    }
    let path = format!("/me/mailFolders/{id}/childFolders");
    folder_page(&s, Some(&id), &q, &h, &path)
}

fn folder_page(
    s: &Shared,
    parent: Option<&str>,
    q: &BTreeMap<String, String>,
    h: &HeaderMap,
    path: &str,
) -> Response {
    let s = s.lock().unwrap();
    let top: usize = q.get("$top").and_then(|t| t.parse().ok()).unwrap_or(10);
    // The fake gives at most 2 folders in a page, so that a test reads more than one page.
    let top = top.clamp(1, 2);
    let skip: usize = q.get("$skip").and_then(|t| t.parse().ok()).unwrap_or(0);
    let hidden = q.get("includeHiddenFolders").is_some_and(|v| v == "true");
    let all: Vec<_> = FOLDERS
        .iter()
        .filter(|f| f.2 == parent && (hidden || f.0 != HIDDEN))
        .collect();
    let value: Vec<Value> = all
        .iter()
        .skip(skip)
        .take(top)
        .map(|f| folder_json(&s, f))
        .collect();
    let mut body = json!({ "value": value });
    if skip + top < all.len() {
        let rest = format!(
            "{path}?includeHiddenFolders=true&$top={top}&$skip={}",
            skip + top
        );
        body["@odata.nextLink"] = s.link(&base(h), &rest).into();
    }
    Json(body).into_response()
}

/// A delta link of the fake: `$deltatoken=<seq>`. A next link:
/// `$skiptoken=<from>.<to>.<last index>`: the round lists the changes in
/// (from, to] after the message index `last`. A first round has `from` 0
/// and lists the messages in the folder.
async fn delta(
    State(s): State<Shared>,
    Path(id): Path<String>,
    Query(q): Query<BTreeMap<String, String>>,
    h: HeaderMap,
) -> Response {
    let s = s.lock().unwrap();
    if !FOLDERS.iter().any(|f| f.0 == id) {
        return not_found();
    }
    let bad = || {
        error(
            StatusCode::BAD_REQUEST,
            "BadRequest",
            "The delta token is not valid.",
        )
    };
    let (from, to, after) = if let Some(t) = q.get("$skiptoken") {
        let p: Vec<u64> = match t.split('.').map(str::parse).collect() {
            Ok(p) => p,
            Err(_) => return bad(),
        };
        let [from, to, after] = p[..] else {
            return bad();
        };
        (from, to, Some(after as usize))
    } else if let Some(t) = q.get("$deltatoken") {
        match t.parse::<u64>() {
            Ok(from) => (from, s.seq, None),
            Err(_) => return bad(),
        }
    } else {
        (0, s.seq, None)
    };
    if from > 0 && from < s.floor {
        return error(
            StatusCode::GONE,
            "SyncStateNotFound",
            "The sync state is not found.",
        );
    }
    // The messages of the round, by index: true if the message is in the
    // folder now, false if it left the folder.
    let mut round: BTreeMap<usize, bool> = BTreeMap::new();
    for e in s.events.iter().filter(|e| e.seq > from && e.seq <= to) {
        let m = &s.msgs[e.msg];
        let here = !m.deleted && m.folder == id;
        if here {
            round.insert(e.msg, true);
        } else if from > 0 && e.from.as_deref() == Some(id.as_str()) {
            round.insert(e.msg, false);
        }
    }
    if from == 0 {
        // A first round lists the folder as it is now.
        round.retain(|_, here| *here);
    }
    let size = page_size(&h, s.page_limit);
    let start = after.map_or(0, |a| a + 1);
    let mut value = Vec::new();
    let mut last = None;
    for (&i, &here) in round.range(start..).take(size) {
        value.push(if here {
            s.message_json(i)
        } else {
            json!({ "id": message_id(i), "@removed": { "reason": "deleted" } })
        });
        last = Some(i);
    }
    let more = last.is_some_and(|l| round.range(l + 1..).next().is_some());
    let path = format!("/me/mailFolders/{id}/messages/delta");
    let mut body = json!({ "value": value });
    if more {
        let rest = format!("{path}?$skiptoken={from}.{to}.{}", last.unwrap());
        body["@odata.nextLink"] = s.link(&base(&h), &rest).into();
    } else {
        let rest = format!("{path}?$deltatoken={to}");
        body["@odata.deltaLink"] = s.link(&base(&h), &rest).into();
    }
    Json(body).into_response()
}

async fn message(State(s): State<Shared>, Path(id): Path<String>) -> Response {
    let s = s.lock().unwrap();
    match s.index(&id) {
        Some(i) => Json(s.message_json(i)).into_response(),
        None => not_found(),
    }
}

async fn value(State(s): State<Shared>, Path(id): Path<String>) -> Response {
    let s = s.lock().unwrap();
    match s.index(&id) {
        Some(i) => ([("content-type", "text/plain")], s.raw(i)).into_response(),
        None => not_found(),
    }
}

fn etag(m: &Msg) -> String {
    format!("W/\"{}\"", m.version)
}

/// The value of the first header `name` (lower case) of a MIME text.
fn header(raw: &[u8], name: &str) -> Option<String> {
    let text = String::from_utf8_lossy(raw);
    let head = text.split("\r\n\r\n").next()?;
    head.lines().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        k.trim()
            .eq_ignore_ascii_case(name)
            .then(|| v.trim().to_string())
    })
}

/// The MIME text of a `text/plain` base64 body, as Graph wants it for
/// MIME writes.
fn mime_body(h: &HeaderMap, body: &[u8]) -> Result<Vec<u8>, Response> {
    let plain = h
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/plain"));
    let text = std::str::from_utf8(body).ok();
    match text
        .filter(|_| plain)
        .and_then(|t| iris_synth::base64::decode(t.trim()))
    {
        Some(raw) => Ok(raw),
        None => Err(error(
            StatusCode::BAD_REQUEST,
            "ErrorMimeContentInvalidBase64String",
            "The MIME content is not valid base64 text/plain.",
        )),
    }
}

/// `PATCH /me/messages/{id}`: `isRead`, `flag` and `categories` (the full
/// list). An `If-Match` with another etag gets HTTP 412 and changes nothing.
async fn patch_message(
    State(s): State<Shared>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut s = s.lock().unwrap();
    let Some(i) = s.index(&id) else {
        return not_found();
    };
    if let Some(m) = h.get("if-match").and_then(|v| v.to_str().ok()) {
        if m != etag(&s.msgs[i]) {
            return error(
                StatusCode::PRECONDITION_FAILED,
                "ErrorIrresolvableConflict",
                "The send or update operation could not be performed because the change key passed in the request does not match the current change key for the item.",
            );
        }
    }
    let read = body.get("isRead").map(|v| v.as_bool());
    let flag = body.get("flag").map(|v| v["flagStatus"].as_str());
    let categories = body.get("categories").map(|v| {
        v.as_array().and_then(|a| {
            a.iter()
                .map(|c| c.as_str().map(String::from))
                .collect::<Option<Vec<_>>>()
        })
    });
    let bad = matches!(read, Some(None))
        || matches!(flag, Some(None) | Some(Some("complete")))
        || matches!(categories, Some(None));
    if bad || (read.is_none() && flag.is_none() && categories.is_none()) {
        return error(
            StatusCode::BAD_REQUEST,
            "ErrorInvalidRequest",
            "a bad PATCH body",
        );
    }
    s.touch(i);
    let m = &mut s.msgs[i];
    if let Some(Some(r)) = read {
        m.read = r;
    }
    if let Some(Some(f)) = flag {
        m.flagged = f == "flagged";
    }
    if let Some(Some(c)) = categories {
        m.categories = c;
    }
    Json(s.message_json(i)).into_response()
}

/// `POST /me/messages/{id}/move`: 201 with the moved message. The ID stays.
async fn move_to(
    State(s): State<Shared>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut s = s.lock().unwrap();
    let Some(i) = s.index(&id) else {
        return not_found();
    };
    if let Some(m) = h.get("if-match").and_then(|v| v.to_str().ok()) {
        if m != etag(&s.msgs[i]) {
            return error(
                StatusCode::PRECONDITION_FAILED,
                "ErrorIrresolvableConflict",
                "The change key does not match the current change key for the item.",
            );
        }
    }
    let to = body["destinationId"].as_str().unwrap_or("");
    let Some(f) = FOLDERS.iter().find(|f| f.0 == to || f.3 == Some(to)) else {
        return not_found();
    };
    s.touch(i);
    s.msgs[i].folder = f.0.to_string();
    (StatusCode::CREATED, Json(s.message_json(i))).into_response()
}

/// `POST /me/messages` with MIME: 201 with the new draft.
async fn create_draft(State(s): State<Shared>, h: HeaderMap, body: Bytes) -> Response {
    let raw = match mime_body(&h, &body) {
        Ok(r) => r,
        Err(e) => return e,
    };
    let mut s = s.lock().unwrap();
    let i = s.add(raw, "F-drafts", true);
    (StatusCode::CREATED, Json(s.message_json(i))).into_response()
}

/// `POST /me/sendMail` with MIME: 202 with no body. The sent copy goes to
/// Sent Items, with a new ID.
async fn send_mail(State(s): State<Shared>, h: HeaderMap, body: Bytes) -> Response {
    let raw = match mime_body(&h, &body) {
        Ok(r) => r,
        Err(e) => return e,
    };
    let mut s = s.lock().unwrap();
    s.sent.push(raw.clone());
    if s.hold_copies {
        s.late.push(raw);
    } else {
        s.copy(raw);
    }
    StatusCode::ACCEPTED.into_response()
}

/// `GET /me/messages?$filter=internetMessageId eq '<id>'`: each message of
/// the mailbox with that `Message-ID`, one in a page, so that a test reads
/// more than one page.
async fn by_message_id(
    State(s): State<Shared>,
    Query(q): Query<BTreeMap<String, String>>,
    h: HeaderMap,
) -> Response {
    let s = s.lock().unwrap();
    let skip: usize = q.get("$skip").and_then(|t| t.parse().ok()).unwrap_or(0);
    if !q.contains_key("$filter")
        && q.get("$orderby").map(String::as_str) == Some("receivedDateTime desc")
    {
        // All mail of all folders, newest first.
        let mut all: Vec<usize> = (0..s.msgs.len()).filter(|&i| !s.msgs[i].deleted).collect();
        all.sort_by_key(|&i| (std::cmp::Reverse(s.msgs[i].date), i));
        let size = page_size(&h, s.page_limit);
        let value: Vec<Value> = all
            .iter()
            .skip(skip)
            .take(size)
            .map(|&i| s.message_json(i))
            .collect();
        let mut body = json!({ "value": value });
        if skip + size < all.len() {
            let select = q.get("$select").map(String::as_str).unwrap_or("");
            let rest = format!(
                "/me/messages?$select={}&$orderby=receivedDateTime%20desc&$skip={}",
                escape(select),
                skip + size
            );
            body["@odata.nextLink"] = s.link(&base(&h), &rest).into();
        }
        return Json(body).into_response();
    }
    let filter = q.get("$filter").map(String::as_str).unwrap_or("");
    let Some(lit) = filter
        .strip_prefix("internetMessageId eq '")
        .and_then(|f| f.strip_suffix('\''))
    else {
        return error(
            StatusCode::BAD_REQUEST,
            "BadRequest",
            "the fake knows one filter",
        );
    };
    let want = lit.replace("''", "'");
    let all: Vec<usize> = (0..s.msgs.len())
        .filter(|&i| !s.msgs[i].deleted && format!("<{}>", s.msgs[i].mid) == want)
        .collect();
    let value: Vec<Value> = all
        .iter()
        .skip(skip)
        .take(1)
        .map(|&i| s.message_json(i))
        .collect();
    let mut body = json!({ "value": value });
    if skip + 1 < all.len() {
        let rest = format!("/me/messages?$filter={}&$skip={}", escape(filter), skip + 1);
        body["@odata.nextLink"] = s.link(&base(&h), &rest).into();
    }
    Json(body).into_response()
}

/// Percent-encode a query value.
fn escape(v: &str) -> String {
    v.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_are_utc_text() {
        assert_eq!(chrono_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(chrono_utc(1_767_225_600), "2026-01-01T00:00:00Z");
        assert_eq!(chrono_utc(951_782_400), "2000-02-29T00:00:00Z");
    }

    #[test]
    fn ids_go_both_ways() {
        let s = Store::new(Mailbox::new(1, 10));
        assert_eq!(s.index(&message_id(9)), Some(9));
        assert_eq!(s.index(&message_id(10)), None);
        assert_eq!(s.index("AAMk00000000"), None);
    }
}
