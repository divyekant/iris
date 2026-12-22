//! A conversation with tools against a server on this machine
//! (docs/specs/2026-12-22-jobs-through-the-api.md).

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use iris_model::{ApiKey, Client, Config, Error, Transcript, TurnStop, TurnUsage};
use serde_json::{json, Value};

const KEY: &str = "test-key-not-real-0123456789";

fn client(base_url: String, model: &str) -> Client {
    Client::new(Config {
        base_url,
        ..Config::anthropic(model, ApiKey::new(KEY))
    })
}

/// Reads one request and gives its body as text.
fn read_request(s: &mut impl Read) -> String {
    let mut got = Vec::new();
    let mut buf = [0; 4096];
    loop {
        let n = s.read(&mut buf).unwrap();
        got.extend_from_slice(&buf[..n]);
        let text = String::from_utf8_lossy(&got).into_owned();
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let len: usize = head
                .lines()
                .find_map(|l| {
                    l.to_lowercase()
                        .strip_prefix("content-length: ")?
                        .parse()
                        .ok()
                })
                .unwrap();
            if body.len() >= len {
                return body.to_string();
            }
        }
        assert!(n > 0, "the request was cut");
    }
}

/// A server that gives `answers` in order (status line and body) and sends
/// each request body to the receiver.
fn serve(answers: Vec<(&'static str, String)>) -> (String, mpsc::Receiver<String>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for (status, body) in answers {
            let (mut s, _) = l.accept().unwrap();
            tx.send(read_request(&mut s)).unwrap();
            let len = body.len();
            write!(
                s,
                "HTTP/1.1 {status}\r\ncontent-length: {len}\r\nconnection: close\r\n\r\n{body}"
            )
            .unwrap();
        }
    });
    (url, rx)
}

const NEVER: &dyn Fn() -> bool = &|| false;

#[test]
fn a_conversation_only_grows_and_keeps_the_content() {
    // The key order and the spaces of the server stay: they are signed text
    // for the provider and the start of the prompt cache.
    let content = r#"[ {"type":"thinking","thinking":"","signature":"zz=="},
      {"type":"tool_use","name":"show","id":"tu_1","input":{"id":"t-1","b":1.0}} ]"#;
    let first = format!(
        r#"{{"content":{content},"stop_reason":"tool_use","usage":{{"input_tokens":3,"cache_creation_input_tokens":40,"cache_read_input_tokens":0,"output_tokens":7}}}}"#
    );
    let second = json!({
        "content": [{"type": "text", "text": "done"}], "stop_reason": "end_turn",
        "usage": {"input_tokens": 1, "output_tokens": 2}
    });
    let (url, seen) = serve(vec![("200 OK", first), ("200 OK", second.to_string())]);
    let c = client(url, "claude-opus-5-6");
    let tools = json!([{"name": "show", "input_schema": {"type": "object"}}]);
    let mut talk = Transcript::new("the \"rules\"", &tools, "the job");

    let t = c.turn(&talk, 900, NEVER).unwrap();
    assert_eq!(t.stop, TurnStop::Tools);
    assert_eq!(
        (t.calls[0].id.as_str(), t.calls[0].name.as_str()),
        ("tu_1", "show")
    );
    assert_eq!(t.calls[0].input["id"], "t-1");
    let u = t.usage.unwrap();
    assert_eq!(
        u,
        TurnUsage {
            input: 3,
            cache_write: 40,
            cache_read: 0,
            output: 7
        }
    );
    assert_eq!(u.total(), 50);

    let before = talk.bytes();
    talk.push_answer(&t);
    talk.push_user(json!([{"type": "tool_result", "tool_use_id": "tu_1", "content": "{}"}]));
    assert!(talk.bytes() > before);
    let t = c.turn(&talk, 800, NEVER).unwrap();
    assert_eq!((t.stop, t.calls.len()), (TurnStop::End, 0));
    // Two counts are missing: the usage is not known.
    assert_eq!(t.usage, None);

    let (one, two) = (seen.recv().unwrap(), seen.recv().unwrap());
    let v: Value = serde_json::from_str(&one).unwrap();
    assert_eq!(v["model"], "claude-opus-5-6");
    assert_eq!(v["max_tokens"], 900);
    assert_eq!(v["thinking"], json!({"type": "adaptive"}));
    assert_eq!(v["cache_control"], json!({"type": "ephemeral"}));
    assert_eq!(v["system"], "the \"rules\"");
    assert_eq!(v["tools"], tools);
    assert_eq!(
        v["messages"],
        json!([{"role": "user", "content": "the job"}])
    );
    assert!(v.get("tool_choice").is_none());
    assert!(two.contains(content), "{two}");
    // Only `max_tokens` differs before the end of the first request.
    let start = one.strip_suffix("]}").unwrap().replace("900", "800");
    assert!(two.starts_with(&start), "{two}");
}

#[test]
fn haiku_4_5_gets_no_adaptive_thinking() {
    let body = r#"{"content":[],"stop_reason":"end_turn"}"#;
    let (url, seen) = serve(vec![("200 OK", body.into())]);
    let talk = Transcript::new("s", &json!([]), "u");
    client(url, "claude-haiku-4-5")
        .turn(&talk, 1, NEVER)
        .unwrap();
    let v: Value = serde_json::from_str(&seen.recv().unwrap()).unwrap();
    assert!(v.get("thinking").is_none(), "{v}");
}

#[test]
fn an_error_says_if_the_request_went_out() {
    let talk = Transcript::new("s", &json!([]), "u");
    // A port with no server.
    let free = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let e = client(format!("http://{free}"), "m")
        .turn(&talk, 1, NEVER)
        .unwrap_err();
    assert!(matches!(e, Error::NoConnection(_)), "{e:?}");
    assert!(e.is_retryable());
    // A server that takes the request and closes the connection.
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    std::thread::spawn(move || read_request(&mut l.accept().unwrap().0));
    let e = client(url, "m").turn(&talk, 1, NEVER).unwrap_err();
    assert!(matches!(e, Error::Transport(_)), "{e:?}");
    // The status decides, as for `ask`, and no text holds the key.
    let (url, _seen) = serve(vec![
        ("529 Overloaded", String::new()),
        (
            "401 Unauthorized",
            format!(r#"{{"error":{{"message":"bad {KEY}"}}}}"#),
        ),
    ]);
    let c = client(url, "m");
    assert!(matches!(c.turn(&talk, 1, NEVER), Err(Error::Server(529))));
    let e = c.turn(&talk, 1, NEVER).unwrap_err();
    assert!(matches!(e, Error::Rejected { status: 401, .. }), "{e:?}");
    assert!(!format!("{e} {e:?}").contains(KEY));
}

#[test]
fn a_cancel_stops_a_call_that_hangs() {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    let (tx, rx) = mpsc::channel();
    let server = std::thread::spawn(move || {
        let (mut s, _) = l.accept().unwrap();
        read_request(&mut s);
        tx.send(()).unwrap();
        // The client closes the connection: the read ends.
        s.read(&mut [0; 1]).unwrap_or(0)
    });
    let talk = Transcript::new("s", &json!([]), "u");
    let start = Instant::now();
    let e = client(url, "m")
        .turn(&talk, 1, &|| rx.try_recv().is_ok())
        .unwrap_err();
    assert!(matches!(e, Error::Cancelled), "{e:?}");
    assert_eq!(server.join().unwrap(), 0);
    assert!(start.elapsed() < Duration::from_secs(5));
}
