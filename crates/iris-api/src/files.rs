//! The files of a mail (`docs/specs/2026-12-25-one-mail-undo-and-files.md`,
//! section 3): the list, and the download of one file.

use std::fs::File;
use std::sync::{Mutex, PoisonError};

use iris_clean::{FileBytes, FilePart};
use iris_store::{Kind, Store};
use rusqlite::OptionalExtension;
use serde::Serialize;

use crate::{Error, Result};

/// The files of one mail.
#[derive(Debug, Serialize)]
pub struct MailFiles {
    /// The SHA-256 of the content that the list comes from. An index has a
    /// meaning only with it.
    pub version: String,
    pub files: Vec<MailFile>,
    /// True if a limit stopped the list: the mail can have more files.
    pub cut: bool,
    /// The reason why Iris does not give the files, or null.
    pub blocked: Option<&'static str>,
}

#[derive(Debug, Serialize)]
pub struct MailFile {
    pub index: usize,
    /// The clean name ([`iris_clean::file_name`]).
    pub name: String,
    /// The type that the mail names. Do not trust it.
    #[serde(rename = "type")]
    pub mime_type: String,
    pub size: u64,
}

const HOSTILE: &str = "This mail can be hostile, so Iris does not give its files.";
const NOT_CHECKED: &str = "Iris did not check the links of this mail yet. Try again soon.";

/// One parse at a time in the process: its memory has a fixed bound
/// ([`iris_clean::OUTLINE_LIMIT`]), and two requests must not add up.
static PARSE: Mutex<()> = Mutex::new(());

/// The content hash of the mail, and the reason why its files are blocked.
/// `None` when no mail has the ID. A mail with no raw file is a 409: Iris
/// does not call the provider for a file. The old file of a mail with no
/// `fetched_at` can be damaged (spec 1 section 4.8), so it is no raw file.
fn content(store: &Store, id: &str) -> Result<Option<(String, Option<&'static str>)>> {
    let row = crate::read::row_of(id, Kind::Message)?;
    let found: Option<(Option<String>, bool, bool)> = store.read(|c| {
        Ok(c.query_row(
            concat!(
                "SELECT CASE WHEN m.fetched_at IS NOT NULL THEN m.content_sha256 END, ",
                iris_store::hostile_mail!(),
                ", ",
                iris_store::may_be_hostile!(),
                " FROM message m WHERE m.id = ?1"
            ),
            [row],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?)
    })?;
    let Some((sha, hostile, waits)) = found else {
        return Ok(None);
    };
    let sha = sha.ok_or_else(no_source)?;
    let blocked = if hostile {
        Some(HOSTILE)
    } else if waits {
        Some(NOT_CHECKED)
    } else {
        None
    };
    Ok(Some((sha, blocked)))
}

fn no_source() -> Error {
    Error::Conflict(
        "Iris does not have the source of this mail, so it cannot read its files.".into(),
    )
}

/// The raw file of the content `sha`, and its files. The caller got `sha`
/// from the store, and a content file never changes.
fn parse(store: &Store, sha: &str) -> Result<(File, iris_clean::Files)> {
    let mut raw = store
        .content_path(sha)
        .and_then(|p| File::open(p).ok())
        .ok_or_else(no_source)?;
    let _one = PARSE.lock().unwrap_or_else(PoisonError::into_inner);
    let found = iris_clean::files(&mut raw).map_err(|e| Error::Store(e.into()))?;
    Ok((raw, found))
}

/// The files of the mail `id` (`m-<n>`), or `None` when no mail has the ID.
pub fn mail_files(store: &Store, id: &str) -> Result<Option<MailFiles>> {
    let Some((version, blocked)) = content(store, id)? else {
        return Ok(None);
    };
    let (_, found) = parse(store, &version)?;
    let files = found.list.into_iter().enumerate();
    Ok(Some(MailFiles {
        files: files
            .map(|(index, f)| MailFile {
                index,
                name: f.name,
                mime_type: f.mime_type,
                size: f.size,
            })
            .collect(),
        version,
        cut: found.cut,
        blocked,
    }))
}

/// The file `index` of the mail `id`, and its bytes. `version` is the value
/// of the list ([`mail_files`]): when the mail has other content now, the
/// index can name another file, so this is [`Error::Conflict`]. A blocked
/// mail is [`Error::Conflict`] too. Gives `None` when no mail has the ID, or
/// when the list has no such index.
pub fn mail_file(
    store: &Store,
    id: &str,
    index: &str,
    version: &str,
) -> Result<Option<(FilePart, FileBytes<File>)>> {
    if version.len() != 64
        || !version
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Err(Error::Query(
            "version must be the version of the list".into(),
        ));
    }
    let Some((now, blocked)) = content(store, id)? else {
        return Ok(None);
    };
    if let Some(why) = blocked {
        return Err(Error::Conflict(why.into()));
    }
    if now != version {
        return Err(Error::Conflict(
            "This mail changed after the list of its files. Read the list again.".into(),
        ));
    }
    let Ok(index) = index.parse::<usize>() else {
        return Ok(None);
    };
    let (raw, mut found) = parse(store, &now)?;
    if index >= found.list.len() {
        return Ok(None);
    }
    let file = found.list.swap_remove(index);
    let bytes = file.open(raw).map_err(|e| Error::Store(e.into()))?;
    Ok(Some((file, bytes)))
}

/// The `Content-Disposition` of a download, always `attachment`: the name
/// with ASCII only for an old client, and the full name (RFC 8187). `name` is
/// a clean name, so it has no quote, no backslash and no control character.
pub(crate) fn disposition(name: &str) -> String {
    let ascii: String = name
        .chars()
        .map(|c| match c {
            ' '..='~' if !matches!(c, '"' | '\\' | '%') => c,
            _ => '_',
        })
        .collect();
    let mut full = String::with_capacity(name.len());
    for b in name.bytes() {
        if b.is_ascii_alphanumeric() || b"!#$&+-.^_`|~".contains(&b) {
            full.push(b.into());
        } else {
            full.push_str(&format!("%{b:02X}"));
        }
    }
    format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{full}")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// For any name of a mail: one header line, `attachment`, and the full
    /// name comes back.
    #[test]
    fn a_disposition_keeps_the_name_and_nothing_else() {
        const PIECES: [&str; 14] = [
            "a", ".pdf", " ", "\"", "\\", "\r\n", ";", "%", "=", "é", "漢", "'", "\0", "*",
        ];
        let mut x: u64 = 0x2545_f491_4f6c_dd1d;
        for _ in 0..20_000 {
            let mut raw = String::new();
            loop {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                if x.is_multiple_of(9) {
                    break;
                }
                raw.push_str(PIECES[(x >> 8) as usize % PIECES.len()]);
            }
            // The header is safe also for a name that is not clean.
            for name in [iris_clean::file_name(&raw, 0, ""), raw] {
                let d = disposition(&name);
                assert!(d.bytes().all(|b| (b' '..=b'~').contains(&b)), "{d:?}");
                let rest = d.strip_prefix("attachment; filename=\"").unwrap();
                let (ascii, full) = rest.split_once("\"; filename*=UTF-8''").unwrap();
                assert!(!ascii.contains(['"', '\\', '%']), "{d:?}");
                assert!(!full.contains([';', '"', ' ', '\'', '*']), "{d:?}");
                let mut bytes = Vec::new();
                let mut parts = full.split('%');
                bytes.extend(parts.next().unwrap().bytes());
                for p in parts {
                    bytes.push(u8::from_str_radix(&p[..2], 16).unwrap());
                    bytes.extend(p[2..].bytes());
                }
                assert_eq!(String::from_utf8(bytes).unwrap(), name);
            }
        }
    }
}
