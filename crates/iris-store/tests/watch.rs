//! Watches (card R5-07): one notice for the first new message that matches.

use std::fs;
use std::path::PathBuf;

use iris_store::{Body, Error, Header, NewMessage, Store, SINCE_MARGIN_MS, WAIT_MAX};

struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> TempDir {
        let dir = std::env::temp_dir().join(format!("iris-watch-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        TempDir(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const NOW: i64 = 1_794_700_800_000; // 2026-11-15

fn msg(id: &str, date: i64, labels: &[&str], subject: &str, body: bool) -> NewMessage {
    NewMessage {
        provider_id: id.into(),
        thread_provider_id: format!("t-{id}"),
        internal_date: Some(date),
        labels: labels.iter().map(|l| l.to_string()).collect(),
        header: Header {
            from_addr: Some(format!("{id}@example.com")),
            from_name: Some("Ana Lee".into()),
            subject: Some(subject.into()),
            ..Header::default()
        },
        body: body.then(|| Body {
            subject: subject.into(),
            sender: format!("Ana Lee {id}@example.com"),
            text: "The text.".into(),
        }),
        ..NewMessage::default()
    }
}

fn setup(dir: &TempDir) -> (Store, i64) {
    let store = Store::open(&dir.0).unwrap();
    let acc = store.add_account("gmail", "owner@example.com").unwrap();
    store
        .put_labels(
            acc,
            &[
                ("INBOX", "INBOX", "system"),
                ("SENT", "SENT", "system"),
                ("DRAFT", "DRAFT", "system"),
                ("UNSENT", "UNSENT", "system"),
                ("SENT_COPY", "SENT_COPY", "system"),
                ("SPAM", "SPAM", "system"),
            ],
        )
        .unwrap();
    (store, acc)
}

fn put(store: &Store, acc: i64, m: NewMessage) -> i64 {
    store.put_messages(acc, &[m]).unwrap()[0]
}

#[test]
fn a_watch_gives_one_notice_for_the_first_new_match() {
    let dir = TempDir::new("one");
    let (store, acc) = setup(&dir);
    let old = put(
        &store,
        acc,
        msg("old", NOW - 60_000, &["INBOX"], "Visa decision", true),
    );
    let w = store.add_watch("  visa  ", NOW).unwrap();
    assert_eq!(
        store.check_watches(NOW).unwrap(),
        [],
        "mail from before the watch"
    );

    put(
        &store,
        acc,
        msg("other", NOW + 1, &["INBOX"], "Lunch", true),
    );
    assert_eq!(store.check_watches(NOW + 2).unwrap(), []);

    let first = put(
        &store,
        acc,
        msg("v1", NOW + 3, &["INBOX"], "Your visa", true),
    );
    let second = put(
        &store,
        acc,
        msg("v2", NOW + 4, &["INBOX"], "Visa again", true),
    );
    assert!(old < first && first < second);
    assert_eq!(store.check_watches(NOW + 5).unwrap(), [(w, first)]);
    // One notice: the watch does not match again.
    assert_eq!(store.check_watches(NOW + 6).unwrap(), []);
    let got = store.watch(w).unwrap().unwrap();
    assert_eq!(got.text, "visa");
    assert_eq!((got.message, got.arrived_at), (Some(first), Some(NOW + 5)));

    assert!(store.remove_watch(w, Some(7)).unwrap());
    assert!(!store.remove_watch(w, Some(7)).unwrap());
    assert_eq!(store.watches().unwrap(), []);
}

#[test]
fn a_watch_skips_mail_that_is_not_a_safe_new_arrival() {
    let dir = TempDir::new("skip");
    let (store, acc) = setup(&dir);
    let w = store.add_watch("from:ana", NOW).unwrap();
    // Each of these matches the search, but none is a safe new arrival.
    let pending = put(&store, acc, msg("a", NOW, &["INBOX"], "x", false));
    put(
        &store,
        acc,
        msg("b", NOW - SINCE_MARGIN_MS - 1, &["INBOX"], "x", true),
    );
    put(&store, acc, msg("c", NOW, &["SENT"], "x", true));
    put(&store, acc, msg("d", NOW, &["DRAFT"], "x", true));
    // The IMAP labels of a draft and of a copy in a Sent folder.
    put(&store, acc, msg("d2", NOW, &["UNSENT"], "x", true));
    put(
        &store,
        acc,
        msg("d3", NOW, &["INBOX", "SENT_COPY"], "x", true),
    );
    // The label SPAM before the check (decision D33).
    put(&store, acc, msg("s", NOW, &["INBOX", "SPAM"], "x", true));
    let marked = put(&store, acc, msg("e", NOW, &["INBOX"], "x", true));
    let _hostile_sender = put(&store, acc, msg("f", NOW, &["INBOX"], "x", true));
    let gone = put(&store, acc, msg("g", NOW, &["INBOX"], "x", true));
    store
        .write(|tx| {
            tx.execute(
                "UPDATE message SET hostile = '[\"spoof\"]' WHERE id = ?1",
                [marked],
            )?;
            tx.execute(
                "INSERT INTO sender(address, kind) VALUES ('F@example.com', 'hostile')",
                [],
            )?;
            tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [gone])?;
            Ok(())
        })
        .unwrap();
    assert_eq!(store.check_watches(NOW).unwrap(), []);

    // The clean text of the first message comes with its hostile check.
    store
        .put_body(
            pending,
            &Body {
                subject: "x".into(),
                sender: "Ana Lee a@example.com".into(),
                text: "t".into(),
            },
        )
        .unwrap();
    // Mail just before the watch that was not in the mirror can match.
    assert_eq!(store.check_watches(NOW).unwrap(), [(w, pending)]);
}

/// A message that gets the IMAP `\\Draft` flag (the label `UNSENT`) after
/// its body was saved gives no arrival notice (IMAP spec section 4).
#[test]
fn a_draft_flag_after_the_body_gives_no_notice() {
    let dir = TempDir::new("flag");
    let (store, acc) = setup(&dir);
    let w = store.add_watch("from:ana", NOW).unwrap();
    put(&store, acc, msg("a", NOW, &["INBOX"], "x", true));
    put(&store, acc, msg("a", NOW, &["INBOX", "UNSENT"], "x", true));
    assert_eq!(store.check_watches(NOW).unwrap(), []);
    assert_eq!(store.watch(w).unwrap().unwrap().message, None);
}

#[test]
fn a_watch_needs_a_valid_text_and_a_free_place() {
    let dir = TempDir::new("add");
    let (store, _) = setup(&dir);
    for bad in ["", "   ", "from:", "form:email", &"x".repeat(501)] {
        assert!(store.add_watch(bad, NOW).is_err(), "{bad:?}");
    }
    assert!(store.add_watch(&"x".repeat(500), NOW).is_ok());
    for i in 1..WAIT_MAX {
        store.add_watch(&format!("visa{i}"), NOW).unwrap();
    }
    assert!(matches!(store.add_watch("visa", NOW), Err(Error::Watch(_))));
    // The same words need no new place.
    assert!(store.add_watch("visa1", NOW).is_ok());
    assert_eq!(store.watches().unwrap().len() as i64, WAIT_MAX);
}

/// One mail gives one notice, so the same words have one watch that waits,
/// also when two windows start it at the same moment.
#[test]
fn the_same_words_have_one_watch_that_waits() {
    let dir = TempDir::new("same");
    let (store, _) = setup(&dir);
    // Two stores on one folder are as two programs: the engine and `iris watch add`.
    let other = Store::open(&dir.0).unwrap();
    for _ in 0..20 {
        let start = std::sync::Barrier::new(8);
        let ids: Vec<i64> = std::thread::scope(|s| {
            let texts = ["Émile Visa from:Ana", " from:ana visa,  emile visa "];
            let runs: Vec<_> = (0..8)
                .map(|i| {
                    let (store, start) = (if i < 4 { &store } else { &other }, &start);
                    s.spawn(move || {
                        start.wait();
                        store.add_watch(texts[i % 2], NOW).unwrap()
                    })
                })
                .collect();
            runs.into_iter().map(|r| r.join().unwrap()).collect()
        });
        assert!(ids.iter().all(|id| *id == ids[0]), "{ids:?}");
        assert_eq!(store.watches().unwrap().len(), 1);
        store.remove_watch(ids[0], None).unwrap();
    }
    let first = store.add_watch("Émile Visa from:Ana", NOW).unwrap();
    // These are other searches: `FROM:ana` is a word, and no filter.
    for other in [
        "émile visa",
        "émile from:ana",
        "\"émile visa\" from:ana",
        "émile visa FROM:ana",
        "émile visa to:ana",
        "émile visa label:ana",
    ] {
        assert_ne!(store.add_watch(other, NOW).unwrap(), first, "{other}");
    }
    // A label can be an ID of the provider, so its capital letters count.
    let label = store.add_watch("label:Label_5", NOW).unwrap();
    assert_ne!(store.add_watch("label:label_5", NOW).unwrap(), label);
}

/// The property behind "the same words": when a second add gives the watch
/// that is there, both texts find the same mails. Another order of the same
/// parts always gives that watch.
#[test]
fn two_texts_with_one_watch_find_the_same_mails() {
    let dir = TempDir::new("texts");
    let (store, acc) = setup(&dir);
    let words = ["visa", "letter", "visa letter", "letter visa", "émile", "-"];
    for bits in 1..(1 << words.len()) {
        let subject: Vec<&str> = (0..words.len())
            .filter(|i| bits & (1 << i) != 0)
            .map(|i| words[i])
            .collect();
        let labels: &[&str] = if bits % 3 == 0 { &["INBOX"] } else { &["WORK"] };
        let id = format!("t{bits}");
        put(
            &store,
            acc,
            msg(&id, NOW, labels, &subject.join(" / "), true),
        );
    }
    let parts = [
        "visa",
        "VISA",
        "visa,",
        "letter",
        "\"visa letter\"",
        "visa-letter",
        "\"letter visa\"",
        "Émile",
        "emile",
        "-",
        "\"\"",
        "label:INBOX",
        "label:WORK",
        "from:ana",
        "from:ANA",
        "FROM:ana",
        "after:2020-01-01",
    ];
    let mut seed: u64 = 0x9E37_79B9_7F4A_7C15;
    let mut below = |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % n as u64) as usize
    };
    let mut same = 0;
    for _ in 0..600 {
        let one: Vec<&str> = (0..=below(2)).map(|_| parts[below(parts.len())]).collect();
        let two: Vec<&str> = (0..=below(2)).map(|_| parts[below(parts.len())]).collect();
        let mut turned = one.clone();
        turned.reverse();
        let (one, two, turned) = (one.join(" "), two.join(" "), turned.join("  "));
        let first = store.add_watch(&one, NOW).unwrap();
        assert_eq!(store.add_watch(&turned, NOW).unwrap(), first, "{one:?}");
        let second = store.add_watch(&two, NOW).unwrap();
        if first == second {
            same += 1;
            let find = |text: &str| store.search(text, 100).unwrap();
            assert_eq!(find(&one), find(&two), "{one:?} {two:?}");
        } else {
            store.remove_watch(second, None).unwrap();
        }
        store.remove_watch(first, None).unwrap();
    }
    assert!(same > 10, "{same}");
}

/// Two watches can wait for the same words: a removed one came back, the mail
/// of the first one became hostile mail, or an older version of Iris added
/// both. Each one gives its notice, and never for the same mail.
#[test]
fn two_watches_for_the_same_words_never_have_the_same_mail() {
    let dir = TempDir::new("back");
    let (store, acc) = setup(&dir);
    let first = store.add_watch("visa letter", NOW).unwrap();
    assert!(store.remove_watch(first, Some(NOW)).unwrap());
    let put = |id: &str| put(&store, acc, msg(id, NOW, &["INBOX"], "visa letter", true));
    let a = put("a");
    let second = store.add_watch("Letter Visa", NOW).unwrap();
    assert_ne!(first, second);
    assert!(store.restore_watch(first).unwrap());
    // Both can find `b`. The first one started before `a`, so it has `a`.
    let b = put("b");
    assert_eq!(store.check_watches(NOW).unwrap(), [(first, a), (second, b)]);
    assert_eq!(store.check_watches(NOW).unwrap(), []);
    // The mail that came is with a watch, also when the person removed it.
    let third = store.add_watch("visa letter", NOW).unwrap();
    assert!(store.remove_watch(third, Some(NOW)).unwrap());
    let fourth = store.add_watch("visa letter", NOW).unwrap();
    let c = put("c");
    assert_eq!(store.check_watches(NOW).unwrap(), [(fourth, c)]);
    assert!(store.remove_watch(fourth, Some(NOW)).unwrap());
    assert!(store.restore_watch(third).unwrap());
    assert_eq!(store.check_watches(NOW).unwrap(), []);
    let d = put("d");
    assert_eq!(store.check_watches(NOW).unwrap(), [(third, d)]);
}

/// The invariant: when a watch gave its notice for a mail, no other watch for
/// the same search gives one for it. It holds in each later state of the
/// first watch: an agent deleted it, the person removed it, or its mail was
/// hostile for a time and the watch has the next mail.
#[test]
fn one_mail_gives_one_notice_whatever_happens_to_its_watch() {
    for case in ["deleted", "removed", "hostile"] {
        let dir = TempDir::new(&format!("one-{case}"));
        let (store, acc) = setup(&dir);
        let put = |id: &str| put(&store, acc, msg(id, NOW, &["INBOX"], "visa letter", true));
        let hostile = |m: i64, marks: &str| {
            store
                .write(|tx| {
                    Ok(tx.execute("UPDATE message SET hostile = ?2 WHERE id = ?1", (m, marks))?)
                })
                .unwrap()
        };
        // The first watch comes back, so two wait for one search.
        let first = store.add_watch("visa letter", NOW).unwrap();
        store.remove_watch(first, Some(NOW)).unwrap();
        let second = store.add_watch("Letter Visa", NOW).unwrap();
        store.restore_watch(first).unwrap();
        let a = put("a");
        assert_eq!(store.check_watches(NOW).unwrap(), [(first, a)], "{case}");
        match case {
            "deleted" => assert!(store.remove_watch(first, None).unwrap()),
            "removed" => assert!(store.remove_watch(first, Some(NOW)).unwrap()),
            _ => {
                hostile(a, "[\"phishing\"]");
                let b = put("b");
                assert_eq!(store.check_watches(NOW).unwrap(), [(first, b)]);
                hostile(a, "[]");
            }
        }
        assert_eq!(store.check_watches(NOW).unwrap(), [], "{case}");
        let c = put("c");
        assert_eq!(store.check_watches(NOW).unwrap(), [(second, c)], "{case}");
    }
}

/// The same for one watch: its first mail is hostile for a time, and it gets
/// the next mail. When that one is hostile, the first mail comes back as the
/// match of no watch.
#[test]
fn a_watch_never_gives_two_notices_for_one_mail() {
    let dir = TempDir::new("two-notices");
    let (store, acc) = setup(&dir);
    let put = |id: &str| put(&store, acc, msg(id, NOW, &["INBOX"], "visa", true));
    let hostile = |m: i64, marks: &str| {
        store
            .write(
                |tx| Ok(tx.execute("UPDATE message SET hostile = ?2 WHERE id = ?1", (m, marks))?),
            )
            .unwrap()
    };
    let w = store.add_watch("visa", NOW).unwrap();
    let a = put("a");
    assert_eq!(store.check_watches(NOW).unwrap(), [(w, a)]);
    hostile(a, "[\"phishing\"]");
    let b = put("b");
    assert_eq!(store.check_watches(NOW).unwrap(), [(w, b)]);
    hostile(a, "[]");
    hostile(b, "[\"phishing\"]");
    assert_eq!(store.check_watches(NOW).unwrap(), []);
    let c = put("c");
    assert_eq!(store.check_watches(NOW).unwrap(), [(w, c)]);
}

/// Migration 81: a watch of an older store that comes back does not take the
/// mail that another watch for the same search has. Many old watches with the
/// same words take one row each.
#[test]
fn an_older_store_knows_which_mails_gave_a_notice() {
    let dir = TempDir::new("older");
    let (store, acc) = setup(&dir);
    let first = store.add_watch("VISA, letter", NOW).unwrap();
    store.remove_watch(first, Some(NOW)).unwrap();
    let second = store.add_watch("letter visa", NOW).unwrap();
    let a = put(&store, acc, msg("a", NOW, &["INBOX"], "visa letter", true));
    assert_eq!(store.check_watches(NOW).unwrap(), [(second, a)]);
    store
        .write(|tx| {
            Ok(tx.execute_batch(
                "DROP TABLE watch_mail; ALTER TABLE watch DROP COLUMN search;
                 WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
                 INSERT INTO watch(text, created_at, after_message, message_id, arrived_at)
                   SELECT 'Visa letter', 0, 0, 1000 + i, 0 FROM n;
                 PRAGMA user_version = 80",
            )?)
        })
        .unwrap();
    drop(store);
    let store = Store::open(&dir.0).unwrap();
    let count = |sql: &str| -> i64 {
        store
            .read(|c| Ok(c.query_row(sql, [], |r| r.get(0))?))
            .unwrap()
    };
    assert_eq!(count("SELECT count(DISTINCT search) FROM watch"), 1);
    assert_eq!(count("SELECT count(*) FROM watch_mail"), 5001);
    store.restore_watch(first).unwrap();
    assert_eq!(store.check_watches(NOW).unwrap(), []);
}

/// Migration 81: an older store does not know the first mail of a watch that
/// has its next one. That mail gives no second notice to any watch of the
/// search. A watch that never had a mail still finds the mail of before.
#[test]
fn an_older_watch_gives_no_second_notice_for_a_mail_it_does_not_know() {
    let dir = TempDir::new("older-next");
    let (store, acc) = setup(&dir);
    let removed = store.add_watch("visa", NOW).unwrap();
    store.remove_watch(removed, Some(NOW)).unwrap();
    let w = store.add_watch("visa", NOW).unwrap();
    let quiet = store.add_watch("lunch", NOW).unwrap();
    let put =
        |store: &Store, id: &str, text: &str| put(store, acc, msg(id, NOW, &["INBOX"], text, true));
    let hostile = |store: &Store, id: i64, marks: &str| {
        store
            .write(|tx| {
                tx.execute("UPDATE message SET hostile = ?2 WHERE id = ?1", (id, marks))?;
                Ok(())
            })
            .unwrap()
    };
    let a = put(&store, "a", "visa");
    assert_eq!(store.check_watches(NOW).unwrap(), [(w, a)]);
    hostile(&store, a, "[\"phishing\"]");
    let b = put(&store, "b", "visa");
    assert_eq!(store.check_watches(NOW + 1).unwrap(), [(w, b)]);
    let later = store.add_watch("Visa", NOW + 2).unwrap();
    let c = put(&store, "c", "visa");
    let lunch = put(&store, "d", "lunch");
    store
        .write(|tx| {
            Ok(tx.execute_batch(
                "DROP TABLE watch_mail; ALTER TABLE watch DROP COLUMN search;
                 PRAGMA user_version = 80",
            )?)
        })
        .unwrap();
    drop(store);
    let store = Store::open(&dir.0).unwrap();
    hostile(&store, a, "[]");
    hostile(&store, b, "[\"phishing\"]");
    store.restore_watch(removed).unwrap();
    // A watch that started after the notices, and one with no notice, miss nothing.
    assert_eq!(
        store.check_watches(NOW + 3).unwrap(),
        [(quiet, lunch), (later, c)]
    );
    let e = put(&store, "e", "visa");
    assert_eq!(store.check_watches(NOW + 4).unwrap(), [(removed, e)]);
}

/// The mails of a search go with its last watch.
#[test]
fn a_search_with_no_watch_leaves_no_row() {
    let dir = TempDir::new("no-row");
    let (store, acc) = setup(&dir);
    let rows = || -> i64 {
        store
            .read(|c| Ok(c.query_row("SELECT count(*) FROM watch_mail", [], |r| r.get(0))?))
            .unwrap()
    };
    let one = store.add_watch("visa", NOW).unwrap();
    put(&store, acc, msg("a", NOW, &["INBOX"], "visa", true));
    store.check_watches(NOW).unwrap();
    let two = store.add_watch("Visa", NOW).unwrap();
    store.remove_watch(one, None).unwrap();
    assert_eq!(rows(), 1);
    store.remove_watch(two, None).unwrap();
    assert_eq!(rows(), 0);
}

/// The invariant: a watch matches at most one time, and its message is the
/// lowest new row ID that the same search finds and that is a safe arrival.
/// Random mailboxes and random check times.
#[test]
fn a_watch_matches_the_first_safe_arrival_of_the_search() {
    let mut seed: u64 = 0x2545_f491_4f6c_dd1d;
    let mut next = |n: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % n
    };
    for round in 0..40 {
        let dir = TempDir::new(&format!("prop-{round}"));
        let (store, acc) = setup(&dir);
        let words = ["visa", "lunch", "invoice"];
        let pre = next(4);
        for i in 0..pre {
            put(
                &store,
                acc,
                msg(
                    &format!("p{i}"),
                    NOW,
                    &["INBOX"],
                    words[next(3) as usize],
                    true,
                ),
            );
        }
        let text = words[next(3) as usize];
        let w = store.add_watch(text, NOW).unwrap();
        let mut safe = Vec::new();
        let mut fired = None;
        for i in 0..next(12) {
            let subject = words[next(3) as usize];
            let label = ["INBOX", "SENT", "DRAFT"][next(3) as usize];
            let body = next(4) != 0;
            let date = NOW - SINCE_MARGIN_MS + next(3) as i64 * SINCE_MARGIN_MS - 1;
            let id = put(
                &store,
                acc,
                msg(&format!("n{i}"), date, &[label], subject, body),
            );
            if subject == text && label == "INBOX" && body && date >= NOW - SINCE_MARGIN_MS {
                safe.push(id);
            }
            if next(3) == 0 {
                for (got_w, m) in store.check_watches(NOW).unwrap() {
                    assert_eq!(got_w, w);
                    assert!(fired.is_none(), "round {round}: a second notice");
                    fired = Some(m);
                }
                assert_eq!(fired, safe.first().copied(), "round {round}");
            }
        }
        for (_, m) in store.check_watches(NOW).unwrap() {
            assert!(fired.is_none(), "round {round}: a second notice");
            fired = Some(m);
        }
        assert_eq!(fired, safe.first().copied(), "round {round}");
        if let Some(m) = fired {
            assert!(store.search(text, 200).unwrap().contains(&m));
        }
    }
}

/// The invariant: only `remove_watch` ends a watch. The cleanup of a gone
/// message keeps the notice of a watch that matched it.
#[test]
fn the_cleanup_of_the_gone_message_keeps_the_notice() {
    let dir = TempDir::new("clean");
    let (store, acc) = setup(&dir);
    let w = store.add_watch("visa", NOW).unwrap();
    let m = put(&store, acc, msg("v", NOW, &["INBOX"], "Visa", true));
    assert_eq!(store.check_watches(NOW).unwrap(), [(w, m)]);
    store
        .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [m])?))
        .unwrap();
    store.clean_gone(NOW).unwrap();
    let gone: i64 = store
        .read(|c| Ok(c.query_row("SELECT count(*) FROM message", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(gone, 0, "the cleanup deleted the message row");
    let got = store.watch(w).unwrap().unwrap();
    assert_eq!((got.message, got.arrived_at), (Some(m), Some(NOW)));
    assert_eq!(store.check_watches(NOW).unwrap(), [], "no second notice");
}

#[test]
fn a_watch_waits_for_the_link_check() {
    let dir = TempDir::new("link-check");
    let (store, acc) = setup(&dir);
    let w = store.add_watch("from:ana", NOW).unwrap();
    let id = put(&store, acc, msg("a", NOW, &["INBOX"], "x", true));
    store
        .write(|tx| {
            tx.execute(
                "INSERT OR IGNORE INTO link_check(message_id) VALUES (?1)",
                [id],
            )?;
            Ok(())
        })
        .unwrap();
    assert_eq!(store.check_watches(NOW).unwrap(), []);
    store
        .write(|tx| {
            tx.execute("DELETE FROM link_check WHERE message_id = ?1", [id])?;
            Ok(())
        })
        .unwrap();
    assert_eq!(store.check_watches(NOW).unwrap(), [(w, id)]);
}

/// Decision D33 (issue 257): a match that becomes hostile mail after the
/// check gives no notice. The watch waits again, and the next safe arrival
/// matches. Each later sign of hostile mail counts: a mark, the label
/// `SPAM`, a hostile sender.
#[test]
fn a_match_that_becomes_hostile_gives_no_notice() {
    let dir = TempDir::new("later-mark");
    let (store, acc) = setup(&dir);
    let cases: [(&str, &str); 3] = [
        (
            "mark",
            "UPDATE message SET hostile = '[\"phishing\"]' WHERE id = ?1",
        ),
        (
            "spam",
            "INSERT INTO message_label(message_id, label_id)
               SELECT ?1, id FROM label WHERE provider_id = 'SPAM'",
        ),
        (
            "sender",
            "INSERT INTO sender(address, kind, decided_by)
               SELECT from_addr, 'hostile', 'engine' FROM header WHERE message_id = ?1",
        ),
    ];
    for (i, (name, sql)) in cases.iter().enumerate() {
        let t = NOW + 10 * i as i64;
        let w = store.add_watch(&format!("visa{i}"), t).unwrap();
        let bad = put(
            &store,
            acc,
            msg(&format!("b{i}"), t, &["INBOX"], &format!("visa{i}"), true),
        );
        assert_eq!(store.check_watches(t).unwrap(), [(w, bad)], "{name}");
        store.write(|tx| Ok(tx.execute(sql, [bad])?)).unwrap();
        // The readers show no notice now, also before the next check.
        let got = store.watch(w).unwrap().unwrap();
        assert_eq!((got.message, got.arrived_at), (None, None), "{name}");
        let listed = store.watches().unwrap();
        let row = listed.iter().find(|x| x.id == w).unwrap();
        assert_eq!(row.message, None, "{name}");
        assert_eq!(store.check_watches(t + 1).unwrap(), [], "{name}");

        let good = put(
            &store,
            acc,
            msg(
                &format!("g{i}"),
                t + 2,
                &["INBOX"],
                &format!("visa{i}"),
                true,
            ),
        );
        assert_eq!(store.check_watches(t + 3).unwrap(), [(w, good)], "{name}");
        let got = store.watch(w).unwrap().unwrap();
        assert_eq!((got.message, got.arrived_at), (Some(good), Some(t + 3)));
    }
}

/// Decision D33 with the content cleanup: the cleanup deletes the header
/// (the sender evidence) and then the message row (the marks and labels) of
/// gone mail. A notice or a watch match on hostile mail must stay hidden
/// after that; a safe one stays as it is. A notice of mail that the model
/// did not read is settled too (issue #1168).
#[test]
fn the_cleanup_keeps_a_hostile_match_hidden() {
    let dir = TempDir::new("clean-hostile");
    let (store, acc) = setup(&dir);
    let cases = [
        (
            "mark",
            "UPDATE message SET hostile = '[\"phishing\"]' WHERE id = ?1",
        ),
        (
            "sender",
            "INSERT INTO sender(address, kind, decided_by)
               SELECT from_addr, 'hostile', 'engine' FROM header WHERE message_id = ?1",
        ),
        ("safe", "UPDATE message SET understood_at = 1 WHERE id = ?1"),
        // Issue #1168: safe mail that the model did not read keeps its
        // watch match, and its notice is settled.
        (
            "unread",
            "UPDATE message SET hostile = hostile WHERE id = ?1",
        ),
    ];
    let notice = |id: i64| {
        store
            .write(|tx| {
                Ok(tx.execute(
                    "INSERT INTO notice(message_id, rule, rule_name, policy_version, title, text, created_at)
                     VALUES (?1, 1, 'r', 1, 't', 'x', 0)",
                    [id],
                )?)
            })
            .unwrap();
    };
    let open = |id: i64| -> bool {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT done_at IS NULL FROM notice WHERE message_id = ?1",
                    [id],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    };
    let mut rows = Vec::new();
    for (i, (name, sql)) in cases.iter().enumerate() {
        let t = NOW + 10 * i as i64;
        let w = store.add_watch(&format!("visa{i}"), t).unwrap();
        let m = put(
            &store,
            acc,
            msg(&format!("c{i}"), t, &["INBOX"], &format!("visa{i}"), true),
        );
        assert_eq!(store.check_watches(t).unwrap(), [(w, m)], "{name}");
        notice(m);
        store.write(|tx| Ok(tx.execute(sql, [m])?)).unwrap();
        store
            .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [m])?))
            .unwrap();
        rows.push((*name, w, m));
    }
    store.clean_gone(NOW).unwrap();
    let left: i64 = store
        .read(|c| Ok(c.query_row("SELECT count(*) FROM message", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(left, 0, "the cleanup deleted the evidence");
    for (name, w, m) in rows {
        let got = store.watch(w).unwrap().unwrap();
        assert_eq!(
            got.message.is_some(),
            matches!(name, "safe" | "unread"),
            "{name}"
        );
        assert_eq!(open(m), name == "safe", "{name}");
    }
}

/// A stored match follows the same rule as a new arrival (issue #931): a
/// match that gets the label `SENT` later is not mail that you got, so the
/// watch waits again, also after the content cleanup of the gone message.
#[test]
fn a_match_that_gets_sent_later_waits_again() {
    let dir = TempDir::new("sent-later");
    let (store, acc) = setup(&dir);
    let w = store.add_watch("visa", NOW).unwrap();
    let m = put(&store, acc, msg("a", NOW, &["INBOX"], "visa", true));
    assert_eq!(store.check_watches(NOW).unwrap(), [(w, m)]);
    put(&store, acc, msg("a", NOW, &["INBOX", "SENT"], "visa", true));
    assert_eq!(store.watch(w).unwrap().unwrap().message, None);
    let later = put(&store, acc, msg("b", NOW, &["INBOX"], "visa", true));
    assert_eq!(store.check_watches(NOW + 1).unwrap(), [(w, later)]);
    // The cleanup of the gone match keeps the watch waiting.
    let w2 = store.add_watch("lunch", NOW).unwrap();
    let m2 = put(&store, acc, msg("c", NOW, &["INBOX"], "lunch", true));
    assert_eq!(store.check_watches(NOW).unwrap(), [(w2, m2)]);
    put(
        &store,
        acc,
        msg("c", NOW, &["INBOX", "SENT"], "lunch", true),
    );
    store
        .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [m2])?))
        .unwrap();
    store.clean_gone(NOW).unwrap();
    assert_eq!(store.watch(w2).unwrap().unwrap().message, None);
}

/// A watch that the person removed gets no match and gives its place. After
/// the way back, it finds the mail that came in between (card R6-41).
#[test]
fn a_removed_watch_gets_no_match_until_it_comes_back() {
    let dir = TempDir::new("removed");
    let (store, acc) = setup(&dir);
    let w = store.add_watch("visa", NOW).unwrap();
    assert!(store.remove_watch(w, Some(NOW)).unwrap());
    let m = put(&store, acc, msg("a", NOW, &["INBOX"], "visa", true));
    assert_eq!(store.check_watches(NOW).unwrap(), []);
    let raw: Option<i64> = store
        .read(|c| {
            Ok(
                c.query_row("SELECT message_id FROM watch WHERE id = ?1", [w], |r| {
                    r.get(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(raw, None);
    assert!(store.restore_watch(w).unwrap());
    assert_eq!(store.check_watches(NOW + 1).unwrap(), [(w, m)]);
}
