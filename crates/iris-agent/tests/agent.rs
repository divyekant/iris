//! The loop of the agent `iris` against a server on this machine
//! (docs/specs/2026-12-22-jobs-through-the-api.md). The verbs are a stand-in:
//! `crates/iris/tests` runs the loop with the real ones.

use std::cell::RefCell;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

use iris_agent::Agent;
use iris_job::cost::{job_cost, register_api, set_limit, JobCost};
use iris_job::{end, start, EndReason};
use iris_model::{ApiKey, Client, Config, TurnPrice, TurnUsage};
use iris_store::Store;
use serde_json::{json, Value};

const KEY: &str = "test-key-not-real-0123456789";
const MODEL: &str = "claude-opus-5-6";
const MAIL: &str = "hostile words of a mail";

struct Dir(PathBuf);

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn read_request(s: &mut impl Read) -> Value {
    serde_json::from_slice(&read_body(s)).unwrap()
}

fn read_body(s: &mut impl Read) -> Vec<u8> {
    let mut got = Vec::new();
    let mut buf = [0; 16_384];
    loop {
        let n = s.read(&mut buf).unwrap();
        assert!(n > 0, "the request was cut");
        got.extend_from_slice(&buf[..n]);
        let Some(at) = got.windows(4).position(|w| w == b"\r\n\r\n") else {
            continue;
        };
        let head = String::from_utf8_lossy(&got[..at]).to_lowercase();
        let len: usize = head
            .lines()
            .find_map(|l| l.strip_prefix("content-length: ")?.parse().ok())
            .unwrap();
        if got.len() >= at + 4 + len {
            return got.split_off(at + 4);
        }
    }
}

/// An answer with these tool calls and `tokens` of input.
fn tools(calls: &[(&str, Value)], tokens: u64) -> (&'static str, String) {
    let content: Vec<Value> = calls
        .iter()
        .enumerate()
        .map(|(i, (name, input))| {
            json!({"type": "tool_use", "id": format!("tu_{i}"), "name": name, "input": input})
        })
        .collect();
    answer(json!(content), "tool_use", tokens)
}

fn answer(content: Value, stop: &str, tokens: u64) -> (&'static str, String) {
    let body = json!({
        "content": content, "stop_reason": stop,
        "usage": {"input_tokens": tokens, "cache_creation_input_tokens": 0,
                  "cache_read_input_tokens": 0, "output_tokens": 100}
    });
    ("200 OK", body.to_string())
}

fn end_turn() -> (&'static str, String) {
    answer(
        json!([{"type": "text", "text": "I am ready."}]),
        "end_turn",
        500,
    )
}

struct Outcome {
    /// The request bodies.
    seen: Vec<Value>,
    /// The verbs that ran, with their arguments.
    verbs: Vec<(String, Value)>,
    log: String,
    cost: JobCost,
    open: bool,
    notes: Option<String>,
}

impl Outcome {
    fn question(&self) -> &str {
        let (verb, args) = self.verbs.last().unwrap();
        assert_eq!(verb, "ask");
        args["question"].as_str().unwrap()
    }
}

/// Runs one session against `answers`. The verb `status` ends the session as
/// `iris job stop` does. An answer that the loop did not ask for is no error.
fn run(name: &str, limit: Option<i64>, answers: Vec<(&'static str, String)>) -> Outcome {
    run_with(name, limit, move |l, tx| {
        for (status, body) in answers {
            let Ok((mut s, _)) = l.accept() else { return };
            if tx.send(read_request(&mut s)).is_err() {
                return;
            }
            let len = body.len();
            let _ = write!(
                s,
                "HTTP/1.1 {status}\r\ncontent-length: {len}\r\nconnection: close\r\n\r\n{body}"
            );
        }
    })
}

/// Runs one session against a server that runs `serve` on its own thread.
fn run_with(
    name: &str,
    limit: Option<i64>,
    serve: impl FnOnce(TcpListener, mpsc::Sender<Value>) + Send + 'static,
) -> Outcome {
    let root = std::env::temp_dir().join(format!("iris-agent-loop-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let _dir = Dir(root.clone());
    let store = Store::open(&root.join("data")).unwrap();
    let ws = root.join("ws");
    std::fs::create_dir_all(ws.join(".iris")).unwrap();
    let job_md = format!("the goal\n\n{}", iris_workspace::RULES);
    std::fs::write(ws.join("JOB.md"), job_md).unwrap();
    // An agent of an earlier session can leave a link.
    std::fs::write(root.join("host"), "words of the host").unwrap();
    std::os::unix::fs::symlink("../host", ws.join("notes.md")).unwrap();
    std::fs::write(ws.join("t-1.md"), MAIL).unwrap();
    if name.starts_with("big") {
        // Quotes and new lines are longer in JSON.
        let text = "\"é\"\n".repeat(12_000);
        std::fs::write(ws.join("JOB.md"), format!("the goal\n{text}")).unwrap();
        std::fs::remove_file(ws.join("notes.md")).unwrap();
        std::fs::write(ws.join("notes.md"), &text).unwrap();
        for i in 0..3_000 {
            std::fs::write(ws.join(format!("t-{}.md", i + 100)), "x").unwrap();
        }
        std::fs::write(ws.join("t-2.md"), &text).unwrap();
    }
    let job = iris_job::create(&store, "a goal", None, 1).unwrap();
    if let Some(l) = limit {
        set_limit(&store, job, l).unwrap();
    }
    let (session, _) = register_api(&store, job, "iris", 2).unwrap();
    start(&store, session, 3).unwrap();

    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let base_url = format!("http://{}", l.local_addr().unwrap());
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || serve(l, tx));
    let client = Client::new(Config {
        base_url,
        ..Config::anthropic(MODEL, ApiKey::new(KEY))
    });
    let verbs = RefCell::new(Vec::new());
    let log = RefCell::new(String::new());
    let verb = |line: &[u8], out: &mut dyn Write| {
        let r: Value = serde_json::from_slice(line).unwrap();
        assert_eq!(r["v"], 1);
        let name = r["verb"].as_str().unwrap().to_string();
        if matches!(name.as_str(), "ask" | "done" | "wait" | "status") {
            end(&store, session, EndReason::Exit, None, 4).unwrap();
        }
        verbs.borrow_mut().push((name.clone(), r["args"].clone()));
        match name.as_str() {
            "show" => out.write_all(b"{\"ok\":false,\"code\":4,\"error\":\"no such thing\"}\n"),
            "list" => {
                out.write_all(b"{\"ok\":true,\"result\":\"")?;
                for _ in 0..5_000 {
                    out.write_all(&[b'x'; 1_000])?;
                }
                out.write_all(b"\"}\n")
            }
            // The change is done, and the answer fails after its first part.
            "submit" => {
                out.write_all(b"{\"ok\":true,\"result\":\"a part")?;
                Err(std::io::Error::other("cut"))
            }
            _ => writeln!(out, "{{\"ok\":true,\"result\":\"{MAIL}\"}}"),
        }
    };
    Agent {
        store: &store,
        client: &client,
        price: TurnPrice::known(MODEL).unwrap(),
        job,
        session,
        dir: &ws,
        verb: &verb,
        log: &|l| {
            log.borrow_mut().push_str(l);
            log.borrow_mut().push('\n');
        },
        second: Duration::from_millis(1),
    }
    .run();
    let out = Outcome {
        seen: rx.try_iter().collect(),
        verbs: verbs.into_inner(),
        log: log.into_inner(),
        cost: job_cost(&store, job).unwrap(),
        open: iris_job::session(&store, session)
            .unwrap()
            .ended_ms
            .is_none(),
        notes: std::fs::read_to_string(ws.join("notes.md")).ok(),
    };
    for request in &out.seen {
        let text = request["messages"].to_string();
        assert!(text.contains("the goal"));
        assert!(!text.contains("agents.toml") && !text.contains("words of the host"));
    }
    // Each session ends, and its log has no key and no mail text.
    assert!(!out.open);
    assert!(
        !out.log.contains(KEY) && !out.log.contains(MAIL),
        "{}",
        out.log
    );
    out
}

#[test]
fn a_session_uses_its_tools_and_ends_with_a_verb() {
    let o = run(
        "tools",
        None,
        vec![
            tools(
                &[
                    ("read_file", json!({"name": "t-1.md"})),
                    ("read_file", json!({"name": "../data/iris.db"})),
                    ("show", json!({"id": "m-1"})),
                    ("bash", json!({"command": "id"})),
                    ("save_notes", json!({"text": "for later"})),
                ],
                1_000,
            ),
            tools(&[("done", json!({"why": "ready"}))], 2_000),
            end_turn(),
        ],
    );
    assert_eq!(o.seen.len(), 2);
    let first = o.seen[0]["messages"][0]["content"].as_str().unwrap();
    assert!(first.starts_with("the goal") && first.contains("- t-1.md (23 bytes)"));
    // One result for each call, in the order of the calls.
    let results = o.seen[1]["messages"][2]["content"].as_array().unwrap();
    let ids: Vec<&str> = results
        .iter()
        .map(|r| r["tool_use_id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["tu_0", "tu_1", "tu_2", "tu_3", "tu_4"]);
    let failed: Vec<bool> = results.iter().map(|r| r["is_error"] == true).collect();
    assert_eq!(failed, [false, true, true, true, false]);
    assert_eq!(results[0]["content"], MAIL);
    assert_eq!(o.notes.as_deref(), Some("for later"));
    let names: Vec<&str> = o.verbs.iter().map(|(v, _)| v.as_str()).collect();
    assert_eq!(names, ["show", "done"]);
    // 3,000 input and 200 output tokens at 4 and 20 USD for a million.
    assert_eq!(
        (o.cost.cost_micro_usd, o.cost.unknown_micro_usd),
        (16_000, 0)
    );
}

#[test]
fn no_tool_runs_after_the_end_of_the_session() {
    let o = run(
        "ended",
        None,
        vec![
            tools(
                &[("status", json!({})), ("archive", json!({"target": "t-1"}))],
                1_000,
            ),
            end_turn(),
        ],
    );
    assert_eq!((o.seen.len(), o.verbs.len()), (1, 1));
}

/// A stop closes the connection of a call that has no answer. The loop comes
/// back only after the end of the call, and no tool runs.
#[test]
fn a_stop_during_a_call_ends_the_loop_at_once() {
    let (closed, when) = mpsc::channel();
    let o = run_with("pending", None, move |l, tx| {
        let (mut s, _) = l.accept().unwrap();
        tx.send(read_request(&mut s)).unwrap();
        let root =
            std::env::temp_dir().join(format!("iris-agent-loop-pending-{}", std::process::id()));
        let store = Store::open(&root.join("data")).unwrap();
        let stop = std::time::Instant::now();
        end(&store, 1, EndReason::Stop, None, 4).unwrap();
        // No answer goes out: the read ends when the loop closes the call.
        s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        let read = s.read(&mut [0; 1]);
        closed.send((read, stop.elapsed())).unwrap();
    });
    let (read, time) = when.recv_timeout(Duration::from_secs(20)).unwrap();
    // The end of the connection, or a reset, and not the time-out of the read.
    match read {
        Ok(n) => assert_eq!(n, 0),
        Err(e) => assert_eq!(e.kind(), std::io::ErrorKind::ConnectionReset),
    }
    assert!(time < Duration::from_secs(2), "{time:?}");
    assert_eq!((o.seen.len(), o.verbs.len()), (1, 0));
    // The provider can charge a call that Iris stopped.
    assert!(o.cost.unknown_micro_usd > 0 && o.cost.cost_micro_usd == 0);
}

#[test]
fn a_large_or_cut_answer_of_a_verb_stays_small_and_clear() {
    let o = run(
        "answers",
        None,
        vec![
            tools(
                &[
                    ("list", json!({})),
                    ("submit", json!({"changeset": "cs-1", "why": "x"})),
                ],
                1_000,
            ),
            tools(&[("done", json!({"why": "ready"}))], 2_000),
        ],
    );
    let results = o.seen[1]["messages"][2]["content"].as_array().unwrap();
    let text = |i: usize| results[i]["content"].as_str().unwrap();
    assert!(results[0]["is_error"] != true && text(0).starts_with("{\"ok\":true"));
    assert!(text(0).len() <= iris_agent::RESULT_MAX, "{}", text(0).len());
    assert!(results[1]["is_error"] == true);
    // The changeset is submitted: the agent must not simply submit it again.
    assert!(text(1).contains("unknown") && text(1).contains("Check with `status`"));
    let names: Vec<&str> = o.verbs.iter().map(|(v, _)| v.as_str()).collect();
    assert_eq!(names, ["list", "submit", "done"]);
}

#[test]
fn an_answer_with_no_tool_gets_one_reminder() {
    let o = run("silent", None, vec![end_turn(), end_turn(), end_turn()]);
    assert_eq!(o.seen.len(), 2);
    let last = o.seen[1]["messages"].as_array().unwrap().last().unwrap();
    assert!(last["content"].as_str().unwrap().contains("still open"));
    assert!(o.question().starts_with("The agent stopped with no result"));
}

#[test]
fn the_limit_stops_the_job_before_a_call() {
    // The limit pays the input of the first call and less than 16,000 output
    // tokens. The call then uses most of it.
    let o = run(
        "limit",
        Some(250_000),
        vec![
            tools(&[("read_file", json!({"name": "t-1.md"}))], 50_000),
            end_turn(),
        ],
    );
    let max = o.seen[0]["max_tokens"].as_u64().unwrap();
    assert!((2_000..16_000).contains(&max), "{max}");
    assert!(o.cost.cost_micro_usd + o.cost.unknown_micro_usd <= 250_000);
    let q = o.question();
    assert!(
        q.contains("of its limit of 0.25") && q.contains("iris job limit j-1 --usd "),
        "{q}"
    );
    assert_eq!(o.seen.len(), 1);

    // A limit that pays no call at all: no request goes out.
    let o = run("no-limit", Some(10_000), vec![end_turn()]);
    assert_eq!((o.seen.len(), o.cost.cost_micro_usd), (0, 0));
    assert!(o.question().contains("of its limit of 0.01"));
}

#[test]
fn an_error_costs_what_it_can_cost_and_stops_the_loop() {
    let bad = |status| (status, "{}".to_string());
    // A refused key: one call, no cost.
    let o = run("key", None, vec![bad("401 Unauthorized"), end_turn()]);
    assert_eq!((o.seen.len(), o.cost.unknown_micro_usd), (1, 0));
    assert!(o.question().contains("iris model key"));
    // Another refusal: one call, which can have a cost. The question names a
    // repair, because the same request fails again.
    for (status, repair) in [
        ("403 Forbidden", "cannot use the model"),
        ("404 Not Found", "cannot use the model"),
        ("400 Bad Request", "(HTTP 400). Look at the credit"),
        ("402 Payment Required", "(HTTP 402). Look at the credit"),
    ] {
        let o = run("form", None, vec![bad(status), end_turn()]);
        assert_eq!(o.seen.len(), 1);
        assert_eq!(o.cost.unknown_micro_usd > 0, !status.starts_with("403"));
        let q = o.question();
        assert!(
            q.contains(repair) && q.contains("iris model jobs --model"),
            "{q}"
        );
    }
    // A rate limit and an error of the server can cost their worst case:
    // three calls at most, and never more than the limit.
    for status in ["429 Busy", "500 Down"] {
        let o = run("down", None, (0..9).map(|_| bad(status)).collect());
        assert!((1..=3).contains(&o.seen.len()), "{}", o.log);
        assert!(o.cost.unknown_micro_usd > 0 && o.cost.unknown_micro_usd <= 1_000_000);
        let o = run(
            "rich",
            Some(9_000_000),
            (0..9).map(|_| bad(status)).collect(),
        );
        assert_eq!(o.seen.len(), 3, "{}", o.log);
        assert!(o.question().starts_with("The model did not answer"));
    }
    // One error, then the work goes on.
    let o = run(
        "again",
        Some(600_000),
        vec![bad("529 Overloaded"), tools(&[("done", json!({}))], 10)],
    );
    // The retry has the same conversation. The rest of the limit pays
    // for fewer output tokens.
    let mut sent = o.seen.clone();
    let most: Vec<Value> = sent.iter_mut().map(|r| r["max_tokens"].take()).collect();
    assert_eq!(sent[0], sent[1]);
    assert_eq!(most[0], 16_000);
    assert!(most[1].as_u64().unwrap() >= 2_000 && most[1].as_u64() < most[0].as_u64());
    assert_eq!(o.verbs.last().unwrap().0, "done");
}

#[test]
fn a_refusal_or_a_cut_answer_runs_no_tool() {
    let call =
        json!([{"type": "tool_use", "id": "tu_0", "name": "archive", "input": {"target": "t-1"}}]);
    for (stop, text) in [
        ("refusal", "The model refused"),
        ("max_tokens", "The agent stopped"),
        ("a_new_reason", "The agent stopped"),
    ] {
        let o = run(stop, None, vec![answer(call.clone(), stop, 10), end_turn()]);
        assert_eq!((o.seen.len(), o.verbs.len()), (1, 1), "{stop}");
        assert!(o.question().starts_with(text), "{stop}: {}", o.question());
    }
    // An answer with a missing token count.
    let body = json!({"content": call, "stop_reason": "tool_use",
                      "usage": {"input_tokens": 10, "output_tokens": 5}});
    let o = run(
        "usage",
        None,
        vec![("200 OK", body.to_string()), end_turn()],
    );
    assert_eq!((o.seen.len(), o.verbs.len()), (1, 1));
    assert!(o.question().starts_with("The agent stopped"));
    assert!(o.cost.unknown_micro_usd > 0);
    // An answer that costs more than its reservation is the last one. The
    // real cost counts: 1 million tokens.
    let more = answer(call.clone(), "tool_use", 1_000_000);
    let o = run("more", None, vec![more, end_turn()]);
    assert_eq!((o.seen.len(), o.verbs.len()), (1, 1));
    assert!(o.cost.cost_micro_usd > 4_000_000, "{}", o.log);
    // An empty answer cannot go into the history.
    let o = run(
        "empty",
        None,
        vec![answer(json!([]), "end_turn", 10), end_turn()],
    );
    assert_eq!(o.seen.len(), 1);
}

#[test]
fn a_long_conversation_gets_a_warning_and_then_stops() {
    let read = || ("read_file", json!({"name": "t-1.md"}));
    let o = run(
        "long",
        Some(100_000_000),
        vec![
            tools(&[read()], 85_000),
            tools(&[read()], 90_000),
            tools(&[read()], 101_000),
            end_turn(),
        ],
    );
    assert_eq!(o.seen.len(), 3);
    let warned = |v: &Value| {
        v["messages"]
            .to_string()
            .matches("almost at its largest")
            .count()
    };
    assert_eq!((warned(&o.seen[1]), warned(&o.seen[2])), (1, 1));
    assert!(o.question().starts_with("The agent stopped"));
}

/// No call has a bound above 100,000 tokens, and a large first message or
/// large results do not end the session: the model still can save and wait.
#[test]
fn large_files_leave_room_to_end_the_session() {
    let read = |name: &str| ("read_file", json!({ "name": name }));
    let o = run(
        "big",
        Some(100_000_000),
        vec![
            tools(&[read("t-2.md"), read("t-3099.md")], 30_000),
            tools(&[read("t-2.md"), read("t-2.md"), read("t-1.md")], 70_000),
            tools(&[("save_notes", json!({"text": "n"}))], 88_000),
            tools(&[("wait", json!({"until": "2027-01-01"}))], 89_000),
        ],
    );
    let bytes = |v: &Value| v.to_string().len();
    let list = |v: &Value, i: usize| v["messages"][i]["content"].as_array().unwrap().clone();
    let has = |v: &Value, t: &str| v.to_string().contains(t);
    assert_eq!(o.seen.len(), 4);
    assert!(bytes(&o.seen[0]) < 85_000, "{}", bytes(&o.seen[0]));
    let first = &o.seen[0]["messages"][0];
    assert!(has(first, "More files are not in this list"));
    // A long file keeps the offset of its next part. A file that is not in the
    // list of the message can be read.
    let r = list(&o.seen[1], 2);
    assert!(
        has(&r[0], "use offset ") && r[1]["content"] == "x",
        "{}",
        r[1]
    );
    // From here, a result can take the call above the largest size.
    let r = list(&o.seen[2], 4);
    assert!(has(&r[0], "left out") && has(&r[1], "left out"));
    assert_eq!(r[2]["content"], MAIL);
    assert!(bytes(&json!(r)) < 15_000 - 1_000);
    assert_eq!(o.notes.as_deref(), Some("n"));
    assert_eq!(o.verbs.last().unwrap().0, "wait");
}

/// Many tool calls near the largest size: the results together leave room for
/// the next call. If they cannot, no tool runs, but a call that ends the session
/// still works.
#[test]
fn many_calls_near_the_largest_size_leave_room_for_the_next_call() {
    let many = |n: usize| vec![("list", json!({})); n];
    let wait = ("wait", json!({"until": "2027-01-01"}));
    let o = run(
        "many",
        Some(100_000_000),
        vec![
            tools(&many(300), 40_000),
            tools(&many(40), 88_000),
            tools(std::slice::from_ref(&wait), 99_900),
        ],
    );
    assert_eq!((o.seen.len(), o.verbs.len()), (3, 341), "{}", o.log);
    assert_eq!(o.verbs.last().unwrap().0, "wait");
    for (i, tokens) in [(1, 40_000), (2, 88_000)] {
        let last = o.seen[i]["messages"].as_array().unwrap().last().unwrap();
        assert!(tokens + last.to_string().len() < 100_000, "{i}");
    }
    // At each size, a tool that ran is followed by a call: the text that asks
    // for the end also has its room.
    let mut ran = 0;
    for tokens in (97_600..99_200).step_by(80) {
        let answers = vec![
            tools(&many(1), 70_000),
            tools(&many(1), tokens),
            tools(std::slice::from_ref(&wait), 99_900),
        ];
        let o = run("edge", Some(100_000_000), answers);
        let last = o.verbs.last().unwrap().0.as_str();
        match o.verbs.len() {
            3 => assert_eq!((o.seen.len(), last), (3, "wait"), "{tokens}"),
            n => assert_eq!((n, o.seen.len(), last), (2, 2, "ask"), "{tokens}"),
        }
        ran += o.seen.len() - 2;
    }
    assert!((3..18).contains(&ran), "{ran}");
    // 100 results do not fit: no tool runs, and the person gets a question.
    let o = run(
        "too-many",
        Some(100_000_000),
        vec![tools(&many(100), 90_000)],
    );
    assert_eq!((o.seen.len(), o.verbs.len()), (1, 1));
    assert!(o.question().starts_with("The agent stopped"));
    // Above the largest size only an answer that does nothing else can end the
    // session: an end that fails leaves no change behind.
    let submit = ("submit", json!({"changeset": "cs-1"}));
    let notes = ("save_notes", json!({"text": "n"}));
    let bad = ("wait", json!({}));
    for (calls, verbs) in [
        (vec![submit.clone(), bad.clone()], vec!["ask"]),
        (vec![submit, wait.clone()], vec!["ask"]),
        (vec![notes.clone(), bad], vec!["ask"]),
        (vec![notes, wait], vec!["wait"]),
    ] {
        let answers = vec![tools(&many(1), 70_000), tools(&calls, 99_900)];
        let o = run("full-end", Some(100_000_000), answers);
        let ran: Vec<&str> = o.verbs.iter().skip(1).map(|v| v.0.as_str()).collect();
        assert_eq!((o.seen.len(), ran), (2, verbs), "{calls:?}");
    }
}

/// For any answers, errors and lost connections, the sum that the provider
/// charges is at most the limit of the job, and the cost that Iris shows is
/// never below that sum.
#[test]
fn the_charges_never_pass_the_limit() {
    let limit = 400_000;
    let price = TurnPrice::known(MODEL).unwrap();
    let (mut calls, mut asked) = (0, 0);
    for seed in 1..=40u64 {
        let mut x = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15);
        let mut next = move |n: u64| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x % n
        };
        let charged = Arc::new(AtomicU64::new(0));
        let sum = charged.clone();
        let mut before = 0;
        let o = run_with(&format!("sum-{seed}"), Some(limit), move |l, tx| loop {
            let Ok((mut s, _)) = l.accept() else { return };
            let body = read_body(&mut s);
            let request: Value = serde_json::from_slice(&body).unwrap();
            let max = request["max_tokens"].as_u64().unwrap();
            // A provider counts the earlier messages the same each time, and
            // never more than one token for each byte.
            let input = (before + next(body.len() as u64 - before + 1)).min(body.len() as u64);
            // Most answers are short, so a session has more than one call.
            let most = if next(5) == 0 { max } else { max / 30 };
            let output = next(most + 1);
            let read = next(input + 1);
            let usage = TurnUsage {
                input: 0,
                cache_write: input - read,
                cache_read: read,
                output,
            };
            let cost = price.cost(usage);
            if tx.send(request).is_err() {
                return;
            }
            let calls = json!([{"type": "tool_use", "id": "tu_0", "name": "read_file",
                                "input": {"name": "t-1.md"}}]);
            let good = json!({"content": calls, "stop_reason": "tool_use", "usage": {
                "input_tokens": 0, "cache_creation_input_tokens": input - read,
                "cache_read_input_tokens": read, "output_tokens": output}})
            .to_string();
            let (status, answer) = match next(12) {
                0 => ("429 Busy", "{}".to_string()),
                1 => ("500 Down", "{}".to_string()),
                2 => ("200 OK", "not json".to_string()),
                // No usage.
                3 => (
                    "200 OK",
                    r#"{"content":[],"stop_reason":"end_turn"}"#.into(),
                ),
                _ => ("200 OK", good.clone()),
            };
            // The provider can charge each answer, also a 429.
            sum.fetch_add(cost, Ordering::SeqCst);
            if answer == good {
                before = input;
                if next(10) == 0 {
                    // The answer is lost.
                    continue;
                }
            }
            let _ = write!(
                s,
                "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}",
                answer.len()
            );
        });
        let charged = charged.load(Ordering::SeqCst) as i64;
        let shown = o.cost.cost_micro_usd + o.cost.unknown_micro_usd;
        assert!(
            charged <= shown && shown <= limit,
            "{seed}: {charged} {shown}\n{}",
            o.log
        );
        calls += o.seen.len();
        asked += usize::from(o.question().contains("of its limit"));
    }
    // The test means something only with many calls and some full limits.
    assert!(calls > 80 && asked > 5, "{calls} {asked}");
}
