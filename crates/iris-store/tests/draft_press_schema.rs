//! Migration 84: the order of the words of a draft (issue 1343), for the
//! drafts and the presses of an older store.

use std::fs;
use std::path::Path;

use iris_store::Store;
use rusqlite::Connection;

/// An older store has only times. A press at or after the last change of the
/// draft stays the newer one, and a press before it stays the older one.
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
        for n in 1..=83 {
            let sql = fs::read_to_string(src.join(format!("schema_{n}.sql"))).unwrap();
            c.execute_batch(&sql).unwrap();
        }
        c.pragma_update(None, "user_version", 83).unwrap();
        // Actions 1 and 2 made the drafts. Actions 3 and 4 are presses at 100
        // and 200.
        c.execute_batch(
            "INSERT INTO account(provider, address) VALUES ('gmail', 'owner@example.com');
             INSERT INTO changeset(author_kind, created_at) VALUES ('person', 0);
             INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
               VALUES (1, 1, 1, 'draft', '{}', '{}'), (1, 1, 2, 'draft', '{}', '{}'),
                      (1, 1, 3, 'draft', '{}', '{}'), (1, 1, 4, 'draft', '{}', '{}');
             DROP TRIGGER write_send_insert;
             INSERT INTO write_send(action_id, request_key, request_hash, flags, created_at)
               VALUES (3, '0123456789abcdef-3', printf('%064d', 3), '[]', 100),
                      (4, '0123456789abcdef-4', printf('%064d', 4), '[]', 200);
             INSERT INTO draft(account_id, provider_id, message_id_hdr, content, hash, raw,
                               action_id, created_at, updated_at)
               VALUES (1, 'r1', 'iris.1@example.com', '{}', 'h', x'00', 1, 0, 50),
                      (1, 'r2', 'iris.2@example.com', '{}', 'h', x'00', 2, 0, 200);",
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
    assert_eq!(rows(&s), [(1, 0), (2, 3)]);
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
    assert_eq!(rows(&s), [(1, 4), (2, 3)]);
    let _ = fs::remove_dir_all(&dir);
}
