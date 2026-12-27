//! Tests of the list of what the person decided (card R6-41,
//! docs/specs/2026-12-25-later-and-decisions.md).

use iris_api::gate::answer;
use iris_api::{decisions, remove_watch, Decided};
use serde_json::{json, Value};

mod things;
use things::*;

fn list(l: &Later) -> Vec<Decided> {
    decisions(&l.store, NOW, 200, None).unwrap().decisions
}

/// (kind, decision, id, undone, the path of the undo) of the newest one.
fn newest(l: &Later) -> (String, String, String, bool, String) {
    short(&list(l)[0])
}

fn short(d: &Decided) -> (String, String, String, bool, String) {
    (
        d.kind.into(),
        d.decision.clone(),
        d.id.clone().unwrap_or_default(),
        d.undone,
        d.undo.as_ref().map(|u| u.path.clone()).unwrap_or_default(),
    )
}

fn row(
    kind: &str,
    decision: &str,
    id: &str,
    undone: bool,
    undo: &str,
) -> (String, String, String, bool, String) {
    (kind.into(), decision.into(), id.into(), undone, undo.into())
}

/// Sends the undo of the newest decision to the API, as the client does.
async fn undo(l: &Later) {
    let u = list(l).remove(0).undo.unwrap();
    let body = u.body.map_or(String::new(), |b| b.to_string());
    let (code, answer) = call(&l.store, "POST", &u.path, &body).await;
    assert_eq!(code, 200, "{} {answer}", u.path);
}

/// The verb of the client on an item, at the time of the computer.
async fn verb(l: &Later, id: &str, verb: &str, body: Value) {
    let (code, answer) = call(
        &l.store,
        "POST",
        &format!("/api/items/{id}/{verb}"),
        &body.to_string(),
    )
    .await;
    assert_eq!(code, 200, "{answer}");
}

#[tokio::test]
async fn nothing_is_decided_at_the_start() {
    let l = Later::new("dec-none");
    let (code, page) = call(&l.store, "GET", "/api/decisions", "").await;
    assert_eq!((code, page), (200, json!({"decisions": [], "next": null})));
    for bad in ["limit=0", "limit=201", "after=x", "after="] {
        let (code, _) = call(&l.store, "GET", &format!("/api/decisions?{bad}"), "").await;
        assert_eq!(code, 400, "{bad}");
    }
}

/// A state verb: the undo is the undo of its ledger entry.
#[tokio::test]
async fn a_verb_of_an_item() {
    let l = Later::new("dec-item");
    verb(&l, C, "close", json!({})).await;
    let d = list(&l).remove(0);
    assert_eq!(
        short(&d),
        row("item", "close", C, false, "/api/ledger/l-1/undo")
    );
    assert_eq!((d.title.as_deref(), d.count), (Some("commitment 3"), 1));
    undo(&l).await;
    // The entry has its name also with no way back: while the undo waits,
    // and after it.
    let entry = |d: &Decided| (d.entry.clone(), d.undo.is_none());
    assert_eq!(entry(&list(&l)[0]), (Some("l-1".into()), true));
    iris_apply::apply_states(&l.store).unwrap();
    assert_eq!(entry(&list(&l)[0]), (Some("l-1".into()), true));
    // The undo is no decision of its own.
    assert_eq!(list(&l).len(), 1);
    assert_eq!(newest(&l), row("item", "close", C, true, ""));

    verb(&l, C, "defer", json!({"date": TOMORROW})).await;
    assert_eq!(list(&l)[0].until.as_deref(), Some(TOMORROW));
    l.exec("UPDATE message SET hostile = '[\"phishing\"]'");
    assert_eq!(list(&l)[0].title, None);
}

/// Each answer to a sender has its own record. Only the newest one can be
/// taken back, and an answer that changes nothing has no record.
#[tokio::test]
async fn the_answers_to_a_sender() {
    let l = Later::new("dec-sender");
    let path = "/api/senders/p-2/reopen?decision=1";
    for at in [1, 2] {
        answer(&l.store, P, "decline", NOW + at).unwrap().unwrap();
    }
    assert_eq!(newest(&l), row("sender", "decline", P, false, path));
    assert_eq!(list(&l).len(), 1);
    // An accept from the list of the ignored senders replaces the decline.
    answer(&l.store, P, "accept", NOW + 3).unwrap().unwrap();
    let all = list(&l);
    let next = "/api/senders/p-2/reopen?decision=2";
    assert_eq!(short(&all[0]), row("sender", "accept", P, false, next));
    assert_eq!(short(&all[1]), row("sender", "decline", P, false, ""));
    assert_eq!(all[0].title.as_deref(), Some("Ana@paypal.com"));
    undo(&l).await;
    answer(&l.store, P, "reopen", NOW + 9).unwrap().unwrap();
    let all: Vec<_> = list(&l).iter().map(short).collect();
    assert_eq!(all.len(), 3);
    assert!(all.contains(&row("sender", "reopen", P, false, "")));
    assert!(all.contains(&row("sender", "accept", P, true, "")));
}

/// No decision shows the title of an item whose mail is hostile, also when the
/// person pinned the item, so it stays: a verb and a thing set aside.
#[tokio::test]
async fn hostile_mail_shows_no_title() {
    let l = Later::new("dec-hostile");
    l.set(V, TOMORROW).unwrap().unwrap();
    verb(&l, C, "close", json!({})).await;
    let titles = || -> Vec<(&str, bool)> {
        let all = list(&l);
        all.iter().map(|d| (d.kind, d.title.is_some())).collect()
    };
    let mut before = titles();
    before.sort();
    assert_eq!(before, [("item", true), ("later", true)]);
    l.exec("UPDATE message SET hostile = '[\"phishing\"]'");
    let mut after = titles();
    after.sort();
    assert_eq!(after, [("item", false), ("later", false)]);
}

/// Denies each action of `cs-1` as the review does. Gives their count.
async fn deny(l: &Later) -> i64 {
    let (_, doc) = call(&l.store, "GET", "/api/changesets/cs-1", "").await;
    let actions: Vec<Value> = doc["actions"].as_array().unwrap().iter()
        .filter(|a| a["revision"] == doc["revision"])
        .map(|a| json!({"revision": doc["revision"], "n": a["n"], "hash": a["hash"], "approve": false}))
        .collect();
    let body = json!({ "actions": actions }).to_string();
    let (code, doc) = call(&l.store, "POST", "/api/changesets/cs-1/decide", &body).await;
    assert_eq!(code, 200, "{doc}");
    actions.len() as i64
}

const REOPEN: &str = "/api/changesets/cs-1/reopen";

/// A "no" to the actions of a change is one decision, and it goes back to the
/// review: nothing is approved, and the measure forgets it.
#[tokio::test]
async fn a_no_to_a_change_goes_back_to_the_review() {
    let l = Later::new("dec-change");
    let count = deny(&l).await;
    let d = list(&l).remove(0);
    assert_eq!(short(&d), row("change", "deny", CS, false, REOPEN));
    assert_eq!((d.title.as_deref(), d.count), (Some("Old news."), count));
    let first = d.undo.unwrap().body.unwrap().to_string();
    let states = "SELECT group_concat(state || ' ' || decided_by) FROM changeset_action";
    undo(&l).await;
    assert_eq!(l.one::<String>(states), "in_review engine");
    assert_eq!(l.one::<String>("SELECT state FROM changeset"), "open");
    assert_eq!(l.one::<i64>("SELECT count(*) FROM person_decision"), 0);
    assert!(list(&l).iter().all(|d| d.kind != "change"));
    // The same press again, and a press for the old "no" after a new one.
    let (code, _) = call(&l.store, "POST", REOPEN, &first).await;
    assert_eq!(code, 409);
    l.exec("UPDATE changeset_action SET state = 'denied', decided_by = 'person', decided_at = 7");
    let (code, _) = call(&l.store, "POST", REOPEN, &first).await;
    assert_eq!(code, 409);
    assert_eq!(l.one::<String>(states), "denied person");
}

/// `undo` is `null`, and the call is a 409, when the change cannot go back.
#[tokio::test]
async fn a_no_that_cannot_go_back() {
    let cases = [
        (
            "draft",
            "UPDATE changeset SET revision = 2, submitted_at = NULL",
        ),
        (
            "withdrawn",
            "UPDATE changeset SET state = 'withdrawn', withdrawn_by = 'author'",
        ),
        ("expired", "UPDATE sender SET kind = kind"),
    ];
    for (name, sql) in cases {
        let l = Later::new(&format!("dec-no-{name}"));
        deny(&l).await;
        let body = list(&l)[0].undo.as_ref().unwrap().body.clone().unwrap();
        let now = if name == "expired" {
            NOW + 14 * DAY
        } else {
            NOW
        };
        l.exec(sql);
        let d = decisions(&l.store, now, 200, None).unwrap().decisions;
        let d = d.iter().find(|d| d.decision == "deny").unwrap();
        assert_eq!(d.undo, None, "{name}");
        if name != "expired" {
            let (code, doc) = call(&l.store, "POST", REOPEN, &body.to_string()).await;
            assert_eq!(code, 409, "{name} {doc}");
        }
        assert_eq!(
            l.one::<String>("SELECT state FROM changeset_action"),
            "denied"
        );
    }
}

/// All of this comes in one millisecond. The way back of an older answer
/// still never takes back a newer answer or an edit.
#[tokio::test]
async fn two_answers_in_one_millisecond_are_two_decisions() {
    let l = Later::new("dec-one-ms");
    let no = [iris_api::Decision {
        revision: 1,
        n: 1,
        approve: false,
        hash: None,
    }];
    let at = |l: &Later| l.one::<i64>("SELECT decided_at FROM changeset_action");
    iris_api::decide(&l.store, 1, &no, NOW).unwrap();
    let first = at(&l);
    iris_api::reopen(&l.store, 1, first, NOW).unwrap();
    iris_api::decide(&l.store, 1, &no, NOW).unwrap();
    assert!(iris_api::reopen(&l.store, 1, first, NOW).is_err());
    iris_api::reopen(&l.store, 1, at(&l), NOW).unwrap();

    iris_matters::confirm(&l.store, 1, "Lease", &[1, 2], NOW).unwrap();
    let e = iris_matters::Edit {
        title: Some("My lease".into()),
        ..Default::default()
    };
    iris_matters::edit(&l.store, 1, &e, NOW).unwrap();
    let decision = l.one::<i64>("SELECT max(id) FROM matter_decision");
    assert!(iris_matters::reopen(&l.store, 1, decision, NOW).is_err());
    assert_eq!(l.one::<String>("SELECT status FROM matter"), "confirmed");
}

/// The way back of an answer gives each member of the proposal, or it is not
/// there. An understanding pass can delete a member that the person left out.
/// An answer from before migration 87 has no record of its members.
#[tokio::test]
async fn a_topic_with_a_lost_member_does_not_go_back() {
    for (name, lose) in [
        (
            "member",
            "DELETE FROM item WHERE id = (SELECT max(id) FROM item)",
        ),
        (
            "gone",
            "UPDATE item SET status = 'gone' WHERE id = (SELECT max(id) FROM item)",
        ),
        ("record", "DELETE FROM matter_answer"),
    ] {
        for accept in [true, false] {
            let l = Later::new(&format!("dec-lost-{name}-{accept}"));
            l.exec(
                "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
                 SELECT form, account_id, status, doc, 0, 0 FROM item WHERE id = 1",
            );
            l.exec("DROP TRIGGER matter_item_insert");
            l.exec(
                "INSERT INTO matter_item(matter_id, item_id, kept) SELECT 1, max(id), 1 FROM item",
            );
            if accept {
                iris_matters::confirm(&l.store, 1, "Lease", &[1, 2], NOW).unwrap();
            } else {
                iris_matters::decline(&l.store, 1, NOW).unwrap();
            }
            let decision = l.one::<i64>("SELECT max(id) FROM matter_decision");
            assert!(list(&l)[0].undo.is_some(), "{name} {accept}");
            l.exec(lose);
            assert_eq!(list(&l)[0].undo, None, "{name} {accept}");
            assert!(iris_matters::reopen(&l.store, 1, decision, NOW).is_err());
            assert_eq!(l.one::<i64>("SELECT count(*) FROM matter_decision"), 1);
        }
    }
}

/// The withdraw of the person has its time. The withdraw of the author, and
/// one with no time, are not in the list.
#[tokio::test]
async fn a_withdraw_is_a_decision_with_its_time() {
    let l = Later::new("dec-withdraw");
    let (code, doc) = call(&l.store, "POST", "/api/changesets/cs-1/withdraw", "").await;
    assert_eq!(code, 200, "{doc}");
    let d = list(&l).remove(0);
    assert_eq!(short(&d), row("change", "withdraw", CS, false, ""));
    assert_eq!((d.title.as_deref(), d.count), (Some("Old news."), 1));
    let at: i64 = l.one("SELECT at FROM changeset_withdrawal");
    assert_eq!(at, l.one::<i64>("SELECT decided_at FROM changeset_action"));
    // A withdraw after the "no" cancels nothing, and it is a decision too.
    let l = Later::new("dec-withdraw-closed");
    deny(&l).await;
    let (code, doc) = call(&l.store, "POST", "/api/changesets/cs-1/withdraw", "").await;
    assert_eq!(code, 200, "{doc}");
    let all = list(&l);
    let d = all.iter().find(|d| d.decision == "withdraw").unwrap();
    assert_eq!(d.count, 0);
    let l = Later::new("dec-withdraw-author");
    iris_changeset::withdraw(&l.store, 1, Some(&agent())).unwrap();
    assert!(list(&l).is_empty());
}

/// An answer to a topic goes back to the proposal, with each member.
#[tokio::test]
async fn an_answer_to_a_topic_goes_back_to_the_proposal() {
    let l = Later::new("dec-topic-back");
    let path = "/api/matters/g-1/reopen";
    let kept = "SELECT group_concat(item_id || ':' || kept) FROM matter_item";
    let confirm = json!({ "title": "My lease", "items": ["v-1"] }).to_string();
    for (verb, body, decision) in [("decline", "", "decline"), ("confirm", &*confirm, "accept")] {
        let url = format!("/api/matters/g-1/{verb}");
        let (code, doc) = call(&l.store, "POST", &url, body).await;
        assert_eq!(code, 200, "{doc}");
        assert_eq!(newest(&l), row("topic", decision, G, false, path));
        let old = list(&l)[0].undo.as_ref().unwrap().body.clone().unwrap();
        undo(&l).await;
        assert_eq!(l.one::<String>("SELECT status FROM matter"), "proposed");
        assert_eq!(l.one::<String>(kept), "1:1,2:1");
        assert!(list(&l).is_empty());
        // The way back of an answer never takes back the next one.
        call(&l.store, "POST", &url, body).await;
        let (code, _) = call(&l.store, "POST", path, &old.to_string()).await;
        assert_eq!(code, 409);
        undo(&l).await;
    }
    // A member is in another topic now: the proposal cannot come back.
    call(&l.store, "POST", "/api/matters/g-1/decline", "").await;
    let body = json!({ "title": "Other", "items": ["v-1"] }).to_string();
    let (code, doc) = call(&l.store, "POST", "/api/matters", &body).await;
    assert_eq!(code, 201, "{doc}");
    assert_eq!(newest(&l), row("topic", "decline", G, false, ""));
}

#[tokio::test]
async fn the_answers_to_a_topic_and_a_rule() {
    let l = Later::new("dec-topic");
    let (code, doc) = call(&l.store, "POST", "/api/matters/g-1/decline", "").await;
    assert_eq!(code, 200, "{doc}");
    let back = "/api/matters/g-1/reopen";
    assert_eq!(newest(&l), row("topic", "decline", G, false, back));
    assert_eq!(list(&l)[0].title.as_deref(), Some("Lease"));

    // The person confirms a file with the rule: the same record as an accept.
    let file = r#"version = 0
mode = "observe"

[[rule]]
id = 1
name = "Shop"
effect = "hide"
when = { sender = "news@shop.example", form = "feed" }
by = "proposal"
added = 2026-11-17
"#;
    std::fs::write(l.dir.join(iris_policy::FILE), file).unwrap();
    let body = json!({ "sha256": iris_policy::sha256_hex(file) }).to_string();
    let (code, doc) = call(&l.store, "POST", "/api/policy/confirm", &body).await;
    assert_eq!(code, 200, "{doc}");
    let rule = |l: &Later| list(l).into_iter().find(|d| d.kind == "rule").unwrap();
    let d = rule(&l);
    assert_eq!(
        short(&d),
        row("rule", "accept", RP, false, "/api/policy/remove")
    );
    assert_eq!(
        d.title.as_deref(),
        Some("Hide feed items from news@shop.example")
    );
    // While the file differs from the active policy, the remove refuses.
    let path = l.dir.join(iris_policy::FILE);
    std::fs::write(&path, format!("{file}# mine\n")).unwrap();
    let shut = rule(&l);
    assert_eq!(short(&shut), row("rule", "accept", RP, false, ""));
    // The rule has its number also with no way back.
    assert_eq!((d.rule, shut.rule), (Some(1), Some(1)));
    std::fs::write(&path, file).unwrap();
    // The list has the topic and the rule: send the undo of the rule.
    let u = d.undo.unwrap();
    let (code, doc) = call(&l.store, "POST", &u.path, &u.body.unwrap().to_string()).await;
    assert_eq!(code, 200, "{doc}");
    let gone = rule(&l);
    assert_eq!(short(&gone), row("rule", "accept", RP, true, ""));
    assert_eq!((gone.rule, gone.entry), (None, None));
}

/// The accept of a topic stays in the list with its time after an edit and
/// after the delete of the topic, with one member or with more.
#[tokio::test]
async fn an_accepted_topic_stays_in_the_list_after_its_delete() {
    for keep in [json!(["v-1"]), json!(["v-1", "c-2"])] {
        let l = Later::new(&format!("dec-topic-{}", keep.as_array().unwrap().len()));
        let post = |path: &'static str, body: Value| {
            let s = l.store.clone();
            async move {
                let (code, doc) = call(&s, "POST", path, &body.to_string()).await;
                assert!(code < 300, "{path} {doc}");
            }
        };
        let confirm = json!({ "title": "Lease", "items": keep });
        post("/api/matters/g-1/confirm", confirm).await;
        let first = list(&l).remove(0);
        let back = "/api/matters/g-1/reopen";
        assert_eq!(short(&first), row("topic", "accept", G, false, back));
        std::thread::sleep(std::time::Duration::from_millis(2));
        post("/api/matters/g-1/edit", json!({ "title": "My lease" })).await;
        // The person worked on the topic, so it does not go back.
        assert_eq!(newest(&l), row("topic", "accept", G, false, ""));
        if keep.as_array().unwrap().len() == 1 {
            l.exec("DELETE FROM item WHERE id = 2");
        }
        post("/api/matters/g-1/delete", json!({})).await;
        let all = list(&l);
        assert_eq!(all.len(), 1);
        let d = &all[0];
        assert_eq!(
            (d.decision.as_str(), d.undone, &d.at),
            ("accept", true, &first.at)
        );
        // The row of a topic with one member goes, with its title.
        assert_eq!(d.title.is_some(), d.id.is_some());
    }
}

/// The pattern of the test row is not in the decisions of the store, so the
/// row goes, as after a refresh. `iris-policy` tests a pattern that stands.
#[tokio::test]
async fn a_dismissed_rule_can_be_proposed_again() {
    let l = Later::new("dec-dismiss");
    let (code, doc) = call(&l.store, "POST", "/api/policy/dismiss", r#"{"id": 1}"#).await;
    assert_eq!(code, 200, "{doc}");
    let path = "/api/policy/reopen";
    assert_eq!(newest(&l), row("rule", "dismiss", RP, false, path));
    // The time is in milliseconds, as for the others.
    assert!(list(&l)[0].at.starts_with("20"), "{}", list(&l)[0].at);
    let body = json!({ "id": 1, "decision": 3 }).to_string();
    let (code, _) = call(&l.store, "POST", path, &body).await;
    assert_eq!(code, 409);
    undo(&l).await;
    assert!(list(&l).is_empty());
}

/// A watch that the person closed comes back with its text and its mail.
#[tokio::test]
async fn a_closed_watch_comes_back() {
    let l = Later::new("dec-watch");
    let (_, before) = call(&l.store, "GET", "/api/watches", "").await;
    for (mail, code) in [("m-999", 409), ("w-1", 400)] {
        let uri = format!("/api/watches/w-1/remove?mail={mail}");
        assert_eq!(call(&l.store, "POST", &uri, "").await.0, code, "{mail}");
    }
    let mail = before[0]["message"]["id"].as_str().unwrap();
    let uri = format!("/api/watches/w-1/remove?mail={mail}");
    let removed = call(&l.store, "POST", &uri, "").await;
    assert_eq!(removed, (200, json!({ "removed": W, "ended": [W] })));
    assert_eq!(call(&l.store, "GET", "/api/watches", "").await.1, json!([]));
    assert_eq!(
        newest(&l),
        row("watch", "close", W, false, "/api/watches/w-1/restore")
    );
    undo(&l).await;
    assert_eq!(call(&l.store, "GET", "/api/watches", "").await.1, before);
    assert!(list(&l).is_empty());
    let restore = |id: &'static str| call(&l.store, "POST", id, "");
    assert_eq!(restore("/api/watches/w-9/restore").await.0, 404);
    assert_eq!(restore("/api/watches/v-1/restore").await.0, 400);

    // 100 watches wait: a waiting watch cannot come back.
    l.exec("UPDATE watch SET message_id = NULL, arrived_at = NULL");
    remove_watch(&l.store, W, Some(NOW)).unwrap();
    for n in 0..100 {
        l.store.add_watch(&format!("word{n}"), NOW).unwrap();
    }
    assert_eq!(restore("/api/watches/w-1/restore").await.0, 409);
    assert_eq!(list(&l)[0].undo, None);
    // One waits less: the list gives the way back, and it works.
    l.store.remove_watch(2, None).unwrap();
    undo(&l).await;
    assert!(list(&l).is_empty());
}

/// An agent can call the tool `watch_remove`: no decision of the person.
#[test]
fn only_the_person_removes_with_a_record() {
    let l = Later::new("dec-agent");
    assert_eq!(remove_watch(&l.store, W, None).unwrap(), [W]);
    assert!(list(&l).is_empty());
    assert_eq!(l.one::<i64>("SELECT count(*) FROM watch"), 0);
}

/// A watch that is away, then removed, comes back in the brief.
#[test]
fn a_removed_watch_is_not_in_later_after_the_way_back() {
    let l = Later::new("dec-watch-later");
    l.set(W, TOMORROW).unwrap().unwrap();
    remove_watch(&l.store, W, Some(NOW)).unwrap();
    iris_api::restore_watch(&l.store, W).unwrap();
    assert!(l.brief(NOW).later.away.is_empty());
}

#[tokio::test]
async fn a_thing_set_aside() {
    let l = Later::new("dec-later");
    l.set(V, TOMORROW).unwrap().unwrap();
    let d = list(&l).remove(0);
    assert_eq!(
        short(&d),
        row("later", "later", V, false, "/api/later/remove")
    );
    assert_eq!(d.until.as_deref(), Some(TOMORROW));
    // A new day replaces the old one: the person did not take it back.
    iris_api::set_later(&l.store, V, "2099-11-20", NOW + 5)
        .unwrap()
        .unwrap();
    let all = list(&l);
    assert_eq!(short(&all[1]), row("later", "later", V, false, ""));
    assert_eq!(
        short(&all[0]),
        row("later", "later", V, false, "/api/later/remove")
    );
    undo(&l).await;
    assert_eq!(newest(&l), row("later", "later", V, true, ""));
    // The list can be old: another window set a new day since then. The undo
    // names its own decision, so it does not take back the new one.
    iris_api::set_later(&l.store, V, TOMORROW, NOW + 6)
        .unwrap()
        .unwrap();
    let old = list(&l).remove(0).undo.unwrap();
    iris_api::set_later(&l.store, V, "2099-11-20", NOW + 7)
        .unwrap()
        .unwrap();
    let body = old.body.unwrap().to_string();
    let (code, _) = call(&l.store, "POST", &old.path, &body).await;
    assert_eq!(code, 409);
    assert_eq!(list(&l)[0].until.as_deref(), Some("2099-11-20"));
    undo(&l).await;
    // "Done" on a conversation waits for a new mail, so it has no day.
    iris_api::rest(&l.store, V, &["m-1".into()], NOW + 9)
        .unwrap()
        .unwrap();
    let d = list(&l).remove(0);
    assert_eq!(
        (short(&d), d.until),
        (row("later", "done", V, false, "/api/later/remove"), None)
    );
    undo(&l).await;
    assert_eq!(newest(&l), row("later", "done", V, true, ""));
    // The day came: nothing to take back, and the decision stays.
    l.set(J, TOMORROW).unwrap().unwrap();
    let late = decisions(&l.store, NOW + 2 * DAY, 200, None)
        .unwrap()
        .decisions;
    let d = late.iter().find(|d| d.id.as_deref() == Some(J)).unwrap();
    assert_eq!(short(d), row("later", "later", J, false, ""));
}

/// Decisions with one time, of more sources, at each page size: each one
/// comes one time, newest first.
#[test]
fn decisions_page_with_equal_times() {
    let l = Later::new("dec-pages");
    for id in [V, CS, G, J, RP] {
        l.set(id, TOMORROW).unwrap().unwrap();
    }
    for a in ["accept", "reopen", "decline"] {
        answer(&l.store, P, a, NOW).unwrap().unwrap();
    }
    remove_watch(&l.store, W, Some(NOW)).unwrap();
    let all = list(&l);
    assert_eq!(all.len(), 9);
    for size in 1..=9 {
        let (mut got, mut after) = (Vec::new(), None);
        loop {
            let page = decisions(&l.store, NOW, size, after.as_deref()).unwrap();
            got.extend(page.decisions);
            after = page.next;
            if after.is_none() {
                break;
            }
        }
        assert_eq!(got, all, "{size}");
    }
}
