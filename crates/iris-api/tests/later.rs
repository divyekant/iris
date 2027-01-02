//! Tests of Later (card R6-41, docs/specs/2026-12-25-later-and-decisions.md):
//! the person sets a thing of the brief aside until a day.

use iris_api::gate::{answer, gate_page};
use iris_api::{
    brief_section, later, notices, remove_later, rest, set_later, set_later_if, take_back, watches,
    Brief, Error, Notice,
};
use iris_changeset::{ActionId, Verb};
use serde_json::{json, Map, Value};

mod things;
use things::*;

/// The things of [`ALL`] that the new brief shows: the lists of the brief,
/// and the lists of the other endpoints with no ID of `away`.
fn shown(b: &Brief) -> Vec<&'static str> {
    let has = |s: &iris_api::Section, id: &str| {
        assert_eq!(s.count, s.items.len() as i64);
        s.items.iter().any(|d| d["id"] == id)
    };
    ALL.into_iter()
        .filter(|id| match *id {
            V => has(&b.conversations, id),
            C => has(&b.you_owe, id),
            P => {
                assert_eq!(b.gate.count, b.gate.senders.len() as i64);
                let here = b.gate.senders.iter().any(|s| s.id == *id);
                // A client can have an older answer of the gate.
                assert_eq!(b.later.away.contains_key(*id), !here);
                here
            }
            _ => !b.later.away.contains_key(*id),
        })
        .collect()
}

/// "Done" on the conversation `id`, for a person who saw the mails `seen`.
fn done(l: &Later, id: &str, seen: &[&str]) -> iris_api::Result<Option<bool>> {
    let seen: Vec<String> = seen.iter().map(|m| m.to_string()).collect();
    Ok(rest(&l.store, id, &seen, NOW)?.map(|record| record.is_some()))
}

fn things(b: &Brief) -> Vec<&str> {
    assert_eq!(b.later.page.count, b.later.page.things.len() as i64);
    b.later.page.things.iter().map(|t| t.id.as_str()).collect()
}

/// Each kind: away until its day, and back at the start of the day.
#[test]
fn each_thing_goes_away_until_its_day() {
    let l = Later::new("each");
    assert_eq!(shown(&l.brief(NOW)), ALL);
    assert_eq!(l.brief(NOW).review.changesets, 1);
    for (n, id) in ALL.iter().enumerate() {
        let t = l.set(id, TOMORROW).unwrap().unwrap().thing;
        let owes = (*id == C).then_some("you_owe");
        assert_eq!(t.direction.as_deref(), owes, "{id}");
        assert_eq!((t.id.as_str(), t.until.as_str()), (*id, TOMORROW));
        assert!(t.title.is_some_and(|t| !t.is_empty()), "{id}");
        // The ledger entry of `defer` has the time of the computer.
        if *id != C {
            assert_eq!(t.since.as_deref(), Some("2099-11-16T12:00:00Z"), "{id}");
        }
        assert!(t.since.is_some(), "{id}");
        let b = l.brief(NOW);
        assert_eq!(shown(&b), ALL[n + 1..], "{id}");
        assert_eq!(things(&b).len(), n + 1);
    }
    let b = l.brief(NOW);
    assert_eq!((b.review.changesets, b.review.actions), (0, 0));
    let page = brief_section(&l.store, NOW, "conversations", 50, None)
        .unwrap()
        .unwrap();
    assert_eq!(page.section.count, 0);
    assert_eq!(gate_page(&l.store, NOW, false, 50, None).unwrap().count, 0);
    // The last moment of the day, and the start of the next one.
    let midnight = NOW + 12 * HOUR;
    assert_eq!(things(&l.brief(midnight - 1)).len(), ALL.len());
    // The commitment waits for the next step of the engine, in one place.
    let b = l.brief(midnight);
    assert_eq!(things(&b), [C]);
    assert_eq!(shown(&b).len(), ALL.len() - 1);
    l.store.reopen_deferred(midnight).unwrap();
    let b = l.brief(midnight);
    assert_eq!(shown(&b), ALL);
    assert!(things(&b).is_empty() && b.later.away.is_empty());
}

/// The day starts in the time zone of the owner, not in UTC.
#[test]
fn the_day_is_of_the_owner() {
    let l = Later::new("zone");
    l.store.set_time_zone(Some("America/Los_Angeles")).unwrap();
    l.set(J, TOMORROW).unwrap().unwrap();
    // 2026-11-17 00:00 in Los Angeles is 08:00 UTC.
    assert_eq!(things(&l.brief(NOW + 20 * HOUR - 1)), [J]);
    assert!(things(&l.brief(NOW + 20 * HOUR)).is_empty());
    // 2026-11-17 01:00 UTC is still the 16th there, so the 17th is later.
    assert!(set_later(&l.store, W, TOMORROW, NOW + 13 * HOUR)
        .unwrap()
        .is_some());
    l.store.set_time_zone(Some("UTC")).unwrap();
    assert!(things(&l.brief(NOW + 13 * HOUR)).is_empty());
}

#[test]
fn a_new_event_brings_a_thing_back() {
    let l = Later::new("event");
    for id in [V, P, CS, J, W] {
        l.set(id, "2099-12-24").unwrap().unwrap();
    }
    let left = |l: &Later| {
        things(&l.brief(NOW))
            .into_iter()
            .map(String::from)
            .collect::<Vec<_>>()
    };
    assert_eq!(left(&l), [V, P, CS, J, W]);
    // A mail in another thread, of another sender, changes nothing.
    l.mail(9, "zoe@fabrikam.example");
    assert_eq!(left(&l), [V, P, CS, J, W]);
    l.mail(1, "dee@contoso.example");
    assert_eq!(left(&l), [P, CS, J, W]);
    l.mail(2, "ana@paypal.com");
    assert_eq!(left(&l), [CS, J, W]);
    l.change(NOW);
    assert_eq!(left(&l), [J, W]);
    iris_job::answer(&l.store, 1, "The first.", None, NOW).unwrap();
    assert_eq!(left(&l), [W], "the job works, so it does not wait");
    iris_job::ask(&l.store, 1, "And the flight?", None, NOW).unwrap();
    assert_eq!(left(&l), [W]);
    // The watch matches again, on a mail with a smaller row ID.
    l.exec("UPDATE watch SET message_id = 1");
    assert_eq!(left(&l), [""; 0]);
    assert_eq!(shown(&l.brief(NOW)), ALL);
}

/// The mark is the newest event at the write, so a mail that came before
/// the request does not bring the thing back.
#[test]
fn later_mark_is_of_the_write() {
    let l = Later::new("mark");
    l.mail(1, "dee@contoso.example");
    l.set(V, TOMORROW).unwrap().unwrap();
    assert_eq!(things(&l.brief(NOW)), [V]);
}

/// A draft of the person is no new mail.
#[test]
fn a_draft_is_no_new_mail() {
    let l = Later::new("draft");
    l.set(V, TOMORROW).unwrap().unwrap();
    l.store
        .put_labels(1, &[("DRAFT", "DRAFT", "system")])
        .unwrap();
    l.mail(1, "owner@example.com");
    l.exec(
        "INSERT INTO message_label(message_id, label_id)
            SELECT (SELECT max(id) FROM message), id FROM label WHERE provider_id = 'DRAFT'",
    );
    assert_eq!(things(&l.brief(NOW)), [V]);
}

#[test]
fn a_job_with_no_agent_can_go_away() {
    let l = Later::new("stopped");
    iris_job::answer(&l.store, 1, "The first.", None, NOW).unwrap();
    assert!(
        matches!(l.set(J, TOMORROW), Err(Error::Conflict(_))),
        "no session yet"
    );
    let run = |at: i64| {
        let se = iris_job::register(&l.store, 1, "claude", at).unwrap();
        assert!(iris_job::end(&l.store, se, iris_job::EndReason::LaunchFailed, None, at).unwrap());
    };
    run(NOW);
    l.set(J, TOMORROW).unwrap().unwrap();
    assert_eq!(things(&l.brief(NOW)), [J]);
}

#[test]
fn later_twice_keeps_one_row() {
    let l = Later::new("twice");
    for id in ALL {
        let first = l.set(id, TOMORROW).unwrap().unwrap();
        let again = set_later(&l.store, id, TOMORROW, NOW + HOUR)
            .unwrap()
            .unwrap();
        assert_eq!(first.thing, again.thing, "{id}");
        assert_eq!(
            (first.record.is_some(), again.record),
            (id != C, None),
            "{id}"
        );
        let other = set_later(&l.store, id, "2099-11-20", NOW + HOUR)
            .unwrap()
            .unwrap();
        assert_eq!(other.thing.until, "2099-11-20", "{id}");
        assert_eq!(other.record.is_some(), id != C, "{id}");
    }
    assert_eq!(things(&l.brief(NOW + HOUR)).len(), ALL.len());
    assert_eq!(l.one::<i64>("SELECT count(*) FROM later"), 14);
    assert_eq!(
        l.one::<i64>("SELECT count(*) FROM later WHERE ended_at IS NULL"),
        7
    );
}

/// Two windows: the undo of the first never takes back what the second did.
#[test]
fn a_step_is_taken_back_only_while_it_stands() {
    let l = Later::new("step");
    let back = |id: &str, record| take_back(&l.store, id, record, NOW);
    let set = |id: &str, day: &str| l.set(id, day).unwrap().unwrap().record.unwrap();
    for id in ALL.into_iter().filter(|id| *id != C) {
        let one = set(id, TOMORROW);
        let two = set(id, "2099-11-20");
        assert!(matches!(back(id, one), Err(Error::Conflict(_))), "{id}");
        assert_eq!(things(&l.brief(NOW)), [id]);
        for _ in 0..2 {
            assert!(back(id, two).unwrap(), "{id}");
            assert!(things(&l.brief(NOW)).is_empty(), "{id}");
        }
        // The first one ended before, so there is nothing to do.
        assert!(back(id, one).unwrap(), "{id}");
        // Another decision after the undo stays, also when the undo runs again.
        set(id, TOMORROW);
        assert!(back(id, two).unwrap(), "{id}");
        assert_eq!(things(&l.brief(NOW)), [id]);
        remove_later(&l.store, id, NOW).unwrap();
    }
    // The same for "done" and a day after it.
    let done = rest(&l.store, V, &["m-1".into()], NOW).unwrap().unwrap();
    set(V, TOMORROW);
    assert!(matches!(back(V, done.unwrap()), Err(Error::Conflict(_))));
    // A record of another thing, or none.
    for (id, record) in [(P, done.unwrap()), (V, 999), (C, 1), ("v-99", 1)] {
        assert!(matches!(back(id, record), Err(Error::Query(_))), "{id}");
    }
}

#[test]
fn the_person_brings_a_thing_back() {
    let l = Later::new("back");
    for id in ALL {
        l.set(id, TOMORROW).unwrap().unwrap();
        // A second day, so a commitment has two `defer` entries.
        l.set(id, "2099-11-20").unwrap().unwrap();
    }
    for (n, id) in ALL.iter().enumerate() {
        assert!(remove_later(&l.store, id, NOW).unwrap(), "{id}");
        assert_eq!(shown(&l.brief(NOW)), ALL[..=n], "{id}");
        assert!(remove_later(&l.store, id, NOW).unwrap(), "{id} again");
    }
    assert!(things(&l.brief(NOW)).is_empty());
}

#[test]
fn a_wrong_request_changes_nothing() {
    let l = Later::new("wrong");
    for id in [
        "", "s-1", "f-1", "n-1", "m-1", "p-0", "rp-01", "cs-x", "zz-1",
    ] {
        assert!(
            matches!(l.set(id, TOMORROW), Err(Error::Query(_))),
            "{id:?}"
        );
        assert!(
            matches!(remove_later(&l.store, id, NOW), Err(Error::Query(_))),
            "{id:?}"
        );
    }
    for until in [
        "",
        "2099-11-16",
        "2020-01-01",
        "2099-02-30",
        "17.11.2026",
        "2099-11-17T00:00:00Z",
    ] {
        for id in ALL {
            assert!(
                matches!(l.set(id, until), Err(Error::Query(_))),
                "{id} {until:?}"
            );
        }
    }
    for id in [
        "v-99", "v-2", "c-99", "p-99", "g-99", "cs-99", "j-99", "rp-99", "w-99",
    ] {
        assert!(l.set(id, TOMORROW).unwrap().is_none(), "{id}");
        assert!(!remove_later(&l.store, id, NOW).unwrap(), "{id}");
    }
    // Dee is known, so she does not wait at the gate.
    assert!(matches!(l.set("p-1", TOMORROW), Err(Error::Conflict(_))));
    assert_eq!(l.one::<i64>("SELECT count(*) FROM later"), 0);
    assert_eq!(shown(&l.brief(NOW)), ALL);
}

/// A thing that the person decides, or that ends, leaves Later. The person
/// can decide it while it is away.
#[test]
fn a_decided_thing_leaves_later() {
    let l = Later::new("decided");
    for id in ALL {
        l.set(id, "2099-12-24").unwrap().unwrap();
    }
    let s = &l.store;
    answer(s, P, "accept", NOW).unwrap().unwrap();
    iris_api::decline_matter(s, G, NOW).unwrap().unwrap();
    iris_api::withdraw(s, 1).unwrap();
    iris_api::finish_job(s, 1, iris_job::End::Cancel, NOW).unwrap();
    assert!(iris_policy::propose::dismiss(s, 1, NOW / 1000).unwrap());
    assert!(!iris_api::remove_watch(s, W, Some(NOW)).unwrap().is_empty());
    let open: i64 = l.one("SELECT count(*) FROM later WHERE kind = 'w' AND ended_at IS NULL");
    assert_eq!(open, 0, "the removal of a watch ends its row at once");
    l.exec("UPDATE item SET status = 'quiet' WHERE id = 1");
    let b = l.brief(NOW);
    assert_eq!(things(&b), [C]);
    assert!(b.later.away.is_empty());
    for id in [V, P, G, CS, J, RP] {
        assert!(
            matches!(l.set(id, TOMORROW), Err(Error::Conflict(_))),
            "{id}"
        );
    }
}

/// The invariant: a thing that a new event brought back stays back, also
/// when that mail goes or moves (issue 1243). The step of the engine ends no
/// other row.
#[test]
fn a_thing_that_came_back_stays_back() {
    let l = Later::new("stays-back");
    let settle = || iris_api::settle_later(&l.store, NOW).unwrap();
    let last = "(SELECT max(id) FROM message)";
    for gone in [
        format!("DELETE FROM message WHERE id = {last}"),
        format!("DELETE FROM header WHERE message_id = {last}"),
        format!("UPDATE header SET from_addr = 'x@y.example' WHERE message_id = {last}"),
        format!("UPDATE message SET thread_id = (SELECT max(id) FROM thread) WHERE id = {last}"),
    ] {
        for id in ALL {
            l.set(id, TOMORROW).unwrap().unwrap();
        }
        assert_eq!(settle(), 0);
        assert_eq!(shown(&l.brief(NOW)), [""; 0]);
        l.mail(9, "zoe@fabrikam.example");
        assert_eq!(settle(), 0);
        l.mail(1, "ana@paypal.com");
        assert_eq!(shown(&l.brief(NOW)), [V, P]);
        assert_eq!(settle(), 2);
        l.exec(&gone);
        assert_eq!(shown(&l.brief(NOW)), [V, P], "{gone}");
    }
    assert_eq!(l.one::<i64>("SELECT sum(back) FROM later"), 0);
}

/// One `defer` of an agent can hold two commitments. A remove of one must
/// not put back the other: it is refused, and nothing changes.
#[test]
fn an_undo_of_a_shared_defer_is_refused() {
    let l = Later::new("shared");
    l.set(C, TOMORROW).unwrap().unwrap();
    l.exec("DROP TRIGGER action_item_insert");
    l.exec("INSERT INTO action_item(action_id, item_id) SELECT max(action_id), 3 FROM action_item");
    let state = || l.one::<String>("SELECT group_concat(status || state) FROM item, ledger");
    let before = state();
    assert!(matches!(
        remove_later(&l.store, C, NOW),
        Err(Error::Conflict(_))
    ));
    assert_eq!(state(), before);
    assert_eq!(things(&l.brief(NOW)), [C]);
}

/// The person decides a thing that is away, and takes the decision back: no
/// new event came, and the thing shows again.
#[test]
fn a_decision_that_is_taken_back_shows_the_thing() {
    let l = Later::new("taken-back");
    let s = &l.store;
    for (id, there, back) in [(P, "decline", "reopen"), (P, "accept", "reopen")] {
        l.set(id, TOMORROW).unwrap().unwrap();
        answer(s, id, there, NOW).unwrap().unwrap();
        answer(s, id, back, NOW).unwrap().unwrap();
        assert_eq!(shown(&l.brief(NOW)), ALL, "{there}");
    }
    // The way back of an answer to a topic and to a rule (issue 1298).
    l.set(G, TOMORROW).unwrap().unwrap();
    iris_matters::decline(s, 1, NOW).unwrap();
    let decision = l.one("SELECT max(id) FROM matter_decision");
    iris_matters::reopen(s, 1, decision, NOW).unwrap();
    assert_eq!(shown(&l.brief(NOW)), ALL);
    l.set(RP, TOMORROW).unwrap().unwrap();
    l.exec("UPDATE rule_proposal SET state = 'dismissed'");
    l.exec("UPDATE rule_proposal SET state = 'open'");
    assert_eq!(shown(&l.brief(NOW)), ALL);
    l.set(V, TOMORROW).unwrap().unwrap();
    let mute = iris_api::VerbBody::default();
    iris_api::apply_verb(s, V, "mute", &mute, NOW).unwrap();
    assert!(!shown(&l.brief(NOW)).contains(&V));
    let entry: i64 = l.one("SELECT max(id) FROM ledger");
    iris_api::undo_entry(s, &format!("l-{entry}"), None, NOW)
        .unwrap()
        .unwrap();
    iris_apply::apply_states(s).unwrap();
    assert_eq!(shown(&l.brief(NOW)), ALL);
    // The person did not bring back the days: the decisions ended them.
    assert_eq!(l.one::<i64>("SELECT sum(back) FROM later"), 0);
    assert_eq!(l.one::<i64>("SELECT count(ended_at) FROM later"), 5);
}

/// An approved action can go back to review with no new revision, when the
/// rule that approved it changed. Then the change shows. So does a change
/// with one more decision of the person.
#[test]
fn an_action_that_goes_back_to_review_shows_the_change() {
    let l = Later::new("back-to-review");
    let (s, a) = (&l.store, agent());
    let cs = iris_changeset::create(s, &a, NOW).unwrap();
    for m in ["m-1", "m-2"] {
        iris_changeset::add_action(s, cs, &a, Verb::Archive, &[m], &Map::new(), None).unwrap();
    }
    iris_changeset::submit(s, cs, &a, "Old news.", NOW).unwrap();
    let id = format!("cs-{cs}");
    let away = || l.brief(NOW).later.away.contains_key(&id);
    let approve = |n: u32| {
        let hash: String = l.one(&format!(
            "SELECT hash FROM changeset_action WHERE changeset_id = {cs} AND n = {n}"
        ));
        let action = ActionId {
            changeset: cs,
            revision: 1,
            n: n.into(),
        };
        iris_changeset::approve(s, action, &hash, NOW).unwrap();
    };
    l.set(&id, TOMORROW).unwrap().unwrap();
    approve(2);
    assert!(!away(), "the person works on the change");
    l.set(&id, TOMORROW).unwrap().unwrap();
    assert!(away());
    l.exec(&format!(
        "UPDATE changeset_action SET state = 'in_review', decided_by = 'engine',
                reason = 'The rule changed.', decided_at = {NOW}
          WHERE changeset_id = {cs} AND n = 2"
    ));
    assert!(!away());
}

/// The numbers of the brief leave out a change that is away: the proposal of
/// triage too, while another change waits.
#[test]
fn a_triage_change_that_is_away_does_not_count_in_the_brief() {
    let l = Later::new("triage");
    let (s, mut a) = (&l.store, agent());
    a.kind = iris_changeset::AuthorKind::Triage;
    a.name = None;
    let cs = iris_changeset::create(s, &a, NOW).unwrap();
    iris_changeset::add_action(s, cs, &a, Verb::Archive, &["m-2"], &Map::new(), None).unwrap();
    iris_changeset::submit(s, cs, &a, "Old news.", NOW).unwrap();
    let counts = || {
        let b = l.brief(NOW);
        (b.proposal.unwrap().count, b.review.changesets)
    };
    assert_eq!(counts(), (1, 2));
    let id = format!("cs-{cs}");
    l.set(&id, TOMORROW).unwrap().unwrap();
    assert_eq!(counts(), (0, 1));
    assert!(remove_later(s, &id, NOW).unwrap());
    assert_eq!(counts(), (1, 2));
}

/// A row whose thing is gone shows nowhere.
#[test]
fn a_gone_thing_is_not_in_later() {
    let l = Later::new("gone");
    l.set(V, TOMORROW).unwrap().unwrap();
    l.exec("DELETE FROM matter");
    l.exec("DELETE FROM item WHERE id = 1");
    assert!(things(&l.brief(NOW)).is_empty());
}

/// The mail of a conversation that is hostile now is not in Later.
#[test]
fn hostile_mail_is_not_in_later() {
    let l = Later::new("hostile");
    l.set(V, TOMORROW).unwrap().unwrap();
    l.set(C, TOMORROW).unwrap().unwrap();
    l.exec("UPDATE message SET hostile = '[\"phishing\"]'");
    assert!(things(&l.brief(NOW)).is_empty());
}

/// A change that is away still expires after 14 days.
#[test]
fn a_change_that_is_away_expires() {
    let l = Later::new("expiry");
    // The store refuses an expiry after the time of the computer.
    let clock = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    l.change(clock - 14 * DAY);
    let there = |now| things(&l.brief(now)).contains(&CS);
    set_later(&l.store, CS, "2100-01-20", clock - DAY)
        .unwrap()
        .unwrap();
    assert!(there(clock - DAY));
    iris_changeset::expire(&l.store, clock).unwrap();
    assert_eq!(
        l.one::<String>("SELECT state FROM changeset_action WHERE revision = 2"),
        "expired"
    );
    assert!(!there(clock));
}

/// The pages give each thing one time, the first day first.
#[test]
fn the_pages_give_each_thing_once() {
    let l = Later::new("pages");
    for (n, id) in ALL.iter().enumerate() {
        l.set(id, &format!("2099-11-{}", 25 - n / 3))
            .unwrap()
            .unwrap();
    }
    let all = later(&l.store, NOW, 200, None).unwrap();
    let days: Vec<&str> = all.things.iter().map(|t| t.until.as_str()).collect();
    assert!(days.is_sorted() && all.next.is_none());
    assert_eq!(all.things.len(), ALL.len());
    for limit in 1..=8 {
        let (mut seen, mut after) = (Vec::new(), None);
        loop {
            let p = later(&l.store, NOW, limit, after.as_deref()).unwrap();
            assert_eq!(p.count, ALL.len() as i64);
            seen.extend(p.things);
            after = p.next;
            if after.is_none() {
                break;
            }
        }
        assert_eq!(seen, all.things, "limit {limit}");
    }
    for bad in ["", "x", "zz"] {
        assert!(matches!(
            later(&l.store, NOW, 5, Some(bad)),
            Err(Error::Query(_))
        ));
    }
    assert!(matches!(
        later(&l.store, NOW, 0, None),
        Err(Error::Query(_))
    ));
}

/// Random steps against a simple model: each thing that waits is in exactly
/// one of the brief and Later.
#[test]
fn a_waiting_thing_is_in_one_place() {
    let l = Later::new("model");
    let mut away: std::collections::BTreeMap<&str, i64> = Default::default();
    let (mut now, mut x) = (NOW, 0x9E37_79B9_7F4A_7C15_u64);
    let mut next = move |n: u64| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        x % n
    };
    for step in 0..250 {
        let id = ALL[next(8) as usize];
        match next(6) {
            0..=2 => {
                let day = (now / DAY) + 1 + next(4) as i64;
                let until = l.one::<String>(&format!("SELECT date({day} * 86400, 'unixepoch')"));
                set_later(&l.store, id, &until, now).unwrap().unwrap();
                away.insert(id, day);
            }
            3 => {
                assert!(remove_later(&l.store, id, now).unwrap());
                away.remove(id);
            }
            4 => {
                l.mail(1, "dee@contoso.example");
                away.remove(V);
            }
            _ => {
                now += next(20) as i64 * HOUR;
                l.store.reopen_deferred(now).unwrap();
                away.retain(|_, day| *day > now / DAY);
            }
        }
        let b = l.brief(now);
        let want: Vec<&str> = ALL
            .into_iter()
            .filter(|id| !away.contains_key(id))
            .collect();
        assert_eq!(shown(&b), want, "step {step}");
        let mut got = things(&b);
        got.sort();
        assert_eq!(got, away.keys().copied().collect::<Vec<_>>(), "step {step}");
    }
}

/// The invariant: only a remove that brings a thing back writes `back`.
/// A thing that came back by itself, or that the person decided, keeps its
/// record.
#[test]
fn a_remove_of_a_thing_that_is_not_away_changes_nothing() {
    let l = Later::new("noop");
    for id in ALL {
        l.set(id, TOMORROW).unwrap().unwrap();
    }
    l.mail(1, "dee@contoso.example");
    assert!(remove_later(&l.store, V, NOW).unwrap());
    answer(&l.store, P, "accept", NOW).unwrap().unwrap();
    assert!(remove_later(&l.store, P, NOW).unwrap());
    for id in [G, CS, J, RP, W] {
        assert!(remove_later(&l.store, id, NOW + DAY).unwrap(), "{id}");
    }
    assert_eq!(l.one::<i64>("SELECT count(*) FROM later WHERE back = 1"), 0);
    for status in ["done", "declined"] {
        l.exec(&format!(
            "UPDATE item SET status = '{status}', doc = json_set(json_remove(doc, '$.deferred_until'), '$.status', '{status}') WHERE id = 2"
        ));
        let before: String = l.one("SELECT doc FROM item WHERE id = 2");
        assert!(remove_later(&l.store, C, NOW).unwrap(), "{status}");
        assert_eq!(l.one::<String>("SELECT doc FROM item WHERE id = 2"), before);
        assert!(
            matches!(l.set(C, TOMORROW), Err(Error::Conflict(_))),
            "{status}"
        );
    }
}

/// Two `defer` entries with a change between them: the undo of the first one
/// is refused, so the undo of the second one does not stay either.
#[test]
fn an_undo_of_defer_is_full_or_nothing() {
    let l = Later::new("atomic");
    l.set(C, TOMORROW).unwrap().unwrap();
    l.exec("UPDATE item SET doc = json_set(doc, '$.deferred_until', '2099-12-01') WHERE id = 2");
    l.set(C, "2099-12-24").unwrap().unwrap();
    let state = || {
        (
            l.one::<String>("SELECT doc FROM item WHERE id = 2"),
            l.one::<i64>("SELECT count(*) FROM changeset"),
            l.one::<i64>("SELECT count(*) FROM ledger WHERE state = 'applied'"),
        )
    };
    let before = state();
    assert!(matches!(
        remove_later(&l.store, C, NOW),
        Err(Error::Conflict(_))
    ));
    assert_eq!(state(), before);
}

/// Requests with the same day at the same time: one ledger entry, and one row
/// for each other thing.
#[test]
fn the_same_request_at_the_same_time_is_one_decision() {
    let l = Later::new("race");
    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                for id in ALL {
                    l.set(id, TOMORROW).unwrap().unwrap();
                }
            });
        }
    });
    assert_eq!(l.one::<i64>("SELECT count(*) FROM ledger"), 1);
    assert_eq!(l.one::<i64>("SELECT count(*) FROM later"), 7);
}

/// A deferred commitment whose mail became hostile gives no title, also for
/// the same request again.
#[test]
fn a_hostile_commitment_is_not_there() {
    let l = Later::new("hostile-c");
    l.set(C, TOMORROW).unwrap().unwrap();
    l.exec("UPDATE message SET hostile = '[\"phishing\"]'");
    for until in [TOMORROW, "2099-11-20"] {
        assert!(l.set(C, until).unwrap().is_none(), "{until}");
    }
    assert!(!remove_later(&l.store, C, NOW).unwrap());
}

/// The three endpoints: the codes, the answers and the page values.
#[tokio::test]
async fn the_endpoints_set_list_and_remove() {
    let l = Later::new("http");
    let (code, _) = call(&l.store, "POST", "/api/later", r#"{"id":"v-1"}"#).await;
    assert_eq!(code, 400);
    for (body, want) in [
        (r#"{"id":"v-1","until":"2020-01-01"}"#, 400),
        (r#"{"id":"s-1","until":"2100-01-20"}"#, 400),
        (r#"{"id":"v-1","until":"2100-01-20","why":"x"}"#, 400),
        (r#"{"id":"v-99","until":"2100-01-20"}"#, 404),
        (r#"{"id":"p-1","until":"2100-01-20"}"#, 409),
        (r#"{"id":"v-1","until":"2100-01-20"}"#, 200),
        (r#"{"id":"cs-1","until":"2100-01-21"}"#, 200),
    ] {
        let (code, doc) = call(&l.store, "POST", "/api/later", body).await;
        assert_eq!(code, want, "{body} {doc}");
    }
    let (_, page) = call(&l.store, "GET", "/api/later?limit=1", "").await;
    assert_eq!(
        (&page["count"], &page["things"][0]["id"]),
        (&json!(2), &json!("v-1"))
    );
    let next = page["next"].as_str().unwrap();
    let (_, page) = call(&l.store, "GET", &format!("/api/later?after={next}"), "").await;
    assert_eq!(
        (&page["things"][0]["id"], &page["next"]),
        (&json!("cs-1"), &Value::Null)
    );
    for bad in ["limit=0", "limit=201", "after=x"] {
        let (code, _) = call(&l.store, "GET", &format!("/api/later?{bad}"), "").await;
        assert_eq!(code, 400, "{bad}");
    }
    let (_, brief) = call(&l.store, "GET", "/api/brief", "").await;
    assert_eq!(brief["later"]["away"], json!({"cs-1": "2100-01-21"}));
    assert_eq!(brief["later"]["count"], json!(2));
    for (body, want) in [
        (r#"{"id":"v-1"}"#, 200),
        (r#"{"id":"v-1"}"#, 200),
        (r#"{"id":"v-99"}"#, 404),
        (r#"{"id":"x"}"#, 400),
    ] {
        let (code, _) = call(&l.store, "POST", "/api/later/remove", body).await;
        assert_eq!(code, want, "{body}");
    }
    let (_, page) = call(&l.store, "GET", "/api/later", "").await;
    assert_eq!(page["count"], json!(1));
}

/// "Done" on a conversation: it is away with no day, it is not a thing of
/// Later, and a new mail or the person brings it back.
#[test]
fn a_done_conversation_waits_for_a_new_mail() {
    let l = Later::new("done");
    let v = || shown(&l.brief(NOW)).contains(&V);
    let away = || {
        serde_json::to_value(iris_api::last_decision(&l.store, V, NOW).unwrap().unwrap()).unwrap()
            ["away"]
            .clone()
    };
    assert_eq!(away(), Value::Null);
    assert_eq!(done(&l, V, &["m-1"]).unwrap(), Some(true));
    assert!(!v());
    assert_eq!(away(), json!({ "until": null, "record": 1 }));
    let b = l.brief(NOW);
    assert!(things(&b).is_empty() && b.later.away.is_empty());
    assert_eq!(later(&l.store, NOW, 50, None).unwrap().count, 0);
    // The same request again adds no row, and says that it changed nothing.
    assert_eq!(done(&l, V, &["m-1"]).unwrap(), Some(false));
    assert_eq!(l.one::<i64>("SELECT count(*) FROM later"), 1);
    // No day brings it back.
    assert!(!shown(&l.brief(NOW + 400 * DAY)).contains(&V));
    // The person does.
    assert!(remove_later(&l.store, V, NOW).unwrap());
    assert!(v());
    assert_eq!(away(), Value::Null);
    // A mail of another thread does not, a mail of this one does.
    assert_eq!(done(&l, V, &["m-1"]).unwrap(), Some(true));
    l.mail(9, "zoe@fabrikam.example");
    assert!(!v());
    l.mail(1, "dee@contoso.example");
    assert!(v());
    assert_eq!(away(), Value::Null);
}

/// A day and "done" take the place of each other, also the other way.
#[test]
fn done_and_a_day_replace_each_other() {
    let l = Later::new("done-day");
    l.set(V, TOMORROW).unwrap().unwrap();
    assert_eq!(done(&l, V, &["m-1"]).unwrap(), Some(true));
    assert!(things(&l.brief(NOW)).is_empty());
    l.set(V, TOMORROW).unwrap().unwrap();
    assert_eq!(things(&l.brief(NOW)), [V]);
    assert_eq!(
        l.one::<i64>("SELECT count(*) FROM later WHERE ended_at IS NULL"),
        1
    );
}

/// The invariant: a mail that the person did not see never goes away with the
/// conversation. It holds for each date of the mail, and for each state of its
/// understanding in which the conversation shows it or can show it.
#[test]
fn done_refuses_what_the_person_did_not_see() {
    for (n, date) in ["NULL", "0", "1", "4098513600000", "9e15"]
        .iter()
        .enumerate()
    {
        for read in [false, true] {
            let l = Later::new(&format!("done-refuse-{n}-{read}"));
            l.mail(1, "dee@contoso.example");
            l.exec(&format!(
                "UPDATE message SET internal_date = CAST({date} AS INTEGER) WHERE id = 4"
            ));
            l.exec("UPDATE message SET understood_at = NULL, tries = 2 WHERE id = 4");
            // The page showed its text. It waits for the model only.
            l.exec(
                "INSERT INTO body(message_id, subject, sender, text) VALUES (4, '', '', 'Hello.')",
            );
            if read {
                l.exec("UPDATE message SET understood_at = 1 WHERE id = 4");
                l.exec(
                    "INSERT INTO item_source(item_id, message_id, role) VALUES (1, 4, 'update')",
                );
            }
            for seen in [&["m-1"][..], &[], &["m-1", "m-2", "m-99"]] {
                let e = done(&l, V, seen);
                assert!(
                    matches!(e, Err(Error::Conflict(_))),
                    "{date} {read} {seen:?}"
                );
            }
            assert_eq!(l.one::<i64>("SELECT count(*) FROM later"), 0);
            assert_eq!(done(&l, V, &["m-4", "m-1"]).unwrap(), Some(true));
        }
    }
}

/// The invariant: a mail whose text is not here is a mail that the person did not see, also
/// when the page showed it and names it. Its words can come after "Done".
#[test]
fn done_and_later_wait_for_the_text_of_each_mail() {
    let l = Later::new("done-no-text");
    let task = task_of_talk(&l);
    let set = |seen: &[&str]| {
        let seen: Vec<String> = seen.iter().map(|m| m.to_string()).collect();
        set_later_if(&l.store, V, TOMORROW, Some(&seen), NOW)
    };
    let why = |e: Error| match e {
        Error::Conflict(why) => why,
        e => panic!("{e:?}"),
    };
    let all = &["m-1", "m-4"];
    // A mail with an old date, so it is not the newest one.
    l.mail(1, "dee@contoso.example");
    l.exec("UPDATE message SET internal_date = 1, understood_at = NULL, tries = 0 WHERE id = 4");
    for why in [
        why(done(&l, V, all).unwrap_err()),
        why(set(all).map(|_| ()).unwrap_err()),
        why(done(&l, V, &["m-1"]).unwrap_err()),
    ] {
        assert!(why.starts_with("Iris does not have the text"), "{why}");
    }
    // The task ends, and the conversation stays.
    answered(&l, task, "close", all);
    assert_eq!(l.one::<i64>("SELECT count(*) FROM later"), 0);
    // The text is here now. A page from before does not name the mail.
    l.exec("INSERT INTO body(message_id, subject, sender, text) VALUES (4, '', '', 'Hello.')");
    let e = why(done(&l, V, &["m-1"]).unwrap_err());
    assert!(e.contains("did not see"), "{e}");
    assert_eq!(done(&l, V, all).unwrap(), Some(true));
    // A source of the conversation counts in the bin too, because its words are in the brief.
    let b = Later::new("done-no-text-bin");
    b.mail(1, "dee@contoso.example");
    b.exec("UPDATE message SET understood_at = NULL, tries = 0 WHERE id = 4");
    b.exec("INSERT INTO label(id, account_id, provider_id, name, kind) VALUES (98, 1, 'TRASH', 'TRASH', 'system')");
    b.exec("INSERT INTO message_label(message_id, label_id) VALUES (4, 98)");
    b.exec("INSERT INTO item_source(item_id, message_id, role) VALUES (1, 4, 'update')");
    let seen: Vec<String> = all.iter().map(|m| m.to_string()).collect();
    let later = || set_later_if(&b.store, V, TOMORROW, Some(&seen), NOW).map(|_| ());
    assert!(why(done(&b, V, all).unwrap_err()).starts_with("Iris does not have the text"));
    assert!(why(later().unwrap_err()).starts_with("Iris does not have the text"));
    b.exec("UPDATE message SET tries = 3 WHERE id = 4");
    later().unwrap();
    // Dangerous mail stops nothing, with no text too.
    let h = Later::new("done-no-text-hostile");
    h.mail(1, "dee@contoso.example");
    h.exec("UPDATE message SET understood_at = NULL, tries = 0, hostile = '[\"phishing\"]' WHERE id = 4");
    assert_eq!(done(&h, V, &["m-1"]).unwrap(), Some(true));
}

/// What the conversation never shows does not stop "Done".
#[test]
fn done_needs_no_look_at_what_the_conversation_does_not_show() {
    // Understood, and no source of the conversation: dangerous mail.
    let l = Later::new("done-hostile");
    l.mail(1, "dee@contoso.example");
    l.exec("UPDATE message SET understood_at = 1, hostile = '[\"phishing\"]' WHERE id = 4");
    assert_eq!(done(&l, V, &["m-1"]).unwrap(), Some(true));
    // Dangerous mail that waits for understanding, by each sign of it.
    for (n, sign) in [
        "UPDATE message SET hostile = '[\"phishing\"]' WHERE id = 4",
        "INSERT INTO sender(address, kind) VALUES ('mallory@contoso.example', 'hostile')
           ON CONFLICT(address) DO UPDATE SET kind = 'hostile'",
    ]
    .iter()
    .enumerate()
    {
        let l = Later::new(&format!("done-hostile-waits-{n}"));
        l.mail(1, "mallory@contoso.example");
        l.exec("UPDATE message SET understood_at = NULL, tries = 1 WHERE id = 4");
        assert!(matches!(done(&l, V, &["m-1"]), Err(Error::Conflict(_))));
        l.exec(sign);
        assert_eq!(done(&l, V, &["m-1"]).unwrap(), Some(true), "{sign}");
    }
    // Iris could not read it: the brief says that in its own line.
    let l = Later::new("done-tries");
    l.mail(1, "dee@contoso.example");
    l.exec("UPDATE message SET understood_at = NULL, tries = 3 WHERE id = 4");
    assert_eq!(done(&l, V, &["m-1"]).unwrap(), Some(true));
    // The person threw it away. One that Iris did not read says nothing in the
    // brief. The words of a mail of the conversation are still there.
    let b = Later::new("done-bin");
    b.mail(1, "dee@contoso.example");
    b.exec("UPDATE message SET understood_at = NULL, tries = 0 WHERE id = 4");
    b.exec("INSERT INTO label(id, account_id, provider_id, name, kind) VALUES (98, 1, 'TRASH', 'TRASH', 'system')");
    b.exec("INSERT INTO message_label(message_id, label_id) VALUES (4, 98)");
    let source = "INSERT INTO item_source(item_id, message_id, role) VALUES (1, 4, 'update')";
    let waits = |seen: &[&str]| matches!(done(&b, V, seen), Err(Error::Conflict(_)));
    b.exec(source);
    assert!(waits(&["m-1"]));
    b.exec("DELETE FROM item_source WHERE message_id = 4");
    assert_eq!(done(&b, V, &["m-1"]).unwrap(), Some(true));
    b.exec("DELETE FROM later");
    b.exec(source);
    b.exec("INSERT INTO body(message_id, subject, sender, text) VALUES (4, '', '', 'Hello.')");
    assert_eq!(done(&b, V, &["m-1", "m-4"]).unwrap(), Some(true));
    // The person knows their own mail.
    let o = Later::new("done-own");
    o.mail(1, "owner@example.com");
    o.exec("INSERT INTO label(id, account_id, provider_id, name, kind) VALUES (99, 1, 'SENT', 'SENT', 'system')");
    o.exec("INSERT INTO message_label(message_id, label_id) VALUES (4, 99)");
    assert_eq!(done(&o, V, &["m-1"]).unwrap(), Some(true));
    assert!(!shown(&o.brief(NOW)).contains(&V));
    // A muted conversation does not wait, so there is nothing to end.
    let m = Later::new("done-muted");
    m.exec("UPDATE item SET status = 'muted' WHERE id = 1");
    assert_eq!(done(&m, V, &["m-1"]).unwrap(), Some(false));
    assert_eq!(m.one::<i64>("SELECT count(*) FROM later"), 0);
}

#[test]
fn done_is_for_a_conversation_and_its_day_is_no_day_of_the_person() {
    let l = Later::new("done-ids");
    for (id, seen) in [(C, "m-3"), (P, "m-2"), ("v", "m-1"), (V, "4"), (V, "v-1")] {
        let e = done(&l, id, &[seen]);
        assert!(matches!(e, Err(Error::Query(_))), "{id} {seen}");
    }
    assert_eq!(done(&l, "v-99", &["m-1"]).unwrap(), None);
    for day in ["9999-12-31", "9999-12-30"] {
        assert_eq!(l.set(W, day).is_ok(), day == "9999-12-30", "{day}");
    }
}

/// The page of a sender says that it waits until a day, and still takes an
/// answer. The answer, the remove and the day each end this.
#[test]
fn the_page_of_a_sender_says_that_it_is_away() {
    let l = Later::new("sender-page");
    let page = |now| {
        let d = iris_api::gate::one(&l.store, P, now).unwrap().unwrap();
        (d["answer"].clone(), d["away"].clone())
    };
    let away = (
        json!("waiting"),
        json!({ "until": "2099-11-18", "record": 1 }),
    );
    let here = (json!("waiting"), Value::Null);
    assert_eq!(page(NOW), here);
    set_later(&l.store, P, "2099-11-18", NOW).unwrap();
    assert_eq!(page(NOW), away);
    remove_later(&l.store, P, NOW).unwrap();
    assert_eq!(page(NOW), here);
    set_later(&l.store, P, "2099-11-18", NOW).unwrap();
    assert_eq!(page(NOW).1["record"], json!(2));
    answer(&l.store, P, "accept", NOW).unwrap();
    assert_eq!(page(NOW), (json!("accepted"), Value::Null));
}

/// The invariant: a mail that the person did not see never goes away with its
/// thing, also for a day. Both the row of the brief and the page name what they show.
#[test]
fn later_refuses_what_the_person_did_not_see() {
    let l = Later::new("later-refuse");
    let set = |id: &str, seen: &[&str]| {
        let seen: Vec<String> = seen.iter().map(|m| m.to_string()).collect();
        set_later_if(&l.store, id, TOMORROW, Some(&seen), NOW)
    };
    let refused = |r| matches!(r, Err(Error::Conflict(_)));
    let newest = || {
        let gate = gate_page(&l.store, NOW, false, 50, None).unwrap();
        let of = |s: &&iris_api::gate::GateSender| s.id == P;
        let row = gate.senders.iter().find(of).unwrap().newest.clone();
        let page = iris_api::gate::one(&l.store, P, NOW).unwrap().unwrap();
        assert_eq!(page["newest"], json!(row));
        row.unwrap()
    };
    let saw = newest();
    // A mail of each, that Iris did not read yet: it has no item.
    l.mail(1, "dee@contoso.example");
    l.mail(9, "ana@paypal.com");
    l.exec("UPDATE message SET understood_at = NULL, tries = 0 WHERE id IN (4, 5)");
    l.exec("INSERT INTO body(message_id, subject, sender, text) VALUES (4, '', '', 'Hello.')");
    assert!(refused(set(V, &["m-1"])));
    assert!(refused(set(P, &[&saw])));
    assert!(refused(set(P, &[])));
    assert_eq!(l.one::<i64>("SELECT count(*) FROM later"), 0);
    assert_eq!(newest(), "m-5");
    assert!(set(V, &["m-1", "m-4"]).unwrap().unwrap().record.is_some());
    assert!(set(P, &["m-5"]).unwrap().unwrap().record.is_some());
    // Another thing has no mails to name, and a wrong ID is no mail.
    for (id, seen) in [(CS, "m-1"), (C, "m-1"), (V, "v-1"), (P, "x")] {
        assert!(matches!(set(id, &[seen]), Err(Error::Query(_))), "{id}");
    }
}

#[tokio::test]
async fn done_over_http() {
    let l = Later::new("done-http");
    let s = &l.store;
    for (done, record) in [(true, Some(1)), (false, None)] {
        let (code, b) = call(s, "POST", "/api/items/v-1/done", r#"{"seen":["m-1"]}"#).await;
        let answer = json!({ "id": "v-1", "done": done, "record": record });
        assert_eq!((code, b), (200, answer));
    }
    for (record, code) in [("2", 400), ("1", 200), ("1", 200), ("null", 200)] {
        let body = format!(r#"{{"id":"v-1","record":{record}}}"#);
        let (got, _) = call(s, "POST", "/api/later/remove", &body).await;
        assert_eq!(got, code, "{record}");
    }
    call(s, "POST", "/api/items/v-1/done", r#"{"seen":["m-1"]}"#).await;
    let (code, b) = call(s, "GET", "/api/items/v-1/undo", "").await;
    assert_eq!(
        (code, b),
        (
            200,
            json!({ "entry": null, "away": { "until": null, "record": 2 } })
        )
    );
    for (uri, body, want) in [
        (
            "/api/later",
            r#"{"id":"v-1","until":"2100-01-20","seen":[]}"#,
            409,
        ),
        ("/api/items/v-9/done", r#"{"seen":["m-1"]}"#, 404),
        ("/api/items/v-1/done", r#"{}"#, 400),
        ("/api/items/v-1/done", r#"{"seen":"m-1"}"#, 400),
        (
            "/api/items/v-1/done",
            r#"{"seen":["m-1"],"until":"x"}"#,
            400,
        ),
        ("/api/items/c-2/done", r#"{"seen":["m-3"]}"#, 400),
    ] {
        assert_eq!(call(s, "POST", uri, body).await.0, want, "{uri} {body}");
    }
    let (code, _) = call(s, "POST", "/api/later/remove", r#"{"id":"v-1"}"#).await;
    assert_eq!(code, 200);
    assert!(shown(&l.brief(NOW)).contains(&V));
}

/// Adds a task that you owe from the mail of the conversation [`V`]: `c-4`.
fn task_of_talk(l: &Later) -> &'static str {
    l.item(
        "commitment",
        "open",
        1,
        json!({"direction": "you_owe", "kind": "task", "owner": {"kind": "self"},
               "counterparty": {"kind": "sender", "sender": "p-1",
                                "address": "dee@contoso.example"}}),
    );
    let id: i64 = l.one("SELECT max(id) FROM item");
    assert_eq!(id, 4);
    "c-4"
}

/// Answers `id` as the page of the task does, and gives the ledger entry.
fn answered(l: &Later, id: &str, verb: &str, seen: &[&str]) -> String {
    let body = iris_api::VerbBody {
        date: (verb == "defer").then(|| TOMORROW.into()),
        seen: Some(seen.iter().map(|m| m.to_string()).collect()),
        ..Default::default()
    };
    let doc = iris_api::apply_verb(&l.store, id, verb, &body, NOW)
        .unwrap()
        .unwrap();
    doc["entry"].as_str().unwrap().into()
}

/// The invariant: a task that you owe and the conversation of its mail are one
/// row of the brief, so one answer ends both, and each way to undo the answer
/// brings back both.
#[test]
fn an_answer_to_a_task_ends_its_conversation_and_undo_brings_back_both() {
    for verb in ["close", "decline", "defer"] {
        for way in ["item", "ledger", "talk", "record", "later"] {
            if way == "later" && verb != "defer" {
                continue;
            }
            let l = Later::new(&format!("pair-{verb}-{way}"));
            let s = &l.store;
            let task = task_of_talk(&l);
            let talk = || shown(&l.brief(NOW)).contains(&V);
            assert!(talk());
            let entry = answered(&l, task, verb, &["m-1"]);
            assert!(!talk(), "{verb}");
            // One press is one decision, and one thing in Later at most.
            let page = iris_api::decisions(s, NOW + HOUR, 50, None).unwrap();
            assert!(
                serde_json::to_value(&page).unwrap()["decisions"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|d| !d.to_string().contains("\"v-1\"")),
                "{page:?}"
            );
            let later: &[&str] = if verb == "defer" { &[task] } else { &[] };
            assert_eq!(things(&l.brief(NOW)), later);
            // The other conversations and tasks stay.
            assert_eq!(l.one::<i64>("SELECT count(*) FROM later"), 1);
            let item = |id: &str| iris_api::item(s, id).unwrap().unwrap()["status"].clone();
            match way {
                "item" => {
                    let undo = iris_api::Undo { entry: Some(entry) };
                    let doc = iris_api::undo_decision(s, task, &undo, NOW).unwrap();
                    assert_eq!(doc.unwrap()["status"], "open");
                }
                "ledger" => {
                    iris_api::undo_entry(s, &entry, None, NOW).unwrap().unwrap();
                    iris_apply::apply_states(s).unwrap();
                }
                // The page of the conversation, also with the record that it shows.
                "talk" => assert!(remove_later(s, V, NOW).unwrap()),
                "record" => {
                    let away = iris_api::last_decision(s, V, NOW).unwrap().unwrap().away;
                    assert!(take_back(s, V, away.unwrap().record, NOW).unwrap());
                }
                _ => assert!(remove_later(s, task, NOW).unwrap()),
            }
            assert_eq!(item(task), "open", "{verb} {way}");
            assert!(talk(), "{verb} {way}");
            assert_eq!(l.one::<i64>("SELECT back FROM later"), 1);
        }
    }
}

/// The answer to the task never fails because of the conversation. The
/// conversation stays when it has a mail that the person did not see, when the
/// person set it aside before, and when the request has no `seen`.
#[test]
fn an_answer_to_a_task_leaves_a_conversation_with_news() {
    let l = Later::new("pair-news");
    let task = task_of_talk(&l);
    l.mail(1, "dee@contoso.example");
    l.exec("UPDATE message SET understood_at = NULL, tries = 1 WHERE id = 4");
    answered(&l, task, "close", &["m-1"]);
    assert!(shown(&l.brief(NOW)).contains(&V));
    assert_eq!(l.one::<i64>("SELECT count(*) FROM later"), 0);

    let l = Later::new("pair-aside");
    let task = task_of_talk(&l);
    l.set(V, TOMORROW).unwrap().unwrap();
    let entry = answered(&l, task, "close", &["m-1"]);
    assert_eq!(things(&l.brief(NOW)), [V]);
    // Undo of the task does not touch what the person set aside.
    let undo = iris_api::Undo { entry: Some(entry) };
    iris_api::undo_decision(&l.store, task, &undo, NOW).unwrap();
    assert_eq!(things(&l.brief(NOW)), [V]);

    let l = Later::new("pair-no-seen");
    let task = task_of_talk(&l);
    let body = iris_api::VerbBody::default();
    iris_api::apply_verb(&l.store, task, "close", &body, NOW)
        .unwrap()
        .unwrap();
    assert!(shown(&l.brief(NOW)).contains(&V));
    // A list that is not of mails is a fault of the request, and nothing changes.
    let l = Later::new("pair-bad-seen");
    let task = task_of_talk(&l);
    let body = iris_api::VerbBody {
        seen: Some(vec!["v-1".into()]),
        ..Default::default()
    };
    let e = iris_api::apply_verb(&l.store, task, "close", &body, NOW);
    assert!(matches!(e, Err(Error::Query(_))));
    assert_eq!(l.one::<i64>("SELECT count(*) FROM changeset"), 1);
}

/// When the task changed after the answer, the answer stands. The conversation
/// still comes back alone, because nothing else hides it.
#[test]
fn a_conversation_comes_back_alone_when_its_task_changed_after_the_answer() {
    let l = Later::new("pair-changed");
    let task = task_of_talk(&l);
    answered(&l, task, "close", &["m-1"]);
    l.exec("UPDATE item SET status = 'cancelled' WHERE id = 4");
    assert!(remove_later(&l.store, V, NOW).unwrap());
    assert!(shown(&l.brief(NOW)).contains(&V));
    let item = iris_api::item(&l.store, task).unwrap().unwrap();
    assert_eq!(item["status"], "cancelled");
}

/// The same `defer` again writes nothing, also when only the second request
/// names the mails that the person saw.
#[test]
fn the_same_defer_again_leaves_the_conversation() {
    let l = Later::new("pair-retry");
    let task = task_of_talk(&l);
    let body = iris_api::VerbBody {
        date: Some(TOMORROW.into()),
        ..Default::default()
    };
    let first = iris_api::apply_verb(&l.store, task, "defer", &body, NOW)
        .unwrap()
        .unwrap();
    assert_eq!(answered(&l, task, "defer", &["m-1"]), first["entry"]);
    assert!(shown(&l.brief(NOW)).contains(&V));
    assert_eq!(l.one::<i64>("SELECT count(*) FROM later"), 0);
}

/// A mail with two tasks: the brief shows the conversation with the one that
/// waits. So the answer to the first leaves it, and the answer to the last ends
/// it, in each order and also when the other one is set aside or gone.
#[test]
fn a_conversation_ends_with_the_last_task_of_its_mail() {
    for (n, first) in ["close", "decline", "defer"].into_iter().enumerate() {
        let l = Later::new(&format!("pair-two-{first}"));
        let one = task_of_talk(&l);
        l.item(
            "commitment",
            "open",
            1,
            json!({"direction": "you_owe", "kind": "task", "owner": {"kind": "self"},
                   "counterparty": {"kind": "sender", "sender": "p-1",
                                    "address": "dee@contoso.example"}}),
        );
        let (a, b) = if n == 1 { ("c-5", one) } else { (one, "c-5") };
        answered(&l, a, first, &["m-1"]);
        let now = l.brief(NOW);
        let waits = now.you_owe.items.iter().any(|i| i["id"] == b);
        assert!(shown(&now).contains(&V) && waits, "{first}");
        assert_eq!(l.one::<i64>("SELECT count(*) FROM later"), 0);
        answered(&l, b, "close", &["m-1"]);
        assert!(!shown(&l.brief(NOW)).contains(&V), "{first}");
    }
}

/// A task that others owe you is a row of its own, and its conversation too.
#[test]
fn an_answer_to_what_others_owe_leaves_the_conversation() {
    let l = Later::new("pair-owed");
    let task = task_of_talk(&l);
    l.exec("UPDATE item SET doc = json_set(doc, '$.direction', 'owed_to_you') WHERE id = 4");
    answered(&l, task, "close", &["m-1"]);
    assert!(shown(&l.brief(NOW)).contains(&V));
}

/// A new mail after the answer brings the conversation back. The undo of the
/// task then changes only the task.
#[test]
fn a_new_mail_after_the_answer_brings_the_conversation_back() {
    let l = Later::new("pair-new-mail");
    let task = task_of_talk(&l);
    let entry = answered(&l, task, "close", &["m-1"]);
    l.mail(1, "dee@contoso.example");
    assert!(shown(&l.brief(NOW)).contains(&V));
    let undo = iris_api::Undo { entry: Some(entry) };
    iris_api::undo_decision(&l.store, task, &undo, NOW)
        .unwrap()
        .unwrap();
    assert!(shown(&l.brief(NOW)).contains(&V));
}

/// Each list with a kind of Later says itself what is set aside, so a client knows it
/// also when it has no answer of the brief (issue 1345). The notice of a job says it too.
#[tokio::test]
async fn each_list_says_what_is_set_aside() {
    const DAY: &str = "2100-01-20";
    let l = Later::new("lists");
    let marks = || async {
        let get = |uri: &'static str| {
            let s = l.store.clone();
            async move { call(&s, "GET", uri, "").await.1 }
        };
        let jobs = get("/api/jobs?state=needs_you").await;
        let notices = get("/api/notices").await;
        [
            (G, get("/api/matters").await["away"][G].clone()),
            (CS, get("/api/changesets").await["away"][CS].clone()),
            (J, jobs["away"][J].clone()),
            (J, notices["notices"][0]["away"].clone()),
            (RP, get("/api/policy").await["proposals"][0]["away"].clone()),
            (W, get("/api/watches").await[0]["away"].clone()),
        ]
    };
    assert!(marks().await.iter().all(|(_, day)| day.is_null()));
    for id in [G, CS, J, RP, W] {
        let body = json!({ "id": id, "until": DAY }).to_string();
        assert_eq!(
            call(&l.store, "POST", "/api/later", &body).await.0,
            200,
            "{id}"
        );
        for (of, day) in marks().await {
            assert_eq!(day == DAY, of == id, "{id} in the list of {of}");
        }
        let body = json!({ "id": id }).to_string();
        assert_eq!(
            call(&l.store, "POST", "/api/later/remove", &body).await.0,
            200
        );
    }
    assert!(marks().await.iter().all(|(_, day)| day.is_null()));
}

/// The notice of a job has the question that the job asks now, also after a newer one.
#[tokio::test]
async fn the_notice_of_a_job_has_its_question() {
    let l = Later::new("asks");
    let asks = || async { call(&l.store, "GET", "/api/notices", "").await.1["notices"].clone() };
    let first = asks().await;
    assert_eq!(first.as_array().unwrap().len(), 1, "{first}");
    assert_eq!(first[0]["asks"]["question"], "Which hotel?");
    let jobs = call(&l.store, "GET", "/api/jobs?state=needs_you", "")
        .await
        .1;
    assert_eq!(first[0]["asks"], jobs["jobs"][0], "the same document");
    iris_job::answer(&l.store, 1, "The first.", None, NOW).unwrap();
    assert_eq!(asks().await, json!([]));
    iris_job::ask(&l.store, 1, "And the flight?", None, NOW + 1).unwrap();
    let next = asks().await;
    assert_eq!(next.as_array().unwrap().len(), 1);
    assert_eq!(next[0]["asks"]["question"], "And the flight?");
    assert_ne!(next[0]["asks"]["updated"], first[0]["asks"]["updated"]);
}

/// `waits` of the brief counts each row one time (issue 1257): a conversation, a notice or a
/// watch adds a row only when its thread has none.
#[test]
fn the_brief_counts_one_row_for_each_thread() {
    let l = Later::new("waits");
    let waits = || l.brief(NOW).waits;
    // The documents of `things` name the thread of one mail for all of them.
    l.exec("UPDATE item SET doc = json_set(doc, '$.sources[0].thread', 't-' || (
              SELECT m.thread_id FROM item_source s JOIN message m ON m.id = s.message_id WHERE s.item_id = item.id))");
    let notice = |message: i64| {
        l.exec(&format!(
            "INSERT INTO notice(message_id, rule, rule_name, policy_version, title, text, created_at)
             VALUES ({message}, 7, 'Clinic', 1, 'Dr Lee', 'Results', 0)"
        ))
    };
    // The task, the new sender and the conversation. The watch found the mail of the task.
    assert_eq!(waits(), 3);
    // A mail of the conversation changed the task and the item of the new sender. Their
    // threads are the ones that made them, so the conversation keeps its row.
    for made_by in [2, 3] {
        l.exec(&format!(
            "UPDATE item SET doc = json_insert(doc, '$.sources[#]',
                 json('{{\"message\":\"m-1\",\"thread\":\"t-1\",\"role\":\"update\",\"quote\":\"q\"}}'))
              WHERE form = 'commitment' AND id IN
                (SELECT item_id FROM item_source WHERE message_id = {made_by} AND role = 'origin')"
        ));
        assert_eq!(waits(), 3, "the item of mail {made_by} changed");
    }
    for (message, row) in [(1, "conversation"), (2, "new sender"), (3, "task")] {
        notice(message);
        assert_eq!(waits(), 3, "a notice of the mail of the {row}");
    }
    // A mail of its own is a new row, and a watch that finds the same mail is none.
    l.mail(4, "dee@contoso.example");
    notice(4);
    assert_eq!(waits(), 4);
    l.store.add_watch("four", NOW).unwrap();
    l.exec("UPDATE watch SET message_id = 4, arrived_at = 5 WHERE id = 2");
    assert_eq!(waits(), 4);
    // Another mail of that thread is one more row, because no conversation holds the two.
    l.mail(4, "dee@contoso.example");
    notice(5);
    assert_eq!(waits(), 5);
    // A task in the thread of the conversation takes its row.
    l.exec("UPDATE item SET doc = json_set(doc, '$.sources[0].thread', 't-1') WHERE id = 2");
    assert_eq!(
        waits(),
        4 + 1,
        "the mail of the watch and the notice 3 stands alone now"
    );
    // The mail of a notice that left the mailbox has its own row.
    l.exec("UPDATE message SET gone_at = 1 WHERE id = 5");
    assert_eq!(waits(), 5);
    // What the person did or set aside has no row.
    l.exec("UPDATE notice SET done_at = 1 WHERE message_id = 5");
    assert_eq!(waits(), 4);
    // The answers of the notice and of the watch name no mail when it is gone, so
    // a client cannot know that both had the same one: each is a row.
    l.exec("UPDATE message SET gone_at = 1 WHERE id = 4");
    assert_eq!(waits(), 5);
    let watches = watches(&l.store).unwrap();
    assert_eq!(watches.iter().filter(|w| w.message.is_none()).count(), 1);
    let news = notices(&l.store, 9, None).unwrap().notices;
    let gone = |n: &&Notice| n.job.is_none() && n.message.is_none();
    assert_eq!(news.iter().filter(gone).count(), 1);
    l.exec("UPDATE message SET gone_at = NULL WHERE id = 4");
    l.set(P, TOMORROW).unwrap().unwrap();
    assert_eq!(waits(), 4, "the notice of the mail of the sender stays");
    l.exec("UPDATE notice SET done_at = 1 WHERE message_id IS NOT NULL");
    assert_eq!(waits(), 3, "the task, and a watch for each of two mails");
    for watch in ["w-1", "w-2"] {
        l.set(watch, TOMORROW).unwrap().unwrap();
    }
    assert_eq!(waits(), 1);
}
