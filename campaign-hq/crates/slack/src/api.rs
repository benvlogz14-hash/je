//! Slack's Web API, only the calls this module makes. Errors come back in words a beginner can act on, a "slow
//! down" from Slack is remembered, and no token or socket address is ever written to a log.
//!
//! NOT TRIED WITH A REAL WORKSPACE: written from Slack's documented behaviour and tested against `standin.rs`.

use std::time::Duration;

use hq_connections::standin as overrides;
use hq_core::http;
use hq_core::prelude::*;

use crate::runtime;

const MAX_REPLY: usize = 4 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub enum Fail {
    /// Slack answered `ok: false` with this error word. Nothing happened.
    Refused(String),
    /// Slack asked us to wait this many seconds. Nothing happened.
    Slow(u64),
    /// We never got a connection: nothing was sent.
    NotSent,
    /// It was sent but no usable answer came back: it may or may not have happened.
    Unknown,
}

impl Fail {
    /// Plain words for a person.
    pub fn words(&self) -> String {
        match self {
            Fail::Slow(_) => "Slack asked Campaign HQ to slow down. Wait a minute and try again.".into(),
            Fail::NotSent | Fail::Unknown => "Campaign HQ could not reach Slack. Check the internet connection and try again.".into(),
            Fail::Refused(code) => words(code),
        }
    }
}

/// Slack's error words, said plainly.
pub fn words(code: &str) -> String {
    match code {
        "invalid_auth" | "not_authed" => "Slack did not accept the key. Please copy it again from your Slack app.".into(),
        "token_revoked" | "token_expired" => "That key was switched off in Slack. Install the app again and copy the new key.".into(),
        "account_inactive" => "Slack says the app was removed from the workspace. Install it again and copy the new key.".into(),
        "missing_scope" => "The Slack app is missing a permission. Make the app again with the button above, or reinstall it.".into(),
        "not_allowed_token_type" => "That is the wrong kind of key for this box.".into(),
        "channel_not_found" => "Slack cannot find that channel. It may have been removed, or the app is not in it.".into(),
        "not_in_channel" => "The app is not in that channel. In Slack, open the channel and type /invite @Campaign HQ.".into(),
        "is_archived" => "That Slack channel was archived, so nothing new can be written in it.".into(),
        "sample_campaign" => "You are looking at the sample campaign, so nothing is sent to Slack.".into(),
        "msg_too_long" => "That message is too long for Slack.".into(),
        "restricted_action" | "cant_update_message" | "cant_delete_message" => "Your Slack workspace does not allow that.".into(),
        other => format!("Slack said no ({}).", other.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(60).collect::<String>()),
    }
}

pub fn base() -> String {
    overrides::base("SLACK_API", "https://slack.com")
}

fn client() -> reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        // No redirects: a key is only ever sent to the address asked.
        let b = reqwest::Client::builder().timeout(Duration::from_secs(15)).connect_timeout(Duration::from_secs(8)).redirect(reqwest::redirect::Policy::none());
        // Tests share this client between runtimes: a kept connection from one that has ended fails the next call.
        let b = if overrides::active() { b.pool_max_idle_per_host(0) } else { b };
        b.build().unwrap_or_default()
    })
    .clone()
}

pub enum Body<'a> {
    /// A read: parameters in the address.
    Get(&'a [(&'a str, &'a str)]),
    /// A write: JSON.
    Json(&'a Value),
}

/// One call. Returns Slack's reply (and the permissions header, which only `auth.test` needs).
pub async fn call_with_scopes(state: &AppState, token: &str, method: &str, body: Body<'_>) -> std::result::Result<(Value, Option<String>), Fail> {
    // The one door out: shut while the sample campaign is showing.
    if crate::practice(state).await.unwrap_or(true) {
        return Err(Fail::Refused("sample_campaign".into()));
    }
    let rt = runtime::of(state);
    if let Some(wait) = rt.must_wait(method) {
        return Err(Fail::Slow(wait));
    }
    let url = format!("{}/api/{method}", base());
    let req = match body {
        Body::Get(q) => client().get(url).query(q),
        Body::Json(v) => client().post(url).header("content-type", "application/json; charset=utf-8").body(v.to_string()),
    };
    let res = req.bearer_auth(token).send().await.map_err(|e| if e.is_connect() { Fail::NotSent } else { Fail::Unknown })?;
    let status = res.status().as_u16();
    if status == 429 {
        let secs = res.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok()).unwrap_or(30).clamp(1, 600);
        rt.wait(method, secs);
        return Err(Fail::Slow(secs));
    }
    let scopes = res.headers().get("x-oauth-scopes").and_then(|v| v.to_str().ok()).map(str::to_string);
    if status != 200 {
        return Err(Fail::Unknown);
    }
    let bytes = http::read_capped(res, MAX_REPLY).await.map_err(|_| Fail::Unknown)?.ok_or(Fail::Unknown)?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|_| Fail::Unknown)?;
    if v["ok"] == true {
        return Ok((v, scopes));
    }
    let code = v["error"].as_str().unwrap_or("unknown_error").to_string();
    if code == "ratelimited" {
        rt.wait(method, 30);
        return Err(Fail::Slow(30));
    }
    Err(Fail::Refused(code))
}

pub async fn call(state: &AppState, token: &str, method: &str, body: Body<'_>) -> std::result::Result<Value, Fail> {
    call_with_scopes(state, token, method, body).await.map(|x| x.0)
}

pub async fn get(state: &AppState, token: &str, method: &str, q: &[(&str, &str)]) -> std::result::Result<Value, Fail> {
    call(state, token, method, Body::Get(q)).await
}

pub async fn post(state: &AppState, token: &str, method: &str, body: &Value) -> std::result::Result<Value, Fail> {
    call(state, token, method, Body::Json(body)).await
}
