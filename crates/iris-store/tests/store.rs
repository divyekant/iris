use std::fs;
use std::path::PathBuf;

use iris_store::{Body, Error, Header, NewMessage, Store};

/// A new empty folder for one test, removed at the end.
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> TempDir {
        let dir = std::env::temp_dir().join(format!("iris-store-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        TempDir(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn msg(
    id: &str,
    thread: &str,
    date: i64,
    labels: &[&str],
    subject: &str,
    text: &str,
) -> NewMessage {
    NewMessage {
        provider_id: id.into(),
        thread_provider_id: thread.into(),
        internal_date: Some(date),
        labels: labels.iter().map(|l| l.to_string()).collect(),
        header: Header {
            from_addr: Some(format!("{id}@example.com")),
            from_name: Some("Ana Lee".into()),
            to_addrs: Some("owner@example.com".into()),
            subject: Some(subject.into()),
            ..Header::default()
        },
        body: Some(Body {
            subject: subject.into(),
            sender: format!("Ana Lee {id}@example.com"),
            text: text.into(),
        }),
        ..NewMessage::default()
    }
}

fn setup(dir: &TempDir) -> (Store, i64) {
    let store = Store::open(&dir.0).unwrap();
    let acc = store.add_account("gmail", "owner@example.com").unwrap();
    store
        .put_labels(
            acc,
            &[("INBOX", "INBOX", "system"), ("Label_1", "Taxes", "user")],
        )
        .unwrap();
    (store, acc)
}

#[cfg(unix)]
fn mode(p: &std::path::Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(p).unwrap().permissions().mode() & 0o777
}

#[test]
fn open_makes_the_data_folder() {
    let dir = TempDir::new("open");
    let store = Store::open(&dir.0).unwrap();
    assert!(dir.0.join("iris.db").is_file());
    assert!(dir.0.join("content").is_dir());
    assert_eq!(fs::read(dir.0.join("key")).unwrap().len(), 32);
    #[cfg(unix)]
    {
        assert_eq!(mode(&dir.0), 0o700);
        assert_eq!(mode(&dir.0.join("key")), 0o600);
        assert_eq!(mode(&dir.0.join("content")), 0o700);
    }
    store
        .read(|c| {
            assert_eq!(iris_store::schema_version(c)?, 89);
            let journal: String = c.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
            assert_eq!(journal, "wal");
            let cache: i64 = c.query_row("PRAGMA cache_size", [], |r| r.get(0))?;
            assert_eq!(cache, -2048);
            let mmap: i64 = c.query_row("PRAGMA mmap_size", [], |r| r.get(0))?;
            assert_eq!(mmap, 0);
            Ok(())
        })
        .unwrap();
    store
        .write(|tx| {
            let sync: i64 = tx.query_row("PRAGMA synchronous", [], |r| r.get(0))?;
            assert_eq!(sync, 2, "FULL");
            let fk: i64 = tx.query_row("PRAGMA foreign_keys", [], |r| r.get(0))?;
            assert_eq!(fk, 1);
            Ok(())
        })
        .unwrap();
}

#[test]
fn secrets_survive_a_new_start_and_need_the_key() {
    let dir = TempDir::new("secret");
    let sealed = Store::open(&dir.0).unwrap().seal(b"refresh-token").unwrap();
    assert!(!sealed.windows(13).any(|w| w == b"refresh-token"));
    let store = Store::open(&dir.0).unwrap();
    assert_eq!(store.unseal(&sealed).unwrap(), b"refresh-token");

    let mut bad = sealed.clone();
    *bad.last_mut().unwrap() ^= 1;
    assert!(matches!(store.unseal(&bad), Err(Error::Key(_))));
    assert!(matches!(store.unseal(&sealed[..10]), Err(Error::Key(_))));

    let other = TempDir::new("secret-other");
    assert!(Store::open(&other.0).unwrap().unseal(&sealed).is_err());

    drop(store);
    fs::write(dir.0.join("key"), b"short").unwrap();
    assert!(matches!(Store::open(&dir.0), Err(Error::Key(_))));
}

#[test]
fn refuses_an_unknown_schema() {
    let dir = TempDir::new("newer");
    let store = Store::open(&dir.0).unwrap();
    store
        .write(|tx| Ok(tx.pragma_update(None, "user_version", 99)?))
        .unwrap();
    drop(store);
    assert!(matches!(Store::open(&dir.0), Err(Error::UnknownSchema(99))));
    // SQLite accepts a negative version. The store must refuse it too.
    let conn = rusqlite::Connection::open(dir.0.join("iris.db")).unwrap();
    conn.pragma_update(None, "user_version", -1).unwrap();
    drop(conn);
    assert!(matches!(Store::open(&dir.0), Err(Error::UnknownSchema(-1))));
}

/// `label:` folds the case of each letter, not only ASCII (issue #965).
#[test]
fn a_label_filter_folds_unicode_case() {
    let dir = TempDir::new("label-fold");
    let (store, acc) = setup(&dir);
    store
        .put_labels(
            acc,
            &[
                ("Label_2", "Entwürfe", "user"),
                ("Label_3", "ΣΧΈΔΙΑ", "user"),
            ],
        )
        .unwrap();
    let ids = store
        .put_messages(
            acc,
            &[
                msg("a", "t1", 1, &["Label_2"], "One", "x"),
                msg("b", "t2", 2, &["Label_3"], "Two", "y"),
            ],
        )
        .unwrap();
    let s = |q: &str| store.search(q, 10).unwrap();
    for q in [
        "label:Entwürfe",
        "label:ENTWÜRFE",
        "label:entwürfe",
        "label:Label_2",
    ] {
        assert_eq!(s(q), [ids[0]], "{q}");
    }
    assert_eq!(s("label:σχέδια"), [ids[1]]);
    assert_eq!(s("label:Entwurfe"), Vec::<i64>::new(), "a letter differs");
}

/// A small xorshift generator with a fixed seed, so a failure repeats.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
}

/// The words of a text as the index has them: letters and digits, small,
/// with no accent.
fn plain_words(text: &str) -> Vec<String> {
    let small: String = text
        .to_lowercase()
        .replace('\u{e9}', "e")
        .replace('\u{301}', "");
    small
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

/// What a search text with no filter must find, from the rules of spec 1
/// section 5.6 and without FTS5: each phrase is in one column of the message,
/// and only a last word with nothing after it can be the start of a word.
fn must_find(query: &str, columns: [&str; 2], open: bool) -> bool {
    const SPACES: [char; 4] = [' ', '\n', '\u{a0}', '\0'];
    let mut phrases: Vec<(Vec<String>, bool)> = Vec::new();
    let mut rest = query.trim_start_matches(SPACES);
    while !rest.is_empty() {
        let quoted = rest.strip_prefix('"');
        let cut = match quoted {
            Some(inner) => inner.split_once('"'),
            None => rest.split_once(SPACES),
        };
        let (phrase, tail) = cut.unwrap_or((quoted.unwrap_or(rest), ""));
        let typing = open
            && quoted.is_none()
            && cut.is_none()
            && phrase.ends_with(|c: char| c.is_alphanumeric() || c == '\u{301}');
        phrases.push((plain_words(phrase), typing));
        rest = tail.trim_start_matches(SPACES);
    }
    let columns = columns.map(plain_words);
    // A text of marks only finds nothing. No text finds all.
    if !phrases.is_empty() && phrases.iter().all(|(words, _)| words.is_empty()) {
        return false;
    }
    phrases.iter().all(|(words, typing)| {
        let Some((last, first)) = words.split_last() else {
            return true;
        };
        columns
            .iter()
            .flat_map(|c| c.windows(words.len()))
            .any(|at| {
                let end = &at[first.len()];
                at.starts_with(first) && (end == last || *typing && end.starts_with(last.as_str()))
            })
    })
}

/// The invariant of the search text: no text of a person is an operator of
/// FTS5 or an error of SQLite, and only a word that is still at its last
/// letter finds longer words.
#[test]
fn any_search_text_finds_what_its_words_say() {
    let dir = TempDir::new("search-any");
    let (store, acc) = setup(&dir);
    let texts = [
        "The invoice or the receipt near noon",
        "Not in stock and no invoice",
        "in v 42 caf\u{e9} inv",
        "Near and far: invoicing for 4 2",
        "stra\u{df}e body text sender",
    ];
    let mut all = Vec::new();
    for (n, text) in texts.iter().enumerate() {
        let id = format!("k{n}");
        let one = msg(&id, "t1", n as i64, &[], "", text);
        all.push((
            store.put_messages(acc, &[one]).unwrap()[0],
            format!("Ana Lee {id}@example.com"),
            *text,
        ));
    }
    all.reverse();
    let pieces = [
        "in",
        "inv",
        "invoice",
        "or",
        "OR",
        "AND",
        "NOT",
        "NEAR(",
        "near",
        "42",
        "4",
        "caf",
        "cafe",
        "caf\u{e9}",
        "e\u{301}",
        "stra\u{df}",
        "text:",
        "body : ",
        "zz",
        "\"",
        "\"",
        "\"\"",
        " ",
        " ",
        " ",
        "\n",
        "\u{a0}",
        "*",
        "^",
        "+",
        "-",
        ".",
        ",",
        "(",
        ")",
        "{",
        "}",
        "'",
        "\u{201d}",
        "\u{1f600}",
        "\0",
        "\\",
        ";",
    ];
    let filters = [
        "from:ana ",
        "form:zz ",
        "label:\"",
        "after:2025-01-01 ",
        "before:",
        "to:",
    ];
    let mut r = Rng(0x9E37_79B9_7F4A_7C15);
    let mut found = 0;
    for round in 0..6000 {
        let mut q: String = (0..r.below(7))
            .map(|_| pieces[r.below(pieces.len())])
            .collect();
        for open in [true, false] {
            let got = if open {
                store.search_open(&q, 10)
            } else {
                store.search(&q, 10)
            };
            let want: Vec<i64> = all
                .iter()
                .filter(|(_, from, t)| must_find(&q, [from, t], open))
                .map(|(id, ..)| *id)
                .collect();
            assert_eq!(got.unwrap(), want, "round {round}, open {open}: {q:?}");
            found += usize::from(!want.is_empty() && want.len() < all.len());
        }
        // With filters: an answer, or an error that tells the person what is wrong.
        let at = r.below(q.chars().count() + 1);
        let at = q.char_indices().nth(at).map_or(q.len(), |(at, _)| at);
        q.insert_str(at, filters[r.below(filters.len())]);
        let got = store.search_open(&q, 10);
        assert!(
            matches!(got, Ok(_) | Err(Error::Query(_))),
            "round {round}: {q:?}: {got:?}"
        );
    }
    assert!(found > 500, "The texts find something: {found}");
}

#[test]
fn search_words_phrases_and_filters() {
    let dir = TempDir::new("search");
    let (store, acc) = setup(&dir);
    let day = 86_400_000;
    let t0 = 1_735_689_600_000; // 2025-01-01
    let ids = store
        .put_messages(
            acc,
            &[
                msg(
                    "a",
                    "t1",
                    t0,
                    &["INBOX"],
                    "Invoice 42",
                    "Please pay the invoice by Friday.",
                ),
                msg(
                    "b",
                    "t1",
                    t0 + day,
                    &["INBOX", "Label_1"],
                    "Re: Invoice 42",
                    "Paid. Café receipt attached.",
                ),
                msg(
                    "c",
                    "t2",
                    t0 + 2 * day,
                    &[],
                    "Lunch",
                    "Friday lunch at noon?",
                ),
            ],
        )
        .unwrap();
    let [a, b, c] = ids[..] else { panic!() };
    let s = |q: &str| store.search(q, 10).unwrap();

    assert_eq!(s("invoice"), [b, a], "newest first");
    assert_eq!(s("friday"), [c, a]);
    assert_eq!(s("\"pay the invoice\""), [a]);
    assert_eq!(s("\"invoice pay\""), Vec::<i64>::new());
    assert_eq!(s("cafe"), [b], "diacritics removed");
    assert_eq!(s("inv"), Vec::<i64>::new(), "a word is not a prefix search");
    // The search while you type: the last word can be the start of a word.
    let open = |q: &str| store.search_open(q, 10).unwrap();
    for q in ["i", "inv", "invoice", "INV", "ana inv", "label:INBOX inv"] {
        assert_eq!(open(q), [b, a], "{q}");
    }
    assert_eq!(open("caf"), [b], "diacritics removed");
    assert_eq!(open("inv 42"), Vec::<i64>::new(), "only the last word");
    assert_eq!(open("inv "), Vec::<i64>::new(), "a space ends the word");
    assert_eq!(open("\"inv\""), Vec::<i64>::new(), "quotes end the word");
    assert_eq!(open("\"inv"), Vec::<i64>::new(), "also with no end quote");
    for q in ["inv\"", "inv\u{201d}", "inv'", "inv.", "inv)", "inv*"] {
        assert_eq!(open(q), Vec::<i64>::new(), "{q}: a mark ends the word");
    }
    assert_eq!(open("inv from:ana"), Vec::<i64>::new(), "a filter ends it");
    assert_eq!(open("inv\u{a0}"), Vec::<i64>::new(), "any space ends it");
    assert_eq!(open(""), [c, b, a]);
    // The text of the person cannot be an operator here either.
    for q in [
        "zz OR inv",
        "zz\" OR \"inv",
        "NOT inv",
        "inv*",
        "in*v",
        "-",
        "*",
        "\"",
    ] {
        let _ = open(q);
    }
    assert_eq!(open("zz OR inv"), Vec::<i64>::new());
    assert_eq!(open("lunch\" OR inv"), Vec::<i64>::new());
    assert_eq!(s("label:taxes"), [b]);
    assert_eq!(s("label:INBOX invoice"), [b, a]);
    assert_eq!(s("from:c@example"), [c]);
    assert_eq!(s("from:\"ana lee\" friday"), [c, a]);
    assert_eq!(s("to:owner"), [c, b, a]);
    assert_eq!(s("FROM:x"), Vec::<i64>::new(), "filter names are lowercase");
    // `%` and `_` are plain characters in a filter value, not LIKE patterns.
    assert_eq!(s("from:%"), Vec::<i64>::new());
    assert_eq!(s("from:_@"), Vec::<i64>::new());
    assert_eq!(s("after:2025-01-02"), [c, b]);
    assert_eq!(s("before:2025-01-02"), [a]);
    assert_eq!(s(""), [c, b, a]);
    for q in [
        "from:",
        "inv to: ",
        "form:zz",
        "after:2025-13-01",
        "before:2025",
    ] {
        for got in [store.search(q, 10), store.search_open(q, 10)] {
            assert!(matches!(got, Err(Error::Query(_))), "{q}: {got:?}");
        }
    }
    assert_eq!(store.search("invoice", 1).unwrap(), [b]);
    // FTS5 operators are plain words.
    assert_eq!(s("invoice OR lunch"), Vec::<i64>::new());
    assert_eq!(s("NEAR(invoice friday) * ^pay \""), Vec::<i64>::new());

    // form: uses the items of the message.
    store
        .write(|tx| {
            tx.execute(
                "INSERT INTO item(form, account_id, status, doc, created_at, updated_at) VALUES ('record', ?1, 'open', '{}', 0, 0)",
                [acc],
            )?;
            tx.execute(
                "INSERT INTO item_source(item_id, message_id, role) VALUES (last_insert_rowid(), ?1, 'origin')",
                [b],
            )?;
            Ok(())
        })
        .unwrap();
    assert_eq!(s("form:record"), [b]);
    assert_eq!(s("form:feed"), Vec::<i64>::new());

    // A message that is gone is not in the results.
    store
        .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [a])?))
        .unwrap();
    assert_eq!(s("invoice"), [b]);
}

#[test]
fn put_again_keeps_the_id_and_updates_the_index() {
    let dir = TempDir::new("update");
    let (store, acc) = setup(&dir);
    let first = store
        .put_messages(
            acc,
            &[msg("a", "t1", 1, &["INBOX", "Label_1"], "Old", "apple")],
        )
        .unwrap();
    let again = store
        .put_messages(acc, &[msg("a", "t1", 1, &["INBOX"], "New", "banana")])
        .unwrap();
    assert_eq!(first, again);
    assert_eq!(store.search("apple", 10).unwrap(), Vec::<i64>::new());
    assert_eq!(store.search("banana", 10).unwrap(), first);
    assert_eq!(store.search("label:taxes", 10).unwrap(), Vec::<i64>::new());

    store
        .put_body(
            first[0],
            &Body {
                subject: "x".into(),
                sender: "y".into(),
                text: "cherry".into(),
            },
        )
        .unwrap();
    assert_eq!(store.search("banana", 10).unwrap(), Vec::<i64>::new());
    assert_eq!(store.search("cherry", 10).unwrap(), first);
}

#[test]
fn an_unknown_label_changes_nothing_for_that_label() {
    // Specification 1, section 4.3: a label that labels.list does not have
    // changes nothing for that label. The rest of the batch is written.
    let dir = TempDir::new("label");
    let (store, acc) = setup(&dir);
    let ids = store
        .put_messages(
            acc,
            &[
                msg("a", "t1", 1, &["INBOX"], "s", "apple"),
                msg("b", "t1", 2, &["Label_9", "INBOX"], "s", "apple"),
            ],
        )
        .unwrap();
    assert_eq!(
        store.search("label:INBOX apple", 10).unwrap(),
        [ids[1], ids[0]]
    );
    let n: i64 = store
        .read(|c| Ok(c.query_row("SELECT count(*) FROM message_label", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(n, 2);
}

#[test]
fn migration_of_a_version_0_database_with_data_makes_a_backup() {
    let dir = TempDir::new("v0");
    fs::create_dir_all(&dir.0).unwrap();
    let conn = rusqlite::Connection::open(dir.0.join("iris.db")).unwrap();
    conn.execute_batch("CREATE TABLE old(x); INSERT INTO old VALUES (7);")
        .unwrap();
    drop(conn);
    // The key of an earlier start. Without it, the store refuses the folder.
    fs::write(dir.0.join("key"), [7u8; 32]).unwrap();
    Store::open(&dir.0).unwrap();
    let backups: Vec<_> = fs::read_dir(&dir.0)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.to_string_lossy().ends_with(".bak"))
        .collect();
    assert_eq!(backups.len(), 1, "{backups:?}");
    let copy = rusqlite::Connection::open(&backups[0]).unwrap();
    let x: i64 = copy
        .query_row("SELECT x FROM old", [], |r| r.get(0))
        .unwrap();
    assert_eq!(x, 7);

    // A new empty database needs no backup.
    let empty = TempDir::new("v0-empty");
    Store::open(&empty.0).unwrap();
    assert!(!fs::read_dir(&empty.0).unwrap().any(|e| e
        .unwrap()
        .path()
        .to_string_lossy()
        .ends_with(".bak")));
}

/// The number of commits in the WAL file of `dir`: the frames whose header
/// has a database size (bytes 4 to 7), from the file format of SQLite.
fn wal_commits(dir: &TempDir) -> usize {
    let wal = fs::read(dir.0.join("iris.db-wal")).unwrap();
    let page = u32::from_be_bytes(wal[8..12].try_into().unwrap()) as usize;
    wal[32..]
        .chunks_exact(24 + page)
        .filter(|f| f[4..8] != [0; 4])
        .count()
}

/// The tables, indexes and triggers of the store, without the table `old`,
/// and the version.
fn schema(store: &Store) -> (Vec<(String, String, Option<String>)>, i64) {
    store
        .read(|c| {
            let rows = c
                .prepare(
                    "SELECT type, name, sql FROM sqlite_master WHERE name <> 'old' ORDER BY 1, 2",
                )?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<Result<_, _>>()?;
            Ok((rows, iris_store::schema_version(c)?))
        })
        .unwrap()
}

/// Each commit waits for the disk. A new store with one commit for each
/// migration started in more than 1 s on a disk that needs 10 ms for a sync.
#[test]
fn a_new_store_gets_its_schema_in_one_commit() {
    let new = TempDir::new("one-commit");
    let store = Store::open(&new.0).unwrap();
    assert_eq!(wal_commits(&new), 1);

    // A database with data takes the migrations one by one, with the same
    // result.
    let old = TempDir::new("many-commits");
    fs::create_dir_all(&old.0).unwrap();
    rusqlite::Connection::open(old.0.join("iris.db"))
        .unwrap()
        .execute_batch("CREATE TABLE old(x)")
        .unwrap();
    fs::write(old.0.join("key"), [7u8; 32]).unwrap();
    let stepped = Store::open(&old.0).unwrap();
    assert!(wal_commits(&old) > 1);
    assert_eq!(schema(&store), schema(&stepped));
}

#[test]
fn row_ids_are_not_used_again() {
    let dir = TempDir::new("rowid");
    let (store, acc) = setup(&dir);
    let a = store
        .put_messages(acc, &[msg("a", "t1", 1, &[], "s", "x")])
        .unwrap()[0];
    store
        .write(|tx| Ok(tx.execute("DELETE FROM message WHERE id = ?1", [a])?))
        .unwrap();
    let b = store
        .put_messages(acc, &[msg("b", "t1", 1, &[], "s", "x")])
        .unwrap()[0];
    assert!(b > a);
    assert_eq!(
        iris_store::format_id(iris_store::Kind::Message, b),
        format!("m-{b}")
    );
}

#[test]
fn content_files_are_named_by_hash() {
    let dir = TempDir::new("content");
    let store = Store::open(&dir.0).unwrap();
    let sha = store.put_content(b"Subject: hi\r\n\r\nhello\r\n").unwrap();
    assert_eq!(sha.len(), 64);
    let path = store.content_path(&sha).unwrap();
    assert!(path.starts_with(dir.0.join("content").join(&sha[..2])));
    assert_eq!(fs::read(&path).unwrap(), b"Subject: hi\r\n\r\nhello\r\n");
    assert_eq!(
        store.put_content(b"Subject: hi\r\n\r\nhello\r\n").unwrap(),
        sha
    );

    // A fetch again repairs a damaged file.
    fs::write(&path, b"damaged").unwrap();
    store.put_content(b"Subject: hi\r\n\r\nhello\r\n").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"Subject: hi\r\n\r\nhello\r\n");

    // A writer that drops before finish leaves no file.
    let mut w = store.content_writer().unwrap();
    std::io::Write::write_all(&mut w, b"half").unwrap();
    drop(w);
    let left: Vec<_> = fs::read_dir(dir.0.join("content"))
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .filter(|n| n.to_string_lossy().starts_with(".tmp"))
        .collect();
    assert!(left.is_empty(), "{left:?}");

    assert_eq!(store.content_path("../../etc/passwd"), None);
    assert_eq!(store.content_path(&sha.to_uppercase()), None);
}

#[test]
fn the_store_cuts_a_long_text_before_the_index() {
    let dir = TempDir::new("cut");
    let (store, acc) = setup(&dir);
    let long = format!("{} tailword", "é".repeat(iris_store::TEXT_LIMIT));
    let mut m = msg("a", "t1", 1, &[], &"s".repeat(5_000), &long);
    m.body.as_mut().unwrap().sender = "x".repeat(5_000);
    let id = store.put_messages(acc, &[m]).unwrap()[0];
    let (text, subject, sender): (String, String, String) = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT text, subject, sender FROM body WHERE message_id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?)
        })
        .unwrap();
    assert_eq!(
        text,
        format!(
            "{}{}",
            "é".repeat(iris_store::TEXT_LIMIT),
            iris_store::CUT_MARK
        )
    );
    assert_eq!(subject.chars().count(), iris_store::FIELD_LIMIT);
    assert_eq!(sender.chars().count(), iris_store::FIELD_LIMIT);
    assert_eq!(store.search("tailword", 10).unwrap(), Vec::<i64>::new());

    // A text that the clean step cut already (limit plus mark) stays the same.
    store
        .put_body(
            id,
            &Body {
                subject: "s".into(),
                sender: "x".into(),
                text: text.clone(),
            },
        )
        .unwrap();
    let again: String = store
        .read(|c| {
            Ok(
                c.query_row("SELECT text FROM body WHERE message_id = ?1", [id], |r| {
                    r.get(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(again, text);
}

#[cfg(unix)]
#[test]
fn open_makes_an_existing_data_folder_private() {
    use std::os::unix::fs::PermissionsExt;
    let dir = TempDir::new("existing");
    fs::create_dir_all(dir.0.join("content")).unwrap();
    for p in [dir.0.clone(), dir.0.join("content")] {
        fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
    }
    Store::open(&dir.0).unwrap();
    assert_eq!(mode(&dir.0), 0o700);
    assert_eq!(mode(&dir.0.join("content")), 0o700);
}

/// Migration 88: the end of the first copy stays, whatever happens to its mails later. A
/// mailbox from before the migration gets it from all mails that are here, also from one whose
/// content did not come yet.
#[test]
fn the_end_of_the_first_copy_does_not_move() {
    let dir = TempDir::new("first-copy");
    let (store, acc) = setup(&dir);
    let put = |store: &Store, id: &str, at: i64| {
        let mut m = msg(id, "t1", 1, &[], "s", "text");
        m.fetched_at = Some(at);
        store.put_messages(acc, &[m]).unwrap()[0]
    };
    let end = |store: &Store| {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT (SELECT last_row FROM first_copy WHERE account_id = ?1)",
                    [acc],
                    |r| r.get::<_, Option<i64>>(0),
                )?)
            })
            .unwrap()
    };
    let sql = |store: &Store, sql: &str| store.write(|tx| Ok(tx.execute_batch(sql)?)).unwrap();
    put(&store, "a", 10);
    let last = put(&store, "b", 20);
    assert_eq!(end(&store), None);
    sql(&store, "UPDATE account SET mirror_ready_at = 25");
    assert_eq!(end(&store), Some(last));
    put(&store, "c", 30);
    put(&store, "b", 40);
    sql(
        &store,
        "UPDATE account SET mirror_ready_at = coalesce(mirror_ready_at, 50)",
    );
    assert_eq!(end(&store), Some(last));

    // A mailbox from before the migration.
    let failed = put(&store, "d", 60);
    sql(
        &store,
        "UPDATE message SET fetched_at = NULL WHERE provider_id = 'd';
         DROP TRIGGER first_copy_end; DROP TABLE first_copy;
         DROP TRIGGER message_past_add; DROP TABLE message_past;
         ALTER TABLE message DROP COLUMN web_link; PRAGMA user_version = 87",
    );
    drop(store);
    let store = Store::open(&dir.0).unwrap();
    assert_eq!(end(&store), Some(failed));
    put(&store, "d", 70);
    put(&store, "e", 80);
    assert_eq!(end(&store), Some(failed));
}

#[test]
fn a_message_found_again_is_not_gone() {
    let dir = TempDir::new("found");
    let (store, acc) = setup(&dir);
    let a = store
        .put_messages(acc, &[msg("a", "t1", 1, &[], "s", "apple")])
        .unwrap()[0];
    store
        .write(|tx| {
            Ok(tx.execute(
                "UPDATE message SET gone_at = 5, understood_at = 4 WHERE id = ?1",
                [a],
            )?)
        })
        .unwrap();
    assert_eq!(store.search("apple", 10).unwrap(), Vec::<i64>::new());
    let again = store
        .put_messages(acc, &[msg("a", "t1", 1, &[], "s", "apple")])
        .unwrap()[0];
    assert_eq!(again, a);
    assert_eq!(store.search("apple", 10).unwrap(), [a]);
    // Specification 1, section 4.4: its items run understanding again.
    let understood: Option<i64> = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT understood_at FROM message WHERE id = ?1",
                [a],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(understood, None);
}

#[test]
fn an_interrupted_first_key_creation_does_not_block_the_start() {
    let dir = TempDir::new("keytmp");
    fs::create_dir_all(&dir.0).unwrap();
    // A crash during the first start left a part of a temporary key file.
    fs::write(dir.0.join("key.tmp"), b"part").unwrap();
    let store = Store::open(&dir.0).unwrap();
    assert_eq!(fs::read(dir.0.join("key")).unwrap().len(), 32);
    let sealed = store.seal(b"x").unwrap();
    drop(store);
    assert_eq!(Store::open(&dir.0).unwrap().unseal(&sealed).unwrap(), b"x");
}

#[test]
fn starts_at_the_same_time_share_one_key_and_one_schema() {
    let dir = TempDir::new("race");
    let barrier = std::sync::Barrier::new(8);
    let sealed: Vec<Vec<u8>> = std::thread::scope(|s| {
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let (dir, barrier) = (&dir.0, &barrier);
                s.spawn(move || {
                    barrier.wait();
                    let store = Store::open(dir).unwrap();
                    store.seal(format!("secret {i}").as_bytes()).unwrap()
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    let store = Store::open(&dir.0).unwrap();
    for (i, s) in sealed.iter().enumerate() {
        assert_eq!(store.unseal(s).unwrap(), format!("secret {i}").as_bytes());
    }
}

#[cfg(unix)]
#[test]
fn open_makes_an_existing_key_private() {
    use std::os::unix::fs::PermissionsExt;
    let dir = TempDir::new("keymode");
    drop(Store::open(&dir.0).unwrap());
    let key = dir.0.join("key");
    fs::set_permissions(&key, fs::Permissions::from_mode(0o644)).unwrap();
    Store::open(&dir.0).unwrap();
    assert_eq!(mode(&key), 0o600);
}

#[test]
fn new_content_without_a_body_removes_the_old_text() {
    let dir = TempDir::new("newcontent");
    let (store, acc) = setup(&dir);
    let mut m = msg("a", "t1", 1, &[], "s", "apple");
    m.content_sha256 = Some(store.put_content(b"raw a").unwrap());
    let a = store.put_messages(acc, &[m.clone()]).unwrap()[0];
    store
        .write(|tx| Ok(tx.execute("UPDATE message SET understood_at = 4 WHERE id = ?1", [a])?))
        .unwrap();

    // The same content again keeps the text and the understanding.
    m.body = None;
    store.put_messages(acc, &[m.clone()]).unwrap();
    assert_eq!(store.search("apple", 10).unwrap(), [a]);

    // New content with no new text: the old text must not stay searchable.
    m.content_sha256 = Some(store.put_content(b"raw b").unwrap());
    store.put_messages(acc, &[m]).unwrap();
    assert_eq!(store.search("apple", 10).unwrap(), Vec::<i64>::new());
    let (bodies, understood): (i64, Option<i64>) = store
        .read(|c| {
            Ok(c.query_row(
                "SELECT (SELECT count(*) FROM body WHERE message_id = ?1), understood_at FROM message WHERE id = ?1",
                [a],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap();
    assert_eq!((bodies, understood), (0, None));
}

#[test]
fn a_new_sent_or_draft_label_clears_the_understanding() {
    let dir = TempDir::new("sentlabel");
    let (store, acc) = setup(&dir);
    store
        .put_labels(
            acc,
            &[("SENT", "SENT", "system"), ("DRAFT", "DRAFT", "system")],
        )
        .unwrap();
    let understood = |store: &Store, a: i64| -> Option<i64> {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT understood_at FROM message WHERE id = ?1",
                    [a],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    };
    let mut m = msg("a", "t1", 1, &["INBOX"], "s", "apple");
    m.content_sha256 = Some(store.put_content(b"raw a").unwrap());
    let a = store.put_messages(acc, &[m.clone()]).unwrap()[0];
    let mark = |store: &Store| {
        store
            .write(|tx| Ok(tx.execute("UPDATE message SET understood_at = 4 WHERE id = ?1", [a])?))
            .unwrap();
    };
    mark(&store);
    // Another label that is not SENT or DRAFT keeps the understanding.
    m.labels = vec!["INBOX".into(), "Label_1".into()];
    store.put_messages(acc, &[m.clone()]).unwrap();
    assert_eq!(understood(&store, a), Some(4));
    // The same bytes with SENT: the sender of the message is you now.
    m.labels = vec!["SENT".into()];
    store.put_messages(acc, &[m.clone()]).unwrap();
    assert_eq!(understood(&store, a), None);
    mark(&store);
    m.labels = vec!["SENT".into(), "DRAFT".into()];
    store.put_messages(acc, &[m.clone()]).unwrap();
    assert_eq!(understood(&store, a), None);
}

/// The invariant of migration 37: for each writer of `message_label` (here
/// `put_messages` and a plain SQL write, as the sync and the apply mirror
/// do), a message loses its understanding exactly when its set of SENT and
/// DRAFT changes. Random label sets from a fixed seed.
#[test]
fn each_label_writer_clears_the_understanding_only_for_a_sent_or_draft_change() {
    let dir = TempDir::new("ownerprop");
    let (store, acc) = setup(&dir);
    store
        .put_labels(
            acc,
            &[("SENT", "SENT", "system"), ("DRAFT", "DRAFT", "system")],
        )
        .unwrap();
    let names = ["INBOX", "SENT", "DRAFT", "Label_1"];
    let mut m = msg("a", "t1", 1, &["INBOX"], "s", "apple");
    m.content_sha256 = Some(store.put_content(b"raw a").unwrap());
    let a = store.put_messages(acc, &[m.clone()]).unwrap()[0];
    let owner = |store: &Store| -> Vec<String> {
        store
            .read(|c| {
                let mut st = c.prepare(
                    "SELECT l.provider_id FROM message_label ml JOIN label l ON l.id = ml.label_id
                     WHERE ml.message_id = ?1 AND l.provider_id IN ('SENT', 'DRAFT')
                     ORDER BY l.provider_id",
                )?;
                let v = st
                    .query_map([a], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?;
                Ok(v)
            })
            .unwrap()
    };
    let mut seed: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    for round in 0..300 {
        store
            .write(|tx| Ok(tx.execute("UPDATE message SET understood_at = 4 WHERE id = ?1", [a])?))
            .unwrap();
        let before = owner(&store);
        let pick = next();
        let set: Vec<String> = names
            .iter()
            .enumerate()
            .filter(|(i, _)| pick >> i & 1 == 1)
            .map(|(_, n)| n.to_string())
            .collect();
        if round % 2 == 0 {
            m.labels = set;
            store.put_messages(acc, &[m.clone()]).unwrap();
        } else {
            // One plain add or remove, as a mirror write does.
            let label = names[(pick >> 8) as usize % names.len()];
            let sql = if pick >> 12 & 1 == 1 {
                "INSERT OR IGNORE INTO message_label(message_id, label_id)
                 SELECT ?1, id FROM label WHERE account_id = ?2 AND provider_id = ?3"
            } else {
                "DELETE FROM message_label WHERE message_id = ?1 AND label_id =
                   (SELECT id FROM label WHERE account_id = ?2 AND provider_id = ?3)"
            };
            store
                .write(|tx| Ok(tx.execute(sql, rusqlite::params![a, acc, label])?))
                .unwrap();
        }
        let understood: Option<i64> = store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT understood_at FROM message WHERE id = ?1",
                    [a],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        let changed = owner(&store) != before;
        assert_eq!(
            understood.is_none(),
            changed,
            "round {round}: {before:?} -> {:?}",
            owner(&store)
        );
    }
}

#[test]
fn the_same_content_with_an_empty_header_keeps_the_saved_header() {
    let dir = TempDir::new("keepheader");
    let (store, acc) = setup(&dir);
    let mut m = msg("a", "t1", 1, &[], "Taxes 2026", "apple");
    m.content_sha256 = Some(store.put_content(b"raw a").unwrap());
    let a = store.put_messages(acc, &[m.clone()]).unwrap()[0];
    store
        .write(|tx| Ok(tx.execute("UPDATE message SET understood_at = 4 WHERE id = ?1", [a])?))
        .unwrap();
    let saved = |store: &Store| -> (Option<String>, Option<i64>) {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT h.subject, m.understood_at FROM message m
                     JOIN header h ON h.message_id = m.id WHERE m.id = ?1",
                    [a],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .unwrap()
    };

    // A repair: the same bytes, fetched again, with no parsed header.
    m.header = Header::default();
    m.body = None;
    store.put_messages(acc, &[m.clone()]).unwrap();
    assert_eq!(saved(&store), (Some("Taxes 2026".into()), Some(4)));

    // New bytes: the old header is wrong, and understanding runs again.
    m.content_sha256 = Some(store.put_content(b"raw b").unwrap());
    store.put_messages(acc, &[m]).unwrap();
    assert_eq!(saved(&store), (None, None));
}

#[test]
fn a_missing_key_with_a_database_is_an_error() {
    let dir = TempDir::new("nokey");
    drop(Store::open(&dir.0).unwrap());
    fs::remove_file(dir.0.join("key")).unwrap();
    assert!(matches!(Store::open(&dir.0), Err(Error::Key(_))));
    assert!(!dir.0.join("key").exists(), "no new key");
}

#[test]
fn dry_write_gives_the_result_and_writes_nothing() {
    let dir = TempDir::new("dry");
    let store = Store::open(&dir.0).unwrap();
    let n = store
        .dry_write(|tx| {
            tx.execute(
                "INSERT INTO account(provider, address) VALUES ('gmail', 'a@x.example')",
                [],
            )?;
            Ok(tx.query_row("SELECT count(*) FROM account", [], |r| r.get::<_, i64>(0))?)
        })
        .unwrap();
    assert_eq!(n, 1);
    let after: i64 = store
        .read(|c| Ok(c.query_row("SELECT count(*) FROM account", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(after, 0);
}

/// A signal expires at its `expires` time in the status column and the
/// document (issue #927). A signal with no time, and a gone one, stay.
#[test]
fn a_signal_expires_at_its_time() {
    let dir = TempDir::new("signal-expiry");
    let (store, acc) = setup(&dir);
    let add = |status: &str, doc: &str| -> i64 {
        store
            .write(|tx| {
                Ok(tx.query_row(
                    "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
                     VALUES ('signal', ?1, ?2, ?3, 0, 0) RETURNING id",
                    rusqlite::params![acc, status, doc],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    };
    // 2026-11-16T00:00:00Z
    let t = 1_794_787_200_000;
    let at = r#"{"status":"active","expires":"2026-11-16T00:00:00.000Z"}"#;
    let timed = add("active", at);
    let none = add("active", r#"{"status":"active"}"#);
    let gone = add("gone", at);
    assert_eq!(store.expire_signals(t - 1).unwrap(), 0);
    assert_eq!(store.expire_signals(t).unwrap(), 1);
    let row = |id: i64| -> (String, String, i64) {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT status, json_extract(doc, '$.status'), updated_at FROM item WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get::<_, Option<String>>(1)?.unwrap_or_default(), r.get(2)?)),
                )?)
            })
            .unwrap()
    };
    assert_eq!(row(timed), ("expired".into(), "expired".into(), t));
    assert_eq!(row(none).0, "active");
    assert_eq!(row(gone).0, "gone");
    assert_eq!(store.expire_signals(t + 1).unwrap(), 0);
}

#[test]
fn a_deferred_commitment_opens_at_midnight_of_the_owner() {
    let dir = TempDir::new("deferred-zone");
    let (store, acc) = setup(&dir);
    let add = |until: &str| -> i64 {
        store
            .write(|tx| {
                Ok(tx.query_row(
                    "INSERT INTO item(form, account_id, status, doc, created_at, updated_at)
                     VALUES ('commitment', ?1, 'deferred', json_object('status', 'deferred',
                       'deferred_until', ?2), 0, 0) RETURNING id",
                    rusqlite::params![acc, until],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    };
    let status = |id: i64| -> String {
        store
            .read(|c| Ok(c.query_row("SELECT status FROM item WHERE id = ?1", [id], |r| r.get(0))?))
            .unwrap()
    };
    let hour = 3_600_000;
    // 2026-11-16T00:00:00Z
    let midnight_utc = 1_794_787_200_000;

    // West of UTC: at 05:00 UTC it is still 21:00 on 15 November in Los Angeles.
    store.set_time_zone(Some("America/Los_Angeles")).unwrap();
    let west = add("2026-11-16");
    assert_eq!(store.reopen_deferred(midnight_utc + 5 * hour).unwrap(), 0);
    assert_eq!(status(west), "deferred");
    // 08:00 UTC is midnight in Los Angeles.
    assert_eq!(store.reopen_deferred(midnight_utc + 8 * hour).unwrap(), 1);
    assert_eq!(status(west), "open");

    // East of UTC: at 15:00 UTC on 15 November it is already 16 November in Tokyo.
    store.set_time_zone(Some("Asia/Tokyo")).unwrap();
    let east = add("2026-11-16");
    assert_eq!(store.reopen_deferred(midnight_utc - 10 * hour).unwrap(), 0);
    assert_eq!(store.reopen_deferred(midnight_utc - 9 * hour).unwrap(), 1);
    assert_eq!(status(east), "open");
}

#[test]
fn the_time_zone_setting_takes_only_a_known_zone() {
    let dir = TempDir::new("zone-setting");
    let (store, _) = setup(&dir);
    let zone = || store.read(|c| Ok(iris_store::time_zone(c)?)).unwrap();
    let computer = jiff::tz::TimeZone::system();
    assert_eq!(zone().iana_name(), computer.iana_name());

    store.set_time_zone(Some("Asia/Kolkata")).unwrap();
    assert_eq!(zone().iana_name(), Some("Asia/Kolkata"));
    let r = store.set_time_zone(Some("Mars/Olympus"));
    assert!(matches!(r, Err(iris_store::Error::TimeZone(_))), "{r:?}");
    // A refused name keeps the old setting.
    assert_eq!(zone().iana_name(), Some("Asia/Kolkata"));

    store.set_time_zone(None).unwrap();
    assert_eq!(zone().iana_name(), computer.iana_name());
}

#[test]
fn a_day_is_the_day_of_the_zone() {
    let tz = |n: &str| jiff::tz::TimeZone::get(n).unwrap();
    // 2026-11-16T05:00:00Z
    let at = 1_794_805_200_000;
    assert_eq!(iris_store::day_in(&tz("UTC"), at), "2026-11-16");
    assert_eq!(
        iris_store::day_in(&tz("America/Los_Angeles"), at),
        "2026-11-15"
    );
    assert_eq!(
        iris_store::day_in(&tz("Pacific/Kiritimati"), at),
        "2026-11-16"
    );
    // Out of range: the day of the epoch, no panic.
    assert_eq!(iris_store::day_in(&tz("UTC"), i64::MAX), "1970-01-01");
}

/// Each instant is in its own day, and the days have no gap: also on a day of
/// 23 or 25 hours, and in a zone whose clock changes at midnight.
#[test]
fn a_day_goes_from_midnight_to_midnight() {
    let dir = TempDir::new("day-of");
    let (store, _) = setup(&dir);
    let day = |at: i64| store.read(|c| Ok(iris_store::day_of(c, at)?)).unwrap();
    let hour = 3_600_000;
    let mut hours = std::collections::BTreeSet::new();
    for name in [
        "UTC",
        "Europe/Kyiv",
        "America/Havana",
        "Australia/Lord_Howe",
    ] {
        store.set_time_zone(Some(name)).unwrap();
        let zone = jiff::tz::TimeZone::get(name).unwrap();
        // 400 days from 2026-01-01T00:00:00Z.
        let mut at = 1_767_225_600_000;
        for _ in 0..400 {
            let d = day(at);
            assert!(d.contains(&at), "{name} {at}");
            assert_eq!(day(d.start), d);
            assert_eq!(day(d.end - 1), d);
            assert_eq!(day(d.end).start, d.end);
            let name_of = |at| iris_store::day_in(&zone, at);
            assert_eq!(name_of(d.start), name_of(d.end - 1));
            assert_ne!(name_of(d.start), name_of(d.start - 1));
            hours.insert((d.end - d.start) / (hour / 2));
            at = d.end + 7 * hour;
        }
    }
    assert_eq!(Vec::from_iter(hours), [46, 47, 48, 49, 50]);
    // Out of range: an empty day, no panic.
    assert!(day(i64::MAX).is_empty());
}

#[test]
fn a_deferred_commitment_opens_on_its_date() {
    let dir = TempDir::new("deferred");
    let (store, acc) = setup(&dir);
    store.set_time_zone(Some("UTC")).unwrap();
    // 2026-11-16T12:00:00.007Z
    let now = 1_794_830_400_007;
    let add = |status: &str, before: Option<&str>, doc: &str| -> i64 {
        store
            .write(|tx| {
                Ok(tx.query_row(
                    "INSERT INTO item(form, account_id, status, status_before_gone, doc, created_at, updated_at)
                     VALUES ('commitment', ?1, ?2, ?3, ?4, 0, 0) RETURNING id",
                    rusqlite::params![acc, status, before, doc],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    };
    let past = add(
        "deferred",
        None,
        r#"{"status":"deferred","updated":"2026-11-01T09:00:00.000Z","deferred_until":"2026-11-15","kind":"task"}"#,
    );
    let today = add(
        "deferred",
        None,
        r#"{"status":"deferred","deferred_until":"2026-11-16"}"#,
    );
    let later = add(
        "deferred",
        None,
        r#"{"status":"deferred","deferred_until":"2026-11-17"}"#,
    );
    let gone = add(
        "gone",
        Some("deferred"),
        r#"{"status":"deferred","deferred_until":"2026-11-15"}"#,
    );

    assert_eq!(store.reopen_deferred(now).unwrap(), 2);
    let row = |id: i64| -> (String, String, i64) {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT status, doc, updated_at FROM item WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?)
            })
            .unwrap()
    };
    let (status, doc, at) = row(past);
    assert_eq!(status, "open");
    assert_eq!(
        doc,
        r#"{"status":"open","updated":"2026-11-16T12:00:00.007Z","kind":"task"}"#
    );
    assert_eq!(at, now);
    assert_eq!(row(today).0, "open");
    assert_eq!(row(later).0, "deferred");
    assert_eq!(row(gone).0, "gone");
    // A second run finds nothing to change.
    assert_eq!(store.reopen_deferred(now).unwrap(), 0);
}

#[test]
fn a_sender_lookup_without_case_uses_an_index() {
    // Invariant: each `address = ? COLLATE NOCASE` lookup of a sender is an
    // index search, not a scan of the sender table.
    let dir = std::env::temp_dir().join(format!("iris-store-nocase-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    let plan: Vec<String> = store
        .read(|c| {
            Ok(c.prepare(
                "EXPLAIN QUERY PLAN SELECT kind FROM sender WHERE address = ?1 COLLATE NOCASE",
            )?
            .query_map(["A@x.example"], |r| r.get(3))?
            .collect::<rusqlite::Result<_>>()?)
        })
        .unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(
        plan.iter()
            .any(|p| p.contains("USING INDEX sender_address_nocase")),
        "{plan:?}"
    );
}

#[test]
fn the_known_name_of_a_gate_sender_uses_an_index() {
    // Invariant (issue #1026): the `known_as` lookup of the gate
    // (`iris_api::gate`) is an index search, not a scan of the sender table.
    let dir = std::env::temp_dir().join(format!("iris-store-gate-name-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    let plan: Vec<String> = store
        .read(|c| {
            Ok(c.prepare(
                "EXPLAIN QUERY PLAN SELECT k.address FROM sender k
                  WHERE k.kind = 'person' AND k.id != ?1
                    AND k.name = ?2 COLLATE NOCASE ORDER BY k.id LIMIT 1",
            )?
            .query_map(rusqlite::params![1, "Ann"], |r| r.get(3))?
            .collect::<rusqlite::Result<_>>()?)
        })
        .unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(
        plan.iter()
            .any(|p| p.contains("USING INDEX sender_person_name_nocase")),
        "{plan:?}"
    );
}

#[test]
fn the_changesets_of_one_job_use_an_index() {
    // Issue 311: the job page finds the changesets of a job by
    // `author_job` with an index search, not a scan of each changeset.
    let dir = std::env::temp_dir().join(format!("iris-store-author-job-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    let plan: Vec<String> = store
        .read(|c| {
            Ok(
                c.prepare("EXPLAIN QUERY PLAN SELECT id FROM changeset c WHERE c.author_job = ?1")?
                    .query_map(["j-1"], |r| r.get(3))?
                    .collect::<rusqlite::Result<_>>()?,
            )
        })
        .unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(
        plan.iter()
            .any(|p| p.contains("USING INDEX changeset_author_job")
                || p.contains("USING COVERING INDEX changeset_author_job")),
        "{plan:?}"
    );
}

/// An address never gets the mirror and the apply state of another mailbox:
/// a secret of another provider, or of another IMAP server or user, is
/// refused before any change (IMAP spec section 8).
#[test]
fn an_account_secret_keeps_its_provider_and_its_mailbox() {
    let dir = TempDir::new("account-secret");
    let store = Store::open(&dir.0).unwrap();
    let token = |a: &str| -> (String, Option<Vec<u8>>, Option<String>) {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT provider, token, state FROM account WHERE address = ?1",
                    [a],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?)
            })
            .unwrap()
    };
    let server = Some(("imap.example.org", 993, "me"));
    let id = store
        .save_account_secret("imap", "me@example.org", server, b"one", "ok")
        .unwrap();
    assert_eq!(
        token("me@example.org"),
        ("imap".into(), Some(b"one".to_vec()), Some("ok".into()))
    );
    for (provider, imap) in [
        ("gmail", None),
        ("imap", Some(("imap.other.example", 993, "me"))),
        ("imap", Some(("imap.example.org", 143, "me"))),
        ("imap", Some(("imap.example.org", 993, "you"))),
    ] {
        let r = store.save_account_secret(provider, "me@example.org", imap, b"two", "ok");
        assert!(
            matches!(r, Err(Error::Account(_))),
            "{provider} {imap:?}: {r:?}"
        );
        assert_eq!(token("me@example.org").1, Some(b"one".to_vec()));
    }
    // The same mailbox: a new secret, the same account.
    let again = store
        .save_account_secret("imap", "me@example.org", server, b"three", "ok")
        .unwrap();
    assert_eq!(again, id);
    assert_eq!(token("me@example.org").1, Some(b"three".to_vec()));
    // A Gmail account refuses an IMAP secret too.
    store
        .save_account_secret("gmail", "g@example.com", None, b"g", "ok")
        .unwrap();
    let r = store.save_account_secret("imap", "g@example.com", server, b"x", "ok");
    assert!(matches!(r, Err(Error::Account(_))));
    assert_eq!(token("g@example.com").1, Some(b"g".to_vec()));
}

/// True when two other threads can each hold a read connection now: this
/// thread holds no store connection. It waits at most 2 seconds.
pub fn readers_free(s: &Store) -> bool {
    use std::sync::{mpsc, Barrier};
    use std::time::Duration;
    let held = Barrier::new(2);
    let (release, wait) = mpsc::channel::<()>();
    let (got, second) = mpsc::channel();
    std::thread::scope(|scope| {
        let held = &held;
        scope.spawn(move || {
            s.read(|_| {
                held.wait();
                let _ = wait.recv();
                Ok(())
            })
            .unwrap()
        });
        held.wait();
        scope.spawn(|| {
            let _ = s.read(|_| Ok(()));
            let _ = got.send(());
        });
        let free = second.recv_timeout(Duration::from_secs(2)).is_ok();
        drop(release);
        free
    })
}

/// A writer that records, at each write, if the store was free.
struct Probe<'a> {
    store: &'a Store,
    bytes: Vec<u8>,
    held: bool,
}

impl std::io::Write for Probe<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.held |= !readers_free(self.store);
        self.bytes.extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

// Invariant (engine hang of 2026-11-18): no thread holds a store connection
// while it writes an answer to a peer. A peer that stops reading must not
// stop the other threads of the engine.
#[test]
fn read_to_writes_the_answer_after_the_read_ends() {
    let dir = TempDir::new("read-to");
    let s = Store::open(&dir.0).unwrap();
    let mut out = Probe {
        store: &s,
        bytes: Vec::new(),
        held: false,
    };
    let n = s
        .read_to(&mut out, |c, w| -> Result<i64, Error> {
            let n: i64 = c.query_row("SELECT 7", [], |r| r.get(0))?;
            std::io::Write::write_all(w, &vec![b'x'; 300_000])?;
            Ok(n)
        })
        .unwrap();
    assert_eq!(n, 7);
    assert_eq!(out.bytes.len(), 300_000);
    assert!(
        !out.held,
        "a store connection was held during a write to the peer"
    );
    // An error leaves `out` with no byte.
    let mut empty = Vec::new();
    let r = s.read_to(&mut empty, |_, w| -> Result<(), Error> {
        std::io::Write::write_all(w, b"part")?;
        Err(Error::Query("stop".into()))
    });
    assert!(r.is_err());
    assert!(empty.is_empty());
    // The spool file has no name: the data folder keeps no file of it.
    assert!(!fs::read_dir(&dir.0).unwrap().any(|e| e
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".spool")));
}

/// A peer writer that opens one more streamed answer at its first write,
/// until a [`Store::read_to`] refuses.
struct Nest<'a> {
    store: &'a Store,
    open: usize,
    refused_at: &'a std::cell::Cell<Option<usize>>,
}

impl std::io::Write for Nest<'_> {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        if self.refused_at.get().is_none() {
            let mut inner = Nest {
                store: self.store,
                open: self.open + 1,
                refused_at: self.refused_at,
            };
            let r = self.store.read_to(&mut inner, |_, w| -> Result<(), Error> {
                std::io::Write::write_all(w, b"x")?;
                Ok(())
            });
            if r.is_err() {
                self.refused_at.set(Some(self.open + 1));
            }
        }
        Ok(b.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

// Invariant (#713): at most MAX_SPOOLS streamed answers of one store hold
// a spool file at the same time, and each place comes back at the end.
#[test]
fn read_to_limits_the_open_spools() {
    let dir = TempDir::new("read-to-limit");
    let s = Store::open(&dir.0).unwrap();
    for _ in 0..2 {
        let refused_at = std::cell::Cell::new(None);
        let mut out = Nest {
            store: &s,
            open: 1,
            refused_at: &refused_at,
        };
        s.read_to(&mut out, |_, w| -> Result<(), Error> {
            std::io::Write::write_all(w, b"x")?;
            Ok(())
        })
        .unwrap();
        assert_eq!(refused_at.get(), Some(iris_store::MAX_SPOOLS + 1));
    }
}

#[test]
fn the_mail_under_one_name_uses_an_index() {
    // Issue 812: the name triggers of migration 54 find the mail under a
    // known person name with `h.from_name = name COLLATE NOCASE`. The
    // lookup is an index search, not a scan of the header table.
    let dir = std::env::temp_dir().join(format!("iris-store-from-name-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    for sql in [
        "EXPLAIN QUERY PLAN SELECT h.message_id FROM header h WHERE h.from_name = ?1 COLLATE NOCASE",
        "EXPLAIN QUERY PLAN SELECT h.message_id FROM header h JOIN message m ON m.id = h.message_id
          WHERE m.gone_at IS NULL AND h.from_name = ?1 COLLATE NOCASE",
    ] {
        let plan: Vec<String> = store
            .read(|c| {
                Ok(c.prepare(sql)?
                    .query_map(["Ana Lee"], |r| r.get(3))?
                    .collect::<rusqlite::Result<_>>()?)
            })
            .unwrap();
        assert!(
            plan.iter().any(|p| p.contains("INDEX header_from_name_nocase")),
            "{sql}: {plan:?}"
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// A place in `message_past` never stops an insert or a delete, also when a move gave the
/// message a new provider ID and the provider uses the old one again.
#[test]
fn the_place_of_a_deleted_mail_stops_no_other_mail() {
    let dir = TempDir::new("past");
    let (store, acc) = setup(&dir);
    let put = |id: &str| {
        store
            .put_messages(acc, &[msg(id, "t1", 1, &[], "s", "text")])
            .unwrap()[0]
    };
    let clean = |row: i64| {
        store
            .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [row])?))
            .unwrap();
        let cleaned = store.clean_gone(2 + iris_store::GONE_KEEP_MS).unwrap();
        assert_eq!(cleaned.unwrap().tombstones, 1);
    };
    let first = put("1:1:INBOX");
    clean(first);
    assert_eq!(put("1:1:INBOX"), first);
    store
        .write(|tx| iris_store::rebind(tx, first, "2:1:Archive"))
        .unwrap();
    // The old provider ID names another mail now. The two rows go in both orders.
    let other = put("1:1:INBOX");
    assert_ne!(other, first);
    clean(other);
    clean(first);
    assert_eq!(put("2:1:Archive"), first);
    assert_eq!(put("1:1:INBOX"), other);
    clean(first);
    clean(other);
    assert_eq!((put("1:1:INBOX"), put("2:1:Archive")), (other, first));
}

/// The rebind of a move (IMAP moves spec, section 3): the row keeps its ID,
/// a fallback thread ID follows the message, a thread of other messages
/// keeps its ID, and an ID that another row has is refused.
#[test]
fn rebind_refuses_a_taken_id() {
    let dir = TempDir::new("rebind");
    let (store, acc) = setup(&dir);
    let ids = store
        .put_messages(
            acc,
            &[
                // A message with no thread headers: its thread ID is its own ID.
                msg("1:1:INBOX", "1:1:INBOX", 1, &["INBOX"], "a", "a"),
                msg("1:2:INBOX", "<t@example.com>", 2, &["INBOX"], "b", "b"),
                msg("1:3:INBOX", "<t@example.com>", 3, &["INBOX"], "c", "c"),
            ],
        )
        .unwrap();
    let thread = |m: i64| -> String {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT t.provider_id FROM message m JOIN thread t ON t.id = m.thread_id
                     WHERE m.id = ?1",
                    [m],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    };
    let provider = |m: i64| -> String {
        store
            .read(|c| {
                Ok(
                    c.query_row("SELECT provider_id FROM message WHERE id = ?1", [m], |r| {
                        r.get(0)
                    })?,
                )
            })
            .unwrap()
    };
    store
        .write(|tx| iris_store::rebind(tx, ids[0], "2:1:Archive"))
        .unwrap();
    assert_eq!(provider(ids[0]), "2:1:Archive");
    assert_eq!(thread(ids[0]), "2:1:Archive");
    store
        .write(|tx| iris_store::rebind(tx, ids[1], "2:2:Archive"))
        .unwrap();
    assert_eq!(provider(ids[1]), "2:2:Archive");
    assert_eq!(thread(ids[1]), "<t@example.com>");
    // The ID of another row: refused, and nothing changes.
    let r = store.write(|tx| iris_store::rebind(tx, ids[2], "2:2:Archive"));
    assert!(matches!(r, Err(Error::Taken(_))), "{r:?}");
    assert_eq!(provider(ids[2]), "1:3:INBOX");
}

/// Issue #110: a change that needs the understanding again (here SPAM,
/// and new content) gives the message a new try budget and puts its thread
/// in `talk_due`. A failed try keeps its count.
#[test]
fn a_reset_gives_a_new_try_budget() {
    let dir = TempDir::new("reset-tries");
    let (store, acc) = setup(&dir);
    store
        .put_labels(acc, &[("SPAM", "SPAM", "system")])
        .unwrap();
    let mut m = msg("a", "t1", 1, &["INBOX"], "Hi", "x");
    m.content_sha256 = Some(store.put_content(b"raw a").unwrap());
    let id = store.put_messages(acc, &[m.clone()]).unwrap()[0];
    let state = || -> (Option<i64>, i64, Option<i64>, i64) {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT understood_at, tries, retry_at,
                       (SELECT count(*) FROM talk_due d WHERE d.thread_id = m.thread_id)
                     FROM message m WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )?)
            })
            .unwrap()
    };
    let set = |sql: &str| {
        store.write(|tx| Ok(tx.execute(sql, [id])?)).unwrap();
    };
    set("DELETE FROM talk_due WHERE ?1 > 0");
    // An understood message, with old failed tries.
    set("UPDATE message SET understood_at = 5, tries = 2, retry_at = 9 WHERE id = ?1");
    // A failed try keeps its count.
    set("UPDATE message SET understood_at = NULL, tries = tries + 1 WHERE id = ?1");
    assert_eq!(state(), (None, 3, Some(9), 0));
    // SPAM comes: the understanding runs again, with a new budget.
    set("UPDATE message SET understood_at = 5 WHERE id = ?1");
    m.labels = vec!["INBOX".into(), "SPAM".into()];
    store.put_messages(acc, &[m.clone()]).unwrap();
    assert_eq!(state(), (None, 0, None, 1));
    // SPAM goes: the same.
    set("DELETE FROM talk_due WHERE ?1 > 0");
    set("UPDATE message SET understood_at = 5, tries = 3, retry_at = 9 WHERE id = ?1");
    m.labels = vec!["INBOX".into()];
    store.put_messages(acc, &[m.clone()]).unwrap();
    assert_eq!(state(), (None, 0, None, 1));
    // New content of a message that never got understood: a new budget.
    set("UPDATE message SET tries = 3, retry_at = 9 WHERE id = ?1");
    m.content_sha256 = Some(store.put_content(b"raw b").unwrap());
    store.put_messages(acc, &[m]).unwrap();
    assert_eq!(state().1, 0);
    assert_eq!(state().2, None);
}

/// Issue #110, the invariant for each start state: after each change that
/// needs the understanding again, `tries` is 0 and `retry_at` is NULL. This
/// holds also for mail that failed the model 3 times (`understood_at` is
/// NULL already). A label that is not a reset label changes nothing.
#[test]
fn each_reset_change_gives_each_state_a_new_budget() {
    let dir = TempDir::new("reset-each");
    let (store, acc) = setup(&dir);
    store
        .put_labels(
            acc,
            &[
                ("SPAM", "SPAM", "system"),
                ("SENT", "SENT", "system"),
                ("Work", "Work", "user"),
            ],
        )
        .unwrap();
    let mut m = msg("a", "t1", 1, &["INBOX"], "Hi", "x");
    m.content_sha256 = Some(store.put_content(b"raw a").unwrap());
    let id = store.put_messages(acc, &[m]).unwrap()[0];
    let set = |sql: &str| {
        store
            .write(|tx| Ok(tx.execute_batch(&sql.replace("?id", &id.to_string()))?))
            .unwrap();
    };
    let state = || -> (Option<i64>, i64, Option<i64>, i64) {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT understood_at, tries, retry_at,
                       (SELECT count(*) FROM talk_due d WHERE d.thread_id = m.thread_id)
                     FROM message m WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )?)
            })
            .unwrap()
    };
    let label = |name: &str, on: bool| {
        if on {
            format!(
                "INSERT INTO message_label(message_id, label_id)
                 SELECT ?id, id FROM label WHERE provider_id = '{name}';"
            )
        } else {
            format!(
                "DELETE FROM message_label WHERE message_id = ?id
                   AND label_id = (SELECT id FROM label WHERE provider_id = '{name}');"
            )
        }
    };
    let content = |raw: &[u8]| {
        format!(
            "UPDATE message SET content_sha256 = '{}' WHERE id = ?id;",
            store.put_content(raw).unwrap()
        )
    };
    // Each change, with the SQL that makes the state before it.
    let changes: Vec<(&str, String, String)> = vec![
        ("SPAM comes", String::new(), label("SPAM", true)),
        ("SPAM goes", label("SPAM", true), label("SPAM", false)),
        ("SENT comes", String::new(), label("SENT", true)),
        ("SENT goes", label("SENT", true), label("SENT", false)),
        (
            "comes back",
            "UPDATE message SET gone_at = 1 WHERE id = ?id;".into(),
            "UPDATE message SET gone_at = NULL WHERE id = ?id;".into(),
        ),
        ("new content", content(b"raw a"), content(b"raw b")),
    ];
    // The start states: failed 3 times, and understood after 2 failures.
    let starts = [
        (
            "failed",
            "UPDATE message SET understood_at = NULL, tries = 3, retry_at = 9 WHERE id = ?id;",
        ),
        (
            "understood",
            "UPDATE message SET understood_at = 5, tries = 2, retry_at = 9 WHERE id = ?id;",
        ),
    ];
    for (change, before, sql) in &changes {
        for (start, start_sql) in starts {
            set("DELETE FROM message_label WHERE message_id = ?id
                   AND label_id IN (SELECT id FROM label WHERE provider_id IN ('SPAM', 'SENT'));
                 UPDATE message SET gone_at = NULL WHERE id = ?id;");
            set(before);
            set(start_sql);
            set("DELETE FROM talk_due;");
            set(sql);
            assert_eq!(state(), (None, 0, None, 1), "{change} from {start}");
        }
    }
    // A user label is not a reset: the failed state stays.
    set(starts[0].1);
    set("DELETE FROM talk_due;");
    set(&label("Work", true));
    set(&label("Work", false));
    assert_eq!(state(), (None, 3, Some(9), 0));
}

/// Issue #110: when SPAM comes, the droppable items of the message go at
/// once. So when SPAM goes before the next run, no old item shows again;
/// the next run makes the items. A conversation item stays.
#[test]
fn spam_drops_the_items_of_its_message() {
    let dir = TempDir::new("spam-drops");
    let (store, acc) = setup(&dir);
    store
        .put_labels(acc, &[("SPAM", "SPAM", "system")])
        .unwrap();
    let id = store
        .put_messages(acc, &[msg("a", "t1", 1, &["INBOX"], "Hi", "x")])
        .unwrap()[0];
    let items = |sql: &str| -> i64 {
        store
            .read(|c| Ok(c.query_row(sql, [id], |r| r.get(0))?))
            .unwrap()
    };
    store
        .write(|tx| {
            for form in ["commitment", "conversation"] {
                tx.execute(
                    "INSERT INTO item(form, account_id, status, doc, created_at, updated_at, derived_by)
                     VALUES (?1, ?2, 'open', '{}', 0, 0, 'model')",
                    rusqlite::params![form, acc],
                )?;
                tx.execute(
                    "INSERT INTO item_source(item_id, message_id, role)
                     VALUES (last_insert_rowid(), ?1, 'origin')",
                    [id],
                )?;
            }
            tx.execute("UPDATE message SET understood_at = 5 WHERE id = ?1", [id])?;
            Ok(())
        })
        .unwrap();
    let count = "SELECT count(*) FROM item_source s JOIN item i ON i.id = s.item_id
                 WHERE s.message_id = ?1 AND i.form = 'commitment'";
    let talk = "SELECT count(*) FROM item_source s JOIN item i ON i.id = s.item_id
                WHERE s.message_id = ?1 AND i.form = 'conversation'";
    assert_eq!(items(count), 1);
    let mut m = msg("a", "t1", 1, &["INBOX", "SPAM"], "Hi", "x");
    store.put_messages(acc, &[m.clone()]).unwrap();
    assert_eq!(items(count), 0);
    m.labels = vec!["INBOX".into()];
    store.put_messages(acc, &[m]).unwrap();
    assert_eq!(items(count), 0);
    assert_eq!(items(talk), 1);
    assert_eq!(
        items("SELECT understood_at IS NULL FROM message WHERE id = ?1"),
        1
    );
}

/// Issue #110, the invariant for each path: a message that is not gone and
/// has SPAM has no droppable item. The paths: a gone message that comes back
/// with SPAM, and a SPAM message of an older store at the upgrade.
#[test]
fn no_spam_message_keeps_a_droppable_item() {
    let dir = TempDir::new("spam-paths");
    let (store, acc) = setup(&dir);
    store
        .put_labels(acc, &[("SPAM", "SPAM", "system")])
        .unwrap();
    let id = store
        .put_messages(acc, &[msg("a", "t1", 1, &["INBOX", "SPAM"], "Hi", "x")])
        .unwrap()[0];
    let add_item = |store: &Store| {
        store
            .write(|tx| {
                tx.execute(
                    "INSERT INTO item(form, account_id, status, doc, created_at, updated_at, derived_by)
                     VALUES ('commitment', ?1, 'open', '{}', 0, 0, 'model')",
                    [acc],
                )?;
                tx.execute(
                    "INSERT INTO item_source(item_id, message_id, role)
                     VALUES (last_insert_rowid(), ?1, 'origin')",
                    [id],
                )?;
                Ok(())
            })
            .unwrap()
    };
    let items = |store: &Store| -> i64 {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT count(*) FROM item_source WHERE message_id = ?1",
                    [id],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    };
    // A gone message keeps its items. It comes back with SPAM: they go.
    store
        .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = 1 WHERE id = ?1", [id])?))
        .unwrap();
    add_item(&store);
    assert_eq!(items(&store), 1);
    store
        .write(|tx| Ok(tx.execute("UPDATE message SET gone_at = NULL WHERE id = ?1", [id])?))
        .unwrap();
    assert_eq!(items(&store), 0);
    // An older store (version 64): a SPAM message with an item. The
    // upgrade deletes the item and puts the thread in talk_due.
    store
        .write(|tx| {
            tx.execute_batch(
                "DROP TRIGGER IF EXISTS context_gone; DROP TRIGGER IF EXISTS context_link_check_add; DROP TRIGGER IF EXISTS context_link_check_end; DROP TRIGGER IF EXISTS context_body_add; DROP TRIGGER IF EXISTS context_body; DROP TRIGGER IF EXISTS context_body_remove; DROP TRIGGER IF EXISTS context_move; DROP TRIGGER IF EXISTS context_header_add; DROP TRIGGER IF EXISTS context_header; DROP TRIGGER IF EXISTS context_header_remove; DROP TRIGGER IF EXISTS context_sender_name; DROP TRIGGER IF EXISTS context_hostile; DROP INDEX IF EXISTS message_context_unknown; DROP TABLE IF EXISTS job_api_session; DROP TABLE IF EXISTS job_limit; DROP TABLE IF EXISTS job_setting; DROP TRIGGER IF EXISTS later_entry_undone; DROP TRIGGER IF EXISTS later_matter; DROP TRIGGER IF EXISTS later_rule_proposal; DROP TRIGGER IF EXISTS later_watch_gone; DROP TRIGGER IF EXISTS later_action; DROP TRIGGER IF EXISTS later_item; DROP TRIGGER IF EXISTS later_sender; DROP TRIGGER IF EXISTS later_watch; DROP TABLE IF EXISTS later; ALTER TABLE job_event DROP COLUMN options; DROP TRIGGER IF EXISTS matter_reopen; DROP TRIGGER IF EXISTS matter_decision_back; DROP VIEW IF EXISTS matter_can_reopen; DROP TRIGGER IF EXISTS matter_answer_add; DROP TABLE IF EXISTS matter_answer; DROP TRIGGER IF EXISTS person_decision_back; DROP TRIGGER IF EXISTS changeset_withdrawal_add; DROP TABLE IF EXISTS changeset_withdrawal; DROP TRIGGER IF EXISTS matter_decision_add; DROP TABLE IF EXISTS matter_decision; DROP TABLE IF EXISTS sender_decision; DROP INDEX IF EXISTS watch_waits; ALTER TABLE watch DROP COLUMN removed_at; ALTER TABLE watch DROP COLUMN search; CREATE INDEX watch_waits ON watch(id) WHERE message_id IS NULL; ALTER TABLE message DROP COLUMN web_link; ALTER TABLE message DROP COLUMN context; ALTER TABLE reply_draft DROP COLUMN seen; ALTER TABLE header DROP COLUMN reply_to; ALTER TABLE header DROP COLUMN content_sha256; DROP TRIGGER spam_drops_items; DROP TRIGGER spam_back_drops_items;
                 DELETE FROM talk_due; PRAGMA user_version = 64;",
            )?;
            Ok(())
        })
        .unwrap();
    add_item(&store);
    assert_eq!(items(&store), 1);
    drop(store);
    let store = Store::open(&dir.0).unwrap();
    assert_eq!(items(&store), 0);
    let due: i64 = store
        .read(|c| Ok(c.query_row("SELECT count(*) FROM talk_due", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(due, 1);
}

/// Issue #110, the upgrade: a live message of an older store can have SPAM
/// and an understanding from before the label, also with no droppable
/// item. The upgrade resets it and puts its thread in talk_due. A gone
/// message waits for its come-back.
#[test]
fn the_upgrade_resets_each_live_spam_message() {
    let dir = TempDir::new("spam-upgrade");
    let (store, acc) = setup(&dir);
    store
        .put_labels(acc, &[("SPAM", "SPAM", "system")])
        .unwrap();
    let ids = store
        .put_messages(
            acc,
            &[
                msg("a", "t1", 1, &["INBOX", "SPAM"], "Hi", "x"),
                msg("b", "t2", 1, &["INBOX", "SPAM"], "Hi", "x"),
                msg("c", "t3", 1, &["INBOX"], "Hi", "x"),
            ],
        )
        .unwrap();
    // Understood before the label in version 64: a, b and c understood,
    // b gone. No message has an item.
    store
        .write(|tx| {
            tx.execute_batch(&format!(
                "UPDATE message SET understood_at = 5, tries = 1, retry_at = 9;
                 UPDATE message SET gone_at = 1 WHERE id = {};
                 DROP TRIGGER IF EXISTS context_gone; DROP TRIGGER IF EXISTS context_link_check_add; DROP TRIGGER IF EXISTS context_link_check_end; DROP TRIGGER IF EXISTS context_body_add; DROP TRIGGER IF EXISTS context_body; DROP TRIGGER IF EXISTS context_body_remove; DROP TRIGGER IF EXISTS context_move; DROP TRIGGER IF EXISTS context_header_add; DROP TRIGGER IF EXISTS context_header; DROP TRIGGER IF EXISTS context_header_remove; DROP TRIGGER IF EXISTS context_sender_name; DROP TRIGGER IF EXISTS context_hostile; DROP INDEX IF EXISTS message_context_unknown; DROP TABLE IF EXISTS job_api_session; DROP TABLE IF EXISTS job_limit; DROP TABLE IF EXISTS job_setting; DROP TRIGGER IF EXISTS later_entry_undone; DROP TRIGGER IF EXISTS later_matter; DROP TRIGGER IF EXISTS later_rule_proposal; DROP TRIGGER IF EXISTS later_watch_gone; DROP TRIGGER IF EXISTS later_action; DROP TRIGGER IF EXISTS later_item; DROP TRIGGER IF EXISTS later_sender; DROP TRIGGER IF EXISTS later_watch; DROP TABLE IF EXISTS later; ALTER TABLE job_event DROP COLUMN options; DROP TRIGGER IF EXISTS matter_reopen; DROP TRIGGER IF EXISTS matter_decision_back; DROP VIEW IF EXISTS matter_can_reopen; DROP TRIGGER IF EXISTS matter_answer_add; DROP TABLE IF EXISTS matter_answer; DROP TRIGGER IF EXISTS person_decision_back; DROP TRIGGER IF EXISTS changeset_withdrawal_add; DROP TABLE IF EXISTS changeset_withdrawal; DROP TRIGGER IF EXISTS matter_decision_add; DROP TABLE IF EXISTS matter_decision; DROP TABLE IF EXISTS sender_decision; DROP INDEX IF EXISTS watch_waits; ALTER TABLE watch DROP COLUMN removed_at; ALTER TABLE watch DROP COLUMN search; CREATE INDEX watch_waits ON watch(id) WHERE message_id IS NULL; ALTER TABLE message DROP COLUMN web_link; ALTER TABLE message DROP COLUMN context; ALTER TABLE reply_draft DROP COLUMN seen; ALTER TABLE header DROP COLUMN reply_to; ALTER TABLE header DROP COLUMN content_sha256;
                 DELETE FROM talk_due; PRAGMA user_version = 64;",
                ids[1]
            ))?;
            Ok(())
        })
        .unwrap();
    drop(store);
    let store = Store::open(&dir.0).unwrap();
    let state = |id: i64| -> (Option<i64>, i64, Option<i64>, i64) {
        store
            .read(|c| {
                Ok(c.query_row(
                    "SELECT understood_at, tries, retry_at,
                       (SELECT count(*) FROM talk_due d WHERE d.thread_id = m.thread_id)
                     FROM message m WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )?)
            })
            .unwrap()
    };
    assert_eq!(state(ids[0]), (None, 0, None, 1), "live SPAM");
    assert_eq!(state(ids[1]), (Some(5), 1, Some(9), 0), "gone SPAM");
    assert_eq!(state(ids[2]), (Some(5), 1, Some(9), 0), "no SPAM");
}

/// Two reads of one `read_snapshot` agree, also when a write commits between
/// them. A new read sees the write.
#[test]
fn a_snapshot_does_not_see_a_later_write() {
    let dir = std::env::temp_dir().join(format!("iris-store-snapshot-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    let count = |c: &rusqlite::Connection| -> i64 {
        c.query_row("SELECT count(*) FROM account", [], |r| r.get(0))
            .unwrap()
    };
    let both = store
        .read_snapshot(|c| {
            let first = count(c);
            store.add_account("gmail", "owner@example.com")?;
            Ok((first, count(c)))
        })
        .unwrap();
    assert_eq!(both, (0, 0));
    assert_eq!(store.read(|c| Ok(count(c))).unwrap(), 1);
    let _ = std::fs::remove_dir_all(&dir);
}
