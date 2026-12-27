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

/// Each recipient of `content` that looks like another address that gets no
/// copy of the mail:
/// - You never wrote to it, and it looks like an address that you wrote to,
///   or, for a recipient that is not in the conversation, like an address of
///   the conversation ([`looks_like`]).
/// - You wrote to it before, it is not in the conversation of `action`, and
///   an address of the conversation looks like it, has the same local part (no
///   role), or has a name with the same first word.
///
/// The conversation is each address in From, To or Cc of a live message of
/// the threads of `action`. It is wider than the one of `outside_marks`: the
/// person sees these addresses, and a warning on a reply to all would come too
/// often. A new mail has no conversation, so only the first rule applies.
///
/// Memory holds the recipients and one row, not a list of the addresses.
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
    let mut mine: HashSet<String> = HashSet::from([account.to_ascii_lowercase()]);
    iris_talk::each_your_address(c, |a| {
        open.remove(&a);
        mine.insert(a);
        !open.is_empty()
    })?;
    if open.is_empty() {
        return Ok(Vec::new());
    }
    let mut st = c.prepare_cached(&format!(
        "SELECT h.from_addr, h.to_addrs, h.cc_addrs
         FROM changeset_action a, message t JOIN header h ON h.message_id = t.id
         WHERE a.id = ?1 AND t.gone_at IS NULL AND t.thread_id IN ({ACTION_THREADS})
         ORDER BY t.internal_date DESC, t.id DESC"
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
                } else if error.is_none()
                    && !mine.contains(&k)
                    && open.values().any(|o| o.like.is_none())
                {
                    error = meet(c, &mut open, &k).err();
                }
            });
            if let Some(e) = error {
                return Err(e.into());
            }
        }
    }
    drop(rows);
    for o in open.values_mut().filter(|o| o.in_thread) {
        o.like = None;
    }
    // Only an address that you never wrote to reads the people that you wrote
    // to. Most mails have none.
    if open.values().any(|o| o.new && o.like.is_none()) {
        let mut st =
            c.prepare_cached("SELECT DISTINCT address FROM sender_evidence WHERE rule = 'sent'")?;
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            let k: String = r.get(0)?;
            if get.contains(&k) || mine.contains(&k) {
                continue;
            }
            for (a, o) in open.iter_mut().filter(|(_, o)| o.new && o.like.is_none()) {
                if looks_like(a, &k) && sent_to(c, &k)? {
                    o.like = Some(k.clone());
                }
            }
        }
    }
    Ok(recipients(content)
        .filter_map(|(field, a)| {
            let o = open.get(&a.trim().to_ascii_lowercase())?;
            Some(Alike {
                field,
                address: a.clone(),
                like: o.like.clone()?,
                new: o.new,
            })
        })
        .collect())
}

/// Note the address `k` of the conversation on each recipient that can stand
/// for it.
fn meet(c: &Connection, open: &mut HashMap<String, Open>, k: &str) -> rusqlite::Result<()> {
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
        if same {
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
