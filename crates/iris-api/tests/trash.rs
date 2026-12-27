//! The delete of a draft and its way back
//! (docs/specs/2026-12-27-delete-a-draft.md), through the API and the apply
//! step, at the fake Gmail and the fake Graph server.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use iris_api::Auth;
use iris_apply::{Outcome, Token, HOLD_MS};
use iris_changeset::{draft_message, ActionId, Author, AuthorKind, Verb, IN_TRASH};
use iris_fakegmail::FakeGmail;
use iris_fakegraph::FakeGraph;
use iris_provider::Provider;
use iris_store::Store;
use iris_synth::Mailbox;
use serde_json::{json, Map, Value};
use tower::ServiceExt;

const TOKEN: &str = "test-token";
const OWNER: &str = "owner@example.com";

enum Fake {
    Gmail(FakeGmail),
    Graph(FakeGraph),
}

struct Box {
    fake: Fake,
    mail: std::boxed::Box<dyn Provider>,
    store: Arc<Store>,
    dir: PathBuf,
}

impl Drop for Box {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

fn person() -> Author {
    Author {
        kind: AuthorKind::Person,
        name: None,
        session: None,
        job: None,
    }
}

/// The same test on both providers.
fn both(name: &str) -> [Box; 2] {
    [gmail(name), graph(name)]
}

fn gmail(name: &str) -> Box {
    let fake = FakeGmail::start(Mailbox::new(7, 40)).unwrap();
    let mail = iris_gmail::Gmail::new(iris_gmail::Config {
        base_url: fake.base_url(),
        quota_per_minute: 10_000_000,
        backoff_start: Duration::from_millis(1),
        backoff_max: Duration::from_millis(4),
        ..Default::default()
    });
    setup(name, "gmail", Fake::Gmail(fake), std::boxed::Box::new(mail))
}

fn graph(name: &str) -> Box {
    let fake = FakeGraph::start(Mailbox::new(7, 40)).unwrap();
    let mail = iris_graph::Outlook::new(iris_graph::Graph::new(iris_graph::Config {
        base_url: fake.base_url(),
        backoff_start: Duration::from_millis(1),
        backoff_max: Duration::from_millis(4),
        ..Default::default()
    }));
    setup(
        name,
        "outlook",
        Fake::Graph(fake),
        std::boxed::Box::new(mail),
    )
}

fn setup(name: &str, provider: &str, fake: Fake, mail: std::boxed::Box<dyn Provider>) -> Box {
    let dir = std::env::temp_dir().join(format!("iris-{provider}-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    store.add_account(provider, OWNER).unwrap();
    store
        .write(|tx| {
            tx.execute_batch(
                "INSERT INTO policy_version(text, sha256, confirmed_at)
                   VALUES ('version = 0\nmode = \"apply\"\n', 'h', 0);
                 UPDATE send_switch SET on_at = 0 WHERE id = 1;",
            )?;
            Ok(())
        })
        .unwrap();
    let b = Box {
        fake,
        mail,
        store: Arc::new(store),
        dir,
    };
    b.sync();
    b
}

impl Box {
    /// The sync, and the header of each draft as understanding writes it.
    fn sync(&self) {
        iris_sync::sync(&self.store, &*self.mail, 1, TOKEN).unwrap();
        for id in self.ids(
            "SELECT DISTINCT m.id FROM message m JOIN message_label ml ON ml.message_id = m.id
             JOIN label l ON l.id = ml.label_id WHERE l.provider_id = 'DRAFT'",
        ) {
            iris_understand::store::understand(&self.store, id, &NoModel, now()).unwrap();
        }
    }

    fn ids(&self, sql: &str) -> Vec<i64> {
        self.store
            .read(|c| {
                Ok(c.prepare(sql)?
                    .query_map([], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?)
            })
            .unwrap()
    }

    fn step(&self) {
        let mut renew = || Some(TOKEN.to_string());
        let mut token = Token {
            token: TOKEN.into(),
            renew: &mut renew,
            refused: false,
        };
        iris_apply::step(&self.store, &*self.mail, &mut token, 1, now()).unwrap();
    }

    /// Submit an action of the person. Gives its state, its reason and its ID.
    fn submit(&self, verb: Verb, target: &str, args: Value) -> (String, Option<String>, i64) {
        let args: Map<String, Value> = args.as_object().unwrap().clone();
        let cs = iris_changeset::create(&self.store, &person(), now()).unwrap();
        iris_changeset::add_action(&self.store, cs, &person(), verb, &[target], &args, None)
            .unwrap();
        iris_changeset::submit(&self.store, cs, &person(), "Write.", now()).unwrap();
        let (state, reason, id) = self
            .store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT state, reason, id FROM changeset_action WHERE changeset_id = ?1",
                    [cs],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?)
            })
            .unwrap();
        if state == "proposed" {
            let (_, hash) = self
                .store
                .read(|c| Ok(iris_changeset::hash(c, id).unwrap()))
                .unwrap();
            let action = ActionId {
                changeset: cs,
                revision: 1,
                n: 1,
            };
            // A send can leave after its hold, so the person approved it then.
            let hold = if verb == Verb::Send {
                HOLD_MS + 1_000
            } else {
                0
            };
            iris_changeset::approve(&self.store, action, &hash, now() - hold).unwrap();
        }
        (state, reason, id)
    }

    /// A draft of a new mail at the provider, `d-1`. Gives its provider ID.
    fn draft(&self) -> String {
        let args = json!({"to": ["priya@example.com"], "subject": "Hello", "body": "Hi Priya."});
        let (state, reason, _) = self.submit(Verb::Draft, "a-1", args);
        assert_eq!(state, "proposed", "{reason:?}");
        self.step();
        self.store
            .read(|c| Ok(c.query_row("SELECT provider_id FROM draft", [], |r| r.get(0))?))
            .unwrap()
    }

    /// The release of the send `action`.
    fn release(&self, action: i64) -> Outcome {
        iris_changeset::hold(&self.store, 1, now()).unwrap();
        let mut renew = || Some(TOKEN.to_string());
        let mut token = Token {
            token: TOKEN.into(),
            renew: &mut renew,
            refused: false,
        };
        iris_apply::release(&self.store, &*self.mail, &mut token, 1, action).unwrap()
    }

    /// The person moves the draft in the mail program.
    fn move_there(&self, id: &str, trash: bool) {
        let message = self.mail.draft_raw(TOKEN, id).unwrap().message.id;
        assert!(match &self.fake {
            Fake::Gmail(f) if trash => f.modify_labels(&message, &["TRASH"], &[]),
            Fake::Gmail(f) => f.modify_labels(&message, &[], &["TRASH"]),
            Fake::Graph(f) =>
                f.move_message(&message, if trash { "F-deleted" } else { "F-drafts" }),
        });
    }

    fn trashed(&self, id: &str) -> bool {
        self.mail.draft_raw(TOKEN, id).unwrap().trashed
    }

    /// The requests that change something at the provider.
    fn writes(&self) -> usize {
        let all = match &self.fake {
            Fake::Gmail(f) => f.requests(),
            Fake::Graph(f) => f.requests(),
        };
        all.iter().filter(|r| !r.starts_with("GET")).count()
    }

    async fn call(&self, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
        call(&self.store, method, uri, body).await
    }

    async fn version(&self) -> String {
        let (code, v) = self.call("GET", "/api/drafts/d-1", Value::Null).await;
        assert_eq!(code, StatusCode::OK, "{v}");
        v["version"].as_str().unwrap().to_string()
    }

    /// The delete of the version that the person sees now.
    async fn delete(&self) -> (StatusCode, Value) {
        let body = json!({"version": self.version().await});
        self.call("POST", "/api/drafts/d-1/delete", body).await
    }

    async fn restore(&self, changeset: &Value) -> (StatusCode, Value) {
        let body = json!({"changeset": changeset});
        self.call("POST", "/api/drafts/d-1/restore", body).await
    }
}

async fn call(store: &Arc<Store>, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", "127.0.0.1:4800")
        .header("content-type", "application/json")
        .header("authorization", auth.bearer())
        .body(if body.is_null() {
            Body::empty()
        } else {
            Body::from(body.to_string())
        })
        .unwrap();
    let res = iris_api::router(store.clone(), auth)
        .oneshot(req)
        .await
        .unwrap();
    let code = res.status();
    let body = to_bytes(res.into_body(), 1 << 20).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

/// Understanding stops at a draft before the model.
struct NoModel;

impl iris_understand::Model for NoModel {
    fn name(&self) -> &str {
        "none"
    }
    fn ask(&self, _: &str, _: &str) -> Result<iris_model::Reply, iris_model::Error> {
        panic!("a draft needs no model");
    }
}

/// The whole way: the draft goes to the trash, takes no change and no send,
/// comes back as a draft, and can leave.
#[tokio::test]
async fn a_deleted_draft_goes_to_the_trash_and_comes_back() {
    for b in both("way") {
        let id = b.draft();
        b.sync();
        let (code, first) = b.delete().await;
        assert_eq!(code, StatusCode::OK, "{first}");
        assert_eq!(first["draft"], "d-1");
        let cs = &first["changeset"];
        assert!(cs.is_string(), "{first}");
        for applied in [false, true] {
            if applied {
                b.step();
            }
            assert_eq!(b.trashed(&id), applied);
            // A second try gives the first answer.
            assert_eq!(b.delete().await, (StatusCode::OK, first.clone()));
            let (_, v) = b.call("GET", "/api/drafts/d-1", Value::Null).await;
            assert_eq!((&v["trashed"], &v["change"]), (&json!(true), &Value::Null));
            let (state, why, _) = b.submit(Verb::Send, "d-1", json!({}));
            assert_eq!((state.as_str(), why.as_deref()), ("denied", Some(IN_TRASH)));
        }
        let args = json!({"to": ["priya@example.com"], "subject": "Hello", "body": "New."});
        let (state, why, _) = b.submit(Verb::Draft, "d-1", args);
        assert_eq!(state, "denied", "{why:?}");

        let (code, starts) = b.restore(cs).await;
        assert_eq!((code, &starts["changeset"]), (StatusCode::OK, cs));
        assert_eq!(starts["back"], false);
        // The undo waits for its apply.
        let (code, v) = b.delete().await;
        assert_eq!(code, StatusCode::CONFLICT, "{v}");
        b.step();
        b.step();
        assert!(!b.trashed(&id));
        let writes = b.writes();
        let (code, back) = b.restore(cs).await;
        assert_eq!((code, &back["back"]), (StatusCode::OK, &json!(true)));
        b.step();
        assert_eq!(b.writes(), writes, "it is back already");
        let (_, v) = b.call("GET", "/api/drafts/d-1", Value::Null).await;
        assert_eq!(v["trashed"], Value::Null, "{v}");
        assert!(v["change"].is_string(), "{v}");
        let (state, why, send) = b.submit(Verb::Send, "d-1", json!({}));
        assert_eq!(state, "proposed", "{why:?}");
        let sent = b.release(send);
        assert!(matches!(sent, Outcome::Applied(_)), "{sent:?}");
    }
}

/// Each refusal writes nothing.
#[tokio::test]
async fn a_delete_that_cannot_be_says_why() {
    for b in both("no") {
        let made = || b.ids("SELECT count(*) FROM changeset")[0];
        b.draft();
        // The mirror has no message of the draft yet.
        let before = made();
        let (code, v) = b.delete().await;
        assert_eq!(code, StatusCode::CONFLICT, "{v}");
        assert!(v["error"].as_str().unwrap().contains("not see"), "{v}");
        b.sync();
        let old = json!({"version": "1.x.0"});
        let (code, v) = b.call("POST", "/api/drafts/d-1/delete", old).await;
        assert_eq!((code, &v["stale"]), (StatusCode::CONFLICT, &json!(true)));
        for uri in ["/api/drafts/d-9/delete", "/api/drafts/m-1/delete"] {
            let (code, _) = b.call("POST", uri, json!({"version": "1"})).await;
            assert_eq!(code, StatusCode::NOT_FOUND);
        }
        assert_eq!(made(), before);
        // A changeset that is no delete of this draft.
        for cs in ["cs-1", "cs-99", "x"] {
            assert_eq!(b.restore(&json!(cs)).await.0, StatusCode::NOT_FOUND, "{cs}");
        }
        let (state, ..) = b.submit(Verb::Send, "d-1", json!({}));
        assert_eq!(state, "proposed");
        let (code, v) = b.delete().await;
        assert_eq!(code, StatusCode::CONFLICT, "{v}");
        assert_eq!(v["error"], "The draft waits to send. Cancel it first.");
    }
}

/// Undo before the apply: nothing goes out. A delete after it is a new one,
/// and the Undo of the first one does not touch it.
#[tokio::test]
async fn an_undo_takes_back_only_its_own_delete() {
    for b in both("own") {
        let id = b.draft();
        b.sync();
        let writes = b.writes();
        let (_, first) = b.delete().await;
        assert_eq!(b.restore(&first["changeset"]).await.0, StatusCode::OK);
        b.step();
        assert_eq!((b.writes(), b.trashed(&id)), (writes, false));
        let (_, second) = b.delete().await;
        assert_ne!(first["changeset"], second["changeset"]);
        for applied in [false, true] {
            if applied {
                b.step();
            }
            let (code, v) = b.restore(&first["changeset"]).await;
            assert_eq!(code, StatusCode::CONFLICT, "{v}");
        }
        assert!(b.trashed(&id));
        assert_eq!(b.restore(&second["changeset"]).await.0, StatusCode::OK);
        b.step();
        b.step();
        assert!(!b.trashed(&id));
        // The same again, now with a delete that went out before the first undo.
        let (_, third) = b.delete().await;
        b.step();
        assert!(b.trashed(&id));
        assert_eq!(
            b.restore(&second["changeset"]).await.0,
            StatusCode::CONFLICT
        );
        b.step();
        assert!(b.trashed(&id), "{third}");
    }
}

/// The person moves the draft to the trash in the mail program. The mirror
/// does not know it yet, and the provider says so.
#[tokio::test]
async fn a_draft_in_the_trash_of_the_provider_never_leaves() {
    for b in both("theirs") {
        let id = b.draft();
        b.sync();
        let (_, _, send) = b.submit(Verb::Send, "d-1", json!({}));
        b.move_there(&id, true);
        let writes = b.writes();
        assert_eq!(b.release(send), Outcome::Denied(IN_TRASH.into()));
        if matches!(b.fake, Fake::Gmail(_)) {
            let args = json!({"to": ["priya@example.com"], "subject": "Hello", "body": "New."});
            let (state, why, change) = b.submit(Verb::Draft, "d-1", args);
            assert_eq!(state, "proposed", "{why:?}");
            b.step();
            let why = b
                .store
                .read(|c| {
                    Ok(c.query_row(
                        "SELECT reason FROM changeset_action WHERE id = ?1",
                        [change],
                        |r| r.get::<_, String>(0),
                    )?)
                })
                .unwrap();
            assert_eq!(why, IN_TRASH);
        }
        assert_eq!(b.writes(), writes);
        // A delete now moves nothing, so its Undo says where to go.
        let (code, v) = b.delete().await;
        assert_eq!(code, StatusCode::OK, "{v}");
        b.step();
        let (code, no) = b.restore(&v["changeset"]).await;
        assert_eq!(code, StatusCode::CONFLICT, "{no}");
        assert!(no["error"].as_str().unwrap().contains("mail program"));
        assert!(b.trashed(&id));
        // After the sync, Iris knows that it did not do it.
        b.sync();
        assert_eq!(
            b.delete().await,
            (StatusCode::OK, json!({"draft": "d-1", "changeset": null}))
        );
        b.move_there(&id, false);
        b.sync();
        let (_, v) = b.call("GET", "/api/drafts/d-1", Value::Null).await;
        assert_eq!(v["trashed"], Value::Null);
    }
}

/// The person deletes the draft in Iris, and then in the mail program before
/// Iris applies the delete. The Undo stops the delete of Iris, and says that the
/// draft is still in the trash.
#[tokio::test]
async fn an_undo_does_not_hide_a_delete_in_the_mail_program() {
    for b in both("theirs-first") {
        let id = b.draft();
        b.sync();
        let writes = b.writes();
        let (_, v) = b.delete().await;
        b.move_there(&id, true);
        b.sync();
        for _ in 0..2 {
            let (code, no) = b.restore(&v["changeset"]).await;
            assert_eq!(code, StatusCode::CONFLICT, "{no}");
            assert!(no["error"].as_str().unwrap().contains("mail program"));
        }
        assert!(b
            .ids("SELECT id FROM changeset_action WHERE state = 'approved'")
            .is_empty());
        b.step();
        assert_eq!((b.writes(), b.trashed(&id)), (writes, true));
    }
}

/// The person deletes the draft while the release reads it at the provider.
/// The claim checks again, so no send goes out.
#[test]
fn a_delete_during_the_release_wins() {
    let b = gmail("race");
    let id = b.draft();
    b.sync();
    let (_, _, send) = b.submit(Verb::Send, "d-1", json!({}));
    let other = Store::open(&b.dir).unwrap();
    let Fake::Gmail(fake) = &b.fake else {
        unreachable!()
    };
    fake.before_next_matching(&format!("/drafts/{id}"), move || {
        // The engine refuses a delete of a draft that waits to send. Another
        // program can still approve a trash of its message.
        let message = other
            .read(|c| Ok(draft_message(c, 1).unwrap().unwrap().message))
            .unwrap();
        let cs = iris_changeset::create(&other, &person(), now()).unwrap();
        let target = format!("m-{message}");
        iris_changeset::add_action(
            &other,
            cs,
            &person(),
            Verb::Trash,
            &[&target],
            &Map::new(),
            None,
        )
        .unwrap();
        iris_changeset::submit(&other, cs, &person(), "Trash.", now()).unwrap();
        other
            .write(|tx| {
                Ok(tx.execute(
                    "UPDATE changeset_action SET state = 'approved', decided_by = 'person',
                       decided_at = 1 WHERE changeset_id = ?1",
                    [cs],
                )?)
            })
            .unwrap();
    });
    assert_eq!(b.release(send), Outcome::Denied(IN_TRASH.into()));
    assert!(!fake.requests().iter().any(|r| r.contains("drafts/send")));
}

/// The Undo of a draft takes back the delete of this draft and nothing else.
#[tokio::test]
async fn an_undo_touches_no_other_mail() {
    let b = gmail("alone");
    b.draft();
    b.sync();
    let mine = b
        .store
        .read(|c| Ok(draft_message(c, 1).unwrap().unwrap().message))
        .unwrap();
    let other = b.ids(
        "SELECT ml.message_id FROM message_label ml JOIN label l ON l.id = ml.label_id
         WHERE l.provider_id = 'INBOX' ORDER BY 1 LIMIT 1",
    )[0];
    let states = |cs: i64| -> Vec<String> {
        b.store
            .read(|c| {
                Ok(
                    c.prepare("SELECT state FROM changeset_action WHERE changeset_id = ?1")?
                        .query_map([cs], |r| r.get(0))?
                        .collect::<rusqlite::Result<_>>()?,
                )
            })
            .unwrap()
    };
    // One action with both mails, and two actions.
    for actions in [vec![vec![mine, other]], vec![vec![mine], vec![other]]] {
        let cs = iris_changeset::create(&b.store, &person(), now()).unwrap();
        for ms in &actions {
            let ids: Vec<String> = ms.iter().map(|m| format!("m-{m}")).collect();
            let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
            iris_changeset::add_action(
                &b.store,
                cs,
                &person(),
                Verb::Trash,
                &ids,
                &Map::new(),
                None,
            )
            .unwrap();
        }
        iris_changeset::submit(&b.store, cs, &person(), "Trash.", now()).unwrap();
        b.store
            .write(|tx| {
                Ok(tx.execute(
                    "UPDATE changeset_action SET state = 'approved', decided_by = 'person',
                       decided_at = 1 WHERE changeset_id = ?1",
                    [cs],
                )?)
            })
            .unwrap();
        let answer = json!({"draft": "d-1", "changeset": null});
        assert_eq!(b.delete().await, (StatusCode::OK, answer));
        let id = json!(iris_changeset::format_changeset_id(cs));
        assert_eq!(b.restore(&id).await.0, StatusCode::NOT_FOUND);
        assert!(states(cs).iter().all(|s| s == "approved"));
        iris_changeset::withdraw(&b.store, cs, None).unwrap();
    }
}

/// A stopped mail that the person deletes is not in the Outbox any more. The
/// Undo brings it back there.
#[tokio::test]
async fn a_deleted_draft_is_no_stopped_mail() {
    let b = gmail("ended");
    b.draft();
    b.sync();
    b.submit(Verb::Send, "d-1", json!({}));
    iris_changeset::hold(&b.store, 1, now()).unwrap();
    iris_changeset::cancel_draft(&b.store, 1, now()).unwrap();
    let stopped = || async {
        let (code, v) = b
            .call("GET", "/api/outbox/ended?state=stopped", Value::Null)
            .await;
        assert_eq!(code, StatusCode::OK, "{v}");
        v["mails"].as_array().unwrap().len()
    };
    assert_eq!(stopped().await, 1);
    let (_, v) = b.delete().await;
    assert_eq!(stopped().await, 0, "before the apply");
    b.step();
    assert_eq!(stopped().await, 0);
    assert_eq!(b.restore(&v["changeset"]).await.0, StatusCode::OK);
    b.step();
    b.step();
    assert_eq!(stopped().await, 1);
}

/// The person empties the trash after the delete: Undo says that the draft is
/// not there, and does not say that it is back.
#[tokio::test]
async fn an_undo_after_the_trash_is_empty_says_so() {
    let b = gmail("empty");
    let id = b.draft();
    b.sync();
    let (_, v) = b.delete().await;
    b.step();
    let message = b.mail.draft_raw(TOKEN, &id).unwrap().message.id;
    let Fake::Gmail(fake) = &b.fake else {
        unreachable!()
    };
    assert!(fake.delete_message(&message));
    iris_sync::sync(&b.store, &*b.mail, 1, TOKEN).unwrap();
    let (code, no) = b.restore(&v["changeset"]).await;
    assert_eq!(code, StatusCode::CONFLICT, "{no}");
    assert!(no["error"].as_str().unwrap().contains("any more"), "{no}");
}

/// The undo of a delete has two steps. After the first one the draft is out of
/// the trash. A delete before the second one waits for it.
#[tokio::test]
async fn a_delete_waits_for_both_steps_of_the_undo() {
    for b in both("steps") {
        let id = b.draft();
        b.sync();
        let (_, v) = b.delete().await;
        b.step();
        assert_eq!(b.restore(&v["changeset"]).await.0, StatusCode::OK);
        let open = || b.ids("SELECT id FROM changeset_action WHERE state = 'approved' ORDER BY id");
        // The engine can stop between the two steps.
        let mut renew = || Some(TOKEN.to_string());
        let mut token = Token {
            token: TOKEN.into(),
            renew: &mut renew,
            refused: false,
        };
        iris_apply::apply(&b.store, &*b.mail, &mut token, 1, open()[0]).unwrap();
        assert!(!b.trashed(&id));
        assert_eq!(open().len(), 1, "the second step waits");
        let all = b.ids("SELECT id FROM changeset");
        let (code, no) = b.delete().await;
        assert_eq!(code, StatusCode::CONFLICT, "{no}");
        assert!(
            no["error"]
                .as_str()
                .unwrap()
                .contains("brings the draft back"),
            "{no}"
        );
        assert_eq!(b.ids("SELECT id FROM changeset"), all);
        b.step();
        assert!(open().is_empty());
        assert_eq!(b.restore(&v["changeset"]).await.0, StatusCode::OK);
        assert_eq!(b.delete().await.0, StatusCode::OK);
        b.step();
        assert!(b.trashed(&id));
    }
}

/// A mail with the `Message-ID` of the draft goes to the trash from its own
/// page, and then it is gone. The Undo of the draft does not touch its delete.
#[tokio::test]
async fn an_undo_does_not_take_the_delete_of_a_mail_that_is_gone() {
    let b = gmail("gone-other");
    b.draft();
    b.sync();
    let other = b.ids(
        "SELECT ml.message_id FROM message_label ml JOIN label l ON l.id = ml.label_id
         WHERE l.provider_id = 'INBOX' ORDER BY 1 LIMIT 1",
    )[0];
    b.store
        .write(|tx| {
            tx.execute(
                "INSERT OR REPLACE INTO header(message_id, from_addr, message_id_hdr)
                 SELECT ?1, 'owner@example.com', message_id_hdr FROM draft",
                [other],
            )?;
            Ok(())
        })
        .unwrap();
    let (state, _, action) = b.submit(Verb::Trash, &format!("m-{other}"), json!({}));
    assert_eq!(state, "proposed");
    let cs = b.ids("SELECT max(id) FROM changeset")[0];
    b.store
        .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [other])?))
        .unwrap();
    let id = json!(iris_changeset::format_changeset_id(cs));
    assert_eq!(b.restore(&id).await.0, StatusCode::NOT_FOUND);
    let approved = b.ids("SELECT id FROM changeset_action WHERE state = 'approved'");
    assert_eq!(approved, [action]);
}

/// The same before the next sync: the engine cannot know it, so `back` is
/// `false`. The provider does not have the draft, and the entry of the undo says
/// that it moved nothing.
#[tokio::test]
async fn an_undo_that_the_provider_refuses_is_never_back() {
    let b = gmail("empty-early");
    let id = b.draft();
    b.sync();
    let (_, v) = b.delete().await;
    b.step();
    let message = b.mail.draft_raw(TOKEN, &id).unwrap().message.id;
    let Fake::Gmail(fake) = &b.fake else {
        unreachable!()
    };
    assert!(fake.delete_message(&message));
    let (code, first) = b.restore(&v["changeset"]).await;
    assert_eq!((code, &first["back"]), (StatusCode::OK, &json!(false)));
    b.step();
    let done = b.ids(
        "SELECT lm.done FROM ledger_message lm JOIN ledger l ON l.id = lm.ledger_id
         JOIN changeset_action a ON a.id = l.action_id WHERE a.verb = 'untrash'",
    );
    assert!(!done.contains(&1), "the entry of the undo moved nothing");
    let (_, now) = b.call("GET", "/api/drafts/d-1", Value::Null).await;
    assert_ne!(now["trashed"], Value::Null, "{now}");
    iris_sync::sync(&b.store, &*b.mail, 1, TOKEN).unwrap();
    let (code, no) = b.restore(&v["changeset"]).await;
    assert_eq!(code, StatusCode::CONFLICT, "{no}");
}

/// The person takes the draft out of the trash in the mail program. The Undo of
/// the delete then has nothing to do.
#[tokio::test]
async fn an_undo_of_a_draft_that_is_back_makes_no_call() {
    for b in both("back") {
        let id = b.draft();
        b.sync();
        let (_, v) = b.delete().await;
        b.step();
        b.move_there(&id, false);
        b.sync();
        let writes = b.writes();
        let (code, done) = b.restore(&v["changeset"]).await;
        assert_eq!((code, &done["back"]), (StatusCode::OK, &json!(true)));
        b.step();
        assert_eq!((b.writes(), b.trashed(&id)), (writes, false));
    }
}

/// Undo while the apply writes: the engine says to wait, and a later try
/// brings the draft back.
#[tokio::test]
async fn an_undo_waits_for_the_write() {
    let b = gmail("writing");
    let id = b.draft();
    b.sync();
    let (_, v) = b.delete().await;
    let cs = v["changeset"].as_str().unwrap();
    let row = iris_changeset::parse_changeset_id(cs).unwrap();
    let Fake::Gmail(fake) = &b.fake else {
        unreachable!()
    };
    let other = Store::open(&b.dir).unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    fake.before_next_matching("/trash", move || {
        let r = iris_apply::restore_draft(&other, 1, row, now());
        tx.send(format!("{r:?}")).unwrap();
    });
    b.step();
    assert_eq!(rx.recv().unwrap(), "Ok(Some(Writing))");
    assert!(b.trashed(&id));
    assert_eq!(b.restore(&v["changeset"]).await.0, StatusCode::OK);
    b.step();
    assert!(!b.trashed(&id));
}

/// The message of the draft has a new ID at the provider before the apply.
/// The delete fails, and the draft stays as it is.
#[tokio::test]
async fn a_delete_of_a_changed_draft_leaves_the_new_one() {
    let b = gmail("changed");
    let id = b.draft();
    b.sync();
    let (code, _) = b.delete().await;
    assert_eq!(code, StatusCode::OK);
    let Fake::Gmail(fake) = &b.fake else {
        unreachable!()
    };
    let raw = b.mail.draft_raw(TOKEN, &id).unwrap().raw.unwrap();
    assert!(fake.edit_draft(&id, &raw));
    b.step();
    assert!(!b.trashed(&id));
    b.sync();
    let (_, v) = b.call("GET", "/api/drafts/d-1", Value::Null).await;
    assert_eq!(v["trashed"], Value::Null, "{v}");
}

/// Which message is the draft: only a live one of the owner with the same ID.
/// Two of one kind are no answer.
#[test]
fn two_messages_with_one_id_are_no_answer() {
    let b = gmail("two");
    b.draft();
    b.sync();
    let found = || {
        b.store
            .read(|c| Ok(draft_message(c, 1).unwrap().map(|m| (m.message, m.trashed))))
            .unwrap()
    };
    let (mine, _) = found().unwrap();
    let other = b.ids("SELECT id FROM message ORDER BY id LIMIT 1")[0];
    let sql = |sql: &str| {
        b.store.write(|tx| Ok(tx.execute(sql, [other])?)).unwrap();
    };
    let label = |name: &str| {
        sql(&format!(
            "INSERT OR IGNORE INTO message_label(message_id, label_id)
             SELECT ?1, id FROM label WHERE provider_id = '{name}'"
        ))
    };
    sql("DELETE FROM message_label WHERE message_id = ?1");
    sql(
        "INSERT OR REPLACE INTO header(message_id, from_addr, message_id_hdr)
         SELECT ?1, 'stranger@example.net', message_id_hdr FROM draft WHERE ?1 > 0",
    );
    label("DRAFT");
    assert_eq!(found(), Some((mine, false)), "a message of a stranger");
    sql("UPDATE header SET from_addr = 'owner@example.com' WHERE message_id = ?1");
    assert_eq!(found(), None, "two drafts");
    label("TRASH");
    assert_eq!(found(), Some((mine, false)), "the draft before the trash");
    sql(&format!(
        "UPDATE message SET gone_at = 1 WHERE id = {mine} AND ?1 > 0"
    ));
    assert_eq!(found(), Some((other, true)));
}
