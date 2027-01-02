//! The apply of approved actions at the fake Gmail server (specification 2,
//! sections 7.2 and 10). No network, and no real mailbox. The tests write
//! the approved actions with raw SQL, as the changeset store does.

use std::path::PathBuf;
use std::time::Duration;

use iris_apply::{apply, Error, Outcome, Token};
use iris_fakegmail::FakeGmail;
use iris_gmail::{Config, Gmail};
use iris_store::Store;
use iris_synth::Mailbox;
use rusqlite::params;

const TOKEN: &str = "test-token";
const OWNER: &str = "owner@example.com";
const APPLY_POLICY: &str = "version = 0\nmode = \"apply\"\n";

struct Box {
    fake: FakeGmail,
    gmail: Gmail,
    store: Store,
    account: i64,
    dir: PathBuf,
    /// The job of the author of each next changeset (a job session).
    job: std::sync::Mutex<Option<i64>>,
}

impl Drop for Box {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// A synced mirror of a synthetic mailbox of `n` messages. With `policy`,
/// the active policy has this text and the rule ID 1.
fn setup(name: &str, n: usize, policy: Option<&str>) -> Box {
    let fake = FakeGmail::start(Mailbox::new(7, n)).unwrap();
    let gmail = Gmail::new(Config {
        base_url: fake.base_url(),
        quota_per_minute: 10_000_000,
        backoff_start: Duration::from_millis(1),
        backoff_max: Duration::from_millis(4),
        ..Config::default()
    });
    let dir = std::env::temp_dir().join(format!("iris-apply-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    let account = store.add_account("gmail", OWNER).unwrap();
    iris_sync::sync(&store, &gmail, account, TOKEN).unwrap();
    if let Some(text) = policy {
        store
            .write(|tx| {
                tx.execute(
                    "INSERT INTO policy_version(text, sha256, confirmed_at) VALUES (?1, 'h', 0)",
                    [text],
                )?;
                tx.execute("INSERT INTO policy_rule_id(id) VALUES (1)", [])?;
                Ok(())
            })
            .unwrap();
    }
    Box {
        fake,
        gmail,
        store,
        account,
        dir,
        job: Default::default(),
    }
}

impl Box {
    /// Message row IDs whose mirror labels match the SQL condition on `l`.
    fn messages(&self, with: &str, limit: usize) -> Vec<i64> {
        self.store
            .read(|c| {
                let mut st = c.prepare(&format!(
                    "SELECT m.id FROM message m WHERE m.gone_at IS NULL AND {with} \
                     ORDER BY m.id LIMIT {limit}"
                ))?;
                let rows = st.query_map([], |r| r.get(0))?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .unwrap()
    }

    /// An action of `verb` on `messages`, submitted and approved by
    /// `decision`. Gives the action ID.
    fn approved(&self, verb: &str, messages: &[i64], decision: &str) -> i64 {
        self.approved_at(verb, messages, decision, now())
    }

    /// As `approved`, with the submit time `submitted` (milliseconds).
    fn approved_at(&self, verb: &str, messages: &[i64], decision: &str, submitted: i64) -> i64 {
        self.approved_args(verb, "{}", messages, decision, submitted)
    }

    /// A `label` or `unlabel` action of the label `name`, approved by a
    /// person.
    fn labelled(&self, verb: &str, name: &str, messages: &[i64]) -> i64 {
        let args = serde_json::json!({ "label": name }).to_string();
        self.approved_args(verb, &args, messages, PERSON, now())
    }

    fn approved_args(
        &self,
        verb: &str,
        args: &str,
        messages: &[i64],
        decision: &str,
        submitted: i64,
    ) -> i64 {
        let ids: Vec<String> = messages.iter().map(|m| format!("\"m-{m}\"")).collect();
        let targets = format!("{{\"messages\":[{}]}}", ids.join(","));
        self.approved_targets(verb, args, &targets, messages, decision, submitted)
    }

    /// As `approved_args`, with the targets `targets` and the resolved
    /// messages `messages`.
    fn approved_targets(
        &self,
        verb: &str,
        args: &str,
        targets: &str,
        messages: &[i64],
        decision: &str,
        submitted: i64,
    ) -> i64 {
        self.store
            .write(|tx| {
                let job = self.job.lock().unwrap().map(iris_job::format_job_id);
                tx.execute(
                    "INSERT INTO changeset(author_kind, author_session, author_job, created_at)
                     VALUES ('agent', CASE WHEN ?1 IS NULL THEN NULL ELSE 'se-1' END, ?1, 0)",
                    [job],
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
                    params![cs, submitted],
                )?;
                tx.execute(
                    &format!(
                        "UPDATE changeset_action SET state = 'approved', {decision} WHERE id = ?1"
                    ),
                    [a],
                )?;
                Ok(a)
            })
            .unwrap()
    }

    fn apply(&self, action: i64) -> iris_apply::Result<Outcome> {
        self.apply_as(self.account, action, &mut || Some(TOKEN.into()))
    }

    fn apply_as(
        &self,
        account: i64,
        action: i64,
        renew: &mut dyn FnMut() -> Option<String>,
    ) -> iris_apply::Result<Outcome> {
        let mut token = Token {
            token: TOKEN.into(),
            renew,
            refused: false,
        };
        apply(&self.store, &self.gmail, &mut token, account, action)
    }

    /// True if the action has a ledger row in `writing`.
    fn writing(&self, action: i64) -> bool {
        self.store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT EXISTS (SELECT 1 FROM ledger WHERE action_id = ?1 AND state = 'writing')",
                    [action],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    }

    /// The ledger row of an `archive` apply that stopped: each message in
    /// call 1, and the row at `call`.
    fn stopped(&self, action: i64, messages: &[i64], call: i64) {
        self.store
            .write(|tx| {
                tx.execute(
                    "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
                     VALUES (?1, ?2, '{\"call\":\"batchModify\",\"add\":[],\"remove\":[\"INBOX\"],\"calls\":1}', 'writing', 'inverse', 1)",
                    params![action, self.account],
                )?;
                let l = tx.last_insert_rowid();
                for m in messages {
                    tx.execute(
                        "INSERT INTO ledger_message(ledger_id, message_id, call, pre, post)
                         VALUES (?1, ?2, 1, '[\"INBOX\"]', '[]')",
                        params![l, m],
                    )?;
                }
                tx.execute(
                    "UPDATE ledger SET call = ?2 WHERE id = ?1",
                    params![l, call],
                )?;
                Ok(())
            })
            .unwrap();
    }

    /// The ledger row of an action: its state, its call, and for each
    /// message its `pre`, `post`, `done` and `listed`.
    #[allow(clippy::type_complexity)]
    fn ledger(
        &self,
        action: i64,
    ) -> (
        String,
        i64,
        Vec<(i64, String, String, bool, Option<String>)>,
    ) {
        self.store
            .read(|c| {
                let (id, state, call): (i64, String, i64) = c.query_row(
                    "SELECT id, state, call FROM ledger WHERE action_id = ?1",
                    [action],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?;
                let mut st = c.prepare(
                    "SELECT message_id, pre, post, done, listed FROM ledger_message
                     WHERE ledger_id = ?1 ORDER BY 1",
                )?;
                let rows = st.query_map([id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
                })?;
                Ok((state, call, rows.collect::<rusqlite::Result<_>>()?))
            })
            .unwrap()
    }

    /// The document of the changeset of `action` passes the published
    /// schema.
    fn check_document(&self, action: i64) {
        let cs: i64 = self
            .store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT changeset_id FROM changeset_action WHERE id = ?1",
                    [action],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        let mut out = Vec::new();
        iris_changeset::write_document(&self.store, cs, &mut out).unwrap();
        let doc: serde_json::Value = serde_json::from_slice(&out).unwrap();
        let errors: Vec<String> = iris_spec::validator("changeset")
            .iter_errors(&doc)
            .map(|e| format!("{e} at {}", e.instance_path()))
            .collect();
        assert!(errors.is_empty(), "{errors:#?}\n{doc}");
    }

    fn state(&self, action: i64) -> (String, String) {
        self.store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT state, decided_by FROM changeset_action WHERE id = ?1",
                    [action],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .unwrap()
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

    /// The labels of a message at Gmail, sorted.
    fn gmail_labels(&self, message: i64) -> Vec<String> {
        let mut l = self
            .gmail
            .minimal(TOKEN, &self.provider_id(message))
            .unwrap()
            .label_ids;
        l.sort();
        l
    }

    /// The labels of a message in the mirror, sorted.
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

    fn calls(&self, path: &str) -> usize {
        self.fake
            .requests()
            .iter()
            .filter(|r| r.starts_with("POST") && r.contains(path))
            .count()
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// The provider ID of the user label `name` in the mirror.
fn label_id(b: &Box, name: &str) -> Option<String> {
    b.store
        .read(|c| {
            Ok(c.query_row(
                "SELECT provider_id FROM label WHERE account_id = ?1 AND name = ?2 AND kind = 'user'",
                params![b.account, name],
                |r| r.get(0),
            )
            .ok())
        })
        .unwrap()
}

const PERSON: &str = "decided_by = 'person', decided_at = 2";
const IN_INBOX: &str = "EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
  WHERE ml.message_id = m.id AND l.provider_id = 'INBOX')";

fn applied(o: iris_apply::Result<Outcome>) -> iris_apply::Counts {
    match o {
        Ok(Outcome::Applied(c)) => c,
        other => panic!("{other:?}"),
    }
}

/// Each verb changes Gmail and the mirror the same way, and an action whose
/// messages have the target state changes nothing.
#[test]
fn each_verb_changes_gmail_and_the_mirror() {
    let b = setup("verbs", 80, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 5);
    assert_eq!(ms.len(), 5);
    let target = |verb: &str, labels: &[String]| {
        let has = |l: &str| labels.iter().any(|x| x == l);
        match verb {
            "archive" => !has("INBOX"),
            "inbox" => has("INBOX"),
            "read" => !has("UNREAD"),
            "unread" => has("UNREAD"),
            "trash" => has("TRASH"),
            _ => unreachable!(),
        }
    };
    for verb in ["archive", "inbox", "unread", "read", "trash"] {
        let need = ms
            .iter()
            .filter(|&&m| !target(verb, &b.gmail_labels(m)))
            .count() as u64;
        assert!(need > 0, "{verb}: the test changes nothing");
        let a = b.approved(verb, &ms, PERSON);
        let c = applied(b.apply(a));
        assert_eq!(
            (c.changed, c.unchanged, c.gone.len()),
            (need, 5 - need, 0),
            "{verb}"
        );
        assert_eq!(b.state(a), ("applied".into(), "person".into()));
        b.check_document(a);
        for &m in &ms {
            let at_gmail = b.gmail_labels(m);
            assert!(target(verb, &at_gmail), "{verb} {at_gmail:?}");
            assert_eq!(b.mirror_labels(m), at_gmail, "{verb}");
        }
        // The same action again: each message has the target state.
        let again = b.approved(verb, &ms, PERSON);
        let c = applied(b.apply(again));
        assert_eq!((c.changed, c.unchanged), (0, 5), "{verb} again");
    }
}

/// Step 2 of section 7.2: a message that changed at Gmail after the sync
/// keeps its state, and a gone message is listed.
#[test]
fn the_apply_reads_the_labels_at_gmail() {
    let b = setup("read-first", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 4);
    // Archived in Gmail after the last sync: the mirror still has INBOX.
    b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
    b.fake.delete_message(&b.provider_id(ms[1]));
    // Gone in the mirror.
    b.store
        .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [ms[2]])?))
        .unwrap();
    let a = b.approved("archive", &ms, PERSON);
    let c = applied(b.apply(a));
    assert_eq!((c.changed, c.unchanged), (1, 1));
    assert_eq!(c.gone, vec![ms[1], ms[2]]);
    assert_eq!(b.calls("batchModify"), 1);
    assert!(!b.gmail_labels(ms[3]).contains(&"INBOX".to_string()));
}

/// The mirror gets the labels that Gmail has, also for a label that
/// changed at Gmail after the last sync.
#[test]
fn the_mirror_gets_the_labels_of_gmail() {
    let b = setup("mirror", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    b.fake
        .modify_labels(&b.provider_id(ms[0]), &["Label_2"], &["INBOX"]);
    b.fake
        .modify_labels(&b.provider_id(ms[1]), &["Label_1"], &[]);
    assert_ne!(b.mirror_labels(ms[0]), b.gmail_labels(ms[0]));
    let a = b.approved("archive", &ms, PERSON);
    let n = b.fake.requests().len();
    let c = applied(b.apply(a));
    let log = b.fake.requests();
    assert_eq!((c.changed, c.unchanged), (2, 1));
    for &m in &ms {
        assert_eq!(b.mirror_labels(m), b.gmail_labels(m));
    }
    // Gmail labels are not folders: the mirror takes the change of the
    // call, with no read of a message after the batchModify.
    let at = log[n..]
        .iter()
        .position(|r| r.contains("batchModify"))
        .unwrap();
    assert!(
        !log[n + at + 1..].iter().any(|r| r.contains("/messages/")),
        "{log:?}"
    );
}

/// A withdraw keeps an action with a ledger row in `writing`. The next
/// apply runs the recovery of the row, also in the mode observe: a message
/// whose call started and that has the `post` state is `done`, each other
/// one is `unknown`, and no write call is made again.
#[test]
fn a_withdraw_during_the_apply_keeps_the_action() {
    let b = setup("withdraw", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("archive", &ms, PERSON);
    // The engine stopped after the call started. Gmail changed message 0
    // only: the person moved the others back, or the call never arrived.
    b.stopped(a, &ms, 1);
    b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
    b.store
        .write(|tx| {
            tx.execute(
                "UPDATE changeset SET state = 'withdrawn', withdrawn_by = 'person'",
                [],
            )?;
            tx.execute(
                "INSERT INTO policy_version(text, sha256, confirmed_at)
                 VALUES ('version = 0\nmode = \"observe\"\n', 'h3', 3)",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    assert_eq!(b.state(a).0, "approved");
    match b.apply(a) {
        Ok(Outcome::Failed { counts, .. }) => {
            assert_eq!(counts.changed, 1);
            assert_eq!(counts.unknown, vec![ms[1], ms[2]]);
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(b.state(a), ("failed".into(), "person".into()));
    assert_eq!(b.calls("batchModify"), 0);
    let (state, _, rows) = b.ledger(a);
    assert_eq!(state, "failed");
    let done: Vec<bool> = rows.iter().map(|r| r.3).collect();
    assert_eq!(done, vec![true, false, false]);
    for &m in &ms {
        assert_eq!(b.mirror_labels(m), b.gmail_labels(m));
    }
    b.check_document(a);
}

/// A row whose calls never started: the recovery reads each `pre` again,
/// skips a message that has the target state now, and makes the calls.
#[test]
fn the_recovery_makes_the_calls_that_never_started() {
    let b = setup("not-started", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("archive", &ms, PERSON);
    b.stopped(a, &ms, 0);
    b.fake.modify_labels(&b.provider_id(ms[1]), &[], &["INBOX"]);
    let c = applied(b.apply(a));
    assert_eq!((c.changed, c.unchanged), (2, 1));
    assert_eq!(b.calls("batchModify"), 1);
    let (state, call, rows) = b.ledger(a);
    assert_eq!((state.as_str(), call), ("applied", 1));
    let listed: Vec<Option<String>> = rows.iter().map(|r| r.4.clone()).collect();
    assert_eq!(listed, vec![None, Some("skipped".into()), None]);
    for &m in &ms {
        assert!(!b.gmail_labels(m).contains(&"INBOX".to_string()));
        assert_eq!(b.mirror_labels(m), b.gmail_labels(m));
    }
}

/// A row in `writing` of another action blocks no message: the apply runs
/// its recovery first, then claims its own messages.
#[test]
fn the_apply_recovers_the_rows_of_the_account_first() {
    let b = setup("other-row", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let first = b.approved("archive", &ms, PERSON);
    b.stopped(first, &ms, 1);
    let second = b.approved("unread", &ms, PERSON);
    applied(b.apply(second));
    assert_eq!(b.state(first).0, "failed");
    assert!(!b.writing(first));
    assert_eq!(b.calls("batchModify"), 1);
    // The public recovery of the start finds nothing more.
    let mut renew = || None;
    let mut token = Token {
        token: TOKEN.into(),
        renew: &mut renew,
        refused: false,
    };
    iris_apply::recover(&b.store, &b.gmail, &mut token, b.account).unwrap();
}

/// Each applied action has its ledger row: `ops`, the calls, and for each
/// changed message its `pre`, `post` and `done`.
#[test]
fn the_ledger_lists_each_changed_message() {
    let b = setup("rows-ledger", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    b.fake.modify_labels(&b.provider_id(ms[2]), &[], &["INBOX"]);
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    let (state, call, rows) = b.ledger(a);
    assert_eq!((state.as_str(), call), ("applied", 3));
    assert_eq!(
        rows,
        vec![
            (
                ms[0],
                "[\"INBOX\"]".into(),
                "[\"TRASH\"]".into(),
                true,
                None
            ),
            (
                ms[1],
                "[\"INBOX\"]".into(),
                "[\"TRASH\"]".into(),
                true,
                None
            ),
            (ms[2], "[]".into(), "[\"TRASH\"]".into(), true, None),
        ]
    );
    let (ops, history): (String, Option<String>) = b
        .store
        .read(|c| {
            Ok(c.query_row(
                "SELECT ops, history_id FROM ledger WHERE action_id = ?1",
                [a],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&ops).unwrap(),
        serde_json::json!({"call": "trash", "add": ["TRASH"], "remove": [], "calls": 3})
    );
    assert!(history.is_some());
    // An action whose messages have the target state has a row with no
    // message and no call.
    let again = b.approved("trash", &ms, PERSON);
    applied(b.apply(again));
    assert_eq!(b.ledger(again), ("applied".into(), 0, vec![]));
    b.check_document(again);
}

/// A mirror write changes only the labels that differ: a message with the
/// target state keeps its model wait.
#[test]
fn an_unchanged_message_keeps_its_rows() {
    let b = setup("rows", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
    b.store
        .write(|tx| {
            tx.execute(
                "DELETE FROM message_label WHERE message_id = ?1 AND label_id =
                   (SELECT id FROM label WHERE provider_id = 'INBOX')",
                [ms[0]],
            )?;
            tx.execute("UPDATE message SET waits_model = 1", [])?;
            Ok(())
        })
        .unwrap();
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let waits = |m: i64| -> i64 {
        b.store
            .read(|c| {
                Ok(
                    c.query_row("SELECT waits_model FROM message WHERE id = ?1", [m], |r| {
                        r.get(0)
                    })?,
                )
            })
            .unwrap()
    };
    assert_eq!((waits(ms[0]), waits(ms[1])), (1, 0));
}

/// 14 days after the submit, the action expires and applies nothing.
#[test]
fn an_old_action_expires() {
    let b = setup("expire", 40, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved_at("archive", &ms, PERSON, 1);
    assert_eq!(b.apply(a).unwrap(), Outcome::Expired);
    assert_eq!(b.state(a), ("expired".into(), "expiry".into()));
    assert_eq!(b.calls("messages"), 0);
}

/// Two applies at the same time: the second gets Busy and changes
/// nothing, and the first ends as applied.
#[test]
fn two_applies_make_one_write() {
    let b = setup("two", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("archive", &ms, PERSON);
    // Another apply holds the lock.
    let other = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(b.dir.join(iris_apply::LOCK_FILE))
        .unwrap();
    other.lock().unwrap();
    assert!(matches!(b.apply(a), Err(Error::Busy)));
    assert_eq!(b.state(a).0, "approved");
    assert!(!b.writing(a));
    drop(other);
    // A sync of the account runs.
    let sync = iris_sync::lock(&b.store, b.account).unwrap();
    assert!(matches!(b.apply(a), Err(Error::Busy)));
    assert!(!b.writing(a));
    drop(sync);
    for round in 0..5 {
        let verb = if round % 2 == 0 { "archive" } else { "inbox" };
        let a = b.approved(verb, &ms, PERSON);
        let before = b.calls("batchModify");
        let results: Vec<_> = std::thread::scope(|sc| {
            let t: Vec<_> = (0..2).map(|_| sc.spawn(|| b.apply(a))).collect();
            t.into_iter().map(|t| t.join().unwrap()).collect()
        });
        assert!(
            results.iter().any(|r| matches!(r, Ok(Outcome::Applied(_)))),
            "{results:?}"
        );
        assert!(
            results.iter().all(|r| matches!(
                r,
                Ok(Outcome::Applied(_)) | Err(Error::Busy) | Err(Error::NotApproved(_))
            )),
            "{results:?}"
        );
        assert_eq!(b.state(a).0, "applied");
        assert_eq!(b.calls("batchModify") - before, 1);
    }
}

/// The mode changes to observe during the reads of step 2: the action
/// waits, with no write call. The expiry is in the same check.
#[test]
fn the_mark_checks_the_mode_again() {
    let b = setup("late-mode", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("archive", &ms, PERSON);
    // The profile call passes; the first label read gets 401, and the new
    // token comes after the person changed the mode.
    b.fake.fail_next(&[0, 401]);
    let r = b.apply_as(b.account, a, &mut || {
        b.store
            .write(|tx| {
                Ok(tx.execute(
                    "INSERT INTO policy_version(text, sha256, confirmed_at)
                     VALUES ('version = 0\nmode = \"observe\"\n', 'h4', 4)",
                    [],
                )?)
            })
            .unwrap();
        Some(TOKEN.into())
    });
    assert_eq!(r.unwrap(), Outcome::Waiting);
    assert_eq!(b.state(a).0, "approved");
    assert!(!b.writing(a));
    assert_eq!(b.calls("messages"), 0);
}

/// An action with no write call: the mode changes to observe during the
/// reads, and the action waits.
#[test]
fn an_action_with_no_write_checks_the_mode_at_its_end() {
    let b = setup("late-mode-nowrite", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    for &m in &ms {
        b.fake.modify_labels(&b.provider_id(m), &[], &["INBOX"]);
    }
    let a = b.approved("archive", &ms, PERSON);
    b.fake.fail_next(&[0, 401]);
    let r = b.apply_as(b.account, a, &mut || {
        b.store
            .write(|tx| {
                Ok(tx.execute(
                    "INSERT INTO policy_version(text, sha256, confirmed_at)
                     VALUES ('version = 0\nmode = \"observe\"\n', 'h5', 5)",
                    [],
                )?)
            })
            .unwrap();
        Some(TOKEN.into())
    });
    assert_eq!(r.unwrap(), Outcome::Waiting);
    assert_eq!(b.state(a).0, "approved");
}

/// A token of another mailbox changes nothing.
#[test]
fn the_token_must_be_of_the_account() {
    let b = setup("mailbox", 40, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, PERSON);
    b.store
        .write(|tx| {
            Ok(tx.execute(
                "UPDATE account SET address = 'someone@example.com' WHERE id = ?1",
                [b.account],
            )?)
        })
        .unwrap();
    assert!(matches!(b.apply(a), Err(Error::OtherMailbox)));
    assert_eq!(b.state(a).0, "approved");
    assert!(!b.writing(a));
    assert_eq!(b.calls("messages"), 0);
}

/// More than 1,000 messages: one batchModify call for each 1,000.
#[test]
fn a_large_action_streams_in_pages() {
    let b = setup("pages", 1100, Some(APPLY_POLICY));
    let ms = b.messages("1", 1050);
    assert_eq!(ms.len(), 1050);
    let need = ms
        .iter()
        .filter(|&&m| !b.mirror_labels(m).contains(&"UNREAD".to_string()))
        .count() as u64;
    let a = b.approved("unread", &ms, PERSON);
    let c = applied(b.apply(a));
    assert_eq!((c.changed, c.unchanged), (need, 1050 - need));
    assert_eq!(b.calls("batchModify"), 2);
    // The claim numbers the calls in the order of the message IDs: 1,000
    // messages in call 1, the rest in call 2.
    let (state, call, rows) = b.ledger(a);
    assert_eq!(
        (state.as_str(), call, rows.len() as u64),
        ("applied", 2, need)
    );
    let calls: Vec<i64> = b
        .store
        .read(|c| {
            let mut st = c.prepare(
                "SELECT call FROM ledger_message WHERE ledger_id =
                   (SELECT id FROM ledger WHERE action_id = ?1) ORDER BY message_id",
            )?;
            let rows = st.query_map([a], |r| r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .unwrap();
    let first = calls.iter().filter(|&&c| c == 1).count();
    assert_eq!(first, 1000.min(need as usize));
    assert!(calls.windows(2).all(|w| w[0] <= w[1]));
    for &m in ms.iter().step_by(97) {
        assert_eq!(b.mirror_labels(m), b.gmail_labels(m));
    }
}

/// A clear refusal: the action is failed, and keeps its decision.
#[test]
fn a_refusal_fails_the_action() {
    let b = setup("refusal", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, PERSON);
    b.fake.fail_next_write(&[400], false);
    match b.apply(a) {
        Ok(Outcome::Failed { counts, error }) => {
            assert_eq!(counts.changed, 0);
            assert!(error.contains("400"), "{error}");
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(b.state(a), ("failed".into(), "person".into()));
    b.check_document(a);
    // The second trash call fails: the first message keeps the change.
    let t = b.approved("trash", &ms, PERSON);
    b.fake.fail_next_write(&[0, 400], false);
    match b.apply(t) {
        Ok(Outcome::Failed { counts, .. }) => assert_eq!(counts.changed, 1),
        other => panic!("{other:?}"),
    }
    assert!(b.gmail_labels(ms[0]).contains(&"TRASH".to_string()));
    assert!(!b.gmail_labels(ms[1]).contains(&"TRASH".to_string()));
    for &m in &ms {
        assert_eq!(b.mirror_labels(m), b.gmail_labels(m));
    }
}

/// An unknown result starts the recovery at once. A call that Gmail
/// applied is confirmed, and the action is applied. A call that did not
/// arrive is never made again: the person can have reversed the change in
/// Gmail, and Iris keeps it. The action is failed, with the messages listed.
#[test]
fn an_unknown_result_is_read_and_no_call_repeats() {
    let b = setup("unknown", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("archive", &ms, PERSON);
    b.fake.fail_next_write(&[503], true);
    let c = applied(b.apply(a));
    assert_eq!(c.changed, 3);
    assert_eq!(b.calls("batchModify"), 1);

    let a = b.approved("inbox", &ms, PERSON);
    b.fake.fail_next_write(&[503], false);
    match b.apply(a) {
        Ok(Outcome::Failed { counts, error }) => {
            assert!(error.contains("cannot confirm"), "{error}");
            assert_eq!(counts.unknown, ms);
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(b.state(a), ("failed".into(), "person".into()));
    assert!(matches!(b.apply(a), Err(Error::NotApproved(_))));
    assert_eq!(b.calls("batchModify"), 2);
    for &m in &ms {
        assert!(!b.gmail_labels(m).contains(&"INBOX".to_string()));
    }
    b.check_document(a);
}

/// A read of the recovery that fails: the row stays in `writing`, the
/// action stays approved, and the next apply continues the recovery.
#[test]
fn a_failed_recovery_read_keeps_the_row() {
    let b = setup("recovery-read", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, PERSON);
    b.stopped(a, &ms, 1);
    // The profile call passes, the first read gets 400.
    b.fake.fail_next(&[0, 400]);
    assert!(matches!(b.apply(a), Err(Error::Provider(_))));
    assert!(b.writing(a));
    assert_eq!(b.state(a).0, "approved");
    assert!(matches!(b.apply(a), Ok(Outcome::Failed { .. })));
    assert_eq!(b.calls("batchModify"), 0);
}

/// HTTP 401: one new token and one call again. With no new token before
/// the first write call, the action stays as it was.
#[test]
fn a_refused_token_gets_one_new_token() {
    let b = setup("token", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let t = b.approved("trash", &ms, PERSON);
    b.fake.fail_next_write(&[401], false);
    let mut renewed = 0;
    let c = match b.apply_as(b.account, t, &mut || {
        renewed += 1;
        Some(TOKEN.into())
    }) {
        Ok(Outcome::Applied(c)) => c,
        other => panic!("{other:?}"),
    };
    assert_eq!((c.changed, renewed), (3, 1));
    for &m in &ms {
        assert_eq!(b.mirror_labels(m), b.gmail_labels(m));
    }

    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, PERSON);
    b.fake.fail_next(&[401]);
    assert!(matches!(
        b.apply_as(b.account, a, &mut || None),
        Err(Error::Provider(iris_gmail::Error::Unauthorized))
    ));
    assert_eq!(b.state(a).0, "approved");
    assert!(!b.writing(a));

    // A new token that Gmail refuses too: the caller learns it, to set the
    // account to needs sign-in.
    b.fake.fail_next(&[401, 401]);
    let mut renew = || Some(TOKEN.to_string());
    let mut token = Token {
        token: TOKEN.into(),
        renew: &mut renew,
        refused: false,
    };
    assert!(matches!(
        apply(&b.store, &b.gmail, &mut token, b.account, a),
        Err(Error::Provider(iris_gmail::Error::Unauthorized))
    ));
    assert!(token.refused);
    applied(b.apply(a));
}

/// The mode observe: nothing applies, and the action waits.
#[test]
fn observe_applies_nothing() {
    let b = setup("observe", 40, None);
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, PERSON);
    let before = b.fake.requests().len();
    assert_eq!(b.apply(a).unwrap(), Outcome::Waiting);
    assert_eq!(b.state(a).0, "approved");
    assert_eq!(b.fake.requests().len(), before);
}

/// An active policy whose rule 1 allows each `archive` of an agent.
const ALLOW_ARCHIVE: &str = "version = 0\nmode = \"apply\"\n\n[[rule]]\nid = 1\n\
    name = \"Archive\"\neffect = \"allow\"\nverbs = [\"archive\"]\n\
    when = { author = \"agent\" }\nby = \"person\"\nadded = 2026-11-10\n";

/// The decision columns of an approval by rule 1 of policy version 1.
const RULE: &str = "decided_by = 'rule', rule = 1, policy = 1, decided_at = 2";

/// Add a policy version with `text`, which becomes the active policy.
fn new_policy(b: &Box, text: &str) {
    b.store
        .write(|tx| {
            Ok(tx.execute(
                "INSERT INTO policy_version(text, sha256, confirmed_at) VALUES (?1, 'h2', 3)",
                [text],
            )?)
        })
        .unwrap();
}

/// Section 5.4 (issue #168): an action that a rule approved applies with
/// no review by a person while the active policy still allows it.
#[test]
fn a_rule_approval_applies_while_the_policy_allows_it() {
    let b = setup("rule-ok", 40, Some(ALLOW_ARCHIVE));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, RULE);
    applied(b.apply(a));
    assert_eq!(b.state(a), ("applied".into(), "rule".into()));
}

/// A rule that the person removed, or that denies now, while the action
/// waited, applies nothing: the action gets the new result, by `engine`,
/// with no call to Gmail.
#[test]
fn a_changed_policy_stops_a_rule_approval() {
    let deny = ALLOW_ARCHIVE.replace("effect = \"allow\"", "effect = \"deny\"");
    for (text, want) in [(APPLY_POLICY, "in_review"), (deny.as_str(), "denied")] {
        let b = setup(&format!("rule-gone-{want}"), 40, Some(ALLOW_ARCHIVE));
        let ms = b.messages(IN_INBOX, 2);
        let a = b.approved("archive", &ms, RULE);
        new_policy(&b, text);
        match b.apply(a).unwrap() {
            Outcome::Review(_) if want == "in_review" => {}
            Outcome::Denied(_) if want == "denied" => {}
            other => panic!("{other:?}"),
        }
        assert_eq!(b.state(a), (want.into(), "engine".into()));
        assert_eq!(b.calls("messages"), 0);
    }
}

/// A rule approval of `label` with a name that Gmail does not have makes no
/// label: the create is a write call before the claim, and a policy change
/// during it cannot stop it. The action goes to review. The author is an
/// agent with no job, so a label that exists also goes to review (D14).
#[test]
fn a_rule_approval_makes_no_new_label() {
    let text = ALLOW_ARCHIVE.replace("verbs = [\"archive\"]", "verbs = [\"label\"]");
    let b = setup("rule-label", 40, Some(&text));
    let ms = b.messages(IN_INBOX, 2);
    let args = serde_json::json!({ "label": "Rule new" }).to_string();
    let a = b.approved_args("label", &args, &ms, RULE, now());
    assert!(matches!(b.apply(a), Ok(Outcome::Review(_))));
    assert_eq!(b.state(a), ("in_review".into(), "engine".into()));
    assert_eq!(b.calls("labels"), 0);
    // The person makes the label. A later rule approval still goes to
    // review: an agent with no job is marked, and a label of a marked author
    // always needs a person (decision D14).
    applied(b.apply(b.labelled("label", "Rule new", &ms[..1])));
    let again = b.approved_args("label", &args, &ms, RULE, now());
    let r = b.apply(again);
    assert!(
        matches!(&r, Ok(Outcome::Review(why)) if why.contains(iris_policy::MARKED_REASON)),
        "{r:?}"
    );
    assert_eq!(b.state(again), ("in_review".into(), "engine".into()));
}

/// Two changesets of one author, 300 messages each, that a rule approved
/// before either applies: the first applies, and the second goes past 500
/// messages in the last hour, gets `bulk` at apply and goes to review. A
/// person approval does not count, and applies.
#[test]
fn rule_approvals_of_one_author_stop_at_the_bulk_limit() {
    let b = setup("rule-bulk", 1500, Some(ALLOW_ARCHIVE));
    let ms = b.messages(IN_INBOX, 900);
    assert_eq!(ms.len(), 900);
    let first = b.approved("archive", &ms[..300], RULE);
    let second = b.approved("archive", &ms[300..600], RULE);
    applied(b.apply(first));
    assert!(matches!(b.apply(second), Ok(Outcome::Review(r)) if r.contains("bulk")));
    assert_eq!(b.state(second), ("in_review".into(), "engine".into()));
    let flags: String = b
        .store
        .read(|c| {
            Ok(c.query_row(
                "SELECT flags FROM changeset_action WHERE id = ?1",
                [second],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(
        flags, r#"["bulk"]"#,
        "the flag of the apply stays on the action"
    );
    let person = b.approved("archive", &ms[600..], PERSON);
    applied(b.apply(person));
}

/// The hash check, another account, a verb with no apply, and a state that
/// is not approved.
#[test]
fn the_apply_refuses_what_was_not_approved() {
    let b = setup("refuse", 40, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, PERSON);
    // Another writer changes the hash past the trigger.
    b.store
        .write(|tx| {
            let trigger: String = tx.query_row(
                "SELECT sql FROM sqlite_master WHERE name = 'action_fixed'",
                [],
                |r| r.get(0),
            )?;
            tx.execute_batch("DROP TRIGGER action_fixed")?;
            tx.execute("UPDATE changeset_action SET hash = 'x' WHERE id = ?1", [a])?;
            tx.execute_batch(&trigger)?;
            Ok(())
        })
        .unwrap();
    assert!(matches!(b.apply(a), Ok(Outcome::Denied(_))));
    assert_eq!(b.state(a), ("denied".into(), "engine".into()));
    assert!(matches!(b.apply(a), Err(Error::NotApproved(_))));

    let other = b.approved("archive", &ms, PERSON);
    assert!(matches!(
        b.apply_as(b.account + 1, other, &mut || None),
        Ok(Outcome::Denied(_))
    ));

    // A verb with no Gmail apply: a state verb (issue #164).
    let close = b.approved("close", &ms, PERSON);
    assert!(matches!(b.apply(close), Err(Error::Verb(_))));
    assert_eq!(b.state(close).0, "approved");
    assert_eq!(b.calls("messages"), 0);
}

/// A stop between two calls: the recovery confirms the call that started,
/// never makes it again, and makes each call that never started.
#[test]
fn the_recovery_continues_after_the_call_that_started() {
    let b = setup("between-calls", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("trash", &ms, PERSON);
    b.store
        .write(|tx| {
            tx.execute(
                "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
                 VALUES (?1, ?2, '{\"call\":\"trash\",\"add\":[\"TRASH\"],\"remove\":[],\"calls\":3}', 'writing', 'inverse', 1)",
                params![a, b.account],
            )?;
            let l = tx.last_insert_rowid();
            for (i, m) in ms.iter().enumerate() {
                tx.execute(
                    "INSERT INTO ledger_message(ledger_id, message_id, call, pre, post)
                     VALUES (?1, ?2, ?3, '[\"INBOX\"]', '[\"TRASH\"]')",
                    params![l, m, i as i64 + 1],
                )?;
            }
            Ok(tx.execute("UPDATE ledger SET call = 1 WHERE id = ?1", [l])?)
        })
        .unwrap();
    // Call 1 reached Gmail before the stop.
    b.gmail.trash(TOKEN, &b.provider_id(ms[0])).unwrap();
    let before = b.calls("trash");
    let c = applied(b.apply(a));
    assert_eq!(c.changed, 3);
    assert_eq!(b.calls("trash") - before, 2);
    let (state, call, rows) = b.ledger(a);
    assert_eq!((state.as_str(), call), ("applied", 3));
    assert!(rows.iter().all(|r| r.3));
    for &m in &ms {
        assert!(b.gmail_labels(m).contains(&"TRASH".to_string()));
        assert_eq!(b.mirror_labels(m), b.gmail_labels(m));
    }
}

/// `label` adds the user label of the name, with no regard to case, and
/// `unlabel` removes it. Gmail and the mirror agree after each apply.
#[test]
fn label_and_unlabel_change_gmail_and_the_mirror() {
    let b = setup("label", 80, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 6);
    let receipts = "Label_1".to_string();
    let need = ms
        .iter()
        .filter(|&&m| !b.gmail_labels(m).contains(&receipts))
        .count() as u64;
    assert!(need > 0, "the test changes nothing");
    let a = b.labelled("label", "receipts", &ms);
    let c = applied(b.apply(a));
    assert_eq!((c.changed, c.unchanged), (need, 6 - need));
    assert_eq!(b.calls("labels"), 0, "no label is made");
    b.check_document(a);
    for &m in &ms {
        let at_gmail = b.gmail_labels(m);
        assert!(at_gmail.contains(&receipts), "{at_gmail:?}");
        assert_eq!(b.mirror_labels(m), at_gmail);
    }
    let a = b.labelled("unlabel", "Receipts", &ms);
    let c = applied(b.apply(a));
    assert_eq!((c.changed, c.unchanged), (6, 0));
    for &m in &ms {
        let at_gmail = b.gmail_labels(m);
        assert!(!at_gmail.contains(&receipts), "{at_gmail:?}");
        assert_eq!(b.mirror_labels(m), at_gmail);
    }
}

/// A `label` action makes its label at Gmail one time, before its claim, and
/// the mirror gets the label. A second action of the name uses it.
#[test]
fn a_label_action_makes_its_label() {
    let b = setup("label-new", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.labelled("label", "Iris/Later", &ms);
    let c = applied(b.apply(a));
    assert_eq!((c.changed, c.unchanged), (3, 0));
    assert_eq!(b.calls("/labels"), 1);
    let id = label_id(&b, "Iris/Later").expect("the mirror has the label");
    for &m in &ms {
        let at_gmail = b.gmail_labels(m);
        assert!(at_gmail.contains(&id), "{at_gmail:?}");
        assert_eq!(b.mirror_labels(m), at_gmail);
    }
    let more = b.messages(IN_INBOX, 5);
    let a = b.labelled("label", "Iris/Later", &more);
    let c = applied(b.apply(a));
    assert_eq!((c.changed, c.unchanged), (2, 3));
    assert_eq!(b.calls("/labels"), 1, "the label is not made again");
}

/// After an unknown result or HTTP 409 of the create, the apply reads the
/// labels and uses the label of the name. With no such label, the action
/// fails. The create is not called again.
#[test]
fn a_create_with_no_clear_result_reads_the_labels() {
    let b = setup("label-unknown", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    // Gmail makes the label, and the answer is lost.
    b.fake.fail_next_write(&[503], true);
    let a = b.labelled("label", "Lost", &ms);
    let c = applied(b.apply(a));
    assert_eq!(c.changed, 2);
    assert_eq!(b.calls("/labels"), 1);
    // Another client made the label at the same time: HTTP 409.
    b.fake.fail_next_write(&[409], true);
    let a = b.labelled("label", "Raced", &ms);
    applied(b.apply(a));
    assert!(label_id(&b, "Raced").is_some());
    // HTTP 409 with no label of the name: failed, and no batchModify.
    let modifies = b.calls("batchModify");
    b.fake.fail_next_write(&[409], false);
    let a = b.labelled("label", "Never", &ms);
    match b.apply(a) {
        Ok(Outcome::Failed { counts, .. }) => assert_eq!(counts.changed, 0),
        other => panic!("{other:?}"),
    }
    assert_eq!(b.state(a).0, "failed");
    assert_eq!(b.calls("/labels"), 3);
    assert_eq!(b.calls("batchModify"), modifies);
}

/// `unlabel` of a name that Gmail does not have changes nothing.
#[test]
fn an_unlabel_of_no_label_changes_nothing() {
    let b = setup("unlabel-none", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.labelled("unlabel", "Nowhere", &ms);
    let c = applied(b.apply(a));
    assert_eq!((c.changed, c.unchanged), (0, 3));
    assert_eq!(
        b.fake
            .requests()
            .iter()
            .filter(|r| r.starts_with("POST"))
            .count(),
        0
    );
}

/// A name of a system label at Gmail is denied, also when the changeset
/// store did not know the label.
#[test]
fn a_system_label_name_is_denied() {
    let b = setup("label-system", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    for name in ["inbox", "Starred"] {
        let a = b.labelled("label", name, &ms);
        match b.apply(a) {
            Ok(Outcome::Denied(_)) => {}
            other => panic!("{name}: {other:?}"),
        }
        assert_eq!(b.state(a), ("denied".into(), "engine".into()));
    }
    assert_eq!(
        b.fake
            .requests()
            .iter()
            .filter(|r| r.starts_with("POST"))
            .count(),
        0
    );
}

/// One Unicode case folding in submit, the apply and the fake: a name that
/// differs only in case finds the label of Gmail, also where a lower case
/// does not equate the pair (`Σ` and final `ς`). No label is made.
#[test]
fn a_label_name_matches_with_case_folding() {
    let b = setup("label-fold", 60, Some(APPLY_POLICY));
    let id = b.fake.create_label("Σ");
    let ms = b.messages(IN_INBOX, 2);
    for name in ["ς", "σ", "Σ"] {
        let a = b.labelled("label", name, &ms);
        applied(b.apply(a));
        for &m in &ms {
            assert!(b.gmail_labels(m).contains(&id), "{name}");
        }
        let a = b.labelled("unlabel", name, &ms);
        let c = applied(b.apply(a));
        assert_eq!(c.changed, 2, "{name}");
    }
    assert_eq!(b.calls("/labels"), 0, "no label is made");
}

/// The rows in `writing` of the account end before any outcome of another
/// action: here the other action waits for the mode `apply`, and the row
/// still recovers.
#[test]
fn a_waiting_action_still_recovers_the_rows_of_the_account() {
    let b = setup("observe-recover", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let first = b.approved("archive", &ms, PERSON);
    b.stopped(first, &ms, 1);
    let second = b.approved("unread", &ms, PERSON);
    b.store
        .write(|tx| {
            Ok(tx.execute(
                "INSERT INTO policy_version(text, sha256, confirmed_at)
                 VALUES ('version = 0\nmode = \"observe\"\n', 'h6', 6)",
                [],
            )?)
        })
        .unwrap();
    assert_eq!(b.apply(second).unwrap(), Outcome::Waiting);
    assert!(!b.writing(first));
    assert_eq!(b.state(first).0, "failed");
    assert_eq!(b.state(second).0, "approved");
    assert_eq!(b.calls("batchModify"), 0);
}

/// A label create with no label after it: the action fails only after the
/// same checks as the claim. Here the person changed the mode to observe
/// during the create, so the action waits.
#[test]
fn a_failed_label_create_checks_the_mode_again() {
    let b = setup("label-gate", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.labelled("label", "Never", &ms);
    // The person changes the mode while the create runs, and the create
    // gets HTTP 409 with no label of the name.
    b.fake.fail_next_write(&[409], false);
    let other = iris_store::Store::open(b.store.dir()).unwrap();
    b.fake
        .before_next_matching("POST /gmail/v1/users/me/labels", move || {
            other
                .write(|tx| {
                    Ok(tx.execute(
                        "INSERT INTO policy_version(text, sha256, confirmed_at)
                         VALUES ('version = 0\nmode = \"observe\"\n', 'h7', 7)",
                        [],
                    )?)
                })
                .unwrap();
        });
    let r = b.apply(a);
    assert_eq!(r.unwrap(), Outcome::Waiting);
    assert_eq!(b.state(a).0, "approved");
    assert_eq!(b.calls("/labels"), 1);
    assert_eq!(b.calls("batchModify"), 0);
}

/// A change of the action during the read of the labels stops the create:
/// no label comes to Gmail from an action that does not apply (#223). A
/// read-only sign-in during the step stops it too (#683).
#[test]
fn a_change_before_the_label_create_makes_no_label() {
    for change in ["observe", "withdraw", "stop", "read_only"] {
        let b = setup(&format!("label-recheck-{change}"), 60, Some(APPLY_POLICY));
        let ms = b.messages(IN_INBOX, 2);
        let a = b.labelled("label", "Never", &ms);
        let other = iris_store::Store::open(b.store.dir()).unwrap();
        b.fake
            .before_next_matching("GET /gmail/v1/users/me/labels", move || {
                other
                    .write(|tx| {
                        match change {
                            "observe" => tx.execute(
                                "INSERT INTO policy_version(text, sha256, confirmed_at)
                                 VALUES ('version = 0\nmode = \"observe\"\n', 'h7', 7)",
                                [],
                            )?,
                            "withdraw" => {
                                let cs: i64 = tx.query_row(
                                    "SELECT changeset_id FROM changeset_action WHERE id = ?1",
                                    [a],
                                    |r| r.get(0),
                                )?;
                                iris_changeset::withdraw_in(tx, cs, None).unwrap();
                                0
                            }
                            "read_only" => {
                                tx.execute("UPDATE account SET state = 'read_only'", [])?
                            }
                            _ => 0,
                        };
                        Ok(())
                    })
                    .unwrap();
                if change == "stop" {
                    iris_apply::stop_wait(&other, Duration::ZERO).unwrap();
                }
            });
        let r = b.apply(a);
        match change {
            "observe" => assert_eq!(r.unwrap(), Outcome::Waiting),
            "stop" => assert_eq!(r.unwrap(), Outcome::Stopped),
            "read_only" => assert_eq!(r.unwrap(), Outcome::ReadOnly),
            _ => assert!(matches!(r, Err(iris_apply::Error::NotApproved(_))), "{r:?}"),
        }
        assert_eq!(b.calls("/labels"), 0, "{change}");
        assert_eq!(label_id(&b, "Never"), None, "{change}");
    }
}

impl Box {
    /// The ledger row ID of an action.
    fn entry(&self, action: i64) -> i64 {
        self.store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT id FROM ledger WHERE action_id = ?1",
                    [action],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    }

    /// The state and `undone_by` of a ledger row.
    fn entry_state(&self, ledger: i64) -> (String, Option<i64>) {
        self.store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT state, undone_by FROM ledger WHERE id = ?1",
                    [ledger],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .unwrap()
    }

    /// Each changed message of a ledger row, and if it is back.
    fn back(&self, ledger: i64) -> Vec<(i64, bool)> {
        self.store
            .read(|c| {
                let mut st = c.prepare(
                    "SELECT message_id, back FROM ledger_message_back
                     WHERE ledger_id = ?1 AND done = 1 ORDER BY message_id",
                )?;
                let rows = st.query_map([ledger], |r| Ok((r.get(0)?, r.get(1)?)))?;
                Ok(rows.collect::<Result<_, _>>()?)
            })
            .unwrap()
    }

    fn undo_part(&self, ledger: i64, ms: &[i64]) -> iris_apply::Result<Vec<i64>> {
        iris_apply::undo_messages(&self.store, ledger, ms, now())
    }

    fn gone(&self, m: i64) {
        self.store
            .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [m])?))
            .unwrap();
    }

    fn changesets(&self) -> i64 {
        self.store
            .read(|c| Ok(c.query_row("SELECT count(*) FROM changeset", [], |r| r.get(0))?))
            .unwrap()
    }

    fn has(&self, m: i64, label: &str) -> bool {
        let at_gmail = self.gmail_labels(m);
        assert_eq!(self.mirror_labels(m), at_gmail);
        at_gmail.contains(&label.to_string())
    }

    /// Make the undo of the entry of `action`, and apply each of its
    /// actions. Gives the outcomes.
    fn undo(&self, action: i64) -> Vec<Outcome> {
        let actions = iris_apply::undo(&self.store, self.entry(action), now()).unwrap();
        actions.iter().map(|&a| self.apply(a).unwrap()).collect()
    }

    fn set_mode(&self, mode: &str) {
        self.store
            .write(|tx| {
                Ok(tx.execute(
                    "INSERT INTO policy_version(text, sha256, confirmed_at) VALUES (?1, ?2, 5)",
                    params![format!("version = 0\nmode = \"{mode}\"\n"), mode],
                )?)
            })
            .unwrap();
    }
}

/// The card R2-03: each undo returns Gmail and the mirror to the state
/// before, for each verb with an inverse.
#[test]
fn each_undo_returns_gmail_and_the_mirror() {
    let b = setup("undo-verbs", 80, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 5);
    for verb in ["archive", "unread", "read", "trash", "label"] {
        let before: Vec<Vec<String>> = ms.iter().map(|&m| b.gmail_labels(m)).collect();
        let a = if verb == "label" {
            b.labelled("label", "Undo/Test", &ms)
        } else {
            b.approved(verb, &ms, PERSON)
        };
        let c = applied(b.apply(a));
        assert!(c.changed > 0, "{verb}: the test changes nothing");
        let entry = b.entry(a);
        let outcomes = b.undo(a);
        assert!(
            outcomes.iter().all(|o| matches!(o, Outcome::Applied(_))),
            "{verb}: {outcomes:?}"
        );
        assert_eq!(
            outcomes.len(),
            1,
            "{verb}: one action, as each message had INBOX"
        );
        for (i, &m) in ms.iter().enumerate() {
            assert_eq!(b.gmail_labels(m), before[i], "{verb}");
            assert_eq!(b.mirror_labels(m), before[i], "{verb}");
        }
        let (state, by) = b.entry_state(entry);
        assert_eq!(state, "undone", "{verb}");
        assert!(by.unwrap() > entry);
        assert_eq!(b.state(a).0, "undone", "{verb}");
        b.check_document(a);
        // An undone entry has no second undo.
        assert!(matches!(
            iris_apply::undo(&b.store, entry, now()),
            Err(Error::Undo(_))
        ));
    }
}

/// The undo of `trash` gives each message its labels back (section 7.4, step
/// 4), also when the untrash of the provider puts each message in the inbox.
/// Gmail does not: then step 2 has nothing to change (issue #1495).
#[test]
fn the_undo_of_trash_returns_each_mail_to_its_place() {
    for to_inbox in [false, true] {
        let b = setup(&format!("undo-trash-{to_inbox}"), 80, Some(APPLY_POLICY));
        if to_inbox {
            b.fake.untrash_to_inbox();
        }
        let ms = b.messages(IN_INBOX, 3);
        b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
        let before: Vec<Vec<String>> = ms.iter().map(|&m| b.gmail_labels(m)).collect();
        let a = b.approved("trash", &ms, PERSON);
        applied(b.apply(a));
        let actions = iris_apply::undo(&b.store, b.entry(a), now()).unwrap();
        assert_eq!(actions.len(), 2);
        // Step 2 waits for step 1.
        assert_eq!(b.apply(actions[1]).unwrap(), Outcome::Waiting);
        let c = applied(b.apply(actions[0]));
        assert_eq!(c.changed, 3);
        // The undo is not complete before step 2.
        assert_eq!(b.state(a).0, "applied");
        let c = applied(b.apply(actions[1]));
        let moved = u64::from(to_inbox);
        assert_eq!((c.changed, c.unchanged), (moved, 1 - moved));
        for (i, &m) in ms.iter().enumerate() {
            assert_eq!(b.gmail_labels(m), before[i], "{to_inbox}");
            assert_eq!(b.mirror_labels(m), before[i], "{to_inbox}");
        }
        assert_eq!(b.state(a).0, "undone");
        b.check_document(actions[0]);
    }
}

/// The answer of the untrash is lost after Gmail made the change: the read of
/// the recovery finds the mail in the inbox, and no call goes out again.
#[test]
fn a_lost_answer_of_the_untrash_leaves_the_mail_in_the_inbox() {
    let b = setup("undo-trash-lost", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 1);
    let before = b.gmail_labels(ms[0]);
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    let actions = iris_apply::undo(&b.store, b.entry(a), now()).unwrap();
    let calls = b.calls("batchModify");
    b.fake.fail_next_write(&[503], true);
    assert_eq!(applied(b.apply(actions[0])).changed, 1);
    assert_eq!(b.calls("batchModify") - calls, 1);
    assert_eq!(b.gmail_labels(ms[0]), before);
    assert_eq!(b.state(a).0, "undone");
}

/// The engine applies an undo only through its step (issue #1437): one step
/// makes each action of the undo of each mailbox verb.
#[test]
fn the_step_of_the_engine_makes_the_undo_of_each_verb() {
    let b = setup("undo-step", 80, Some(APPLY_POLICY));
    let step = || {
        let mut token = Token {
            token: TOKEN.into(),
            renew: &mut || Some(TOKEN.into()),
            refused: false,
        };
        iris_apply::step(&b.store, &b.gmail, &mut token, b.account, now()).unwrap();
    };
    for verb in ["trash", "archive", "inbox", "read", "unread"] {
        let ms = b.messages(IN_INBOX, 2);
        // One mail is not in the inbox, so the undo of a trash has two steps.
        b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
        let before: Vec<Vec<String>> = ms.iter().map(|&m| b.gmail_labels(m)).collect();
        let a = b.approved(verb, &ms, PERSON);
        step();
        assert_eq!(b.state(a).0, "applied", "{verb}");
        let changed = ms
            .iter()
            .zip(&before)
            .any(|(&m, l)| b.gmail_labels(m) != *l);
        if !changed {
            continue;
        }
        iris_apply::undo(&b.store, b.entry(a), now()).unwrap();
        step();
        assert_eq!(b.state(a).0, "undone", "{verb}");
        for (&m, l) in ms.iter().zip(&before) {
            assert_eq!(b.gmail_labels(m), *l, "{verb}");
        }
    }
}

/// A message that changed at Gmail after the entry stays as it is, and the
/// mode `observe` does not hold an undo (section 7.4).
#[test]
fn the_undo_skips_a_message_that_changed_after_the_entry() {
    let b = setup("undo-changed", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    // The person moved one message back to the inbox in Gmail.
    b.fake.modify_labels(&b.provider_id(ms[0]), &["INBOX"], &[]);
    b.set_mode("observe");
    let outcomes = b.undo(a);
    match &outcomes[..] {
        [Outcome::Applied(c)] => assert_eq!((c.changed, c.unchanged), (2, 1)),
        other => panic!("{other:?}"),
    }
    assert_eq!(b.calls("batchModify"), 2);
    assert_eq!(b.state(a).0, "undone");
}

/// One undo of an entry at a time, and an entry with no message to change
/// has no undo.
#[test]
fn an_entry_has_one_open_undo() {
    let b = setup("undo-open", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let can_undo = |l: i64| -> bool {
        b.store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT EXISTS (SELECT 1 FROM ledger_can_undo WHERE ledger_id = ?1)",
                    [l],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    };
    assert!(can_undo(entry));
    let first = iris_apply::undo(&b.store, entry, now()).unwrap();
    assert!(!can_undo(entry), "an open undo");
    assert!(matches!(
        iris_apply::undo(&b.store, entry, now()),
        Err(Error::Undo(_))
    ));
    assert_eq!(b.state(first[0]), ("approved".into(), "person".into()));
    // An action whose messages had the target state changed nothing.
    let again = b.approved("inbox", &b.messages(IN_INBOX, 2), PERSON);
    assert_eq!(applied(b.apply(again)).changed, 0);
    assert!(!can_undo(b.entry(again)), "no changed message");
    assert!(matches!(
        iris_apply::undo(&b.store, b.entry(again), now()),
        Err(Error::Undo(_))
    ));
}

/// A failed undo keeps the entry: a second undo changes only the messages
/// that still have the state of the entry.
#[test]
fn a_failed_undo_keeps_the_entry() {
    let b = setup("undo-failed", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let actions = iris_apply::undo(&b.store, entry, now()).unwrap();
    // The first untrash passes, the second gets a clear refusal.
    b.fake.fail_next_write(&[0, 400], false);
    assert!(matches!(b.apply(actions[0]), Ok(Outcome::Failed { .. })));
    assert_eq!(b.entry_state(entry), ("applied".into(), None));
    let c = match &b.undo(a)[..] {
        [Outcome::Applied(c)] => c.clone(),
        other => panic!("{other:?}"),
    };
    assert_eq!((c.changed, c.unchanged), (1, 1));
    assert_eq!(b.entry_state(entry).0, "undone");
}

/// A later entry of Iris that changed a message: an undo of an older entry
/// leaves the message as the later entry left it.
#[test]
fn an_old_undo_keeps_a_later_change() {
    let b = setup("undo-later", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let first = b.approved("archive", &ms, PERSON);
    applied(b.apply(first));
    applied(b.apply(b.approved("inbox", &ms[..1], PERSON)));
    applied(b.apply(b.approved("archive", &ms[..1], PERSON)));
    let c = match &b.undo(first)[..] {
        [Outcome::Applied(c)] => c.clone(),
        other => panic!("{other:?}"),
    };
    assert_eq!((c.changed, c.unchanged), (1, 1));
    assert!(!b.gmail_labels(ms[0]).contains(&"INBOX".to_string()));
    assert!(b.gmail_labels(ms[1]).contains(&"INBOX".to_string()));
}

/// A refusal of step 2 of the undo of `trash` keeps the entry, and a new
/// undo archives the message that is still in the inbox.
#[test]
fn a_failed_second_step_keeps_the_trash_entry() {
    let b = setup("undo-step2", 60, Some(APPLY_POLICY));
    b.fake.untrash_to_inbox();
    let ms = b.messages(IN_INBOX, 2);
    b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
    let before: Vec<Vec<String>> = ms.iter().map(|&m| b.gmail_labels(m)).collect();
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let actions = iris_apply::undo(&b.store, entry, now()).unwrap();
    applied(b.apply(actions[0]));
    b.fake.fail_next_write(&[400], false);
    assert!(matches!(b.apply(actions[1]), Ok(Outcome::Failed { .. })));
    assert_eq!(b.entry_state(entry), ("applied".into(), None));
    let outcomes = b.undo(a);
    assert!(
        outcomes.iter().all(|o| matches!(o, Outcome::Applied(_))),
        "{outcomes:?}"
    );
    for (i, &m) in ms.iter().enumerate() {
        assert_eq!(b.gmail_labels(m), before[i]);
    }
    assert_eq!(b.entry_state(entry).0, "undone");
}

/// A failed `untrash` ends step 1. Step 2 then applies, and the person can
/// undo the entry again when each action of the undo ended.
#[test]
fn a_failed_untrash_lets_the_undo_end() {
    let b = setup("undo-step1", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
    let before: Vec<Vec<String>> = ms.iter().map(|&m| b.gmail_labels(m)).collect();
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let actions = iris_apply::undo(&b.store, entry, now()).unwrap();
    assert_eq!(actions.len(), 2);
    b.fake.fail_next_write(&[400], false);
    assert!(matches!(b.apply(actions[0]), Ok(Outcome::Failed { .. })));
    // Step 2 is still open: no second undo now.
    assert!(matches!(
        iris_apply::undo(&b.store, entry, now()),
        Err(Error::Undo(_))
    ));
    let c = applied(b.apply(actions[1]));
    assert_eq!(
        (c.changed, c.unchanged),
        (0, 1),
        "no untrash changed the message"
    );
    assert_eq!(b.entry_state(entry), ("applied".into(), None));
    let outcomes = b.undo(a);
    assert!(
        outcomes.iter().all(|o| matches!(o, Outcome::Applied(_))),
        "{outcomes:?}"
    );
    for (i, &m) in ms.iter().enumerate() {
        assert_eq!(b.gmail_labels(m), before[i]);
    }
    assert_eq!(b.entry_state(entry).0, "undone");
}

/// A link needs the whole entry as the target, and a linked draft keeps
/// its verb, arguments and targets, so the check of the link stays true
/// (migration 23).
#[test]
fn a_linked_action_does_not_change() {
    let b = setup("undo-untrash", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 1);
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let person = iris_changeset::Author {
        kind: iris_changeset::AuthorKind::Person,
        name: None,
        session: None,
        job: None,
    };
    let cs = iris_changeset::create(&b.store, &person, now()).unwrap();
    let target = format!("m-{}", ms[0]);
    iris_changeset::add_action(
        &b.store,
        cs,
        &person,
        iris_changeset::Verb::Inbox,
        &[target.as_str()],
        &serde_json::Map::new(),
        None,
    )
    .unwrap();
    let link = || {
        b.store.write(|tx| {
            Ok(tx.execute(
                "INSERT INTO ledger_undo(action_id, ledger_id, step)
                 SELECT id, ?2, 1 FROM changeset_action WHERE changeset_id = ?1",
                params![cs, entry],
            )?)
        })
    };
    // A message target is not the whole entry: no link.
    assert!(link().unwrap_err().to_string().contains("iris:"));
    b.store
        .write(|tx| {
            Ok(tx.execute(
                "UPDATE changeset_action SET targets = ?2 WHERE changeset_id = ?1",
                params![cs, format!("{{\"ledger\":[\"l-{entry}\"]}}")],
            )?)
        })
        .unwrap();
    link().unwrap();
    // The action of a link does not change, also in a draft.
    for edit in [
        "verb = 'untrash'",
        "verb = 'trash'",
        "args = '{\"label\":\"x\"}'",
        "targets = '{\"messages\":[\"m-999999\"]}'",
    ] {
        let r = b.store.write(|tx| {
            Ok(tx.execute(
                &format!("UPDATE changeset_action SET {edit} WHERE changeset_id = ?1"),
                [cs],
            )?)
        });
        assert!(r.unwrap_err().to_string().contains("iris:"), "{edit}");
    }
}

/// Step 2 of the undo of a `trash` needs step 1 of the same entry in the
/// same changeset (migration 23).
#[test]
fn a_second_step_needs_its_first_step() {
    let b = setup("undo-orphan", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let first = b.approved("trash", &ms[..1], PERSON);
    applied(b.apply(first));
    let other = b.approved("trash", &ms[1..], PERSON);
    applied(b.apply(other));
    // A step 1 of the undo of the other entry, in another changeset.
    iris_apply::undo(&b.store, b.entry(other), now()).unwrap();
    let person = iris_changeset::Author {
        kind: iris_changeset::AuthorKind::Person,
        name: None,
        session: None,
        job: None,
    };
    let cs = iris_changeset::create(&b.store, &person, now()).unwrap();
    for (n, ledger) in [(1, b.entry(first)), (2, b.entry(other))] {
        let e = b
            .store
            .write(|tx| {
                tx.execute(
                    "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
                     VALUES (?1, 1, ?2, 'archive', ?3, '{}')",
                    params![cs, n, format!("{{\"ledger\":[\"l-{ledger}\"]}}")],
                )?;
                Ok(tx.execute(
                    "INSERT INTO ledger_undo(action_id, ledger_id, step)
                     VALUES (last_insert_rowid(), ?1, 2)",
                    [ledger],
                )?)
            })
            .unwrap_err();
        assert!(e.to_string().contains("iris:"), "{e}");
    }
}

/// Only an undo of the entry targets a ledger entry: submit denies each
/// other action that names one.
#[test]
fn only_an_undo_targets_an_entry() {
    let b = setup("undo-target", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 1);
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let person = iris_changeset::Author {
        kind: iris_changeset::AuthorKind::Person,
        name: None,
        session: None,
        job: None,
    };
    let cs = iris_changeset::create(&b.store, &person, now()).unwrap();
    let targets = format!("{{\"ledger\":[\"l-{}\"]}}", b.entry(a));
    b.store
        .write(|tx| {
            Ok(tx.execute(
                "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
                 VALUES (?1, 1, 1, 'inbox', ?2, '{}')",
                params![cs, targets],
            )?)
        })
        .unwrap();
    iris_changeset::submit(&b.store, cs, &person, "u", now()).unwrap();
    let state: String = b
        .store
        .read(|c| {
            Ok(c.query_row(
                "SELECT state FROM changeset_action WHERE changeset_id = ?1",
                [cs],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(state, "denied");
}

/// The undo of `label` removes the label of the entry by its ID, also after
/// a rename at Gmail.
#[test]
fn the_undo_of_label_follows_the_label_id() {
    let b = setup("undo-rename", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.labelled("label", "Undo/Before", &ms);
    applied(b.apply(a));
    let id = label_id(&b, "Undo/Before").unwrap();
    assert!(b.fake.rename_label(&id, "Undo/After"));
    let c = match &b.undo(a)[..] {
        [Outcome::Applied(c)] => c.clone(),
        other => panic!("{other:?}"),
    };
    assert_eq!(c.changed, 2);
    for &m in &ms {
        assert!(!b.gmail_labels(m).contains(&id));
    }
    assert_eq!(b.state(a).0, "undone");
}

/// An undo does not expire: step 2 of the undo of `trash` applies after a
/// stop of more than 14 days (section 7.4).
#[test]
fn an_undo_does_not_expire() {
    let b = setup("undo-expiry", 60, Some(APPLY_POLICY));
    b.fake.untrash_to_inbox();
    let ms = b.messages(IN_INBOX, 1);
    b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    // The undo was made 15 days ago: the apply and the expiry routine use
    // the clock of now.
    let old = now() - 15 * 24 * 60 * 60 * 1000;
    let actions = iris_apply::undo(&b.store, b.entry(a), old).unwrap();
    applied(b.apply(actions[0]));
    assert_eq!(iris_changeset::expire(&b.store, now()).unwrap(), 0);
    let c = applied(b.apply(actions[1]));
    assert_eq!(c.changed, 1);
    assert!(!b.gmail_labels(ms[0]).contains(&"INBOX".to_string()));
    assert_eq!(b.state(a).0, "undone");
}

/// While step 2 of an undo is open, no other undo of the entry can start,
/// also from a writer that adds the link itself.
#[test]
fn an_open_second_step_blocks_a_new_undo() {
    let b = setup("undo-open2", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 1);
    b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let actions = iris_apply::undo(&b.store, entry, now()).unwrap();
    applied(b.apply(actions[0]));
    assert!(matches!(
        iris_apply::undo(&b.store, entry, now()),
        Err(Error::Undo(_))
    ));
    let r = b.store.write(|tx| {
        tx.execute(
            "INSERT INTO changeset(author_kind, created_at) VALUES ('person', 1)",
            [],
        )?;
        let cs = tx.last_insert_rowid();
        tx.execute(
            "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
             VALUES (?1, 1, 1, 'untrash', ?2, '{}')",
            params![cs, format!("{{\"ledger\":[\"l-{entry}\"]}}")],
        )?;
        Ok(tx.execute(
            "INSERT INTO ledger_undo(action_id, ledger_id, step) VALUES (?1, ?2, 1)",
            params![tx.last_insert_rowid(), entry],
        )?)
    });
    assert!(r.unwrap_err().to_string().contains("iris:"));
    applied(b.apply(actions[1]));
    assert_eq!(b.state(a).0, "undone");
}

/// The undo of `unlabel` after the person deleted the label at Gmail: the
/// label stays deleted, and the undo is denied with no write call.
#[test]
fn the_undo_keeps_a_deleted_label_deleted() {
    let b = setup("undo-deleted", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    applied(b.apply(b.labelled("label", "Undo/Gone", &ms)));
    let a = b.labelled("unlabel", "Undo/Gone", &ms);
    applied(b.apply(a));
    let id = label_id(&b, "Undo/Gone").unwrap();
    assert!(b.fake.delete_label(&id));
    let writes = b.calls("");
    match &b.undo(a)[..] {
        [Outcome::Denied(_)] => {}
        other => panic!("{other:?}"),
    }
    assert_eq!(b.calls(""), writes, "no write call");
    assert_eq!(b.state(a).0, "applied");
}

/// An undo of more than 500 messages has no flag `bulk` (section 7.4).
#[test]
fn a_large_undo_has_no_bulk_flag() {
    let b = setup("undo-bulk", 700, Some(APPLY_POLICY));
    let ms = b.messages("1", 600);
    assert_eq!(ms.len(), 600);
    let a = b.approved("unread", &ms, PERSON);
    let c = applied(b.apply(a));
    assert!(c.changed > 500, "{}", c.changed);
    let actions = iris_apply::undo(&b.store, b.entry(a), now()).unwrap();
    let flags: String = b
        .store
        .read(|c| {
            Ok(c.query_row(
                "SELECT flags FROM changeset_action WHERE id = ?1",
                [actions[0]],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert!(!flags.contains("bulk"), "{flags}");
}

/// The undo of `unlabel` after a rename at Gmail: the mirror gets the name
/// of now.
#[test]
fn the_undo_saves_the_label_name_of_now() {
    let b = setup("undo-name", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    applied(b.apply(b.labelled("label", "Undo/Old", &ms)));
    let a = b.labelled("unlabel", "Undo/Old", &ms);
    applied(b.apply(a));
    let id = label_id(&b, "Undo/Old").unwrap();
    assert!(b.fake.rename_label(&id, "Undo/New"));
    match &b.undo(a)[..] {
        [Outcome::Applied(c)] => assert_eq!(c.changed, 2),
        other => panic!("{other:?}"),
    }
    assert_eq!(label_id(&b, "Undo/New"), Some(id.clone()));
    assert_eq!(label_id(&b, "Undo/Old"), None);
    for &m in &ms {
        assert!(b.mirror_labels(m).contains(&id));
    }
}

/// After Gmail deleted each message of a `trash` entry, the entry is final:
/// the view has no undo for it, and `undo` refuses it.
#[test]
fn a_deleted_trash_entry_is_final() {
    let b = setup("undo-final", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 1);
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    b.store
        .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [ms[0]])?))
        .unwrap();
    let listed: bool = b
        .store
        .read(|c| {
            Ok(c.query_row(
                "SELECT EXISTS (SELECT 1 FROM ledger_can_undo WHERE ledger_id = ?1)",
                [entry],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert!(!listed);
    assert!(matches!(
        iris_apply::undo(&b.store, entry, now()),
        Err(Error::Undo(_))
    ));
}

/// A job whose scope holds the thread of each message in `ms`. Each next
/// changeset is of a session of the job. The mirror messages count as
/// understood, with a From address, so the grant can hold them.
fn session_job(b: &Box, ms: &[i64]) -> i64 {
    b.store
        .write(|tx| {
            tx.execute_batch(
                "UPDATE message SET understood_at = 1;
                 DELETE FROM link_check;
                 INSERT OR IGNORE INTO header(message_id, from_addr)
                   SELECT id, 'dana@example.com' FROM message;
                 UPDATE header SET from_addr = 'dana@example.com' WHERE from_addr IS NULL;",
            )?;
            Ok(())
        })
        .unwrap();
    let job = iris_job::create(&b.store, "Tidy the inbox.", None, now()).unwrap();
    let threads: std::collections::BTreeSet<i64> = ms
        .iter()
        .map(|m| {
            b.store
                .read(|c| {
                    Ok(
                        c.query_row("SELECT thread_id FROM message WHERE id = ?1", [m], |r| {
                            r.get(0)
                        })?,
                    )
                })
                .unwrap()
        })
        .collect();
    for t in &threads {
        iris_job::add_scope(
            &b.store,
            job,
            iris_job::Ref::Thread(*t),
            iris_job::By::Person,
            now(),
        )
        .unwrap();
    }
    *b.job.lock().unwrap() = Some(job);
    job
}

fn revoke_all(b: &Box, job: i64) {
    for r in iris_job::scope(&b.store, job).unwrap() {
        iris_job::revoke_scope(&b.store, job, r, iris_job::By::Person, now()).unwrap();
    }
}

/// A session action in the grant applies. After a revoke, the next apply
/// denies it before any provider call (docs/specs/2026-11-17-job-verbs.md).
#[test]
fn a_session_action_applies_only_inside_the_grant() {
    let b = setup("grant", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    session_job(&b, &ms[..1]);
    let a = b.approved("archive", &ms[..1], PERSON);
    applied(b.apply(a));

    let job = session_job(&b, &ms[1..]);
    let a = b.approved("archive", &ms[1..], PERSON);
    revoke_all(&b, job);
    let before = b.calls("batchModify");
    match b.apply(a) {
        Ok(Outcome::Denied(why)) => assert!(why.contains("outside the grant"), "{why}"),
        other => panic!("{other:?}"),
    }
    assert_eq!(b.state(a), ("denied".into(), "engine".into()));
    assert_eq!(b.calls("batchModify"), before);
    assert!(b.gmail_labels(ms[1]).contains(&"INBOX".to_string()));
}

/// After submit, the apply checks the resolved rows, not the targets: a
/// thread action applies when sync moves each granted message to another
/// thread. An action with no row is outside the grant.
#[test]
fn a_session_thread_action_applies_after_sync_moves_its_mail() {
    let b = setup("grant-moved", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    session_job(&b, &ms[..1]);
    let thread: i64 = b
        .store
        .read(|c| {
            Ok(c.query_row(
                "SELECT thread_id FROM message WHERE id = ?1",
                [ms[0]],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    let targets = format!("{{\"threads\":[\"t-{thread}\"]}}");
    let a = b.approved_targets("archive", "{}", &targets, &ms[..1], PERSON, now());
    // Sync moves each message of the thread to a new thread after the
    // submit, so the grant holds no message of the old thread.
    b.store
        .write(|tx| {
            tx.execute(
                "INSERT INTO thread(account_id, provider_id) VALUES (?1, 'moved')",
                [b.account],
            )?;
            let t = tx.last_insert_rowid();
            tx.execute(
                "UPDATE message SET thread_id = ?1 WHERE thread_id = ?2",
                [t, thread],
            )?;
            Ok(())
        })
        .unwrap();
    applied(b.apply(a));

    let targets = format!("{{\"messages\":[\"m-{}\"]}}", ms[1]);
    let a = b.approved_targets("archive", "{}", &targets, &[], PERSON, now());
    match b.apply(a) {
        Ok(Outcome::Denied(why)) => assert!(why.contains("outside the grant"), "{why}"),
        other => panic!("{other:?}"),
    }
    assert!(b.gmail_labels(ms[1]).contains(&"INBOX".to_string()));
}

/// The check of a label runs before `labels.create`.
#[test]
fn a_session_label_outside_the_grant_makes_no_label() {
    let b = setup("grant-label", 30, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 1);
    let job = session_job(&b, &ms);
    let a = b.labelled("label", "Brand new", &ms);
    revoke_all(&b, job);
    assert!(matches!(b.apply(a), Ok(Outcome::Denied(_))));
    assert_eq!(b.calls("labels"), 0);
    assert_eq!(label_id(&b, "Brand new"), None);
}

/// A revoke between two calls of one action: the call that ran stays done,
/// the later call never runs, and the entry is failed.
#[test]
fn a_revoke_between_two_calls_stops_the_later_calls() {
    let b = setup("grant-calls", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let job = session_job(&b, &ms);
    let a = b.approved("archive", &ms, PERSON);
    // Call 1 ran and Gmail confirmed it; the engine stopped before call 2.
    b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
    b.store
        .write(|tx| {
            tx.execute(
                "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
                 VALUES (?1, ?2, '{\"call\":\"batchModify\",\"add\":[],\"remove\":[\"INBOX\"],\"calls\":2}', 'writing', 'inverse', 1)",
                params![a, b.account],
            )?;
            let l = tx.last_insert_rowid();
            for (i, m) in ms.iter().enumerate() {
                tx.execute(
                    "INSERT INTO ledger_message(ledger_id, message_id, call, pre, post)
                     VALUES (?1, ?2, ?3, '[\"INBOX\"]', '[]')",
                    params![l, m, i as i64 + 1],
                )?;
            }
            tx.execute("UPDATE ledger SET call = 1 WHERE id = ?1", [l])?;
            tx.execute(
                "UPDATE ledger_message SET done = 1 WHERE ledger_id = ?1 AND call = 1",
                [l],
            )?;
            Ok(())
        })
        .unwrap();
    revoke_all(&b, job);
    match b.apply(a) {
        Ok(Outcome::Failed { error, .. }) => {
            assert!(error.contains("outside the grant"), "{error}")
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(b.calls("batchModify"), 0);
    let (state, call, rows) = b.ledger(a);
    assert_eq!((state.as_str(), call), ("failed", 1));
    let done: Vec<bool> = rows.iter().map(|r| r.3).collect();
    assert_eq!(done, vec![true, false]);
    assert!(b.gmail_labels(ms[1]).contains(&"INBOX".to_string()));
}

/// The card R2-13, release 2 exit criterion C7 (specification 2, section
/// 10): 100 actions of each verb, on random messages, are correct at Gmail
/// and in the mirror, and change no other message. Then the 100 undos, from
/// the last action to the first, each return Gmail and the mirror to the
/// state before its action.
#[test]
fn hundred_actions_and_hundred_undos_are_correct() {
    let b = setup("hundred", 60, Some(APPLY_POLICY));
    let pool = b.messages("1", 60);
    let labels =
        |b: &Box| -> Vec<Vec<String>> { pool.iter().map(|&m| b.gmail_labels(m)).collect() };
    // A fixed seed: a failure repeats.
    let mut seed: u64 = 0x1215_2013;
    let mut next = |n: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % n
    };
    let changes = |verb: &str| -> (&[&str], &[&str]) {
        match verb {
            "archive" => (&[], &["INBOX"]),
            "inbox" => (&["INBOX"], &[]),
            "read" => (&[], &["UNREAD"]),
            "unread" => (&["UNREAD"], &[]),
            // The fake trash also removes `INBOX` (see iris-fakegmail).
            "trash" => (&["TRASH"], &["INBOX"]),
            _ => unreachable!(),
        }
    };
    let expected = |verb: &str, labels: &[String]| -> Vec<String> {
        let (add, remove) = changes(verb);
        let mut l: Vec<String> = labels
            .iter()
            .filter(|x| !remove.contains(&x.as_str()))
            .cloned()
            .collect();
        for a in add {
            if !l.iter().any(|x| x == a) {
                l.push((*a).to_string());
            }
        }
        l.sort();
        l
    };
    // Each action, with the labels of the pool before it.
    let mut done: Vec<(i64, &str, Vec<Vec<String>>)> = Vec::new();
    for i in 0..100 {
        let before = labels(&b);
        // Few trash actions, so the pool stays large.
        let verb = [
            "archive", "inbox", "read", "unread", "archive", "inbox", "read", "unread", "trash",
        ][next(9) as usize];
        // A message in the trash gets no other action until its undo.
        let live: Vec<usize> = (0..pool.len())
            .filter(|&k| !before[k].iter().any(|l| l == "TRASH"))
            .collect();
        // The first message needs the change, so each action has an undo.
        let need: Vec<usize> = live
            .iter()
            .copied()
            .filter(|&k| expected(verb, &before[k]) != before[k])
            .collect();
        let mut picked = vec![need[next(need.len() as u64) as usize]];
        for _ in 0..next(4) {
            let k = live[next(live.len() as u64) as usize];
            if !picked.contains(&k) {
                picked.push(k);
            }
        }
        picked.sort();
        let ms: Vec<i64> = picked.iter().map(|&k| pool[k]).collect();
        let changed = picked
            .iter()
            .filter(|&&k| expected(verb, &before[k]) != before[k])
            .count() as u64;

        let a = b.approved(verb, &ms, PERSON);
        let c = applied(b.apply(a));
        assert_eq!(
            (c.changed, c.unchanged, c.gone.len()),
            (changed, ms.len() as u64 - changed, 0),
            "action {i}: {verb} {ms:?}"
        );
        assert_eq!(b.state(a).0, "applied", "action {i}");
        for (k, &m) in pool.iter().enumerate() {
            let at_gmail = b.gmail_labels(m);
            let want = if picked.contains(&k) {
                expected(verb, &before[k])
            } else {
                before[k].clone()
            };
            assert_eq!(at_gmail, want, "action {i}: {verb}, message {m}");
            assert_eq!(b.mirror_labels(m), at_gmail, "action {i}: mirror of {m}");
        }
        done.push((a, verb, before));
    }
    let verbs: std::collections::BTreeSet<&str> = done.iter().map(|d| d.1).collect();
    assert_eq!(verbs.len(), 5, "each verb ran: {verbs:?}");

    for (i, (a, verb, before)) in done.iter().enumerate().rev() {
        let entry = b.entry(*a);
        let outcomes = b.undo(*a);
        assert!(
            outcomes.iter().all(|o| matches!(o, Outcome::Applied(_))),
            "undo {i}: {verb} {outcomes:?}"
        );
        assert_eq!(b.state(*a).0, "undone", "undo {i}: {verb}");
        assert_eq!(b.entry_state(entry).0, "undone", "undo {i}: {verb}");
        for (k, &m) in pool.iter().enumerate() {
            let at_gmail = b.gmail_labels(m);
            assert_eq!(at_gmail, before[k], "undo {i}: {verb}, message {m}");
            assert_eq!(b.mirror_labels(m), at_gmail, "undo {i}: mirror of {m}");
        }
    }
}

/// A later entry blocks the undo of an older entry on the same message
/// while the later entry stands, also after a failed undo of it (R2-13).
/// `hundred_actions_and_hundred_undos_are_correct` covers the undone case.
#[test]
fn a_later_entry_blocks_the_older_undo_after_a_failed_undo() {
    let b = setup("undo-stack", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 1);
    b.fake
        .modify_labels(&b.provider_id(ms[0]), &[], &["UNREAD"]);
    let old = b.approved("archive", &ms, PERSON);
    applied(b.apply(old));
    let later = b.approved("unread", &ms, PERSON);
    applied(b.apply(later));
    assert!(b.gmail_labels(ms[0]).contains(&"UNREAD".to_string()));

    // The undo of the later entry fails: the later entry stands.
    let actions = iris_apply::undo(&b.store, b.entry(later), now()).unwrap();
    b.fake.fail_next_write(&[400], false);
    assert!(matches!(b.apply(actions[0]), Ok(Outcome::Failed { .. })));
    assert_ne!(b.state(later).0, "undone");
    let skipped = iris_apply::undo(&b.store, b.entry(old), now()).unwrap();
    match b.apply(skipped[0]).unwrap() {
        Outcome::Applied(c) => assert_eq!((c.changed, c.unchanged), (0, 1)),
        other => panic!("{other:?}"),
    }
    assert!(!b.gmail_labels(ms[0]).contains(&"INBOX".to_string()));
    assert_eq!(b.mirror_labels(ms[0]), b.gmail_labels(ms[0]));

    // Decision D18 (issue #463): an undo that changed no message keeps the
    // entry open. After the undo of the later entry, the older entry can
    // be undone again, and its undo puts the message back in the inbox.
    assert_eq!(b.state(old).0, "applied");
    b.undo(later);
    assert_eq!(b.state(later).0, "undone");
    b.undo(old);
    assert_eq!(b.state(old).0, "undone");
    assert!(b.gmail_labels(ms[0]).contains(&"INBOX".to_string()));
    assert_eq!(b.mirror_labels(ms[0]), b.gmail_labels(ms[0]));
}

/// The invariant of the undo of an older entry `o` (R2-13): it changes a
/// message only if no later change of the message by Iris stands. A change
/// stands if no undo of it that changed the message back stands, so an
/// undo of an undo makes a change stand again. The test keeps its own model
/// of each entry, undoes entries and undo entries in random order, and
/// compares Gmail with the model. One half of the undos take back a part of
/// the entry (card R6-42): a message is back when an undo of its entry that
/// changed it stands, and no undo changes a message that is back. No
/// `trash`: the 100-action test covers its undo.
#[test]
fn an_undo_in_any_order_changes_only_a_free_message() {
    let b = setup("undo-any-order", 30, Some(APPLY_POLICY));
    let pool = b.messages(IN_INBOX, 12);
    let mut seed: u64 = 0x0513_0476;
    let mut next = |n: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % n
    };
    // The label of a verb, and true if the verb adds it.
    let change = |verb: &str| -> (&str, bool) {
        match verb {
            "archive" => ("INBOX", false),
            "inbox" => ("INBOX", true),
            "read" => ("UNREAD", false),
            "unread" => ("UNREAD", true),
            _ => unreachable!(),
        }
    };
    let inverse = |verb: &str| match verb {
        "archive" => "inbox",
        "inbox" => "archive",
        "read" => "unread",
        _ => "read",
    };
    struct Entry {
        action: i64,
        verb: &'static str,
        changed: Vec<i64>,
        /// The index of the entry that this entry undoes.
        target: Option<usize>,
        undone: bool,
        /// The entry had a part undo.
        parted: bool,
    }
    fn stands(e: usize, m: i64, entries: &[Entry]) -> bool {
        entries[e].changed.contains(&m)
            && !(e + 1..entries.len())
                .any(|c| entries[c].target == Some(e) && stands(c, m, entries))
    }
    fn under(mut e: usize, o: usize, entries: &[Entry]) -> bool {
        while let Some(t) = entries[e].target {
            if t == o {
                return true;
            }
            e = t;
        }
        false
    }
    let mut entries: Vec<Entry> = Vec::new();
    // An undo of the entry changed the message, and stands.
    fn back(e: usize, m: i64, entries: &[Entry]) -> bool {
        (e + 1..entries.len()).any(|u| entries[u].target == Some(e) && stands(u, m, entries))
    }
    let (mut undos, mut nested, mut parts, mut noops) = (0, 0, 0, 0);
    for step in 0..240 {
        let open: Vec<usize> = (0..entries.len()).filter(|&e| !entries[e].undone).collect();
        if !open.is_empty() && next(3) == 0 {
            let o = open[next(open.len() as u64) as usize];
            let (label, add) = change(entries[o].verb);
            let part: Option<Vec<i64>> = (next(2) == 0).then(|| {
                let all = &entries[o].changed;
                let from = next(all.len() as u64) as usize;
                let to = from + 1 + next((all.len() - from) as u64) as usize;
                all[from..to].to_vec()
            });
            let entry = b.entry(entries[o].action);
            let left = |ms: &[i64]| ms.iter().any(|&m| !back(o, m, &entries));
            if let Some(p) = &part {
                parts += 1;
                if !left(p) {
                    noops += 1;
                    let none = iris_apply::undo_messages(&b.store, entry, p, now()).unwrap();
                    assert_eq!(none, [0i64; 0], "step {step}: each message is back");
                    continue;
                }
            } else if !left(&entries[o].changed) {
                // An undo of an undo of a part brought the last message back.
                assert!(iris_apply::undo(&b.store, entry, now()).is_err());
                continue;
            }
            let before: Vec<Vec<String>> = pool.iter().map(|&m| b.gmail_labels(m)).collect();
            let expected: Vec<Vec<String>> = pool
                .iter()
                .enumerate()
                .map(|(k, &m)| {
                    let blocked = (o + 1..entries.len()).any(|l| {
                        !under(l, o, &entries)
                            && entries[l].target.is_none_or(|t| t < o)
                            && stands(l, m, &entries)
                    });
                    let free = part.as_ref().unwrap_or(&entries[o].changed).contains(&m)
                        && !back(o, m, &entries)
                        && !blocked;
                    let has = before[k].iter().any(|l| l == label);
                    let mut l = before[k].clone();
                    // The undo changes only a message in the post state.
                    if free && has == add {
                        if add {
                            l.retain(|x| x != label);
                        } else {
                            l.push(label.to_string());
                            l.sort();
                        }
                    }
                    l
                })
                .collect();
            let actions = match &part {
                Some(p) => iris_apply::undo_messages(&b.store, entry, p, now()),
                None => iris_apply::undo(&b.store, entry, now()),
            }
            .unwrap();
            assert_eq!(actions.len(), 1);
            applied(b.apply(actions[0]));
            let mut changed = Vec::new();
            for (k, &m) in pool.iter().enumerate() {
                let now = b.gmail_labels(m);
                assert_eq!(
                    now, expected[k],
                    "step {step}: undo of entry {o}, message {m}"
                );
                assert_eq!(b.mirror_labels(m), now);
                if now != before[k] {
                    changed.push(m);
                }
            }
            // An undo that changed no message keeps its entry open
            // (decision D18, issue #463).
            let some = !changed.is_empty();
            undos += 1;
            if entries[o].target.is_some() {
                nested += 1;
            }
            if !changed.is_empty() {
                let verb = inverse(entries[o].verb);
                entries.push(Entry {
                    action: actions[0],
                    verb,
                    changed,
                    target: Some(o),
                    undone: false,
                    parted: false,
                });
            }
            for (k, &m) in entries[o].changed.iter().enumerate() {
                assert_eq!(
                    b.back(entry)[k],
                    (m, back(o, m, &entries)),
                    "step {step}: message {m} of entry {o}"
                );
            }
            // An entry that had a part undo is undone when each message is back.
            entries[o].parted |= part.is_some();
            let undone = some
                && (!entries[o].parted || entries[o].changed.iter().all(|&m| back(o, m, &entries)));
            assert_eq!(
                b.state(entries[o].action).0 == "undone",
                undone,
                "step {step}: the state of entry {o}"
            );
            entries[o].undone = undone;
            // The same press again: nothing to do, also for an undone entry.
            if let Some(p) = part.filter(|p| p.iter().all(|&m| back(o, m, &entries))) {
                noops += 1;
                let none = iris_apply::undo_messages(&b.store, entry, &p, now()).unwrap();
                assert_eq!(none, [0i64; 0], "step {step}: the same press again");
            }
        } else {
            let verb = ["archive", "inbox", "read", "unread"][next(4) as usize];
            let mut ms: Vec<i64> = (0..=next(5))
                .map(|_| pool[next(pool.len() as u64) as usize])
                .collect();
            ms.sort();
            ms.dedup();
            let before: Vec<Vec<String>> = ms.iter().map(|&m| b.gmail_labels(m)).collect();
            let a = b.approved(verb, &ms, PERSON);
            applied(b.apply(a));
            let changed: Vec<i64> = ms
                .iter()
                .enumerate()
                .filter(|&(k, &m)| b.gmail_labels(m) != before[k])
                .map(|(_, &m)| m)
                .collect();
            // An entry with no change has no undo: leave it out.
            if !changed.is_empty() {
                entries.push(Entry {
                    action: a,
                    verb,
                    changed,
                    target: None,
                    undone: false,
                    parted: false,
                });
            }
        }
    }
    assert!(
        undos >= 30 && nested >= 5 && parts >= 20 && noops >= 3,
        "{undos} undos, {nested} of undo entries, {parts} parts, {noops} with nothing to do"
    );
}

/// The case of the review of PR #476: read A, archive B, inbox C, the undo
/// of B (skipped, as C is later), then the undo of C. B stays open, and its
/// archive stands again, so the undo of A skips the message.
#[test]
fn an_undo_that_skipped_a_message_keeps_its_entry_a_blocker() {
    let b = setup("undo-skip-block", 30, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 1);
    b.fake
        .modify_labels(&b.provider_id(ms[0]), &["UNREAD"], &[]);
    let a = b.approved("read", &ms, PERSON);
    applied(b.apply(a));
    let bb = b.approved("archive", &ms, PERSON);
    applied(b.apply(bb));
    let c = b.approved("inbox", &ms, PERSON);
    applied(b.apply(c));
    b.undo(bb);
    b.undo(c);
    // The undo of B skipped the message, so B stays open (decision D18).
    assert_eq!(b.state(bb).0, "applied");
    let labels = b.gmail_labels(ms[0]);
    assert!(!labels.contains(&"INBOX".to_string()));
    b.undo(a);
    assert_eq!(b.gmail_labels(ms[0]), labels);
}

/// An undo of an undo makes the first later change stand again (review of
/// PR #476): read A, inbox I, undo I, undo that undo. The message is in the
/// inbox by I, so the undo of A skips it.
#[test]
fn an_undo_of_an_undo_keeps_the_later_change_a_blocker() {
    let b = setup("undo-undo-block", 30, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 1);
    let p = b.provider_id(ms[0]);
    b.fake.modify_labels(&p, &["UNREAD"], &["INBOX"]);
    let a = b.approved("read", &ms, PERSON);
    applied(b.apply(a));
    let i = b.approved("inbox", &ms, PERSON);
    applied(b.apply(i));
    let u = iris_apply::undo(&b.store, b.entry(i), now()).unwrap();
    applied(b.apply(u[0]));
    let v = iris_apply::undo(&b.store, b.entry(u[0]), now()).unwrap();
    applied(b.apply(v[0]));
    let labels = b.gmail_labels(ms[0]);
    assert!(labels.contains(&"INBOX".to_string()));
    assert!(!labels.contains(&"UNREAD".to_string()));
    match &b.undo(a)[..] {
        [Outcome::Applied(c)] => assert_eq!((c.changed, c.unchanged), (0, 1)),
        other => panic!("{other:?}"),
    }
    assert_eq!(b.gmail_labels(ms[0]), labels);
}

/// A retry of an undo: the first undo of a `trash` changes one message
/// back and fails on the other, a second undo changes the other. Both
/// messages are free for the undo of an older entry (review of PR #476).
#[test]
fn a_retried_undo_frees_each_message_that_any_undo_changed_back() {
    let b = setup("undo-retry-free", 30, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    for &m in &ms {
        b.fake.modify_labels(&b.provider_id(m), &["UNREAD"], &[]);
    }
    let a = b.approved("read", &ms, PERSON);
    applied(b.apply(a));
    let t = b.approved("trash", &ms, PERSON);
    applied(b.apply(t));
    let first = iris_apply::undo(&b.store, b.entry(t), now()).unwrap();
    b.fake.fail_next_write(&[0, 400], false);
    assert!(matches!(b.apply(first[0]), Ok(Outcome::Failed { .. })));
    for &x in &first[1..] {
        let _ = b.apply(x);
    }
    for o in b.undo(t) {
        assert!(matches!(o, Outcome::Applied(_)), "{o:?}");
    }
    assert_eq!(b.state(t).0, "undone");
    match &b.undo(a)[..] {
        [Outcome::Applied(c)] => assert_eq!((c.changed, c.unchanged), (2, 0)),
        other => panic!("{other:?}"),
    }
    for &m in &ms {
        let l = b.gmail_labels(m);
        assert!(
            l.contains(&"UNREAD".to_string()) && l.contains(&"INBOX".to_string()),
            "{l:?}"
        );
        assert_eq!(b.mirror_labels(m), l);
    }
}

/// A long chain of undos of undos on one message: the guard decides each
/// level in SQLite, and the net change of the chain decides (review of
/// PR #476). 41 undos reverse the `archive`, so the undo of the older
/// `read` changes the message.
#[test]
fn a_long_undo_chain_gives_its_net_change() {
    let b = setup("undo-chain", 30, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 1);
    b.fake
        .modify_labels(&b.provider_id(ms[0]), &["UNREAD"], &[]);
    let a = b.approved("read", &ms, PERSON);
    applied(b.apply(a));
    let mut last = b.approved("archive", &ms, PERSON);
    applied(b.apply(last));
    for _ in 0..41 {
        let u = iris_apply::undo(&b.store, b.entry(last), now()).unwrap();
        applied(b.apply(u[0]));
        last = u[0];
    }
    assert!(b.gmail_labels(ms[0]).contains(&"INBOX".to_string()));
    match &b.undo(a)[..] {
        [Outcome::Applied(c)] => assert_eq!((c.changed, c.unchanged), (1, 0)),
        other => panic!("{other:?}"),
    }
    let l = b.gmail_labels(ms[0]);
    assert!(l.contains(&"UNREAD".to_string()) && l.contains(&"INBOX".to_string()));
}

/// While stopped, an approved action does not apply and makes no call; it
/// applies after the resume (docs/specs/2026-11-17-stop.md).
#[test]
fn no_action_applies_while_stopped() {
    let b = setup("stop", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 1);
    let a = b.approved("archive", &ms, PERSON);
    let s = iris_apply::stop(&b.store).unwrap();
    assert!(!s.busy);
    assert!(matches!(b.apply(a), Ok(Outcome::Stopped)));
    assert_eq!(b.state(a).0, "approved");
    assert_eq!(b.calls("batchModify"), 0);
    // The switch is in the store: a new connection reads it.
    let again = iris_store::Store::open(b.store.dir()).unwrap();
    assert!(again.read(iris_store::stopped).unwrap().is_some());
    // The backstop: no code path claims while stopped.
    let e = b.store.write(|tx| {
        Ok(tx.execute(
            "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
             VALUES (?1, ?2, '{}', 'writing', 'inverse', 1)",
            params![a, b.account],
        )?)
    });
    assert!(format!("{e:?}").contains("Iris is stopped"), "{e:?}");
    assert!(iris_apply::resume(&b.store).unwrap());
    assert!(!iris_apply::resume(&b.store).unwrap());
    applied(b.apply(a));
}

/// A stop between two calls of one action: the call that ran stays done,
/// the later call never runs, and the entry is failed.
#[test]
fn a_stop_between_two_calls_stops_the_later_calls() {
    let b = setup("stop-calls", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, PERSON);
    b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
    b.store
        .write(|tx| {
            tx.execute(
                "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
                 VALUES (?1, ?2, '{\"call\":\"batchModify\",\"add\":[],\"remove\":[\"INBOX\"],\"calls\":2}', 'writing', 'inverse', 1)",
                params![a, b.account],
            )?;
            let l = tx.last_insert_rowid();
            for (i, m) in ms.iter().enumerate() {
                tx.execute(
                    "INSERT INTO ledger_message(ledger_id, message_id, call, pre, post)
                     VALUES (?1, ?2, ?3, '[\"INBOX\"]', '[]')",
                    params![l, m, i as i64 + 1],
                )?;
            }
            tx.execute("UPDATE ledger SET call = 1 WHERE id = ?1", [l])?;
            tx.execute(
                "UPDATE ledger_message SET done = 1 WHERE ledger_id = ?1 AND call = 1",
                [l],
            )?;
            Ok(())
        })
        .unwrap();
    iris_apply::stop(&b.store).unwrap();
    match b.apply(a) {
        Ok(Outcome::Failed { error, .. }) => assert_eq!(error, iris_apply::STOPPED_CALL),
        other => panic!("{other:?}"),
    }
    assert_eq!(b.calls("batchModify"), 0);
    let (state, call, rows) = b.ledger(a);
    assert_eq!((state.as_str(), call), ("failed", 1));
    let done: Vec<bool> = rows.iter().map(|r| r.3).collect();
    assert_eq!(done, vec![true, false]);
    assert!(b.gmail_labels(ms[1]).contains(&"INBOX".to_string()));
}

/// Stop ends each open session in its transaction, and no session
/// registers while stopped. A second stop keeps the first time.
#[test]
fn stop_ends_each_session_and_refuses_a_register() {
    let b = setup("stop-sessions", 30, Some(APPLY_POLICY));
    let job = iris_job::create(&b.store, "Tidy the inbox.", None, now()).unwrap();
    let s1 = iris_job::register(&b.store, job, "claude-code", now()).unwrap();
    let wait = std::time::Duration::from_millis(300);
    let first = iris_apply::stop_wait(&b.store, wait).unwrap();
    // No supervisor runs here, so the session is not reaped: not complete.
    assert_eq!((first.sessions, first.live, first.busy), (1, 1, false));
    let ended = iris_job::session(&b.store, s1).unwrap();
    assert_eq!(ended.end, Some(iris_job::EndReason::Stop));
    let e = iris_job::register(&b.store, job, "claude-code", now());
    assert!(e.unwrap_err().to_string().contains("Iris is stopped"));
    std::thread::sleep(std::time::Duration::from_millis(5));
    let second = iris_apply::stop_wait(&b.store, wait).unwrap();
    assert_eq!(
        (second.since, second.sessions, second.live),
        (first.since, 0, 1)
    );
    iris_apply::resume(&b.store).unwrap();
    let other = iris_job::create(&b.store, "Sort the receipts.", None, now()).unwrap();
    iris_job::register(&b.store, other, "claude-code", now()).unwrap();
}

/// Stop ends each open session of many jobs, one row at a time (#571),
/// and leaves an ended session as it was.
#[test]
fn stop_ends_many_sessions() {
    let b = setup("stop-many", 30, Some(APPLY_POLICY));
    let mut open = Vec::new();
    for i in 0..5 {
        let job = iris_job::create(&b.store, &format!("Job {i}."), None, now()).unwrap();
        open.push(iris_job::register(&b.store, job, "claude-code", now()).unwrap());
    }
    let done = open.remove(2);
    iris_job::end(&b.store, done, iris_job::EndReason::Exit, Some(0), now()).unwrap();
    let wait = std::time::Duration::from_millis(50);
    let s = iris_apply::stop_wait(&b.store, wait).unwrap();
    assert_eq!(s.sessions, 4);
    for id in open {
        let got = iris_job::session(&b.store, id).unwrap();
        assert_eq!(got.end, Some(iris_job::EndReason::Stop));
    }
    let got = iris_job::session(&b.store, done).unwrap();
    assert_eq!(got.end, Some(iris_job::EndReason::Exit));
}

/// Stop waits for an apply that holds the lock, and says `busy` when the
/// wait ends with the lock still held. The switch is set before the wait.
#[test]
fn stop_waits_for_the_apply_lock() {
    let b = setup("stop-lock", 30, Some(APPLY_POLICY));
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(b.store.dir().join(iris_apply::LOCK_FILE))
        .unwrap();
    file.try_lock().unwrap();
    let store = iris_store::Store::open(b.store.dir()).unwrap();
    let holder = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(store.read(iris_store::stopped).unwrap().is_some());
        drop(file);
    });
    let start = std::time::Instant::now();
    let s = iris_apply::stop(&b.store).unwrap();
    assert!(!s.busy);
    assert!(start.elapsed() >= std::time::Duration::from_millis(300));
    holder.join().unwrap();
}

/// Card R6-42: one message of a change comes back, the others keep their
/// undo, and the entry is undone after the last one.
#[test]
fn a_part_undo_takes_back_one_message() {
    let b = setup("part-one", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    for (i, &m) in ms.iter().enumerate() {
        assert_eq!(b.entry_state(entry), ("applied".into(), None));
        let actions = b.undo_part(entry, &[m]).unwrap();
        let c = applied(b.apply(actions[0]));
        assert_eq!((c.changed, c.unchanged), (1, 0));
        b.check_document(actions[0]);
        for (k, &other) in ms.iter().enumerate() {
            assert_eq!(b.has(other, "INBOX"), k <= i, "message {k} after undo {i}");
        }
        if i == 2 {
            let by = b.entry(actions[0]);
            assert_eq!(b.entry_state(entry), ("undone".into(), Some(by)));
        }
    }
    assert_eq!(b.state(a).0, "undone");
}

/// Issue 1231: a mail that goes back is a refusal of that mail, also when the
/// others of its change stay. So Iris proposes no rule for its sender. The
/// undo of that undo makes it an approval again.
#[test]
fn a_mail_that_goes_back_stops_a_rule_proposal() {
    part_stops_a_rule("applied", "applied");
}

/// The same for an entry that failed after it changed the two mails.
#[test]
fn a_mail_of_a_failed_change_that_goes_back_stops_a_rule_proposal() {
    part_stops_a_rule("failed", "applied");
}

/// The same for an undo that brought the mail back and then failed.
#[test]
fn a_mail_that_goes_back_in_a_failed_undo_stops_a_rule_proposal() {
    part_stops_a_rule("applied", "failed");
}

fn part_stops_a_rule(state: &str, undo: &str) {
    let n = iris_policy::propose::MIN_APPROVALS as usize + 1;
    let (b, ms) = mails_of_ann(&format!("part-rule-{state}-{undo}"), n);
    let (two, ones) = ms.split_at(2);
    let a = b.approved("archive", two, PERSON);
    applied(b.apply(a));
    for &m in ones {
        applied(b.apply(b.approved("archive", &[m], PERSON)));
    }
    if state == "failed" {
        end_as_failed(&b, a);
    }
    let mut mark = None;
    let mut proposed = || proposes_ann(&b, &mut mark);
    assert!(proposed());
    let part = b.undo_part(b.entry(a), &two[..1]).unwrap()[0];
    // The last pass before the mail goes back.
    assert!(proposed());
    applied(b.apply(part));
    if undo == "failed" {
        end_as_failed(&b, part);
    }
    assert_eq!((&*b.state(a).0, &*b.state(part).0), (state, undo));
    assert!(!proposed());
    b.undo(part);
    assert!(proposed());
}

/// An undo of mails of different senders is a refusal for each sender, also
/// after the last mail of the change is back.
#[test]
fn mails_of_two_senders_that_go_back_stop_a_rule_proposal() {
    let n = iris_policy::propose::MIN_APPROVALS as usize + 3;
    let (b, ms) = mails_of_ann("part-rule-mixed", n);
    let (three, ones) = ms.split_at(3);
    let sql = "UPDATE header SET from_addr = 'bo@other.example' WHERE message_id = ?1";
    b.store
        .write(|tx| Ok(tx.execute(sql, [three[1]])?))
        .unwrap();
    let a = b.approved("archive", three, PERSON);
    applied(b.apply(a));
    for &m in ones {
        applied(b.apply(b.approved("archive", &[m], PERSON)));
    }
    let mut mark = None;
    assert!(proposes_ann(&b, &mut mark));
    for (back, state) in [(&three[..2], "applied"), (&three[2..], "undone")] {
        let part = b.undo_part(b.entry(a), back).unwrap()[0];
        applied(b.apply(part));
        assert_eq!(b.state(a).0, state);
        assert!(!proposes_ann(&b, &mut mark), "{state}");
    }
}

/// The person takes the undo of a mail back: the mail stands again, so it is an
/// approval, although its action stays `undone` (issue 1465).
#[test]
fn a_mail_that_stands_again_is_an_approval_again() {
    let n = iris_policy::propose::MIN_APPROVALS as usize + 1;
    let (b, ms) = mails_of_ann("part-rule-again", n);
    let (two, ones) = ms.split_at(2);
    let sql = "UPDATE header SET from_addr = 'bo@other.example' WHERE message_id = ?1";
    b.store.write(|tx| Ok(tx.execute(sql, [two[1]])?)).unwrap();
    let a = b.approved("archive", two, PERSON);
    applied(b.apply(a));
    for &m in ones {
        applied(b.apply(b.approved("archive", &[m], PERSON)));
    }
    let mut mark = None;
    // The proposal needs the mail of Ann in the change of two mails.
    let mut last = 0;
    for (m, proposed) in [(two[1], true), (two[0], false)] {
        last = b.undo_part(b.entry(a), &[m]).unwrap()[0];
        applied(b.apply(last));
        assert_eq!(proposes_ann(&b, &mut mark), proposed);
    }
    assert_eq!(b.state(a).0, "undone");
    for o in b.undo(last) {
        applied(Ok(o));
    }
    assert_eq!(b.state(a).0, "undone");
    assert!(proposes_ann(&b, &mut mark));
}

const ANN: &str = "ann@friends.example";

/// A mailbox with `n` mails of Ann, whom the person knows, in the inbox.
fn mails_of_ann(name: &str, n: usize) -> (Box, Vec<i64>) {
    // The proposals need a policy that the parser accepts.
    let b = setup(name, 200, Some("version = 1\nmode = \"apply\"\n"));
    let ms = b.messages(IN_INBOX, n);
    for m in &ms {
        let sql = "UPDATE header SET from_addr = ?2 WHERE message_id = ?1";
        b.store
            .write(|tx| {
                // The mail is not dangerous: the check of its links ended.
                tx.execute("DELETE FROM link_check WHERE message_id = ?1", [m])?;
                Ok(tx.execute(sql, params![m, ANN])?)
            })
            .unwrap();
    }
    b.store
        .write(|tx| {
            let sql = "INSERT INTO sender(address, kind) VALUES (?1, 'person')
                       ON CONFLICT(address) DO UPDATE SET kind = 'person'";
            Ok(tx.execute(sql, [ANN])?)
        })
        .unwrap();
    (b, ms)
}

/// True when a pass proposes a rule for Ann now.
fn proposes_ann(b: &Box, mark: &mut Option<iris_policy::propose::Mark>) -> bool {
    iris_policy::propose::refresh(&b.store, now() / 1000, mark).unwrap();
    let open = b.store.read(iris_policy::propose::open).unwrap();
    open.iter().any(|p| p.when.sender.as_deref() == Some(ANN))
}

/// Makes the applied action `a` and its entry `failed`, with its changed mails.
/// It goes past the triggers, which come back for the next undo.
fn end_as_failed(b: &Box, a: i64) {
    b.store
        .write(|tx| {
            let names = "('action_state', 'ledger_change', 'ledger_state')";
            let sql: Vec<String> = tx
                .prepare(&format!(
                    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name IN {names}"
                ))?
                .query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            assert_eq!(sql.len(), 3);
            tx.execute_batch(&format!(
                "DROP TRIGGER action_state; DROP TRIGGER ledger_change; DROP TRIGGER ledger_state;
                 UPDATE ledger SET state = 'failed', error = 'Injected' WHERE action_id = {a};
                 UPDATE changeset_action SET state = 'failed' WHERE id = {a}; {};",
                sql.join(";\n")
            ))?;
            Ok(())
        })
        .unwrap();
}

/// The same press two times, in the open undo, after it, and after the
/// entry is undone: one undo, and nothing more is written.
#[test]
fn a_second_part_undo_of_a_mail_writes_nothing() {
    let b = setup("part-again", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let none = |ms: &[i64]| {
        let n = b.changesets();
        assert!(b.undo_part(entry, ms).unwrap().is_empty());
        assert_eq!(b.changesets(), n);
    };
    let first = b.undo_part(entry, &[ms[0], ms[0]]).unwrap();
    assert_eq!(first.len(), 1);
    none(&ms[..1]);
    applied(b.apply(first[0]));
    none(&ms[..1]);
    // The message that is back leaves the new part.
    let rest = b.undo_part(entry, &ms).unwrap();
    let c = applied(b.apply(rest[0]));
    assert_eq!((c.changed, c.unchanged), (1, 0));
    assert_eq!(b.entry_state(entry).0, "undone");
    none(&ms);
}

/// Two part undos can be open together, for different messages. A whole
/// undo is alone.
#[test]
fn open_parts_have_no_mail_in_common() {
    let b = setup("part-open", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let one = b.undo_part(entry, &ms[..1]).unwrap();
    // The part of the second undo has only the message with no open undo.
    let two = b.undo_part(entry, &ms[..2]).unwrap();
    assert_eq!(applied(b.apply(two[0])).changed, 1);
    let three = b.undo_part(entry, &ms[2..]).unwrap();
    applied(b.apply(three[0]));
    // The first undo is still open, so the entry is not undone.
    assert_eq!(b.entry_state(entry).0, "applied");
    applied(b.apply(one[0]));
    assert_eq!(b.entry_state(entry).0, "undone");
    assert!(ms.iter().all(|&m| b.has(m, "INBOX")));

    // A whole undo while a part is open takes the rest. After it, an open
    // undo has each message, so one more is refused.
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let one = b.undo_part(entry, &ms[..1]).unwrap();
    let rest = iris_apply::undo(&b.store, entry, now()).unwrap();
    let refused = iris_apply::undo(&b.store, entry, now());
    assert!(matches!(refused, Err(Error::Undo(_))));
    assert_eq!(applied(b.apply(rest[0])).changed, 2);
    assert_eq!(applied(b.apply(one[0])).changed, 1);
    assert_eq!(b.entry_state(entry).0, "undone");

    // While a whole undo is open, a part has nothing to do.
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let whole = iris_apply::undo(&b.store, b.entry(a), now()).unwrap();
    assert!(b.undo_part(b.entry(a), &ms[..1]).unwrap().is_empty());
    applied(b.apply(whole[0]));

    // The store refuses what `undo_messages` never writes: a second open
    // undo with a message of the first, a message that the entry did not
    // change, and a change of the part after the link.
    let a = b.approved("archive", &ms[..2], PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let open = b.undo_part(entry, &ms[..1]).unwrap();
    let link = |parts: &[i64]| {
        b.store.write(|tx| {
            tx.execute(
                "INSERT INTO changeset(author_kind, created_at) VALUES ('person', 0)",
                [],
            )?;
            tx.execute(
                "INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
                 VALUES (?1, 1, 1, 'inbox', ?2, '{}')",
                params![
                    tx.last_insert_rowid(),
                    format!("{{\"ledger\":[\"l-{entry}\"]}}")
                ],
            )?;
            let action = tx.last_insert_rowid();
            for m in parts {
                tx.execute(
                    "INSERT INTO ledger_undo_part(action_id, message_id) VALUES (?1, ?2)",
                    [action, *m],
                )?;
            }
            tx.execute(
                "INSERT INTO ledger_undo(action_id, ledger_id, step) VALUES (?1, ?2, 1)",
                [action, entry],
            )?;
            Ok(())
        })
    };
    assert!(link(&ms[..1]).is_err(), "the message has an open undo");
    assert!(link(&[]).is_err(), "a whole undo");
    assert!(link(&ms[2..]).is_err(), "not a message of the entry");
    link(&ms[1..2]).unwrap();
    for sql in [
        "INSERT INTO ledger_undo_part(action_id, message_id) VALUES (?1, 9)",
        "UPDATE ledger_undo_part SET message_id = 9 WHERE action_id = ?1",
        "DELETE FROM ledger_undo_part WHERE action_id = ?1",
    ] {
        assert!(b.store.write(|tx| Ok(tx.execute(sql, [open[0]])?)).is_err());
    }
}

/// What a part undo refuses, with nothing written.
#[test]
fn a_part_undo_refuses_other_messages() {
    let b = setup("part-refuse", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("archive", &ms[..2], PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let n = b.changesets();
    let refused = |ledger: i64, ms: &[i64]| {
        assert!(matches!(b.undo_part(ledger, ms), Err(Error::Undo(_))));
        assert_eq!(b.changesets(), n);
    };
    refused(entry, &[]);
    refused(entry, &ms);
    refused(entry + 999, &ms[..1]);
    b.gone(ms[1]);
    refused(entry, &ms[..2]);
    // The gone message does not hold the entry open.
    let one = b.undo_part(entry, &ms[..1]).unwrap();
    applied(b.apply(one[0]));
    assert_eq!(b.entry_state(entry).0, "undone");
    // Gone comes before back: the message has no undo and no answer.
    b.gone(ms[0]);
    let n = b.changesets();
    assert!(matches!(b.undo_part(entry, &ms[..1]), Err(Error::Undo(_))));
    assert_eq!(b.changesets(), n);
}

/// The last message goes while its part undo is open: that undo changes
/// nothing, and the entry is undone, because the other message is back. If
/// no message came back, the entry keeps its state (decision D18).
#[test]
fn a_gone_message_ends_a_part_undone_entry() {
    let b = setup("part-gone", 60, Some(APPLY_POLICY));
    let all = b.messages(IN_INBOX, 4);
    for (back, ms) in [(true, &all[..2]), (false, &all[2..])] {
        let a = b.approved("archive", ms, PERSON);
        applied(b.apply(a));
        let entry = b.entry(a);
        let one = b.undo_part(entry, &ms[..1]).unwrap()[0];
        let two = b.undo_part(entry, &ms[1..]).unwrap()[0];
        if !back {
            b.gone(ms[0]);
        }
        assert_eq!(applied(b.apply(one)).changed, u64::from(back));
        b.gone(ms[1]);
        assert_eq!(applied(b.apply(two)).changed, 0);
        let want = if back { "undone" } else { "applied" };
        assert_eq!(b.entry_state(entry).0, want, "back: {back}");
    }
}

/// The person archives a message again at Gmail after it came back. The
/// undo of the rest leaves it.
#[test]
fn a_whole_undo_leaves_a_mail_that_is_back() {
    let b = setup("part-rest", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let one = b.undo_part(b.entry(a), &ms[..1]).unwrap();
    applied(b.apply(one[0]));
    b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
    match &b.undo(a)[..] {
        [Outcome::Applied(c)] => assert_eq!((c.changed, c.unchanged), (2, 1)),
        other => panic!("{other:?}"),
    }
    let at_gmail = |m: i64| b.gmail_labels(m).contains(&"INBOX".to_string());
    assert_eq!(
        ms.iter().map(|&m| at_gmail(m)).collect::<Vec<_>>(),
        [false, true, true]
    );
    assert_eq!(b.state(a).0, "undone");
}

/// A whole undo after a part undo skips a message that a later action
/// changed. The message keeps its undo in the entry.
#[test]
fn a_whole_undo_after_a_part_keeps_a_skipped_mail_undoable() {
    let b = setup("part-skip", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 3);
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let one = b.undo_part(entry, &ms[..1]).unwrap();
    applied(b.apply(one[0]));
    let later = b.approved("inbox", &ms[1..2], PERSON);
    applied(b.apply(later));
    match &b.undo(a)[..] {
        [Outcome::Applied(c)] => assert_eq!((c.changed, c.unchanged), (1, 2)),
        other => panic!("{other:?}"),
    }
    assert_eq!(b.entry_state(entry).0, "applied");
    b.undo(later);
    assert!(!b.has(ms[1], "INBOX"));
    match &b.undo(a)[..] {
        [Outcome::Applied(c)] => assert_eq!((c.changed, c.unchanged), (1, 2)),
        other => panic!("{other:?}"),
    }
    assert!(ms.iter().all(|&m| b.has(m, "INBOX")));
    assert_eq!(b.entry_state(entry).0, "undone");
}

/// The undo of a part undo: the message can come back again, from the first
/// entry.
#[test]
fn the_undo_of_a_part_makes_the_mail_undoable() {
    let b = setup("part-redo", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let one = b.undo_part(entry, &ms[..1]).unwrap()[0];
    applied(b.apply(one));
    assert_eq!(b.back(entry), [(ms[0], true), (ms[1], false)]);
    b.undo(one);
    assert!(!b.has(ms[0], "INBOX"));
    assert_eq!(b.back(entry), [(ms[0], false), (ms[1], false)]);
    let again = b.undo_part(entry, &ms).unwrap()[0];
    assert_eq!(applied(b.apply(again)).changed, 2);
    assert_eq!(b.entry_state(entry).0, "undone");
}

/// After the entry is undone, an undo of its last undo leaves it undone.
/// The newest entry has the undo.
#[test]
fn an_undone_entry_stays_undone() {
    let b = setup("part-final", 60, Some(APPLY_POLICY));
    let ms = b.messages(IN_INBOX, 2);
    let a = b.approved("archive", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let again = b.undo_part(entry, &ms).unwrap()[0];
    applied(b.apply(again));
    let redo = b.undo(again);
    assert!(matches!(redo[..], [Outcome::Applied(_)]));
    assert_eq!(b.entry_state(entry).0, "undone");
    assert!(matches!(b.undo_part(entry, &ms), Err(Error::Undo(_))));
}

/// A different action changes the message between the two steps of the undo
/// of a `trash` (issue 1251). Invariant: a message counts as back only when
/// Iris knows that it is out of the trash and out of the inbox, and the entry
/// keeps its undo until then.
#[test]
fn a_skipped_second_step_does_not_count_the_mail_as_back() {
    for (i, (part, between)) in [
        (false, "read"),
        (true, "read"),
        (false, "archive"),
        (true, "archive"),
        (false, "trash"),
        (true, "trash"),
        (false, "trash in Gmail"),
        (true, "trash in Gmail"),
    ]
    .into_iter()
    .enumerate()
    {
        let case = format!("part: {part}, between: {between}");
        let b = setup(&format!("step2-skip-{i}"), 60, Some(APPLY_POLICY));
        b.fake.untrash_to_inbox();
        let ms = b.messages(IN_INBOX, 2);
        let m = ms[0];
        b.fake
            .modify_labels(&b.provider_id(m), &["UNREAD"], &["INBOX"]);
        let a = b.approved("trash", &ms, PERSON);
        applied(b.apply(a));
        let entry = b.entry(a);
        let undo = |ms: &[i64]| match part {
            true => b.undo_part(entry, ms).unwrap(),
            false => iris_apply::undo(&b.store, entry, now()).unwrap(),
        };
        let steps = undo(&ms);
        applied(b.apply(steps[0]));
        let other = if between == "trash in Gmail" {
            b.fake
                .modify_labels(&b.provider_id(m), &["TRASH"], &["INBOX"]);
            None
        } else {
            let other = b.approved(between, &[m], PERSON);
            applied(b.apply(other));
            Some(other)
        };
        let c = applied(b.apply(steps[1]));
        assert_eq!((c.changed, c.unchanged), (0, 1), "{case}");

        if between == "archive" {
            // The other action moved the message to where the undo wants it.
            assert!(!b.has(m, "INBOX"), "{case}");
            assert_eq!(b.back(entry), [(m, true), (ms[1], true)], "{case}");
            assert_eq!(b.entry_state(entry).0, "undone", "{case}");
            continue;
        }
        // A message in the trash has no `INBOX`, but it is not back.
        let in_trash = between != "read";
        assert_eq!(b.has(m, "TRASH"), in_trash, "{case}");
        assert_eq!(b.has(m, "INBOX"), !in_trash, "{case}");
        assert_eq!(b.back(entry), [(m, false), (ms[1], true)], "{case}");
        assert_eq!(b.entry_state(entry), ("applied".into(), None), "{case}");

        // The person takes back the other action, then the first trash again.
        if let Some(other) = other {
            b.undo(other);
            assert!(b.has(m, "INBOX"), "{case}");
            assert_eq!(b.back(entry), [(m, false), (ms[1], true)], "{case}");
        }
        for step in undo(&[m]) {
            applied(b.apply(step));
        }
        assert!(!b.has(m, "INBOX") && !b.has(m, "TRASH"), "{case}");
        assert_eq!(b.back(entry), [(m, true), (ms[1], true)], "{case}");
        assert_eq!(b.entry_state(entry).0, "undone", "{case}");
    }
}

/// The recovery of a stopped step 2 has the same rule: a message that it
/// reads in the trash is not back.
#[test]
fn a_recovered_second_step_does_not_count_a_mail_in_the_trash_as_back() {
    for (i, (call, trashed)) in [(0, false), (0, true), (1, false), (1, true)]
        .into_iter()
        .enumerate()
    {
        let case = format!("call: {call}, trashed: {trashed}");
        let b = setup(&format!("step2-recover-{i}"), 60, Some(APPLY_POLICY));
        b.fake.untrash_to_inbox();
        let ms = b.messages(IN_INBOX, 1);
        let id = b.provider_id(ms[0]);
        b.fake.modify_labels(&id, &[], &["INBOX"]);
        let a = b.approved("trash", &ms, PERSON);
        applied(b.apply(a));
        let entry = b.entry(a);
        let steps = iris_apply::undo(&b.store, entry, now()).unwrap();
        applied(b.apply(steps[0]));
        b.stopped(steps[1], &ms, call);
        let add: &[&str] = if trashed { &["TRASH"] } else { &[] };
        b.fake.modify_labels(&id, add, &["INBOX"]);
        b.apply(steps[1]).unwrap();
        assert_eq!(b.back(entry), [(ms[0], !trashed)], "{case}");
        let state = if trashed { "applied" } else { "undone" };
        assert_eq!(b.entry_state(entry).0, state, "{case}");

        if trashed {
            for step in iris_apply::undo(&b.store, entry, now()).unwrap() {
                applied(b.apply(step));
            }
            assert!(!b.has(ms[0], "INBOX") && !b.has(ms[0], "TRASH"), "{case}");
            assert_eq!(b.back(entry), [(ms[0], true)], "{case}");
        }
    }
}

/// The person moved the message out of the inbox in Gmail between the steps:
/// step 2 reads it, has nothing to change, and the message is back.
#[test]
fn a_second_step_with_nothing_to_change_counts_the_mail_as_back() {
    // Out of the inbox to the archive, or to spam: a new undo has nothing to
    // change in both cases.
    for (name, add) in [("archive", &[][..]), ("spam", &["SPAM"][..])] {
        let b = setup(&format!("step2-in-place-{name}"), 60, Some(APPLY_POLICY));
        b.fake.untrash_to_inbox();
        let ms = b.messages(IN_INBOX, 1);
        b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
        let a = b.approved("trash", &ms, PERSON);
        applied(b.apply(a));
        let entry = b.entry(a);
        let steps = iris_apply::undo(&b.store, entry, now()).unwrap();
        applied(b.apply(steps[0]));
        b.fake.modify_labels(&b.provider_id(ms[0]), add, &["INBOX"]);
        let c = applied(b.apply(steps[1]));
        assert_eq!((c.changed, c.unchanged), (0, 1));
        assert_eq!(b.back(entry), [(ms[0], true)]);
        assert_eq!(b.entry_state(entry).0, "undone");
    }
}

/// Migration 83 on a store of version 82: an undo that made its entry `undone`
/// with a skipped message in the inbox, or with a message in the trash, is
/// undoable again. An entry stays `undone` if the message is in place, if the
/// person moved it to the inbox later, or if the undo was taken back. The rules
/// for a state of the ledger stay in force.
#[test]
fn an_old_undo_that_ended_too_early_can_go_on() {
    let cases = [
        "skipped",
        "trash",
        "trash in Gmail",
        "in place",
        "moved later",
        "taken back",
    ];
    for case in cases {
        let name = format!("step2-early-{}", case.replace(' ', "-"));
        let b = setup(&name, 60, Some(APPLY_POLICY));
        b.fake.untrash_to_inbox();
        let ms = b.messages(IN_INBOX, 1);
        let id = b.provider_id(ms[0]);
        b.fake.modify_labels(&id, &["UNREAD"], &["INBOX"]);
        let a = b.approved("trash", &ms, PERSON);
        applied(b.apply(a));
        let entry = b.entry(a);
        let steps = iris_apply::undo(&b.store, entry, now()).unwrap();
        applied(b.apply(steps[0]));
        let verb = match case {
            "in place" => Some("archive"),
            "trash" => Some("trash"),
            "trash in Gmail" | "moved later" => None,
            _ => Some("read"),
        };
        let other = verb.map(|v| b.approved(v, &ms, PERSON));
        if let Some(other) = other {
            applied(b.apply(other));
        } else if case == "trash in Gmail" {
            b.fake.modify_labels(&id, &["TRASH"], &["INBOX"]);
        } else {
            b.fake.modify_labels(&id, &[], &["INBOX"]);
        }
        applied(b.apply(steps[1]));
        if case == "moved later" {
            applied(b.apply(b.approved("inbox", &ms, PERSON)));
        }

        // The state that version 82 left.
        let first = b.entry(steps[0]);
        let triggers = |c: &rusqlite::Connection| -> iris_store::Result<Vec<String>> {
            let mut st =
                c.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name")?;
            let rows = st.query_map([], |r| r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        };
        let before = b.store.read(triggers).unwrap();
        b.store
            .write(|tx| {
                tx.execute(
                    "UPDATE ledger SET state = 'undone', undone_by = ?2
                     WHERE id = ?1 AND state = 'applied'",
                    [entry, first],
                )?;
                tx.execute_batch("DROP TABLE ledger_undo_in_place;")?;
                Ok(())
            })
            .unwrap();
        if case == "taken back" {
            b.store
                .write(|tx| {
                    tx.execute_batch(include_str!("../../iris-store/src/schema_83.sql"))?;
                    Ok(())
                })
                .unwrap();
            b.undo(other.unwrap());
            b.undo(steps[0]);
            assert!(b.has(ms[0], "TRASH"));
            b.store
                .write(|tx| Ok(tx.execute_batch("DROP TABLE ledger_undo_in_place;")?))
                .unwrap();
        }
        // The store of the version before the table. The column of migration 90 goes with a
        // table in place, because a view reads the table.
        b.store
            .write(|tx| {
                tx.execute_batch(include_str!("../../iris-store/src/schema_83.sql"))?;
                tx.execute_batch(
                    "ALTER TABLE message DROP COLUMN web_link; DROP TABLE ledger_undo_in_place;
                     PRAGMA user_version = 82;",
                )?;
                Ok(())
            })
            .unwrap();

        let store = iris_store::Store::open(b.store.dir()).unwrap();
        assert_eq!(store.read(triggers).unwrap(), before, "{case}");
        if ["in place", "moved later", "taken back"].contains(&case) {
            assert_eq!(b.entry_state(entry).0, "undone", "{case}");
            continue;
        }
        assert_eq!(b.entry_state(entry), ("applied".into(), None), "{case}");
        assert_eq!(b.state(a).0, "applied", "{case}");
        assert_eq!(b.has(ms[0], "INBOX"), case == "skipped", "{case}");
        assert_eq!(b.has(ms[0], "TRASH"), case != "skipped", "{case}");
        assert_eq!(b.back(entry), [(ms[0], false)], "{case}");

        // The person finishes the undo.
        if let Some(other) = other {
            b.undo(other);
        }
        for step in iris_apply::undo(&store, entry, now()).unwrap() {
            applied(b.apply(step));
        }
        assert!(!b.has(ms[0], "INBOX") && !b.has(ms[0], "TRASH"), "{case}");
        assert_eq!(b.back(entry), [(ms[0], true)], "{case}");
        assert_eq!(b.entry_state(entry).0, "undone", "{case}");
    }
}

/// A retry brings back one message, and a message that an earlier undo left in
/// the inbox is still not back. The entry keeps its undo for that message.
#[test]
fn a_retry_does_not_end_the_undo_of_a_mail_that_an_earlier_undo_left() {
    let b = setup("step2-two-left", 60, Some(APPLY_POLICY));
    b.fake.untrash_to_inbox();
    let ms = b.messages(IN_INBOX, 2);
    for &m in &ms {
        b.fake
            .modify_labels(&b.provider_id(m), &["UNREAD"], &["INBOX"]);
    }
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let undo = || iris_apply::undo(&b.store, entry, now()).unwrap();
    let steps = undo();
    applied(b.apply(steps[0]));
    let read = b.approved("read", &ms[..1], PERSON);
    applied(b.apply(read));
    b.fake
        .modify_labels(&b.provider_id(ms[1]), &["TRASH"], &["INBOX"]);
    applied(b.apply(steps[1]));
    assert_eq!(b.back(entry), [(ms[0], false), (ms[1], false)]);
    for step in undo() {
        applied(b.apply(step));
    }
    assert_eq!(b.back(entry), [(ms[0], false), (ms[1], true)]);
    assert_eq!(b.entry_state(entry), ("applied".into(), None));
    b.undo(read);
    for step in undo() {
        applied(b.apply(step));
    }
    assert_eq!(b.back(entry), [(ms[0], true), (ms[1], true)]);
    assert_eq!(b.entry_state(entry).0, "undone");
}

/// Migration 83 with two part undos: the first one left its message in the
/// inbox, and the second one made the entry `undone`. The first message gets
/// its undo again.
#[test]
fn an_old_part_undo_that_left_a_mail_can_go_on() {
    let b = setup("step2-early-part", 60, Some(APPLY_POLICY));
    b.fake.untrash_to_inbox();
    let ms = b.messages(IN_INBOX, 2);
    for &m in &ms {
        b.fake
            .modify_labels(&b.provider_id(m), &["UNREAD"], &["INBOX"]);
    }
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let first = b.undo_part(entry, &ms[..1]).unwrap();
    applied(b.apply(first[0]));
    let read = b.approved("read", &ms[..1], PERSON);
    applied(b.apply(read));
    applied(b.apply(first[1]));
    let second = b.undo_part(entry, &ms[1..]).unwrap();
    for &step in &second {
        applied(b.apply(step));
    }
    assert_eq!(b.back(entry), [(ms[0], false), (ms[1], true)]);

    // The state that version 82 left.
    b.store
        .write(|tx| {
            tx.execute(
                "UPDATE ledger SET state = 'undone', undone_by = ?2 WHERE id = ?1",
                [entry, b.entry(second[0])],
            )?;
            tx.execute_batch("ALTER TABLE message DROP COLUMN web_link; DROP TABLE ledger_undo_in_place; PRAGMA user_version = 82;")?;
            Ok(())
        })
        .unwrap();
    let store = iris_store::Store::open(b.store.dir()).unwrap();
    assert_eq!(b.entry_state(entry), ("applied".into(), None));
    assert_eq!(b.back(entry), [(ms[0], false), (ms[1], true)]);
    b.undo(read);
    for step in iris_apply::undo(&store, entry, now()).unwrap() {
        applied(b.apply(step));
    }
    assert!(!b.has(ms[0], "INBOX") && !b.has(ms[0], "TRASH"));
    assert_eq!(b.entry_state(entry).0, "undone");
}

/// The person archives the message by hand after step 2 skipped it. The next
/// undo has nothing to change, and it ends the undo of the entry.
#[test]
fn a_retry_that_finds_the_mail_in_place_ends_the_undo() {
    let b = setup("step2-retry", 60, Some(APPLY_POLICY));
    b.fake.untrash_to_inbox();
    let ms = b.messages(IN_INBOX, 1);
    let id = b.provider_id(ms[0]);
    b.fake.modify_labels(&id, &["UNREAD"], &["INBOX"]);
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    let steps = iris_apply::undo(&b.store, entry, now()).unwrap();
    applied(b.apply(steps[0]));
    applied(b.apply(b.approved("read", &ms, PERSON)));
    applied(b.apply(steps[1]));
    assert_eq!(b.entry_state(entry).0, "applied");
    b.fake.modify_labels(&id, &[], &["INBOX"]);
    for step in iris_apply::undo(&b.store, entry, now()).unwrap() {
        assert_eq!(applied(b.apply(step)).changed, 0);
    }
    assert_eq!(b.back(entry), [(ms[0], true)]);
    assert_eq!(b.entry_state(entry).0, "undone");
}

/// Migration 83: an old step 2 with no saved read counts as back only if the
/// mirror has the message in place.
#[test]
fn an_old_second_step_keeps_its_message_back() {
    for between in [None, Some("read"), Some("trash"), Some("trash in Gmail")] {
        let name = between.unwrap_or("none");
        let b = setup(
            &format!("step2-old-{}", name.replace(' ', "-")),
            60,
            Some(APPLY_POLICY),
        );
        b.fake.untrash_to_inbox();
        let ms = b.messages(IN_INBOX, 1);
        b.fake
            .modify_labels(&b.provider_id(ms[0]), &["UNREAD"], &["INBOX"]);
        let a = b.approved("trash", &ms, PERSON);
        applied(b.apply(a));
        let entry = b.entry(a);
        let steps = iris_apply::undo(&b.store, entry, now()).unwrap();
        applied(b.apply(steps[0]));
        if between == Some("trash in Gmail") {
            b.fake
                .modify_labels(&b.provider_id(ms[0]), &["TRASH"], &["INBOX"]);
        } else if let Some(verb) = between {
            applied(b.apply(b.approved(verb, &ms, PERSON)));
        } else {
            b.fake.modify_labels(&b.provider_id(ms[0]), &[], &["INBOX"]);
        }
        applied(b.apply(steps[1]));
        b.store
            .write(|tx| {
                tx.execute_batch("DROP TABLE ledger_undo_in_place;")?;
                tx.execute_batch(include_str!("../../iris-store/src/schema_83.sql"))?;
                Ok(())
            })
            .unwrap();
        assert_eq!(b.back(entry), [(ms[0], between.is_none())], "{name}");
    }
}

/// Step 2 of a part undo of a `trash` fails for the message: it is not
/// back, and a new part undo archives it.
#[test]
fn a_failed_second_step_keeps_the_mail_undoable() {
    let b = setup("part-step2", 60, Some(APPLY_POLICY));
    b.fake.untrash_to_inbox();
    let ms = b.messages(IN_INBOX, 3);
    for &m in &ms[..2] {
        b.fake.modify_labels(&b.provider_id(m), &[], &["INBOX"]);
    }
    let a = b.approved("trash", &ms, PERSON);
    applied(b.apply(a));
    let entry = b.entry(a);
    // A message that was in the inbox needs no step 2.
    let inbox = b.undo_part(entry, &ms[2..]).unwrap();
    assert_eq!(inbox.len(), 1);
    applied(b.apply(inbox[0]));
    let actions = b.undo_part(entry, &ms[..1]).unwrap();
    assert_eq!(actions.len(), 2);
    applied(b.apply(actions[0]));
    b.fake.fail_next_write(&[400], false);
    assert!(matches!(b.apply(actions[1]), Ok(Outcome::Failed { .. })));
    assert!(b.has(ms[0], "INBOX"));
    assert_eq!(
        b.back(entry),
        [(ms[0], false), (ms[1], false), (ms[2], true)]
    );
    for action in b.undo_part(entry, &ms[..1]).unwrap() {
        applied(b.apply(action));
    }
    assert!(!b.has(ms[0], "INBOX") && !b.has(ms[0], "TRASH"));
    assert!(b.has(ms[1], "TRASH"));
    assert_eq!(b.entry_state(entry).0, "applied");

    // Step 2 confirmed one message and then failed: that message is back.
    let last = b.undo_part(entry, &ms[1..2]).unwrap();
    applied(b.apply(last[0]));
    b.store
        .write(|tx| {
            tx.execute(
                "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
                 SELECT ?1, account_id, '{}', 'writing', 'inverse', 1 FROM ledger WHERE id = ?2",
                [last[1], entry],
            )?;
            let l = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO ledger_message(ledger_id, message_id, call, pre, post)
                 VALUES (?1, ?2, 1, '[\"INBOX\"]', '[]')",
                [l, ms[1]],
            )?;
            tx.execute("UPDATE ledger SET call = 1 WHERE id = ?1", [l])?;
            tx.execute(
                "UPDATE ledger_message SET done = 1 WHERE ledger_id = ?1",
                [l],
            )?;
            tx.execute(
                "UPDATE ledger SET state = 'failed', error = 'x' WHERE id = ?1",
                [l],
            )?;
            Ok(())
        })
        .unwrap();
    assert!(b.back(entry)[1].1);
    assert_eq!(b.entry_state(entry).0, "applied");
}
