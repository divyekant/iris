//! How often the warning of a look-alike address is wrong, on the people of
//! the synthetic mailbox (issue 1261, docs/specs/2026-11-17-send-checks.md,
//! section 5). Run with `--nocapture` to see the numbers.

use std::collections::{BTreeMap, HashSet};

use iris_changeset::{add_action, alikes, create, submit, Author, AuthorKind, Verb};
use iris_store::{Header, NewMessage, Store};
use iris_synth::{Mailbox, Sender, OWNER};
use serde_json::{json, Map, Value};

const NOW: i64 = 1_763_283_422_000;

/// The people of the mailbox with this seed, by address: the name, and true if
/// you wrote to the person.
fn people(seed: u64) -> BTreeMap<String, (String, bool)> {
    let mailbox = Mailbox::new(seed, 4000);
    let mut out = BTreeMap::new();
    for i in 0..mailbox.len() {
        let kind = mailbox.truth(i).sender;
        if !matches!(kind, Sender::KnownPerson | Sender::Stranger) {
            continue;
        }
        let raw = mailbox.raw(i);
        let head = String::from_utf8_lossy(&raw);
        let from = head.lines().find(|l| l.starts_with("From: ")).unwrap();
        iris_senders::head::each_address(&from[6..], |a, name| {
            out.insert(a, (name.unwrap_or_default(), kind == Sender::KnownPerson));
        });
    }
    out
}

fn draft(s: &Store, target: &str) -> i64 {
    let who = Author {
        kind: AuthorKind::Person,
        name: None,
        session: None,
        job: None,
    };
    let Value::Object(mut m) =
        json!({"to": ["x@nobody.example"], "cc": [], "subject": "Hi", "body": "Hi."})
    else {
        unreachable!()
    };
    if target.starts_with("t-") {
        m.remove("subject");
    }
    let m: Map<String, Value> = m;
    let cs = create(s, &who, NOW).unwrap();
    add_action(s, cs, &who, Verb::Draft, &[target], &m, None).unwrap();
    submit(s, cs, &who, "Hi", NOW).unwrap();
    s.read(|c| {
        Ok(c.query_row(
            "SELECT id FROM changeset_action WHERE changeset_id = ?1",
            [cs],
            |r| r.get(0),
        )?)
    })
    .unwrap()
}

/// A wrong copy of an address: a missing letter, two letters in the other
/// order, and another top-level domain.
fn slips(a: &str) -> [String; 3] {
    let (local, domain) = a.split_once('@').unwrap();
    let at = local.len() / 2;
    let mut swapped: Vec<char> = local.chars().collect();
    // Two letters that differ, near the middle.
    let i = (1..swapped.len() - 1)
        .min_by_key(|&i| (swapped[i] == swapped[i + 1], i.abs_diff(at)))
        .unwrap();
    swapped.swap(i, i + 1);
    let (name, _) = domain.rsplit_once('.').unwrap();
    [
        format!("{}{}@{domain}", &local[..at], &local[at + 1..]),
        format!("{}@{domain}", swapped.iter().collect::<String>()),
        format!("{local}@{name}.co"),
    ]
}

#[test]
fn the_warning_of_a_look_alike_address_is_seldom_wrong() {
    let dir = std::env::temp_dir().join(format!("iris-alike-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let s = Store::open(&dir).unwrap();
    let a = s.add_account("gmail", OWNER).unwrap();
    s.put_labels(a, &[("SENT", "SENT", "system")]).unwrap();
    let mine = people(7);
    let known: Vec<_> = mine.iter().filter(|(_, (_, known))| *known).collect();
    // The strangers of this mailbox, and each person of four other ones. Many
    // of these are at the same three domains as the people that you know.
    let new: HashSet<String> = (8..12)
        .flat_map(people)
        .chain(mine.clone().into_iter().filter(|(_, (_, known))| !known))
        .map(|(a, _)| a)
        .filter(|a| !mine.get(a).is_some_and(|(_, known)| *known))
        .collect();
    // One thread for each person that you know: a mail of the person, and
    // your answer.
    let mail = |id: String, thread: String, from: &str, to: &str, sent: bool| NewMessage {
        provider_id: id.clone(),
        labels: if sent { vec!["SENT".into()] } else { vec![] },
        thread_provider_id: thread,
        internal_date: Some(1),
        header: Header {
            from_addr: Some(from.into()),
            to_addrs: Some(to.into()),
            message_id_hdr: Some(format!("<{id}@x.org>")),
            ..Default::default()
        },
        ..Default::default()
    };
    for (i, (k, _)) in known.iter().enumerate() {
        s.put_messages(
            a,
            &[
                mail(format!("in{i}"), format!("t{i}"), k, OWNER, false),
                mail(format!("out{i}"), format!("t{i}"), OWNER, k, true),
            ],
        )
        .unwrap();
    }
    s.write(|tx| {
        for (k, (name, _)) in &known {
            tx.execute(
                "INSERT INTO sender(address, name, kind) VALUES (?1, ?2, 'person')
                 ON CONFLICT(address) DO UPDATE SET name = excluded.name, kind = 'person'",
                [*k, name],
            )?;
            tx.execute(
                "INSERT OR IGNORE INTO sender_evidence(message_id, address, rule, content_sha256)
                 SELECT m.id, ?1, 'sent', m.content_sha256 FROM message m
                 JOIN header h ON h.message_id = m.id WHERE h.to_addrs = ?1",
                [*k],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let like = |action: i64, to: &str| -> Option<String> {
        let content =
            serde_json::from_value(json!({"to": [to], "cc": [], "subject": "Hi", "body": "Hi."}))
                .unwrap();
        s.read(|c| Ok(alikes(c, action, OWNER, &content).unwrap()))
            .unwrap()
            .pop()
            .map(|a| a.like)
    };
    let first = draft(&s, "a-1");

    // An address that you never wrote to, and that is right.
    let wrong = new.iter().filter(|n| like(first, n).is_some()).count();
    println!("new and right: {wrong} of {} get the warning", new.len());
    assert!(new.len() >= 500, "{}", new.len());
    assert!(wrong * 100 <= new.len(), "{wrong} of {}", new.len());

    // A slip in an address that you wrote to.
    let addresses: HashSet<&str> = known.iter().map(|(k, _)| k.as_str()).collect();
    let (mut all, mut found) = (0, 0);
    for (k, _) in &known {
        for slip in slips(k) {
            if !addresses.contains(slip.as_str()) {
                all += 1;
                found += usize::from(like(first, &slip).is_some());
            }
        }
    }
    println!("a slip: {found} of {all} get the warning");
    assert!(found * 100 >= all * 99, "{found} of {all}");

    // You put another person that you know in the place of the one of the
    // conversation. The warning comes only for the same first name or a
    // look-alike address.
    let (mut all, mut warned) = (0, 0);
    for i in (0..known.len()).step_by(15) {
        let thread: i64 = s
            .read(|c| {
                Ok(c.query_row(
                    "SELECT id FROM thread WHERE provider_id = ?1",
                    [format!("t{i}")],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        let action = draft(&s, &format!("t-{thread}"));
        for (j, (k, _)) in known.iter().enumerate().filter(|(j, _)| *j != i) {
            all += 1;
            if like(action, k).is_some() {
                warned += 1;
                let first = |n: usize| known[n].1 .0.split(' ').next().unwrap().to_lowercase();
                assert_eq!(first(i), first(j), "{k}");
            }
        }
    }
    println!("another person you know: {warned} of {all} get the warning");
    assert!(warned * 50 <= all, "{warned} of {all}");
    let _ = std::fs::remove_dir_all(&dir);
}
