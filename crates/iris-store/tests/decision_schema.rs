//! Migration 77: the record of the answers to a sender and to a topic, and
//! of a removed watch (card R6-41, docs/specs/2026-12-25-later-and-decisions.md).

use std::fs;
use std::path::Path;

use iris_store::Store;
use rusqlite::Connection;

/// The migration copies each answer that `sender` and `matter` hold, with its time, and
/// no other kind that a person set. It keeps each watch.
#[test]
fn an_old_store_keeps_its_answers_and_its_watches() {
    let dir = std::env::temp_dir().join(format!("iris-decision-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    drop(Store::open(&dir).unwrap());
    let db = dir.join("iris.db");
    fs::remove_file(&db).unwrap();
    {
        let c = Connection::open(&db).unwrap();
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for n in 1..=76 {
            let sql = fs::read_to_string(src.join(format!("schema_{n}.sql"))).unwrap();
            c.execute_batch(&sql).unwrap();
        }
        c.pragma_update(None, "user_version", 76).unwrap();
        c.execute_batch(
            "INSERT INTO sender(address, kind, basis, decided_by, decided_at, declined_at) VALUES
               ('a@x.example', 'person', 'accepted at the gate', 'person', 30, NULL),
               ('b@x.example', 'person', 'trusted after a near-copy mark', 'person', 10, NULL),
               ('c@x.example', 'stranger', NULL, 'engine', 5, 20),
               ('d@x.example', 'person', 'a correction', 'person', 6, NULL),
               ('e@x.example', 'person', 'you wrote', 'engine', 7, NULL);
             INSERT INTO watch(text, created_at, after_message) VALUES ('visa', 1, 0);
             DROP TRIGGER matter_insert;
             INSERT INTO matter(id, title, status, model, prompt, author, sealed, keep,
                                created_at, updated_at, decided_at) VALUES
               (1, 'Lease', 'confirmed', 'm', 'p', 'model', 1, '[1]', 1, 9, 8),
               (2, 'Visa', 'declined', '', '', 'agent', 1, NULL, 1, 7, 7),
               (3, 'Mine', 'confirmed', '', '', 'person', 1, '[1]', 1, 6, 6),
               (4, 'Open', 'proposed', 'm', 'p', 'model', 1, NULL, 1, 5, NULL);",
        )
        .unwrap();
    }
    let s = Store::open(&dir).unwrap();
    s.write(|tx| {
        assert_eq!(iris_store::schema_version(tx)?, 87);
        let rows: Vec<(i64, String, i64)> = tx
            .prepare("SELECT sender_id, decision, at FROM sender_decision ORDER BY id")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        assert_eq!(
            rows,
            [
                (2, "trust".into(), 10),
                (3, "decline".into(), 20),
                (1, "accept".into(), 30)
            ]
        );
        let rows: Vec<(i64, String, i64)> = tx
            .prepare("SELECT matter_id, decision, at FROM matter_decision ORDER BY id")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        assert_eq!(rows, [(2, "decline".into(), 7), (1, "accept".into(), 8)]);
        // The record goes with its sender.
        tx.execute("DELETE FROM sender WHERE id = 3", [])?;
        let left: i64 = tx.query_row("SELECT count(*) FROM sender_decision", [], |r| r.get(0))?;
        assert_eq!(left, 2);
        Ok(())
    })
    .unwrap();
    assert_eq!(s.watches().unwrap().len(), 1);
    let _ = fs::remove_dir_all(&dir);
}

/// Migration 87 gives an older withdraw the time of the actions that it
/// cancelled. A withdraw that cancelled nothing has no time, so it gets no row.
#[test]
fn an_old_withdraw_gets_the_time_of_its_cancelled_actions() {
    let dir = std::env::temp_dir().join(format!("iris-withdrawal-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    drop(Store::open(&dir).unwrap());
    let db = dir.join("iris.db");
    fs::remove_file(&db).unwrap();
    {
        let c = Connection::open(&db).unwrap();
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for n in 1..=84 {
            let sql = fs::read_to_string(src.join(format!("schema_{n}.sql"))).unwrap();
            c.execute_batch(&sql).unwrap();
        }
        c.pragma_update(None, "user_version", 84).unwrap();
        c.execute_batch(
            "DROP TRIGGER changeset_insert; DROP TRIGGER action_insert;
             INSERT INTO changeset(id, author_kind, created_at, state, withdrawn_by) VALUES
               (1, 'triage', 1, 'withdrawn', 'person'),
               (2, 'triage', 1, 'withdrawn', 'person'),
               (3, 'triage', 1, 'open', NULL);
             INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args,
                                          state, decided_by, decided_at, reason) VALUES
               (1, 1, 1, 'archive', '{}', '{}', 'cancelled', 'author', 40, 'r'),
               (1, 1, 2, 'archive', '{}', '{}', 'denied', 'person', 90, 'r'),
               (2, 1, 1, 'archive', '{}', '{}', 'denied', 'person', 50, 'r'),
               (3, 1, 1, 'archive', '{}', '{}', 'denied', 'person', 60, 'r');",
        )
        .unwrap();
    }
    let s = Store::open(&dir).unwrap();
    let rows: Vec<(i64, i64)> = s
        .read(|c| {
            Ok(
                c.prepare("SELECT changeset_id, at FROM changeset_withdrawal")?
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<rusqlite::Result<_>>()?,
            )
        })
        .unwrap();
    assert_eq!(rows, [(1, 40)]);
    let _ = fs::remove_dir_all(&dir);
}
