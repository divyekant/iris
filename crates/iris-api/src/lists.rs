//! The full lists of the web client (To do, Conversations, Alerts, To read): the things of a
//! list on its shelves, each shelf in its own order. One read gives all shelves, and each
//! thing stands on one shelf only.

use std::io::Write;

use iris_store::Store;
use rusqlite::Connection;

use crate::read::{
    bundle_rules, each_bundle, grouped, item_id, mailed_sql, original_sql, page_of, rfc3339, tails,
    DUE, FROM_HOSTILE,
};
use crate::{Error, Result};

/// The most items in memory at one time. A list has no most rows, so the answer goes out in
/// parts.
const PART: u32 = 500;

const DAY_MS: i64 = 86_400_000;

/// The shelves of the list `name` at the time `now`, or `None` when there is no such list:
/// the name, the filter and the order of each. `rules` are the rules that have a bundle now.
/// The filters of one list have no item in common.
fn shelves_of(name: &str, now: i64, rules: &[u32]) -> Option<Vec<(&'static str, String, String)>> {
    let mailed = mailed_sql("item");
    let newest = format!("{mailed} DESC, id DESC");
    let first = |date: &str| format!("{date} IS NULL, {date}, {newest}");
    let shelf = |name, filter: String, order: &String| (name, filter, order.clone());
    Some(match name {
        "todo" => {
            let due = first(DUE);
            let later = first("unixepoch(json_extract(doc, '$.deferred_until'), 'subsec')");
            let open =
                "form = 'commitment' AND status = 'open' AND json_extract(doc, '$.direction')";
            vec![
                shelf("you_owe", format!("{open} IS 'you_owe'"), &due),
                shelf("owed_to_you", format!("{open} IS NOT 'you_owe'"), &due),
                shelf(
                    "later",
                    "form = 'commitment' AND status = 'deferred'".into(),
                    &later,
                ),
                shelf(
                    "done",
                    "form = 'commitment' AND status IN ('done', 'declined', 'cancelled')".into(),
                    &newest,
                ),
            ]
        }
        "conversations" => {
            // A conversation is quiet after some days with no mail. When it is the turn of the
            // person, it still waits.
            let latest =
                "unixepoch(json_extract(doc, '$.latest.at'), 'subsec') DESC, id DESC".into();
            let live = "form = 'conversation' AND status IN ('active', 'quiet')
                        AND json_extract(doc, '$.your_turn')";
            vec![
                shelf("your_turn", format!("{live} IS 1"), &latest),
                shelf("quiet", format!("{live} IS NOT 1"), &latest),
                shelf(
                    "muted",
                    "form = 'conversation' AND status = 'muted'".into(),
                    &latest,
                ),
            ]
        }
        "alerts" => {
            // An alert can still be `active` some time after its end.
            let over = format!(
                "(json_extract(doc, '$.expires') IS NOT NULL
                  AND coalesce(unixepoch(json_extract(doc, '$.expires'), 'subsec') * 1000 <= {now}, 1))"
            );
            let live = format!("form = 'signal' AND status = 'active' AND NOT {over} AND {mailed}");
            let week = now - 7 * DAY_MS;
            vec![
                shelf("week", format!("{live} > {week}"), &newest),
                shelf("earlier", format!("{live} <= {week}"), &newest),
                shelf(
                    "over",
                    format!(
                        "form = 'signal' AND (status IN ('used', 'dismissed', 'expired')
                         OR status = 'active' AND {over})"
                    ),
                    &newest,
                ),
            ]
        }
        "reading" => {
            let rules = rules
                .iter()
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join(", ");
            // A letter that is in none of the bundles has no other place.
            let bundled = format!(
                "(json_extract(doc, '$.attention.state') IS 'bundled'
                  AND coalesce(json_extract(doc, '$.attention.rule') IN ({rules}), 0))"
            );
            vec![
                shelf(
                    "new",
                    format!("form = 'feed' AND status = 'new' AND NOT {bundled}"),
                    &newest,
                ),
                shelf(
                    "read",
                    "form = 'feed' AND status IN ('read', 'skipped')".into(),
                    &newest,
                ),
            ]
        }
        _ => return None,
    })
}

/// The numbers of `rows=`: digits, with a comma between two numbers. All other text is an error.
pub(crate) fn rows(text: &str) -> Result<Vec<u32>> {
    let number = |n: &str| {
        // `parse` takes a plus sign too.
        n.parse()
            .ok()
            .filter(|_| n.bytes().all(|b| b.is_ascii_digit()))
    };
    text.split(',')
        .map(number)
        .collect::<Option<_>>()
        .ok_or_else(|| Error::Query(format!("rows {text} is not a list of numbers")))
}

/// True when there is a list `name`. An error when `rows` has not one number for each shelf.
pub(crate) fn check(name: &str, rows: &[u32]) -> Result<bool> {
    let Some(shelves) = shelves_of(name, 0, &[]) else {
        return Ok(false);
    };
    if rows.len() != shelves.len() {
        return Err(Error::Query(format!(
            "the list {name} has {} shelves, not {}",
            shelves.len(),
            rows.len()
        )));
    }
    Ok(true)
}

/// Write the full list `name` at the time `now` (milliseconds since the Unix epoch) as JSON:
/// `shelves` (the `name` and the `items` of each), `mailed` and `duplicates` as in
/// [`crate::Page`], for all shelves, and only for `reading` the `bundles` of the brief and
/// [`grouped`]. A letter of a bundle is not on the shelf `new`. Gives false when there is no such list.
///
/// `rows` has the most things of each shelf, in the order of the shelves. It has no upper
/// limit: a shelf has a next row as long as there is one. Only one part of the list ([`PART`])
/// is in memory at one time.
pub fn write_list(
    store: &Store,
    now: i64,
    name: &str,
    rows: &[u32],
    out: &mut impl Write,
) -> Result<bool> {
    if !check(name, rows)? {
        return Ok(false);
    }
    store.read_to(out, |c, w| write_in(c, now, name, rows, w))?;
    Ok(true)
}

fn json(w: &mut impl Write, value: &impl serde::Serialize) -> iris_store::Result<()> {
    serde_json::to_writer(w, value).map_err(|e| iris_store::Error::Io(e.into()))
}

/// A comma before each value but the first.
fn comma(w: &mut impl Write, first: &mut bool) -> std::io::Result<()> {
    if std::mem::take(first) {
        return Ok(());
    }
    w.write_all(b",")
}

fn write_in(
    c: &Connection,
    now: i64,
    name: &str,
    rows: &[u32],
    w: &mut impl Write,
) -> iris_store::Result<()> {
    let rules = (name == "reading")
        .then(|| bundle_rules(c, now))
        .transpose()?;
    // The rows of the list, in their order: the shelves one after the other. The table is in a
    // file and not in memory, and it goes away with the read transaction.
    c.execute_batch("CREATE TEMP TABLE list_row(at INTEGER PRIMARY KEY, id INTEGER NOT NULL)")?;
    let mut next =
        c.prepare("SELECT at, id FROM temp.list_row WHERE at > ?1 ORDER BY at LIMIT ?2")?;
    let mut last = 0;
    let shelves = shelves_of(name, now, rules.as_deref().unwrap_or_default())
        .into_iter()
        .flatten();
    w.write_all(b"{\"shelves\":[")?;
    for (n, ((shelf, filter, order), limit)) in shelves.zip(rows).enumerate() {
        w.write_all(if n > 0 { b",{\"name\":" } else { b"{\"name\":" })?;
        json(w, &shelf)?;
        w.write_all(b",\"items\":[")?;
        c.execute(
            &format!(
                "INSERT INTO temp.list_row(id) SELECT id FROM item
                 WHERE {filter} AND NOT {FROM_HOSTILE} ORDER BY {order} LIMIT ?1"
            ),
            [limit],
        )?;
        let mut first = true;
        loop {
            let part = next
                .query_map((last, PART), |r| {
                    last = r.get(0)?;
                    r.get(1)
                })?
                .collect::<rusqlite::Result<Vec<i64>>>()?;
            if part.is_empty() {
                break;
            }
            for item in page_of(c, &part, u32::MAX)?.items {
                comma(w, &mut first)?;
                json(w, &item)?;
            }
        }
        w.write_all(b"]}")?;
    }
    w.write_all(b"],\"mailed\":{")?;
    let mut dates = c.prepare(&format!(
        "SELECT item.id, form, {} FROM temp.list_row l CROSS JOIN item ON item.id = l.id",
        mailed_sql("item")
    ))?;
    let mut found = dates.query([])?;
    let mut first = true;
    while let Some(r) = found.next()? {
        let form: String = r.get(1)?;
        if let Some(id) = item_id(r.get(0)?, &form) {
            comma(w, &mut first)?;
            json(w, &id)?;
            w.write_all(b":")?;
            json(w, &rfc3339(r.get(2)?))?;
        }
    }
    w.write_all(b"}")?;
    // The pairs, with the ones of one original side by side.
    let mut pairs = c.prepare(&format!(
        "SELECT item.id, form, {} AS original FROM temp.list_row l CROSS JOIN item ON item.id = l.id
         WHERE item.duplicate_of IS NOT NULL AND original IS NOT NULL ORDER BY original, l.at",
        original_sql()
    ))?;
    let mut found = pairs.query([])?;
    let mut open: Option<i64> = None;
    while let Some(r) = found.next()? {
        // A pair has one form.
        let (form, original): (String, i64) = (r.get(1)?, r.get(2)?);
        let (Some(id), Some(of)) = (item_id(r.get(0)?, &form), item_id(original, &form)) else {
            continue;
        };
        if open == Some(original) {
            w.write_all(b",")?;
        } else {
            w.write_all(match open {
                None => b",\"duplicates\":{",
                Some(_) => b"],",
            })?;
            json(w, &of)?;
            w.write_all(b":[")?;
            open = Some(original);
        }
        json(w, &id)?;
    }
    if open.is_some() {
        w.write_all(b"]}")?;
    }
    if let Some(rules) = rules {
        w.write_all(b",\"bundles\":[")?;
        let mut first = true;
        each_bundle(c, now, &tails(now), &rules, |bundle| {
            comma(w, &mut first)?;
            json(w, &bundle)
        })?;
        w.write_all(b"],\"grouped\":")?;
        json(w, &grouped(c, now, &rules)?)?;
    }
    Ok(w.write_all(b"}")?)
}

#[cfg(test)]
mod tests {
    use super::rows;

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

    /// What `rows` must give, read one character at a time.
    fn want(text: &str) -> Option<Vec<u32>> {
        let mut all = vec![None];
        for c in text.chars() {
            let last = all.last_mut()?;
            if c == ',' {
                (*last)?;
                all.push(None);
            } else {
                let digit = u64::from(c.is_ascii().then_some(c)?.to_digit(10)?);
                *last = Some(last.unwrap_or(0) * 10 + digit).filter(|n| *n <= u64::from(u32::MAX));
                (*last)?;
            }
        }
        all.into_iter().map(|n| n.map(|n| n as u32)).collect()
    }

    #[test]
    fn rows_takes_numbers_and_nothing_else() {
        const PARTS: &[&str] = &[
            "0",
            "1",
            "13",
            "007",
            "4294967295",
            "4294967296",
            "99999999999999999999",
            ",",
            ",",
            ",",
            ",",
            "",
            " ",
            "+",
            "-",
            ".",
            "x",
            "e",
            "\0",
            "\u{663}",
            "\u{ff11}",
            ";",
            "%2C",
        ];
        let mut rng = Rng(0x1377);
        let (mut good, mut bad) = (0, 0);
        for _ in 0..20_000 {
            let text: String = (0..rng.below(9))
                .map(|_| PARTS[rng.below(PARTS.len())])
                .collect();
            let got = rows(&text).ok();
            assert_eq!(got, want(&text), "{text:?}");
            if got.is_some() {
                good += 1;
            } else {
                bad += 1;
            }
        }
        assert!(good > 500 && bad > 500, "{good} good, {bad} bad");
        for _ in 0..2_000 {
            let all: Vec<u32> = (0..=rng.below(6))
                .map(|_| (rng.below(usize::MAX) >> rng.below(64)) as u32)
                .collect();
            let text = all.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
            assert_eq!(rows(&text).unwrap(), all);
        }
    }
}
