//! The sign-in to a mailbox from the page
//! (docs/specs/2026-12-27-sign-in-from-the-page.md): the failure list, on the
//! routes of the engine over HTTP, and the first sync of the real program.

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use iris_fakegmail::FakeGmail;
use iris_fakeimap::{Caps, FakeImap, PASSWORD, USER};
use iris_store::Store;
use iris_synth::Mailbox;
use serde_json::{json, Value};

/// Less than the 60 seconds of the schedule.
const LIMIT: Duration = Duration::from_secs(30);

struct Iris {
    addr: SocketAddr,
    bearer: String,
    store: Arc<Store>,
}

/// The routes of the real engine on a new store, with no sync.
fn iris(name: &str) -> Iris {
    // The fake IMAP server has no TLS. Each test sets the same value.
    std::env::set_var("IRIS_TEST_IMAP_PLAIN", "1");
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
    for secret in [common::CLIENT_SECRET, common::REFRESH, PASSWORD] {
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
    // The password call is for an IMAP account only.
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
