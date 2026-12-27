//! Notices by rule (card R5-08, `docs/specs/2026-11-16-notices.md`): one
//! notice for each new mail that a `notify` rule of the active policy
//! matches. Job notices (`docs/specs/2026-11-25-job-notices.md`): one
//! notice for each move of a job to `needs_you`, which a trigger of the
//! store adds in the transaction of the move. The engine shows each new
//! notice in the system, and the web client shows each notice that is open.

use iris_store::{Kind, Result, Store};
use rusqlite::{params, Connection, OptionalExtension};

/// A mail is new for one hour after its fetch.
pub const WINDOW_MS: i64 = 3_600_000;

/// A mail that the understanding reads late is a candidate up to this time
/// after its fetch. After that, the interrupt comes too late to help.
pub const LATE_MS: i64 = 24 * WINDOW_MS;

/// When a model is set and can read the mail (`iris_store::model_can_read!`),
/// the mail waits up to this time after its fetch for understanding, so that
/// a `phishing` mark that only the model finds can stop the notice first
/// (issue #321). A mail that the model cannot read does not wait. After the
/// wait, the notice shows [`UNCHECKED_TITLE`] and [`UNCHECKED_TEXT`], not
/// the words of the mail (issue #1045).
pub const MODEL_WAIT_MS: i64 = 5 * 60_000;

/// The title of a notice of a mail that the model did not read, while a
/// model is set ([`checked_sql`]). Mail that a fixed rule completes never
/// gets a model read, so the words do not promise one (issue #1163).
pub const UNCHECKED_TITLE: &str = "Mail not checked by the model";
/// The text of a notice of a mail that the model did not read.
pub const UNCHECKED_TEXT: &str = "Open Iris to see the sender and the subject.";
/// The title of a notice of a sign-in code that the model did not read, when
/// the provider proved the domain of the sender ([`code_domain_sql`]). The
/// text is [`code_text`].
pub const CODE_TITLE: &str = "Sign-in code";

/// The most characters of the title and of the text of a notice.
pub const WORDS_MAX: usize = 200;

/// The most notices that [`list`] gives, and the default page of the API.
pub const LIST_MAX: i64 = 50;

/// One notice: a rule notice (a mail and a rule) or a job notice (a job).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Notice {
    pub id: i64,
    /// The mail of a rule notice.
    pub message_id: Option<i64>,
    /// The rule of a rule notice.
    pub rule: Option<u32>,
    /// The job of a job notice.
    pub job_id: Option<i64>,
    /// The name of the rule, or `Job due` or `Job question`.
    pub rule_name: String,
    /// The sender, or `j-<n>`, one line.
    pub title: String,
    /// The subject, or the goal of the job, one line.
    pub text: String,
    /// Milliseconds since 1970-01-01 UTC.
    pub created_at: i64,
    /// False for a rule notice whose mail is not checked now
    /// ([`checked_sql`], issues #1045, #1163): `title` and `text` are then
    /// words of Iris ([`UNCHECKED_TITLE`] and [`UNCHECKED_TEXT`], or
    /// [`CODE_TITLE`] and [`code_text`]), and each output that adds
    /// words of the mail to the notice (a sender, a subject) must leave them
    /// out. True for a job notice.
    pub checked: bool,
}

/// Adds a notice for each new mail that a `notify` rule of the active
/// policy matches, at the time `now_ms`, and gives the new notices. A mail
/// is a candidate when it came into the mirror, or the understanding wrote
/// its items, [`WINDOW_MS`] or less before `now_ms`, so that a rule on a form
/// waits for the model, up to [`LATE_MS`] after the fetch. Its date must be at most [`WINDOW_MS`] before the
/// fetch, so that the old mail of a sync gives no notice. A mail with no `body` row waits: the
/// hostile check writes with the body. A mail with a `link_check` row waits
/// too: its link check did not run yet (migration 20). When a model is set,
/// a mail that understanding did not read yet waits up to [`MODEL_WAIT_MS`]
/// after its fetch, for a model `phishing` mark, while the model can read
/// it (`iris_store::model_can_read!`). The notice of a mail whose
/// understanding did not finish shows no words of the mail, until it
/// finishes ([`checked_sql`], [`shown_words`]). A mail that the person is done with, because
/// a watch had it first, gives no notice. Each guard reads the store in the
/// transaction that writes the notice. A notice keeps the rule and the
/// policy version of its time.
pub fn refresh(store: &Store, now_ms: i64) -> Result<Vec<Notice>> {
    store.write(|tx| {
        let active = crate::active(tx)?;
        let Some(version) = active.version else {
            return Ok(Vec::new());
        };
        if !active
            .policy
            .rules
            .iter()
            .any(|r| r.effect == crate::Effect::Notify)
        {
            return Ok(Vec::new());
        }
        let ids: Vec<i64> = tx
            .prepare(concat!(
                "SELECT m.id FROM message m
                 WHERE (m.fetched_at >= ?1 OR (m.understood_at >= ?1 AND m.fetched_at >= ?3))
                   AND m.gone_at IS NULL
                   AND m.internal_date >= m.fetched_at - ?2
                   AND EXISTS (SELECT 1 FROM body b WHERE b.message_id = m.id)
                   AND NOT ", iris_store::may_be_hostile!(), "
                   AND NOT ", iris_store::hostile_mail!(), "
                   AND NOT EXISTS (SELECT 1 FROM notice n WHERE n.message_id = m.id)
                   AND NOT EXISTS (SELECT 1 FROM mail_done d WHERE d.message_id = m.id)
                   AND NOT EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
                       WHERE ml.message_id = m.id AND l.provider_id IN ('SPAM', 'TRASH'))
                   AND NOT ", iris_store::draft_or_copy!("m"), "
                   AND (m.understood_at IS NOT NULL
                        OR NOT EXISTS (SELECT 1 FROM model_setting)
                        OR m.fetched_at <= ?4
                        OR NOT ", iris_store::model_can_read!("?5"), ")
                 ORDER BY m.id",
            ))?
            .query_map(
                params![
                    now_ms - WINDOW_MS,
                    WINDOW_MS,
                    now_ms - LATE_MS,
                    now_ms - MODEL_WAIT_MS,
                    now_ms
                ],
                |r| r.get(0),
            )?
            .collect::<rusqlite::Result<_>>()?;
        let now = now_ms.div_euclid(1000);
        let mut out = Vec::new();
        for id in ids {
            let Some(f) = crate::facts(tx, id, now)? else {
                continue;
            };
            let Some(rule) = active.policy.notice(&f.message(), now) else {
                continue;
            };
            let rule_name = active
                .policy
                .rules
                .iter()
                .find(|r| r.id == rule)
                .map_or(String::new(), |r| r.name.clone());
            // The row keeps the words of the mail. Each read shows them only
            // while the mail is checked ([`shown_words`]).
            let (title, text) = words(tx, id)?;
            let added = tx.execute(
                "INSERT INTO notice(message_id, rule, rule_name, policy_version, title, text, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT(message_id) DO NOTHING",
                params![id, rule, rule_name, version, title, text, now_ms],
            )?;
            if added > 0 {
                out.extend(select(tx, "WHERE id = ?1", [tx.last_insert_rowid()])?);
            }
        }
        Ok(out)
    })
}

/// The SQL condition "the notice of the message with the row ID `id` (an
/// SQL term) can show the words of the mail": no model is set, or the
/// model read the mail (`iris_store::model_read!`). [`shown_words`]
/// reads it. Mail that a fixed rule completes, or whose
/// sender is a declined stranger, gets no model `phishing` check (spec 1
/// section 7.3, decision D29), so its notice shows no words of the mail
/// while a model is set (issue #1163).
///
/// A notice whose message row is gone shows its words: before the content
/// cleanup deletes the row of gone mail, it marks done each open notice of
/// such mail that the model did not read, with or without a model set
/// (`Store::clean_gone`, issue #1168).
fn checked_sql(id: &str) -> String {
    format!(
        "(NOT EXISTS (SELECT 1 FROM model_setting)
          OR NOT EXISTS (SELECT 1 FROM message cm WHERE cm.id = {id} AND NOT {}))",
        iris_store::model_read!("cm")
    )
}

/// The SQL term "the domain of the sender, if the message with the row ID
/// `id` (an SQL term) is a sign-in code whose sender the provider proved",
/// else NULL (issue #1179). All of these are true:
///
/// - The fixed rule `code` completed the mail.
/// - The sender is of the kind `service` now.
/// - A DKIM signature of the domain of the `From` address, or of a parent
///   domain of it, passes. `header.auth` holds only the results of the
///   provider, so mail of a provider with no trusted results gives NULL.
/// - The domain has only letters, digits, `.` and `-`.
///
/// So the notice can name the domain, with no text that the sender wrote.
fn code_domain_sql(id: &str) -> String {
    // `rtrim` with all characters of the address except `@` leaves the part
    // to the last `@`.
    format!(
        "(SELECT a.domain FROM
            (SELECT h.auth AS auth, lower(substr(h.from_addr,
                    length(rtrim(h.from_addr, replace(h.from_addr, '@', ''))) + 1)) AS domain
               FROM message cm JOIN header h ON h.message_id = cm.id
               JOIN sender cs ON cs.address = h.from_addr AND cs.kind = 'service'
              WHERE cm.id = {id} AND cm.understood_at IS NOT NULL
                AND cm.fixed_rules = '[\"code\"]' AND instr(h.from_addr, '@') > 0) a
          WHERE a.domain != '' AND a.domain NOT GLOB '*[^a-z0-9.-]*'
            AND EXISTS (SELECT 1 FROM
                 (SELECT lower(json_extract(k.value, '$[0]')) AS signer,
                         json_extract(k.value, '$[1]') AS result
                    FROM json_each(a.auth, '$.dkim') k) d
                WHERE d.result = 'pass' AND d.signer != ''
                  AND (d.signer = a.domain
                       OR substr(a.domain, -length(d.signer) - 1) = '.' || d.signer)))"
    )
}

/// The text of a notice with the title [`CODE_TITLE`].
pub fn code_text(domain: &str) -> String {
    line(&format!("From {domain}. Open Iris to see the code."))
}

/// The sender and the subject of a message, one line each.
fn words(tx: &Connection, id: i64) -> Result<(String, String)> {
    let (name, addr, subject): (Option<String>, Option<String>, Option<String>) = tx
        .query_row(
            "SELECT h.from_name, h.from_addr, coalesce(h.subject, b.subject)
             FROM message m LEFT JOIN header h ON h.message_id = m.id
             LEFT JOIN body b ON b.message_id = m.id WHERE m.id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .unwrap_or_default();
    let pick = |v: Option<String>| v.map(|s| line(&s)).filter(|s| !s.is_empty());
    let title = pick(name)
        .or_else(|| pick(addr))
        .unwrap_or_else(|| "Unknown sender".into());
    let text = pick(subject).unwrap_or_else(|| "(No subject)".into());
    Ok((title, text))
}

/// One line of at most [`WORDS_MAX`] characters: each control character and
/// each run of white space becomes one space.
pub fn line(s: &str) -> String {
    let one = one_line(s);
    if one.chars().count() <= WORDS_MAX {
        one
    } else {
        one.chars().take(WORDS_MAX - 3).collect::<String>() + "..."
    }
}

/// One line with no cut: each control character and each run of white
/// space becomes one space.
pub fn one_line(s: &str) -> String {
    s.split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// The SQL condition "a read can show the notice, done or not": its mail is not
/// hostile mail now, and a job notice is for the newest event of its job (an
/// answer, a wait or an end closes it with no write). A mark that came after the notice (a model `phishing`
/// mark, a `hostile` sender, the label `SPAM`, a pending link check) hides
/// the notice, so a notice never points to phishing (decision D33). The
/// content cleanup of gone mail marks such a notice done before it deletes
/// the evidence (`Store::clean_gone`).
macro_rules! shown {
    () => {
        concat!(
            "NOT EXISTS (SELECT 1 FROM message m WHERE m.id = notice.message_id AND (",
            iris_store::hostile_mail!(),
            " OR ",
            iris_store::may_be_hostile!(),
            ")) AND (notice.job_event_id IS NULL OR notice.job_event_id = \
     (SELECT max(e.id) FROM job_event e WHERE e.job_id = notice.job_id))"
        )
    };
}

/// The SQL condition "the notice is open": not done, and `shown!`. Each
/// list of notices and the system notice ([`is_open`]) use it.
pub const OPEN: &str = concat!("done_at IS NULL AND ", shown!());

/// The SQL condition of [`get`] and [`reopen`]: `shown!`, and a notice that is
/// done still has the row of its mail. Without the row, Iris cannot say if the
/// model read the mail ([`checked_sql`]), so the words stay hidden.
const KNOWN: &str = concat!(
    shown!(),
    " AND (done_at IS NULL OR notice.message_id IS NULL
           OR EXISTS (SELECT 1 FROM message k WHERE k.id = notice.message_id))"
);

/// The SQL condition "the notice interrupts": a rule notice, or a job
/// notice of a move by the engine (`Job due`). A question of an agent
/// (`Job question`) waits in the list with no system notice: Iris interrupts
/// only by a rule of the person or on the due date of a job (`PRODUCT.md`).
/// The term reads `by` of the event, not the name, because a rule name is
/// text of the person.
const INTERRUPTS: &str = "(notice.job_event_id IS NULL OR EXISTS (SELECT 1 FROM job_event e \
     WHERE e.id = notice.job_event_id AND e.by = 'engine'))";

/// The notice `id` as a read shows it now, or `None` if it is not open
/// ([`OPEN`]). The engine reads it again just before it shows a system
/// notice, because a notice can wait in the queue while the mail becomes
/// hostile, or while its check changes (issue #1045): the show uses the
/// words of this read.
pub fn get_open(conn: &Connection, id: i64) -> Result<Option<Notice>> {
    Ok(select(conn, &format!("WHERE id = ?1 AND {OPEN}"), [id])?.pop())
}

/// True while notice `id` is open ([`OPEN`]).
pub fn is_open(conn: &Connection, id: i64) -> Result<bool> {
    Ok(conn.query_row(
        &format!("SELECT EXISTS (SELECT 1 FROM notice WHERE id = ?1 AND {OPEN})"),
        [id],
        |r| r.get(0),
    )?)
}

/// The notice `id` as a read shows it now, and true when it is done. `None` if
/// no notice has the ID, or if Iris does not show it ([`KNOWN`]).
pub fn get(conn: &Connection, id: i64) -> Result<Option<(Notice, bool)>> {
    let Some(n) = select(conn, &format!("WHERE id = ?1 AND {KNOWN}"), [id])?.pop() else {
        return Ok(None);
    };
    let done = conn.query_row(
        "SELECT done_at IS NOT NULL FROM notice WHERE id = ?1",
        [id],
        |r| r.get(0),
    )?;
    Ok(Some((n, done)))
}

/// The notices that are open, newest first, at most [`LIST_MAX`].
pub fn list(conn: &Connection) -> Result<Vec<Notice>> {
    select(
        conn,
        &format!("WHERE {OPEN} ORDER BY id DESC LIMIT ?1"),
        params![LIST_MAX],
    )
}

/// One page of the notices that are open, newest first: at most `limit` with
/// a row ID smaller than `before`.
pub fn before(conn: &Connection, before: i64, limit: i64) -> Result<Vec<Notice>> {
    select(
        conn,
        &format!("WHERE {OPEN} AND id < ?1 ORDER BY id DESC LIMIT ?2"),
        params![before, limit],
    )
}

/// The notices that are open and interrupt ([`INTERRUPTS`]) with a row ID
/// larger than `after`, oldest first, at most `limit` (the system notices of
/// the Mac app, `docs/specs/2026-11-17-mac-app.md`).
pub fn after(conn: &Connection, after: i64, limit: i64) -> Result<Vec<Notice>> {
    select(
        conn,
        &format!("WHERE {OPEN} AND {INTERRUPTS} AND id > ?1 ORDER BY id LIMIT ?2"),
        params![after, limit],
    )
}

/// The open job notices that interrupt (`Job due`) with a row ID larger
/// than `after`, oldest first, at most [`LIST_MAX`]: the engine reads the new
/// ones each turn for the system notice.
pub fn jobs_after(conn: &Connection, after: i64) -> Result<Vec<Notice>> {
    select(
        conn,
        &format!(
            "WHERE {OPEN} AND {INTERRUPTS} AND job_event_id IS NOT NULL AND id > ?1 ORDER BY id LIMIT ?2"
        ),
        params![after, LIST_MAX],
    )
}

/// The count of notices that are open, and the largest row ID of all
/// notices (0 with no notice).
pub fn counts(conn: &Connection) -> Result<(i64, i64)> {
    Ok(conn.query_row(
        &format!("SELECT count(*) FILTER (WHERE {OPEN}), coalesce(max(id), 0) FROM notice"),
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

/// The columns of the title and the text that a read of the notices shows: the words of
/// the row while the mail of a rule notice is [`checked_sql`] now, else the
/// words of Iris: [`CODE_TITLE`] and [`code_text`] with a
/// [`code_domain_sql`], or [`UNCHECKED_TITLE`] and [`UNCHECKED_TEXT`]. The check runs at each read,
/// so a model that is set after the notice, or a notice from before
/// issue #1045, shows no words of a mail whose understanding did not finish.
/// A job notice shows its words.
fn shown_words() -> String {
    format!(
        "(notice.message_id IS NULL OR {}), title, text, {}",
        checked_sql("notice.message_id"),
        code_domain_sql("notice.message_id")
    )
}

fn select(conn: &Connection, rest: &str, p: impl rusqlite::Params) -> Result<Vec<Notice>> {
    let rows = conn
        .prepare(&format!(
            "SELECT id, message_id, rule, job_id, rule_name, {}, created_at FROM notice {rest}",
            shown_words()
        ))?
        .query_map(p, |r| {
            let job_id: Option<i64> = r.get(3)?;
            // The goal of a job is the words of the person: one line here,
            // with no cut (the store keeps at most 2,000 characters). The
            // system notice cuts its own text.
            let one = |s: String| if job_id.is_some() { one_line(&s) } else { s };
            let checked: bool = r.get(5)?;
            let (title, text) = if checked {
                (one(r.get(6)?), one(r.get(7)?))
            } else if let Some(domain) = r.get::<_, Option<String>>(8)? {
                (CODE_TITLE.to_string(), code_text(&domain))
            } else {
                (UNCHECKED_TITLE.to_string(), UNCHECKED_TEXT.to_string())
            };
            Ok(Notice {
                id: r.get(0)?,
                message_id: r.get(1)?,
                rule: r.get(2)?,
                job_id,
                rule_name: r.get(4)?,
                title,
                text,
                created_at: r.get(9)?,
                checked,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

/// Marks notice `id` done at `now_ms`. When it is about a mail, the person is done with
/// this mail: each watch that has it ends too (`iris_store::end_mail`). Gives what this
/// call ended. That is nothing for a notice that was done already: it stays as it is, and
/// its "done" is not a step to take back here. `None` if no notice has the ID.
pub fn done(store: &Store, id: i64, now_ms: i64) -> Result<Option<Vec<(Kind, i64)>>> {
    store.write(|tx| {
        let Some((mail, open)) = tx
            .query_row(
                "SELECT message_id, done_at IS NULL FROM notice WHERE id = ?1",
                [id],
                |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, bool>(1)?)),
            )
            .optional()?
        else {
            return Ok(None);
        };
        Ok(Some(match mail {
            _ if !open => Vec::new(),
            Some(mail) => iris_store::end_mail(tx, mail, now_ms)?,
            None => {
                tx.execute("UPDATE notice SET done_at = ?2 WHERE id = ?1", [id, now_ms])?;
                vec![(Kind::Notice, id)]
            }
        }))
    })
}

/// Takes back [`done`]: the notice `id` is open again, and so is each watch that ended with
/// it. False if [`get`] does not show it. A notice that is open stays as it is. An
/// `Error::Watch` when more than 100 watches would wait (`iris_store::reopen_mail`).
pub fn reopen(store: &Store, id: i64) -> Result<bool> {
    store.write(|tx| {
        let Some(was) = tx
            .query_row(
                &format!("SELECT message_id, done_at FROM notice WHERE id = ?1 AND {KNOWN}"),
                [id],
                |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, Option<i64>>(1)?)),
            )
            .optional()?
        else {
            return Ok(false);
        };
        if let (Some(mail), Some(at)) = was {
            iris_store::reopen_mail(tx, mail, at)?;
        }
        tx.execute("UPDATE notice SET done_at = NULL WHERE id = ?1", [id])?;
        Ok(true)
    })
}
