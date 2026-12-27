//! The search text of `iris search` (specification 1, section 5.6).
//!
//! The text has words, phrases in quotes, and the filters `from:`, `to:`,
//! `after:`, `before:`, `label:` and `form:`. A filter value can be in quotes:
//! `from:"Ana Lee"`. Each word and phrase must be in the message. The
//! filters become SQL conditions with bound values. Each word and phrase
//! becomes one FTS5 string in quotes, so no text of a person or an agent can
//! be an FTS5 operator.

use std::collections::BTreeSet;

use rusqlite::types::Value;
use rusqlite::Connection;

use crate::{index_tokens, Error, Result};

const FILTERS: [&str; 6] = ["from", "to", "after", "before", "label", "form"];
const FORMS: [&str; 5] = ["commitment", "conversation", "record", "feed", "signal"];

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Filter {
    From(String),
    To(String),
    After(i64),
    Before(i64),
    Label(String),
    Form(String),
}

/// A parsed search.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Query {
    /// Words and phrases, as the person wrote them.
    pub(crate) terms: Vec<String>,
    filters: Vec<Filter>,
    /// The last term is the start of a word: see [`Query::parse_open`].
    pub(crate) open: bool,
}

/// What a search looks for, without the way in which a person wrote it: two
/// searches with the same key find the same messages. A message must have
/// each phrase and pass each filter, so their order and a second copy do not
/// count. The words are those of the index, so capital letters, accents and
/// marks do not count there. The filters compare as [`Query::run`] does: only
/// the capital letters A to Z of a name do not count, and a label counts as it
/// is, because it can be an ID of the provider.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
pub(crate) struct Key {
    phrases: BTreeSet<Vec<String>>,
    filters: BTreeSet<Filter>,
}

impl Query {
    /// Each word finds only the same word.
    pub fn parse(text: &str) -> Result<Query> {
        Ok(Query {
            open: false,
            ..Query::parse_open(text)?
        })
    }

    /// What this search looks for, to compare it with another one.
    pub(crate) fn key(&self, c: &Connection) -> Result<Key> {
        let mut key = Key::default();
        for term in &self.terms {
            let words: Vec<String> = index_tokens(c, term)?.into_iter().map(|t| t.word).collect();
            key.phrases.insert(words);
        }
        // The index ignores a term with marks only, but not when it is alone.
        if key.phrases.len() > 1 {
            key.phrases.remove(&Vec::new());
        }
        for filter in &self.filters {
            key.filters.insert(match filter {
                Filter::From(v) => Filter::From(v.to_ascii_lowercase()),
                Filter::To(v) => Filter::To(v.to_ascii_lowercase()),
                other => other.clone(),
            });
        }
        Ok(key)
    }

    /// [`Query::parse`] for a text that the person still types: a text that
    /// ends with a letter or a digit of a word also finds the longer words
    /// that start with it. All other text at the end, such as a space or a
    /// quote, ends the word. A phrase in quotes and a filter value are never
    /// open.
    pub fn parse_open(text: &str) -> Result<Query> {
        // SQLite ends the text of an FTS5 query at a NUL. Here it is a space.
        let text = text.replace('\0', " ");
        let mut q = Query::default();
        let mut rest = text.trim_start();
        while !rest.is_empty() {
            let filter = FILTERS.iter().find_map(|n| {
                let tail = rest.strip_prefix(n)?.strip_prefix(':')?;
                Some((*n, tail))
            });
            let Some((name, tail)) = filter else {
                // A word, a phrase, or a word with an unknown filter name.
                let (token, quoted, tail) = next_token(rest);
                q.open = !quoted && tail.is_empty() && token.ends_with(in_word);
                rest = tail.trim_start();
                q.terms.push(token);
                continue;
            };
            let (value, _, tail) = next_token(tail);
            q.open = false;
            rest = tail.trim_start();
            if value.is_empty() {
                return Err(Error::Query(format!("the filter {name}: has no value")));
            }
            q.filters.push(match name {
                "from" => Filter::From(value),
                "to" => Filter::To(value),
                "after" => Filter::After(day_ms(&value)?),
                "before" => Filter::Before(day_ms(&value)?),
                "label" => Filter::Label(value),
                _ => {
                    let form = value.to_ascii_lowercase();
                    if !FORMS.contains(&form.as_str()) {
                        return Err(Error::Query(format!(
                            "form: takes one of {}",
                            FORMS.join(", ")
                        )));
                    }
                    Filter::Form(form)
                }
            });
        }
        Ok(q)
    }

    /// The FTS5 query: each term as one string in quotes. An FTS5 string ends
    /// at a `"`, and `""` is a `"` inside the string. A `*` after the last
    /// string (outside the quotes) finds each word that starts with it.
    fn fts(&self) -> Option<String> {
        let mut parts: Vec<String> = self
            .terms
            .iter()
            .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
            .collect();
        if self.open {
            if let Some(last) = parts.last_mut() {
                last.push('*');
            }
        }
        (!parts.is_empty()).then(|| parts.join(" "))
    }

    /// The words as an FTS5 query for the search of the things and the jobs
    /// (`thing_fts` and `job_fts`), with the rules of the mail search. `None`
    /// when the search has no words, and when it has a filter: a filter is about
    /// a mail, and a thing has no sender, no date of arrival and no label.
    pub fn words(&self) -> Option<String> {
        self.filters.is_empty().then(|| self.fts()).flatten()
    }

    /// The row IDs of the messages that match and are not gone, newest first,
    /// at most `limit`.
    pub fn run(&self, conn: &Connection, limit: u32) -> Result<Vec<i64>> {
        self.run_with(conn, limit, None)
    }

    /// [`Query::run`] for a job session: over the granted `messages` only,
    /// and `form:` counts only the granted `items`. A session decides each
    /// match only from what its workspace holds, so `label:` is refused: a
    /// workspace holds no labels. The IDs go in as JSON arrays, so the
    /// query has one bound value for each set of IDs.
    pub fn run_granted(
        &self,
        conn: &Connection,
        limit: u32,
        messages: &std::collections::BTreeSet<i64>,
        items: &std::collections::BTreeSet<i64>,
    ) -> Result<Vec<i64>> {
        self.check_granted()?;
        self.run_with(conn, limit, Some((messages, items)))
    }

    /// Refuse a query that a job session cannot run: `label:`, because a
    /// workspace holds no labels.
    pub fn check_granted(&self) -> Result<()> {
        if self.filters.iter().any(|f| matches!(f, Filter::Label(_))) {
            return Err(Error::Query(
                "label: is not a filter of a job session: a workspace holds no labels".into(),
            ));
        }
        Ok(())
    }

    fn run_with(
        &self,
        conn: &Connection,
        limit: u32,
        grant: Option<(
            &std::collections::BTreeSet<i64>,
            &std::collections::BTreeSet<i64>,
        )>,
    ) -> Result<Vec<i64>> {
        let json = |ids: &std::collections::BTreeSet<i64>| -> Value {
            let list: Vec<String> = ids.iter().map(i64::to_string).collect();
            format!("[{}]", list.join(",")).into()
        };
        let (mut sql, mut args) = self.select(grant.map(|(_, items)| json(items)));
        if let Some((messages, _)) = grant {
            args.push(json(messages));
            sql.push_str(&format!(
                " AND m.id IN (SELECT value FROM json_each(?{}))",
                args.len()
            ));
        }
        sql.push_str(" ORDER BY m.internal_date DESC, m.id DESC LIMIT ");
        sql.push_str(&limit.to_string());
        let mut st = conn.prepare(&sql)?;
        let rows = st.query_map(rusqlite::params_from_iter(args), |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The first message that matches and arrived for a watch (card R5-07):
    /// a row ID above `after`, a date from `since`, clean text and no
    /// `link_check` row (so the hostile checks ran), and mail that you got
    /// (`not_received!` in `lib.rs`: not hostile, no label `SENT`, not a
    /// draft or a copy).
    /// It passes over each mail that gave a notice already (`watch_mail`), for
    /// this search or for another one. Only while a watch for another search still
    /// has that mail, this watch gets it too: the two are one notice. A mail whose rule
    /// notice the person is done with is over too.
    /// The lowest row ID is the first arrival.
    pub(crate) fn first_arrival(
        &self,
        conn: &Connection,
        watch: i64,
        after: i64,
        since: i64,
    ) -> Result<Option<i64>> {
        let (mut sql, mut args) = self.select(None);
        args.push(after.into());
        args.push(since.into());
        args.push(watch.into());
        let (a, s, w) = (args.len() - 2, args.len() - 1, args.len());
        sql.push_str(&format!(
            " AND m.id > ?{a} AND m.internal_date >= ?{s}
              AND EXISTS (SELECT 1 FROM body b WHERE b.message_id = m.id)
              AND NOT {not_received}
              AND NOT EXISTS (SELECT 1 FROM watch_mail k WHERE k.message_id = m.id
                AND (k.search = (SELECT search FROM watch WHERE id = ?{w})
                     OR NOT EXISTS (SELECT 1 FROM watch o
                                     WHERE o.message_id = m.id AND o.removed_at IS NULL)))
              AND NOT EXISTS (SELECT 1 FROM notice n
                               WHERE n.message_id = m.id AND n.done_at IS NOT NULL)
             ORDER BY m.id LIMIT 1",
            not_received = not_received!(),
        ));
        let mut st = conn.prepare(&sql)?;
        let mut rows = st.query_map(rusqlite::params_from_iter(args), |r| r.get(0))?;
        Ok(rows.next().transpose()?)
    }

    /// The SELECT of the matching messages that are not gone, with its bound
    /// values `?1` to `?n`. With `items` (a JSON array of item IDs), `form:`
    /// counts only those items.
    fn select(&self, items: Option<Value>) -> (String, Vec<Value>) {
        let mut sql = String::from("SELECT m.id FROM message m WHERE m.gone_at IS NULL");
        let mut args: Vec<Value> = Vec::new();
        let mut arg = |sql: &mut String, cond: &str, v: Value| {
            args.push(v);
            sql.push_str(&cond.replace('?', &format!("?{}", args.len())));
        };
        if let Some(fts) = self.fts() {
            arg(
                &mut sql,
                " AND m.id IN (SELECT rowid FROM message_fts WHERE message_fts MATCH ?)",
                fts.into(),
            );
        }
        for f in &self.filters {
            match f {
                Filter::From(v) => arg(
                    &mut sql,
                    " AND m.id IN (SELECT message_id FROM header
                       WHERE from_addr LIKE ? ESCAPE '\\' OR from_name LIKE ? ESCAPE '\\')",
                    like(v),
                ),
                Filter::To(v) => arg(
                    &mut sql,
                    " AND m.id IN (SELECT message_id FROM header
                       WHERE to_addrs LIKE ? ESCAPE '\\' OR cc_addrs LIKE ? ESCAPE '\\')",
                    like(v),
                ),
                Filter::After(ms) => arg(&mut sql, " AND m.internal_date >= ?", (*ms).into()),
                Filter::Before(ms) => arg(&mut sql, " AND m.internal_date < ?", (*ms).into()),
                Filter::Label(v) => arg(
                    &mut sql,
                    " AND EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
                       WHERE ml.message_id = m.id AND (iris_same_name(l.name, ?) OR l.provider_id = ?))",
                    v.clone().into(),
                ),
                Filter::Form(v) => {
                    arg(
                        &mut sql,
                        " AND EXISTS (SELECT 1 FROM item_source s JOIN item i ON i.id = s.item_id
                           WHERE s.message_id = m.id AND i.form = ?",
                        v.clone().into(),
                    );
                    if let Some(items) = &items {
                        arg(
                            &mut sql,
                            " AND i.id IN (SELECT value FROM json_each(?))",
                            items.clone(),
                        );
                    }
                    sql.push(')');
                }
            }
        }
        (sql, args)
    }
}

/// A LIKE pattern for "contains `v`". LIKE ignores the case of ASCII letters.
fn like(v: &str) -> Value {
    let esc = v
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{esc}%").into()
}

/// A character of a word: a letter, a digit, or an accent that stands after
/// its letter (`e` and U+0301).
fn in_word(c: char) -> bool {
    c.is_alphanumeric() || ('\u{300}'..='\u{36f}').contains(&c)
}

/// Take one token: a string in quotes (the quotes removed), or the text up
/// to the next space. Gives the token, if it was in quotes, and the rest.
fn next_token(text: &str) -> (String, bool, &str) {
    if let Some(inner) = text.strip_prefix('"') {
        // A quote with no end runs to the end of the text.
        let end = inner.find('"').unwrap_or(inner.len());
        let tail = inner.get(end + 1..).unwrap_or("");
        return (inner[..end].to_string(), true, tail);
    }
    let end = text.find(char::is_whitespace).unwrap_or(text.len());
    (text[..end].to_string(), false, &text[end..])
}

/// The start of a day `YYYY-MM-DD`, UTC, in milliseconds since the Unix epoch.
pub fn day_ms(text: &str) -> Result<i64> {
    let bad = || Error::Query(format!("{text} is not a date in the form YYYY-MM-DD"));
    let parts: Vec<&str> = text.split('-').collect();
    let [y, m, d] = parts[..] else {
        return Err(bad());
    };
    if y.len() != 4 || m.len() != 2 || d.len() != 2 {
        return Err(bad());
    }
    let num = |s: &str| {
        s.parse::<i64>()
            .ok()
            .filter(|_| s.bytes().all(|b| b.is_ascii_digit()))
    };
    let (y, m, d) = (
        num(y).ok_or_else(bad)?,
        num(m).ok_or_else(bad)?,
        num(d).ok_or_else(bad)?,
    );
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let days_in = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if !(1..=12).contains(&m) || d < 1 || d > days_in[(m - 1) as usize] {
        return Err(bad());
    }
    // Days from the civil date, after Howard Hinnant's `days_from_civil`.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Ok((era * 146_097 + doe - 719_468) * 86_400_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The texts of one group are the same search, and each two groups are
    /// two searches.
    #[test]
    fn a_key_is_what_the_index_reads() {
        let groups: [&[&str]; 18] = [
            &[
                "visa decision",
                " VISA\tDecision visa ",
                "\"visa\"decision",
                "visa, decision!",
            ],
            &[
                "\"visa decision\"",
                "visa-decision",
                "\"Visa  decision",
                "visa.decision",
            ],
            &["\"decision visa\""],
            &[
                "\u{e9}mile",
                "\u{c9}MILE",
                "emile",
                "e\u{301}mile",
                "(\u{c9}mile)",
            ],
            &["from:ana", "from:Ana from:\"ANA\"", "from:ana"],
            &["from:ana -", "from:ana , ;"],
            &["FROM:ana", "\"from ana\""],
            &["to:ana"],
            // LIKE ignores the case of A to Z only.
            &["from:\u{c9}mile", "from:\u{c9}MILE"],
            &["from:\u{e9}mile"],
            &["from:\"Ana Lee\"", "from:\"ana lee"],
            &["from:Ana Lee", "lee from:ana"],
            // A label can be an ID of the provider.
            &["visa label:Label_5", "label:\"Label_5\" VISA"],
            &["visa label:label_5"],
            &[
                "form:record after:2026-01-31",
                "after:2026-01-31 form:RECORD",
            ],
            &["form:record before:2026-01-31"],
            &["!", "\"\"", "- ,"],
            &[""],
        ];
        let c = Connection::open_in_memory().unwrap();
        let key = |text: &str| Query::parse(text).unwrap().key(&c).unwrap();
        for (i, group) in groups.iter().enumerate() {
            for text in *group {
                for (j, other) in groups.iter().enumerate() {
                    assert_eq!(key(text) == key(other[0]), i == j, "{text:?} {other:?}");
                }
            }
        }
    }

    #[test]
    fn parses_terms_and_filters() {
        let q = Query::parse(
            r#"invoice "due friday" from:"Ana Lee" to:bo label:INBOX form:Record after:2025-01-31"#,
        )
        .unwrap();
        assert_eq!(q.terms, ["invoice", "due friday"]);
        assert_eq!(
            q.filters,
            [
                Filter::From("Ana Lee".into()),
                Filter::To("bo".into()),
                Filter::Label("INBOX".into()),
                Filter::Form("record".into()),
                Filter::After(1_738_281_600_000),
            ]
        );
    }

    #[test]
    fn escapes_fts_operators() {
        let q = Query::parse(r#"a" OR b NEAR(c) * -d ^e x"y"#).unwrap();
        assert_eq!(
            q.fts().unwrap(),
            r#""a""" "OR" "b" "NEAR(c)" "*" "-d" "^e" "x""y""#
        );
        // An unknown filter name is a plain word.
        assert_eq!(Query::parse("subject:x").unwrap().terms, ["subject:x"]);
    }

    #[test]
    fn rejects_bad_filters() {
        for bad in [
            "from:",
            "from: x",
            "to:\"\"",
            "after:2025-13-01",
            "before:2025-02-29",
            "after:25-01-01",
            "after:2025-1-01",
            "form:email",
        ] {
            assert!(Query::parse(bad).is_err(), "{bad}");
        }
        assert!(Query::parse("before:2024-02-29").is_ok());
    }

    #[test]
    fn day_ms_matches_known_days() {
        assert_eq!(day_ms("1970-01-01").unwrap(), 0);
        assert_eq!(day_ms("2000-03-01").unwrap(), 951_868_800_000);
        assert_eq!(day_ms("2026-11-15").unwrap(), 1_794_700_800_000);
    }

    /// The date of a day number, after Howard Hinnant's `civil_from_days`.
    fn civil(days: i64) -> String {
        let z = days + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let y = yoe + era * 400 + i64::from(m <= 2);
        format!("{y:04}-{m:02}-{d:02}")
    }

    /// `day_ms` parses untrusted text (`iris wait --until`): each day of the
    /// years 1 to 9999 round-trips, and each other text either fails or is
    /// the text of the day that it gives.
    #[test]
    fn day_ms_property() {
        let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut next = || {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x
        };
        // 0001-01-01 is day -719162, 9999-12-31 is day 2932896.
        for days in [-719_162, 2_932_896, 0, 11_016] {
            assert_eq!(day_ms(&civil(days)).unwrap(), days * 86_400_000);
        }
        for _ in 0..20_000 {
            let days = (next() % 3_652_059) as i64 - 719_162;
            let text = civil(days);
            assert_eq!(day_ms(&text).unwrap(), days * 86_400_000, "{text}");
        }
        let alphabet = b"0123456789-+ x";
        for _ in 0..50_000 {
            let len = (next() % 12) as usize;
            let text: String = (0..len)
                .map(|_| alphabet[(next() % alphabet.len() as u64) as usize] as char)
                .collect();
            if let Ok(ms) = day_ms(&text) {
                assert_eq!(ms % 86_400_000, 0, "{text}");
                assert_eq!(civil(ms / 86_400_000), text, "{text}");
            }
        }
        for bad in [
            "2026-02-29",
            "2026-13-01",
            "2026-00-10",
            "2026-1-01",
            "+026-01-01",
            "2026-01-01 ",
        ] {
            assert!(day_ms(bad).is_err(), "{bad}");
        }
    }
}
