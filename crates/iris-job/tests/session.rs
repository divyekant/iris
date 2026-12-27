//! The sessions of a job (migration 21, docs/specs/2026-11-17-session-launcher.md).

use std::fs;
use std::path::PathBuf;

use iris_job::{
    add_scope, create, end, finish, format_session_id, get, live_sessions, open_session,
    parse_session_id, reap, register, revoke_scope, session, session_ask, session_done, set_agent,
    set_helper, start, wait, By, End, EndReason, Error, Ref, State, Wait,
};
use iris_store::Store;

struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> TempDir {
        let dir = std::env::temp_dir().join(format!("iris-session-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        TempDir(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const NOW: i64 = 1_763_283_422_000;

fn refused<T: std::fmt::Debug>(r: Result<T, Error>) {
    assert!(matches!(r, Err(Error::Refused(_))), "{r:?}");
}

fn sql(store: &Store, text: &str) -> bool {
    store.write(|tx| Ok(tx.execute_batch(text)?)).is_ok()
}

fn setup(name: &str) -> (TempDir, Store, i64) {
    let dir = TempDir::new(name);
    let store = Store::open(&dir.0).unwrap();
    let job = create(&store, "Get the contract.", None, NOW).unwrap();
    (dir, store, job)
}

#[test]
fn a_session_id_is_se_and_the_row() {
    assert_eq!(format_session_id(7), "se-7");
    assert_eq!(parse_session_id("se-7"), Some(7));
    for bad in [
        "se-",
        "se-0",
        "se-07",
        "se--1",
        "j-7",
        "se-7x",
        "se-99999999999999999999",
    ] {
        assert_eq!(parse_session_id(bad), None, "{bad}");
    }
}

/// For each string, the parse gives `n` only if the format of `n` gives the
/// same string: no other form of an ID parses. Random strings over the
/// characters of an ID, and random valid IDs.
#[test]
fn only_the_canonical_session_id_parses() {
    let chars: Vec<char> = "se-0123456789j+ x\u{0}é".chars().collect();
    let mut seed: u64 = 0x1d;
    let mut next = |n: u64| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) % n
    };
    for _ in 0..20_000 {
        let len = next(24) as usize;
        let mut text: String = (0..len)
            .map(|_| chars[next(chars.len() as u64) as usize])
            .collect();
        if next(2) == 0 {
            text = format!("se-{text}");
        }
        if let Some(n) = parse_session_id(&text) {
            assert!(n > 0, "{text:?}");
            assert_eq!(format_session_id(n), text);
        }
    }
    for _ in 0..20_000 {
        let n = 1 + next(i64::MAX as u64) as i64;
        assert_eq!(parse_session_id(&format_session_id(n)), Some(n));
    }
    assert_eq!(
        parse_session_id(&format!("se-{}", i64::MAX)),
        Some(i64::MAX)
    );
    assert_eq!(parse_session_id("se-9223372036854775808"), None);
}

#[test]
fn one_live_session_for_each_job() {
    let (_d, store, job) = setup("live");
    let s = register(&store, job, "claude-code", NOW).unwrap();
    // A second register fails while the first session is live: open, then
    // ended but not reaped.
    refused(register(&store, job, "codex", NOW));
    set_helper(&store, s, 4242).unwrap();
    set_agent(&store, s, 4243).unwrap();
    assert!(start(&store, s, NOW + 1).unwrap());
    refused(register(&store, job, "codex", NOW));
    assert!(end(&store, s, EndReason::Exit, Some(0), NOW + 2).unwrap());
    refused(register(&store, job, "codex", NOW));
    assert_eq!(live_sessions(&store).unwrap().len(), 1);
    reap(&store, s, NOW + 3).unwrap();
    assert!(live_sessions(&store).unwrap().is_empty());
    let got = session(&store, s).unwrap();
    assert_eq!(got.job_id, job);
    assert_eq!(got.agent, "claude-code");
    assert_eq!(got.started_ms, Some(NOW + 1));
    assert_eq!(got.ended_ms, Some(NOW + 2));
    assert_eq!(got.end, Some(EndReason::Exit));
    assert_eq!(got.exit_code, Some(0));
    assert_eq!(got.helper_pid, Some(4242));
    assert_eq!(got.agent_pgid, Some(4243));
    assert_eq!(got.reaped_ms, Some(NOW + 3));
    // After the reap, a new session can start.
    let s2 = register(&store, job, "codex", NOW + 4).unwrap();
    assert!(s2 > s);
    assert_eq!(open_session(&store, job).unwrap().map(|x| x.id), Some(s2));
}

#[test]
fn a_session_starts_only_for_a_working_job_and_a_good_agent_name() {
    let (_d, store, job) = setup("register");
    for bad in [
        "",
        "Claude",
        "a b",
        "a_b",
        "é",
        "codex\u{0}x",
        "codex\u{0}",
        &"a".repeat(65),
    ] {
        refused(register(&store, job, bad, NOW));
    }
    register(&store, job, &"a".repeat(64), NOW)
        .map(|_| ())
        .unwrap();
    let (_d2, store2, job2) = setup("register-wait");
    wait(
        &store2,
        job2,
        Wait {
            thread: None,
            until_ms: NOW + 10,
        },
        None,
        NOW,
    )
    .unwrap();
    refused(register(&store2, job2, "codex", NOW));
    assert!(matches!(
        register(&store2, 99, "codex", NOW),
        Err(Error::NotFound)
    ));
}

#[test]
fn a_revoke_ends_the_open_session_of_its_job() {
    let (_d, store, job) = setup("revoke");
    assert!(sql(
        &store,
        r#"INSERT INTO account (id, provider, address) VALUES (1, 'gmail', 'me@example.com');
           INSERT INTO thread (id, account_id, provider_id) VALUES (5, 1, 'a');"#
    ));
    add_scope(&store, job, Ref::Thread(5), By::Person, NOW).unwrap();
    let s = register(&store, job, "codex", NOW).unwrap();
    revoke_scope(&store, job, Ref::Thread(5), By::Person, NOW + 5).unwrap();
    let got = session(&store, s).unwrap();
    assert_eq!(got.end, Some(EndReason::Revoke));
    assert_eq!(got.ended_ms, Some(NOW + 5));
    // An ended session does not start, and does not end again.
    set_helper(&store, s, 100).unwrap();
    assert!(!start(&store, s, NOW + 6).unwrap());
    assert!(!end(&store, s, EndReason::Stop, None, NOW + 7).unwrap());
    assert_eq!(session(&store, s).unwrap().end, Some(EndReason::Revoke));
    assert_eq!(session(&store, s).unwrap().started_ms, None);
}

#[test]
fn a_job_move_ends_the_open_session_with_job_state() {
    let (_d, store, job) = setup("move");
    let s = register(&store, job, "codex", NOW).unwrap();
    finish(&store, job, By::Person, End::Cancel, None, NOW + 9).unwrap();
    let got = session(&store, s).unwrap();
    assert_eq!(got.end, Some(EndReason::JobState));
    assert_eq!(got.ended_ms, Some(NOW + 9));
    // A reaped session of another job stays as it was.
    let other = create(&store, "Pay the bill.", None, NOW).unwrap();
    let t = register(&store, other, "codex", NOW).unwrap();
    end(&store, t, EndReason::Stop, None, NOW + 1).unwrap();
    reap(&store, t, NOW + 2).unwrap();
    wait(
        &store,
        other,
        Wait {
            thread: None,
            until_ms: NOW + 99,
        },
        None,
        NOW + 3,
    )
    .unwrap();
    assert_eq!(session(&store, t).unwrap().end, Some(EndReason::Stop));
}

#[test]
fn done_of_a_session_completes_the_job_only_while_the_session_is_open() {
    let (_d, store, job) = setup("done");
    let s = register(&store, job, "codex", NOW).unwrap();
    // A session of another job cannot end this job.
    let other = create(&store, "Pay the bill.", None, NOW).unwrap();
    let t = register(&store, other, "codex", NOW).unwrap();
    refused(session_done(&store, t, job, None, NOW + 1));
    assert_eq!(get(&store, job).unwrap().state, State::Working);
    session_done(&store, s, job, Some("sent the contract"), NOW + 2).unwrap();
    let j = get(&store, job).unwrap();
    assert_eq!(j.state, State::Done);
    assert_eq!(j.end, Some(End::Complete));
    assert_eq!(session(&store, s).unwrap().end, Some(EndReason::JobState));
    // The session ended: a second done is refused.
    refused(session_done(&store, s, job, None, NOW + 3));
    // A session that a stop ended cannot end its job.
    end(&store, t, EndReason::Stop, None, NOW + 4).unwrap();
    refused(session_done(&store, t, other, None, NOW + 5));
    assert_eq!(get(&store, other).unwrap().state, State::Working);
}

#[test]
fn a_finish_after_an_answer_ahead_of_the_clock_ends_the_job() {
    // The question is 1 ms after the clock, and the answer keeps that time.
    for (end, by) in [(End::Complete, By::Person), (End::Cancel, By::Person)] {
        let (_d, store, job) = setup(if end == End::Cancel {
            "fin-cancel"
        } else {
            "fin-complete"
        });
        iris_job::ask(&store, job, "Which?", None, NOW).unwrap();
        iris_job::answer(&store, job, "Blue.", None, NOW).unwrap();
        finish(&store, job, by, end, None, NOW).unwrap();
        let j = get(&store, job).unwrap();
        assert_eq!((j.state, j.end), (State::Done, Some(end)));
        assert_eq!(j.updated_ms, NOW + 2);
    }
    // A clock that went back 5 s: the agent still ends its job.
    let (_d, store, job) = setup("fin-agent");
    let s = register(&store, job, "codex", NOW).unwrap();
    session_done(&store, s, job, None, NOW - 5000).unwrap();
    assert_eq!(get(&store, job).unwrap().state, State::Done);
}

#[test]
fn the_process_ids_are_set_once_and_never_zero_or_one() {
    let (_d, store, job) = setup("pids");
    let s = register(&store, job, "codex", NOW).unwrap();
    // The group of the agent needs the helper first.
    refused(set_agent(&store, s, 500));
    for bad in [i64::MIN, -1, 0, 1, 1 << 31] {
        refused(set_helper(&store, s, bad));
    }
    set_helper(&store, s, 400).unwrap();
    refused(set_helper(&store, s, 401));
    for bad in [-1, 0, 1] {
        refused(set_agent(&store, s, bad));
    }
    set_agent(&store, s, 500).unwrap();
    refused(set_agent(&store, s, 501));
    // An exit code only for `exit`, from 0 to 255.
    refused(end(&store, s, EndReason::Stop, Some(1), NOW));
    refused(end(&store, s, EndReason::Exit, Some(256), NOW));
    refused(end(&store, s, EndReason::Exit, Some(-1), NOW));
    // A reap needs the end.
    refused(reap(&store, s, NOW));
    end(&store, s, EndReason::HelperFailed, None, NOW).unwrap();
    reap(&store, s, NOW + 1).unwrap();
    refused(reap(&store, s, NOW + 2));
    // After the reap no process ID changes.
    let (_d2, store2, job2) = setup("pids-reaped");
    let t = register(&store2, job2, "codex", NOW).unwrap();
    end(&store2, t, EndReason::LaunchFailed, None, NOW).unwrap();
    reap(&store2, t, NOW).unwrap();
    refused(set_helper(&store2, t, 400));
}

#[test]
fn no_insert_replaces_or_skips_a_move_and_no_row_is_deleted() {
    let (_d, store, job) = setup("insert");
    let s = register(&store, job, "codex", NOW).unwrap();
    let ins = |cols: &str, vals: &str| {
        format!("INSERT INTO job_session (job_id, agent, registered_at{cols}) VALUES ({job}, 'x', 1{vals})")
    };
    // Each value that a move sets is NULL at the insert. The first session
    // is reaped, so only the column under test can refuse the insert.
    end(&store, s, EndReason::Stop, None, NOW).unwrap();
    reap(&store, s, NOW).unwrap();
    for col in [
        "helper_pid",
        "agent_pgid",
        "started_at",
        "ended_at",
        "exit_code",
        "reaped_at",
    ] {
        assert!(!sql(&store, &ins(&format!(", {col}"), ", 5")), "{col}");
    }
    assert!(!sql(&store, &ins(", end_reason", ", 'stop'")));
    // No insert replaces a row.
    assert!(!sql(
        &store,
        &format!("INSERT OR REPLACE INTO job_session (id, job_id, agent, registered_at) VALUES ({s}, {job}, 'x', 1)")
    ));
    assert_eq!(session(&store, s).unwrap().reaped_ms, Some(NOW));
    assert!(!sql(
        &store,
        &format!("DELETE FROM job_session WHERE id = {s}")
    ));
    // A raw insert for a job with a live session fails too.
    assert!(sql(&store, &ins("", "")));
    assert!(!sql(&store, &ins("", "")));
}

/// The columns that a move can set, in the order of [`Row`].
const COLS: [&str; 7] = [
    "helper_pid",
    "agent_pgid",
    "started_at",
    "ended_at",
    "end_reason",
    "exit_code",
    "reaped_at",
];

/// A row as the SQL text of its seven columns.
type Row = [Option<&'static str>; 7];

/// The five moves of the spec. `true` if `old` to `new` is one of them.
fn allowed(old: &Row, new: &Row) -> bool {
    let changed: Vec<usize> = (0..7).filter(|&i| old[i] != new[i]).collect();
    let set = |i: usize| old[i].is_none() && new[i].is_some();
    match changed.as_slice() {
        [0] => set(0) && old[6].is_none(),
        [1] => set(1) && old[0].is_some() && old[6].is_none(),
        [2] => set(2) && old[3].is_none(),
        [3, 4] | [3, 4, 5] => set(3) && set(4) && (changed.len() == 2 || set(5)),
        [6] => set(6) && old[3].is_some(),
        _ => false,
    }
}

/// The CHECKs of the table, apart from the moves.
fn valid(r: &Row) -> bool {
    (r[3].is_none() == r[4].is_none())
        && (r[5].is_none() || r[4] == Some("'exit'"))
        && (r[6].is_none() || r[3].is_some())
        && (r[1].is_none() || r[0].is_some())
}

/// Each raw update of the move columns succeeds only for one of the five
/// moves. A random walk over the values of each column checks the trigger
/// against the model of the spec.
#[test]
fn a_raw_update_succeeds_only_for_one_of_the_five_moves() {
    let values: [&[Option<&str>]; 7] = [
        &[None, Some("40"), Some("41")],
        &[None, Some("50"), Some("51")],
        &[None, Some("7"), Some("8")],
        &[None, Some("9"), Some("10")],
        &[None, Some("'exit'"), Some("'stop'")],
        &[None, Some("0"), Some("3")],
        &[None, Some("11"), Some("12")],
    ];
    let (_d, store, _) = setup("model");
    let mut seed: u64 = 0x5eed;
    let mut next = |n: usize| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((seed >> 33) as usize) % n
    };
    let mut checked = 0;
    for _ in 0..60 {
        // A new job and session for each walk, from the insert state.
        let job = create(&store, "Walk.", None, NOW).unwrap();
        let s = register(&store, job, "codex", NOW).unwrap();
        let mut row: Row = [None; 7];
        for _ in 0..12 {
            let mut new = row;
            // Change one to three columns at once.
            for _ in 0..=next(3) {
                let c = next(7);
                new[c] = values[c][next(values[c].len())];
            }
            if new == row {
                continue;
            }
            let set: Vec<String> = (0..7)
                .map(|i| format!("{} = {}", COLS[i], new[i].unwrap_or("NULL")))
                .collect();
            let ok = sql(
                &store,
                &format!("UPDATE job_session SET {} WHERE id = {s}", set.join(", ")),
            );
            let want = allowed(&row, &new) && valid(&new);
            assert_eq!(ok, want, "{row:?} -> {new:?}");
            checked += 1;
            if ok {
                row = new;
            }
        }
    }
    assert!(checked > 300, "{checked}");
    // The fixed columns never change.
    let job = create(&store, "Fixed.", None, NOW).unwrap();
    let s = register(&store, job, "codex", NOW).unwrap();
    for set in [
        "job_id = 1",
        "agent = 'y'",
        "registered_at = 2",
        "id = 9999",
    ] {
        assert!(
            !sql(
                &store,
                &format!("UPDATE job_session SET {set} WHERE id = {s}")
            ),
            "{set}"
        );
    }
}

/// The person sees each character of a short answer: none has the Unicode
/// property for characters that nobody sees.
#[test]
fn a_short_answer_has_no_hidden_character() {
    let unseen =
        regex::Regex::new(r"^[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]$").unwrap();
    let mut count = 0;
    for c in '\0'..=char::MAX {
        if unseen.is_match(c.encode_utf8(&mut [0; 4])) {
            assert!(
                iris_job::check_options(&[format!("Pa{c}y")]).is_err(),
                "{c:?}"
            );
            count += 1;
        }
    }
    assert!(count > 4000, "{count}");
    for good in [
        "Zahlen f\u{fc}r M\u{fc}ller",
        "\u{306f}\u{3044}",
        "\u{646}\u{639}\u{645}",
        "\u{939}\u{93e}\u{901}",
        "\u{1f44d} Yes",
    ] {
        assert!(iris_job::check_options(&[good.into()]).is_ok(), "{good}");
    }
}

/// Card R6-27: the short answers of a question stay as the agent gave them,
/// only on the event of that question, and the document passes the schema.
/// Each other list is refused, and the session stays open for a new `ask`.
#[test]
fn a_question_keeps_its_short_answers() {
    let (_dir, store, job) = setup("options");
    let s = register(&store, job, "claude-code", NOW + 1).unwrap();
    start(&store, s, NOW + 2).unwrap();
    let texts = |o: &[&str]| o.iter().map(|t| t.to_string()).collect::<Vec<_>>();
    let long = "x".repeat(25);
    for bad in [
        vec![""],
        vec!["Pay", "  "],
        vec!["Pay", "Ask", "Wait"],
        vec![long.as_str()],
        vec!["Pay\nnow"],
        vec!["Pay\u{202e}"],
        vec!["Pay\u{200b}"],
        vec!["Pay", " Pay "],
        vec!["Pay now", "Pay \u{a0} now"],
        // One word in the two forms of Unicode (issue #1333).
        vec!["Caf\u{e9}", "Cafe\u{301}"],
        vec!["Pay", "Pa\u{34f}y"],
        vec!["\u{2800}"],
    ] {
        refused(session_ask(&store, s, job, "Pay?", &texts(&bad), NOW + 3));
        assert_eq!(get(&store, job).unwrap().state, State::Working, "{bad:?}");
    }
    assert_eq!(live_sessions(&store).unwrap().len(), 1);

    let good = texts(&["Pay 2,400 \u{20ac}", "Zahl \u{fc}ber \"PayPal\" f\u{fc}r"]);
    session_ask(&store, s, job, "Pay?", &good, NOW + 3).unwrap();
    iris_job::answer(&store, job, &good[0], None, NOW + 4).unwrap();
    iris_job::ask(&store, job, "And now?", None, NOW + 5).unwrap();
    let options: Vec<_> = iris_job::events(&store, job)
        .unwrap()
        .into_iter()
        .map(|e| e.options)
        .collect();
    assert_eq!(options, [vec![], good.clone(), vec![], vec![]]);

    let mut out = Vec::new();
    iris_job::write_document(&store, job, &mut out).unwrap();
    let doc: serde_json::Value = serde_json::from_slice(&out).unwrap();
    assert_eq!(doc["events"][1]["options"], serde_json::json!(good));
    assert!(doc["events"][3].get("options").is_none());
    let errors: Vec<String> = iris_spec::validator("job")
        .iter_errors(&doc)
        .map(|e| e.to_string())
        .collect();
    assert!(errors.is_empty(), "{errors:?}");

    // Raw SQL: no options without a question of an agent, and only a list of 1 or 2.
    let add = |state: &str, by: &str, rest: &str, options: &str| {
        sql(
            &store,
            &format!(
                "INSERT INTO job_event (job_id, at, state, by, {}, options)
                 VALUES ({job}, {}, '{state}', '{by}', {}, {options})",
                rest.split('=').next().unwrap(),
                NOW + 9,
                rest.split('=').nth(1).unwrap(),
            ),
        )
    };
    assert!(!add("working", "person", "answer='Yes'", "'[\"a\"]'"));
    assert!(add("working", "person", "answer='Yes'", "NULL"));
    for bad in [
        "'[]'",
        "'[1,2,3]'",
        "'{}'",
        "'x'",
        "x'5b2261225d'",
        "7",
        "'[1]'",
        "'[null]'",
        "'[\"a\",[]]'",
        "'[\"\"]'",
        "'[\"a\",\"\"]'",
        "'[\"abcdefghijklmnopqrstuvwxy\"]'",
        "'[\"a\",\"abcdefghijklmnopqrstuvwxy\"]'",
        "'[\"a\\u0000abcdefghijklmnopqrstuvwxy\"]'",
    ] {
        assert!(!add("needs_you", "agent", "question='Q?'", bad), "{bad}");
    }
    assert!(!add("needs_you", "engine", "question='Q?'", "'[\"a\"]'"));
    assert!(add("needs_you", "agent", "question='Q?'", "'[\"a\"]'"));
}
