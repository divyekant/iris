//! The routes of notices by rule (card R5-08): `GET /api/notices` and
//! `POST /api/notices/{id}/done`.

use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Method, Request, StatusCode};
use iris_api::Auth;
use iris_store::{NewMessage, Store};
use serde_json::{json, Value};
use tower::ServiceExt;

async fn call(store: &Arc<Store>, method: Method, uri: &str) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", "127.0.0.1:4800")
        .header("authorization", auth.bearer())
        .header("content-type", "application/json")
        .body(Body::from("{}"))
        .unwrap();
    let res = iris_api::router(store.clone(), auth)
        .oneshot(req)
        .await
        .unwrap();
    let code = res.status();
    let body = to_bytes(res.into_body(), 1 << 20).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

#[tokio::test]
async fn list_and_mark_a_notice_done() {
    let dir = std::env::temp_dir().join(format!("iris-api-notice-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let s = Arc::new(Store::open(&dir).unwrap());
    let a = s.add_account("gmail", "owner@example.com").unwrap();
    let m = NewMessage {
        provider_id: "g1".into(),
        thread_provider_id: "gt1".into(),
        internal_date: Some(1_000),
        ..Default::default()
    };
    s.put_messages(a, &[m]).unwrap();
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO notice(message_id, rule, rule_name, policy_version, title, text, created_at)
             VALUES (1, 7, 'Clinic', 1, 'Dr Lee', 'Results', 0),
                    (99, 7, 'Clinic', 1, 'Dr Lee', 'Old', 0);",
        )?;
        Ok(())
    })
    .unwrap();

    let (code, page) = call(&s, Method::GET, "/api/notices").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!((&page["count"], &page["next"]), (&json!(2), &Value::Null));
    let list = &page["notices"];
    assert_eq!(list.as_array().unwrap().len(), 2);
    // Newest first. The mail of the second notice is gone: no message.
    assert_eq!(list[0]["id"], json!("n-2"));
    assert_eq!(list[0]["message"], Value::Null);
    assert_eq!(
        (
            &list[1]["rule"],
            &list[1]["rule_name"],
            &list[1]["title"],
            &list[1]["text"]
        ),
        (
            &json!(7),
            &json!("Clinic"),
            &json!("Dr Lee"),
            &json!("Results")
        )
    );
    assert_eq!(list[1]["message"]["id"], json!("m-1"));

    let (code, _) = call(&s, Method::POST, "/api/notices/n-1/done").await;
    assert_eq!(code, StatusCode::OK);
    let (code, _) = call(&s, Method::POST, "/api/notices/n-1/done").await;
    assert_eq!(code, StatusCode::OK, "done again is fine");
    let (code, _) = call(&s, Method::POST, "/api/notices/n-9/done").await;
    assert_eq!(code, StatusCode::NOT_FOUND);
    let (code, _) = call(&s, Method::POST, "/api/notices/w-1/done").await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
    let (_, page) = call(&s, Method::GET, "/api/notices").await;
    let list = &page["notices"];
    assert_eq!(list.as_array().unwrap().len(), 1);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Issue #1045: with a model set, both notice outputs of the API (`GET
/// /api/notices` and the page of the Mac app) show no sender and no
/// subject of a mail whose understanding did not finish, and show them
/// after it finished.
#[tokio::test]
async fn a_notice_of_unchecked_mail_shows_no_mail_words() {
    let dir =
        std::env::temp_dir().join(format!("iris-api-notice-unchecked-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let s = Arc::new(Store::open(&dir).unwrap());
    let a = s.add_account("gmail", "owner@example.com").unwrap();
    let m = NewMessage {
        provider_id: "g1".into(),
        thread_provider_id: "gt1".into(),
        internal_date: Some(1_000),
        header: iris_store::Header {
            from_addr: Some("lee@clinic.example".into()),
            from_name: Some("Dr Lee".into()),
            subject: Some("Results".into()),
            ..Default::default()
        },
        ..Default::default()
    };
    s.put_messages(a, &[m]).unwrap();
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO model_setting(id, provider, base_url, model, version, max_tokens, timeout_s)
               VALUES (1, 'local', 'http://127.0.0.1:1', 'fake', 1, 1000, 30);
             INSERT INTO notice(message_id, rule, rule_name, policy_version, title, text, created_at)
               VALUES (1, 7, 'Clinic', 1, 'Dr Lee', 'Results', 0);",
        )?;
        Ok(())
    })
    .unwrap();
    let words = |n: &Value| -> Vec<Value> {
        vec![
            n["title"].clone(),
            n["text"].clone(),
            n["message"]["from"]["name"].clone(),
            n["message"]["from"]["address"].clone(),
            n["message"]["subject"].clone(),
        ]
    };
    let (_, page) = call(&s, Method::GET, "/api/notices").await;
    let list = &page["notices"];
    let shown = &list[0];
    assert_eq!(shown["message"]["id"], json!("m-1"));
    assert_eq!(
        words(shown),
        [
            json!(iris_policy::notice::UNCHECKED_TITLE),
            json!(iris_policy::notice::UNCHECKED_TEXT),
            Value::Null,
            Value::Null,
            Value::Null
        ]
    );
    let app =
        serde_json::to_value(&iris_api::notices_after(&s, 0, 10).unwrap().notices[0].1).unwrap();
    assert_eq!(words(&app), words(shown));
    s.write(|tx| {
        tx.execute("UPDATE message SET understood_at = 1 WHERE id = 1", [])?;
        Ok(())
    })
    .unwrap();
    let (_, page) = call(&s, Method::GET, "/api/notices").await;
    let list = &page["notices"];
    assert_eq!(
        words(&list[0]),
        [
            json!("Dr Lee"),
            json!("Results"),
            json!("Dr Lee"),
            json!("lee@clinic.example"),
            json!("Results")
        ]
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// Card R6-41 (issue 1225): the pages give each open notice one time, newest
/// first, also when a notice comes and the last one of a page is done
/// between two pages.
#[tokio::test]
async fn the_pages_give_each_open_notice_once() {
    let dir = std::env::temp_dir().join(format!("iris-api-notice-pages-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let s = Arc::new(Store::open(&dir).unwrap());
    let add = |from: i64, to: i64| {
        s.write(|tx| {
            for m in from..=to {
                tx.execute(
                    "INSERT INTO notice(message_id, rule, rule_name, policy_version, title, text, created_at)
                     VALUES (?1, 7, 'Clinic', 1, 'Dr Lee', 'Results', 0)",
                    [m],
                )?;
            }
            Ok(())
        })
        .unwrap();
    };
    add(1, 120);
    // One notice inside the list is done: it is on no page and in no count.
    call(&s, Method::POST, "/api/notices/n-60/done").await;
    let mut seen: Vec<String> = Vec::new();
    let mut uri = "/api/notices".to_string();
    let mut sizes = Vec::new();
    loop {
        let (code, page) = call(&s, Method::GET, &uri).await;
        assert_eq!(code, StatusCode::OK);
        let list = page["notices"].as_array().unwrap();
        sizes.push(list.len());
        seen.extend(list.iter().map(|n| n["id"].as_str().unwrap().to_string()));
        let Some(next) = page["next"].as_str() else {
            break;
        };
        if sizes.len() == 1 {
            assert_eq!(page["count"], json!(119));
            call(&s, Method::POST, &format!("/api/notices/{next}/done")).await;
            add(121, 121);
        }
        uri = format!("/api/notices?after={next}");
    }
    let want: Vec<String> = (1..=120)
        .rev()
        .filter(|n| *n != 60)
        .map(|n| format!("n-{n}"))
        .collect();
    assert_eq!(seen, want);
    assert_eq!(sizes, [50, 50, 19]);
    // A page that ends exactly at the last notice has no next page.
    let (_, page) = call(&s, Method::GET, "/api/notices?limit=2&after=n-3").await;
    assert_eq!(page["next"], Value::Null);
    for bad in [
        "after=",
        "after=3",
        "after=w-3",
        "after=n-0",
        "limit=0",
        "limit=201",
    ] {
        let (code, _) = call(&s, Method::GET, &format!("/api/notices?{bad}")).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{bad}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// The count and the page come from one snapshot, also while the engine
/// adds notices and the person marks them done.
#[test]
fn the_count_fits_the_page_while_notices_change() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let dir = std::env::temp_dir().join(format!("iris-api-notice-snap-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let s = Store::open(&dir).unwrap();
    s.write(|tx| {
        Ok(tx.execute_batch(
            "INSERT INTO notice(message_id, rule, rule_name, policy_version, title, text, created_at)
             WITH RECURSIVE n(m) AS (SELECT 1 UNION ALL SELECT m + 1 FROM n WHERE m < 40)
             SELECT m, 7, 'Clinic', 1, 'Dr Lee', 'Results', 0 FROM n",
        )?)
    })
    .unwrap();
    let stop = AtomicBool::new(false);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            let mut m = 41;
            while !stop.load(Ordering::Relaxed) {
                s.write(|tx| {
                    tx.execute(
                        "INSERT INTO notice(message_id, rule, rule_name, policy_version, title, text, created_at)
                         VALUES (?1, 7, 'Clinic', 1, 'Dr Lee', 'Results', 0)",
                        [m],
                    )?;
                    Ok(())
                })
                .unwrap();
                iris_api::notice_done(&s, &format!("n-{m}"), 1).unwrap();
                m += 1;
            }
        });
        let bad = (0..2000).find_map(|_| {
            let page = iris_api::notices(&s, 200, None).unwrap();
            (page.count != page.notices.len() as i64).then_some((page.count, page.notices.len()))
        });
        stop.store(true, Ordering::Relaxed);
        assert_eq!(bad, None);
    });
    let _ = std::fs::remove_dir_all(&dir);
}
