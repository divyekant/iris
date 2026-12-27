//! The agent `iris` in the engine: real verbs, a server on this machine in
//! place of Anthropic, and no isolation on the system
//! (docs/specs/2026-12-22-jobs-through-the-api.md).

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use iris::sessions::{state, HelperCommand, Sessions};
use iris::{cost, engine::now_ms};
use iris_job::cost::{job_cost, register_api, reserve, Reserve};
use iris_job::{add_scope, create, revoke_scope, session, By, EndReason, Ref, Session, State};
use iris_store::Store;
use serde_json::{json, Value};

const KEY: &str = "test-key-not-real-0123456789";

struct Fixture {
    root: PathBuf,
    store: Arc<Store>,
    job: i64,
    sessions: Arc<Sessions>,
    /// The body of each request.
    seen: mpsc::Receiver<Value>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn read_request(s: &mut TcpStream) -> Value {
    let (mut got, mut buf) = (Vec::new(), [0; 16_384]);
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
            return serde_json::from_slice(&got[at + 4..]).unwrap();
        }
    }
}

/// The calls of one answer, or no answer at all.
type Answer = Option<Vec<(&'static str, Value)>>;

/// The end of a fixture with no isolation: no process can start.
fn engine(store: &Arc<Store>) -> Arc<Sessions> {
    let helper: Arc<HelperCommand> = Arc::new(|_| panic!("an API session has no process"));
    Sessions::new(store.clone(), Err("no isolation here".into()), helper).unwrap()
}

fn set_model(store: &Store, local: bool, base_url: String) {
    cost::set_model(
        store,
        &cost::NewModel {
            local,
            base_url,
            model: "claude-haiku-5-5".into(),
            price: (!local).then_some((100_000, 500_000)),
            api_key: (!local).then(|| cost::Key::New(KEY.into())),
            max_tokens: 4096,
            timeout_s: 60,
        },
        Duration::ZERO,
    )
    .unwrap();
}

fn fixture(name: &str, answers: Vec<Answer>) -> Fixture {
    let root = std::env::temp_dir().join(format!("iris-as-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let store = Arc::new(Store::open(&root.join("data")).unwrap());
    store
        .write(|tx| {
            tx.execute_batch(
                "INSERT INTO account (id, provider, address) VALUES (1, 'gmail', 'me@example.com');
                 INSERT INTO thread (id, account_id, provider_id) VALUES (5, 1, 'a'), (6, 1, 'b');
                 INSERT INTO sender (address, name, kind)
                 VALUES ('dana@example.com', 'Dana', 'person');
                 INSERT INTO message
                   (id, account_id, thread_id, provider_id, internal_date, understood_at)
                 VALUES (50, 1, 5, 'ma', 1000, 1), (60, 1, 6, 'mb', 2000, 1);
                 INSERT INTO header (message_id, date, from_addr, from_name, to_addrs, subject)
                 VALUES (50, 1000, 'dana@example.com', 'Dana', 'me@example.com', 'Contract'),
                        (60, 2000, 'dana@example.com', 'Dana', 'me@example.com', 'Dinner');
                 INSERT INTO body (message_id, subject, sender, text)
                 VALUES (50, 'Contract', 'dana@example.com', 'Here is the contract.'),
                        (60, 'Dinner', 'dana@example.com', 'A secret dinner contract.');",
            )?;
            Ok(())
        })
        .unwrap();
    let job = create(&store, "Get the contract.", None, now_ms()).unwrap();
    add_scope(&store, job, Ref::Thread(5), By::Person, now_ms()).unwrap();
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    set_model(&store, false, format!("http://{}", l.local_addr().unwrap()));
    let (tx, seen) = mpsc::channel();
    std::thread::spawn(move || {
        let mut open = Vec::new();
        for a in answers {
            let Ok((mut s, _)) = l.accept() else { return };
            if tx.send(read_request(&mut s)).is_err() {
                return;
            }
            let Some(calls) = a else {
                open.push(s);
                continue;
            };
            let content: Vec<Value> = calls
                .iter()
                .enumerate()
                .map(|(i, (name, input))| {
                    json!({"type": "tool_use", "id": format!("tu_{i}"), "name": name, "input": input})
                })
                .collect();
            let body = json!({"content": content, "stop_reason": "tool_use", "usage": {
                "input_tokens": 100, "cache_creation_input_tokens": 0,
                "cache_read_input_tokens": 0, "output_tokens": 10}})
            .to_string();
            let _ = write!(
                s,
                "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
        }
        // The open connections stay until the test program ends.
        std::mem::forget(open);
    });
    Fixture {
        sessions: engine(&store),
        root,
        store,
        job,
        seen,
    }
}

/// Runs supervisor turns until the session is reaped, at most 20 s.
fn reaped(f: &Fixture, id: i64) -> Session {
    let end = Instant::now() + Duration::from_secs(20);
    loop {
        f.sessions.turn(now_ms());
        let row = session(&f.store, id).unwrap();
        if row.reaped_ms.is_some() {
            return row;
        }
        assert!(Instant::now() < end, "no reap: {row:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn log(f: &Fixture, id: i64) -> String {
    std::fs::read_to_string(f.store.dir().join(format!("sessions/se-{id}.log"))).unwrap()
}

/// The results of the last message of a request.
fn results(request: &Value) -> Vec<(bool, String)> {
    request["messages"].as_array().unwrap().last().unwrap()["content"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            let text = r["content"].as_str().unwrap().to_string();
            (r["is_error"] != true, text)
        })
        .collect()
}

#[test]
fn a_job_runs_through_the_api_with_the_real_verbs() {
    let f = fixture(
        "work",
        vec![
            Some(vec![
                ("status", json!({})),
                ("search", json!({"text": "contract"})),
                ("list", json!({})),
                ("archive", json!({"ids": ["m-50"], "why": "read"})),
                // Outside the scope of the job.
                ("show", json!({"id": "m-60"})),
                ("read_file", json!({"name": "job.json"})),
                ("save_notes", json!({"text": "waits for Dana"})),
            ]),
            Some(vec![(
                "submit",
                json!({"changeset": "cs-1", "why": "ready"}),
            )]),
            Some(vec![("ask", json!({"question": "Which version?"}))]),
            Some(vec![("done", json!({"why": "sent"}))]),
        ],
    );
    let id = f.sessions.run(f.job, "iris").unwrap();
    // One live session for each job.
    assert!(f.sessions.run(f.job, "iris").is_err());
    let row = reaped(&f, id);
    assert_eq!((row.agent.as_str(), row.helper_pid), ("iris", None));
    assert!(row.started_ms.is_some());
    let seen: Vec<Value> = f.seen.try_iter().collect();
    assert_eq!(seen.len(), 3, "{}", log(&f, id));
    let first = seen[0]["messages"][0]["content"].as_str().unwrap();
    assert!(
        first.contains("Get the contract.") && first.contains("- threads/"),
        "{first}"
    );
    let r = results(&seen[1]);
    let ok: Vec<bool> = r.iter().map(|r| r.0).collect();
    assert_eq!(ok, [true, true, true, true, false, true, true], "{r:?}");
    assert!(r[1].1.contains("m-50") && !r[1].1.contains("m-60"), "{r:?}");
    let sent = results(&seen[2]);
    assert!(sent[0].0, "{sent:?}");
    // The changeset names the agent, the session and the job.
    let author: (String, String) = f
        .store
        .read(|c| {
            Ok(c.query_row(
                "SELECT author_name, author_session FROM changeset",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap();
    assert_eq!(author, ("iris".into(), format!("se-{id}")));
    assert_eq!(
        iris_job::get(&f.store, f.job).unwrap().state,
        State::NeedsYou
    );
    // 300 input and 30 output tokens of Claude Opus 5.6.
    let c = job_cost(&f.store, f.job).unwrap();
    assert_eq!((c.cost_micro_usd, c.unknown_micro_usd), (1_800, 0));
    assert!(!log(&f, id).contains(KEY));

    // The answer of the person starts the next session, with the notes.
    iris_job::answer(&f.store, f.job, "The signed one.", None, now_ms()).unwrap();
    f.sessions.wake(now_ms());
    let next = iris::sessions::last_session(&f.store, f.job)
        .unwrap()
        .unwrap();
    assert!(next.id > id && next.agent == "iris");
    reaped(&f, next.id);
    let seen = f.seen.try_iter().next().unwrap();
    let first = seen["messages"][0]["content"].as_str().unwrap();
    assert!(first.contains("The signed one.") && first.contains("waits for Dana"));
    assert_eq!(iris_job::get(&f.store, f.job).unwrap().state, State::Done);
}

/// An agent of an earlier session can leave a link in a folder that a new
/// session keeps. No file outside of the workspace goes to the provider.
#[test]
fn a_link_in_a_kept_folder_shows_no_file_of_the_host() {
    let read = |n: &str| ("read_file", json!({ "name": n }));
    let f = fixture(
        "links",
        vec![
            Some(vec![("ask", json!({"question": "Which?"}))]),
            Some(vec![read("drafts/out/secret.md"), read("drafts/file.md")]),
            Some(vec![("done", json!({}))]),
        ],
    );
    let id = f.sessions.run(f.job, "iris").unwrap();
    reaped(&f, id);
    let outside = f.root.join("outside");
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("secret.md"), "words of the host").unwrap();
    let ws = iris_workspace::default_dir(f.store.dir(), f.job);
    std::os::unix::fs::symlink(&outside, ws.join("drafts/out")).unwrap();
    std::os::unix::fs::symlink(outside.join("secret.md"), ws.join("drafts/file.md")).unwrap();
    iris_job::answer(&f.store, f.job, "The first.", None, now_ms()).unwrap();
    f.sessions.wake(now_ms());
    let id = iris::sessions::last_session(&f.store, f.job)
        .unwrap()
        .unwrap()
        .id;
    reaped(&f, id);
    // The links are still there: the build keeps the folder.
    assert!(ws.join("drafts/out/secret.md").exists());
    let all: Vec<Value> = f.seen.try_iter().collect();
    assert_eq!(all.len(), 3);
    // The file list of the first message has no name from outside.
    let first = all[1]["messages"].to_string();
    assert!(first.contains("- threads/") && !first.contains("drafts/"));
    assert_eq!(
        results(&all[2]).iter().map(|r| r.0).collect::<Vec<_>>(),
        [false, false]
    );
    for request in &all {
        assert!(!request.to_string().contains("words of the host"));
    }
    let log = log(&f, id);
    assert_eq!(log.matches("tool read_file: error").count(), 2, "{log}");
}

#[test]
fn each_end_stops_a_call_that_has_no_answer() {
    type End = fn(&Fixture, i64);
    let ends: [(&str, EndReason, End); 3] = [
        ("stop", EndReason::Stop, |f, id| {
            assert_eq!(f.sessions.stop(f.job).unwrap(), (id, Ok(())));
        }),
        ("revoke", EndReason::Revoke, |f, _| {
            revoke_scope(&f.store, f.job, Ref::Thread(5), By::Person, now_ms()).unwrap();
        }),
        ("time", EndReason::TimeLimit, |f, _| {
            // The default limit is 30 minutes.
            f.sessions.turn(now_ms() + 29 * 60_000);
            f.sessions.turn(now_ms() + 31 * 60_000);
        }),
    ];
    for (name, reason, end) in ends {
        let f = fixture(name, vec![None]);
        let id = f.sessions.run(f.job, "iris").unwrap();
        f.seen.recv_timeout(Duration::from_secs(20)).unwrap();
        assert_eq!(state(&session(&f.store, id).unwrap()), "running");
        let t = Instant::now();
        end(&f, id);
        let row = reaped(&f, id);
        let most = if name == "stop" { 2 } else { 10 };
        assert!(t.elapsed() < Duration::from_secs(most), "{name}");
        assert_eq!(row.end, Some(reason), "{name}");
        // The provider can charge a call that Iris stopped.
        let c = job_cost(&f.store, f.job).unwrap();
        assert!(c.unknown_micro_usd > 0 && c.cost_micro_usd == 0, "{name}");
        assert_eq!(f.seen.try_iter().count(), 0, "{name}");
    }
}

#[test]
fn a_run_needs_a_key_of_anthropic_and_writes_nothing_without_it() {
    let f = fixture("key", vec![]);
    let refused = |want: &str| {
        let e = f.sessions.run(f.job, "iris").unwrap_err();
        assert!(e.contains(want), "{e}");
        assert!(iris::sessions::last_session(&f.store, f.job)
            .unwrap()
            .is_none());
    };
    // A model of another version of Iris, with no price here.
    let model = |m: &str| {
        let m = m.to_string();
        f.store
            .write(move |tx| Ok(tx.execute("UPDATE job_setting SET model = ?1", [m])?))
            .unwrap();
    };
    model("claude-old");
    refused("iris model jobs --model");
    model("claude-opus-5-6");
    set_model(&f.store, true, "http://127.0.0.1:9/v1".into());
    refused("iris model set anthropic");
    set_model(&f.store, false, "http://127.0.0.1:9".into());
    f.store
        .write(|tx| Ok(tx.execute("UPDATE model_setting SET api_key = NULL", [])?))
        .unwrap();
    refused("a job needs an Anthropic API key: run `iris model key`");
    f.store
        .write(|tx| Ok(tx.execute("DELETE FROM model_setting", [])?))
        .unwrap();
    refused("a job needs an Anthropic API key: run `iris model set anthropic <model>`");
    // The name of the agent belongs to Iris.
    std::fs::write(
        f.store.dir().join("agents.toml"),
        "[agent.iris]\ncommand = [\"/bin/true\"]\n",
    )
    .unwrap();
    let e = iris_session::config::read_agents(f.store.dir()).unwrap_err();
    assert_eq!(e.line, 1);
}

#[test]
fn an_engine_start_ends_the_session_of_the_last_engine() {
    let f = fixture("engine", vec![]);
    let (id, _) = register_api(&f.store, f.job, "iris", now_ms()).unwrap();
    iris_job::start(&f.store, id, now_ms()).unwrap();
    assert_eq!(reserve(&f.store, id, 5_000).unwrap(), Reserve::Done);
    let f = Fixture {
        sessions: engine(&f.store),
        store: f.store.clone(),
        root: f.root.clone(),
        job: f.job,
        seen: mpsc::channel().1,
    };
    assert_eq!(reaped(&f, id).end, Some(EndReason::Engine));
    assert_eq!(job_cost(&f.store, f.job).unwrap().unknown_micro_usd, 5_000);
}

/// A job whose last session was an agent `iris` of an old `agents.toml`: its
/// mail does not go to the API without the person.
#[test]
fn an_old_agent_with_the_name_iris_does_not_become_the_agent_of_iris() {
    let f = fixture("old-name", vec![]);
    let old = iris_job::register(&f.store, f.job, "iris", now_ms()).unwrap();
    iris_job::end(&f.store, old, EndReason::Exit, None, now_ms()).unwrap();
    iris_job::reap(&f.store, old, now_ms()).unwrap();
    let e = f.sessions.resume(f.job).unwrap_err();
    assert!(e.contains("another name"), "{e}");
    let last = iris::sessions::last_session(&f.store, f.job).unwrap();
    assert_eq!(last.unwrap().id, old);
}
/// A changeset document that is larger than one tool result comes back cut, and
/// the job goes on.
#[test]
fn a_large_changeset_comes_back_cut() {
    let body = "A long mail. ".repeat(700);
    let mut calls: Vec<_> = (0..6)
        .map(|_| {
            let draft = json!({"target": "t-5", "draft": {"body": body}});
            ("draft", draft)
        })
        .collect();
    calls.push(("changeset", json!({"changeset": "cs-1"})));
    let f = fixture("large", vec![Some(calls), Some(vec![("done", json!({}))])]);
    let id = f.sessions.run(f.job, "iris").unwrap();
    reaped(&f, id);
    let seen: Vec<Value> = f.seen.try_iter().collect();
    assert_eq!(seen.len(), 2, "{}", log(&f, id));
    let r = results(&seen[1]);
    let (ok, text) = r.last().unwrap();
    assert!(*ok && text.ends_with("Iris cut it here.]"), "{r:?}");
    assert!(text.len() <= iris_agent::RESULT_MAX);
}

/// The routes of the real engine start the agent: the router of `iris::app`
/// has the sessions of `iris::start_sessions`.
#[test]
fn the_run_route_of_the_engine_starts_the_agent() {
    let f = fixture("route", vec![Some(vec![("done", json!({}))])]);
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let l = rt
        .block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))
        .unwrap();
    let addr = l.local_addr().unwrap();
    let auth = Arc::new(iris_api::Auth::new(addr).unwrap());
    let bearer = auth.bearer().to_string();
    let app = iris::app(f.store.clone(), auth);
    std::thread::spawn(move || rt.block_on(async { axum::serve(l, app).await }));
    let run = || {
        let mut s = TcpStream::connect(addr).unwrap();
        let body = r#"{"agent":"iris"}"#;
        write!(
            s,
            "POST /api/jobs/j-{}/run HTTP/1.1\r\nhost: {addr}\r\nauthorization: {bearer}\r\n\
             content-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            f.job,
            body.len()
        )
        .unwrap();
        let mut answer = String::new();
        s.read_to_string(&mut answer).unwrap();
        answer
    };
    // With no sessions, the route starts nothing.
    assert!(!run().starts_with("HTTP/1.1 200"));
    iris::start_sessions(f.store.clone()).unwrap();
    let answer = run();
    assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
    let row = iris::sessions::last_session(&f.store, f.job)
        .unwrap()
        .unwrap();
    assert_eq!(row.agent, "iris");
    assert!(answer.contains(&format!("se-{}", row.id)), "{answer}");
    f.seen.recv_timeout(Duration::from_secs(20)).unwrap();
    // The supervisor of the engine reaps the session.
    let end = Instant::now() + Duration::from_secs(20);
    while session(&f.store, row.id).unwrap().reaped_ms.is_none() {
        assert!(Instant::now() < end, "no reap");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(iris_job::get(&f.store, f.job).unwrap().state, State::Done);
}
