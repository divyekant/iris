//! `iris model jobs`, `iris job limit` and the cost lines of
//! `iris job session` (docs/specs/2026-12-22-jobs-through-the-api.md).

use std::io::{Read, Write};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;

use iris::cost;
use iris_job::cost::{register_api, reserve, settle, Spent, Used};
use iris_store::Store;

/// A server that answers each request with the status in the number.
fn server() -> (String, Arc<AtomicU16>) {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    let status = Arc::new(AtomicU16::new(200));
    let st = status.clone();
    std::thread::spawn(move || {
        for s in l.incoming() {
            let (mut s, mut head, mut b) = (s.unwrap(), Vec::new(), [0; 1024]);
            while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                match s.read(&mut b) {
                    Ok(k) if k > 0 => head.extend_from_slice(&b[..k]),
                    _ => break,
                }
            }
            let code = st.load(Ordering::SeqCst);
            let _ = write!(
                s,
                "HTTP/1.1 {code} X\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}"
            );
        }
    });
    (url, status)
}

#[test]
fn the_job_model_and_the_limits_change_only_with_good_values() {
    let dir = std::env::temp_dir().join(format!("iris-model-jobs-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    let start = "Model for jobs: claude-opus-5-6\nLimit of each new job: 1 USD";
    assert_eq!(cost::jobs(&store, None, None).unwrap(), start);

    // No model setting, so no key: the model stays.
    let sonnet = Some("claude-sonnet-5-6");
    assert!(cost::jobs(&store, sonnet, None).is_err());
    let (url, status) = server();
    cost::set_model(
        &store,
        &cost::NewModel {
            local: false,
            base_url: url,
            model: "claude-haiku-5-5".into(),
            price: Some((100_000, 500_000)),
            api_key: Some(cost::Key::New("test-key".into())),
            max_tokens: 4096,
            timeout_s: 60,
        },
        std::time::Duration::ZERO,
    )
    .unwrap();
    // A refused key, no access, an unknown model, a model with no known price, and a bad
    // limit: nothing changes, also not the other value.
    for code in [401, 403, 404] {
        status.store(code, Ordering::SeqCst);
        assert!(cost::jobs(&store, sonnet, Some("3")).is_err());
    }
    status.store(200, Ordering::SeqCst);
    assert!(cost::jobs(&store, Some("another-model"), Some("3")).is_err());
    for bad in ["0", "0.009999", "100.01", "-1", "x"] {
        assert!(cost::jobs(&store, sonnet, Some(bad)).is_err(), "{bad}");
        assert!(cost::set_job_limit(&store, 1, bad).is_err(), "{bad}");
    }
    assert_eq!(cost::jobs(&store, None, None).unwrap(), start);
    assert_eq!(
        cost::jobs(&store, sonnet, Some("2.5")).unwrap(),
        "Model for jobs: claude-sonnet-5-6\nLimit of each new job: 2.5 USD"
    );
    // The key changes while the provider checks the old key: nothing changes.
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let slow = format!("http://{}", l.local_addr().unwrap());
    let point = |url: &str| {
        let sql = "UPDATE model_setting SET base_url = ?1";
        store.write(|tx| Ok(tx.execute(sql, [url])?)).unwrap();
    };
    let url = iris_setting::current(&store).unwrap().unwrap().base_url;
    point(&slow);
    std::thread::scope(|s| {
        s.spawn(|| {
            let (mut c, _) = l.accept().unwrap();
            let _ = c.read(&mut [0; 4096]).unwrap();
            let no_wait = std::time::Duration::ZERO;
            iris_setting::change_key(&store, "another-key", false, no_wait, &|| 1).unwrap();
            let _ = write!(
                c,
                "HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}"
            );
        });
        let e = cost::jobs(&store, Some("claude-opus-5-5"), Some("4")).unwrap_err();
        assert!(e.contains("the API key changed"), "{e}");
    });
    point(&url);
    assert!(cost::jobs(&store, None, None)
        .unwrap()
        .ends_with("claude-sonnet-5-6\nLimit of each new job: 2.5 USD"));
    // No answer of the provider is a note.
    status.store(503, Ordering::SeqCst);
    let text = cost::jobs(&store, Some("claude-opus-5-6"), None).unwrap();
    assert!(text.starts_with("The model was not checked: "), "{text}");
    assert!(text.contains("Model for jobs: claude-opus-5-6"), "{text}");

    let job = iris_job::create(&store, "a goal", None, 1).unwrap();
    let (se, _) = register_api(&store, job, "iris", 2).unwrap();
    for (worst, spent) in [
        (
            900_000,
            Spent::Known(Used {
                cost_micro_usd: 250_000,
                ..Used::default()
            }),
        ),
        (500_000, Spent::Unknown),
    ] {
        reserve(&store, se, worst).unwrap();
        settle(&store, se, worst, spent).unwrap();
    }
    assert_eq!(
        cost::session_cost(&store, job, se).unwrap().unwrap(),
        "Model: claude-opus-5-6\nCost of the job: 0.25 USD of 2.5 USD, 2 calls\n\
         Calls with an unknown cost: at most 0.5 USD. The limit counts them"
    );
    // A later session of another agent does not hide the cost of the job.
    iris_job::end(&store, se, iris_job::EndReason::Exit, None, 3).unwrap();
    iris_job::reap(&store, se, 4).unwrap();
    let other = iris_job::register(&store, job, "codex", 5).unwrap();
    let text = cost::session_cost(&store, job, other).unwrap().unwrap();
    assert!(
        text.starts_with("Cost of the job: 0.25 USD of 2.5 USD, 2 calls\n"),
        "{text}"
    );
    let free = iris_job::create(&store, "a goal", None, 1).unwrap();
    let first = iris_job::register(&store, free, "codex", 5).unwrap();
    assert_eq!(cost::session_cost(&store, free, first).unwrap(), None);
    assert_eq!(
        cost::set_job_limit(&store, job, "4").unwrap(),
        format!("j-{job}: the limit is 4 USD. 3.25 USD is left.")
    );
    assert!(cost::set_job_limit(&store, 99, "4").is_err());
    let _ = std::fs::remove_dir_all(&dir);
}
