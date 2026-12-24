//! Google sign-in for Gmail (the `gmail.readonly` scope), per mailbox. `uid` below is the mailbox's id: the person's
//! user id for their first address, `<user id>~<random>` for the others (see [`crate::store::owns`]).
//! This permission only reads, so an address connected this way cannot send from here.
//!
//! It uses the campaign's own Google sign-in (the OAuth client saved on Settings, Connections, Google Calendar), so
//! the Google Cloud project is the campaign's, not Campaign HQ's. `gmail.readonly` is a restricted scope: a project
//! that is "Internal" to the campaign's Google Workspace can use it for its own people; a project in "Testing" works
//! for up to 100 listed people but Google ends the sign-in every 7 days. The screens say so.

use base64::Engine;
use chrono::Duration as CDuration;
use hq_core::prelude::*;
use sha2::Digest;

pub const SCOPE: &str = "https://www.googleapis.com/auth/gmail.readonly";
pub const CALLBACK: &str = "/oauth/mail/google/callback";

fn accounts_base() -> String {
    http::endpoint("GOOGLE_ACCOUNTS", "https://accounts.google.com")
}
fn oauth_base() -> String {
    http::endpoint("GOOGLE_OAUTH", "https://oauth2.googleapis.com")
}
fn api_base() -> String {
    format!("{}/gmail/v1/users/me", http::endpoint("GOOGLE_API", "https://gmail.googleapis.com"))
}

pub fn refresh_key(uid: &str) -> String {
    format!("mail.{uid}.gmail_refresh")
}
pub(crate) fn access_key(uid: &str) -> String {
    format!("mail.{uid}.gmail_access")
}

/// Whether the campaign's Google sign-in is set up (on the Google Calendar card).
pub async fn client(state: &AppState) -> Result<Option<(String, String)>> {
    let id: Option<String> = state.settings.get("schedule.google.client_id").await?;
    let secret = state.secrets.get("schedule.google.client_secret").await?;
    Ok(match (id, secret) {
        (Some(i), Some(s)) if !i.is_empty() && !s.is_empty() => Some((i, s)),
        _ => None,
    })
}

fn pkce(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier.as_bytes()))
}

/// The address to send the person to on Google.
pub async fn begin(state: &AppState, user: &User) -> Result<String> {
    let (client_id, _) = client(state).await?.ok_or_else(|| {
        invalid("The campaign's Google sign-in is not set up yet. An owner or admin sets it up once on Settings, Connections, Google Calendar.")
    })?;
    let st = ids::token();
    let verifier = ids::token() + &ids::token();
    state
        .secrets
        .set(&format!("mail.oauth.{st}"), &json!({ "verifier": verifier, "user_id": user.id, "at": time::now() }).to_string())
        .await?;
    Ok(format!(
        "{}/o/oauth2/v2/auth?response_type=code&client_id={}&redirect_uri={}&scope={}&access_type=offline&prompt=consent&state={}&code_challenge={}&code_challenge_method=S256",
        accounts_base(),
        urlencoding::encode(&client_id),
        urlencoding::encode(&state.cfg.url(CALLBACK)),
        urlencoding::encode(SCOPE),
        urlencoding::encode(&st),
        urlencoding::encode(&pkce(&verifier)),
    ))
}

fn form(pairs: &[(&str, &str)]) -> String {
    pairs.iter().map(|(k, v)| format!("{}={}", k, urlencoding::encode(v))).collect::<Vec<_>>().join("&")
}

/// A finished sign-in that is not kept yet: the caller decides which of the person's mailboxes it belongs to.
pub struct SignIn {
    pub user: User,
    pub address: String,
    refresh: String,
    access: String,
}

impl SignIn {
    /// Keeps the lasting sign-in in this mailbox's own secrets.
    pub async fn keep(&self, state: &AppState, mailbox: &str) -> Result<()> {
        state.secrets.set(&refresh_key(mailbox), &self.refresh).await?;
        state.secrets.set(&access_key(mailbox), &self.access).await
    }
}

/// Finishes the sign-in: checks the state belongs to this browser's person, swaps the code and asks for the address.
pub async fn finish(state: &AppState, user: Option<User>, st: Option<String>, code: Option<String>, error: Option<String>) -> Result<SignIn> {
    let st = st.filter(|s| s.len() >= 20 && s.len() <= 100).ok_or_else(|| invalid("That sign-in link is not valid. Press Connect again."))?;
    let key = format!("mail.oauth.{st}");
    let saved = state.secrets.get(&key).await?.ok_or_else(|| invalid("That sign-in link was already used or has expired. Press Connect again."))?;
    state.secrets.delete(&key).await?;
    let saved: Value = serde_json::from_str(&saved).unwrap_or_default();
    let at = saved["at"].as_str().and_then(time::parse).unwrap_or_else(|| time::now_utc() - CDuration::days(1));
    if time::now_utc() - at > CDuration::minutes(15) {
        return Err(invalid("That sign-in took too long. Press Connect again."));
    }
    let user = user.ok_or_else(|| invalid("Please sign in to Campaign HQ in this browser, then press Connect again."))?;
    if saved["user_id"].as_str() != Some(user.id.as_str()) {
        return Err(invalid("Please finish connecting in the same browser and account that pressed Connect."));
    }
    if let Some(e) = error {
        return Err(invalid(if e == "access_denied" {
            "You said no on Google's screen, so nothing was connected."
        } else {
            "Google did not finish the sign-in. Please try again."
        }));
    }
    let code = code.ok_or_else(|| invalid("Google did not send a sign-in code. Press Connect again."))?;
    let (client_id, secret) = client(state).await?.ok_or_else(|| invalid("The campaign's Google sign-in is not set up."))?;
    let res = state
        .http
        .post(format!("{}/token", oauth_base()))
        .header("content-type", "application/x-www-form-urlencoded")
        .body(form(&[
            ("code", &code),
            ("client_id", &client_id),
            ("client_secret", &secret),
            ("redirect_uri", &state.cfg.url(CALLBACK)),
            ("grant_type", "authorization_code"),
            ("code_verifier", saved["verifier"].as_str().unwrap_or("")),
        ]))
        .send()
        .await
        .map_err(|_| upstream("Could not reach Google. Check the internet connection and try again."))?;
    let ok = res.status().is_success();
    let v: Value = res.json().await.unwrap_or_default();
    if !ok {
        return Err(match v["error"].as_str() {
            Some("redirect_uri_mismatch") => invalid("Google says the redirect address does not match. Add the address shown on the Email card to the campaign's Google sign-in."),
            Some("invalid_client") | Some("unauthorized_client") => invalid("Google did not accept the campaign's sign-in settings. Check them on the Google Calendar card."),
            _ => invalid("Google did not accept that sign-in. Press Connect again."),
        });
    }
    if !v["scope"].as_str().unwrap_or("").split(' ').any(|s| s == SCOPE || s == "https://mail.google.com/") {
        return Err(invalid("Please tick the box that lets Campaign HQ read your email, then connect again."));
    }
    let refresh = v["refresh_token"].as_str().ok_or_else(|| invalid("Google did not give a lasting sign-in. Press Connect again."))?;
    let exp = time::now_utc() + CDuration::seconds(v["expires_in"].as_i64().unwrap_or(3600) - 60);
    let access = json!({ "token": v["access_token"], "exp": time::fmt(exp) }).to_string();
    let profile = get_with(state, v["access_token"].as_str().unwrap_or(""), "/profile").await?;
    let address = profile["emailAddress"].as_str().filter(|a| a.contains('@')).ok_or_else(|| upstream("Google did not say which address that is. Press Connect again."))?.to_string();
    Ok(SignIn { user, address, refresh: refresh.to_string(), access })
}

async fn access(state: &AppState, uid: &str) -> Result<String> {
    if let Some(s) = state.secrets.get(&access_key(uid)).await? {
        let v: Value = serde_json::from_str(&s).unwrap_or_default();
        if let (Some(t), Some(exp)) = (v["token"].as_str(), v["exp"].as_str().and_then(time::parse)) {
            if exp > time::now_utc() {
                return Ok(t.to_string());
            }
        }
    }
    let rt = state.secrets.get(&refresh_key(uid)).await?.ok_or_else(|| invalid("Your Google sign-in has ended. Connect your email again."))?;
    let (client_id, secret) = client(state).await?.ok_or_else(|| invalid("The campaign's Google sign-in is not set up."))?;
    let res = state
        .http
        .post(format!("{}/token", oauth_base()))
        .header("content-type", "application/x-www-form-urlencoded")
        .body(form(&[("client_id", &client_id), ("client_secret", &secret), ("refresh_token", &rt), ("grant_type", "refresh_token")]))
        .send()
        .await
        .map_err(|_| upstream("Could not reach Google."))?;
    let ok = res.status().is_success();
    let v: Value = res.json().await.unwrap_or_default();
    if !ok {
        return Err(invalid(
            "Google ended the sign-in (a Google project in Testing does this every 7 days). Connect your email again.",
        ));
    }
    let token = v["access_token"].as_str().unwrap_or("").to_string();
    let exp = time::now_utc() + CDuration::seconds(v["expires_in"].as_i64().unwrap_or(3600) - 60);
    state.secrets.set(&access_key(uid), &json!({ "token": token, "exp": time::fmt(exp) }).to_string()).await?;
    Ok(token)
}

async fn get(state: &AppState, uid: &str, path: &str) -> Result<Value> {
    get_with(state, &access(state, uid).await?, path).await
}

async fn get_with(state: &AppState, token: &str, path: &str) -> Result<Value> {
    let res = state
        .http
        .get(format!("{}{path}", api_base()))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| upstream("Could not reach Gmail. Check the internet connection."))?;
    let status = res.status();
    let v: Value = res.json().await.unwrap_or_default();
    if !status.is_success() {
        let reason = v["error"]["message"].as_str().unwrap_or("").to_string();
        tracing::info!(status = status.as_u16(), %reason, "Gmail said no");
        return Err(match status.as_u16() {
            401 => invalid("Your Google sign-in has ended. Connect your email again."),
            403 if reason.to_ascii_lowercase().contains("has not been used") || reason.to_ascii_lowercase().contains("disabled") => {
                invalid("The Gmail API is not turned on in the campaign's Google project. An admin turns it on in Google Cloud, APIs and services.")
            }
            404 => not_found("email"),
            429 => AppError::TooMany("Gmail asked us to slow down. We will try again in a few minutes.".into()),
            _ => upstream("Gmail did not answer as expected. We will try again in a few minutes."),
        });
    }
    Ok(v)
}

/// The ids Gmail lists for a search, newest first, at most `limit`.
async fn list(state: &AppState, uid: &str, q: &str, limit: usize) -> Result<Vec<(String, String)>> {
    let mut out = Vec::new();
    let mut page: Option<String> = None;
    loop {
        let mut path = format!("/messages?maxResults=100&q={}", urlencoding::encode(q));
        if let Some(p) = &page {
            path.push_str(&format!("&pageToken={}", urlencoding::encode(p)));
        }
        let v = get(state, uid, &path).await?;
        for m in v["messages"].as_array().cloned().unwrap_or_default() {
            if let Some(id) = m["id"].as_str() {
                out.push((id.to_string(), m["threadId"].as_str().unwrap_or(id).to_string()));
            }
        }
        page = v["nextPageToken"].as_str().map(str::to_string);
        if page.is_none() || out.len() >= limit {
            break;
        }
    }
    out.truncate(limit);
    Ok(out)
}

pub struct Fetched {
    pub id: String,
    pub thread_id: String,
    pub unread: bool,
    pub sent: bool,
    pub internal: Option<i64>,
    pub raw: Vec<u8>,
}

/// What Google lists: the ids in each place, newest first.
pub struct Listed {
    pub unread: Vec<String>,
    /// In the inbox, and in the Sent mail.
    pub present: Vec<String>,
    pub sent: Vec<String>,
    /// False when Google says the inbox holds emails and lists none.
    pub sure: bool,
}

/// One email as Google keeps it, cut at `max_bytes`.
pub async fn message(state: &AppState, uid: &str, id: &str, max_bytes: usize) -> Result<Fetched> {
    let v = get(state, uid, &format!("/messages/{}?format=raw", urlencoding::encode(id))).await?;
    let mut raw = v["raw"].as_str().and_then(|r| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(r.trim_end_matches('=')).ok()).unwrap_or_default();
    raw.truncate(max_bytes);
    let has = |l: &str| v["labelIds"].as_array().is_some_and(|a| a.iter().any(|x| x == l));
    Ok(Fetched {
        id: id.to_string(),
        thread_id: v["threadId"].as_str().unwrap_or(id).to_string(),
        unread: has("UNREAD"),
        sent: has("SENT") && !has("INBOX"),
        internal: v["internalDate"].as_str().and_then(|s| s.parse::<i64>().ok()).map(|ms| ms / 1000),
        raw,
    })
}

/// One whole email (for an attachment).
pub async fn whole(state: &AppState, uid: &str, id: &str, max_bytes: usize) -> Result<Vec<u8>> {
    let raw = message(state, uid, id, max_bytes + 1).await?.raw;
    if raw.len() > max_bytes {
        return Err(invalid("That email is too big to open here. Open it in Gmail."));
    }
    Ok(raw)
}

/// What is in the inbox and the Sent mail of the last `days` days, at most `most` of each. When little or
/// nothing came in for that long: the newest `quiet` emails of the inbox, whatever their age.
pub async fn listed(state: &AppState, uid: &str, days: i64, most: usize, quiet: usize) -> Result<Listed> {
    let ids = |v: Vec<(String, String)>| v.into_iter().map(|(i, _)| i).collect::<Vec<_>>();
    let mut q = format!("in:inbox newer_than:{days}d");
    let mut present = ids(list(state, uid, &q, most).await?);
    let mut sure = true;
    if present.len() < quiet {
        q = "in:inbox".into();
        present = ids(list(state, uid, &q, quiet).await?);
        if present.is_empty() {
            sure = get(state, uid, "/labels/INBOX").await.is_ok_and(|v| v["messagesTotal"] == 0);
        }
    }
    let unread = ids(list(state, uid, &format!("{q} is:unread"), most).await?);
    let sent: Vec<String> = ids(list(state, uid, &format!("in:sent newer_than:{days}d"), most).await?).into_iter().filter(|i| !present.contains(i)).collect();
    Ok(Listed { unread, present, sent, sure })
}

/// Gmail's own search over everything (not the Trash or Spam), newest first.
pub async fn search(state: &AppState, uid: &str, words: &str, limit: usize, max_bytes: usize) -> Result<Vec<Fetched>> {
    let mut out = Vec::new();
    for (id, _) in list(state, uid, words, limit).await? {
        out.push(message(state, uid, &id, max_bytes).await?);
    }
    Ok(out)
}

/// Gives the sign-in back to Google (best effort).
pub async fn revoke(state: &AppState, uid: &str) {
    if let Ok(Some(rt)) = state.secrets.get(&refresh_key(uid)).await {
        let _ = state
            .http
            .post(format!("{}/revoke", oauth_base()))
            .header("content-type", "application/x-www-form-urlencoded")
            .body(form(&[("token", &rt)]))
            .send()
            .await;
    }
}
