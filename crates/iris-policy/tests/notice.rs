//! Tests of notices by rule (card R5-08, `docs/specs/2026-11-16-notices.md`).

use iris_policy::notice::{self, WINDOW_MS};
use iris_policy::*;
use iris_store::{Kind, Store};
use rusqlite::params;
use std::path::PathBuf;

const NOW: i64 = 1_800_000_000_000;
const MIN: i64 = 60_000;

struct Dir(PathBuf);
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn store(name: &str) -> (Dir, Store) {
    let dir = std::env::temp_dir().join(format!("iris-notice-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    store
        .write(|tx| {
            tx.execute_batch(
                "INSERT INTO account(id, provider, address) VALUES (1, 'gmail', 'me@x.example');
                 INSERT INTO thread(account_id, provider_id) VALUES (1, 't');
                 INSERT INTO label(id, account_id, provider_id, name, kind) VALUES
                   (1, 1, 'INBOX', 'INBOX', 'system'), (2, 1, 'Label_1', 'Work', 'user'),
                   (3, 1, 'SENT', 'Sent', 'system'), (4, 1, 'SPAM', 'Spam', 'system'),
                   (5, 1, 'TRASH', 'Trash', 'system'), (6, 1, 'UNSENT', 'UNSENT', 'system'),
                   (7, 1, 'SENT_COPY', 'SENT_COPY', 'system');
                 INSERT INTO sender(address, kind) VALUES ('ann@friends.example', 'person'),
                   ('news@shop.example', 'service'), ('x@far.example', 'hostile');",
            )?;
            Ok(())
        })
        .unwrap();
    (Dir(dir), store)
}

fn activate(s: &Store, text: &str) {
    std::fs::write(s.dir().join(FILE), text).unwrap();
    let sha = match file_state(s).unwrap() {
        FileState::Changed(l) => l.sha256,
        other => panic!("{other:?}"),
    };
    assert!(matches!(
        confirm(s, &sha, NOW / 1000).unwrap(),
        Confirm::Done { .. }
    ));
}

/// One mail: what decides if it gets a notice.
#[derive(Clone, Debug)]
struct Mail {
    sender: &'static str,
    /// Minutes before NOW of the fetch, and of the date before the fetch.
    fetched_ago: i64,
    date_before_fetch: i64,
    /// Minutes before NOW of the understanding, if any.
    understood_ago: Option<i64>,
    body: bool,
    gone: bool,
    hostile: bool,
    labels: Vec<i64>,
    forms: Vec<&'static str>,
    subject: String,
}

fn put(s: &Store, m: &Mail, n: usize) -> i64 {
    s.write(|tx| {
        let fetched = NOW - m.fetched_ago * MIN;
        tx.execute(
            "INSERT INTO message(account_id, thread_id, provider_id, internal_date, fetched_at, gone_at, hostile, understood_at)
             VALUES (1, 1, ?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                format!("m{n}"),
                fetched - m.date_before_fetch * MIN,
                fetched,
                m.gone.then_some(1),
                m.hostile.then_some("[\"phishing\"]"),
                m.understood_ago.map(|u| NOW - u * MIN)
            ],
        )?;
        let id = tx.last_insert_rowid();
        tx.execute(
            "INSERT INTO header(message_id, from_addr, from_name, subject) VALUES (?1, ?2, ?3, ?4)",
            params![id, m.sender, "", m.subject],
        )?;
        if m.body {
            tx.execute(
                "INSERT INTO body(message_id, subject, sender, text) VALUES (?1, '', '', '')",
                [id],
            )?;
        }
        for l in &m.labels {
            tx.execute("INSERT INTO message_label(message_id, label_id) VALUES (?1, ?2)", [id, *l])?;
        }
        for f in &m.forms {
            tx.execute(
                "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
                 VALUES (?1, 1, 'new', '{}', 0, 0)",
                [f],
            )?;
            tx.execute(
                "INSERT INTO item_source(item_id, message_id, role) VALUES (?1, ?2, 'origin')",
                [tx.last_insert_rowid(), id],
            )?;
        }
        Ok(id)
    })
    .unwrap()
}

fn notices(s: &Store) -> Vec<(i64, u32)> {
    s.read(|c| {
        Ok(
            c.prepare("SELECT message_id, rule FROM notice ORDER BY message_id")?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?,
        )
    })
    .unwrap()
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn pick<T: Copy>(&mut self, xs: &[T]) -> T {
        xs[(self.next() % xs.len() as u64) as usize]
    }
    fn coin(&mut self) -> bool {
        self.next().is_multiple_of(2)
    }
}

const SENDERS: [&str; 4] = [
    "ann@friends.example",
    "news@shop.example",
    "x@far.example",
    "who@else.example",
];
const FORMS: [&str; 3] = ["commitment", "feed", "signal"];

/// A rule of the generated policy, as the oracle reads it.
#[derive(Clone, Debug)]
struct Cond {
    id: u32,
    notify: bool,
    sender: Option<&'static str>,
    kind: Option<&'static str>,
    form: Option<&'static str>,
    label: Option<&'static str>,
}

fn kind_of(m: &Mail) -> &'static str {
    match m.sender {
        _ if m.labels.contains(&3) => "self",
        _ if m.hostile => "hostile",
        "ann@friends.example" => "person",
        "news@shop.example" => "service",
        "x@far.example" => "hostile",
        _ => "stranger",
    }
}

/// The oracle of the spec: the rule of the notice of `m`, if any.
fn expected(m: &Mail, rules: &[Cond]) -> Option<u32> {
    let kind = kind_of(m);
    let late = m.understood_ago.is_some_and(|u| u <= 60) && m.fetched_ago <= 24 * 60;
    let fresh = (m.fetched_ago <= 60 || late) && m.date_before_fetch <= 60;
    let junk = m.labels.contains(&4) || m.labels.contains(&5);
    if !fresh || !m.body || m.gone || junk || kind == "hostile" || kind == "self" {
        return None;
    }
    rules
        .iter()
        .filter(|r| r.notify)
        .filter(|r| {
            r.sender.is_none_or(|s| match s.strip_prefix('@') {
                Some(d) => m.sender.ends_with(&format!("@{d}")),
                None => m.sender == s,
            }) && r.kind.is_none_or(|k| k == kind)
                && r.form.is_none_or(|f| m.forms.contains(&f))
                && r.label.is_none_or(|l| {
                    m.labels
                        .iter()
                        .any(|&i| ["INBOX", "Work", "Sent", "Spam", "Trash"][i as usize - 1] == l)
                })
        })
        .map(|r| r.id)
        .min()
}

#[test]
fn no_notice_without_a_rule_that_matches() {
    // Invariant: after a refresh, the notices are exactly the new, safe mails
    // that a notify rule matches, each with the lowest matching rule.
    let mut total = 0;
    for seed in 1..40u64 {
        let (_d, s) = store(&format!("prop{seed}"));
        let mut rng = Rng(seed * 7919);
        let mut rules = Vec::new();
        let mut text = "version = 0\nmode = \"observe\"\n".to_string();
        for id in 1..=1 + rng.next() % 4 {
            let mut c = Cond {
                id: id as u32,
                notify: !rng.next().is_multiple_of(4),
                sender: None,
                kind: None,
                form: None,
                label: None,
            };
            if rng.coin() {
                c.sender =
                    Some(rng.pick(&["ann@friends.example", "@shop.example", "@far.example"]));
            }
            if rng.coin() {
                c.kind = Some(rng.pick(&["person", "service", "stranger", "hostile", "self"]));
            }
            if rng.coin() {
                c.form = Some(rng.pick(&FORMS));
            }
            if rng.next().is_multiple_of(3) {
                c.label = Some(rng.pick(&["INBOX", "Work"]));
            }
            if c.sender.is_none() && c.kind.is_none() && c.form.is_none() && c.label.is_none() {
                c.kind = Some("person");
            }
            let mut when = Vec::new();
            for (k, v) in [
                ("sender", c.sender),
                ("sender_kind", c.kind),
                ("form", c.form),
                ("label", c.label),
            ] {
                if let Some(v) = v {
                    when.push(format!("{k} = \"{v}\""));
                }
            }
            text += &format!(
                "[[rule]]\nid = {id}\nname = \"Rule {id}\"\neffect = \"{}\"\nwhen = {{ {} }}\nby = \"person\"\nadded = 2026-11-10\n",
                if c.notify { "notify" } else { rng.pick(&["hide", "bundle"]) },
                when.join(", ")
            );
            rules.push(c);
        }
        activate(&s, &text);
        let mut want = Vec::new();
        for n in 0..30 {
            let m = Mail {
                sender: rng.pick(&SENDERS),
                fetched_ago: rng.pick(&[0, 5, 30, 59, 60, 61, 600, 1440, 1441]),
                date_before_fetch: rng.pick(&[0, 1, 30, 60, 61, 100_000]),
                understood_ago: rng.pick(&[None, Some(0), Some(60), Some(61), Some(600)]),
                body: !rng.next().is_multiple_of(5),
                gone: rng.next().is_multiple_of(9),
                hostile: rng.next().is_multiple_of(7),
                labels: [1, 2, 3, 4, 5]
                    .into_iter()
                    .filter(|_| rng.next().is_multiple_of(4))
                    .collect(),
                forms: (0..rng.next() % 3).map(|_| rng.pick(&FORMS)).collect(),
                subject: format!("Mail {n}"),
            };
            let id = put(&s, &m, n);
            if let Some(r) = expected(&m, &rules) {
                want.push((id, r));
            }
        }
        let new = notice::refresh(&s, NOW).unwrap();
        assert_eq!(notices(&s), want, "seed {seed}\n{text}");
        assert_eq!(new.len(), want.len());
        // A second pass adds nothing.
        assert!(notice::refresh(&s, NOW + 1).unwrap().is_empty());
        assert_eq!(notices(&s), want);
        total += want.len();
    }
    assert!(total > 20, "the generator gives notices: {total}");
}

fn mail() -> Mail {
    Mail {
        sender: "ann@friends.example",
        fetched_ago: 1,
        date_before_fetch: 1,
        understood_ago: None,
        body: true,
        gone: false,
        hostile: false,
        labels: vec![1],
        forms: vec![],
        subject: "Lunch?".into(),
    }
}

const ANN: &str = "version = 0\nmode = \"observe\"\n[[rule]]\nid = 4\nname = \"From Ann\"\neffect = \"notify\"\nwhen = { sender = \"ann@friends.example\" }\nby = \"person\"\nadded = 2026-11-10\n";

#[test]
fn a_mail_waits_for_its_body_then_gets_one_notice() {
    let (_d, s) = store("body");
    activate(&s, ANN);
    let id = put(
        &s,
        &Mail {
            body: false,
            ..mail()
        },
        0,
    );
    assert!(notice::refresh(&s, NOW).unwrap().is_empty());
    s.write(|tx| {
        tx.execute(
            "INSERT INTO body(message_id, subject, sender, text) VALUES (?1, '', '', '')",
            [id],
        )?;
        Ok(())
    })
    .unwrap();
    let new = notice::refresh(&s, NOW).unwrap();
    assert_eq!(new.len(), 1);
    assert_eq!(
        (new[0].rule, new[0].rule_name.as_str()),
        (Some(4), "From Ann")
    );
    assert_eq!(
        (new[0].title.as_str(), new[0].text.as_str()),
        ("ann@friends.example", "Lunch?")
    );
    // After its hour, a mail is not new.
    assert!(notice::refresh(&s, NOW + WINDOW_MS).unwrap().is_empty());
}

#[test]
fn no_notice_without_an_active_policy() {
    let (_d, s) = store("none");
    put(&s, &mail(), 0);
    assert!(notice::refresh(&s, NOW).unwrap().is_empty());
}

#[test]
fn done_hides_a_notice_from_the_list() {
    let (_d, s) = store("done");
    activate(&s, ANN);
    put(&s, &mail(), 0);
    put(&s, &mail(), 1);
    let new = notice::refresh(&s, NOW).unwrap();
    let list = s.read(notice::list).unwrap();
    assert_eq!(
        list.iter().map(|n| n.id).collect::<Vec<_>>(),
        [new[1].id, new[0].id]
    );
    assert_eq!(
        notice::done(&s, new[0].id, NOW).unwrap(),
        Some(vec![(Kind::Notice, new[0].id)])
    );
    let again = notice::done(&s, new[0].id, NOW + 1).unwrap();
    assert_eq!(again, Some(vec![]), "done again is fine");
    assert_eq!(notice::done(&s, 999, NOW).unwrap(), None);
    let list = s.read(notice::list).unwrap();
    assert_eq!(list.iter().map(|n| n.id).collect::<Vec<_>>(), [new[1].id]);
}

#[test]
fn notice_words_are_one_short_line() {
    assert_eq!(notice::line(" a\r\nb\u{0}\tc  "), "a b c");
    let long = notice::line(&"y ".repeat(10_000));
    assert_eq!(long.chars().count(), notice::WORDS_MAX);
    assert!(long.ends_with("..."));
    // Any text: one line, no control character, at most WORDS_MAX characters.
    let mut rng = Rng(99);
    for _ in 0..500 {
        let s: String = (0..rng.next() % 400)
            .map(|_| char::from_u32((rng.next() % 0x3000) as u32).unwrap_or('?'))
            .collect();
        let l = notice::line(&s);
        assert!(l.chars().count() <= notice::WORDS_MAX);
        assert!(!l.chars().any(|c| c.is_control()), "{l:?}");
    }
}

#[test]
fn a_notify_rule_needs_no_verbs_and_decides_no_action() {
    let p = parse(ANN).unwrap();
    assert_eq!(p.rules[0].effect, Effect::Notify);
    let bad = ANN.replace(
        "effect = \"notify\"",
        "effect = \"notify\"\nverbs = [\"archive\"]",
    );
    assert!(parse(&bad).is_err());
}

#[test]
fn a_spam_label_after_the_body_stops_the_notice() {
    let (_d, s) = store("spam");
    activate(&s, ANN);
    let id = put(&s, &mail(), 0);
    s.write(|tx| {
        tx.execute(
            "INSERT INTO message_label(message_id, label_id) VALUES (?1, 4)",
            [id],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(notice::refresh(&s, NOW).unwrap().is_empty());
}

/// An IMAP `\\Draft` flag (the label `UNSENT`) or a move to a Sent folder
/// copy (`SENT_COPY`) after the body stops the notice (IMAP spec section 4).
#[test]
fn a_draft_or_copy_label_after_the_body_stops_the_notice() {
    for label in [6, 7] {
        let (_d, s) = store(&format!("copy-{label}"));
        activate(&s, ANN);
        let id = put(&s, &mail(), 0);
        s.write(|tx| {
            tx.execute(
                "INSERT INTO message_label(message_id, label_id) VALUES (?1, ?2)",
                [id, label],
            )?;
            Ok(())
        })
        .unwrap();
        assert!(notice::refresh(&s, NOW).unwrap().is_empty(), "{label}");
    }
}

#[test]
fn a_notice_keeps_the_rule_of_its_time() {
    let (_d, s) = store("keep");
    activate(&s, ANN);
    put(&s, &mail(), 0);
    let new = notice::refresh(&s, NOW).unwrap();
    activate(&s, "version = 0\nmode = \"observe\"\n");
    let list = s.read(notice::list).unwrap();
    assert_eq!(list, new);
    let version: i64 = s
        .read(|c| Ok(c.query_row("SELECT policy_version FROM notice", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(version, 1);
}

#[test]
fn a_form_rule_waits_for_a_late_understanding() {
    let (_d, s) = store("late");
    activate(
        &s,
        &ANN.replace("sender = \"ann@friends.example\"", "form = \"feed\""),
    );
    put(
        &s,
        &Mail {
            fetched_ago: 180,
            understood_ago: Some(10),
            forms: vec!["feed"],
            ..mail()
        },
        0,
    );
    put(
        &s,
        &Mail {
            fetched_ago: 180,
            understood_ago: Some(70),
            forms: vec!["feed"],
            ..mail()
        },
        1,
    );
    put(
        &s,
        &Mail {
            fetched_ago: 180,
            date_before_fetch: 61,
            understood_ago: Some(10),
            forms: vec!["feed"],
            ..mail()
        },
        2,
    );
    put(
        &s,
        &Mail {
            fetched_ago: 1441,
            understood_ago: Some(10),
            forms: vec!["feed"],
            ..mail()
        },
        3,
    );
    notice::refresh(&s, NOW).unwrap();
    assert_eq!(notices(&s), [(1, 4)]);
}

#[test]
fn a_mail_waits_for_its_link_check_then_gets_one_notice() {
    let (_d, s) = store("link-check");
    activate(&s, ANN);
    let id = put(&s, &mail(), 0);
    // A saved mail from before the mark `link` (migration 20).
    s.write(|tx| {
        tx.execute("INSERT INTO link_check(message_id) VALUES (?1)", [id])?;
        Ok(())
    })
    .unwrap();
    assert!(notice::refresh(&s, NOW).unwrap().is_empty());
    s.write(|tx| {
        tx.execute("DELETE FROM link_check WHERE message_id = ?1", [id])?;
        Ok(())
    })
    .unwrap();
    assert_eq!(notice::refresh(&s, NOW).unwrap().len(), 1);
}

/// Decision D33 (issue 257): a notice whose mail becomes hostile mail after
/// the notice (a model mark, the label SPAM, a hostile sender) is not in
/// the list, the Mac page or the open count.
#[test]
fn a_later_hostile_sign_hides_the_notice() {
    let cases = [
        "UPDATE message SET hostile = '[\"phishing\"]' WHERE id = ?1",
        "INSERT INTO message_label(message_id, label_id) VALUES (?1, 4)",
        "UPDATE sender SET kind = 'hostile' WHERE address =
           (SELECT from_addr FROM header WHERE message_id = ?1)",
    ];
    for (i, sql) in cases.iter().enumerate() {
        let (_d, s) = store(&format!("later-{i}"));
        activate(&s, ANN);
        let id = put(&s, &mail(), 0);
        let new = notice::refresh(&s, NOW).unwrap();
        assert_eq!(new.len(), 1, "case {i}");
        assert!(s.read(|c| notice::is_open(c, new[0].id)).unwrap());
        s.write(|tx| Ok(tx.execute(sql, [id])?)).unwrap();
        // The system notice checks again at the show (it waits in a queue).
        assert!(
            !s.read(|c| notice::is_open(c, new[0].id)).unwrap(),
            "case {i}"
        );
        assert!(s.read(notice::list).unwrap().is_empty(), "case {i}");
        assert!(
            s.read(|c| notice::after(c, 0, 10)).unwrap().is_empty(),
            "case {i}"
        );
        assert_eq!(s.read(notice::counts).unwrap(), (0, new[0].id), "case {i}");
    }
}

/// With a model set, a new mail waits for understanding, so a `phishing`
/// mark of the model stops the notice (issue #321). A mail that the model
/// did not read within `MODEL_WAIT_MS` of its fetch gets its notice.
#[test]
fn a_notice_waits_for_the_model_check() {
    let (_d, s) = store("model-wait");
    activate(&s, ANN);
    s.write(|tx| {
        tx.execute(
            "INSERT INTO model_setting(id, provider, base_url, model, version, max_tokens, timeout_s)
             VALUES (1, 'local', 'http://127.0.0.1:1', 'fake', 1, 1000, 30)",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let phish = put(&s, &mail(), 0);
    let safe = put(&s, &mail(), 1);
    let slow = put(
        &s,
        &Mail {
            fetched_ago: 6,
            ..mail()
        },
        2,
    );
    assert_eq!(notices_now(&s), [slow]);
    // The model marks one mail, and reads the other as safe.
    s.write(|tx| {
        tx.execute(
            "UPDATE message SET hostile = '[\"phishing\"]', understood_at = ?2 WHERE id = ?1",
            params![phish, NOW],
        )?;
        tx.execute(
            "UPDATE message SET understood_at = ?2 WHERE id = ?1",
            params![safe, NOW],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(notices_now(&s), [safe]);
}

fn notices_now(s: &Store) -> Vec<i64> {
    notice::refresh(s, NOW)
        .unwrap()
        .iter()
        .filter_map(|n| n.message_id)
        .collect()
}

/// Issue #1045: the model health signal (`iris_store::model_can_read!`). A
/// mail waits for the model only while the model can read it. A notice of
/// a mail that the model did not read shows no words of the mail, and gets
/// the words after the model reads the mail.
#[test]
fn a_notice_of_mail_the_model_did_not_read_shows_no_mail_words() {
    let (_d, s) = store("model-health");
    activate(&s, ANN);
    s.write(|tx| {
        tx.execute(
            "INSERT INTO model_setting(id, provider, base_url, model, version, max_tokens, timeout_s)
             VALUES (1, 'local', 'http://127.0.0.1:1', 'fake', 1, 1000, 30)",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    // The words that a read of the notices shows.
    let words = |id: i64| -> (String, String) {
        let n = s
            .read(notice::list)
            .unwrap()
            .into_iter()
            .find(|n| n.message_id == Some(id))
            .unwrap();
        (n.title, n.text)
    };
    let unchecked = (
        notice::UNCHECKED_TITLE.to_string(),
        notice::UNCHECKED_TEXT.to_string(),
    );
    // The model can read: the new mail waits. A budget refusal (a mark
    // `waits_model`) or a failed try (`retry_at`) of one mail ends its wait.
    let waits = put(&s, &mail(), 0);
    let refused = put(
        &s,
        &Mail {
            subject: "Pay now".into(),
            ..mail()
        },
        1,
    );
    let failed = put(&s, &mail(), 2);
    s.write(|tx| {
        tx.execute(
            "UPDATE message SET waits_model = 1 WHERE id = ?1",
            [refused],
        )?;
        tx.execute(
            "UPDATE message SET retry_at = ?2 WHERE id = ?1",
            params![failed, NOW + MIN],
        )?;
        Ok(())
    })
    .unwrap();
    let new = notice::refresh(&s, NOW).unwrap();
    assert_eq!(
        new.iter()
            .map(|n| n.message_id.unwrap())
            .collect::<Vec<_>>(),
        [refused, failed]
    );
    // The system notice shows no words of the mail either.
    assert!(new.iter().all(|n| (n.title.as_str(), n.text.as_str())
        == (notice::UNCHECKED_TITLE, notice::UNCHECKED_TEXT)));
    assert_eq!(words(refused), unchecked);
    assert_eq!(words(failed), unchecked);
    // A model error wait that ended ("Try now", or its time passed) and a
    // failed try whose retry time passed: the model can read, the mail waits.
    s.write(|tx| {
        tx.execute(
            "UPDATE model_setting SET retry_failures = 1, retry_at = ?1",
            [NOW],
        )?;
        tx.execute(
            "UPDATE message SET tries = 1, retry_at = ?1, waits_model = 2 WHERE id = ?2",
            params![NOW - MIN, waits],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(notices_now(&s).is_empty());
    // A running model error wait ends the wait of each mail.
    s.write(|tx| {
        tx.execute("UPDATE model_setting SET retry_at = ?1", [NOW + MIN])?;
        Ok(())
    })
    .unwrap();
    assert_eq!(notices_now(&s), [waits]);
    assert_eq!(words(waits), unchecked);
    // The model reads one mail as safe: its notice gets the words of the mail.
    s.write(|tx| {
        tx.execute(
            "UPDATE message SET understood_at = ?2 WHERE id = ?1",
            params![refused, NOW],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(notices_now(&s).is_empty());
    assert_eq!(words(refused).1, "Pay now");
    assert_eq!(words(failed), unchecked);
    // With no notify rule left, the pass still writes the words of a
    // notice whose understanding finished.
    activate(&s, &ANN.replace("notify", "hide"));
    s.write(|tx| {
        tx.execute(
            "UPDATE message SET understood_at = ?2 WHERE id = ?1",
            params![failed, NOW],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(notices_now(&s).is_empty());
    assert_eq!(words(failed).1, "Lunch?");
}

/// Issue #1045: the words of a notice depend on the check at each read. A
/// notice from a time with no model shows no words of the mail after a
/// model is set, until the understanding of the mail finishes.
#[test]
fn a_model_set_after_the_notice_hides_the_words_of_unchecked_mail() {
    let (_d, s) = store("model-later");
    activate(&s, ANN);
    let m = put(&s, &mail(), 0);
    assert_eq!(notices_now(&s), [m]);
    let shown = || {
        let n = s.read(notice::list).unwrap().remove(0);
        (n.title, n.text)
    };
    assert_eq!(shown().1, "Lunch?");
    s.write(|tx| {
        tx.execute(
            "INSERT INTO model_setting(id, provider, base_url, model, version, max_tokens, timeout_s)
             VALUES (1, 'local', 'http://127.0.0.1:1', 'fake', 1, 1000, 30)",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(shown().1, notice::UNCHECKED_TEXT);
    assert_eq!(
        s.read(|c| notice::after(c, 0, 10)).unwrap()[0].text,
        notice::UNCHECKED_TEXT
    );
    // The system notice reads the notice again at the show.
    let id = s.read(notice::list).unwrap()[0].id;
    let again = s.read(|c| notice::get_open(c, id)).unwrap().unwrap();
    assert_eq!(
        (again.text.as_str(), again.checked),
        (notice::UNCHECKED_TEXT, false)
    );
    s.write(|tx| {
        tx.execute(
            "UPDATE message SET understood_at = ?2 WHERE id = ?1",
            params![m, NOW],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(shown().1, "Lunch?");
}

/// Issue #1045: the content cleanup of gone mail marks done an open notice
/// of mail that is not checked, before it deletes the evidence, and leaves
/// a checked notice with its words.
#[test]
fn the_cleanup_of_gone_mail_settles_unchecked_notices() {
    let (_d, s) = store("model-clean");
    activate(&s, ANN);
    let checked = put(&s, &mail(), 0);
    let unchecked = put(
        &s,
        &Mail {
            subject: "Pay now".into(),
            ..mail()
        },
        1,
    );
    assert_eq!(notices_now(&s), [checked, unchecked]);
    s.write(|tx| {
        tx.execute(
            "INSERT INTO model_setting(id, provider, base_url, model, version, max_tokens, timeout_s)
             VALUES (1, 'local', 'http://127.0.0.1:1', 'fake', 1, 1000, 30)",
            [],
        )?;
        tx.execute("UPDATE message SET understood_at = ?2 WHERE id = ?1", params![checked, NOW])?;
        tx.execute("UPDATE message SET gone_at = 1", [])?;
        Ok(())
    })
    .unwrap();
    s.clean_gone(NOW + iris_store::GONE_KEEP_MS)
        .unwrap()
        .unwrap();
    let left: Vec<(Option<i64>, String)> = s
        .read(notice::list)
        .unwrap()
        .into_iter()
        .map(|n| (n.message_id, n.text))
        .collect();
    assert_eq!(left, [(Some(checked), "Lunch?".to_string())]);
}

fn set_model(s: &Store) {
    s.write(|tx| {
        tx.execute(
            "INSERT INTO model_setting(id, provider, base_url, model, version, max_tokens, timeout_s)
             VALUES (1, 'local', 'http://127.0.0.1:1', 'fake', 1, 1000, 30)",
            [],
        )?;
        Ok(())
    })
    .unwrap();
}

/// Issue #1163: with a model set, a notice shows the words of a mail only
/// after the model read the mail (`iris_store::model_read!`). Understanding
/// that a fixed rule completed (`fixed_rules` names a rule) or that a
/// declined sender ended (`model_declined`) had no model `phishing` check.
#[test]
fn a_notice_shows_mail_words_only_after_the_model_read_the_mail() {
    let (_d, s) = store("model-read");
    activate(&s, ANN);
    set_model(&s);
    let read = |fixed: Option<&str>, declined: bool, n: usize| {
        let id = put(
            &s,
            &Mail {
                understood_ago: Some(0),
                ..mail()
            },
            n,
        );
        s.write(|tx| {
            tx.execute(
                "UPDATE message SET fixed_rules = ?2 WHERE id = ?1",
                params![id, fixed],
            )?;
            if declined {
                tx.execute("INSERT INTO model_declined(message_id) VALUES (?1)", [id])?;
            }
            Ok(())
        })
        .unwrap();
        id
    };
    let model_item = read(None, false, 0);
    let model_no_item = read(Some("[]"), false, 1);
    let code = read(Some("[\"code\"]"), false, 2);
    let unknown = read(Some("unknown"), false, 3);
    let declined = read(Some("[]"), true, 4);
    let new = notice::refresh(&s, NOW).unwrap();
    let checked: Vec<(i64, bool)> = new
        .iter()
        .map(|n| (n.message_id.unwrap(), n.checked))
        .collect();
    assert_eq!(
        checked,
        [
            (model_item, true),
            (model_no_item, true),
            (code, false),
            (unknown, false),
            (declined, false)
        ]
    );
    for n in s.read(notice::list).unwrap() {
        let id = n.message_id.unwrap();
        let shown = (n.title.as_str(), n.text.as_str(), n.checked);
        if id == model_item || id == model_no_item {
            assert_eq!(shown.1, "Lunch?");
        } else {
            assert_eq!(
                shown,
                (notice::UNCHECKED_TITLE, notice::UNCHECKED_TEXT, false)
            );
        }
    }
}

/// Issue #1168: a notice of mail that the model did not read, made with no
/// model, stays hidden after the cleanup deletes the message row and a
/// model is set later.
#[test]
fn a_deleted_unread_message_does_not_make_its_notice_checked() {
    let (_d, s) = store("deleted-unread");
    activate(&s, ANN);
    let m = put(&s, &mail(), 0);
    assert_eq!(notices_now(&s), [m]);
    s.write(|tx| {
        tx.execute("UPDATE message SET gone_at = 1", [])?;
        Ok(())
    })
    .unwrap();
    s.clean_gone(NOW + iris_store::GONE_KEEP_MS)
        .unwrap()
        .unwrap();
    assert!(
        s.read(|c| Ok(c.query_row("SELECT count(*) FROM message", [], |r| r.get::<_, i64>(0))?))
            .unwrap()
            == 0
    );
    set_model(&s);
    let left: Vec<(String, bool)> = s
        .read(notice::list)
        .unwrap()
        .into_iter()
        .map(|n| (n.text, n.checked))
        .collect();
    assert!(left.iter().all(|(t, _)| t != "Lunch?"), "{left:?}");
}

/// Issue #1168, data from before the fix: an open notice whose message row
/// the old cleanup deleted with no model set. Migration 73 marks it done, so
/// a model set later shows no words of the mail.
#[test]
fn migration_73_settles_an_old_notice_with_no_message_row() {
    let (d, s) = store("orphan");
    activate(&s, ANN);
    let m = put(&s, &mail(), 0);
    assert_eq!(notices_now(&s), [m]);
    s.write(|tx| {
        tx.execute("DELETE FROM message WHERE id = ?1", [m])?;
        tx.execute_batch("DROP TABLE IF EXISTS job_api_session; DROP TABLE IF EXISTS job_limit; DROP TABLE IF EXISTS job_setting; DROP TRIGGER IF EXISTS later_entry_undone; DROP TRIGGER IF EXISTS later_matter; DROP TRIGGER IF EXISTS later_rule_proposal; DROP TRIGGER IF EXISTS later_watch_gone; DROP TRIGGER IF EXISTS later_action; DROP TRIGGER IF EXISTS later_item; DROP TRIGGER IF EXISTS later_sender; DROP TRIGGER IF EXISTS later_watch; DROP TABLE IF EXISTS later; ALTER TABLE job_event DROP COLUMN options; DROP TRIGGER IF EXISTS matter_reopen; DROP TRIGGER IF EXISTS matter_decision_back; DROP VIEW IF EXISTS matter_can_reopen; DROP TRIGGER IF EXISTS matter_answer_add; DROP TABLE IF EXISTS matter_answer; DROP TRIGGER IF EXISTS person_decision_back; DROP TRIGGER IF EXISTS changeset_withdrawal_add; DROP TABLE IF EXISTS changeset_withdrawal; DROP TRIGGER IF EXISTS matter_decision_add; DROP TABLE IF EXISTS matter_decision; DROP TABLE IF EXISTS sender_decision; DROP INDEX IF EXISTS watch_waits; ALTER TABLE watch DROP COLUMN removed_at; ALTER TABLE watch DROP COLUMN search; CREATE INDEX watch_waits ON watch(id) WHERE message_id IS NULL; ALTER TABLE message DROP COLUMN web_link; PRAGMA user_version = 72")?;
        Ok(())
    })
    .unwrap();
    drop(s);
    let s = Store::open(&d.0).unwrap();
    set_model(&s);
    assert!(s.read(notice::list).unwrap().is_empty());
}

/// Issue #1179: the notice of a sign-in code that the fixed rule completed
/// names the domain of the sender when the provider proved it. It shows no
/// words of the mail, and each other unread mail keeps the neutral words.
#[test]
fn a_code_notice_names_only_a_proved_sender_domain() {
    let (_d, s) = store("code-domain");
    activate(
        &s,
        &ANN.replace("sender = \"ann@friends.example\"", "label = \"INBOX\""),
    );
    s.write(|tx| {
        tx.execute_batch(
            "INSERT INTO model_setting(id, provider, base_url, model, version, max_tokens, timeout_s)
             VALUES (1, 'local', 'http://127.0.0.1:1', 'fake', 1, 1000, 30);
             INSERT INTO sender(address, kind) VALUES
               ('no-reply@id.shop.example', 'service'), ('\"a@shop.example\"@evil.example', 'service'),
               ('pay now@bad domain.example', 'service');",
        )?;
        Ok(())
    })
    .unwrap();
    let pass = |d: &str| {
        format!(
            r#"{{"spf":"pass","dkim":[["other.example","pass"],["{d}","pass"]],"dmarc":"pass"}}"#
        )
    };
    let fail = r#"{"spf":"pass","dkim":[["shop.example","fail"]],"dmarc":"pass"}"#.to_string();
    // (From address, fixed rules, authentication results, the named domain)
    type Case<'a> = (&'a str, Option<&'a str>, Option<String>, Option<&'a str>);
    let code = Some(r#"["code"]"#);
    let cases: Vec<Case> = vec![
        (
            "news@shop.example",
            code,
            Some(pass("shop.example")),
            Some("shop.example"),
        ),
        // A parent domain signs.
        (
            "no-reply@id.shop.example",
            code,
            Some(pass("shop.example")),
            Some("id.shop.example"),
        ),
        // The domain is the text after the last `@`.
        (
            "\"a@shop.example\"@evil.example",
            code,
            Some(pass("evil.example")),
            Some("evil.example"),
        ),
        (
            "\"a@shop.example\"@evil.example",
            code,
            Some(pass("shop.example")),
            None,
        ),
        // A suffix that is not a parent domain, and a subdomain of the domain.
        ("news@shop.example", code, Some(pass("op.example")), None),
        (
            "news@shop.example",
            code,
            Some(pass("id.shop.example")),
            None,
        ),
        ("news@shop.example", code, Some(pass("")), None),
        // No pass, and a provider with no trusted results.
        ("news@shop.example", code, Some(fail), None),
        ("news@shop.example", code, None, None),
        // Not a domain.
        (
            "pay now@bad domain.example",
            code,
            Some(pass("bad domain.example")),
            None,
        ),
        // Not a sign-in code of the fixed rule.
        (
            "news@shop.example",
            Some("unknown"),
            Some(pass("shop.example")),
            None,
        ),
        // Not a `service`.
        (
            "ann@friends.example",
            code,
            Some(pass("friends.example")),
            None,
        ),
    ];
    let mut want = Vec::new();
    for (n, (from, rules, auth, domain)) in cases.iter().enumerate() {
        let id = put(
            &s,
            &Mail {
                subject: "Your code is 123456".into(),
                understood_ago: Some(0),
                ..mail()
            },
            n,
        );
        s.write(|tx| {
            tx.execute(
                "UPDATE message SET fixed_rules = ?2 WHERE id = ?1",
                params![id, rules],
            )?;
            tx.execute(
                "UPDATE header SET from_addr = ?2, auth = ?3 WHERE message_id = ?1",
                params![id, from, auth],
            )?;
            Ok(())
        })
        .unwrap();
        want.push((
            id,
            match domain {
                Some(d) => (
                    "Sign-in code".to_string(),
                    format!("From {d}. Open Iris to see the code."),
                ),
                None => (
                    notice::UNCHECKED_TITLE.to_string(),
                    notice::UNCHECKED_TEXT.to_string(),
                ),
            },
        ));
    }
    let shown = |list: Vec<notice::Notice>| {
        let mut l: Vec<_> = list
            .into_iter()
            .inspect(|n| assert!(!n.checked, "{n:?}"))
            .map(|n| (n.message_id.unwrap(), (n.title, n.text)))
            .collect();
        l.sort();
        l
    };
    assert_eq!(shown(notice::refresh(&s, NOW).unwrap()), want);
    assert_eq!(shown(s.read(notice::list).unwrap()), want);
}

/// The property of issue #1179 for each `From` address and each set of DKIM
/// results: a notice names a domain only if it is the text after the last
/// `@`, has only domain characters, and has a signature that passes for it or
/// for a parent domain. Each other mail gets the neutral words.
#[test]
fn property_a_code_notice_names_the_from_domain_only_with_a_matching_pass() {
    let (_d, s) = store("code-domain-property");
    activate(&s, ANN);
    let id = put(&s, &mail(), 0);
    assert_eq!(notices_now(&s), [id]);
    s.write(|tx| {
        tx.execute(
            "INSERT INTO model_setting(id, provider, base_url, model, version, max_tokens, timeout_s)
             VALUES (1, 'local', 'http://127.0.0.1:1', 'fake', 1, 1000, 30)",
            [],
        )?;
        tx.execute(
            "UPDATE message SET understood_at = ?2, fixed_rules = '[\"code\"]' WHERE id = ?1",
            params![id, NOW],
        )?;
        Ok(())
    })
    .unwrap();
    let mut rng = Rng(0x1179);
    // Short parts, so that suffixes, parents and equal names occur often.
    let parts = [
        "a", "b", "ab", ".", ".", "@", "@", "-", "1", " ", "\"", "%", "_", "*", "[", "'", "é", "\n",
    ];
    let mut text = |max: u64| -> String {
        let n = rng.next() % (max + 1);
        (0..n).map(|_| rng.pick(&parts)).collect()
    };
    let (mut named, mut neutral) = (0, 0);
    for i in 0..3_000 {
        // The store keeps `from_addr` in ASCII lowercase.
        let from = match i % 4 {
            0 => text(8),
            1 => format!("a@{}", text(5)),
            _ => format!("{}@b.{}", text(3), ["a", "ab.a", "a.b.a"][i % 3]),
        };
        let domain = from.rsplit_once('@').map(|(_, d)| d.to_string());
        let dkim: Vec<(String, &str)> = (0..i % 3)
            .map(|k| {
                let d = domain.clone().unwrap_or_default();
                let signer = match (i / 5 + k) % 5 {
                    0 => d,
                    1 => d.split_once('.').map_or(String::new(), |(_, p)| p.into()),
                    2 => d.chars().skip(1).collect(),
                    3 => format!("a.{d}"),
                    _ => text(4),
                };
                (signer, ["pass", "pass", "fail"][(i / 7 + k) % 3])
            })
            .collect();
        let want = domain.filter(|d| {
            !d.is_empty()
                && d.chars()
                    .all(|c| matches!(c, 'a'..='z' | '0'..='9' | '.' | '-'))
                && dkim.iter().any(|(signer, result)| {
                    *result == "pass"
                        && !signer.is_empty()
                        && (signer == d || d.ends_with(&format!(".{signer}")))
                })
        });
        s.write(|tx| {
            // Each address is a `service`, so only the domain decides.
            tx.execute(
                "INSERT OR IGNORE INTO sender(address, kind) VALUES (?1, 'service')",
                [&from],
            )?;
            tx.execute(
                "UPDATE header SET from_addr = ?2, auth = json_object('dkim', json('[]')) WHERE message_id = ?1",
                params![id, from],
            )?;
            for (signer, result) in &dkim {
                tx.execute(
                    "UPDATE header SET auth = json_insert(auth, '$.dkim[#]', json_array(?2, ?3))
                     WHERE message_id = ?1",
                    params![id, signer, result],
                )?;
            }
            Ok(())
        })
        .unwrap();
        let n = s.read(notice::list).unwrap().remove(0);
        assert!(!n.checked);
        let got = (n.title, n.text);
        match want {
            Some(d) => {
                named += 1;
                assert_eq!(
                    got,
                    (notice::CODE_TITLE.to_string(), notice::code_text(&d)),
                    "{from:?} {dkim:?}"
                );
            }
            None => {
                neutral += 1;
                assert_eq!(got.0, notice::UNCHECKED_TITLE, "{from:?} {dkim:?}");
                assert_eq!(got.1, notice::UNCHECKED_TEXT);
            }
        }
    }
    assert!(named > 300 && neutral > 300, "{named} {neutral}");
}

/// A mail is one notice for the person, whatever brought it. "Done" on one thing of the mail
/// ends all of them in one step, and Undo on one brings back what ended in that step. The
/// person can use another one for the way back.
#[test]
fn done_with_one_thing_of_a_mail_ends_all_of_them() {
    let (_d, s) = store("mail");
    activate(&s, ANN);
    let start = NOW - 30 * MIN;
    let (a, b) = (
        s.add_watch("from:ann", start).unwrap(),
        s.add_watch("from:friends", start).unwrap(),
    );
    let waits = s.add_watch("from:nobody", start).unwrap();
    let away = s.add_watch("from:somebody", start).unwrap();
    s.remove_watch(away, Some(start)).unwrap();
    let seen = Some(put(&s, &mail(), 0));
    assert_eq!(s.check_watches(NOW).unwrap().len(), 2);
    let n = notice::refresh(&s, NOW).unwrap()[0].id;
    // Another mail has a notice of its own.
    put(&s, &mail(), 1);
    let other = notice::refresh(&s, NOW).unwrap()[0].id;

    let open = || {
        let mut ids: Vec<_> = s
            .watches()
            .unwrap()
            .into_iter()
            .rev()
            .map(|w| (Kind::Watch, w.id))
            .collect();
        let notices = s.read(notice::list).unwrap();
        ids.extend(notices.into_iter().rev().map(|n| (Kind::Notice, n.id)));
        ids
    };
    let mine = [(Kind::Watch, a), (Kind::Watch, b), (Kind::Notice, n)];
    let all = [
        mine[0],
        mine[1],
        (Kind::Watch, waits),
        mine[2],
        (Kind::Notice, other),
    ];
    let rest = [(Kind::Watch, waits), (Kind::Notice, other)];
    let mut at = NOW;
    for by in mine {
        for back in mine {
            assert_eq!(open(), all, "{by:?} {back:?}");
            at += 1;
            let ended = match by {
                (Kind::Watch, id) => s.end_watch(id, Some(at), seen).unwrap(),
                (_, id) => notice::done(&s, id, at).unwrap().unwrap(),
            };
            assert_eq!(ended, mine, "{by:?}");
            assert_eq!(open(), rest, "{by:?}");
            // The mail comes no more, and a second press ends nothing.
            assert_eq!(s.check_watches(at).unwrap(), []);
            assert_eq!(notice::refresh(&s, at).unwrap(), []);
            assert_eq!(s.end_watch(a, Some(at + 1), seen).unwrap(), []);
            assert_eq!(notice::done(&s, n, at + 1).unwrap(), Some(vec![]));
            assert!(match back {
                (Kind::Watch, id) => s.restore_watch(id).unwrap(),
                (_, id) => notice::reopen(&s, id).unwrap(),
            });
        }
    }
    // An agent removes its watch only.
    assert_eq!(s.end_watch(a, None, None).unwrap(), [mine[0]]);
    assert_eq!(open(), all[1..]);
}

/// The mail can be hostile for a time between its arrival and "Done" in a window with an old
/// list. The answer is about the mail that the person saw, so nothing of it comes back when the
/// mail is safe again. Without this mail, the person stops the one watch that waits. A watch
/// that has another mail now keeps it.
#[test]
fn done_is_about_the_mail_that_the_person_saw() {
    let (_d, s) = store("saw");
    activate(&s, ANN);
    let start = NOW - 30 * MIN;
    let a = s.add_watch("from:ann", start).unwrap();
    let b = s.add_watch("from:friends", start).unwrap();
    let mail_1 = put(&s, &mail(), 0);
    s.check_watches(NOW).unwrap();
    let n = notice::refresh(&s, NOW).unwrap()[0].id;
    let hostile = |mark: Option<&str>| {
        s.write(|tx| {
            tx.execute(
                "UPDATE message SET hostile = ?1 WHERE id = ?2",
                params![mark, mail_1],
            )?;
            Ok(())
        })
        .unwrap();
    };
    let has = |id: i64| {
        s.watches()
            .unwrap()
            .into_iter()
            .find(|w| w.id == id)
            .map(|w| w.message)
    };
    let open = || s.read(notice::list).unwrap().len();
    let bad = Some("[\"phishing\"]");

    hostile(bad);
    assert_eq!((has(a), has(b), open()), (Some(None), Some(None), 0));
    let all = [(Kind::Watch, a), (Kind::Watch, b), (Kind::Notice, n)];
    assert_eq!(s.end_watch(a, Some(NOW), Some(mail_1)).unwrap(), all);
    hostile(None);
    assert_eq!((has(a), has(b), open()), (None, None, 0));
    // Undo brings all of them back, also while the mail is hostile.
    hostile(bad);
    assert!(s.restore_watch(b).unwrap());
    hostile(None);
    assert_eq!(
        (has(a), has(b), open()),
        (Some(Some(mail_1)), Some(Some(mail_1)), 1)
    );

    // The person stops a watch that waits: the other one waits on.
    hostile(bad);
    assert_eq!(
        s.end_watch(a, Some(NOW + 1), None).unwrap(),
        [(Kind::Watch, a)]
    );
    assert_eq!(has(b), Some(None));
    // The other watch gets the next mail. "Done" with the first one does not end it.
    let mail_2 = put(&s, &mail(), 1);
    s.check_watches(NOW).unwrap();
    assert_eq!(has(b), Some(Some(mail_2)));
    let old = s.end_watch(b, Some(NOW + 2), Some(mail_1));
    assert!(matches!(old, Err(iris_store::Error::Watch(_))), "{old:?}");
    assert_eq!(has(b), Some(Some(mail_2)));
}

/// The person who stops a search while its mail is hostile says nothing about this mail, which no
/// screen shows. So a rule gives its notice when the mail is safe again, and Undo brings the watch
/// back with the mail. After "Done" with the mail that the person saw, no notice comes.
#[test]
fn a_stopped_search_is_not_done_with_its_hidden_mail() {
    let (_d, s) = store("stopped");
    let ann = s.add_watch("from:ann", NOW - 30 * MIN).unwrap();
    let mail_1 = put(&s, &mail(), 0);
    s.check_watches(NOW).unwrap();
    activate(&s, ANN);
    let hostile = |mark: Option<&str>| {
        s.write(|tx| {
            tx.execute(
                "UPDATE message SET hostile = ?1 WHERE id = ?2",
                params![mark, mail_1],
            )?;
            Ok(())
        })
        .unwrap();
    };
    for seen in [Some(mail_1), None] {
        hostile(Some("[\"phishing\"]"));
        s.end_watch(ann, Some(NOW), seen).unwrap();
        hostile(None);
        if seen.is_some() {
            assert_eq!(notice::refresh(&s, NOW).unwrap(), []);
            assert!(s.restore_watch(ann).unwrap());
        }
    }
    assert_eq!(notice::refresh(&s, NOW).unwrap().len(), 1);
    assert!(s.restore_watch(ann).unwrap());
    let back = s.watch(ann).unwrap().unwrap();
    assert_eq!(
        (back.message, back.arrived_at.is_some()),
        (Some(mail_1), true)
    );
    // Now it is as each other watch: "Done" ends the mail with the notice of the rule.
    let ended = s.end_watch(ann, Some(NOW), Some(mail_1)).unwrap();
    assert_eq!(ended.len(), 2);
}

/// "Stop watching" reaches the engine some seconds after the person pressed. A mail that comes in
/// between is a mail that the person did not see. So only this watch ends: the other watch and the
/// notice of the rule stay, and a rule that comes later gives its notice too.
#[test]
fn a_stopped_search_is_not_done_with_a_mail_that_came_meanwhile() {
    let (_d, s) = store("meanwhile");
    let start = NOW - 30 * MIN;
    let a = s.add_watch("from:ann", start).unwrap();
    let b = s.add_watch("from:friends", start).unwrap();
    let mail_1 = put(&s, &mail(), 0);
    assert_eq!(s.check_watches(NOW).unwrap().len(), 2);
    assert_eq!(s.end_watch(a, Some(NOW), None).unwrap(), [(Kind::Watch, a)]);
    assert_eq!(s.watch(b).unwrap().unwrap().message, Some(mail_1));
    activate(&s, ANN);
    assert_eq!(notice::refresh(&s, NOW).unwrap().len(), 1);
    // Undo brings the watch back with its mail. Then the notice is there too.
    assert!(s.restore_watch(a).unwrap());
    assert_eq!(s.watch(a).unwrap().unwrap().message, Some(mail_1));
    assert_eq!(
        s.end_watch(a, Some(NOW + 1), None).unwrap(),
        [(Kind::Watch, a)]
    );
    assert_eq!(s.read(notice::list).unwrap().len(), 1);
}

/// The person stops a search while its mail is hostile, and later they are done with this mail in
/// another watch. Undo of the first step does not bring the mail back: the search waits for the next one.
#[test]
fn undo_of_a_stopped_search_brings_back_no_mail_that_is_done() {
    let (_d, s) = store("elsewhere");
    let a = s.add_watch("from:ann", NOW - 30 * MIN).unwrap();
    let b = s.add_watch("from:friends", NOW - 30 * MIN).unwrap();
    let mail_1 = put(&s, &mail(), 0);
    s.check_watches(NOW).unwrap();
    activate(&s, ANN);
    let hostile = |mark: Option<&str>| {
        s.write(|tx| {
            tx.execute(
                "UPDATE message SET hostile = ?1 WHERE id = ?2",
                params![mark, mail_1],
            )?;
            Ok(())
        })
        .unwrap();
    };
    hostile(Some("[\"phishing\"]"));
    s.end_watch(a, Some(NOW), None).unwrap();
    hostile(None);
    s.end_watch(b, Some(NOW + 1), Some(mail_1)).unwrap();
    assert!(s.restore_watch(a).unwrap());
    assert_eq!(s.watch(a).unwrap().unwrap().message, None);
    assert_eq!(notice::refresh(&s, NOW + 2).unwrap(), []);
    assert_eq!(s.check_watches(NOW + 2).unwrap(), []);
    let mail_2 = put(&s, &mail(), 1);
    assert_eq!(s.check_watches(NOW + 3).unwrap(), [(a, mail_2)]);
    // Undo of "Done" brings the first mail back for its own watch only.
    assert!(s.restore_watch(b).unwrap());
    assert_eq!(s.watch(b).unwrap().unwrap().message, Some(mail_1));
}

/// The notice of a rule can come minutes after the watch, because it waits for the model. The
/// person who is done with the mail does not see it again. The other way round is the same.
#[test]
fn a_mail_that_is_done_gives_no_later_notice() {
    let (_d, s) = store("later");
    activate(&s, ANN);
    let start = NOW - 30 * MIN;
    let first = s.add_watch("from:ann", start).unwrap();
    let mail_1 = put(&s, &mail(), 0);
    s.check_watches(NOW).unwrap();
    s.end_watch(first, Some(NOW), Some(mail_1)).unwrap();
    assert_eq!(notice::refresh(&s, NOW).unwrap(), []);
    // After Undo, the rule gives its notice.
    s.restore_watch(first).unwrap();
    assert_eq!(notice::refresh(&s, NOW).unwrap().len(), 1);

    let second = s.add_watch("from:friends", start).unwrap();
    put(&s, &mail(), 1);
    let n = notice::refresh(&s, NOW).unwrap()[0].id;
    notice::done(&s, n, NOW).unwrap();
    assert_eq!(s.check_watches(NOW).unwrap(), []);
    let waits = s.watches().unwrap().into_iter().find(|w| w.id == second);
    assert_eq!(waits.unwrap().message, None);
}

/// Undo of "Done" on a notice or a watch brings the watches of the mail back. When the mail has the
/// label of sent mail now, they wait, and the notice still shows. So the limit of the watches that
/// wait holds here too: Undo changes nothing when it would pass it.
#[test]
fn undo_keeps_the_limit_of_the_watches() {
    let (_d, s) = store("room");
    activate(&s, ANN);
    let start = NOW - 30 * MIN;
    let a = s.add_watch("from:ann", start).unwrap();
    let b = s.add_watch("from:friends", start).unwrap();
    let mail_1 = put(&s, &mail(), 0);
    s.check_watches(NOW).unwrap();
    let n = notice::refresh(&s, NOW).unwrap()[0].id;
    notice::done(&s, n, NOW).unwrap();
    let others: Vec<i64> = (0..99)
        .map(|i| s.add_watch(&format!("word{i}"), NOW).unwrap())
        .collect();
    s.write(|tx| {
        let sql = "INSERT INTO message_label(message_id, label_id)
                   SELECT ?1, id FROM label WHERE provider_id = 'SENT'";
        Ok(tx.execute(sql, [mail_1])?)
    })
    .unwrap();
    let full = notice::reopen(&s, n);
    assert!(matches!(full, Err(iris_store::Error::Watch(_))), "{full:?}");
    assert!(matches!(
        s.restore_watch(a),
        Err(iris_store::Error::Watch(_))
    ));
    let done = |s: &Store| s.read(|c| Ok(notice::get(c, n)?.unwrap().1)).unwrap();
    assert!(done(&s) && s.watches().unwrap().len() == 99);
    // With room for both, all of it comes back.
    s.remove_watch(others[0], None).unwrap();
    assert!(notice::reopen(&s, n).unwrap());
    assert!(!done(&s));
    assert!(s.watch(a).unwrap().is_some() && s.watch(b).unwrap().is_some());
}
