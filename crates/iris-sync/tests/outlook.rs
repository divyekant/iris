//! The sync and the verify of an Outlook account through the Graph provider
//! (`iris_graph::Outlook`) against the fake Graph server (card R6-14,
//! spec `docs/specs/2026-11-17-outlook-provider.md`). No network.

use std::collections::{BTreeMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use iris_fakegraph::FakeGraph;
use iris_graph::{Config, Graph, Outlook};
use iris_store::Store;
use iris_sync::{sync, verify};
use iris_synth::Mailbox;

mod common;
use common::{count, data_dir, mirror_state, OWNER, TOKEN};

fn outlook(fake: &FakeGraph) -> Outlook {
    Outlook::new(Graph::new(Config {
        base_url: fake.base_url(),
        backoff_start: Duration::from_millis(5),
        backoff_max: Duration::from_millis(50),
        ..Config::default()
    }))
}

fn synced(name: &str, seed: u64, n: usize) -> (FakeGraph, Store, i64) {
    let fake = FakeGraph::start(Mailbox::new(seed, n)).unwrap();
    let store = Store::open(&data_dir(name)).unwrap();
    let account = store.add_account("outlook", OWNER).unwrap();
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    (fake, store, account)
}

/// The folder label that the mirror must give a message of `folder` (spec
/// section 6). The fake makes each message of Drafts a draft.
fn folder_label(folder: &str) -> String {
    match folder {
        "F-inbox" => "INBOX".into(),
        "F-deleted" => "TRASH".into(),
        "F-junk" => "SPAM".into(),
        "F-drafts" => "DRAFT".into(),
        f => format!("folder:{f}"),
    }
}

/// Zero differences, the same messages as the fake, and the folder label of
/// each message from the fake itself, not from the provider.
fn assert_same(fake: &FakeGraph, store: &Store, account: i64) {
    assert_same_but(fake, store, account, &[]);
}

/// [`assert_same`], with the folder label of each message of `but` given:
/// a received message that moved into Drafts is not a draft.
fn assert_same_but(fake: &FakeGraph, store: &Store, account: i64, but: &[(&str, &str)]) {
    let r = verify(store, &outlook(fake), account, TOKEN).unwrap();
    assert_eq!(r.differences, vec![], "verify");
    assert!(!r.resync);
    let truth = fake.messages();
    let mirror: BTreeMap<String, Vec<String>> = mirror_state(store).into_iter().collect();
    assert_eq!(
        mirror.keys().collect::<Vec<_>>(),
        truth.keys().collect::<Vec<_>>(),
        "the messages of the mirror"
    );
    for (id, folder) in &truth {
        let labels = &mirror[id];
        let folders: Vec<&String> = labels
            .iter()
            .filter(|l| {
                l.starts_with("folder:")
                    || ["INBOX", "TRASH", "SPAM", "DRAFT"].contains(&l.as_str())
            })
            .collect();
        let want = match but.iter().find(|(m, _)| m == id) {
            Some((_, label)) => label.to_string(),
            None => folder_label(folder),
        };
        assert_eq!(folders, vec![&want], "the folder of {id}");
    }
}

fn label_name(store: &Store, id: &str) -> Option<String> {
    store
        .read(|c| {
            Ok(
                c.query_row("SELECT name FROM label WHERE provider_id = ?1", [id], |r| {
                    r.get(0)
                })
                .ok(),
            )
        })
        .unwrap()
}

fn row(store: &Store, id: &str) -> (i64, Option<i64>) {
    store
        .read(|c| {
            Ok(c.query_row(
                "SELECT id, gone_at FROM message WHERE provider_id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap()
}

/// The first message of the fake in `folder`.
fn one_in(fake: &FakeGraph, folder: &str, skip: usize) -> String {
    fake.messages()
        .into_iter()
        .filter(|(_, f)| f == folder)
        .nth(skip)
        .map(|(id, _)| id)
        .expect("a message in the folder")
}

#[test]
fn an_outlook_mailbox_syncs_with_no_difference() {
    let (fake, store, account) = synced("o-clean", 31, 200);
    assert_same(&fake, &store, account);
    assert_eq!(
        label_name(&store, "folder:F-old").as_deref(),
        Some("Folders/Receipts/Projects/Old")
    );
    assert_eq!(
        label_name(&store, "folder:F-hidden").as_deref(),
        Some("Folders/Receipts/Hidden"),
        "a hidden child folder"
    );
    assert_eq!(
        label_name(&store, "folder:F-search"),
        None,
        "a search folder"
    );
    assert_eq!(
        label_name(&store, "folder:F-sent").as_deref(),
        Some("Folders/Sent Items"),
        "no SENT from the folder"
    );
    assert_eq!(
        label_name(&store, "category:Receipts").as_deref(),
        Some("Receipts")
    );
    assert_eq!(
        count(
            &store,
            "SELECT count(*) FROM message_label ml JOIN label l ON l.id = ml.label_id
             WHERE l.provider_id = 'SENT'"
        ),
        0,
        "SENT goes only to the copies that Iris sent"
    );
}

#[test]
fn a_move_a_delete_and_changes_reach_the_mirror() {
    let (fake, store, account) = synced("o-changes", 32, 200);
    let moved = one_in(&fake, "F-inbox", 0);
    let back = one_in(&fake, "F-archive", 0);
    let deleted = one_in(&fake, "F-inbox", 1);
    let tagged = one_in(&fake, "F-inbox", 2);
    let to_drafts = one_in(&fake, "F-inbox", 3);
    let to_sent = one_in(&fake, "F-inbox", 4);
    let (moved_row, _) = row(&store, &moved);
    let (back_row, _) = row(&store, &back);
    assert!(fake.move_message(&moved, "F-archive"));
    // The round of Inbox comes first: only the Removed of Archive shows this move.
    assert!(fake.move_message(&back, "F-inbox"));
    assert!(fake.delete_message(&deleted));
    assert!(fake.move_message(&to_drafts, "F-drafts"));
    assert!(fake.move_message(&to_sent, "F-sent"));
    assert!(fake.set_read(&tagged, false));
    assert!(fake.set_categories(&tagged, &["Travel", "travel", "Inbox"]));
    let new = fake.add_message(
        b"Message-ID: <new@example.com>\r\nFrom: a@example.com\r\nSubject: hi\r\n\r\nhello\r\n",
        "F-inbox",
    );

    let s = sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert!(!s.resync);
    assert_eq!(s.gone, 1);
    assert_eq!(
        row(&store, &moved),
        (moved_row, None),
        "a move keeps the row"
    );
    assert_eq!(row(&store, &back), (back_row, None));
    assert!(row(&store, &deleted).1.is_some(), "the delete");
    assert!(row(&store, &new).1.is_none(), "the new message");
    let hex = |s: &str| s.bytes().map(|b| format!("{b:02x}")).collect::<String>();
    assert_eq!(
        label_name(&store, "category:Travel"),
        Some(format!("Categories/Travel #{}", hex("Travel")))
    );
    assert_eq!(
        label_name(&store, "category:Inbox").as_deref(),
        Some("Categories/Inbox"),
        "a category with a system name"
    );
    // Received mail moved into Drafts or Sent Items is not proof of the owner.
    assert_same_but(&fake, &store, account, &[(&to_drafts, "folder:F-drafts")]);
    let labels: BTreeMap<String, Vec<String>> = mirror_state(&store).into_iter().collect();
    assert!(labels[&to_sent].contains(&"folder:F-sent".to_string()));
    assert!(!labels[&to_drafts].contains(&"DRAFT".to_string()));
}

/// The provider with a hook: `at` runs at each label read of a message, with
/// its ID (the sent source of the provider).
fn hooked(fake: &FakeGraph, at: impl Fn(&str) + Send + Sync + 'static) -> Outlook {
    outlook(fake).with_sent_source(move |id| {
        at(id);
        Ok(false)
    })
}

/// Issue #761: with any number of removals in one sync, a message that moves
/// again into a folder whose round ended has its last folder after the sync.
#[test]
fn a_second_move_after_1_000_removals_reaches_the_mirror() {
    let (fake, store, account) = synced("o-many", 35, 1_700);
    // The round of Inbox comes first, the round of Old later.
    let moved: Vec<String> = fake
        .messages()
        .into_iter()
        .filter(|(_, f)| f == "F-inbox")
        .map(|(id, _)| id)
        .collect();
    assert!(moved.len() > 1_000, "{}", moved.len());
    // A message of Old before the last moved messages: its read shows that
    // the round of Old runs.
    let marker = one_in(&fake, "F-old", 0);
    assert!(fake.set_read(&marker, false) && fake.set_read(&marker, true));
    for id in &moved {
        assert!(fake.move_message(id, "F-old"));
    }
    let fake = Arc::new(fake);
    let last: Vec<String> = moved[moved.len() - 5..].to_vec();
    let again: HashSet<String> = last.iter().cloned().collect();
    let done = Mutex::new(HashSet::new());
    let old_round = AtomicBool::new(false);
    let f = fake.clone();
    // The round of Old lists one of the last messages: it moves back to Inbox
    // at once.
    let mail = hooked(&fake, move |id| {
        if id == marker {
            old_round.store(true, Ordering::SeqCst);
        }
        if old_round.load(Ordering::SeqCst)
            && again.contains(id)
            && done.lock().unwrap().insert(id.to_string())
        {
            assert!(f.move_message(id, "F-inbox"));
        }
    });
    let s = sync(&store, &mail, account, TOKEN).unwrap();
    assert!(!s.resync);
    assert_eq!(s.gone, 0);
    let mirror: BTreeMap<String, Vec<String>> = mirror_state(&store).into_iter().collect();
    for id in &moved {
        let want = if last.contains(id) {
            "INBOX"
        } else {
            "folder:F-old"
        };
        assert!(
            mirror[id].contains(&want.to_string()),
            "{id}: {:?}",
            mirror[id]
        );
    }
    assert_eq!(count(&store, "SELECT count(*) FROM sync_seen"), 0);
}

/// Issue #654: a message that is deleted after its fetch, before the first
/// `changes` of the first sync, is gone after that sync. A message that only
/// moved stays.
#[test]
fn a_delete_during_the_first_sync_reaches_the_mirror() {
    let fake = Arc::new(FakeGraph::start(Mailbox::new(36, 200)).unwrap());
    let store = Store::open(&data_dir("o-first-delete")).unwrap();
    let account = store.add_account("outlook", OWNER).unwrap();
    let deleted = one_in(&fake, "F-inbox", 0);
    let (f, victim) = (fake.clone(), deleted.clone());
    // The first label read of the message is its fetch.
    let mail = hooked(&fake, move |id| {
        if id == victim {
            f.delete_message(id);
        }
    });
    let s = sync(&store, &mail, account, TOKEN).unwrap();
    assert_eq!(s.gone, 1);
    assert!(row(&store, &deleted).1.is_some(), "the delete");
    assert_same(&fake, &store, account);
}

/// Issue #654, for the full resync: the message is deleted after the list of
/// the resync named it.
#[test]
fn a_delete_during_a_full_resync_reaches_the_mirror() {
    let (fake, store, account) = synced("o-resync-delete", 37, 200);
    let deleted = one_in(&fake, "F-inbox", 0);
    let new = fake.add_message(
        b"Message-ID: <n2@example.com>\r\nFrom: a@example.com\r\nSubject: hi\r\n\r\nhello\r\n",
        "F-inbox",
    );
    fake.expire_delta_before(fake.seq());
    let fake = Arc::new(fake);
    let (f, victim) = (fake.clone(), deleted.clone());
    // The resync fetches the new message after its list.
    let mail = hooked(&fake, move |id| {
        if id == new {
            f.delete_message(&victim);
        }
    });
    let s = sync(&store, &mail, account, TOKEN).unwrap();
    assert!(s.resync);
    assert!(row(&store, &deleted).1.is_some(), "the delete");
    assert_same(&fake, &store, account);
}

/// A sync that stops in the rounds of a full list starts again and marks no
/// message gone by mistake.
#[test]
fn a_stop_during_the_full_list_marks_no_message_gone() {
    let fake = FakeGraph::start(Mailbox::new(38, 200)).unwrap();
    let store = Store::open(&data_dir("o-stop")).unwrap();
    let account = store.add_account("outlook", OWNER).unwrap();
    iris_sync::first_sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    let last = fake.messages().into_iter().next_back().unwrap().0;
    let mail = outlook(&fake).with_sent_source(move |id| {
        if id == last {
            Err("stop".into())
        } else {
            Ok(false)
        }
    });
    assert!(sync(&store, &mail, account, TOKEN).is_err());
    let s = sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!((s.gone, s.failed), (0, 0));
    assert_same(&fake, &store, account);
}

/// The label IDs of `id` in the mirror.
fn labels_in(store: &Store, id: &str) -> Vec<String> {
    store
        .read(|c| {
            let mut st = c.prepare(
                "SELECT l.provider_id FROM message m
                 JOIN message_label ml ON ml.message_id = m.id JOIN label l ON l.id = ml.label_id
                 WHERE m.provider_id = ?1",
            )?;
            let rows = st.query_map([id], |r| r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .unwrap()
}

/// Issue #656: a category that the master list does not have is a label while
/// a message has it: after a first sync, a change, a quiet sync, a verify and
/// a full resync.
#[test]
fn a_category_outside_the_master_list_is_mirrored() {
    let fake = FakeGraph::start(Mailbox::new(39, 200)).unwrap();
    let (a, b) = (one_in(&fake, "F-inbox", 0), one_in(&fake, "F-inbox", 1));
    fake.unlist_category("Other app");
    fake.unlist_category("receipts");
    assert!(fake.set_categories(&a, &["Other app"]));
    let store = Store::open(&data_dir("o-unlisted")).unwrap();
    let account = store.add_account("outlook", OWNER).unwrap();
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    let other = "category:Other app".to_string();
    assert!(labels_in(&store, &a).contains(&other), "the first sync");
    assert_eq!(label_name(&store, &other).as_deref(), Some("Other app"));

    // A second one, equal under case folding to a listed category.
    assert!(fake.set_categories(&b, &["receipts"]));
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert!(labels_in(&store, &b).contains(&"category:receipts".to_string()));
    assert_eq!(
        label_name(&store, "category:receipts").as_deref(),
        Some("Categories/receipts #7265636569707473")
    );
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert!(labels_in(&store, &a).contains(&other), "a quiet sync");
    assert_same(&fake, &store, account);

    // The links of the last sync hold an older sequence number.
    assert!(fake.set_read(&b, false) && fake.set_read(&b, true));
    fake.expire_delta_before(fake.seq());
    assert!(
        sync(&store, &outlook(&fake), account, TOKEN)
            .unwrap()
            .resync
    );
    assert!(labels_in(&store, &a).contains(&other), "a full resync");
    assert_same(&fake, &store, account);

    // The label goes with its last message.
    assert!(fake.set_categories(&a, &[]));
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!(label_name(&store, &other), None);
    assert_same(&fake, &store, account);

    // Also when its last message is deleted.
    let receipts = "category:receipts";
    assert!(label_name(&store, receipts).is_some());
    assert!(fake.delete_message(&b));
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!(label_name(&store, receipts), None);
    assert_same(&fake, &store, account);
}

/// Issue #656: a message that no page of the full list names, because it moved
/// between the rounds of two folders, keeps a new category that only it has.
#[test]
fn a_new_category_of_an_unlisted_message_reaches_the_mirror() {
    let fake = Arc::new(FakeGraph::start(Mailbox::new(41, 200)).unwrap());
    fake.unlist_category("Other app");
    let store = Store::open(&data_dir("o-unlisted-move")).unwrap();
    let account = store.add_account("outlook", OWNER).unwrap();
    let (marker, moved) = (one_in(&fake, "F-archive", 0), one_in(&fake, "F-old", 0));
    let (f, id_of_moved, reads) = (fake.clone(), moved.clone(), Mutex::new(0));
    let mail = hooked(&fake, move |id| {
        if id == marker {
            let mut reads = reads.lock().unwrap();
            *reads += 1;
            // The first read is the fetch. The second is the round of
            // Archive, after the round of Inbox and before the round of Old.
            if *reads == 2 {
                assert!(f.move_message(&id_of_moved, "F-inbox"));
                assert!(f.set_categories(&id_of_moved, &["Other app"]));
            }
        }
    });
    let s = sync(&store, &mail, account, TOKEN).unwrap();
    assert_eq!((s.gone, s.failed), (0, 0));
    let labels = labels_in(&store, &moved);
    assert!(labels.contains(&"INBOX".to_string()), "{labels:?}");
    assert!(
        labels.contains(&"category:Other app".to_string()),
        "{labels:?}"
    );
    // The address is the one of the new folder too (issue 1313).
    assert_eq!(web_links(&store), addresses(&fake));
    assert_same(&fake, &store, account);
}

/// Issue #657: the count of list requests of a verify does not grow with the
/// count of labels.
#[test]
fn a_verify_reads_the_mailbox_one_time_for_all_labels() {
    let (fake, store, account) = synced("o-lists", 40, 200);
    let rounds = |fake: &FakeGraph| {
        let from = fake.requests().len();
        assert_same(fake, &store, account);
        fake.requests()[from..]
            .iter()
            .filter(|r| r.contains("/messages/delta"))
            .count()
    };
    let before = rounds(&fake);
    for i in 0..10 {
        let id = one_in(&fake, "F-inbox", i);
        assert!(fake.set_categories(&id, &[&format!("Color {i}")]));
    }
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!(rounds(&fake), before);
}

#[test]
fn an_expired_link_starts_a_full_resync() {
    let (fake, store, account) = synced("o-expired", 33, 200);
    let moved = one_in(&fake, "F-inbox", 0);
    let deleted = one_in(&fake, "F-inbox", 1);
    assert!(fake.move_message(&moved, "F-old"));
    assert!(fake.delete_message(&deleted));
    // The links of the first sync hold an older sequence number.
    fake.expire_delta_before(fake.seq());

    let s = sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert!(s.resync, "a full resync");
    assert!(row(&store, &deleted).1.is_some(), "the delete");
    assert!(row(&store, &moved).1.is_none(), "the move");
    assert_eq!(web_links(&store), addresses(&fake));
    assert_same(&fake, &store, account);
}

#[test]
fn a_second_sync_with_no_change_changes_nothing() {
    let (fake, store, account) = synced("o-quiet", 34, 120);
    let before = mirror_state(&store);
    let s = sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!((s.fetched, s.gone, s.failed, s.resync), (0, 0, 0, false));
    assert_eq!(mirror_state(&store), before);
}

/// The address that Outlook gives for each message now.
fn addresses(fake: &FakeGraph) -> BTreeMap<String, Option<String>> {
    let at = |(id, folder)| {
        let link = format!("https://outlook.example/owa/?ItemID={id}-{folder}");
        (id, Some(link))
    };
    fake.messages().into_iter().map(at).collect()
}

/// The address of each message that the mailbox has, in the mirror.
fn web_links(store: &Store) -> BTreeMap<String, Option<String>> {
    store
        .read(|c| {
            let mut st =
                c.prepare("SELECT provider_id, web_link FROM message WHERE gone_at IS NULL")?;
            let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(rows.collect::<Result<_, _>>()?)
        })
        .unwrap()
}

/// Issue 1313: each mail has the address that Outlook gives now, also after a move, and also
/// a mail that an older Iris stored with no address (migration 90 empties the cursor).
#[test]
fn each_mail_has_its_address_in_outlook() {
    let (fake, store, account) = synced("o-address", 35, 120);
    let truth = || addresses(&fake);
    assert_eq!(web_links(&store), truth(), "the first sync");

    let moved = one_in(&fake, "F-inbox", 0);
    assert!(fake.move_message(&moved, "F-archive"));
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!(web_links(&store), truth(), "after a move");
    // Graph gives no address of the new folder: the old one is wrong.
    fake.hide_web_links(true);
    assert!(fake.move_message(&moved, "F-inbox"));
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!(web_links(&store)[&moved], None);
    fake.hide_web_links(false);
    assert!(fake.move_message(&moved, "F-archive"));
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!(web_links(&store), truth(), "after the next move");

    // A store of an older Iris: no column, and the delta links that do not ask for the address.
    store
        .write(|tx| {
            Ok(tx.execute_batch(
                "ALTER TABLE message DROP COLUMN web_link; PRAGMA user_version = 89;",
            )?)
        })
        .unwrap();
    let dir = store.dir().to_path_buf();
    drop(store);
    let store = Store::open(&dir).unwrap();
    assert!(web_links(&store).values().all(Option::is_none));
    let asked = fake.requests().len();
    let s = sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!((s.fetched, s.gone, s.failed, s.resync), (0, 0, 0, false));
    assert_eq!(web_links(&store), truth(), "after the migration");
    let raw = |r: &&String| r.contains("$value");
    assert_eq!(fake.requests()[asked..].iter().filter(raw).count(), 0);
    assert_same(&fake, &store, account);
}

/// Issue #1350: the cursor after a full list holds the delta links, so a
/// sync with no change names no missing message. Only the try of each hour
/// asks for it.
#[test]
fn a_missing_message_is_asked_for_at_most_one_time_in_an_hour() {
    let (fake, store, account) = synced("o-missing", 35, 30);
    let id = one_in(&fake, "F-inbox", 0);
    let now = std::time::UNIX_EPOCH.elapsed().unwrap().as_millis() as i64;
    let tried = |ago: i64| {
        store
            .write(|tx| {
                tx.execute(
                    "UPDATE message SET fetched_at = NULL WHERE provider_id = ?1",
                    [&id],
                )?;
                tx.execute(
                    "INSERT INTO missing_try(message_id, tried_at)
                     SELECT id, ?2 FROM message WHERE provider_id = ?1
                     ON CONFLICT DO UPDATE SET tried_at = excluded.tried_at",
                    (&id, now - ago),
                )?;
                Ok(())
            })
            .unwrap()
    };
    let asked = || {
        let before = fake.requests().len();
        sync(&store, &outlook(&fake), account, TOKEN).unwrap();
        let all = fake.requests();
        all[before..].iter().filter(|r| r.contains(&id)).count()
    };
    tried(0);
    assert_eq!((asked(), asked()), (0, 0), "within the hour");
    tried(3_600_001);
    assert!(asked() > 0, "after the hour");
}

/// HTTP 410 for the first read of the message `id` by its ID in the next sync of
/// `fake`, which is `synced(_, 35, 30)` after `change`. A twin mailbox says which
/// request this is.
fn refuse_the_read_of(fake: &FakeGraph, id: &str, twin: &str, change: impl Fn(&FakeGraph)) {
    let (twin, store, account) = synced(twin, 35, 30);
    change(&twin);
    let before = twin.requests().len();
    sync(&store, &outlook(&twin), account, TOKEN).unwrap();
    let requests = twin.requests().split_off(before);
    let read = format!("/me/messages/{id}?");
    let nth = requests.iter().position(|r| r.contains(&read)).unwrap();
    fake.fail_next(&[vec![(0, None); nth], vec![(410, None)]].concat());
}

/// The sync reads a message that left a folder by its ID. A refusal of this
/// read (HTTP 410) stops no sync: the message is missing, and in its hour no
/// sync asks for it, also when it moves again. Its next try gives its folder.
#[test]
fn a_moved_message_that_the_provider_refuses_stops_no_sync() {
    let (fake, store, account) = synced("o-left-refused", 35, 30);
    let missing = "SELECT count(*) FROM message WHERE fetched_at IS NULL AND gone_at IS NULL";
    let id = one_in(&fake, "F-inbox", 0);
    let moved = |fake: &FakeGraph| assert!(fake.move_message(&id, "F-old"));
    moved(&fake);
    refuse_the_read_of(&fake, &id, "o-left-refused-twin", moved);
    let s = sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!((s.failed, count(&store, missing)), (1, 1));
    assert_eq!(web_links(&store)[&id], None, "the old address is wrong");

    let new = fake.add_message(b"Subject: later\r\n\r\nx\r\n", "F-inbox");
    assert!(fake.move_message(&id, "F-archive"));
    let before = fake.requests().len();
    let s = sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!((s.failed, count(&store, missing)), (0, 1));
    assert!(row(&store, &new).1.is_none(), "the later mail is here");
    assert!(!fake.requests()[before..].iter().any(|r| r.contains(&id)));

    store
        .write(|tx| {
            tx.execute("UPDATE missing_try SET tried_at = tried_at - 3600001", [])?;
            Ok(())
        })
        .unwrap();
    sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!(count(&store, missing), 0);
    assert_eq!(web_links(&store), addresses(&fake));
    assert_same(&fake, &store, account);
}

/// The same for a message that the mirror does not have. It is in no folder, so
/// it is not missing.
#[test]
fn a_refused_message_that_the_mirror_does_not_have_stops_no_sync() {
    let (fake, store, account) = synced("o-left-unknown", 35, 30);
    let id = one_in(&fake, "F-inbox", 0);
    store
        .write(|tx| Ok(tx.execute("DELETE FROM message WHERE provider_id = ?1", [&id])?))
        .unwrap();
    let deleted = |fake: &FakeGraph| assert!(fake.delete_message(&id));
    deleted(&fake);
    refuse_the_read_of(&fake, &id, "o-left-unknown-twin", deleted);
    let before = fake.requests().len();
    let s = sync(&store, &outlook(&fake), account, TOKEN).unwrap();
    assert_eq!(s.failed, 1);
    assert!(fake.requests()[before..].iter().any(|r| r.contains(&id)));
    assert_same(&fake, &store, account);
}
