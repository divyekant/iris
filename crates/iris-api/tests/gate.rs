//! Tests of the stranger gate (specification 1, section 6.7): `GET
//! /api/gate`, `GET /api/gate/declined`, `POST /api/senders/{id}/{answer}`
//! and the `gate` and `declined` fields of the brief.

use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use iris_api::Auth;
use iris_store::{Header, NewMessage, Store};
use serde_json::{json, Value};
use tower::ServiceExt;

struct Gate {
    store: Arc<Store>,
    auth: Arc<Auth>,
    dir: std::path::PathBuf,
}

impl Drop for Gate {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Message `n` (1 to 9) is from `from`, at `n` seconds.
const FROM: [&str; 9] = [
    "ana@paypal.com",
    "ana@paypal.com",
    "bo@later.example",
    "dee@contoso.example",
    "alerts@paypa1.com",
    "cy@nowhere.example",
    "cy@nowhere.example",
    "cy@nowhere.example",
    "shop@shop.example",
];

impl Gate {
    fn new(name: &str) -> Gate {
        let dir = std::env::temp_dir().join(format!("iris-api-gate-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::open(&dir).unwrap();
        let a = store.add_account("gmail", "owner@example.com").unwrap();
        store
            .put_labels(a, &[("INBOX", "INBOX", "system")])
            .unwrap();
        let batch: Vec<NewMessage> = FROM
            .iter()
            .enumerate()
            .map(|(i, from)| NewMessage {
                provider_id: format!("g{i}"),
                thread_provider_id: format!("gt{i}"),
                internal_date: Some((i as i64 + 1) * 1000),
                labels: vec!["INBOX".into()],
                header: Header {
                    from_addr: Some(from.to_string()),
                    ..Default::default()
                },
                ..Default::default()
            })
            .collect();
        store.put_messages(a, &batch).unwrap();
        store
            .write(|tx| {
                tx.execute("UPDATE message SET understood_at = 1", [])?;
                Ok(())
            })
            .unwrap();
        Gate {
            store: Arc::new(store),
            auth: Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap()),
            dir,
        }
    }

    fn exec(&self, sql: &str, args: impl rusqlite::Params) -> i64 {
        self.store
            .write(|tx| {
                tx.execute(sql, args)?;
                Ok(tx.last_insert_rowid())
            })
            .unwrap()
    }

    fn one<T: rusqlite::types::FromSql>(&self, sql: &str) -> T {
        self.store
            .read(|c| Ok(c.query_row(sql, [], |r| r.get(0))?))
            .unwrap()
    }

    /// A sender row with the kind `kind`. Gives the `p-` ID.
    fn sender(&self, address: &str, kind: Option<&str>) -> String {
        let id = self.exec(
            "INSERT INTO sender(address, kind, decided_by) VALUES (?1, ?2, 'engine')",
            rusqlite::params![address, kind],
        );
        format!("p-{id}")
    }

    /// An item of message `source`. Gives the item ID.
    fn item(&self, form: &str, status: &str, source: i64, doc: Value) -> String {
        let mut full = json!({
            "model": "iris/1.0", "form": form, "status": status, "title": format!("{form} {source}"),
            "sources": [{"message": format!("m-{source}"), "thread": "t-1", "role": "origin", "quote": "q"}],
            "created": "2026-11-01T00:00:00Z", "updated": "2026-11-01T00:00:00Z",
            "derived": {"by": "rule", "rule": "test"}
        });
        for (k, v) in doc.as_object().unwrap() {
            full[k] = v.clone();
        }
        let id = self.exec(
            "INSERT INTO item(form, account_id, status, doc, derived_by, created_at, updated_at)
             VALUES (?1, 1, ?2, ?3, 'rule', 0, 0)",
            rusqlite::params![form, status, full.to_string()],
        );
        self.exec(
            "INSERT INTO item_source(item_id, message_id, role) VALUES (?1, ?2, 'origin')",
            [id, source],
        );
        format!("{}-{id}", if form == "commitment" { "c" } else { "v" })
    }

    async fn call(&self, method: &str, uri: &str) -> (StatusCode, Value) {
        let req = Request::builder()
            .method(method)
            .uri(uri)
            .header("host", "127.0.0.1:4800")
            .header("authorization", self.auth.bearer())
            .body(Body::empty())
            .unwrap();
        let res = iris_api::router(self.store.clone(), self.auth.clone())
            .oneshot(req)
            .await
            .unwrap();
        let code = res.status();
        let body = to_bytes(res.into_body(), 16 << 20).await.unwrap();
        (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
    }

    async fn get(&self, uri: &str) -> Value {
        let (code, v) = self.call("GET", uri).await;
        assert_eq!(code, StatusCode::OK, "{uri}: {v}");
        v
    }

    async fn answer(&self, sender: &str, answer: &str) -> (StatusCode, Value) {
        self.call("POST", &format!("/api/senders/{sender}/{answer}"))
            .await
    }
}

fn party(p: &str) -> Value {
    json!({"kind": "sender", "sender": p})
}

fn owe(p: &str) -> Value {
    json!({"direction": "you_owe", "kind": "task", "owner": {"kind": "self"}, "counterparty": party(p)})
}

fn talk(people: &[&str], at: &str) -> Value {
    let mut list = vec![json!({"kind": "self"})];
    list.extend(people.iter().map(|p| party(p)));
    json!({"participants": list, "role": "group", "messages": 2, "new": 1, "your_turn": true,
           "latest": {"at": at, "from": party(people[0]), "snippet": "hi"}})
}

/// The IDs of a list of documents.
fn ids(list: &Value) -> Vec<String> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|d| d["id"].as_str().unwrap().to_string())
        .collect()
}

/// The senders of a gate page: (ID, count, item IDs).
fn senders(page: &Value) -> Vec<(String, i64, Vec<String>)> {
    page["senders"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["id"].as_str().unwrap().to_string(),
                s["count"].as_i64().unwrap(),
                ids(&s["items"]),
            )
        })
        .collect()
}

/// Each item ID in each list section of a brief.
fn in_sections(b: &Value) -> Vec<String> {
    [
        "you_owe",
        "owed_to_you",
        "conversations",
        "feed",
        "signals",
        "strangers",
    ]
    .iter()
    .flat_map(|s| ids(&b[s]["items"]))
    .collect()
}

/// The sample: Ana (stranger) with an ask and a group talk with Bo, Bo (no
/// kind yet, so a stranger) owes you a reply, Dee is a person, and Cy has
/// four asks for the page test.
struct Sample {
    ana: String,
    bo: String,
    dee: String,
    ask: String,
    group: String,
    reply: String,
    dee_ask: String,
}

fn sample(g: &Gate) -> Sample {
    let ana = g.sender("ana@paypal.com", Some("stranger"));
    let bo = g.sender("bo@later.example", None);
    let dee = g.sender("dee@contoso.example", Some("person"));
    let ask = g.item("commitment", "open", 1, owe(&ana));
    let group = g.item(
        "conversation",
        "active",
        2,
        talk(&[&ana, &bo], "1970-01-01T00:00:30Z"),
    );
    let reply = g.item(
        "commitment",
        "open",
        3,
        json!({"direction": "owed_to_you", "kind": "reply", "owner": party(&bo), "counterparty": {"kind": "self"}}),
    );
    let dee_ask = g.item("commitment", "open", 4, owe(&dee));
    Sample {
        ana,
        bo,
        dee,
        ask,
        group,
        reply,
        dee_ask,
    }
}

#[tokio::test]
async fn the_gate_is_the_strangers_section_by_sender() {
    let g = Gate::new("list");
    let s = sample(&g);
    let b = g.get("/api/brief").await;
    assert_eq!(b["strangers"]["count"], 3);
    assert_eq!(b["declined"], 0);
    assert_eq!(b["gate"]["count"], 2);
    // Newest first: the group talk (30 s) makes Ana the newest; Bo's newest
    // item is the same talk, so the sender ID decides.
    assert_eq!(
        senders(&b["gate"]),
        vec![
            (s.bo.clone(), 2, vec![s.group.clone(), s.reply.clone()]),
            (s.ana.clone(), 2, vec![s.group.clone(), s.ask.clone()]),
        ]
    );
    assert_eq!(b["gate"]["senders"][1]["address"], "ana@paypal.com");
    assert_eq!(b["gate"]["next"], Value::Null);
    assert_eq!(g.get("/api/gate").await, b["gate"]);
    assert_eq!(ids(&b["you_owe"]["items"]), vec![s.dee_ask.clone()]);

    // A rule decides first: a hidden item is not at the gate.
    g.exec(
        "UPDATE item SET doc = json_set(doc, '$.attention', json('{\"state\":\"hidden\",\"rule\":1}'))
          WHERE id IN (2, 3)",
        [],
    );
    let gate = g.get("/api/gate").await;
    assert_eq!(
        senders(&gate),
        vec![(s.ana.clone(), 1, vec![s.ask.clone()])]
    );
    // Bo is not at the gate now: no answer, and no write.
    for answer in ["accept", "decline"] {
        let (code, v) = g.answer(&s.bo, answer).await;
        assert_eq!(code, StatusCode::CONFLICT, "{answer}");
        assert!(
            v["error"].as_str().unwrap().contains("not at the gate"),
            "{v}"
        );
    }
    assert_eq!(
        g.one::<String>(&format!(
            "SELECT decided_by || ' ' || coalesce(declined_at, 'none') FROM sender WHERE id = {}",
            &s.bo[2..]
        )),
        "engine none"
    );
}

#[tokio::test]
async fn accept_moves_the_items_and_reopen_brings_them_back() {
    let g = Gate::new("accept");
    let s = sample(&g);
    let (code, v) = g.answer(&s.bo, "accept").await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(
        (
            v["id"].as_str(),
            v["kind"].as_str(),
            v["decided_by"].as_str(),
            v["declined"].as_bool()
        ),
        (
            Some(s.bo.as_str()),
            Some("person"),
            Some("person"),
            Some(false)
        )
    );
    let b = g.get("/api/brief").await;
    // Bo's reply is owed to you now. The talk still has Ana, a stranger.
    assert_eq!(ids(&b["owed_to_you"]["items"]), vec![s.reply.clone()]);
    assert_eq!(
        senders(&b["gate"]),
        vec![(s.ana.clone(), 2, vec![s.group.clone(), s.ask.clone()])]
    );
    // A second accept is no change.
    assert_eq!(g.answer(&s.bo, "accept").await.0, StatusCode::OK);

    g.answer(&s.ana, "accept").await;
    let b = g.get("/api/brief").await;
    assert_eq!(b["gate"]["count"], 0);
    assert_eq!(b["strangers"]["count"], 0);
    let mut owe = ids(&b["you_owe"]["items"]);
    owe.sort();
    let mut want = vec![s.ask.clone(), s.dee_ask.clone()];
    want.sort();
    assert_eq!(owe, want);
    assert_eq!(ids(&b["conversations"]["items"]), vec![s.group.clone()]);

    let (code, v) = g.answer(&s.ana, "reopen").await;
    assert_eq!(
        (code, v["kind"].as_str(), v["decided_by"].as_str()),
        (StatusCode::OK, Some("stranger"), Some("engine"))
    );
    let b = g.get("/api/brief").await;
    assert_eq!(senders(&b["gate"])[0].0, s.ana);
}

#[tokio::test]
async fn decline_takes_the_items_out_of_the_brief() {
    let g = Gate::new("decline");
    let s = sample(&g);
    let (code, v) = g.answer(&s.ana, "decline").await;
    assert_eq!(
        (code, v["declined"].as_bool()),
        (StatusCode::OK, Some(true)),
        "{v}"
    );
    let b = g.get("/api/brief").await;
    assert_eq!(b["declined"], 1);
    // The talk waits for Bo; the ask of Ana is in no section.
    assert_eq!(
        senders(&b["gate"]),
        vec![(s.bo.clone(), 2, vec![s.group.clone(), s.reply.clone()])]
    );
    assert!(!in_sections(&b).contains(&s.ask));
    let declined = g.get("/api/gate/declined").await;
    assert_eq!(
        senders(&declined),
        vec![(s.ana.clone(), 1, vec![s.ask.clone()])]
    );

    // Bo declined too: the talk leaves the brief, also the conversations.
    g.answer(&s.bo, "decline").await;
    let b = g.get("/api/brief").await;
    assert_eq!(
        (b["gate"]["count"].as_i64(), b["declined"].as_i64()),
        (Some(0), Some(2))
    );
    assert_eq!(in_sections(&b), vec![s.dee_ask.clone()]);
    assert_eq!(g.get("/api/gate/declined").await["count"], 2);

    // A declined sender can still be accepted, and reopen ends a decline.
    g.answer(&s.bo, "accept").await;
    assert_eq!(
        ids(&g.get("/api/brief").await["owed_to_you"]["items"]),
        vec![s.reply.clone()]
    );
    g.answer(&s.ana, "reopen").await;
    let b = g.get("/api/brief").await;
    assert_eq!(b["declined"], 0);
    assert_eq!(b["gate"]["count"], 1);
}

/// Decision D30 (issue 264): a decline of one sender does not hide the
/// thread of a known person.
#[tokio::test]
async fn a_group_talk_with_a_known_person_and_a_declined_sender_stays_in_conversations() {
    let g = Gate::new("d30");
    let s = sample(&g);
    let with_dee = g.item(
        "conversation",
        "active",
        5,
        talk(&[&s.ana, &s.dee], "1970-01-01T00:00:40Z"),
    );
    // Ana waits at the gate: the talk is under Strangers only.
    let b = g.get("/api/brief").await;
    assert!(ids(&b["strangers"]["items"]).contains(&with_dee));
    assert!(!ids(&b["conversations"]["items"]).contains(&with_dee));

    g.answer(&s.ana, "decline").await;
    let b = g.get("/api/brief").await;
    assert_eq!(ids(&b["conversations"]["items"]), vec![with_dee.clone()]);
    // The talk with Bo, a stranger with no known person, still waits.
    assert!(ids(&b["strangers"]["items"]).contains(&s.group));

    // A declined sender whose only item is such a talk stays on the list of
    // declined senders, so "Accept" and "Ask again" still work.
    let eve = g.sender("eve@far.example", Some("stranger"));
    let only = g.item(
        "conversation",
        "active",
        6,
        talk(&[&eve, &s.dee], "1970-01-01T00:00:50Z"),
    );
    assert_eq!(g.answer(&eve, "decline").await.0, StatusCode::OK);
    let b = g.get("/api/brief").await;
    assert!(ids(&b["conversations"]["items"]).contains(&only));
    let declined = g.get("/api/gate/declined").await;
    let eve_row = senders(&declined)
        .into_iter()
        .find(|(id, _, _)| *id == eve)
        .expect("eve is on the list of declined senders");
    assert_eq!(eve_row.2, vec![only.clone()]);
    let (code, v) = g.answer(&eve, "accept").await;
    assert_eq!(
        (code, v["kind"].as_str()),
        (StatusCode::OK, Some("person")),
        "{v}"
    );
}

#[tokio::test]
async fn the_gate_refuses_what_is_not_a_stranger() {
    let g = Gate::new("refuse");
    let s = sample(&g);
    // Alice is known in paypal.com: Ana is no look-alike, but paypa1.com is.
    g.sender("alice@paypal.com", Some("person"));
    let look = g.sender("alerts@paypa1.com", Some("stranger"));
    let (code, v) = g.answer(&look, "accept").await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert!(v["error"].as_str().unwrap().contains("hostile"), "{v}");
    let (code, _) = g.answer(&s.dee, "decline").await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert_eq!(g.answer("p-999", "accept").await.0, StatusCode::NOT_FOUND);
    assert_eq!(g.answer(&s.ana, "block").await.0, StatusCode::NOT_FOUND);
    assert_eq!(g.answer("c-1", "accept").await.0, StatusCode::BAD_REQUEST);
    assert_eq!(
        g.call("GET", &format!("/api/senders/{}/accept", s.ana))
            .await
            .0,
        StatusCode::METHOD_NOT_ALLOWED
    );
    // Nothing changed.
    assert_eq!(
        g.one::<Option<String>>(
            "SELECT decided_by FROM sender WHERE address = 'alerts@paypa1.com'"
        )
        .as_deref(),
        Some("engine")
    );
}

#[tokio::test]
async fn accept_runs_understanding_again_on_a_new_look_alike() {
    let g = Gate::new("rerun");
    let s = sample(&g);
    let look = g.sender("alerts@paypa1.com", Some("stranger"));
    let look_ask = g.item("commitment", "open", 5, owe(&look));
    assert_eq!(g.get("/api/gate").await["count"], 3);
    g.answer(&s.ana, "accept").await;
    // paypal.com is known now: the look-alike is hostile, its item is gone,
    // and its message waits for understanding again.
    assert_eq!(
        g.one::<String>("SELECT kind FROM sender WHERE address = 'alerts@paypa1.com'"),
        "hostile"
    );
    let row: i64 = look_ask[2..].parse().unwrap();
    assert_eq!(
        g.one::<i64>(&format!("SELECT count(*) FROM item WHERE id = {row}")),
        0
    );
    assert_eq!(
        g.one::<Option<i64>>("SELECT understood_at FROM message WHERE id = 5"),
        None
    );
    assert_eq!(
        g.one::<Option<i64>>("SELECT understood_at FROM message WHERE id = 1"),
        Some(1)
    );
    assert_eq!(g.get("/api/gate").await["count"], 1);
}

/// The client reads the senders and their count only from the brief (issue 1348).
#[tokio::test]
async fn the_brief_has_as_many_senders_as_a_page_of_the_gate() {
    let g = Gate::new("whole");
    for n in 0..201 {
        let p = g.sender(&format!("s{n}@new.example"), Some("stranger"));
        g.item("commitment", "open", 1, owe(&p));
    }
    let gate = g.get("/api/brief").await["gate"].clone();
    assert_eq!(gate["senders"].as_array().unwrap().len(), 200);
    assert_eq!(gate["count"], 201);
    assert_eq!(gate, g.get("/api/gate?limit=200").await);
}

#[tokio::test]
async fn the_gate_pages_by_sender() {
    let g = Gate::new("pages");
    sample(&g);
    let cy = g.sender("cy@nowhere.example", Some("stranger"));
    let shop = g.sender("shop@shop.example", Some("stranger"));
    let mut asks: Vec<String> = (6..=8)
        .map(|m| g.item("commitment", "open", m, owe(&cy)))
        .collect();
    asks.push(g.item("commitment", "open", 8, owe(&cy)));
    g.item("commitment", "open", 9, owe(&shop));

    let mut seen = Vec::new();
    let mut uri = "/api/gate?limit=2".to_string();
    loop {
        let page = g.get(&uri).await;
        assert_eq!(page["count"], 4);
        let list = senders(&page);
        assert!(list.len() <= 2);
        seen.extend(list);
        match page["next"].as_str() {
            Some(n) => uri = format!("/api/gate?limit=2&after={n}"),
            None => break,
        }
    }
    let order: Vec<&str> = seen.iter().map(|s| s.0.as_str()).collect();
    // Bo and Ana share the talk at 30 s, then Shop (9 s) and Cy (8 s).
    assert_eq!(order, vec!["p-2", "p-1", shop.as_str(), cy.as_str()]);
    // Each sender has the date of its newest mail (card R6-41). An item with
    // no dated mail keeps its place and gives no date.
    let g_page = g.get("/api/gate").await;
    let latest = |id: &str| {
        let list = g_page["senders"].as_array().unwrap();
        list.iter().find(|s| s["id"] == id).unwrap()["latest"].clone()
    };
    assert_eq!(latest("p-2"), "1970-01-01T00:00:30Z");
    assert_eq!(latest(&shop), "1970-01-01T00:00:09Z");
    assert_eq!(latest(&cy), "1970-01-01T00:00:08Z");
    g.exec("UPDATE message SET internal_date = NULL WHERE id = 9", []);
    let page = g.get("/api/gate").await;
    let last = page["senders"].as_array().unwrap().last().unwrap();
    assert_eq!((&last["id"], &last["latest"]), (&json!(shop), &Value::Null));
    // The `Date` header gives the date of a mail with no internal date.
    g.exec(
        "INSERT INTO header(message_id, date) VALUES (9, 5000)
         ON CONFLICT(message_id) DO UPDATE SET date = 5000",
        [],
    );
    let page = g.get("/api/gate").await;
    let last = page["senders"].as_array().unwrap().last().unwrap();
    assert_eq!(last["id"], shop, "the date does not move the sender");
    assert_eq!(last["latest"], "1970-01-01T00:00:05Z");
    // A conversation whose mail has no date holds the year 1970 (`iris-talk`).
    g.exec(
        "UPDATE item SET doc = json_set(doc, '$.latest.at', '1970-01-01T00:00:00Z')
          WHERE form = 'conversation'",
        [],
    );
    g.exec("UPDATE message SET internal_date = NULL", []);
    let page = g.get("/api/gate").await;
    let talk = page["senders"].as_array().unwrap();
    let ana = talk.iter().find(|s| s["id"] == "p-1").unwrap();
    assert_eq!(ana["latest"], Value::Null);
    // Cy has four asks: the page gives the count and the newest three.
    assert_eq!(seen[3].1, 4);
    assert_eq!(seen[3].2.len(), 3);
    assert!(
        !seen[3].2.contains(&asks[0]),
        "the oldest ask is not in the page"
    );

    for bad in [
        "/api/gate?limit=0",
        "/api/gate?limit=201",
        "/api/gate?after=zz",
        "/api/gate/declined?after=00",
    ] {
        assert_eq!(g.call("GET", bad).await.0, StatusCode::BAD_REQUEST, "{bad}");
    }
    // A cursor of one list is not a cursor of the other.
    let next = g.get("/api/gate?limit=1").await["next"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(
        g.call("GET", &format!("/api/gate/declined?after={next}"))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

/// The state of a sender in the model of the generated test.
#[derive(Clone, Copy, PartialEq, Debug)]
enum State {
    Known,
    Waiting,
    Declined,
}

#[tokio::test]
async fn each_gate_item_is_in_one_place_after_any_answers() {
    // Invariant (spec 1 sections 6.7 and 8): an item with a stranger that
    // waits is in `strangers` and under each such sender at the gate; an
    // item with a declined stranger and none that waits is in no section and
    // under each such sender in the declined list; else the item is in its
    // own section. This holds after each answer of the person.
    const DOMAINS: [&str; 5] = ["north", "quartz", "violet", "harbor", "meadow"];
    for seed in 1..=8u64 {
        let g = Gate::new(&format!("prop-{seed}"));
        let mut x = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        let mut next = move |n: u64| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x % n
        };
        let mut ids = Vec::new();
        let mut state = Vec::new();
        for d in DOMAINS {
            let (kind, s) = match next(4) {
                0 => (Some("person"), State::Known),
                1 => (None, State::Waiting),
                _ => (Some("stranger"), State::Waiting),
            };
            ids.push(g.sender(&format!("x@{d}.example"), kind));
            state.push(s);
        }
        // (item ID, form, parties as sender indexes, direction).
        let mut items: Vec<(String, &str, Vec<usize>)> = Vec::new();
        for i in 0..24 {
            let source = 1 + (i % 9) as i64;
            let a = next(5) as usize;
            let item = match next(3) {
                0 => (g.item("commitment", "open", source, owe(&ids[a])), "you_owe", vec![a]),
                1 => (
                    g.item(
                        "commitment",
                        "open",
                        source,
                        json!({"direction": "owed_to_you", "kind": "reply", "owner": party(&ids[a]), "counterparty": {"kind": "self"}}),
                    ),
                    "owed_to_you",
                    vec![a],
                ),
                _ => {
                    let mut people = vec![a];
                    for _ in 0..next(3) {
                        let b = next(5) as usize;
                        if !people.contains(&b) {
                            people.push(b);
                        }
                    }
                    let list: Vec<&str> = people.iter().map(|p| ids[*p].as_str()).collect();
                    (g.item("conversation", "active", source, talk(&list, "1970-01-01T00:00:10Z")), "conversations", people)
                }
            };
            items.push(item);
        }

        for step in 0..12 {
            // The model and the API agree.
            let b = g.get("/api/brief").await;
            let gate = g.get("/api/gate?limit=200").await;
            let declined = g.get("/api/gate/declined?limit=200").await;
            let mut want_gate: Vec<(String, i64)> = Vec::new();
            let mut want_declined: Vec<(String, i64)> = Vec::new();
            for (i, id) in ids.iter().enumerate() {
                let n = items.iter().filter(|(_, _, p)| p.contains(&i)).count() as i64;
                let waits = |p: &Vec<usize>| p.iter().any(|q| state[*q] == State::Waiting);
                match state[i] {
                    State::Waiting if n > 0 => want_gate.push((id.clone(), n)),
                    State::Declined => {
                        // A conversation with a known person is in
                        // Conversations and on this list too (decision D30).
                        let n = items
                            .iter()
                            .filter(|(_, _, p)| p.contains(&i) && !waits(p))
                            .count() as i64;
                        if n > 0 {
                            want_declined.push((id.clone(), n));
                        }
                    }
                    _ => {}
                }
            }
            let got = |page: &Value| {
                let mut v: Vec<(String, i64)> = senders(page)
                    .into_iter()
                    .map(|(id, n, _)| (id, n))
                    .collect();
                v.sort();
                v
            };
            want_gate.sort();
            want_declined.sort();
            assert_eq!(got(&gate), want_gate, "seed {seed} step {step} gate");
            assert_eq!(
                got(&declined),
                want_declined,
                "seed {seed} step {step} declined"
            );
            assert_eq!(gate, b["gate"], "seed {seed} step {step}");
            assert_eq!(b["declined"].as_i64().unwrap(), want_declined.len() as i64);
            for (id, section, people) in &items {
                let has = |s: State| people.iter().any(|p| state[*p] == s);
                let place = if has(State::Waiting) {
                    Some("strangers")
                } else if has(State::Declined)
                    && !(*section == "conversations" && has(State::Known))
                {
                    None
                } else if *section == "conversations"
                    || people.iter().all(|p| state[*p] == State::Known)
                {
                    Some(*section)
                } else {
                    None
                };
                let found: Vec<&str> = ["you_owe", "owed_to_you", "conversations", "strangers"]
                    .into_iter()
                    .filter(|s| ids_of(&b[*s]["items"]).contains(id))
                    .collect();
                assert_eq!(
                    found,
                    place.into_iter().collect::<Vec<_>>(),
                    "seed {seed} step {step} {id}"
                );
            }

            // One answer of the person, and its effect on the model.
            let who = next(5) as usize;
            let answer = ["accept", "decline", "reopen"][next(3) as usize];
            let (code, v) = g.answer(&ids[who], answer).await;
            let before = state[who];
            let after = match (answer, before) {
                // A second accept is no change; a known sender is not at the gate.
                ("accept", State::Known) => {
                    let again = code == StatusCode::OK && v["decided_by"] == "person";
                    assert!(again || code == StatusCode::CONFLICT, "{code} {v}");
                    before
                }
                ("decline", State::Known) => {
                    assert_eq!(code, StatusCode::CONFLICT, "{v}");
                    before
                }
                ("accept", _) => State::Known,
                ("decline", _) => State::Declined,
                // Reopen: the engine decides again. With no evidence, a row
                // that the person accepted is a stranger; a row that the
                // engine made `person` keeps its kind.
                _ if v["kind"] == "person" => State::Known,
                _ => State::Waiting,
            };
            if code == StatusCode::OK {
                assert_eq!(v["id"], ids[who].as_str());
            }
            state[who] = after;
        }
    }
}

fn ids_of(list: &Value) -> Vec<String> {
    ids(list)
}

/// Issue 478: an item at the gate shows the reply draft of its thread, as a
/// brief line does. Both read `ready` from the same column, so the gate and
/// the sections agree for each item.
#[tokio::test]
async fn a_gate_item_shows_a_ready_draft_of_its_thread() {
    let g = Gate::new("ready");
    let s = sample(&g);
    g.exec("DELETE FROM link_check WHERE ?1", [1]);
    // The clean text of message 1: a draft answers only a fetched message.
    g.exec(
        "INSERT INTO body(message_id, subject, sender, text) VALUES (?1, 'Invoice', 'ana', 'Pay?')",
        [1],
    );
    // A draft of the thread of message 1, the source of Ana's ask.
    g.exec(
        "INSERT INTO reply_draft(thread_id, based_on, body, model, prompt, samples, created_at)
         SELECT thread_id, id, 'Yes.', 'fake', 'draft/0.1', 0, 1 FROM message WHERE id = ?1",
        [1],
    );
    // The set of the messages that the draft read, as a save keeps it (#479).
    g.exec(
        &format!(
            "UPDATE reply_draft SET seen = ({}) WHERE ?1",
            iris_voice::seen_sql(&iris_voice::messages_sql("reply_draft.thread_id"))
        ),
        [1],
    );
    let ready = |page: &Value| -> Vec<(String, Value)> {
        page["senders"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|p| p["items"].as_array().unwrap().clone())
            .map(|d| (d["id"].as_str().unwrap().to_string(), d["ready"].clone()))
            .collect()
    };
    let gate = g.get("/api/gate").await;
    let marks = ready(&gate);
    assert!(
        marks.contains(&(s.ask.clone(), json!(["draft"]))),
        "{marks:?}"
    );
    assert!(marks.contains(&(s.group.clone(), Value::Null)), "{marks:?}");
    assert!(marks.contains(&(s.reply.clone(), Value::Null)), "{marks:?}");
    assert_eq!(g.get("/api/brief").await["gate"], gate);
    // A draft that does not answer the newest message of its thread is stale: no mark.
    g.exec("UPDATE reply_draft SET based_on = 2 WHERE ?1", [1]);
    let marks = ready(&g.get("/api/gate").await);
    assert!(marks.contains(&(s.ask.clone(), Value::Null)), "{marks:?}");
}

/// Issue 478: an item at the stranger gate never shows "Summary ready",
/// also when its thread has a summary that is ready. An item of a known
/// person in the brief does. Red if `ready` does not read the item filter.
#[tokio::test]
async fn a_gate_item_shows_no_summary_and_a_brief_item_does() {
    let g = Gate::new("ready-summary");
    let s = sample(&g);
    g.exec("DELETE FROM link_check WHERE ?1", [1]);
    // Each message is fetched and understood, so each summary is ready.
    g.exec(
        "INSERT OR IGNORE INTO body(message_id, subject, sender, text)
         SELECT id, 'Venue', 'ana', 'Can you book it?' FROM message WHERE ?1",
        [1],
    );
    g.exec("UPDATE message SET understood_at = 1 WHERE ?1", [1]);
    g.exec("DELETE FROM link_check WHERE ?1", [1]);
    g.exec(
        &format!(
            "INSERT INTO thread_summary(thread_id, based_on, basis, text, model, prompt, created_at)
             SELECT t.thread_id, (SELECT m.id {} {} {} LIMIT 1), {}, 'A summary.', 'fake',
                    'summary/0.1', 1
               FROM (SELECT DISTINCT thread_id FROM message) t WHERE ?1",
            iris_voice::messages_sql("t.thread_id"),
            iris_voice::ANSWERABLE,
            iris_voice::NEWEST,
            iris_summary::basis_sql("t.thread_id")
        ),
        [1],
    );
    let gate = g.get("/api/gate").await;
    let marks: Vec<Value> = gate["senders"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|p| p["items"].as_array().unwrap().clone())
        .map(|d| d["ready"].clone())
        .collect();
    assert!(!marks.is_empty());
    assert!(
        marks.iter().all(|r| !r.to_string().contains("summary")),
        "{marks:?}"
    );
    let brief = g.get("/api/brief").await;
    let you_owe: Vec<(String, Value)> = brief["you_owe"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| (d["id"].as_str().unwrap().to_string(), d["ready"].clone()))
        .collect();
    assert!(
        you_owe.contains(&(s.dee_ask.clone(), json!(["summary"]))),
        "{you_owe:?}"
    );
}

#[tokio::test]
async fn a_gate_sender_with_the_name_of_a_known_person_says_so() {
    // Issue #370: a new address under the name of a known person.
    let g = Gate::new("known-name");
    let s = sample(&g);
    g.exec(
        "UPDATE sender SET name = 'Dee Ray' WHERE address = 'dee@contoso.example'",
        [],
    );
    g.exec(
        "UPDATE sender SET name = 'dee RAY' WHERE address = 'ana@paypal.com'",
        [],
    );
    g.exec(
        "UPDATE sender SET name = '' WHERE address = 'bo@later.example'",
        [],
    );
    // A stranger with the same name is not a known person.
    g.sender("eve@other.example", Some("stranger"));
    g.exec(
        "UPDATE sender SET name = '' WHERE address = 'eve@other.example'",
        [],
    );
    let gate = g.get("/api/gate").await;
    let of = |id: &str| {
        gate["senders"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["id"] == id)
            .unwrap()["known_as"]
            .clone()
    };
    assert_eq!(of(&s.ana), "dee@contoso.example");
    assert_eq!(of(&s.bo), Value::Null);
}

/// The page of a letter shows the others of its sender: also those that a rule
/// bundles, and also when newer items of another form fill `items`.
#[tokio::test]
async fn one_sender_has_its_letters_also_from_a_bundle() {
    let g = Gate::new("letters");
    let s = sample(&g);
    let put = |status: &str, state: Option<&str>| {
        let doc = match state {
            Some(state) => json!({"attention": {"state": state, "rule": 3, "reason": "r"}}),
            None => json!({}),
        };
        g.item("feed", status, 1, doc).replace("v-", "f-")
    };
    let mut want: Vec<String> = [
        ("new", Some("bundled")),
        ("skipped", Some("bundled")),
        ("new", None),
        ("new", Some("bundled")),
        ("new", Some("shown")),
    ]
    .into_iter()
    .map(|(status, state)| put(status, state))
    .collect();
    put("new", Some("hidden"));
    put("gone", None);
    // Newest first, and only the newest 4.
    want.reverse();
    want.truncate(4);
    for _ in 0..3 {
        g.item("conversation", "active", 2, json!({}));
    }
    let ana = g.get(&format!("/api/senders/{}", s.ana)).await;
    assert_eq!(ids(&ana["letters"]), want);
    assert!(!ids(&ana["items"]).iter().any(|id| id.starts_with("f-")));
    // No letter is from hostile mail.
    g.exec(
        r#"UPDATE message SET hostile = '["spam"]' WHERE id = 1"#,
        [],
    );
    let ana = g.get(&format!("/api/senders/{}", s.ana)).await;
    assert_eq!(ana["letters"], json!([]));
}

#[tokio::test]
async fn one_sender_has_its_answer_and_its_mail_also_on_no_list() {
    let g = Gate::new("one");
    let s = sample(&g);
    let page = |id: &str| format!("/api/senders/{id}");
    let ana = g.get(&page(&s.ana)).await;
    assert_eq!(ana["address"], "ana@paypal.com");
    assert_eq!(
        (&ana["answer"], &ana["count"], &ana["first"]),
        (&json!("waiting"), &json!(2), &json!("1970-01-01T00:00:01Z"))
    );
    // Oldest first, as the page shows them.
    assert_eq!(ana["mails"], json!(["m-1", "m-2"]));
    assert_eq!(ids(&ana["items"]), [s.group.clone(), s.ask.clone()]);
    // The first sync can read a newer mail first: the order is of the mail.
    let at = "UPDATE message SET internal_date = ?1 WHERE id = 1";
    let was: i64 = g
        .store
        .read(|c| {
            Ok(
                c.query_row("SELECT internal_date FROM message WHERE id = 1", [], |r| {
                    r.get(0)
                })?,
            )
        })
        .unwrap();
    g.exec(at, [60_000]);
    let late = g.get(&page(&s.ana)).await;
    assert_eq!(ids(&late["items"]), [s.ask.clone(), s.group.clone()]);
    g.exec(at, [was]);

    // The page stays after each answer, and says which one it is.
    for (verb, answer) in [
        ("accept", json!("accepted")),
        ("reopen", json!("waiting")),
        ("decline", json!("declined")),
        ("accept", json!("accepted")),
    ] {
        assert_eq!(g.answer(&s.ana, verb).await.0, StatusCode::OK);
        let now = g.get(&page(&s.ana)).await;
        assert_eq!(now["answer"], answer, "after {verb}");
        assert_eq!(now["mails"], ana["mails"]);
    }

    // A person that the engine knows needs no answer, and has the name by right.
    g.exec(
        "UPDATE sender SET name = 'Dee Ray' WHERE kind = 'person'",
        [],
    );
    let dee = g.get(&page(&s.dee)).await;
    assert_eq!(
        (&dee["answer"], &dee["known_as"]),
        (&Value::Null, &Value::Null)
    );
    g.exec("UPDATE sender SET name = 'dee ray' WHERE kind IS NULL", []);
    let bo = g.get(&page(&s.bo)).await;
    assert_eq!(bo["known_as"], "ana@paypal.com");

    // Hostile mail stays in the list of the mails, and gives no item.
    let mark = "UPDATE message SET hostile = ?1 WHERE id IN (1, 2)";
    g.exec(mark, [Some(r#"["spam"]"#)]);
    let spam = g.get(&page(&s.ana)).await;
    assert_eq!(
        (&spam["items"], &spam["mails"]),
        (&json!([]), &ana["mails"])
    );
    g.exec(mark, [None::<&str>]);

    // A rule that hides its items takes a sender off the gate. Mail that is gone does not count.
    g.exec(
        "UPDATE item SET doc = json_set(doc, '$.attention.state', 'hidden')",
        [],
    );
    g.exec("UPDATE message SET gone_at = 1 WHERE id = 3", []);
    let bo = g.get(&page(&s.bo)).await;
    assert_eq!(bo["answer"], Value::Null);
    assert_eq!((&bo["count"], &bo["first"]), (&json!(0), &Value::Null));
    assert_eq!((&bo["mails"], &bo["items"]), (&json!([]), &json!([])));

    assert_eq!(
        g.call("GET", "/api/senders/p-999").await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        g.call("GET", "/api/senders/c-1").await.0,
        StatusCode::BAD_REQUEST
    );
}

/// Two windows show the same sender. An answer never takes back an answer that
/// its window did not show, and only the call that changed the answer says so.
#[tokio::test]
async fn an_answer_names_the_answer_that_the_person_saw() {
    let g = Gate::new("was");
    let s = sample(&g);
    let page = format!("/api/senders/{}", s.ana);
    let states = ["waiting", "accepted", "declined"];
    for now in states {
        for was in states {
            for (verb, to) in [
                ("accept", "accepted"),
                ("decline", "declined"),
                ("reopen", "waiting"),
            ] {
                // An accepted sender is not at the gate, so only `reopen` can come first.
                if now == "accepted" && verb == "decline" {
                    continue;
                }
                g.answer(&s.ana, "reopen").await;
                if now != "waiting" {
                    let first = if now == "accepted" {
                        "accept"
                    } else {
                        "decline"
                    };
                    assert_eq!(g.answer(&s.ana, first).await.1["changed"], true);
                }
                let decided = || g.one::<i64>("SELECT count(*) FROM sender_decision");
                let n = decided();
                let (code, v) = g.answer(&s.ana, &format!("{verb}?was={was}")).await;
                let after = g.get(&page).await["answer"].clone();
                let case = format!("{now}, {verb} from {was}: {v}");
                if now == to {
                    assert_eq!(
                        (code, &v["changed"]),
                        (StatusCode::OK, &json!(false)),
                        "{case}"
                    );
                    assert_eq!(after, now, "{case}");
                } else if now == was {
                    assert_eq!(
                        (code, &v["changed"]),
                        (StatusCode::OK, &json!(true)),
                        "{case}"
                    );
                    assert_eq!(after, to, "{case}");
                } else {
                    assert_eq!(code, StatusCode::CONFLICT, "{case}");
                    assert_eq!(after, now, "{case}");
                }
                assert_eq!(decided() - n, i64::from(v["changed"] == true), "{case}");
            }
        }
    }
    for bad in ["accept?was=yes", "accept?was=", "accept?is=waiting"] {
        assert_eq!(
            g.answer(&s.ana, bad).await.0,
            StatusCode::BAD_REQUEST,
            "{bad}"
        );
    }
}

/// Another window takes an answer back and gives the same one again (issue
/// 1388). Invariant: an answer that names a decision changes the sender only
/// while that decision is the newest one, or it changes nothing.
#[tokio::test]
async fn an_undo_never_takes_back_the_same_answer_of_another_window() {
    let g = Gate::new("decision");
    let s = sample(&g);
    let page = format!("/api/senders/{}", s.ana);
    assert_eq!(g.get(&page).await["decision"], Value::Null);
    for (verb, is) in [("accept", "accepted"), ("decline", "declined")] {
        // Window A: its answer, and the way back that it shows.
        let (_, a) = g.answer(&s.ana, verb).await;
        assert_eq!(a["decision"], g.get(&page).await["decision"], "{verb}");
        let old = format!("reopen?was={is}&decision={}", a["decision"]);
        // Window B: back, and the same answer again.
        g.answer(&s.ana, "reopen").await;
        let (_, b) = g.answer(&s.ana, verb).await;
        assert!(b["decision"].as_i64() > a["decision"].as_i64(), "{verb}");

        assert_eq!(g.answer(&s.ana, &old).await.0, StatusCode::CONFLICT);
        let now = g.get(&page).await;
        assert_eq!(
            (&now["answer"], &now["decision"]),
            (&json!(is), &b["decision"])
        );

        // The way back of window B, and the same request again.
        let new = format!("reopen?was={is}&decision={}", b["decision"]);
        for changed in [true, false] {
            let (code, v) = g.answer(&s.ana, &new).await;
            assert_eq!((code, &v["changed"]), (StatusCode::OK, &json!(changed)));
        }
    }
    // The list of the declined senders gives the number too.
    let (_, v) = g.answer(&s.ana, "decline").await;
    let list = g.get("/api/gate/declined").await;
    let ana = list["senders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == s.ana.as_str());
    assert_eq!(ana.unwrap()["decision"], v["decision"]);
    let bad = g.answer(&s.ana, "reopen?decision=x").await.0;
    assert_eq!(bad, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn trust_takes_a_near_copy_out_of_quarantine_and_reopen_undoes_it() {
    // Issue #49.
    let g = Gate::new("trust");
    let s = sample(&g);
    // Alice has no evidence rows: a person set her kind, so a refresh keeps it.
    g.sender("alice@paypal.com", Some("person"));
    g.exec(
        "UPDATE sender SET decided_by = 'person' WHERE address = 'alice@paypal.com'",
        [],
    );
    let look = g.sender("alerts@paypa1.com", Some("hostile"));
    g.exec(
        "UPDATE sender SET basis = 'near copy of paypal.com' WHERE address = 'alerts@paypa1.com'",
        [],
    );
    // The state of the mail of message 5: kind, trust offer, Undo.
    let mail = |m: Value| {
        (
            m["sender_kind"].clone(),
            m["near_copy"].clone(),
            m["trusted_sender"].clone(),
        )
    };
    let offer = |id: &str| json!({"sender": id, "of": "paypal.com"});
    // Message 5 is from the look-alike: it can be trusted.
    assert_eq!(
        mail(g.get("/api/messages/m-5").await),
        (json!("hostile"), offer(&look), Value::Null)
    );
    assert_eq!(g.get("/api/messages/m-1").await["near_copy"], Value::Null);

    let answer = || async { g.get(&format!("/api/senders/{look}")).await["answer"].clone() };
    assert_eq!(answer().await, Value::Null);
    let (code, v) = g.answer(&look, "trust").await;
    assert_eq!(answer().await, "trusted");
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(
        (v["kind"].as_str(), v["decided_by"].as_str()),
        (Some("person"), Some("person"))
    );
    assert_eq!(
        g.one::<Option<i64>>("SELECT understood_at FROM message WHERE id = 5"),
        None
    );
    // After a reload the mail still names the trusted sender, so the
    // person can undo the trust.
    assert_eq!(
        mail(g.get("/api/messages/m-5").await),
        (json!("person"), Value::Null, json!(look))
    );

    // The trusted look-alike is no reference of the near-copy rule: the
    // real domain does not become a near copy of it.
    assert_eq!(
        g.one::<String>("SELECT kind FROM sender WHERE address = 'ana@paypal.com'"),
        "stranger"
    );
    // A sender that is not an engine near copy: no trust, no write.
    let (code, v) = g.answer(&s.ana, "trust").await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert!(v["error"].as_str().unwrap().contains("near copy"), "{v}");
    assert_eq!(g.answer("p-999", "trust").await.0, StatusCode::NOT_FOUND);

    // Reopen: the engine decides again, and the mark comes back.
    let (code, v) = g.answer(&look, "reopen").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(
        v["kind"], "hostile",
        "the answer gives the kind after reopen"
    );
    assert_eq!(
        mail(g.get("/api/messages/m-5").await),
        (json!("hostile"), offer(&look), Value::Null)
    );

    // Rows that differ only in case (issue #1043): the kind and the trust
    // offer come from the most cautious row, and the Undo of a trusted row
    // of any case stays. Each other row state gives the same Undo.
    g.answer(&look, "trust").await;
    let upper = g.sender("ALERTS@paypa1.com", Some("hostile"));
    let set_upper = |kind: &str, by: &str, basis: Option<&str>| {
        g.exec(
            "UPDATE sender SET kind = ?1, decided_by = ?2, basis = ?3
              WHERE address = 'ALERTS@paypa1.com'",
            rusqlite::params![kind, by, basis],
        );
    };
    for (kind, by, basis, want_offer) in [
        (
            "hostile",
            "engine",
            Some("near copy of paypal.com"),
            offer(&upper),
        ),
        ("hostile", "person", None, Value::Null),
        ("stranger", "engine", None, Value::Null),
        ("person", "engine", None, Value::Null),
    ] {
        set_upper(kind, by, basis);
        assert_eq!(
            mail(g.get("/api/messages/m-5").await),
            (json!(kind), want_offer, json!(look)),
            "{kind} {by}"
        );
    }
    // Undo of the trusted row works: the engine marks it again, and the
    // offer goes to the lowest hostile row. No Undo stays.
    set_upper("hostile", "engine", Some("near copy of paypal.com"));
    assert_eq!(g.answer(&look, "reopen").await.0, StatusCode::OK);
    assert_eq!(
        mail(g.get("/api/messages/m-5").await),
        (json!("hostile"), offer(&look), Value::Null)
    );
}

/// Issues 369, 373 and 374: `POST /api/messages/{id}/release` releases the
/// marks `dmarc`, `spoof` and `link` of a message, and queues the fixed
/// check. `POST /api/messages/{id}/unrelease` ends the release. `GET /api/messages/{id}` names the
/// released marks, so the client can offer Undo after a reload.
#[tokio::test]
async fn release_takes_a_message_out_of_quarantine_and_unrelease_undoes_it() {
    let g = Gate::new("release");
    g.exec(
        r#"UPDATE message SET hostile = '["link","spoof"]', understood_at = 1 WHERE id = 3"#,
        [],
    );
    g.exec(
        r#"UPDATE message SET hostile = '["phishing"]', understood_at = 1 WHERE id = 4"#,
        [],
    );
    let due = || g.one::<i64>("SELECT count(*) FROM fixed_due WHERE message_id = 3");
    assert_eq!(due(), 0);
    let before = g.get("/api/messages/m-3").await;
    assert_eq!(before["released"], json!([]));
    assert_eq!(before["reading"], false);

    let (code, v) = g.call("POST", "/api/messages/m-3/release").await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["released"], json!(["link", "spoof"]));
    assert_eq!(v["id"], "m-3");
    // Until Iris read it again, the engine takes no release.
    assert_eq!(v["reading"], true);
    assert_eq!(due(), 1);
    assert_eq!(
        g.get("/api/messages/m-3").await["released"],
        json!(["link", "spoof"])
    );
    // Nothing more to release.
    let (code, v) = g.call("POST", "/api/messages/m-3/release").await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");

    // `phishing` alone: no release, no write.
    let (code, v) = g.call("POST", "/api/messages/m-4/release").await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(
        g.one::<Option<String>>("SELECT released FROM message WHERE id = 4"),
        None
    );
    let (code, _) = g.call("POST", "/api/messages/m-4/unrelease").await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert_eq!(
        g.call("POST", "/api/messages/m-999/release").await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        g.call("POST", "/api/messages/p-3/release").await.0,
        StatusCode::BAD_REQUEST
    );

    // Undo.
    let (code, v) = g.call("POST", "/api/messages/m-3/unrelease").await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["released"], json!([]));
    // The marks come back at once, before the fixed check runs.
    assert_eq!(v["hostile"], json!(["link", "spoof"]));
    assert_eq!(due(), 1, "the undo queues the check again, in one row");

    // Content that Iris did not read yet: its marks can be old, so no
    // release and no write.
    g.exec("UPDATE message SET understood_at = NULL WHERE id = 3", []);
    let (code, v) = g.call("POST", "/api/messages/m-3/release").await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(
        g.one::<Option<String>>("SELECT released FROM message WHERE id = 3"),
        None
    );
    g.exec("UPDATE message SET understood_at = 1 WHERE id = 3", []);

    // Gone mail: no release and no undo, and no write.
    let (code, v) = g.call("POST", "/api/messages/m-3/release").await;
    assert_eq!(code, StatusCode::OK, "{v}");
    g.exec("UPDATE message SET gone_at = 1 WHERE id = 3", []);
    let (code, v) = g.call("POST", "/api/messages/m-3/unrelease").await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(
        g.one::<Option<String>>("SELECT released FROM message WHERE id = 3"),
        Some(r#"["link","spoof"]"#.into())
    );
    let (code, v) = g.call("POST", "/api/messages/m-3/release").await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
}
