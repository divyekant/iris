//! A recipient that the person can have mistaken for another one (issue
//! 1261, docs/specs/2026-11-17-send-checks.md, section 5). Fixed rules, no
//! model.

use std::collections::{HashMap, HashSet};

use iris_compose::Content;
use iris_senders::{is_role, looks_like, sent_to};
use rusqlite::{Connection, OptionalExtension};

use crate::{
    flags::{recipients, Field, Mark},
    Result, ACTION_THREADS,
};

/// A recipient, and the address that it can stand for by mistake.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Alike {
    pub field: Field,
    /// The recipient, as the mail has it.
    pub address: String,
    /// The other address, in lower case. It gets no copy of the mail.
    pub like: String,
    /// True if you never wrote to the recipient. It then has the flag
    /// `new_recipient`. Else you did, and it is not in the conversation: it
    /// gives the flag `outside_thread`.
    pub new: bool,
}

impl Alike {
    /// The mark of the flag `outside_thread` on the recipient.
    pub fn mark(&self) -> Mark {
        Mark {
            flag: "outside_thread",
            field: self.field,
            range: 0..self.address.len(),
            source: None,
        }
    }
}

/// What the check knows of one recipient.
struct Open {
    new: bool,
    name: Option<String>,
    in_thread: bool,
    like: Option<String>,
}

/// Your addresses. The read goes through your sent mail, so it waits until two
/// addresses look like each other: most mails never need it.
#[derive(Default)]
struct Mine(Option<HashSet<String>>);

impl Mine {
    fn has(&mut self, c: &Connection, a: &str) -> rusqlite::Result<bool> {
        if self.0.is_none() {
            let mut all = HashSet::new();
            iris_talk::each_your_address(c, |a| {
                all.insert(a);
                true
            })?;
            self.0 = Some(all);
        }
        Ok(self.0.as_ref().is_some_and(|all| all.contains(a)))
    }
}

/// Each address that has `sent` evidence, one time, in order. Each step is one
/// read of the primary key, so the time follows the count of the addresses and
/// not the count of the mails. The evidence can be stale ([`sent_to`]).
const KNOWN: &str = "WITH RECURSIVE known(a) AS (
   SELECT min(address) FROM sender_evidence
   UNION ALL
   SELECT (SELECT min(address) FROM sender_evidence WHERE address > a)
   FROM known WHERE a IS NOT NULL)
 SELECT a FROM known WHERE a IS NOT NULL
   AND EXISTS (SELECT 1 FROM sender_evidence WHERE address = a AND rule = 'sent')";

/// Each recipient of `content` that looks like another address that gets no
/// copy of the mail:
/// - You never wrote to it, and it looks like an address that you wrote to,
///   or like an address of the conversation ([`looks_like`]), also when it is
///   in the conversation itself: a stranger with a similar address can write
///   into it.
/// - You wrote to it before, it is not in the conversation of `action`, and
///   an address of the conversation looks like it, has the same local part (no
///   role), or has a name with the same first word.
///
/// The conversation is each address in From, To or Cc of a live message of
/// the threads of `action`. It is wider than the one of `outside_marks`: the
/// person sees these addresses, and a warning on a reply to all would come too
/// often. A new mail has no conversation, so only the first rule applies.
///
/// An address of a mail can be anything. One that is not valid is never the
/// address that you meant.
///
/// Memory holds the recipients and one row, and your own addresses when a pair
/// looks alike. It never holds a list of the addresses.
pub fn alikes(c: &Connection, action: i64, account: &str, content: &Content) -> Result<Vec<Alike>> {
    let get: HashSet<String> = recipients(content)
        .map(|(_, a)| a.trim().to_ascii_lowercase())
        .collect();
    let mut open: HashMap<String, Open> = HashMap::new();
    for a in &get {
        if a.eq_ignore_ascii_case(account) {
            continue;
        }
        open.insert(
            a.clone(),
            Open {
                new: !sent_to(c, a)?,
                name: name(c, a)?,
                in_thread: false,
                like: None,
            },
        );
    }
    // An address of yours is never a mistake, and never the one that you meant.
    let mut mine = Mine::default();
    if open.is_empty() {
        return Ok(Vec::new());
    }
    let mut st = c.prepare_cached(&format!(
        "SELECT h.from_addr, h.to_addrs, h.cc_addrs
         FROM changeset_action a, message t JOIN header h ON h.message_id = t.id
         WHERE a.id = ?1 AND t.gone_at IS NULL AND t.thread_id IN ({ACTION_THREADS})
           -- The draft itself has the address that this checks.
           AND NOT {copy} AND {checked}
         ORDER BY t.internal_date DESC, t.id DESC",
        copy = iris_store::draft_or_copy!("t"),
        checked = iris_store::checked_header!("h", "t"),
    ))?;
    let mut rows = st.query([action])?;
    while let Some(r) = rows.next()? {
        for i in 0..3 {
            let Some(list) = r.get::<_, Option<String>>(i)? else {
                continue;
            };
            let mut error = None;
            iris_senders::head::each_address(&list, |k, _| {
                if let Some(o) = open.get_mut(&k) {
                    o.in_thread = true;
                } else if error.is_none() && open.values().any(|o| o.like.is_none()) {
                    error = meet(c, &mut open, &mut mine, &k).err();
                }
            });
            if let Some(e) = error {
                return Err(e.into());
            }
        }
    }
    drop(rows);
    for o in open.values_mut().filter(|o| o.in_thread && !o.new) {
        o.like = None;
    }
    // Only an address that you never wrote to reads the people that you wrote
    // to. Most mails have none.
    if open.values().any(|o| o.new && o.like.is_none()) {
        let mut st = c.prepare_cached(KNOWN)?;
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            let k: String = r.get(0)?;
            if get.contains(&k) {
                continue;
            }
            for (a, o) in open.iter_mut().filter(|(_, o)| o.new && o.like.is_none()) {
                if looks_like(a, &k) && valid(&k) && !mine.has(c, &k)? && sent_to(c, &k)? {
                    o.like = Some(k.clone());
                }
            }
        }
    }
    let mut out = Vec::new();
    for (field, a) in recipients(content) {
        let key = a.trim().to_ascii_lowercase();
        let Some((new, Some(like))) = open.get(&key).map(|o| (o.new, o.like.clone())) else {
            continue;
        };
        if !mine.has(c, &key)? {
            out.push(Alike {
                field,
                address: a.clone(),
                like,
                new,
            });
        }
    }
    Ok(out)
}

fn valid(a: &str) -> bool {
    iris_compose::check_address(a).is_ok()
}

/// Note the address `k` of the conversation on each recipient that can stand
/// for it.
fn meet(
    c: &Connection,
    open: &mut HashMap<String, Open>,
    mine: &mut Mine,
    k: &str,
) -> rusqlite::Result<()> {
    let local = |a: &str| a.split_once('@').map(|(l, _)| l.to_string());
    let mut first = None;
    for (a, o) in open.iter_mut().filter(|(_, o)| o.like.is_none()) {
        let same = looks_like(a, k)
            || (!o.new && {
                if first.is_none() {
                    first = Some(name(c, k)?);
                }
                (!is_role(a) && local(a) == local(k))
                    || (o.name.is_some() && o.name == *first.as_ref().expect("set"))
            });
        if same && valid(k) && !mine.has(c, k)? {
            o.like = Some(k.to_string());
        }
    }
    Ok(())
}

/// The first word of the name of the person `address`, in lower case. A
/// service has the name of its brand, and a role (`info@`) has no name.
fn name(c: &Connection, address: &str) -> rusqlite::Result<Option<String>> {
    if is_role(address) {
        return Ok(None);
    }
    let name: Option<Option<String>> = c
        .prepare_cached("SELECT name FROM sender WHERE address = ?1 AND kind = 'person'")?
        .query_row([address], |r| r.get(0))
        .optional()?;
    Ok(name
        .flatten()
        .and_then(|n| n.split_whitespace().next().map(str::to_lowercase))
        .filter(|w| w.chars().count() >= 2 && w.chars().all(char::is_alphabetic)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 300 addresses with 100 mails each: the read gives each address that you
    /// wrote to one time, and it takes steps for the addresses, not the mails.
    #[test]
    fn the_read_of_the_known_addresses_does_not_read_each_mail() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE sender_evidence (
               message_id INTEGER NOT NULL, address TEXT NOT NULL, rule TEXT NOT NULL,
               PRIMARY KEY (address, rule, message_id)) WITHOUT ROWID;
             WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 29999)
             INSERT INTO sender_evidence
             SELECT i, printf('p%03d@example.com', i % 300),
                    CASE WHEN i % 300 < 200 THEN 'sent' ELSE 'service' END FROM n;",
        )
        .unwrap();
        let steps = |sql: &str| {
            let mut st = c.prepare(sql).unwrap();
            let got: Vec<String> = (st.query_map([], |r| r.get(0)).unwrap())
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            let steps = st.get_status(rusqlite::StatementStatus::VmStep);
            (got, steps)
        };
        let (got, few) = steps(KNOWN);
        let (all, many) = steps("SELECT DISTINCT address FROM sender_evidence WHERE rule = 'sent'");
        assert_eq!(got, all);
        assert_eq!(got.len(), 200);
        assert!(few * 3 < many, "{few} steps, and {many} for each mail");
    }
}
