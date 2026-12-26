//! Tests of the state verbs of the web client (specification 2, section 4):
//! `POST /api/items/{id}/close`, `/decline`, `/defer`, `/skip`, `/mute` and
//! `/dismiss`.

use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use iris_api::Auth;
use iris_store::{NewMessage, Store};
use serde_json::{json, Value};
use tower::ServiceExt;

/// A store with the commitment `c-1` of the status `status`, in the mode
/// `observe` (no policy).
fn store(name: &str, status: &str) -> Arc<Store> {
    store_of(name, "commitment", "commitment-you-owe.json", "c-1", status)
}

/// A store with one item of the form `form` (row 1, ID `id`), from the
/// schema example `example`, with the status `status`.
fn store_of(name: &str, form: &str, example: &str, id: &str, status: &str) -> Arc<Store> {
    let dir = std::env::temp_dir().join(format!("iris-api-verbs-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let s = Store::open(&dir).unwrap();
    let a = s.add_account("gmail", "owner@example.com").unwrap();
    let m = NewMessage {
        provider_id: "g1".into(),
        thread_provider_id: "gt1".into(),
        ..Default::default()
    };
    s.put_messages(a, &[m]).unwrap();
    let mut doc = iris_spec::read_json(&iris_spec::schema_dir().join("examples").join(example));
    doc["id"] = json!(id);
    doc["status"] = json!(status);
    s.write(|tx| {
        tx.execute(
            "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
             VALUES (?4, ?1, ?2, ?3, 0, 0)",
            rusqlite::params![a, status, doc.to_string(), form],
        )?;
        tx.execute(
            "INSERT INTO item_source(item_id, message_id, role) VALUES (1, 1, 'origin')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    Arc::new(s)
}

async fn post(store: &Arc<Store>, uri: &str, body: &str) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = Request::post(uri)
        .header("host", "127.0.0.1:4800")
        .header("authorization", auth.bearer())
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let res = iris_api::router(store.clone(), auth)
        .oneshot(req)
        .await
        .unwrap();
    let code = res.status();
    let body = to_bytes(res.into_body(), 1 << 20).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn one(s: &Store, sql: &str) -> String {
    s.read(|c| Ok(c.query_row(sql, [], |r| r.get::<_, String>(0))?))
        .unwrap()
}

fn count(s: &Store, sql: &str) -> i64 {
    s.read(|c| Ok(c.query_row(sql, [], |r| r.get(0))?)).unwrap()
}

/// Each verb makes a person changeset with one action, approved by the
/// person, and applies it through the ledger, also in the mode `observe`.
#[tokio::test]
async fn each_verb_changes_the_commitment() {
    for (verb, body, status, until) in [
        ("close", "{}", "done", Value::Null),
        (
            "decline",
            r#"{"reason":"Not mine."}"#,
            "declined",
            Value::Null,
        ),
        (
            "defer",
            r#"{"date":"2099-01-05"}"#,
            "deferred",
            json!("2099-01-05"),
        ),
    ] {
        let s = store(verb, "open");
        let (code, item) = post(&s, &format!("/api/items/c-1/{verb}"), body).await;
        assert_eq!(code, StatusCode::OK, "{verb}: {item}");
        assert_eq!(item["status"], json!(status), "{verb}");
        assert_eq!(item["deferred_until"], until, "{verb}");
        assert_eq!(
            one(
                &s,
                "SELECT c.author_kind || ' ' || a.decided_by || ' ' || a.state || ' ' || l.state
                 FROM changeset c JOIN changeset_action a ON a.changeset_id = c.id
                 JOIN ledger l ON l.action_id = a.id"
            ),
            "person person applied applied",
            "{verb}"
        );
    }
    // The reason of the person is the reason of the action and the
    // changeset. With no reason, a fixed one.
    let s = store("reason", "open");
    post(&s, "/api/items/c-1/decline", r#"{"reason":"Not mine."}"#).await;
    assert_eq!(
        one(
            &s,
            "SELECT json_extract(args, '$.reason') FROM changeset_action"
        ),
        "Not mine."
    );
    let s = store("default", "open");
    post(&s, "/api/items/c-1/close", "{}").await;
    assert_eq!(
        one(
            &s,
            "SELECT json_extract(args, '$.reason') FROM changeset_action"
        ),
        "Done."
    );
}

/// Each request acts on its own new action, also in a store with earlier
/// changesets: defer, then close the same commitment.
#[tokio::test]
async fn each_request_applies_its_own_action() {
    let s = store("two", "open");
    let (code, item) = post(&s, "/api/items/c-1/defer", r#"{"date":"2099-01-05"}"#).await;
    assert_eq!(code, StatusCode::OK, "{item}");
    let (code, item) = post(&s, "/api/items/c-1/close", "{}").await;
    assert_eq!(code, StatusCode::OK, "{item}");
    assert_eq!(item["status"], json!("done"));
    assert_eq!(
        one(
            &s,
            "SELECT group_concat(a.verb || ' ' || l.state, ', ') FROM changeset_action a
             JOIN ledger l ON l.action_id = a.id"
        ),
        "defer applied, close applied"
    );
}

/// A commitment that the verb cannot change gives 409 with the reason, and
/// a failed ledger entry. The item does not change.
#[tokio::test]
async fn a_closed_commitment_does_not_change() {
    let s = store("done", "done");
    let (code, body) = post(&s, "/api/items/c-1/defer", r#"{"date":"2099-01-05"}"#).await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert!(
        body["error"].as_str().unwrap().contains("c-1 is done"),
        "{body}"
    );
    assert_eq!(one(&s, "SELECT state FROM ledger"), "failed");
    assert_eq!(one(&s, "SELECT status FROM item"), "done");
}

/// A request that is not valid writes nothing: no changeset stays.
#[tokio::test]
async fn a_bad_request_writes_nothing() {
    let s = store("bad", "open");
    for (uri, body, want) in [
        ("/api/items/c-1/defer", "{}", StatusCode::BAD_REQUEST),
        (
            "/api/items/c-1/defer",
            r#"{"date":"soon"}"#,
            StatusCode::BAD_REQUEST,
        ),
        (
            "/api/items/c-1/close",
            r#"{"date":"2099-01-05"}"#,
            StatusCode::BAD_REQUEST,
        ),
        (
            "/api/items/c-1/close",
            r#"{"reason":"  "}"#,
            StatusCode::BAD_REQUEST,
        ),
        (
            "/api/items/c-1/close",
            r#"{"why":"x"}"#,
            StatusCode::BAD_REQUEST,
        ),
        ("/api/items/c-1/close", "not json", StatusCode::BAD_REQUEST),
        ("/api/items/c-9/close", "{}", StatusCode::NOT_FOUND),
        ("/api/items/c-1/trash", "{}", StatusCode::NOT_FOUND),
    ] {
        let (code, b) = post(&s, uri, body).await;
        assert_eq!(code, want, "{uri} {body}: {b}");
    }
    let long = format!(r#"{{"reason":"{}"}}"#, "x".repeat(iris_api::MAX_REASON + 1));
    let (code, _) = post(&s, "/api/items/c-1/close", &long).await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
    assert_eq!(count(&s, "SELECT count(*) FROM changeset"), 0);
    assert_eq!(one(&s, "SELECT status FROM item"), "open");
}

/// A state verb of a commitment on an item of another form (a record) is
/// a 400: the changeset submit denies the target, and nothing is written,
/// no ledger entry too (issue 232).
#[tokio::test]
async fn a_commitment_verb_on_a_record_writes_nothing() {
    let s = store_of("record", "record", "record-receipt.json", "r-1", "new");
    for (verb, body) in [
        ("close", "{}"),
        ("decline", "{}"),
        ("defer", r#"{"date":"2099-01-05"}"#),
    ] {
        let (code, b) = post(&s, &format!("/api/items/r-1/{verb}"), body).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{verb}: {b}");
    }
    assert_eq!(count(&s, "SELECT count(*) FROM changeset"), 0);
    assert_eq!(count(&s, "SELECT count(*) FROM ledger"), 0);
    assert_eq!(one(&s, "SELECT status FROM item"), "new");
}

/// The verbs of R5-02 (docs/specs/2026-11-17-preference-rules.md): each
/// moves its form from each allowed status to its own status, through a
/// person changeset and the ledger. Each other status gives 409 and no
/// change. Another form gives 400 and writes nothing.
#[tokio::test]
async fn skip_mute_and_dismiss_change_their_form_only() {
    let cases = [
        (
            "skip",
            "feed",
            "feed.json",
            "f-1",
            "skipped",
            &["new", "read"][..],
            &["skipped", "gone"][..],
        ),
        (
            "mute",
            "conversation",
            "conversation.json",
            "v-1",
            "muted",
            &["active", "quiet"][..],
            &["muted", "gone"][..],
        ),
        (
            "dismiss",
            "signal",
            "signal-code.json",
            "s-1",
            "dismissed",
            &["active"][..],
            &["expired", "used", "dismissed", "gone"][..],
        ),
    ];
    for (verb, form, example, id, to, from, not) in cases {
        for status in from {
            let s = store_of(&format!("{verb}-{status}"), form, example, id, status);
            let (code, item) = post(&s, &format!("/api/items/{id}/{verb}"), "{}").await;
            assert_eq!(code, StatusCode::OK, "{verb} {status}: {item}");
            assert_eq!(item["status"], json!(to), "{verb} {status}");
            assert_eq!(one(&s, "SELECT status FROM item"), to);
            assert_eq!(
                one(
                    &s,
                    "SELECT c.author_kind || ' ' || a.decided_by || ' ' || l.state || ' ' || l.pre || ' ' || l.post
                     FROM changeset c JOIN changeset_action a ON a.changeset_id = c.id
                     JOIN ledger l ON l.action_id = a.id"
                ),
                format!(
                    r#"person person applied {{"{id}":{{"status":"{status}"}}}} {{"{id}":{{"status":"{to}"}}}}"#
                ),
                "{verb} {status}"
            );
        }
        for status in not {
            let s = store_of(&format!("{verb}-no-{status}"), form, example, id, status);
            let (code, body) = post(&s, &format!("/api/items/{id}/{verb}"), "{}").await;
            assert_eq!(code, StatusCode::CONFLICT, "{verb} {status}: {body}");
            assert_eq!(one(&s, "SELECT state FROM ledger"), "failed");
            assert_eq!(one(&s, "SELECT status FROM item"), *status);
        }
    }
    // Another form: the submit denies the action, and nothing stays.
    let s = store("skip-commitment", "open");
    for verb in ["skip", "mute", "dismiss"] {
        let (code, body) = post(&s, &format!("/api/items/c-1/{verb}"), "{}").await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{verb}: {body}");
    }
    assert_eq!(count(&s, "SELECT count(*) FROM changeset"), 0);
    assert_eq!(one(&s, "SELECT status FROM item"), "open");
}

/// `GET /api/items/{id}/undo`: the status and the answer.
async fn can_undo(store: &Arc<Store>, id: &str) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = Request::get(format!("/api/items/{id}/undo"))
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

fn entry(id: Option<&str>) -> (StatusCode, Value) {
    (StatusCode::OK, json!({ "entry": id, "away": null }))
}

/// Each verb has a way back in one request: the item is as before, and the
/// entry of the ledger is `undone`. A second undo is a 409.
#[tokio::test]
async fn the_last_decision_on_an_item_can_be_taken_back() {
    for (verb, body, form, example, id, status) in [
        (
            "close",
            "{}",
            "commitment",
            "commitment-you-owe.json",
            "c-1",
            "open",
        ),
        (
            "decline",
            "{}",
            "commitment",
            "commitment-you-owe.json",
            "c-1",
            "open",
        ),
        (
            "defer",
            r#"{"date":"2099-01-05"}"#,
            "commitment",
            "commitment-you-owe.json",
            "c-1",
            "open",
        ),
        ("skip", "{}", "feed", "feed.json", "f-1", "read"),
        (
            "mute",
            "{}",
            "conversation",
            "conversation.json",
            "v-1",
            "quiet",
        ),
        (
            "dismiss",
            "{}",
            "signal",
            "signal-code.json",
            "s-1",
            "active",
        ),
    ] {
        let s = store_of(&format!("back-{verb}"), form, example, id, status);
        let undo = format!("/api/items/{id}/undo");
        assert_eq!(can_undo(&s, id).await, entry(None), "{verb}");
        let (code, _) = post(&s, &format!("/api/items/{id}/{verb}"), body).await;
        assert_eq!(code, StatusCode::OK, "{verb}");
        assert_eq!(can_undo(&s, id).await, entry(Some("l-1")), "{verb}");
        let (code, item) = post(&s, &undo, r#"{"entry":"l-1"}"#).await;
        assert_eq!(
            (code, &item["status"]),
            (StatusCode::OK, &json!(status)),
            "{verb}: {item}"
        );
        assert_eq!(item["deferred_until"], Value::Null, "{verb}");
        assert_eq!(
            one(
                &s,
                "SELECT group_concat(state) FROM (SELECT state FROM ledger ORDER BY id)"
            ),
            "undone,applied"
        );
        assert_eq!(can_undo(&s, id).await, entry(None), "{verb}");
        // The same request again changes nothing.
        let (code, again) = post(&s, &undo, r#"{"entry":"l-1"}"#).await;
        assert_eq!((code, again), (StatusCode::OK, item), "{verb}");
        assert_eq!(count(&s, "SELECT count(*) FROM ledger"), 2, "{verb}");
    }
}

/// One step at a time: the undo of the second day gives the first day. A
/// retry of it does not take back the first day, and the older entry has to
/// wait for its turn.
#[tokio::test]
async fn an_undo_takes_back_the_decision_that_it_names() {
    let s = store("back-two", "open");
    post(&s, "/api/items/c-1/defer", r#"{"date":"2099-01-05"}"#).await;
    post(&s, "/api/items/c-1/defer", r#"{"date":"2099-02-05"}"#).await;
    let undo = |body: &'static str| {
        let s = s.clone();
        async move { post(&s, "/api/items/c-1/undo", body).await }
    };
    assert_eq!(undo(r#"{"entry":"l-1"}"#).await.0, StatusCode::CONFLICT);
    for _ in 0..2 {
        let (_, item) = undo(r#"{"entry":"l-2"}"#).await;
        assert_eq!(item["deferred_until"], json!("2099-01-05"));
    }
    let (_, item) = undo(r#"{"entry":"l-1"}"#).await;
    assert_eq!(item["status"], json!("open"));
}

/// The same `defer` again, after a lost answer, is the same decision: one undo
/// opens the task. A reason of the person makes a decision of its own.
#[tokio::test]
async fn the_same_defer_again_is_one_decision() {
    let s = store("defer-twice", "open");
    let day = r#"{"date":"2099-01-05"}"#;
    for changed in [true, false] {
        let (code, item) = post(&s, "/api/items/c-1/defer", day).await;
        assert_eq!((code, &item["entry"]), (StatusCode::OK, &json!("l-1")));
        assert_eq!(item["changed"], json!(changed));
    }
    let (_, item) = post(&s, "/api/items/c-1/undo", r#"{"entry":"l-1"}"#).await;
    assert_eq!(item["status"], json!("open"));
    // After the undo, the same day is a new decision.
    let (_, item) = post(&s, "/api/items/c-1/defer", day).await;
    let entry = item["entry"].clone();
    assert_ne!(entry, json!("l-1"));
    let why = r#"{"date":"2099-01-05","reason":"The bank is closed."}"#;
    let (_, item) = post(&s, "/api/items/c-1/defer", why).await;
    assert_ne!(item["entry"], entry);
}

/// No undo when the item left the status of the decision, when the decision
/// also changed another item, and when the newest entry is a correction. A
/// POST then writes nothing.
#[tokio::test]
async fn an_undo_that_would_change_something_else_is_refused() {
    for (name, sql) in [
        (
            "moved",
            "UPDATE item SET status = 'open', doc = json_set(doc, '$.status', 'open')",
        ),
        (
            "shared",
            "DROP TRIGGER action_item_insert; INSERT INTO action_item VALUES (1, 2)",
        ),
        (
            "corrected",
            "PRAGMA ignore_check_constraints = ON; UPDATE changeset_action SET verb = 'correct'",
        ),
    ] {
        let s = store(&format!("back-{name}"), "open");
        post(&s, "/api/items/c-1/close", "{}").await;
        s.write(|tx| {
            tx.execute(
                "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
                 SELECT form, account_id, status, json_set(doc, '$.id', 'c-2'), 0, 0 FROM item",
                [],
            )?;
            // The triggers keep an action as it is, so the test drops them.
            for t in tx
                .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'changeset_action'")?
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?
            {
                tx.execute_batch(&format!("DROP TRIGGER {t}"))?;
            }
            tx.execute_batch(sql)?;
            Ok(())
        })
        .unwrap();
        let before = one(&s, "SELECT group_concat(status || doc) FROM item");
        assert_eq!(can_undo(&s, "c-1").await, entry(None), "{name}");
        let (code, _) = post(&s, "/api/items/c-1/undo", r#"{"entry":"l-1"}"#).await;
        assert_eq!(code, StatusCode::CONFLICT, "{name}");
        assert_eq!(
            one(&s, "SELECT group_concat(status || doc) FROM item"),
            before
        );
        assert_eq!(count(&s, "SELECT count(*) FROM changeset"), 1, "{name}");
    }
    // An ID that no item has, one that is not an item ID, and a body.
    let s = store("back-bad", "open");
    assert_eq!(can_undo(&s, "c-9").await.0, StatusCode::NOT_FOUND);
    assert_eq!(can_undo(&s, "m-1").await.0, StatusCode::BAD_REQUEST);
    for (uri, body, code) in [
        (
            "/api/items/c-9/undo",
            r#"{"entry":"l-1"}"#,
            StatusCode::NOT_FOUND,
        ),
        (
            "/api/items/m-1/undo",
            r#"{"entry":"l-1"}"#,
            StatusCode::BAD_REQUEST,
        ),
        (
            "/api/items/c-1/undo",
            r#"{"entry":"l-9"}"#,
            StatusCode::CONFLICT,
        ),
        (
            "/api/items/c-1/undo",
            r#"{"entry":"c-1"}"#,
            StatusCode::BAD_REQUEST,
        ),
        (
            "/api/items/c-1/undo",
            r#"{"entry":null}"#,
            StatusCode::BAD_REQUEST,
        ),
        ("/api/items/c-1/undo", "{}", StatusCode::BAD_REQUEST),
    ] {
        assert_eq!(post(&s, uri, body).await.0, code, "{uri} {body}");
    }
}

/// A store with a bundle of rule 3: the feed items `f-1` to `f-3`, the alert
/// `s-4` and the feed item `f-5`. The feed item `f-6` is in no bundle.
fn bundled(name: &str) -> Arc<Store> {
    let s = store_of(name, "feed", "feed.json", "f-1", "new");
    let doc =
        |file: &str| iris_spec::read_json(&iris_spec::schema_dir().join("examples").join(file));
    s.write(|tx| {
        for (n, form, file, status, attention) in [
            (2, "feed", "feed.json", "new", "bundled"),
            (3, "feed", "feed.json", "new", "bundled"),
            (4, "signal", "signal-code.json", "active", "bundled"),
            (5, "feed", "feed.json", "new", "bundled"),
            (6, "feed", "feed.json", "new", "shown"),
        ] {
            let mut doc = doc(file);
            doc["id"] = json!(format!("{}-{n}", &form[..1]));
            doc["status"] = json!(status);
            if form == "signal" {
                doc["expires"] = json!("2099-01-01T00:00:00Z");
            }
            doc["attention"] = json!({"state": attention, "rule": 3, "reason": "r"});
            tx.execute(
                "INSERT INTO item(form, account_id, status, doc, created_at, updated_at) VALUES (?1, 1, ?2, ?3, 0, 0)",
                rusqlite::params![form, status, doc.to_string()],
            )?;
        }
        Ok(())
    })
    .unwrap();
    s
}

fn statuses(s: &Store) -> String {
    one(
        s,
        "SELECT group_concat(status, ' ') FROM (SELECT status FROM item ORDER BY id)",
    )
}

/// Done on a bundle takes what the person saw, in one changeset, and
/// one undo brings it back. A mail that came later, an item of another form
/// and an item outside the bundle stay.
#[tokio::test]
async fn a_bundle_is_done_and_comes_back_as_one() {
    let s = bundled("bundle");
    let skip = "/api/brief/bundle-3/skip";
    let back = "/api/changesets/cs-1/unskip";
    assert_eq!(statuses(&s), "new new new active new new");
    let made = |cs: Option<&str>| (StatusCode::OK, json!({ "changeset": cs }));
    let seen = r#"{"takes":"3,2,1"}"#;
    assert_eq!(post(&s, skip, seen).await, made(Some("cs-1")));
    assert_eq!(statuses(&s), "skipped skipped skipped active new new");
    // The same request again finds nothing to do, and writes nothing.
    assert_eq!(post(&s, skip, seen).await, made(None));
    assert_eq!(count(&s, "SELECT count(*) FROM ledger"), 3);
    // Each item has its own way back too.
    let (code, item) = post(&s, "/api/items/f-3/undo", r#"{"entry":"l-1"}"#).await;
    assert_eq!((code, &item["status"]), (StatusCode::OK, &json!("new")));
    // An item that changed after the skip stays as it is.
    exec(
        &s,
        "UPDATE item SET status = 'read', doc = json_set(doc, '$.status', 'read') WHERE id = 2",
    );
    for _ in 0..2 {
        assert_eq!(post(&s, back, "").await, (StatusCode::OK, json!({})));
        assert_eq!(statuses(&s), "new read new active new new");
        assert_eq!(count(&s, "SELECT count(*) FROM ledger"), 5);
    }
}

fn takes(s: &Store) -> String {
    let page = iris_api::brief_section(s, 0, "bundle-3", 1, None);
    let takes = page.unwrap().unwrap().bundle.unwrap().takes;
    let brief = iris_api::brief(s, 0).unwrap();
    let row = brief.bundles.iter().find(|b| b.rule == 3);
    assert_eq!(row.map_or("", |b| b.takes.as_str()), takes);
    takes
}

/// The invariant: Done on a bundle takes the letters that the bundle had when the
/// person saw it and that it has now, and nothing else. A new letter can come, and
/// a change of the rules can put an older letter in or out.
#[tokio::test]
async fn done_on_a_bundle_takes_only_what_the_person_saw() {
    let s = bundled("bundle-saw");
    let letters = [1, 2, 3, 5, 6];
    let has = |mask: usize, n: usize| mask >> n & 1 == 1;
    let set = |mask: usize| {
        for (n, id) in letters.iter().enumerate() {
            let state = if has(mask, n) { "bundled" } else { "shown" };
            let sql = "UPDATE item SET doc = json_set(doc, '$.attention.state', ";
            exec(&s, &format!("{sql}'{state}') WHERE id = {id}"));
        }
    };
    let mut same = 0;
    for way in 0..60_usize {
        let (saw, now) = (way * 37 % 32, (way * way * 5 + way * 11 + 3) % 32);
        // The order of the bundle is not the order in which it changes.
        let at = way * 7 % 5;
        exec(&s, &format!("UPDATE item SET created_at = (id + {at}) % 7"));
        same += usize::from(saw != now && saw.count_ones() == now.count_ones());
        set(saw);
        let body = json!({ "takes": takes(&s) }).to_string();
        set(now);
        let (code, made) = post(&s, "/api/brief/bundle-3/skip", &body).await;
        let want = |n| if has(saw & now, n) { "skipped" } else { "new" };
        let want = [want(0), want(1), want(2), "active", want(3), want(4)];
        assert_eq!((code, statuses(&s)), (StatusCode::OK, want.join(" ")));
        assert_eq!(made["changeset"].is_null(), saw & now == 0);
        if let Some(cs) = made["changeset"].as_str() {
            post(&s, &format!("/api/changesets/{cs}/unskip"), "").await;
        }
        assert_eq!(statuses(&s), "new new new active new new");
    }
    assert!(same > 5, "{same}");
}

/// A bundle can have more letters than one Done takes: these are the newest.
#[tokio::test]
async fn done_on_a_bundle_takes_the_newest_letters() {
    let s = bundled("bundle-long");
    exec(
        &s,
        "WITH RECURSIVE n(i) AS (SELECT 7 UNION ALL SELECT i + 1 FROM n WHERE i < 1010)
         INSERT INTO item(id, form, account_id, status, doc, created_at, updated_at)
         SELECT i, 'feed', 1, 'new', json_set(doc, '$.id', 'f-' || i), 0, 0 FROM n, item WHERE item.id = 5",
    );
    let ids: Vec<i64> = takes(&s).split(',').map(|n| n.parse().unwrap()).collect();
    assert_eq!(ids, (11..=1010).rev().collect::<Vec<_>>());
    let long = json!({ "takes": format!("{},1", takes(&s)) }).to_string();
    let answer = post(&s, "/api/brief/bundle-3/skip", &long).await;
    assert_eq!(answer.0, StatusCode::BAD_REQUEST);
}

/// The page of a bundle shows a possible duplicate in the row of its original. So
/// Done and its undo take both, and what stands above the person's row stays.
#[tokio::test]
async fn done_on_a_bundle_takes_the_possible_duplicates_of_its_rows() {
    let s = bundled("bundle-twice");
    // f-6 shows with f-2, f-3 with f-6, and the pair of f-5 is new.
    exec(&s, "UPDATE item SET duplicate_of = 2 WHERE id = 6");
    exec(&s, "UPDATE item SET duplicate_of = 6 WHERE id = 3");
    exec(&s, "UPDATE item SET duplicate_of = 5 WHERE id = 1");
    let seen = r#"{"takes":"2,3,6"}"#;
    let (code, made) = post(&s, "/api/brief/bundle-3/skip", seen).await;
    assert_eq!((code, &made["changeset"]), (StatusCode::OK, &json!("cs-1")));
    assert_eq!(statuses(&s), "new skipped skipped active new skipped");
    post(&s, "/api/changesets/cs-1/unskip", "").await;
    assert_eq!(statuses(&s), "new new new active new new");
}

/// "Done" on a bundle takes each letter that the page has from the person's row
/// on, also as a possible duplicate, and no other item: for each way in which the
/// items can be duplicates of each other.
#[tokio::test]
async fn done_on_a_bundle_takes_what_its_page_has() {
    let s = bundled("bundle-pairs");
    let ids = ["f-1", "f-2", "f-3", "s-4", "f-5", "f-6"];
    let mut chains = 0;
    for way in 0..60_usize {
        // Item `n` is a duplicate of one of the other items, or of none.
        let mut left = way * 7919;
        let of: Vec<_> = (0..6)
            .map(|n| {
                let to = left % 7;
                left = left / 7 + way;
                (to != n && to < 6).then_some(to as i64 + 1)
            })
            .collect();
        for (n, to) in of.iter().enumerate() {
            let to = to.map_or("NULL".to_string(), |t| t.to_string());
            exec(
                &s,
                &format!("UPDATE item SET duplicate_of = {to} WHERE id = {}", n + 1),
            );
        }
        let page = iris_api::brief_section(&s, 0, "bundle-3", 200, None);
        let page = page.unwrap().unwrap().section;
        let rows: Vec<Vec<&str>> = page
            .items
            .iter()
            .map(|i| {
                let id = i["id"].as_str().unwrap();
                let twins = page.duplicates.get(id).and_then(|d| d.as_array());
                let twins = twins.into_iter().flatten().filter_map(|t| t.as_str());
                std::iter::once(id).chain(twins).collect()
            })
            .collect();
        chains += rows.iter().filter(|r| r.len() > 2).count();
        // The rows that the person saw: from the second one on.
        let seen = &rows[rows.len().min(1)..];
        let new = rows.first().map_or(&[][..], |r| r.as_slice());
        let takes = takes(&s);
        let takes: Vec<&str> = takes
            .split(',')
            .filter(|n| !n.is_empty() && !new.contains(&format!("f-{n}").as_str()))
            .collect();
        let body = json!({ "takes": takes.join(",") }).to_string();
        let (code, made) = post(&s, "/api/brief/bundle-3/skip", &body).await;
        assert_eq!(code, StatusCode::OK);
        // A row of an alert has no letter that Done takes, and none of its duplicates.
        let took = |id: &str| {
            let of = |r: &&Vec<&str>| r[0].starts_with("f-") && r.contains(&id);
            id.starts_with("f-") && seen.iter().any(|r| of(&r))
        };
        let want: Vec<&str> = ids
            .iter()
            .map(|id| match () {
                _ if took(id) => "skipped",
                _ if *id == "s-4" => "active",
                _ => "new",
            })
            .collect();
        assert_eq!(statuses(&s), want.join(" "), "{of:?} {rows:?}");
        if let Some(cs) = made["changeset"].as_str() {
            let back = format!("/api/changesets/{cs}/unskip");
            assert_eq!(post(&s, &back, "").await.0, StatusCode::OK);
        }
        assert_eq!(statuses(&s), "new new new active new new");
    }
    assert!(chains > 5, "{chains}");
}

/// The page of a bundle says what can go back, also for a new visit: the
/// newest "Done" on the bundle of which a skip stands.
#[tokio::test]
async fn the_page_of_a_bundle_has_its_way_back() {
    let s = bundled("bundle-back");
    let undo = || {
        let page = iris_api::brief_section(&s, 0, "bundle-3", 1, None);
        page.unwrap().unwrap().bundle.unwrap()
    };
    assert_eq!((undo().name.as_str(), undo().undo), ("Rule 3", None));
    // A skip of one letter is not "Done" on the bundle.
    let (code, _) = post(&s, "/api/items/f-5/skip", "{}").await;
    assert_eq!((code, undo().undo), (StatusCode::OK, None));
    let seen = r#"{"takes":"3,2,1"}"#;
    let (code, made) = post(&s, "/api/brief/bundle-3/skip", seen).await;
    assert_eq!(code, StatusCode::OK);
    let cs = made["changeset"].as_str().map(String::from);
    assert!(cs.is_some());
    assert_eq!(undo().undo, cs);
    // One item changed after it: the others can still go back.
    let read = |id: i64| {
        exec(
            &s,
            &format!("UPDATE item SET status = 'read', doc = json_set(doc, '$.status', 'read') WHERE id = {id}"),
        )
    };
    read(1);
    assert_eq!(undo().undo, cs);
    let back = format!("/api/changesets/{}/unskip", cs.unwrap());
    assert_eq!(post(&s, &back, "").await.0, StatusCode::OK);
    assert_eq!(undo().undo, None);
    // Each item changed: nothing can go back, and the page does not offer it.
    let (_, made) = post(&s, "/api/brief/bundle-3/skip", seen).await;
    assert!(undo().undo.is_some());
    (1..=3).for_each(read);
    assert_eq!(undo().undo, None);
    let back = format!(
        "/api/changesets/{}/unskip",
        made["changeset"].as_str().unwrap()
    );
    assert_eq!(post(&s, &back, "").await.0, StatusCode::CONFLICT);
}

/// The person says Done two times on a bundle. Each undo leaves the next one,
/// in each order of the undos.
#[tokio::test]
async fn an_undone_bundle_hides_no_older_way_back() {
    for newest_first in [true, false] {
        let s = bundled(&format!("bundle-twice-{newest_first}"));
        exec(&s, "UPDATE item SET created_at = 10 - id");
        let undo = || {
            let page = iris_api::brief_section(&s, 0, "bundle-3", 1, None);
            page.unwrap().unwrap().bundle.unwrap().undo
        };
        let mut made = Vec::new();
        // The item 5 stands at the end of the bundle, and the item 1 at its top.
        for takes in ["5", "1,2,3"] {
            let body = json!({ "takes": takes }).to_string();
            let (_, m) = post(&s, "/api/brief/bundle-3/skip", &body).await;
            made.push(m["changeset"].as_str().unwrap().to_string());
        }
        assert_ne!(made[0], made[1]);
        assert_eq!(undo().as_ref(), Some(&made[1]));
        let (first, left) = if newest_first { (1, 0) } else { (0, 1) };
        for (cs, then) in [(&made[first], Some(&made[left])), (&made[left], None)] {
            let back = format!("/api/changesets/{cs}/unskip");
            assert_eq!(post(&s, &back, "").await.0, StatusCode::OK);
            assert_eq!(undo().as_ref(), then, "{newest_first}");
        }
        assert_eq!(statuses(&s), "new new new active new new");
    }
}

fn exec(s: &Store, sql: &str) {
    s.write(|tx| Ok(tx.execute(sql, [])?)).unwrap();
}

/// The person approved the skip of an agent, and it is applied.
fn skipped_by_an_agent(s: &Store, id: &str) {
    let author = iris_changeset::Author {
        kind: iris_changeset::AuthorKind::Agent,
        name: Some("Claude Code".into()),
        session: None,
        job: None,
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let verb = iris_changeset::Verb::Skip;
    let args = serde_json::from_value(json!({ "reason": "Old news." })).unwrap();
    let cs = iris_changeset::create(s, &author, now).unwrap();
    iris_changeset::add_action(s, cs, &author, verb, &[id], &args, None).unwrap();
    iris_changeset::submit(s, cs, &author, "Old news.", now).unwrap();
    let row = count(s, "SELECT max(id) FROM changeset_action");
    let (_, hash) = s
        .read(|c| Ok(iris_changeset::hash(c, row).unwrap()))
        .unwrap();
    let action = iris_changeset::ActionId {
        changeset: cs,
        revision: 1,
        n: 1,
    };
    iris_changeset::approve(s, action, &hash, now).unwrap();
    let done = iris_apply::apply_state(s, row).unwrap();
    assert!(matches!(done, iris_apply::Outcome::Applied(_)), "{done:?}");
}

#[tokio::test]
async fn a_bundle_refuses_what_it_does_not_know() {
    let s = bundled("bundle-bad");
    // `cs-1` skips nothing, and `cs-2` is not of the person.
    post(&s, "/api/items/s-4/dismiss", "{}").await;
    skipped_by_an_agent(&s, "f-5");
    let bad = StatusCode::BAD_REQUEST;
    for (path, body, code) in [
        ("brief/bundle-3/skip", r#"{"takes":"x"}"#, bad),
        ("brief/bundle-3/skip", r#"{"takes":"1,,2"}"#, bad),
        ("brief/bundle-3/skip", r#"{"takes":"-1"}"#, bad),
        ("brief/bundle-3/skip", r#"{"takes":"+1"}"#, bad),
        (
            "brief/bundle-3/skip",
            r#"{"takes":"1","newest":"f-1"}"#,
            bad,
        ),
        ("brief/bundle-3/skip", "{}", bad),
        (
            "brief/bundle-03/skip",
            r#"{"takes":"3"}"#,
            StatusCode::NOT_FOUND,
        ),
        ("brief/feed/skip", r#"{"takes":"3"}"#, StatusCode::NOT_FOUND),
        ("changesets/cs-9/unskip", "", StatusCode::NOT_FOUND),
        ("changesets/cs-1/unskip", "", StatusCode::CONFLICT),
        ("changesets/cs-2/unskip", "", StatusCode::CONFLICT),
    ] {
        let answer = post(&s, &format!("/api/{path}"), body).await.0;
        assert_eq!(answer, code, "{path} {body}");
    }
    assert_eq!(statuses(&s), "new new new dismissed skipped new");
}
