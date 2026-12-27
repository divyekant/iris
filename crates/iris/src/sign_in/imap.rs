//! The two calls of an IMAP account: a new account, and a new password.

use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::post;
use axum::{Json, Router};
use iris_auth::Secret;
use iris_store::Store;
use serde::Deserialize;

use super::{bad, conflict, gone, new_account, not_saved, read, Answer, Refusal, BODY_LIMIT};
use crate::engine::{self, ImapServer};

struct Imap {
    store: Arc<Store>,
    /// Held by the one check of a password.
    one: Mutex<()>,
}

/// The calls under `/api`, for `iris_api::router_with_engine`.
pub fn calls(store: Arc<Store>) -> Router {
    let s = Imap {
        store,
        one: Mutex::default(),
    };
    Router::new()
        .route("/api/accounts/imap", post(add_imap))
        .route("/api/accounts/{id}/password", post(new_password))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .with_state(Arc::new(s))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewImap {
    address: String,
    host: String,
    port: Option<u16>,
    user: Option<String>,
    password: Secret,
}

async fn add_imap(State(s): State<Arc<Imap>>, body: Bytes) -> Answer {
    let b: NewImap = read(&body)?;
    let address = b.address.trim();
    crate::check_mail_address(address).map_err(bad)?;
    let host = b.host.trim();
    if host.is_empty() || b.port == Some(0) {
        return Err(bad("give the name of the IMAP server"));
    }
    let user = b.user.as_deref().map(str::trim).filter(|u| !u.is_empty());
    let server = ImapServer {
        host: host.to_string(),
        port: b.port.unwrap_or(993),
        user: user.unwrap_or(address).to_string(),
    };
    let sealed = s.check_password(address, &server, &b.password)?;
    let imap = (server.host.as_str(), server.port, server.user.as_str());
    let saved = s
        .store
        .add_account_secret("imap", address, Some(imap), &sealed, engine::STATE_OK);
    let id = new_account(saved, address).map_err(conflict)?;
    Ok(Json(serde_json::json!({ "account": id, "address": address })).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewPassword {
    password: Secret,
}

async fn new_password(State(s): State<Arc<Imap>>, Path(id): Path<i64>, body: Bytes) -> Answer {
    let b: NewPassword = read(&body)?;
    let internal = |e| Refusal(StatusCode::INTERNAL_SERVER_ERROR, not_saved(e));
    let (address, server) = engine::imap_of(&s.store, id)
        .map_err(internal)?
        .ok_or_else(|| conflict("this account has no IMAP password"))?;
    let sealed = s.check_password(&address, &server, &b.password)?;
    let saved = s
        .store
        .renew_account_secret(id, &sealed, engine::STATE_OK)
        .map_err(|e| internal(e.into()))?;
    if !saved {
        return Err(conflict(gone()));
    }
    Ok(Json(serde_json::json!({ "account": id, "address": address })).into_response())
}

impl Imap {
    /// Signs in one time to check the password, and seals it.
    fn check_password(
        &self,
        address: &str,
        server: &ImapServer,
        password: &Secret,
    ) -> Result<Vec<u8>, Refusal> {
        if password.expose().is_empty() {
            return Err(bad("give the password"));
        }
        let _one = match self.one.try_lock() {
            Ok(one) => one,
            Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => {
                return Err(conflict(
                    "Iris checks another password now. Try again in a minute.",
                ))
            }
        };
        let mail = engine::imap_provider(address, server).map_err(|e| bad(e.to_string()))?;
        match mail.profile(password.expose()) {
            Ok(_) => {}
            Err(iris_provider::Error::Unauthorized) => {
                return Err(bad("The server refused the user name or the password."))
            }
            Err(iris_provider::Error::Transport(_)) => {
                return Err(Refusal(
                    StatusCode::BAD_GATEWAY,
                    "Iris cannot reach this server with TLS. Check its name and its port.".into(),
                ))
            }
            Err(_) => {
                return Err(Refusal(
                    StatusCode::BAD_GATEWAY,
                    "The server gave an answer that Iris cannot use.".into(),
                ))
            }
        }
        self.store
            .seal(password.expose().as_bytes())
            .map_err(|e| Refusal(StatusCode::INTERNAL_SERVER_ERROR, not_saved(e.into())))
    }
}
