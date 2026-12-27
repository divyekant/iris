//! A full list is written in parts (issue #1377): the memory for it does not grow with the
//! list. A test of its own, because it counts each allocation of the process.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};

use iris_store::Store;

struct Count;

static NOW: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

// SAFETY: each call goes to `System` with the same arguments.
unsafe impl GlobalAlloc for Count {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        PEAK.fetch_max(NOW.fetch_add(l.size(), SeqCst) + l.size(), SeqCst);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        NOW.fetch_sub(l.size(), SeqCst);
        unsafe { System.dealloc(p, l) }
    }
}

#[global_allocator]
static COUNT: Count = Count;

#[test]
fn the_memory_for_a_full_list_does_not_grow_with_it() {
    let dir = std::env::temp_dir().join(format!("iris-api-list-memory-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    // Each thing but the first is a possible duplicate: of the first, or of the one before it.
    store
        .write(|tx| {
            tx.execute_batch(
                r#"INSERT INTO account (id, provider, address) VALUES (1, 'gmail', 'me@example.com');
                   WITH RECURSIVE n(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM n WHERE n < 20000)
                   INSERT INTO item(id, form, account_id, status, doc, created_at, updated_at, duplicate_of)
                   SELECT n, 'commitment', 1, 'open', '{"form": "commitment", "direction": "you_owe"}', n, n,
                          CASE WHEN n > 1 THEN iif(n % 2, 1, n - 1) END FROM n;"#,
            )?;
            Ok(())
        })
        .unwrap();
    // The answer goes to nothing, so only the work of the engine counts.
    let peak = |rows: u32| {
        let before = NOW.load(SeqCst);
        PEAK.store(before, SeqCst);
        let done = iris_api::write_list(&store, 1, "todo", &[rows, 0, 0, 0], &mut std::io::sink());
        assert!(done.unwrap());
        PEAK.load(SeqCst) - before
    };
    peak(2_000);
    let (few, many) = (peak(2_000), peak(20_000));
    let _ = std::fs::remove_dir_all(&dir);
    // 18,000 row IDs alone are 144 KB.
    assert!(
        many < few + 20_000,
        "{few} bytes for 2,000, {many} for 20,000"
    );
}
