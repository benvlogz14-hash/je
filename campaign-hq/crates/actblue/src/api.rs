//! ActBlue's CSV API (docs/research/actblue-data.md, section 2): `POST /api/v1/csvs` starts an export,
//! `GET /api/v1/csvs/{id}` says when it is ready and gives a short-lived download address, which is fetched with no
//! sign-in header. HTTP Basic auth with the client UUID and secret. The base address is
//! `http::endpoint("ACTBLUE_API", "https://secure.actblue.com")` so tests point it at a stand-in.
//!
//! The download address is never logged: until it expires anyone holding it can download donor details.

use hq_core::prelude::*;
use serde_json::Value;

pub const DEFAULT_BASE: &str = "https://secure.actblue.com";
/// The id ActBlue answers "CSV request not found" for, used to check a credential without starting an export.
pub const NIL_ID: &str = "00000000-0000-0000-0000-000000000000";

/// The four documented `csv_type` values (we use the first three; managed forms include other groups' gifts).
pub const PAID: &str = "paid_contributions";
pub const REFUNDED: &str = "refunded_contributions";
pub const CANCELLED: &str = "cancelled_recurring_contributions";

pub fn type_label(t: &str) -> &'static str {
    match t {
        PAID => "gifts",
        REFUNDED => "refunds",
        CANCELLED => "cancelled monthly gifts",
        _ => "records",
    }
}

#[derive(Clone)]
pub struct Creds {
    pub client_id: String,
    pub client_secret: String,
}

/// What went wrong talking to ActBlue, in words a person can act on.
#[derive(Debug, Clone, PartialEq)]
pub enum ApiError {
    /// 401: ActBlue did not accept the id and secret.
    BadCreds,
    /// 429: ActBlue asked us to wait ten minutes.
    Slow,
    /// ActBlue's front door refused the request before checking the sign-in (an HTML "Forbidden" page).
    Refused,
    /// Anything else, already in plain words.
    Other(String),
}

impl ApiError {
    pub fn message(&self) -> String {
        match self {
            ApiError::BadCreds => "ActBlue did not accept the API client id and secret. Please check them on \
                                   ActBlue (Admin, API Credentials) and paste them again."
                .into(),
            ApiError::Slow => "ActBlue asked us to slow down. We will try again in 10 minutes.".into(),
            ApiError::Refused => "ActBlue's website refused the request before checking the credentials. \
                                  Please try again later; if it keeps happening, ActBlue support can help."
                .into(),
            ApiError::Other(m) => m.clone(),
        }
    }
}

impl From<ApiError> for AppError {
    fn from(e: ApiError) -> AppError {
        match e {
            ApiError::BadCreds => invalid(e.message()),
            ApiError::Slow => AppError::TooMany(e.message()),
            _ => upstream(e.message()),
        }
    }
}

pub fn base() -> String {
    http::endpoint("ACTBLUE_API", DEFAULT_BASE)
}

fn net(e: reqwest::Error) -> ApiError {
    if e.is_timeout() {
        ApiError::Other("ActBlue took too long to answer. We will try again soon.".into())
    } else {
        ApiError::Other("We could not reach ActBlue. Please check the internet connection and try again.".into())
    }
}

/// The first message in ActBlue's `{"errors":[{"message":"..."}]}` body, if any.
fn their_message(body: &str) -> Option<String> {
    let v: Value = serde_json::from_str(body).ok()?;
    let m = v.pointer("/errors/0/message")?.as_str()?.trim().to_string();
    (!m.is_empty()).then(|| m.chars().take(300).collect())
}

fn classify(status: u16, body: &str) -> ApiError {
    match status {
        401 => ApiError::BadCreds,
        429 => ApiError::Slow,
        403 if body.trim_start().starts_with('<') => ApiError::Refused,
        403 => ApiError::BadCreds,
        _ => match their_message(body) {
            Some(m) => ApiError::Other(format!("ActBlue said: {m}")),
            None => ApiError::Other(format!(
                "ActBlue answered with an error ({status}). Please try again later."
            )),
        },
    }
}

/// Checks a credential without starting an export: a good one gets 404 "CSV request not found", a bad one 401.
pub async fn test(state: &AppState, c: &Creds) -> Result<(), ApiError> {
    let res = state
        .http
        .get(format!("{}/api/v1/csvs/{NIL_ID}", base()))
        .basic_auth(&c.client_id, Some(&c.client_secret))
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(net)?;
    let status = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    match status {
        404 | 200 => Ok(()),
        s => Err(classify(s, &body)),
    }
}

/// Starts an export. `to` is exclusive (ActBlue's own example asks for `2020-01-01` to `2020-02-01` for January).
pub async fn create(state: &AppState, c: &Creds, csv_type: &str, from: &str, to: &str) -> Result<String, ApiError> {
    let res = state
        .http
        .post(format!("{}/api/v1/csvs", base()))
        .basic_auth(&c.client_id, Some(&c.client_secret))
        .header("Accept", "application/json")
        .json(&json!({ "csv_type": csv_type, "date_range_start": from, "date_range_end": to }))
        .send()
        .await
        .map_err(net)?;
    let status = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    if status != 202 && status != 200 && status != 201 {
        return Err(classify(status, &body));
    }
    // ActBlue's own example has a stray trailing comma; read leniently.
    let lenient = body.replace(",}", "}").replace(", }", "}");
    let v: Value = serde_json::from_str(&body)
        .or_else(|_| serde_json::from_str(&lenient))
        .map_err(|_| ApiError::Other("ActBlue's answer was not one we could read.".into()))?;
    v.get("id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| ApiError::Other("ActBlue did not give the export a number.".into()))
}

/// Where an export stands.
#[derive(Debug, Clone, PartialEq)]
pub enum Export {
    Working,
    /// Ready, with its (secret, short-lived) download address.
    Ready(String),
    Failed(String),
}

pub async fn status(state: &AppState, c: &Creds, id: &str) -> Result<Export, ApiError> {
    if !id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-') || id.is_empty() || id.len() > 64 {
        return Ok(Export::Failed("ActBlue gave an export number we could not use.".into()));
    }
    let res = state
        .http
        .get(format!("{}/api/v1/csvs/{id}", base()))
        .basic_auth(&c.client_id, Some(&c.client_secret))
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(net)?;
    let st = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    if st == 404 {
        return Ok(Export::Failed("ActBlue no longer has that export.".into()));
    }
    if st >= 400 {
        return Err(classify(st, &body));
    }
    let v: Value = serde_json::from_str(&body)
        .map_err(|_| ApiError::Other("ActBlue's answer was not one we could read.".into()))?;
    let s = v.get("status").and_then(Value::as_str).unwrap_or("");
    let url = v
        .get("download_url")
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|u| !u.trim().is_empty());
    Ok(match (s, url) {
        (_, Some(u)) if s == "complete" || s.is_empty() => Export::Ready(u),
        ("in_progress", _) => Export::Working,
        ("complete", None) => Export::Failed("ActBlue finished the export but gave no file.".into()),
        _ => Export::Failed("ActBlue could not make the export.".into()),
    })
}

/// Downloads a ready export. The address is presigned, so no sign-in header is sent. Only `https` addresses (or the
/// stand-in's own host in tests) are fetched.
pub async fn download(state: &AppState, url: &str) -> Result<Vec<u8>, ApiError> {
    let ok = url.starts_with("https://") || {
        let b = base();
        b.starts_with("http://") && url.starts_with(&b)
    };
    if !ok {
        return Err(ApiError::Other("ActBlue gave a download address we will not use.".into()));
    }
    let res = state.http.get(url).send().await.map_err(net)?;
    let st = res.status().as_u16();
    if st == 403 {
        return Err(ApiError::Other("expired".into()));
    }
    if st >= 400 {
        return Err(ApiError::Other(format!(
            "ActBlue's file could not be downloaded ({st}). We will try again."
        )));
    }
    let bytes = res.bytes().await.map_err(net)?;
    if bytes.len() > 200 * 1024 * 1024 {
        return Err(ApiError::Other("ActBlue's file is too big to read in one go.".into()));
    }
    Ok(bytes.to_vec())
}
