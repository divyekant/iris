//! A synthetic store with one thing of each kind that the brief shows (card
//! R6-41). The tests of Later and of the decisions share it.
#![allow(dead_code)]

use std::sync::Arc;

use iris_api::{brief, set_later, Brief};
use iris_changeset::{add_action, create, submit, Author, AuthorKind, Verb};
use iris_store::{Header, NewMessage, Store};
use rusqlite::params;
use serde_json::{json, Map, Value};

/// 2099-11-16 12:00 UTC. The apply of `defer` reads the clock of the computer, so with a
/// time in the past its changeset expires.
pub const NOW: i64 = 4_098_513_600_000;
pub const HOUR: i64 = 3_600_000;
pub const DAY: i64 = 24 * HOUR;
pub const TOMORROW: &str = "2099-11-17";

/// One thing of each kind.
pub const V: &str = "v-1";
pub const C: &str = "c-2";
pub const P: &str = "p-2";
pub const G: &str = "g-1";
pub const CS: &str = "cs-1";
pub const J: &str = "j-1";
pub const RP: &str = "rp-1";
pub const W: &str = "w-1";
pub const ALL: [&str; 8] = [V, C, P, G, CS, J, RP, W];

pub struct Later {
    pub store: Arc<Store>,
    pub dir: std::path::PathBuf,
}

impl Drop for Later {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub fn agent() -> Author {
    Author {
        kind: AuthorKind::Agent,
        name: Some("Claude Code".into()),
        session: None,
        job: None,
    }
}

/// Dee (`p-1`, a person) writes in thread 1. The stranger Ana (`p-2`)
/// writes in thread 2. Each thing of [`ALL`] waits for the person.
impl Later {
    pub fn new(name: &str) -> Later {
        let dir =
            std::env::temp_dir().join(format!("iris-api-later-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let l = Later {
            store: Arc::new(Store::open(&dir).unwrap()),
            dir,
        };
        let s = &l.store;
        s.set_time_zone(Some("UTC")).unwrap();
        let a = s.add_account("gmail", "owner@example.com").unwrap();
        s.put_labels(a, &[("INBOX", "INBOX", "system")]).unwrap();
        l.mail(1, "dee@contoso.example");
        l.mail(2, "ana@paypal.com");
        l.mail(3, "dee@contoso.example");
        l.exec(
            "INSERT INTO sender(address, name, kind, decided_by) VALUES
                ('dee@contoso.example', 'Dee', 'person', 'engine'),
                ('Ana@paypal.com', NULL, 'stranger', 'engine')",
        );
        let owe = |p: &str, addr: &str| {
            json!({"direction": "you_owe", "kind": "task", "owner": {"kind": "self"},
                   "counterparty": {"kind": "sender", "sender": p, "address": addr}})
        };
        l.item(
            "conversation",
            "active",
            1,
            json!({
            "participants": [{"kind": "self"}, {"kind": "sender", "sender": "p-1"}],
            "thread": "t-1", "role": "group", "messages": 2, "new": 1, "your_turn": true,
            "latest": {"at": "2099-11-16T08:00:00Z", "from": {"kind": "sender", "sender": "p-1"},
                       "snippet": "hi"}}),
        );
        l.item("commitment", "open", 3, owe("p-1", "dee@contoso.example"));
        l.item("commitment", "open", 2, owe("p-2", "ana@paypal.com"));
        iris_matters::write(s, |tx| {
            iris_matters::insert_proposal(tx, "Lease", "fake-model", None, &[1, 2], NOW - DAY)
        })
        .unwrap();
        l.change(NOW - DAY);
        let job = iris_job::create(s, "Book the trip", None, NOW - DAY).unwrap();
        iris_job::ask(s, job, "Which hotel?", None, NOW - DAY).unwrap();
        l.exec(
            "INSERT INTO rule_proposal (verb, cond, value, form, approvals, created_at, updated_at)
                VALUES ('hide', 'sender', 'news@shop.example', 'feed', 11, 5, 5)",
        );
        s.add_watch("invoice", NOW - DAY).unwrap();
        l.exec("UPDATE watch SET message_id = 3, arrived_at = 5");
        l
    }

    /// Submits the next revision of `cs-1`.
    pub fn change(&self, at: i64) {
        let (s, a) = (&self.store, agent());
        let n: i64 = self.one("SELECT count(*) FROM changeset");
        let cs = if n == 0 {
            create(s, &a, at).unwrap()
        } else {
            iris_changeset::revise(s, 1, &a).unwrap();
            1
        };
        add_action(s, cs, &a, Verb::Archive, &["m-1"], &Map::new(), None).unwrap();
        submit(s, cs, &a, "Old news.", at).unwrap();
    }

    pub fn exec(&self, sql: &str) {
        self.store.write(|tx| Ok(tx.execute(sql, [])?)).unwrap();
    }

    pub fn one<T: rusqlite::types::FromSql>(&self, sql: &str) -> T {
        let read = |c: &rusqlite::Connection| Ok(c.query_row(sql, [], |r| r.get(0))?);
        self.store.read(read).unwrap()
    }

    /// A message of `from` in thread `thread`.
    pub fn mail(&self, thread: i64, from: &str) {
        let n: i64 = self.one("SELECT coalesce(max(id), 0) + 1 FROM message");
        let m = NewMessage {
            provider_id: format!("g{n}"),
            thread_provider_id: format!("gt{thread}"),
            internal_date: Some(NOW - DAY + n),
            labels: vec!["INBOX".into()],
            header: Header {
                from_addr: Some(from.into()),
                ..Default::default()
            },
            ..Default::default()
        };
        self.store.put_messages(1, &[m]).unwrap();
        self.exec("UPDATE message SET understood_at = 1");
        self.exec("DELETE FROM link_check");
    }

    pub fn item(&self, form: &str, status: &str, source: i64, more: Value) {
        let row: i64 = self.one("SELECT coalesce(max(id), 0) + 1 FROM item");
        let mut doc = json!({
            "id": format!("{}-{row}", if form == "commitment" { "c" } else { "v" }),
            "model": "iris/1.0", "form": form, "status": status, "title": format!("{form} {source}"),
            "sources": [{"message": format!("m-{source}"), "thread": "t-1", "role": "origin", "quote": "q"}],
            "created": "2099-11-01T00:00:00Z", "updated": "2099-11-01T00:00:00Z",
            "derived": {"by": "rule", "rule": "test"}
        });
        for (k, v) in more.as_object().unwrap() {
            doc[k] = v.clone();
        }
        // The undo of `defer` puts back only a valid item.
        iris_understand::validate(&doc).unwrap();
        self.store
            .write(|tx| {
                tx.execute(
                    "INSERT INTO item(form, account_id, status, doc, derived_by, created_at, updated_at)
                     VALUES (?1, 1, ?2, ?3, 'rule', 0, 0)",
                    params![form, status, doc.to_string()],
                )?;
                tx.execute(
                    "INSERT INTO item_source(item_id, message_id, role)
                     VALUES (last_insert_rowid(), ?1, 'origin')",
                    [source],
                )?;
                Ok(())
            })
            .unwrap();
    }

    pub fn brief(&self, now: i64) -> Brief {
        brief(&self.store, now).unwrap()
    }

    pub fn set(&self, id: &str, until: &str) -> iris_api::Result<Option<iris_api::SetAside>> {
        set_later(&self.store, id, until, NOW)
    }
}

/// One request to the local API: the code and the JSON answer.
pub async fn call(store: &Arc<Store>, method: &str, uri: &str, body: &str) -> (u16, Value) {
    use tower::ServiceExt;
    let auth = Arc::new(iris_api::Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = axum::http::Request::builder()
        .method(method)
        .uri(uri)
        .header("host", "127.0.0.1:4800")
        .header("authorization", auth.bearer())
        .header("content-type", "application/json")
        .body(axum::body::Body::from(body.to_string()))
        .unwrap();
    let res = iris_api::router(store.clone(), auth)
        .oneshot(req)
        .await
        .unwrap();
    let code = res.status().as_u16();
    let body = axum::body::to_bytes(res.into_body(), 1 << 20)
        .await
        .unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}
