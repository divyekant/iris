//! The write view of the web client (docs/specs/2026-11-17-write.md):
//! POST /api/write, GET /api/write/{cs} and GET /api/threads/{t}/reply.
//! The apply step is tested in `crates/iris-apply/tests/write.rs`; these
//! tests make the draft row by hand.

use std::path::PathBuf;
use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use iris_api::Auth;
use iris_store::Store;
use serde_json::{json, Value};
use tower::ServiceExt;

const OWNER: &str = "owner@example.com";

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn temp(name: &str) -> TempDir {
    let dir = std::env::temp_dir().join(format!("iris-api-write-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    TempDir(dir)
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// Account a-1, and thread t-1 with two mails from priya: m-1, then m-2
/// (the newest).
fn store(dir: &TempDir) -> Arc<Store> {
    let s = Store::open(&dir.0).unwrap();
    s.add_account("gmail", OWNER).unwrap();
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO thread(account_id, provider_id) VALUES (1, 'th1');
             INSERT INTO message(account_id, thread_id, provider_id, internal_date)
               VALUES (1, 1, 'p1', 1000), (1, 1, 'p2', 2000);
             INSERT INTO header(message_id, from_addr, from_name, to_addrs, subject)
               VALUES (1, 'priya@example.com', 'Priya Shah', 'owner@example.com', 'Q4'),
                      (2, 'priya@example.com', 'Priya Shah', 'owner@example.com', 'Q4');",
        )?;
        Ok(())
    })
    .unwrap();
    Arc::new(s)
}

/// Each message of the test store has raw content, and understanding read
/// its header from it (migration 70): the reply form uses the header. The
/// raw file of each one has no `Reply-To` (issue #1174).
fn read_all(s: &Store) {
    let ids: Vec<i64> = s
        .read(|c| {
            let mut st = c.prepare("SELECT id FROM message")?;
            let v = st
                .query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            Ok(v)
        })
        .unwrap();
    let raw: Vec<(i64, String)> = ids
        .into_iter()
        .map(|id| {
            let mail = format!("Message-ID: <{id}@test>\r\nSubject: Q4\r\n\r\nHi\r\n");
            (id, s.put_content(mail.as_bytes()).unwrap())
        })
        .collect();
    s.write(|tx| {
        tx.execute_batch("CREATE TEMP TABLE raw(id INTEGER PRIMARY KEY, sha TEXT)")?;
        for (id, sha) in &raw {
            tx.execute("INSERT INTO raw VALUES (?1, ?2)", rusqlite::params![id, sha])?;
        }
        tx.execute_batch(
            "CREATE TEMP TABLE was AS SELECT id, understood_at FROM message m
               WHERE content_sha256 IS NULL AND EXISTS (SELECT 1 FROM header h WHERE h.message_id = m.id)
                 AND NOT EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
                                 WHERE ml.message_id = m.id AND l.provider_id = 'DRAFT');
             CREATE TEMP TABLE checks AS SELECT message_id FROM link_check;
             UPDATE message SET fetched_at = 1, content_sha256 = (SELECT sha FROM raw WHERE raw.id = message.id)
               WHERE id IN (SELECT id FROM was);
             DROP TABLE raw;
             -- The test state stays: the same link checks and understanding.
             DELETE FROM link_check WHERE message_id IN (SELECT id FROM was)
               AND message_id NOT IN (SELECT message_id FROM checks);
             DROP TABLE checks;
             UPDATE message SET understood_at = (SELECT understood_at FROM was WHERE was.id = message.id)
               WHERE id IN (SELECT id FROM was);
             DROP TABLE was;
             UPDATE header SET content_sha256 =
               (SELECT content_sha256 FROM message WHERE id = header.message_id);",
        )?;
        Ok(())
    })
    .unwrap();
}

async fn call(
    store: &Arc<Store>,
    method: &str,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let mut req = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", "127.0.0.1:4800")
        .header("authorization", auth.bearer());
    if body.is_some() {
        req = req.header("content-type", "application/json");
    }
    let req = req
        .body(body.map_or_else(Body::empty, |b| Body::from(b.to_string())))
        .unwrap();
    let res = iris_api::router(store.clone(), auth)
        .oneshot(req)
        .await
        .unwrap();
    let code = res.status();
    let body = to_bytes(res.into_body(), 1 << 20).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn new_mail(key: &str, flags: Value) -> Value {
    json!({"account": "a-1", "to": ["priya@example.com"], "cc": [], "subject": "Q4",
           "body": "Hi.\n", "key": key, "flags": flags})
}

const KEY: &str = "0123456789abcdef-1";

fn count(s: &Store, sql: &str) -> i64 {
    s.read(|c| Ok(c.query_row(sql, [], |r| r.get(0))?)).unwrap()
}

/// The draft row that the apply makes for the `draft` action of the mark.
fn made(s: &Store) {
    s.write(|tx| {
        let action: i64 = tx.query_row("SELECT action_id FROM write_send", [], |r| r.get(0))?;
        let c = iris_compose::Content {
            to: vec!["priya@example.com".into()],
            cc: vec![],
            subject: "Q4".into(),
            body: "Hi.\n".into(),
            ..Default::default()
        }
        .check()
        .unwrap();
        let raw = iris_compose::compose(OWNER, "iris.1@example.com", &c, None, 1);
        tx.execute(
            "INSERT INTO draft(account_id, provider_id, message_id_hdr, content, hash, raw,
                               action_id, created_at, updated_at)
             VALUES (1, 'r1', 'iris.1@example.com', ?3, ?1, ?2, ?4, 0, 0)",
            rusqlite::params![
                iris_compose::hash(&c, None),
                raw,
                json!({"content": c, "reply": null}).to_string(),
                action
            ],
        )?;
        // The ledger entry of the create: the send of the mark binds to its
        // hash (draft change spec, section 2).
        let ops = serde_json::json!({"call": "drafts.create", "message_id": "iris.1@example.com",
                                     "date": 1, "hash": iris_compose::hash(&c, None), "thread": null});
        tx.execute(
            "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
             VALUES (?1, 1, ?2, 'writing', 'none', 0)",
            rusqlite::params![action, ops.to_string()],
        )?;
        tx.execute("UPDATE ledger SET call = 1 WHERE action_id = ?1", [action])?;
        tx.execute("UPDATE ledger SET state = 'applied' WHERE action_id = ?1", [action])?;
        Ok(())
    })
    .unwrap();
}

/// A press with the warnings that the engine names writes the mail; the
/// state goes from saving to waiting. A press with other warnings gets 409
/// and the warnings, and writes nothing.
#[tokio::test]
async fn a_press_writes_the_mail_after_its_warnings() {
    let dir = temp("press");
    let s = store(&dir);
    let (code, v) = call(&s, "POST", "/api/write", Some(new_mail(KEY, json!([])))).await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["flags"], json!(["new_recipient"]));
    assert_eq!(v["error"], "Look at the warnings, then press Send again.");
    assert_eq!(v["new_recipients"], new_mail(KEY, json!([]))["to"]);
    assert_eq!(v["alike"], json!([]));
    assert_eq!(count(&s, "SELECT count(*) FROM changeset"), 0);
    let (code, v) = call(
        &s,
        "POST",
        "/api/write",
        Some(new_mail(KEY, v["flags"].clone())),
    )
    .await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    let cs = v["write"].as_str().unwrap().to_string();
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(st, json!({"state": "saving"}));
    made(&s);
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(
        st,
        json!({"state": "saving"}),
        "the draft exists, step 2a did not run"
    );
    // The page of the draft knows the press too, and what to withdraw.
    let (_, d) = call(&s, "GET", "/api/drafts/d-1", None).await;
    assert_eq!(d["send"], json!({"state": "saving", "write": cs}), "{d}");
    assert_eq!(d["change"], Value::Null, "{d}");
    iris_changeset::send_written(&s, 1, &now).unwrap();
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(st["state"], "waiting", "{st}");
    assert_eq!(st["draft"], "d-1");
    assert_eq!(st["sending"], false);
    assert_eq!(st["leaves_at"], Value::Null);
    assert_eq!(st["bcc_check"], Value::Null);
    // A send with Bcc says that it waits for the Bcc gate of its provider.
    s.write(|tx| {
        let c = json!({"content": {"to": ["priya@example.com"], "cc": [], "bcc": ["sam@example.org"],
                                   "subject": "Q4", "body": "Hi.\n"}, "reply": null});
        tx.execute("UPDATE draft SET content = ?1 WHERE id = 1", [c.to_string()])?;
        tx.execute("UPDATE send_switch SET on_at = 0 WHERE id = 1", [])?;
        Ok(())
    })
    .unwrap();
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(
        (&st["state"], &st["bcc_check"]),
        (&json!("waiting"), &json!("gmail")),
        "{st}"
    );
    // The cancel of the outbox stops the write.
    let (code, _) = call(&s, "POST", "/api/outbox/d-1/cancel", None).await;
    assert_eq!(code, StatusCode::OK);
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(
        st,
        json!({"state": "stopped", "reason": "Cancelled in the outbox.", "draft": "d-1",
               "change": "update"})
    );
}

/// A press on a reply to an address that looks like the one of the
/// conversation: the 409 names both (issue 1261).
#[tokio::test]
async fn a_press_names_the_address_that_a_new_one_looks_like() {
    let dir = temp("alike");
    let s = store(&dir);
    read_all(&s);
    let reply = json!({"thread": "t-1", "parent": "m-2", "to": ["pryia@example.com"], "cc": [],
                       "body": "Hi.\n", "key": KEY, "flags": []});
    let (code, v) = call(&s, "POST", "/api/write", Some(reply)).await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["flags"], json!(["new_recipient"]));
    assert_eq!(
        v["alike"],
        json!([{"address": "pryia@example.com", "like": "priya@example.com"}])
    );
}

/// A second try of one press gets 200 and the same write. The same key
/// with another mail gets 409.
#[tokio::test]
async fn a_second_try_finds_the_first_write() {
    let dir = temp("again");
    let s = store(&dir);
    let body = new_mail(KEY, json!(["new_recipient"]));
    let (code, first) = call(&s, "POST", "/api/write", Some(body.clone())).await;
    assert_eq!(code, StatusCode::CREATED);
    let (code, second) = call(&s, "POST", "/api/write", Some(body.clone())).await;
    assert_eq!((code, &second), (StatusCode::OK, &first));
    let mut other = body;
    other["body"] = json!("Other.\n");
    let (code, v) = call(&s, "POST", "/api/write", Some(other)).await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert_eq!(v["error"], "This key belongs to another mail.");
    assert_eq!(count(&s, "SELECT count(*) FROM write_send"), 1);
}

/// A withdraw before the draft stops the write.
#[tokio::test]
async fn a_withdraw_stops_the_write() {
    let dir = temp("withdraw");
    let s = store(&dir);
    let (_, v) = call(
        &s,
        "POST",
        "/api/write",
        Some(new_mail(KEY, json!(["new_recipient"]))),
    )
    .await;
    let cs = v["write"].as_str().unwrap().to_string();
    let (code, _) = call(&s, "POST", &format!("/api/changesets/{cs}/withdraw"), None).await;
    assert_eq!(code, StatusCode::OK);
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(
        st,
        json!({"state": "stopped", "reason": "You stopped this mail.", "draft": null})
    );
}

/// Step 2a runs after the last read of the client (`saving`) and before
/// the withdraw: the withdraw stops the send too (spec section 4).
#[tokio::test]
async fn a_withdraw_after_step_2a_stops_the_send() {
    let dir = temp("withdraw-2a");
    let s = store(&dir);
    let (_, v) = call(
        &s,
        "POST",
        "/api/write",
        Some(new_mail(KEY, json!(["new_recipient"]))),
    )
    .await;
    let cs = v["write"].as_str().unwrap().to_string();
    made(&s);
    assert_eq!(iris_changeset::send_written(&s, 1, &now).unwrap(), 1);
    let (code, _) = call(&s, "POST", &format!("/api/changesets/{cs}/withdraw"), None).await;
    assert_eq!(code, StatusCode::OK);
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(st["state"], "stopped");
    assert_eq!(
        st["reason"],
        "You stopped this mail. The draft stays in your Gmail drafts."
    );
    assert_eq!(
        count(
            &s,
            "SELECT count(*) FROM changeset_action WHERE verb = 'send' AND state = 'cancelled'"
        ),
        1
    );
}

/// Bodies that are not valid get 400 and write nothing.
#[tokio::test]
async fn a_body_that_is_not_valid_writes_nothing() {
    let dir = temp("bad");
    let s = store(&dir);
    let base = new_mail(KEY, json!(["new_recipient"]));
    let mut cases = vec![];
    let mut v = base.clone();
    v["key"] = json!("short");
    cases.push(v);
    let mut v = base.clone();
    v["key"] = json!("0123456789abcdef!!");
    cases.push(v);
    let mut v = base.clone();
    v["thread"] = json!("t-1");
    cases.push(v);
    let mut v = base.clone();
    v.as_object_mut().unwrap().remove("account");
    cases.push(v);
    let mut v = base.clone();
    v.as_object_mut().unwrap().remove("subject");
    cases.push(v);
    let mut v = base.clone();
    v["to"] = json!(["not an address"]);
    cases.push(v);
    let mut v = base.clone();
    v["extra"] = json!(1);
    cases.push(v);
    // No mail with no text (issue 741).
    for body in ["", " \n\t\r\n"] {
        let mut v = base.clone();
        v["body"] = json!(body);
        cases.push(v);
    }
    let mut v = base.clone();
    v["account"] = json!("a-9");
    cases.push(v);
    // Target IDs that are not IDs of their kind (issue #499).
    for bad in [
        "bad",
        "",
        "a-",
        "a-x",
        "a-0",
        "a--1",
        "t-1",
        "m-1",
        "cs-1",
        "a-1 ",
        " a-1",
        "a-99999999999999999999",
    ] {
        let mut v = base.clone();
        v["account"] = json!(bad);
        cases.push(v);
    }
    for bad in [
        "bad",
        "",
        "t-",
        "t-x",
        "t-0",
        "a-1",
        "m-1",
        "t-1x",
        "t-99999999999999999999",
    ] {
        let mut v = base.clone();
        v.as_object_mut().unwrap().remove("account");
        v.as_object_mut().unwrap().remove("subject");
        v["thread"] = json!(bad);
        v["parent"] = json!("m-2");
        cases.push(v);
    }
    for body in cases {
        let (code, v) = call(&s, "POST", "/api/write", Some(body.clone())).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{body} gave {v}");
    }
    assert_eq!(count(&s, "SELECT count(*) FROM changeset"), 0);
}

/// The reply form names the newest mail and its sender. A press with an
/// older parent gets 409 and writes nothing.
#[tokio::test]
async fn a_reply_names_the_newest_mail() {
    let dir = temp("reply");
    let s = store(&dir);
    read_all(&s);
    let (code, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["account"], "a-1");
    assert_eq!(v["parent"]["id"], "m-2");
    assert_eq!(v["to"], json!(["priya@example.com"]));
    assert_eq!(v["subject"], "Re: Q4");
    // Each mail says who sent it: a company gets a square face (issue #1402).
    let kind =
        |v: &Value| v["conversation"].as_array().unwrap().last().unwrap()["sender_kind"].clone();
    assert_eq!(kind(&v), "stranger");
    let write = |sql: &str| s.write(|tx| Ok(tx.execute(sql, [])?)).unwrap();
    write("INSERT INTO sender(address, kind) VALUES ('priya@example.com', 'service')");
    write("UPDATE header SET date = 4000000000000");
    let (_, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(kind(&v), "service");
    write("DELETE FROM sender");
    // The sender chooses `date`, so each mail also says when it came (issue #1372).
    let mail = v["conversation"].as_array().unwrap().last().unwrap();
    let (_, one) = call(&s, "GET", "/api/messages/m-2", None).await;
    assert_eq!(mail["date"], "2096-10-02T07:06:40Z");
    assert!(mail["received"].is_string());
    assert_eq!(mail["received"], one["received"]);
    let reply = |parent: &str| {
        json!({"thread": "t-1", "parent": parent, "to": ["priya@example.com"], "cc": [],
               "body": "Yes.\n", "key": KEY, "flags": ["new_recipient", "first_contact"]})
    };
    let (code, v) = call(&s, "POST", "/api/write", Some(reply("m-1"))).await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(
        v["error"],
        "A new mail came into this thread. Read it, then send again."
    );
    assert_eq!(count(&s, "SELECT count(*) FROM changeset"), 0);
    let (code, v) = call(&s, "POST", "/api/write", Some(reply("m-2"))).await;
    // The flags of a reply are the engine's: the client shows the 409 list.
    let v = if code == StatusCode::CONFLICT {
        let mut b = reply("m-2");
        b["flags"] = v["flags"].clone();
        call(&s, "POST", "/api/write", Some(b)).await.1
    } else {
        v
    };
    assert!(v["write"].is_string(), "{v}");
    // A thread with no mail, and a thread that does not exist.
    read_all(&s);
    let (code, _) = call(&s, "GET", "/api/threads/t-9/reply", None).await;
    assert_eq!(code, StatusCode::NOT_FOUND);
    s.write(|tx| {
        Ok(tx.execute(
            "INSERT INTO thread(account_id, provider_id) VALUES (1, 'th2')",
            [],
        )?)
    })
    .unwrap();
    read_all(&s);
    let (code, _) = call(&s, "GET", "/api/threads/t-2/reply", None).await;
    assert_eq!(code, StatusCode::CONFLICT);
}

/// The reply goes to the `Reply-To` addresses of the parent, else to its
/// `From` address (issue #455). `all` gives the other people of the parent
/// for reply all: each address once, never the account or an address of
/// `to`, and only addresses that pass the address check. For a parent of
/// the person, `to` is its `To` list and `all` its `Cc` list.
#[tokio::test]
async fn a_reply_goes_to_reply_to_and_offers_the_others() {
    let dir = temp("reply-all");
    let s = store(&dir);
    let set = |sql: &str| s.write(|tx| Ok(tx.execute_batch(sql)?)).unwrap();
    set("UPDATE header SET reply_to = 'list@example.org',
           to_addrs = 'owner@example.com,sam@example.com',
           cc_addrs = 'Ana <ANA@example.com>, priya@example.com, not an address, sam@example.com'
         WHERE message_id = 2");
    read_all(&s);
    let (code, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["to"], json!(["list@example.org"]));
    assert_eq!(v["cc"], json!([]));
    let all: Vec<String> = serde_json::from_value(v["all"].clone()).unwrap();
    assert_eq!(
        all.iter().map(|a| a.to_lowercase()).collect::<Vec<_>>(),
        ["priya@example.com", "sam@example.com", "ana@example.com"]
    );
    // No Reply-To: the From address, which `all` then leaves out.
    set("UPDATE header SET reply_to = NULL WHERE message_id = 2");
    read_all(&s);
    let (_, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(v["to"], json!(["priya@example.com"]));
    let all: Vec<String> = serde_json::from_value(v["all"].clone()).unwrap();
    assert_eq!(
        all.iter().map(|a| a.to_lowercase()).collect::<Vec<_>>(),
        ["sam@example.com", "ana@example.com"]
    );
    // A Reply-To that is not an address counts as none.
    set("UPDATE header SET reply_to = 'not an address' WHERE message_id = 2");
    read_all(&s);
    let (_, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(v["to"], json!(["priya@example.com"]));
    // The person wrote the parent: its To list, and its Cc list for all.
    // Its Reply-To is the person's own and does not count.
    set("INSERT INTO label(account_id, provider_id, name, kind) VALUES (1, 'SENT', 'SENT', 'system');
         INSERT INTO message_label(message_id, label_id) SELECT 2, id FROM label WHERE provider_id = 'SENT';
         UPDATE header SET reply_to = 'owner@example.com', to_addrs = 'sam@example.com'
         WHERE message_id = 2");
    read_all(&s);
    let (_, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(v["to"], json!(["sam@example.com"]));
    let all: Vec<String> = serde_json::from_value(v["all"].clone()).unwrap();
    assert_eq!(
        all.iter().map(|a| a.to_lowercase()).collect::<Vec<_>>(),
        ["ana@example.com", "priya@example.com"]
    );
}

/// Issue #1131: a header row of an older build has no `reply_to`. The
/// reply form reads the `Reply-To` from the head of the raw content.
#[tokio::test]
async fn a_reply_to_old_mail_reads_reply_to_from_the_raw_content() {
    let dir = temp("reply-old");
    let s = store(&dir);
    let sha = s
        .put_content(
            b"From: Priya Shah <priya@example.com>\r\nReply-To: List <LIST@example.org>, b@example.org\r\n\
              To: owner@example.com\r\nSubject: Q4\r\n\r\nHi\r\n",
        )
        .unwrap();
    s.write(|tx| {
        Ok(tx.execute(
            "UPDATE message SET content_sha256 = ?1, fetched_at = 1 WHERE id = 2",
            [&sha],
        )?)
    })
    .unwrap();
    read_all(&s);
    let (code, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["to"], json!(["list@example.org", "b@example.org"]));
    // A value in the row wins: the raw content is not read.
    s.write(|tx| {
        Ok(tx.execute_batch("UPDATE header SET reply_to = 'x@example.org' WHERE message_id = 2")?)
    })
    .unwrap();
    let (_, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(v["to"], json!(["x@example.org"]));
    // A mail that waits for a new fetch gives no reply address, with and
    // without a value in the row.
    for (sql, want) in [
        ("message SET fetched_at = NULL", StatusCode::CONFLICT),
        ("header SET reply_to = NULL", StatusCode::CONFLICT),
        ("message SET fetched_at = 1", StatusCode::OK),
    ] {
        let id = ["id", "message_id"][usize::from(sql.starts_with("header"))];
        let sql = format!("UPDATE {sql} WHERE {id} = 2");
        s.write(|tx| Ok(tx.execute_batch(&sql)?)).unwrap();
        let (code, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
        assert_eq!(code, want, "{v}");
    }
    // Issue #1174: with no row value and no readable raw file, the form
    // does not open. It does not give `From` in place of the `Reply-To`.
    std::fs::remove_file(s.content_path(&sha).unwrap()).unwrap();
    let (code, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
}

/// The reply form gives recipients only from a header row of the content
/// of the parent now: after a sync of new content and before understanding
/// reads it, the row is empty or of the old content (migration 70).
#[tokio::test]
async fn a_reply_waits_for_the_read_of_new_content() {
    let dir = temp("reply-new-content");
    let s = store(&dir);
    read_all(&s);
    let set = |sql: &str| s.write(|tx| Ok(tx.execute_batch(sql)?)).unwrap();
    for (sql, code) in [
        (
            "UPDATE message SET content_sha256 = 'b' WHERE id = 2;
          UPDATE header SET content_sha256 = 'a' WHERE message_id = 2",
            StatusCode::CONFLICT,
        ),
        (
            "UPDATE header SET content_sha256 = NULL WHERE message_id = 2",
            StatusCode::CONFLICT,
        ),
        // The raw file 'b' does not exist: a row value of `reply_to`
        // means that the form does not read it.
        (
            "UPDATE header SET content_sha256 = 'b', reply_to = 'priya@example.com'
             WHERE message_id = 2",
            StatusCode::OK,
        ),
        // A message with no raw content: neither row has a hash.
        (
            "UPDATE message SET content_sha256 = NULL WHERE id = 2;
             UPDATE header SET content_sha256 = NULL WHERE message_id = 2",
            StatusCode::CONFLICT,
        ),
        (
            "DELETE FROM header WHERE message_id = 2",
            StatusCode::CONFLICT,
        ),
    ] {
        set(sql);
        let (got, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
        assert_eq!(got, code, "{sql}: {v}");
    }
}

/// A parent with many recipients: reply all lists each one once, in order.
#[tokio::test]
async fn reply_all_lists_a_large_recipient_list_once() {
    let dir = temp("reply-all-large");
    let s = store(&dir);
    let n = 30_000;
    let cc: Vec<String> = (0..n).map(|i| format!("p{i}@example.com")).collect();
    let cc = format!("{},{}", cc.join(","), cc.join(",").to_uppercase());
    s.write(|tx| {
        tx.execute(
            "UPDATE header SET to_addrs = NULL, cc_addrs = ?1 WHERE message_id = 2",
            [cc],
        )?;
        Ok(())
    })
    .unwrap();
    read_all(&s);
    let (code, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(code, StatusCode::OK);
    let all = v["all"].as_array().unwrap();
    assert_eq!(all.len(), n);
    assert_eq!(all[0], "p0@example.com");
    assert_eq!(all[n - 1], format!("p{}@example.com", n - 1));
}

/// The work for the late mails grows with the conversation, not with its square: with 30,000
/// mails, a search of all earlier mails for each mail takes more than 30 seconds.
#[tokio::test]
async fn a_reply_to_a_long_conversation_is_quick() {
    let dir = temp("long");
    let s = store(&dir);
    let sha = s.put_content(b"Subject: Q4\r\n\r\nHi\r\n").unwrap();
    s.write(|tx| {
        tx.execute(
            "WITH RECURSIVE n(n) AS (VALUES (1000) UNION ALL SELECT n + 1 FROM n WHERE n < 31000)
             INSERT INTO message(id, account_id, thread_id, provider_id, internal_date, fetched_at,
                                 content_sha256)
               SELECT n, 1, 1, 'q' || n, 1000000000 + n, 1, ?1 FROM n",
            [&sha],
        )?;
        tx.execute(
            "INSERT INTO header(message_id, from_addr, message_id_hdr, content_sha256)
               SELECT id, 'priya@example.com', '<' || id || '>', ?1 FROM message WHERE id >= 1000",
            [&sha],
        )?;
        tx.execute_batch(
            "UPDATE account SET mirror_ready_at = 1;
             UPDATE first_copy SET last_row = 0;
             UPDATE message SET internal_date = 1000000000 WHERE id = 20000",
        )?;
        Ok(())
    })
    .unwrap();
    let start = std::time::Instant::now();
    let (code, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    let took = start.elapsed();
    let mails = v["conversation"].as_array().unwrap();
    let late: Vec<&Value> = mails.iter().filter(|m| m["late"] == true).collect();
    assert_eq!((late.len(), mails.len()), (1, 21));
    assert_eq!(late[0]["id"], "m-20000");
    assert!(took.as_secs() < 15, "{took:?}");
}

/// Issue #1367: a mail that comes late has an old date, so it is not one of the newest
/// mails of a long conversation. The answer has it, with `late`.
#[tokio::test]
async fn a_reply_shows_a_mail_that_came_late() {
    let dir = temp("late");
    let s = store(&dir);
    let add = |date: i64, label: Option<&str>, fetched: i64| {
        s.write(|tx| {
            let n: i64 = tx.query_row("SELECT max(id) + 1 FROM message", [], |r| r.get(0))?;
            tx.execute(
                "INSERT INTO message(id, account_id, thread_id, provider_id, internal_date, fetched_at)
                 VALUES (?1, 1, 1, 'q' || ?1, ?2, ?3)",
                [n, date, fetched],
            )?;
            tx.execute(
                "INSERT INTO header(message_id, from_addr) VALUES (?1, 'priya@example.com')",
                [n],
            )?;
            if let Some(label) = label {
                tx.execute(
                    "INSERT INTO message_label(message_id, label_id)
                     SELECT ?1, id FROM label WHERE provider_id = ?2",
                    rusqlite::params![n, label],
                )?;
            }
            Ok(n)
        })
        .unwrap()
    };
    let sql = |sql: &str| {
        s.write(|tx| Ok(tx.execute_batch(sql)?)).unwrap();
    };
    sql("INSERT INTO label(account_id, provider_id, name, kind)
           VALUES (1, 'SENT', 'Sent', 'system') ON CONFLICT DO NOTHING");
    // The first copy brings the newest mail first.
    let copy: Vec<i64> = (0..30).map(|i| add(90_000 - i * 1000, None, 50)).collect();
    sql("UPDATE account SET mirror_ready_at = 100");
    read_all(&s);
    let read = |since: Option<String>| {
        let s = s.clone();
        async move {
            let q = since.map_or(String::new(), |s| format!("?since={s}"));
            let (code, v) = call(&s, "GET", &format!("/api/threads/t-1/reply{q}"), None).await;
            assert_eq!(code, StatusCode::OK, "{v}");
            let mails = v["conversation"].as_array().unwrap();
            let row = |m: &Value| m["id"].as_str().unwrap()[2..].parse::<i64>().unwrap();
            let ids: Vec<i64> = mails.iter().map(row).collect();
            assert_eq!(v["parent"]["id"], mails.last().unwrap()["id"]);
            // The person did not see a mail whose text is not here yet.
            assert!(mails
                .iter()
                .all(|m| (m["reading"] == true) == m["text"].is_null()));
            let late: Vec<i64> = mails
                .iter()
                .filter(|m| m["late"] == true)
                .map(row)
                .collect();
            (
                ids,
                late,
                v["earlier"].as_i64().unwrap(),
                v["since"].as_str().unwrap().to_string(),
            )
        }
    };
    let (ids, late, earlier, since) = read(None).await;
    let newest: Vec<i64> = copy[..20].iter().rev().copied().collect();
    assert_eq!((ids, late, earlier), (newest.clone(), vec![], 12));
    let first: i64 = s
        .read(|c| {
            Ok(
                c.query_row("SELECT min(id) FROM message WHERE thread_id = 1", [], |r| {
                    r.get(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(since, format!("m-{first}"));
    // Iris loads three old mails of the first copy again: one to repair it, one that was
    // gone, and the last one, that was gone and has no content here. They did not come now.
    sql(&format!(
        "UPDATE message SET gone_at = 150 WHERE id = {};
         UPDATE message SET fetched_at = NULL, content_sha256 = NULL WHERE id = {}",
        copy[26], copy[29]
    ));
    let again = [25, 26, 29].map(|i| iris_store::NewMessage {
        provider_id: format!("q{}", copy[i]),
        thread_provider_id: "th1".into(),
        internal_date: Some(90_000 - i as i64 * 1000),
        fetched_at: Some(200),
        header: iris_store::Header {
            from_addr: Some("priya@example.com".into()),
            ..Default::default()
        },
        ..Default::default()
    });
    assert_eq!(
        s.put_messages(1, &again).unwrap(),
        [copy[25], copy[26], copy[29]]
    );
    read_all(&s);
    assert_eq!(read(None).await.1, [0; 0]);

    // The page is open. A mail with an old date is late.
    // The person knows their own mail. A mail with a new date is one of the newest.
    let old = add(1600, None, 200);
    // The person never answered this conversation, and sees the page for the first time.
    read_all(&s);
    assert_eq!(read(None).await.1, [old]);
    add(1700, Some("SENT"), 200);
    let new = add(95_000, None, 200);
    read_all(&s);
    let (ids, late, earlier, same) = read(Some(since.clone())).await;
    let want: Vec<i64> = [old]
        .into_iter()
        .chain(newest[1..].iter().copied())
        .chain([new])
        .collect();
    assert_eq!((&ids, &late, earlier), (&want, &vec![old], 14));
    assert_eq!(same, since);

    // It stays late when each mail that came before it goes away, and when the cleanup deletes
    // their rows. The first visit still shows it.
    let gone: Vec<(i64, String, i64)> = s
        .read(|c| {
            Ok(c.prepare(
                "SELECT id, provider_id, internal_date FROM message WHERE thread_id = 1 AND id < ?1",
            )?
            .query_map([old], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<Result<_, _>>()?)
        })
        .unwrap();
    sql(&format!(
        "UPDATE message SET gone_at = 250 WHERE thread_id = 1 AND id < {old};
         DELETE FROM item_source WHERE message_id < {old}"
    ));
    assert_eq!(read(None).await.1, [old]);
    let clean = || {
        s.clean_gone(400 + iris_store::GONE_KEEP_MS)
            .unwrap()
            .unwrap()
    };
    assert_eq!(clean().tombstones, gone.len() as u64);
    assert_eq!(read(None).await.1, [old]);
    // They are in the list of the provider again, but their fetch failed, so they have no date.
    sql("INSERT INTO message(id, account_id, thread_id, provider_id)
           SELECT id, account_id, thread_id, provider_id FROM message_past WHERE thread_id = 1");
    assert_eq!(read(None).await.1, [old]);
    // They come back from the provider, each one at its old place, so none of them is late.
    let back = |mails: &[(i64, String, i64)]| {
        let mails: Vec<_> = mails
            .iter()
            .map(|(_, id, date)| iris_store::NewMessage {
                provider_id: id.clone(),
                thread_provider_id: "th1".into(),
                internal_date: Some(*date),
                fetched_at: Some(400),
                header: iris_store::Header {
                    from_addr: Some("priya@example.com".into()),
                    ..Default::default()
                },
                ..Default::default()
            })
            .collect();
        s.put_messages(1, &mails).unwrap()
    };
    let ids: Vec<i64> = gone.iter().map(|m| m.0).collect();
    assert_eq!(back(&gone), ids);
    read_all(&s);
    // Another program moved an old mail in an IMAP mailbox: a new row with the same `Message-ID`.
    // `copy[28]` has the date 62,000.
    let moved = add(62_000, None, 200);
    sql(&format!(
        "UPDATE header SET message_id_hdr = '<x@example.com>' WHERE message_id IN ({moved}, {});
         UPDATE message SET gone_at = 250 WHERE id = {}",
        copy[28], copy[28]
    ));
    read_all(&s);
    assert_eq!(read(None).await.1, [old]);
    // The sender chooses the `Message-ID`. With another date, or while the first mail is still
    // here, these are two mails.
    sql(&format!(
        "UPDATE message SET gone_at = NULL WHERE id = {}",
        copy[28]
    ));
    assert_eq!(read(None).await.1, [old, moved]);
    sql(&format!(
        "UPDATE message SET gone_at = 250 WHERE id = {};
         UPDATE message SET internal_date = 61500 WHERE id = {moved}",
        copy[28]
    ));
    assert_eq!(read(None).await.1, [old, moved]);
    sql(&format!(
        "UPDATE message SET internal_date = 62000 WHERE id = {moved}"
    ));
    assert_eq!(read(None).await.1, [old]);
    sql(&format!(
        "UPDATE header SET message_id_hdr = '<y@example.com>' WHERE message_id = {moved}"
    ));
    assert_eq!(read(None).await.1, [old, moved]);
    sql(&format!(
        "UPDATE message SET gone_at = NULL WHERE id = {};
         UPDATE message SET gone_at = 260 WHERE id = {moved}",
        copy[28]
    ));
    // The person can write their own mail in a program that does not show the late one.
    assert_eq!(read(None).await.1, [old]);
    // The person answered the conversation, then a late mail came. The next page has it, and
    // not the one before the answer.
    let mark = add(1800, None, 200);
    sql(&format!(
        "INSERT INTO item(id, form, account_id, status, doc, created_at, updated_at)
           VALUES (900, 'conversation', 1, 'active', '{{}}', 1, 1);
         INSERT INTO item_source(item_id, message_id, role) VALUES (900, 1, 'origin');
         INSERT INTO later(kind, row_id, until, mark, since) VALUES ('v', 900, '9999-12-31', {mark}, 1)"
    ));
    assert_eq!(read(None).await.1, [0; 0]);
    let after = add(1900, None, 200);
    read_all(&s);
    let (ids, late, ..) = read(None).await;
    assert_eq!((ids[0], late), (after, vec![after]));
    // The first page still has each one that came since it opened.
    assert_eq!(read(Some(since)).await.1, [old, mark, after]);
    // It stays late when each newer mail from before it goes away and 20 others come.
    sql("UPDATE message SET gone_at = 300 WHERE internal_date > 1900");
    for i in 0..20 {
        add(96_000 + i, None, 300);
    }
    read_all(&s);
    let (ids, late, ..) = read(None).await;
    assert_eq!((late, ids.len()), (vec![after], 21));
    assert!(clean().tombstones > 0);
    let (ids, late, ..) = read(None).await;
    assert_eq!((late, ids.len()), (vec![after], 21));
    // A mail in the bin is not in the conversation.
    sql(&format!(
        "INSERT INTO label(account_id, provider_id, name, kind)
           VALUES (1, 'TRASH', 'Bin', 'system') ON CONFLICT DO NOTHING;
         INSERT INTO message_label(message_id, label_id) SELECT {after}, id FROM label WHERE provider_id = 'TRASH'"
    ));
    assert_eq!(read(None).await.1, [0; 0]);
    // Many late mails: the last ones to come are there, and the count has the others.
    let before = read(None).await.2;
    let many: Vec<i64> = (0..103).map(|i| add(2100 + i, None, 200)).collect();
    read_all(&s);
    let (ids, late, earlier, _) = read(None).await;
    assert_eq!((late, ids.len()), (many[3..].to_vec(), 120));
    assert_eq!(earlier, before + 3);
    let (code, _) = call(&s, "GET", "/api/threads/t-1/reply?since=t-1", None).await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
}

/// The start values hold the conversation above the reply form: the newest
/// answerable mails, oldest first, with the parent last, and the count of
/// the older ones. A draft or a mail in the trash is not part of it. The
/// text of a long mail is cut.
#[tokio::test]
async fn a_reply_shows_the_conversation() {
    // `write::CONVERSATION` and `write::MAIL_TEXT` of the API.
    const CONVERSATION: usize = 20;
    const MAIL_TEXT: usize = 4000;
    let dir = temp("talk");
    let s = store(&dir);
    let n = CONVERSATION as i64 + 3;
    let long = "x".repeat(MAIL_TEXT + 5);
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO label(account_id, provider_id, name, kind) VALUES
               (1, 'SENT', 'SENT', 'system'), (1, 'DRAFT', 'DRAFT', 'system'),
               (1, 'TRASH', 'TRASH', 'system'), (1, 'UNSENT', 'UNSENT', 'system'),
               (1, 'SENT_COPY', 'SENT_COPY', 'system');",
        )?;
        // Messages 3 to n: mail of the person (label SENT) with a long text.
        for i in 3..=n {
            tx.execute(
                "INSERT INTO message(account_id, thread_id, provider_id, internal_date)
                   VALUES (1, 1, ?1, ?2)",
                rusqlite::params![format!("p{i}"), i * 1000],
            )?;
            tx.execute(
                "INSERT INTO body(message_id, subject, sender, text) VALUES (?1, 'Re: Q4', 'owner', ?2)",
                rusqlite::params![i, long],
            )?;
            tx.execute(
                "INSERT INTO header(message_id, from_addr, to_addrs, subject)
                   VALUES (?1, 'owner@example.com', 'priya@example.com', 'Re: Q4')",
                [i],
            )?;
            tx.execute(
                "INSERT INTO message_label(message_id, label_id)
                   SELECT ?1, id FROM label WHERE provider_id = 'SENT'",
                [i],
            )?;
        }
        tx.execute("INSERT INTO link_check(message_id) VALUES (?1)", [n])?;
        // A newer draft, a newer mail in the trash, an IMAP draft and a
        // copy in a Sent folder.
        for (i, label) in [
            (n + 1, "DRAFT"),
            (n + 2, "TRASH"),
            (n + 3, "UNSENT"),
            (n + 4, "SENT_COPY"),
        ] {
            tx.execute(
                "INSERT INTO message(account_id, thread_id, provider_id, internal_date)
                   VALUES (1, 1, ?1, ?2)",
                rusqlite::params![format!("p{i}"), i * 1000],
            )?;
            tx.execute(
                "INSERT INTO message_label(message_id, label_id)
                   SELECT ?1, id FROM label WHERE provider_id = ?2",
                rusqlite::params![i, label],
            )?;
        }
        Ok(())
    })
    .unwrap();
    read_all(&s);
    let (code, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    let mails = v["conversation"].as_array().unwrap();
    assert_eq!(mails.len(), CONVERSATION);
    assert_eq!(v["earlier"], n - CONVERSATION as i64);
    let ids: Vec<&str> = mails.iter().map(|m| m["id"].as_str().unwrap()).collect();
    let want: Vec<String> = (n + 1 - CONVERSATION as i64..=n)
        .map(|i| format!("m-{i}"))
        .collect();
    assert_eq!(ids, want);
    assert_eq!(v["parent"]["id"], *ids.last().unwrap());
    let last = mails.last().unwrap();
    assert_eq!(last["you"], true);
    // The parent waits for its link check: it counts as hostile mail.
    assert_eq!(last["hostile"], true);
    assert_eq!(mails[mails.len() - 2]["hostile"], false);
    assert_eq!(last["cut"], true);
    assert_eq!(
        last["text"].as_str().unwrap().chars().count(),
        MAIL_TEXT + 1
    );
    assert_eq!(v["topic"], "Re: Q4");
    // A short thread: the two mails of the fixture, from priya.
    let dir = temp("talk-short");
    let s = store(&dir);
    s.write(|tx| {
        Ok(tx.execute(
            r#"UPDATE message SET hostile = '["link_mismatch"]' WHERE id = 1"#,
            [],
        )?)
    })
    .unwrap();
    read_all(&s);
    let (_, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(v["earlier"], 0);
    assert_eq!(v["conversation"][0]["hostile"], true);
    assert_eq!(v["conversation"][1]["hostile"], false);
    assert_eq!(v["conversation"][0]["id"], "m-1");
    assert_eq!(v["conversation"][1]["id"], "m-2");
    assert_eq!(v["conversation"][1]["you"], false);
    assert_eq!(v["conversation"][1]["from"]["name"], "Priya Shah");
}

/// Add the newest mail of thread 1 (message 3), from `from` to `to`, with
/// the label `SENT` if `sent`.
fn newest(s: &Store, from: &str, to: &str, sent: bool) {
    s.write(|tx| {
        tx.execute(
            "INSERT INTO message(account_id, thread_id, provider_id, internal_date)
               VALUES (1, 1, 'p3', 3000)",
            [],
        )?;
        tx.execute(
            "INSERT INTO header(message_id, from_addr, to_addrs, subject)
               VALUES (3, ?1, ?2, 'Re: Q4')",
            [from, to],
        )?;
        if sent {
            tx.execute_batch(
                "INSERT INTO label(account_id, provider_id, name, kind)
                   VALUES (1, 'SENT', 'SENT', 'system');
                 INSERT INTO message_label(message_id, label_id)
                   SELECT 3, id FROM label WHERE provider_id = 'SENT';",
            )?;
        }
        Ok(())
    })
    .unwrap();
}

/// The person wrote the newest mail (the label `SENT` says so): the reply
/// goes to its recipients. Each entry of the list counts, with a display
/// name, a quoted comma or a comment too; an entry with no address does
/// not.
#[tokio::test]
async fn a_reply_after_your_own_mail_goes_to_its_recipients() {
    let lists = [
        (
            "priya@example.com,bad address,sam@example.com",
            vec!["priya@example.com", "sam@example.com"],
        ),
        (
            "Priya Shah <priya@example.com>, \"Okafor, Sam\" <SAM@example.com>",
            vec!["priya@example.com", "sam@example.com"],
        ),
        (
            "priya@example.com (Priya), <sam@example.com>",
            vec!["priya@example.com", "sam@example.com"],
        ),
        ("", vec![]),
    ];
    for (i, (to, want)) in lists.into_iter().enumerate() {
        let dir = temp(&format!("own-{i}"));
        let s = store(&dir);
        newest(&s, OWNER, to, true);
        read_all(&s);
        let (_, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
        assert_eq!(v["to"], json!(want), "{to}");
        assert_eq!(v["subject"], "Re: Q4");
    }
}

/// For random text in the `To` list of mail of the person, each start
/// address of the reply passes the address check of a draft (R3-01): text
/// that is not a list gives no address that is not valid.
#[tokio::test]
async fn property_each_start_address_is_valid() {
    const SIGNS: &[&str] = &[
        "a",
        "Z",
        "@",
        ".",
        ",",
        ";",
        ":",
        "<",
        ">",
        "(",
        ")",
        "\"",
        " ",
        "é",
        "example.com",
        "b@example.org",
    ];
    let mut x: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut next = |n: usize| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        (x % n as u64) as usize
    };
    let dir = temp("own-any");
    let s = store(&dir);
    newest(&s, OWNER, "", true);
    for _ in 0..300 {
        let n = next(16);
        let text: String = (0..n).map(|_| SIGNS[next(SIGNS.len())]).collect();
        s.write(|tx| {
            Ok(tx.execute(
                "UPDATE header SET to_addrs = ?1 WHERE message_id = 3",
                [&text],
            )?)
        })
        .unwrap();
        read_all(&s);
        let (_, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
        for a in v["to"].as_array().unwrap() {
            let a = a.as_str().unwrap().to_string();
            let c = iris_compose::Content {
                to: vec![a.clone()],
                cc: vec![],
                subject: "s".into(),
                body: "b".into(),
                ..Default::default()
            };
            assert!(c.check().is_ok(), "{text:?} gave {a:?}");
        }
    }
}

/// From can be forged: mail that comes in with the address of the person
/// in From (no label `SENT`) is mail of a stranger. The reply goes to that
/// From address, never to the recipients that the stranger chose.
#[tokio::test]
async fn a_forged_from_does_not_choose_the_recipients() {
    let dir = temp("forged");
    let s = store(&dir);
    newest(&s, OWNER, "victim@example.com, other@example.com", false);
    read_all(&s);
    let (_, v) = call(&s, "GET", "/api/threads/t-1/reply", None).await;
    assert_eq!(v["to"], json!([OWNER]));
}

/// Submit can refuse the send of a press. The page of the draft then says so,
/// as the page of the press does, and it is no plain draft. While another
/// send of the draft can still leave, the page shows that one.
#[tokio::test]
async fn a_draft_shows_the_send_that_can_leave_then_the_one_that_was_refused() {
    use iris_changeset::{ActionId, Author, AuthorKind, Verb};
    let dir = temp("refused");
    let s = store(&dir);
    let mail = new_mail(KEY, json!(["new_recipient"]));
    let (_, v) = call(&s, "POST", "/api/write", Some(mail)).await;
    let press = format!("/api/write/{}", v["write"].as_str().unwrap());
    made(&s);
    // Another send of the same draft comes before step 2a.
    let who = Author {
        kind: AuthorKind::Person,
        name: None,
        session: None,
        job: None,
    };
    let cs = iris_changeset::create(&s, &who, now()).unwrap();
    let none = serde_json::Map::new();
    let n = iris_changeset::add_action(&s, cs, &who, Verb::Send, &["d-1"], &none, None).unwrap();
    iris_changeset::submit(&s, cs, &who, "Send it.", now()).unwrap();
    let action = ActionId {
        changeset: cs,
        revision: 1,
        n,
    };
    let hash = s
        .read(|c| {
            let sql = "SELECT max(id) FROM changeset_action";
            let id = c.query_row(sql, [], |r| r.get(0))?;
            Ok(iris_changeset::hash(c, id).unwrap().1)
        })
        .unwrap();
    iris_changeset::approve(&s, action, &hash, now()).unwrap();
    iris_changeset::send_written(&s, 1, &now).unwrap();
    let (_, st) = call(&s, "GET", &press, None).await;
    assert_eq!(st["state"], "stopped", "{st}");
    let (_, d) = call(&s, "GET", "/api/drafts/d-1", None).await;
    assert_eq!(d["send"]["state"], "waiting", "{d}");
    let (code, _) = call(&s, "POST", "/api/outbox/d-1/cancel", None).await;
    assert_eq!(code, StatusCode::OK);
    let (_, st) = call(&s, "GET", &press, None).await;
    let (_, d) = call(&s, "GET", "/api/drafts/d-1", None).await;
    assert_eq!(d["send"], st, "{d}");
    assert!(!st["reason"].as_str().unwrap().is_empty(), "{st}");
}

/// A changeset that is not a write has no write state.
#[tokio::test]
async fn only_a_write_has_a_state() {
    let dir = temp("state");
    let s = store(&dir);
    for id in ["cs-1", "cs-x", "t-1"] {
        let (code, _) = call(&s, "GET", &format!("/api/write/{id}"), None).await;
        assert_eq!(code, StatusCode::NOT_FOUND, "{id}");
    }
}

/// A mark 24 hours old with no send is stopped: step 2a makes no send for
/// it (spec section 4). The test moves the press back past the trigger
/// that keeps the mark fixed.
#[tokio::test]
async fn an_old_write_is_stopped() {
    let dir = temp("old");
    let s = store(&dir);
    let (_, v) = call(
        &s,
        "POST",
        "/api/write",
        Some(new_mail(KEY, json!(["new_recipient"]))),
    )
    .await;
    let cs = v["write"].as_str().unwrap().to_string();
    made(&s);
    s.write(|tx| {
        tx.execute_batch(
            "DROP TRIGGER write_send_update;
             UPDATE write_send SET created_at = created_at - 86400000;",
        )?;
        Ok(())
    })
    .unwrap();
    let mut old = json!({"state": "stopped", "reason": "Iris did not send this mail in 24 hours, so it stopped. Look for the draft in your Gmail drafts.", "draft": "d-1", "change": "update"});
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(st, old);
    // A second stop cause does not hide the age: the draft also changed in
    // Gmail, so Iris cannot change it.
    s.write(|tx| Ok(tx.execute("UPDATE draft SET foreign_at = 1", [])?))
        .unwrap();
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    old["change"] = Value::Null;
    assert_eq!(st, old);
}

/// One raw request body, with no JSON.
async fn upload(store: &Arc<Store>, bytes: Vec<u8>) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = Request::builder()
        .method("POST")
        .uri("/api/attachments")
        .header("host", "127.0.0.1:4800")
        .header("authorization", auth.bearer())
        .header("content-type", "application/octet-stream")
        .body(Body::from(bytes))
        .unwrap();
    let res = iris_api::router(store.clone(), auth)
        .oneshot(req)
        .await
        .unwrap();
    let code = res.status();
    let body = to_bytes(res.into_body(), 1 << 20).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

/// Send content spec, sections 2 and 6.1: an upload writes the file to
/// the attachment folder; a file over the limit gets 413; the press of
/// Send takes the entry, and the same key with another file gets 409.
#[tokio::test]
async fn a_file_goes_into_the_folder_and_into_the_press() {
    let dir = temp("file");
    let s = store(&dir);
    let (code, v) = upload(&s, b"%PDF-1 numbers".to_vec()).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    let sha = v["sha256"].as_str().unwrap().to_string();
    assert_eq!(v["size"], 14);
    assert_eq!(
        std::fs::read(s.attachment_path(&sha).unwrap()).unwrap(),
        b"%PDF-1 numbers"
    );
    let (code, _) = upload(&s, Vec::new()).await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
    let (code, _) = upload(&s, vec![b'x'; iris_api::ATTACHMENT_LIMIT + 1]).await;
    assert_eq!(code, StatusCode::PAYLOAD_TOO_LARGE);

    let mut body = new_mail(KEY, json!(["new_recipient", "attachment"]));
    body["body"] = json!("The numbers are attached.\n");
    body["attachments"] =
        json!([{"name": "q4.pdf", "type": "application/pdf", "sha256": sha, "size": 14}]);
    let (code, v) = call(&s, "POST", "/api/write", Some(body.clone())).await;
    // A draft with a file has no "no file attached" warning.
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["flags"], json!(["new_recipient"]));
    body["flags"] = v["flags"].clone();
    let (code, v) = call(&s, "POST", "/api/write", Some(body.clone())).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    let args: String = s
        .read(|c| {
            Ok(c.query_row(
                "SELECT args FROM changeset_action WHERE verb = 'draft'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert!(args.contains("q4.pdf"), "{args}");
    body["attachments"][0]["name"] = json!("other.pdf");
    let (code, v) = call(&s, "POST", "/api/write", Some(body)).await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert_eq!(v["error"], "This key belongs to another mail.");
}

/// The write of a change of d-1 (draft change spec, section 2), with
/// `body` as the new text: the first write is withdrawn after its draft,
/// the change is approved and applied, and the person pressed Send. The
/// draft row gets the new content, as the apply writes it. Gives the
/// changeset ID of the change.
fn changed_write(s: &Store, body: &str) -> String {
    use iris_changeset::{Author, AuthorKind, Verb};
    let who = Author {
        kind: AuthorKind::Person,
        name: None,
        session: None,
        job: None,
    };
    let mut args = new_mail(KEY, json!([]));
    let args = args.as_object_mut().unwrap();
    for k in ["account", "key", "flags"] {
        args.remove(k);
    }
    args.insert("body".into(), json!(body));
    let cs = iris_changeset::create(s, &who, now()).unwrap();
    iris_changeset::add_action(s, cs, &who, Verb::Draft, &["d-1"], args, None).unwrap();
    iris_changeset::submit(s, cs, &who, "Change.", now()).unwrap();
    s.write(|tx| {
        let (action, state, reason): (i64, String, Option<String>) = tx.query_row(
            "SELECT id, state, reason FROM changeset_action WHERE changeset_id = ?1",
            [cs],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        assert!(
            ["proposed", "in_review"].contains(&state.as_str()),
            "{state} {reason:?}"
        );
        tx.execute(
            "UPDATE changeset_action SET state = 'approved', decided_by = 'person',
               decided_at = ?2 WHERE id = ?1",
            rusqlite::params![action, now()],
        )?;
        // The press marks the approved action, before its apply.
        tx.execute(
            "INSERT INTO write_send(action_id, request_key, request_hash, flags, created_at)
             VALUES (?1, ?2, ?3, '[\"new_recipient\"]', ?4)",
            rusqlite::params![action, "fedcba9876543210-2", "a".repeat(64), now()],
        )?;
        let old: String = tx.query_row("SELECT hash FROM draft WHERE id = 1", [], |r| r.get(0))?;
        let c = iris_compose::Content {
            to: vec!["priya@example.com".into()],
            cc: vec![],
            subject: "Q4".into(),
            body: body.into(),
            ..Default::default()
        }
        .check()
        .unwrap();
        let hash = iris_compose::hash(&c, None);
        let raw = iris_compose::compose(OWNER, "iris.1@example.com", &c, None, 2);
        let ops = json!({"call": "drafts.update", "draft": 1, "provider_id": "r1",
                         "message_id": "iris.1@example.com", "date": 2, "pre_hash": old,
                         "hash": hash, "thread": null});
        tx.execute(
            "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
             VALUES (?1, 1, ?2, 'writing', 'inverse', 0)",
            rusqlite::params![action, ops.to_string()],
        )?;
        tx.execute("UPDATE ledger SET call = 1 WHERE action_id = ?1", [action])?;
        tx.execute(
            "UPDATE ledger SET state = 'applied' WHERE action_id = ?1",
            [action],
        )?;
        tx.execute(
            "UPDATE draft SET content = ?1, hash = ?2, raw = ?3 WHERE id = 1",
            rusqlite::params![json!({"content": c, "reply": null}).to_string(), hash, raw],
        )?;
        Ok(())
    })
    .unwrap();
    format!("cs-{cs}")
}

/// A first write that made d-1 and then was withdrawn, so that d-1 has no
/// send that waits.
async fn first_write(s: &Arc<Store>) {
    let (_, v) = call(
        s,
        "POST",
        "/api/write",
        Some(new_mail(KEY, json!(["new_recipient"]))),
    )
    .await;
    let cs = v["write"].as_str().unwrap().to_string();
    made(s);
    let (code, _) = call(s, "POST", &format!("/api/changesets/{cs}/withdraw"), None).await;
    assert_eq!(code, StatusCode::OK);
}

/// The state of the write of a change names the draft that the change
/// names, once the change applied, and reaches `waiting` after step 2a.
#[tokio::test]
async fn a_write_of_a_change_waits_with_its_draft() {
    let dir = temp("change-wait");
    let s = store(&dir);
    first_write(&s).await;
    let cs = changed_write(&s, "Changed.\n");
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(st, json!({"state": "saving"}));
    assert_eq!(iris_changeset::send_written(&s, 1, &now).unwrap(), 1);
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(st["state"], "waiting", "{st}");
    assert_eq!(st["draft"], "d-1");
}

/// The send of a change binds to the content of the press: a draft row
/// with other content stops the write with the reason, and the draft.
#[tokio::test]
async fn a_write_of_a_change_stops_on_other_content() {
    let dir = temp("change-other");
    let s = store(&dir);
    first_write(&s).await;
    let cs = changed_write(&s, "Changed.\n");
    // The row then holds other valid content, as a refresh from Gmail
    // writes it.
    let c = iris_compose::Content {
        to: vec!["priya@example.com".into()],
        cc: vec![],
        subject: "Q4".into(),
        body: "Other.\n".into(),
        ..Default::default()
    }
    .check()
    .unwrap();
    s.write(|tx| {
        Ok(tx.execute(
            "UPDATE draft SET content = ?1, hash = ?2, raw = ?3 WHERE id = 1",
            rusqlite::params![
                json!({"content": c, "reply": null}).to_string(),
                iris_compose::hash(&c, None),
                iris_compose::compose(OWNER, "iris.1@example.com", &c, None, 3)
            ],
        )?)
    })
    .unwrap();
    assert_eq!(iris_changeset::send_written(&s, 1, &now).unwrap(), 1);
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(
        st,
        json!({"state": "stopped", "reason": iris_changeset::DRAFT_CHANGED, "draft": "d-1",
               "change": "update"})
    );
}

/// A write of a new mail that made d-1, then was withdrawn: no send of
/// d-1 waits. Gives its changeset ID.
async fn stopped_write(s: &Arc<Store>) -> String {
    let (_, v) = call(
        s,
        "POST",
        "/api/write",
        Some(new_mail(KEY, json!(["new_recipient"]))),
    )
    .await;
    let cs = v["write"].as_str().unwrap().to_string();
    made(s);
    let (code, _) = call(s, "POST", &format!("/api/changesets/{cs}/withdraw"), None).await;
    assert_eq!(code, StatusCode::OK);
    cs
}

/// A stopped write says if its mail left all the same, so that no form
/// offers it a second time: the person sent the draft from Gmail, or a
/// claimed send has no definite end.
#[tokio::test]
async fn a_stopped_write_says_if_its_mail_left() {
    let dir = temp("left");
    let s = store(&dir);
    let (_, v) = call(
        &s,
        "POST",
        "/api/write",
        Some(new_mail(KEY, json!(["new_recipient"]))),
    )
    .await;
    let path = format!("/api/write/{}", v["write"].as_str().unwrap());
    made(&s);
    let (_, st) = call(&s, "GET", &path, None).await;
    assert_eq!(st, json!({"state": "saving"}));
    s.write(|tx| Ok(tx.execute("UPDATE draft SET sent_at = 1, sent_message = 'g-9'", [])?))
        .unwrap();
    let (_, st) = call(&s, "GET", &path, None).await;
    assert_eq!(
        st,
        json!({"state": "stopped", "reason": "The mail went out from Gmail.", "draft": "d-1",
               "change": null, "left": "yes"})
    );
    // The claim of a send stays after 24 hours with no sent copy.
    s.write(|tx| {
        tx.execute("UPDATE draft SET sent_at = NULL, sent_message = NULL", [])?;
        tx.execute(
            "INSERT INTO ledger_send (draft_id, ledger_id) SELECT 1, min(id) FROM ledger",
            [],
        )?;
        tx.execute_batch(
            "DROP TRIGGER write_send_update;
             UPDATE write_send SET created_at = created_at - 86400000;",
        )?;
        Ok(())
    })
    .unwrap();
    let (_, st) = call(&s, "GET", &path, None).await;
    assert_eq!(
        (&st["state"], &st["left"]),
        (&json!("stopped"), &json!("maybe")),
        "{st}"
    );
}

/// A stopped write with a Gmail draft offers a change in place, and the
/// form reads the content of the draft (draft change spec, section 5).
/// A press with the draft targets the draft, not the account.
#[tokio::test]
async fn a_stopped_write_changes_its_draft() {
    let dir = temp("change-press");
    let s = store(&dir);
    let cs = stopped_write(&s).await;
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(st["change"], "update", "{st}");
    let (code, d) = call(&s, "GET", "/api/drafts/d-1", None).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(
        d,
        json!({"draft": "d-1", "account": "a-1", "thread": null, "to": ["priya@example.com"],
               "cc": [], "bcc": [], "subject": "Q4", "body": "Hi.\n", "attachments": [],
               "change": "update", "send": st, "version": d["version"]})
    );
    let seen = d["version"].clone();
    assert!(seen.is_string(), "{d}");
    let mut body = new_mail("0123456789abcdef-2", json!(["new_recipient"]));
    body["body"] = json!("Changed.\n");
    body["draft"] = json!("d-1");
    let (code, v) = call(&s, "POST", "/api/write", Some(body)).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    let targets: String = s
        .read(|c| {
            Ok(c.query_row(
                "SELECT a.targets FROM write_send w JOIN changeset_action a ON a.id = w.action_id
                 ORDER BY w.action_id DESC LIMIT 1",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(targets, r#"{"drafts":["d-1"]}"#);
    // The draft waits for the change now: the first write offers none.
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!(st["change"], Value::Null, "{st}");
    let (_, d) = call(&s, "GET", "/api/drafts/d-1", None).await;
    assert_eq!(
        d["change"], st["change"],
        "the draft and the write agree: {d}"
    );
    // It shows the mail of the press, not the words that this one replaces.
    assert_eq!(d["send"], json!({"state": "saving", "write": v["write"]}));
    assert_eq!(d["body"], "Changed.\n", "{d}");
    let path = format!("/api/changesets/{}/withdraw", v["write"].as_str().unwrap());
    assert_eq!(call(&s, "POST", &path, None).await.0, StatusCode::OK);
    let (_, d) = call(&s, "GET", "/api/drafts/d-1", None).await;
    // The stopped mail is the one of the press, for each window.
    assert_eq!(d["body"], "Changed.\n", "{d}");
    assert_eq!(
        d["send"],
        json!({"state": "stopped", "reason": "You stopped this mail.", "draft": "d-1",
               "change": "update"})
    );
    // Another window still has the words from before that press. Its press
    // writes nothing, until it names the version of now.
    let mut old = new_mail("0123456789abcdef-3", json!(["new_recipient"]));
    old["draft"] = json!("d-1");
    old["version"] = seen;
    let marks = "SELECT count(*) FROM write_send";
    let before = count(&s, marks);
    let (code, v) = call(&s, "POST", "/api/write", Some(old.clone())).await;
    assert_eq!(
        (code, v),
        (
            StatusCode::CONFLICT,
            json!({"error": "This draft changed in another place. Look at it, then send again.",
                   "stale": true})
        )
    );
    assert_eq!(count(&s, marks), before);
    old["version"] = d["version"].clone();
    let (code, first) = call(&s, "POST", "/api/write", Some(old.clone())).await;
    assert_eq!(code, StatusCode::CREATED, "{first}");
    // The answer was lost: the same press finds its write, also when it
    // names a version of before.
    let (code, again) = call(&s, "POST", "/api/write", Some(old)).await;
    assert_eq!((code, &again), (StatusCode::OK, &first));
    let path = format!(
        "/api/changesets/{}/withdraw",
        first["write"].as_str().unwrap()
    );
    assert_eq!(call(&s, "POST", &path, None).await.0, StatusCode::OK);
    // A later change in Gmail has the newest words of the mail.
    s.write(|tx| {
        // The clock of the computer went back meanwhile (issue 1343).
        let sql = "UPDATE draft SET content = content, updated_at = 1 WHERE id = 1";
        Ok(tx.execute(sql, [])?)
    })
    .unwrap();
    let (_, d) = call(&s, "GET", "/api/drafts/d-1", None).await;
    assert_eq!(d["body"], "Hi.\n", "{d}");
    // A draft that the person changed into a form that Iris does not write
    // has no content to show.
    s.write(|tx| Ok(tx.execute("UPDATE draft SET foreign_at = 1 WHERE id = 1", [])?))
        .unwrap();
    let (code, _) = call(&s, "GET", "/api/drafts/d-1", None).await;
    assert_eq!(code, StatusCode::NOT_FOUND);
}

/// A draft field that is not a draft of the account or the thread of the
/// press: 400, nothing written. The key and the draft are in the request
/// hash: the same key with another draft is a 409.
#[tokio::test]
async fn a_press_names_a_draft_of_its_own_mail() {
    let dir = temp("change-other");
    let s = store(&dir);
    stopped_write(&s).await;
    s.add_account("gmail", "other@example.com").unwrap();
    let before = count(&s, "SELECT count(*) FROM changeset");
    for (account, draft) in [("a-2", "d-1"), ("a-1", "d-9"), ("a-1", "t-1")] {
        let mut body = new_mail("0123456789abcdef-3", json!(["new_recipient"]));
        body["account"] = json!(account);
        body["draft"] = json!(draft);
        let (code, v) = call(&s, "POST", "/api/write", Some(body)).await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{account} {draft} {v}");
    }
    let reply = json!({"thread": "t-1", "parent": "m-2", "to": ["priya@example.com"],
                           "cc": [], "body": "Hi.\n", "key": "0123456789abcdef-4",
                           "flags": [], "draft": "d-1"});
    let (code, v) = call(&s, "POST", "/api/write", Some(reply.clone())).await;
    assert_eq!(code, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(count(&s, "SELECT count(*) FROM changeset"), before);
    let mut body = new_mail("0123456789abcdef-5", json!(["new_recipient"]));
    body["draft"] = json!("d-1");
    let (code, _) = call(&s, "POST", "/api/write", Some(body.clone())).await;
    assert_eq!(code, StatusCode::CREATED);
    body.as_object_mut().unwrap().remove("draft");
    let (code, v) = call(&s, "POST", "/api/write", Some(body)).await;
    assert_eq!(
        (code, &v["error"]),
        (StatusCode::CONFLICT, &json!(KEY_TAKEN))
    );
}

const KEY_TAKEN: &str = "This key belongs to another mail.";

/// The `change` of a stopped write (draft change spec, section 5): none
/// for a sent draft, `new` for a draft of an account that is not Gmail,
/// none for a draft of any provider that Iris does not write, and none
/// for a Gmail draft whose attachment file is gone.
#[tokio::test]
async fn a_stopped_write_says_how_its_draft_can_change() {
    let dir = temp("change-kinds");
    let s = store(&dir);
    let cs = stopped_write(&s).await;
    let set = |sql: &'static str| s.write(|tx| Ok(tx.execute_batch(sql)?)).unwrap();
    set("UPDATE draft SET sent_at = 1, sent_message = 's1' WHERE id = 1");
    assert_eq!(change(&s, &cs).await, Value::Null);
    set(
        "UPDATE draft SET sent_at = NULL, sent_message = NULL WHERE id = 1;
         UPDATE account SET provider = 'outlook' WHERE id = 1;",
    );
    assert_eq!(change(&s, &cs).await, "new");
    set("UPDATE draft SET foreign_at = 1 WHERE id = 1");
    assert_eq!(change(&s, &cs).await, Value::Null);
    // An attachment of the draft whose file is not in the attachment
    // folder: a new draft does not need the old file, a change in place
    // does (draft change spec, section 1).
    set("UPDATE draft SET foreign_at = NULL WHERE id = 1");
    assert_eq!(change(&s, &cs).await, "new");
    set(
        "UPDATE draft SET content = json_set(content, '$.content.attachments',
           json('[{\"name\": \"q4.pdf\", \"type\": \"application/pdf\",
                   \"sha256\": \"0000000000000000000000000000000000000000000000000000000000000000\",
                   \"size\": 14}]')) WHERE id = 1",
    );
    assert_eq!(change(&s, &cs).await, "new");
    set("UPDATE account SET provider = 'gmail' WHERE id = 1");
    assert_eq!(change(&s, &cs).await, Value::Null);
}

/// `newer_mail` of the stopped write `cs`. The draft read of d-1 gives the
/// same value (issue 941).
async fn newer_mail(s: &Arc<Store>, cs: &str) -> Value {
    let st = call(s, "GET", &format!("/api/write/{cs}"), None).await.1["newer_mail"].clone();
    let d = call(s, "GET", "/api/drafts/d-1", None).await.1["newer_mail"].clone();
    assert_eq!(st, d, "the write state and the draft read agree");
    st
}

async fn change(s: &Arc<Store>, cs: &str) -> Value {
    call(s, "GET", &format!("/api/write/{cs}"), None).await.1["change"].clone()
}

/// A stopped reply: its draft answers the parent of the press, m-2, also
/// when the mirror has no Message-ID of m-2. The change ends when the
/// thread gets a newer mail, for each provider. A press of the draft with
/// another parent of the same thread: 400, nothing written.
#[tokio::test]
async fn a_stopped_reply_changes_only_for_its_parent() {
    let dir = temp("change-reply");
    let s = store(&dir);
    let reply = json!({"thread": "t-1", "parent": "m-2", "to": ["priya@example.com"],
                       "cc": [], "body": "Hi.\n", "key": KEY, "flags": ["new_recipient"]});
    let (code, v) = call(&s, "POST", "/api/write", Some(reply)).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    let cs = v["write"].as_str().unwrap().to_string();
    made(&s);
    let set = |sql: &'static str| s.write(|tx| Ok(tx.execute_batch(sql)?)).unwrap();
    set("UPDATE draft SET thread_id = 1 WHERE id = 1;
         UPDATE header SET message_id_hdr = NULL WHERE message_id = 2;");
    let (code, _) = call(&s, "POST", &format!("/api/changesets/{cs}/withdraw"), None).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(change(&s, &cs).await, "update");
    assert_eq!(newer_mail(&s, &cs).await, Value::Null);
    set("UPDATE account SET provider = 'outlook' WHERE id = 1");
    assert_eq!(change(&s, &cs).await, "new");
    // A gone parent with an older message left is no new mail (#1077).
    set("UPDATE message SET gone_at = 1 WHERE id = 2");
    assert_eq!(change(&s, &cs).await, Value::Null);
    assert_eq!(newer_mail(&s, &cs).await, Value::Null);
    set("UPDATE message SET gone_at = NULL WHERE id = 2");
    set("UPDATE account SET provider = 'gmail' WHERE id = 1;
         INSERT INTO message(account_id, thread_id, provider_id, internal_date)
           VALUES (1, 1, 'p3', 3000);
         INSERT INTO header(message_id, from_addr, to_addrs, subject, message_id_hdr)
           VALUES (3, 'priya@example.com', 'owner@example.com', 'Q4', '<m3@example.com>');");
    assert_eq!(change(&s, &cs).await, Value::Null);
    // The state says why: a newer mail came into the thread (#1077).
    assert_eq!(newer_mail(&s, &cs).await, true);
    set("UPDATE account SET provider = 'outlook' WHERE id = 1");
    assert_eq!(change(&s, &cs).await, Value::Null);
    assert_eq!(newer_mail(&s, &cs).await, true);
    // A parent with no date sorts before each date, as in `reply_parent`.
    set("UPDATE message SET internal_date = -10 WHERE id = 1;
         UPDATE message SET internal_date = NULL WHERE id = 2;
         UPDATE message SET internal_date = -5 WHERE id = 3;");
    assert_eq!(newer_mail(&s, &cs).await, true);
    set("UPDATE account SET provider = 'gmail' WHERE id = 1");
    let before = count(&s, "SELECT count(*) FROM changeset");
    let press = json!({"thread": "t-1", "parent": "m-3", "to": ["priya@example.com"],
                       "cc": [], "body": "Hi.\n", "key": "0123456789abcdef-6",
                       "flags": ["new_recipient"], "draft": "d-1"});
    let (code, v) = call(&s, "POST", "/api/write", Some(press)).await;
    assert_eq!(
        (code, &v["error"]),
        (
            StatusCode::BAD_REQUEST,
            &json!("The draft does not answer this message.")
        ),
        "{v}"
    );
    assert_eq!(count(&s, "SELECT count(*) FROM changeset"), before);
}

/// An agent asks to send d-1, and the send waits in the review. Gives the
/// `change` and `newer_mail` of its review entry (issue 1104), after a
/// check that each is the value of the draft read of d-1 once the person
/// denied this send only.
async fn review_change(s: &Arc<Store>) -> (Value, Value) {
    let agent = iris_changeset::Author {
        kind: iris_changeset::AuthorKind::Agent,
        name: Some("Claude Code".into()),
        session: None,
        job: None,
    };
    let row = iris_changeset::create(s, &agent, now()).unwrap();
    iris_changeset::add_action(
        s,
        row,
        &agent,
        iris_changeset::Verb::Send,
        &["d-1"],
        &Default::default(),
        None,
    )
    .unwrap();
    iris_changeset::submit(s, row, &agent, "Send the reply.", now()).unwrap();
    let cs = format!("cs-{row}");
    let (code, v) = call(s, "GET", &format!("/api/changesets/{cs}/drafts"), None).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    let entry = &v["drafts"][0];
    assert_eq!(entry["draft"], "d-1", "{v}");
    let said = (entry["change"].clone(), entry["newer_mail"].clone());
    assert_eq!(
        call(s, "GET", "/api/drafts/d-1", None).await.1["change"],
        Value::Null,
        "the send waits"
    );
    let a = call(s, "GET", &format!("/api/changesets/{cs}"), None)
        .await
        .1["actions"][0]
        .clone();
    let deny = json!({"actions": [{"revision": a["revision"], "n": a["n"], "approve": false, "hash": a["hash"]}]});
    let (code, v) = call(
        s,
        "POST",
        &format!("/api/changesets/{cs}/decide"),
        Some(deny),
    )
    .await;
    assert_eq!(code, StatusCode::OK, "{v}");
    let d = call(s, "GET", "/api/drafts/d-1", None).await.1;
    assert_eq!(
        said,
        (d["change"].clone(), d["newer_mail"].clone()),
        "the review and the draft read agree"
    );
    said
}

/// Issue 1104: the review entry of a waiting send of a reply says if the
/// person can change its draft after a deny of that send. A newer mail in
/// the thread stops the change, and the entry says why.
#[tokio::test]
async fn the_review_says_if_a_denied_send_can_change() {
    let dir = temp("review-change");
    let s = store(&dir);
    let reply = json!({"thread": "t-1", "parent": "m-2", "to": ["priya@example.com"],
                       "cc": [], "body": "Hi.\n", "key": KEY, "flags": ["new_recipient"]});
    let (code, v) = call(&s, "POST", "/api/write", Some(reply)).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    let write = v["write"].as_str().unwrap().to_string();
    made(&s);
    let set = |sql: &'static str| s.write(|tx| Ok(tx.execute_batch(sql)?)).unwrap();
    set("UPDATE draft SET thread_id = 1 WHERE id = 1");
    let (code, _) = call(
        &s,
        "POST",
        &format!("/api/changesets/{write}/withdraw"),
        None,
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(review_change(&s).await, (json!("update"), Value::Null));
    set("UPDATE account SET provider = 'outlook' WHERE id = 1");
    assert_eq!(review_change(&s).await, (json!("new"), Value::Null));
    set(
        "INSERT INTO message(account_id, thread_id, provider_id, internal_date)
           VALUES (1, 1, 'p3', 3000);
         INSERT INTO header(message_id, from_addr, to_addrs, subject, message_id_hdr)
           VALUES (3, 'priya@example.com', 'owner@example.com', 'Q4', '<m3@example.com>');",
    );
    assert_eq!(review_change(&s).await, (Value::Null, json!(true)));
    set("UPDATE account SET provider = 'gmail' WHERE id = 1");
    assert_eq!(review_change(&s).await, (Value::Null, json!(true)));
    set("UPDATE message SET gone_at = 1 WHERE id = 3");
    assert_eq!(review_change(&s).await, (json!("update"), Value::Null));
}

/// d-1 of an account where Iris cannot change a draft in place, whose send the
/// person stopped. Gives the changeset ID of its write.
async fn stopped_elsewhere(s: &Arc<Store>) -> String {
    let cs = stopped_write(s).await;
    s.write(|tx| Ok(tx.execute("UPDATE account SET provider = 'outlook'", [])?))
        .unwrap();
    cs
}

/// A press that names d-1 and the version that the person saw.
fn press_of(d: &Value, key: &str, body: &str) -> Value {
    let mut b = new_mail(key, json!(["new_recipient"]));
    b["body"] = json!(body);
    b["draft"] = d["draft"].clone();
    b["version"] = d["version"].clone();
    b
}

async fn draft(s: &Arc<Store>, id: &str) -> Value {
    let (code, d) = call(s, "GET", &format!("/api/drafts/{id}"), None).await;
    assert_eq!(code, StatusCode::OK, "{d}");
    d
}

/// The draft row that the apply makes for the newest press.
fn made_again(s: &Store, n: i64) {
    s.write(|tx| {
        tx.execute(
            "INSERT INTO draft(account_id, thread_id, provider_id, message_id_hdr, content, hash,
                               raw, action_id, created_at, updated_at)
             SELECT account_id, thread_id, 'r' || ?1, 'iris.' || ?1 || '@example.com', content,
                    hash, raw, (SELECT max(action_id) FROM write_send), 0, 0
             FROM draft WHERE id = 1",
            [n],
        )?;
        // The end of the ledger entry ends the action.
        let action = "(SELECT max(action_id) FROM write_send)";
        tx.execute_batch(&format!(
            "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
             SELECT {action}, 1, json_object('call', 'drafts.create', 'message_id',
                    'iris.{n}@example.com', 'date', 1, 'hash', hash, 'thread', NULL),
                    'writing', 'none', 0 FROM draft WHERE id = 1;
             UPDATE ledger SET call = 1 WHERE action_id = {action};
             UPDATE ledger SET state = 'applied' WHERE action_id = {action};"
        ))?;
        Ok(())
    })
    .unwrap();
}

/// Issue 1342: in a mailbox where Iris makes a new draft, the engine knows that
/// the new one took the words of the old one. So each window goes to the newest
/// draft, and no window sends the older words a second time.
#[tokio::test]
async fn a_draft_names_the_one_that_took_its_place() {
    let dir = temp("next");
    let s = store(&dir);
    let cs = stopped_elsewhere(&s).await;
    let d = draft(&s, "d-1").await;
    assert_eq!((&d["change"], &d["next"]), (&json!("new"), &Value::Null));
    // A press with the version of another moment writes nothing.
    let marks = "SELECT count(*) FROM write_send";
    let mut old = press_of(&d, "0123456789abcdef-a", "Old.\n");
    old["version"] = json!("1.x.1");
    let (code, v) = call(&s, "POST", "/api/write", Some(old)).await;
    assert_eq!((code, &v["stale"]), (StatusCode::CONFLICT, &json!(true)));
    assert_eq!(count(&s, marks), 1);
    // While Iris saves the new mail, the old draft shows it.
    let press = press_of(&d, "0123456789abcdef-b", "New.\n");
    let (code, v) = call(&s, "POST", "/api/write", Some(press.clone())).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    let now_d = draft(&s, "d-1").await;
    assert_eq!(now_d["body"], "New.\n");
    assert_eq!(
        now_d["send"],
        json!({"state": "saving", "write": v["write"]})
    );
    assert_eq!(now_d["change"], Value::Null);
    assert_ne!(now_d["version"], d["version"]);
    // A second window cannot send the older words, with the version of then or
    // of now, or with none.
    for (key, version) in [
        ("0123456789abcdef-c", d["version"].clone()),
        ("0123456789abcdef-d", now_d["version"].clone()),
        ("0123456789abcdef-e", Value::Null),
    ] {
        let mut b = press_of(&d, key, "Older.\n");
        b["version"] = version;
        let (code, v) = call(&s, "POST", "/api/write", Some(b)).await;
        assert!(code.is_client_error(), "{code} {v}");
    }
    assert_eq!(count(&s, marks), 2);
    // Stopped before Iris made the new draft: the old one has the new words,
    // and its next press can take them again.
    let path = format!("/api/changesets/{}/withdraw", v["write"].as_str().unwrap());
    assert_eq!(call(&s, "POST", &path, None).await.0, StatusCode::OK);
    let d = draft(&s, "d-1").await;
    assert_eq!(
        (&d["body"], &d["change"]),
        (&json!("New.\n"), &json!("new"))
    );
    assert_eq!(d["send"]["state"], "stopped");
    assert_eq!(d["send"]["change"], "new");
    // The new draft is there: the old one names it, for each reader.
    let press = press_of(&d, "0123456789abcdef-f", "Newest.\n");
    let (code, v) = call(&s, "POST", "/api/write", Some(press.clone())).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    made_again(&s, 2);
    let d = draft(&s, "d-1").await;
    assert_eq!((&d["next"], &d["change"]), (&json!("d-2"), &Value::Null));
    let (_, st) = call(&s, "GET", &format!("/api/write/{cs}"), None).await;
    assert_eq!((&st["next"], &st["change"]), (&json!("d-2"), &Value::Null));
    // The same press again finds its write.
    let (code, again) = call(&s, "POST", "/api/write", Some(press)).await;
    assert_eq!((code, &again), (StatusCode::OK, &v));
    let b = press_of(&d, "0123456789abcdef-0", "Older.\n");
    let (code, v) = call(&s, "POST", "/api/write", Some(b)).await;
    assert_eq!(
        (code, &v["error"]),
        (
            StatusCode::BAD_REQUEST,
            &json!("A newer mail has the words of this draft.")
        )
    );
    // The new draft stops and gets a newer one too: d-1 names the last one.
    let path = "/api/changesets/cs-3/withdraw";
    assert_eq!(call(&s, "POST", path, None).await.0, StatusCode::OK);
    let d2 = draft(&s, "d-2").await;
    assert_eq!((&d2["change"], &d2["next"]), (&json!("new"), &Value::Null));
    let press = press_of(&d2, "0123456789abcdef-last", "Last.\n");
    let (code, v) = call(&s, "POST", "/api/write", Some(press)).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    made_again(&s, 3);
    for id in ["d-1", "d-2"] {
        assert_eq!(draft(&s, id).await["next"], "d-3");
    }
    assert_eq!(draft(&s, "d-3").await["next"], Value::Null);
}

/// Issue 1343: which words of a draft are the newest does not depend on the
/// clock. The clock goes back between the draft and the press.
#[tokio::test]
async fn a_clock_that_goes_back_keeps_the_newest_words() {
    let dir = temp("clock");
    let s = store(&dir);
    stopped_write(&s).await;
    s.write(|tx| Ok(tx.execute("UPDATE draft SET updated_at = ?1", [now() + 3_600_000])?))
        .unwrap();
    let d = draft(&s, "d-1").await;
    let press = press_of(&d, "0123456789abcdef-a", "Changed.\n");
    let (code, v) = call(&s, "POST", "/api/write", Some(press)).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    assert_eq!(draft(&s, "d-1").await["body"], "Changed.\n");
}

/// Issue 1369: a mail that waits says that Iris can only read its account.
#[tokio::test]
async fn a_mail_that_waits_names_the_state_of_its_account() {
    let dir = temp("account-state");
    let s = store(&dir);
    let mail = new_mail(KEY, json!(["new_recipient"]));
    let (_, v) = call(&s, "POST", "/api/write", Some(mail)).await;
    let path = format!("/api/write/{}", v["write"].as_str().unwrap());
    made(&s);
    assert_eq!(iris_changeset::send_written(&s, 1, &now).unwrap(), 1);
    for (set, want) in [
        ("NULL", Value::Null),
        ("'read_only'", json!("read_only")),
        ("'needs_sign_in'", json!("needs_sign_in")),
    ] {
        s.write(|tx| Ok(tx.execute(&format!("UPDATE account SET state = {set}"), [])?))
            .unwrap();
        let want = json!({"address": OWNER, "state": want});
        let (_, st) = call(&s, "GET", &path, None).await;
        assert_eq!((&st["state"], &st["account"]), (&json!("waiting"), &want));
        let (_, out) = call(&s, "GET", "/api/outbox", None).await;
        assert_eq!(out["sends"][0]["account"], want, "{out}");
        assert_eq!(draft(&s, "d-1").await["send"]["account"], want);
    }
}

/// The IDs of the stopped mails of the Outbox.
async fn stopped_mails(s: &Arc<Store>) -> Vec<(String, String, String)> {
    let (code, v) = call(s, "GET", "/api/outbox/ended?state=stopped", None).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    v["mails"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| (text(&m["draft"]), text(&m["subject"]), text(&m["reason"])))
        .collect()
}

/// Issue 1271: a press on Send that stopped is in the list with the newest
/// words, one time, also when a second press took the words into a new draft.
/// While Iris saves the mail, it is not a stopped one. After 24 hours with no
/// send it is.
#[tokio::test]
async fn a_press_that_stopped_is_one_mail_of_the_outbox() {
    let dir = temp("ended-press");
    let s = store(&dir);
    let mail = |id: &str, subject: &str, reason: &str| {
        vec![(id.to_string(), subject.to_string(), reason.to_string())]
    };
    stopped_elsewhere(&s).await;
    let kept = "You stopped this mail. The draft stays in your Gmail drafts.";
    assert_eq!(stopped_mails(&s).await, mail("d-1", "Q4", kept));
    let d = draft(&s, "d-1").await;
    let mut press = press_of(&d, "0123456789abcdef-a", "New.\n");
    press["subject"] = json!("Q5");
    let (code, v) = call(&s, "POST", "/api/write", Some(press)).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    assert_eq!(stopped_mails(&s).await, []);
    let path = format!("/api/changesets/{}/withdraw", v["write"].as_str().unwrap());
    assert_eq!(call(&s, "POST", &path, None).await.0, StatusCode::OK);
    let why = "You stopped this mail.";
    assert_eq!(stopped_mails(&s).await, mail("d-1", "Q5", why));
    // The next press makes its draft: the list has only the new one.
    let press = press_of(&draft(&s, "d-1").await, "0123456789abcdef-b", "Again.\n");
    let (code, v) = call(&s, "POST", "/api/write", Some(press)).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    made_again(&s, 2);
    assert_eq!(stopped_mails(&s).await, []);
    s.write(|tx| {
        tx.execute_batch(
            "DROP TRIGGER write_send_update;
             UPDATE write_send SET created_at = created_at - 86400000;",
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        stopped_mails(&s).await,
        mail(
            "d-2",
            "Q4",
            "Iris did not send this mail in 24 hours, so it stopped. Look for the draft in your Gmail drafts."
        )
    );
}
