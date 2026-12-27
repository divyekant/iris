//! The sign-in to a mailbox from the page
//! (docs/specs/2026-12-27-sign-in-from-the-page.md): the failure list, on the
//! routes of the engine over HTTP, and the first sync of the real program.
//!
//! One fake provider serves all tests. The code of a redirect is
//! `<what>.<address>`: `what` says how the token endpoint answers, and the
//! access token is the address, which the fake mail API gives back. So the
//! tests share no state, also when they run at the same time.

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Barrier, Mutex, OnceLock};
use std::time::{Duration, Instant};

use iris_fakegmail::FakeGmail;
use iris_fakeimap::{Caps, FakeImap, PASSWORD, USER};
use iris_store::Store;
use iris_synth::Mailbox;
use serde_json::{json, Value};

const APP: &str = "11111111-2222-3333-4444-555555555555";
/// Less than the 60 seconds of the schedule.
const LIMIT: Duration = Duration::from_secs(30);

/// The forms of the token requests that carried a code.
static CALLS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Reads one request: the first line and the headers, and the body.
fn request(s: &mut BufReader<TcpStream>) -> (String, String) {
    let (mut head, mut length) = (String::new(), 0);
    loop {
        let mut line = String::new();
        if s.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
            break;
        }
        if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            length = v.trim().parse().unwrap();
        }
        head.push_str(&line);
    }
    let mut body = vec![0; length];
    s.read_exact(&mut body).unwrap();
    (head, String::from_utf8(body).unwrap())
}

/// The fake provider: the token endpoint, Gmail and Graph. `None` closes the
/// connection with no answer.
fn provider(head: &str, body: &str) -> Option<(u16, Value)> {
    if head.starts_with("POST /token") {
        let code = body.split('&').find_map(|p| p.strip_prefix("code="));
        let Some(code) = code else {
            return Some((400, json!({ "error": "invalid_grant" })));
        };
        CALLS.lock().unwrap().push(body.to_string());
        let code = code.replace("%40", "@");
        let (what, address) = code.split_once('.').unwrap();
        let scope = match what {
            "write" => iris_auth::WRITE_SCOPE,
            "outlook" => iris_auth::MICROSOFT_SCOPE,
            "noscope" => "openid",
            _ => iris_auth::SCOPE,
        };
        return match what {
            "refused" => Some((400, json!({ "error": "invalid_grant" }))),
            "drop" => None,
            _ => {
                if what == "slow" {
                    std::thread::sleep(Duration::from_millis(700));
                }
                let mut v = json!({
                    "access_token": address, "expires_in": 3600, "scope": scope,
                    "refresh_token": format!("secret-refresh-{address}"),
                });
                if what == "testing" {
                    v["refresh_token_expires_in"] = json!(604_800);
                }
                Some((200, v))
            }
        };
    }
    let address = head
        .lines()
        .find_map(|l| {
            l.to_ascii_lowercase()
                .strip_prefix("authorization: bearer ")
                .map(str::to_string)
        })
        .unwrap_or_default();
    if address == "off@example.com" {
        let reason = json!([{ "reason": "accessNotConfigured" }]);
        return Some((
            403,
            json!({ "error": { "code": 403, "message": "off", "errors": reason } }),
        ));
    }
    Some((
        200,
        json!({
            "emailAddress": address, "messagesTotal": 0, "threadsTotal": 0, "historyId": "1",
            "mail": address, "userPrincipalName": address, "id": "u",
        }),
    ))
}

/// Starts the fake provider one time, and points this process to it.
fn fakes() {
    static ONE: OnceLock<()> = OnceLock::new();
    ONE.get_or_init(|| {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", l.local_addr().unwrap());
        std::env::set_var("IRIS_TEST_TOKEN_URI", format!("{url}/token"));
        std::env::set_var("IRIS_TEST_GMAIL_URL", format!("{url}/gmail/v1"));
        std::env::set_var("IRIS_TEST_GRAPH_URL", format!("{url}/v1.0"));
        std::env::set_var("IRIS_TEST_IMAP_PLAIN", "1");
        std::thread::spawn(move || {
            for s in l.incoming() {
                std::thread::spawn(move || {
                    let mut s = BufReader::new(s.unwrap());
                    let (head, body) = request(&mut s);
                    let Some((status, v)) = provider(&head, &body) else {
                        return;
                    };
                    let v = v.to_string();
                    let _ = write!(
                        s.get_mut(),
                        "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{v}",
                        v.len()
                    );
                });
            }
        });
    });
}

struct Iris {
    addr: SocketAddr,
    bearer: String,
    store: Arc<Store>,
}

/// The routes of the real engine on a new store, with no sync.
fn iris(name: &str) -> Iris {
    fakes();
    let store = Arc::new(Store::open(&common::data_dir(&format!("page-{name}"))).unwrap());
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let l = rt
        .block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))
        .unwrap();
    let addr = l.local_addr().unwrap();
    let auth = Arc::new(iris_api::Auth::new(addr).unwrap());
    let bearer = auth.bearer();
    let app = iris::app(store.clone(), auth);
    std::thread::spawn(move || rt.block_on(async { axum::serve(l, app).await }));
    Iris {
        addr,
        bearer,
        store,
    }
}

/// One request. Gives the status, the head and the body of the answer.
fn http(addr: SocketAddr, line: &str, headers: &str, body: &str) -> (u16, String, String) {
    let mut s = TcpStream::connect(addr).unwrap();
    s.set_read_timeout(Some(LIMIT)).unwrap();
    write!(
        s,
        "{line} HTTP/1.1\r\n{headers}content-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut answer = String::new();
    s.read_to_string(&mut answer).unwrap();
    // No answer holds a secret, in any test.
    for secret in [
        "secret-refresh",
        common::CLIENT_SECRET,
        common::REFRESH,
        PASSWORD,
    ] {
        assert!(!answer.contains(secret), "{line}: {answer}");
    }
    let (head, body) = answer.split_once("\r\n\r\n").unwrap();
    let status = head.split(' ').nth(1).unwrap().parse().unwrap();
    (status, head.to_ascii_lowercase(), body.to_string())
}

impl Iris {
    fn call(&self, line: &str, body: Value) -> (u16, Value) {
        let headers = format!("host: {}\r\nauthorization: {}\r\n", self.addr, self.bearer);
        let body = if body.is_null() {
            String::new()
        } else {
            body.to_string()
        };
        let (status, _, body) = http(self.addr, line, &headers, &body);
        (status, serde_json::from_str(&body).unwrap_or(Value::Null))
    }

    /// Starts a sign-in: its ID, and the query of the address to open.
    fn start(&self, body: Value) -> SignIn {
        let (status, v) = self.call("POST /api/sign-ins", body);
        assert_eq!(status, 200, "{v}");
        let url = v["url"].as_str().unwrap().to_string();
        let param = |name: &str| {
            let text = url
                .split(['?', '&'])
                .find_map(|p| p.strip_prefix(&format!("{name}=")))
                .unwrap_or_default();
            text.replace("%3A", ":")
                .replace("%2F", "/")
                .replace("%40", "@")
        };
        SignIn {
            id: v["id"].as_str().unwrap().into(),
            state: param("state"),
            redirect: param("redirect_uri"),
            scope: param("scope"),
            hint: param("login_hint"),
        }
    }

    fn gmail(&self) -> SignIn {
        self.start(json!({ "provider": "gmail", "client": common::client_json() }))
    }

    /// The browser comes back from the provider.
    fn back(&self, query: &str) -> (u16, String, String) {
        let host = format!("host: {}\r\n", self.addr);
        http(
            self.addr,
            &format!("GET /oauth/callback?{query}"),
            &host,
            "",
        )
    }

    fn state(&self, id: &str) -> Value {
        let (status, v) = self.call(&format!("GET /api/sign-ins/{id}"), Value::Null);
        assert_eq!(status, 200, "{v}");
        v
    }

    /// `(id, address, state, sealed)` of each account.
    fn accounts(&self) -> Vec<(i64, String, String, Vec<u8>)> {
        self.store
            .read(|c| {
                let mut st = c.prepare(
                    "SELECT id, address, coalesce(state, ''), coalesce(token, x'') FROM account ORDER BY id",
                )?;
                let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
                Ok(rows.collect::<Result<_, _>>()?)
            })
            .unwrap()
    }

    /// Adds a Gmail account through the page. Gives its row ID.
    fn add(&self, what: &str, address: &str) -> i64 {
        let s = self.gmail();
        self.back(&s.good(what, address));
        let v = self.state(&s.id);
        assert_eq!(v["state"], "done", "{v}");
        v["account"].as_i64().unwrap()
    }
}

struct SignIn {
    id: String,
    state: String,
    redirect: String,
    scope: String,
    hint: String,
}

impl SignIn {
    fn good(&self, what: &str, address: &str) -> String {
        format!("state={}&code={what}.{address}&scope=x", self.state)
    }
}

/// How often a code went to the token endpoint.
fn exchanges(code: &str) -> usize {
    let code = format!("code={}&", code.replace('@', "%40"));
    CALLS
        .lock()
        .unwrap()
        .iter()
        .filter(|c| c.contains(&code))
        .count()
}

#[test]
fn a_new_account_needs_only_the_calls_of_the_page() {
    let i = iris("new");
    let s = i.gmail();
    assert_eq!(s.redirect, format!("http://{}/oauth/callback", i.addr));
    assert_eq!(s.scope, iris_auth::SCOPE);
    assert_eq!(i.state(&s.id)["state"], "waits");
    let (status, head, page) = i.back(&s.good("testing", "new@example.com"));
    assert_eq!(status, 200, "{page}");
    assert!(
        page.contains("Iris is connected to new@example.com."),
        "{page}"
    );
    assert!(
        !page.contains("<script") && !page.contains(&s.state),
        "{page}"
    );
    for h in [
        "cache-control: no-store",
        "referrer-policy: no-referrer",
        "x-content-type-options: nosniff",
        "content-security-policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    ] {
        assert!(head.contains(h), "{h}: {head}");
    }
    let v = i.state(&s.id);
    let row = &i.accounts()[0];
    assert_eq!(
        (v["state"].as_str(), v["account"].as_i64()),
        (Some("done"), Some(row.0))
    );
    assert_eq!(
        (v["address"].as_str(), v["testing"].as_bool()),
        (Some("new@example.com"), Some(true))
    );
    assert_eq!(
        (row.1.as_str(), row.2.as_str()),
        ("new@example.com", "read_only")
    );
    // A reload of the page exchanges nothing again.
    let (status, _, again) = i.back(&s.good("testing", "new@example.com"));
    assert_eq!((status, again), (200, page));
    assert_eq!(exchanges("testing.new@example.com"), 1);
}

#[test]
fn an_outlook_account_comes_back_to_localhost() {
    let i = iris("outlook");
    let s = i.start(json!({ "provider": "outlook", "client_id": APP }));
    assert_eq!(
        s.redirect,
        format!("http://localhost:{}/oauth/callback", i.addr.port())
    );
    let host = format!("host: localhost:{}\r\n", i.addr.port());
    let line = format!(
        "GET /oauth/callback?{}",
        s.good("outlook", "dana@example.org")
    );
    assert_eq!(http(i.addr, &line, &host, "").0, 200);
    let v = i.state(&s.id);
    assert_eq!(
        (v["state"].as_str(), v["provider"].as_str()),
        (Some("done"), Some("outlook")),
        "{v}"
    );
    // Its sign-in again uses the same app, with the address as a hint.
    let again = i.start(json!({ "account": v["account"] }));
    assert_eq!(again.hint, "dana@example.org");
}

/// No query but the right one changes a sign-in: random changes of a good
/// query, with a fixed seed.
#[test]
fn a_wrong_state_changes_nothing() {
    let i = iris("state");
    let s = i.gmail();
    let good = s.good("read", "x@example.com");
    let mut seed = 0x9e37_79b9_u32;
    let mut next = |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed as usize % n
    };
    let mut bad = vec![
        String::new(),
        "code=read.x@example.com".into(),
        format!("state={}", s.state),
        format!("state={0}&state={0}x&code=read.x@example.com", s.state),
        format!("state=x&{good}"),
        format!("state=&{}", &good[6..]),
        format!("{good}&code=read.y@example.com"),
        format!("{good}&error=access_denied"),
        format!("state={}&code=", s.state),
        format!("state={}&error=", s.state),
        format!("{good}&pad={}", "x".repeat(8 * 1024)),
    ];
    let state = good.find('&').unwrap();
    for _ in 0..150 {
        let mut q = good.clone().into_bytes();
        // One change in the value of the state: another letter, or one less.
        let at = 6 + next(state - 6);
        match next(2) {
            0 => drop(q.remove(at)),
            _ => q[at] = if q[at] == b'A' { b'B' } else { b'A' },
        }
        bad.push(String::from_utf8(q).unwrap());
    }
    for q in &bad {
        let (status, _, page) = i.back(q);
        assert_eq!(status, 400, "{q}: {page}");
    }
    assert_eq!(i.state(&s.id)["state"], "waits");
    assert!(i.accounts().is_empty());
    // Another host never reaches the sign-in.
    let line = format!("GET /oauth/callback?{good}");
    for host in ["host: evil.example\r\n", ""] {
        let status = http(i.addr, &line, host, "").0;
        assert!([400, 403].contains(&status), "{host}: {status}");
    }
    // A refusal has the headers of each answer too.
    let own = format!("host: {}\r\n", i.addr);
    for (line, host, status) in [
        (line.as_str(), "host: evil.example\r\n", 403),
        ("POST /oauth/callback", own.as_str(), 405),
        ("GET /oauth/callback", own.as_str(), 400),
    ] {
        let (got, headers, _) = http(i.addr, line, host, "");
        let headers = headers.to_lowercase();
        assert_eq!(got, status, "{line}");
        assert!(headers.contains("cache-control: no-store"), "{headers}");
        assert!(
            headers.contains("x-content-type-options: nosniff"),
            "{headers}"
        );
    }
    assert_eq!(i.state(&s.id)["state"], "waits");
    // And each call needs the bearer token.
    let host = format!("host: {}\r\n", i.addr);
    for line in [
        "POST /api/sign-ins".to_string(),
        format!("GET /api/sign-ins/{}", s.id),
        format!("POST /api/sign-ins/{}/answer", s.id),
        format!("POST /api/sign-ins/{}/cancel", s.id),
        "POST /api/accounts/imap".into(),
        "POST /api/accounts/1/password".into(),
    ] {
        assert_eq!(http(i.addr, &line, &host, "{}").0, 401, "{line}");
    }
    assert_eq!(i.back(&good).0, 200);
    assert_eq!(i.state(&s.id)["state"], "done");
}

/// Each way to fail saves nothing, says why, and can start again with no
/// file.
#[test]
fn a_sign_in_that_fails_saves_nothing() {
    let i = iris("fails");
    let cases = [
        ("error=access_denied", "you did not agree"),
        ("error=%3Cb%3Eserver_error", "Google stopped the sign-in"),
        ("code=refused.f@example.com", "too old or was used before"),
        ("code=drop.f@example.com", "no clear answer"),
        ("code=noscope.f@example.com", "did not get read access"),
        ("code=read.off@example.com", "The Gmail API is off"),
    ];
    let mut s = i.gmail();
    for (answer, text) in cases {
        let (status, _, page) = i.back(&format!("state={}&{answer}", s.state));
        assert_eq!(status, 200);
        assert!(
            page.contains(text) && !page.contains("<b>"),
            "{answer}: {page}"
        );
        let v = i.state(&s.id);
        assert_eq!(v["state"], "failed", "{answer}: {v}");
        assert!(v["why"].as_str().unwrap().contains(text), "{answer}: {v}");
        assert!(i.accounts().is_empty(), "{answer}");
        let next = i.start(json!({ "again": s.id }));
        assert!(next.state != s.state && next.id != s.id);
        s = next;
    }
    // Iris never sends a code a second time.
    assert_eq!(exchanges("drop.f@example.com"), 1);
    i.back(&s.good("read", "f@example.com"));
    assert_eq!(i.state(&s.id)["state"], "done");
    let (status, _) = i.call("POST /api/sign-ins", json!({ "again": s.id }));
    assert_eq!(status, 409, "it did not fail");
}

#[test]
fn a_body_that_is_not_one_of_the_forms_is_refused() {
    let i = iris("body");
    let file = common::client_json();
    for body in [
        json!({}),
        json!([]),
        json!({ "provider": "gmail" }),
        json!({ "provider": "imap", "client": file }),
        json!({ "provider": "gmail", "client": file, "account": 1 }),
        json!({ "provider": "gmail", "client": file, "typo": 1 }),
        json!({ "provider": "gmail", "client": "secret-refresh is no client" }),
        json!({ "provider": "gmail", "client": r#"{"web":{}}"# }),
        json!({ "provider": "outlook", "client_id": "secret-refresh" }),
        json!({ "provider": "outlook", "client_id": APP, "tenant": "evil.example/x" }),
        json!({ "account": 1, "again": "x" }),
    ] {
        let (status, v) = i.call("POST /api/sign-ins", body.clone());
        assert_eq!(status, 400, "{body}: {v}");
        assert!(v["error"].is_string(), "{body}: {v}");
    }
    let big = json!({ "provider": "gmail", "client": "x".repeat(64 * 1024) });
    assert_eq!(i.call("POST /api/sign-ins", big).0, 413);
    assert_eq!(i.call("POST /api/sign-ins", json!({ "account": 1 })).0, 409);
    assert_eq!(i.call("POST /api/sign-ins", json!({ "again": "x" })).0, 404);
    assert_eq!(i.call("GET /api/sign-ins/x", Value::Null).0, 404);
}

/// One answer is used one time: two redirects at the same time, and the paste
/// with the redirect.
#[test]
fn one_answer_is_exchanged_one_time() {
    let i = iris("twice");
    let s = i.gmail();
    let start = Barrier::new(3);
    std::thread::scope(|t| {
        for paste in [false, false, true] {
            let (i, s, start) = (&i, &s, &start);
            t.spawn(move || {
                let q = s.good("slow", "two@example.com");
                start.wait();
                if paste {
                    let address = format!("{}?{q}", s.redirect);
                    let line = format!("POST /api/sign-ins/{}/answer", s.id);
                    let (status, v) = i.call(&line, json!({ "address": address }));
                    assert_eq!(status, 200, "{v}");
                    assert!(
                        ["checks", "done"].contains(&v["state"].as_str().unwrap()),
                        "{v}"
                    );
                } else {
                    let (status, _, page) = i.back(&q);
                    assert_eq!(status, 200, "{page}");
                }
            });
        }
    });
    assert_eq!(exchanges("slow.two@example.com"), 1);
    assert_eq!(i.state(&s.id)["state"], "done");
    assert_eq!(i.accounts().len(), 1);
}

#[test]
fn a_pasted_address_is_for_its_own_sign_in() {
    let i = iris("paste");
    let (a, b) = (i.gmail(), i.gmail());
    let line = format!("POST /api/sign-ins/{}/answer", a.id);
    let of = |s: &SignIn| format!("{}?{}", s.redirect, s.good("read", "p@example.com"));
    for bad in [
        "".to_string(),
        a.redirect.clone(),
        "https://example.com/?a=b".into(),
        of(&b),
    ] {
        assert_eq!(i.call(&line, json!({ "address": bad })).0, 400, "{bad}");
    }
    assert_eq!(
        (&i.state(&a.id)["state"], &i.state(&b.id)["state"]),
        (&json!("waits"), &json!("waits"))
    );
    let (status, v) = i.call(&line, json!({ "address": format!(" {}\n", of(&a)) }));
    assert_eq!((status, v["state"].as_str()), (200, Some("done")), "{v}");
    // A cancel ends a sign-in that waits, and no other.
    assert_eq!(
        i.call(&format!("POST /api/sign-ins/{}/cancel", a.id), Value::Null)
            .0,
        409
    );
    assert_eq!(
        i.call(&format!("POST /api/sign-ins/{}/cancel", b.id), Value::Null)
            .0,
        200
    );
    assert_eq!(i.back(&b.good("read", "q@example.com")).0, 400);
    assert_eq!(i.accounts().len(), 1);
}

#[test]
fn a_new_account_never_changes_an_account_that_is_there() {
    let i = iris("there");
    let id = i.add("read", "t@example.com");
    let before = i.accounts();
    let s = i.start(json!({ "provider": "gmail", "client": common::client_json(), "write": true }));
    assert_eq!(s.scope, iris_auth::WRITE_SCOPE);
    let (_, _, page) = i.back(&s.good("write", "t@example.com"));
    assert!(
        page.contains("Iris has the account t@example.com already."),
        "{page}"
    );
    let v = i.state(&s.id);
    assert_eq!(
        (v["state"].as_str(), v["account"].as_i64()),
        (Some("failed"), Some(id))
    );
    assert_eq!(i.accounts(), before);

    // Two sign-ins for one new mailbox at the same time make one account.
    let two = [i.gmail(), i.gmail()];
    let start = Barrier::new(2);
    std::thread::scope(|t| {
        for s in &two {
            let (i, start) = (&i, &start);
            t.spawn(move || {
                start.wait();
                i.back(&s.good("slow", "race@example.com"));
            });
        }
    });
    let ends: Vec<Value> = two.iter().map(|s| i.state(&s.id)).collect();
    let made = i.accounts().last().unwrap().0;
    assert_eq!(i.accounts().len(), 2);
    assert_eq!(
        ends.iter().filter(|v| v["state"] == "done").count(),
        1,
        "{ends:?}"
    );
    assert!(ends.iter().all(|v| v["account"] == made), "{ends:?}");
}

#[test]
fn a_sign_in_again_keeps_the_client_the_access_and_the_mailbox() {
    let i = iris("again");
    let id = i.add("read", "a@example.com");
    let read = i.start(json!({ "account": id }));
    assert_eq!(
        (read.scope.as_str(), read.hint.as_str()),
        (iris_auth::SCOPE, "a@example.com")
    );
    // A page that opens two times has one sign-in.
    assert_eq!(i.start(json!({ "account": id })).id, read.id);
    let write = i.start(json!({ "account": id, "write": true }));
    assert_ne!(write.id, read.id);
    assert_eq!(write.scope, iris_auth::WRITE_SCOPE);

    // Another mailbox: nothing changes.
    let before = i.accounts();
    i.back(&write.good("write", "b@example.com"));
    let v = i.state(&write.id);
    assert_eq!(
        v["why"],
        "You signed in as b@example.com. This account is a@example.com."
    );
    assert_eq!(i.accounts(), before);

    let write = i.start(json!({ "again": write.id }));
    i.back(&write.good("write", "A@example.com"));
    assert_eq!(i.state(&write.id)["state"], "done");
    let after = i.accounts();
    assert_eq!(
        (after.len(), after[0].0, after[0].2.as_str()),
        (1, id, "ok")
    );
    // The older sign-in ends now. It has read access only, so it changes nothing.
    i.back(&read.good("read", "a@example.com"));
    let v = i.state(&read.id);
    assert_eq!((&v["state"], &v["account"]), (&json!("failed"), &json!(id)));
    assert!(v["why"].as_str().unwrap().contains("that sign-in stays"));
    assert_eq!(i.accounts(), after);
    // The other order: the sign-in with write access ends last, and counts.
    let other = i.add("read", "o@example.com");
    let read = i.start(json!({ "account": other }));
    let write = i.start(json!({ "account": other, "write": true }));
    for (s, access, state) in [(&read, "read", "read_only"), (&write, "write", "ok")] {
        i.back(&s.good(access, "o@example.com"));
        assert_eq!(i.state(&s.id)["state"], "done");
        assert_eq!(i.accounts()[1].2, state);
    }
    // From now on, a sign-in again asks for write access with no word.
    let next = i.start(json!({ "account": id }));
    assert_eq!(next.scope, iris_auth::WRITE_SCOPE);

    // The command saved another sign-in in the meantime: the last one counts.
    i.store
        .renew_account_secret(id, b"of the command", "ok")
        .unwrap();
    i.back(&next.good("write", "a@example.com"));
    assert_eq!(i.state(&next.id)["state"], "done");
    assert!(i.accounts()[0].3 != b"of the command");
}

#[test]
fn a_removed_account_does_not_come_back() {
    let i = iris("removed");
    let id = i.add("read", "r@example.com");
    let s = i.start(json!({ "account": id }));
    i.store
        .write(|tx| {
            tx.execute(
                "UPDATE account SET state = 'removing', token = NULL WHERE id = ?1",
                [id],
            )?;
            Ok(())
        })
        .unwrap();
    i.back(&s.good("read", "r@example.com"));
    let v = i.state(&s.id);
    assert!(
        v["why"].as_str().unwrap().contains("not in Iris any more"),
        "{v}"
    );
    let row = &i.accounts()[0];
    assert_eq!((row.2.as_str(), row.3.len()), ("removing", 0));
}

#[test]
fn an_imap_account_needs_only_the_calls_of_the_page() {
    let i = iris("imap");
    let fake = FakeImap::start(Caps::ALL);
    let port = fake.addr().port();
    let add = |address: &str, port: u16, password: &str| {
        let body = json!({
            "address": address, "host": "127.0.0.1", "port": port, "user": USER, "password": password,
        });
        i.call("POST /api/accounts/imap", body)
    };
    for (address, port, password, status, text) in [
        ("no address", port, PASSWORD, 400, "is not a mail address"),
        (
            "me@example.org!",
            port,
            PASSWORD,
            400,
            "is not a mail address",
        ),
        ("me@example.org", port, "", 400, "give the password"),
        (
            "me@example.org",
            port,
            "wrong",
            400,
            "refused the user name or the password",
        ),
        // Port 1 has no server.
        (
            "me@example.org",
            1,
            PASSWORD,
            502,
            "cannot reach this server",
        ),
    ] {
        let (got, v) = add(address, port, password);
        assert_eq!(got, status, "{v}");
        assert!(v["error"].as_str().unwrap().contains(text), "{v}");
        assert!(i.accounts().is_empty());
    }
    let (status, v) = add("me@example.org", port, PASSWORD);
    assert_eq!(
        (status, v["address"].as_str()),
        (200, Some("me@example.org")),
        "{v}"
    );
    let id = v["account"].as_i64().unwrap();
    let before = i.accounts();
    // A lost answer: the second press names the account, and changes nothing.
    // It does so also when the server does not answer or refuses the password now.
    for (port, password) in [(port, PASSWORD), (1, PASSWORD), (port, "wrong")] {
        let (status, v) = add("ME@example.org", port, password);
        assert_eq!((status, v["account"].as_i64()), (409, Some(id)), "{v}");
        assert_eq!(i.accounts(), before);
    }

    let line = format!("POST /api/accounts/{id}/password");
    assert_eq!(i.call(&line, json!({ "password": "wrong" })).0, 400);
    assert_eq!(i.accounts(), before);
    let (status, v) = i.call(&line, json!({ "password": PASSWORD }));
    assert_eq!((status, v["account"].as_i64()), (200, Some(id)), "{v}");
    assert_ne!(i.accounts()[0].3, before[0].3, "a new seal");
    // The password call is for IMAP only, and the sign-in for the others.
    assert_eq!(
        i.call("POST /api/sign-ins", json!({ "account": id })).0,
        409
    );
    assert_eq!(
        i.call("POST /api/accounts/99/password", json!({ "password": "x" }))
            .0,
        409
    );

    // An error of the store is no conflict: no account has the address.
    let run = |sql: &str| i.store.write(|tx| Ok(tx.execute_batch(sql)?)).unwrap();
    let before = i.accounts();
    for event in ["INSERT", "UPDATE"] {
        run(&format!(
            "CREATE TRIGGER no_{event} BEFORE {event} ON account
             BEGIN SELECT RAISE(ABORT, 'the disk is full'); END"
        ));
    }
    let new = add("new@example.org", port, PASSWORD);
    for (status, v) in [new, i.call(&line, json!({ "password": PASSWORD }))] {
        assert_eq!((status, &v["account"]), (500, &Value::Null), "{v}");
        assert!(
            v["error"].as_str().unwrap().contains("could not save"),
            "{v}"
        );
    }
    run("DROP TRIGGER no_INSERT; DROP TRIGGER no_UPDATE");
    assert_eq!(i.accounts(), before);
    // The state of an account is a conflict.
    run("INSERT INTO account(provider, address, state) VALUES ('imap', 'old@example.org', 'removing')");
    let (status, v) = add("old@example.org", port, PASSWORD);
    assert_eq!(status, 409, "{v}");
    assert!(
        v["error"].as_str().unwrap().contains("still deletes"),
        "{v}"
    );

    // One check at a time: a server that says nothing holds the first one.
    let quiet = TcpListener::bind("127.0.0.1:0").unwrap();
    let quiet_port = quiet.local_addr().unwrap().port();
    std::thread::scope(|t| {
        let first = t.spawn(|| add("q@example.org", quiet_port, PASSWORD));
        let (held, _) = quiet.accept().unwrap();
        assert_eq!(add("z@example.org", port, PASSWORD).0, 409);
        drop(held);
        assert_eq!(first.join().unwrap().0, 502);
    });
}

/// The real program on the data folder `dir`, with a fake Gmail. A test that
/// fails must not leave the program behind.
struct Program {
    child: std::process::Child,
    log: BufReader<std::process::ChildStderr>,
    /// The lines of the log up to the sign-in address.
    seen: String,
    page: Iris,
}

impl Drop for Program {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Program {
    fn start(dir: &Path, gmail: &str, tokens: &str) -> Program {
        let mut child = Command::new(env!("CARGO_BIN_EXE_iris"))
            .args(["serve", "--addr", "127.0.0.1:0", "--data"])
            .arg(dir)
            .env("IRIS_TEST_GMAIL_URL", gmail)
            .env("IRIS_TEST_TOKEN_URI", tokens)
            // The fake IMAP server has no TLS.
            .env("IRIS_TEST_IMAP_PLAIN", "1")
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut log = BufReader::new(child.stderr.take().unwrap());
        let mut seen = String::new();
        let code = loop {
            let mut line = String::new();
            let n = log.read_line(&mut line).unwrap();
            seen.push_str(&line);
            if n == 0 {
                let _ = child.wait();
                panic!("the program ended: {seen}");
            }
            if let Some((_, code)) = line.trim().split_once("#code=") {
                break code.to_string();
            }
        };
        let addr = seen.lines().next().unwrap().rsplit("http://").next();
        let addr: SocketAddr = addr.unwrap().parse().unwrap();
        let body = json!({ "code": code }).to_string();
        let host = format!("host: {addr}\r\n");
        let (_, _, v) = http(addr, "POST /api/session", &host, &body);
        let v: Value = serde_json::from_str(&v).unwrap();
        Program {
            child,
            log,
            seen,
            page: Iris {
                addr,
                bearer: format!("Bearer {}", v["token"].as_str().unwrap()),
                store: Arc::new(Store::open(dir).unwrap()),
            },
        }
    }

    /// Ends the program. Gives its complete log.
    fn end(mut self) -> String {
        let _ = self.child.kill();
        let mut all = std::mem::take(&mut self.seen);
        self.log.read_to_string(&mut all).unwrap();
        all
    }

    /// Waits until the engine has `n` mails of the owner.
    fn wait_for_mail(&self, n: i64) {
        until("the mail comes", || {
            let (_, v) = self.page.call("GET /api/status", Value::Null);
            v["accounts"][0]["address"] == "owner@example.com" && v["messages"]["fetched"] == n
        });
    }
}

/// Waits until `done`, for less than one turn of the schedule (60 seconds).
fn until(what: &str, done: impl Fn() -> bool) {
    let end = Instant::now() + LIMIT;
    while !done() {
        assert!(Instant::now() < end, "too late: {what}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// The first sync after a sign-in comes at once, not at the next turn of the
/// schedule: for a new account, for an account that waits, and for a sign-in
/// that comes while a sync runs.
#[test]
fn the_program_syncs_at_once_after_a_sign_in() {
    let fake = FakeGmail::start(Mailbox::new(7, 5)).unwrap();
    let tokens = common::token_server();
    let dir = common::data_dir("page-wake");
    let p = Program::start(&dir, &fake.base_url(), &tokens.uri);
    let store = p.page.store.clone();
    let gmail = common::gmail(fake.base_url());
    // The program looked for accounts at its start, and waits now.
    std::thread::sleep(Duration::from_secs(2));
    let id = common::add_account(&store, &gmail);
    p.wait_for_mail(5);

    std::thread::sleep(Duration::from_secs(3));
    let raw = b"From: Dana <dana@example.com>\r\nTo: owner@example.com\r\nSubject: One more\r\nMessage-ID: <one-more@example.com>\r\n\r\nHello\r\n";
    fake.add_message(raw, &["INBOX"]);
    assert_eq!(common::add_account(&store, &gmail), id);
    p.wait_for_mail(6);

    // During a sync with the old sign-in: the apply step after it reads the
    // new one, and the next sync still comes at once.
    let syncs = || {
        let all = fake.requests();
        all.iter().filter(|r| r.contains("/history?")).count()
    };
    let before = syncs();
    // The fake answers one request at a time, so this sign-in goes straight
    // into the store: the same grant with a new seal.
    let renew = {
        let store = store.clone();
        move || {
            let sealed: Vec<u8> = store
                .read(|c| {
                    let sql = "SELECT token FROM account WHERE id = ?1";
                    Ok(c.query_row(sql, [id], |r| r.get(0))?)
                })
                .unwrap();
            let sealed = store.seal(&store.unseal(&sealed).unwrap()).unwrap();
            assert!(store.renew_account_secret(id, &sealed, "ok").unwrap());
        }
    };
    fake.before_next_matching("/history?", renew);
    common::add_account(&store, &gmail);
    until("two syncs", || syncs() >= before + 2);
    // Nothing signs in now, so the schedule waits its full time.
    std::thread::sleep(Duration::from_secs(4));
    assert_eq!(syncs(), before + 2);
    let log = p.end();
    for secret in [common::REFRESH, common::CLIENT_SECRET] {
        assert!(!log.contains(secret), "{log}");
    }
}

/// A new password never meets the connection of the old one: the engine opens
/// a new connection at once, and not when the server closes the old one.
#[test]
fn a_new_password_starts_a_new_connection() {
    let fake = FakeImap::start(Caps::ALL);
    let dir = common::data_dir("page-password");
    let p = Program::start(&dir, "http://127.0.0.1:1", "http://127.0.0.1:1");
    let logins = || {
        let all = fake.commands();
        all.iter()
            .filter(|c| c.contains("AUTHENTICATE") || c.contains("LOGIN"))
            .count()
    };
    let body = json!({
        "address": "me@example.org", "host": "127.0.0.1", "port": fake.addr().port(),
        "user": USER, "password": PASSWORD,
    });
    let (status, v) = p.page.call("POST /api/accounts/imap", body);
    assert_eq!(status, 200, "{v}");
    // One connection of the check, and one of the sync.
    until("the first sync", || logins() == 2);
    std::thread::sleep(Duration::from_secs(3));
    assert_eq!(logins(), 2, "{:?}", fake.commands());
    let line = format!("POST /api/accounts/{}/password", v["account"]);
    let (status, v) = p.page.call(&line, json!({ "password": PASSWORD }));
    assert_eq!(status, 200, "{v}");
    until("a new connection", || logins() == 4);
    std::thread::sleep(Duration::from_secs(3));
    assert_eq!(logins(), 4, "{:?}", fake.commands());
    assert!(!p.end().contains(PASSWORD));
}

/// A sign-in with only calls of the page: the mail comes, and the log of the
/// engine holds no secret.
#[test]
fn the_program_copies_the_mail_after_a_sign_in_in_the_page() {
    let fake = FakeGmail::start(Mailbox::new(7, 5)).unwrap();
    let tokens = common::token_server();
    let dir = common::data_dir("page-program");
    let p = Program::start(&dir, &fake.base_url(), &tokens.uri);
    let s = p.page.gmail();
    let (status, _, page) = p.page.back(&format!("state={}&code=fake-code", s.state));
    assert_eq!(status, 200, "{page}");
    p.wait_for_mail(5);
    let log = p.end();
    for secret in [
        common::REFRESH,
        common::CLIENT_SECRET,
        "fake-code",
        s.state.as_str(),
    ] {
        assert!(!log.contains(secret), "{log}");
    }
}
