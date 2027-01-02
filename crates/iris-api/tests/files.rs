//! Tests of the files of a mail (card R6-42,
//! `docs/specs/2026-12-25-one-mail-undo-and-files.md`, section 3).

use std::path::PathBuf;
use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{header, HeaderMap, Request, StatusCode};
use iris_api::Auth;
use iris_store::{Header, NewMessage, Store};
use serde_json::{json, Value};
use tower::ServiceExt;

const PDF: &[u8] = b"%PDF-1.4 <script>alert(1)</script>\r\n\xff\x00 end";
/// `PDF` in base64, on two lines.
const PDF_B64: &str = "JVBERi0xLjQgPHNjcmlwdD5hbGVydCgxKTwvc2Ny\r\naXB0Pg0K/wAgZW5k";

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn mail() -> String {
    format!(
        "From: a@example.com\r\nSubject: Files\r\n\
         Content-Type: multipart/mixed; boundary=m\r\n\r\n\
         --m\r\nContent-Type: multipart/alternative; boundary=a\r\n\r\n\
         --a\r\nContent-Type: text/plain\r\n\r\nHi\r\n\
         --a\r\nContent-Type: text/calendar\r\n\r\nBEGIN:VCALENDAR\r\n--a--\r\n\
         --m\r\nContent-Type: text/html; name=\"../r\u{e9}sum\u{e9} \u{202e}fdp.html\"\r\n\
         Content-Transfer-Encoding: base64\r\n\r\n{PDF_B64}\r\n\
         --m\r\nContent-Type: image/png\r\nContent-ID: <logo>\r\n\r\nxxxx\r\n\
         --m\r\nContent-Type: image/png; name=photo.png\r\nContent-Disposition: inline\r\n\r\nyyyy\r\n\
         --m\r\nContent-Type: message/rfc822\r\n\r\nSubject: Inner\r\n\
         Content-Type: application/pdf; name=inner.pdf\r\n\r\nzz\r\n\
         --m--\r\n"
    )
}

/// A store with the mail as message 1.
fn store(name: &str) -> (TempDir, Arc<Store>) {
    let dir = std::env::temp_dir().join(format!("iris-api-files-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let dir = TempDir(dir);
    let s = Store::open(&dir.0).unwrap();
    let a = s.add_account("gmail", "owner@example.com").unwrap();
    s.put_labels(
        a,
        &[("INBOX", "INBOX", "system"), ("SPAM", "SPAM", "system")],
    )
    .unwrap();
    s.put_messages(
        a,
        &[NewMessage {
            provider_id: "g1".into(),
            thread_provider_id: "t1".into(),
            labels: vec!["INBOX".into()],
            header: Header {
                from_addr: Some("a@example.com".into()),
                ..Default::default()
            },
            ..Default::default()
        }],
    )
    .unwrap();
    let s = Arc::new(s);
    set(&s, mail().as_bytes());
    // The content waits for its link check: end it.
    sql(&s, "DELETE FROM link_check");
    (dir, s)
}

fn set(s: &Store, raw: &[u8]) {
    let sha = s.put_content(raw).unwrap();
    sql(
        s,
        &format!("UPDATE message SET content_sha256 = '{sha}', fetched_at = 1 WHERE id = 1"),
    );
}

fn sql(s: &Store, sql: &str) {
    s.write(|tx| Ok(tx.execute_batch(sql)?)).unwrap();
}

async fn get(s: &Arc<Store>, uri: &str) -> (StatusCode, Vec<u8>, HeaderMap) {
    let auth = Arc::new(Auth::new("127.0.0.1:4800".parse().unwrap()).unwrap());
    let req = Request::get(uri)
        .header("host", "127.0.0.1:4800")
        .header("authorization", auth.bearer())
        .body(Body::empty())
        .unwrap();
    let res = iris_api::router(s.clone(), auth)
        .oneshot(req)
        .await
        .unwrap();
    let (code, headers) = (res.status(), res.headers().clone());
    let body = to_bytes(res.into_body(), 64 << 20).await.unwrap();
    (code, body.to_vec(), headers)
}

async fn list(s: &Arc<Store>) -> Value {
    let (code, body, _) = get(s, "/api/messages/m-1/files").await;
    assert_eq!(code, StatusCode::OK);
    serde_json::from_slice(&body).unwrap()
}

fn uri(list: &Value, index: &str) -> String {
    let version = list["version"].as_str().unwrap();
    format!("/api/messages/m-1/files/{index}?version={version}")
}

/// The list has each file with a safe name. A picture of the body with no
/// name, the calendar version and the files of the attached mail are not in it.
#[tokio::test]
async fn lists_and_downloads_each_file() {
    let (_dir, s) = store("list");
    let l = list(&s).await;
    assert_eq!(
        l["files"],
        json!([
            {"index": 0, "name": "résumé fdp.html", "type": "text/html", "size": PDF.len()},
            {"index": 1, "name": "photo.png", "type": "image/png", "size": 4},
            {"index": 2, "name": "file-3.eml", "type": "message/rfc822", "size": 67},
        ])
    );
    assert_eq!((&l["cut"], &l["blocked"]), (&json!(false), &Value::Null));

    let (code, body, h) = get(&s, &uri(&l, "0")).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(body, PDF);
    assert_eq!(h[header::CONTENT_TYPE], "application/octet-stream");
    assert_eq!(h[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert_eq!(h[header::CONTENT_LENGTH], PDF.len().to_string().as_str());
    assert_eq!(
        h[header::CONTENT_DISPOSITION],
        "attachment; filename=\"r_sum_ fdp.html\"; \
         filename*=UTF-8''r%C3%A9sum%C3%A9%20fdp.html"
    );
    let (_, body, h) = get(&s, &uri(&l, "2")).await;
    assert!(body.starts_with(b"Subject: Inner\r\n") && body.ends_with(b"zz"));
    assert_eq!(h[header::CONTENT_TYPE], "application/octet-stream");

    for index in ["3", "-1", "x", "99999999999999999999999"] {
        let (code, _, _) = get(&s, &uri(&l, index)).await;
        assert_eq!(code, StatusCode::NOT_FOUND, "{index}");
    }
    for (path, want) in [
        ("m-9/files", 404),
        ("t-1/files", 400),
        ("m-1/files/0", 400),
        ("m-1/files/0?version=", 400),
        ("m-1/files/0?version=../../etc", 400),
    ] {
        let (code, _, _) = get(&s, &format!("/api/messages/{path}")).await;
        assert_eq!(code.as_u16(), want, "{path}");
    }
}

/// The state after verify finds a damaged content file and cannot fetch the
/// mail again (spec 1 section 4.8): the mail is not fetched, and it keeps its
/// hash. No read gives a byte of the damaged file. A new fetch ends this.
#[tokio::test]
async fn a_mail_that_is_not_fetched_gives_no_byte_of_its_old_file() {
    let (_dir, s) = store("missing");
    let l = list(&s).await;
    let paths = [
        "/api/messages/m-1/raw".to_string(),
        "/api/messages/m-1/files".to_string(),
        uri(&l, "0"),
    ];
    let codes = async |s: &Arc<Store>| {
        let mut codes = Vec::new();
        for p in &paths {
            codes.push(get(s, p).await.0.as_u16());
        }
        codes
    };
    assert_eq!(codes(&s).await, [200, 200, 200]);

    sql(&s, "UPDATE message SET fetched_at = NULL WHERE id = 1");
    assert_eq!(codes(&s).await, [404, 409, 409]);

    set(&s, mail().as_bytes());
    assert_eq!(codes(&s).await, [200, 200, 200]);
}

/// Hostile mail, in each way that Iris knows, gives no byte of a file. After
/// the person releases it, the file opens.
#[tokio::test]
async fn hostile_mail_gives_no_file() {
    let (_dir, s) = store("hostile");
    let file = uri(&list(&s).await, "0");
    for (on, off) in [
        (
            "UPDATE message SET hostile = '[\"links\"]' WHERE id = 1",
            "UPDATE message SET hostile = '[]' WHERE id = 1",
        ),
        (
            "INSERT INTO link_check(message_id) VALUES (1)",
            "DELETE FROM link_check",
        ),
        (
            "INSERT INTO message_label(message_id, label_id)
             SELECT 1, id FROM label WHERE provider_id = 'SPAM'",
            "DELETE FROM message_label
             WHERE label_id = (SELECT id FROM label WHERE provider_id = 'SPAM')",
        ),
        (
            "INSERT INTO sender(address, kind) VALUES ('A@example.com', 'hostile')",
            "DELETE FROM sender",
        ),
    ] {
        sql(&s, on);
        let (code, body, _) = get(&s, &file).await;
        assert_eq!(code, StatusCode::CONFLICT, "{on}");
        let v: Value = serde_json::from_slice(&body).unwrap();
        let l = list(&s).await;
        assert_eq!(l["blocked"], v["error"], "{on}");
        assert_eq!(l["files"].as_array().unwrap().len(), 3);
        sql(&s, off);
        sql(&s, "DELETE FROM link_check");
        assert_eq!(get(&s, &file).await.0, StatusCode::OK, "{off}");
    }
}

/// A draft that changes after the list gives a 409, and not another file.
/// Mail with no raw file is a 409 with the reason.
#[tokio::test]
async fn an_index_is_only_for_its_content() {
    let (_dir, s) = store("version");
    let old = list(&s).await;
    set(&s, mail().replace("photo.png", "other.png").as_bytes());
    sql(&s, "DELETE FROM link_check");
    assert_eq!(get(&s, &uri(&old, "1")).await.0, StatusCode::CONFLICT);
    let new = list(&s).await;
    assert_ne!(new["version"], old["version"]);
    assert_eq!(new["files"][1]["name"], "other.png");
    assert_eq!(get(&s, &uri(&new, "1")).await.0, StatusCode::OK);

    std::fs::remove_file(s.content_path(new["version"].as_str().unwrap()).unwrap()).unwrap();
    for path in ["/api/messages/m-1/files".to_string(), uri(&new, "1")] {
        let (code, body, _) = get(&s, &path).await;
        assert_eq!(code, StatusCode::CONFLICT);
        assert!(String::from_utf8(body).unwrap().contains("source"));
    }
    sql(&s, "UPDATE message SET content_sha256 = NULL");
    let (code, _, _) = get(&s, "/api/messages/m-1/files").await;
    assert_eq!(code, StatusCode::CONFLICT);
}

/// The cleanup deletes the raw file during a download: the open file stays
/// readable to its end.
#[test]
fn a_download_reads_to_its_end() {
    let (_dir, s) = store("open");
    let big = "QUJD".repeat(500_000);
    let raw = format!(
        "Content-Type: application/zip; name=a.zip\r\n\
         Content-Transfer-Encoding: base64\r\n\r\n{big}\r\n"
    );
    set(&s, raw.as_bytes());
    sql(&s, "DELETE FROM link_check");
    let l = iris_api::mail_files(&s, "m-1").unwrap().unwrap();
    let (file, mut bytes) = iris_api::mail_file(&s, "m-1", "0", &l.version)
        .unwrap()
        .unwrap();
    let mut n = bytes.next_chunk().unwrap().unwrap().len();
    std::fs::remove_file(s.content_path(&l.version).unwrap()).unwrap();
    while let Some(b) = bytes.next_chunk().unwrap() {
        n += b.len();
    }
    assert_eq!((n as u64, n), (file.size, 1_500_000));
}
