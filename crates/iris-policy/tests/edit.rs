//! Tests of the changes from the web client (spec 2 section 6.3): the engine
//! writes `policy.toml`, keeps the other text and comments, and makes the
//! new text active in one step.

use iris_policy::*;
use iris_store::Store;
use std::path::PathBuf;

struct Dir(PathBuf);
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn store(name: &str) -> (Dir, Store) {
    let dir = std::env::temp_dir().join(format!("iris-edit-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    (Dir(dir), store)
}

fn disk(store: &Store) -> String {
    std::fs::read_to_string(store.dir().join(FILE)).unwrap()
}

fn rule(id: u32) -> String {
    format!("[[rule]]\nid = {id}\nname = \"r{id}\"\neffect = \"hide\"\nwhen = {{ form = \"feed\" }}\nby = \"person\"\nadded = 2026-11-10\n")
}

/// The rules without their lines, so that two policies compare by content.
fn rules(p: &Policy) -> Vec<Rule> {
    p.rules
        .iter()
        .map(|r| Rule {
            line: 0,
            ..r.clone()
        })
        .collect()
}

/// A small deterministic random source, so that a failure repeats.
struct Rng(u64);
impl Rng {
    fn next(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
}

/// A valid policy text with comments and blank lines in random places.
/// Each comment names the rule that follows it, or says "all" when it is
/// separated from that rule by a blank line.
fn random_file(rng: &mut Rng, n: u32) -> String {
    let mut s = "# head\nversion = 0\nmode = \"apply\" # the mode\n".to_string();
    for id in 1..=n {
        if rng.next(2) == 0 {
            s += &format!("\n# all before {id}\n\n");
        }
        if rng.next(2) == 0 {
            s += "\n";
        }
        if rng.next(2) == 0 {
            s += &format!("# about {id}\n");
        }
        s += &rule(id).replace("name =", &format!("# inside {id}\nname ="));
    }
    if rng.next(2) == 0 {
        s += "\n# tail\n";
    }
    s
}

#[test]
fn the_default_text_is_the_policy_of_the_first_start() {
    assert_eq!(parse(DEFAULT_TEXT).unwrap(), Policy::default());
}

#[test]
fn a_removal_keeps_each_other_rule_and_each_comment_of_the_others() {
    // Invariant: a removal changes only the removed rule and the comments
    // directly above it. Each other rule and each other comment stays.
    let mut rng = Rng(0x9e3779b97f4a7c15);
    for case in 0..300 {
        let n = 1 + rng.next(5) as u32;
        let text = random_file(&mut rng, n);
        let before = parse(&text).unwrap();
        let id = 1 + rng.next(n as usize) as u32;
        let out = edit_text(&text, Change::Remove(id)).unwrap().unwrap();
        let after = parse(&out).unwrap_or_else(|e| panic!("case {case}: {e}\n{out}"));
        let mut want = rules(&before);
        want.retain(|r| r.id != id);
        assert_eq!(rules(&after), want, "case {case}\n{text}\n---\n{out}");
        assert_eq!(after.mode, before.mode);
        // A shared comment keeps the blank line that separates it.
        let lines: Vec<&str> = out.lines().collect();
        for (i, l) in lines.iter().enumerate() {
            if l.starts_with("# all before") {
                assert_eq!(
                    lines.get(i + 1),
                    Some(&""),
                    "case {case}\n{text}\n---\n{out}"
                );
            }
        }
        for line in text.lines().filter(|l| l.starts_with('#')) {
            let gone = *line == format!("# about {id}") || *line == format!("# inside {id}");
            assert_eq!(
                out.contains(line),
                !gone,
                "case {case}: {line}\n{text}\n---\n{out}"
            );
        }
    }
}

/// The same rules as an array of inline tables, which the parser accepts
/// too (issue 144), with a comment above some entries.
fn random_inline(rng: &mut Rng, n: u32) -> String {
    let mut s = "# head\nversion = 0\nmode = \"apply\"\nrule = [\n".to_string();
    for id in 1..=n {
        if rng.next(2) == 0 {
            s += &format!("  # all before {id}\n\n");
        }
        if rng.next(2) == 0 {
            s += &format!("  # about {id}\n");
        }
        s += &format!(
            "  {{ id = {id}, name = \"r{id}\", effect = \"hide\", when = {{ form = \"feed\" }}, by = \"person\", added = 2026-11-10 }},\n"
        );
    }
    if rng.next(2) == 0 {
        s += "  # footer\n";
    }
    s + "]\n# tail\n"
}

#[test]
fn a_removal_finds_a_rule_in_an_inline_array() {
    // Invariant: a removal works on each layout of the rules that the
    // parser accepts, and changes only the removed rule.
    let mut rng = Rng(0x2545f4914f6cdd1d);
    for case in 0..200 {
        let n = 1 + rng.next(5) as u32;
        let text = random_inline(&mut rng, n);
        let before = parse(&text).unwrap_or_else(|e| panic!("case {case}: {e}\n{text}"));
        let id = 1 + rng.next(n as usize) as u32;
        let out = edit_text(&text, Change::Remove(id))
            .unwrap()
            .unwrap_or_else(|| panic!("case {case}: rule {id} not found\n{text}"));
        let after = parse(&out).unwrap_or_else(|e| panic!("case {case}: {e}\n{out}"));
        let mut want = rules(&before);
        want.retain(|r| r.id != id);
        assert_eq!(rules(&after), want, "case {case}\n{text}\n---\n{out}");
        for line in text.lines().filter(|l| l.trim_start().starts_with('#')) {
            let gone = line.trim() == format!("# about {id}");
            assert_eq!(out.contains(line), !gone, "case {case}: {line}\n---\n{out}");
        }
        assert_eq!(edit_text(&text, Change::Remove(n + 1)), Ok(None));
    }
}

#[test]
fn a_grant_adds_a_rule_to_an_inline_array() {
    let (_dir, s) = store("inline-add");
    let text = random_inline(&mut Rng(3), 2);
    std::fs::write(s.dir().join(FILE), &text).unwrap();
    let FileState::Changed(l) = file_state(&s).unwrap() else {
        panic!("the file is a change")
    };
    let Confirm::Done { version, .. } = confirm(&s, &l.sha256, 1).unwrap() else {
        panic!("confirm")
    };
    let got = change(
        &s,
        Some(version),
        Change::Grant {
            job: "j-4".into(),
            verbs: vec![Verb::Archive],
        },
        2,
    )
    .unwrap();
    let Edited::Done { policy, .. } = got else {
        panic!("grant: {got:?}")
    };
    let out = disk(&s);
    assert_eq!(parse(&out).unwrap(), policy, "{out}");
    assert_eq!(policy.rules.len(), 3, "{out}");
    assert_eq!(policy.rules[2].job.as_deref(), Some("j-4"));
    assert!(
        out.contains("# You gave this grant inside job j-4"),
        "{out}"
    );
    assert!(out.ends_with("]\n# tail\n"), "{out}");
}

#[test]
fn a_removal_keeps_the_blank_line_after_a_shared_comment() {
    let text = format!("# shared\n\n# about 1\n{}{}", rule(1), rule(2));
    let out = edit_text(&text, Change::Remove(1)).unwrap().unwrap();
    assert_eq!(out, format!("# shared\n\n{}", rule(2)));
    let text = format!("{}\n# shared\n\n# about 2\n{}", rule(1), rule(2));
    let out = edit_text(&text, Change::Remove(2)).unwrap().unwrap();
    assert_eq!(out, format!("{}\n# shared\n\n", rule(1)));
}

#[test]
fn a_mode_change_keeps_each_comment_and_each_rule() {
    let mut rng = Rng(7);
    for _ in 0..50 {
        let n = rng.next(4) as u32;
        let text = random_file(&mut rng, n);
        let out = edit_text(&text, Change::Mode(Mode::Observe))
            .unwrap()
            .unwrap();
        assert_eq!(out, text.replace("mode = \"apply\"", "mode = \"observe\""));
        assert_eq!(parse(&out).unwrap().mode, Mode::Observe);
    }
}

#[test]
fn a_removal_of_an_unknown_id_changes_nothing() {
    assert_eq!(edit_text(&rule(1), Change::Remove(2)), Ok(None));
    assert_eq!(edit_text(DEFAULT_TEXT, Change::Remove(1)), Ok(None));
}

#[test]
fn a_change_at_the_first_start_writes_the_file_and_makes_it_active() {
    let (_d, s) = store("first");
    let got = change(&s, None, Change::Mode(Mode::Apply), 10).unwrap();
    let Edited::Done { version, policy } = got else {
        panic!("{got:?}")
    };
    assert_eq!((version, policy.mode), (1, Mode::Apply));
    assert_eq!(disk(&s), DEFAULT_TEXT.replace("\"observe\"", "\"apply\""));
    assert_eq!(file_state(&s).unwrap(), FileState::Same);
    let a = s.read(active).unwrap();
    assert_eq!((a.version, a.policy.mode), (Some(1), Mode::Apply));
}

#[test]
fn a_removed_rule_leaves_the_file_and_its_id_is_never_used_again() {
    let (_d, s) = store("remove");
    let text = format!("version = 0\nmode = \"apply\"\n{}{}", rule(1), rule(2));
    std::fs::write(s.dir().join(FILE), &text).unwrap();
    assert!(matches!(
        confirm(&s, &sha256_hex(&text), 1).unwrap(),
        Confirm::Done { version: 1, .. }
    ));

    let got = change(&s, Some(1), Change::Remove(1), 2).unwrap();
    let Edited::Done { version: 2, policy } = got else {
        panic!("{got:?}")
    };
    assert_eq!(policy.rules.iter().map(|r| r.id).collect::<Vec<_>>(), [2]);
    assert_eq!(file_state(&s).unwrap(), FileState::Same);

    // A file that brings the ID back cannot be confirmed.
    let back = format!("{}{}", disk(&s), rule(1));
    std::fs::write(s.dir().join(FILE), &back).unwrap();
    assert!(matches!(file_state(&s).unwrap(), FileState::Invalid(_)));
}

fn body(name: &str, effect: Effect, verbs: &[Verb], when: When) -> RuleBody {
    RuleBody {
        name: name.into(),
        effect,
        verbs: verbs.to_vec(),
        when,
    }
}

fn from(sender: &str) -> When {
    When {
        sender: Some(sender.into()),
        ..When::default()
    }
}

fn seen(s: &Store) -> Option<i64> {
    state(s).unwrap().0.version
}

fn done(e: Edited) -> (i64, Vec<Rule>) {
    match e {
        Edited::Done { version, policy } => (version, rules(&policy)),
        e => panic!("not done: {e:?}"),
    }
}

/// `docs/specs/2026-12-27-write-a-rule-in-the-page.md`, sections 2, 3 and 5.
#[test]
fn a_person_adds_and_edits_a_rule() {
    let (_d, s) = store("write");
    let day = 1_764_000_000;
    let add = |b: &RuleBody, v| change(&s, v, Change::Add(b.clone()), day).unwrap();
    let edit = |id, b: &RuleBody, v| change(&s, v, Change::Edit(id, b.clone()), day * 2).unwrap();
    let hide = body("Hide Acme", Effect::Hide, &[], from("@acme.example"));
    let (version, all) = done(add(&hide, None));
    let first = all[0].clone();
    assert_eq!((first.id, first.by, &first.job), (1, By::Person, &None));
    assert_eq!(first.added, propose::date(day));
    // The same rule again, also with another name, is refused with its ID.
    let mut away = hide.clone();
    away.name = "Acme away".into();
    assert_eq!(add(&away, Some(version)), Edited::Same(1));
    assert_eq!(add(&away, None), Edited::Stale);

    // The person writes a comment, then edits the rule in the page.
    let text = disk(&s).replace("effect = ", "# mine\neffect = ");
    std::fs::write(s.dir().join(FILE), &text).unwrap();
    assert_eq!(edit(1, &away, Some(version)), Edited::FileChanged);
    confirm(&s, &sha256_hex(&text), 1).unwrap();
    let (version, all) = done(edit(1, &away, seen(&s)));
    assert_eq!(all[0].name, "Acme away");
    assert_eq!(all[0].added, first.added);
    assert_eq!(disk(&s), text.replace("Hide Acme", "Acme away"));
    // An edit with no difference writes nothing.
    assert_eq!(done(edit(1, &away, Some(version))).0, version);
    assert_eq!(seen(&s), Some(version));
    assert_eq!(edit(7, &away, Some(version)), Edited::NoRule);

    // An edit cannot make a second rule that does the same.
    let deny = body("Keep it", Effect::Deny, &[Verb::Trash], from("a@b.example"));
    let (version, _) = done(add(&deny, Some(version)));
    assert_eq!(edit(2, &hide, Some(version)), Edited::Same(1));
}

/// A rule of a suggestion belongs to the person after a change of what it
/// does, and not after a new name. A rule of a job keeps its job.
#[test]
fn an_edit_keeps_the_id_the_date_and_the_job() {
    let (_d, s) = store("keep");
    let suggested = rule(3).replace("\"person\"", "\"proposal\"");
    let text = format!("version = 1\nmode = \"apply\"\n{suggested}")
        + "[[rule]]\nid = 5\nname = \"g\"\neffect = \"allow\"\nverbs = [\"read\", \"archive\"]\n"
        + "when = { author = \"agent\" }\nby = \"person\"\nadded = 2026-11-10\njob = \"j-4\"\n";
    std::fs::write(s.dir().join(FILE), &text).unwrap();
    confirm(&s, &sha256_hex(&text), 1).unwrap();
    let edit = |id, b| change(&s, seen(&s), Change::Edit(id, b), 9).unwrap();
    let feed = When {
        form: Some(Form::Feed),
        ..When::default()
    };
    let (_, all) = done(edit(3, body("news", Effect::Hide, &[], feed.clone())));
    assert_eq!((all[0].by, all[0].id), (By::Proposal, 3));
    let (_, all) = done(edit(3, body("news", Effect::Bundle, &[], feed.clone())));
    assert_eq!((all[0].by, all[0].id), (By::Person, 3));
    assert_eq!(all[0].added, "2026-11-10");

    let agent = When {
        author: Some(Author::Agent),
        ..When::default()
    };
    // The order of the verbs does not count, and a new one goes to the end.
    let verbs = [Verb::Archive, Verb::Unread, Verb::Read];
    let (_, all) = done(edit(5, body("g", Effect::Allow, &verbs, agent.clone())));
    assert_eq!(all[1].job.as_deref(), Some("j-4"));
    assert_eq!(all[1].verbs, [Verb::Read, Verb::Archive, Verb::Unread]);
    let before = disk(&s);
    let refused = edit(5, body("g", Effect::Hide, &[], feed));
    assert!(matches!(&refused, Edited::Refused(why) if why.contains("job")));
    // No edit lets a job write a draft to somebody outside its conversation.
    let drafts = [Verb::Archive, Verb::Draft];
    let any = When {
        older_than_days: Some(1),
        ..When::default()
    };
    for (verbs, when) in [
        (&drafts[..], &agent),
        (&drafts[1..], &agent),
        (&drafts[1..], &any),
    ] {
        let refused = edit(5, body("g", Effect::Allow, verbs, when.clone()));
        assert!(matches!(&refused, Edited::Refused(why) if why.contains("conversation")));
    }
    assert_eq!(disk(&s), before);
    // The person can write that by hand. The file of an older Iris stays valid.
    let by_hand = text.replace("[\"read\", \"archive\"]", "[\"draft\"]");
    assert_eq!(parse(&by_hand).unwrap().rules[1].verbs, [Verb::Draft]);
    // The permission of the page of the job, and a rule that forbids, are fine.
    let thread = When {
        recipients: Some(Recipients::Thread),
        ..agent.clone()
    };
    done(edit(5, body("g", Effect::Allow, &[Verb::Draft], thread)));
    done(edit(5, body("g", Effect::Deny, &drafts, agent)));
}

/// A file can have the same rule two times. A new name for one of them is no
/// new twin. An edit that makes a twin is refused.
#[test]
fn an_edit_makes_no_twin_and_a_twin_of_the_file_can_get_a_name() {
    let (_d, s) = store("twins");
    let other = rule(3).replace("form = \"feed\"", "form = \"record\"");
    assert_ne!(other, rule(3));
    let text = format!(
        "version = 1\nmode = \"apply\"\n{}{}{other}",
        rule(1),
        rule(2)
    );
    std::fs::write(s.dir().join(FILE), &text).unwrap();
    confirm(&s, &sha256_hex(&text), 1).unwrap();
    let old = s.read(active).unwrap().policy.rules;
    assert!(old[0].does_the_same(&old[1]));
    let edit = |id, name: &str, of: &Rule| {
        let b = body(name, of.effect, &of.verbs, of.when.clone());
        change(&s, seen(&s), Change::Edit(id, b), 9).unwrap()
    };
    let (_, all) = done(edit(2, "A new name", &old[1]));
    assert_eq!(all[1].name, "A new name");
    assert_eq!(edit(3, "x", &old[0]), Edited::Same(1));
}

/// The limits of the file hold for a rule of the page.
#[test]
fn an_add_over_the_limit_of_the_file_writes_nothing() {
    let (_d, s) = store("limit");
    let mut text = "version = 1\nmode = \"apply\"\n".to_string();
    for id in 1..=1000 {
        text += &rule(id).replace("feed\"", &format!("feed\", older_than_days = {id}"));
    }
    std::fs::write(s.dir().join(FILE), &text).unwrap();
    confirm(&s, &sha256_hex(&text), 1).unwrap();
    let was = seen(&s);
    let b = body("one more", Effect::Hide, &[], from("@acme.example"));
    let Edited::Invalid(e) = change(&s, was, Change::Add(b), 9).unwrap() else {
        panic!("1,001 rules")
    };
    assert!(e.message.contains("1000 rules"), "{e}");
    assert_eq!((disk(&s), seen(&s)), (text, was));
}

#[test]
fn a_change_needs_the_active_version_that_the_person_saw() {
    let (_d, s) = store("stale");
    assert!(matches!(
        change(&s, None, Change::Mode(Mode::Apply), 1).unwrap(),
        Edited::Done { .. }
    ));
    // The person saw the policy of the first start, and version 1 is active now.
    assert_eq!(
        change(&s, None, Change::Mode(Mode::Observe), 2).unwrap(),
        Edited::Stale
    );
    assert_eq!(
        change(&s, Some(1), Change::Remove(9), 2).unwrap(),
        Edited::NoRule
    );
    assert_eq!(s.read(active).unwrap().version, Some(1));
}

#[test]
fn a_change_waits_while_the_file_is_not_the_active_policy() {
    // Spec 2 section 6.3: the person first confirms or discards the file.
    let (_d, s) = store("waits");
    let path = s.dir().join(FILE);
    for text in [
        format!("version = 0\nmode = \"apply\"\n{}", rule(1)),
        "mode = ".to_string(),
    ] {
        std::fs::write(&path, &text).unwrap();
        assert_eq!(
            change(&s, None, Change::Mode(Mode::Apply), 1).unwrap(),
            Edited::FileChanged
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        assert_eq!(s.read(active).unwrap().version, None);
    }
}

#[test]
fn a_change_after_a_confirmation_needs_the_file() {
    // A missing file after a confirmation is not the active policy either.
    let (_d, s) = store("gone");
    let text = format!("version = 0\nmode = \"apply\"\n{}", rule(1));
    std::fs::write(s.dir().join(FILE), &text).unwrap();
    assert!(matches!(
        confirm(&s, &sha256_hex(&text), 1).unwrap(),
        Confirm::Done { .. }
    ));
    std::fs::remove_file(s.dir().join(FILE)).unwrap();
    assert_eq!(
        change(&s, Some(1), Change::Remove(1), 2).unwrap(),
        Edited::FileChanged
    );
    assert!(!s.dir().join(FILE).exists());
    assert_eq!(s.read(active).unwrap().version, Some(1));
}

fn saved(d: Discarded) -> String {
    match d {
        Discarded::Done { saved: Some(p) } => std::fs::read_to_string(p).unwrap(),
        other => panic!("{other:?}"),
    }
}

/// Discard the file that is there now.
fn discard_now(s: &Store) -> Discarded {
    discard(s, &file_mark(s.dir()).unwrap()).unwrap()
}

#[test]
fn a_discard_drops_only_the_file_that_the_person_saw() {
    let (_d, s) = store("discard-seen");
    let path = s.dir().join(FILE);
    let text = format!("version = 0\nmode = \"apply\"\n{}", rule(2));
    std::fs::write(&path, &text).unwrap();
    confirm(&s, &sha256_hex(&text), 1).unwrap();
    // No file, a valid one, one with an error, one that is not text, and two
    // of the largest size that differ only at the end.
    let large = [&vec![b'#'; MAX_BYTES - 1][..], b"a"].concat();
    let other = [&large[..MAX_BYTES - 1], b"b"].concat();
    let files: [Option<&[u8]>; 6] = [
        None,
        Some(b"version = 0\nmode = \"observe\"\n"),
        Some(b"mode = "),
        Some(b"\xff\xfe"),
        Some(&large),
        Some(&other),
    ];
    let put = |f: Option<&[u8]>| {
        let _ = std::fs::remove_file(&path);
        if let Some(b) = f {
            std::fs::write(&path, b).unwrap();
        }
        file_mark(s.dir()).unwrap()
    };
    for (i, seen) in files.iter().enumerate() {
        for (j, now) in files.iter().enumerate() {
            let seen = put(*seen);
            put(*now);
            let done = discard(&s, &seen).unwrap();
            if i == j {
                assert!(matches!(done, Discarded::Done { .. }), "{i}: {done:?}");
                assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
            } else {
                assert_eq!(done, Discarded::FileChanged, "{i} {j}");
                assert_eq!(std::fs::read(&path).ok().as_deref(), *now);
            }
        }
    }
    // Another window put the active file back, or took the first file away.
    let seen = put(Some(b"mode = "));
    put(Some(text.as_bytes()));
    assert_eq!(discard(&s, &seen).unwrap(), Discarded::FileChanged);
    assert_eq!(discard_now(&s), Discarded::Nothing);
    let (_e, first) = store("discard-first");
    assert_eq!(discard(&first, &seen).unwrap(), Discarded::FileChanged);
    assert_eq!(discard(&first, "missing").unwrap(), Discarded::Nothing);
    // Nobody can name a file that is too large, or one that Iris cannot
    // read. So it stays. The size here is 1 TB with no content, so a read of
    // all of it does not end in time.
    put(None);
    let huge = std::fs::File::create(&path).unwrap();
    huge.set_len(1 << 40).unwrap();
    assert_eq!(file_mark(s.dir()), None);
    assert_eq!(discard(&s, "missing").unwrap(), Discarded::FileChanged);
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    assert_eq!(file_mark(s.dir()), None);
    for seen in ["missing", "", &sha256_hex(&text)] {
        assert_eq!(discard(&s, seen).unwrap(), Discarded::FileChanged);
    }
    assert!(path.is_dir());
}

#[test]
fn a_discard_keeps_a_copy_and_writes_the_active_text() {
    let (_d, s) = store("discard");
    let path = s.dir().join(FILE);
    // Nothing to discard at the first start with no file.
    assert_eq!(discard_now(&s), Discarded::Nothing);
    assert!(!path.exists());

    // A file at the first start: the discard leaves no file, and keeps a copy.
    let edit = format!("version = 0\nmode = \"apply\"\n{}", rule(1));
    std::fs::write(&path, &edit).unwrap();
    assert_eq!(saved(discard_now(&s)), edit);
    assert_eq!(file_state(&s).unwrap(), FileState::Missing);
    assert_eq!(s.read(active).unwrap().version, None);

    // A file that is not valid, after a confirmation: the discard writes the active text.
    let text = format!("version = 0\nmode = \"apply\"\n{}", rule(2));
    std::fs::write(&path, &text).unwrap();
    assert!(matches!(
        confirm(&s, &sha256_hex(&text), 1).unwrap(),
        Confirm::Done { .. }
    ));
    for bad in ["mode = ", "version = 0\nmode = \"observe\"\n"] {
        std::fs::write(&path, bad).unwrap();
        assert_eq!(saved(discard_now(&s)), bad);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        assert_eq!(file_state(&s).unwrap(), FileState::Same);
    }
    assert_eq!(discard_now(&s), Discarded::Nothing);

    // A missing file comes back.
    std::fs::remove_file(&path).unwrap();
    assert_eq!(discard_now(&s), Discarded::Done { saved: None });
    assert_eq!(file_state(&s).unwrap(), FileState::Same);
}

/// Issue #141: a policy writer renames the old file aside, then links the
/// new one in place, with the backup lock. A read in that gap sees no file.
/// `file_state` must not report `Missing` while a writer holds the lock,
/// for any length of the gap; with no writer, a missing file is `Missing`
/// at once.
#[test]
fn a_read_during_a_policy_write_does_not_see_a_missing_file() {
    let (_d, s) = store("gap");
    let path = s.dir().join(FILE);
    let text = format!("version = 0\nmode = \"apply\"\n{}", rule(1));
    std::fs::write(&path, &text).unwrap();
    assert!(matches!(file_state(&s).unwrap(), FileState::Changed(_)));
    // The gap of a write: the lock is held and the file is away.
    let lock = s.backup_lock().unwrap();
    std::fs::rename(&path, s.dir().join("policy.toml.aside")).unwrap();
    let writer = {
        let path = path.clone();
        std::thread::spawn(move || {
            // Longer than any short retry: the read must wait for the writer.
            std::thread::sleep(std::time::Duration::from_millis(300));
            std::fs::write(&path, text).unwrap();
            drop(lock);
        })
    };
    assert!(matches!(file_state(&s).unwrap(), FileState::Changed(_)));
    writer.join().unwrap();
    // No writer: a missing file is missing, with no wait.
    std::fs::remove_file(&path).unwrap();
    let start = std::time::Instant::now();
    assert_eq!(file_state(&s).unwrap(), FileState::Missing);
    assert!(start.elapsed() < std::time::Duration::from_millis(10));
}

/// Only what a rule does counts, not how the file writes it.
#[test]
fn a_rule_does_the_same_in_each_order_of_its_verbs() {
    let rule = |effect: &str, verbs: &str| {
        let text = format!(
            "version = 0\nmode = \"apply\"\n[[rule]]\nid = 1\nname = \"Tidy\"\neffect = \"{effect}\"\nverbs = [{verbs}]\nwhen = {{ form = \"feed\" }}\nby = \"person\"\nadded = 2026-11-10\n"
        );
        parse(&text).unwrap().rules.remove(0)
    };
    let both = rule("allow", r#""archive", "read""#);
    assert!(both.does_the_same(&rule("allow", r#""read", "archive""#)));
    for other in [
        rule("allow", r#""read""#),
        rule("allow", r#""read", "archive", "trash""#),
        rule("deny", r#""read", "archive""#),
    ] {
        assert!(!both.does_the_same(&other) && !other.does_the_same(&both));
    }
}
