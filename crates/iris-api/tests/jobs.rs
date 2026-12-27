//! Tests of the job endpoints (card R4-09): a page of jobs, and one job with
//! its changesets and the mail of its waits.

use std::path::PathBuf;
use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use iris_api::Auth;
use iris_changeset::{add_action, create, submit, Author, AuthorKind, Verb};
use iris_job::{ask, finish, wait, By, End, Wait};
use iris_store::{Header, NewMessage, Store};
use serde_json::{json, Map, Value};
use tower::ServiceExt;

const NOW: i64 = 1_794_787_200_000;
const DAY: i64 = 86_400_000;

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn temp(name: &str) -> TempDir {
    let dir = std::env::temp_dir().join(format!("iris-api-jobs-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    TempDir(dir)
}

/// Messages 1 and 2 in thread 1, message 3 in thread 2.
fn store(dir: &TempDir) -> Arc<Store> {
    let s = Store::open(&dir.0).unwrap();
    let a = s.add_account("gmail", "owner@example.com").unwrap();
    s.put_labels(a, &[("INBOX", "INBOX", "system")]).unwrap();
    let m = |id: &str, t: &str, subject: &str, at: i64| NewMessage {
        provider_id: id.into(),
        thread_provider_id: t.into(),
        labels: vec!["INBOX".into()],
        internal_date: Some(at),
        header: Header {
            date: Some(at),
            from_addr: Some("dana@example.com".into()),
            from_name: Some("Dana".into()),
            subject: Some(subject.into()),
            ..Default::default()
        },
        ..Default::default()
    };
    s.put_messages(
        a,
        &[
            m("g1", "gt1", "The contract", NOW - 2 * DAY),
            m("g2", "gt1", "Re: The contract", NOW - DAY),
            m("g3", "gt2", "News", NOW - DAY),
        ],
    )
    .unwrap();
    Arc::new(s)
}

fn agent(job: Option<&str>) -> Author {
    Author {
        kind: AuthorKind::Agent,
        name: Some("Claude Code".into()),
        session: Some("se-1".into()),
        job: job.map(Into::into),
    }
}

/// A changeset of `job` with one archive action on the thread of the news,
/// submitted when `at` is `Some`. The thread is in the scope of the job,
/// so the action is in its grant. Gives its ID.
fn changeset(s: &Store, job: Option<&str>, at: Option<i64>) -> i64 {
    // The grant holds only understood mail, so the news is understood.
    let thread: i64 = s
        .write(|c| {
            c.execute(
                "UPDATE message SET understood_at = 1 WHERE provider_id = 'g3'",
                [],
            )?;
            Ok(c.query_row(
                "SELECT thread_id FROM message WHERE provider_id = 'g3'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    if let Some(j) = job.and_then(iris_job::parse_job_id) {
        let scoped: bool = s
            .read(|c| {
                Ok(c.query_row(
                    "SELECT EXISTS (SELECT 1 FROM job_scope
                     WHERE job_id = ?1 AND thread_id = ?2 AND revoked_at IS NULL)",
                    [j, thread],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        if !scoped {
            iris_job::add_scope(s, j, iris_job::Ref::Thread(thread), By::Person, NOW).unwrap();
        }
    }
    let a = agent(job);
    let cs = create(s, &a, NOW).unwrap();
    let t = format!("t-{thread}");
    add_action(s, cs, &a, Verb::Archive, &[t.as_str()], &Map::new(), None).unwrap();
    if let Some(at) = at {
        submit(s, cs, &a, "Old news.", at).unwrap();
    }
    cs
}

async fn get(store: &Arc<Store>, uri: &str) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = Request::get(uri)
        .header("host", "127.0.0.1:4800")
        .header("authorization", auth.bearer())
        .body(Body::empty())
        .unwrap();
    let res = iris_api::router(store.clone(), auth)
        .oneshot(req)
        .await
        .unwrap();
    let code = res.status();
    let body = to_bytes(res.into_body(), 64 << 20).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn ids(page: &Value) -> Vec<&str> {
    page["jobs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|j| j["id"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn pages_the_jobs_of_a_state_newest_first() {
    let dir = temp("page");
    let s = store(&dir);
    let working = iris_job::create(&s, "Book the dentist.", None, NOW).unwrap();
    let asks = iris_job::create(&s, "Pay the invoice.", Some(NOW + DAY), NOW).unwrap();
    ask(&s, asks, "Which card?", None, NOW + 1).unwrap();
    let waits = iris_job::create(&s, "Get the contract.", None, NOW).unwrap();
    let until = Wait {
        thread: Some(1),
        until_ms: NOW + 2 * DAY,
    };
    wait(&s, waits, until, None, NOW + 1).unwrap();
    let done = iris_job::create(&s, "Cancel the gym.", None, NOW).unwrap();
    finish(&s, done, By::Person, End::Cancel, None, NOW + 1).unwrap();
    let j = iris_job::format_job_id;

    let (code, open) = get(&s, "/api/jobs").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(ids(&open), [j(waits), j(asks), j(working)]);
    assert_eq!(open["next"], Value::Null);
    // A summary is the document without the events.
    let first = &open["jobs"][1];
    assert_eq!(first["question"], "Which card?");
    assert_eq!(first["state"], "needs_you");
    assert!(first.get("events").is_none());
    assert_eq!(open["jobs"][0]["wait"]["thread"], "t-1");

    assert_eq!(ids(&get(&s, "/api/jobs?state=done").await.1), [j(done)]);
    assert_eq!(
        ids(&get(&s, "/api/jobs?state=needs_you").await.1),
        [j(asks)]
    );

    // Pages of one job: each job once, then no next.
    let (_, p1) = get(&s, "/api/jobs?state=open&limit=2").await;
    assert_eq!(ids(&p1), [j(waits), j(asks)]);
    assert_eq!(p1["next"], j(asks));
    let (_, p2) = get(&s, &format!("/api/jobs?limit=2&after={}", j(asks))).await;
    assert_eq!(ids(&p2), [j(working)]);
    assert_eq!(p2["next"], Value::Null);

    for bad in [
        "/api/jobs?state=stopped",
        "/api/jobs?state=",
        "/api/jobs?limit=0",
        "/api/jobs?limit=201",
        "/api/jobs?after=7",
        "/api/jobs?after=j-0",
        "/api/jobs?after=j-01",
        "/api/jobs?after=",
    ] {
        let (code, v) = get(&s, bad).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{bad}");
        assert!(v["error"].is_string(), "{bad}");
    }
}

/// Issue #1270: the jobs that ended come in the order of their end, and a page
/// never drops or repeats one, also when two jobs ended at the same time.
#[tokio::test]
async fn pages_the_ended_jobs_by_their_end() {
    let dir = temp("ended");
    let s = store(&dir);
    let mut jobs = Vec::new();
    for at in [50, 10, 30, 30, 30, 40, 20] {
        let job = iris_job::create(&s, "A goal.", None, NOW).unwrap();
        finish(&s, job, By::Person, End::Complete, None, NOW + at).unwrap();
        jobs.push((at, job));
    }
    iris_job::create(&s, "Goes on.", None, NOW + 99).unwrap();
    jobs.sort_by(|a, b| b.cmp(a));
    let want: Vec<String> = jobs
        .iter()
        .map(|(_, id)| iris_job::format_job_id(*id))
        .collect();
    for limit in 1..=8 {
        let (mut got, mut after) = (Vec::new(), String::new());
        loop {
            let uri = format!("/api/jobs?state=done&limit={limit}{after}");
            let (code, page) = get(&s, &uri).await;
            assert_eq!(code, StatusCode::OK, "{uri}");
            got.extend(ids(&page).iter().map(|id| id.to_string()));
            let Some(next) = page["next"].as_str() else {
                break;
            };
            after = format!("&after={next}");
        }
        assert_eq!(got, want, "limit {limit}");
    }
    for bad in [
        "",
        "j-1",
        "7",
        "-",
        "5-",
        "-5",
        "5--5",
        "%2B5-1",
        "5-1-1",
        "05-1",
        "5-0",
        "99999999999999999999-1",
    ] {
        let (code, v) = get(&s, &format!("/api/jobs?state=done&after={bad}")).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{bad}");
        assert!(v["error"].is_string(), "{bad}");
    }
    // The place in one order is no place in the other one.
    let (code, _) = get(&s, "/api/jobs?state=open&after=5-1").await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
}

/// Issue #1329: the job names the agent that submitted the newest version of a
/// changeset. It names nobody when the store does not know.
#[tokio::test]
async fn a_changeset_names_the_agent_of_its_newest_version() {
    let dir = temp("agent");
    let s = store(&dir);
    let job = iris_job::create(&s, "Tidy the news.", None, NOW).unwrap();
    let id = iris_job::format_job_id(job);
    let session = |name: &str, at: i64| {
        let se = iris_job::register(&s, job, name, at).unwrap();
        iris_job::end(&s, se, iris_job::EndReason::LaunchFailed, None, at + 1).unwrap();
        iris_job::reap(&s, se, at + 1).unwrap();
    };
    let named =
        || async { get(&s, &format!("/api/jobs/{id}")).await.1["changesets"][0]["agent"].clone() };
    let forget = || {
        s.write(|c| {
            Ok(c.execute_batch(
                "DROP TRIGGER changeset_revision_agent_delete;
                 DELETE FROM changeset_revision_agent;",
            )?)
        })
        .unwrap()
    };
    session("claude-code", NOW + 1);
    let cs = changeset(&s, Some(&id), Some(NOW + 10));
    assert_eq!(named().await, "Claude Code");

    // Another agent goes on with the job, and changes the request.
    session("codex", NOW + 11);
    assert_eq!(named().await, "Claude Code");
    let codex = Author {
        name: Some("codex".into()),
        session: Some("se-2".into()),
        ..agent(Some(&id))
    };
    iris_changeset::revise(&s, cs, &codex).unwrap();
    // The store does not say who writes a draft.
    assert_eq!(named().await, Value::Null);
    let sql = "SELECT thread_id FROM message WHERE provider_id = 'g3'";
    let news: i64 = s.read(|c| Ok(c.query_row(sql, [], |r| r.get(0))?)).unwrap();
    let news = format!("t-{news}");
    let news = [news.as_str()];
    add_action(&s, cs, &codex, Verb::Archive, &news, &Map::new(), None).unwrap();
    submit(&s, cs, &codex, "Old news.", NOW + 12).unwrap();
    assert_eq!(named().await, "codex");

    // No write changes the agent of a version.
    for sql in [
        "UPDATE changeset_revision_agent SET agent = 'other'",
        "UPDATE OR REPLACE changeset_revision_agent SET revision = 2",
        "DELETE FROM changeset_revision_agent",
        "INSERT OR REPLACE INTO changeset_revision_agent VALUES (1, 2, 'other')",
        "INSERT INTO changeset_revision_agent VALUES (1, 2, 'other')
         ON CONFLICT DO UPDATE SET agent = excluded.agent",
    ] {
        let e = s.write(|c| Ok(c.execute_batch(sql)?)).unwrap_err();
        assert!(e.to_string().contains("does not change"), "{sql}: {e}");
    }
    assert_eq!(named().await, "codex");

    // A version from before migration 82 has no agent in the store.
    forget();
    assert_eq!(named().await, Value::Null);

    // With one agent on the job, it is that one.
    let job = iris_job::create(&s, "Tidy it again.", None, NOW).unwrap();
    let id = iris_job::format_job_id(job);
    let se = iris_job::register(&s, job, "codex", NOW + 20).unwrap();
    iris_job::end(&s, se, iris_job::EndReason::LaunchFailed, None, NOW + 21).unwrap();
    changeset(&s, Some(&id), Some(NOW + 22));
    s.write(|c| Ok(c.execute("DELETE FROM changeset_revision_agent", [])?))
        .unwrap();
    let (_, v) = get(&s, &format!("/api/jobs/{id}")).await;
    assert_eq!(v["changesets"][0]["agent"], "codex");
}

#[tokio::test]
async fn one_job_with_its_changesets_and_the_mail_of_its_waits() {
    let dir = temp("one");
    let s = store(&dir);
    // The newest mail of the thread is dangerous.
    s.write(|tx| {
        tx.execute_batch(
            "UPDATE message SET understood_at = 1;
             UPDATE message SET hostile = '[\"dmarc\"]' WHERE id = 2;",
        )?;
        Ok(())
    })
    .unwrap();
    let job = iris_job::create(&s, "Get the contract.", None, NOW).unwrap();
    iris_job::add_scope(&s, job, iris_job::Ref::Thread(1), By::Person, NOW).unwrap();
    let id = iris_job::format_job_id(job);
    let other = iris_job::create(&s, "Another goal.", None, NOW).unwrap();
    let until = |d| Wait {
        thread: Some(1),
        until_ms: NOW + d * DAY,
    };
    wait(&s, job, until(2), None, NOW + 1).unwrap();
    iris_job::wake(&s, job, By::Engine, Some("reply"), NOW + 2).unwrap();
    // A wait on a thread that has no message, and a wait with no thread.
    wait(
        &s,
        job,
        Wait {
            thread: Some(99),
            until_ms: NOW + DAY,
        },
        None,
        NOW + 3,
    )
    .unwrap();
    iris_job::wake(&s, job, By::Person, None, NOW + 4).unwrap();
    wait(
        &s,
        job,
        Wait {
            thread: None,
            until_ms: NOW + DAY,
        },
        None,
        NOW + 5,
    )
    .unwrap();

    let later = changeset(&s, Some(&id), Some(NOW + 20));
    let sooner = changeset(&s, Some(&id), Some(NOW + 10));
    changeset(&s, Some(&id), None); // A draft is not in the timeline.
    changeset(&s, Some(&iris_job::format_job_id(other)), Some(NOW + 10));
    changeset(&s, None, Some(NOW + 10));

    let (code, v) = get(&s, &format!("/api/jobs/{id}")).await;
    assert_eq!(code, StatusCode::OK);
    let mut doc = Vec::new();
    iris_job::write_document(&s, job, &mut doc).unwrap();
    assert_eq!(v["job"], serde_json::from_slice::<Value>(&doc).unwrap());

    let cs: Vec<&str> = v["changesets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap())
        .collect();
    let f = iris_changeset::format_changeset_id;
    assert_eq!(cs, [f(sooner), f(later)], "the first submit first");
    let c = &v["changesets"][0];
    assert_eq!(c["agent"], "Claude Code");
    assert_eq!(c["why"], "Old news.");
    // The policy of the first start proposes the action: it waits for you.
    assert_eq!(c["state"], "open");
    assert_eq!(c["at"], iris_job::rfc3339(NOW + 10));
    assert_eq!(c["actions"], json!({ "proposed": 1 }));

    let threads = v["threads"].as_object().unwrap();
    assert_eq!(threads.len(), 2, "{threads:?}");
    // The newest message that the agent can read, with the name of the thread:
    // the page never says the words of dangerous mail, and opens none.
    assert_eq!(threads["t-1"]["id"], "m-1");
    assert_eq!(threads["t-1"]["subject"], "The contract");
    assert_eq!(threads["t-1"]["gone"], false);
    assert_eq!(threads["t-99"], json!({ "id": "t-99", "gone": true }));

    let sql = "UPDATE message SET hostile = '[\"dmarc\"]' WHERE id = 1";
    s.write(|tx| Ok(tx.execute(sql, [])?)).unwrap();
    let (_, v) = get(&s, &format!("/api/jobs/{id}")).await;
    // The agent can read none of them, so the entry names no message.
    assert_eq!(
        v["threads"]["t-1"],
        json!({ "id": "t-1", "gone": false, "subject": null })
    );
    let sql = "UPDATE message SET hostile = NULL WHERE id = 1";
    s.write(|tx| Ok(tx.execute(sql, [])?)).unwrap();

    // Sync moved the first message to another thread. The job keeps it.
    let sql = "UPDATE message SET thread_id = (SELECT thread_id FROM message WHERE id = 3)
               WHERE id = 1";
    s.write(|tx| Ok(tx.execute(sql, [])?)).unwrap();
    let (_, v) = get(&s, &format!("/api/jobs/{id}")).await;
    assert_eq!(v["threads"]["t-1"]["subject"], "The contract");

    // The other job has its own changeset and no wait.
    let (_, v) = get(&s, &format!("/api/jobs/j-{other}")).await;
    assert_eq!(v["changesets"].as_array().unwrap().len(), 1);
    assert_eq!(v["threads"], json!({}));

    for missing in ["j-99", "j-0", "j-01", "7", "cs-1", "j-1x", "j-%2B1"] {
        assert_eq!(
            get(&s, &format!("/api/jobs/{missing}")).await.0,
            StatusCode::NOT_FOUND,
            "{missing}"
        );
    }
}

/// Issue #303: a job with an event that does not parse gives a 500 with
/// the JSON error, not a partial document.
#[tokio::test]
async fn a_bad_event_gives_an_error_and_no_partial_job() {
    let dir = temp("bad");
    let s = store(&dir);
    let job = iris_job::create(&s, "Get the contract.", None, NOW).unwrap();
    ask(&s, job, "Which copy?", None, NOW + 1).unwrap();
    s.write(|tx| {
        Ok(tx.execute(
            "INSERT INTO job_event (job_id, at, state, by, answer)
               VALUES (?1, ?2, 'working', 'person', CAST(x'80' AS TEXT))",
            [job, NOW + 2],
        )?)
    })
    .unwrap();
    // No byte: also a writer that sends each byte at once gets nothing.
    let mut out = Vec::new();
    assert!(iris_api::write_job(&s, job, &mut out).is_err());
    assert!(out.is_empty(), "{}", String::from_utf8_lossy(&out));
    let (code, v) = get(&s, &format!("/api/jobs/j-{job}")).await;
    assert_eq!(code, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(v["error"].is_string(), "{v}");
}

/// A writer that runs `f` once, at its first byte.
struct OnFirst<F: FnMut()> {
    f: Option<F>,
    out: Vec<u8>,
}

impl<F: FnMut()> std::io::Write for OnFirst<F> {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if let Some(mut f) = self.f.take() {
            f();
        }
        self.out.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The whole answer of one job comes from one read: a write during the
/// answer (a sync marks the newest mail of the wait thread gone) does not
/// show in a later part, so no part disagrees with another.
#[tokio::test]
async fn one_job_is_one_read_of_the_store() {
    let dir = temp("snapshot");
    let s = store(&dir);
    s.write(|tx| Ok(tx.execute("UPDATE message SET understood_at = 1", [])?))
        .unwrap();
    let job = iris_job::create(&s, "Get the contract.", None, NOW).unwrap();
    let until = Wait {
        thread: Some(1),
        until_ms: NOW + DAY,
    };
    iris_job::add_scope(&s, job, iris_job::Ref::Thread(1), By::Person, NOW).unwrap();
    wait(&s, job, until, None, NOW + 1).unwrap();
    let id = iris_job::format_job_id(job);
    let s2 = s.clone();
    let mut w = OnFirst {
        f: Some(|| {
            s2.write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = 2", [])?))
                .unwrap();
            changeset(&s2, Some(&id), Some(NOW + 10));
        }),
        out: Vec::new(),
    };
    iris_api::write_job(&s, job, &mut w).unwrap();
    let v: Value = serde_json::from_slice(&w.out).unwrap();
    assert_eq!(
        v["changesets"],
        json!([]),
        "the changeset came after the read"
    );
    assert_eq!(v["threads"]["t-1"]["id"], "m-2");
    assert_eq!(v["threads"]["t-1"]["gone"], false);
    // A new read sees the write: the newest message that is not gone.
    let (_, v) = get(&s, &format!("/api/jobs/{}", iris_job::format_job_id(job))).await;
    assert_eq!(v["threads"]["t-1"]["id"], "m-1");
    assert_eq!(v["changesets"].as_array().unwrap().len(), 1);
}

async fn post(store: &Arc<Store>, uri: &str, body: Value) -> (StatusCode, Value) {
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
    let body = to_bytes(res.into_body(), 64 << 20).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

/// Card R5-05: the person answers the question of a job once.
#[tokio::test]
async fn the_person_answers_the_question_of_a_job_once() {
    let dir = temp("answer");
    let s = store(&dir);
    let job = iris_job::create(&s, "Pay the invoice.", None, NOW).unwrap();
    let uri = format!("/api/jobs/{}/answer", iris_job::format_job_id(job));
    // The body of an answer to the question that the job asks now.
    let to_now = |answer: &str| {
        let j = iris_job::job_json(&iris_job::get(&s, job).unwrap());
        json!({ "answer": answer, "question": j["question"].as_str().unwrap_or(""), "updated": j["updated"] })
    };
    // No question yet.
    let (code, _) = post(&s, &uri, to_now("The blue card.")).await;
    assert_eq!(code, StatusCode::CONFLICT);
    ask(&s, job, "Which card?", None, NOW + 1).unwrap();
    let with = |answer: Value| {
        let mut b = to_now("");
        b["answer"] = answer;
        b
    };
    for bad in [
        json!({}),
        json!({ "answer": "Yes." }),
        with(json!(" \n ")),
        with(json!("x".repeat(10_001))),
        with(json!("a\u{0}b")),
        // Over the limit before any trim (the review of PR #575).
        with(json!(format!("  {}  ", "x".repeat(9_999)))),
    ] {
        let (code, v) = post(&s, &uri, bad.clone()).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{bad}");
        assert!(v["error"].is_string(), "{bad}");
    }
    assert_eq!(
        post(&s, "/api/jobs/j-999/answer", to_now("Yes.")).await.0,
        StatusCode::NOT_FOUND
    );
    // The answer is stored as the person gave it: the indent of the first
    // line stays.
    let given = "    card: blue\n    limit: 2400\n";
    let (code, doc) = post(&s, &uri, to_now(given)).await;
    assert_eq!(code, StatusCode::OK, "{doc}");
    assert_eq!(doc["job"]["state"], "working");
    let last = doc["job"]["events"].as_array().unwrap().last().unwrap();
    assert_eq!(last["answer"], given);
    assert_eq!(last["by"], "person");
    // A second answer finds no question.
    let (code, _) = post(&s, &uri, to_now("The red card.")).await;
    assert_eq!(code, StatusCode::CONFLICT);
}

/// The person ends a job once (#356).
#[tokio::test]
async fn the_person_ends_a_job_once() {
    let dir = temp("finish");
    let s = store(&dir);
    let job = iris_job::create(&s, "Pay the invoice.", None, NOW).unwrap();
    let uri = format!("/api/jobs/{}/finish", iris_job::format_job_id(job));
    for bad in [json!({}), json!({ "end": "stop" }), json!({ "end": 1 })] {
        let (code, _) = post(&s, &uri, bad.clone()).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{bad}");
    }
    assert_eq!(
        post(&s, "/api/jobs/j-999/finish", json!({ "end": "cancel" }))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    let (code, doc) = post(&s, &uri, json!({ "end": "cancel" })).await;
    assert_eq!(code, StatusCode::OK, "{doc}");
    assert_eq!(doc["job"]["state"], "done");
    let last = doc["job"]["events"].as_array().unwrap().last().unwrap();
    assert_eq!(last["by"], "person");
    let (code, _) = post(&s, &uri, json!({ "end": "complete" })).await;
    assert_eq!(code, StatusCode::CONFLICT);
}

#[tokio::test]
async fn an_answer_to_an_older_question_is_refused() {
    let dir = temp("answer-race");
    let s = store(&dir);
    let job = iris_job::create(&s, "Pay the invoice.", None, NOW).unwrap();
    let uri = format!("/api/jobs/{}/answer", iris_job::format_job_id(job));
    let seen = || {
        let j = iris_job::job_json(&iris_job::get(&s, job).unwrap());
        (j["question"].clone(), j["updated"].clone())
    };
    // Tab A shows question 1. Tab B answers it, and the agent asks again,
    // with the same text and with another text.
    ask(&s, job, "Which card?", None, NOW + 1).unwrap();
    let (q1, u1) = seen();
    let (code, _) = post(
        &s,
        &uri,
        json!({ "answer": "Blue.", "question": q1, "updated": u1 }),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    for question in ["Which card?", "Which date?"] {
        // The agent asks again in the same millisecond as the answer.
        let at = iris_job::get(&s, job).unwrap().updated_ms;
        ask(&s, job, question, None, at).unwrap();
        // The old answer of tab A does not reach the new question.
        let (code, v) = post(
            &s,
            &uri,
            json!({ "answer": "Red.", "question": q1, "updated": u1 }),
        )
        .await;
        assert_eq!(code, StatusCode::CONFLICT, "{v}");
        assert_eq!(
            iris_job::get(&s, job).unwrap().state,
            iris_job::State::NeedsYou
        );
        // The same question at another time, and another question at the
        // same time, are older questions too.
        let (q, u) = seen();
        for (q, u) in [(q.clone(), u1.clone()), (json!("Which pen?"), u.clone())] {
            let (code, _) = post(
                &s,
                &uri,
                json!({ "answer": "Red.", "question": q, "updated": u }),
            )
            .await;
            assert_eq!(code, StatusCode::CONFLICT);
        }
        let (code, _) = post(
            &s,
            &uri,
            json!({ "answer": "Red.", "question": q, "updated": u }),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
    }
}

/// Issue #742: the job page says if an agent works on the job. `session`
/// is the newest session of the job, or null.
#[tokio::test]
async fn one_job_names_its_newest_session() {
    let dir = temp("session");
    let s = store(&dir);
    let job = iris_job::create(&s, "Get the contract.", None, NOW).unwrap();
    let uri = format!("/api/jobs/{}", iris_job::format_job_id(job));

    let (code, v) = get(&s, &uri).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(v["session"], Value::Null, "no session yet");

    let first = iris_job::register(&s, job, "claude-code", NOW + 1).unwrap();
    let (_, v) = get(&s, &uri).await;
    assert_eq!(v["session"]["id"], iris_job::format_session_id(first));
    assert_eq!(v["session"]["agent"], "claude-code");
    assert_eq!(v["session"]["state"], "starting");
    assert_eq!(v["session"]["end"], Value::Null);

    iris_job::start(&s, first, NOW + 2).unwrap();
    let (_, v) = get(&s, &uri).await;
    assert_eq!(v["session"]["state"], "running");

    iris_job::end(&s, first, iris_job::EndReason::Exit, Some(1), NOW + 3).unwrap();
    let (_, v) = get(&s, &uri).await;
    assert_eq!(v["session"]["state"], "ending", "not reaped yet");
    iris_job::reap(&s, first, NOW + 3).unwrap();
    let (_, v) = get(&s, &uri).await;
    assert_eq!(v["session"]["state"], "ended");
    assert_eq!(v["session"]["end"], "exit");
    assert_eq!(v["session"]["exit"], 1);
    assert!(v["session"]["ended"].is_string());

    // The newest session wins.
    let second = iris_job::register(&s, job, "codex", NOW + 4).unwrap();
    iris_job::end(&s, second, iris_job::EndReason::LaunchFailed, None, NOW + 5).unwrap();
    let (_, v) = get(&s, &uri).await;
    assert_eq!(v["session"]["id"], iris_job::format_session_id(second));
    assert_eq!(v["session"]["end"], "launch_failed");
    assert_eq!(v["session"]["exit"], Value::Null);
}

/// Card R6-27: a step of a job can be of an agent before the newest one. The
/// session that the step ended names its agent, so the clock decides nothing:
/// here each step has one millisecond, and then the clock goes back.
#[tokio::test]
async fn one_job_names_the_agent_of_each_step_on_any_clock() {
    let dir = temp("agents");
    let s = store(&dir);
    let job = iris_job::create(&s, "Get the contract.", None, NOW).unwrap();
    let other = iris_job::create(&s, "Book the room.", None, NOW).unwrap();
    let uri = format!("/api/jobs/{}", iris_job::format_job_id(job));
    assert_eq!(get(&s, &uri).await.1["agents"], json!([]));

    let open = |job, agent, at| {
        let id = iris_job::register(&s, job, agent, at).unwrap();
        iris_job::start(&s, id, at).unwrap();
        id
    };
    let ask = |job, agent, at| {
        let id = open(job, agent, at);
        iris_job::session_ask(&s, id, job, "Which one?", &[], at).unwrap();
        iris_job::reap(&s, id, at).unwrap();
        iris_job::answer(&s, job, "This one", None, at).unwrap();
    };
    let order = ["codex", "iris", "codex", "claude-code"];
    for (i, agent) in order.into_iter().enumerate() {
        ask(job, agent, NOW - 1000 * i64::from(i > 1));
        ask(other, "other", NOW);
        // A session that ended with no step of its agent names nothing.
        let id = open(job, "nobody", NOW);
        iris_job::end(&s, id, iris_job::EndReason::Exit, Some(0), NOW).unwrap();
        iris_job::reap(&s, id, NOW).unwrap();
    }
    // The engine asks at the due date, on a clock that went back to the time of
    // the last step of an agent. That move is of no agent.
    open(job, "nobody", NOW);
    iris_job::edit(&s, job, "Get the contract.", Some(NOW - 5000), NOW).unwrap();
    let last = iris_job::events(&s, job).unwrap();
    let last = last.iter().rfind(|e| e.question.is_some()).unwrap().at_ms;
    assert_eq!(iris_job::move_due(&s, last).unwrap().moved.len(), 1);

    let v = get(&s, &uri).await.1;
    let steps: Vec<&Value> = v["job"]["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["by"] == "agent")
        .map(|e| &e["at"])
        .collect();
    let agents = v["agents"].as_array().unwrap();
    assert_eq!(v["job"]["state"], "needs_you");
    assert_eq!(agents.iter().map(|a| &a["at"]).collect::<Vec<_>>(), steps);
    assert_eq!(
        agents.iter().map(|a| &a["agent"]).collect::<Vec<_>>(),
        order
    );
}

/// Before schema 79, two moves of one job could have one time. Then the time
/// names an agent only if one agent took each of these steps.
#[tokio::test]
async fn an_old_step_with_the_time_of_another_agent_names_nobody() {
    let dir = temp("agents-old");
    let s = store(&dir);
    let job = iris_job::create(&s, "Get the contract.", None, NOW).unwrap();
    let order = ["codex", "iris", "codex", "codex", "claude-code"];
    for (i, agent) in order.into_iter().enumerate() {
        let at = NOW + 1000 * (i as i64 + 1);
        let id = iris_job::register(&s, job, agent, at).unwrap();
        iris_job::start(&s, id, at).unwrap();
        iris_job::session_ask(&s, id, job, "Which one?", &[], at).unwrap();
        iris_job::reap(&s, id, at).unwrap();
        iris_job::answer(&s, job, "This one", None, at).unwrap();
    }
    // The rows as an old Iris wrote them: the steps 1 and 2 have one time, and
    // the steps 3 and 4 have one time.
    s.write(|tx| {
        tx.execute_batch(
            "DROP TRIGGER job_event_update;
             DROP TRIGGER job_session_update;",
        )?;
        let ends: Vec<i64> = tx
            .prepare("SELECT ended_at FROM job_session ORDER BY id")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for (from, to) in [(ends[1], ends[0]), (ends[3], ends[2])] {
            tx.execute("UPDATE job_event SET at = ?2 WHERE at = ?1", [from, to])?;
            tx.execute(
                "UPDATE job_session SET ended_at = ?2 WHERE ended_at = ?1",
                [from, to],
            )?;
        }
        Ok(())
    })
    .unwrap();

    let v = get(&s, &format!("/api/jobs/{}", iris_job::format_job_id(job)))
        .await
        .1;
    let steps: Vec<&Value> = v["job"]["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["by"] == "agent")
        .map(|e| &e["at"])
        .collect();
    assert_eq!((steps.len(), steps[0], steps[2]), (5, steps[1], steps[3]));
    assert_eq!(
        v["agents"],
        json!([{ "at": steps[2], "agent": "codex" }, { "at": steps[4], "agent": "claude-code" }])
    );
}

/// Issue 791: the list gives the newest session of each working job of the
/// page, by job ID, so that it can say when no agent works on a job. A
/// working job with no session has null. A job in another state has no
/// entry, and each job document stays as the schema gives it.
#[tokio::test]
async fn the_list_names_the_newest_session_of_each_working_job() {
    let dir = temp("list-sessions");
    let s = store(&dir);
    let failed = iris_job::create(&s, "Get the contract.", None, NOW).unwrap();
    let none = iris_job::create(&s, "Book the room.", None, NOW).unwrap();
    let asks = iris_job::create(&s, "Pay the bill.", None, NOW).unwrap();
    let session = iris_job::register(&s, failed, "codex", NOW + 1).unwrap();
    iris_job::end(
        &s,
        session,
        iris_job::EndReason::LaunchFailed,
        None,
        NOW + 2,
    )
    .unwrap();
    iris_job::ask(&s, asks, "Which card?", None, NOW + 3).unwrap();

    let (code, v) = get(&s, "/api/jobs").await;
    assert_eq!(code, StatusCode::OK);
    let id = iris_job::format_job_id;
    let sessions = v["sessions"].as_object().unwrap();
    assert_eq!(sessions.len(), 2, "only the working jobs: {sessions:?}");
    assert_eq!(
        sessions[&id(failed)]["id"],
        iris_job::format_session_id(session)
    );
    assert_eq!(sessions[&id(failed)]["end"], "launch_failed");
    assert_eq!(sessions[&id(none)], Value::Null);
    assert!(!sessions.contains_key(&id(asks)));
    for j in v["jobs"].as_array().unwrap() {
        assert!(
            j.get("session").is_none(),
            "the job document keeps its schema"
        );
    }
}

/// The page and its sessions come from one snapshot. A writer moves a job
/// between `working` with an open session and `needs_you` with an ended
/// session, in one transaction each time. No read may show the job working
/// with an ended session.
#[test]
fn the_list_and_its_sessions_always_agree_while_the_job_moves() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let dir = temp("list-snapshot");
    let s = store(&dir);
    let job = iris_job::create(&s, "Get the contract.", None, NOW).unwrap();
    let first = iris_job::register(&s, job, "codex", NOW + 1).unwrap();
    let key = iris_job::format_job_id(job);
    let stop = Arc::new(AtomicBool::new(false));
    let writer = {
        let (s, stop) = (s.clone(), stop.clone());
        std::thread::spawn(move || {
            let mut session = first;
            let mut at = NOW + 10;
            while !stop.load(Ordering::Relaxed) {
                at += 10;
                s.write(|tx| {
                    let move_ = || -> iris_job::Result<i64> {
                        if iris_job::get_in(tx, job)?.state == iris_job::State::Working {
                            iris_job::end_in(
                                tx,
                                session,
                                iris_job::EndReason::LaunchFailed,
                                None,
                                at,
                            )?;
                            iris_job::reap_in(tx, session, at)?;
                            iris_job::ask_in(tx, job, "Which card?", None, at)?;
                            Ok(session)
                        } else {
                            iris_job::answer_in(tx, job, "The blue card.", None, at)?;
                            iris_job::register_in(tx, job, "codex", at)
                        }
                    };
                    move_().map_err(|e| iris_store::Error::Query(e.to_string()))
                })
                .map(|s| session = s)
                .unwrap();
            }
        })
    };
    for _ in 0..300 {
        let page = iris_api::jobs(&s, "open", 50, None).unwrap();
        let v = serde_json::to_value(&page).unwrap();
        let working = v["jobs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|j| j["id"] == key && j["state"] == "working");
        if working {
            assert_eq!(
                v["sessions"][&key]["end"],
                Value::Null,
                "a working job shows an open session: {v}"
            );
        }
    }
    stop.store(true, Ordering::Relaxed);
    writer.join().unwrap();
}

/// Issue #959: the person ends the wait of a job early, once, and only the
/// wait that the person saw: `events` is the number of events of the job
/// document that the person saw. Events are never removed, so the count
/// names one state of the job, also when two events have the same time.
#[tokio::test]
async fn the_person_wakes_a_waiting_job_once() {
    let dir = temp("wake");
    let s = store(&dir);
    let job = iris_job::create(&s, "Pay the invoice.", None, NOW).unwrap();
    let uri = format!("/api/jobs/{}/wake", iris_job::format_job_id(job));
    let seen = || iris_job::events(&s, job).unwrap().len();
    // A working job does not wait.
    let (code, _) = post(&s, &uri, json!({ "events": seen() })).await;
    assert_eq!(code, StatusCode::CONFLICT);
    let until = |ms| Wait {
        thread: None,
        until_ms: ms,
    };
    wait(&s, job, until(NOW + 86_400_000), None, NOW + 1).unwrap();
    for bad in [
        json!({}),
        json!({ "events": "2" }),
        json!({ "events": -1 }),
        json!({ "updated": "x" }),
        json!(null),
    ] {
        let (code, v) = post(&s, &uri, bad.clone()).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{bad}");
        assert!(v["error"].is_string(), "{bad}");
    }
    assert_eq!(
        post(&s, "/api/jobs/j-999/wake", json!({ "events": seen() }))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    // The person saw the first wait. The engine wakes the job and the agent
    // waits again in the same millisecond: the old count changes nothing.
    let first = seen();
    iris_job::wake(&s, job, By::Engine, Some("time"), NOW + 1).unwrap();
    wait(&s, job, until(NOW + 2 * 86_400_000), None, NOW + 1).unwrap();
    let (code, _) = post(&s, &uri, json!({ "events": first })).await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert_eq!(
        iris_job::get(&s, job).unwrap().state,
        iris_job::State::Waiting
    );
    let (code, doc) = post(&s, &uri, json!({ "events": seen() })).await;
    assert_eq!(code, StatusCode::OK, "{doc}");
    assert_eq!(doc["job"]["state"], "working");
    let events = doc["job"]["events"].as_array().unwrap();
    assert_eq!(events.len(), seen());
    assert_eq!(events.last().unwrap()["by"], "person");
    // A second wake finds no wait.
    let (code, _) = post(&s, &uri, json!({ "events": seen() })).await;
    assert_eq!(code, StatusCode::CONFLICT);
}
