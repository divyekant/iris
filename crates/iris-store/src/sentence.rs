//! The sentence of a mail that has the words of a search (specification 1,
//! section 5.6, issue 1293), so that a person sees why the mail is a result.
//!
//! The text is the clean text of the mail. It is data: the result is plain
//! text with no Markdown and no link target, and a screen shows it as text.

use std::borrow::Cow;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

use pulldown_cmark::{Event, LinkType, Parser, Tag, TagEnd};
use rusqlite::Connection;

use crate::{index_tokens, Query, Result, Token};

/// The most characters of a sentence, with the `…` at its ends.
const SENTENCE_LIMIT: usize = 120;
/// The most characters before the first word that the search found. A row of a
/// list shows about 45 characters, and the word must be one of them.
const BEFORE: usize = 24;
/// What ends a sentence, in front of the next one.
const ENDS: [&str; 3] = [". ", "! ", "? "];

impl Query {
    /// The part of `text` (the clean text of one mail) with the most words of
    /// this search, near to each other. `None` when the search has no words,
    /// or when the text has none of them: the subject or the sender has them,
    /// or the target of a link.
    pub fn sentence(&self, c: &Connection, text: &str) -> Result<Option<String>> {
        let mut terms: BTreeSet<(Vec<String>, bool)> = BTreeSet::new();
        for (i, term) in self.terms.iter().enumerate() {
            let words: Vec<String> = index_tokens(c, term)?.into_iter().map(|t| t.word).collect();
            if !words.is_empty() {
                terms.insert((words, self.open && i + 1 == self.terms.len()));
            }
        }
        if terms.is_empty() {
            return Ok(None);
        }
        let terms: Vec<_> = terms.into_iter().collect();
        let text = plain(text);
        let tokens = index_tokens(c, &text)?;
        // The terms by their first word, so that a search with many words stays fast. The first
        // word of `open` can be the start of the word in the text.
        let mut by_word: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        let mut open = Vec::new();
        for (n, (words, is_open)) in terms.iter().enumerate() {
            if *is_open && words.len() == 1 {
                open.push(n);
            } else {
                by_word.entry(&words[0]).or_default().push(n);
            }
        }
        // Each place where a term starts, in the order of the text.
        let hits: Vec<(usize, usize)> = (0..tokens.len())
            .flat_map(|at| {
                let same = by_word.get(tokens[at].word.as_str());
                let all = same.into_iter().flatten().chain(&open);
                all.map(move |&n| (at, n))
            })
            .filter(|&(at, n)| {
                let (words, open) = &terms[n];
                starts(&tokens[at..], words, *open)
            })
            .collect();
        // The part with the most words of the search. It can start at the start of a sentence, or
        // at the word itself, which leaves more room for the words after it. Of the parts with the
        // same words, the first way is better, and then the one where the words stand nearest to
        // each other.
        let at_byte = |hit: usize| tokens[hit].range.start;
        let mut best = None;
        for (i, &(at, _)) in hits.iter().enumerate() {
            if i > 0 && hits[i - 1].0 == at {
                continue;
            }
            for (easy, start) in [(true, start_near(&text, at_byte(at))), (false, at_byte(at))] {
                let part = start..end_of(&text, start, at_byte(at));
                let first = hits[..i].partition_point(|&(b, _)| at_byte(b) < start);
                let (mut seen, mut last) = (BTreeSet::new(), at);
                for &(b, n) in &hits[first..] {
                    if at_byte(b) >= part.end {
                        break;
                    }
                    // A word at the end can be cut. Only the word of the hit itself counts then.
                    let whole = tokens[b + terms[n].0.len() - 1].range.end <= part.end;
                    if (whole || b == at) && seen.insert(n) {
                        last = b;
                    }
                }
                // Each word counts one time, also the words of a phrase in quotes.
                let words: BTreeSet<&String> = seen.iter().flat_map(|&n| &terms[n].0).collect();
                let found = (words.len(), easy, Reverse(last - hits[first].0));
                if best.as_ref().is_none_or(|(most, _)| found > *most) {
                    best = Some((found, part));
                }
            }
        }
        Ok(best.map(|(_, part)| shown(&text, part)))
    }
}

/// True when `tokens` starts with `words`. With `open`, the last word can be
/// the start of a longer one.
fn starts(tokens: &[Token], words: &[String], open: bool) -> bool {
    tokens.len() >= words.len()
        && words.iter().enumerate().all(|(i, w)| {
            let token = &tokens[i].word;
            token == w || (open && i + 1 == words.len() && token.starts_with(w.as_str()))
        })
}

/// The words of a clean text on one line, with no Markdown marks, no link
/// target, no web address and no character that a person cannot see.
fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut address = false;
    // Only the text comes from the parser: a target, the title of a link and HTML do not.
    for event in Parser::new(text) {
        match event {
            Event::Text(t) | Event::Code(t) if !address => out.push_str(&t),
            // `text (<target>)`, which `iris-clean` writes for a text with lines.
            Event::Start(Tag::Link { link_type, .. }) => address = link_type == LinkType::Autolink,
            Event::End(TagEnd::Link) => address = false,
            Event::Start(Tag::Emphasis | Tag::Strong | Tag::Image { .. })
            | Event::End(TagEnd::Emphasis | TagEnd::Strong | TagEnd::Image) => {}
            // A new line, or a new part of the mail.
            Event::Start(_) | Event::End(_) | Event::SoftBreak | Event::HardBreak | Event::Rule => {
                out.push(' ')
            }
            _ => {}
        }
    }
    let seen: String = out
        .replace("()", "")
        .chars()
        .filter(|c| c.is_whitespace() || !hidden(*c))
        .collect();
    // Only the brackets or the point around an address say nothing.
    let words = seen
        .split_whitespace()
        .map(with_no_address)
        .filter(|word| matches!(word, Cow::Borrowed(_)) || word.contains(char::is_alphanumeric));
    let seen = words.collect::<Vec<_>>().join(" ");
    // What the parser does not take as a mark, as in `word**"visa"**`.
    let seen = unmarked(&seen);
    let words = seen
        .split_whitespace()
        .filter(|word| !word.chars().all(|c| "#>|-=+".contains(c)));
    words.collect::<Vec<_>>().join(" ")
}

/// `word` with no web address. The text beside an address stays: `Visa:https://a.example` is
/// `Visa:`. An address has a scheme, `://` and the characters of RFC 3986.
fn with_no_address(word: &str) -> Cow<'_, str> {
    let of_scheme = |c: char| c.is_ascii_alphanumeric() || "+-.".contains(c);
    let of_address = |c: char| c.is_ascii_alphanumeric() || "-._~:/?#[]@!$&'()*+,;=%".contains(c);
    let mut out = String::new();
    let mut rest = word;
    while let Some(at) = rest.find("://") {
        let (before, address) = rest.split_at(at);
        let run = &before[before.trim_end_matches(of_scheme).len()..];
        // A word can stand directly before a usual scheme.
        let scheme = ["https", "http", "ftp"]
            .into_iter()
            .find(|s| run.to_ascii_lowercase().ends_with(s))
            .map_or(run.len(), str::len);
        out.push_str(&before[..at - scheme]);
        rest = address.trim_start_matches(of_address);
    }
    if rest.len() == word.len() {
        return Cow::Borrowed(word);
    }
    Cow::Owned(out + rest)
}

/// `text` with no marks of bold, italic, code or deleted words. One `*`, `_` or `~` between two
/// letters or numbers is no mark, as in `file_name` and `2*3`.
fn unmarked(text: &str) -> String {
    let mark = |c: char| matches!(c, '*' | '_' | '`' | '~');
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(mark) {
        let (before, from) = rest.split_at(at);
        let (run, after) = from.split_at(from.find(|c| !mark(c)).unwrap_or(from.len()));
        out.push_str(before);
        let inside = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
        if run.len() == 1
            && run != "`"
            && inside(before.chars().next_back())
            && inside(after.chars().next())
        {
            out.push_str(run);
        }
        rest = after;
    }
    out + rest
}

/// A character that shows nothing, or that changes the order of the others: the control
/// characters, the property `Default_Ignorable_Code_Point` of Unicode, the marks of a note
/// between lines, and the empty Braille pattern.
fn hidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}'
            | '\u{17b5}' | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}'
            | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{2800}' | '\u{3164}'
            | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}'
            | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
}

/// The start of the part of `text` for the word at the byte `at`: the start of its sentence
/// when that is near, else a word before it.
fn start_near(text: &str, at: usize) -> usize {
    let back = text[..at]
        .char_indices()
        .rev()
        .nth(BEFORE - 1)
        .map_or(0, |(i, _)| i);
    let before = &text[back..at];
    match ENDS.iter().filter_map(|e| before.rfind(e)).max() {
        Some(i) => back + i + 2,
        None if back == 0 => 0,
        None => before.find(' ').map_or(at, |i| back + i + 1),
    }
}

/// The end of the part of `text` from the byte `start`, with whole words only. With the marks of
/// [`shown`], the part has at most [`SENTENCE_LIMIT`] characters.
fn end_of(text: &str, start: usize, at: usize) -> usize {
    let rest = &text[start..];
    let room = SENTENCE_LIMIT - usize::from(cut_before(text, start));
    if rest.chars().nth(room).is_none() {
        return text.len();
    }
    // One character less, for the mark at the end.
    let most = rest.char_indices().nth(room - 1).map_or(0, |(i, _)| i);
    // The word that the search found stays, also when it is a long one.
    let end = match rest[..most].rfind(' ') {
        Some(space) if space > at - start => space,
        _ => most,
    };
    start + end
}

/// True when the part of `text` from the byte `start` does not start at a sentence.
fn cut_before(text: &str, start: usize) -> bool {
    start > 0 && !ENDS.iter().any(|e| text[..start].ends_with(e))
}

/// A part of `text`, with a mark where the text goes on.
fn shown(text: &str, part: Range<usize>) -> String {
    format!(
        "{}{}{}",
        if cut_before(text, part.start) {
            "…"
        } else {
            ""
        },
        &text[part.clone()],
        if part.end < text.len() { "…" } else { "" }
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(search: &str, text: &str) -> Option<String> {
        let c = Connection::open_in_memory().unwrap();
        Query::parse_open(search)
            .unwrap()
            .sentence(&c, text)
            .unwrap()
    }

    #[test]
    fn the_sentence_with_the_words() {
        let text = "Dear applicant,\n\nWe completed the review. Your **visa** is approved.\n\n\
                    > Collect your [passport](https://visa.example/a?b=1) from Monday, November 23, \
                    between 9 AM and noon. Bring the receipt and a photo ID, and the letter that we \
                    sent to you in October.";
        for (search, want) in [
            // The start of the sentence, and no Markdown.
            ("visa", "Your visa is approved. Collect your passport from Monday, November 23, between 9 AM and noon. Bring the receipt and a…"),
            // Capital letters and accents do not count, as in the search.
            ("VISÁ", "Your visa is approved. Collect your passport from Monday, November 23, between 9 AM and noon. Bring the receipt and a…"),
            ("octob", "…that we sent to you in October."),
            // The place with the most words, not the first word.
            ("your passport from", "Collect your passport from Monday, November 23, between 9 AM and noon. Bring the receipt and a photo ID, and the…"),
            ("dear", "Dear applicant, We completed the review. Your visa is approved. Collect your passport from Monday, November 23,…"),
        ] {
            assert_eq!(said(search, text).as_deref(), Some(want), "{search}");
        }
        // Each word counts, also the last one of a long search. The mail has the others in its subject.
        let long = (0..60).map(|i| format!("subject{i} ")).collect::<String>();
        for search in [format!("{long}visa"), format!("visa {long}")] {
            let got = said(&search, text).unwrap();
            assert!(got.starts_with("Your visa is approved."), "{got}");
        }
        // A phrase in quotes has the words of all of it.
        let two = format!(
            "Status update. {} Visa approved today.",
            "We thank you. ".repeat(20)
        );
        let got = said("\"visa approved today\" status update", &two).unwrap();
        assert!(got.ends_with("Visa approved today."), "{got}");
        // A mark beside a point, a comma or a quote goes too. A name keeps its own.
        let marks = "Here is \"**visa**\", *a_b*. See `visa`, ~~or~~ 2*3.";
        let want = "Here is \"visa\", a_b. See visa, or 2*3.";
        assert_eq!(said("visa", marks).as_deref(), Some(want));
        // With a mark at both ends, the sentence has the most characters.
        let long = format!("{}visa{}", "to ".repeat(60), " me".repeat(60));
        let got = said("visa", &long).unwrap();
        assert!(got.starts_with('…') && got.ends_with('…'), "{got}");
        assert!((117..=120).contains(&got.chars().count()), "{got}");
        // The word is only in the target of a link, only the start of a word that
        // the person ended, not in the text, or there is no word.
        for none in ["example", "octob ", "zebra", "from:dana", "...", ""] {
            assert_eq!(said(none, text), None, "{none:?}");
        }
    }

    /// No word of a link target or of the title of a link is in the sentence.
    #[test]
    fn a_link_target_is_never_in_the_sentence() {
        const PARTS: [&str; 12] = [
            "visa",
            "(visa)",
            "/",
            "a_",
            "(Q4)",
            "?b=",
            ".",
            "-",
            "#",
            ",",
            "%20",
            "((visa)/a)",
        ];
        const TITLES: [&str; 5] = [
            "",
            " \"visa letter\"",
            " 'A (visa) letter'",
            " (visa)",
            "\n\"visa\"",
        ];
        let mut seed = 0x51_7cc1_b727_220a_u64;
        let mut next = |n: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed >> 8) as usize % n
        };
        for _ in 0..3_000 {
            let target: String = (0..next(9)).map(|_| PARTS[next(12)]).collect();
            let title = TITLES[next(5)];
            for text in [
                format!("Your [receipt](https://example.org/{target}{title}) is here."),
                format!("Your [receipt](<https://example.org/{target} visa>{title}) is here."),
                format!("Your [receipt][1] is here.\n\n[1]: https://example.org/{target}{title}"),
                format!("Your receipt (<https://example.org/{target}>) is here."),
            ] {
                assert_eq!(said("visa", &text), None, "{text}");
                let got = said("receipt", &text);
                assert_eq!(got.as_deref(), Some("Your receipt is here."), "{text}");
            }
        }
        // The brackets and the words around a link stay.
        let text =
            "(See [the visa](https://a.example/x)), [form](https://a.example/y_(1)/z), and go.";
        assert_eq!(
            said("visa", text).as_deref(),
            Some("(See the visa), form, and go.")
        );
    }

    /// Only the address goes, and each word beside it stays.
    #[test]
    fn a_word_beside_an_address_stays() {
        let addresses = [
            "https://a.example/visb?c=(d),e.",
            "HTTP://a.example",
            "ftp://a.example/_b_*c*",
            "https://a.example\u{3000}https://b.example",
        ];
        for address in addresses {
            for before in [
                "visa:", "(visa)", "visa-", "**visa**", "visa", "visa,\"", "签证", "visa=",
            ] {
                let text = format!("Your {before}{address} is here.");
                let word = if before == "签证" { before } else { "visa" };
                let got = said(word, &text).expect(&text);
                assert!(
                    got.contains(word) && !got.contains("example"),
                    "{text} {got}"
                );
            }
            for after in ["，visa", "\"visa", "|visa", "»visa", "…visa"] {
                let text = format!("Your {address}{after} is here.");
                let got = said("visa", &text).expect(&text);
                assert!(!got.contains("example"), "{text} {got}");
            }
            for text in [
                format!("Your visa ({address}) is here."),
                format!("Your visa {address} is here."),
            ] {
                assert_eq!(said("visa", &text).as_deref(), Some("Your visa is here."));
            }
        }
        // A mail address and the name of a site are words that the person can look for.
        for (search, text) in [
            ("user", "See <user@example.org>."),
            ("visa", "See www.example.org/visa."),
        ] {
            let want = text.replace(['<', '>'], "");
            assert_eq!(said(search, text), Some(want));
        }
        // A word only in the address gives no sentence.
        assert_eq!(said("visa", "See https://visa.example/visa."), None);
    }

    /// No part of a text has more words of the search than the sentence. The model is the part
    /// that starts at each word of a made text.
    #[test]
    fn no_other_part_has_more_words() {
        // An early place with one word loses against a later one with both, also far apart.
        let far = "A visa. We thank you for the time that you gave to us, and we now tell you \
                   that this visa is yours, so please bring the paper with the stamp on it.";
        let got = said("visa stamp", far).unwrap();
        assert!(got.contains("visa") && got.contains("stamp"), "{got}");

        const WORDS: [&str; 8] = [
            "visa", "stamp", "desk", "a", "the", "paper", "is.", "yours!",
        ];
        let c = Connection::open_in_memory().unwrap();
        let q = Query::parse("visa stamp desk").unwrap();
        let count = |s: &str| {
            let words: BTreeSet<String> = index_tokens(&c, s)
                .unwrap()
                .into_iter()
                .map(|t| t.word)
                .collect();
            ["visa", "stamp", "desk"]
                .iter()
                .filter(|w| words.contains(**w))
                .count()
        };
        let mut seed = 0x2545_f491_4f6c_dd1d_u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed >> 8
        };
        for _ in 0..400 {
            let text = (0..80)
                .map(|_| {
                    let n = next() % 40;
                    WORDS[if n < 3 { n } else { 3 + n % 5 } as usize]
                })
                .collect::<Vec<_>>()
                .join(" ");
            let most = index_tokens(&c, &text)
                .unwrap()
                .iter()
                .map(|t| t.range.start)
                .map(|at| count(&text[at..end_of(&text, at, at)]))
                .max()
                .unwrap();
            let got = q.sentence(&c, &text).unwrap().map_or(0, |s| count(&s));
            assert!(got >= most, "{got} {most} {text}");
        }
    }

    /// Each format character of Unicode is hidden. The others of this category show something: the
    /// marks that stand around a number or a word (`Prepended_Concatenation_Mark`), and the
    /// joiners of Egyptian hieroglyphs, which give the place of the next sign.
    #[test]
    fn each_format_character_is_hidden() {
        use unicode_general_category::{get_general_category, GeneralCategory};
        let left: Vec<char> = ('\0'..=char::MAX)
            .filter(|c| get_general_category(*c) == GeneralCategory::Format && !hidden(*c))
            .filter(|c| {
                !matches!(c, '\u{600}'..='\u{605}' | '\u{6dd}' | '\u{70f}' | '\u{890}' | '\u{891}'
                    | '\u{8e2}' | '\u{110bd}' | '\u{110cd}' | '\u{13430}'..='\u{1343f}')
            })
            .collect();
        assert_eq!(left, []);
    }

    /// The text comes from mail. For made texts: no failure, one line, at most
    /// the limit, no hidden character and no web address, and a sentence has the
    /// word that the search looks for.
    #[test]
    fn each_text_gives_one_plain_line_with_the_word() {
        const PARTS: [&str; 34] = [
            "visa",
            "Visa",
            "vísa",
            "word",
            " ",
            " ",
            " ",
            "\n",
            ". ",
            "[",
            "](",
            ")",
            "(<",
            ">)",
            "http://visa.example/x",
            "**",
            "*",
            "_",
            "`",
            "~~",
            ".",
            ", ",
            "\"",
            "# ",
            "| ",
            "\u{202e}",
            "\u{0}",
            "\u{200b}",
            "\u{180e}",
            "\u{fe0f}",
            "\u{3164}",
            "李",
            "👩\u{200d}💻",
            "e\u{301}",
        ];
        let c = Connection::open_in_memory().unwrap();
        let q = Query::parse("visa").unwrap();
        let mut seed = 0x9e37_79b9_7f4a_7c15_u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed >> 8
        };
        let mut found = 0;
        for _ in 0..3_000 {
            let text: String = (0..next() % 90)
                .map(|_| PARTS[next() as usize % PARTS.len()])
                .collect();
            let Some(s) = q.sentence(&c, &text).unwrap() else {
                continue;
            };
            found += 1;
            assert!(s.chars().count() <= SENTENCE_LIMIT, "{text:?} {s:?}");
            // Each mark that is left is one character between two letters or numbers.
            let marks = |c: char| "*_`~".contains(c);
            let all: Vec<char> = s.chars().collect();
            for (i, _) in all.iter().enumerate().filter(|(_, c)| marks(**c)) {
                let near = |i: Option<usize>| i.and_then(|i| all.get(i)).copied();
                // The end of the sentence can stand after a mark.
                let sides = [near(i.checked_sub(1)), near(Some(i + 1))];
                assert!(all[i] != '`', "{text:?} {s:?}");
                assert!(
                    sides
                        .iter()
                        .all(|c| c.is_some_and(|c| c.is_alphanumeric() || c == '…')),
                    "{text:?} {s:?}"
                );
            }
            assert!(!s.contains("://") && !s.contains("  "), "{text:?} {s:?}");
            assert!(!s.contains(hidden), "{text:?} {s:?}");
            let words = index_tokens(&c, &s).unwrap();
            assert!(words.iter().any(|t| t.word == "visa"), "{text:?} {s:?}");
        }
        assert!(found > 1_000, "{found}");
    }

    /// A long text of only the starts of links, or of only the word, takes no more time than
    /// another.
    #[test]
    fn a_long_bad_text_is_fast() {
        let start = std::time::Instant::now();
        for part in ["](", "(<)", "](a)b"] {
            let text = part.repeat(crate::TEXT_LIMIT / part.len());
            for _ in 0..20 {
                assert_eq!(said("visa", &text), None);
            }
        }
        // A text with nothing else than the word.
        let text = "visa ".repeat(crate::TEXT_LIMIT / 5);
        assert!(said("visa visb", &text).is_some());
        // A search of many words.
        let many = (0..2_000).map(|i| format!("word{i} ")).collect::<String>();
        assert!(said(&format!("{many}visa"), &text).is_some());
        assert!(start.elapsed().as_secs() < 5, "{:?}", start.elapsed());
    }
}
