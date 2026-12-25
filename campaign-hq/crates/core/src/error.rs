//! One error type for every handler and helper. Each error becomes
//! `{"error":{"code":"not_found","message":"We could not find that flow."}}` with the right status.
//! The message is shown to the person as is, so write it for them.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    /// 400: the request itself was wrong.
    #[error("{0}")]
    BadRequest(String),
    /// 401: not signed in.
    #[error("Please sign in to continue.")]
    Unauthorized,
    /// 403: signed in, but not allowed.
    #[error("{0}")]
    Forbidden(String),
    /// 404
    #[error("{0}")]
    NotFound(String),
    /// 409: clashes with something that already exists.
    #[error("{0}")]
    Conflict(String),
    /// 422: a form problem the person can fix.
    #[error("{0}")]
    Unprocessable(String),
    /// 429: too many attempts.
    #[error("{0}")]
    TooMany(String),
    /// 502: ActBlue, Meta, Google or Claude said no.
    #[error("{0}")]
    Upstream(String),
    /// 500: logged in detail, shown as "Something went wrong on our side."
    #[error("Something went wrong on our side.")]
    Internal(anyhow::Error),
}

pub type Result<T, E = AppError> = std::result::Result<T, E>;

/// 400
pub fn bad(msg: impl Into<String>) -> AppError {
    AppError::BadRequest(msg.into())
}
/// 422, a form problem the person can fix.
pub fn invalid(msg: impl Into<String>) -> AppError {
    AppError::Unprocessable(msg.into())
}
/// 404 "We could not find that <what>."
pub fn not_found(what: &str) -> AppError {
    AppError::NotFound(format!("We could not find that {what}."))
}
/// 403
pub fn forbidden(msg: impl Into<String>) -> AppError {
    AppError::Forbidden(msg.into())
}
/// 502, an outside service said no.
pub fn upstream(msg: impl Into<String>) -> AppError {
    AppError::Upstream(msg.into())
}
/// 409
pub fn conflict(msg: impl Into<String>) -> AppError {
    AppError::Conflict(msg.into())
}
/// 500 with a detail for the log (never shown to the person).
pub fn internal(msg: impl std::fmt::Display) -> AppError {
    AppError::Internal(anyhow::anyhow!("{msg}"))
}

impl AppError {
    pub fn status(&self) -> StatusCode {
        match self {
            AppError::BadRequest(_) => StatusCode::BAD_REQUEST,
            AppError::Unauthorized => StatusCode::UNAUTHORIZED,
            AppError::Forbidden(_) => StatusCode::FORBIDDEN,
            AppError::NotFound(_) => StatusCode::NOT_FOUND,
            AppError::Conflict(_) => StatusCode::CONFLICT,
            AppError::Unprocessable(_) => StatusCode::UNPROCESSABLE_ENTITY,
            AppError::TooMany(_) => StatusCode::TOO_MANY_REQUESTS,
            AppError::Upstream(_) => StatusCode::BAD_GATEWAY,
            AppError::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    /// The machine-readable code in the reply.
    pub fn code(&self) -> &'static str {
        match self {
            AppError::BadRequest(_) => "bad_request",
            AppError::Unauthorized => "unauthorized",
            AppError::Forbidden(_) => "forbidden",
            AppError::NotFound(_) => "not_found",
            AppError::Conflict(_) => "conflict",
            AppError::Unprocessable(_) => "invalid",
            AppError::TooMany(_) => "too_many",
            AppError::Upstream(_) => "upstream",
            AppError::Internal(_) => "internal",
        }
    }

    /// The text a person sees.
    pub fn message(&self) -> String {
        self.to_string()
    }

    /// A short reason for logs and failed jobs (includes the detail of internal errors).
    pub fn reason(&self) -> String {
        match self {
            AppError::Internal(e) => {
                let mut s = format!("Something went wrong on our side: {e:#}");
                if s.len() > 500 {
                    let mut cut = 500;
                    while !s.is_char_boundary(cut) {
                        cut -= 1;
                    }
                    s.truncate(cut);
                }
                s
            }
            other => other.message(),
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        if let AppError::Internal(e) = &self {
            tracing::error!(error = %format!("{e:#}"), "internal error");
        }
        let body = json!({ "error": { "code": self.code(), "message": self.message() } });
        (self.status(), Json(body)).into_response()
    }
}

macro_rules! internal_from {
    ($($t:ty),* $(,)?) => {
        $(impl From<$t> for AppError {
            fn from(e: $t) -> Self { AppError::Internal(anyhow::Error::new(e)) }
        })*
    };
}
internal_from!(
    r2d2::Error,
    serde_json::Error,
    reqwest::Error,
    tokio::task::JoinError,
);

/// What to say when the disk is full or the records are damaged (the usual "our side" message would not help).
pub const DISK_FULL: &str =
    "This computer is out of free space, so nothing was saved. Free some space, then try again.";
pub const DAMAGED: &str =
    "Campaign HQ cannot read its records: the file looks damaged. Close Campaign HQ and do not delete anything. \
     Restore your latest backup, or ask for help.";

impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode;
        match e.sqlite_error_code() {
            Some(ErrorCode::DiskFull) => AppError::Unprocessable(DISK_FULL.into()),
            Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) => {
                tracing::error!(error = %e, "the database looks damaged");
                AppError::Unprocessable(DAMAGED.into())
            }
            _ => AppError::Internal(anyhow::Error::new(e)),
        }
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        if e.kind() == std::io::ErrorKind::StorageFull {
            return AppError::Unprocessable(DISK_FULL.into());
        }
        AppError::Internal(anyhow::Error::new(e))
    }
}

impl From<anyhow::Error> for AppError {
    fn from(e: anyhow::Error) -> Self {
        AppError::Internal(e)
    }
}
