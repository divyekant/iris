//! The sign-in to a mailbox from the page
//! (docs/specs/2026-12-27-sign-in-from-the-page.md).
//!
//! [`imap`] has the two calls of an IMAP account, and [`provider`] the sign-in
//! at Google or Microsoft. This module has what both need: the refusals, and
//! the result of a save. No answer and no text here holds a token, a
//! password, a client secret or a part of the query of a redirect.

pub mod imap;
pub mod provider;

use axum::body::Bytes;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;

use crate::engine;

/// The largest body of a call.
const BODY_LIMIT: usize = 64 * 1024;

type Answer = Result<Response, Refusal>;

struct Failure {
    /// The account that has the address already.
    account: Option<i64>,
    why: String,
}

impl<T: Into<String>> From<T> for Failure {
    fn from(why: T) -> Failure {
        Failure {
            account: None,
            why: why.into(),
        }
    }
}

/// A refusal of a call.
struct Refusal(StatusCode, Failure);

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        let v = serde_json::json!({ "error": self.1.why, "account": self.1.account });
        (self.0, Json(v)).into_response()
    }
}

fn bad(why: impl Into<String>) -> Refusal {
    Refusal(StatusCode::BAD_REQUEST, why.into().into())
}

fn conflict(why: impl Into<Failure>) -> Refusal {
    Refusal(StatusCode::CONFLICT, why.into())
}

/// The result of [`Store::add_account_secret`].
fn new_account(saved: iris_store::Result<Result<i64, i64>>, address: &str) -> Result<i64, Refusal> {
    match saved {
        Ok(Ok(id)) => Ok(id),
        Ok(Err(there)) => Err(conflict(Failure {
            account: Some(there),
            why: format!("Iris has the account {address} already."),
        })),
        Err(e) => Err(not_saved(e.into())),
    }
}

fn gone() -> &'static str {
    "This account is not in Iris any more. Add it as a new account."
}

/// The state of the account refuses the save (409), or the store or the
/// machine has an error (500). Then the log has the reason.
fn not_saved(e: engine::Error) -> Refusal {
    if let engine::Error::Store(iris_store::Error::Account(text)) = &e {
        return conflict(format!("{text}."));
    }
    say!("iris: the sign-in from the page is not saved: {e}");
    Refusal(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Iris could not save the sign-in. Its log has the reason.".into(),
    )
}

/// Reads a body. The error never quotes it, because it can hold a secret.
fn read<'a, T: Deserialize<'a>>(body: &'a Bytes) -> Result<T, Refusal> {
    serde_json::from_slice(body).map_err(|_| bad("the body of the request is not valid"))
}
