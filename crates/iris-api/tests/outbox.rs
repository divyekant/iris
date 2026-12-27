//! The outbox of the web client (docs/specs/2026-11-17-held-outbox.md,
//! section 6): GET /api/outbox and POST /api/outbox/{d-N}/cancel.

use std::path::PathBuf;
use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use iris_api::Auth;
use iris_changeset::{add_action, create, submit, Author, AuthorKind, Verb};
use iris_store::Store;
use serde_json::{json, Value};
use tower::ServiceExt;

const OWNER: &str = "owner@example.com";

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn temp(name: &str) -> TempDir {
    let dir = std::env::temp_dir().join(format!("iris-api-outbox-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    TempDir(dir)
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// Account 1 and draft d-1: a new mail to priya that the apply made.
fn store(dir: &TempDir) -> Arc<Store> {
    let s = Store::open(&dir.0).unwrap();
    s.add_account("gmail", OWNER).unwrap();
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO changeset(author_kind, created_at) VALUES ('person', 0);
             INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
               VALUES (1, 1, 1, 'draft', '{\"accounts\":[\"a-1\"]}', '{}');",
        )?;
        let c = iris_compose::Content {
            to: vec!["priya@example.com".into()],
            cc: vec!["dana@example.com".into()],
            subject: "Q4 plan".into(),
            body: "Hello".into(),
            ..Default::default()
        }
        .check()
        .unwrap();
        let raw = iris_compose::compose(OWNER, "iris.1@example.com", &c, None, 1);
        tx.execute(
            "INSERT INTO draft(account_id, provider_id, message_id_hdr, content, hash, raw,
                               action_id, created_at, updated_at)
             VALUES (1, 'r1', 'iris.1@example.com', '{}', ?1, ?2, 1, 0, 0)",
            rusqlite::params![iris_compose::hash(&c, None), raw],
        )?;
        Ok(())
    })
    .unwrap();
    Arc::new(s)
}

/// Submit a send of d-1 as the person and approve it at `at`. Gives its ID.
fn approved_send(s: &Store, at: i64) -> i64 {
    approved_send_of(s, "d-1", at)
}

/// Drafts d-2 to d-`last`: copies of d-1, each from its own draft action.
fn more_drafts(s: &Store, last: i64) {
    s.write(|tx| {
        for n in 2..=last {
            tx.execute(
                "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
                 VALUES (1, 1, ?1, 'draft', '{\"accounts\":[\"a-1\"]}', '{}')",
                [n],
            )?;
            let action = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO draft(account_id, provider_id, message_id_hdr, content, hash, raw,
                                   action_id, created_at, updated_at)
                 SELECT account_id, 'r' || ?1, 'iris.' || ?1 || '@example.com', content, hash,
                        raw, ?2, 0, 0 FROM draft WHERE id = 1",
                rusqlite::params![n, action],
            )?;
        }
        Ok(())
    })
    .unwrap();
}

/// Submit a send of `draft` as the person and approve it at `at`. Gives its ID.
fn approved_send_of(s: &Store, draft: &str, at: i64) -> i64 {
    let who = Author {
        kind: AuthorKind::Person,
        name: None,
        session: None,
        job: None,
    };
    let cs = create(s, &who, at).unwrap();
    add_action(s, cs, &who, Verb::Send, &[draft], &Default::default(), None).unwrap();
    submit(s, cs, &who, "Send.", at).unwrap();
    s.write(|tx| {
        let id: i64 = tx.query_row(
            "SELECT id FROM changeset_action WHERE changeset_id = ?1",
            [cs],
            |r| r.get(0),
        )?;
        tx.execute(
            "UPDATE changeset_action SET state = 'approved', decided_by = 'person',
               decided_at = ?2 WHERE id = ?1",
            rusqlite::params![id, at],
        )?;
        Ok(id)
    })
    .unwrap()
}

async fn call(store: &Arc<Store>, method: &str, uri: &str) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", "127.0.0.1:4800")
        .header("authorization", auth.bearer())
        .body(Body::empty())
        .unwrap();
    let res = iris_api::router(store.clone(), auth)
        .oneshot(req)
        .await
        .unwrap();
    let code = res.status();
    let body = to_bytes(res.into_body(), 1 << 20).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn state(s: &Store, action: i64) -> (String, String) {
    s.read(|c| {
        Ok(c.query_row(
            "SELECT state, coalesce(decided_by, '') FROM changeset_action WHERE id = ?1",
            [action],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    })
    .unwrap()
}

/// The outbox lists an approved send with its recipients and subject from
/// the stored bytes. While the switch is off, no send has a time to leave.
/// When the switch is on, a send leaves 60 seconds after the later of its
/// approval and the switch.
#[tokio::test]
async fn the_outbox_lists_each_send_that_waits() {
    let dir = temp("list");
    let s = store(&dir);
    let (code, empty) = call(&s, "GET", "/api/outbox").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(
        empty,
        json!({"sending": {"on": false, "since": null}, "count": 0, "sends": [], "next": null})
    );
    let at = now() - 10_000;
    let a = approved_send(&s, at);
    let (_, v) = call(&s, "GET", "/api/outbox").await;
    let send = &v["sends"][0];
    assert_eq!(send["draft"], "d-1", "{v}");
    assert_eq!(send["state"], "approved");
    assert_eq!(send["readable"], true);
    assert_eq!(send["to"], json!(["priya@example.com"]));
    assert_eq!(send["cc"], json!(["dana@example.com"]));
    assert_eq!(send["subject"], "Q4 plan");
    assert_eq!(send["leaves"], Value::Null);
    assert!(
        send["flags"]
            .as_array()
            .unwrap()
            .contains(&json!("new_recipient")),
        "{send}"
    );
    // The engine moves it to held; the switch goes on after the approval.
    iris_changeset::hold(&s, 1, now()).unwrap();
    iris_apply::set_sending(&s, true).unwrap();
    let on = iris_apply::sending(&s).unwrap().unwrap();
    let (_, v) = call(&s, "GET", "/api/outbox").await;
    assert_eq!(v["sending"]["on"], true);
    assert_eq!(v["sends"][0]["state"], "held");
    let leaves = v["sends"][0]["leaves"].as_str().unwrap();
    let want = iris_api::rfc3339(on.max(at) + iris_apply::HOLD_MS);
    assert_eq!(leaves, want);
    assert_eq!(state(&s, a).0, "held");
}

/// Each send that waits is reachable: the pages, from `next` to `next`,
/// give `count` sends, each one time, for each page size. Red if a page
/// drops a send, as a fixed limit with no next page did.
#[tokio::test]
async fn each_send_that_waits_is_on_a_page() {
    let dir = temp("pages");
    let s = store(&dir);
    // Seven open sends, one for each draft.
    more_drafts(&s, 7);
    let want: Vec<Value> = (1..=7)
        .map(|n| {
            approved_send_of(&s, &format!("d-{n}"), now() - 60_000 + n);
            json!(format!("d-{n}"))
        })
        .collect();
    for limit in 1..=8 {
        let mut got = Vec::new();
        let mut after = String::new();
        loop {
            let (code, v) = call(
                &s,
                "GET",
                &format!("/api/outbox?limit={limit}&after={after}"),
            )
            .await;
            assert_eq!(code, StatusCode::OK, "{v}");
            assert_eq!(v["count"], 7, "{v}");
            let page = v["sends"].as_array().unwrap();
            assert!(page.len() <= limit, "{v}");
            got.extend(page.iter().map(|x| x["draft"].clone()));
            match v["next"].as_str() {
                Some(n) => after = n.to_string(),
                None => break,
            }
        }
        assert_eq!(got, want, "limit {limit}");
    }
    // A page of 200 is the most; a bad cursor is an error, not an empty page.
    assert_eq!(
        call(&s, "GET", "/api/outbox?limit=201").await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        call(&s, "GET", "/api/outbox?after=x").await.0,
        StatusCode::BAD_REQUEST
    );
    let (_, v) = call(&s, "GET", "/api/outbox").await;
    assert_eq!(
        (v["sends"].as_array().unwrap().len(), v["next"].clone()),
        (7, Value::Null)
    );
}

/// A cancel in the outbox denies the send by the person. A second cancel,
/// and a cancel of an ID that is not a draft, find nothing.
#[tokio::test]
async fn a_cancel_in_the_outbox_removes_the_send() {
    let dir = temp("cancel");
    let s = store(&dir);
    let a = approved_send(&s, now());
    iris_changeset::hold(&s, 1, now()).unwrap();
    let (code, v) = call(&s, "POST", "/api/outbox/d-1/cancel").await;
    assert_eq!((code, v), (StatusCode::OK, json!({"cancelled": "d-1"})));
    assert_eq!(state(&s, a), ("denied".into(), "person".into()));
    let (_, v) = call(&s, "GET", "/api/outbox").await;
    assert_eq!(v["sends"], json!([]));
    for uri in [
        "/api/outbox/d-1/cancel",
        "/api/outbox/d-9/cancel",
        "/api/outbox/t-1/cancel",
    ] {
        assert_eq!(
            call(&s, "POST", uri).await.0,
            StatusCode::NOT_FOUND,
            "{uri}"
        );
    }
}

/// A send that the release claimed cannot be cancelled: 409, and no change.
#[tokio::test]
async fn a_claimed_send_cannot_be_cancelled() {
    let dir = temp("claimed");
    let s = store(&dir);
    let a = approved_send(&s, now());
    iris_changeset::hold(&s, 1, now()).unwrap();
    s.write(|tx| {
        tx.execute(
            "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
             VALUES (?1, 1, '{\"call\":\"send\"}', 'writing', 'none', 1)",
            [a],
        )?;
        Ok(())
    })
    .unwrap();
    let (code, _) = call(&s, "POST", "/api/outbox/d-1/cancel").await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert_eq!(state(&s, a).0, "held");
}

/// The API cannot turn sending on: no route changes the switch.
#[tokio::test]
async fn the_api_cannot_change_the_switch() {
    let dir = temp("switch");
    let s = store(&dir);
    for uri in [
        "/api/outbox",
        "/api/outbox/sending",
        "/api/sending",
        "/api/sending/on",
    ] {
        let (code, _) = call(&s, "POST", uri).await;
        assert!(code.is_client_error(), "{uri}: {code}");
    }
    assert_eq!(iris_apply::sending(&s).unwrap(), None);
}

/// One outbox answer is one snapshot of the store: while sends are approved
/// at the same time, the count always equals the sends of a last page.
/// Red if the count and the page come from two reads (a send approved
/// between them makes the page one longer than the count).
#[test]
fn one_outbox_answer_is_one_snapshot() {
    let dir = temp("snapshot");
    let s = store(&dir);
    const N: i64 = 120;
    more_drafts(&s, N);
    let writer = {
        let s = s.clone();
        std::thread::spawn(move || {
            for n in 1..=N {
                approved_send_of(&s, &format!("d-{n}"), now() - 60_000);
            }
        })
    };
    let mut reads = 0;
    while !writer.is_finished() || reads == 0 {
        let v = iris_api::outbox(&s, iris_api::MAX_SENDS, None).unwrap();
        assert_eq!(v["next"], Value::Null, "{v}");
        assert_eq!(
            v["count"].as_u64().unwrap() as usize,
            v["sends"].as_array().unwrap().len(),
            "{v}"
        );
        reads += 1;
    }
    writer.join().unwrap();
}

/// After a cancel in the outbox, the draft answer offers "Change and send"
/// (issue 941): `change` is `update` for a Gmail draft. While the send
/// waits, the draft takes no change, so `change` is null.
#[tokio::test]
async fn a_cancelled_send_offers_a_change_of_its_draft() {
    let dir = temp("cancel-change");
    let s = store(&dir);
    let content = iris_compose::Content {
        to: vec!["priya@example.com".into()],
        cc: vec!["dana@example.com".into()],
        subject: "Q4 plan".into(),
        body: "Hello".into(),
        ..Default::default()
    };
    s.write(|tx| {
        tx.execute(
            "UPDATE draft SET content = ?1 WHERE id = 1",
            [json!({ "content": content }).to_string()],
        )?;
        Ok(())
    })
    .unwrap();
    approved_send(&s, now());
    iris_changeset::hold(&s, 1, now()).unwrap();
    let (code, d) = call(&s, "GET", "/api/drafts/d-1").await;
    assert_eq!(code, StatusCode::OK, "{d}");
    assert_eq!(d["change"], Value::Null, "the send waits: {d}");
    assert_eq!(d["send"]["state"], "waiting", "{d}");
    let (code, _) = call(&s, "POST", "/api/outbox/d-1/cancel").await;
    assert_eq!(code, StatusCode::OK);
    let (_, d) = call(&s, "GET", "/api/drafts/d-1").await;
    assert_eq!(d["change"], "update", "{d}");
    assert_eq!(d["subject"], "Q4 plan", "{d}");
    assert_eq!(d["send"]["state"], "stopped", "{d}");
    assert_eq!(d["send"]["left"], Value::Null, "{d}");
    // The next send of the same draft is the one that counts.
    approved_send(&s, now());
    iris_changeset::hold(&s, 1, now()).unwrap();
    let (_, d) = call(&s, "GET", "/api/drafts/d-1").await;
    assert_eq!(d["send"]["state"], "waiting", "{d}");
}

/// The mails of `GET /api/outbox/ended`, page by page.
async fn ended(s: &Arc<Store>, state: &str, limit: usize) -> Vec<Value> {
    let mut got = Vec::new();
    let mut after = String::new();
    loop {
        let uri = format!("/api/outbox/ended?state={state}&limit={limit}&after={after}");
        let (code, v) = call(s, "GET", &uri).await;
        assert_eq!(code, StatusCode::OK, "{v}");
        let page = v["mails"].as_array().unwrap();
        assert!(page.len() <= limit, "{v}");
        got.extend(page.iter().cloned());
        match v["next"].as_str() {
            Some(n) => after = n.to_string(),
            None => return got,
        }
    }
}

fn ids(mails: &[Value]) -> Vec<&str> {
    mails.iter().map(|m| m["draft"].as_str().unwrap()).collect()
}

/// Issue 1271: the mails that stopped and the mails that left, the newest end
/// first, for each page size. A mail is in one list only: the outbox, stopped
/// or sent. A draft that nobody sent is in none.
#[tokio::test]
async fn the_outbox_lists_the_mails_that_stopped_and_left() {
    let dir = temp("ended");
    let s = store(&dir);
    s.write(|tx| {
        let content = iris_compose::Content {
            to: vec!["priya@example.com".into()],
            subject: "Q4 plan".into(),
            body: "Hello".into(),
            ..Default::default()
        };
        Ok(tx.execute(
            "UPDATE draft SET content = ?1",
            [json!({ "content": content }).to_string()],
        )?)
    })
    .unwrap();
    more_drafts(&s, 8);
    let at = now() - 60_000;
    // d-1 to d-3 stop, the smaller ID later. d-4 waits. d-5 to d-7 left at two
    // times. No one sent d-8.
    for n in 1..=4 {
        approved_send_of(&s, &format!("d-{n}"), at);
    }
    for n in [3, 2, 1] {
        iris_changeset::cancel_draft(&s, n, at + 10 - n).unwrap();
    }
    s.write(|tx| {
        tx.execute_batch(
            "UPDATE draft SET sent_message = 's' || id, sent_at = 5000 WHERE id IN (5, 6);
             UPDATE draft SET sent_message = 's7', sent_at = 6000 WHERE id = 7;",
        )?;
        Ok(())
    })
    .unwrap();
    for limit in 1..=4 {
        let stopped = ended(&s, "stopped", limit).await;
        assert_eq!(ids(&stopped), ["d-1", "d-2", "d-3"], "limit {limit}");
        let sent = ended(&s, "sent", limit).await;
        assert_eq!(ids(&sent), ["d-7", "d-6", "d-5"], "limit {limit}");
    }
    let stopped = ended(&s, "stopped", 9).await;
    let (_, d) = call(&s, "GET", "/api/drafts/d-1").await;
    assert_eq!(
        stopped[0],
        json!({"draft": "d-1", "at": iris_api::rfc3339(at + 9), "reason": d["send"]["reason"],
               "readable": true, "to": ["priya@example.com"], "cc": [], "bcc": [],
               "subject": "Q4 plan", "attachments": []})
    );
    let sent = ended(&s, "sent", 9).await;
    assert_eq!(sent[0]["at"], iris_api::rfc3339(6000));
    assert_eq!(sent[0]["reason"], Value::Null);
    // A stopped mail that the person sends again waits: the outbox has it.
    approved_send_of(&s, "d-2", now());
    assert_eq!(ids(&ended(&s, "stopped", 9).await), ["d-1", "d-3"]);
    // A draft in a form that Iris does not write, and an account that goes.
    s.write(|tx| Ok(tx.execute("UPDATE draft SET foreign_at = 1 WHERE id IN (1, 7)", [])?))
        .unwrap();
    assert_eq!(ids(&ended(&s, "stopped", 9).await), ["d-3"]);
    assert_eq!(ids(&ended(&s, "sent", 9).await), ["d-6", "d-5"]);
    // d-8 took the words of a stopped draft, so that one is not in the list any
    // more. A mail that left stays in it, also when a newer draft has its words.
    s.write(|tx| {
        tx.execute_batch(
            "DROP TRIGGER write_send_insert;
             DROP TRIGGER action_state;
             UPDATE changeset_action SET state = 'applied', decided_by = 'person', decided_at = 0
               WHERE id = (SELECT action_id FROM draft WHERE id = 8);
             INSERT INTO write_send(action_id, request_key, request_hash, flags, created_at)
               SELECT action_id, '0123456789abcdef', printf('%064d', 1), '[]', 0
               FROM draft WHERE id = 8;
             INSERT INTO write_from SELECT action_id, 3 FROM draft WHERE id = 8;",
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(ids(&ended(&s, "stopped", 9).await), ["d-8"]);
    s.write(|tx| Ok(tx.execute("UPDATE write_from SET draft_id = 6", [])?))
        .unwrap();
    assert_eq!(ids(&ended(&s, "sent", 9).await), ["d-6", "d-5"]);
    s.write(|tx| Ok(tx.execute("UPDATE account SET state = 'removing'", [])?))
        .unwrap();
    for state in ["stopped", "sent"] {
        assert!(ended(&s, state, 9).await.is_empty(), "{state}");
    }
    for bad in [
        "",
        "?state=open",
        "?state=sent&limit=0",
        "?state=sent&limit=201",
    ] {
        let uri = format!("/api/outbox/ended{bad}");
        assert_eq!(
            call(&s, "GET", &uri).await.0,
            StatusCode::BAD_REQUEST,
            "{uri}"
        );
    }
    for after in ["x", "5", "5-x", "05-1", "5-0"] {
        let uri = format!("/api/outbox/ended?state=sent&after={after}");
        assert_eq!(
            call(&s, "GET", &uri).await.0,
            StatusCode::BAD_REQUEST,
            "{uri}"
        );
    }
}
