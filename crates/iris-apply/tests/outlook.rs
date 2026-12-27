//! The apply of approved actions to an Outlook mailbox through the Graph
//! provider, at the fake Graph server (card R6-15, spec
//! `docs/specs/2026-11-17-outlook-provider.md` section 6). No network.

use std::path::PathBuf;
use std::time::Duration;

use iris_apply::{apply, Outcome, Token};
use iris_fakegraph::FakeGraph;
use iris_graph::{Config, Graph, Outlook};
use iris_provider::Provider;
use iris_store::Store;
use iris_synth::Mailbox;
use rusqlite::params;

const TOKEN: &str = "test-token";
const OWNER: &str = "owner@example.com";
const PERSON: &str = "decided_by = 'person', decided_at = 2";

struct Box {
    fake: FakeGraph,
    outlook: Outlook,
    store: Store,
    account: i64,
    dir: PathBuf,
}

impl Drop for Box {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn setup(name: &str) -> Box {
    let fake = FakeGraph::start(Mailbox::new(7, 120)).unwrap();
    let outlook = Outlook::new(Graph::new(Config {
        base_url: fake.base_url(),
        backoff_start: Duration::from_millis(1),
        backoff_max: Duration::from_millis(4),
        ..Config::default()
    }));
    let dir = std::env::temp_dir().join(format!("iris-apply-o-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    let account = store.add_account("outlook", OWNER).unwrap();
    iris_sync::sync(&store, &outlook, account, TOKEN).unwrap();
    store
        .write(|tx| {
            tx.execute(
                "INSERT INTO policy_version(text, sha256, confirmed_at)
                 VALUES ('version = 0\nmode = \"apply\"\n', 'h', 0)",
                [],
            )?;
            // No sender is hostile in these tests.
            tx.execute("UPDATE message SET hostile = NULL", [])?;
            tx.execute("DELETE FROM sender WHERE kind = 'hostile'", [])?;
            Ok(())
        })
        .unwrap();
    Box {
        fake,
        outlook,
        store,
        account,
        dir,
    }
}

impl Box {
    /// Message rows of the fake folder `folder`.
    fn in_folder(&self, folder: &str, n: usize) -> Vec<i64> {
        let ids: Vec<String> = self
            .fake
            .messages()
            .into_iter()
            .filter(|(_, f)| f == folder)
            .map(|(id, _)| id)
            .take(n)
            .collect();
        ids.iter()
            .map(|id| {
                self.store
                    .read(|c| {
                        Ok(c.query_row(
                            "SELECT id FROM message WHERE provider_id = ?1",
                            [id],
                            |r| r.get(0),
                        )?)
                    })
                    .unwrap()
            })
            .collect()
    }

    fn approved(&self, verb: &str, args: &str, messages: &[i64]) -> i64 {
        let ids: Vec<String> = messages.iter().map(|m| format!("\"m-{m}\"")).collect();
        let targets = format!("{{\"messages\":[{}]}}", ids.join(","));
        self.store
            .write(|tx| {
                tx.execute(
                    "INSERT INTO changeset(author_kind, created_at) VALUES ('agent', 0)",
                    [],
                )?;
                let cs = tx.last_insert_rowid();
                tx.execute(
                    "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
                     VALUES (?1, 1, 1, ?2, ?3, ?4)",
                    params![cs, verb, targets, args],
                )?;
                let a = tx.last_insert_rowid();
                for m in messages {
                    tx.execute(
                        "INSERT INTO action_message(action_id, message_id) VALUES (?1, ?2)",
                        params![a, m],
                    )?;
                }
                let (_, h) = iris_changeset::hash(tx, a).unwrap();
                tx.execute(
                    "UPDATE changeset_action SET hash = ?2 WHERE id = ?1",
                    params![a, h],
                )?;
                tx.execute(
                    "UPDATE changeset SET why = 'w', submitted_at = ?2 WHERE id = ?1",
                    params![cs, now()],
                )?;
                tx.execute(
                    &format!(
                        "UPDATE changeset_action SET state = 'approved', {PERSON} WHERE id = ?1"
                    ),
                    [a],
                )?;
                Ok(a)
            })
            .unwrap()
    }

    fn apply(&self, action: i64) -> Outcome {
        let mut renew = || Some(TOKEN.to_string());
        let mut token = Token {
            token: TOKEN.into(),
            renew: &mut renew,
            refused: false,
        };
        apply(&self.store, &self.outlook, &mut token, self.account, action).unwrap()
    }

    fn provider_id(&self, message: i64) -> String {
        self.store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT provider_id FROM message WHERE id = ?1",
                    [message],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    }

    /// The labels of a message at Outlook, sorted.
    fn outlook_labels(&self, message: i64) -> Vec<String> {
        let mut l = self
            .outlook
            .minimal(TOKEN, &self.provider_id(message))
            .unwrap()
            .label_ids;
        l.sort();
        l
    }

    /// The address of a message in the mirror.
    fn link(&self, message: i64) -> Option<String> {
        self.store
            .read(|c| {
                let sql = "SELECT web_link FROM message WHERE id = ?1";
                Ok(c.query_row(sql, [message], |r| r.get(0))?)
            })
            .unwrap()
    }

    /// The address of a message at Outlook.
    fn outlook_link(&self, message: i64) -> Option<String> {
        self.outlook
            .minimal(TOKEN, &self.provider_id(message))
            .unwrap()
            .web_link
    }

    fn mirror_labels(&self, message: i64) -> Vec<String> {
        self.store
            .read(|c| {
                let mut st = c.prepare(
                    "SELECT l.provider_id FROM message_label ml JOIN label l ON l.id = ml.label_id
                     WHERE ml.message_id = ?1 ORDER BY 1",
                )?;
                let rows = st.query_map([message], |r| r.get(0))?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .unwrap()
    }

    /// The count of write requests at the fake: PATCH and move.
    fn writes(&self) -> usize {
        self.fake
            .requests()
            .iter()
            .filter(|r| r.starts_with("PATCH") || r.contains("/move"))
            .count()
    }

    fn undo(&self, action: i64) -> Vec<Outcome> {
        let entry: i64 = self
            .store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT id FROM ledger WHERE action_id = ?1",
                    [action],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        let actions = iris_apply::undo(&self.store, entry, now()).unwrap();
        actions.iter().map(|&a| self.apply(a)).collect()
    }

    fn sync(&self) {
        iris_sync::sync(&self.store, &self.outlook, self.account, TOKEN).unwrap();
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

fn changed(o: Outcome) -> u64 {
    match o {
        Outcome::Applied(c) => c.changed,
        other => panic!("{other:?}"),
    }
}

fn failed(o: Outcome) -> String {
    match o {
        Outcome::Failed { counts, error } => {
            assert_eq!(counts.changed, 0, "{error}");
            error
        }
        other => panic!("{other:?}"),
    }
}

/// Outlook can give a message a new address when it moves. So the mirror has the
/// address of now after each write of Iris, before the next sync.
#[test]
fn a_move_leaves_no_old_link() {
    let b = setup("link");
    let m = b.in_folder("F-inbox", 1)[0];
    let (link, now) = (|| b.link(m), || b.outlook_link(m));
    assert!(link().is_some());
    // A mark or a category is not a move.
    let read = if b.outlook_labels(m).contains(&"UNREAD".to_string()) {
        "read"
    } else {
        "unread"
    };
    b.apply(b.approved(read, "{}", &[m]));
    b.apply(b.approved("label", r#"{"label":"Blue category"}"#, &[m]));
    assert_eq!(link(), now());
    for verb in ["archive", "trash"] {
        let before = link();
        let a = b.approved(verb, "{}", &[m]);
        assert_eq!(changed(b.apply(a)), 1);
        assert_ne!(before, now(), "{verb}: the fake gives a new address");
        assert_eq!(link(), now(), "{verb}");
        b.undo(a);
        assert_eq!(link(), now(), "undo of {verb}");
    }
    // Outlook gives no address with a mark: the stored one goes, as in a sync.
    b.fake.hide_web_links(true);
    b.apply(b.approved(if read == "read" { "unread" } else { "read" }, "{}", &[m]));
    assert_eq!(link(), None);
}

/// Iris can stop at each point of a move. So the old address goes in the transaction that starts
/// the call, and the answer of Outlook brings the new one. A refusal moves nothing.
#[test]
fn no_old_address_stays_while_a_move_runs() {
    let b = setup("link-stop");
    let m = b.in_folder("F-inbox", 1)[0];
    let seen = || -> Vec<Option<String>> {
        b.store
            .write(|tx| {
                let all = tx
                    .prepare("SELECT link FROM spy")?
                    .query_map([], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?;
                tx.execute("DELETE FROM spy", [])?;
                Ok(all)
            })
            .unwrap()
    };
    // What the store has when the call starts, and when the entry says that it is done.
    b.store
        .write(|tx| {
            Ok(tx.execute_batch(&format!(
                "CREATE TABLE spy(link TEXT);
                 CREATE TRIGGER spy_call AFTER UPDATE OF call ON ledger
                   BEGIN INSERT INTO spy SELECT web_link FROM message WHERE id = {m}; END;
                 CREATE TRIGGER spy_done AFTER UPDATE OF done ON ledger_message
                   BEGIN INSERT INTO spy SELECT web_link FROM message WHERE id = {m}; END;"
            ))?)
        })
        .unwrap();
    for verb in ["archive", "trash"] {
        let a = b.approved(verb, "{}", &[m]);
        assert_eq!(changed(b.apply(a)), 1);
        assert_eq!(seen(), [None, None], "{verb}");
        b.undo(a);
        let undo = seen();
        assert!(
            undo.len() >= 2 && undo.iter().all(Option::is_none),
            "{undo:?}"
        );
        assert_eq!(b.link(m), b.outlook_link(m), "undo of {verb}");
        // The profile, the read of step 2 and the read of the plan pass; Outlook refuses the move.
        let before = b.link(m);
        assert!(before.is_some());
        let a = b.approved(verb, "{}", &[m]);
        b.fake
            .fail_next(&[(0, None), (0, None), (0, None), (400, None)]);
        failed(b.apply(a));
        assert_eq!(seen(), [None], "{verb}, refused");
        assert_eq!((b.link(m), b.outlook_link(m)), (before.clone(), before));
    }
    // Another program moved the mail after the read of step 2, so the stored address is old when
    // the call starts. The refusal brings the address of now. A read that fails leaves the
    // address to the next sync.
    b.store
        .write(|tx| {
            Ok(tx.execute_batch(&format!(
                "CREATE TRIGGER other_program AFTER INSERT ON ledger
                   BEGIN UPDATE message SET web_link = 'https://old.example/' WHERE id = {m}; END;"
            ))?)
        })
        .unwrap();
    for read in [0, 400] {
        let a = b.approved("trash", "{}", &[m]);
        let refused = [(0, None), (0, None), (0, None), (400, None), (read, None)];
        b.fake.fail_next(&refused);
        failed(b.apply(a));
        let want = match read {
            0 => b.outlook_link(m),
            _ => Some("https://old.example/".to_string()),
        };
        assert_eq!(b.link(m), want);
    }
}

/// Each verb changes Outlook, the undo returns it, and the mirror has the
/// labels of Outlook after each write, before and after a sync.
#[test]
fn each_verb_and_its_undo_change_outlook() {
    let b = setup("verbs");
    let ms = b.in_folder("F-inbox", 4);
    let has = |m: i64, l: &str| b.outlook_labels(m).iter().any(|x| x == l);
    type Done = fn(&[String]) -> bool;
    let cases: [(&str, &str, Done); 5] = [
        ("archive", "{}", |l| {
            l.iter().any(|x| x == "folder:F-archive")
        }),
        ("unread", "{}", |l| l.iter().any(|x| x == "UNREAD")),
        ("read", "{}", |l| !l.iter().any(|x| x == "UNREAD")),
        ("trash", "{}", |l| l.iter().any(|x| x == "TRASH")),
        ("label", r#"{"label":"Blue category"}"#, |l| {
            l.iter().any(|x| x == "category:Blue category")
        }),
    ];
    for (verb, args, done) in cases {
        let before: Vec<Vec<String>> = ms.iter().map(|&m| b.outlook_labels(m)).collect();
        let a = b.approved(verb, args, &ms);
        assert!(changed(b.apply(a)) > 0, "{verb}: the test changes nothing");
        for &m in &ms {
            assert!(
                done(&b.outlook_labels(m)),
                "{verb}: {:?}",
                b.outlook_labels(m)
            );
            // The mirror has one folder label before any sync.
            assert_eq!(b.mirror_labels(m), b.outlook_labels(m), "{verb}, no sync");
        }
        b.sync();
        for &m in &ms {
            assert_eq!(b.mirror_labels(m), b.outlook_labels(m), "{verb}");
        }
        let outcomes = b.undo(a);
        assert!(
            outcomes.iter().all(|o| matches!(o, Outcome::Applied(_))),
            "{verb}: {outcomes:?}"
        );
        for (i, &m) in ms.iter().enumerate() {
            assert_eq!(b.outlook_labels(m), before[i], "{verb} undo");
            // An inbox move from a synced archive, before any sync.
            assert_eq!(b.mirror_labels(m), before[i], "{verb} undo, no sync");
        }
    }
    assert!(has(ms[0], "INBOX"));
}

/// A label action on a folder label, a move out of a user folder and a
/// category that does not exist each fail before any write.
#[test]
fn the_refusals_come_before_any_write() {
    let b = setup("refusals");
    let inbox = b.in_folder("F-inbox", 2);
    let before = b.writes();
    let a = b.approved("label", r#"{"label":"Folders/Receipts"}"#, &inbox);
    let e = failed(b.apply(a));
    assert!(e.contains("folder"), "{e}");
    let user_folder = b.in_folder("F-old", 1);
    assert_eq!(user_folder.len(), 1);
    // An archive of a message with no INBOX label changes nothing.
    let a = b.approved("archive", "{}", &user_folder);
    assert_eq!(changed(b.apply(a)), 0);
    let a = b.approved("trash", "{}", &user_folder);
    let e = failed(b.apply(a));
    assert!(e.contains("inbox"), "{e}");
    let a = b.approved("label", r#"{"label":"Never made"}"#, &inbox);
    let e = failed(b.apply(a));
    assert!(e.contains("Outlook"), "{e}");
    assert_eq!(b.writes(), before, "no write request");
    assert_eq!(b.fake.messages()[&b.provider_id(user_folder[0])], "F-old");
}

/// A category write keeps the categories that another client added: the
/// new list comes from the read of the call.
#[test]
fn a_label_keeps_the_other_categories() {
    let b = setup("categories");
    let m = b.in_folder("F-inbox", 1)[0];
    let id = b.provider_id(m);
    assert!(b.fake.set_categories(&id, &["Receipts", "Other client"]));
    let a = b.approved("label", r#"{"label":"Blue category"}"#, &[m]);
    assert_eq!(changed(b.apply(a)), 1);
    let l = b.outlook_labels(m);
    for c in ["Receipts", "Other client", "Blue category"] {
        assert!(l.contains(&format!("category:{c}")), "{l:?}");
    }
}

/// Issue #656: `label` and `unlabel` can use a category that is not on the
/// master list while a message has it, and each undo returns the messages.
#[test]
fn a_category_outside_the_master_list_can_be_used_and_undone() {
    let b = setup("unlisted");
    let ms = b.in_folder("F-inbox", 2);
    b.fake.unlist_category("Other app");
    assert!(b.fake.set_categories(&b.provider_id(ms[0]), &["Other app"]));
    b.sync();
    let has = |m: i64| {
        let l = b.outlook_labels(m);
        assert_eq!(b.mirror_labels(m), l);
        l.contains(&"category:Other app".to_string())
    };
    let args = r#"{"label":"Other app"}"#;
    let add = b.approved("label", args, &ms[1..]);
    assert_eq!(changed(b.apply(add)), 1);
    assert!(has(ms[0]) && has(ms[1]));
    for o in b.undo(add) {
        assert_eq!(changed(o), 1);
    }
    assert!(has(ms[0]) && !has(ms[1]));
    // The last message that has it.
    let remove = b.approved("unlabel", args, &ms[..1]);
    assert_eq!(changed(b.apply(remove)), 1);
    assert!(!has(ms[0]));
    b.sync();
    for o in b.undo(remove) {
        assert_eq!(changed(o), 1);
    }
    assert!(has(ms[0]));
    // A category that no message has is not made.
    let e = failed(b.apply(b.approved("label", r#"{"label":"Never made"}"#, &ms)));
    assert!(e.contains("Outlook"), "{e}");
}

/// A failed read after a successful move leaves the complete labels of
/// before the move in the mirror, never a message with no folder label.
#[test]
fn a_failed_read_after_a_move_keeps_the_labels_of_before() {
    let b = setup("move-read");
    let m = b.in_folder("F-inbox", 1)[0];
    let before = b.mirror_labels(m);
    assert!(before.contains(&"INBOX".to_string()));
    let a = b.approved("archive", "{}", &[m]);
    // The profile, the read of step 2, the read of the plan and the move
    // pass; the read after the move fails.
    b.fake
        .fail_next(&[(0, None), (0, None), (0, None), (0, None), (400, None)]);
    assert_eq!(changed(b.apply(a)), 1);
    assert!(b
        .outlook_labels(m)
        .contains(&"folder:F-archive".to_string()));
    assert_eq!(b.mirror_labels(m), before);
    // The address of before the move can be wrong now, so there is none.
    assert_eq!(b.link(m), None);
    b.sync();
    assert_eq!(b.mirror_labels(m), b.outlook_labels(m));
    assert_eq!(b.link(m), b.outlook_link(m));
}

/// Iris does not know if Outlook moved the mail. The person looks at it, so its address is
/// the one of now.
#[test]
fn a_mail_to_check_has_the_address_of_now() {
    let b = setup("check-link");
    let m = b.in_folder("F-inbox", 1)[0];
    // The profile, the read of step 2 and the read of the plan pass; the move gets no answer.
    b.fake
        .fail_next(&[(0, None), (0, None), (0, None), (500, None)]);
    let a = b.approved("archive", "{}", &[m]);
    b.apply(a);
    let unknown: i64 = b
        .store
        .read(|c| {
            let sql = "SELECT count(*) FROM ledger_message WHERE listed = 'unknown'";
            Ok(c.query_row(sql, [], |r| r.get(0))?)
        })
        .unwrap();
    assert_eq!(unknown, 1);
    assert!(b.link(m).is_some());
    assert_eq!(b.link(m), b.outlook_link(m));
}
