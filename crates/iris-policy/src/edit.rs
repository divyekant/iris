//! Changes of the policy from the web client (spec 2, section 6.3): a change
//! of `mode`, a new rule, the edit or the removal of a rule, and the discard
//! of a file that the person did not confirm. The engine writes `policy.toml`
//! and keeps all other text and comments.

use crate::active::{active, check, record, Checked};
use crate::{
    line_of, parse, sha256_hex, Author, By, Effect, Error, Mode, Policy, Recipients, Rule,
    RuleBody, Verb, When,
};
use iris_store::{BackupLock, PolicyExpect, Result, Store};
use rusqlite::Connection;
use std::path::PathBuf;
use toml_edit::{Array, DocumentMut, Item, TableLike, Value};

/// The text of a new policy file: the policy of the first start.
pub const DEFAULT_TEXT: &str = "\
# The policy of Iris (spec 2, section 6). Iris keeps the comments in this file.
version = 1

# observe: Iris applies nothing. apply: rules decide, and the rest goes to review.
mode = \"observe\"
";

/// One change that the person makes in the web client.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Change {
    Mode(Mode),
    /// Add a rule at the end of the file, with `by = "person"` and the next
    /// rule ID (`docs/specs/2026-12-27-write-a-rule-in-the-page.md`).
    Add(RuleBody),
    /// Change the rule with this ID in its place. Its ID, date and job stay.
    Edit(u32, RuleBody),
    /// Remove the rule with this ID. Iris never uses the ID again.
    Remove(u32),
    /// Remove each rule with these IDs, in one policy version. The change
    /// does nothing if one ID names no rule.
    RemoveAll(Vec<u32>),
    /// Add the rule of the open proposal with this ID (spec 2, section 6.6),
    /// with `by = "proposal"` and the next rule ID.
    Accept(i64),
    /// Add a grant inside one job (`docs/specs/2026-11-17-start-job.md`):
    /// an `allow` rule for `verbs` with `when = { author = "agent" }` and
    /// `job`, with `by = "person"` and the next rule ID. The caller checks
    /// that the job is open.
    Grant {
        job: String,
        verbs: Vec<Verb>,
    },
}

/// The rule of a grant inside `job`, with the ID `id`, added on `added`.
///
/// A grant of `draft` allows only a reply to the addresses of its thread
/// (decision D3), so `verbs` with `draft` must be `[Verb::Draft]`: a rule
/// with `recipients` has only the verb `draft`.
pub fn grant_rule(id: u32, job: &str, verbs: &[Verb], added: &str) -> Rule {
    let names: Vec<&str> = verbs.iter().map(|v| v.name()).collect();
    let list = match names.split_last() {
        Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
        _ => names.join(""),
    };
    let draft = verbs.contains(&Verb::Draft);
    let name = if draft {
        format!("In job {job}, allow drafts to the people in the thread without review")
    } else {
        format!("In job {job}, allow {list} without review")
    };
    Rule {
        id,
        name,
        effect: Effect::Allow,
        verbs: verbs.to_vec(),
        when: When {
            author: Some(Author::Agent),
            recipients: draft.then_some(Recipients::Thread),
            ..When::default()
        },
        by: By::Person,
        added: added.to_string(),
        job: Some(job.to_string()),
        line: 0,
    }
}

/// The result of a change.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Edited {
    /// The file and the active policy have this version now.
    Done { version: i64, policy: Policy },
    /// The active policy is not the version that the person saw.
    Stale,
    /// The file on disk is not the active policy, or there is no file after
    /// a confirmation. The person first confirms or discards it.
    FileChanged,
    /// The active policy has no rule with this ID, or there is no open
    /// proposal with this ID.
    NoRule,
    /// The rule to edit was for one job, and the job ended.
    Ended,
    /// The active text is not valid any more, so it cannot be the start of
    /// a change. The person corrects the file and confirms it. Also: the new
    /// text would not be valid, or not be the policy of the change.
    Invalid(Error),
    /// The rule of the person is not valid.
    Refused(String),
    /// The active rule with this ID does the same already.
    Same(u32),
}

/// The result of a discard.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Discarded {
    /// The file on disk is the active policy, or there is no file and no
    /// active version.
    Nothing,
    /// `policy.toml` holds the active text now, or no file at the first
    /// start. `saved` is the copy of the discarded file.
    Done { saved: Option<PathBuf> },
    /// A new file came during the discard. The person looks at it.
    FileChanged,
}

/// Makes `change` to the active policy, if the active version is `seen`
/// (`None` for the policy of the first start). The engine starts from the
/// text of the active policy, writes the new text to `policy.toml` and makes
/// it the active policy in one transaction. The old file stays as a copy
/// (`policy.toml.saved-<seconds>`), because an editor can still save into it.
pub fn change(store: &Store, seen: Option<i64>, change: Change, now: i64) -> Result<Edited> {
    // The lock order of the store: the backup lock, then the write transaction.
    let lock = store.backup_lock()?;
    change_locked(store, &lock, seen, change, now)
}

/// Removes each rule of the active policy whose `job` names a job that
/// ended (issue #385): a grant inside a job matches nothing after the job
/// is done, and the move to done has more than one caller. Gives the count
/// of removed rules. Changes nothing while another holder has the backup
/// lock (a backup, or a policy writer), or while the file on disk is not
/// the active policy (the person has a change to confirm). The engine runs
/// it again later.
pub fn end_grants(store: &Store, now: i64) -> Result<usize> {
    let Some(lock) = store.try_backup_lock()? else {
        return Ok(0);
    };
    let (version, ended) = store.read(|c| {
        let active = active(c)?;
        let mut ended = Vec::new();
        for rule in &active.policy.rules {
            if job_ended(c, rule)? {
                ended.push(rule.id);
            }
        }
        Ok((active.version, ended))
    })?;
    if ended.is_empty() {
        return Ok(0);
    }
    // One change for all ended grants: one file write, one version and one
    // attention pass (#825).
    let n = ended.len();
    Ok(
        match change_locked(store, &lock, version, Change::RemoveAll(ended), now)? {
            Edited::Done { .. } => n,
            _ => 0,
        },
    )
}

/// The job of `rule` ended, so the rule matches nothing any more. Only the
/// form of a job ID ("j-12", not "j-012" or "j-+12") names a job: the
/// session matches the same text.
fn job_ended(c: &Connection, rule: &Rule) -> Result<bool> {
    let Some(id) = rule.job.as_deref().and_then(iris_job::parse_job_id) else {
        return Ok(false);
    };
    Ok(
        c.prepare_cached("SELECT 1 FROM job WHERE id = ?1 AND state = 'done'")?
            .exists([id])?,
    )
}

fn change_locked(
    store: &Store,
    lock: &BackupLock,
    seen: Option<i64>,
    change: Change,
    now: i64,
) -> Result<Edited> {
    store.write(|tx| {
        let active = active(tx)?;
        if active.version != seen {
            return Ok(Edited::Stale);
        }
        if let Some(e) = active.error {
            return Ok(Edited::Invalid(e));
        }
        let base = match active.version {
            Some(v) => crate::version_text(tx, v)?.unwrap_or_default(),
            None => DEFAULT_TEXT.to_string(),
        };
        // Spec 2 section 6.3: the file on disk must be the active policy.
        // At the first start there is no active text, so there is no file.
        let expect = match active.version {
            Some(_) => PolicyExpect::Text(base.as_bytes()),
            None => PolicyExpect::Missing,
        };
        match (check(tx, store.dir())?, expect) {
            (Checked::Missing, PolicyExpect::Missing) => {}
            (Checked::Ok(l), PolicyExpect::Text(_))
                if Some(&l.sha256) == active.sha256.as_ref() => {}
            _ => return Ok(Edited::FileChanged),
        }
        let today = crate::propose::date(now);
        let next = match &change {
            Change::Add(body) => {
                let id = crate::next_rule_id(tx)?;
                Some((None, body.clone().rule(id, By::Person, today.clone(), None, 0)))
            }
            Change::Edit(id, body) => {
                let Some(old) = active.policy.rules.iter().find(|r| r.id == *id) else {
                    return Ok(Edited::NoRule);
                };
                // The rule goes at the next pass of `end_grants`.
                if job_ended(tx, old)? {
                    return Ok(Edited::Ended);
                }
                Some((Some(old), edited_rule(old, body.clone())))
            }
            _ => None,
        };
        // The change of one rule: the old one (none for a new rule), the new
        // one, and the policy after the change.
        let next = match next {
            Some((_, Err(why))) => return Ok(Edited::Refused(why)),
            Some((old, Ok(new))) => {
                if let (Some(old), Some(version)) = (old, active.version) {
                    if *old == new {
                        return Ok(Edited::Done {
                            version,
                            policy: active.policy,
                        });
                    }
                }
                let twin = active
                    .policy
                    .rules
                    .iter()
                    .find(|r| r.id != new.id && r.does_the_same(&new));
                match twin {
                    // Two rules that did the same before the edit stay.
                    Some(r) if !old.is_some_and(|o| o.does_the_same(&new)) => {
                        return Ok(Edited::Same(r.id))
                    }
                    _ => {}
                }
                let mut policy = active.policy.clone();
                match policy.rules.iter_mut().find(|r| r.id == new.id) {
                    Some(r) => *r = new.clone(),
                    None => policy.rules.push(new.clone()),
                }
                Some((old, new, policy))
            }
            None => None,
        };
        let added = match &change {
            Change::Accept(id) => match crate::propose::current(tx, *id, now)? {
                Some(p) => {
                    let n = p.approvals;
                    let why = match p.verb {
                        Some(verb) => format!(
                            "Iris proposed this rule after you approved {n} of {n} {} actions.",
                            verb.name()
                        ),
                        None => format!(
                            "Iris proposed this rule after you hid {n} items like this, and never undid one."
                        ),
                    };
                    Some((p.rule(crate::next_rule_id(tx)?, &today), Some(why)))
                }
                None => return Ok(Edited::NoRule),
            },
            Change::Grant { job, verbs } => Some((
                grant_rule(crate::next_rule_id(tx)?, job, verbs, &today),
                Some(format!("You gave this grant inside job {job}, on the job page.")),
            )),
            Change::Add(_) => next.as_ref().map(|(_, new, _)| (new.clone(), None)),
            _ => None,
        };
        let edited = match (&added, &next) {
            (Some((rule, why)), _) => add_rule(&base, rule, why.as_deref()).map(Some),
            (None, Some((Some(old), new, _))) => edit_rule(&base, old, new),
            _ => edit_text(&base, change),
        };
        let text = match edited {
            Ok(Some(t)) => t,
            Ok(None) => return Ok(Edited::NoRule),
            Err(e) => return Ok(Edited::Invalid(e)),
        };
        let policy = match parse(&text) {
            Ok(p) => p,
            Err(e) => return Ok(Edited::Invalid(e)),
        };
        // A defect in the edit of the text must not make a rule that the
        // person did not see.
        if let Some((_, _, expected)) = &next {
            if !same_policy(&policy, expected) {
                return Ok(Edited::Invalid(Error {
                    line: 0,
                    message: "Iris cannot write this change into the text of your file; make it in an editor".into(),
                }));
            }
        }
        // The write checks the file again: a save since the check stays.
        if !store
            .write_policy(lock, expect, Some(text.as_bytes()))?
            .done
        {
            return Ok(Edited::FileChanged);
        }
        // If the commit fails after the write, the file is a change that the
        // person confirms or discards; it is not active.
        // `record` marks the proposal accepted, from the rule in the text.
        let version = record(tx, &text, &sha256_hex(&text), &policy, now)?;
        Ok(Edited::Done { version, policy })
    })
}

/// Writes the text of the active policy to `policy.toml`, so that a change
/// on disk that the person did not confirm goes away. The file on disk stays
/// as a copy (`policy.toml.saved-<seconds>`), so that no edit is lost. At the
/// first start there is no active text, so no file stays.
///
/// `seen` is the [`crate::file_mark`] of the file that the person saw.
/// Another file stays, and gives [`Discarded::FileChanged`].
pub fn discard(store: &Store, seen: &str) -> Result<Discarded> {
    let lock = store.backup_lock()?;
    // The write transaction keeps a confirmation or a change out.
    store.write(|tx| {
        // First, so that no answer says that a file went away that the person
        // did not see.
        if crate::file_mark(store.dir()).as_deref() != Some(seen) {
            return Ok(Discarded::FileChanged);
        }
        let active = active(tx)?;
        match check(tx, store.dir())? {
            Checked::Ok(l) if Some(&l.sha256) == active.sha256.as_ref() => {
                return Ok(Discarded::Nothing)
            }
            Checked::Missing if active.version.is_none() => return Ok(Discarded::Nothing),
            _ => {}
        }
        let text = match active.version {
            Some(v) => crate::version_text(tx, v)?,
            None => None,
        };
        // The write compares the file one more time, after it moved it aside.
        // So a file that comes after this read stays too.
        let expect = match seen {
            "missing" => PolicyExpect::Missing,
            sha => PolicyExpect::Sha256(sha),
        };
        let w = store.write_policy(&lock, expect, text.as_deref().map(str::as_bytes))?;
        Ok(if w.done {
            Discarded::Done { saved: w.saved }
        } else {
            Discarded::FileChanged
        })
    })
}

/// Makes `change` to the text of a policy file, and keeps all other text
/// and comments. Gives `None` when the text has no rule with the ID to
/// remove.
pub fn edit_text(text: &str, change: Change) -> std::result::Result<Option<String>, Error> {
    let mut doc = parse_doc(text)?;
    match change {
        Change::Mode(mode) => {
            let Some(v) = doc.get_mut("mode").and_then(Item::as_value_mut) else {
                return Err(Error {
                    line: 0,
                    message: "the file has no mode".into(),
                });
            };
            // The decor holds the space after `=` and a comment at the end of the line.
            let decor = v.decor().clone();
            *v = Value::from(mode.name());
            *v.decor_mut() = decor;
        }
        // They need the store: `change_locked` makes them.
        Change::Accept(_) | Change::Grant { .. } | Change::Add(_) | Change::Edit(..) => {
            return Ok(None)
        }
        Change::RemoveAll(ids) => {
            let mut text = text.to_string();
            for id in ids {
                match edit_text(&text, Change::Remove(id))? {
                    Some(t) => text = t,
                    None => return Ok(None),
                }
            }
            return Ok(Some(text));
        }
        Change::Remove(id) => {
            // The parser accepts the rules as an array of inline tables too.
            if let Some(rules) = doc.get_mut("rule").and_then(Item::as_array_mut) {
                let Some(i) = rules.iter().position(|v| {
                    v.as_inline_table()
                        .and_then(|t| t.get("id"))
                        .and_then(Value::as_integer)
                        == Some(i64::from(id))
                }) else {
                    return Ok(None);
                };
                // The comments directly above the rule go with it, as for a
                // table. A comment that a blank line separates stays.
                let prefix = rules
                    .get(i)
                    .and_then(|v| v.decor().prefix())
                    .and_then(|p| p.as_str())
                    .unwrap_or("")
                    .to_string();
                rules.remove(i);
                let keep = shared_comments(&prefix);
                if !keep.is_empty() {
                    if let Some(next) = rules.get_mut(i) {
                        let old = next
                            .decor()
                            .prefix()
                            .and_then(|p| p.as_str())
                            .unwrap_or("")
                            .to_string();
                        next.decor_mut().set_prefix(join(keep, &old));
                    } else {
                        let old = rules.trailing().as_str().unwrap_or("").to_string();
                        rules.set_trailing(join(keep, &old));
                    }
                }
                // An empty array with a comment in it stays, so the comment stays.
                if rules.is_empty() && !rules.trailing().as_str().unwrap_or("").contains('#') {
                    doc.remove("rule");
                }
                return Ok(Some(doc.to_string()));
            }
            let Some(rules) = doc.get_mut("rule").and_then(Item::as_array_of_tables_mut) else {
                return Ok(None);
            };
            let Some(i) = rules
                .iter()
                .position(|t| t.get("id").and_then(Item::as_integer) == Some(i64::from(id)))
            else {
                return Ok(None);
            };
            let prefix = rules
                .get(i)
                .and_then(|t| t.decor().prefix())
                .and_then(|p| p.as_str())
                .unwrap_or("")
                .to_string();
            rules.remove(i);
            let keep = shared_comments(&prefix);
            if !keep.is_empty() {
                if let Some(next) = rules.get_mut(i) {
                    let old = next
                        .decor()
                        .prefix()
                        .and_then(|p| p.as_str())
                        .unwrap_or("")
                        .to_string();
                    next.decor_mut().set_prefix(join(keep, &old));
                } else {
                    let old = doc.trailing().as_str().unwrap_or("").to_string();
                    doc.set_trailing(join(keep, &old));
                }
            }
            if doc
                .get("rule")
                .and_then(Item::as_array_of_tables)
                .is_some_and(|r| r.is_empty())
            {
                doc.remove("rule");
            }
        }
    }
    Ok(Some(doc.to_string()))
}

/// `old` with the text `body` of the person. The verbs that stay keep their
/// order. The body also says how many times a verb is in the list: a file can
/// name one verb two times. A person who changes the effect, a verb or a
/// condition is the author of the rule, so `by` becomes `person`.
fn edited_rule(old: &Rule, body: RuleBody) -> std::result::Result<Rule, String> {
    let mut new = body.rule(old.id, old.by, old.added.clone(), old.job.clone(), old.line)?;
    // The page never gives a job a permission that the page of the job would not
    // give (decision D3). A file that the person wrote by hand can have such a
    // rule, so only the edit checks it, and not the parser.
    if new.job.is_some()
        && new.effect == Effect::Allow
        && new.verbs.contains(&Verb::Draft)
        && new.when.recipients.is_none()
    {
        return Err("a job can write drafts only to the people of its conversation; allow that on the page of the job".into());
    }
    let mut add = std::mem::take(&mut new.verbs);
    for v in &old.verbs {
        if let Some(i) = add.iter().position(|a| a == v) {
            new.verbs.push(add.remove(i));
        }
    }
    new.verbs.append(&mut add);
    if (new.effect, &new.verbs, &new.when) != (old.effect, &old.verbs, &old.when) {
        new.by = By::Person;
    }
    Ok(new)
}

/// The two policies are the same. The lines do not count.
fn same_policy(a: &Policy, b: &Policy) -> bool {
    a.mode == b.mode
        && a.rules.len() == b.rules.len()
        && a.rules.iter().zip(&b.rules).all(|(a, b)| {
            *a == Rule {
                line: a.line,
                ..b.clone()
            }
        })
}

/// The value of a condition in the file.
#[derive(Clone, PartialEq)]
enum Condition {
    Text(String),
    Days(u32),
}

impl From<Condition> for Value {
    fn from(c: Condition) -> Value {
        match c {
            Condition::Text(s) => s.into(),
            Condition::Days(d) => i64::from(d).into(),
        }
    }
}

/// The conditions of a rule, in the order in which Iris writes them. `None`
/// for a condition that the rule does not have.
fn conditions(w: &When) -> [(&'static str, Option<Condition>); 9] {
    let text = |s: Option<&str>| s.map(|s| Condition::Text(s.into()));
    [
        ("form", text(w.form.map(|v| v.name()))),
        ("sender", text(w.sender.as_deref())),
        ("sender_kind", text(w.sender_kind.map(|v| v.name()))),
        ("label", text(w.label.as_deref())),
        ("record_type", text(w.record_type.map(|v| v.name()))),
        ("commitment_kind", text(w.commitment_kind.map(|v| v.name()))),
        ("author", text(w.author.map(|v| v.name()))),
        ("recipients", text(w.recipients.map(|v| v.name()))),
        ("older_than_days", w.older_than_days.map(Condition::Days)),
    ]
}

/// Changes the rule `old` of the text to `new` in its place, and writes only
/// the fields that differ. Gives `None` when the text has no such rule.
fn edit_rule(text: &str, old: &Rule, new: &Rule) -> std::result::Result<Option<String>, Error> {
    let mut doc = parse_doc(text)?;
    let id = i64::from(old.id);
    let is_it = |t: &dyn TableLike| t.get("id").and_then(Item::as_integer) == Some(id);
    let (rule, inline): (&mut dyn TableLike, bool) = match doc.get_mut("rule") {
        Some(Item::Value(Value::Array(a))) => {
            match a
                .iter_mut()
                .filter_map(Value::as_inline_table_mut)
                .find(|t| is_it(*t))
            {
                Some(t) => (t, true),
                None => return Ok(None),
            }
        }
        Some(Item::ArrayOfTables(a)) => match a.iter_mut().find(|t| is_it(*t)) {
            Some(t) => (t, false),
            None => return Ok(None),
        },
        _ => return Ok(None),
    };
    if new.name != old.name {
        set(rule, "name", new.name.as_str().into(), inline);
    }
    if new.effect != old.effect {
        set(rule, "effect", new.effect.name().into(), inline);
    }
    if new.verbs.is_empty() {
        unset(rule, "verbs", inline);
    } else if new.verbs != old.verbs {
        match rule.get_mut("verbs").and_then(Item::as_array_mut) {
            Some(a) => set_verbs(a, &new.verbs),
            None => {
                let a: Array = new.verbs.iter().map(|v| v.name()).collect();
                set(rule, "verbs", a.into(), inline);
            }
        }
    }
    if new.by != old.by {
        set(rule, "by", new.by.name().into(), inline);
    }
    if let Some(when) = rule.get_mut("when") {
        let inline = inline || when.is_inline_table();
        if let Some(when) = when.as_table_like_mut() {
            let changed: Vec<_> = conditions(&old.when)
                .into_iter()
                .zip(conditions(&new.when))
                .filter(|(was, is)| was != is)
                .map(|(_, is)| is)
                .collect();
            // First each new value, so that the table is never empty.
            for (key, v) in &changed {
                if let Some(v) = v {
                    set(when, key, v.clone().into(), inline);
                }
            }
            for (key, _) in changed.iter().filter(|(_, v)| v.is_none()) {
                unset(when, key, inline);
            }
        }
    }
    Ok(Some(doc.to_string()))
}

/// Sets a field. A field that is there keeps its place and its comments. A
/// new one goes after the last one. `inline`: the table is on one line.
fn set(t: &mut dyn TableLike, key: &str, mut v: Value, inline: bool) {
    if let Some(now) = t.get_mut(key).and_then(Item::as_value_mut) {
        *v.decor_mut() = now.decor().clone();
        *now = v;
        return;
    }
    // The space before the `}` belongs to the last value.
    if let Some(end) = last_value(t).filter(|_| inline) {
        let space = suffix(end);
        end.decor_mut().set_suffix("");
        *v.decor_mut() = toml_edit::Decor::new(" ", space);
    }
    t.insert(key, Item::Value(v));
}

/// Removes a field, with the comment directly above it and the one at the
/// end of its line. A comment that a blank line separates from it stays.
fn unset(t: &mut dyn TableLike, key: &str, inline: bool) {
    let above = t.key(key).map_or("", |k| {
        k.leaf_decor()
            .prefix()
            .and_then(|p| p.as_str())
            .unwrap_or("")
    });
    let keep = shared_comments(above).to_string();
    let last = t.iter().last().is_some_and(|(k, _)| k == key);
    let moved = !keep.is_empty() && comment_above(t, Some(key), &keep);
    let Some(gone) = t.remove(key) else { return };
    let Some(end) = last_value(t) else { return };
    if let (true, true, Some(gone)) = (inline, last, gone.as_value()) {
        end.decor_mut().set_suffix(suffix(gone));
    } else if !keep.is_empty() && !moved {
        // No field comes after it: the comment goes below the last value,
        // whose line ends after its suffix.
        let s = format!("{}\n{}", suffix(end), keep.trim_end());
        end.decor_mut().set_suffix(s);
    }
}

/// Puts `keep` above the first field, or above the first one after the field
/// `after`. Gives false when there is no such field.
fn comment_above(t: &mut dyn TableLike, after: Option<&str>, keep: &str) -> bool {
    let mut seen = after.is_none();
    for (mut key, item) in t.iter_mut() {
        if !seen {
            seen = after == Some(key.get());
            continue;
        }
        match item {
            Item::Table(t) if t.is_dotted() => return comment_above(t, None, keep),
            Item::Value(_) => {
                let decor = key.leaf_decor_mut();
                let old = decor.prefix().and_then(|p| p.as_str()).unwrap_or("");
                let new = join(keep, old);
                decor.set_prefix(new);
                return true;
            }
            _ => {}
        }
    }
    false
}

/// The last value that the encoder writes for the fields of a table.
fn last_value(t: &mut dyn TableLike) -> Option<&mut Value> {
    let mut last = None;
    for (_, item) in t.iter_mut() {
        // The keys with a dot (`when.form`) are a table of their own.
        let dotted = item.as_inline_table().is_some_and(|t| t.is_dotted())
            || item.as_table().is_some_and(|t| t.is_dotted());
        let v = if dotted {
            item.as_table_like_mut().and_then(last_value)
        } else {
            item.as_value_mut()
        };
        last = v.or(last);
    }
    last
}

fn suffix(v: &Value) -> String {
    let s = v.decor().suffix().and_then(|s| s.as_str());
    s.unwrap_or("").to_string()
}

/// Changes the list to `verbs`: the verbs that stay, in their order, then the
/// new ones. Of a verb that is in the list too many times, the first ones stay. A verb that stays keeps its comments: those above it, and the
/// one at the end of its line, which TOML has after the comma.
fn set_verbs(a: &mut Array, verbs: &[Verb]) {
    let count = |a: &Array, end: usize, name: Option<&str>| {
        a.iter().take(end).filter(|v| v.as_str() == name).count()
    };
    let wanted = |end: usize, name: Option<&str>| {
        verbs
            .iter()
            .take(end)
            .filter(|v| Some(v.name()) == name)
            .count()
    };
    for (i, v) in verbs.iter().enumerate() {
        let name = Some(v.name());
        if count(a, a.len(), name) >= wanted(i + 1, name) {
            continue;
        }
        // The text between the last verb and the `]`.
        let mut tail = a.trailing().as_str().unwrap_or("").to_string();
        let mut indent = String::new();
        let comma = a.trailing_comma();
        if let Some(end) = a.len().checked_sub(1).and_then(|i| a.get_mut(i)) {
            if let Some((_, line)) = prefix(end).rsplit_once('\n') {
                indent = line.to_string();
            }
            if !comma {
                tail = suffix(end) + &tail;
                end.decor_mut().set_suffix("");
            }
        }
        let (line, rest) = split_line(&tail);
        let mut new = Value::from(v.name());
        if rest.is_empty() {
            *new.decor_mut() = toml_edit::Decor::new(" ", "");
            a.set_trailing(line);
        } else {
            *new.decor_mut() = toml_edit::Decor::new(format!("{line}\n{indent}"), "");
            a.set_trailing(rest);
        }
        a.push_formatted(new);
    }
    loop {
        let i = (0..a.len()).find(|&i| {
            let name = a.get(i).and_then(Value::as_str);
            count(a, i + 1, name) > wanted(verbs.len(), name)
        });
        let Some(i) = i else { break };
        let comma = a.trailing_comma();
        let gone = a.remove(i);
        // The end of the line before the verb is a comment of another verb.
        let before = prefix(&gone);
        let (line, above) = split_line(&before);
        let keep = shared_comments(above);
        let next = match a.get(i) {
            Some(next) => prefix(next),
            None if comma => a.trailing().as_str().unwrap_or("").to_string(),
            None => suffix(&gone) + a.trailing().as_str().unwrap_or(""),
        };
        // The first line of the next text is the comment of the verb that goes.
        let (own, mut rest) = split_line(&next);
        if rest.is_empty() && (line.contains('#') || !keep.is_empty()) {
            rest = "\n";
        }
        let text = match (keep.is_empty(), rest.is_empty()) {
            (true, true) => if i == 0 { line } else { own }.to_string(),
            (true, false) => format!("{line}{rest}"),
            (false, _) => format!("{line}{keep}{}", &rest[1..]),
        };
        match a.get_mut(i) {
            Some(next) => next.decor_mut().set_prefix(text),
            None => a.set_trailing(text),
        }
    }
}

fn prefix(v: &Value) -> String {
    let s = v.decor().prefix().and_then(|s| s.as_str());
    s.unwrap_or("").to_string()
}

/// The text to the end of the line, and the rest with its line break.
fn split_line(s: &str) -> (&str, &str) {
    s.split_at(s.find('\n').unwrap_or(s.len()))
}

/// Adds `rule` at the end of the text, as one `[[rule]]` table with the
/// comment `why` above it, if there is one. Keeps all other text. It writes each condition
/// of `when`, so the file reads back the same rule.
fn add_rule(text: &str, rule: &Rule, why: Option<&str>) -> std::result::Result<String, Error> {
    let mut doc = parse_doc(text)?;
    let mut t = toml_edit::Table::new();
    t.insert("id", toml_edit::value(i64::from(rule.id)));
    t.insert("name", toml_edit::value(rule.name.as_str()));
    t.insert("effect", toml_edit::value(rule.effect.name()));
    // A hide, bundle or notify rule has no `verbs` key (spec 2, section 6.2).
    if !rule.verbs.is_empty() {
        let verbs: toml_edit::Array = rule.verbs.iter().map(|v| v.name()).collect();
        t.insert("verbs", toml_edit::value(verbs));
    }
    let mut when = toml_edit::InlineTable::new();
    for (key, value) in conditions(&rule.when) {
        if let Some(v) = value {
            when.insert(key, v.into());
        }
    }
    t.insert("when", toml_edit::value(when));
    t.insert("by", toml_edit::value(rule.by.name()));
    let added: toml_edit::Datetime = rule.added.parse().map_err(|_| Error {
        line: 0,
        message: format!("the date {} is not valid", rule.added),
    })?;
    t.insert("added", toml_edit::value(added));
    if let Some(job) = &rule.job {
        t.insert("job", toml_edit::value(job.as_str()));
    }
    let above = |indent: &str| why.map_or(String::new(), |w| format!("{indent}# {w}\n"));
    t.decor_mut().set_prefix(format!("\n{}", above("")));
    if doc.get("rule").is_none() {
        doc.insert("rule", Item::ArrayOfTables(toml_edit::ArrayOfTables::new()));
    }
    if let Some(rules) = doc.get_mut("rule").and_then(Item::as_array_mut) {
        // An array of inline tables: the rule goes in as one more entry, on
        // its own line, with the comment above it.
        let mut v = Value::InlineTable(t.into_inline_table());
        v.decor_mut().set_prefix(format!("\n{}  ", above("  ")));
        rules.push_formatted(v);
        rules.set_trailing_comma(true);
        // The text before `]` (a comment there) stays; the `]` goes on a
        // line of its own.
        let trailing = rules.trailing().as_str().unwrap_or("").to_string();
        if !trailing.contains('\n') {
            rules.set_trailing(format!("\n{trailing}"));
        }
        return Ok(doc.to_string());
    }
    match doc.get_mut("rule").and_then(Item::as_array_of_tables_mut) {
        Some(rules) => rules.push(t),
        None => {
            return Err(Error {
                line: crate::find_line(text, "rule"),
                message: "rule is not a list of tables".into(),
            })
        }
    }
    Ok(doc.to_string())
}

fn parse_doc(text: &str) -> std::result::Result<DocumentMut, Error> {
    text.parse().map_err(|e: toml_edit::TomlError| Error {
        line: e.span().map_or(0, |s| line_of(text, s.start)),
        message: e.message().trim().to_string(),
    })
}

/// The part of the text before a `[[rule]]` header that is not about that
/// rule: each line up to the last blank line, with that blank line, which
/// separates it from the next text. A comment directly above the header
/// belongs to the rule and goes with it. Blank lines alone are not shared.
fn shared_comments(prefix: &str) -> &str {
    let mut end = 0;
    let mut at = 0;
    for line in prefix.split_inclusive('\n') {
        at += line.len();
        if line.ends_with('\n') && line.trim().is_empty() {
            end = at;
        }
    }
    let shared = &prefix[..end];
    if shared.trim().is_empty() {
        ""
    } else {
        shared
    }
}

/// `shared` in front of `next`, with one blank line between them: the blank
/// line at the end of `shared` goes when `next` starts with one.
fn join(shared: &str, next: &str) -> String {
    let starts_blank = next
        .split_inclusive('\n')
        .next()
        .is_some_and(|l| l.ends_with('\n') && l.trim().is_empty());
    let shared = if starts_blank {
        let body = shared.trim_end_matches([' ', '\t']);
        let body = &body[..body.len() - 1];
        &shared[..body.rfind('\n').map_or(0, |n| n + 1)]
    } else {
        shared
    };
    format!("{shared}{next}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Form;

    #[test]
    fn shared_comments_stop_at_the_last_blank_line() {
        assert_eq!(shared_comments(""), "");
        assert_eq!(shared_comments("\n"), "");
        assert_eq!(shared_comments("\n# about rule 1\n"), "");
        assert_eq!(shared_comments("\n\n"), "");
        assert_eq!(shared_comments("\n# all rules\n\n"), "\n# all rules\n\n");
        assert_eq!(
            shared_comments("\n# all rules\n \n# about rule 1\n"),
            "\n# all rules\n \n"
        );
    }

    /// Issue 144: an add to an inline array keeps each comment of the file,
    /// also one before the closing bracket, and adds exactly one rule. An
    /// accept and a grant both add through `add_rule`.
    #[test]
    fn an_add_to_an_inline_array_keeps_each_comment() {
        let mut seed = 0x9e37_79b9_u64;
        for case in 0..100 {
            let mut bit = || {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                seed.is_multiple_of(2)
            };
            let mut text = "version = 0\nmode = \"apply\"\nrule = [\n".to_string();
            for id in 1..=3 {
                if bit() {
                    text += &format!("  # all before {id}\n\n");
                }
                if bit() {
                    text += &format!("  # about {id}\n");
                }
                text += &format!("  {{ id = {id}, name = \"r{id}\", effect = \"hide\", when = {{ form = \"feed\" }}, by = \"person\", added = 2026-11-10 }}");
                text += if id < 3 || bit() { ",\n" } else { "\n" };
            }
            if bit() {
                text += "  # footer\n";
            }
            text += "]\n# tail\n";
            let mut rule = crate::parse(&text).unwrap().rules[0].clone();
            rule.id = 4;
            let out = add_rule(&text, &rule, Some("why 4")).unwrap();
            let after = crate::parse(&out).unwrap_or_else(|e| panic!("case {case}: {e}\n{out}"));
            assert_eq!(after.rules.len(), 4, "case {case}\n{out}");
            assert_eq!(after.rules[3].id, 4);
            for line in text.lines().filter(|l| l.trim_start().starts_with('#')) {
                assert!(
                    out.contains(line),
                    "case {case}: {line}\n{text}\n---\n{out}"
                );
            }
            assert!(out.contains("# why 4"), "{out}");
        }
    }

    /// A random rule text, with names and labels that TOML must escape.
    fn random_body(next: &mut dyn FnMut(usize) -> usize) -> RuleBody {
        const TEXTS: [&str; 8] = [
            "plain",
            "a \"b\"",
            "\"\"\"",
            "# no comment",
            "]]",
            "[[rule]]",
            "\\ '\u{e9}\u{4e2d}'",
            "'''",
        ];
        let effects = ["allow", "review", "deny", "hide", "bundle", "notify"];
        let effect = Effect::from_name(effects[next(6)]).unwrap();
        let action = effect.is_action();
        let mut when = When::default();
        while when == When::default() {
            if next(2) == 0 {
                when.form = Some([Form::Feed, Form::Record][next(2)]);
            }
            if next(2) == 0 {
                when.sender = Some(["@acme.example", "a#b@c.example"][next(2)].into());
            }
            if next(2) == 0 {
                when.label = Some(TEXTS[next(8)].into());
            }
            if next(2) == 0 {
                when.older_than_days = Some(next(30) as u32);
            }
            if action && next(3) == 0 {
                when.author = Some(Author::Agent);
            }
        }
        let mut verbs = vec![Verb::Archive, Verb::Read, Verb::Trash, Verb::Inbox];
        verbs.retain(|_| action && next(2) == 0);
        if action && verbs.is_empty() {
            verbs.push(Verb::Unread);
        }
        // A list can name one verb more than one time.
        while action && next(3) == 0 {
            let again = verbs[next(verbs.len())];
            verbs.insert(next(verbs.len() + 1), again);
        }
        RuleBody {
            name: TEXTS[next(8)].into(),
            effect,
            verbs,
            when,
        }
    }

    /// Comments with a number, each about a rule and one of its fields or
    /// verbs, or about nothing (`-`).
    struct Notes(usize);
    impl Notes {
        fn one(&mut self, next: &mut dyn FnMut(usize) -> usize, id: usize, about: &str) -> String {
            self.0 += 1;
            if next(2) == 0 {
                format!("# c{} {id} {about}", self.0)
            } else {
                String::new()
            }
        }
    }

    /// The name of the verb `k` in a comment. The second `read` of a list is
    /// `read'`.
    fn nth(verbs: &[Verb], k: usize) -> String {
        let before = verbs[..k].iter().filter(|v| **v == verbs[k]).count();
        verbs[k].name().to_string() + &"'".repeat(before)
    }

    fn quote(s: &str) -> String {
        Value::from(s).to_string()
    }

    /// The list of the verbs, on one line or with comments in each place.
    fn random_verbs(
        next: &mut dyn FnMut(usize) -> usize,
        notes: &mut Notes,
        id: usize,
        verbs: &[Verb],
    ) -> String {
        let comma = next(2) == 0;
        let lines = next(2) == 0;
        let mut s = "[".to_string();
        for (k, v) in verbs.iter().enumerate() {
            let end = if comma || k + 1 < verbs.len() {
                ","
            } else {
                ""
            };
            if !lines {
                s += &format!("{}{}{end}", if k > 0 { " " } else { "" }, quote(v.name()));
                continue;
            }
            let shared = notes.one(next, id, "-");
            if !shared.is_empty() {
                s += &format!("\n\n  {shared}\n");
            }
            let above = notes.one(next, id, &nth(verbs, k));
            if !above.is_empty() {
                s += &format!("\n  {above}");
            }
            let after = notes.one(next, id, &nth(verbs, k));
            s += &format!("\n  {}{end} {after}", quote(v.name()));
        }
        if lines {
            let shared = notes.one(next, id, "-");
            if !shared.is_empty() {
                s += &format!("\n\n  {shared}");
            }
            s += "\n";
        }
        s + "]"
    }

    /// A file with these rules in one of its forms, and a comment in each
    /// place where TOML allows one.
    fn random_rules(next: &mut dyn FnMut(usize) -> usize, bodies: &[RuleBody]) -> String {
        let form = next(4);
        let notes = &mut Notes(0);
        let mut s = "# head\nversion = 1\nmode = \"apply\"\n".to_string();
        if form == 3 {
            s += "rule = [\n";
        }
        for (i, b) in bodies.iter().enumerate() {
            let id = i + 1;
            let when: Vec<(&str, String)> = conditions(&b.when)
                .into_iter()
                .filter_map(|(k, v)| Some((k, Value::from(v?).to_string())))
                .collect();
            let pairs = |sep: &str| -> Vec<String> {
                when.iter()
                    .map(|(k, v)| format!("{sep}{k} = {v}"))
                    .collect()
            };
            let mut fields = vec![
                format!("id = {id}"),
                format!("name = {}", quote(&b.name)),
                format!("effect = {}", quote(b.effect.name())),
            ];
            if !b.verbs.is_empty() {
                fields.push(format!(
                    "verbs = {}",
                    random_verbs(next, notes, id, &b.verbs)
                ));
            }
            if form == 0 || form == 3 && next(2) == 0 {
                fields.push(format!("when = {{ {} }}", pairs("").join(", ")));
            } else if form != 1 {
                fields.extend(pairs("when."));
            }
            // Not between two keys of `when`: `toml_edit` writes them together.
            let at = [3, fields.len()][next(2)];
            fields.insert(at, "by = \"proposal\"".into());
            fields.push("added = 2026-11-10".into());
            if form == 1 {
                fields.push("[rule.when]".into());
                fields.extend(pairs(""));
            }
            let above = notes.one(next, id, "-");
            s += &format!("\n{above}\n");
            if form == 3 {
                let after = notes.one(next, id, "-");
                s += &format!("  {{ {} }}, {after}\n", fields.join(", "));
                continue;
            }
            s += "[[rule]]\n";
            for f in fields {
                let key = f.split(" = ").next().unwrap().trim_start_matches("when.");
                let shared = notes.one(next, id, "-");
                if !shared.is_empty() {
                    s += &format!("\n{shared}\n\n");
                }
                let above = notes.one(next, id, key);
                if !above.is_empty() {
                    s += &format!("{above}\n");
                }
                let after = notes.one(next, id, key);
                s += &format!("{f} {after}\n");
            }
        }
        if form == 3 {
            s += "]\n";
        }
        s + "# tail\n"
    }

    /// The comments of `random_rules` in a text, in their order.
    fn comments(text: &str) -> Vec<&str> {
        text.lines()
            .filter_map(|l| {
                let c = l[l.rfind('#')?..].trim_end();
                (c.starts_with("# c") || c == "# head" || c == "# tail").then_some(c)
            })
            .collect()
    }

    /// The policy after an edit is the expected one, and each comment that is
    /// not about a field or a verb that went away stays, in its order. This
    /// holds for each form in which a person can write a rule.
    #[test]
    fn an_edit_changes_only_the_fields_that_differ() {
        let mut seed = 0x9e37_79b9_u64;
        let mut next = |n: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed % n as u64) as usize
        };
        // The edits that change only how many times a verb is in the list.
        let mut changes = 0;
        for case in 0..2000 {
            let bodies: Vec<RuleBody> = (0..3).map(|_| random_body(&mut next)).collect();
            let text = random_rules(&mut next, &bodies);
            let mut policy = parse(&text).unwrap_or_else(|e| panic!("case {case}: {e}\n{text}"));
            let i = next(3);
            let old = policy.rules[i].clone();
            let mut body = random_body(&mut next);
            // Often only a part changes.
            match next(5) {
                n @ (0 | 2) => {
                    body.effect = old.effect;
                    body.verbs = old.verbs.clone();
                    body.when = old.when.clone();
                    // A verb that is in the list two times goes one time.
                    if n == 2 {
                        let twice = |i: usize| body.verbs[..i].contains(&body.verbs[i]);
                        if let Some(i) = (0..body.verbs.len()).find(|i| twice(*i)) {
                            body.verbs.remove(i);
                        }
                    }
                }
                1 if old.effect.is_action() == body.effect.is_action() => {
                    body.when = old.when.clone();
                }
                _ => {}
            }
            let mut asked: Vec<&str> = body.verbs.iter().map(|v| v.name()).collect();
            let new = edited_rule(&old, body).unwrap();
            let mut verbs: Vec<&str> = new.verbs.iter().map(|v| v.name()).collect();
            asked.sort_unstable();
            verbs.sort_unstable();
            assert_eq!(verbs, asked, "case {case}: the verbs of the body");
            let mut before: Vec<&str> = old.verbs.iter().map(|v| v.name()).collect();
            before.sort_unstable();
            let changed = (new.effect, &verbs, &new.when) != (old.effect, &before, &old.when);
            changes += usize::from(changed && new.does_the_same(&old));
            let by = if changed { By::Person } else { old.by };
            assert_eq!(new.by, by, "case {case}: who wrote the rule");
            let out = edit_rule(&text, &old, &new).unwrap().unwrap();
            let why = || format!("case {case}\n{old:?}\n{new:?}\n{text}\n--- after\n{out}");
            policy.rules[i] = new.clone();
            let after = parse(&out).unwrap_or_else(|e| panic!("{e}\n{}", why()));
            assert!(same_policy(&after, &policy), "{}", why());

            // The comments in a list that goes away go with it.
            if old.verbs.is_empty() != new.verbs.is_empty() {
                continue;
            }
            let has = |r: &Rule, about: &str| {
                (0..r.verbs.len()).any(|k| nth(&r.verbs, k) == about)
                    || conditions(&r.when)
                        .iter()
                        .any(|(k, v)| *k == about && v.is_some())
            };
            let gone = |c: &str| {
                let mut words = c.split(' ').skip(2);
                match (words.next(), words.next()) {
                    (Some(id), Some(about)) => {
                        id == old.id.to_string() && has(&old, about) && !has(&new, about)
                    }
                    _ => false,
                }
            };
            let mut kept = comments(&text);
            kept.retain(|c| !gone(c));
            assert_eq!(comments(&out), kept, "{}", why());
        }
        assert!(changes > 0, "no edit of only a repeated verb");
    }

    /// The check after an edit sees each difference of the policy.
    #[test]
    fn a_policy_is_the_same_only_with_each_rule_and_the_order() {
        let r = |id: u32, name: &str| {
            format!("[[rule]]\nid = {id}\nname = \"{name}\"\neffect = \"hide\"\nwhen = {{ form = \"feed\" }}\nby = \"person\"\nadded = 2026-11-10\n")
        };
        let p = |s: String| parse(&format!("version = 1\nmode = \"apply\"\n{s}")).unwrap();
        let two = p(r(1, "a") + &r(2, "b"));
        assert!(same_policy(
            &two,
            &p(format!("\n\n{}\n{}", r(1, "a"), r(2, "b")))
        ));
        for other in [r(1, "a"), r(1, "a") + &r(2, "c"), r(2, "b") + &r(1, "a")] {
            assert!(!same_policy(&two, &p(other)));
        }
        let mut mode = two.clone();
        mode.mode = Mode::Observe;
        assert!(!same_policy(&two, &mode));
    }

    /// The file reads back each condition that `add_rule` gets.
    #[test]
    fn an_added_rule_reads_back_the_same() {
        use crate::{Author, By, CommitmentKind, Effect, Form, RecordType, Rule, SenderKind, Verb};
        let one = |f: fn(&mut When)| {
            let mut w = When::default();
            f(&mut w);
            w
        };
        let cases = [
            (
                Effect::Allow,
                one(|w| w.sender = Some("a@b.example".into())),
            ),
            (
                Effect::Allow,
                one(|w| w.sender_kind = Some(SenderKind::Service)),
            ),
            (Effect::Allow, one(|w| w.label = Some("Finance".into()))),
            (Effect::Allow, one(|w| w.author = Some(Author::Agent))),
            (Effect::Allow, one(|w| w.older_than_days = Some(30))),
            (
                Effect::Allow,
                one(|w| {
                    w.form = Some(Form::Record);
                    w.record_type = Some(RecordType::Receipt);
                }),
            ),
            (
                Effect::Allow,
                one(|w| {
                    w.form = Some(Form::Commitment);
                    w.commitment_kind = Some(CommitmentKind::Payment);
                }),
            ),
            (
                Effect::Hide,
                one(|w| {
                    w.sender = Some("news@shop.example".into());
                    w.form = Some(Form::Feed);
                }),
            ),
        ];
        for (effect, when) in cases {
            let rule = Rule {
                id: 1,
                name: "r".into(),
                effect,
                verbs: if effect == Effect::Allow {
                    vec![Verb::Archive]
                } else {
                    vec![]
                },
                when: when.clone(),
                by: By::Proposal,
                added: "2027-01-15".into(),
                job: None,
                line: 0,
            };
            let text = add_rule("version = 0\nmode = \"observe\"\n", &rule, Some("why")).unwrap();
            let back = crate::parse(&text).unwrap_or_else(|e| panic!("{e:?}: {text}"));
            assert_eq!(back.rules[0].when, when, "{text}");
            assert_eq!(back.rules[0].verbs, rule.verbs, "{text}");
        }
    }

    #[test]
    fn a_join_keeps_one_blank_line() {
        assert_eq!(join("# a\n\n", "[x]"), "# a\n\n[x]");
        assert_eq!(join("# a\n\n", "\n# b\n"), "# a\n\n# b\n");
        assert_eq!(join("# a\n \n", " \n"), "# a\n \n");
    }
}
