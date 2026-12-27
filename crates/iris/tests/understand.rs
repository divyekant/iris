//! The commands of cost control (tracker items R1-15): `iris model` and
//! `iris understand`, with a fake local model server. No key, no network.

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use common::*;
use iris::cost::Key;
use iris::engine::Worker;
use iris_fakegmail::FakeGmail;
use iris_store::Store;
use iris_synth::Mailbox;

const KEY: &str = "test-key-not-real-4242";

/// A data folder with a synced synthetic mailbox.
fn synced(name: &str) -> (Arc<Store>, FakeGmail) {
    let fake = FakeGmail::start(Mailbox::new(3, 12)).unwrap();
    let tokens = token_server();
    let store = Arc::new(Store::open(&data_dir(name)).unwrap());
    add_account(&store, &gmail(fake.base_url()));
    Worker::new(store.clone(), gmail(fake.base_url()), 1, Some(tokens.uri))
        .sync()
        .unwrap();
    (store, fake)
}

/// Runs `iris` with `stdin` as standard input (not a terminal).
fn iris_in(store: &Store, args: &[&str], stdin: &str) -> (bool, String, String) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_iris"))
        .args(args)
        .arg("--data")
        .arg(store.dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // The command can exit before it reads standard input (a refused
    // argument), so a broken pipe here is not an error.
    let _ = child.stdin.take().unwrap().write_all(stdin.as_bytes());
    let out = child.wait_with_output().unwrap();
    (
        out.status.success(),
        String::from_utf8(out.stdout).unwrap(),
        String::from_utf8(out.stderr).unwrap(),
    )
}

fn iris(store: &Store, args: &[&str]) -> (bool, String, String) {
    iris_in(store, args, "")
}

/// A local OpenAI-compatible server: each request gets a valid answer with
/// no item. Gives the base URL and the count of requests.
fn model_server() -> (String, Arc<AtomicUsize>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1", l.local_addr().unwrap());
    let count = Arc::new(AtomicUsize::new(0));
    let c = count.clone();
    std::thread::spawn(move || {
        for s in l.incoming() {
            let Ok(mut s) = s else { continue };
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut len = 0;
            loop {
                let mut line = String::new();
                if r.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0; len];
            let _ = r.read_exact(&mut body);
            c.fetch_add(1, Ordering::SeqCst);
            let answer = r#"{"choices":[{"index":0,"message":{"role":"assistant","content":"{\"items\": [], \"phishing\": false}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5}}"#;
            let _ = write!(
                s,
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}",
                answer.len()
            );
        }
    });
    (url, count)
}

/// As [`model_server`], but the first `fail` requests get HTTP 500.
fn flaky_model_server(fail: usize) -> (String, Arc<AtomicUsize>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1", l.local_addr().unwrap());
    let count = Arc::new(AtomicUsize::new(0));
    let c = count.clone();
    std::thread::spawn(move || {
        for s in l.incoming() {
            let Ok(mut s) = s else { continue };
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut len = 0;
            loop {
                let mut line = String::new();
                if r.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0; len];
            let _ = r.read_exact(&mut body);
            let n = c.fetch_add(1, Ordering::SeqCst);
            let (status, answer) = if n < fail {
                ("500 Internal Server Error", "{}")
            } else {
                (
                    "200 OK",
                    r#"{"choices":[{"index":0,"message":{"role":"assistant","content":"{\"items\": [], \"phishing\": false}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5}}"#,
                )
            };
            let _ = write!(
                s,
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}",
                answer.len()
            );
        }
    });
    (url, count)
}

fn col(store: &Store, sql: &str) -> Option<i64> {
    store
        .read(|c| Ok(c.query_row(sql, [], |r| r.get(0))?))
        .unwrap()
}

#[test]
fn a_local_model_runs_and_a_second_run_makes_zero_calls() {
    let (store, _fake) = synced("local-run");
    let (url, calls) = model_server();
    let (ok, out, err) = iris(&store, &["model", "set", "local", &url, "local-1"]);
    assert!(ok, "{err}");
    assert!(out.contains("version 1"), "{out}");
    let (ok, out, err) = iris(&store, &["understand"]);
    assert!(ok, "{err}");
    assert!(out.contains("Stop: done"), "{out}");
    let first = calls.load(Ordering::SeqCst);
    assert!(first > 0);
    let (ok, out, _) = iris(&store, &["understand"]);
    assert!(ok);
    assert!(out.contains(" 0 calls"), "{out}");
    assert_eq!(
        calls.load(Ordering::SeqCst),
        first,
        "the second run is free"
    );
}

#[test]
fn a_remote_local_model_is_refused() {
    let (store, _fake) = synced("remote");
    for url in [
        "https://remote.example/v1",
        "http://127.0.0.1@remote.example/v1",
        "http://10.1.2.3:8080/v1",
    ] {
        let (ok, _, err) = iris(&store, &["model", "set", "local", url, "m"]);
        assert!(!ok, "{url}");
        assert!(err.contains("not on this machine"), "{err}");
    }
    assert_eq!(col(&store, "SELECT count(*) FROM model_setting"), Some(0));
}

/// A query or a fragment changes the request path, so it is refused
/// (#135). The error does not show the URL: a query can hold a secret.
#[test]
fn a_local_model_url_with_a_query_is_refused_and_not_shown() {
    let (store, _fake) = synced("query");
    for url in [
        "http://localhost:8080/v1?token=secret-1",
        "http://127.0.0.1:8080/v1#secret-1",
        "http://a:secret-1@127.0.0.1/v1",
    ] {
        let (ok, out, err) = iris(&store, &["model", "set", "local", url, "m"]);
        assert!(!ok, "{url}");
        assert!(
            !err.contains("secret-1") && !out.contains("secret-1"),
            "{err}"
        );
    }
    assert_eq!(col(&store, "SELECT count(*) FROM model_setting"), Some(0));
    // A stored row from before the check fails at the run, with no secret.
    let (ok, _, err) = iris(
        &store,
        &["model", "set", "local", "http://127.0.0.1:9/v1", "m"],
    );
    assert!(ok, "{err}");
    store
        .write(|tx| {
            Ok(tx.execute(
                "UPDATE model_setting SET base_url = 'http://127.0.0.1:9/v1?token=secret-1'",
                [],
            )?)
        })
        .unwrap();
    let (ok, out, err) = iris(&store, &["understand"]);
    assert!(!ok, "{out}");
    assert!(err.contains("query or a fragment"), "{err}");
    assert!(
        !err.contains("secret-1") && !out.contains("secret-1"),
        "{err}"
    );
}

#[test]
fn the_key_comes_from_stdin_and_is_never_shown() {
    let (store, _fake) = synced("key");
    let args = [
        "model",
        "set",
        "anthropic",
        "model-x",
        "--no-check",
        "--price-in",
        "3",
        "--price-out",
        "15",
    ];
    let (ok, out, err) = iris_in(&store, &args, &format!("{KEY}\n"));
    assert!(ok, "{err}");
    assert!(!out.contains(KEY) && !err.contains(KEY));
    let (ok, out, err) = iris(&store, &["model", "show"]);
    assert!(ok, "{err}");
    assert!(out.contains("Key: set"), "{out}");
    assert!(out.contains("3 USD in, 15 USD out"), "{out}");
    assert!(out.contains("Budget: none approved"), "{out}");
    assert!(!out.contains(KEY) && !err.contains(KEY));
    // The stored key is sealed.
    let sealed: Vec<u8> = store
        .read(|c| Ok(c.query_row("SELECT api_key FROM model_setting", [], |r| r.get(0))?))
        .unwrap();
    assert!(!String::from_utf8_lossy(&sealed).contains(KEY));
    assert_eq!(store.unseal(&sealed).unwrap(), KEY.as_bytes());
    // A run with no budget makes no call, and its errors hold no key.
    let (ok, out, err) = iris(&store, &["understand"]);
    assert!(ok, "{err}");
    assert!(
        out.contains(" 0 calls") && out.contains("Stop: budget"),
        "{out}"
    );
    assert!(!out.contains(KEY) && !err.contains(KEY));
}

#[test]
fn bad_prices_are_refused_before_any_write() {
    let (store, _fake) = synced("prices");
    for (p_in, p_out) in [
        ("-1", "1"),
        ("1e309", "1"),
        ("1", "1001"),
        ("1.1234567", "1"),
    ] {
        let args = [
            "model",
            "set",
            "anthropic",
            "m",
            "--price-in",
            p_in,
            "--price-out",
            p_out,
        ];
        let (ok, _, _) = iris_in(&store, &args, &format!("{KEY}\n"));
        assert!(!ok, "{p_in} {p_out}");
    }
    assert_eq!(col(&store, "SELECT count(*) FROM model_setting"), Some(0));
}

#[test]
fn the_estimate_makes_no_call_and_writes_a_receipt() {
    let (store, _fake) = synced("estimate");
    let set = [
        "model",
        "set",
        "anthropic",
        "m",
        "--no-check",
        "--price-in",
        "1",
        "--price-out",
        "5",
    ];
    assert!(iris_in(&store, &set, &format!("{KEY}\n")).0);
    let (ok, out, err) = iris(&store, &["understand", "--estimate"]);
    assert!(ok, "{err}");
    assert!(out.contains("Messages to understand: "), "{out}");
    assert!(out.contains("Cost: about "), "{out}");
    let code = out
        .split("--approve ")
        .nth(1)
        .and_then(|r| r.split_whitespace().next())
        .unwrap()
        .to_string();
    assert_eq!(code.len(), 32);
    assert_eq!(
        col(&store, "SELECT count(*) FROM understand_estimate"),
        Some(1)
    );
    assert_eq!(col(&store, "SELECT count(*) FROM understand_run"), Some(0));
    // With no terminal, the approval is refused.
    let (ok, _, err) = iris_in(
        &store,
        &["understand", "--approve", &code, "--budget", "5"],
        "5\n",
    );
    assert!(!ok);
    assert!(err.contains("needs a terminal"), "{err}");
    assert_eq!(
        col(&store, "SELECT budget_micro_usd FROM model_setting"),
        None
    );
}

#[test]
fn a_code_approves_one_time_for_its_model_version_only() {
    let (store, _fake) = synced("approve");
    let now = iris::engine::now_ms();
    let local = |url: &str| iris::cost::NewModel {
        local: false,
        base_url: url.into(),
        model: "m".into(),
        price: Some((1_000_000, 1_000_000)),
        api_key: Some(Key::New(KEY.into())),
        max_tokens: 100,
        timeout_s: 10,
    };
    iris::cost::set_model(&store, &local("https://api.anthropic.com"), Duration::ZERO).unwrap();
    let code = |store: &Store| {
        let out = iris::cost::estimate(store, now).unwrap();
        out.split("--approve ")
            .nth(1)
            .and_then(|r| r.split_whitespace().next())
            .unwrap()
            .to_string()
    };
    assert!(
        iris::cost::approve(&store, "0000", 5, Duration::ZERO, &|| now).is_err(),
        "unknown code"
    );
    let c = code(&store);
    assert!(
        iris::cost::approve(&store, &c, 5, Duration::ZERO, &|| now
            + iris::cost::RECEIPT_MS
            + 1)
        .is_err(),
        "old code"
    );
    iris::cost::approve(&store, &c, 5_000_000, Duration::ZERO, &|| now).unwrap();
    assert_eq!(
        col(&store, "SELECT budget_micro_usd FROM model_setting"),
        Some(5_000_000)
    );
    assert!(
        iris::cost::approve(&store, &c, 9, Duration::ZERO, &|| now).is_err(),
        "one time"
    );
    // A new model version refuses the code of the old one, and clears the budget.
    let c = code(&store);
    iris::cost::set_model(&store, &local("https://api.anthropic.com"), Duration::ZERO).unwrap();
    assert_eq!(
        col(&store, "SELECT budget_micro_usd FROM model_setting"),
        None
    );
    assert!(
        iris::cost::approve(&store, &c, 5, Duration::ZERO, &|| now).is_err(),
        "other version"
    );
}

#[test]
fn model_set_waits_for_the_run_lock() {
    let (store, _fake) = synced("lock");
    let local = iris::cost::NewModel {
        local: true,
        base_url: "http://127.0.0.1:9/v1".into(),
        model: "m".into(),
        price: None,
        api_key: None,
        max_tokens: 100,
        timeout_s: 10,
    };
    let held = iris_understand::batch::lock(&store).unwrap();
    let err = iris::cost::set_model(&store, &local, Duration::ZERO).unwrap_err();
    assert!(err.to_string().contains("a run is in progress"), "{err}");
    let (ok, _, err) = iris(&store, &["understand"]);
    assert!(!ok);
    assert!(err.to_string().contains("a run is in progress"), "{err}");
    // The holder stops when the command waits, as a run does.
    let s = store.clone();
    let holder = std::thread::spawn(move || {
        while !iris_understand::batch::wanted(&s) {
            std::thread::sleep(Duration::from_millis(5));
        }
        drop(held);
    });
    let (ok, _, err) = iris(
        &store,
        &["model", "set", "local", "http://127.0.0.1:9/v1", "m"],
    );
    assert!(ok, "{err}");
    holder.join().unwrap();
}

/// A server that gives the same answer to each request.
fn one_answer(status: &'static str, body: &'static str) -> String {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for s in l.incoming() {
            let Ok(mut s) = s else { continue };
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut line = String::new();
            while r.read_line(&mut line).unwrap_or(0) > 0 && line != "\r\n" {
                line.clear();
            }
            let _ = write!(
                s,
                "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    url
}

fn empty_store(name: &str) -> Arc<Store> {
    Arc::new(Store::open(&data_dir(name)).unwrap())
}

const ANTHROPIC: &str = "https://api.anthropic.com";

fn hosted(url: &str, model: &str, key: Option<&str>) -> iris::cost::NewModel {
    iris::cost::NewModel {
        local: false,
        base_url: url.into(),
        model: model.into(),
        price: Some((1_000_000, 1_000_000)),
        api_key: key.map(|k| Key::New(k.into())),
        max_tokens: 100,
        timeout_s: 10,
    }
}

/// The text of the stored key for `url`.
fn stored(store: &Store, url: &str) -> Option<String> {
    iris::cost::stored_key(store, url).unwrap().map(|k| k.text)
}

/// Invariant: the key of a new row is the key that the caller checked, or
/// nothing is written.
#[test]
fn a_new_model_keeps_the_key_of_the_same_server_only() {
    let store = empty_store("keep-key");
    let set = |m| iris::cost::set_model(&store, &m, Duration::ZERO);
    let keep = |url: &str, model: &str| {
        let mut m = hosted(url, model, None);
        m.api_key = iris::cost::stored_key(&store, ANTHROPIC)
            .unwrap()
            .map(Key::Stored);
        m
    };
    let err = set(hosted(ANTHROPIC, "a", None)).unwrap_err();
    assert!(err.to_string().contains("no API key"), "{err}");
    assert_eq!(col(&store, "SELECT count(*) FROM model_setting"), Some(0));

    assert_eq!(set(hosted(ANTHROPIC, "a", Some(KEY))), Ok(1));
    assert_eq!(set(keep(ANTHROPIC, "b")), Ok(2));
    assert_eq!(stored(&store, ANTHROPIC).as_deref(), Some(KEY));

    // Another URL never gets the key.
    assert_eq!(stored(&store, "https://other.example"), None);
    assert!(set(keep("https://other.example", "a")).is_err());
    assert_eq!(stored(&store, ANTHROPIC).as_deref(), Some(KEY));

    // The key changes between the check and the save: nothing is written.
    let checked = keep(ANTHROPIC, "c");
    let row = iris::cost::hosted_row(&store).unwrap();
    iris::cost::set_key(&store, "key-2", &row, Duration::ZERO, &|| 1_000).unwrap();
    let err = set(checked).unwrap_err();
    assert!(
        err.to_string().contains("changed during this command"),
        "{err}"
    );
    assert_eq!(stored(&store, ANTHROPIC).as_deref(), Some("key-2"));
    assert_eq!(col(&store, "SELECT version FROM model_setting"), Some(2));

    // A local model gets no key, and the key is gone.
    let checked = keep(ANTHROPIC, "c");
    let mut local = hosted("http://127.0.0.1:9/v1", "m", None);
    (local.local, local.price) = (true, None);
    assert_eq!(set(local), Ok(3));
    assert_eq!(
        col(
            &store,
            "SELECT count(*) FROM model_setting WHERE api_key IS NULL"
        ),
        Some(1)
    );
    assert!(set(checked).is_err(), "the key is not there now");
}

#[test]
fn a_new_key_keeps_the_model_and_the_budget_and_ends_the_wait() {
    let store = empty_store("new-key");
    let set_key = |row: &_, key| iris::cost::set_key(&store, key, row, Duration::ZERO, &|| 1_000);
    assert!(iris::cost::hosted_row(&store).is_err(), "no model");
    iris::cost::set_model(&store, &hosted(ANTHROPIC, "a", Some(KEY)), Duration::ZERO).unwrap();
    store
        .write(|tx| {
            Ok(tx.execute(
                "UPDATE model_setting SET budget_micro_usd = 7, retry_failures = 3, retry_at = 9000",
                [],
            )?)
        })
        .unwrap();
    // The key was checked against another model: refused.
    let row = iris::cost::hosted_row(&store).unwrap();
    let mut other = iris::cost::hosted_row(&store).unwrap();
    other.version = 2;
    assert!(set_key(&other, "key-2").is_err());
    assert_eq!(stored(&store, ANTHROPIC).as_deref(), Some(KEY));
    set_key(&row, "key-2").unwrap();
    // A second command that read the old key replaces nothing (#1211).
    assert!(set_key(&row, "key-3").is_err());
    assert_eq!(stored(&store, ANTHROPIC).as_deref(), Some("key-2"));
    assert_eq!(
        col(
            &store,
            "SELECT count(*) FROM model_setting WHERE model = 'a' AND version = 1
               AND budget_micro_usd = 7 AND retry_failures = 0 AND retry_at = 1000"
        ),
        Some(1)
    );
}

#[test]
fn the_check_refuses_only_a_definite_answer() {
    let check = |url: &str| iris::cost::check_hosted(url, "m", KEY);
    assert_eq!(check(&one_answer("200 OK", "{}")), Ok(None));
    let err = check(&one_answer("401 Unauthorized", "{}")).unwrap_err();
    assert!(err.to_string().contains("refused the API key"), "{err}");
    let err = check(&one_answer("404 Not Found", "{}")).unwrap_err();
    assert!(err.to_string().contains("no model"), "{err}");
    for url in [
        one_answer("403 Forbidden", "{}"),
        one_answer("500 Internal Server Error", "{}"),
        one_answer("429 Too Many Requests", "{}"),
        "http://127.0.0.1:9".into(),
    ] {
        assert!(matches!(check(&url), Ok(Some(_))), "{url}");
    }
}

#[test]
fn model_list_marks_the_model_and_gives_the_known_prices() {
    let store = empty_store("list");
    let (ok, _, err) = iris(&store, &["model", "list"]);
    assert!(!ok && err.contains("No model is set"), "{err}");
    let url = one_answer(
        "200 OK",
        r#"{"data": [{"id": "claude-opus-5-6", "display_name": "Claude Opus 5.6"}, {"id": "new-1"}]}"#,
    );
    let m = hosted(&url, "claude-opus-5-6", Some(KEY));
    iris::cost::set_model(&store, &m, Duration::ZERO).unwrap();
    let (ok, out, err) = iris(&store, &["model", "list"]);
    assert!(ok, "{err}");
    assert!(
        out.contains("* claude-opus-5-6  Claude Opus 5.6  4 USD in, 20 USD out\n"),
        "{out}"
    );
    assert!(out.contains("\n  new-1\n"), "{out}");
}

#[test]
fn model_set_needs_the_key_one_time_and_fills_in_a_known_price() {
    let store = empty_store("set-hosted");
    let run = |args: &[&str], stdin: &str| {
        let (ok, out, err) = iris_in(&store, &[&["model"], args].concat(), stdin);
        assert!(!out.contains(KEY) && !err.contains(KEY), "{out} {err}");
        (ok, out, err)
    };
    let set = ["set", "anthropic", "claude-opus-5-6", "--no-check"];
    let (ok, _, err) = run(&set, "");
    assert!(!ok && err.contains("no API key"), "{err}");
    let (ok, _, err) = run(&set, "two words\n");
    assert!(!ok && err.contains("has a space"), "{err}");
    let (ok, out, err) = run(&set, &format!("{KEY}\n"));
    assert!(ok, "{err}");
    assert!(out.contains("Price: 4 USD in, 20 USD out"), "{out}");

    // Another model: no key, and the output says so.
    let (ok, out, err) = run(&["set", "anthropic", "claude-haiku-5-5", "--no-check"], "");
    assert!(ok, "{err}");
    assert!(out.contains("uses the stored API key"), "{out}");
    let prices = |i, o| format!("SELECT price_in = {i} AND price_out = {o} FROM model_setting");
    assert_eq!(col(&store, &prices(100_000, 500_000)), Some(1));
    let (_, out, _) = run(&["show"], "");
    assert!(
        out.contains("more than 100000 prompt tokens: 5 times"),
        "{out}"
    );

    // A price that Iris does not know, and a price that the person gives.
    let (ok, _, err) = run(&["set", "anthropic", "new-1", "--no-check"], "");
    assert!(!ok && err.contains("--price-in"), "{err}");
    let priced = ["set", "anthropic", "new-1", "--no-check", "--price-in", "3"];
    assert!(!run(&priced, "").0, "one price only");
    let (ok, _, err) = run(&[&priced[..], &["--price-out", "9"]].concat(), "");
    assert!(ok, "{err}");
    assert_eq!(col(&store, &prices(3_000_000, 9_000_000)), Some(1));

    // A new key.
    let (ok, out, err) = run(&["key", "--no-check"], "key-2\n");
    assert!(ok, "{err}");
    assert!(!out.contains("key-2"), "{out}");
    let key = || stored(&store, ANTHROPIC);
    assert_eq!(key().as_deref(), Some("key-2"));
    let new_key = [&set[..], &["--new-key"]].concat();
    assert!(run(&new_key, &format!("{KEY}\n")).0);
    assert_eq!(key().as_deref(), Some(KEY));
}

#[test]
fn a_receipt_that_gets_old_while_the_prompt_waits_does_not_approve() {
    let (store, _fake) = synced("expire");
    let model = iris::cost::NewModel {
        local: false,
        base_url: "https://api.anthropic.com".into(),
        model: "m".into(),
        price: Some((1_000_000, 1_000_000)),
        api_key: Some(Key::New(KEY.into())),
        max_tokens: 100,
        timeout_s: 10,
    };
    iris::cost::set_model(&store, &model, Duration::ZERO).unwrap();
    let t0 = iris::engine::now_ms();
    let out = iris::cost::estimate(&store, t0).unwrap();
    let code = out
        .split("--approve ")
        .nth(1)
        .and_then(|r| r.split_whitespace().next())
        .unwrap()
        .to_string();
    // The first clock read is at the prompt; the second is after the input.
    let reads = std::cell::Cell::new(0);
    let clock = || {
        reads.set(reads.get() + 1);
        if reads.get() == 1 {
            t0 + iris::cost::RECEIPT_MS - 1
        } else {
            t0 + iris::cost::RECEIPT_MS + 1
        }
    };
    let mut sink = Vec::new();
    let r = iris::cost::confirm(&store, &code, "5", &mut "5\n".as_bytes(), &mut sink, &clock);
    assert!(r.is_err(), "{r:?}");
    assert_eq!(
        col(&store, "SELECT budget_micro_usd FROM model_setting"),
        None
    );
    // With the same clock at both reads, the same input approves.
    let r = iris::cost::confirm(&store, &code, "5", &mut "5\n".as_bytes(), &mut sink, &|| t0);
    assert!(r.is_ok(), "{r:?}");
    assert_eq!(
        col(&store, "SELECT budget_micro_usd FROM model_setting"),
        Some(5_000_000)
    );
}

#[test]
fn the_run_after_a_sync_tries_again_after_a_model_error() {
    let (store, _fake) = synced("retry");
    let (url, calls) = flaky_model_server(1);
    let (ok, _, err) = iris(&store, &["model", "set", "local", &url, "local-1"]);
    assert!(ok, "{err}");
    let pending = "SELECT count(*) FROM message WHERE understood_at IS NULL";
    let before = col(&store, pending).unwrap();
    let now = iris::engine::now_ms();
    let run = |at: i64| iris::cost::after_sync(&store, at).unwrap();
    // The server fails: the run stops and starts a wait.
    let r = run(now);
    assert!(
        matches!(r, iris::cost::AfterSync::Ran { retry: true, .. }),
        "{r:?}"
    );
    let failed = calls.load(Ordering::SeqCst);
    // During the wait: no call; the mail that needs the model waits.
    let r = run(now + 1_000);
    assert!(
        matches!(r, iris::cost::AfterSync::Ran { retry: false, .. }),
        "{r:?}"
    );
    assert_eq!(calls.load(Ordering::SeqCst), failed, "no call in the wait");
    // After the wait, with no other change, the server is called again,
    // and the mail is read.
    let after = now + iris_understand::batch::RETRY_FIRST_MS + 1_000;
    let r = run(after);
    assert!(
        matches!(r, iris::cost::AfterSync::Ran { retry: false, .. }),
        "{r:?}"
    );
    assert!(calls.load(Ordering::SeqCst) > failed);
    assert!(col(&store, pending).unwrap() < before);
    assert_eq!(run(after + 1_000), iris::cost::AfterSync::Idle);
}

/// The wait after a model error belongs to the model version that failed,
/// and only a run that holds the lock clears the marks of that wait.
#[test]
fn the_wait_after_a_model_error_is_for_that_model_and_under_the_lock() {
    use iris::cost::AfterSync;
    let (store, _fake) = synced("retry-scope");
    let (url, calls) = flaky_model_server(1);
    let (ok, _, err) = iris(&store, &["model", "set", "local", &url, "local-1"]);
    assert!(ok, "{err}");
    let waits = "SELECT count(*) FROM message WHERE waits_model <> 0";
    let now = iris::engine::now_ms();
    let run = |at: i64| iris::cost::after_sync(&store, at).unwrap();
    assert!(matches!(run(now), AfterSync::Ran { retry: true, .. }));
    // In the wait: the mail that needs the model gets the mark.
    run(now + 1_000);
    let marked = col(&store, waits).unwrap();
    assert!(marked > 0);
    // More turns in the wait are idle and add no run row.
    let rows = "SELECT count(*) FROM understand_run";
    let n = col(&store, rows);
    assert_eq!(run(now + 2_000), AfterSync::Idle);
    assert_eq!(run(now + 3_000), AfterSync::Idle);
    assert_eq!(col(&store, rows), n, "idle turns in the wait keep no row");
    // `iris understand` reads the marked mail at once (#155): the batch
    // test a_manual_run_reads_mail_that_waits_for_the_model_wait.
    // The wait has ended, but another run holds the lock: this run clears
    // no mark, so a mark set by the other run stays.
    let after = now + iris_understand::batch::RETRY_FIRST_MS + 1_000;
    let held = iris_understand::batch::lock(&store).unwrap();
    assert_eq!(run(after), AfterSync::Busy);
    assert_eq!(col(&store, waits), Some(marked));
    drop(held);
    // A new model in the wait: the next run calls it at once.
    let (ok, _, err) = iris(&store, &["model", "set", "local", &url, "local-2"]);
    assert!(ok, "{err}");
    let before = calls.load(Ordering::SeqCst);
    assert!(matches!(
        run(now + 2_000),
        AfterSync::Ran { retry: false, .. }
    ));
    assert!(
        calls.load(Ordering::SeqCst) > before,
        "the new model is called"
    );
    assert_eq!(col(&store, waits), Some(0));
}

#[test]
fn mail_refused_for_the_budget_waits_until_an_approval() {
    let (store, _fake) = synced("budget-wait");
    let model = iris::cost::NewModel {
        local: false,
        // A closed port: a call fails, and no mail leaves the machine.
        base_url: "http://127.0.0.1:9".into(),
        model: "m".into(),
        price: Some((1_000_000, 1_000_000)),
        api_key: Some(Key::New(KEY.into())),
        max_tokens: 100,
        timeout_s: 1,
    };
    iris::cost::set_model(&store, &model, Duration::ZERO).unwrap();
    let now = iris::engine::now_ms();
    // New mail: the free steps run, the paid calls are refused, and the
    // mail waits.
    let r = iris::cost::after_sync(&store, now).unwrap();
    assert!(
        matches!(r, iris::cost::AfterSync::Ran { retry: false, .. }),
        "{r:?}"
    );
    assert!(col(&store, "SELECT count(*) FROM message WHERE waits_model = 1").unwrap() > 0);
    assert_eq!(
        iris::cost::after_sync(&store, now).unwrap(),
        iris::cost::AfterSync::Idle
    );
    // The estimate counts the mail that waits: the approval pays for it.
    let out = iris::cost::estimate(&store, now).unwrap();
    assert!(!out.contains("Messages to understand: 0"), "{out}");
    let code = out
        .split("--approve ")
        .nth(1)
        .and_then(|r| r.split_whitespace().next())
        .unwrap()
        .to_string();
    iris::cost::approve(&store, &code, 5_000_000, Duration::ZERO, &|| now).unwrap();
    assert_eq!(
        col(&store, "SELECT count(*) FROM message WHERE waits_model = 1"),
        Some(0),
        "the approval clears the marks"
    );
    assert!(matches!(
        iris::cost::after_sync(&store, now).unwrap(),
        iris::cost::AfterSync::Ran { .. }
    ));
}

#[test]
fn iris_understand_writes_the_attention_of_new_items() {
    let (store, _fake) = synced("understand-attention");
    // An active `hide` rule for the feed (spec 2 section 6.4).
    std::fs::write(
        store.dir().join(iris_policy::FILE),
        "version = 0\nmode = \"observe\"\n[[rule]]\nid = 1\nname = \"Hide the feed\"\neffect = \"hide\"\nwhen = { form = \"feed\" }\nby = \"person\"\nadded = 2026-11-16\n",
    )
    .unwrap();
    let sha = match iris_policy::file_state(&store).unwrap() {
        iris_policy::FileState::Changed(l) => l.sha256,
        other => panic!("{other:?}"),
    };
    assert!(matches!(
        iris_policy::confirm(&store, &sha, 1_800_000_000).unwrap(),
        iris_policy::Confirm::Done { .. }
    ));
    // A new item after the confirmation, as an understanding run makes it.
    store
        .write(|tx| {
            tx.execute(
                "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
                 SELECT 'feed', account_id, 'new', '{}', 0, 0 FROM message LIMIT 1",
                [],
            )?;
            tx.execute(
                "INSERT INTO item_source(item_id, message_id, role)
                 SELECT last_insert_rowid(), min(id), 'origin' FROM message",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    // With no model, the run fails. The attention is written all the same.
    let _ = iris(&store, &["understand"]);
    let state: Option<String> = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT json_extract(doc, '$.attention.state') FROM item WHERE form = 'feed'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(state.as_deref(), Some("hidden"));
}

/// Each turn of the understanding thread runs the proposal step of
/// matters after the run, also when the run is idle, with the hourly gate.
#[test]
fn an_idle_turn_runs_the_hourly_proposal_step() {
    let (store, _fake) = synced("matters-turn");
    let (url, calls) = model_server();
    let (ok, _, err) = iris(&store, &["model", "set", "local", &url, "local-1"]);
    assert!(ok, "{err}");
    let (ok, _, err) = iris(&store, &["understand"]);
    assert!(ok, "{err}");
    let eligible = col(
        &store,
        "SELECT count(DISTINCT m.thread_id) FROM item i
           JOIN item_source s ON s.item_id = i.id AND s.role = 'origin'
           JOIN message m ON m.id = s.message_id
          WHERE i.form IN ('commitment', 'conversation', 'record')",
    )
    .unwrap_or(0);
    assert!(eligible >= 2, "the mailbox gives candidates of 2 threads");
    let before = calls.load(Ordering::SeqCst);
    let now = iris::engine::now_ms();
    iris::engine::understand_turn(&store, now);
    assert_eq!(
        calls.load(Ordering::SeqCst),
        before + 1,
        "one proposal call"
    );
    assert_eq!(col(&store, "SELECT tried_at FROM matter_run"), Some(now));
    // The next turn: the run is idle and the hourly gate holds.
    iris::engine::understand_turn(&store, now + 10_000);
    assert_eq!(calls.load(Ordering::SeqCst), before + 1);
}

/// The measure "time to the first brief" ends with no person and no API
/// request: `iris understand` checks the brief after its run, also when
/// the run fails.
#[test]
fn iris_understand_records_the_first_brief() {
    let (store, _fake) = synced("first-brief");
    let brief = |s: &Store| {
        col(
            s,
            "SELECT count(*) FROM measure_time WHERE name = 'brief' AND at IS NOT NULL",
        )
    };
    assert_eq!(brief(&store), Some(0));
    let mut doc = iris_spec::read_json(&iris_spec::schema_dir().join("examples").join("feed.json"));
    doc["id"] = serde_json::json!("f-1");
    doc["status"] = serde_json::json!("new");
    store
        .write(|tx| {
            tx.execute(
                "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
                 SELECT 'feed', account_id, 'new', ?1, 0, 0 FROM message LIMIT 1",
                [doc.to_string()],
            )?;
            tx.execute(
                "INSERT INTO item_source(item_id, message_id, role)
                 SELECT last_insert_rowid(), min(id), 'origin' FROM message",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    let _ = iris(&store, &["understand"]);
    assert_eq!(brief(&store), Some(1));
}

/// Each turn of the understanding thread runs the nudge step (R3-07): a
/// late ask gets one call of the draft prompt.
#[test]
fn a_turn_runs_the_nudge_step() {
    let (store, _fake) = synced("nudge-turn");
    let (url, calls) = model_server();
    let (ok, _, err) = iris(&store, &["model", "set", "local", &url, "local-1"]);
    assert!(ok, "{err}");
    let (ok, _, err) = iris(&store, &["understand"]);
    assert!(ok, "{err}");
    // An ask that the owner sent 3 days ago to a known person, and its
    // commitment. The sender rows stay as the mail makes them.
    let (person, ana): (i64, String) = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT id, address FROM sender WHERE kind = 'person' ORDER BY id LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap();
    let now = iris::engine::now_ms();
    let account = col(&store, "SELECT min(id) FROM account").unwrap();
    store
        .put_labels(account, &[("SENT", "SENT", "system")])
        .unwrap();
    let me: String = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT address FROM account WHERE id = ?1",
                [account],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    let ids = store
        .put_messages(
            account,
            &[iris_store::NewMessage {
                provider_id: "nudge-ask".into(),
                thread_provider_id: "nudge-thread".into(),
                internal_date: Some(now - 3 * 86_400_000),
                labels: vec!["SENT".into()],
                header: iris_store::Header {
                    from_addr: Some(me.clone()),
                    to_addrs: Some(ana),
                    ..Default::default()
                },
                body: Some(iris_store::Body {
                    subject: "Slides".into(),
                    sender: me,
                    text: "Ana, can you send the slides?".into(),
                }),
                ..Default::default()
            }],
        )
        .unwrap();
    store
        .write(|tx| {
            tx.execute(
                "UPDATE message SET understood_at = 1 WHERE id = ?1",
                [ids[0]],
            )?;
            tx.execute("DELETE FROM link_check WHERE message_id = ?1", [ids[0]])?;
            // The `sent` evidence that iris-senders writes from the raw
            // headers (this test message has no raw file).
            tx.execute(
                "INSERT INTO sender_evidence(message_id, address, rule, content_sha256)
                 SELECT ?1, address, 'sent', (SELECT content_sha256 FROM message WHERE id = ?1)
                   FROM sender WHERE id = ?2",
                [ids[0], person],
            )?;
            tx.execute(
                "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
                 VALUES ('commitment', ?1, 'open', json_object('direction', 'owed_to_you',
                         'owner', json_object('kind', 'sender', 'sender', 's-' || ?2)),
                         1, 1)",
                [account, person],
            )?;
            tx.execute(
                "INSERT INTO item_source(item_id, message_id, role)
                 VALUES (last_insert_rowid(), ?1, 'origin')",
                [ids[0]],
            )?;
            Ok(())
        })
        .unwrap();
    // The fake server gives no valid matters answer: the hourly gate of
    // matters holds, so its failure does not start the model wait.
    store
        .write(|tx| {
            tx.execute("INSERT INTO matter_run(id, tried_at) VALUES (1, ?1)", [now])?;
            Ok(())
        })
        .unwrap();
    let drafts = |s: &Store| {
        col(
            s,
            &format!(
                "SELECT count(*) FROM understand_run WHERE prompt = '{}'",
                iris_voice::NUDGE_PROMPT
            ),
        )
    };
    assert_eq!(drafts(&store), Some(0));
    let before = calls.load(Ordering::SeqCst);
    iris::engine::understand_turn(&store, now);
    // The fake server gives no "body": one call, no draft.
    assert_eq!(drafts(&store), Some(1));
    assert!(calls.load(Ordering::SeqCst) > before);
    assert_eq!(col(&store, "SELECT count(*) FROM reply_draft"), Some(0));
}

/// Each turn of the understanding thread runs the summary step (issue
/// 478): a long thread of an item that needs the person gets a model call
/// and a try row. Red if `understand_turn` does not call the step.
#[test]
fn a_turn_runs_the_summary_step() {
    let (store, _fake) = synced("summary-turn");
    let (url, calls) = model_server();
    let (ok, _, err) = iris(&store, &["model", "set", "local", &url, "local-1"]);
    assert!(ok, "{err}");
    let (ok, _, err) = iris(&store, &["understand"]);
    assert!(ok, "{err}");
    let (person, ana): (i64, String) = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT id, address FROM sender WHERE kind = 'person' ORDER BY id LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap();
    let now = iris::engine::now_ms();
    let account = col(&store, "SELECT min(id) FROM account").unwrap();
    // A thread of 5 messages from a known person: long enough for a summary.
    let msgs: Vec<iris_store::NewMessage> = (0..5)
        .map(|i| iris_store::NewMessage {
            provider_id: format!("summary-{i}"),
            thread_provider_id: "summary-thread".into(),
            internal_date: Some(now - (10 - i) * 3_600_000),
            labels: vec!["INBOX".into()],
            header: iris_store::Header {
                from_addr: Some(ana.clone()),
                ..Default::default()
            },
            body: Some(iris_store::Body {
                subject: "The venue".into(),
                sender: ana.clone(),
                text: format!("Part {i} of the plan for the venue."),
            }),
            ..Default::default()
        })
        .collect();
    let ids = store.put_messages(account, &msgs).unwrap();
    store
        .write(|tx| {
            for id in &ids {
                tx.execute("UPDATE message SET understood_at = 1 WHERE id = ?1", [id])?;
                tx.execute("DELETE FROM link_check WHERE message_id = ?1", [id])?;
            }
            tx.execute(
                "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
                 VALUES ('commitment', ?1, 'open', json_object('direction', 'owed_to_you',
                         'owner', json_object('kind', 'sender', 'sender', 's-' || ?2)),
                         1, 1)",
                [account, person],
            )?;
            tx.execute(
                "INSERT INTO item_source(item_id, message_id, role)
                 VALUES (last_insert_rowid(), ?1, 'origin')",
                [ids[0]],
            )?;
            // The hourly gate of matters holds, so its failure does not
            // start the model wait.
            tx.execute("INSERT INTO matter_run(id, tried_at) VALUES (1, ?1)", [now])?;
            Ok(())
        })
        .unwrap();
    let thread: i64 = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT thread_id FROM message WHERE id = ?1",
                [ids[0]],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    let tries = |s: &Store| {
        col(
            s,
            &format!("SELECT count(*) FROM thread_summary_try WHERE thread_id = {thread}"),
        )
    };
    assert_eq!(tries(&store), Some(0));
    let before = calls.load(Ordering::SeqCst);
    iris::engine::understand_turn(&store, now);
    // The fake server gives no "summary": the step calls, records the try
    // as invalid and saves no summary.
    assert_eq!(tries(&store), Some(1));
    assert_eq!(
        col(
            &store,
            &format!("SELECT invalid FROM thread_summary_try WHERE thread_id = {thread}")
        ),
        Some(1)
    );
    assert!(calls.load(Ordering::SeqCst) > before);
    assert_eq!(col(&store, "SELECT count(*) FROM thread_summary"), Some(0));
}
