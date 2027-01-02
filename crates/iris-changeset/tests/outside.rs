//! Limits for hostile input (docs/specs/2026-11-17-hostile-input-limits.md,
//! card R4-06): the mark, the flag `outside_thread`, and the store limit
//! on the approval of a flagged draft or send.

use std::fs;
use std::path::PathBuf;

use iris_changeset::{add_action, create, submit, Author, AuthorKind, Verb};
use iris_job::{add_scope, By, Ref};
use iris_store::{Header, NewMessage, Store};
use serde_json::{json, Map, Value};

struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> TempDir {
        let dir = std::env::temp_dir().join(format!("iris-out-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        TempDir(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const OWNER: &str = "owner@example.com";
const NOW: i64 = 1_763_283_422_000;

/// The addresses of thread 1: the From of a message, or in To or Cc of
/// your sent message (decision D13).
const THREAD: [&str; 2] = ["priya@example.com", "cara@example.net"];
/// In Cc of a received message of thread 1 only: a stranger put it there,
/// so it is not a thread address.
const CC_ONLY: &str = "ben@example.org";
/// Addresses that no message of the store names.
const NEW: [&str; 2] = ["eve@evil.example", "x@example.org"];

/// Thread gt1 (t-1): message 1 from priya to the owner, Cc ben; message 2
/// sent by the owner to priya and cara. Thread gt2: message 3, sent by the
/// owner only. Thread gt3: message 4, a received message with a forged From
/// of the owner.
fn store(dir: &TempDir) -> Store {
    let s = Store::open(&dir.0).unwrap();
    let a = s.add_account("gmail", OWNER).unwrap();
    s.put_labels(a, &[("SENT", "SENT", "system")]).unwrap();
    let m = |id: &str, thread: &str, from: &str, to: &str, cc: &str, labels: &[&str]| NewMessage {
        provider_id: id.into(),
        labels: labels.iter().map(|l| l.to_string()).collect(),
        thread_provider_id: thread.into(),
        internal_date: Some(1),
        header: Header {
            from_addr: Some(from.into()),
            to_addrs: Some(to.into()),
            cc_addrs: (!cc.is_empty()).then(|| cc.into()),
            subject: Some("Plan".into()),
            message_id_hdr: Some(format!("<{id}@x.org>")),
            ..Default::default()
        },
        ..Default::default()
    };
    s.put_messages(
        a,
        &[
            m(
                "g1",
                "gt1",
                "priya@example.com",
                OWNER,
                "Ben <BEN@example.org>",
                &[],
            ),
            m(
                "g2",
                "gt1",
                OWNER,
                "\"Priya\" <priya@example.com>, cara@example.net",
                "",
                &["SENT"],
            ),
            m("g3", "gt2", OWNER, "dan@example.com", "", &["SENT"]),
            m("g4", "gt3", OWNER, OWNER, "", &[]),
        ],
    )
    .unwrap();
    s
}

fn author(kind: AuthorKind, job: Option<i64>) -> Author {
    Author {
        kind,
        name: (kind != AuthorKind::Person).then(|| "test".into()),
        session: job.map(|_| "se-1".into()),
        job: job.map(iris_job::format_job_id),
    }
}

/// A job with the scope of `thread`.
fn job(s: &Store, gmail_thread: &str) -> i64 {
    let j = iris_job::create(s, "Answer", None, NOW).unwrap();
    add_scope(s, j, Ref::Thread(thread(s, gmail_thread)), By::Person, NOW).unwrap();
    j
}

/// A reply takes no subject: Iris sets it from the thread.
fn mail(reply: bool, to: &[&str], cc: &[&str]) -> Map<String, Value> {
    let Value::Object(mut m) = json!({"to": to, "cc": cc, "subject": "Plan", "body": "See you."})
    else {
        unreachable!()
    };
    if reply {
        m.remove("subject");
    }
    m
}

/// The row ID of the thread with this Gmail ID.
fn thread(s: &Store, provider: &str) -> i64 {
    s.read(|c| {
        Ok(c.query_row(
            "SELECT id FROM thread WHERE provider_id = ?1",
            [provider],
            |r| r.get(0),
        )?)
    })
    .unwrap()
}

/// Submit one draft of `who` to `target`, and give its action ID and flags.
fn draft(s: &Store, who: &Author, target: &str, to: &[&str], cc: &[&str]) -> (i64, Vec<String>) {
    let cs = create(s, who, NOW).unwrap();
    let n = add_action(
        s,
        cs,
        who,
        Verb::Draft,
        &[target],
        &mail(target.starts_with("t-"), to, cc),
        None,
    )
    .unwrap();
    submit(s, cs, who, "Answer", NOW).unwrap();
    // add_action gives the number of the action in its changeset.
    let (a, flags): (i64, String) = s
        .read(|c| {
            Ok(c.query_row(
                "SELECT id, flags FROM changeset_action WHERE changeset_id = ?1 AND n = ?2",
                [cs, n],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap();
    (a, serde_json::from_str(&flags).unwrap())
}

#[test]
fn the_mark_reads_the_scope_of_the_job() {
    let dir = TempDir::new("mark");
    let s = store(&dir);
    let read = |j| s.read(|c| Ok(iris_job::reads_outside_in(c, j)?)).unwrap();
    // Thread 1 has mail from priya; thread 2 only your sent mail; thread 3
    // a forged From of your address, with no SENT label.
    assert!(read(job(&s, "gt1")));
    assert!(!read(job(&s, "gt2")));
    assert!(read(job(&s, "gt3")));
    // A revoked ref still marks: the agent read the mail before the revoke.
    let j = job(&s, "gt1");
    iris_job::revoke_scope(&s, j, Ref::Thread(thread(&s, "gt1")), By::Person, NOW).unwrap();
    assert!(read(j));
    // A scope message that left the store marks the job (fail closed).
    let j = job(&s, "gt2");
    s.write(|tx| {
        tx.execute_batch(
            "PRAGMA foreign_keys = OFF;
             DELETE FROM message_label WHERE message_id = 3;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(read(j));
}

#[test]
fn a_reply_of_a_marked_author_outside_the_thread_has_the_flag() {
    let dir = TempDir::new("flag");
    let s = store(&dir);
    let local = author(AuthorKind::Local, None);
    let (_, f) = draft(
        &s,
        &local,
        "t-1",
        &["Priya@Example.com"],
        &["cara@example.net"],
    );
    assert!(!f.contains(&"outside_thread".to_string()), "{f:?}");
    // Ben is only in Cc of the mail of priya: not a thread address.
    let (_, f) = draft(&s, &local, "t-1", &["priya@example.com"], &[CC_ONLY]);
    assert!(f.contains(&"outside_thread".to_string()), "{f:?}");
    let (_, f) = draft(
        &s,
        &local,
        "t-1",
        &["priya@example.com"],
        &["eve@evil.example"],
    );
    assert!(f.contains(&"outside_thread".to_string()), "{f:?}");
    // The person is never marked.
    let me = author(AuthorKind::Person, None);
    let (_, f) = draft(&s, &me, "t-1", &["eve@evil.example"], &[]);
    assert!(!f.contains(&"outside_thread".to_string()), "{f:?}");
    // A new mail has no thread: each address that is not yours is outside.
    let (_, f) = draft(&s, &local, "a-1", &["priya@example.com"], &[]);
    assert!(f.contains(&"outside_thread".to_string()), "{f:?}");
    let (_, f) = draft(&s, &local, "a-1", &[OWNER], &[]);
    assert!(!f.contains(&"outside_thread".to_string()), "{f:?}");
}

/// Each recipient field counts, Bcc too: a known Bcc address outside the
/// thread gets `outside_thread`, so the store limit still needs a person.
#[test]
fn a_bcc_outside_the_thread_has_the_flag() {
    let dir = TempDir::new("bcc");
    let s = store(&dir);
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO policy_version(text, sha256, confirmed_at) VALUES ('', '', 0);
             INSERT INTO policy_rule_id(id) VALUES (1);
             INSERT INTO sender_evidence(message_id, address, rule) VALUES (2, 'priya@example.com', 'sent');
             INSERT INTO sender_evidence(message_id, address, rule) VALUES (2, 'eve@evil.example', 'sent');",
        )?;
        Ok(())
    })
    .unwrap();
    let local = author(AuthorKind::Local, None);
    let cs = create(&s, &local, NOW).unwrap();
    let mut m = mail(true, &["priya@example.com"], &[]);
    m.insert("bcc".into(), json!(["eve@evil.example"]));
    let n = add_action(&s, cs, &local, Verb::Draft, &["t-1"], &m, None).unwrap();
    submit(&s, cs, &local, "Answer", NOW).unwrap();
    let (a, f): (i64, String) = s
        .read(|c| {
            Ok(c.query_row(
                "SELECT id, flags FROM changeset_action WHERE changeset_id = ?1 AND n = ?2",
                [cs, n],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap();
    assert!(f.contains("outside_thread"), "{f}");
    assert!(!f.contains("new_recipient"), "{f}");
    assert!(rule_approve(&s, a)
        .unwrap_err()
        .contains("only a person approves"));
}

#[test]
fn a_gone_thread_message_gives_no_thread_address() {
    let dir = TempDir::new("gone");
    let s = store(&dir);
    s.write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = 2", [])?))
        .unwrap();
    let local = author(AuthorKind::Local, None);
    // Cara is only in message 2, which is gone; priya is the From of message 1.
    let (_, f) = draft(&s, &local, "t-1", &["priya@example.com"], &[]);
    assert!(!f.contains(&"outside_thread".to_string()), "{f:?}");
    let (_, f) = draft(&s, &local, "t-1", &["cara@example.net"], &[]);
    assert!(f.contains(&"outside_thread".to_string()), "{f:?}");
}

/// A job agent: the mark of its changeset is the mark of its job. The test
/// reads the mark that submit uses.
#[test]
fn a_job_agent_is_marked_by_its_job() {
    let dir = TempDir::new("job");
    let s = store(&dir);
    let mark = |who: &Author| {
        let cs = create(&s, who, NOW).unwrap();
        s.read(|c| Ok(iris_changeset::marked_in(c, cs).unwrap()))
            .unwrap()
    };
    let marked = author(AuthorKind::Agent, Some(job(&s, "gt1")));
    let clean = author(AuthorKind::Agent, Some(job(&s, "gt2")));
    assert!(mark(&marked));
    assert!(!mark(&clean));
    assert!(mark(&author(AuthorKind::Agent, None)));
    assert!(mark(&author(AuthorKind::Triage, None)));
    assert!(mark(&author(AuthorKind::Local, None)));
    assert!(!mark(&author(AuthorKind::Person, None)));
}

/// A rule approval, through SQL, with a valid rule of the active policy,
/// so only the limit of migration 23 can refuse it.
fn rule_approve(s: &Store, action: i64) -> Result<(), String> {
    s.write(|tx| {
        Ok(tx.execute(
            "UPDATE changeset_action SET state = 'approved', decided_by = 'rule', rule = 1,
               policy = (SELECT max(version) FROM policy_version), reason = 'Rule 1 allows draft.',
               decided_at = ?2
             WHERE id = ?1",
            rusqlite::params![action, NOW],
        )?)
    })
    .map(|_| ())
    .map_err(|e| e.to_string())
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn pick<'a, T>(&mut self, xs: &'a [T]) -> &'a T {
        &xs[(self.next() % xs.len() as u64) as usize]
    }
}

/// Acceptance 3: for random authors and recipients, the flag is set
/// exactly when the model of the spec says so, and no rule approval of a
/// draft with a warning flag passes.
#[test]
fn property_no_outside_send_of_a_marked_author_passes_without_review() {
    let dir = TempDir::new("prop");
    let s = store(&dir);
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO policy_version(text, sha256, confirmed_at) VALUES ('', '', 0);
             INSERT INTO policy_rule_id(id) VALUES (1);",
        )?;
        Ok(())
    })
    .unwrap();
    // (author, marked). A job agent cannot submit a draft: see
    // a_job_agent_is_marked_by_its_job.
    let authors = [
        (author(AuthorKind::Person, None), false),
        (author(AuthorKind::Local, None), true),
        (author(AuthorKind::Triage, None), true),
        (author(AuthorKind::Agent, None), true),
    ];
    let mut pool: Vec<String> = THREAD.iter().chain(&NEW).map(|a| a.to_string()).collect();
    pool.push(OWNER.into());
    pool.push(CC_ONLY.into());
    // A recipient of your sent mail in another thread: not yours.
    pool.push("dan@example.com".into());
    let mut rng = Rng(0x2545_f491_4f6c_dd1d);
    let mut flagged = 0;
    for _ in 0..300 {
        let (who, marked) = rng.pick(&authors);
        let reply = rng.next().is_multiple_of(2);
        let n = 1 + rng.next() % 3;
        let mut to = Vec::new();
        for _ in 0..n {
            let a = rng.pick(&pool).clone();
            to.push(match rng.next() % 3 {
                0 => a.to_uppercase(),
                _ => a,
            });
        }
        // The first address goes to `to`, the others to `cc`.
        let all: Vec<&str> = to.iter().map(String::as_str).collect();
        let (a, f) = draft(
            &s,
            who,
            if reply { "t-1" } else { "a-1" },
            &all[..1],
            &all[1..],
        );
        let state: Option<String> = s
            .read(|c| {
                Ok(c.query_row(
                    "SELECT state FROM changeset_action WHERE id = ?1",
                    [a],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        // The model: an address that is not yours (the owner is the only
        // From of sent mail) and, for a reply, not a From of thread 1 and
        // not a recipient of your sent mail of thread 1.
        let outside = all.iter().any(|a| {
            let a = a.to_ascii_lowercase();
            a != OWNER && !(reply && THREAD.contains(&a.as_str()))
        });
        let want = *marked && outside;
        let has = f.iter().any(|x| x == "outside_thread");
        assert_eq!(has, want, "{who:?} {all:?} reply={reply} {f:?} {state:?}");
        // No rule approves a draft with a warning flag.
        let warned = f
            .iter()
            .any(|x| ["new_recipient", "outside_thread", "money", "date"].contains(&x.as_str()));
        if state.as_deref() == Some("proposed") && warned {
            flagged += 1;
            let e = rule_approve(&s, a).unwrap_err();
            assert!(e.contains("only a person approves"), "{e}");
        }
    }
    assert!(flagged > 20, "{flagged}");
}

/// The limit refuses only a flagged draft: a rule approval of a draft
/// with no warning flag passes, and a person approves a flagged one.
#[test]
fn the_store_limit_refuses_only_a_flagged_non_person_approval() {
    let dir = TempDir::new("limit");
    let s = store(&dir);
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO policy_version(text, sha256, confirmed_at) VALUES ('', '', 0);
             INSERT INTO policy_rule_id(id) VALUES (1);
             INSERT INTO sender_evidence(message_id, address, rule) VALUES (2, 'priya@example.com', 'sent');",
        )?;
        Ok(())
    })
    .unwrap();
    let local = author(AuthorKind::Local, None);
    let (a, f) = draft(&s, &local, "t-1", &["priya@example.com"], &[]);
    assert!(f.is_empty(), "{f:?}");
    rule_approve(&s, a).unwrap();
    let (a, f) = draft(&s, &local, "t-1", &["eve@evil.example"], &[]);
    assert!(!f.is_empty(), "{f:?}");
    assert!(rule_approve(&s, a)
        .unwrap_err()
        .contains("only a person approves"));
}

/// A warning flag that an update adds to a draft that a rule approved: the
/// store limit refuses it too (the trigger reads the new row).
#[test]
fn a_flag_added_after_a_rule_approval_is_refused() {
    let dir = TempDir::new("late");
    let s = store(&dir);
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO policy_version(text, sha256, confirmed_at) VALUES ('', '', 0);
             INSERT INTO policy_rule_id(id) VALUES (1);
             INSERT INTO sender_evidence(message_id, address, rule) VALUES (2, 'priya@example.com', 'sent');",
        )?;
        Ok(())
    })
    .unwrap();
    let local = author(AuthorKind::Local, None);
    let (a, f) = draft(&s, &local, "t-1", &["priya@example.com"], &[]);
    assert!(f.is_empty(), "{f:?}");
    rule_approve(&s, a).unwrap();
    for flag in ["outside_thread", "new_recipient", "money", "date"] {
        let e = s
            .write(|tx| {
                Ok(tx.execute(
                    "UPDATE changeset_action SET flags = json_array(?2) WHERE id = ?1",
                    rusqlite::params![a, flag],
                )?)
            })
            .unwrap_err()
            .to_string();
        assert!(e.contains("only a person approves"), "{flag}: {e}");
    }
    // A flag outside the hard limit still goes on.
    s.write(|tx| {
        Ok(tx.execute(
            "UPDATE changeset_action SET flags = '[\"attachment\"]' WHERE id = ?1",
            [a],
        )?)
    })
    .unwrap();
}

/// The store limit for a `send`: a send of a marked author to a draft with
/// an outside address gets the flag, and no rule approval passes, at the
/// move to approved or by a flag added after a rule approval.
#[test]
fn the_store_limit_holds_for_a_send() {
    let dir = TempDir::new("send");
    let s = store(&dir);
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO policy_version(text, sha256, confirmed_at) VALUES ('', '', 0);
             INSERT INTO policy_rule_id(id) VALUES (1);
             INSERT INTO sender_evidence(message_id, address, rule) VALUES (2, 'priya@example.com', 'sent');",
        )?;
        Ok(())
    })
    .unwrap();
    let local = author(AuthorKind::Local, None);
    // A draft row for each draft action, as the apply writes it.
    let send = |draft_action: i64, to: &str, provider: &str| -> (i64, Vec<String>) {
        let c = iris_compose::Content {
            to: vec![to.into()],
            cc: Vec::new(),
            subject: "Plan".into(),
            body: "See you.".into(),
            ..Default::default()
        }
        .check()
        .unwrap();
        let hdr = format!("iris.{provider}@example.com");
        let raw = iris_compose::compose(OWNER, &hdr, &c, None, 1);
        let hash = iris_compose::hash(&c, None);
        let d: i64 = s
            .write(|tx| {
                tx.execute(
                    "INSERT INTO draft(account_id, provider_id, message_id_hdr, content, hash, raw,
                                       action_id, created_at, updated_at)
                     VALUES (1, ?1, ?2, '{}', ?3, ?4, ?5, 0, 0)",
                    rusqlite::params![provider, hdr, hash, raw, draft_action],
                )?;
                Ok(tx.last_insert_rowid())
            })
            .unwrap();
        let cs = create(&s, &local, NOW).unwrap();
        let n = add_action(
            &s,
            cs,
            &local,
            Verb::Send,
            &[&format!("d-{d}")],
            &Map::new(),
            None,
        )
        .unwrap();
        submit(&s, cs, &local, "Send", NOW).unwrap();
        s.read(|c| {
            let (a, f): (i64, String) = c.query_row(
                "SELECT id, flags FROM changeset_action WHERE changeset_id = ?1 AND n = ?2",
                rusqlite::params![cs, n],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            Ok((a, serde_json::from_str(&f).unwrap()))
        })
        .unwrap()
    };
    let (d1, _) = draft(&s, &local, "a-1", &["priya@example.com"], &[]);
    let (d2, _) = draft(&s, &local, "a-1", &["priya@example.com"], &[]);
    // A new mail to eve: outside, so flagged, and no rule approves it.
    let (a, f) = send(d1, "eve@evil.example", "r1");
    assert!(f.contains(&"outside_thread".to_string()), "{f:?}");
    assert!(rule_approve(&s, a)
        .unwrap_err()
        .contains("only a person approves"));
    // A send to your own address has no warning flag: a rule approval
    // passes, and a warning flag added later is refused.
    let (a, f) = send(d2, OWNER, "r2");
    assert!(f.is_empty(), "{f:?}");
    rule_approve(&s, a).unwrap();
    let e = s
        .write(|tx| {
            Ok(tx.execute(
                "UPDATE changeset_action SET flags = '[\"outside_thread\"]' WHERE id = ?1",
                [a],
            )?)
        })
        .unwrap_err()
        .to_string();
    assert!(e.contains("only a person approves"), "{e}");
}

/// A large thread with many other addresses: the flag stays right. The
/// check holds only the recipients of the draft in memory, not the
/// addresses of the thread (by construction in `outside_marks`).
#[test]
fn a_large_thread_gives_the_same_answer() {
    let dir = TempDir::new("large");
    let s = store(&dir);
    let cc: Vec<String> = (0..2000).map(|i| format!("p{i}@crowd.example")).collect();
    let batch: Vec<NewMessage> = (0..20)
        .map(|k| NewMessage {
            provider_id: format!("big{k}"),
            // Your sent mail: its Cc are thread addresses (decision D13).
            labels: vec!["SENT".into()],
            thread_provider_id: "gt1".into(),
            internal_date: Some(2),
            header: Header {
                from_addr: Some(OWNER.into()),
                to_addrs: Some("priya@example.com".into()),
                cc_addrs: Some(cc[k * 100..(k + 1) * 100].join(", ")),
                message_id_hdr: Some(format!("<big{k}@x.org>")),
                ..Default::default()
            },
            ..Default::default()
        })
        .collect();
    s.put_messages(1, &batch).unwrap();
    let local = author(AuthorKind::Local, None);
    let (_, f) = draft(
        &s,
        &local,
        "t-1",
        &["p1999@crowd.example"],
        &["P0@CROWD.example"],
    );
    assert!(!f.contains(&"outside_thread".to_string()), "{f:?}");
    let (_, f) = draft(
        &s,
        &local,
        "t-1",
        &["p1999@crowd.example"],
        &["eve@evil.example"],
    );
    assert!(f.contains(&"outside_thread".to_string()), "{f:?}");
}

/// One header with many addresses: the flag stays right. The parse gives
/// one address at a time (`each_address`), with no list of the header.
#[test]
fn one_large_header_gives_the_same_answer() {
    let dir = TempDir::new("header");
    let s = store(&dir);
    let cc: Vec<String> = (0..20_000).map(|i| format!("q{i}@crowd.example")).collect();
    s.put_messages(
        1,
        &[NewMessage {
            provider_id: "wide".into(),
            labels: vec!["SENT".into()],
            thread_provider_id: "gt1".into(),
            internal_date: Some(3),
            header: Header {
                from_addr: Some(OWNER.into()),
                to_addrs: Some("priya@example.com".into()),
                cc_addrs: Some(cc.join(", ")),
                message_id_hdr: Some("<wide@x.org>".into()),
                ..Default::default()
            },
            ..Default::default()
        }],
    )
    .unwrap();
    let local = author(AuthorKind::Local, None);
    let (_, f) = draft(&s, &local, "t-1", &["q19999@crowd.example"], &[]);
    assert!(!f.contains(&"outside_thread".to_string()), "{f:?}");
    let (_, f) = draft(&s, &local, "t-1", &["q20000@crowd.example"], &[]);
    assert!(f.contains(&"outside_thread".to_string()), "{f:?}");
}

/// One entry of an address list for the address `a`, in a form of RFC 5322
/// that mail uses. `d` is a decoy: an address that the entry holds only in
/// a display name, a quoted string or a comment. It is not an address of
/// the entry.
fn entry(rng: &mut Rng, a: &str, d: &str) -> String {
    match rng.next() % 13 {
        0 => a.to_string(),
        1 => format!("<{a}>"),
        2 => format!("\"Ana Lee\" <{a}>"),
        3 => format!("\"{d}\" <{a}>"),
        4 => format!("\"Lee, {d}\" <{a}>"),
        5 => format!("{a} ({d})"),
        6 => format!("({d}, note) {a}"),
        // A quoted pair: the name is `Ana ", <d>, "x`.
        7 => format!("\"Ana \\\", {d}, \\\"x\" <{a}>"),
        8 => format!("\"Ana (x, {d})\" <{a}>"),
        9 => format!("{a} (note \"x, {d}\")"),
        // Quoted pairs in a comment: `\)` and `\(` do not end or open it.
        10 => format!("{a} (x\\), <{d}>, tail)"),
        11 => format!("(x\\( {d}, y) {a}"),
        _ => format!("Ana Lee <{a}>"),
    }
}

/// An address list of the addresses `xs`, with groups and decoys.
fn list(rng: &mut Rng, xs: &[String], decoys: &[String]) -> String {
    let mut out = Vec::new();
    let mut i = 0;
    while i < xs.len() {
        let one = |rng: &mut Rng, k: usize| {
            let d = rng.pick(decoys).clone();
            entry(rng, &xs[k], &d)
        };
        if rng.next().is_multiple_of(4) && i + 1 < xs.len() {
            let (x, y) = (one(rng, i), one(rng, i + 1));
            out.push(format!("Team: {x}, {y};"));
            i += 2;
        } else {
            out.push(one(rng, i));
            i += 1;
        }
    }
    out.join(", ")
}

/// Issue #482: the thread headers come from the sender. For random headers
/// of the forms of RFC 5322, with decoy addresses in display names, quoted
/// strings and comments, the flag is set exactly when a recipient is not an
/// address of the headers (the model). For headers with a stray delimiter,
/// a recipient that no header text names always gets the flag.
#[test]
fn property_random_thread_headers_give_the_model_flag() {
    let dir = TempDir::new("heads");
    let s = store(&dir);
    let local = author(AuthorKind::Local, None);
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    let addr = |rng: &mut Rng, kind: &str| {
        let n = rng.next() % 1000;
        match rng.next() % 2 {
            0 => format!("{kind}{n}@Example.ORG"),
            _ => format!("{kind}{n}@mail.example.net"),
        }
    };
    for case in 0..300 {
        let real: Vec<String> = (0..1 + rng.next() % 6)
            .map(|_| addr(&mut rng, "r"))
            .collect();
        let decoys: Vec<String> = (0..3).map(|_| addr(&mut rng, "d")).collect();
        let from = list(&mut rng, &real[..1], &decoys);
        let cut = 1 + (rng.next() as usize) % real.len();
        let to = list(&mut rng, &real[1..cut], &decoys);
        let cc = list(&mut rng, &real[cut..], &decoys);
        let mut heads = [from, to, cc];
        // The text of the headers before a stray delimiter goes in.
        let text = heads.concat().to_ascii_lowercase();
        let stray = rng.next().is_multiple_of(3);
        if stray {
            let h = &mut heads[(rng.next() % 3) as usize];
            let at = (0..=h.len())
                .filter(|i| h.is_char_boundary(*i))
                .nth((rng.next() as usize) % (h.len() + 1))
                .unwrap_or(0);
            h.insert(
                at,
                *rng.pick(&['"', '<', '>', '(', ')', '\\', ':', ';', ',']),
            );
        }
        // Message 2 (your sent mail, so each of its addresses is a thread
        // address) gets the random headers; message 1 has only your address.
        s.write(|tx| {
            tx.execute(
                "UPDATE header SET from_addr = ?1, to_addrs = ?2, cc_addrs = ?3
                 WHERE message_id = 2",
                rusqlite::params![heads[0], heads[1], heads[2]],
            )?;
            tx.execute(
                "UPDATE header SET from_addr = ?1, to_addrs = ?1, cc_addrs = NULL
                 WHERE message_id = 1",
                [OWNER],
            )?;
            Ok(())
        })
        .unwrap();
        let never = addr(&mut rng, "n");
        let mut pool = real.clone();
        pool.extend(decoys.iter().cloned());
        pool.push(never);
        pool.push(OWNER.into());
        let n = 1 + rng.next() % 3;
        let to: Vec<String> = (0..n).map(|_| rng.pick(&pool).clone()).collect();
        let all: Vec<&str> = to.iter().map(String::as_str).collect();
        let (_, f) = draft(&s, &local, "t-1", &all[..1], &all[1..]);
        let has = f.iter().any(|x| x == "outside_thread");
        let real: Vec<String> = real.iter().map(|a| a.to_ascii_lowercase()).collect();
        let lower = |a: &&str| a.to_ascii_lowercase();
        if stray {
            // A stray delimiter: no model of the right list. An address
            // that no header named before the stray sign is always outside.
            if all
                .iter()
                .map(lower)
                .any(|a| a != OWNER && !text.contains(&a))
            {
                assert!(has, "case {case}: {heads:?} {all:?} {f:?}");
            }
        } else {
            let want = all
                .iter()
                .map(lower)
                .any(|a| a != OWNER && !real.contains(&a));
            assert_eq!(has, want, "case {case}: {heads:?} {all:?} {f:?}");
        }
    }
}

/// [`iris_changeset::alikes`] of a draft of the person: each recipient with
/// the address that it looks like, and if it is new.
fn alike(s: &Store, target: &str, to: &[&str], cc: &[&str]) -> Vec<(String, String, bool)> {
    let (a, flags) = draft(s, &author(AuthorKind::Person, None), target, to, cc);
    let found = s
        .read(|c| {
            let (account, content) = iris_changeset::action_content(c, a).unwrap().unwrap();
            Ok(iris_changeset::alikes(c, a, &account, &content).unwrap())
        })
        .unwrap();
    assert_eq!(
        flags.iter().any(|f| f == "outside_thread"),
        found.iter().any(|a| !a.new),
        "{flags:?}"
    );
    if found.iter().any(|a| a.new) {
        assert!(flags.iter().any(|f| f == "new_recipient"), "{flags:?}");
    }
    found
        .into_iter()
        .map(|a| (a.address, a.like, a.new))
        .collect()
}

/// Issue 1261. The store of [`store`], and one more thread with your mail to
/// these addresses, each with the name of its sender row.
#[test]
fn a_recipient_that_stands_for_another_address_says_which_one() {
    let dir = TempDir::new("alike");
    let s = store(&dir);
    let known = [
        ("priya@other.example", "Priya Shah"),
        ("p.rao@example.org", "Priya Rao"),
        ("sam@example.org", "Sam Stone"),
        ("info@example.org", "Priya"),
    ];
    let to: Vec<&str> = known.iter().map(|(a, _)| *a).collect();
    s.put_messages(
        1,
        &[NewMessage {
            provider_id: "g5".into(),
            labels: vec!["SENT".into()],
            thread_provider_id: "gt5".into(),
            internal_date: Some(2),
            header: Header {
                from_addr: Some(OWNER.into()),
                to_addrs: Some(to.join(",")),
                message_id_hdr: Some("<g5@x.org>".into()),
                ..Default::default()
            },
            ..Default::default()
        }],
    )
    .unwrap();
    s.write(|tx| {
        let mut all = known.to_vec();
        all.extend([
            ("priya@example.com", "Priya Shah"),
            ("dan@example.com", "Dan"),
        ]);
        for (a, n) in all {
            tx.execute(
                "INSERT INTO sender(address, name, kind) VALUES (?1, ?2, 'person')
                 ON CONFLICT(address) DO UPDATE SET name = excluded.name, kind = 'person'",
                [a, n],
            )?;
            tx.execute(
                "INSERT OR IGNORE INTO sender_evidence(message_id, address, rule, content_sha256)
                 SELECT m.id, ?1, 'sent', m.content_sha256 FROM message m
                 JOIN header h ON h.message_id = m.id
                 WHERE instr(h.to_addrs, ?1) AND h.from_addr = ?2 AND m.provider_id <> 'g4'",
                [a, OWNER],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let hit = |a: &str, l: &str, new| vec![(a.to_string(), l.to_string(), new)];
    let thread = "priya@example.com";
    // An address that you never wrote to, in a reply and in a new mail.
    assert_eq!(
        alike(&s, "t-1", &["Pryia@example.com"], &[]),
        hit("pryia@example.com", thread, true)
    );
    assert_eq!(
        alike(&s, "a-1", &["dan@example.co"], &[]),
        hit("dan@example.co", "dan@example.com", true)
    );
    assert_eq!(alike(&s, "a-1", &["x@nobody.example"], &[]), []);
    // You wrote to it before, and it is the wrong one here: the same local
    // part, or the same first name.
    for wrong in ["priya@other.example", "p.rao@example.org"] {
        assert_eq!(alike(&s, "t-1", &[wrong], &[]), hit(wrong, thread, false));
        // The right one gets the mail too, so the other one is an addition.
        assert_eq!(alike(&s, "t-1", &[thread], &[wrong]), []);
        // A new mail has no conversation.
        assert_eq!(alike(&s, "a-1", &[wrong], &[]), []);
    }
    // Another person, a role, a person of the conversation, and you.
    for right in [
        "sam@example.org",
        "info@example.org",
        "cara@example.net",
        CC_ONLY,
        OWNER,
    ] {
        let got = alike(&s, "t-1", &[right], &[]);
        assert!(
            got.iter().all(|(_, _, new)| *new && right == CC_ONLY),
            "{right} {got:?}"
        );
    }
}

/// Issue 1496: the draft is in the mirror with its own header. Its wrong
/// address is no address of the conversation, so the hint stays. The same is
/// true for a mail that Iris did not check, and for the flag of an agent.
#[test]
fn a_draft_or_unchecked_mail_gives_no_thread_address() {
    let wrong = "priya@other.example";
    for label in ["DRAFT", "INBOX"] {
        let dir = TempDir::new(&format!("alike-own-{label}"));
        let s = store(&dir);
        s.put_labels(1, &[(label, label, "system")]).unwrap();
        sent_mail(&s, wrong);
        s.write(|tx| {
            for a in ["priya@example.com", wrong] {
                tx.execute(
                    "INSERT INTO sender(address, name, kind) VALUES (?1, 'Priya Shah', 'person')
                     ON CONFLICT(address) DO UPDATE SET name = excluded.name, kind = 'person'",
                    [a],
                )?;
            }
            Ok(())
        })
        .unwrap();
        s.put_messages(
            1,
            &[NewMessage {
                provider_id: "g7".into(),
                labels: vec![label.into()],
                thread_provider_id: "gt1".into(),
                internal_date: Some(7),
                header: Header {
                    from_addr: Some("eve@evil.example".into()),
                    to_addrs: Some(wrong.into()),
                    message_id_hdr: Some("<g7@x.org>".into()),
                    ..Default::default()
                },
                ..Default::default()
            }],
        )
        .unwrap();
        if label == "INBOX" {
            let sha = s.put_content(b"Subject: x\r\n\r\nx").unwrap();
            s.write(|tx| {
                Ok(tx.execute(
                    "UPDATE message SET content_sha256 = ?1 WHERE provider_id = 'g7'",
                    [sha],
                )?)
            })
            .unwrap();
        }
        let hint = (wrong.to_string(), "priya@example.com".to_string(), false);
        assert_eq!(alike(&s, "t-1", &[wrong], &[]), [hint], "{label}");
        if label == "INBOX" {
            let me = author(AuthorKind::Person, None);
            let (a, _) = draft(&s, &me, "t-1", &["eve@evil.example"], &[]);
            let marks = s
                .read(|c| {
                    let (_, content) = iris_changeset::action_content(c, a).unwrap().unwrap();
                    Ok(iris_changeset::outside_marks(c, a, &content).unwrap())
                })
                .unwrap();
            assert_eq!(marks.len(), 1);
        }
    }
}

/// Your sent mail to `to`, with its evidence, in the thread `gt9`.
fn sent_mail(s: &Store, to: &str) {
    s.put_messages(
        1,
        &[NewMessage {
            provider_id: "g9".into(),
            labels: vec!["SENT".into()],
            thread_provider_id: "gt9".into(),
            internal_date: Some(9),
            header: Header {
                from_addr: Some(OWNER.into()),
                to_addrs: Some(to.into()),
                message_id_hdr: Some("<g9@x.org>".into()),
                ..Default::default()
            },
            ..Default::default()
        }],
    )
    .unwrap();
    s.write(|tx| {
        Ok(tx.execute(
            "INSERT INTO sender_evidence(message_id, address, rule, content_sha256)
             SELECT id, ?1, 'sent', content_sha256 FROM message WHERE provider_id = 'g9'",
            [to],
        )?)
    })
    .unwrap();
}

/// A stranger with a similar address writes into the conversation. A reply to
/// the stranger names the address that it looks like. A person that you wrote
/// to and that is in the conversation gets no hint.
#[test]
fn a_stranger_in_the_conversation_gets_the_hint() {
    let dir = TempDir::new("alike-stranger");
    let s = store(&dir);
    s.put_messages(
        1,
        &[NewMessage {
            provider_id: "g8".into(),
            thread_provider_id: "gt1".into(),
            internal_date: Some(8),
            header: Header {
                from_addr: Some("priya@examp1e.com".into()),
                to_addrs: Some(OWNER.into()),
                message_id_hdr: Some("<g8@x.org>".into()),
                ..Default::default()
            },
            ..Default::default()
        }],
    )
    .unwrap();
    let stranger = "priya@examp1e.com";
    let known = "priya@example.com";
    assert_eq!(
        alike(&s, "t-1", &[stranger], &[]),
        [(stranger.to_string(), known.to_string(), true)]
    );
    // Both get the mail: nobody is left out.
    assert_eq!(alike(&s, "t-1", &[stranger, known], &[]), []);
    sent_mail(&s, stranger);
    assert_eq!(alike(&s, "t-1", &[stranger], &[]), []);
}

/// An address of old mail that no mail can go to is never the one that you
/// meant: not one that you wrote to, and not one of the conversation.
#[test]
fn an_address_that_is_not_valid_is_no_suggestion() {
    for (bad, like) in [
        ("dana@acme-.com", "dana@acme.com"),
        ("da..na@acme.com", "da.na@acme.com"),
        ("dana@acme", "dana@acme.com"),
        ("dana smith@acme.com", "danasmith@acme.com"),
    ] {
        let dir = TempDir::new("alike-valid");
        let s = store(&dir);
        sent_mail(&s, bad);
        assert_eq!(alike(&s, "a-1", &[like], &[]), [], "{bad}");
    }
    let dir = TempDir::new("alike-valid");
    let s = store(&dir);
    sent_mail(&s, "dana@acmes.com");
    assert_eq!(alike(&s, "a-1", &["dana@acme.com"], &[]).len(), 1);
}

/// The check reads your sent mails only when two addresses look alike. The
/// sender of one sent mail is no UTF-8 here, so a read of it is an error.
#[test]
fn the_check_of_the_addresses_does_not_read_each_sent_mail() {
    let dir = TempDir::new("alike-read");
    let s = store(&dir);
    sent_mail(&s, "dana@acmes.com");
    let found = |to: &str| {
        let (a, _) = draft(&s, &author(AuthorKind::Person, None), "a-1", &[to], &[]);
        let sender = |v: &str| {
            let sql = format!(
                "UPDATE header SET from_addr = {v}
                 WHERE message_id = (SELECT id FROM message WHERE provider_id = 'g9')"
            );
            s.write(|tx| Ok(tx.execute(&sql, [])?)).unwrap();
        };
        sender("x'ff'");
        let got = s
            .read(|c| {
                let (account, content) = iris_changeset::action_content(c, a).unwrap().unwrap();
                Ok(iris_changeset::alikes(c, a, &account, &content).map(|l| l.len()))
            })
            .unwrap();
        sender(&format!("'{OWNER}'"));
        got
    };
    assert_eq!(found("x@nobody.example").unwrap(), 0);
    assert_eq!(found("dana@acmes.com").unwrap(), 0);
    assert!(
        found("dana@acme.com").is_err(),
        "this pair needs your addresses"
    );
}
