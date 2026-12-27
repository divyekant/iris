//! Tests of the ledger endpoints (card R2-07, specification 2, section 7):
//! the list of entries, and the undo of an entry. The tests write the
//! approved actions and the ledger rows with raw SQL, as the apply does.

use std::path::PathBuf;
use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use iris_api::Auth;
use iris_store::{Header, NewMessage, Store};
use rusqlite::params;
use serde_json::{json, Value};
use tower::ServiceExt;

const NOW: i64 = 1_794_787_200_000;

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn temp(name: &str) -> TempDir {
    let dir = std::env::temp_dir().join(format!("iris-api-ledger-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    TempDir(dir)
}

/// Messages 1 to 3, all in the inbox, and a policy with rule 2.
fn store(dir: &TempDir) -> Arc<Store> {
    let s = Store::open(&dir.0).unwrap();
    let a = s.add_account("gmail", "owner@example.com").unwrap();
    s.put_labels(a, &[("INBOX", "INBOX", "system")]).unwrap();
    let m = |id: &str| NewMessage {
        provider_id: id.into(),
        thread_provider_id: format!("t{id}"),
        labels: vec!["INBOX".into()],
        header: Header {
            date: Some(NOW - 3_600_000),
            subject: Some("Hi".into()),
            ..Default::default()
        },
        ..Default::default()
    };
    s.put_messages(a, &[m("g1"), m("g2"), m("g3")]).unwrap();
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO policy_version(text, sha256, confirmed_at) VALUES ('a', 'h1', 0);
             INSERT INTO policy_rule_id(id) VALUES (1), (2);",
        )?;
        Ok(())
    })
    .unwrap();
    Arc::new(s)
}

/// An `archive` of `messages` by `author` (`person`, or `agent` of job 1),
/// approved by `decision`, and its ledger entry in the state `applied`,
/// with each message done. Gives the ledger row ID.
fn archived(s: &Store, author: &str, messages: &[i64], decision: &str) -> i64 {
    archived_why(s, author, messages, decision, Some("Old mail."))
}

/// As `archived`, with the reason `why` of the action.
fn archived_why(
    s: &Store,
    author: &str,
    messages: &[i64],
    decision: &str,
    why: Option<&str>,
) -> i64 {
    archived_args(s, author, messages, decision, why, "{}")
}

/// As `archived_why`, with the arguments `args` (JSON text).
fn archived_args(
    s: &Store,
    author: &str,
    messages: &[i64],
    decision: &str,
    why: Option<&str>,
    args: &str,
) -> i64 {
    applied(
        s,
        "archive",
        "[\"INBOX\"]",
        author,
        messages,
        decision,
        why,
        args,
    )
}

/// An entry of `verb` in the state `applied`, with `pre` as the labels of
/// each message before it. Gives the ledger row ID.
#[allow(clippy::too_many_arguments)]
fn applied(
    s: &Store,
    verb: &str,
    pre: &str,
    author: &str,
    messages: &[i64],
    decision: &str,
    why: Option<&str>,
    args: &str,
) -> i64 {
    s.write(|tx| {
        let job = (author == "agent").then_some("j-1");
        tx.execute(
            "INSERT INTO changeset(author_kind, author_job, created_at) VALUES (?1, ?2, 0)",
            params![author, job],
        )?;
        let cs = tx.last_insert_rowid();
        let ids: Vec<String> = messages.iter().map(|m| format!("\"m-{m}\"")).collect();
        tx.execute(
            "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args, why)
             VALUES (?1, 1, 1, ?5, ?2, ?4, ?3)",
            params![cs, format!("{{\"messages\":[{}]}}", ids.join(",")), why, args, verb],
        )?;
        let a = tx.last_insert_rowid();
        for m in messages {
            tx.execute(
                "INSERT INTO action_message(action_id, message_id) VALUES (?1, ?2)",
                params![a, m],
            )?;
        }
        let (_, h) = iris_changeset::hash(tx, a).unwrap();
        tx.execute("UPDATE changeset_action SET hash = ?2 WHERE id = ?1", params![a, h])?;
        tx.execute(
            "UPDATE changeset SET why = 'Tidy up.', submitted_at = ?2 WHERE id = ?1",
            params![cs, NOW],
        )?;
        tx.execute(
            &format!("UPDATE changeset_action SET state = 'approved', {decision} WHERE id = ?1"),
            [a],
        )?;
        tx.execute(
            "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
             VALUES (?1, (SELECT account_id FROM message WHERE id = ?3), '{\"call\":\"batchModify\",\"add\":[],\"remove\":[\"INBOX\"],\"calls\":1}',
                     'writing', 'inverse', ?2)",
            params![a, NOW, messages[0]],
        )?;
        let l = tx.last_insert_rowid();
        for m in messages {
            tx.execute(
                "INSERT INTO ledger_message(ledger_id, message_id, call, pre, post)
                 VALUES (?1, ?2, 1, ?3, '[]')",
                params![l, m, pre],
            )?;
        }
        tx.execute("UPDATE ledger SET call = 1 WHERE id = ?1", [l])?;
        tx.execute("UPDATE ledger_message SET done = 1 WHERE ledger_id = ?1", [l])?;
        tx.execute("UPDATE ledger SET state = 'applied' WHERE id = ?1", [l])?;
        Ok(l)
    })
    .unwrap()
}

const PERSON: &str = "decided_by = 'person', decided_at = 1";
const RULE: &str = "decided_by = 'rule', rule = 2, policy = 1, reason = 'Rule 2 (Tidy) allows archive.', decided_at = 1";

async fn call(store: &Arc<Store>, post: bool, uri: &str) -> (StatusCode, Value) {
    call_body(store, post, uri, "").await
}

async fn call_body(store: &Arc<Store>, post: bool, uri: &str, body: &str) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = if post {
        Request::post(uri)
    } else {
        Request::get(uri)
    }
    .header("host", "127.0.0.1:4800")
    .header("authorization", auth.bearer())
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

/// Each entry, newest first, page by page: what changed, who decided it,
/// why, and if an undo can start.
#[tokio::test]
async fn lists_each_entry_newest_first() {
    let dir = temp("list");
    let s = store(&dir);
    s.write(|tx| {
        tx.execute(
            "INSERT INTO job(goal, created_at, state, updated_at) VALUES ('Pay the invoice', 0, 'working', 0)",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let mine = archived(&s, "person", &[1, 2], PERSON);
    let ruled = archived(&s, "agent", &[3], RULE);

    let (code, p) = call(&s, false, "/api/ledger").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(p["next"], Value::Null);
    let e = &p["entries"];
    assert_eq!(e.as_array().unwrap().len(), 2);
    assert_eq!(e[0]["id"], format!("l-{ruled}"));
    assert_eq!(
        e[0]["author"],
        json!({"kind": "agent", "name": null, "job": "j-1", "goal": "Pay the invoice"})
    );
    assert_eq!(e[0]["decided_by"], "rule");
    assert_eq!(e[0]["rule"], 2);
    assert_eq!(e[0]["reason"], "Rule 2 (Tidy) allows archive.");
    assert_eq!(e[1]["id"], format!("l-{mine}"));
    assert_eq!(e[1]["verb"], "archive");
    assert_eq!(e[1]["args"], json!({}));
    assert_eq!(e[1]["state"], "applied");
    assert_eq!(e[1]["messages"], 2);
    assert_eq!(e[1]["changed"], 2);
    assert_eq!(e[1]["items"], 0);
    assert_eq!(e[1]["why"], "Old mail.");
    assert_eq!(e[1]["author"]["kind"], "person");
    assert_eq!(e[1]["author"]["goal"], Value::Null);
    assert_eq!(e[1]["can_undo"], true);
    assert_eq!(e[1]["undo_open"], false);
    assert_eq!(e[1]["undo_of"], Value::Null);

    // Pages of one: each entry once, in the same order.
    let (_, p1) = call(&s, false, "/api/ledger?limit=1").await;
    assert_eq!(p1["entries"][0]["id"], format!("l-{ruled}"));
    let next = p1["next"].as_str().unwrap();
    let (_, p2) = call(&s, false, &format!("/api/ledger?limit=1&after={next}")).await;
    assert_eq!(p2["entries"][0]["id"], format!("l-{mine}"));
    assert_eq!(p2["next"], Value::Null);

    for bad in [
        "after=0",
        "after=01",
        "after=x",
        "limit=0",
        "limit=201",
        "rule=x",
    ] {
        let (code, _) = call(&s, false, &format!("/api/ledger?{bad}")).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{bad}");
    }
}

/// The entries of one rule in each state, and not those of the person or of
/// another rule. The pages work the same.
#[tokio::test]
async fn lists_the_entries_of_one_rule() {
    let dir = temp("rule");
    let s = store(&dir);
    s.write(|tx| {
        tx.execute(
            "INSERT INTO job(goal, created_at, state, updated_at) VALUES ('Tidy', 0, 'working', 0)",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let ids = |p: &Value| -> Vec<String> {
        p["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["id"].as_str().unwrap().to_string())
            .collect()
    };
    let rule = |version: i64| RULE.replace("policy = 1", &format!("policy = {version}"));
    policy(&s, &["\"archive\""], "");
    let old = archived(&s, "agent", &[1], &rule(2));
    let undone = archived(&s, "agent", &[2], &rule(2));
    archived(&s, "person", &[3], PERSON);
    // The undo of the second entry: the person decided it, and not the rule.
    call(&s, true, &format!("/api/ledger/l-{undone}/undo")).await;
    undo_applied(&s, undone, &[(2, true, None)]);
    let failed = unconfirmed_by(&s, &[1], &[3], &[], true, &rule(2));
    let (_, p) = call(&s, false, "/api/ledger?rule=2").await;
    assert_eq!(
        ids(&p),
        [
            format!("l-{failed}"),
            format!("l-{undone}"),
            format!("l-{old}")
        ]
    );
    assert_eq!(p["entries"][0]["state"], "failed");
    assert_eq!(p["entries"][1]["returned"], 1);
    let (_, p1) = call(&s, false, "/api/ledger?rule=2&limit=2").await;
    assert_eq!(ids(&p1), [format!("l-{failed}"), format!("l-{undone}")]);
    let next = p1["next"].as_str().unwrap();
    let (_, p2) = call(
        &s,
        false,
        &format!("/api/ledger?rule=2&limit=2&after={next}"),
    )
    .await;
    assert_eq!(ids(&p2), [format!("l-{old}")]);
    assert_eq!(p2["next"], Value::Null);
    let (_, none) = call(&s, false, "/api/ledger?rule=3").await;
    assert_eq!(ids(&none), Vec::<String>::new());

    // The entries name version 2. A new name and another rule in the file
    // change nothing for the rule, and an edit of what it does ends the list.
    policy(&s, &["\"archive\"", "\"read\""], "Another name");
    let (_, p) = call(&s, false, "/api/ledger?rule=2").await;
    assert_eq!(ids(&p).len(), 3);
    policy(&s, &["\"read\"", "\"read\""], "");
    let (_, p) = call(&s, false, "/api/ledger?rule=2").await;
    assert_eq!(ids(&p), Vec::<String>::new());
    let new = archived(&s, "agent", &[1], &rule(4));
    let (_, p) = call(&s, false, "/api/ledger?rule=2").await;
    assert_eq!(ids(&p), [format!("l-{new}")]);
    // The first text again: the entries before the edit do not come back.
    policy(&s, &["\"archive\""], "");
    let (_, p) = call(&s, false, "/api/ledger?rule=2").await;
    assert_eq!(ids(&p), Vec::<String>::new());
    // A rule that is gone has no entries.
    policy(&s, &[], "");
    let (_, p) = call(&s, false, "/api/ledger?rule=2").await;
    assert_eq!(ids(&p), Vec::<String>::new());
}

/// The list never mixes two texts of a rule, also while the policy changes.
#[tokio::test]
async fn the_entries_of_a_rule_are_of_one_text() {
    let dir = temp("rule-race");
    let s = store(&dir);
    s.write(|tx| {
        tx.execute(
            "INSERT INTO job(goal, created_at, state, updated_at) VALUES ('Tidy', 0, 'working', 0)",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let writer = {
        let s = s.clone();
        std::thread::spawn(move || {
            // Each version has another text, so each one starts a new list.
            for version in 2..60 {
                let verb = ["\"archive\"", "\"read\""][version % 2];
                policy(&s, &[verb], "");
                let by = RULE.replace("policy = 1", &format!("policy = {version}"));
                archived(&s, "agent", &[1], &by);
            }
        })
    };
    while !writer.is_finished() {
        let (_, p) = call(&s, false, "/api/ledger?rule=2").await;
        let entries = p["entries"].as_array().unwrap();
        assert!(
            entries.iter().all(|e| e["policy"] == entries[0]["policy"]),
            "{p}"
        );
    }
    writer.join().unwrap();
}

/// Confirm a policy: the rule 2 with the first of `verbs`, the rule 3 with
/// the second one, and so on. `name` is the name of each rule.
fn policy(s: &Store, verbs: &[&str], name: &str) {
    let name = if name.is_empty() { "Tidy" } else { name };
    let mut text = String::from("version = 0\nmode = \"apply\"\n");
    for (id, verb) in (2..).zip(verbs) {
        text += &format!(
            "[[rule]]\nid = {id}\nname = \"{name}\"\neffect = \"allow\"\nverbs = [{verb}]\nwhen = {{ form = \"feed\" }}\nby = \"person\"\nadded = 2026-11-10\n"
        );
    }
    iris_policy::parse(&text).unwrap();
    s.write(|tx| {
        tx.execute(
            "INSERT INTO policy_version(text, sha256, confirmed_at) VALUES (?1, 'x', 1)",
            [&text],
        )?;
        Ok(())
    })
    .unwrap();
}

/// An entry names the mailbox that it changed, so the page of the change can say
/// it with two accounts (issue 1290).
#[tokio::test]
async fn an_entry_names_its_mailbox() {
    let dir = temp("account");
    let s = store(&dir);
    let b = s.add_account("gmail", "work@example.com").unwrap();
    s.write(|tx| {
        tx.execute("UPDATE message SET account_id = ?1 WHERE id = 3", [b])?;
        Ok(())
    })
    .unwrap();
    let first = archived(&s, "person", &[1, 2], PERSON);
    let second = archived(&s, "person", &[3], PERSON);
    let (_, p) = call(&s, false, "/api/ledger").await;
    assert_eq!(p["entries"][0]["id"], format!("l-{second}"));
    assert_eq!(p["entries"][0]["account"], format!("a-{b}"));
    assert_eq!(p["entries"][1]["id"], format!("l-{first}"));
    assert_eq!(p["entries"][1]["account"], "a-1");
    assert!(p["entries"][0]["account_removed"].is_null());

    // The person removes the account. The entry stays, and it names the
    // mailbox: while Iris deletes the mail, after that, and after the person
    // adds the same address again.
    let removed = async || {
        let (_, p) = call(&s, false, "/api/ledger").await;
        assert_eq!(p["entries"][0]["account"], format!("a-{b}"));
        assert_eq!(p["entries"][0]["account_removed"], "work@example.com");
        assert!(p["entries"][1]["account_removed"].is_null());
    };
    s.remove_account("work@example.com", NOW).unwrap();
    removed().await;
    s.delete_removed(None, &mut |_| Ok(()), &mut |_| Ok(()))
        .unwrap();
    removed().await;
    s.save_account_secret("gmail", "work@example.com", None, b"test", "active")
        .unwrap();
    removed().await;
}

/// An undo starts one time: the entry shows the open undo, a second undo
/// is a conflict, and the action of the undo names the entry.
#[tokio::test]
async fn an_undo_starts_once() {
    let dir = temp("undo");
    let s = store(&dir);
    let l = archived(&s, "person", &[1, 2], PERSON);

    let (code, e) = call(&s, true, &format!("/api/ledger/l-{l}/undo")).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(e["id"], format!("l-{l}"));
    assert_eq!(e["undo_open"], true);
    assert_eq!(e["can_undo"], false);

    let (code, v) = call(&s, true, &format!("/api/ledger/l-{l}/undo")).await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert!(v["error"].as_str().unwrap().contains("open"), "{v}");

    // The undo is an approved `inbox` of the person, linked to the entry.
    let (verb, state, author): (String, String, String) = s
        .read(|c| {
            Ok(c.query_row(
                "SELECT a.verb, a.state, c.author_kind FROM ledger_undo u
                 JOIN changeset_action a ON a.id = u.action_id JOIN changeset c ON c.id = a.changeset_id
                 WHERE u.ledger_id = ?1",
                [l],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?)
        })
        .unwrap();
    assert_eq!(
        (verb.as_str(), state.as_str(), author.as_str()),
        ("inbox", "approved", "person")
    );

    // No entry, or an ID that is not canonical: not found, and nothing written.
    for id in ["l-999", "l-0", &format!("l-0{l}"), "1", "cs-1"] {
        let (code, _) = call(&s, true, &format!("/api/ledger/{id}/undo")).await;
        assert_eq!(code, StatusCode::NOT_FOUND, "{id}");
    }
    let undos: i64 = s
        .read(|c| Ok(c.query_row("SELECT count(*) FROM ledger_undo", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(undos, 1);
}

/// The entry of an undo names the entry that it undoes.
#[tokio::test]
async fn the_entry_of_an_undo_names_its_entry() {
    let dir = temp("undo-of");
    let s = store(&dir);
    let l = archived(&s, "person", &[1], PERSON);
    call(&s, true, &format!("/api/ledger/l-{l}/undo")).await;
    s.write(|tx| {
        let a: i64 = tx.query_row("SELECT action_id FROM ledger_undo WHERE ledger_id = ?1", [l], |r| r.get(0))?;
        tx.execute(
            "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
             VALUES (?1, 1, '{\"call\":\"batchModify\",\"add\":[\"INBOX\"],\"remove\":[],\"calls\":1}', 'writing', 'inverse', ?2)",
            params![a, NOW + 1],
        )?;
        Ok(())
    })
    .unwrap();
    let (_, p) = call(&s, false, "/api/ledger").await;
    assert_eq!(p["entries"][0]["state"], "writing");
    assert_eq!(p["entries"][0]["verb"], "inbox");
    assert_eq!(p["entries"][0]["undo_of"], format!("l-{l}"));
    assert_eq!(p["entries"][0]["can_undo"], false);
    assert_eq!(p["entries"][1]["undo_open"], true);

    // The undo ends as the apply ends it: the entry of the undo is applied,
    // and the first entry is undone by it (section 7.4, step 5).
    let u: i64 = s
        .write(|tx| {
            let u: i64 = tx.query_row(
                "SELECT l.id FROM ledger l JOIN ledger_undo lu ON lu.action_id = l.action_id
                 WHERE lu.ledger_id = ?1",
                [l],
                |r| r.get(0),
            )?;
            tx.execute("UPDATE ledger SET state = 'applied' WHERE id = ?1", [u])?;
            tx.execute(
                "UPDATE ledger SET state = 'undone', undone_by = ?2 WHERE id = ?1",
                [l, u],
            )?;
            Ok(u)
        })
        .unwrap();
    let (_, p) = call(&s, false, "/api/ledger").await;
    // The undo changed no message: its one message counts as skipped.
    assert_eq!(p["entries"][0]["skipped"], 1);
    assert_eq!(p["entries"][1]["skipped"], 0);
    assert_eq!(p["entries"][0]["tried"], 1);
    let first = &p["entries"][1];
    assert_eq!(first["id"], format!("l-{l}"));
    assert_eq!(first["state"], "undone");
    assert_eq!(first["undone_by"], format!("l-{u}"));
    assert_eq!(first["undo_open"], false);
    assert_eq!(first["can_undo"], false);
}

/// The entry of an applied undo, with its id. `rows` are the message,
/// `done` and `listed` values of its ledger messages.
fn undo_applied(s: &Store, l: i64, rows: &[(i64, bool, Option<&str>)]) -> i64 {
    undo_step_applied(s, l, 1, rows)
}

/// As `undo_applied`, for step `step` of the undo.
fn undo_step_applied(s: &Store, l: i64, step: i64, rows: &[(i64, bool, Option<&str>)]) -> i64 {
    s.write(|tx| {
        let a: i64 = tx.query_row(
            "SELECT action_id FROM ledger_undo WHERE ledger_id = ?1 AND step = ?2",
            [l, step],
            |r| r.get(0),
        )?;
        tx.execute(
            "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
             VALUES (?1, 1, '{\"call\":\"batchModify\",\"add\":[\"INBOX\"],\"remove\":[],\"calls\":1}', 'writing', 'inverse', ?2)",
            params![a, NOW + 1],
        )?;
        let u = tx.last_insert_rowid();
        for (m, _, _) in rows {
            tx.execute(
                "INSERT INTO ledger_message(ledger_id, message_id, call, pre, post)
                 VALUES (?1, ?2, 1, '[]', '[\"INBOX\"]')",
                params![u, m],
            )?;
        }
        tx.execute("UPDATE ledger SET call = 1 WHERE id = ?1", [u])?;
        for (m, done, listed) in rows {
            tx.execute(
                "UPDATE ledger_message SET listed = ?3 WHERE ledger_id = ?1 AND message_id = ?2",
                params![u, m, listed],
            )?;
            if *done {
                tx.execute(
                    "UPDATE ledger_message SET done = 1 WHERE ledger_id = ?1 AND message_id = ?2",
                    params![u, m],
                )?;
            }
        }
        tx.execute("UPDATE ledger SET state = 'applied' WHERE id = ?1", [u])?;
        Ok(u)
    })
    .unwrap()
}

/// The skipped count of an undo comes from the entry that it undoes: a
/// message that is gone before the undo starts counts, and a message that
/// the undo listed but did not change counts once (decision D18).
#[tokio::test]
async fn an_undo_counts_each_target_of_its_entry() {
    let dir = temp("undo-skipped");
    let s = store(&dir);
    let gone = |m: i64| {
        s.write(|tx| {
            tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [m])?;
            Ok(())
        })
        .unwrap()
    };
    let entry = |p: &Value, id: i64| {
        p["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == format!("l-{id}"))
            .unwrap()
            .clone()
    };

    // Message 2 is gone before the undo starts: submit leaves it out, and
    // the undo changes message 1 only.
    let l = archived(&s, "person", &[1, 2], PERSON);
    gone(2);
    let (code, _) = call(&s, true, &format!("/api/ledger/l-{l}/undo")).await;
    assert_eq!(code, StatusCode::OK);
    let u = undo_applied(&s, l, &[(1, true, None)]);
    let (_, p) = call(&s, false, "/api/ledger").await;
    let e = entry(&p, u);
    assert_eq!(
        (
            e["changed"].clone(),
            e["tried"].clone(),
            e["skipped"].clone()
        ),
        (json!(1), json!(2), json!(1))
    );
    assert_eq!(entry(&p, l)["tried"], 0);
    assert_eq!(entry(&p, l)["skipped"], 0);

    // Message 3 is gone after the undo starts: the undo lists it and does
    // not change it. It counts once, and the entry has no undo now.
    let l = archived(&s, "person", &[3], PERSON);
    call(&s, true, &format!("/api/ledger/l-{l}/undo")).await;
    gone(3);
    let u = undo_applied(&s, l, &[(3, false, Some("gone"))]);
    let (_, p) = call(&s, false, "/api/ledger").await;
    let e = entry(&p, u);
    assert_eq!(
        (
            e["changed"].clone(),
            e["tried"].clone(),
            e["skipped"].clone()
        ),
        (json!(0), json!(1), json!(1))
    );
    assert_eq!(e["retry"], false);
    assert_eq!(entry(&p, l)["can_undo"], false);
}

/// Each step of the undo of `trash` counts its own targets: step 2
/// (`archive`) has the messages with no `INBOX` before the trash, and a
/// message that it skips counts as skipped (decision D18).
#[tokio::test]
async fn each_step_of_a_trash_undo_counts_its_targets() {
    let dir = temp("undo-trash");
    let s = store(&dir);
    let l = applied(
        &s,
        "trash",
        "[]",
        "person",
        &[1, 2],
        PERSON,
        Some("Old mail."),
        "{}",
    );
    let (code, v) = call(&s, true, &format!("/api/ledger/l-{l}/undo")).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    let u1 = undo_step_applied(&s, l, 1, &[(1, true, None), (2, true, None)]);
    let u2 = undo_step_applied(&s, l, 2, &[(1, true, None), (2, false, Some("skipped"))]);
    let (_, p) = call(&s, false, "/api/ledger").await;
    let e = |id: i64| {
        p["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == format!("l-{id}"))
            .unwrap()
            .clone()
    };
    assert_eq!(
        (e(u1)["tried"].clone(), e(u1)["skipped"].clone()),
        (json!(2), json!(0))
    );
    assert_eq!(
        (e(u2)["tried"].clone(), e(u2)["skipped"].clone()),
        (json!(2), json!(1))
    );
    assert_eq!(e(u2)["undo_of"], format!("l-{l}"));
}

/// Each value of an entry is bounded: a large argument (the body of a
/// draft has up to 256 KiB) stays out, and each text has at most 2,000
/// characters, so a full page stays small.
#[tokio::test]
async fn a_page_of_large_actions_stays_small() {
    let dir = temp("large");
    let s = store(&dir);
    let long = "\u{e9}".repeat(3000);
    let args = json!({ "body": "x".repeat(256 << 10), "label": long, "other": [1, 2] }).to_string();
    for m in 1..=3 {
        archived_args(&s, "person", &[m], PERSON, Some(&long), &args);
    }
    let (code, p) = call(&s, false, "/api/ledger?limit=200").await;
    assert_eq!(code, StatusCode::OK);
    let size = p.to_string().len();
    assert!(size < 64 << 10, "{size} bytes");
    for e in p["entries"].as_array().unwrap() {
        let keys: Vec<&String> = e["args"].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["label"]);
        assert_eq!(e["args"]["label"].as_str().unwrap().chars().count(), 2000);
        assert_eq!(e["why"].as_str().unwrap().chars().count(), 2000);
    }
}

/// An entry with no changed message has no undo: a conflict, with the reason.
#[tokio::test]
async fn an_entry_with_no_change_has_no_undo() {
    let dir = temp("none");
    let s = store(&dir);
    let l = archived(&s, "person", &[1], PERSON);
    s.write(|tx| {
        tx.execute("UPDATE message SET gone_at = 1", [])?;
        Ok(())
    })
    .unwrap();
    let (_, p) = call(&s, false, "/api/ledger").await;
    assert_eq!(p["entries"][0]["can_undo"], false);
    let (code, v) = call(&s, true, &format!("/api/ledger/l-{l}/undo")).await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert!(v["error"].is_string());
}

/// The entry of a state verb names its item, and its undo (`restore`,
/// issue #226) sets the item back.
#[tokio::test]
async fn a_state_verb_names_its_item() {
    let dir = temp("state");
    let s = store(&dir);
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
             VALUES ('commitment', 1, 'open', ?1, 0, 0)",
            [doc.to_string()],
        )?;
        tx.execute(
            "INSERT INTO item_source(item_id, message_id, role) VALUES (1, 1, 'origin')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = Request::post("/api/items/c-1/close")
        .header("host", "127.0.0.1:4800")
        .header("authorization", auth.bearer())
        .header("content-type", "application/json")
        .body(Body::from("{}"))
        .unwrap();
    let res = iris_api::router(s.clone(), auth)
        .oneshot(req)
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let (_, p) = call(&s, false, "/api/ledger").await;
    let e = &p["entries"][0];
    assert_eq!(e["verb"], "close");
    // A state verb changes no mailbox.
    assert_eq!(e["account"], Value::Null);
    assert_eq!(e["state"], "applied");
    assert_eq!(e["items"], 1);
    assert_eq!(e["title"], doc["title"]);
    // The title of an item of hostile mail is not shown, and comes back
    // when the state clears.
    s.put_labels(1, &[("SPAM", "SPAM", "system")]).unwrap();
    for (set, clear) in HOSTILE {
        s.write(|tx| Ok(tx.execute_batch(set)?)).unwrap();
        let (_, p) = call(&s, false, "/api/ledger").await;
        assert_eq!(p["entries"][0]["title"], Value::Null, "{set}");
        s.write(|tx| Ok(tx.execute_batch(clear)?)).unwrap();
        let (_, p) = call(&s, false, "/api/ledger").await;
        assert_eq!(p["entries"][0]["title"], doc["title"], "{clear}");
    }
    assert_eq!(e["messages"], 0);
    assert_eq!(e["can_undo"], true);
    // When a rule decided it, the list of handled actions names the item too.
    s.write(|tx| {
        tx.execute_batch("DROP TRIGGER action_decision")?;
        tx.execute_batch(&format!("UPDATE changeset_action SET {RULE}"))?;
        Ok(())
    })
    .unwrap();
    let (_, p) = call(&s, false, "/api/handled").await;
    let h = &p["actions"][0];
    assert_eq!(h["verb"], "close");
    assert_eq!(h["ledger"], e["id"]);
    assert_eq!(h["items"], 1);
    assert_eq!(h["title"], doc["title"]);
    s.write(|tx| Ok(tx.execute_batch(HOSTILE[0].0)?)).unwrap();
    let (_, p) = call(&s, false, "/api/handled").await;
    assert_eq!(p["actions"][0]["title"], Value::Null);
    s.write(|tx| Ok(tx.execute_batch(HOSTILE[0].1)?)).unwrap();
    let undo = format!("/api/ledger/{}/undo", e["id"].as_str().unwrap());
    let (code, _) = call(&s, true, &undo).await;
    assert_eq!(code, StatusCode::OK);
    // The engine applies the `restore` at its next step: the item is open again.
    iris_apply::apply_states(&s).unwrap();
    let status: String = s
        .read(|c| Ok(c.query_row("SELECT status FROM item WHERE id = 1", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(status, "open");
    let (_, p) = call(&s, false, "/api/ledger").await;
    let first = p["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["verb"] == "close")
        .unwrap();
    assert_eq!(first["state"], "undone");
    let (code, _) = call(&s, true, &undo).await;
    assert_eq!(code, StatusCode::CONFLICT, "no second undo");
}

/// An action with no reason of its own shows the reason of its revision,
/// also after the author submits a new revision with another reason.
#[tokio::test]
async fn an_entry_keeps_the_reason_of_its_revision() {
    let dir = temp("revision");
    let s = store(&dir);
    archived_why(&s, "person", &[1], PERSON, None);
    let cs: i64 = s
        .read(|c| Ok(c.query_row("SELECT id FROM changeset", [], |r| r.get(0))?))
        .unwrap();
    let person = iris_changeset::Author {
        kind: iris_changeset::AuthorKind::Person,
        name: None,
        session: None,
        job: None,
    };
    iris_changeset::revise(&s, cs, &person).unwrap();
    iris_changeset::add_action(
        &s,
        cs,
        &person,
        iris_changeset::Verb::Archive,
        &["m-2"],
        &serde_json::Map::new(),
        None,
    )
    .unwrap();
    iris_changeset::submit(&s, cs, &person, "Another reason.", NOW + 5).unwrap();
    let (_, p) = call(&s, false, "/api/ledger").await;
    assert_eq!(p["entries"][0]["why"], "Tidy up.");
}

/// The three states of hostile mail of message 1 (issue 112): the SQL that
/// sets each one, and the SQL that clears it.
const HOSTILE: [(&str, &str); 3] = [
    (
        "UPDATE message SET hostile = '[\"lookalike\"]' WHERE id = 1",
        "UPDATE message SET hostile = '[]' WHERE id = 1",
    ),
    (
        "INSERT INTO message_label(message_id, label_id)
           SELECT 1, id FROM label WHERE provider_id = 'SPAM'",
        "DELETE FROM message_label WHERE message_id = 1
           AND label_id IN (SELECT id FROM label WHERE provider_id = 'SPAM')",
    ),
    (
        "UPDATE header SET from_addr = 'bad@example.com' WHERE message_id = 1;
         INSERT INTO sender(address, kind) VALUES ('bad@example.com', 'hostile')
           ON CONFLICT(address) DO UPDATE SET kind = 'hostile'",
        "UPDATE sender SET kind = 'person' WHERE address = 'bad@example.com'",
    ),
];

/// A `draft` action of account 1 with `content` as its arguments, its
/// draft row, and a `send` action of that draft, each with an applied
/// ledger entry as `iris-apply` writes it: the create keeps the content in
/// its `post` (only with `post`), and the send keeps only the hash in its
/// ops. Gives the ledger row IDs (draft, send) and the draft row ID.
fn mailed(s: &Store, content: &iris_compose::Content, post: bool) -> (i64, i64, i64) {
    let c = content.clone().check().unwrap();
    let raw = iris_compose::compose("owner@example.com", "iris.1@example.com", &c, None, 1);
    let hash = iris_compose::hash(&c, None);
    s.write(|tx| {
        tx.execute("INSERT INTO changeset(author_kind, created_at) VALUES ('person', 0)", [])?;
        let cs = tx.last_insert_rowid();
        tx.execute(
            "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
             VALUES (?1, 1, 1, 'draft', '{\"accounts\":[\"a-1\"]}', ?2)",
            params![cs, serde_json::to_string(&c).unwrap()],
        )?;
        let draft_action = tx.last_insert_rowid();
        tx.execute(
            "INSERT INTO draft(account_id, provider_id, message_id_hdr, content, hash, raw,
                               action_id, created_at, updated_at)
             VALUES (1, 'r' || ?3, 'iris.' || ?3 || '@example.com', '{}', ?1, ?2, ?3, 0, 0)",
            params![hash, raw, draft_action],
        )?;
        let draft = tx.last_insert_rowid();
        tx.execute(
            "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
             VALUES (?1, 1, 2, 'send', ?2, '{}')",
            params![cs, format!("{{\"drafts\":[\"d-{draft}\"]}}")],
        )?;
        let send_action = tx.last_insert_rowid();
        tx.execute(
            "INSERT INTO action_draft(action_id, draft_id) VALUES (?1, ?2)",
            [send_action, draft],
        )?;
        for a in [draft_action, send_action] {
            let (_, h) = iris_changeset::hash(tx, a).unwrap();
            tx.execute("UPDATE changeset_action SET hash = ?2 WHERE id = ?1", params![a, h])?;
        }
        tx.execute(
            "UPDATE changeset SET why = 'Write to Dana.', submitted_at = ?2 WHERE id = ?1",
            params![cs, NOW],
        )?;
        let create = json!({"call": "drafts.create", "message_id": "iris.1@example.com",
                            "date": 1, "hash": hash, "thread": null});
        let stored = post.then(|| json!({"content": c, "reply": null}).to_string());
        let send = json!({"call": "drafts.send", "draft": draft, "provider_id": "r1",
                          "message_id": "iris.1@example.com", "hash": hash});
        let mut ids = vec![];
        for (a, ops, post) in [(draft_action, create, stored), (send_action, send, None)] {
            tx.execute(
                "UPDATE changeset_action SET state = 'approved', decided_by = 'person', decided_at = 1
                 WHERE id = ?1",
                [a],
            )?;
            tx.execute(
                "INSERT INTO ledger(action_id, account_id, ops, post, state, undo, at)
                 VALUES (?1, 1, ?2, ?3, 'writing', 'none', ?4)",
                params![a, ops.to_string(), post, NOW],
            )?;
            let l = tx.last_insert_rowid();
            tx.execute("UPDATE ledger SET state = 'applied' WHERE id = ?1", [l])?;
            ids.push(l);
        }
        Ok((ids[0], ids[1], draft))
    })
    .unwrap()
}

/// Write `content` into the draft row `draft`, as a refresh of a draft that
/// the person changed at Gmail does (`changed_at_gmail`): new bytes, and
/// with `rehash` also the new hash.
fn rewrite(s: &Store, draft: i64, content: &iris_compose::Content, rehash: bool) {
    let c = content.clone().check().unwrap();
    let raw = iris_compose::compose("owner@example.com", "iris.1@example.com", &c, None, 1);
    let hash = iris_compose::hash(&c, None);
    s.write(|tx| {
        tx.execute(
            "UPDATE draft SET raw = ?2 WHERE id = ?1",
            params![draft, raw],
        )?;
        if rehash {
            tx.execute(
                "UPDATE draft SET hash = ?2 WHERE id = ?1",
                params![draft, hash],
            )?;
        }
        Ok(())
    })
    .unwrap();
}

/// A send and a draft entry name the subject and the recipients of their
/// mail as it was at that entry (issue 490). The subject is bounded, the
/// first recipient comes from to, and the count covers to, cc and bcc. A
/// later change of the draft, with or without a new hash, never changes
/// the words of an older entry. Each other entry has no mail.
#[tokio::test]
async fn a_send_names_its_subject_and_recipients() {
    let dir = temp("mail");
    let s = store(&dir);
    let archive = archived(&s, "person", &[1], PERSON);
    let long = "A".repeat(250);
    let mail = |to: &str, subject: &str| iris_compose::Content {
        to: vec![to.into()],
        subject: subject.into(),
        body: "Hello".into(),
        ..Default::default()
    };
    let (draft, send, row) = mailed(
        &s,
        &iris_compose::Content {
            cc: vec!["lee@example.com".into()],
            bcc: vec!["sam@example.com".into()],
            ..mail("dana@example.com", &long)
        },
        true,
    );
    // A send whose draft Iris did not create keeps no post: only its draft row.
    let (_, kept, kept_row) = mailed(&s, &mail("priya@example.com", "Q4 plan"), false);
    let (_, lost, lost_row) = mailed(&s, &mail("kim@example.com", "Lunch"), false);
    let entries = |p: &Value| p["entries"].as_array().unwrap().clone();
    let by = |p: &Value, l: i64| {
        entries(p)
            .into_iter()
            .find(|e| e["id"] == format!("l-{l}"))
            .unwrap()["mail"]
            .clone()
    };
    let want = json!({ "subject": "A".repeat(200), "to": "dana@example.com", "recipients": 3 });
    let q4 = json!({ "subject": "Q4 plan", "to": "priya@example.com", "recipients": 1 });
    let lunch = json!({ "subject": "Lunch", "to": "kim@example.com", "recipients": 1 });
    let (code, p) = call(&s, false, "/api/ledger").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(by(&p, draft), want);
    assert_eq!(by(&p, send), want);
    assert_eq!(by(&p, kept), q4);
    assert_eq!(by(&p, lost), lunch);
    assert_eq!(by(&p, archive), Value::Null);

    // The person changes each draft at Gmail after the send: new bytes and a
    // new hash, or new bytes only. The entries keep the mail that they wrote
    // or sent, or name none. They never name the later mail.
    rewrite(&s, row, &mail("eve@example.com", "Later"), true);
    rewrite(&s, kept_row, &mail("eve@example.com", "Later"), true);
    rewrite(&s, lost_row, &mail("eve@example.com", "Later"), false);
    let (_, p) = call(&s, false, "/api/ledger").await;
    assert_eq!(by(&p, draft), want);
    assert_eq!(by(&p, send), want);
    assert_eq!(by(&p, kept), Value::Null);
    assert_eq!(by(&p, lost), Value::Null);
    for e in entries(&p) {
        assert_ne!(e["mail"]["subject"], "Later", "{e}");
    }
}

/// A draft entry says if it changed a draft that exists (draft change
/// spec, section 6): a create has `change` false, a `drafts.update` entry
/// has `change` true and names the mail of its `post`. Each other entry
/// has `change` false.
#[tokio::test]
async fn a_change_of_a_draft_is_marked() {
    let dir = temp("change");
    let s = store(&dir);
    let archive = archived(&s, "person", &[1], PERSON);
    let first = iris_compose::Content {
        to: vec!["dana@example.com".into()],
        subject: "Q4 plan".into(),
        body: "Hello".into(),
        ..Default::default()
    };
    let (create, _, draft) = mailed(&s, &first, true);
    let changed = iris_compose::Content {
        body: "Hello again".into(),
        ..first.clone()
    }
    .check()
    .unwrap();
    let change = s
        .write(|tx| {
            tx.execute(
                "INSERT INTO changeset(author_kind, created_at) VALUES ('person', 0)",
                [],
            )?;
            let cs = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
                 VALUES (?1, 1, 1, 'draft', ?2, ?3)",
                params![
                    cs,
                    format!("{{\"drafts\":[\"d-{draft}\"]}}"),
                    serde_json::to_string(&changed).unwrap()
                ],
            )?;
            let a = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO action_draft(action_id, draft_id) VALUES (?1, ?2)",
                [a, draft],
            )?;
            let (_, h) = iris_changeset::hash(tx, a).unwrap();
            tx.execute("UPDATE changeset_action SET hash = ?2 WHERE id = ?1", params![a, h])?;
            tx.execute(
                "UPDATE changeset SET why = 'Change.', submitted_at = ?2 WHERE id = ?1",
                params![cs, NOW],
            )?;
            tx.execute(
                "UPDATE changeset_action SET state = 'approved', decided_by = 'person', decided_at = 1
                 WHERE id = ?1",
                [a],
            )?;
            let ops = json!({"call": "drafts.update", "draft": draft, "provider_id": "r1",
                             "message_id": "iris.1@example.com", "date": 2, "pre_hash": "a",
                             "hash": "b", "thread": null});
            tx.execute(
                "INSERT INTO ledger(action_id, account_id, ops, post, state, undo, at)
                 VALUES (?1, 1, ?2, ?3, 'writing', 'none', ?4)",
                params![
                    a,
                    ops.to_string(),
                    json!({"content": changed, "reply": null}).to_string(),
                    NOW
                ],
            )?;
            let l = tx.last_insert_rowid();
            tx.execute("UPDATE ledger SET state = 'applied' WHERE id = ?1", [l])?;
            Ok(l)
        })
        .unwrap();
    let (code, p) = call(&s, false, "/api/ledger").await;
    assert_eq!(code, StatusCode::OK);
    let by = |l: i64| {
        p["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == format!("l-{l}"))
            .unwrap()
            .clone()
    };
    assert_eq!(by(change)["change"], true);
    assert_eq!(by(change)["mail"]["subject"], "Q4 plan");
    assert_eq!(by(create)["change"], false);
    assert_eq!(by(archive)["change"], false);
}

/// A failed `archive` entry: the recovery cannot confirm `unknown`, and
/// Gmail confirmed `done`. Gives the ledger row ID.
fn unconfirmed(s: &Store, unknown: &[i64], done: &[i64]) -> i64 {
    unconfirmed_in(s, unknown, done, &[], true)
}

/// As `unconfirmed`, with the messages `pending` that the recovery did not
/// check yet. With `end` false, the entry stays in `writing`: its recovery
/// did not end.
fn unconfirmed_in(s: &Store, unknown: &[i64], done: &[i64], pending: &[i64], end: bool) -> i64 {
    unconfirmed_by(s, unknown, done, pending, end, PERSON)
}

/// As `unconfirmed_in`, with the decision `by` ([`PERSON`] or [`RULE`]).
fn unconfirmed_by(
    s: &Store,
    unknown: &[i64],
    done: &[i64],
    pending: &[i64],
    end: bool,
    by: &str,
) -> i64 {
    let all: Vec<i64> = unknown.iter().chain(done).chain(pending).copied().collect();
    s.write(|tx| {
        tx.execute("INSERT INTO changeset(author_kind, created_at) VALUES ('person', 0)", [])?;
        let cs = tx.last_insert_rowid();
        tx.execute(
            "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
             VALUES (?1, 1, 1, 'archive', '{\"messages\":[]}', '{}')",
            [cs],
        )?;
        let a = tx.last_insert_rowid();
        for m in &all {
            tx.execute(
                "INSERT INTO action_message(action_id, message_id) VALUES (?1, ?2)",
                params![a, m],
            )?;
        }
        let (_, h) = iris_changeset::hash(tx, a).unwrap();
        tx.execute("UPDATE changeset_action SET hash = ?2 WHERE id = ?1", params![a, h])?;
        tx.execute(
            "UPDATE changeset SET why = 'Tidy up.', submitted_at = ?2 WHERE id = ?1",
            params![cs, NOW],
        )?;
        tx.execute(
            &format!("UPDATE changeset_action SET state = 'approved', {by} WHERE id = ?1"),
            [a],
        )?;
        tx.execute(
            "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
             VALUES (?1, 1, '{\"call\":\"batchModify\",\"add\":[],\"remove\":[\"INBOX\"],\"calls\":1}',
                     'writing', 'inverse', ?2)",
            params![a, NOW],
        )?;
        let l = tx.last_insert_rowid();
        for m in &all {
            tx.execute(
                "INSERT INTO ledger_message(ledger_id, message_id, call, pre, post)
                 VALUES (?1, ?2, 1, '[\"INBOX\"]', '[]')",
                params![l, m],
            )?;
        }
        tx.execute("UPDATE ledger SET call = 1 WHERE id = ?1", [l])?;
        for m in done {
            tx.execute(
                "UPDATE ledger_message SET done = 1 WHERE ledger_id = ?1 AND message_id = ?2",
                params![l, m],
            )?;
        }
        for m in unknown {
            tx.execute(
                "UPDATE ledger_message SET listed = 'unknown' WHERE ledger_id = ?1 AND message_id = ?2",
                params![l, m],
            )?;
        }
        if end {
            tx.execute(
                "UPDATE ledger SET state = 'failed', error = 'Gmail did not answer.' WHERE id = ?1",
                [l],
            )?;
        }
        Ok(l)
    })
    .unwrap()
}

async fn dismiss(store: &Arc<Store>, body: Value) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = Request::post("/api/ledger/unconfirmed/dismiss")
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

/// Issue #216 (specification 2, section 7.3): the brief shows the messages
/// that the recovery cannot confirm in one line, until the person
/// dismisses it. A dismissal covers only the entries that the line showed,
/// so a later entry shows a new line.
#[tokio::test]
async fn the_brief_shows_unconfirmed_messages_until_dismissed() {
    let dir = temp("unconfirmed");
    let s = store(&dir);
    let ok = archived(&s, "person", &[3], PERSON);
    let first = unconfirmed(&s, &[1, 2], &[3]);
    let (_, page) = call(&s, false, "/api/ledger").await;
    let entry = |id: i64| {
        page["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == format!("l-{id}"))
            .unwrap()
            .clone()
    };
    assert_eq!(entry(first)["unknown"], 2);
    assert_eq!(entry(first)["changed"], 1);
    assert_eq!(entry(ok)["unknown"], 0);
    let (code, brief) = call(&s, false, "/api/brief").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(
        brief["unconfirmed"],
        json!({"messages": 2, "entries": [format!("l-{first}")], "more": 0, "older": 0, "waiting": 0})
    );

    // The line showed `first`. A later failure comes before the dismissal.
    let second = unconfirmed(&s, &[3], &[]);
    let (code, b) = dismiss(
        &s,
        json!({"entries": [format!("l-{first}"), format!("l-{ok}")]}),
    )
    .await;
    assert_eq!((code, b), (StatusCode::OK, json!({"dismissed": 1})));
    let (_, brief) = call(&s, false, "/api/brief").await;
    assert_eq!(
        brief["unconfirmed"],
        json!({"messages": 1, "entries": [format!("l-{second}")], "more": 0, "older": 0, "waiting": 0})
    );
    // A second dismissal of the same entry changes nothing.
    let (_, b) = dismiss(&s, json!({"entries": [format!("l-{first}")]})).await;
    assert_eq!(b, json!({"dismissed": 0}));
    // An ID that is not `l-<n>` writes nothing.
    for bad in [
        json!({"entries": ["x"]}),
        json!({"entries": [format!("l-{second}"), "l-01"]}),
        json!({}),
    ] {
        let (code, _) = dismiss(&s, bad).await;
        assert_eq!(code, StatusCode::BAD_REQUEST);
    }
    let (_, b) = dismiss(&s, json!({"entries": [format!("l-{second}")]})).await;
    assert_eq!(b, json!({"dismissed": 1}));
    let (_, brief) = call(&s, false, "/api/brief").await;
    assert_eq!(
        brief["unconfirmed"],
        json!({"messages": 0, "entries": [], "more": 0, "older": 0, "waiting": 0})
    );
}

/// Issue #216, review: the line is the entries that it lists. With more
/// entries than `MAX_LIMIT`, the count covers only the listed entries, so
/// one dismissal of them ends the line; the older entries then show in the
/// next line.
#[tokio::test]
async fn one_dismissal_ends_a_full_line() {
    let dir = temp("unconfirmed-full");
    let s = store(&dir);
    let max = iris_api::MAX_LIMIT as usize;
    // The oldest change has another count of mails than the others.
    let mut ids = vec![unconfirmed(&s, &[1, 2, 3], &[])];
    ids.extend((0..max).map(|_| unconfirmed(&s, &[1, 2], &[])));
    let (_, brief) = call(&s, false, "/api/brief").await;
    let line = &brief["unconfirmed"];
    let shown: Vec<Value> = line["entries"].as_array().unwrap().clone();
    assert_eq!(shown.len(), max);
    assert_eq!(line["messages"], 2 * max as i64);
    assert_eq!((&line["more"], &line["older"]), (&json!(1), &json!(3)));
    assert_eq!(shown[0], format!("l-{}", ids[max]));
    let (code, b) = dismiss(&s, json!({ "entries": shown })).await;
    assert_eq!((code, b), (StatusCode::OK, json!({"dismissed": max})));
    let (_, brief) = call(&s, false, "/api/brief").await;
    assert_eq!(
        brief["unconfirmed"],
        json!({"messages": 3, "entries": [format!("l-{}", ids[0])], "more": 0, "older": 0, "waiting": 0})
    );
}

/// Issue #216, review: the brief shows nothing of an account in
/// `removing` or `removed`, also no unconfirmed line.
#[tokio::test]
async fn a_removed_account_has_no_unconfirmed_line() {
    for state in ["removing", "removed"] {
        let dir = temp(&format!("unconfirmed-{state}"));
        let s = store(&dir);
        unconfirmed(&s, &[1], &[]);
        s.write(|tx| {
            tx.execute("UPDATE account SET state = ?1 WHERE id = 1", [state])?;
            Ok(())
        })
        .unwrap();
        let (_, brief) = call(&s, false, "/api/brief").await;
        assert_eq!(
            brief["unconfirmed"],
            json!({"messages": 0, "entries": [], "more": 0, "older": 0, "waiting": 0}),
            "{state}"
        );
    }
}

/// Issue #216, pre-review: the recovery of an entry in `writing` can list
/// more messages `unknown` later, for example after a failed read that it
/// tries again. The line warns of the messages that it listed at once
/// (`waiting`), but a dismissal waits for the final state `failed`, so
/// that it covers the final list.
#[tokio::test]
async fn the_line_waits_for_the_end_of_the_recovery() {
    let dir = temp("unconfirmed-writing");
    let s = store(&dir);
    // Message 2 is not checked yet.
    let l = unconfirmed_in(&s, &[1], &[3], &[2], false);
    let (_, brief) = call(&s, false, "/api/brief").await;
    assert_eq!(
        brief["unconfirmed"],
        json!({"messages": 0, "entries": [], "more": 0, "older": 0, "waiting": 1})
    );
    let (_, b) = dismiss(&s, json!({"entries": [format!("l-{l}")]})).await;
    assert_eq!(b, json!({"dismissed": 0}));
    // The recovery lists one more message, and the entry fails.
    s.write(|tx| {
        tx.execute_batch(&format!(
            "UPDATE ledger_message SET listed = 'unknown'
               WHERE ledger_id = {l} AND message_id = 2;
             UPDATE ledger SET state = 'failed', error = 'Gmail did not answer.' WHERE id = {l};"
        ))?;
        Ok(())
    })
    .unwrap();
    let (_, brief) = call(&s, false, "/api/brief").await;
    assert_eq!(
        brief["unconfirmed"],
        json!({"messages": 2, "entries": [format!("l-{l}")], "more": 0, "older": 0, "waiting": 0})
    );
}

/// Issue #216, pre-review: an undo restores only the confirmed messages,
/// so an `undone` entry keeps its line until the person dismisses it.
#[tokio::test]
async fn an_undone_entry_keeps_its_line() {
    let dir = temp("unconfirmed-undone");
    let s = store(&dir);
    let l = unconfirmed(&s, &[1], &[2]);
    // The undo of the confirmed message 2 ends as the apply ends it
    // (section 7.4, step 5).
    call(&s, true, &format!("/api/ledger/l-{l}/undo")).await;
    s.write(|tx| {
        let a: i64 = tx.query_row(
            "SELECT action_id FROM ledger_undo WHERE ledger_id = ?1",
            [l],
            |r| r.get(0),
        )?;
        tx.execute(
            "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
             VALUES (?1, 1, '{\"call\":\"batchModify\",\"add\":[\"INBOX\"],\"remove\":[],\"calls\":1}', 'writing', 'inverse', ?2)",
            params![a, NOW + 1],
        )?;
        let u = tx.last_insert_rowid();
        tx.execute("UPDATE ledger SET state = 'applied' WHERE id = ?1", [u])?;
        tx.execute(
            "UPDATE ledger SET state = 'undone', undone_by = ?2 WHERE id = ?1",
            [l, u],
        )?;
        Ok(())
    })
    .unwrap();
    let (_, p) = call(&s, false, "/api/ledger").await;
    assert_eq!(p["entries"][1]["state"], "undone");
    let (_, brief) = call(&s, false, "/api/brief").await;
    assert_eq!(
        brief["unconfirmed"],
        json!({"messages": 1, "entries": [format!("l-{l}")], "more": 0, "older": 0, "waiting": 0})
    );
    let (_, b) = dismiss(&s, json!({"entries": [format!("l-{l}")]})).await;
    assert_eq!(b, json!({"dismissed": 1}));
    let (_, brief) = call(&s, false, "/api/brief").await;
    assert_eq!(brief["unconfirmed"]["entries"], json!([]));
}

/// Card R6-39: the page of one entry reads it by its ID, also when newer
/// entries are before it. It is the same entry as in the list.
#[tokio::test]
async fn one_entry_is_the_entry_of_the_list() {
    let dir = temp("one-entry");
    let s = store(&dir);
    let old = archived(&s, "agent", &[1, 2], PERSON);
    let new = archived(&s, "person", &[3], PERSON);
    let (_, list) = call(&s, false, "/api/ledger").await;
    for (n, l) in [new, old].into_iter().enumerate() {
        let (code, e) = call(&s, false, &format!("/api/ledger/l-{l}")).await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(e, list["entries"][n]);
        assert_eq!(e["id"], format!("l-{l}"));
    }
    for id in ["l-999", "l-0", "l-01", "l-+1", "m-1", "1", "unconfirmed"] {
        let (code, _) = call(&s, false, &format!("/api/ledger/{id}")).await;
        assert_eq!(code, StatusCode::NOT_FOUND, "{id}");
    }
}

/// Issue #216: the person can read which messages of an entry the
/// recovery cannot confirm, a page at a time. A confirmed message of the
/// same entry is not in the list.
#[tokio::test]
async fn an_entry_lists_its_unconfirmed_messages() {
    let dir = temp("unknown-list");
    let s = store(&dir);
    let l = unconfirmed(&s, &[1, 2], &[3]);
    let ids = |v: &Value| -> Vec<String> {
        v["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["id"].as_str().unwrap().to_string())
            .collect()
    };
    let (code, all) = call(&s, false, &format!("/api/ledger/l-{l}/unknown")).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(ids(&all), ["m-1", "m-2"]);
    assert_eq!(all["next"], Value::Null);
    assert_eq!(all["messages"][0]["subject"], "Hi");
    // The way to the mail at Gmail (card R6-39). Gmail opens the thread, and a reply
    // has another ID than its thread. Another provider has no way.
    s.write(|tx| {
        Ok(tx.execute(
            "UPDATE thread SET provider_id = 'first' WHERE id = (SELECT thread_id FROM message WHERE id = 2)",
            [],
        )?)
    })
    .unwrap();
    let (_, all) = call(&s, false, &format!("/api/ledger/l-{l}/unknown")).await;
    assert_eq!(
        all["messages"][1]["gmail"],
        json!({"account": "owner@example.com", "thread": "first"})
    );
    assert_eq!(all["messages"][1]["outlook"], Value::Null);
    // Outlook gives the address of a mail (issue 1313). A mail with no address yet, and each
    // mail of IMAP, has no way.
    s.write(|tx| {
        tx.execute("UPDATE account SET provider = 'outlook'", [])?;
        Ok(tx.execute(
            "UPDATE message SET web_link = 'https://outlook.example/2' WHERE id = 2",
            [],
        )?)
    })
    .unwrap();
    let (_, other) = call(&s, false, &format!("/api/ledger/l-{l}/unknown")).await;
    assert_eq!(other["messages"][1]["gmail"], Value::Null);
    assert_eq!(other["messages"][1]["outlook"], "https://outlook.example/2");
    assert_eq!(other["messages"][0]["outlook"], Value::Null);
    // Outlook does not have a mail that is gone, so its address finds nothing.
    let gone = |at: &str| {
        let sql = format!("UPDATE message SET gone_at = {at} WHERE id = 2");
        s.write(|tx| Ok(tx.execute(&sql, [])?)).unwrap();
    };
    gone("1");
    let (_, after) = call(&s, false, &format!("/api/ledger/l-{l}/unknown")).await;
    assert_eq!(after["messages"][1]["gone"], true);
    assert_eq!(after["messages"][1]["outlook"], Value::Null);
    gone("NULL");

    let (_, first) = call(&s, false, &format!("/api/ledger/l-{l}/unknown?limit=1")).await;
    assert_eq!(ids(&first), ["m-1"]);
    assert_eq!(first["next"], "m-1");
    let (_, second) = call(
        &s,
        false,
        &format!("/api/ledger/l-{l}/unknown?limit=1&after=m-1"),
    )
    .await;
    assert_eq!(ids(&second), ["m-2"]);
    assert_eq!(second["next"], Value::Null);

    let ok = archived(&s, "person", &[3], PERSON);
    let (code, none) = call(&s, false, &format!("/api/ledger/l-{ok}/unknown")).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(none, json!({"messages": [], "next": null}));

    let (code, _) = call(&s, false, &format!("/api/ledger/l-{l}/unknown?after=x-1")).await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
    let (code, _) = call(&s, false, &format!("/api/ledger/l-{l}/unknown?limit=0")).await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
    let (code, _) = call(&s, false, "/api/ledger/l-999/unknown").await;
    assert_eq!(code, StatusCode::NOT_FOUND);
}

/// Card R6-42: the undo of one message, what the entry and its messages say
/// before, during and after it, and the same press again.
#[tokio::test]
async fn an_undo_of_one_message_keeps_the_others() {
    let dir = temp("part");
    let s = store(&dir);
    let l = archived(&s, "person", &[1, 2, 3], PERSON);
    let undo = format!("/api/ledger/l-{l}/undo");
    let states = |p: &Value| -> Vec<(String, bool)> {
        p["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| {
                let state = m["state"].as_str().unwrap().to_string();
                (state, m["can_undo"].as_bool().unwrap())
            })
            .collect()
    };
    let of = |v: &[(&str, bool)]| -> Vec<(String, bool)> {
        v.iter().map(|(s, c)| (s.to_string(), *c)).collect()
    };
    let list = format!("/api/ledger/l-{l}/messages");
    let (code, p) = call(&s, false, &list).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(states(&p), of(&[("changed", true); 3]));
    assert_eq!(p["messages"][0]["id"], "m-1");
    assert_eq!(p["messages"][0]["subject"], "Hi");
    assert_eq!(p["messages"][0]["gone"], false);

    let (code, e) = call_body(&s, true, &undo, r#"{"messages":["m-2"]}"#).await;
    assert_eq!(code, StatusCode::OK, "{e}");
    assert_eq!((&e["undo_open"], &e["returned"]), (&json!(true), &json!(0)));
    // Two messages are free, so the entry can still start an undo.
    assert_eq!(e["can_undo"], true);
    let (_, p) = call(&s, false, &list).await;
    assert_eq!(
        states(&p),
        of(&[("changed", true), ("returning", false), ("changed", true)])
    );

    // The measure counts the undo when the mail is back, not before.
    assert_eq!(undo_measure(&s).await, json!({"applied": 1, "undone": 0}));
    let u = undo_applied(&s, l, &[(2, true, None)]);
    assert_eq!(undo_measure(&s).await, json!({"applied": 1, "undone": 1}));
    let (_, p) = call(&s, false, &list).await;
    assert_eq!(
        states(&p),
        of(&[("changed", true), ("back", false), ("changed", true)])
    );
    // The same press again gives the entry, and writes nothing.
    let count = || {
        s.read(|c| Ok(c.query_row("SELECT count(*) FROM changeset", [], |r| r.get::<_, i64>(0))?))
            .unwrap()
    };
    let n = count();
    let (code, e) = call_body(&s, true, &undo, r#"{"messages":["m-2"]}"#).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(
        (&e["returned"], &e["changed"], &e["can_undo"], &e["state"]),
        (&json!(1), &json!(3), &json!(true), &json!("applied"))
    );
    assert_eq!(count(), n);
    let (_, p) = call(&s, false, "/api/ledger").await;
    let part = &p["entries"][0];
    assert_eq!(part["id"], format!("l-{u}"));
    assert_eq!((&part["tried"], &part["skipped"]), (&json!(1), &json!(0)));

    // A page ends at `limit`, and `after` starts the next one.
    let (_, one) = call(&s, false, &format!("{list}?limit=2")).await;
    assert_eq!(one["next"], "m-2");
    let (_, two) = call(&s, false, &format!("{list}?limit=2&after=m-2")).await;
    assert_eq!(two["messages"][0]["id"], "m-3");
    assert_eq!(two["next"], Value::Null);

    // The undo of the entry takes the rest. Then no message is free.
    call_body(&s, true, &undo, r#"{"messages":["m-1"]}"#).await;
    let (code, e) = call(&s, true, &undo).await;
    assert_eq!((code, &e["can_undo"]), (StatusCode::OK, &json!(false)));
    let (_, p) = call(&s, false, &list).await;
    assert_eq!(
        states(&p),
        of(&[("returning", false), ("back", false), ("returning", false)])
    );
    assert_eq!(call(&s, true, &undo).await.0, StatusCode::CONFLICT);
}

async fn undo_measure(s: &Arc<Store>) -> Value {
    call(s, false, "/api/measures").await.1["undo"].clone()
}

/// A failed entry is in the undo measure once a mail of it is back.
#[tokio::test]
async fn an_undo_of_one_message_of_a_failed_entry_is_in_the_measure() {
    let dir = temp("part-failed");
    let s = store(&dir);
    let l = unconfirmed(&s, &[1], &[2, 3]);
    let undo = format!("/api/ledger/l-{l}/undo");
    let (code, e) = call_body(&s, true, &undo, r#"{"messages":["m-2"]}"#).await;
    assert_eq!(code, StatusCode::OK, "{e}");
    assert_eq!(undo_measure(&s).await, json!({"applied": 0, "undone": 0}));
    undo_applied(&s, l, &[(2, true, None)]);
    let (_, e) = call(&s, false, &format!("/api/ledger/l-{l}")).await;
    assert_eq!(e["state"], "failed");
    assert_eq!(undo_measure(&s).await, json!({"applied": 1, "undone": 1}));
}

/// A wrong body is a 400, and never the undo of the whole entry. A message
/// that the entry did not change, or that is gone, is a 409.
#[tokio::test]
async fn a_wrong_part_never_undoes_the_entry() {
    let dir = temp("part-wrong");
    let s = store(&dir);
    let l = archived(&s, "person", &[1, 2], PERSON);
    let undo = format!("/api/ledger/l-{l}/undo");
    s.write(|tx| {
        tx.execute("UPDATE message SET gone_at = 1 WHERE id = 2", [])?;
        Ok(())
    })
    .unwrap();
    let many: Vec<String> = (1..=201).map(|m| format!("m-{m}")).collect();
    let many = json!({ "messages": many }).to_string();
    let long = format!(r#"{{"messages":["{}"]}}"#, "m".repeat(9000));
    for (body, want) in [
        (r#"{"messages":[]}"#, 400),
        (r#"{"messages":null}"#, 400),
        (r#"{"message":["m-1"]}"#, 400),
        (r#"{"messages":["m-1"],"all":true}"#, 400),
        (r#"{"messages":["1"]}"#, 400),
        (r#"{"messages":["t-1"]}"#, 400),
        (r#"["m-1"]"#, 400),
        ("null", 400),
        (&many, 400),
        (&long, 400),
        (r#"{"messages":["m-1","m-3"]}"#, 409),
        (r#"{"messages":["m-1","m-2"]}"#, 409),
    ] {
        let (code, v) = call_body(&s, true, &undo, body).await;
        assert_eq!(code.as_u16(), want, "{body:.60}: {v}");
    }
    let (_, p) = call(&s, false, "/api/ledger").await;
    assert_eq!(p["entries"][0]["undo_open"], false);
    let list = format!("/api/ledger/l-{l}/messages");
    let (_, p) = call(&s, false, &list).await;
    assert_eq!(
        p["messages"][1],
        json!({"id": "m-2", "gone": true, "state": "changed", "can_undo": false})
    );
    for (uri, want) in [
        ("/api/ledger/l-99/messages".to_string(), 404),
        ("/api/ledger/x/messages".to_string(), 404),
        (format!("{list}?limit=0"), 400),
        (format!("{list}?after=l-1"), 400),
    ] {
        assert_eq!(call(&s, false, &uri).await.0.as_u16(), want, "{uri}");
    }
    let (code, _) = call_body(&s, true, &undo, "{}").await;
    assert_eq!(code, StatusCode::OK);
}

/// Each way in which a mail is hostile shows in the list of the entry, so
/// the page does not repeat the name that the mail gives itself.
#[tokio::test]
async fn the_mails_of_an_entry_say_which_ones_are_hostile() {
    let dir = temp("hostile-mails");
    let s = store(&dir);
    let l = archived(&s, "person", &[1, 2], PERSON);
    s.put_labels(1, &[("SPAM", "SPAM", "system")]).unwrap();
    let hostile = || async {
        let (_, p) = call(&s, false, &format!("/api/ledger/l-{l}/messages")).await;
        [
            p["messages"][0]["hostile"].clone(),
            p["messages"][1]["hostile"].clone(),
        ]
    };
    assert_eq!(hostile().await, [json!(false), json!(false)]);
    for (set, clear) in HOSTILE {
        s.write(|tx| Ok(tx.execute_batch(set)?)).unwrap();
        assert_eq!(hostile().await, [json!(true), json!(false)], "{set}");
        s.write(|tx| Ok(tx.execute_batch(clear)?)).unwrap();
        assert_eq!(hostile().await, [json!(false), json!(false)], "{clear}");
    }
}

/// An action that a rule decided names its entry of the ledger, so the page
/// of handled actions can open the change (card R6-39).
#[tokio::test]
async fn a_handled_action_names_its_entry() {
    let dir = temp("handled-entry");
    let s = store(&dir);
    archived(&s, "person", &[3], PERSON);
    let l = archived(&s, "agent", &[1, 2], RULE);
    let (code, p) = call(&s, false, "/api/handled").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(p["count"], 1);
    assert_eq!(p["actions"][0]["ledger"], format!("l-{l}"));
    assert_eq!(p["actions"][0]["messages"], 2);
    assert_eq!(p["actions"][0]["items"], 0);
    assert_eq!(p["actions"][0]["title"], Value::Null);
}

/// `handled.today` of the brief is the count of the mails that a rule
/// changed today, in the time zone of the owner. A mail that waits, that did
/// not change or that an undo brought back is not in it, and a mail with two
/// changes counts once (issue #1315).
#[tokio::test]
async fn the_brief_counts_the_mails_that_the_rules_changed_today() {
    let dir = temp("handled-today");
    let s = store(&dir);
    let today = |now: i64| {
        let b = iris_api::brief(&s, now).unwrap();
        serde_json::to_value(&b.handled).unwrap()["today"].clone()
    };
    let sql = |sql: &str| s.write(|tx| Ok(tx.execute_batch(sql)?)).unwrap();
    assert_eq!(today(NOW), 0);
    // The person decided it, so it is not the work of a rule.
    archived(&s, "person", &[3], PERSON);
    assert_eq!(today(NOW), 0);
    // Two changes of message 1 are one mail.
    let l = archived(&s, "agent", &[1, 2], RULE);
    archived(&s, "agent", &[1], RULE);
    assert_eq!(today(NOW), 2);
    // Kyiv is at UTC+2: its day is from 22:00 to 22:00 UTC. NOW is 00:00 UTC.
    // Each change is of the day in which it started, also when it ends after midnight.
    sql("INSERT OR REPLACE INTO owner_setting(id, time_zone) VALUES (1, 'Europe/Kyiv')");
    let hour = 3_600_000;
    assert_eq!(today(NOW + 22 * hour - 1), 2);
    assert_eq!(today(NOW + 22 * hour), 0);
    // An undo brings message 2 back.
    let (code, _) = call(&s, true, &format!("/api/ledger/l-{l}/undo")).await;
    assert_eq!(code, StatusCode::OK);
    undo_applied(&s, l, &[(1, false, Some("skipped")), (2, true, None)]);
    assert_eq!(today(NOW), 1);
    // A change that failed for message 2 and not for message 3.
    let l = unconfirmed(&s, &[2], &[3]);
    assert_eq!(today(NOW), 1);
    sql(&format!(
        "DROP TRIGGER action_decision;
         UPDATE changeset_action SET {RULE}
         WHERE id = (SELECT action_id FROM ledger WHERE id = {l})"
    ));
    assert_eq!(today(NOW), 2);
    // An approved change that waits is in `count`, and it changed nothing.
    let before = iris_api::brief(&s, NOW).unwrap().handled.count;
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO changeset(author_kind, created_at) VALUES ('person', 0);
             INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
             VALUES (last_insert_rowid(), 1, 1, 'archive', '{\"messages\":[\"m-2\"]}', '{}');
             INSERT INTO action_message(action_id, message_id) VALUES (last_insert_rowid(), 2);",
        )?;
        let a: i64 = tx.query_row("SELECT max(id) FROM changeset_action", [], |r| r.get(0))?;
        let (_, h) = iris_changeset::hash(tx, a).unwrap();
        tx.execute(
            "UPDATE changeset_action SET hash = ?2 WHERE id = ?1",
            params![a, h],
        )?;
        tx.execute(
            "UPDATE changeset SET why = 'Tidy up.', submitted_at = ?1 WHERE submitted_at IS NULL",
            [NOW],
        )?;
        tx.execute(
            &format!("UPDATE changeset_action SET state = 'approved', {RULE} WHERE id = ?1"),
            [a],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(iris_api::brief(&s, NOW).unwrap().handled.count, before + 1);
    assert_eq!(today(NOW), 2);
    // The clock of the computer was wrong for the newest entry (message 3): the
    // IDs are not in the order of time.
    for wrong in [-72 * hour, 72 * hour] {
        sql(&format!(
            "DROP TRIGGER IF EXISTS ledger_change;
             UPDATE ledger SET at = {} WHERE id = {l}",
            NOW + wrong
        ));
        assert_eq!(today(NOW), 1);
        assert_eq!(today(NOW + wrong), 1);
    }
}
