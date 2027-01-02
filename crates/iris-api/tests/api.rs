//! Tests of the local API on a store filled from the synthetic mailbox.

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use axum::body::{to_bytes, Body};
use axum::http::{header, Request, StatusCode};
use iris_api::Auth;
use iris_store::{Body as Text, Header, NewMessage, Store};
use iris_synth::{Mailbox, Sender};
use serde_json::{json, Value};
use tower::ServiceExt;

const COUNT: usize = 120;
/// 2026-11-16T00:00:00Z: later than each synthetic message.
const NOW: i64 = 1_794_787_200_000;

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn temp(name: &str) -> TempDir {
    let dir = std::env::temp_dir().join(format!("iris-api-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    TempDir(dir)
}

/// The value of one header of a raw synthetic message, unfolded.
fn field(head: &str, name: &str) -> Option<String> {
    head.split("\r\n")
        .find_map(|l| l.strip_prefix(name)?.strip_prefix(": "))
        .map(str::to_string)
}

/// `"Name" <addr>` to (name, addr).
fn split_addr(v: &str) -> (Option<String>, Option<String>) {
    match v.rsplit_once('<') {
        Some((name, addr)) => (
            Some(name.trim().trim_matches('"').to_string()).filter(|n| !n.is_empty()),
            Some(addr.trim_end_matches('>').to_string()),
        ),
        None => (None, Some(v.trim().to_string())),
    }
}

/// A store with the first `COUNT` synthetic messages, in the label INBOX
/// (and SENT for the mail of the owner). Gives the store and the mailbox.
fn filled(dir: &TempDir) -> (Arc<Store>, Mailbox) {
    filled_n(dir, COUNT)
}

/// [`filled`] with the first `count` synthetic messages.
fn filled_n(dir: &TempDir, count: usize) -> (Arc<Store>, Mailbox) {
    let store = Store::open(&dir.0).unwrap();
    let acc = store.add_account("gmail", "owner@example.com").unwrap();
    store
        .put_labels(
            acc,
            &[("INBOX", "INBOX", "system"), ("SENT", "SENT", "system")],
        )
        .unwrap();
    let mailbox = Mailbox::new(11, count);
    let mut batch = Vec::new();
    for i in 0..count {
        let raw = mailbox.raw(i);
        let truth = mailbox.truth(i);
        let text = String::from_utf8_lossy(&raw).replace("\r\n ", " ");
        let (head, body) = text.split_once("\r\n\r\n").unwrap();
        let (from_name, from_addr) = split_addr(&field(head, "From").unwrap());
        let subject = field(head, "Subject");
        let label = if truth.sender == Sender::Owner {
            "SENT"
        } else {
            "INBOX"
        };
        batch.push(NewMessage {
            provider_id: format!("g{i}"),
            thread_provider_id: format!("gt{}", truth.thread),
            content_sha256: Some(store.put_content(&raw).unwrap()),
            size: Some(raw.len() as i64),
            internal_date: Some(truth.date * 1000),
            fetched_at: Some(truth.date * 1000),
            web_link: None,
            labels: vec![label.into()],
            header: Header {
                date: Some(truth.date * 1000),
                from_addr: from_addr.clone(),
                from_name: from_name.clone(),
                to_addrs: field(head, "To"),
                subject: subject.clone(),
                ..Default::default()
            },
            body: Some(Text {
                subject: subject.unwrap_or_default(),
                sender: from_addr.unwrap_or_default(),
                text: body.to_string(),
            }),
        });
    }
    store.put_messages(acc, &batch).unwrap();
    (Arc::new(store), mailbox)
}

fn exec(store: &Store, sql: &str, args: impl rusqlite::Params) -> i64 {
    store
        .write(|tx| {
            tx.execute(sql, args)?;
            Ok(tx.last_insert_rowid())
        })
        .unwrap()
}

fn sender(store: &Store, address: &str, kind: Option<&str>) -> String {
    let id = exec(
        store,
        "INSERT INTO sender(address, kind) VALUES (?1, ?2)",
        rusqlite::params![address, kind],
    );
    format!("p-{id}")
}

/// The stored document of item row `row`.
fn exec_doc(store: &Store, row: i64) -> String {
    store
        .read(|c| Ok(c.query_row("SELECT doc FROM item WHERE id = ?1", [row], |r| r.get(0))?))
        .unwrap()
}

/// Add an item with `doc` (merged over the common fields), with message
/// row `source` as its origin. Gives the row ID.
fn add_item(store: &Store, form: &str, status: &str, source: i64, created: i64, doc: Value) -> i64 {
    let mut full = json!({
        "model": "iris/1.0",
        "id": "x-0",
        "form": form,
        "status": "wrong",
        "title": format!("{form} {created}"),
        "sources": [{"message": format!("m-{source}"), "thread": "t-1", "role": "origin", "quote": "q"}],
        "created": "2026-11-01T00:00:00Z",
        "updated": "2026-11-01T00:00:00Z",
        "derived": {"by": "rule", "rule": "test"}
    });
    for (k, v) in doc.as_object().unwrap() {
        full[k] = v.clone();
    }
    let id = exec(
        store,
        "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
         VALUES (?1, 1, ?2, ?3, ?4, ?4)",
        rusqlite::params![form, status, full.to_string(), created],
    );
    exec(
        store,
        "INSERT INTO item_source(item_id, message_id, role) VALUES (?1, ?2, 'origin')",
        [id, source],
    );
    id
}

fn party(p: &str) -> Value {
    json!({"kind": "sender", "sender": p})
}

/// One web secret for all tests, so `call` can sign in each request.
fn auth() -> Arc<Auth> {
    static AUTH: OnceLock<Arc<Auth>> = OnceLock::new();
    AUTH.get_or_init(|| Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap()))
        .clone()
}

/// A request with the token of the sign-in.
async fn call(
    store: &Arc<Store>,
    uri: &str,
    headers: &[(&str, &str)],
) -> (StatusCode, Vec<u8>, axum::http::HeaderMap) {
    call_as(store, uri, headers, Some(&auth().bearer())).await
}

async fn call_as(
    store: &Arc<Store>,
    uri: &str,
    headers: &[(&str, &str)],
    bearer: Option<&str>,
) -> (StatusCode, Vec<u8>, axum::http::HeaderMap) {
    let mut req = Request::get(uri);
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    if let Some(b) = bearer {
        req = req.header("authorization", b);
    }
    let res = iris_api::router(store.clone(), auth())
        .oneshot(req.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let code = res.status();
    let h = res.headers().clone();
    let body = to_bytes(res.into_body(), 64 << 20).await.unwrap().to_vec();
    (code, body, h)
}

async fn get(store: &Arc<Store>, uri: &str) -> (StatusCode, Value) {
    let (code, body, _) = call(store, uri, &[("host", "127.0.0.1:4800")]).await;
    (code, serde_json::from_slice(&body).unwrap())
}

fn ids(list: &Value) -> Vec<&str> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|d| d["id"].as_str().unwrap())
        .collect()
}

/// A route with no token still needs the bound address, and its answer has the
/// headers of each answer. The routes beside it still need the token.
#[tokio::test]
async fn a_route_with_no_token_checks_the_host() {
    let dir = temp("no-token");
    let store = Arc::new(Store::open(&dir.0).unwrap());
    let auth = auth();
    let open = axum::Router::new().route("/back", axum::routing::get(|| async { "open" }));
    let app = iris_api::router(store, auth.clone()).merge(iris_api::with_no_token(auth, open));
    for (host, uri, code) in [
        ("127.0.0.1:4800", "/back", StatusCode::OK),
        ("localhost:4800", "/back", StatusCode::OK),
        ("127.0.0.1:4801", "/back", StatusCode::FORBIDDEN),
        ("evil.example", "/back", StatusCode::FORBIDDEN),
        ("127.0.0.1:4800", "/api/status", StatusCode::UNAUTHORIZED),
    ] {
        let req = Request::get(uri).header("host", host);
        let res = app.clone().oneshot(req.body(Body::empty()).unwrap());
        let res = res.await.unwrap();
        assert_eq!(res.status(), code, "{host} {uri}");
        assert_eq!(res.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    }
}

#[tokio::test]
async fn refuses_a_host_or_origin_that_is_not_the_bound_address() {
    let dir = temp("host");
    let store = Arc::new(Store::open(&dir.0).unwrap());
    // The router is bound to 127.0.0.1:4800 (see `auth`).
    let cases: [(&[(&str, &str)], StatusCode); 10] = [
        (&[("host", "localhost:4800")], StatusCode::OK),
        (
            &[
                ("host", "127.0.0.1:4800"),
                ("origin", "http://127.0.0.1:4800"),
            ],
            StatusCode::OK,
        ),
        // Another port or another loopback name is not the bound address.
        (&[("host", "127.0.0.1:4801")], StatusCode::FORBIDDEN),
        (
            &[
                ("host", "localhost:5173"),
                ("origin", "http://localhost:5173"),
            ],
            StatusCode::FORBIDDEN,
        ),
        (&[("host", "[::1]:4800")], StatusCode::FORBIDDEN),
        // Another port or scheme in Origin is another origin.
        (
            &[
                ("host", "localhost:4800"),
                ("origin", "http://localhost:5173"),
            ],
            StatusCode::FORBIDDEN,
        ),
        (
            &[
                ("host", "localhost:4800"),
                ("origin", "https://localhost:4800"),
            ],
            StatusCode::FORBIDDEN,
        ),
        (&[("host", "evil.example")], StatusCode::FORBIDDEN),
        (
            &[
                ("host", "127.0.0.1:4800"),
                ("origin", "http://evil.example"),
            ],
            StatusCode::FORBIDDEN,
        ),
        (
            &[("host", "127.0.0.1:4800"), ("origin", "null")],
            StatusCode::FORBIDDEN,
        ),
    ];
    for (headers, want) in cases {
        let (code, _, h) = call(&store, "/api/status", headers).await;
        assert_eq!(code, want, "{headers:?}");
        // Each answer has the headers, also a refusal.
        assert_eq!(h["x-content-type-options"], "nosniff");
        assert_eq!(h["cache-control"], "no-store");
    }
    // No Host header at all.
    let (code, _, _) = call(&store, "/api/status", &[]).await;
    assert_eq!(code, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn status_with_no_account_and_with_a_sync() {
    let dir = temp("status");
    let store = Arc::new(Store::open(&dir.0).unwrap());
    let (code, v) = get(&store, "/api/status").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(v["accounts"], json!([]));
    assert_eq!(v["mode"], "observe");
    assert_eq!(v["messages"]["total"], 0);
    // No model is set: the client says how to set one (issue 740).
    assert_eq!(v["model"], false);
    exec(
        &store,
        "INSERT INTO model_setting(id, provider, base_url, model, version, max_tokens, timeout_s)
         VALUES (1, 'local', 'http://127.0.0.1:1/v1', 'm', 1, 100, 5)",
        [],
    );
    let (_, v) = get(&store, "/api/status").await;
    assert_eq!(v["model"], true);

    let acc = store.add_account("gmail", "owner@example.com").unwrap();
    exec(
        &store,
        "UPDATE account SET sync_kind = 'first', sync_step = 2 WHERE id = ?1",
        [acc],
    );
    exec(
        &store,
        "INSERT INTO sync_log(account_id, kind, started_at) VALUES (?1, 'first', 0)",
        [acc],
    );
    // The sync runs: it holds the run lock of its row (issue #710).
    let row: i64 = store
        .read(|c| Ok(c.query_row("SELECT max(id) FROM sync_log", [], |r| r.get(0))?))
        .unwrap();
    let _sync = store.sync_run_lock(row).unwrap().unwrap();
    let (_, v) = get(&store, "/api/status").await;
    let a = &v["accounts"][0];
    assert_eq!(a["address"], "owner@example.com");
    assert_eq!(a["mirror_ready_at"], Value::Null);
    assert_eq!(a["sync"], json!({"kind": "first", "step": 2}));
    assert_eq!(a["last_sync"]["started"], "1970-01-01T00:00:00Z");
    assert_eq!(a["last_sync"]["ended"], Value::Null);

    // The failure of one message is not a sync: the status keeps the sync row.
    exec(
        &store,
        "INSERT INTO sync_log(account_id, kind, started_at, ended_at, result)
         VALUES (?1, 'fetch', 5, 5, 'failed 18a: HTTP 500')",
        [acc],
    );
    let (_, v) = get(&store, "/api/status").await;
    assert_eq!(v["accounts"][0]["last_sync"]["kind"], "first");
}

/// Issues #1350 and #1381: each account has its own counts, and a mail that
/// Iris could not get stays in view, whatever the last sync says.
#[tokio::test]
async fn status_counts_the_messages_of_each_account() {
    let dir = temp("status-counts");
    let store = Arc::new(Store::open(&dir.0).unwrap());
    let one = store.add_account("gmail", "one@example.com").unwrap();
    let two = store.add_account("gmail", "two@example.com").unwrap();
    let empty = store.add_account("gmail", "empty@example.com").unwrap();
    for (id, account) in [(1, one), (2, two)] {
        exec(
            &store,
            "INSERT INTO thread(id, account_id, provider_id) VALUES (?1, ?2, 't')",
            [id, account],
        );
    }
    // (account, fetched, understood, gone)
    for (i, (account, fetched, understood, gone)) in [
        (one, Some(1), Some(2), None),
        (one, Some(1), None, None),
        (one, None, None, None),
        (one, None, None, Some(3)),
        (two, Some(1), None, Some(3)),
    ]
    .into_iter()
    .enumerate()
    {
        exec(
            &store,
            "INSERT INTO message(account_id, thread_id, provider_id, fetched_at, understood_at, gone_at)
             VALUES (?1, (SELECT id FROM thread WHERE account_id = ?1), ?2, ?3, ?4, ?5)",
            rusqlite::params![account, format!("p{i}"), fetched, understood, gone],
        );
    }
    exec(
        &store,
        "INSERT INTO sync_log(account_id, kind, started_at, ended_at, result)
         VALUES (?1, 'incremental', 5, 6, 'ok: history 9, fetched 0, gone 0, failed 0')",
        [one],
    );
    let (_, v) = get(&store, "/api/status").await;
    let counts = |t: i64, f: i64, u: i64, g: i64, m: i64| json!({"total": t, "fetched": f, "understood": u, "gone": g, "missing": m});
    let of = |id: i64| {
        let all = v["accounts"].as_array().unwrap();
        all.iter().find(|a| a["id"] == id).unwrap()["messages"].clone()
    };
    assert_eq!(of(one), counts(4, 2, 1, 1, 1));
    assert_eq!(of(two), counts(1, 1, 0, 1, 0));
    assert_eq!(of(empty), counts(0, 0, 0, 0, 0));
    assert_eq!(v["messages"], counts(5, 3, 1, 2, 1));
}

#[tokio::test]
async fn search_message_and_raw_source() {
    let dir = temp("search");
    let (store, mailbox) = filled(&dir);

    let (_, v) = get(&store, "/api/status").await;
    assert_eq!(v["messages"]["total"], COUNT as i64);
    assert_eq!(v["messages"]["fetched"], COUNT as i64);

    // A word of the subject of the newest message finds it first.
    let (_, m) = get(&store, &format!("/api/messages/m-{COUNT}")).await;
    let subject = m["subject"].as_str().unwrap().to_string();
    let word = subject
        .split(|c: char| !c.is_alphanumeric())
        .find(|w| w.len() > 3)
        .unwrap();
    let (code, v) = get(&store, &format!("/api/search?q={word}&limit=5")).await;
    assert_eq!(code, StatusCode::OK);
    let hits = v["messages"].as_array().unwrap();
    assert!(!hits.is_empty() && hits.len() <= 5);
    assert_eq!(hits[0]["id"], format!("m-{COUNT}"));
    assert_eq!(hits[0]["subject"], subject.as_str());

    // While the person types, the last word can be the start of a word.
    // The longest word without its last letter: that is no word of the mail.
    let start = subject
        .split(|c: char| !c.is_ascii_alphanumeric())
        .max_by_key(|w| w.len())
        .unwrap();
    let start = &start[..start.len() - 1];
    let (code, v) = get(
        &store,
        &format!("/api/search?q={start}&open=true&limit=200"),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    let has = |v: &Value| {
        let id = json!(format!("m-{COUNT}"));
        v["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["id"] == id)
    };
    assert!(has(&v), "{start} finds {subject}");
    assert!(!v["hostile"]
        .as_array()
        .unwrap()
        .contains(&json!(format!("m-{COUNT}"))));
    for q in [format!("q={start}"), format!("q={start}&open=false")] {
        let (_, v) = get(&store, &format!("/api/search?{q}&limit=200")).await;
        assert!(!has(&v), "{q}: a word is not the start of a word");
    }

    // The people for the line To: only the ones that the owner knows.
    for (address, name, kind) in [
        ("ana@acme.example", "Ana Alves", "person"),
        ("news@alpha.example", "Alpha News", "service"),
    ] {
        exec(
            &store,
            "INSERT INTO sender(address, name, kind) VALUES (?1, ?2, ?3)",
            [address, name, kind],
        );
    }
    let (code, v) = get(&store, "/api/people?q=al").await;
    assert_eq!(code, StatusCode::OK);
    let ana = json!({"address": "ana@acme.example", "name": "Ana Alves"});
    assert_eq!(v, json!({ "people": [ana] }));
    let (_, v) = get(
        &store,
        "/api/people?q=al&without=x@y.example,Ana@acme.example",
    )
    .await;
    assert_eq!(v, json!({ "people": [] }));
    // Any text of `without`: Ana is left out exactly when one part between
    // two commas is the address, with spaces around it or in another case.
    const PARTS: &[(&str, &str)] = &[
        ("ana@acme.example", "ana@acme.example"),
        ("ANA@Acme.example", "ANA@Acme.example"),
        ("ana@", "ana@"),
        ("x", "x"),
        (" ", "%20"),
        ("\t", "%09"),
        ("%", "%25"),
        ("é", "%C3%A9"),
        (",", ","),
        (",", "%2C"),
    ];
    let mut x: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut next = |n: usize| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        (x % n as u64) as usize
    };
    let mut left_out = 0;
    for _ in 0..500 {
        let (text, sent): (String, String) = (0..next(8)).map(|_| PARTS[next(PARTS.len())]).unzip();
        let has = text
            .split(',')
            .any(|a| a.trim().to_lowercase() == "ana@acme.example");
        let (code, v) = get(&store, &format!("/api/people?q=al&without={sent}")).await;
        assert_eq!(code, StatusCode::OK, "{text:?}");
        let people = v["people"].as_array().unwrap().len();
        assert_eq!(people, usize::from(!has), "{text:?}");
        left_out += usize::from(has);
    }
    assert!((50..450).contains(&left_out), "{left_out}");

    // A search text that is not valid is a 400, with the reason.
    let (code, _) = get(&store, "/api/search?q=from:&open=true").await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
    let (code, v) = get(&store, "/api/search?q=from:").await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("from:"));

    // One message, with its labels, its text, its items and its marks.
    let item = add_item(
        &store,
        "feed",
        "new",
        3,
        1,
        json!({"publisher": party("p-1")}),
    );
    add_item(
        &store,
        "feed",
        "gone",
        3,
        2,
        json!({"publisher": party("p-1")}),
    );
    let (_, m) = get(&store, "/api/messages/m-3").await;
    assert_eq!(m["items"], json!([format!("f-{item}")]));
    exec(
        &store,
        "UPDATE message SET hostile = '[\"spam\"]' WHERE id = 3",
        [],
    );
    let (code, m) = get(&store, "/api/messages/m-3").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(m["id"], "m-3");
    assert!(m["thread"].as_str().unwrap().starts_with("t-"));
    assert!(m["date"].as_str().unwrap().ends_with('Z'));
    assert!(m["from"]["address"].as_str().unwrap().contains('@'));
    assert_eq!(m["labels"].as_array().unwrap().len(), 1);
    assert!(!m["text"].as_str().unwrap().is_empty());
    assert_eq!(m["gone"], false);
    assert_eq!(m["hostile"], json!(["spam"]));
    // The search says which hits are hostile mail: a mark, the label SPAM or
    // a hostile sender.
    let (_, v) = get(&store, "/api/search?q=&limit=200").await;
    let hostile = v["hostile"].as_array().unwrap();
    assert!(hostile.contains(&json!("m-3")));
    assert!(!hostile.contains(&json!(format!("m-{COUNT}"))));
    exec(
        &store,
        "INSERT INTO sender (address, kind)
         SELECT from_addr, 'hostile' FROM header WHERE message_id = ?1
         ON CONFLICT DO UPDATE SET kind = 'hostile'",
        [COUNT as i64],
    );
    let (_, v) = get(&store, "/api/search?q=&limit=1").await;
    assert_eq!(v["hostile"], json!([format!("m-{COUNT}")]));
    // The sender of such a mail chooses `date`, so a hit says when it came.
    let came = &v["messages"][0]["received"];
    exec(
        &store,
        "UPDATE header SET date = 4000000000000 WHERE message_id = ?1",
        [COUNT as i64],
    );
    let (_, v) = get(&store, "/api/search?q=&limit=1").await;
    assert_eq!(v["messages"][0]["date"], "2096-10-02T07:06:40Z");
    assert!(came.is_string() && v["messages"][0]["received"] == *came);
    // No item of hostile mail is in a read (issue 112).
    assert_eq!(m["items"], json!([]));

    // The raw source is the same bytes, as a download.
    let index = (0..COUNT)
        .find(|&i| {
            mailbox.truth(i).date * 1000 == {
                store
                    .read(|c| {
                        Ok(c.query_row(
                            "SELECT internal_date FROM message WHERE id = 3",
                            [],
                            |r| r.get::<_, i64>(0),
                        )?)
                    })
                    .unwrap()
            }
        })
        .unwrap();
    let (code, body, h) = call(
        &store,
        "/api/messages/m-3/raw",
        &[("host", "localhost:4800")],
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(body, mailbox.raw(index));
    assert_eq!(h[header::CONTENT_TYPE], "message/rfc822");
    assert!(h[header::CONTENT_DISPOSITION]
        .to_str()
        .unwrap()
        .starts_with("attachment"));

    // Unknown and bad IDs.
    assert_eq!(
        get(&store, "/api/messages/m-99999").await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get(&store, "/api/messages/m-99999/raw").await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get(&store, "/api/messages/c-3").await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        get(&store, "/api/messages/x").await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(get(&store, "/api/nothing").await.0, StatusCode::NOT_FOUND);
}

/// A conversation that began long ago and has new mail is one of the first.
#[tokio::test]
async fn conversations_by_their_latest_message() {
    let dir = temp("latest");
    let (store, _) = filled(&dir);
    // The origin messages are 1, 2, 3 and 4. The latest messages have another order.
    let days = ["2025-02-01", "2025-05-01", "2025-05-01", "2025-03-01"];
    let v: Vec<String> = (1..)
        .zip(days)
        .map(|(n, day)| {
            let latest =
                json!({"at": format!("{day}T08:00:00Z"), "from": party("p-1"), "snippet": "Hello"});
            let doc = json!({"your_turn": true, "latest": latest});
            format!("v-{}", add_item(&store, "conversation", "quiet", n, n, doc))
        })
        .collect();
    let all = "/api/items?form=conversation&status=quiet";
    let order = [&v[2], &v[1], &v[3], &v[0]];
    let (_, p) = get(&store, &format!("{all}&sort=latest")).await;
    assert_eq!(ids(&p["items"]), order);
    assert_eq!(p["next"], Value::Null);
    // Each page goes on after the one before, also between two equal dates.
    let mut got = Vec::new();
    let mut next = String::new();
    loop {
        let (code, p) = get(&store, &format!("{all}&sort=latest&limit=1{next}")).await;
        assert_eq!(code, StatusCode::OK);
        got.extend(ids(&p["items"]).iter().map(|id| id.to_string()));
        let Some(id) = p["next"].as_str() else { break };
        next = format!("&before={id}");
    }
    assert_eq!(got.iter().collect::<Vec<_>>(), order);
    // Without it, the order is that of the origin messages.
    let (_, p) = get(&store, all).await;
    assert_ne!(ids(&p["items"]), order);
}

/// The page says when the mail of each item arrived. The sender chooses the
/// date of the header, and Iris can make an item long after its mail.
/// A list shows a company as a square and a person as a circle, as the page
/// does. So each mail of a list has the kind of its sender (issue #1402).
#[tokio::test]
async fn each_mail_of_a_list_has_the_kind_of_its_sender() {
    let dir = temp("mail-kinds");
    let (store, _) = filled(&dir);
    for (id, address) in [
        (1, "billing@cloud.example"),
        (2, "Dana@Contoso.example"),
        (3, "new@nowhere.example"),
    ] {
        exec(
            &store,
            "UPDATE header SET from_addr = ?2 WHERE message_id = ?1",
            rusqlite::params![id, address],
        );
    }
    sender(&store, "billing@cloud.example", Some("service"));
    sender(&store, "dana@contoso.example", Some("person"));
    let (_, v) = get(&store, "/api/messages?ids=m-1,m-2,m-3").await;
    let kinds: Vec<_> = v["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["sender_kind"].clone())
        .collect();
    assert_eq!(kinds, ["service", "person", "stranger"]);
    // The sender chooses the date of the header, so each list also says when
    // the mail came, as the page of the mail does (issue #1372).
    exec(&store, "UPDATE header SET date = 4000000000000", []);
    exec(
        &store,
        "UPDATE message SET internal_date = NULL WHERE id = 3",
        [],
    );
    let (_, search) = get(&store, "/api/search?q=&limit=200").await;
    let (_, some) = get(&store, "/api/messages?ids=m-1,m-2,m-3").await;
    for v in [search, some] {
        for m in v["messages"].as_array().unwrap() {
            let id = m["id"].as_str().unwrap();
            let one = get(&store, &format!("/api/messages/{id}")).await.1;
            assert_eq!(m["sender_kind"], one["sender_kind"], "{id}");
            assert_eq!(m["date"], "2096-10-02T07:06:40Z", "{id}");
            assert_eq!(m["received"], one["received"], "{id}");
            assert_eq!(m["received"].is_string(), id != "m-3", "{id}");
        }
    }
}

/// A full list has both things of a possible duplicate pair, so it says which
/// one is there again (issue #1331).
#[tokio::test]
async fn a_full_list_says_which_thing_is_there_again() {
    let dir = temp("again");
    let (store, _) = filled(&dir);
    let made: Vec<i64> = [(2, "new"), (1, "new"), (1, "new"), (1, "new")]
        .into_iter()
        .zip(1..)
        .map(|((mail, status), n)| {
            let doc = json!({"type": "receipt", "issuer": party("p-1"), "fields": {}});
            add_item(&store, "record", status, mail, n, doc)
        })
        .collect();
    let id = |n: usize| format!("r-{}", made[n]);
    let list = |query: &'static str| {
        let store = &store;
        async move {
            let path = format!("/api/items?form=record&type=receipt{query}");
            get(store, &path).await.1
        }
    };
    let all = list("").await;
    assert_eq!(all["items"].as_array().unwrap().len(), 4);
    assert_eq!(all["duplicates"], Value::Null);
    for n in [2, 3] {
        exec(
            &store,
            "UPDATE item SET duplicate_of = ?1 WHERE id = ?2",
            [made[1], made[n]],
        );
    }
    let all = list("").await;
    assert_eq!(all["items"].as_array().unwrap().len(), 4);
    assert_eq!(all["duplicates"], json!({ id(1): [id(3), id(2)] }));
    // The older one can stand on another page.
    let mut marks = Vec::new();
    let mut next = String::new();
    loop {
        let path = format!("/api/items?form=record&limit=1{next}");
        let page = get(&store, &path).await.1;
        marks.push((page["items"][0]["id"].clone(), page["duplicates"].clone()));
        match page["next"].as_str() {
            Some(id) => next = format!("&before={id}"),
            None => break,
        }
    }
    marks.retain(|(_, marks)| !marks.is_null());
    assert_eq!(
        marks,
        [3, 2].map(|n| (json!(id(n)), json!({ id(1): [id(n)] })))
    );
    // With no older one in a list, the newer ones are no duplicates.
    exec(
        &store,
        "UPDATE item SET status = 'gone' WHERE id = ?1",
        [made[1]],
    );
    let all = list("").await;
    assert_eq!(all["items"].as_array().unwrap().len(), 3);
    assert_eq!(all["duplicates"], Value::Null);
}

/// The IDs of each shelf of the full list `name` at [`NOW`], with `most` things on each.
fn shelves(store: &Store, name: &str, most: u32) -> Vec<(&'static str, Vec<i64>)> {
    let count = if name == "todo" { 4 } else { 3 };
    let count = if name == "reading" { 2 } else { count };
    let mut out = Vec::new();
    assert!(iris_api::write_list(store, NOW, name, &vec![most; count], &mut out).unwrap());
    let list: Value = serde_json::from_slice(&out).unwrap();
    let row = |id: &str| id[2..].parse().unwrap();
    let all = list["shelves"].as_array().unwrap().iter();
    let mut things = 0;
    let shelves = all
        .map(|s| {
            let on = ids(&s["items"]);
            things += on.len();
            for id in &on {
                assert!(list["mailed"][id].is_string(), "{id}");
            }
            let name: &'static str = s["name"].as_str().unwrap().to_string().leak();
            (name, on.into_iter().map(row).collect())
        })
        .collect();
    assert_eq!(list["mailed"].as_object().unwrap().len(), things);
    shelves
}

/// A full list has each thing on one shelf, in the order of the shelf (issue #1377).
#[tokio::test]
async fn a_full_list_has_each_thing_on_one_shelf_in_its_order() {
    let dir = temp("lists");
    let (store, _) = filled(&dir);
    let day = |n: i64| NOW - n * 86_400_000;
    // A mail that the store does not have gives the thing the date of the thing.
    let add = |form: &str, status: &str, days: i64, doc: Value| {
        let id = add_item(&store, form, status, 1, day(days), doc);
        exec(&store, "DELETE FROM item_source WHERE item_id = ?1", [id]);
        id
    };
    let at = |days: i64| iris_api::rfc3339(day(days));
    let mine = |due: Value| json!({"direction": "you_owe", "due": due});
    let theirs = |due: Value| json!({"direction": "owed_to_you", "due": due});
    let none = [
        add("commitment", "open", 9, mine(json!(null))),
        add("commitment", "open", 8, mine(json!(null))),
    ];
    let next = add(
        "commitment",
        "open",
        1,
        mine(json!({"date": &at(-3)[..10]})),
    );
    // The time has another zone, so the text does not sort as the time.
    let late = add(
        "commitment",
        "open",
        2,
        mine(json!({"at": at(3).replace('Z', "+00:00")})),
    );
    let wait = add(
        "commitment",
        "open",
        2,
        theirs(json!({"date": &at(5)[..10]})),
    );
    let later = [-9, -2].map(|d| {
        add(
            "commitment",
            "deferred",
            3,
            json!({"direction": "you_owe", "deferred_until": &at(d)[..10]}),
        )
    });
    let ends = [("done", 7), ("declined", 5), ("cancelled", 6)]
        .map(|(s, d)| add("commitment", s, d, mine(json!({"date": &at(90)[..10]}))));
    add("commitment", "gone", 1, mine(json!(null)));
    assert_eq!(
        shelves(&store, "todo", 50),
        [
            ("you_owe", vec![late, next, none[1], none[0]]),
            ("owed_to_you", vec![wait]),
            ("later", vec![later[1], later[0]]),
            ("done", vec![ends[1], ends[2], ends[0]]),
        ]
    );
    assert_eq!(shelves(&store, "todo", 1)[0].1, [late]);

    let talk = |status, turn: Value, days| {
        add(
            "conversation",
            status,
            1,
            json!({"your_turn": turn, "latest": {"at": at(days)}}),
        )
    };
    let talks = [
        talk("quiet", json!(true), 40),
        talk("active", json!(true), 4),
        talk("active", json!(false), 3),
        talk("quiet", json!(null), 2),
        talk("muted", json!(true), 1),
    ];
    assert_eq!(
        shelves(&store, "conversations", 50),
        [
            ("your_turn", vec![talks[1], talks[0]]),
            ("quiet", vec![talks[3], talks[2]]),
            ("muted", vec![talks[4]]),
        ]
    );

    let alert =
        |status, days, expires: Value| add("signal", status, days, json!({"expires": expires}));
    let alerts = [
        alert("active", 1, json!(null)),
        alert("active", 6, json!(at(-1))),
        alert("active", 7, json!(null)),
        alert("active", 2, json!(at(0))),
        alert("used", 3, json!(null)),
        alert("expired", 1, json!(at(-1))),
        alert("dismissed", 4, json!(at(-1))),
    ];
    assert_eq!(
        shelves(&store, "alerts", 50),
        [
            ("week", vec![alerts[0], alerts[1]]),
            ("earlier", vec![alerts[2]]),
            ("over", vec![alerts[5], alerts[3], alerts[4], alerts[6]]),
        ]
    );

    // Each thing that is not gone is on one shelf.
    for (name, form) in [
        ("todo", "commitment"),
        ("conversations", "conversation"),
        ("alerts", "signal"),
    ] {
        let mut on: Vec<i64> = shelves(&store, name, 50)
            .into_iter()
            .flat_map(|s| s.1)
            .collect();
        on.sort_unstable();
        let all: Vec<i64> = store
            .read(|c| {
                let mut st = c.prepare(
                    "SELECT id FROM item WHERE form = ?1 AND status != 'gone' ORDER BY id",
                )?;
                let ids = st
                    .query_map([form], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?;
                Ok(ids)
            })
            .unwrap();
        assert_eq!(on, all, "{name}");
    }

    // The mail that is hostile makes no row.
    exec(
        &store,
        "INSERT INTO item_source(item_id, message_id, role) VALUES (?1, 1, 'origin')",
        [late],
    );
    exec(
        &store,
        "UPDATE message SET hostile = 'link_mismatch' WHERE id = 1",
        [],
    );
    assert_eq!(shelves(&store, "todo", 1)[0].1, [next]);

    for bad in ["todo?rows=1,1,1", "todo?rows=1,1,1,x", "todo?rows=", "todo"] {
        assert_eq!(
            get(&store, &format!("/api/lists/{bad}")).await.0,
            StatusCode::BAD_REQUEST,
            "{bad}"
        );
    }
    assert_eq!(
        get(&store, "/api/lists/feed?rows=1").await.0,
        StatusCode::NOT_FOUND
    );
    let (code, body) = get(&store, "/api/lists/conversations?rows=1,0,1").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(body["shelves"][0]["name"], "your_turn");
    assert_eq!(
        ids(&body["shelves"][0]["items"]),
        [format!("v-{}", talks[1])]
    );
    assert_eq!(body["shelves"][1]["items"], json!([]));
    assert_eq!(body["mailed"][format!("v-{}", talks[1])], json!(at(1)));
    assert_eq!(body.get("bundles"), None);
}

/// `count` and `takes` of a bundle do not name a letter after the first 1,000 (issue 1462).
#[tokio::test]
async fn a_full_list_says_that_a_letter_of_a_large_bundle_changed() {
    let dir = temp("lists-grouped");
    let (store, _) = filled(&dir);
    exec(
        &store,
        "WITH RECURSIVE n(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM n WHERE n < 1100)
         INSERT INTO item(id, form, account_id, status, doc, created_at, updated_at)
         SELECT n, 'feed', 1, 'new', json_object('form', 'feed', 'title', 'A letter',
           'attention', iif(n > 1, json_object('state', 'bundled', 'rule', 3), null)), n, n FROM n",
        [],
    );
    let read = || async { get(&store, "/api/lists/reading?rows=9,9").await.1 };
    let change = |sql: &str| exec(&store, sql, []);
    let first = read().await;
    let bundle = |v: &Value| {
        (
            v["bundles"][0]["count"].clone(),
            v["bundles"][0]["takes"].clone(),
        )
    };
    assert_eq!(first["bundles"][0]["count"], 1099);
    change("UPDATE item SET doc = json_set(doc, '$.title', 'Another title') WHERE id = 7");
    assert_eq!(read().await["grouped"], first["grouped"]);
    // The rule takes the letter 1 for the letter 2: the two oldest ones.
    let to = |id: i64, to: &str| {
        change(&format!(
            "UPDATE item SET doc = json_set(doc, '$.attention', json({to})) WHERE id = {id}"
        ))
    };
    to(1, r#"'{"state": "bundled", "rule": 3}'"#);
    to(2, r#"'{"state": "brief"}'"#);
    let swap = read().await;
    assert_eq!(bundle(&swap), bundle(&first));
    assert_ne!(swap["grouped"], first["grouped"]);
    // A letter goes away when its mail turns out to be dangerous.
    exec(
        &store,
        "INSERT INTO item_source(item_id, message_id, role) VALUES (9, 3, 'origin')",
        [],
    );
    let before = read().await;
    change("UPDATE message SET hostile = '[\"spam\"]' WHERE id = 3");
    let swap = read().await;
    assert_eq!(swap["bundles"][0]["count"], 1098);
    assert_ne!(swap["grouped"], before["grouped"]);
    // The same letters in the bundle of another rule are another group too.
    change(r#"UPDATE item SET doc = json_set(doc, '$.attention.rule', 4) WHERE id <> 2"#);
    assert_ne!(read().await["grouped"], swap["grouped"]);
}

/// The oldest thing can be the first of its shelf, in a mailbox of many years (issue #1377).
#[tokio::test]
async fn a_full_list_has_no_most_things() {
    let dir = temp("lists-many");
    let (store, _) = filled(&dir);
    let doc = |due: &str| json!({"direction": "you_owe", "due": {"date": due}});
    let first = add_item(&store, "commitment", "open", 1, 1, doc("2026-01-01"));
    let many = exec_doc(&store, first);
    store
        .write(|tx| {
            tx.execute(
                "WITH RECURSIVE n(n) AS (VALUES (2) UNION ALL SELECT n + 1 FROM n WHERE n < 1500)
                 INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
                 SELECT 'commitment', 1, 'open', json_set(?1, '$.due.date', date('2026-02-01', '+' || n || ' days')), n, n FROM n",
                [&many],
            )?;
            Ok(())
        })
        .unwrap();
    let on = &shelves(&store, "todo", 2000)[0].1;
    assert_eq!((on.len(), on[0]), (1500, first));
    assert!(on[1..].is_sorted());
    // The answer comes in parts, and has the pairs of all of them.
    let again = [on[700], on[1400]];
    exec(
        &store,
        "UPDATE item SET duplicate_of = ?1 WHERE id IN (?2, ?3)",
        rusqlite::params![first, again[0], again[1]],
    );
    let (code, v) = get(&store, "/api/lists/todo?rows=4294967295,0,0,0").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(ids(&v["shelves"][0]["items"]).len(), 1500);
    assert_eq!(
        v["duplicates"],
        json!({ format!("c-{first}"): again.map(|id| format!("c-{id}")) })
    );
}

/// `service` is true when the other side of a commitment or of a conversation
/// is a company or a service now, in each list and on the page (issue #1402).
#[tokio::test]
async fn an_item_says_if_its_other_side_is_a_service() {
    let dir = temp("item-service");
    let (store, _) = filled(&dir);
    let shop = party(&sender(&store, "billing@cloud.example", Some("service")));
    let dana = party(&sender(&store, "dana@contoso.example", Some("person")));
    let me = json!({"kind": "self"});
    let task = |mine: &Value, who: &Value| json!({"direction": if mine == &me { "you_owe" } else { "owed_to_you" }, "kind": "task", "owner": mine, "counterparty": who});
    let talk = |from: &Value, all: &[&Value]| json!({"thread": "t-1", "participants": all, "role": "direct", "messages": 1, "new": 0, "your_turn": true, "latest": {"at": "2026-11-01T00:00:00Z", "from": from, "snippet": "s"}});
    let made: Vec<(String, bool)> = [
        ("commitment", "open", task(&me, &shop), true),
        ("commitment", "open", task(&shop, &me), true),
        ("commitment", "open", task(&me, &dana), false),
        ("commitment", "open", task(&dana, &me), false),
        // The sender of the newest mail is the face of a conversation.
        (
            "conversation",
            "active",
            talk(&shop, &[&me, &dana, &shop]),
            true,
        ),
        (
            "conversation",
            "active",
            talk(&dana, &[&me, &shop, &dana]),
            false,
        ),
        // You wrote the newest mail: the first other participant is the face.
        (
            "conversation",
            "active",
            talk(&me, &[&me, &shop, &dana]),
            true,
        ),
        (
            "conversation",
            "active",
            talk(&me, &[&me, &dana, &shop]),
            false,
        ),
        // A letter and a receipt come from a thing in each case.
        ("feed", "new", json!({"publisher": &shop}), false),
        (
            "record",
            "active",
            json!({"type": "receipt", "issuer": &shop, "fields": {}}),
            false,
        ),
    ]
    .into_iter()
    .enumerate()
    .map(|(i, (form, status, doc, want))| {
        // A stored value is never shown: only the store of now counts.
        let mut doc = doc;
        doc["service"] = (!want).into();
        let row = add_item(&store, form, status, 20 + i as i64, i as i64, doc);
        let letter = match form {
            "conversation" => "v",
            "feed" => "f",
            "record" => "r",
            _ => "c",
        };
        (format!("{letter}-{row}"), want)
    })
    .collect();
    let marks = |v: &Value| -> std::collections::HashMap<String, Value> {
        v["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| (d["id"].as_str().unwrap().to_string(), d["service"].clone()))
            .collect()
    };
    let want = |on: bool| if on { json!(true) } else { Value::Null };
    let list = marks(&get(&store, "/api/items?limit=200").await.1);
    let brief = get(&store, "/api/brief").await.1;
    for (id, service) in &made {
        assert_eq!(list[id], want(*service), "{id} in the list");
        let one = get(&store, &format!("/api/items/{id}")).await.1;
        assert_eq!(one["service"], want(*service), "{id} on its page");
    }
    let mut seen = 0;
    for name in ["you_owe", "owed_to_you", "conversations"] {
        for (id, mark) in marks(&brief[name]) {
            assert_eq!(mark, list[&id], "{id} in {name}");
            seen += 1;
        }
    }
    assert_eq!(seen, 8);
    // Iris learns that the shop is a person: each answer follows it.
    exec(&store, "UPDATE sender SET kind = 'person'", []);
    assert!(marks(&get(&store, "/api/items?limit=200").await.1)
        .values()
        .all(Value::is_null));
}

/// A mail and the thing that it made always agree on the sender, also when two
/// sender rows differ only in the case of the address.
#[tokio::test]
async fn an_item_and_its_mail_agree_on_the_sender() {
    let dir = temp("item-mail-kind");
    let (store, _) = filled(&dir);
    exec(
        &store,
        "UPDATE header SET from_addr = 'billing@Cloud.example' WHERE message_id = 1",
        [],
    );
    let rows = ["Billing@cloud.example", "billing@cloud.example"]
        .map(|address| sender(&store, address, None));
    let ids = rows.clone().map(|row| {
        let doc = json!({"direction": "you_owe", "kind": "task", "owner": {"kind": "self"}, "counterparty": party(&row)});
        format!("c-{}", add_item(&store, "commitment", "open", 1, 1, doc))
    });
    let kinds = [None, Some("service"), Some("person"), Some("stranger")];
    let mut services = 0;
    for a in kinds {
        for b in kinds {
            for (row, kind) in rows.iter().zip([a, b]) {
                exec(
                    &store,
                    "UPDATE sender SET kind = ?2 WHERE 'p-' || id = ?1",
                    rusqlite::params![row, kind],
                );
            }
            let mail = get(&store, "/api/messages?ids=m-1").await.1;
            let service = mail["messages"][0]["sender_kind"] == "service";
            services += i32::from(service);
            for id in &ids {
                let (code, item) = get(&store, &format!("/api/items/{id}")).await;
                assert_eq!(code, StatusCode::OK);
                assert_eq!(item["service"] == true, service, "{id}: {a:?} and {b:?}");
            }
        }
    }
    // Two rows of a service, and a service with a person: the most cautious kind wins.
    assert_eq!(services, 3);
}

#[tokio::test]
async fn items_say_when_their_mail_arrived() {
    let dir = temp("mailed");
    let (store, _) = filled(&dir);
    let made: Vec<String> = [3, 1, 2]
        .into_iter()
        .zip(1..)
        .map(|(mail, n)| {
            let doc = json!({"published": "2031-01-01T00:00:00Z"});
            format!("f-{}", add_item(&store, "feed", "new", mail, n, doc))
        })
        .collect();
    store
        .write(|tx| {
            for (mail, day) in [(1, 3), (2, 1), (3, 2)] {
                let at = 1_790_000_000_000_i64 + day * 86_400_000;
                tx.execute(
                    "UPDATE message SET internal_date = ?2 WHERE id = ?1",
                    [mail, at],
                )?;
                // The header says the opposite order.
                tx.execute(
                    "UPDATE header SET date = ?2 WHERE message_id = ?1",
                    [mail, 2 * at - day * 172_800_000],
                )?;
            }
            Ok(())
        })
        .unwrap();
    let (_, p) = get(&store, "/api/items?form=feed").await;
    assert_eq!(ids(&p["items"]), [&made[1], &made[0], &made[2]]);
    let date = |day: i64| iris_api::rfc3339(1_790_000_000_000 + day * 86_400_000);
    assert_eq!(
        p["mailed"],
        json!({ &made[1]: date(3), &made[0]: date(2), &made[2]: date(1) })
    );
    // Only for the items of the page.
    let (_, p) = get(&store, "/api/items?form=feed&limit=1").await;
    assert_eq!(p["mailed"], json!({ &made[1]: date(3) }));
    // A mail that left the mailbox keeps its date.
    store
        .write(|tx| {
            tx.execute_batch(
                "UPDATE message SET gone_at = 1 WHERE id = 1; UPDATE item SET status = 'gone'",
            )?;
            Ok(())
        })
        .unwrap();
    let (_, p) = get(&store, "/api/items?form=feed&status=gone&limit=1").await;
    assert_eq!(p["mailed"], json!({ &made[1]: date(3) }));
}

#[tokio::test]
async fn items_by_id_and_by_page() {
    let dir = temp("items");
    let (store, _) = filled(&dir);
    let issuer = party("p-1");
    // Made first, from the newest of these messages: the page order is the
    // date of the origin message, not the row order.
    let r1 = add_item(
        &store,
        "record",
        "kept",
        100,
        1,
        json!({"type": "receipt", "issuer": issuer}),
    );
    let r2 = add_item(
        &store,
        "record",
        "kept",
        2,
        2,
        json!({"type": "booking", "issuer": issuer}),
    );
    let r3 = add_item(
        &store,
        "record",
        "corrected",
        3,
        3,
        json!({"type": "receipt", "issuer": issuer}),
    );
    let gone = add_item(
        &store,
        "record",
        "gone",
        4,
        4,
        json!({"type": "receipt", "issuer": issuer}),
    );

    // The row gives the ID and the status, not the stored document.
    let (code, d) = get(&store, &format!("/api/items/r-{r3}")).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(d["id"], format!("r-{r3}"));
    assert_eq!(d["status"], "corrected");
    assert_eq!(
        get(&store, &format!("/api/items/c-{r3}")).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get(&store, &format!("/api/items/m-{r3}")).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        get(&store, &format!("/api/items/r-{gone}")).await.1["status"],
        "gone"
    );

    // Pages, newest first, with no gone item.
    let (_, p) = get(&store, "/api/items?form=record&limit=2").await;
    assert_eq!(ids(&p["items"]), [format!("r-{r1}"), format!("r-{r3}")]);
    assert_eq!(p["next"], format!("r-{r3}"));
    let (_, p) = get(
        &store,
        &format!("/api/items?form=record&limit=2&before=r-{r3}"),
    )
    .await;
    assert_eq!(ids(&p["items"]), [format!("r-{r2}")]);
    assert_eq!(p["next"], Value::Null);

    // Filters.
    let (_, p) = get(&store, "/api/items?form=record&type=receipt").await;
    assert_eq!(ids(&p["items"]), [format!("r-{r1}"), format!("r-{r3}")]);
    let (_, p) = get(&store, "/api/items?status=gone").await;
    assert_eq!(ids(&p["items"]), [format!("r-{gone}")]);
    assert_eq!(
        get(&store, "/api/items?form=folder").await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        get(&store, "/api/items?type=receipt").await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        get(&store, "/api/items?before=zz").await.0,
        StatusCode::BAD_REQUEST
    );
    // A status or a type that no form has, or a limit out of range, is a 400.
    for bad in [
        "/api/items?status=opn",
        "/api/items?form=record&status=open",
        "/api/items?form=record&type=reciept",
        "/api/items?form=conversation&sort=oldest",
        "/api/items?form=record&sort=latest",
        "/api/items?sort=latest",
        "/api/items?limit=0",
        "/api/items?before=m-2",
        "/api/items?form=record&before=c-2",
        "/api/items?limit=201",
        "/api/search?q=a&limit=0",
        "/api/search?q=a&things=201",
        // The query string does not parse: still the JSON error.
        "/api/search",
        "/api/people",
        "/api/items?limit=abc",
    ] {
        let (code, v) = get(&store, bad).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{bad}");
        assert!(v["error"].is_string(), "{bad}");
    }
    assert_eq!(
        get(&store, "/api/items?status=open").await.0,
        StatusCode::OK
    );
}

/// The search finds a record by each name in its fields, and by the new name after a correction.
#[tokio::test]
async fn search_finds_a_record_by_each_name_in_its_fields() {
    let dir = temp("search-fields");
    let (store, _) = filled(&dir);
    let fields = [
        json!({"vendor": "Quillon Books", "items": [{"name": "Atlas"}]}),
        json!({"issuer_name": "Quillon Bank", "period_start": "2026-10-01"}),
        json!({"kind": "hotel", "reference": "X1", "location": "Quillon Street"}),
        json!({"event": "Quillon Live", "venue": "Hall"}),
        json!({"event": "Concert", "venue": "Quillon Hall"}),
        json!({"name": "Lease", "parties": [{"kind": "self"}, {"kind": "sender", "sender": "p-1", "name": "Quillon Homes"}]}),
        json!({"name": "Quillon Day"}),
        json!({"vendor": "Shop", "items": [{"name": "Lamp"}, {"name": "Quillon lamp"}]}),
    ];
    let count = |q: &'static str| {
        let store = store.clone();
        async move {
            let (_, v) = get(&store, &format!("/api/search?q={q}&things=20")).await;
            v["things"]["items"].as_array().unwrap().len()
        }
    };
    for (n, fields) in fields.iter().enumerate() {
        let doc = json!({"title": "A record", "issuer": {"kind": "unknown"}, "fields": fields});
        let id = add_item(&store, "record", "kept", 2, 1, doc);
        assert_eq!(count("quillon").await, n + 1, "{fields}");
        let new = fields.to_string().replace("Quillon", "Marrow");
        let set = "UPDATE item SET doc = json_set(doc, '$.fields', json(?2)) WHERE id = ?1";
        store.write(|tx| Ok(tx.execute(set, (id, &new))?)).unwrap();
        assert_eq!(
            (count("quillon").await, count("marrow").await),
            (n, 1),
            "{new}"
        );
        store
            .write(|tx| Ok(tx.execute(set, (id, fields.to_string()))?))
            .unwrap();
    }
    // The names of the keys and the kinds are no words of the record.
    for q in ["parties", "sender", "hotel"] {
        assert_eq!(count(q).await, 0, "{q}");
    }
}

/// Find looks in the things and the jobs of the person too, and says which
/// sentence of a mail has the words (issue 1293).
#[tokio::test]
async fn search_gives_the_things_the_jobs_and_a_sentence() {
    let dir = temp("search-things");
    let (store, _) = filled(&dir);
    let named = |name: &str| json!({"kind": "sender", "sender": "p-1", "name": name});
    let add = |form: &str, status: &str, source: i64, doc: Value| {
        add_item(&store, form, status, source, 1, doc)
    };
    let mine = add(
        "commitment",
        "open",
        2,
        json!({"title": "Renew the Zürich lease", "counterparty": named("Ana")}),
    );
    let owed = add(
        "commitment",
        "done",
        3,
        json!({"title": "Send the plan", "owner": named("Zurich Office")}),
    );
    let shop = add(
        "record",
        "kept",
        4,
        json!({"title": "Receipt: 24.50 EUR", "type": "receipt", "issuer": party("p-1"), "fields": {"vendor": "Zürich Books"}}),
    );
    let alert = add(
        "signal",
        "active",
        5,
        json!({"title": "Zurich login", "issuer": party("p-1")}),
    );
    // A code that is over, a thing that is gone, a letter and a conversation
    // are not there: their mail is a result.
    add("signal", "used", 5, json!({"title": "Zurich code"}));
    // Its time is over, and the engine did not change its status yet. It takes the place of no other thing.
    add(
        "signal",
        "active",
        5,
        json!({"title": "Zurich pass", "expires": "2020-01-01T00:00:00Z"}),
    );
    add("commitment", "gone", 5, json!({"title": "Zurich gone"}));
    add("feed", "new", 5, json!({"title": "Zurich weekly"}));
    add("conversation", "active", 5, json!({"title": "Zurich trip"}));
    let bad = add("commitment", "open", 6, json!({"title": "Zurich trap"}));
    exec(
        &store,
        "UPDATE message SET hostile = '[\"spam\"]' WHERE id = 6",
        [],
    );
    let job = iris_job::create(&store, "Find a flat in Zurich.", None, 1).unwrap();
    iris_job::create(&store, "Book the dentist.", None, 1).unwrap();

    let ids = |v: &Value| -> Vec<String> {
        let list = v.as_array().unwrap().iter();
        list.map(|x| x["id"].as_str().unwrap().to_string())
            .collect()
    };
    let (_, v) = get(&store, "/api/search?q=zur&open=true&things=20").await;
    // The newest mail first: the synthetic mail is in the order of its dates.
    let all =
        [("s", alert), ("r", shop), ("c", owed), ("c", mine)].map(|(k, id)| format!("{k}-{id}"));
    assert_eq!(ids(&v["things"]["items"]), all);
    assert_eq!(v["things"]["next"], Value::Null);
    assert_eq!(v["things"]["mailed"].as_object().unwrap().len(), 4);
    assert_eq!(ids(&v["jobs"]["jobs"]), [format!("j-{job}")]);
    assert_eq!(v["jobs"]["sessions"], json!({ format!("j-{job}"): null }));

    // A limit says that there is more. The full word, two words of two fields,
    // and a word that changed.
    let (_, v) = get(&store, "/api/search?q=zurich&things=2").await;
    assert_eq!(ids(&v["things"]["items"]), all[..2]);
    assert!(v["things"]["next"].is_string());
    let (_, v) = get(&store, "/api/search?q=plan%20zurich&things=9").await;
    assert_eq!(ids(&v["things"]["items"]), all[2..3]);
    exec(
        &store,
        "UPDATE item SET doc = json_set(doc, '$.title', 'Send the bike') WHERE id = ?1",
        [owed],
    );
    exec(&store, "DELETE FROM item_source WHERE item_id = ?1", [bad]);
    exec(&store, "DELETE FROM item WHERE id = ?1", [bad]);
    for (q, want) in [("plan", 0), ("bike", 1), ("trap", 0)] {
        let (_, v) = get(&store, &format!("/api/search?q={q}&things=9")).await;
        assert_eq!(v["things"]["items"].as_array().unwrap().len(), want, "{q}");
    }
    // The start of a word, no `things`, a filter, and no words: mail only.
    for q in [
        "q=zur&things=9",
        "q=zurich",
        "q=zurich%20from:ana&things=9",
        "q=&things=9",
    ] {
        let (code, v) = get(&store, &format!("/api/search?{q}")).await;
        assert_eq!(code, StatusCode::OK, "{q}");
        assert_eq!(
            (&v["things"]["items"], &v["jobs"]["jobs"]),
            (&json!([]), &json!([])),
            "{q}"
        );
    }

    // The sentence of a mail. Not when only the subject has the words, and
    // never of a hostile mail.
    for (id, subject, text) in [
        (
            1,
            "Heating",
            "Hello. The **boiler** is broken, see [the photo](https://x.example/boiler).",
        ),
        (2, "Your boiler", "It works again."),
        (6, "Prize", "Your boiler won."),
    ] {
        exec(
            &store,
            "UPDATE body SET subject = ?2, text = ?3 WHERE message_id = ?1",
            rusqlite::params![id, subject, text],
        );
    }
    let (_, v) = get(&store, "/api/search?q=boil&open=true").await;
    assert_eq!(ids(&v["messages"]).len(), 3);
    assert_eq!(v["hostile"], json!(["m-6"]));
    assert_eq!(
        v["said"],
        json!({"m-1": "The boiler is broken, see the photo."})
    );
}

#[tokio::test]
async fn brief_follows_the_queries_of_section_8() {
    let dir = temp("brief");
    let (store, _) = filled(&dir);
    let person = sender(&store, "dana@contoso.example", Some("person"));
    let service = sender(&store, "billing@shop.example", Some("service"));
    let stranger = sender(&store, "who@unknown.example", Some("stranger"));
    let undecided = sender(&store, "new@later.example", None);
    let me = json!({"kind": "self"});
    let owe = |p: &str, due: Value| json!({"direction": "you_owe", "kind": "task", "owner": me, "counterparty": party(p), "due": due});
    let owed = |p: &str| json!({"direction": "owed_to_you", "kind": "reply", "owner": party(p), "counterparty": me});

    // You owe: by due, a commitment with no due last, then by created.
    let late = add_item(
        &store,
        "commitment",
        "open",
        1,
        10,
        owe(&person, json!({"date": "2026-12-01"})),
    );
    let soon = add_item(
        &store,
        "commitment",
        "open",
        2,
        20,
        owe(&service, json!({"at": "2026-11-17T09:00:00Z"})),
    );
    // Later as text than `soon`, but earlier in time (08:00Z).
    let sooner = add_item(
        &store,
        "commitment",
        "open",
        2,
        21,
        owe(&service, json!({"at": "2026-11-17T10:00:00+02:00"})),
    );
    let no_due = add_item(
        &store,
        "commitment",
        "open",
        3,
        5,
        owe(&person, Value::Null),
    );
    add_item(
        &store,
        "commitment",
        "done",
        4,
        1,
        owe(&person, Value::Null),
    );
    add_item(
        &store,
        "commitment",
        "gone",
        4,
        1,
        owe(&person, Value::Null),
    );
    let owe_stranger = add_item(
        &store,
        "commitment",
        "open",
        5,
        30,
        owe(&stranger, Value::Null),
    );
    let owe_undecided = add_item(
        &store,
        "commitment",
        "open",
        5,
        31,
        owe(&undecided, Value::Null),
    );
    // Owed to you: oldest first.
    let new_owed = add_item(&store, "commitment", "open", 6, 50, owed(&person));
    let old_owed = add_item(&store, "commitment", "open", 7, 40, owed(&service));
    let owed_stranger = add_item(&store, "commitment", "open", 7, 41, owed(&stranger));

    let conv = |p: &str, new: i64, turn: bool, at: &str| {
        json!({"participants": [me, party(p)], "role": "direct", "messages": 2, "new": new,
               "your_turn": turn, "latest": {"at": at, "from": party(p), "snippet": "hi"}})
    };
    let c_new = add_item(
        &store,
        "conversation",
        "active",
        8,
        1,
        conv(&person, 1, false, "2026-11-10T00:00:00Z"),
    );
    let c_turn = add_item(
        &store,
        "conversation",
        "active",
        9,
        2,
        conv(&person, 0, true, "2026-11-12T00:00:00Z"),
    );
    add_item(
        &store,
        "conversation",
        "active",
        10,
        3,
        conv(&person, 0, false, "2026-11-13T00:00:00Z"),
    );
    add_item(
        &store,
        "conversation",
        "quiet",
        10,
        4,
        conv(&person, 2, true, "2026-11-13T00:00:00Z"),
    );
    let c_stranger = add_item(
        &store,
        "conversation",
        "active",
        11,
        5,
        conv(&stranger, 1, true, "2026-11-14T00:00:00Z"),
    );

    for (t, s) in [
        ("receipt", "kept"),
        ("receipt", "corrected"),
        ("booking", "kept"),
        ("receipt", "gone"),
    ] {
        add_item(
            &store,
            "record",
            s,
            12,
            1,
            json!({"type": t, "issuer": party(&service)}),
        );
    }
    // A possible duplicate of the booking counts once.
    let original: i64 = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT id FROM item WHERE json_extract(doc, '$.type') = 'booking'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    let dup_booking = add_item(
        &store,
        "record",
        "kept",
        12,
        2,
        json!({"type": "booking", "issuer": party(&service)}),
    );
    exec(
        &store,
        "UPDATE item SET duplicate_of = ?1 WHERE id = ?2",
        [original, dup_booking],
    );
    let f_new = add_item(
        &store,
        "feed",
        "new",
        13,
        1,
        json!({"publisher": party(&service), "published": "2026-11-01T00:00:00Z"}),
    );
    // Two publishers with no address in the documents: the items of one
    // publisher stay together.
    let f_newer = add_item(
        &store,
        "feed",
        "new",
        13,
        3,
        json!({"publisher": party(&service), "published": "2026-11-05T00:00:00Z"}),
    );
    // A publisher with a later sender row, but the first address.
    let first = sender(&store, "aaa@first.example", Some("service"));
    let f_first = add_item(
        &store,
        "feed",
        "new",
        13,
        5,
        json!({"publisher": party(&first), "published": "2026-11-01T00:00:00Z"}),
    );
    let f_other = add_item(
        &store,
        "feed",
        "new",
        13,
        4,
        json!({"publisher": party(&stranger), "published": "2026-11-03T00:00:00Z"}),
    );
    add_item(
        &store,
        "feed",
        "read",
        13,
        2,
        json!({"publisher": party(&service), "published": "2026-11-02T00:00:00Z"}),
    );
    let s_live = add_item(
        &store,
        "signal",
        "active",
        14,
        1,
        json!({"kind": "code", "issuer": party(&service), "expires": "2026-11-16T00:15:00Z"}),
    );
    // Active in the row, but its time passed: the engine did not mark it yet.
    add_item(
        &store,
        "signal",
        "active",
        14,
        2,
        json!({"kind": "code", "issuer": party(&service), "expires": "2026-11-15T23:59:00Z"}),
    );
    // A later text, but an earlier time (2026-11-15T23:00:00Z).
    add_item(
        &store,
        "signal",
        "active",
        14,
        3,
        json!({"kind": "code", "issuer": party(&service), "expires": "2026-11-16T01:00:00+02:00"}),
    );

    // Hostile mail: one marked message and one from a hostile sender, in the
    // last 7 days; one marked message that is older.
    let last_day = NOW - 3_600_000;
    exec(
        &store,
        "UPDATE message SET hostile = '[\"dmarc\"]', internal_date = ?1 WHERE id = 20",
        [last_day],
    );
    exec(
        &store,
        "UPDATE message SET hostile = '[\"spam\"]', internal_date = 0 WHERE id = 21",
        [],
    );
    exec(
        &store,
        "UPDATE message SET hostile = '[]', internal_date = ?1 WHERE id = 22",
        [last_day],
    );
    exec(
        &store,
        "UPDATE message SET internal_date = ?1 WHERE id = 23",
        [last_day],
    );
    exec(
        &store,
        "UPDATE header SET from_addr = 'bad@hostile.example' WHERE message_id = 23",
        [],
    );
    sender(&store, "bad@hostile.example", Some("hostile"));
    // Not understood: 3 failed tries, and not understood.
    exec(
        &store,
        "UPDATE message SET tries = 3 WHERE id IN (30, 31)",
        [],
    );
    exec(
        &store,
        "UPDATE message SET understood_at = 1 WHERE id = 31",
        [],
    );

    // A possible duplicate of `late`: the brief shows the pair once.
    let dup = add_item(
        &store,
        "commitment",
        "open",
        1,
        11,
        owe(&person, json!({"date": "2026-12-01"})),
    );
    exec(
        &store,
        "UPDATE item SET duplicate_of = ?1 WHERE id = ?2",
        [late, dup],
    );
    // A duplicate that is done is not part of the pair in You owe.
    let dup_done = add_item(
        &store,
        "commitment",
        "done",
        1,
        12,
        owe(&person, Value::Null),
    );
    exec(
        &store,
        "UPDATE item SET duplicate_of = ?1 WHERE id = ?2",
        [late, dup_done],
    );

    let b = iris_api::brief(&store, NOW).unwrap();
    let b = serde_json::to_value(b).unwrap();
    let c = |n: i64| format!("c-{n}");
    let v = |n: i64| format!("v-{n}");
    assert_eq!(
        ids(&b["you_owe"]["items"]),
        [c(sooner), c(soon), c(late), c(no_due)]
    );
    assert_eq!(b["you_owe"]["count"], 4);
    assert_eq!(b["you_owe"]["duplicates"], json!({ c(late): [c(dup)] }));
    assert_eq!(ids(&b["owed_to_you"]["items"]), [c(old_owed), c(new_owed)]);
    assert_eq!(ids(&b["conversations"]["items"]), [v(c_turn), v(c_new)]);
    assert_eq!(b["records"], json!({"booking": 1, "receipt": 2}));
    let f = |n: i64| format!("f-{n}");
    assert_eq!(
        ids(&b["feed"]["items"]),
        [f(f_first), f(f_newer), f(f_new), f(f_other)]
    );
    assert_eq!(ids(&b["signals"]["items"]), [format!("s-{s_live}")]);
    // The date of its mail, not the time when Iris made the signal. Only signals have it.
    let date: i64 = store
        .read(|c| {
            Ok(
                c.query_row("SELECT internal_date FROM message WHERE id = 14", [], |r| {
                    r.get(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(
        b["signals"]["mailed"],
        json!({ format!("s-{s_live}"): iris_api::rfc3339(date) })
    );
    assert_eq!(b["you_owe"].get("mailed"), None);
    assert_eq!(
        ids(&b["strangers"]["items"]),
        [
            c(owed_stranger),
            c(owe_undecided),
            c(owe_stranger),
            v(c_stranger)
        ]
    );
    assert_eq!(b["hostile"], 2);
    assert_eq!(b["not_understood"], 1);
    // Message 21 got the date 0 above: it is the oldest fetched message.
    assert_eq!(b["oldest_fetched"], "1970-01-01T00:00:00Z");
    // The triage proposal: the stored triage changeset, not a count of the
    // brief. Before the first triage run, nothing waits.
    assert_eq!(b["proposal"], json!({"count": 0, "verbs": {}}));
    // Triage leaves out mail that waits for its link check: end the checks,
    // as the first step of a batch run does.
    iris_understand::store::recheck_links(&store, NOW, None).unwrap();
    iris_triage::run(&store, 1, NOW).unwrap();
    let want: u64 = iris_observe::counts(&store, 1)
        .unwrap()
        .iter()
        .map(|(_, n)| n)
        .sum();
    assert!(want > 0);
    let (_, after_run) = get(&store, "/api/brief").await;
    assert_eq!(
        after_run["proposal"],
        json!({"count": want, "verbs": {"archive": want}})
    );
    // Observe mode: no rule decided an action, so Iris handled nothing.
    assert_eq!(
        after_run["handled"],
        json!({"count": 0, "verbs": {}, "today": 0})
    );
    // The old in-memory proposal is gone: the review lists the stored one.
    let (code, _) = get(&store, "/api/proposal").await;
    assert_eq!(code, StatusCode::NOT_FOUND);

    // Pages of one section: the same items in the same order as the brief.
    let mut paged = Vec::new();
    let mut after = String::new();
    loop {
        let (code, p) = get(&store, &format!("/api/brief/you_owe?limit=3{after}")).await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(p["count"], 4);
        paged.extend(ids(&p["items"]).into_iter().map(str::to_string));
        match p["next"].as_str() {
            Some(n) => after = format!("&after={n}"),
            None => break,
        }
    }
    assert_eq!(paged, ids(&b["you_owe"]["items"]));
    // A page has the duplicates of its own items only.
    let (_, p1) = get(&store, "/api/brief/you_owe?limit=1").await;
    assert_eq!(ids(&p1["items"]), [c(sooner)]);
    assert_eq!(p1["duplicates"], Value::Null);
    let after1 = p1["next"].as_str().unwrap().to_string();
    let (_, p2) = get(
        &store,
        &format!("/api/brief/you_owe?limit=1&after={after1}"),
    )
    .await;
    assert_eq!(ids(&p2["items"]), [c(soon)]);
    let (_, p3) = get(
        &store,
        &format!(
            "/api/brief/you_owe?limit=1&after={}",
            p2["next"].as_str().unwrap()
        ),
    )
    .await;
    assert_eq!(p3["duplicates"], json!({ c(late): [c(dup)] }));
    // The last item of a page leaves the section, and its sort key changes
    // (due later than all others). The next page still starts at `soon`.
    let before = exec_doc(&store, sooner);
    exec(
        &store,
        "UPDATE item SET status = 'done',
           doc = json_set(doc, '$.due', json('{\"date\": \"2027-06-01\"}')) WHERE id = ?1",
        [sooner],
    );
    let (code, p) = get(
        &store,
        &format!("/api/brief/you_owe?limit=1&after={after1}"),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(ids(&p["items"]), [c(soon)]);
    exec(
        &store,
        "UPDATE item SET status = 'open', doc = ?2 WHERE id = ?1",
        rusqlite::params![sooner, before],
    );
    assert_eq!(
        get(&store, "/api/brief/records").await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get(&store, "/api/brief/you_owe?limit=0").await.0,
        StatusCode::BAD_REQUEST
    );
    // A cursor is plain keys, not a signed value: keys before every item
    // give the section from the start.
    let made: String = r#"["you_owe",0,null,0,0]"#.bytes().map(|b| format!("{b:02x}")).collect();
    let (code, p) = get(&store, &format!("/api/brief/you_owe?limit=1&after={made}")).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(ids(&p["items"]), [c(sooner)]);
    // An empty `after`, or one that is not a cursor of the section, is a 400.
    let feed_next = get(&store, "/api/brief/feed?limit=1").await.1["next"]
        .as_str()
        .unwrap()
        .to_string();
    for bad in ["", "x", "c-1", "zz", "5b5d", &feed_next] {
        assert_eq!(
            get(&store, &format!("/api/brief/you_owe?after={bad}"))
                .await
                .0,
            StatusCode::BAD_REQUEST,
            "{bad}"
        );
    }

    // The kind of the sender of a message.
    assert_eq!(
        get(&store, "/api/messages/m-23").await.1["sender_kind"],
        "hostile"
    );
    exec(
        &store,
        "UPDATE header SET from_addr = 'DANA@contoso.example' WHERE message_id = 24",
        [],
    );
    assert_eq!(
        get(&store, "/api/messages/m-24").await.1["sender_kind"],
        "person"
    );
    // Rows whose addresses differ only in case: a row with no kind is a
    // stranger and wins over a person, and hostile wins over all.
    sender(&store, "dANA@contoso.example", None);
    assert_eq!(
        get(&store, "/api/messages/m-24").await.1["sender_kind"],
        "stranger"
    );
    // Two sender rows whose addresses differ only in case: hostile wins.
    sender(&store, "Dana@Contoso.example", Some("hostile"));
    assert_eq!(
        get(&store, "/api/messages/m-24").await.1["sender_kind"],
        "hostile"
    );
    exec(
        &store,
        "UPDATE header SET from_addr = 'nobody@nowhere.example' WHERE message_id = 25",
        [],
    );
    assert_eq!(
        get(&store, "/api/messages/m-25").await.1["sender_kind"],
        "stranger"
    );

    // The HTTP route gives the same shape.
    let (code, http) = get(&store, "/api/brief").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(http["records"], b["records"]);
}

#[tokio::test]
async fn merges_with_the_web_client_router() {
    let dir = temp("merge");
    let store = Arc::new(Store::open(&dir.0).unwrap());
    let app = iris_api::router(store, auth()).merge(iris_web::router());
    let bearer = auth().bearer();
    let send = |uri: &str| {
        let req = Request::get(uri)
            .header("host", "127.0.0.1:4800")
            .header("authorization", &bearer)
            .body(Body::empty())
            .unwrap();
        app.clone().oneshot(req)
    };
    assert_eq!(send("/api/status").await.unwrap().status(), StatusCode::OK);
    // An unknown API path is the 404 of the API, not the web page.
    let res = send("/api/nothing/here").await.unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    assert_eq!(res.headers()["content-type"], "application/json");
    // Each other path goes to the web client.
    let res = send("/").await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert!(res.headers()["content-type"]
        .to_str()
        .unwrap()
        .starts_with("text/html"));
}

#[tokio::test]
async fn needs_the_token_of_the_one_time_sign_in() {
    let dir = temp("auth");
    let (store, _) = filled(&dir);
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let app = iris_api::router(store, auth.clone());
    let send = |method: &str, uri: &str, headers: &[(&str, String)], body: &str| {
        let mut req = Request::builder()
            .method(method)
            .uri(uri)
            .header("host", "127.0.0.1:4800");
        for (k, v) in headers {
            req = req.header(*k, v);
        }
        app.clone()
            .oneshot(req.body(Body::from(body.to_string())).unwrap())
    };
    // Another local user with no token, or a wrong one, reads nothing. A
    // cookie with the secret is not a sign-in: a browser sends cookies to
    // each port of a host.
    let secret = auth.bearer()[7..].to_string();
    for uri in [
        "/api/status",
        "/api/messages/m-1",
        "/api/messages/m-1/raw",
        "/api/nothing",
    ] {
        for headers in [
            vec![],
            vec![("authorization", "Bearer 00".to_string())],
            vec![("cookie", format!("iris_session={secret}"))],
        ] {
            let res = send("GET", uri, &headers, "").await.unwrap();
            assert_eq!(res.status(), StatusCode::UNAUTHORIZED, "{uri} {headers:?}");
        }
    }
    // The sign-in address names the code in the fragment.
    let url = auth.sign_in_url().unwrap();
    let code = url
        .strip_prefix("http://127.0.0.1:4800/#code=")
        .unwrap()
        .to_string();
    // A wrong code, or a GET, does not use the code.
    let res = send("POST", "/api/session", &[], r#"{"code":"nope"}"#)
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    let res = send("GET", &format!("/api/session?code={code}"), &[], "")
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::METHOD_NOT_ALLOWED);
    // The exchange gives the token one time.
    let body = format!(r#"{{"code":"{code}"}}"#);
    let res = send("POST", "/api/session", &[], &body).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let v: Value = serde_json::from_slice(&to_bytes(res.into_body(), 1024).await.unwrap()).unwrap();
    let bearer = format!("Bearer {}", v["token"].as_str().unwrap());
    let res = send(
        "GET",
        "/api/messages/m-1/raw",
        &[("authorization", bearer)],
        "",
    )
    .await
    .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let res = send("POST", "/api/session", &[], &body).await.unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert_eq!(auth.sign_in_url(), None);
}

#[tokio::test]
async fn pages_a_section_larger_than_the_brief() {
    let dir = temp("pages");
    let (store, _) = filled(&dir);
    let a = sender(&store, "a@one.example", Some("service"));
    let b = sender(&store, "b@two.example", Some("service"));
    // 250 feed items: three publishers (one with no sender row and no
    // address, so its sort key is NULL), equal times, and no time.
    for i in 0..250i64 {
        let publisher = [a.as_str(), b.as_str(), "p-99999"][(i % 3) as usize];
        let mut doc = json!({"publisher": party(publisher)});
        if i % 5 != 0 {
            doc["published"] = json!(format!("2026-11-0{}T00:00:00Z", 1 + i % 4));
        }
        add_item(&store, "feed", "new", 13, i, doc);
    }
    let pages = |limit: u32| {
        let store = store.clone();
        async move {
            let mut all = Vec::new();
            let mut after = String::new();
            loop {
                let (code, p) = get(&store, &format!("/api/brief/feed?limit={limit}{after}")).await;
                assert_eq!(code, StatusCode::OK);
                assert_eq!(p["count"], 250);
                all.extend(ids(&p["items"]).into_iter().map(str::to_string));
                match p["next"].as_str() {
                    Some(n) => after = format!("&after={n}"),
                    None => break,
                }
            }
            all
        }
    };
    let big = pages(200).await;
    let small = pages(7).await;
    assert_eq!(big.len(), 250);
    assert_eq!(big, small);
    let unique: std::collections::HashSet<_> = big.iter().collect();
    assert_eq!(unique.len(), 250);
    let (_, brief) = get(&store, "/api/brief").await;
    assert_eq!(ids(&brief["feed"]["items"]), big[..200]);
}

/// `mailed` has the date of the mail of each signal on the page, and of no
/// other signal (issue #1266). A mail that left the mailbox keeps its date
/// (issue #1267).
#[tokio::test]
async fn a_page_of_signals_has_the_dates_of_its_mails_only() {
    let dir = temp("mailed-pages");
    let (store, _) = filled(&dir);
    for (n, mail) in [11, 12, 13].into_iter().enumerate() {
        let doc = json!({"expires": format!("2099-11-17T0{n}:00:00Z")});
        add_item(&store, "signal", "active", mail, n as i64, doc);
    }
    exec(&store, "UPDATE message SET gone_at = 5 WHERE id = ?1", [12]);
    let date = |signal: &str| -> String {
        let at = store.read(|c| {
            Ok(c.query_row(
                "SELECT m.internal_date FROM item_source s JOIN message m ON m.id = s.message_id
                 WHERE s.item_id = ?1",
                [signal[2..].parse::<i64>().unwrap()],
                |r| r.get(0),
            )?)
        });
        iris_api::rfc3339(at.unwrap())
    };
    for limit in [1, 2, 3, 200] {
        let mut after = String::new();
        loop {
            let (code, p) = get(&store, &format!("/api/brief/signals?limit={limit}{after}")).await;
            assert_eq!(code, StatusCode::OK);
            let want: serde_json::Map<String, Value> = ids(&p["items"])
                .into_iter()
                .map(|id| (id.to_string(), date(id).into()))
                .collect();
            assert!(!want.is_empty());
            assert_eq!(p["mailed"], Value::Object(want), "limit {limit}");
            match p["next"].as_str() {
                Some(n) => after = format!("&after={n}"),
                None => break,
            }
        }
    }
}

/// The six list sections of the brief.
const LISTS: [&str; 6] = [
    "you_owe",
    "owed_to_you",
    "conversations",
    "feed",
    "signals",
    "strangers",
];

/// The item count of the brief: each list section and each record type.
fn shown_total(b: &Value) -> i64 {
    LISTS
        .iter()
        .map(|s| b[s]["count"].as_i64().unwrap())
        .sum::<i64>()
        + b["records"]
            .as_object()
            .unwrap()
            .values()
            .map(|n| n.as_i64().unwrap())
            .sum::<i64>()
}

#[tokio::test]
async fn each_item_of_the_brief_is_shown_bundled_or_hidden_once() {
    // Invariant (spec 2 section 6.4): each item that the brief can show is
    // in exactly one place: its section (or record count) when shown, the
    // bundle of its rule when bundled, or the hidden count. An item with no
    // `attention` field is shown.
    for seed in 1..=12u64 {
        let dir = temp(&format!("attn-{seed}"));
        let (store, _) = filled(&dir);
        let person = sender(&store, "pat@one.example", Some("person"));
        let service = sender(&store, "news@two.example", Some("service"));
        let stranger = sender(&store, "who@three.example", Some("stranger"));
        let mut x = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        let mut next = move || {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x
        };
        let mut rows = Vec::new();
        for i in 0..60i64 {
            let (form, status, doc) = match next() % 9 {
                0 => (
                    "commitment",
                    "open",
                    json!({"direction": "you_owe", "kind": "task", "counterparty": party(&person), "owner": {"kind": "self"}}),
                ),
                1 => (
                    "commitment",
                    "open",
                    json!({"direction": "owed_to_you", "kind": "task", "owner": party(&service), "counterparty": {"kind": "self"}}),
                ),
                2 => (
                    "conversation",
                    "active",
                    json!({"new": 1, "participants": [{"kind": "self"}, party(&person)]}),
                ),
                3 => (
                    "conversation",
                    "active",
                    json!({"new": 1, "participants": [{"kind": "self"}, party(&stranger)]}),
                ),
                4 => ("feed", "new", json!({"publisher": party(&service)})),
                5 => (
                    "signal",
                    "active",
                    json!({"issuer": party(&service), "expires": "2026-11-17T00:00:00Z"}),
                ),
                6 => {
                    let kind = ["receipt", "booking"][(next() % 2) as usize];
                    (
                        "record",
                        "new",
                        json!({"type": kind, "issuer": party(&service)}),
                    )
                }
                // Not in the brief: never counted, whatever its attention.
                7 => (
                    "commitment",
                    "done",
                    json!({"direction": "you_owe", "kind": "task", "counterparty": party(&person)}),
                ),
                _ => (
                    "signal",
                    "active",
                    json!({"issuer": party(&service), "expires": "2026-11-01T00:00:00Z"}),
                ),
            };
            rows.push(add_item(&store, form, status, 13 + i % 40, i, doc));
        }
        // Possible duplicate pairs, one level deep, in the same section or
        // not. The pair counts once (spec 1 section 7.5), whatever the
        // attention of each member.
        let mut originals = Vec::new();
        for (i, row) in rows.iter().enumerate().skip(1) {
            if next() % 3 == 0 {
                let original = rows[(next() % i as u64) as usize];
                if !originals.contains(row) && original != *row {
                    exec(
                        &store,
                        "UPDATE item SET duplicate_of = ?1
                         WHERE id = ?2 AND ?1 NOT IN
                           (SELECT id FROM item WHERE duplicate_of IS NOT NULL)",
                        [original, *row],
                    );
                    originals.push(original);
                }
            }
        }
        let (_, before) = get(&store, "/api/brief").await;
        let universe = shown_total(&before);
        assert_eq!(before["hidden"], 0);
        assert!(before["bundles"].as_array().unwrap().is_empty());
        for row in &rows {
            let attention = match next() % 5 {
                0 => json!({"state": "hidden", "rule": 2, "reason": "r"}),
                1 => json!({"state": "bundled", "rule": 3, "reason": "r"}),
                2 => json!({"state": "bundled", "rule": 7, "reason": "r"}),
                3 => json!({"state": "shown"}),
                _ => continue,
            };
            exec(
                &store,
                "UPDATE item SET doc = json_set(doc, '$.attention', json(?2)) WHERE id = ?1",
                rusqlite::params![row, attention.to_string()],
            );
        }
        let (_, b) = get(&store, "/api/brief").await;
        let bundles = b["bundles"].as_array().unwrap();
        let bundled: i64 = bundles.iter().map(|x| x["count"].as_i64().unwrap()).sum();
        assert_eq!(
            shown_total(&b) + bundled + b["hidden"].as_i64().unwrap(),
            universe,
            "seed {seed}"
        );
        for s in LISTS {
            for item in b[s]["items"].as_array().unwrap() {
                let state = item["attention"]["state"].as_str().unwrap_or("shown");
                assert_eq!(state, "shown", "seed {seed} section {s}");
            }
        }
        let mut rules = Vec::new();
        for bundle in bundles {
            let rule = bundle["rule"].as_u64().unwrap();
            rules.push(rule);
            // No policy names the rule.
            assert_eq!(bundle["name"], format!("Rule {rule}"));
            // The full list of the bundle, page by page.
            let mut all = Vec::new();
            let mut after = String::new();
            loop {
                let (code, p) =
                    get(&store, &format!("/api/brief/bundle-{rule}?limit=7{after}")).await;
                assert_eq!(code, StatusCode::OK);
                for item in p["items"].as_array().unwrap() {
                    assert_eq!(item["attention"]["state"], "bundled");
                    assert_eq!(item["attention"]["rule"], rule);
                    all.push(item["id"].as_str().unwrap().to_string());
                }
                match p["next"].as_str() {
                    Some(n) => after = format!("&after={n}"),
                    None => break,
                }
            }
            assert_eq!(
                all.len() as i64,
                bundle["count"].as_i64().unwrap(),
                "seed {seed}"
            );
            let first: Vec<&str> = ids(&bundle["items"]);
            assert_eq!(
                first,
                all[..first.len()]
                    .iter()
                    .map(String::as_str)
                    .collect::<Vec<_>>()
            );
        }
        let mut sorted = rules.clone();
        sorted.sort();
        assert_eq!(rules, sorted, "bundles in the order of the rule IDs");
        // The list of hidden items, page by page, has each hidden item once,
        // with its rule and reason. With no action, the count of what Iris
        // handled is the hidden count.
        let mut hidden = Vec::new();
        let mut after = String::new();
        loop {
            let (code, p) = get(&store, &format!("/api/brief/hidden?limit=5{after}")).await;
            assert_eq!(code, StatusCode::OK);
            assert_eq!(p["count"], b["hidden"]);
            for item in p["items"].as_array().unwrap() {
                assert_eq!(item["attention"]["state"], "hidden");
                assert_eq!(item["attention"]["reason"], "r");
                hidden.push(item["id"].as_str().unwrap().to_string());
            }
            match p["next"].as_str() {
                Some(n) => after = format!("&after={n}"),
                None => break,
            }
        }
        let mut unique = hidden.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), hidden.len(), "seed {seed}");
        assert_eq!(
            hidden.len() as i64,
            b["hidden"].as_i64().unwrap(),
            "seed {seed}"
        );
        assert_eq!(
            b["handled"],
            json!({"count": b["hidden"], "verbs": {}, "today": 0})
        );
        // No policy: a bundle page is there only while the brief lists it.
        for rule in 1..=9u64 {
            let (code, _) = get(&store, &format!("/api/brief/bundle-{rule}")).await;
            let listed = rules.contains(&rule);
            assert_eq!(code == StatusCode::OK, listed, "seed {seed} rule {rule}");
        }
    }
}

/// The Records view shows this count above the table of `/api/items`.
#[tokio::test]
async fn the_count_of_a_record_type_is_the_length_of_its_list() {
    let dir = temp("record-counts");
    let (store, _) = filled(&dir);
    let service = sender(&store, "shop@two.example", Some("service"));
    let receipt = |created| {
        let doc = json!({"type": "receipt", "issuer": party(&service)});
        add_item(&store, "record", "new", 14, created, doc)
    };
    let (first, second) = (receipt(1), receipt(2));
    receipt(3);
    exec(
        &store,
        "UPDATE item SET duplicate_of = ?1 WHERE id = ?2",
        [first, second],
    );
    let (_, list) = get(&store, "/api/items?form=record&type=receipt").await;
    let shown = list["items"].as_array().unwrap().len();
    let (_, counts) = get(&store, "/api/records").await;
    assert_eq!((shown, counts), (3, json!({"receipt": 3})));
    // The brief shows a possible duplicate with its original.
    let (_, brief) = get(&store, "/api/brief").await;
    assert_eq!(brief["records"], json!({"receipt": 2}));
}

#[tokio::test]
async fn a_bundle_has_the_name_of_its_rule_and_a_bad_bundle_name_is_a_404() {
    let dir = temp("bundle-name");
    let (store, _) = filled(&dir);
    let service = sender(&store, "news@two.example", Some("service"));
    for created in [1, 2] {
        add_item(
            &store,
            "feed",
            "new",
            13,
            created,
            json!({"publisher": party(&service)}),
        );
    }
    let receipt = json!({"type": "receipt", "issuer": party(&service)});
    add_item(&store, "record", "new", 14, 3, receipt);
    std::fs::write(
        store.dir().join(iris_policy::FILE),
        "version = 0\nmode = \"observe\"\n[[rule]]\nid = 3\nname = \"Bundle the feed\"\neffect = \"bundle\"\nwhen = { form = \"feed\" }\nby = \"person\"\nadded = 2026-11-10\n[[rule]]\nid = 4\nname = \"Hide receipts\"\neffect = \"hide\"\nwhen = { record_type = \"receipt\" }\nby = \"person\"\nadded = 2026-11-10\n[[rule]]\nid = 5\nname = \"Bundle bookings\"\neffect = \"bundle\"\nwhen = { record_type = \"booking\" }\nby = \"person\"\nadded = 2026-11-10\n",
    )
    .unwrap();
    let confirm = || {
        let sha = match iris_policy::file_state(&store).unwrap() {
            iris_policy::FileState::Changed(l) => l.sha256,
            other => panic!("{other:?}"),
        };
        // The confirmation writes the attention of each item.
        iris_policy::confirm(&store, &sha, NOW / 1000).unwrap();
    };
    confirm();
    let (_, b) = get(&store, "/api/brief").await;
    assert_eq!(b["bundles"][0]["name"], "Bundle the feed");
    assert_eq!(b["bundles"][0]["count"], 2);
    assert_eq!(b["feed"]["count"], 0);
    // The full list has the letters in the bundle, and not under New. A letter that no
    // bundle has, because its document names no rule, has its place under New.
    let (_, full) = get(&store, "/api/lists/reading?rows=9,9").await;
    assert_eq!(full["bundles"], b["bundles"]);
    assert_eq!(full["shelves"][0], json!({"name": "new", "items": []}));
    let doc = json!({"attention": {"state": "bundled"}});
    let left = add_item(&store, "feed", "new", 13, 3, doc);
    let (_, full) = get(&store, "/api/lists/reading?rows=9,9").await;
    assert_eq!(ids(&full["shelves"][0]["items"]), [format!("f-{left}")]);
    exec(
        &store,
        "UPDATE item SET status = 'gone' WHERE id = ?1",
        [left],
    );
    // The brief leaves out the hidden receipt. The Records view counts it.
    assert_eq!(b["hidden"], 1);
    assert!(b["records"].get("receipt").is_none());
    let (code, counts) = get(&store, "/api/records").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(counts, json!({"receipt": 1}));
    // A bundle rule with no item yet has an empty page.
    let (code, p) = get(&store, "/api/brief/bundle-5").await;
    assert_eq!((code, p["count"].clone()), (StatusCode::OK, json!(0)));
    // A rule that is not a bundle rule, or no rule: no bundle.
    for bad in ["bundle-4", "bundle-999", "bundle-0", "bundle-4294967295"] {
        let (code, _) = get(&store, &format!("/api/brief/{bad}")).await;
        assert_eq!(code, StatusCode::NOT_FOUND, "{bad}");
    }
    for bad in ["bundle-03", "bundle-", "bundle-x", "bundle-+3", "bundles-3"] {
        let (code, _) = get(&store, &format!("/api/brief/{bad}")).await;
        assert_eq!(code, StatusCode::NOT_FOUND, "{bad}");
    }
    // A cursor of one bundle is not a cursor of another.
    let (_, p) = get(&store, "/api/brief/bundle-3?limit=1").await;
    let next = p["next"].as_str().unwrap();
    let (code, _) = get(&store, &format!("/api/brief/bundle-4?after={next}")).await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
    let (code, p) = get(&store, &format!("/api/brief/bundle-3?after={next}")).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(p["items"].as_array().unwrap().len(), 1);
    // The owner removes rule 3: its bundle goes, and the feed comes back.
    let text = std::fs::read_to_string(store.dir().join(iris_policy::FILE)).unwrap();
    let start = text.find("[[rule]]\nid = 3").unwrap();
    let end = start + 1 + text[start + 1..].find("[[rule]]").unwrap();
    std::fs::write(
        store.dir().join(iris_policy::FILE),
        format!("{}{}", &text[..start], &text[end..]),
    )
    .unwrap();
    confirm();
    let (code, _) = get(&store, "/api/brief/bundle-3").await;
    assert_eq!(code, StatusCode::NOT_FOUND);
    let (_, b) = get(&store, "/api/brief").await;
    assert_eq!(b["feed"]["count"], 2);
    assert!(b["bundles"].as_array().unwrap().is_empty());
}

/// Gives the answer that the test puts in `next`, once.
struct Oracle(std::cell::RefCell<Option<String>>);

impl iris_understand::Model for Oracle {
    fn name(&self) -> &str {
        "oracle"
    }

    fn ask(&self, _: &str, _: &str) -> Result<iris_model::Reply, iris_model::Error> {
        let text = self.0.borrow_mut().take();
        Ok(iris_model::Reply {
            text: text.unwrap_or_else(|| r#"{"items": [], "phishing": false}"#.into()),
            usage: iris_model::Usage::default(),
            stop: iris_model::Stop::End,
        })
    }
}

/// R3-06: an ask in your own sent mail shows under "Owed to you", with the
/// person you asked and the date. The whole path runs: understanding of the
/// sent message (with a model that gives the true answer), the sender axis,
/// and the brief. The recipient never wrote to you.
#[tokio::test]
async fn an_ask_that_you_send_is_owed_to_you_with_the_person_and_the_date() {
    let dir = temp("owed-sent");
    // Asks of the owner are rare in the synthetic mailbox.
    let (store, mb) = filled_n(&dir, 1500);
    let mut want = Vec::new();
    for i in 0..mb.len() {
        let t = mb.truth(i);
        let f: std::collections::BTreeMap<_, _> = mb.fields(i).into_iter().collect();
        if t.sender != Sender::Owner
            || f.get("direction").map(String::as_str) != Some("owed_to_you")
        {
            continue;
        }
        let raw = String::from_utf8_lossy(&mb.raw(i)).replace("\r\n ", " ");
        let (head, body) = raw.split_once("\r\n\r\n").unwrap();
        let to = split_addr(&field(head, "To").unwrap()).1.unwrap();
        // The subject can be MIME encoded: quote the ask in the body.
        let quote = body.lines().find(|l| l.starts_with("Can you")).unwrap();
        let item = json!({"form": "commitment", "title": "Send it", "quote": quote,
                          "direction": "owed_to_you", "kind": "task",
                          "due": {"date": f["due.date"]}});
        let model = Oracle(std::cell::RefCell::new(Some(
            json!({"items": [item], "phishing": false}).to_string(),
        )));
        let row: i64 = store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT id FROM message WHERE provider_id = ?1",
                    [format!("g{i}")],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        let out = iris_understand::store::understand(&store, row, &model, NOW).unwrap();
        assert_eq!(out.items.len(), 1, "message {i}: {out:?}");
        want.push((to, f["due.date"].clone()));
    }
    assert!(!want.is_empty(), "the mailbox has no sent ask");
    let (code, brief) = get(&store, "/api/brief").await;
    assert_eq!(code, StatusCode::OK);
    let owed = &brief["owed_to_you"];
    assert_eq!(owed["count"], want.len(), "{owed}");
    let mut got: Vec<(String, String)> = owed["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| {
            assert_eq!(d["counterparty"]["kind"], "self", "{d}");
            (
                d["owner"]["address"].as_str().unwrap().to_string(),
                d["due"]["date"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    got.sort();
    want.sort();
    assert_eq!(got, want);
}

#[tokio::test]
async fn the_draft_route_gives_a_ready_nudge_with_its_person() {
    let dir = temp("ready-nudge");
    let (store, _) = filled_n(&dir, 30);
    exec(&store, "UPDATE message SET understood_at = 1 WHERE ?1", [1]);
    exec(&store, "DELETE FROM link_check WHERE ?1", [1]);
    // The newest message of the thread of message 1 is a mail of Dana, not
    // sent by the owner. Dana promised a thing with a due date: a late promise.
    let (thread, newest): (i64, i64) = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT thread_id, (SELECT n.id FROM message n WHERE n.thread_id = m.thread_id
                                     ORDER BY coalesce(n.internal_date, 0) DESC, n.id DESC LIMIT 1)
                   FROM message m WHERE m.id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap();
    exec(
        &store,
        "DELETE FROM message_label WHERE message_id = ?1
            AND label_id IN (SELECT id FROM label WHERE provider_id = 'SENT')",
        [newest],
    );
    exec(
        &store,
        "UPDATE header SET from_addr = 'dana@contoso.example' WHERE message_id = ?1",
        [newest],
    );
    let dana = sender(&store, "dana@contoso.example", Some("person"));
    let owed = |p: &str| {
        json!({"direction": "owed_to_you", "kind": "task", "owner": party(p),
               "counterparty": {"kind": "self"}, "due": {"date": "2026-11-01"}})
    };
    let first = add_item(&store, "commitment", "open", 1, 10, owed(&dana));
    // A second commitment of the same thread, owed by Eli: the nudge goes
    // to Dana, so its line is not ready. A third one, owed by Dana again:
    // the one nudge names it too (decision D8).
    let eli = sender(&store, "eli@contoso.example", Some("person"));
    let second = add_item(&store, "commitment", "open", 1, 20, owed(&eli));
    let third = add_item(&store, "commitment", "open", 1, 30, owed(&dana));
    // The nudge that the engine saved: its `ask` is the key of now.
    let key = iris_voice::nudge_key_sql("?1", ("unixepoch('subsec') * 1000", "date('now')"));
    let prompt = iris_voice::NUDGE_PROMPT;
    exec(
        &store,
        &format!(
            "INSERT INTO reply_draft(thread_id, based_on, body, model, prompt, samples, created_at, ask)
             VALUES (?1, ?2, 'Any news, Dana?', 'fake', '{prompt}', 0, 1, {key})"
        ),
        [thread, newest],
    );
    seen_now(&store);
    let (status, draft) = get(&store, &format!("/api/threads/t-{thread}/draft")).await;
    assert_eq!(status, StatusCode::OK, "{draft}");
    assert_eq!(
        draft,
        json!({"thread": format!("t-{thread}"), "based_on": format!("m-{newest}"),
               "nudge": true, "to": "dana@contoso.example",
               "items": [format!("c-{first}"), format!("c-{third}")],
               "body": "Any news, Dana?"})
    );
    let want = vec![
        (format!("c-{first}"), json!(["draft"])),
        (format!("c-{second}"), Value::Null),
        (format!("c-{third}"), json!(["draft"])),
    ];
    let (_, brief) = get(&store, "/api/brief").await;
    assert_eq!(ready_marks(&brief["owed_to_you"]), want);
    let (_, page) = get(&store, "/api/brief/owed_to_you").await;
    assert_eq!(ready_marks(&page), want);
    // The promise is kept: the nudge is stale.
    exec(
        &store,
        "UPDATE item SET status = 'done' WHERE id = ?1",
        [first],
    );
    let (status, _) = get(&store, &format!("/api/threads/t-{thread}/draft")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

/// The draft marks of the items of `section` of a brief: the item ID and
/// its `ready` field.
fn ready_marks(section: &Value) -> Vec<(String, Value)> {
    section["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| (d["id"].as_str().unwrap().to_string(), d["ready"].clone()))
        .collect()
}

#[tokio::test]
async fn an_item_shows_a_ready_draft_of_its_thread_until_the_draft_is_stale() {
    let dir = temp("ready-draft");
    let (store, _) = filled_n(&dir, 30);
    let person = sender(&store, "dana@contoso.example", Some("person"));
    let owe = json!({"direction": "you_owe", "kind": "task", "owner": {"kind": "self"},
                     "counterparty": party(&person)});
    // Two items from messages of two threads. Understanding and the link
    // check finished each message.
    exec(&store, "UPDATE message SET understood_at = 1 WHERE ?1", [1]);
    exec(&store, "DELETE FROM link_check WHERE ?1", [1]);
    let (first, other): (i64, i64) = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT min(m.id), (SELECT min(o.id) FROM message o WHERE o.thread_id <> m.thread_id)
                 FROM message m WHERE m.thread_id = (SELECT thread_id FROM message WHERE id = 1)",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap();
    let with = add_item(&store, "commitment", "open", first, 10, owe.clone());
    let without = add_item(&store, "commitment", "open", other, 20, owe);
    // The draft of the thread of `with` answers its newest message.
    exec(
        &store,
        "INSERT INTO reply_draft(thread_id, based_on, body, model, prompt, samples, created_at)
         SELECT m.thread_id, m.id, 'Yes.', 'fake', 'draft/0.1', 0, 1 FROM message m
         WHERE m.thread_id = (SELECT thread_id FROM message WHERE id = ?1)
         ORDER BY coalesce(m.internal_date, 0) DESC, m.id DESC LIMIT 1",
        [first],
    );
    seen_now(&store);
    // The text of the draft: GET /api/threads/{t}/draft.
    let thread = format!(
        "t-{}",
        store
            .read(|c| Ok(c.query_row(
                "SELECT thread_id FROM message WHERE id = ?1",
                [first],
                |r| r.get::<_, i64>(0)
            )?))
            .unwrap()
    );
    let (status, draft) = get(&store, &format!("/api/threads/{thread}/draft")).await;
    assert_eq!(status, StatusCode::OK, "{draft}");
    assert_eq!(draft["body"], "Yes.");
    assert_eq!(draft["nudge"], false);
    // A nudge whose thread has no late commitment is stale, on both paths.
    exec(
        &store,
        "UPDATE reply_draft SET ask = '{\"to\": \"x@x.example\"}' WHERE ?1",
        [1],
    );
    let (status, _) = get(&store, &format!("/api/threads/{thread}/draft")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (_, brief) = get(&store, "/api/brief").await;
    assert_eq!(brief["you_owe"]["items"][0]["ready"], Value::Null);
    exec(&store, "UPDATE reply_draft SET ask = NULL WHERE ?1", [1]);
    let (status, _) = get(&store, "/api/threads/m-1/draft").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let ready = json!(["draft"]);
    let want = vec![
        (format!("c-{with}"), ready.clone()),
        (format!("c-{without}"), Value::Null),
    ];
    let (_, brief) = get(&store, "/api/brief").await;
    assert_eq!(ready_marks(&brief["you_owe"]), want);
    let (_, page) = get(&store, "/api/brief/you_owe").await;
    assert_eq!(ready_marks(&page), want);
    // The list of one form shows the same marks (issue 478).
    let (_, list) = get(&store, "/api/items?form=commitment").await;
    let mut marks = ready_marks(&list);
    marks.sort_by(|a, b| a.0.cmp(&b.0));
    let mut sorted = want.clone();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(marks, sorted);
    // The open model allows the field: the item with it passes its schema.
    let schema = iris_spec::validator("commitment");
    let marked = &brief["you_owe"]["items"][0];
    assert!(schema.is_valid(marked), "{marked}");
    let mut wrong = marked.clone();
    wrong["ready"] = json!(["draft", "draft"]);
    assert!(!schema.is_valid(&wrong), "{wrong}");
    wrong["ready"] = json!(["dinner"]);
    assert!(!schema.is_valid(&wrong), "{wrong}");

    // A `ready` value in the stored document is never shown: the engine
    // computes the field on each read. Both items store a wrong value.
    exec(
        &store,
        "UPDATE item SET doc = json_set(doc, '$.ready', json('[\"draft\"]')) WHERE ?1",
        [1],
    );
    let (_, brief) = get(&store, "/api/brief").await;
    assert_eq!(ready_marks(&brief["you_owe"]), want);
    let (_, one) = get(&store, &format!("/api/items/c-{without}")).await;
    assert_eq!(one["ready"], Value::Null, "{one}");

    // Hostile mail in the thread: the draft is not ready. The newest message
    // of the thread is not the origin of the item, which a read leaves out
    // while it is hostile mail (issue 112).
    exec(
        &store,
        "UPDATE message SET hostile = '[\"spoof\"]'
         WHERE id = (SELECT based_on FROM reply_draft) AND id <> ?1",
        [first],
    );
    assert_eq!(
        store
            .read(|c| Ok(c.query_row(
                "SELECT count(*) FROM message WHERE hostile = '[\"spoof\"]'",
                [],
                |r| r.get::<_, i64>(0)
            )?))
            .unwrap(),
        1
    );
    let (_, brief) = get(&store, "/api/brief").await;
    assert_eq!(
        ready_marks(&brief["you_owe"]),
        vec![
            (format!("c-{with}"), Value::Null),
            (format!("c-{without}"), Value::Null),
        ]
    );
    let (status, _) = get(&store, &format!("/api/threads/{thread}/draft")).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "a stale draft");
}

/// R6-02: the brief shows the items of each account, each with the `a-` ID
/// of its account, and the item passes the schema of model 1.1.
#[tokio::test]
async fn the_brief_shows_the_items_of_each_account() {
    let dir = temp("two-accounts");
    let (store, _) = filled_n(&dir, 30);
    let second = store.add_account("gmail", "second@example.com").unwrap();
    let person = sender(&store, "dana@contoso.example", Some("person"));
    let owe = json!({"direction": "you_owe", "kind": "task", "owner": {"kind": "self"},
                     "counterparty": party(&person)});
    exec(&store, "UPDATE message SET understood_at = 1 WHERE ?1", [1]);
    exec(&store, "DELETE FROM link_check WHERE ?1", [1]);
    let first = add_item(&store, "commitment", "open", 1, 10, owe.clone());
    let other = add_item(&store, "commitment", "open", 2, 20, owe);
    exec(
        &store,
        "UPDATE item SET account_id = ?1 WHERE id = ?2",
        [second, other],
    );
    let (_, brief) = get(&store, "/api/brief").await;
    let items = brief["you_owe"]["items"].as_array().unwrap();
    let mut shown: Vec<(String, String)> = items
        .iter()
        .map(|i| {
            (
                i["id"].as_str().unwrap().into(),
                i["account"].as_str().unwrap().into(),
            )
        })
        .collect();
    shown.sort();
    assert_eq!(
        shown,
        vec![
            (format!("c-{first}"), "a-1".to_string()),
            (format!("c-{other}"), format!("a-{second}")),
        ]
    );
    let schema = iris_spec::validator("commitment");
    for item in items {
        assert_eq!(item["model"], iris_store::MODEL);
        assert!(schema.is_valid(item), "{item}");
    }
    let mut wrong = items[0].clone();
    wrong["account"] = json!("a-0");
    assert!(!schema.is_valid(&wrong), "{wrong}");
    // A field of 1.1 in a document that claims 1.0 is not valid (spec 4, rule 2.8).
    let mut old = items[0].clone();
    old["model"] = json!("iris/1.0");
    assert!(!schema.is_valid(&old), "{old}");
    // The status lists both accounts, so the client can name each one.
    let (_, status) = get(&store, "/api/status").await;
    let addresses: Vec<&str> = status["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["address"].as_str().unwrap())
        .collect();
    assert_eq!(addresses, ["owner@example.com", "second@example.com"]);
    // A removed account leaves the brief at once, and the status at the end
    // of its delete (docs/specs/2026-11-24-remove-account.md).
    // The delete derives each engine sender kind again from the evidence
    // that stays. This test has no evidence rows, so Dana is a decision of
    // the person, which no refresh changes.
    exec(
        &store,
        "UPDATE sender SET decided_by = 'person' WHERE ?1",
        [1],
    );
    // The route refuses an address that is not the address of the ID.
    let uri = format!("/api/accounts/a-{second}/remove");
    for (address, code) in [("owner@example.com", 400), ("other@example.com", 400)] {
        let (got, _) = post(&store, &uri, json!({ "address": address })).await;
        assert_eq!(got.as_u16(), code, "{address}");
    }
    let (got, _) = post(
        &store,
        "/api/accounts/a-x/remove",
        json!({ "address": "x" }),
    )
    .await;
    assert_eq!(got, StatusCode::BAD_REQUEST);
    let (_, status) = get(&store, "/api/status").await;
    assert_eq!(status["accounts"].as_array().unwrap().len(), 2);

    let (got, status) = post(&store, &uri, json!({ "address": "second@example.com" })).await;
    assert_eq!(got, StatusCode::OK);
    assert_eq!(status["accounts"].as_array().unwrap().len(), 1);
    let (_, brief) = get(&store, "/api/brief").await;
    let ids: Vec<&str> = brief["you_owe"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [format!("c-{first}")]);
    // A second removal of the same account is a conflict.
    let (got, _) = post(&store, &uri, json!({ "address": "second@example.com" })).await;
    assert_eq!(got, StatusCode::CONFLICT);
}

async fn post(store: &Arc<Store>, uri: &str, body: Value) -> (StatusCode, Value) {
    let req = Request::post(uri)
        .header("host", "127.0.0.1:4800")
        .header("authorization", auth().bearer())
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let res = iris_api::router(store.clone(), auth())
        .oneshot(req)
        .await
        .unwrap();
    let code = res.status();
    let body = to_bytes(res.into_body(), 64 << 20).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

/// Issue 740 (review of PR #786): `waits_model` counts only live mail that
/// the understanding step marked as waiting for a model. A draft, gone mail
/// and understood mail never count, so the client never says that mail
/// waits for a model when none does.
#[tokio::test]
async fn status_counts_only_live_mail_that_waits_for_a_model() {
    let dir = temp("waits-model");
    let (store, _) = filled_n(&dir, 6);
    let (_, v) = get(&store, "/api/status").await;
    assert_eq!(v["waits_model"], 0, "no mark yet");

    exec(&store, "UPDATE message SET waits_model = 1", []);
    exec(&store, "UPDATE message SET gone_at = 1 WHERE id = 1", []);
    exec(
        &store,
        "UPDATE message SET understood_at = 1 WHERE id = 2",
        [],
    );
    exec(
        &store,
        "INSERT INTO label(account_id, provider_id, name, kind) VALUES (1, 'DRAFT', 'DRAFT', 'system')",
        [],
    );
    exec(
        &store,
        "INSERT INTO message_label(message_id, label_id)
         SELECT 3, id FROM label WHERE provider_id = 'DRAFT'",
        [],
    );
    // The mark of a model error is not a missing model.
    exec(
        &store,
        "UPDATE message SET waits_model = 2 WHERE id = 4",
        [],
    );
    let (_, v) = get(&store, "/api/status").await;
    assert_eq!(v["waits_model"], 2, "messages 5 and 6 only");
}

/// Card R6-38: `holds` of a message is empty exactly when no gate of hostile
/// mail holds it, for each mix of a mark, the label of spam, a hostile sender
/// and a link check that waits, also on a message whose text is there. A
/// released mark is no reason.
#[tokio::test]
async fn the_holds_of_a_message_agree_with_the_gates_of_hostile_mail() {
    let dir = temp("holds");
    let (store, _) = filled(&dir);
    exec(
        &store,
        "INSERT INTO label(account_id, provider_id, name, kind)
         SELECT account_id, 'SPAM', 'Junk', 'system' FROM message WHERE id = 3
         ON CONFLICT DO NOTHING",
        [],
    );
    exec(
        &store,
        "UPDATE header SET from_addr = 'x@holds.example' WHERE message_id = 3",
        [],
    );
    sender(&store, "X@holds.example", None);
    exec(&store, "DELETE FROM message_label WHERE message_id = 3", []);
    let gates = concat!(
        "UPDATE message SET tries = (SELECT ",
        iris_store::hostile_mail!(),
        " OR ",
        iris_store::may_be_hostile!(),
        " FROM message m WHERE m.id = 3) WHERE id = 3"
    );
    for marks in [None, Some("[]"), Some("[\"dmarc\"]"), Some("not JSON")] {
        for mix in 0..8 {
            let (spam, hostile, check) = (mix & 1 > 0, mix & 2 > 0, mix & 4 > 0);
            exec(
                &store,
                "UPDATE message SET hostile = ?1, released = NULL WHERE id = 3",
                [marks],
            );
            exec(&store, "DELETE FROM message_label WHERE message_id = 3", []);
            if spam {
                exec(
                    &store,
                    "INSERT INTO message_label(message_id, label_id)
                     SELECT 3, id FROM label WHERE provider_id = 'SPAM'",
                    [],
                );
            }
            exec(
                &store,
                "UPDATE sender SET kind = ?1 WHERE address = 'X@holds.example'",
                [if hostile { "hostile" } else { "service" }],
            );
            exec(&store, "DELETE FROM link_check WHERE message_id = 3", []);
            if check {
                exec(&store, "INSERT INTO link_check(message_id) VALUES (3)", []);
            }
            let mut want: Vec<&str> = Vec::new();
            want.extend((marks == Some("[\"dmarc\"]")).then_some("dmarc"));
            want.extend(spam.then_some("spam"));
            want.extend(hostile.then_some("sender"));
            want.extend(check.then_some("check"));
            if marks == Some("not JSON") && want.is_empty() {
                want.push("other");
            }
            let (_, m) = get(&store, "/api/messages/m-3").await;
            let case = format!("{marks:?} spam {spam} sender {hostile} check {check}");
            assert_eq!(m["holds"], json!(want), "{case}");
            assert_eq!(m["reading"], true, "Iris did not read this mail yet");
            assert!(m["text"].is_string(), "{case}");
            exec(&store, gates, []);
            let held: i64 = store
                .read(|c| {
                    Ok(c.query_row("SELECT tries FROM message WHERE id = 3", [], |r| r.get(0))?)
                })
                .unwrap();
            assert_eq!(held == 1, !want.is_empty(), "{case}");

            exec(
                &store,
                "UPDATE message SET released = '[\"dmarc\"]' WHERE id = 3",
                [],
            );
            want.retain(|reason| *reason != "dmarc");
            let (_, m) = get(&store, "/api/messages/m-3").await;
            assert_eq!(m["holds"], json!(want), "{case}, released");
        }
    }
}

/// Card R6-38: the list has each kind of hostile mail of any age, newest
/// first by the date of the provider, on pages that repeat and skip nothing.
#[tokio::test]
async fn the_held_list_has_each_hostile_mail_once_newest_first() {
    let dir = temp("held");
    let (store, _) = filled(&dir);
    exec(&store, "UPDATE message SET hostile = NULL", []);
    let (code, none) = get(&store, "/api/held").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(none, json!({"count": 0, "messages": [], "next": null}));

    // Three marked mails with one date, an old one, one with no date, one
    // with the label of spam, one of a hostile sender, one that is gone, and
    // one with an empty list of marks.
    for (row, marks, date) in [
        (3, "[\"dmarc\"]", Some(NOW)),
        (4, "[\"link\"]", Some(NOW)),
        (5, "[\"spoof\"]", Some(NOW)),
        (6, "[\"phishing\"]", Some(1)),
        (7, "[\"spam\"]", None),
        (8, "[]", Some(NOW - 1)),
        (9, "[]", Some(NOW + 1)),
        (10, "[\"dmarc\"]", Some(NOW)),
        (11, "[]", Some(NOW)),
    ] {
        exec(
            &store,
            "UPDATE message SET hostile = ?2, internal_date = ?3 WHERE id = ?1",
            rusqlite::params![row, marks, date],
        );
    }
    exec(&store, "UPDATE message SET gone_at = 1 WHERE id = 10", []);
    // The header date of the sender does not move a mail.
    exec(
        &store,
        "UPDATE header SET date = ?1 WHERE message_id = 6",
        [NOW * 2],
    );
    exec(
        &store,
        "INSERT INTO label(account_id, provider_id, name, kind)
         SELECT account_id, 'SPAM', 'SPAM', 'system' FROM message WHERE id = 8
         ON CONFLICT DO NOTHING",
        [],
    );
    exec(
        &store,
        "INSERT INTO message_label(message_id, label_id)
         SELECT 8, id FROM label WHERE provider_id = 'SPAM'",
        [],
    );
    exec(
        &store,
        "UPDATE header SET from_addr = 'bad@hostile.example' WHERE message_id = 9",
        [],
    );
    sender(&store, "Bad@hostile.example", Some("hostile"));

    let want = ["m-9", "m-5", "m-4", "m-3", "m-8", "m-6", "m-7"];
    let (_, all) = get(&store, "/api/held").await;
    assert_eq!(ids(&all["messages"]), want);
    assert_eq!(all["count"], 7);
    assert_eq!(all["next"], Value::Null);
    // Each mail says the date that gives it its place, here and on its own.
    let received = |m: &Value| m["received"].as_str().unwrap_or_default().to_owned();
    let dates: Vec<_> = all["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(received)
        .collect();
    assert!(dates.windows(2).all(|d| d[0] >= d[1]), "{dates:?}");
    assert_eq!(dates[5], "1970-01-01T00:00:00Z");
    assert_ne!(all["messages"][5]["date"], all["messages"][5]["received"]);
    assert_eq!(all["messages"][6]["received"], Value::Null);
    let (_, one) = get(&store, "/api/messages/m-6").await;
    assert_eq!(received(&one), dates[5]);
    // The page of a mail says which mailbox has it, with two accounts.
    assert_eq!(one["account"], "a-1");
    for limit in 1..=7 {
        let mut seen = Vec::new();
        let mut uri = format!("/api/held?limit={limit}");
        loop {
            let (code, page) = get(&store, &uri).await;
            assert_eq!(code, StatusCode::OK);
            assert_eq!(page["count"], 7);
            seen.extend(ids(&page["messages"]).into_iter().map(str::to_owned));
            let Some(next) = page["next"].as_str() else {
                break;
            };
            uri = format!("/api/held?limit={limit}&after={next}");
        }
        assert_eq!(seen, want, "limit {limit}");
    }

    // A release takes a mail out of the list at once, but not when another
    // mark, the label of spam or a hostile sender still holds it.
    for (row, marks, there) in [
        (3, "[\"dmarc\",\"link\"]", false),
        (3, "[\"dmarc\",\"phishing\"]", true),
        (8, "[\"dmarc\"]", true),
        (9, "[\"dmarc\"]", true),
    ] {
        exec(
            &store,
            "UPDATE message SET hostile = ?2, released = '[\"dmarc\",\"link\"]' WHERE id = ?1",
            rusqlite::params![row, marks],
        );
        let (_, page) = get(&store, "/api/held").await;
        let id = format!("m-{row}");
        assert_eq!(
            ids(&page["messages"]).contains(&id.as_str()),
            there,
            "{id} {marks}"
        );
        assert_eq!(page["count"], if there { 7 } else { 6 });
        let (_, m) = get(&store, &format!("/api/messages/{id}")).await;
        let holds = m["holds"].as_array().unwrap();
        assert_eq!(holds.iter().any(|h| h != "check"), there, "{id} {marks}");
    }

    // The mail of the cursor leaves the list: the next page keeps its place.
    exec(&store, "UPDATE message SET hostile = '[]' WHERE id = 5", []);
    let (_, page) = get(&store, "/api/held?after=m-5").await;
    assert_eq!(ids(&page["messages"]), want[2..]);
    for bad in [
        "after=c-5",
        "after=x",
        "after=m-999999",
        "limit=0",
        "limit=201",
    ] {
        let (code, _) = get(&store, &format!("/api/held?{bad}")).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{bad}");
    }
}

/// The brief leads to the held list, so both have the same new mails: at once
/// after a release, and with no mail that only waits for its link check.
#[tokio::test]
async fn the_brief_counts_the_mails_of_the_held_list() {
    let dir = temp("held-brief");
    let (store, _) = filled_n(&dir, 4);
    exec(
        &store,
        "UPDATE message SET hostile = NULL, internal_date = unixepoch() * 1000",
        [],
    );
    // The store marks each new mail for its link check, and no worker runs here.
    for (marks, released, count) in [
        ("[]", "[]", 0),
        ("[\"dmarc\"]", "[]", 1),
        ("[\"dmarc\"]", "[\"dmarc\"]", 0),
        ("[\"dmarc\",\"spam\"]", "[\"dmarc\"]", 1),
    ] {
        exec(
            &store,
            "UPDATE message SET hostile = ?1, released = ?2 WHERE id = 1",
            [marks, released],
        );
        let (_, brief) = get(&store, "/api/brief").await;
        let (_, held) = get(&store, "/api/held").await;
        assert_eq!(
            (&brief["hostile"], &held["count"]),
            (&json!(count), &json!(count)),
            "{marks} {released}"
        );
    }
}

/// Issue 112: an item whose origin message is hostile mail (a hostile
/// mark, the label `SPAM` or a hostile sender) is in no read of the API,
/// also when it stays in the store. It shows again when the state clears.
#[tokio::test]
async fn an_item_of_hostile_mail_is_hidden_until_the_state_clears() {
    let dir = temp("hostile-items");
    let (store, _) = filled_n(&dir, 4);
    store.put_labels(1, &[("SPAM", "SPAM", "system")]).unwrap();
    let feed = add_item(
        &store,
        "feed",
        "new",
        1,
        1,
        json!({"status": "new", "publisher": {"address": "news@example.com"},
               "published": "2026-11-01T00:00:00Z"}),
    );
    let record = add_item(&store, "record", "active", 1, 2, json!({"type": "receipt"}));
    // A record of another message stays in each read.
    let other = add_item(&store, "record", "active", 2, 3, json!({"type": "receipt"}));
    // The brief counts the hostile mail of the last 7 days.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    exec(
        &store,
        "UPDATE message SET internal_date = ?1 WHERE id = 1",
        [now],
    );
    let (f, r, o) = (
        format!("f-{feed}"),
        format!("r-{record}"),
        format!("r-{other}"),
    );
    let shown = hostile_reads(&store, &f, &r).await;
    assert!(
        shown.0.contains(&f) && shown.0.contains(&r) && shown.0.contains(&o),
        "{shown:?}"
    );
    assert_eq!(shown.1, vec![f.clone()]);
    assert_eq!(shown.2, json!({"receipt": 2}));
    assert_eq!((shown.3, shown.4), (StatusCode::OK, StatusCode::OK));
    assert_eq!(shown.5, json!([f.clone(), r.clone()]));
    assert_eq!(shown.6, 0);
    let states: [(&str, &str); 3] = [
        ("UPDATE message SET hostile = '[\"lookalike\"]' WHERE id = 1", "UPDATE message SET hostile = '[]' WHERE id = 1"),
        ("INSERT INTO message_label(message_id, label_id) SELECT 1, id FROM label WHERE provider_id = 'SPAM'",
         "DELETE FROM message_label WHERE message_id = 1 AND label_id = (SELECT id FROM label WHERE provider_id = 'SPAM')"),
        ("INSERT INTO sender(address, kind) SELECT from_addr, 'hostile' FROM header WHERE message_id = 1
            ON CONFLICT(address) DO UPDATE SET kind = 'hostile'",
         "UPDATE sender SET kind = 'person' WHERE address = (SELECT from_addr FROM header WHERE message_id = 1)"),
    ];
    for (set, clear) in states {
        exec(&store, set, []);
        let hidden = hostile_reads(&store, &f, &r).await;
        assert!(
            !hidden.0.contains(&f) && !hidden.0.contains(&r) && hidden.0.contains(&o),
            "{set}: {hidden:?}"
        );
        assert!(hidden.1.is_empty(), "{set}: {hidden:?}");
        assert_eq!(hidden.2, json!({"receipt": 1}), "{set}");
        assert_eq!(
            (hidden.3, hidden.4),
            (StatusCode::NOT_FOUND, StatusCode::NOT_FOUND),
            "{set}"
        );
        assert_eq!(hidden.5, json!([]), "{set}");
        // Each state counts as hostile mail of the brief (spec 1, section 8).
        assert_eq!(hidden.6, 1, "{set}");
        exec(&store, clear, []);
        assert_eq!(hostile_reads(&store, &f, &r).await, shown, "{clear}");
    }
}

/// The reads of the hostile item test: the IDs of `/api/items`, the IDs of
/// the feed of the brief, the record counts of the brief, and the status of
/// `/api/items/{feed}` and `/api/items/{record}`, and the items of the mail
/// view of the origin message, and the count of hostile mail of the brief.
async fn hostile_reads(
    store: &Arc<Store>,
    feed: &str,
    record: &str,
) -> (
    Vec<String>,
    Vec<String>,
    Value,
    StatusCode,
    StatusCode,
    Value,
    Value,
) {
    let ids_of = |v: &Value| -> Vec<String> {
        v["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| d["id"].as_str().unwrap().to_string())
            .collect()
    };
    let (_, items) = get(store, "/api/items?limit=100").await;
    let (_, brief) = get(store, "/api/brief").await;
    (
        ids_of(&items),
        ids_of(&brief["feed"]),
        brief["records"].clone(),
        get(store, &format!("/api/items/{feed}")).await.0,
        get(store, &format!("/api/items/{record}")).await.0,
        get(store, "/api/messages/m-1").await.1["items"].clone(),
        brief["hostile"].clone(),
    )
}

/// Decision D1: the status gives the time zone of the owner, so the client
/// offers the days of Later in that zone.
#[tokio::test]
async fn status_gives_the_time_zone_of_the_owner() {
    let dir = temp("time-zone");
    let (store, _) = filled_n(&dir, 1);
    let (_, v) = get(&store, "/api/status").await;
    let computer = jiff::tz::TimeZone::system();
    assert_eq!(v["time_zone"], serde_json::json!(computer.iana_name()));
    assert_eq!(v["time_zone_set"], false);
    store.set_time_zone(Some("Asia/Kolkata")).unwrap();
    let (_, v) = get(&store, "/api/status").await;
    assert_eq!(v["time_zone"], "Asia/Kolkata");
    assert_eq!(v["time_zone_set"], true);
}

/// Issue 891: the web client sets the time zone of the owner, as `iris
/// zone` does. A name that the computer does not know, a missing key and
/// another key are a 400, and nothing is written. Null goes back to the
/// time zone of the computer.
#[tokio::test]
async fn the_person_sets_the_time_zone_from_the_web_client() {
    let dir = temp("zone-set");
    let (store, _) = filled_n(&dir, 1);
    let computer = serde_json::json!(jiff::tz::TimeZone::system().iana_name());

    let (code, v) = post(
        &store,
        "/api/zone",
        serde_json::json!({ "zone": "Asia/Kolkata" }),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(
        v,
        serde_json::json!({ "time_zone": "Asia/Kolkata", "time_zone_set": true })
    );
    let (_, s) = get(&store, "/api/status").await;
    assert_eq!(s["time_zone"], "Asia/Kolkata");

    for bad in [
        serde_json::json!({ "zone": "Mars/Olympus" }),
        serde_json::json!({ "zone": "" }),
        serde_json::json!({ "zone": 5 }),
        serde_json::json!({}),
        serde_json::json!({ "zone": "Europe/Berlin", "more": 1 }),
    ] {
        let (code, _) = post(&store, "/api/zone", bad.clone()).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{bad}");
        let (_, s) = get(&store, "/api/status").await;
        assert_eq!(s["time_zone"], "Asia/Kolkata", "nothing written for {bad}");
    }

    let (code, v) = post(&store, "/api/zone", serde_json::json!({ "zone": null })).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(
        v,
        serde_json::json!({ "time_zone": computer, "time_zone_set": false })
    );
}

/// Issue 891 review: the status reads the time zone and `time_zone_set`
/// from one read, so a change of the zone at the same time never gives a
/// mixed pair (the old zone with the new flag, or the reverse).
#[test]
fn the_time_zone_and_its_flag_always_agree_while_the_zone_changes() {
    let dir = temp("zone-pair");
    let (store, _) = filled_n(&dir, 1);
    let computer = jiff::tz::TimeZone::system().iana_name().map(str::to_string);
    // A zone that is not the zone of the computer, so the two states differ.
    let zone = ["Asia/Kolkata", "Pacific/Chatham"]
        .into_iter()
        .find(|z| computer.as_deref() != Some(*z))
        .unwrap();
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let writer = {
        let (store, stop) = (store.clone(), stop.clone());
        std::thread::spawn(move || {
            let mut on = false;
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                on = !on;
                store.set_time_zone(on.then_some(zone)).unwrap();
            }
        })
    };
    for _ in 0..300 {
        let s = iris_api::status(&store).unwrap();
        let want = if s.time_zone_set {
            Some(zone.to_string())
        } else {
            computer.clone()
        };
        assert_eq!(s.time_zone, want, "set = {}", s.time_zone_set);
        let z = iris_api::zone(&store).unwrap();
        let want = if z["time_zone_set"] == true {
            serde_json::json!(zone)
        } else {
            serde_json::json!(computer)
        };
        assert_eq!(z["time_zone"], want, "{z}");
    }
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    writer.join().unwrap();
}

/// Save a summary of each thread of the store that is ready now: it reads
/// the newest message that a reply can answer, with the basis of the
/// thread (issue 478).
fn summarize_all(store: &Store) {
    let threads = "SELECT DISTINCT thread_id FROM message";
    exec(
        store,
        &format!(
            "INSERT INTO thread_summary(thread_id, based_on, basis, text, model, prompt, created_at)
             SELECT t.thread_id, (SELECT m.id {} {} {} LIMIT 1), {}, 'Dana asked for the venue.',
                    'fake', 'summary/0.1', 1000
               FROM ({threads}) t WHERE ?1",
            iris_voice::messages_sql("t.thread_id"),
            iris_voice::ANSWERABLE,
            iris_voice::NEWEST,
            iris_summary::basis_sql("t.thread_id")
        ),
        [1],
    );
}

/// Issue 478: an item that needs the person shows the summary of its
/// thread in `ready` and at `GET /api/items/{id}/summary`, until the
/// summary is stale. An item that does not need the person shows neither,
/// also in the same thread. Red if `ready` lacks `summary`, if it does not
/// read the item filter, or if it does not check the basis.
#[tokio::test]
async fn an_item_that_needs_you_shows_the_summary_of_its_thread_until_it_is_stale() {
    let dir = temp("ready-summary");
    let (store, _) = filled_n(&dir, 30);
    let person = sender(&store, "dana@contoso.example", Some("person"));
    let owe = json!({"direction": "you_owe", "kind": "task", "owner": {"kind": "self"},
                     "counterparty": party(&person)});
    exec(&store, "UPDATE message SET understood_at = 1 WHERE ?1", [1]);
    exec(&store, "DELETE FROM link_check WHERE ?1", [1]);
    let first: i64 = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT min(id) FROM message WHERE thread_id = (SELECT thread_id FROM message WHERE id = 1)",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    let with = add_item(&store, "commitment", "open", first, 10, owe.clone());
    // A closed item of the same thread does not need the person.
    let closed = add_item(&store, "commitment", "closed", first, 20, owe);
    let (_, brief) = get(&store, "/api/brief").await;
    assert_eq!(
        ready_marks(&brief["you_owe"]),
        vec![(format!("c-{with}"), Value::Null)]
    );
    let (status, _) = get(&store, &format!("/api/items/c-{with}/summary")).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "no summary yet");

    summarize_all(&store);
    let want = vec![(format!("c-{with}"), json!(["summary"]))];
    let (_, brief) = get(&store, "/api/brief").await;
    assert_eq!(ready_marks(&brief["you_owe"]), want);
    let (_, page) = get(&store, "/api/brief/you_owe").await;
    assert_eq!(ready_marks(&page), want);
    let (_, list) = get(&store, "/api/items?form=commitment").await;
    let mut marks = ready_marks(&list);
    marks.sort_by(|a, b| a.0.cmp(&b.0));
    let mut sorted = vec![
        (format!("c-{with}"), json!(["summary"])),
        (format!("c-{closed}"), Value::Null),
    ];
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(marks, sorted);
    let (status, summary) = get(&store, &format!("/api/items/c-{with}/summary")).await;
    assert_eq!(status, StatusCode::OK, "{summary}");
    assert_eq!(summary["text"], "Dana asked for the venue.");
    assert_eq!(summary["model"], "fake");
    assert_eq!(summary["created"], "1970-01-01T00:00:01Z");
    assert!(
        summary["based_on"].as_str().unwrap().starts_with("m-"),
        "{summary}"
    );
    let (status, _) = get(&store, &format!("/api/items/c-{closed}/summary")).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "the item does not need you");
    let (status, _) = get(&store, "/api/items/c-999999/summary").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = get(&store, "/api/items/zz/summary").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // The item page reads no `ready`.
    let (_, one) = get(&store, &format!("/api/items/c-{with}")).await;
    assert_eq!(one["ready"], Value::Null, "{one}");
    // The open model 1.4 allows the value, and 1.3 does not (rule 2.8).
    let schema = iris_spec::validator("commitment");
    let marked = brief["you_owe"]["items"][0].clone();
    assert_eq!(marked["model"], iris_store::MODEL);
    assert!(schema.is_valid(&marked), "{marked}");
    let mut old = marked.clone();
    old["model"] = json!("iris/1.3");
    assert!(!schema.is_valid(&old), "{old}");

    // A new text of the newest message of the snapshot: the basis changes,
    // so the summary is stale on both paths.
    exec(
        &store,
        "UPDATE body SET text = text || ' (changed)' WHERE message_id = (SELECT based_on FROM thread_summary s
           WHERE s.thread_id = (SELECT thread_id FROM message WHERE id = ?1))",
        [first],
    );
    exec(&store, "DELETE FROM link_check WHERE ?1", [1]);
    let (_, brief) = get(&store, "/api/brief").await;
    assert_eq!(
        ready_marks(&brief["you_owe"]),
        vec![(format!("c-{with}"), Value::Null)]
    );
    let (status, _) = get(&store, &format!("/api/items/c-{with}/summary")).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "a stale summary");
}

/// The summary of an item and the condition that the item needs the person
/// come from one snapshot of the store. The writer keeps two states, each
/// in one transaction: the item is open with the summary text "Open.", or
/// the item is closed with the summary text "Closed.". So in each
/// snapshot, the item needs the person only with the text "Open.", and the
/// route never gives "Closed.". A route that reads the item and the summary
/// in two snapshots can see the open item, then the text of the closed one.
#[test]
fn the_summary_route_reads_the_item_and_the_summary_in_one_snapshot() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let dir = temp("summary-snapshot");
    let (store, _) = filled_n(&dir, 30);
    let person = sender(&store, "dana@contoso.example", Some("person"));
    let owe = json!({"direction": "you_owe", "kind": "task", "owner": {"kind": "self"},
                     "counterparty": party(&person)});
    exec(&store, "UPDATE message SET understood_at = 1 WHERE ?1", [1]);
    exec(&store, "DELETE FROM link_check WHERE ?1", [1]);
    let first: i64 = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT min(id) FROM message WHERE thread_id = (SELECT thread_id FROM message WHERE id = 1)",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    let item = add_item(&store, "commitment", "open", first, 10, owe);
    let id = format!("c-{item}");
    summarize_all(&store);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    assert!(iris_api::summary(&store, &id, now).unwrap().is_some());
    exec(
        &store,
        "CREATE TABLE kept AS SELECT * FROM thread_summary WHERE thread_id = (SELECT thread_id FROM message WHERE id = ?1)",
        [first],
    );
    exec(
        &store,
        "UPDATE thread_summary SET text = 'Open.' WHERE ?1",
        [1],
    );

    let stop = Arc::new(AtomicBool::new(false));
    let writer = {
        let (s, stop) = (store.clone(), stop.clone());
        std::thread::spawn(move || {
            let mut closed = false;
            while !stop.load(Ordering::Relaxed) {
                closed = !closed;
                s.write(|tx| {
                    let (status, text) = if closed { ("closed", "Closed.") } else { ("open", "Open.") };
                    tx.execute(
                        "UPDATE item SET status = ?2 WHERE id = ?1",
                        rusqlite::params![item, status],
                    )?;
                    tx.execute(
                        "UPDATE thread_summary SET text = ?1 WHERE thread_id IN (SELECT thread_id FROM kept)",
                        [text],
                    )?;
                    Ok(())
                })
                .unwrap();
            }
        })
    };
    let mut seen = 0;
    for _ in 0..2000 {
        if let Some(summary) = iris_api::summary(&store, &id, now).unwrap() {
            assert_eq!(summary["text"], "Open.", "the summary of a closed item");
            seen += 1;
        }
    }
    assert!(seen > 0, "the route gave no summary");
    stop.store(true, Ordering::Relaxed);
    writer.join().unwrap();
}

/// Gives each reply draft the set of the messages of its thread that a
/// reply can answer now, as a save does (#479).
fn seen_now(store: &Store) {
    exec(
        store,
        &format!(
            "UPDATE reply_draft SET seen = ({})",
            iris_voice::seen_sql(&iris_voice::messages_sql("reply_draft.thread_id"))
        ),
        [],
    );
}
