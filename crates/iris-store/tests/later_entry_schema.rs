//! Migration 80: an answer to a thing to do also ends the conversation of its
//! mail (card R6-26, docs/specs/2026-12-25-later-and-decisions.md).

use std::fs;
use std::path::Path;

use iris_store::Store;
use rusqlite::Connection;

/// The things that a person set aside before the migration stay as they are,
/// and the entry of a row does not change.
#[test]
fn an_old_store_keeps_what_the_person_set_aside() {
    let dir = std::env::temp_dir().join(format!("iris-later-entry-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    drop(Store::open(&dir).unwrap());
    let db = dir.join("iris.db");
    fs::remove_file(&db).unwrap();
    {
        let c = Connection::open(&db).unwrap();
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for n in 1..=79 {
            let sql = fs::read_to_string(src.join(format!("schema_{n}.sql"))).unwrap();
            c.execute_batch(&sql).unwrap();
        }
        c.pragma_update(None, "user_version", 79).unwrap();
        c.execute_batch(
            "INSERT INTO later(kind, row_id, until, mark, since) VALUES
               ('v', 7, '2026-01-02', 5, 1), ('g', 8, '2026-01-03', 6, 2);
             UPDATE later SET ended_at = 3, back = 1 WHERE row_id = 8;",
        )
        .unwrap();
    }
    let s = Store::open(&dir).unwrap();
    s.write(|tx| {
        type Row = (i64, String, Option<i64>, i64, Option<i64>);
        let rows: Vec<Row> = tx
            .prepare("SELECT row_id, until, ended_at, back, entry FROM later ORDER BY id")?
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        assert_eq!(
            rows,
            [
                (7, "2026-01-02".into(), None, 0, None),
                (8, "2026-01-03".into(), Some(3), 1, None)
            ]
        );
        for sql in [
            "UPDATE later SET entry = 1 WHERE row_id = 7",
            "INSERT INTO later(kind, row_id, until, mark, since, entry)
               VALUES ('v', 9, '2026-01-02', 5, 1, 0)",
        ] {
            assert!(tx.execute(sql, []).is_err(), "{sql}");
        }
        Ok(())
    })
    .unwrap();
    let _ = fs::remove_dir_all(&dir);
}
