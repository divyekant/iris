//! The memory of an undo does not grow with the count of the messages of its
//! entry (specification 2, section 9). This file has one test: the counter
//! sees each allocation of the process.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};

use iris_store::{NewMessage, Store};

struct Counting;

static NOW: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let p = unsafe { System.alloc(l) };
        if !p.is_null() {
            let n = NOW.fetch_add(l.size(), SeqCst) + l.size();
            PEAK.fetch_max(n, SeqCst);
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        unsafe { System.dealloc(p, l) };
        NOW.fetch_sub(l.size(), SeqCst);
    }
}

#[global_allocator]
static A: Counting = Counting;

/// An applied `archive` of the messages 1 to `n`. Gives its ledger row ID.
fn archived(store: &Store, n: i64) -> i64 {
    store
        .write(|tx| {
            tx.execute_batch(
                "INSERT INTO changeset(author_kind, created_at) VALUES ('person', 0);
                 INSERT INTO changeset_action(changeset_id, revision, n, verb, targets, args)
                 SELECT max(id), 1, 1, 'archive', '{\"messages\":[\"m-1\"]}', '{}' FROM changeset;",
            )?;
            let a = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO action_message(action_id, message_id)
                 SELECT ?1, id FROM message WHERE id <= ?2",
                [a, n],
            )?;
            let (_, hash) = iris_changeset::hash(tx, a).unwrap();
            tx.execute(
                "UPDATE changeset_action SET hash = ?2 WHERE id = ?1",
                rusqlite::params![a, hash],
            )?;
            tx.execute(
                "UPDATE changeset SET why = 'Tidy up.', submitted_at = 1
                 WHERE id = (SELECT changeset_id FROM changeset_action WHERE id = ?1)",
                [a],
            )?;
            tx.execute(
                "UPDATE changeset_action SET state = 'approved', decided_by = 'person', decided_at = 1
                 WHERE id = ?1",
                [a],
            )?;
            tx.execute(
                "INSERT INTO ledger(action_id, account_id, ops, state, undo, at)
                 VALUES (?1, 1, '{}', 'writing', 'inverse', 1)",
                [a],
            )?;
            let l = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO ledger_message(ledger_id, message_id, call, pre, post)
                 SELECT ?1, id, 1, '[\"INBOX\"]', '[]' FROM message WHERE id <= ?2",
                [l, n],
            )?;
            tx.execute("UPDATE ledger SET call = 1 WHERE id = ?1", [l])?;
            tx.execute("UPDATE ledger_message SET done = 1 WHERE ledger_id = ?1", [l])?;
            tx.execute("UPDATE ledger SET state = 'applied' WHERE id = ?1", [l])?;
            Ok(l)
        })
        .unwrap()
}

/// Start the undo of one message, then of the entry. Give the peak of Rust
/// heap bytes during the second one, above the heap before it.
fn rest_peak(store: &Store, n: i64) -> usize {
    let l = archived(store, n);
    iris_apply::undo_messages(store, l, &[1], 1).unwrap();
    let base = NOW.load(SeqCst);
    PEAK.store(base, SeqCst);
    let rest = iris_apply::undo(store, l, 1).unwrap();
    let peak = PEAK.load(SeqCst) - base;
    let count: i64 = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT count(*) FROM action_message WHERE action_id = ?1",
                [rest[0]],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(count, n - 1);
    peak
}

#[test]
fn the_memory_of_an_undo_does_not_grow_with_its_messages() {
    let dir = std::env::temp_dir().join(format!("iris-undo-memory-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    let a = store.add_account("gmail", "owner@example.com").unwrap();
    store
        .put_labels(a, &[("INBOX", "INBOX", "system")])
        .unwrap();
    for chunk in (0..10_000).collect::<Vec<i64>>().chunks(1000) {
        let batch: Vec<NewMessage> = chunk
            .iter()
            .map(|i| NewMessage {
                provider_id: format!("g{i}"),
                thread_provider_id: format!("t{i}"),
                ..Default::default()
            })
            .collect();
        store.put_messages(a, &batch).unwrap();
    }
    // The first undo fills the caches.
    rest_peak(&store, 100);
    let small = rest_peak(&store, 100);
    let large = rest_peak(&store, 10_000);
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
    // A list of the IDs is 80 KB.
    assert!(large < small + 32 * 1024, "{small} and {large} bytes");
}
