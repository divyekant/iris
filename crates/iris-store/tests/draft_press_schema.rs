//! Migration 85: the order of the words of a draft (issue 1343), for the
//! drafts and the presses of an older store.

use std::fs;
use std::path::Path;

use iris_store::Store;
use rusqlite::Connection;

/// An older store has no table for the order. But each writer of a draft row is
/// an action, and the actions of one draft run one after the other. So the IDs of
/// the actions give the order, also when the clock went back between two of them.
#[test]
fn an_old_store_keeps_the_order_of_its_words() {
    let dir = std::env::temp_dir().join(format!("iris-draft-press-{}", std::process::id()));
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
        // Actions 1 to 3 made the drafts 1 to 3. Actions 4 to 8 are presses.
        // The clock went back after the actions 4 and 6.
        c.execute_batch(
            "INSERT INTO account(provider, address) VALUES ('gmail', 'owner@example.com');
             INSERT INTO changeset(author_kind, created_at) VALUES ('person', 0);
             INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
               WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 8)
               SELECT 1, 1, i, 'draft', '{}', '{}' FROM n;
             DROP TRIGGER write_send_insert;
             INSERT INTO write_send(action_id, request_key, request_hash, flags, created_at)
               SELECT id, '0123456789abcdef-' || id, printf('%064d', id), '[]',
                      CASE id WHEN 4 THEN 1900 WHEN 6 THEN 1900 ELSE 1000 END
               FROM changeset_action WHERE id > 3;
             INSERT INTO draft(account_id, provider_id, message_id_hdr, content, hash, raw,
                               action_id, created_at, updated_at)
               VALUES (1, 'r1', 'iris.1@example.com', '{}', 'h', x'00', 1, 0, 50),
                      (1, 'r2', 'iris.2@example.com', '{}', 'h', x'00', 2, 0, 2000),
                      (1, 'r3', 'iris.3@example.com', '{}', 'h', x'00', 3, 0, 1100);
             INSERT INTO action_draft VALUES (4, 2), (5, 2), (6, 3), (7, 3), (8, 1);
             -- Press 4 changed draft 2, and then press 5 stopped.
             -- Press 6 changed draft 3, and then press 7 found that a mail
             -- program changed it. Iris then took these words into the row.
             DROP TRIGGER action_state;
             UPDATE changeset_action SET state = 'approved', decided_by = 'person', decided_at = 900;
             UPDATE changeset_action SET state = 'applied' WHERE id IN (1, 2, 3, 4, 6);
             UPDATE changeset_action SET state = 'denied', decided_by = 'engine', reason = 'x',
                 decided_at = CASE id WHEN 7 THEN 1100 ELSE 1050 END
               WHERE id IN (5, 7, 8);",
        )
        .unwrap();
    }
    let s = Store::open(&dir).unwrap();
    let rows = |s: &Store| -> Vec<(i64, i64)> {
        s.read(|c| {
            let mut st = c.prepare("SELECT draft_id, action_id FROM draft_press ORDER BY 1")?;
            let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .unwrap()
    };
    assert_eq!(rows(&s), [(1, 0), (2, 4), (3, 7)]);
    // From now on each change of the words names the newest press. A new
    // provider ID is no change of the words.
    s.write(|tx| {
        tx.execute_batch(
            "UPDATE draft SET provider_id = 'r9' WHERE id = 2;
             UPDATE draft SET content = '{\"a\":1}', updated_at = 1 WHERE id = 1;",
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(rows(&s), [(1, 8), (2, 4), (3, 7)]);
    let _ = fs::remove_dir_all(&dir);
}
