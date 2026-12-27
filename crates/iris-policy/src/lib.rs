//! The policy file of Iris (spec 2, section 6): the rules in `policy.toml`
//! that decide which actions apply without review, and which items the brief
//! hides or bundles, and which new mail gives a notice.
//!
//! This crate reads and checks the file, and evaluates actions and items.
//! It keeps the active policy in `iris.db` and confirms a changed file
//! (section 6.3). It writes the file only for a change that the person makes
//! in the web client (`change`, `discard`), and keeps its comments.

mod active;
mod attention;
pub use attention::{facts, refresh as refresh_attention, Facts, PASS_EVERY};
mod edit;
mod eval;
pub mod notice;
pub mod propose;

pub use active::{
    active, confirm, file_state, next_rule_id, rule_since, state, version_text, Active, Confirm,
    FileState,
};
pub use edit::{
    change, discard, edit_text, end_grants, grant_rule, Change, Discarded, Edited, DEFAULT_TEXT,
};
pub use eval::{
    Action, Attention, Decision, Item, Message, Outcome, MARKED_REASON, WARNING_REASON,
};

use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fmt;
use std::path::Path;

/// The name of the policy file in the data folder.
pub const FILE: &str = "policy.toml";

/// The largest policy file that Iris reads. Spec 2 section 9 keeps the parsed
/// policy under 1 MB. About 1,000 rules of 250 bytes fit.
pub const MAX_BYTES: usize = 256 * 1024;

/// The largest number of rules in one file.
pub const MAX_RULES: usize = 1000;

/// Defines a small enum of fixed names with `name` and `from_name`.
macro_rules! names {
    ($(#[$m:meta])* $ty:ident { $($v:ident = $s:literal),+ $(,)? }) => {
        $(#[$m])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum $ty { $($v),+ }

        impl $ty {
            pub const ALL: &'static [$ty] = &[$($ty::$v),+];

            pub fn name(self) -> &'static str {
                match self { $($ty::$v => $s),+ }
            }

            pub fn from_name(s: &str) -> Option<$ty> {
                Self::ALL.iter().copied().find(|v| v.name() == s)
            }
        }
    };
}

names!(
    /// What the engine does with the result of the rules. `observe`: Iris
    /// applies nothing, and each action stays `proposed`. `apply`: the rules
    /// decide, and the rest goes to review.
    Mode { Observe = "observe", Apply = "apply" }
);

names!(
    /// The effect of a rule.
    Effect { Allow = "allow", Review = "review", Deny = "deny", Hide = "hide", Bundle = "bundle", Notify = "notify" }
);

impl Effect {
    pub(crate) fn is_action(self) -> bool {
        matches!(self, Effect::Allow | Effect::Review | Effect::Deny)
    }
}

/// The verbs of release 2 (spec 2, section 4), `draft` of release 3
/// (decision D2: a rule can allow a draft, never a send), and `skip`, `mute`
/// and `dismiss` of release 5 (docs/specs/2026-11-17-preference-rules.md).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Verb {
    Archive,
    Inbox,
    Label,
    Unlabel,
    Read,
    Unread,
    Trash,
    Close,
    Defer,
    Decline,
    Correct,
    Skip,
    Mute,
    Dismiss,
    Draft,
}

impl Verb {
    pub const ALL: [Verb; 15] = [
        Verb::Archive,
        Verb::Inbox,
        Verb::Label,
        Verb::Unlabel,
        Verb::Read,
        Verb::Unread,
        Verb::Trash,
        Verb::Close,
        Verb::Defer,
        Verb::Decline,
        Verb::Correct,
        Verb::Skip,
        Verb::Mute,
        Verb::Dismiss,
        Verb::Draft,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Verb::Archive => "archive",
            Verb::Inbox => "inbox",
            Verb::Label => "label",
            Verb::Unlabel => "unlabel",
            Verb::Read => "read",
            Verb::Unread => "unread",
            Verb::Trash => "trash",
            Verb::Close => "close",
            Verb::Defer => "defer",
            Verb::Decline => "decline",
            Verb::Correct => "correct",
            Verb::Skip => "skip",
            Verb::Mute => "mute",
            Verb::Dismiss => "dismiss",
            Verb::Draft => "draft",
        }
    }

    pub fn from_name(s: &str) -> Option<Verb> {
        Verb::ALL.into_iter().find(|v| v.name() == s)
    }
}

names!(
    /// The five forms of spec 1 section 6.
    Form { Commitment = "commitment", Conversation = "conversation", Record = "record", Feed = "feed", Signal = "signal" }
);
names!(
    /// The sender kinds of spec 1 section 6.7, with the names of `sender.kind`.
    SenderKind { SelfOwner = "self", Person = "person", Service = "service", Stranger = "stranger", Hostile = "hostile" }
);
names!(
    /// The record types of spec 1 section 6.4.
    RecordType { Receipt = "receipt", Booking = "booking", Statement = "statement", Ticket = "ticket", Contract = "contract", Event = "event", Other = "other" }
);
names!(
    /// The commitment kinds of spec 1 section 6.2.
    CommitmentKind { Task = "task", Reply = "reply", Payment = "payment", Invitation = "invitation", Decision = "decision" }
);
names!(
    /// The author kinds of a changeset (spec 2, section 5.1).
    Author { Person = "person", Agent = "agent", Triage = "triage", Local = "local" }
);

names!(
    /// The values of the condition `recipients`. `thread`: each address in
    /// To, Cc and Bcc of the draft is in From, To or Cc of a live message of its
    /// thread, or is one of your addresses (decision D3).
    Recipients { Thread = "thread" }
);

names!(
    /// Who wrote a rule.
    By { Person = "person", Proposal = "proposal" }
);

/// The conditions of a rule. Each condition that is set must match.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct When {
    pub form: Option<Form>,
    /// An address, or a domain with `@` in front. Lower case.
    pub sender: Option<String>,
    pub sender_kind: Option<SenderKind>,
    pub label: Option<String>,
    pub record_type: Option<RecordType>,
    pub commitment_kind: Option<CommitmentKind>,
    pub author: Option<Author>,
    pub older_than_days: Option<u32>,
    /// A condition of a `draft` action, not of a message.
    pub recipients: Option<Recipients>,
}

/// One rule of the file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rule {
    pub id: u32,
    pub name: String,
    pub effect: Effect,
    /// Empty for `hide`, `bundle` and `notify`.
    pub verbs: Vec<Verb>,
    pub when: When,
    pub by: By,
    /// The date, as `YYYY-MM-DD`.
    pub added: String,
    pub job: Option<String>,
    /// The line of the rule in the file, from 1.
    pub line: usize,
}

impl Rule {
    /// The two rules decide the same. The name, the author, the date, the
    /// place in the file and the order of the verbs do not count.
    pub fn does_the_same(&self, other: &Rule) -> bool {
        let has = |a: &Rule, b: &Rule| a.verbs.iter().all(|v| b.verbs.contains(v));
        self.effect == other.effect
            && has(self, other)
            && has(other, self)
            && self.when == other.when
            && self.job == other.job
    }
}

/// The part of a rule that a person writes in the web client. It passed the
/// checks of the file ([`parse`]). The engine sets the rest: the ID, `by`,
/// the date and the job.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(try_from = "RawBody")]
pub struct RuleBody {
    pub name: String,
    pub effect: Effect,
    pub verbs: Vec<Verb>,
    pub when: When,
}

impl RuleBody {
    /// The rule with this text. The error is that of the file check.
    pub fn rule(
        self,
        id: u32,
        by: By,
        added: String,
        job: Option<String>,
        line: usize,
    ) -> Result<Rule, String> {
        let RuleBody {
            name,
            effect,
            verbs,
            when,
        } = self;
        if !effect.is_action() && (when.author.is_some() || job.is_some()) {
            // An item has no author and no job. Such a rule could never match.
            return Err(format!(
                "a {} rule cannot have author or job",
                effect.name()
            ));
        }
        // A job writes drafts only to the people of its conversation, also when
        // the page of the job did not make the rule (decision D3).
        if job.is_some()
            && effect == Effect::Allow
            && verbs.contains(&Verb::Draft)
            && when.recipients.is_none()
        {
            return Err(
                "a job can write drafts only to the people of its conversation; allow that on the page of the job"
                    .into(),
            );
        }
        Ok(Rule {
            id,
            name,
            effect,
            verbs,
            when,
            by,
            added,
            job,
            line,
        })
    }
}

/// A policy that passed each check. Only this type can be evaluated.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Policy {
    pub mode: Mode,
    /// The rules in the order of the file.
    pub rules: Vec<Rule>,
}

impl Default for Policy {
    /// The policy of the first start: the mode `observe` and no rules.
    fn default() -> Policy {
        Policy {
            mode: Mode::Observe,
            rules: Vec::new(),
        }
    }
}

/// A policy file that is not valid. `line` is from 1, and 0 when the error
/// has no place in the file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Error {
    pub line: usize,
    pub message: String,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.line == 0 {
            write!(f, "{}: {}", FILE, self.message)
        } else {
            write!(f, "{} line {}: {}", FILE, self.line, self.message)
        }
    }
}

impl std::error::Error for Error {}

/// A policy file read from disk: the policy, the text and its SHA-256 hash.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Loaded {
    pub policy: Policy,
    pub text: String,
    /// The SHA-256 hash of the text, in lower-case hex.
    pub sha256: String,
}

/// Reads `policy.toml` from the data folder. Gives `Ok(None)` when the file
/// does not exist.
pub fn load(data_dir: &Path) -> Result<Option<Loaded>, Error> {
    use std::io::Read;
    let path = data_dir.join(FILE);
    let file = match std::fs::File::open(&path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(no_line(format!("cannot read the file: {e}"))),
    };
    // Read one byte more than the limit, so that a larger file is refused
    // without a read of all of it.
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| no_line(format!("cannot read the file: {e}")))?;
    let text = String::from_utf8(bytes).map_err(|_| no_line("the file is not UTF-8 text"))?;
    let policy = parse(&text)?;
    Ok(Some(Loaded {
        sha256: sha256_hex(&text),
        policy,
        text,
    }))
}

/// Names what `policy.toml` holds now, so that a discard drops only the file
/// that the person saw: `missing`, or the hash of all its bytes. For a valid
/// file it is [`Loaded::sha256`]. `None`: Iris cannot read the file, or it is
/// larger than [`MAX_BYTES`]. The read stops at that limit.
pub fn file_mark(data_dir: &Path) -> Option<String> {
    use std::io::Read;
    let mut bytes = Vec::new();
    let read = std::fs::File::open(data_dir.join(FILE))
        .and_then(|f| f.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes));
    match read {
        Ok(n) => (n <= MAX_BYTES).then(|| hex(&bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some("missing".into()),
        Err(_) => None,
    }
}

/// The SHA-256 hash of a policy text, in lower-case hex.
pub fn sha256_hex(text: &str) -> String {
    hex(text.as_bytes())
}

fn hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn no_line(message: impl Into<String>) -> Error {
    Error {
        line: 0,
        message: message.into(),
    }
}

// The file as TOML gives it. Unknown fields are errors: a field with a typo
// must not make a rule wider than the person wrote it.

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawFile {
    version: i64,
    mode: String,
    #[serde(default)]
    rule: Vec<toml::Spanned<RawRule>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawRule {
    id: i64,
    name: String,
    effect: String,
    verbs: Option<Vec<String>>,
    when: RawWhen,
    by: String,
    added: toml::value::Datetime,
    job: Option<String>,
}

/// A field that is there has a value. JSON has `null`, and the file has no such
/// thing: a null that counts as "no condition" makes a rule wider than its text.
fn given<'de, D, T>(d: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(d).map(Some)
}

/// The fields of a rule that a person writes in the web client.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawBody {
    name: String,
    effect: String,
    #[serde(default, deserialize_with = "given")]
    verbs: Option<Vec<String>>,
    when: RawWhen,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawWhen {
    #[serde(default, deserialize_with = "given")]
    form: Option<String>,
    #[serde(default, deserialize_with = "given")]
    sender: Option<String>,
    #[serde(default, deserialize_with = "given")]
    sender_kind: Option<String>,
    #[serde(default, deserialize_with = "given")]
    label: Option<String>,
    #[serde(default, deserialize_with = "given")]
    record_type: Option<String>,
    #[serde(default, deserialize_with = "given")]
    commitment_kind: Option<String>,
    #[serde(default, deserialize_with = "given")]
    author: Option<String>,
    #[serde(default, deserialize_with = "given")]
    older_than_days: Option<i64>,
    #[serde(default, deserialize_with = "given")]
    recipients: Option<String>,
}

/// Reads and checks the text of a policy file. The error names the line.
pub fn parse(text: &str) -> Result<Policy, Error> {
    if text.len() > MAX_BYTES {
        return Err(no_line(format!(
            "the file is larger than {} KiB",
            MAX_BYTES / 1024
        )));
    }
    let raw: RawFile = toml::from_str(text).map_err(|e| Error {
        line: e.span().map_or(0, |s| line_of(text, s.start)),
        message: e.message().trim().to_string(),
    })?;
    // Version 0 and version 1 have the same meaning (spec 4, rule 2.7).
    if raw.version != 0 && raw.version != 1 {
        return Err(Error {
            line: find_line(text, "version"),
            message: format!("version {} is not known; use version = 1", raw.version),
        });
    }
    let mode = match raw.mode.as_str() {
        "observe" => Mode::Observe,
        "apply" => Mode::Apply,
        m => {
            return Err(Error {
                line: find_line(text, "mode"),
                message: format!("mode \"{m}\" is not known; use \"observe\" or \"apply\""),
            })
        }
    };
    if raw.rule.len() > MAX_RULES {
        return Err(no_line(format!("the file has more than {MAX_RULES} rules")));
    }
    let mut rules: Vec<Rule> = Vec::with_capacity(raw.rule.len());
    for spanned in raw.rule {
        let line = line_of(text, spanned.span().start);
        let rule =
            check_rule(spanned.into_inner(), line).map_err(|message| Error { line, message })?;
        if let Some(first) = rules.iter().find(|r| r.id == rule.id) {
            return Err(Error {
                line,
                message: format!(
                    "the id {} is also the id of the rule on line {}",
                    rule.id, first.line
                ),
            });
        }
        rules.push(rule);
    }
    Ok(Policy { mode, rules })
}

fn check_rule(raw: RawRule, line: usize) -> Result<Rule, String> {
    let id = u32::try_from(raw.id)
        .ok()
        .filter(|&id| id > 0)
        .ok_or_else(|| format!("the id {} is not a positive integer", raw.id))?;
    let body = RuleBody::try_from(RawBody {
        name: raw.name,
        effect: raw.effect,
        verbs: raw.verbs,
        when: raw.when,
    })?;
    let by = match raw.by.as_str() {
        "person" => By::Person,
        "proposal" => By::Proposal,
        b => return Err(format!("by \"{b}\" is not known; use person or proposal")),
    };
    let added = match (raw.added.date, raw.added.time, raw.added.offset) {
        (Some(d), None, None) => d.to_string(),
        _ => return Err("added must be a date such as 2026-11-16".into()),
    };
    let job = match raw.job {
        Some(j) if j.trim().is_empty() => return Err("job is empty".into()),
        j => j,
    };
    body.rule(id, by, added, job, line)
}

/// The checks of the fields that a person writes, for the file and for the
/// web client.
impl TryFrom<RawBody> for RuleBody {
    type Error = String;

    fn try_from(raw: RawBody) -> Result<RuleBody, String> {
        // Check the text as written, before the trim can remove a line break.
        if raw.name.chars().any(char::is_control) {
            return Err("the name must be one line of text".into());
        }
        let name = raw.name.trim().to_string();
        if name.is_empty() {
            return Err("the name is empty".into());
        }
        let effect = match raw.effect.as_str() {
            "allow" => Effect::Allow,
            "review" => Effect::Review,
            "deny" => Effect::Deny,
            "hide" => Effect::Hide,
            "bundle" => Effect::Bundle,
            "notify" => Effect::Notify,
            e => {
                return Err(format!(
                "the effect \"{e}\" is not known; use allow, review, deny, hide, bundle or notify"
            ))
            }
        };
        let verbs = match (effect.is_action(), raw.verbs) {
            (true, None) => return Err(format!("an {} rule needs verbs", raw.effect)),
            (true, Some(v)) if v.is_empty() => return Err("verbs is empty".into()),
            (true, Some(v)) => v
                .iter()
                .map(|s| match Verb::from_name(s) {
                    Some(v) => Ok(v),
                    // Decision D2: a send has no undo, so a person approves each one.
                    None if s == "send" => Err(
                        "no rule can have the verb send: a person approves each send".to_string(),
                    ),
                    None => Err(format!("the verb \"{s}\" is not known")),
                })
                .collect::<Result<Vec<_>, _>>()?,
            (false, None) => Vec::new(),
            (false, Some(_)) => return Err(format!("a {} rule has no verbs", raw.effect)),
        };
        let when = check_when(raw.when)?;
        if when.recipients.is_some() && !effect.is_action() {
            return Err(format!("a {} rule cannot have recipients", raw.effect));
        }
        if when.recipients.is_some() && verbs.iter().any(|v| *v != Verb::Draft) {
            // Only a draft has recipients. Such a rule could never match another verb.
            return Err("a rule with recipients can have only the verb draft".into());
        }
        Ok(RuleBody {
            name,
            effect,
            verbs,
            when,
        })
    }
}

fn check_when(raw: RawWhen) -> Result<When, String> {
    fn one<T>(
        v: Option<String>,
        what: &str,
        f: fn(&str) -> Option<T>,
    ) -> Result<Option<T>, String> {
        v.map(|s| f(&s).ok_or_else(|| format!("{what} \"{s}\" is not known")))
            .transpose()
    }
    let when = When {
        form: one(raw.form, "form", Form::from_name)?,
        sender: raw.sender.map(check_sender).transpose()?,
        sender_kind: one(raw.sender_kind, "sender_kind", SenderKind::from_name)?,
        label: match raw.label {
            Some(l) if l.trim().is_empty() => return Err("label is empty".into()),
            l => l,
        },
        record_type: one(raw.record_type, "record_type", RecordType::from_name)?,
        commitment_kind: one(
            raw.commitment_kind,
            "commitment_kind",
            CommitmentKind::from_name,
        )?,
        author: one(raw.author, "author", Author::from_name)?,
        older_than_days: raw
            .older_than_days
            .map(|d| {
                u32::try_from(d).map_err(|_| format!("older_than_days {d} is not a number of days"))
            })
            .transpose()?,
        recipients: one(raw.recipients, "recipients", Recipients::from_name)?,
    };
    if when == When::default() {
        // An empty `when` matches each message. A person must write that wish
        // as a condition, so that no rule is wide by accident.
        return Err("when has no condition".into());
    }
    Ok(when)
}

/// Checks `name@domain` or `@domain`, and gives it in lower case.
pub(crate) fn check_sender(s: String) -> Result<String, String> {
    let lower = s.trim().to_lowercase();
    let ok = match lower.split_once('@') {
        Some((local, domain)) => {
            !domain.is_empty()
                && !domain.contains('@')
                && !local.chars().any(char::is_whitespace)
                && !domain.chars().any(char::is_whitespace)
        }
        None => false,
    };
    if ok {
        Ok(lower)
    } else {
        Err(format!("sender \"{s}\" is not an address or an @domain"))
    }
}

/// The line, from 1, of a byte offset in the text.
fn line_of(text: &str, offset: usize) -> usize {
    let end = offset.min(text.len());
    text.as_bytes()[..end]
        .iter()
        .filter(|&&b| b == b'\n')
        .count()
        + 1
}

/// The line of the first top-level key `key`, or 0.
fn find_line(text: &str, key: &str) -> usize {
    text.lines()
        .position(|l| {
            l.trim_start()
                .strip_prefix(key)
                .is_some_and(|rest| rest.trim_start().starts_with('='))
        })
        .map_or(0, |i| i + 1)
}

#[cfg(test)]
mod tests;
