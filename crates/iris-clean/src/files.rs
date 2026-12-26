//! The files of one raw message (`docs/specs/2026-12-25-one-mail-undo-and-files.md`,
//! section 3): the list, and the decoded bytes of one file as a stream.
//! No step holds the full message or a full file.

use std::io::{self, Read, Seek, SeekFrom};

use mail_parser::{Encoding, MessagePart, PartFlags};

use crate::mime::{self, floor_char};
use crate::{head, mime_fields_fit, parser};
use crate::{qp_chunk_end, B64_CHUNK, INVISIBLE, MAX_DEPTH, MAX_PARTS, QP_CHUNK};

/// The most bytes of the outline of a message, the limit that understanding
/// uses for a raw message.
pub const OUTLINE_LIMIT: usize = 8 * 1024 * 1024;
/// The bytes that the outline keeps at each end of a base64 run.
const KEEP: usize = 4096;
/// The bytes of one read of the raw message.
const READ: usize = 64 * 1024;
/// The most bytes of a clean file name.
pub const FILE_NAME_LIMIT: usize = 200;

/// The files of a message.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Files {
    pub list: Vec<FilePart>,
    /// True if a limit stopped the list, so the message can have more files.
    pub cut: bool,
}

/// One file of a message.
#[derive(Debug, Clone, PartialEq)]
pub struct FilePart {
    /// The clean name ([`file_name`]).
    pub name: String,
    /// The type that the message names. Do not trust it.
    pub mime_type: String,
    /// The decoded size: the bytes that [`FilePart::open`] gives.
    pub size: u64,
    enc: Encoding,
    /// The encoded body in the raw message.
    start: u64,
    end: u64,
}

/// List the files of the raw message `raw`, in the order of the message.
///
/// A part is a file if it has a name, if its disposition is `attachment`, or
/// if it is an attached message (its own files are not in the list). Each
/// other leaf part is a file if it is not text and not a picture. Each
/// version of a `multipart/alternative` counts.
pub fn files(raw: &mut (impl Read + Seek)) -> io::Result<Files> {
    raw.seek(SeekFrom::Start(0))?;
    let outline = Outline::read(raw, OUTLINE_LIMIT)?;
    let mut found = outline.files();
    drop(outline);
    for f in &mut found.list {
        let mut bytes = f.open(&mut *raw)?;
        while let Some(b) = bytes.next_chunk()? {
            f.size += b.len() as u64;
        }
    }
    Ok(found)
}

/// The raw message without the middle of each long base64 run. `mail-parser`
/// reads one slice, and a raw message can have tens of MB.
///
/// A run starts at the start of a line, and has only the characters of base64
/// and single line ends. The first other character ends it, and the rest of
/// that line stays. So the outline keeps each byte after the `:` of a header
/// field, each folded line (it starts with a space or a tab), each byte after
/// the `--` of a MIME boundary, and each empty line. The parser and the
/// limits of the MIME fields see the same structure as in the full message.
struct Outline {
    bytes: Vec<u8>,
    /// The place in `bytes` and the length of each dropped range.
    gaps: Vec<(usize, u64)>,
    /// True if the message has more bytes than the outline can hold.
    cut: bool,
}

impl Outline {
    fn read(raw: &mut impl Read, limit: usize) -> io::Result<Self> {
        let mut out = Outline {
            bytes: Vec::new(),
            gaps: Vec::new(),
            cut: false,
        };
        let mut buf = vec![0; READ];
        // The start of the run in `bytes`, and its dropped bytes.
        let (mut run, mut dropped, mut prev) = (0, 0u64, 0u8);
        // True for the rest of a line that has a character of no run.
        let mut kept = false;
        loop {
            let n = match raw.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            };
            for &b in &buf[..n] {
                let after_b64 = mime::is_b64(prev) || prev == b'=';
                let in_run = !kept
                    && match b {
                        b'\r' => after_b64,
                        b'\n' => after_b64 || prev == b'\r',
                        _ => mime::is_b64(b) || b == b'=',
                    };
                kept = !in_run && b != b'\n';
                // A line end that is not after a line of base64 ends the
                // run, and so does the empty line after `\r\n`.
                if !in_run {
                    out.end_run(run, &mut dropped);
                    run = out.bytes.len() + 1;
                }
                if out.bytes.len() >= limit {
                    out.cut = true;
                    out.end_run(run, &mut dropped);
                    return Ok(out);
                }
                out.bytes.push(b);
                prev = b;
                if in_run && out.bytes.len() - run >= 4 * KEEP {
                    let end = out.bytes.len() - KEEP;
                    dropped += (end - run - KEEP) as u64;
                    out.bytes.drain(run + KEEP..end);
                }
            }
        }
        out.end_run(run, &mut dropped);
        Ok(out)
    }

    fn end_run(&mut self, run: usize, dropped: &mut u64) {
        if *dropped > 0 {
            self.gaps.push((run + KEEP, std::mem::take(dropped)));
        }
    }

    /// The place in the raw message of the place `at` of the outline.
    fn raw_at(&self, at: usize) -> u64 {
        let before = self.gaps.iter().take_while(|(g, _)| *g < at);
        at as u64 + before.map(|(_, n)| n).sum::<u64>()
    }

    /// The files, with no size yet.
    fn files(&self) -> Files {
        let mut found = Files {
            list: Vec::new(),
            cut: self.cut,
        };
        // The limits of the clean text: a message that does not fit is not
        // parsed (fail closed).
        if !mime_fields_fit(&self.bytes) {
            found.cut = true;
            return found;
        }
        if let Some(m) = parser().parse(&self.bytes[..]) {
            self.entity(m.root_part(), 0, &mut 0, &mut found);
        }
        found
    }

    fn entity(&self, part: MessagePart<'_>, depth: usize, parts: &mut usize, found: &mut Files) {
        *parts += 1;
        if *parts > MAX_PARTS || depth > MAX_DEPTH {
            found.cut = true;
            return;
        }
        found.cut |= part.flags().contains(PartFlags::LIMIT_REACHED);
        let head = head(part);
        let named = head.attachment || head.name.is_some();
        if head.mime_type.starts_with("multipart/") && !named {
            if part.is_multipart() {
                for child in part.children() {
                    if *parts > MAX_PARTS {
                        break;
                    }
                    self.entity(child, depth + 1, parts, found);
                }
            }
            return;
        }
        let shown = head.mime_type.starts_with("text/") || head.mime_type.starts_with("image/");
        if shown && !named {
            return;
        }
        let (start, end) = (part.offset_body() as usize, part.offset_end() as usize);
        // The rest of this part is past the limit of the outline.
        if self.cut && end >= self.bytes.len() {
            return;
        }
        found.list.push(FilePart {
            name: file_name(
                head.name.as_deref().unwrap_or(""),
                found.list.len(),
                &head.mime_type,
            ),
            mime_type: head.mime_type,
            size: 0,
            enc: head.enc,
            start: self.raw_at(start),
            end: self.raw_at(end.max(start)),
        });
    }
}

impl FilePart {
    /// The decoded bytes of the file, from the same raw message.
    pub fn open<R: Read + Seek>(&self, mut raw: R) -> io::Result<FileBytes<R>> {
        raw.seek(SeekFrom::Start(self.start))?;
        Ok(FileBytes {
            raw: raw.take(self.end - self.start),
            enc: self.enc,
            buf: Vec::new(),
            ended: false,
        })
    }
}

/// The decoded bytes of one file, in chunks. It holds at most about 200 KiB.
pub struct FileBytes<R> {
    raw: io::Take<R>,
    enc: Encoding,
    /// Encoded bytes that are not decoded yet.
    buf: Vec<u8>,
    ended: bool,
}

impl<R: Read> FileBytes<R> {
    /// The next decoded bytes, never empty, or `None` at the end.
    pub fn next_chunk(&mut self) -> io::Result<Option<Vec<u8>>> {
        loop {
            // The quoted-printable chunk looks 2 bytes past its limit.
            while !self.ended && self.buf.len() < QP_CHUNK + 4 {
                self.fill()?;
            }
            if self.buf.is_empty() {
                return Ok(None);
            }
            let out = match self.enc {
                Encoding::None => std::mem::take(&mut self.buf),
                Encoding::Base64 => {
                    let n = self.buf.len().min(B64_CHUNK);
                    let out = Encoding::Base64.decode(&self.buf[..n]).into_owned();
                    self.buf.drain(..n);
                    out
                }
                Encoding::QuotedPrintable => {
                    let (mut out, mut at) = (Vec::new(), 0);
                    while at < self.buf.len() && (self.ended || self.buf.len() - at > QP_CHUNK + 3)
                    {
                        let end = qp_chunk_end(&self.buf, at);
                        out.extend_from_slice(
                            &Encoding::QuotedPrintable.decode(&self.buf[at..end]),
                        );
                        at = end;
                    }
                    self.buf.drain(..at);
                    out
                }
            };
            if !out.is_empty() {
                return Ok(Some(out));
            }
        }
    }

    /// Read more encoded bytes. For base64, only the alphabet and the
    /// padding stay, as in [`crate::base64_chunks`].
    fn fill(&mut self) -> io::Result<()> {
        let at = self.buf.len();
        self.buf.resize(at + READ, 0);
        let n = loop {
            match self.raw.read(&mut self.buf[at..]) {
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(e) => {
                    self.buf.truncate(at);
                    return Err(e);
                }
                Ok(n) => break n,
            }
        };
        self.buf.truncate(at + n);
        self.ended = n == 0;
        if self.enc == Encoding::Base64 {
            let mut i = 0;
            self.buf.retain(|&b| {
                i += 1;
                i <= at || mime::is_b64(b) || b == b'='
            });
        }
        Ok(())
    }
}

/// A file name that is safe in a list, in a header and on a disk of each
/// system. `raw` is the name in the message. `index` and `mime_type` make a
/// name if nothing of `raw` is left. The result is never empty, has at most
/// [`FILE_NAME_LIMIT`] bytes, no path, no control or invisible character, and
/// is not a device name of Windows.
pub fn file_name(raw: &str, index: usize, mime_type: &str) -> String {
    let last = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = last
        .chars()
        .filter(|&c| !hidden(c))
        .map(|c| if "<>:\"|?*".contains(c) { '_' } else { c })
        .collect();
    let edge = |c: char| c == '.' || c.is_whitespace();
    let mut name = clean.trim_matches(edge).to_string();
    if name.is_empty() {
        return format!("file-{}{}", index + 1, extension(mime_type));
    }
    let stem = name.split('.').next().unwrap_or("").trim_end();
    if device(stem) {
        name.insert(0, '_');
    }
    if name.len() > FILE_NAME_LIMIT {
        // Keep a short text after the last dot: the system opens the file by it.
        let dot = name.rfind('.').filter(|d| name.len() - d <= 32);
        let ext = dot.map_or(String::new(), |d| name[d..].to_string());
        name.truncate(floor_char(&name, FILE_NAME_LIMIT - ext.len()));
        name.truncate(name.trim_end_matches(edge).len());
        name.push_str(&ext);
    }
    name
}

/// Control characters, marks that change the direction of the text, and
/// characters that a person does not see.
fn hidden(c: char) -> bool {
    c.is_control()
        || INVISIBLE.contains(&c)
        || matches!(c,
            '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}' | '\u{180b}'..='\u{180f}'
            | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}'
            | '\u{2800}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}'
            | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
}

/// True for a device name of Windows, for example `con` and `LPT1`.
fn device(stem: &str) -> bool {
    let s = stem.to_uppercase();
    if ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&s.as_str()) {
        return true;
    }
    let mut digit = s
        .strip_prefix("COM")
        .or(s.strip_prefix("LPT"))
        .unwrap_or("")
        .chars();
    matches!(digit.next(), Some('0'..='9' | '¹' | '²' | '³')) && digit.next().is_none()
}

/// The extension of a known type, for a file with no name.
fn extension(mime_type: &str) -> &'static str {
    match mime_type {
        "message/rfc822" => ".eml",
        "application/pdf" => ".pdf",
        "application/zip" => ".zip",
        "application/ics" | "text/calendar" => ".ics",
        "text/plain" => ".txt",
        "text/html" => ".html",
        "text/csv" => ".csv",
        "image/png" => ".png",
        "image/jpeg" => ".jpg",
        "image/gif" => ".gif",
        _ => "",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    /// A small generator with a fixed start (xorshift).
    struct Rng(u64);

    impl Rng {
        fn next(&mut self, n: usize) -> usize {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 % n as u64) as usize
        }

        fn pick<'a>(&mut self, list: &[&'a str]) -> &'a str {
            list[self.next(list.len())]
        }
    }

    /// A body: base64 on many lines or on one, quoted-printable, or text.
    fn body(r: &mut Rng, enc: &str, eol: &str) -> String {
        let len = [0, 3, 700, 17_000, 70_000][r.next(5)] + r.next(5);
        let width = [1, 60, 76, usize::MAX][r.next(4)];
        let abc: &[u8] = match enc {
            "base64" => b"ABCDwxyz0189+/",
            _ => b"abc =3D:-\t",
        };
        let mut out = String::new();
        for i in 0..len {
            if i > 0 && i % width == 0 {
                out.push_str(eol);
            }
            out.push(abc[r.next(abc.len())] as char);
        }
        if enc == "base64" {
            out.push_str(r.pick(&["", "=", "=="]));
        }
        out
    }

    fn part(r: &mut Rng, depth: usize, eol: &str) -> String {
        if depth < 3 && r.next(3) == 0 {
            // A hostile message can have a long boundary, and a long line with no
            // field after it.
            let long = r.next(6) == 0;
            let b = format!(
                "b{}{depth}{}",
                r.next(1000),
                "B".repeat([0, 6000][long as usize])
            );
            let line = [String::new(), format!("{}{eol}", "A".repeat(17_000))];
            let sub = r.pick(&["mixed", "alternative", "related"]);
            let mut out = format!("Content-Type: multipart/{sub}; boundary=\"{b}\"{eol}{eol}");
            for _ in 0..=r.next(4) {
                let line = &line[long as usize];
                out += &format!("--{b}{eol}{line}{}{eol}", part(r, depth + 1, eol));
            }
            if r.next(5) > 0 {
                out += &format!("--{b}--{eol}");
            }
            return out;
        }
        if depth < 3 && r.next(8) == 0 {
            let inner = part(r, depth + 1, eol);
            return format!("Content-Type: message/rfc822{eol}{eol}Subject: x{eol}{inner}");
        }
        let kind = r.pick(&[
            "text/plain",
            "text/html",
            "image/png",
            "application/pdf",
            "text/calendar",
        ]);
        let long = [9000, 20_000][r.next(2)];
        let name = match r.next(12) {
            0..=5 => String::new(),
            6..=8 => "; name=\"a.pdf\"".into(),
            9 | 10 => "; name=\"../b/c d.png\"".into(),
            _ => format!(";{eol} name={}", "A".repeat(long)),
        };
        let enc = r.pick(&["base64", "quoted-printable", "7bit"]);
        let mut out = format!(
            "Content-Type: {kind}{name}{eol}Content-Transfer-Encoding: {enc}{eol}{}{eol}",
            r.pick(&["", "Content-Disposition: attachment\n"])
        );
        out += &body(r, enc, eol);
        out
    }

    fn whole(raw: &[u8]) -> Outline {
        Outline {
            bytes: raw.to_vec(),
            gaps: Vec::new(),
            cut: false,
        }
    }

    fn read(f: &FilePart, raw: &[u8]) -> Vec<u8> {
        let mut bytes = f.open(Cursor::new(raw)).unwrap();
        let mut out = Vec::new();
        while let Some(b) = bytes.next_chunk().unwrap() {
            assert!(!b.is_empty() && b.len() <= 3 * READ);
            out.extend(b);
        }
        out
    }

    /// For generated messages, and the same messages with changed, dropped
    /// and cut bytes: the outline has the parts of the full parse, and the
    /// size in the list is the count of the bytes of the file.
    #[test]
    fn the_outline_has_the_parts_of_the_full_message() {
        let mut r = Rng(0x9e37_79b9_7f4a_7c15);
        let (mut files_seen, mut gaps) = (0, 0);
        for round in 0..400 {
            let eol = r.pick(&["\r\n", "\n"]);
            let mut raw = format!("Subject: x{eol}{}", part(&mut r, 0, eol)).into_bytes();
            if round % 2 == 1 {
                for _ in 0..=r.next(6) {
                    let at = r.next(raw.len());
                    match r.next(4) {
                        0 => raw[at] = b"\r\n -=:\0A"[r.next(8)],
                        1 => raw.insert(at, b"\r\n -=:\"\xffA"[r.next(9)]),
                        2 => drop(raw.drain(at..(at + r.next(90)).min(raw.len()))),
                        _ => raw.truncate(at.max(20)),
                    }
                }
            }
            let small = Outline::read(&mut &raw[..], OUTLINE_LIMIT).unwrap();
            gaps += small.gaps.len();
            let want = whole(&raw).files();
            assert_eq!(small.files(), want, "round {round}");
            let got = files(&mut Cursor::new(&raw)).unwrap();
            for (f, w) in got.list.iter().zip(&want.list) {
                files_seen += 1;
                let bytes = read(f, &raw);
                assert_eq!(bytes.len() as u64, f.size, "round {round}");
                let encoded = &raw[w.start as usize..w.end as usize];
                if f.enc != Encoding::Base64 {
                    assert!(bytes == f.enc.decode(encoded).as_ref(), "round {round}");
                }
            }
        }
        assert!(
            files_seen > 300 && gaps > 100,
            "{files_seen} files, {gaps} gaps"
        );
    }

    /// 25 MB of base64, on many lines and on one: the outline stays small,
    /// and the file has the same bytes.
    #[test]
    fn a_large_file_has_a_small_outline() {
        let data = b"0123456789abcdefgh".repeat(1_400_000);
        let line = "MDEyMzQ1Njc4OWFiY2RlZmdo".repeat(1_400_000);
        let lines = line
            .as_bytes()
            .chunks(76)
            .map(|l| std::str::from_utf8(l).unwrap())
            .collect::<Vec<_>>()
            .join("\r\n");
        for body in [line, lines] {
            let raw = format!(
                "Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\n\r\nHi\r\n--b\r\n\
                 Content-Type: application/pdf; name=\"big.pdf\"\r\n\
                 Content-Transfer-Encoding: base64\r\n\r\n{body}\r\n--b--\r\n"
            );
            let outline = Outline::read(&mut raw.as_bytes(), OUTLINE_LIMIT).unwrap();
            assert!(outline.bytes.len() < 64 * 1024);
            let got = files(&mut Cursor::new(raw.as_bytes())).unwrap();
            assert_eq!((got.list.len(), got.cut), (1, false));
            let f = &got.list[0];
            assert_eq!((f.name.as_str(), f.size), ("big.pdf", data.len() as u64));
            assert!(read(f, raw.as_bytes()) == data);
        }
    }

    /// A MIME field over its limit stops the parse, as for the clean text, also
    /// if its value looks like base64.
    #[test]
    fn a_long_mime_field_gives_no_file() {
        for fold in ["", "\r\n ", "\r\n\t"] {
            for (len, files_in_list) in [(15_000, 1), (20_000, 0), (200_000, 0)] {
                let raw = format!(
                    "Content-Type: application/pdf;{fold}name={}\r\n\r\nabc",
                    "A".repeat(len)
                );
                let got = files(&mut Cursor::new(raw.as_bytes())).unwrap();
                assert_eq!(
                    (got.list.len(), got.cut),
                    (files_in_list, files_in_list == 0),
                    "{fold:?} {len}"
                );
            }
        }
    }

    /// Past the limit of the outline, `cut` is true, and the files before
    /// it stay in the list.
    #[test]
    fn a_full_outline_keeps_the_files_before_it() {
        let text = "a b c d e f\r\n".repeat(100);
        let one =
            |n: usize| format!("--b\r\nContent-Type: text/csv; name={n}.csv\r\n\r\n{text}\r\n");
        let raw = format!(
            "Content-Type: multipart/mixed; boundary=b\r\n\r\n{}{}{}--b--\r\n",
            one(1),
            one(2),
            one(3)
        );
        let cut = Outline::read(&mut raw.as_bytes(), 3000).unwrap().files();
        assert!(cut.cut);
        let names: Vec<&str> = cut.list.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["1.csv", "2.csv"]);
        let all = files(&mut Cursor::new(raw.as_bytes())).unwrap();
        assert_eq!((all.list.len(), all.cut), (3, false));
    }

    #[test]
    fn a_file_name_is_safe() {
        for (raw, want) in [
            ("report.pdf", "report.pdf"),
            ("../../etc/passwd", "passwd"),
            ("C:\\Users\\a\\b.doc", "b.doc"),
            (".bashrc", "bashrc"),
            ("a\u{202e}fdp.exe", "afdp.exe"),
            ("a\r\nSet-Cookie: x.txt", "aSet-Cookie_ x.txt"),
            ("Q4 \"final\" <v2>?.xlsx", "Q4 _final_ _v2__.xlsx"),
            ("con", "_con"),
            ("LPT1.txt", "_LPT1.txt"),
            ("Console.txt", "Console.txt"),
            ("Résumé 履歴書.pdf", "Résumé 履歴書.pdf"),
            ("...", "file-3.pdf"),
            ("a/", "file-3.pdf"),
        ] {
            assert_eq!(file_name(raw, 2, "application/pdf"), want, "{raw:?}");
        }
        let long = file_name(&format!("{}.pdf", "é".repeat(5000)), 0, "");
        assert!(long.len() <= FILE_NAME_LIMIT && long.ends_with("é.pdf"));
        assert_eq!(file_name("", 0, "message/rfc822"), "file-1.eml");
    }

    /// For any name: the rules hold, and a clean name does not change.
    #[test]
    fn a_clean_name_keeps_the_rules() {
        const PIECES: [&str; 20] = [
            "a", ".", " ", "/", "\\", "con", "NUL", "com1", "\"", "\r\n", "\u{202e}", "\u{200b}",
            "é", "漢", ":", "%", ";", "pdf", "\0", "\u{a0}",
        ];
        let mut r = Rng(0x2545_f491_4f6c_dd1d);
        for _ in 0..20_000 {
            let n = [4, 12, 400][r.next(3)];
            let raw: String = (0..r.next(n))
                .map(|_| PIECES[r.next(PIECES.len())])
                .collect();
            let name = file_name(&raw, 0, "");
            assert!(!name.is_empty() && name.len() <= FILE_NAME_LIMIT, "{raw:?}");
            assert!(
                !name.contains(|c: char| hidden(c) || "/\\<>:\"|?*".contains(c)),
                "{raw:?} gives {name:?}"
            );
            let edge = |c: char| c == '.' || c.is_whitespace();
            assert!(!name.starts_with(edge) && !name.ends_with(edge), "{name:?}");
            assert!(
                !device(name.split('.').next().unwrap().trim_end()),
                "{name:?}"
            );
            assert_eq!(file_name(&name, 0, ""), name);
        }
    }
}
