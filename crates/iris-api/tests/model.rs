//! The model setting of the web client (card R6-30). No test uses the
//! network: a fake server on loopback answers in place of the provider.

use std::io::{Read, Write};
use std::sync::Arc;
use std::time::Duration;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use iris_api::Auth;
use iris_setting::{Key, NewModel};
use iris_store::Store;
use serde_json::{json, Value};
use tower::ServiceExt;

const KEY: &str = "sk-test-very-secret";

async fn call(store: &Arc<Store>, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = match body {
        Some(_) => Request::post(uri),
        None => Request::get(uri),
    }
    .header("host", "127.0.0.1:4800")
    .header("content-type", "application/json")
    .header("authorization", auth.bearer())
    .body(body.map_or(Body::empty(), |b| Body::from(b.to_string())))
    .unwrap();
    let res = iris_api::router(store.clone(), auth)
        .oneshot(req)
        .await
        .unwrap();
    let code = res.status();
    let body = to_bytes(res.into_body(), 1 << 20).await.unwrap();
    let text = String::from_utf8(body.to_vec()).unwrap();
    assert!(!text.contains("secret"), "an answer holds the key: {text}");
    (code, serde_json::from_str(&text).unwrap())
}

struct Dir(std::path::PathBuf);

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn store(name: &str) -> (Arc<Store>, Dir) {
    let dir = std::env::temp_dir().join(format!("iris-api-model-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    (Arc::new(Store::open(&dir).unwrap()), Dir(dir))
}

/// Answers each request with `status` and `body`. Gives the base URL.
fn server(status: u16, body: &'static str) -> String {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for s in l.incoming() {
            let mut s = s.unwrap();
            let (mut head, mut b) = (Vec::new(), [0; 1024]);
            while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                match s.read(&mut b) {
                    Ok(n) if n > 0 => head.extend_from_slice(&b[..n]),
                    _ => break,
                }
            }
            let _ = write!(
                s,
                "HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    url
}

/// A hosted row whose provider is at `url`.
fn hosted(store: &Store, url: &str) {
    let m = NewModel {
        local: false,
        base_url: url.into(),
        model: "claude-opus-5-6".into(),
        price: Some((4_000_000, 20_000_000)),
        api_key: Some(Key::New(KEY.into())),
        max_tokens: 100,
        timeout_s: 5,
    };
    iris_setting::set_model(store, &m, Duration::ZERO).unwrap();
}

const LIST: &str = r#"{"data":[{"id":"small"},{"id":"big"}]}"#;

#[tokio::test]
async fn a_local_model_is_listed_and_saved() {
    let (s, _dir) = store("local");
    let (code, v) = call(&s, "/api/model", None).await;
    assert_eq!((code, v), (StatusCode::OK, json!({ "model": null })));

    let url = server(200, LIST);
    let ask = json!({ "provider": "local", "base_url": url });
    let (code, v) = call(&s, "/api/model/list", Some(ask)).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["models"][1]["id"], "big");
    assert_eq!(v["models"][1]["price_in"], Value::Null);

    let save =
        |model: &str, url: &str| json!({ "provider": "local", "model": model, "base_url": url });
    let (code, v) = call(&s, "/api/model", Some(save("big", &url))).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["unchecked"], Value::Null);
    assert_eq!(v["model"]["model"], "big");
    assert_eq!(v["model"]["has_key"], false);
    assert_eq!(v["model"]["price_in"], Value::Null);

    // The server does not know the model, or does not run: saved, with why.
    let (code, v) = call(&s, "/api/model", Some(save("other", &url))).await;
    assert_eq!(code, StatusCode::OK);
    assert!(v["unchecked"].as_str().unwrap().contains("other"), "{v}");
    let (code, v) = call(&s, "/api/model", Some(save("m", "http://127.0.0.1:1/v1"))).await;
    assert_eq!(code, StatusCode::OK);
    assert!(v["unchecked"].is_string(), "{v}");
    assert_eq!(v["model"]["version"], 3);

    // A local model has no key and no budget.
    let (code, _) = call(&s, "/api/model/key", Some(json!({ "key": KEY }))).await;
    assert_eq!(code, StatusCode::CONFLICT);
    let (code, v) = call(&s, "/api/model/estimate", Some(json!({}))).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!((&v["cost"], &v["code"]), (&Value::Null, &Value::Null));
}

#[tokio::test]
async fn a_bad_input_names_its_field_and_changes_nothing() {
    let (s, _dir) = store("bad");
    let opus = "claude-opus-5-6";
    let cases = [
        (json!({ "provider": "anthropic", "model": opus }), "key"),
        (
            json!({ "provider": "anthropic", "model": opus, "key": "a secret" }),
            "key",
        ),
        (
            json!({ "provider": "anthropic", "model": "new", "key": KEY }),
            "price",
        ),
        (
            json!({ "provider": "anthropic", "model": "new", "key": KEY, "price_in": "1" }),
            "price",
        ),
        (
            json!({ "provider": "anthropic", "model": "new", "key": KEY,
                    "price_in": "-1", "price_out": "1" }),
            "price",
        ),
        (
            json!({ "provider": "anthropic", "model": opus, "key": KEY,
                    "base_url": "https://remote.example" }),
            "base_url",
        ),
        (json!({ "provider": "local", "model": "m" }), "base_url"),
        (
            json!({ "provider": "local", "model": "m", "base_url": "http://remote.example/v1" }),
            "base_url",
        ),
        (
            json!({ "provider": "local", "model": "m", "base_url": "http://127.0.0.1:1/v1",
                    "key": KEY }),
            "key",
        ),
        (
            json!({ "provider": "local", "model": " ", "base_url": "http://127.0.0.1:1/v1" }),
            "model",
        ),
    ];
    for (body, field) in cases {
        let (code, v) = call(&s, "/api/model", Some(body)).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{v}");
        assert_eq!(v["field"], field, "{v}");
    }
    let list = json!({ "provider": "local", "base_url": "http://10.0.0.1/v1" });
    let (code, v) = call(&s, "/api/model/list", Some(list)).await;
    assert_eq!(
        (code, &v["field"]),
        (StatusCode::BAD_REQUEST, &json!("base_url"))
    );
    let (_, v) = call(&s, "/api/model", None).await;
    assert_eq!(v["model"], Value::Null);
}

#[tokio::test]
async fn a_new_key_is_checked_and_keeps_the_budget() {
    let (s, _dir) = store("key");
    let key = || Some(json!({ "key": format!(" {KEY}-2 ") }));
    let stored = |url: &str| iris_setting::stored_key(&s, url).unwrap().unwrap().text;

    let bad = server(401, "{}");
    hosted(&s, &bad);
    let (code, v) = call(&s, "/api/model/key", key()).await;
    assert_eq!(
        (code, &v["field"]),
        (StatusCode::BAD_REQUEST, &json!("key"))
    );
    assert_eq!(stored(&bad), KEY);

    let good = server(200, r#"{"id":"claude-opus-5-6"}"#);
    hosted(&s, &good);
    s.write(|tx| Ok(tx.execute("UPDATE model_setting SET budget_micro_usd = 2500000", [])?))
        .unwrap();
    let (code, v) = call(&s, "/api/model/key", key()).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["unchecked"], Value::Null);
    assert_eq!(v["model"]["has_key"], true);
    assert_eq!(v["model"]["budget_left"], "2.5");
    assert_eq!(v["model"]["price_out"], "20");
    assert_eq!(stored(&good), format!("{KEY}-2"));
}

#[tokio::test]
async fn an_estimate_approves_one_budget() {
    let (s, _dir) = store("budget");
    hosted(&s, "http://127.0.0.1:1");
    let budget = |code: &Value, usd: &str| Some(json!({ "code": code, "budget": usd }));
    let (code, _) = call(&s, "/api/model/budget", budget(&json!("0000"), "5")).await;
    assert_eq!(code, StatusCode::CONFLICT, "no estimate");

    let (code, e) = call(&s, "/api/model/estimate", Some(json!({}))).await;
    assert_eq!(code, StatusCode::OK, "{e}");
    assert_eq!((&e["messages"], &e["cost"]), (&json!(0), &json!("0")));
    let (code, v) = call(&s, "/api/model/budget", budget(&e["code"], "1e9")).await;
    assert_eq!(
        (code, &v["field"]),
        (StatusCode::BAD_REQUEST, &json!("budget"))
    );
    let (code, v) = call(&s, "/api/model/budget", budget(&e["code"], "5")).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["model"]["budget_left"], "5");
    let (code, _) = call(&s, "/api/model/budget", budget(&e["code"], "9")).await;
    assert_eq!(code, StatusCode::CONFLICT, "a code works one time");

    // A save clears the budget, and an old code is not for the new model.
    let (_, e) = call(&s, "/api/model/estimate", Some(json!({}))).await;
    hosted(&s, "http://127.0.0.1:1");
    let (code, _) = call(&s, "/api/model/budget", budget(&e["code"], "5")).await;
    assert_eq!(code, StatusCode::CONFLICT);
    let (_, v) = call(&s, "/api/model", None).await;
    assert_eq!(v["model"]["budget_left"], Value::Null);
}

/// Each 400 of a model route names the field: for each field of each body, a
/// wrong type, a missing value and an unknown name.
#[tokio::test]
async fn each_wrong_body_names_its_field() {
    let (s, _dir) = store("fields");
    let routes = [
        (
            "/api/model",
            json!({ "provider": "anthropic", "model": "claude-opus-5-6", "base_url": null,
                    "key": "k", "price_in": "1", "price_out": "2" }),
            vec!["provider", "model"],
        ),
        ("/api/model/key", json!({ "key": "k" }), vec!["key"]),
        (
            "/api/model/list",
            json!({ "provider": "anthropic", "base_url": null, "key": "k" }),
            vec!["provider"],
        ),
        ("/api/model/estimate", json!({}), vec![]),
        (
            "/api/model/budget",
            json!({ "code": "c", "budget": "1" }),
            vec!["code", "budget"],
        ),
    ];
    for (uri, good, needed) in routes {
        let mut cases = vec![(json!([]), Value::Null), (json!("x"), Value::Null)];
        let mut case = |name: &str, v: Option<Value>| {
            let mut b = good.clone();
            match v {
                Some(v) => b[name] = v,
                None => drop(b.as_object_mut().unwrap().remove(name)),
            }
            let field = if name.starts_with("price") {
                "price"
            } else {
                name
            };
            cases.push((b, json!(field)));
        };
        case("other", Some(json!("x")));
        for name in good.as_object().unwrap().keys() {
            case(name, Some(json!(7)));
            case(name, Some(json!({ "a": [] })));
        }
        for name in needed {
            case(name, None);
        }
        if good.get("provider").is_some() {
            case("provider", Some(json!("unknown")));
        }
        for (b, field) in cases {
            let (code, v) = call(&s, uri, Some(b.clone())).await;
            assert_eq!(code, StatusCode::BAD_REQUEST, "{uri} {b}: {v}");
            assert_eq!(v.get("field"), Some(&field), "{uri} {b}: {v}");
            assert!(v["error"].is_string(), "{uri} {b}: {v}");
        }
    }
    let (_, v) = call(&s, "/api/model", None).await;
    assert_eq!(v, json!({ "model": null }));
}
