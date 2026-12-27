//! The incremental sync, the full resync and the failed message, against
//! the fake Gmail server (specification 1, sections 4.3, 4.4 and 4.7, and
//! the test plan of section 10). No network.

use iris_fakegmail::FakeGmail;
use iris_store::Store;
use iris_sync::{sync, Error, KIND_RESYNC, RESYNC_GONE};
use iris_synth::Mailbox;

mod common;
use common::*;

fn synced(name: &str, seed: u64, n: usize) -> (FakeGmail, Store, i64) {
    let fake = FakeGmail::start(Mailbox::new(seed, n)).unwrap();
    let store = Store::open(&data_dir(name)).unwrap();
    let account = store.add_account("gmail", OWNER).unwrap();
    sync(&store, &client(fake.base_url()), account, TOKEN).unwrap();
    (fake, store, account)
}

fn latest(fake: &FakeGmail) -> u64 {
    client(fake.base_url())
        .profile(TOKEN)
        .unwrap()
        .cursor
        .parse()
        .unwrap()
}

fn gone_at(store: &Store, id: &str) -> Option<i64> {
    store
        .read(|c| {
            Ok(c.query_row(
                "SELECT gone_at FROM message WHERE provider_id = ?1",
                [id],
                |r| r.get(0),
            )?)
        })
        .unwrap()
}

fn log_kinds(store: &Store) -> Vec<String> {
    store
        .read(|c| {
            let mut st = c.prepare("SELECT kind FROM sync_log ORDER BY id")?;
            let rows = st.query_map([], |r| r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .unwrap()
}

/// An item with these source messages. `status` `gone` saves `open` as the
/// status before it.
fn add_item(store: &Store, account: i64, sources: &[&str], status: &str) -> i64 {
    store
        .write(|tx| {
            let before = (status == "gone").then_some("open");
            tx.execute(
                "INSERT INTO item(form, account_id, status, status_before_gone, doc, created_at, updated_at)
                 VALUES ('commitment', ?1, ?2, ?3, '{}', 0, 0)",
                rusqlite::params![account, status, before],
            )?;
            let item = tx.last_insert_rowid();
            for s in sources {
                tx.execute(
                    "INSERT INTO item_source(item_id, message_id, role)
                     SELECT ?1, id, 'origin' FROM message WHERE provider_id = ?2",
                    rusqlite::params![item, s],
                )?;
            }
            Ok(item)
        })
        .unwrap()
}

fn item_status(store: &Store, item: i64) -> (String, Option<String>) {
    store
        .read(|c| {
            Ok(c.query_row(
                "SELECT status, status_before_gone FROM item WHERE id = ?1",
                [item],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap()
}

#[test]
fn an_item_is_gone_when_each_source_is_gone() {
    let (fake, store, account) = synced("item-gone", 16, 50);
    let item = add_item(&store, account, &[&FakeGmail::id_of(7)], "open");
    assert!(fake.delete_message(&FakeGmail::id_of(7)));
    sync(&store, &client(fake.base_url()), account, TOKEN).unwrap();
    assert_eq!(
        item_status(&store, item),
        ("gone".into(), Some("open".into()))
    );
}

#[test]
fn the_first_sync_ends_with_a_ready_mirror() {
    let (fake, store, _) = synced("ready", 3, 150);
    let (kind, start, step, history) = sync_state(&store);
    assert_eq!((kind, start, step), (None, None, None));
    assert_eq!(history, Some(latest(&fake).to_string()));
    assert_eq!(
        count(
            &store,
            "SELECT count(*) FROM account WHERE mirror_ready_at IS NOT NULL"
        ),
        1
    );
    assert_eq!(mirror_state(&store), fake_state(&fake));
    assert_eq!(log_kinds(&store), vec!["first"]);
}

#[test]
fn new_mail_label_changes_and_deletes_reach_the_mirror() {
    let (fake, store, account) = synced("changes", 5, 200);
    let gmail = client(fake.base_url());
    let new = fake.add_message(
        b"From: a@example.org\r\nSubject: new\r\n\r\nhello\r\n",
        &["INBOX", "UNREAD"],
    );
    assert!(fake.modify_labels(&FakeGmail::id_of(5), &["STARRED", "Label_1"], &["INBOX"]));
    assert!(fake.delete_message(&FakeGmail::id_of(9)));

    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert_eq!((s.fetched, s.gone, s.failed, s.resync), (1, 1, 0, false));
    assert_eq!(s.history_id, latest(&fake).to_string());
    assert_eq!(sync_state(&store).3, Some(s.history_id.to_string()));
    assert!(gone_at(&store, &FakeGmail::id_of(9)).is_some());
    assert!(gone_at(&store, &new).is_none());
    assert_eq!(mirror_state(&store), fake_state(&fake));

    // A sync with no change fetches nothing.
    let before = raw_requests(&fake);
    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert_eq!((s.fetched, s.gone), (0, 0));
    assert_eq!(raw_requests(&fake), before);
}

#[test]
fn a_message_added_and_deleted_before_a_sync() {
    let (fake, store, account) = synced("add-delete", 6, 50);
    let id = fake.add_message(b"Subject: short\r\n\r\nx\r\n", &["INBOX"]);
    assert!(fake.delete_message(&id));

    let s = sync(&store, &client(fake.base_url()), account, TOKEN).unwrap();
    assert_eq!(s.history_id, latest(&fake).to_string());
    assert_eq!(sync_state(&store).3, Some(s.history_id.to_string()));
    let rows = count(
        &store,
        &format!("SELECT count(*) FROM message WHERE provider_id = '{id}'"),
    );
    assert_eq!(rows, 0, "a message that Gmail deleted is not saved");
    assert_eq!(mirror_state(&store), fake_state(&fake));
}

#[test]
fn a_message_added_record_of_a_known_message_sets_its_labels_without_a_fetch() {
    let (fake, store, account) = synced("known-added", 8, 60);
    let victim = FakeGmail::id_of(3);
    store
        .write(|tx| {
            tx.execute(
                "DELETE FROM message_label WHERE message_id =
                   (SELECT id FROM message WHERE provider_id = ?1)",
                [&victim],
            )?;
            // From the first history ID: a messageAdded record for each message.
            tx.execute("UPDATE account SET history_id = '100000'", [])?;
            Ok(())
        })
        .unwrap();
    assert_ne!(mirror_state(&store), fake_state(&fake));

    let before = raw_requests(&fake);
    let s = sync(&store, &client(fake.base_url()), account, TOKEN).unwrap();
    assert_eq!(s.fetched, 0);
    assert_eq!(raw_requests(&fake), before, "no message is fetched again");
    assert_eq!(mirror_state(&store), fake_state(&fake));
}

#[test]
fn a_label_rename_and_delete_reach_the_label_rows() {
    let (fake, store, account) = synced("labels", 9, 200);
    let with_label_2 = "SELECT count(*) FROM message_label ml JOIN label l ON l.id = ml.label_id
                        WHERE l.provider_id = 'Label_2'";
    assert!(count(&store, with_label_2) > 0);
    assert!(fake.rename_label("Label_1", "Bills"));
    assert!(fake.delete_label("Label_2"));

    sync(&store, &client(fake.base_url()), account, TOKEN).unwrap();
    let name: String = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT name FROM label WHERE provider_id = 'Label_1'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(name, "Bills");
    assert_eq!(
        count(
            &store,
            "SELECT count(*) FROM label WHERE provider_id = 'Label_2'"
        ),
        0
    );
    assert_eq!(count(&store, with_label_2), 0);
    assert_eq!(mirror_state(&store), fake_state(&fake));
}

#[test]
fn an_expired_history_starts_a_full_resync() {
    let (fake, store, account) = synced("resync", 11, 200);
    let back = FakeGmail::id_of(20);
    let refetch = FakeGmail::id_of(21);
    // A sync defect: two messages that Gmail has are gone in the mirror. One
    // still has its content file, and one does not.
    let sha: String = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT content_sha256 FROM message WHERE provider_id = ?1",
                [&refetch],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    std::fs::remove_file(store.content_path(&sha).unwrap()).unwrap();
    store
        .write(|tx| {
            tx.execute(
                "UPDATE message SET gone_at = 1, understood_at = 2 WHERE provider_id IN (?1, ?2)",
                [&back, &refetch],
            )?;
            Ok(())
        })
        .unwrap();
    let item = add_item(&store, account, &[&back], "gone");
    let other = add_item(
        &store,
        account,
        &[&FakeGmail::id_of(30), &FakeGmail::id_of(32)],
        "open",
    );
    fake.add_message(b"Subject: during\r\n\r\nx\r\n", &["INBOX"]);
    assert!(fake.delete_message(&FakeGmail::id_of(30)));
    assert!(fake.modify_labels(&FakeGmail::id_of(31), &["Label_2"], &[]));
    fake.expire_history_before(latest(&fake));

    let s = sync(&store, &client(fake.base_url()), account, TOKEN).unwrap();
    assert!(s.resync);
    assert_eq!(s.history_id, latest(&fake).to_string());
    assert_eq!(sync_state(&store).0, None);
    assert_eq!(mirror_state(&store), fake_state(&fake));
    for id in [&back, &refetch] {
        let (gone, understood): (Option<i64>, Option<i64>) = store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT gone_at, understood_at FROM message WHERE provider_id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .unwrap();
        assert_eq!((gone, understood), (None, None), "{id} comes back");
    }
    assert!(store.content_path(&sha).unwrap().is_file(), "fetched again");
    assert!(gone_at(&store, &FakeGmail::id_of(30)).is_some());
    assert_eq!(
        item_status(&store, item),
        ("open".into(), None),
        "the item comes back"
    );
    assert_eq!(
        item_status(&store, other),
        ("open".into(), None),
        "one source is left"
    );
    assert_eq!(
        log_kinds(&store).last().map(String::as_str),
        Some(KIND_RESYNC)
    );
    assert_eq!(count(&store, "SELECT count(*) FROM sync_seen"), 0);
}

/// The order of the row IDs is the order in which the mails came the first time. So a mail
/// that comes back after the cleanup gets its old ID, also when a fetch failed: the first one,
/// or the one after the cleanup.
#[test]
fn a_mail_that_comes_back_after_the_cleanup_keeps_its_id() {
    let fake = FakeGmail::start(Mailbox::new(16, 100)).unwrap();
    let store = Store::open(&data_dir("back-id")).unwrap();
    let account = store.add_account("gmail", OWNER).unwrap();
    // Gmail refuses one fetch with HTTP 400.
    let refusing = || {
        let at_fake = fake.clone();
        client(hook_proxy(fake.addr(), "format=raw", move || {
            at_fake.fail_next(&[400])
        }))
    };
    sync(&store, &refusing(), account, TOKEN).unwrap();
    let mail: String = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT provider_id FROM message WHERE fetched_at IS NULL",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    let row = || {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT id, internal_date FROM message WHERE provider_id = ?1",
                    [&mail],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?)),
                )?)
            })
            .unwrap()
    };
    // A sync defect: the mail is gone here and not at Gmail. The cleanup deletes its row, and
    // the next sync lists all mails again.
    let clean = || {
        store
            .write(|tx| {
                Ok(tx.execute(
                    "UPDATE message SET gone_at = 1 WHERE provider_id = ?1",
                    [&mail],
                )?)
            })
            .unwrap();
        let cleaned = store.clean_gone(2 + iris_store::GONE_KEEP_MS).unwrap();
        assert_eq!(cleaned.unwrap().tombstones, 1);
        // The next sync gets the content of this mail only.
        let other = (1..100)
            .map(FakeGmail::id_of)
            .find(|id| *id != mail)
            .unwrap();
        for (add, remove) in [(&["STARRED"][..], &[][..]), (&[], &["STARRED"])] {
            fake.modify_labels(&other, add, remove);
        }
        fake.expire_history_before(latest(&fake));
    };
    let (id, date) = row();
    assert_eq!(date, None, "the first fetch failed");

    clean();
    sync(&store, &client(fake.base_url()), account, TOKEN).unwrap();
    let back = row();
    assert_eq!(back.0, id);
    assert!(back.1.is_some());

    clean();
    sync(&store, &refusing(), account, TOKEN).unwrap();
    assert_eq!(row(), (id, None), "the fetch after the cleanup failed");
    let place = "SELECT internal_date FROM message_past WHERE id = ?1";
    let kept =
        |c: &rusqlite::Connection| Ok(c.query_row(place, [id], |r| r.get::<_, Option<i64>>(0))?);
    clean();
    assert_eq!(
        store.read(kept).unwrap(),
        back.1,
        "the place keeps the date"
    );
    sync(&store, &client(fake.base_url()), account, TOKEN).unwrap();
    assert_eq!(row(), back);
}

#[test]
fn a_delete_during_the_label_lists_of_a_resync() {
    let (fake, store, account) = synced("resync-delete", 12, 200);
    assert!(fake.modify_labels(&FakeGmail::id_of(1), &["STARRED"], &[]));
    fake.expire_history_before(latest(&fake));
    let victim = FakeGmail::id_of(4);
    let at_fake = fake.clone();
    let v = victim.clone();
    let gmail = client(hook_proxy(fake.addr(), "labelIds=", move || {
        assert!(at_fake.delete_message(&v));
    }));

    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert!(s.resync);
    assert!(
        gone_at(&store, &victim).is_some(),
        "gone after the last step"
    );
    assert_eq!(mirror_state(&store), fake_state(&fake));
}

#[test]
fn a_stop_during_the_gone_check_of_a_resync_continues_from_h1() {
    let (fake, store, account) = synced("resync-stop", 14, 200);
    let victim = FakeGmail::id_of(6);
    assert!(fake.delete_message(&victim));
    fake.expire_history_before(latest(&fake));
    let at_fake = fake.clone();
    let cut = client(hook_proxy(fake.addr(), "format=minimal", move || {
        at_fake.fail_next(&[401]);
    }));
    match sync(&store, &cut, account, TOKEN) {
        Err(Error::Provider(iris_gmail::Error::Unauthorized)) => {}
        other => panic!("the hook did not stop the resync: {other:?}"),
    }
    let (kind, h1, step, _) = sync_state(&store);
    assert_eq!(
        (kind.as_deref(), step),
        (Some(KIND_RESYNC), Some(RESYNC_GONE))
    );
    let h1 = h1.unwrap();

    let from = fake.requests().len();
    let s = sync(&store, &client(fake.base_url()), account, TOKEN).unwrap();
    assert!(s.resync);
    let after = &fake.requests()[from..];
    let full_list = |r: &&String| r.contains("/messages?") && !r.contains("labelIds=");
    assert!(
        !after.iter().any(|r| full_list(&r)),
        "the list does not run again"
    );
    let first_minimal = after
        .iter()
        .position(|r| r.contains("format=minimal"))
        .unwrap();
    let histories: Vec<(usize, &String)> = after
        .iter()
        .enumerate()
        .filter(|(_, r)| r.contains("/history?"))
        .collect();
    assert!(!histories.is_empty());
    for (i, r) in histories {
        assert!(
            i > first_minimal,
            "no incremental sync before the resync ends"
        );
        assert!(r.contains(&format!("startHistoryId={h1}")), "{r}");
    }
    assert!(gone_at(&store, &victim).is_some());
    assert_eq!(mirror_state(&store), fake_state(&fake));
}

#[test]
fn a_message_that_fails_does_not_stop_the_first_sync() {
    let fake = FakeGmail::start(Mailbox::new(15, 100)).unwrap();
    let store = Store::open(&data_dir("failed")).unwrap();
    let account = store.add_account("gmail", OWNER).unwrap();
    let at_fake = fake.clone();
    // Gmail refuses one fetch with HTTP 400: the client does not try again.
    let gmail = client(hook_proxy(fake.addr(), "format=raw", move || {
        at_fake.fail_next(&[400]);
    }));

    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert_eq!((s.fetched, s.failed), (99, 1));
    assert_eq!(
        count(
            &store,
            "SELECT count(*) FROM account WHERE mirror_ready_at IS NOT NULL"
        ),
        1
    );
    assert_eq!(
        count(
            &store,
            "SELECT count(*) FROM message WHERE fetched_at IS NULL"
        ),
        1,
        "the failed message stays known, not fetched"
    );
    assert_eq!(
        count(
            &store,
            "SELECT count(*) FROM sync_log WHERE kind = 'fetch' AND result LIKE 'failed %'"
        ),
        1
    );
}

/// Issue #1350: a mail that failed one time does not stay missing. The next
/// syncs try it again, at most one time in an hour.
#[test]
fn a_message_that_failed_is_tried_again_each_hour() {
    let fake = FakeGmail::start(Mailbox::new(15, 40)).unwrap();
    let store = Store::open(&data_dir("failed-again")).unwrap();
    let account = store.add_account("gmail", OWNER).unwrap();
    let bad = FakeGmail::id_of(7);
    let gmail = client(fake.base_url());
    let refuse = || fake.fail_next_matching(&format!("/messages/{bad}?"), 400);
    let missing = |store: &Store| {
        count(
            store,
            "SELECT count(*) FROM message WHERE fetched_at IS NULL AND gone_at IS NULL",
        )
    };
    let failures =
        |store: &Store| count(store, "SELECT count(*) FROM sync_log WHERE kind = 'fetch'");
    let hour_ago = || {
        store
            .write(|tx| {
                tx.execute("UPDATE missing_try SET tried_at = tried_at - 3600001", [])?;
                Ok(())
            })
            .unwrap()
    };
    let failed = |s: iris_sync::Synced| (s.fetched, s.failed);

    refuse();
    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert_eq!((failed(s), missing(&store)), ((39, 1), 1));
    // Within the hour, no request for it, also when its labels change. Another
    // missing mail does not wait for it.
    let other = FakeGmail::id_of(9);
    store
        .write(|tx| {
            tx.execute(
                "UPDATE message SET fetched_at = NULL WHERE provider_id = ?1",
                [&other],
            )?;
            Ok(())
        })
        .unwrap();
    assert!(fake.modify_labels(&bad, &["STARRED"], &["INBOX"]));
    let before = fake.requests().len();
    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert_eq!((failed(s), missing(&store)), ((1, 0), 1));
    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert_eq!((failed(s), missing(&store)), ((0, 0), 1));
    assert!(fake.requests()[before..].iter().all(|r| !r.contains(&bad)));
    // After the hour, one try. It fails, and the log has the first failure only.
    hour_ago();
    refuse();
    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert_eq!((failed(s), missing(&store)), ((0, 1), 1));
    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert_eq!((failed(s), missing(&store)), ((0, 0), 1));
    assert_eq!(failures(&store), 1);
    // The next one works, and the mail has the labels of now.
    hour_ago();
    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert_eq!((failed(s), missing(&store)), ((1, 0), 0));
    assert_eq!(mirror_state(&store), fake_state(&fake));
}

/// A mail that the provider never gives (HTTP 410) stops no sync: not as a new
/// mail in the change records, and later mail still comes. Before, each sync
/// stopped at that record.
#[test]
fn a_new_message_that_never_comes_stops_no_later_mail() {
    let (fake, store, account) = synced("never-comes", 15, 40);
    let gmail = client(fake.base_url());
    let bad = fake.add_message(b"Subject: bad\r\n\r\nx\r\n", &["INBOX"]);
    fake.add_message(b"Subject: later\r\n\r\nx\r\n", &["INBOX"]);
    fake.fail_next_matching(&format!("/messages/{bad}?"), 410);
    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert_eq!((s.fetched, s.failed), (1, 1));
    let s = sync(&store, &gmail, account, TOKEN).unwrap();
    assert_eq!((s.fetched, s.failed), (0, 0));
}

/// The full resync asks for each mail that the list does not have. If the
/// provider refuses the answer, the mirror cannot know the state of the mail:
/// the mail is missing, and the next try says that it is gone.
#[test]
fn a_mail_with_an_unknown_state_after_a_resync_is_missing() {
    for status in [400, 410] {
        let (fake, store, account) = synced(&format!("unlisted-{status}"), 15, 40);
        let gmail = client(fake.base_url());
        let id = FakeGmail::id_of(7);
        assert!(fake.delete_message(&id));
        fake.expire_history_before(latest(&fake));
        let states = || {
            [
                "fetched_at IS NULL AND gone_at IS NULL",
                "gone_at IS NOT NULL",
            ]
            .map(|state| {
                let of = format!("SELECT count(*) FROM message WHERE {state}");
                count(&store, &of)
            })
        };
        fake.fail_next_matching("format=minimal", status);
        let s = sync(&store, &gmail, account, TOKEN).unwrap();
        assert!(s.resync);
        assert_eq!((s.failed, states()), (1, [1, 0]), "{status}");
        // Its hour is the same as that of a failed fetch, also in a new resync.
        fake.add_message(b"Subject: later\r\n\r\nx\r\n", &["INBOX"]);
        fake.expire_history_before(latest(&fake));
        let before = fake.requests().len();
        let s = sync(&store, &gmail, account, TOKEN).unwrap();
        assert_eq!((s.resync, s.failed, states()), (true, 0, [1, 0]));
        assert!(fake.requests()[before..].iter().all(|r| !r.contains(&id)));
        store
            .write(|tx| {
                tx.execute("UPDATE missing_try SET tried_at = tried_at - 3600001", [])?;
                Ok(())
            })
            .unwrap();
        sync(&store, &gmail, account, TOKEN).unwrap();
        assert_eq!(states()[1], 1);
        assert_eq!(mirror_state(&store), fake_state(&fake));
    }
}

/// A missing mail that fails again keeps no other mail away: no new mail, and
/// no other missing mail. A refused token stops the sync and is no try: the
/// next sync, with a new token, gets each mail.
#[test]
fn a_missing_message_stops_no_other_mail() {
    // The status of the error, and the mails that are missing after the next sync.
    for (status, left) in [(410, 1), (401, 0)] {
        let fake = FakeGmail::start(Mailbox::new(15, 100)).unwrap();
        let store = Store::open(&data_dir(&format!("failed-stop-{status}"))).unwrap();
        let account = store.add_account("gmail", OWNER).unwrap();
        let gmail = client(fake.base_url());
        sync(&store, &gmail, account, TOKEN).unwrap();
        store
            .write(|tx| {
                tx.execute(
                    "UPDATE message SET fetched_at = NULL, content_sha256 = NULL WHERE id % 3 = 0",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        let missing = || {
            count(
                &store,
                "SELECT count(*) FROM message WHERE fetched_at IS NULL AND gone_at IS NULL",
            )
        };
        assert_eq!(missing(), 33);
        assert!(fake.modify_labels(&FakeGmail::id_of(3), &["STARRED"], &["INBOX"]));
        fake.fail_next_matching("format=raw", status);
        let first = sync(&store, &gmail, account, TOKEN);
        // The labels of the other mail came first.
        assert_eq!(mirror_state(&store), fake_state(&fake));
        match status {
            401 => {
                assert!(first.is_err());
                assert!(missing() > left, "the error stops this sync");
            }
            _ => assert_eq!(first.unwrap().failed, 1),
        }
        // The history ID is saved: the next sync has only the missing mails.
        assert_eq!(sync(&store, &gmail, account, TOKEN).unwrap().failed, 0);
        assert_eq!(missing(), left, "{status}");
        // Within the hour, no request for the one that stopped the sync.
        let before = fake.requests().len();
        sync(&store, &gmail, account, TOKEN).unwrap();
        let all = fake.requests();
        assert!(all[before..].iter().all(|r| !r.contains("format=raw")));
        assert_eq!(missing(), left, "{status}");
    }
}

#[test]
fn an_expired_h1_of_a_stopped_resync_starts_a_new_resync() {
    let (fake, store, account) = synced("resync-h1", 17, 100);
    assert!(fake.delete_message(&FakeGmail::id_of(6)));
    fake.expire_history_before(latest(&fake));
    let at_fake = fake.clone();
    let cut = client(hook_proxy(fake.addr(), "format=minimal", move || {
        at_fake.fail_next(&[401]);
    }));
    assert!(sync(&store, &cut, account, TOKEN).is_err());
    assert_eq!(sync_state(&store).2, Some(RESYNC_GONE));
    // H1 gets too old before the resync ends.
    assert!(fake.modify_labels(&FakeGmail::id_of(2), &["STARRED"], &[]));
    fake.expire_history_before(latest(&fake));

    let s = sync(&store, &client(fake.base_url()), account, TOKEN).unwrap();
    assert!(s.resync);
    assert_eq!(sync_state(&store).0, None);
    assert_eq!(mirror_state(&store), fake_state(&fake));
}

/// A full resync that starts inside a call (an expired history ID) gives
/// the open log row the kind `resync` at once, while it runs.
#[test]
fn a_resync_that_starts_in_a_call_is_its_log_kind_while_it_runs() {
    let (fake, store, account) = synced("resync-kind", 21, 20);
    // The folder of `synced`; `data_dir` would remove it.
    let db = std::env::temp_dir()
        .join(format!("iris-sync-resync-kind-{}", std::process::id()))
        .join("iris.db");
    fake.add_message(b"Subject: later\r\n\r\nx\r\n", &["INBOX"]);
    fake.expire_history_before(latest(&fake));
    let seen = std::sync::Arc::new(std::sync::Mutex::new(None));
    let seen2 = seen.clone();
    fake.before_next_matching("/messages?", move || {
        let row: (String, Option<String>) = rusqlite::Connection::open(&db)
            .unwrap()
            .query_row(
                "SELECT kind, result FROM sync_log ORDER BY id DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        *seen2.lock().unwrap() = Some(row);
    });
    assert!(
        sync(&store, &client(fake.base_url()), account, TOKEN)
            .unwrap()
            .resync
    );
    assert_eq!(*seen.lock().unwrap(), Some((KIND_RESYNC.to_string(), None)));
    assert_eq!(
        log_kinds(&store).last().map(String::as_str),
        Some(KIND_RESYNC)
    );
}

/// A sync that starts closes the row that a stopped process left with no
/// end, and writes its own row (issue #710).
#[test]
fn a_sync_closes_the_row_of_a_stopped_sync() {
    let (fake, store, account) = synced("stopped-row", 11, 20);
    let stale = store
        .write(|tx| {
            tx.execute(
                "INSERT INTO sync_log(account_id, kind, started_at) VALUES (?1, 'incremental', 1)",
                [account],
            )?;
            Ok(tx.last_insert_rowid())
        })
        .unwrap();
    // A status read probes the run lock of the stopped row at this time:
    // the sync still runs (issue #710, review of PR #809).
    let probe = store
        .sync_run_lock(stale)
        .unwrap()
        .expect("no process holds it");
    sync(&store, &client(fake.base_url()), account, TOKEN).unwrap();
    drop(probe);
    let rows: Vec<(i64, Option<i64>, Option<String>)> = store
        .read(|c| {
            let mut st =
                c.prepare("SELECT id, ended_at, result FROM sync_log WHERE id >= ?1 ORDER BY id")?;
            let v = st
                .query_map([stale], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<rusqlite::Result<_>>()?;
            Ok(v)
        })
        .unwrap();
    assert_eq!(rows.len(), 2, "{rows:?}");
    assert!(rows[0].1.is_some());
    assert_eq!(rows[0].2.as_deref(), Some(iris_sync::STOPPED));
    assert!(rows[1].1.is_some(), "{rows:?}");
    assert_ne!(rows[1].2.as_deref(), Some(iris_sync::STOPPED));
    // The sync removed its run lock file after its result, and the next
    // sync removed the file of the stopped row.
    assert!(!store.sync_run_path(rows[1].0).exists());
    assert!(!store.sync_run_path(stale).exists());
}
