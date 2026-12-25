//! Tests of the measures endpoints (card R5-12): `GET /api/measures`, and
//! the counts from the day header of each request.

use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use iris_api::Auth;
use iris_changeset::{
    add_action, approve, create, decide, revise, submit, ActionId, Author, AuthorKind, By, State,
    Verb,
};
use iris_store::{NewMessage, Store};
use rusqlite::params;
use serde_json::{json, Map, Value};
use tower::ServiceExt;

/// 2026-11-16T12:00:00Z.
const NOON: i64 = 1_794_830_400_000;

fn store(name: &str) -> Arc<Store> {
    let dir = std::env::temp_dir().join(format!("iris-api-measures-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let s = Store::open(&dir).unwrap();
    // The day of a use is in the zone of the owner. The computer of the test can have another one.
    s.set_time_zone(Some("UTC")).unwrap();
    Arc::new(s)
}

async fn call(store: &Arc<Store>, req: Request<Body>) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let (mut parts, body) = req.into_parts();
    parts
        .headers
        .insert("host", "127.0.0.1:4800".parse().unwrap());
    parts
        .headers
        .insert("authorization", auth.bearer().parse().unwrap());
    let res = iris_api::router(store.clone(), auth)
        .oneshot(Request::from_parts(parts, body))
        .await
        .unwrap();
    let code = res.status();
    let body = to_bytes(res.into_body(), 1 << 20).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

async fn get(store: &Arc<Store>) -> Value {
    let (code, body) = call(
        store,
        Request::get("/api/measures").body(Body::empty()).unwrap(),
    )
    .await;
    assert_eq!(code, StatusCode::OK, "{body}");
    body
}

async fn post(store: &Arc<Store>, uri: &str, body: &str) -> (StatusCode, Value) {
    let req = Request::post(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    call(store, req).await
}

fn today() -> String {
    iris_api::rfc3339(now())[..10].to_string()
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

fn days(s: &Store) -> Vec<(String, i64)> {
    s.read(|c| {
        let mut q = c.prepare(
            "SELECT day, (SELECT count(*) FROM use_open o WHERE o.day = d.day)
             FROM use_day d ORDER BY day",
        )?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })
    .unwrap()
}

/// With no data, each measure is empty or zero, and the memory is there.
#[tokio::test]
async fn an_empty_store_has_empty_measures() {
    let s = store("empty");
    let m = get(&s).await;
    assert_eq!(m["days"], json!([]));
    assert_eq!(m["first_brief"], Value::Null);
    assert_eq!(m["mirror"], json!([]));
    assert_eq!(m["approvals"], json!({"decided": 0, "approved": 0}));
    assert_eq!(m["undo"], json!({"applied": 0, "undone": 0}));
    assert_eq!(
        m["sends"],
        json!({"sent": 0, "unreviewed_after_hostile": 0})
    );
    assert_eq!(m["memory"]["messages"], 0);
    assert!(m["memory"]["rss_kib"].as_i64().unwrap() > 1000, "{m}");
}

/// GET with the day header of the web client.
async fn visit(store: &Arc<Store>, uri: &str, day: Option<&str>) -> StatusCode {
    let mut req = Request::get(uri);
    if let Some(day) = day {
        req = req.header(iris_api::measures::DAY, day);
    }
    call(store, req.body(Body::empty()).unwrap()).await.0
}

/// Two messages of one account, `m-1` and `m-2`.
fn two_messages(s: &Store) {
    let a = s.add_account("gmail", "a@example.com").unwrap();
    let m = |id: &str| NewMessage {
        provider_id: id.into(),
        thread_provider_id: id.into(),
        ..Default::default()
    };
    s.put_messages(a, &[m("g1"), m("g2")]).unwrap();
}

/// Each request of the web client is a use of its day, and each mail view
/// is an open of that mail. The answer gives the newest 28 days, the
/// newest first.
#[tokio::test]
async fn use_and_open_count_on_the_day_of_the_person() {
    let s = store("count");
    two_messages(&s);
    let day = today();
    // The use counts before the request runs: the first read of the
    // measures of a day already has that day.
    let req = Request::get("/api/measures")
        .header(iris_api::measures::DAY, &day)
        .body(Body::empty())
        .unwrap();
    let (code, m) = call(&s, req).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(m["days"], json!([{"day": day, "opens": 0}]));
    for uri in [
        "/api/messages/m-1",
        "/api/messages/m-2",
        "/api/messages/m-1",
    ] {
        assert_eq!(visit(&s, uri, Some(&day)).await, StatusCode::OK);
    }
    // The raw source and a message that is not there are not an open.
    visit(&s, "/api/messages/m-1/raw", Some(&day)).await;
    assert_eq!(
        visit(&s, "/api/messages/m-9", Some(&day)).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(days(&s), vec![(day.clone(), 2)]);

    s.write(|tx| {
        for d in 1..=30 {
            let day: String = tx.query_row(
                "SELECT date('2020-01-01', ?1)",
                [format!("+{d} days")],
                |r| r.get(0),
            )?;
            tx.execute("INSERT INTO use_day(day) VALUES (?1)", [&day])?;
            for m in 0..d {
                tx.execute(
                    "INSERT INTO use_open(day, message_id) VALUES (?1, ?2)",
                    params![day, m],
                )?;
            }
        }
        Ok(())
    })
    .unwrap();
    let m = get(&s).await;
    let got = m["days"].as_array().unwrap();
    assert_eq!(got.len(), 28);
    assert_eq!(got[0], json!({"day": day, "opens": 2}));
    assert_eq!(got[1], json!({"day": "2020-01-31", "opens": 30}));
    assert_eq!(got[27]["day"], "2020-01-05");
}

/// Invariant: a use and an open count on the day of the owner, whatever the
/// date of the browser is. The first request of a page load comes before the
/// client knows the zone, and the zone can change since the last visit.
#[tokio::test]
async fn a_use_counts_on_the_day_of_the_owner_and_not_of_the_browser() {
    // These two zones are 26 hours apart, so they never have the same date.
    for (name, zone, hours) in [
        ("east", "Pacific/Kiritimati", 14),
        ("west", "Etc/GMT+12", -12),
    ] {
        let s = store(&format!("zone-{name}"));
        two_messages(&s);
        s.set_time_zone(Some(zone)).unwrap();
        for sent in [-1, 0, 1] {
            let sent = iris_api::rfc3339(now() + sent * 86_400_000)[..10].to_string();
            for uri in ["/api/status", "/api/messages/m-1", "/api/measures"] {
                assert_eq!(visit(&s, uri, Some(&sent)).await, StatusCode::OK);
            }
        }
        let owner = iris_api::rfc3339(now() + hours * 3_600_000)[..10].to_string();
        assert_eq!(get(&s).await["today"], owner, "{zone}");
        assert_eq!(days(&s), vec![(owner, 1)], "{zone}");
    }
}

/// Wait until `count` days are counted: a change counts apart from its
/// answer. Gives the days, the oldest first, also when the time is over.
fn wait_for_days(s: &Store, count: usize) -> Vec<String> {
    let start = std::time::Instant::now();
    loop {
        let got: Vec<String> = days(s).into_iter().map(|(day, _)| day).collect();
        if got.len() >= count || start.elapsed().as_secs() >= 10 {
            return got;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

/// Invariant: each day on which the person is active counts, also when the
/// person only makes a change and reads nothing after it.
#[tokio::test]
async fn a_change_with_no_read_after_it_is_a_use() {
    for (name, body) in [("zone", r#"{"zone":"UTC"}"#), ("stop", "")] {
        let s = store(&format!("change-{name}"));
        s.set_time_zone(Some("UTC")).unwrap();
        let mut req =
            Request::post(format!("/api/{name}")).header(iris_api::measures::DAY, today());
        if !body.is_empty() {
            req = req.header("content-type", "application/json");
        }
        let (code, answer) = call(&s, req.body(Body::from(body)).unwrap()).await;
        assert_eq!(code, StatusCode::OK, "{answer}");
        assert_eq!(wait_for_days(&s, 1), vec![today()], "{name}");
    }
}

/// Invariant: a use is on `today`, also the change of the time zone itself.
/// The owner says with it which zone is correct, so its use counts there.
#[tokio::test]
async fn a_change_of_the_zone_counts_in_the_new_zone() {
    // These two zones never have the same date.
    for (name, from, to) in [
        ("to-east", "Etc/GMT+12", "Pacific/Kiritimati"),
        ("to-west", "Pacific/Kiritimati", "Etc/GMT+12"),
    ] {
        let s = store(name);
        s.set_time_zone(Some(from)).unwrap();
        let req = Request::post("/api/zone")
            .header(iris_api::measures::DAY, today())
            .header("content-type", "application/json")
            .body(Body::from(json!({ "zone": to }).to_string()))
            .unwrap();
        let (code, answer) = call(&s, req).await;
        assert_eq!(code, StatusCode::OK, "{answer}");
        let counted = wait_for_days(&s, 1);
        assert_eq!(json!(counted), json!([get(&s).await["today"]]), "{to}");
    }
}

/// Invariant: no change waits for the measures. Other threads hold each
/// reader and the writer of the store, and many changes that use no
/// connection still get their answer. After they are free, each day of the
/// changes counts, also a day with only one change after many others.
#[tokio::test]
async fn a_change_does_not_wait_for_its_count() {
    use std::sync::atomic::{AtomicI64, Ordering};
    // NOON is on 2026-11-16. 200 seconds before the midnight after it.
    static CLOCK: AtomicI64 = AtomicI64::new(NOON + 12 * 3_600_000 - 200_000);
    let s = store("busy");
    s.set_time_zone(Some("UTC")).unwrap();
    let router = axum::Router::new()
        .route("/change", axum::routing::post(|| async {}))
        .layer(axum::middleware::from_fn_with_state(
            iris_api::measures::Counter::with_clock(s.clone(), || CLOCK.load(Ordering::SeqCst)),
            iris_api::measures::count,
        ));
    let (held, wait) = std::sync::mpsc::channel();
    let holders = [false, false, true].map(|writes| {
        let (s, held) = (s.clone(), held.clone());
        let (free, until) = std::sync::mpsc::channel::<()>();
        let hold = move || {
            held.send(()).unwrap();
            // The end of the test, or the limit for a test that hangs.
            until.recv_timeout(std::time::Duration::from_secs(20)).ok();
            Ok(())
        };
        let thread = std::thread::spawn(move || {
            if writes {
                s.write(|_| hold()).unwrap();
            } else {
                s.read(|_| hold()).unwrap();
            }
        });
        (free, thread)
    });
    for _ in 0..3 {
        wait.recv().unwrap();
    }
    let start = std::time::Instant::now();
    // One change each second: 200 on the first day, and one on the next day.
    for _ in 0..=200 {
        let req = Request::post("/change")
            .header(iris_api::measures::DAY, "2026-11-16")
            .body(Body::empty())
            .unwrap();
        let res = router.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        CLOCK.fetch_add(1000, Ordering::SeqCst);
    }
    let took = start.elapsed();
    for (free, thread) in holders {
        drop(free);
        thread.join().unwrap();
    }
    assert!(
        took.as_secs() < 10,
        "a change waited for its count: {took:?}"
    );
    assert_eq!(wait_for_days(&s, 2), vec!["2026-11-16", "2026-11-17"]);
}

/// Invariant: a use counts on the day on which the person acted. A change
/// that starts before midnight and ends after it counts on the first day.
#[tokio::test]
async fn a_change_over_midnight_counts_on_the_day_of_its_start() {
    use std::sync::atomic::{AtomicI64, Ordering};
    // NOON is on 2026-11-16. One second before the midnight after it.
    static CLOCK: AtomicI64 = AtomicI64::new(NOON + 12 * 3_600_000 - 1000);
    let s = store("midnight");
    let counter =
        iris_api::measures::Counter::with_clock(s.clone(), || CLOCK.load(Ordering::SeqCst));
    let slow = || async {
        CLOCK.fetch_add(2000, Ordering::SeqCst);
    };
    let router = axum::Router::new()
        .route("/slow", axum::routing::post(slow))
        .layer(axum::middleware::from_fn_with_state(
            counter,
            iris_api::measures::count,
        ));
    for want in [vec!["2026-11-16"], vec!["2026-11-16", "2026-11-17"]] {
        let req = Request::post("/slow")
            .header(iris_api::measures::DAY, "2026-11-16")
            .body(Body::empty())
            .unwrap();
        let res = router.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(wait_for_days(&s, want.len()), want);
    }
}

/// Invariant: the opens of a day are the distinct mails that the person
/// opened on it, whatever the count of requests. A retry of an open whose
/// answer got lost (the write is done) changes nothing.
#[test]
fn a_repeated_open_counts_once() {
    let s = store("repeat");
    let day = "2026-11-16";
    // A fixed sequence of repeats: each mail i is sent (i * 7) % 5 + 1 times,
    // in an interleaved order.
    let mut sent = Vec::new();
    for round in 0..5 {
        for i in 1..=9 {
            if round < (i * 7) % 5 + 1 {
                sent.push(format!("m-{i}"));
            }
        }
    }
    for m in &sent {
        iris_api::measures::count_use(&s, day, Some(m), NOON).unwrap();
        iris_api::measures::count_use(&s, day, None, NOON).unwrap();
    }
    assert!(sent.len() > 9);
    assert_eq!(days(&s), vec![(day.to_string(), 9)]);
}

/// The day is the date of the engine, or one day before or after it. Any
/// other text is a 400 and writes nothing.
#[test]
fn only_a_date_near_today_counts() {
    let s = store("days");
    let good = ["2026-11-15", "2026-11-16", "2026-11-17"];
    for d in good {
        iris_api::measures::count_use(&s, d, Some("m-1"), NOON).unwrap();
    }
    let mut bad: Vec<String> = [
        "",
        "2026-11-14",
        "2026-11-18",
        "2026-02-30",
        "2026-11-1",
        "2026-11-016",
        "20261116",
        "2026/11/16",
        "2026-11-16 ",
        " 2026-11-16",
        "2026-11-16T00:00",
        "+2026-11-16",
        "２０２６-11-16",
        "2026-13-01",
        "2026-00-10",
        "2026-11-00",
        "now",
        "2026-11-16'",
        "1970-01-01",
    ]
    .iter()
    .map(|d| d.to_string())
    .collect();
    // Each change of one character of a good day that is not again a good day.
    for d in good {
        for i in 0..d.len() {
            for c in ['0', '9', '-', 'a', ' ', '/'] {
                let mut t = d.as_bytes().to_vec();
                t[i] = c as u8;
                let t = String::from_utf8(t).unwrap();
                if !good.contains(&t.as_str()) {
                    bad.push(t);
                }
            }
        }
    }
    for d in &bad {
        let e = iris_api::measures::count_use(&s, d, Some("m-1"), NOON);
        assert!(matches!(e, Err(iris_api::Error::Query(_))), "{d:?}: {e:?}");
    }
    assert_eq!(
        days(&s),
        good.iter().map(|d| (d.to_string(), 1)).collect::<Vec<_>>()
    );
}

/// A request with no day header, or with a day that is not near today,
/// counts nothing and runs as usual.
#[tokio::test]
async fn a_request_with_no_good_day_counts_nothing() {
    let s = store("bad");
    two_messages(&s);
    for day in [None, Some("2001-01-01"), Some("2026-02-30"), Some("now")] {
        assert_eq!(
            visit(&s, "/api/messages/m-1", day).await,
            StatusCode::OK,
            "{day:?}"
        );
    }
    assert_eq!(days(&s), vec![]);
    // A good day after a bad one still counts.
    assert_eq!(
        visit(&s, "/api/status", Some(&today())).await,
        StatusCode::OK
    );
    assert_eq!(days(&s), vec![(today(), 0)]);
}

fn times(s: &Store) -> Vec<(String, i64)> {
    s.read(|c| {
        let mut q = c.prepare("SELECT name, at FROM measure_time ORDER BY name")?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })
    .unwrap()
}

/// One item of the example `example` (a file of docs/spec/schema/examples),
/// from message `message`, with the changes of `set`.
fn put_item(s: &Store, account: i64, example: &str, message: i64, set: Value) {
    let mut doc = iris_spec::read_json(&iris_spec::schema_dir().join("examples").join(example));
    for (k, v) in set.as_object().unwrap() {
        doc[k] = v.clone();
    }
    s.write(|tx| {
        tx.execute(
            "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, 0)",
            params![doc["form"].as_str(), account, doc["status"].as_str(), doc.to_string()],
        )?;
        tx.execute(
            "INSERT INTO item_source(item_id, message_id, role) VALUES (last_insert_rowid(), ?1, 'origin')",
            [message],
        )?;
        Ok(())
    })
    .unwrap();
}

async fn brief(s: &Arc<Store>) -> Value {
    let (code, body) = call(s, Request::get("/api/brief").body(Body::empty()).unwrap()).await;
    assert_eq!(code, StatusCode::OK, "{body}");
    body
}

/// The first brief runs from the first account (the connect step) to the
/// first answer of the brief with content. An item that the brief does not
/// show (an expired code) does not end it. Each time is written once and
/// never moves: not with more accounts, items or briefs.
#[tokio::test]
async fn first_brief_runs_to_the_first_brief_with_content() {
    let s = store("brief");
    assert_eq!(get(&s).await["first_brief"], Value::Null);
    let before = now();
    let a = s.add_account("gmail", "a@example.com").unwrap();
    let after = now();
    let t = times(&s);
    assert_eq!(t.len(), 1);
    assert_eq!(t[0].0, "connect");
    assert!((before..=after).contains(&t[0].1), "{t:?}");
    let m = |id: &str| NewMessage {
        provider_id: id.into(),
        thread_provider_id: id.into(),
        ..Default::default()
    };
    s.put_messages(a, &[m("g1"), m("g2")]).unwrap();

    // An empty brief, then a brief with only an expired code: no content.
    brief(&s).await;
    iris_api::measures::check_brief(&s, now()).unwrap();
    put_item(
        &s,
        a,
        "signal-code.json",
        1,
        json!({"id": "s-1", "expires": "2020-01-01T00:00:00Z"}),
    );
    assert_eq!(brief(&s).await["signals"]["count"], 0);
    iris_api::measures::check_brief(&s, now()).unwrap();
    assert_eq!(times(&s).len(), 1);
    assert_eq!(get(&s).await["first_brief"], Value::Null);

    // The two events are in different seconds, so a swap of the two times shows.
    std::thread::sleep(std::time::Duration::from_millis(1100));
    put_item(
        &s,
        a,
        "feed.json",
        2,
        json!({"id": "f-2", "status": "new", "attention": {"state": "shown"}}),
    );
    // The engine finds the content with no visit of the brief.
    iris_api::measures::check_brief(&s, now()).unwrap();
    assert_eq!(times(&s).len(), 2);
    assert_eq!(brief(&s).await["feed"]["count"], 1);
    let first = times(&s);
    // In the order of the names: brief, then connect.
    assert_eq!(first.len(), 2);
    assert_eq!(first[1], t[0]);

    s.add_account("gmail", "b@example.com").unwrap();
    brief(&s).await;
    assert_eq!(times(&s), first);
    let e = s.write(|tx| {
        tx.execute("UPDATE measure_time SET at = 0", [])?;
        Ok(())
    });
    assert!(e.is_err());
    assert_eq!(times(&s), first);

    let m = get(&s).await;
    let (brief, connect) = (first[0].1, first[1].1);
    assert!(brief > connect, "{first:?}");
    assert_eq!(m["first_brief"]["connect"], iris_api::rfc3339(connect));
    assert_eq!(m["first_brief"]["brief"], iris_api::rfc3339(brief));
    // Rounded up: a time just over the target does not show as met.
    assert_eq!(m["first_brief"]["seconds"], (brief - connect + 999) / 1000);
}

/// Make the store a store of migration 26 again. The later migrations (28
/// the write view, 32 the review comments, 33 the nudges) run again after
/// 27, so what they add goes too.
/// The undo of migration 46, so that a test store can run it again. Its
/// triggers and its view go too: migration 46 makes them again.
const UNDO_46: &str = "DROP TRIGGER changeset_withdraw_by; DROP TRIGGER changeset_withdrawn_by; ALTER TABLE changeset DROP COLUMN withdrawn_by; DROP TRIGGER matter_add_end; DROP TRIGGER matter_item_kept_add;
     DROP TRIGGER matter_item_kept_update; DROP TRIGGER matter_add_insert;
     DROP TRIGGER matter_add_update; DROP VIEW matter_add_live; DROP TABLE matter_add;
     DROP TRIGGER matter_insert; DROP TRIGGER matter_update; DROP TRIGGER matter_decide;
     DROP TRIGGER matter_item_insert; DROP TRIGGER matter_item_update;
     DROP TRIGGER matter_delete;
     DROP TRIGGER IF EXISTS matter_decision_add; ALTER TABLE matter DROP COLUMN author;";

fn downgrade(s: &Store) {
    s.write(|tx| {
        tx.execute_batch(UNDO_46)?;
        tx.execute_batch(
            "DROP TRIGGER measure_connect;
             DROP TRIGGER person_decision; DROP TABLE person_decision;
             DROP TABLE use_open; DROP TABLE use_day; DROP TABLE measure_time;
             DROP VIEW ledger_can_undo; CREATE VIEW ledger_can_undo AS SELECT NULL AS ledger_id WHERE 0;
             DROP TABLE write_send; DROP TABLE comment_delivery;
             DROP TABLE changeset_comment; DROP TABLE nudge_try;
             ALTER TABLE reply_draft DROP COLUMN ask;
             DROP TRIGGER job_notes_end; DROP TABLE job_notes;
             DROP TRIGGER job_session_stop; DROP TRIGGER ledger_stop; DROP TABLE stop_switch;
             DROP TRIGGER removed_account_update; DROP TRIGGER removed_account_sync_log; DROP TRIGGER removed_account_sync_seen; DROP TRIGGER removed_account_sync_log_update; DROP TRIGGER removed_account_sync_seen_update;
             ALTER TABLE account DROP COLUMN imap_host;
             ALTER TABLE account DROP COLUMN imap_port;
             ALTER TABLE account DROP COLUMN imap_user;
             ALTER TABLE account DROP COLUMN categories_off_at;
             DROP TRIGGER understand_owner_label_add; DROP TRIGGER understand_owner_label_remove;
             DROP TRIGGER header_from_addr_lower_add; DROP TRIGGER header_from_addr_lower; DROP TRIGGER talk_due_sender_add; DROP TRIGGER talk_due_sender; DROP TRIGGER talk_due_sender_remove; DROP TRIGGER model_declined_end; DROP TRIGGER model_declined_end_remove; DROP TABLE model_declined; DROP TRIGGER IF EXISTS context_gone; DROP TRIGGER IF EXISTS context_link_check_add; DROP TRIGGER IF EXISTS context_link_check_end; DROP TRIGGER IF EXISTS context_body_add; DROP TRIGGER IF EXISTS context_body; DROP TRIGGER IF EXISTS context_body_remove; DROP TRIGGER IF EXISTS context_move; DROP TRIGGER IF EXISTS context_header_add; DROP TRIGGER IF EXISTS context_header; DROP TRIGGER IF EXISTS context_header_remove; DROP TRIGGER IF EXISTS context_sender_name; DROP TRIGGER IF EXISTS context_hostile; DROP INDEX IF EXISTS message_context_unknown; ALTER TABLE message DROP COLUMN context; ALTER TABLE reply_draft DROP COLUMN seen; ALTER TABLE header DROP COLUMN reply_to; ALTER TABLE header DROP COLUMN content_sha256; DROP TRIGGER IF EXISTS spam_drops_items; DROP TRIGGER IF EXISTS spam_back_drops_items; DROP TRIGGER IF EXISTS understand_reset; DROP TRIGGER IF EXISTS understand_new_content; DROP TRIGGER IF EXISTS understand_come_back; DROP TABLE talk_due; DROP TRIGGER sent_copy_keep; DROP TRIGGER sent_copy_add; DROP VIEW iris_sent_copy; DROP INDEX draft_sent_copy; DROP TRIGGER draft_or_copy_drops_items; DROP TRIGGER draft_or_copy_talk_add; DROP TRIGGER draft_or_copy_talk_remove; DROP TRIGGER draft_or_copy_back_drops_items; DROP VIEW item_droppable;
             DROP TRIGGER ledger_hostile_before; ALTER TABLE ledger DROP COLUMN hostile_before; DROP TRIGGER fixed_due_release; DROP TRIGGER message_release_content; ALTER TABLE message DROP COLUMN released; ALTER TABLE message DROP COLUMN fixed_rules; DROP TRIGGER sender_gate_rev; ALTER TABLE sender DROP COLUMN gate_rev; DROP TABLE IF EXISTS job_api_session; DROP TABLE IF EXISTS job_limit; DROP TABLE IF EXISTS job_setting; DROP TRIGGER IF EXISTS later_entry_undone; DROP TRIGGER IF EXISTS later_watch_gone; DROP TRIGGER IF EXISTS later_action; DROP TRIGGER IF EXISTS later_item; DROP TRIGGER IF EXISTS later_sender; DROP TRIGGER IF EXISTS later_watch; DROP TABLE IF EXISTS later; ALTER TABLE job_event DROP COLUMN options; DROP TRIGGER IF EXISTS matter_decision_add; DROP TABLE IF EXISTS matter_decision; DROP TABLE IF EXISTS sender_decision; DROP INDEX IF EXISTS watch_waits; ALTER TABLE watch DROP COLUMN removed_at; ALTER TABLE watch DROP COLUMN search; CREATE INDEX watch_waits ON watch(id) WHERE message_id IS NULL; PRAGMA user_version = 26;",
        )?;
        Ok(())
    })
    .unwrap();
}

/// Invariant: a stored brief time is always a brief with content that the
/// engine saw. A store from before migration 27 with an account has no
/// such record, so both times are not known, and a later brief or account
/// does not write a time that is not the first.
#[test]
fn migration_27_does_not_guess_the_times_of_an_older_store() {
    let dir = std::env::temp_dir().join(format!("iris-api-measures-old-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    {
        let s = Store::open(&dir).unwrap();
        let a = s.add_account("gmail", "a@example.com").unwrap();
        downgrade(&s);
        s.write(|tx| {
            tx.execute(
                "INSERT INTO sync_log(account_id, kind, started_at) VALUES (?1, 'first', ?2), (?1, 'incremental', ?3)",
                params![a, NOON + 5000, NOON],
            )?;
            tx.execute(
                "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
                 VALUES ('feed', ?1, 'new', '{}', ?2, 0), ('feed', ?1, 'new', '{}', ?3, 0)",
                params![a, NOON + 400_000, NOON + 340_000],
            )?;
            Ok(())
        })
        .unwrap();
    }
    let s = Store::open(&dir).unwrap();
    let unknown = || {
        s.read(|c| {
            let mut q = c.prepare("SELECT name, at IS NULL FROM measure_time ORDER BY name")?;
            let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<Vec<(String, bool)>>>()?)
        })
        .unwrap()
    };
    let none = vec![("brief".to_string(), true), ("connect".to_string(), true)];
    assert_eq!(unknown(), none);
    // A later check of the brief and a new account change nothing.
    iris_api::measures::check_brief(&s, NOON + 900_000).unwrap();
    s.add_account("gmail", "b@example.com").unwrap();
    assert_eq!(unknown(), none);
    let m = iris_api::measures::measures(&s, None).unwrap();
    assert_eq!(
        serde_json::to_value(m.first_brief).unwrap(),
        json!({"connect": null, "brief": null, "seconds": null})
    );
    drop(s);

    // No account: no time.
    let _ = std::fs::remove_dir_all(&dir);
    {
        let s = Store::open(&dir).unwrap();
        downgrade(&s);
    }
    assert_eq!(times(&Store::open(&dir).unwrap()), vec![]);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A store from before migration 27 gets the decisions of the person that
/// the actions still show.
#[test]
fn migration_27_takes_the_decisions_of_an_older_store() {
    let dir = std::env::temp_dir().join(format!(
        "iris-api-measures-old-decide-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    {
        let s = Store::open(&dir).unwrap();
        decided(&s);
        downgrade(&s);
    }
    let s = Store::open(&dir).unwrap();
    let m = iris_api::measures::measures(&s, None).unwrap();
    assert_eq!(m.approvals.decided, 3);
    assert_eq!(m.approvals.approved, 2);
    drop(s);
    let _ = std::fs::remove_dir_all(&dir);
}

/// The mirror check: the newest verify row of each account.
#[tokio::test]
async fn mirror_gives_the_newest_verify_of_each_account() {
    let s = store("mirror");
    let a = s.add_account("gmail", "a@example.com").unwrap();
    let b = s.add_account("gmail", "b@example.com").unwrap();
    s.add_account("gmail", "c@example.com").unwrap();
    s.write(|tx| {
        let mut q = tx.prepare(
            "INSERT INTO sync_log(account_id, kind, started_at, ended_at, result)
             VALUES (?1, ?2, ?3, ?3, ?4)",
        )?;
        q.execute(params![
            a,
            "verify",
            NOON,
            "4 differences, 0 skipped\nlabel x: other name"
        ])?;
        q.execute(params![
            a,
            "verify",
            NOON + 1000,
            "0 differences, 2 skipped"
        ])?;
        q.execute(params![a, "incremental", NOON + 2000, "ok"])?;
        q.execute(params![
            b,
            "verify",
            NOON,
            "1 differences, 0 skipped, then error: HTTP 401"
        ])?;
        Ok(())
    })
    .unwrap();
    let m = get(&s).await;
    assert_eq!(
        m["mirror"],
        json!([
            // Two skipped messages were not compared: not complete.
            {"account": "a@example.com", "checked": "2026-11-16T12:00:01Z", "differences": 0, "complete": false, "skipped": 2, "stopped": false},
            {"account": "b@example.com", "checked": "2026-11-16T12:00:00Z", "differences": 1, "complete": false, "skipped": 0, "stopped": true},
            {"account": "c@example.com", "checked": null, "differences": null, "complete": false, "skipped": null, "stopped": false},
        ])
    );
}

fn agent() -> Author {
    Author {
        kind: AuthorKind::Agent,
        name: Some("Claude Code".into()),
        session: None,
        job: None,
    }
}

/// An account with 3 messages, and an agent changeset with 3 actions: the
/// person approves 2 and denies 1. Gives the changeset ID.
fn decided(s: &Store) -> i64 {
    let a = s.add_account("gmail", "owner@example.com").unwrap();
    let m = |id: &str| NewMessage {
        provider_id: id.into(),
        thread_provider_id: id.into(),
        ..Default::default()
    };
    s.put_messages(a, &[m("g1"), m("g2"), m("g3")]).unwrap();
    let cs = create(s, &agent(), NOON).unwrap();
    for t in ["m-1", "m-2", "m-3"] {
        add_action(
            s,
            cs,
            &agent(),
            Verb::Archive,
            &[t],
            &Map::new(),
            Some("Old."),
        )
        .unwrap();
    }
    submit(s, cs, &agent(), "Old mail.", NOON).unwrap();
    let id = |n| ActionId {
        changeset: cs,
        revision: 1,
        n,
    };
    let hash = |n: i64| -> String {
        s.read(|c| {
            Ok(c.query_row(
                "SELECT hash FROM changeset_action WHERE changeset_id = ?1 AND n = ?2",
                params![cs, n],
                |r| r.get(0),
            )?)
        })
        .unwrap()
    };
    approve(s, id(1), &hash(1), NOON).unwrap();
    approve(s, id(2), &hash(2), NOON).unwrap();
    decide(s, id(3), State::Denied, By::Person, Some("No."), NOON).unwrap();
    cs
}

/// Approvals count the decisions of the person on the actions of another
/// author. The state verbs of the person are not proposals. Undo counts
/// the applied actions that an undo reversed, and not the undo itself.
#[tokio::test]
async fn approvals_and_undo_count_the_decisions_of_the_person() {
    let s = store("decide");
    let cs = decided(&s);
    // The account of decided().
    let a = 1;

    // Two state verbs of the person: one applied, one failed (the second
    // close of a done commitment).
    let mut doc = iris_spec::read_json(
        &iris_spec::schema_dir()
            .join("examples")
            .join("commitment-you-owe.json"),
    );
    doc["id"] = json!("c-1");
    doc["status"] = json!("open");
    s.write(|tx| {
        tx.execute(
            "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
             VALUES ('commitment', ?1, 'open', ?2, 0, 0)",
            params![a, doc.to_string()],
        )?;
        tx.execute(
            "INSERT INTO item_source(item_id, message_id, role) VALUES (1, 1, 'origin')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        post(&s, "/api/items/c-1/close", "{}").await.0,
        StatusCode::OK
    );
    assert_eq!(
        post(&s, "/api/items/c-1/close", "{}").await.0,
        StatusCode::CONFLICT
    );

    let m = get(&s).await;
    assert_eq!(m["approvals"], json!({"decided": 3, "approved": 2}));
    assert_eq!(m["undo"], json!({"applied": 1, "undone": 0}));
    assert_eq!(m["memory"]["messages"], 3);

    // A withdraw cancels the two approved actions: the decisions of the
    // person stay in the measure.
    let (code, _) = post(&s, &format!("/api/changesets/cs-{cs}/withdraw"), "").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(
        get(&s).await["approvals"],
        json!({"decided": 3, "approved": 2})
    );

    // Invariant: an action of an undo (each step, in table ledger_undo) is
    // not an applied change of the measure. A close of a second item gives
    // entry 3. Make entry 2 step 1 of the undo of entry 1, and entry 3 its
    // step 2 (as the archive after an untrash), past the triggers: a state
    // verb has no Gmail undo.
    doc["id"] = json!("c-2");
    s.write(|tx| {
        tx.execute(
            "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
             VALUES ('commitment', ?1, 'open', ?2, 0, 0)",
            params![a, doc.to_string()],
        )?;
        tx.execute(
            "INSERT INTO item_source(item_id, message_id, role) VALUES (2, 1, 'origin')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        post(&s, "/api/items/c-2/close", "{}").await.0,
        StatusCode::OK
    );
    s.write(|tx| {
        tx.execute_batch(
            "DROP TRIGGER ledger_change; DROP TRIGGER ledger_state;
             DROP TRIGGER ledger_undo_insert; DROP TRIGGER ledger_undone_by;
             UPDATE ledger SET state = 'applied' WHERE id = 2;
             UPDATE ledger SET state = 'undone', undone_by = 2 WHERE id = 1;
             INSERT INTO ledger_undo(action_id, ledger_id, step)
             SELECT action_id, 1, CASE id WHEN 2 THEN 1 ELSE 2 END FROM ledger WHERE id IN (2, 3);",
        )?;
        Ok(())
    })
    .unwrap();
    let m = get(&s).await;
    assert_eq!(m["undo"], json!({"applied": 1, "undone": 1}));
}

/// One action, submitted, then revised (with a comment of the person on
/// revision 1 if `comment`), and the action of revision 2 approved.
fn approve_revision(s: &Store, account: i64, comment: bool) {
    let msg = format!("g-rev-{comment}");
    s.put_messages(
        account,
        &[NewMessage {
            provider_id: msg.clone(),
            thread_provider_id: msg,
            ..Default::default()
        }],
    )
    .unwrap();
    let target: String = s
        .read(|c| Ok(c.query_row("SELECT 'm-' || max(id) FROM message", [], |r| r.get(0))?))
        .unwrap();
    let cs = create(s, &agent(), NOON).unwrap();
    let act = |s: &Store| {
        add_action(
            s,
            cs,
            &agent(),
            Verb::Archive,
            &[target.as_str()],
            &Map::new(),
            Some("Old."),
        )
        .unwrap()
    };
    act(s);
    submit(s, cs, &agent(), "Old mail.", NOON).unwrap();
    if comment {
        s.write(|tx| {
            Ok(tx.execute(
                "INSERT INTO changeset_comment (changeset_id, revision, text, key, at_ms)
                 VALUES (?1, 1, 'Only the newsletters.', 'key-of-the-comment-1', ?2)",
                params![cs, NOON],
            )?)
        })
        .unwrap();
    }
    revise(s, cs, &agent()).unwrap();
    act(s);
    submit(s, cs, &agent(), "Old mail, again.", NOON).unwrap();
    let hash: String = s
        .read(|c| {
            Ok(c.query_row(
                "SELECT hash FROM changeset_action WHERE changeset_id = ?1 AND revision = 2",
                [cs],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    let id = ActionId {
        changeset: cs,
        revision: 2,
        n: 1,
    };
    approve(s, id, &hash, NOON).unwrap();
}

/// Invariant (#494): an approval counts as without an edit only if the
/// person wrote no comment on an earlier revision of the changeset. A
/// revision with no comment of the person still counts.
#[tokio::test]
async fn an_approval_after_a_comment_is_not_without_an_edit() {
    let s = store("revised");
    let a = s.add_account("gmail", "owner@example.com").unwrap();
    approve_revision(&s, a, true);
    approve_revision(&s, a, false);
    assert_eq!(
        get(&s).await["approvals"],
        json!({"decided": 2, "approved": 1})
    );
}

/// Migration 45 corrects an approval after a comment that an older store
/// counted as without an edit.
#[test]
fn migration_45_corrects_an_approval_after_a_comment() {
    let dir = std::env::temp_dir().join(format!(
        "iris-api-measures-old-revised-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    {
        let s = Store::open(&dir).unwrap();
        let a = s.add_account("gmail", "owner@example.com").unwrap();
        approve_revision(&s, a, true);
        s.write(|tx| {
            tx.execute_batch(UNDO_46)?;
            tx.execute_batch("DROP TRIGGER IF EXISTS context_gone; DROP TRIGGER IF EXISTS context_link_check_add; DROP TRIGGER IF EXISTS context_link_check_end; DROP TRIGGER IF EXISTS context_body_add; DROP TRIGGER IF EXISTS context_body; DROP TRIGGER IF EXISTS context_body_remove; DROP TRIGGER IF EXISTS context_move; DROP TRIGGER IF EXISTS context_header_add; DROP TRIGGER IF EXISTS context_header; DROP TRIGGER IF EXISTS context_header_remove; DROP TRIGGER IF EXISTS context_sender_name; DROP TRIGGER IF EXISTS context_hostile; DROP INDEX IF EXISTS message_context_unknown; ALTER TABLE message DROP COLUMN context; ALTER TABLE reply_draft DROP COLUMN seen; ALTER TABLE header DROP COLUMN reply_to; ALTER TABLE header DROP COLUMN content_sha256; UPDATE person_decision SET approved = 1; DROP TRIGGER ledger_hostile_before; ALTER TABLE ledger DROP COLUMN hostile_before; DROP TRIGGER fixed_due_release; DROP TRIGGER message_release_content; ALTER TABLE message DROP COLUMN released; ALTER TABLE message DROP COLUMN fixed_rules; DROP TRIGGER sender_gate_rev; ALTER TABLE sender DROP COLUMN gate_rev; DROP TABLE IF EXISTS job_api_session; DROP TABLE IF EXISTS job_limit; DROP TABLE IF EXISTS job_setting; DROP TRIGGER IF EXISTS later_entry_undone; DROP TRIGGER IF EXISTS later_watch_gone; DROP TRIGGER IF EXISTS later_action; DROP TRIGGER IF EXISTS later_item; DROP TRIGGER IF EXISTS later_sender; DROP TRIGGER IF EXISTS later_watch; DROP TABLE IF EXISTS later; ALTER TABLE job_event DROP COLUMN options; DROP TRIGGER IF EXISTS matter_decision_add; DROP TABLE IF EXISTS matter_decision; DROP TABLE IF EXISTS sender_decision; DROP INDEX IF EXISTS watch_waits; ALTER TABLE watch DROP COLUMN removed_at; ALTER TABLE watch DROP COLUMN search; CREATE INDEX watch_waits ON watch(id) WHERE message_id IS NULL; PRAGMA user_version = 44;")?;
            Ok(())
        })
        .unwrap();
    }
    let s = Store::open(&dir).unwrap();
    let m = iris_api::measures::measures(&s, None).unwrap();
    assert_eq!((m.approvals.decided, m.approvals.approved), (1, 0));
    drop(s);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Issue 472: a send counts as without review after hostile mail only if
/// no person decided it and its claim kept hostile evidence
/// (`ledger.hostile_before`). The removal of the account and a later
/// change of the mail do not change the count.
#[tokio::test]
async fn sends_after_hostile_mail_count_only_without_a_person() {
    let s = store("hostile-sends");
    let a = s.add_account("gmail", "owner@example.com").unwrap();
    s.write(|tx| {
        // Test rows past the triggers: the measure reads only these columns.
        let triggers: Vec<String> = tx
            .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for t in triggers {
            tx.execute_batch(&format!("DROP TRIGGER \"{t}\""))?;
        }
        tx.execute_batch(
            "INSERT INTO changeset(id, author_kind, created_at) VALUES (1, 'agent', 0);
             INSERT INTO changeset_action(id, changeset_id, revision, n, verb, targets, args,
                                          state, decided_by, rule, policy)
               VALUES (3, 1, 1, 3, 'send', '{}', '{}', 'applied', 'engine', NULL, NULL),
                      (4, 1, 1, 4, 'send', '{}', '{}', 'applied', 'person', NULL, NULL),
                      (5, 1, 1, 5, 'send', '{}', '{}', 'applied', 'engine', NULL, NULL),
                      (6, 1, 1, 6, 'send', '{}', '{}', 'failed', 'engine', NULL, NULL),
                      (7, 1, 1, 7, 'send', '{}', '{}', 'applied', 'engine', NULL, NULL);
             -- Send 7 was claimed before migration 59: no evidence was kept.
             INSERT INTO ledger(action_id, ops, state, undo, at, hostile_before)
               VALUES (3, '{}', 'applied', 'none', 200, 1), (4, '{}', 'applied', 'none', 200, 1),
                      (5, '{}', 'applied', 'none', 200, 0), (6, '{}', 'failed', 'none', 200, 1),
                      (7, '{}', 'applied', 'none', 200, NULL);",
        )?;
        Ok(())
    })
    .unwrap();
    // Send 3: no person decided it, after hostile mail. Send 4: the person.
    // Send 5: no hostile mail at its claim. Send 6 failed. Send 7 has no
    // record, so it counts in neither field (issue #1059).
    let want = json!({"sent": 3, "unreviewed_after_hostile": 1});
    assert_eq!(get(&s).await["sends"], want);
    s.remove_account("owner@example.com", now()).unwrap();
    let _ = a;
    assert_eq!(
        get(&s).await["sends"],
        want,
        "the removal changes the measure"
    );
}
