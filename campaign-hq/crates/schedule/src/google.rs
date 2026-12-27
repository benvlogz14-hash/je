//! Google Calendar, both ways.
//!
//! - Sign-in: the campaign's own OAuth client (id in settings, secret in secrets), offline access with PKCE and a
//!   state value tied to the person who pressed Connect. Scopes: `calendar.events.owned` and
//!   `calendar.calendarlist.readonly` (the narrowest pair that lets us read and write events in calendars the
//!   candidate owns and list the others).
//! - Reading: events.list with `singleEvents=true` and a sync token per calendar; a 410 starts a full read again.
//!   Live push (events.watch) when the public address is https, otherwise a check every 5 minutes.
//! - Writing: our own event id (first 32 hex characters of a hash of ours), `If-Match` with the etag,
//!   `sendUpdates=none` on every write and never any attendees, so nobody is ever invited or emailed.

use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use base64::Engine;
use chrono::{Duration as CDuration, NaiveDate, Utc};
use chrono_tz::Tz;
use hq_core::prelude::*;
use sha2::Digest;

use crate::model::{self, EventRow};
use crate::routes::{self, changed};
use crate::series;

pub const SCOPES: &str =
    "https://www.googleapis.com/auth/calendar.events.owned https://www.googleapis.com/auth/calendar.calendarlist.readonly";
const CALLBACK: &str = "/oauth/schedule/google/callback";
const HOOK: &str = "/hooks/schedule/google";

fn accounts_base() -> String {
    http::endpoint("GOOGLE_ACCOUNTS", "https://accounts.google.com")
}
fn oauth_base() -> String {
    http::endpoint("GOOGLE_OAUTH", "https://oauth2.googleapis.com")
}
fn api_base() -> String {
    format!("{}/calendar/v3", http::endpoint("GOOGLE_API", "https://www.googleapis.com"))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/google", get(status))
        .route("/google/client", post(save_client))
        .route("/google/connect", post(connect))
        .route("/google/disconnect", post(disconnect))
        .route("/google/sync", post(sync_now))
        .route("/google/calendars", post(refresh_calendars))
}

pub fn public_routes() -> Router<AppState> {
    Router::new().route(CALLBACK, get(callback)).route(HOOK, post(hook))
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Conn {
    /// connected | needs_reconnect | disconnected
    pub status: String,
    pub account: Option<String>,
    pub scopes: Option<String>,
    pub connected_at: Option<String>,
    pub error: Option<String>,
}

pub async fn conn(state: &AppState) -> Result<Conn> {
    Ok(state.settings.get::<Conn>("schedule.google.connection").await?.unwrap_or(Conn { status: "disconnected".into(), ..Default::default() }))
}

async fn set_conn(state: &AppState, c: &Conn) -> Result<()> {
    state.settings.set("schedule.google.connection", c, None).await
}

/// On the campaign's own computer there is no web address, only this program: Google sends the person back to the numbers
/// form of this computer's address (which a "Desktop app" client allows with any port), and the sign-in happens in the
/// computer's own browser, which is not signed in to Campaign HQ.
pub(crate) fn on_this_computer(state: &AppState) -> bool {
    state.cfg.public_url.as_deref().is_none_or(str::is_empty)
}

fn redirect_uri(state: &AppState) -> String {
    if on_this_computer(state) { format!("http://127.0.0.1:{}{CALLBACK}", state.cfg.port) } else { state.cfg.url(CALLBACK) }
}

/// Who may connect a calendar: an owner or admin, and the candidate, whose calendar it is.
pub(crate) fn need_connect(user: &User) -> Result<()> {
    if user.role == Role::Candidate { Ok(()) } else { user.need(Perm::ManageConnections) }
}

/// The Google calendar a new event goes to: the one asked for (when it can be written), else the write target.
pub async fn write_target(state: &AppState, asked: Option<&str>) -> Result<Option<String>> {
    if conn(state).await?.status != "connected" {
        return Ok(None);
    }
    let asked = asked.map(str::to_string);
    state
        .db
        .call(move |c| {
            if let Some(a) = asked.filter(|a| a != "hq" && !a.is_empty()) {
                let ok: Option<String> = c
                    .query_row(
                        "SELECT id FROM sch_calendars WHERE id = ?1 AND provider = 'google' AND access IN ('owner','writer')",
                        [&a],
                        |r| r.get(0),
                    )
                    .optional()?;
                if ok.is_none() {
                    return Err(invalid("New events can only go to a Google calendar you can write to."));
                }
                return Ok(ok);
            }
            Ok(c.query_row(
                "SELECT id FROM sch_calendars WHERE provider = 'google' AND write_target = 1 AND access IN ('owner','writer')",
                [],
                |r| r.get(0),
            )
            .optional()?)
        })
        .await
}

pub async fn queue_push(state: &AppState, event_id: &str) -> Result<()> {
    state
        .jobs
        .enqueue_unique("schedule.google.push", &format!("schedule.google.push.{event_id}"), json!({ "event_id": event_id }), time::now_utc())
        .await?;
    Ok(())
}

// ------------------------------------------------------------------------------------------------------------
// Settings card

async fn status(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    let c = conn(&state).await?;
    let client_id: Option<String> = state.settings.get("schedule.google.client_id").await?;
    let secret_set = state.secrets.has("schedule.google.client_secret").await?;
    let manage = user.can(Perm::ManageConnections);
    let (cals, dirty, errors) = state
        .db
        .call(|c| {
            let cals = db::rows(
                c,
                "SELECT id, name, account, tone, access, shown, write_target, mode, is_primary, last_sync_at, error, event_count,
                   CASE WHEN channel_expires_at > ?1 THEN 1 ELSE 0 END AS live
                 FROM sch_calendars WHERE provider = 'google' ORDER BY is_primary DESC, name",
                [time::now()],
            )?;
            let dirty: i64 = c.query_row("SELECT COUNT(*) FROM sch_events WHERE sync_state = 'dirty' AND deleted_at IS NULL", [], |r| r.get(0))?;
            let errors = db::rows(
                c,
                "SELECT id, title, sync_error, private FROM sch_events WHERE sync_state = 'error' ORDER BY updated_at DESC LIMIT 10",
                [],
            )?;
            Ok((cals, dirty, errors))
        })
        .await?;
    let errors: Vec<Value> = errors
        .into_iter()
        .map(|mut e| {
            if e["private"].as_i64() == Some(1) && !model::sees_private(&user) {
                e["title"] = json!("Busy");
            }
            e
        })
        .collect();
    let last_sync = cals.iter().filter_map(|c| c["last_sync_at"].as_str()).max().map(str::to_string);
    Ok(Json(json!({
        "status": c.status,
        "connected": c.status == "connected",
        "account": c.account,
        "scopes": c.scopes,
        "connected_at": c.connected_at,
        "error": c.error,
        "client_id": if manage { client_id.clone() } else { None },
        "client_id_set": client_id.is_some(),
        "secret_set": secret_set,
        "redirect_uri": redirect_uri(&state),
        "on_this_computer": on_this_computer(&state),
        "can_connect": need_connect(&user).is_ok(),
        "push": state.cfg.https(),
        "scopes_recommended": SCOPES,
        "calendars": cals,
        "last_sync_at": last_sync,
        "waiting": dirty,
        "problems": errors,
        "can_manage": manage,
    })))
}

#[derive(Deserialize)]
struct ClientIn {
    client_id: Option<String>,
    client_secret: Option<String>,
}

async fn save_client(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ClientIn>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    if let Some(id) = b.client_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !id.ends_with(".apps.googleusercontent.com") || id.len() > 200 || id.contains(char::is_whitespace) {
            return Err(invalid("That does not look like a Google client ID. It ends with .apps.googleusercontent.com."));
        }
        state.settings.set("schedule.google.client_id", &id.to_string(), Some(&user.id)).await?;
    }
    if let Some(s) = b.client_secret.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if s.len() < 10 || s.len() > 200 || s.contains(char::is_whitespace) {
            return Err(invalid("That does not look like a Google client secret. Copy it again from Google Cloud."));
        }
        state.secrets.set("schedule.google.client_secret", s).await?;
    }
    audit::log(&state, Some(&user), "schedule.google.client", &format!("{} saved the Google sign-in settings", user.first_name()), None, json!({})).await?;
    Ok(Json(json!({ "ok": true })))
}

fn pkce_challenge(verifier: &str) -> String {
    let d = sha2::Sha256::digest(verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(d)
}

async fn connect(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_connect(&user)?;
    let client_id: String = state
        .settings
        .get("schedule.google.client_id")
        .await?
        .ok_or_else(|| invalid("First paste the client ID and client secret from Google Cloud (steps above)."))?;
    if !state.secrets.has("schedule.google.client_secret").await? {
        return Err(invalid("First paste the client secret from Google Cloud (steps above)."));
    }
    let st = ids::token();
    let verifier = ids::token() + &ids::token();
    state
        .secrets
        .set(&format!("schedule.oauth.{st}"), &json!({ "verifier": verifier, "user_id": user.id, "at": time::now() }).to_string())
        .await?;
    let url = format!(
        "{}/o/oauth2/v2/auth?response_type=code&client_id={}&redirect_uri={}&scope={}&access_type=offline&prompt=consent&include_granted_scopes=true&state={}&code_challenge={}&code_challenge_method=S256",
        accounts_base(),
        urlencoding::encode(&client_id),
        urlencoding::encode(&redirect_uri(&state)),
        urlencoding::encode(SCOPES),
        urlencoding::encode(&st),
        urlencoding::encode(&pkce_challenge(&verifier)),
    );
    Ok(Json(json!({ "url": url })))
}

#[derive(Deserialize)]
struct CallbackQ {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    iss: Option<String>,
}

fn back(err: Option<&str>) -> Response {
    match err {
        None => Redirect::to("/settings/connections/google?connected=1").into_response(),
        Some(e) => Redirect::to(&format!("/settings/connections/google?error={}", urlencoding::encode(e))).into_response(),
    }
}

/// What the computer's own browser shows at the end; Campaign HQ itself is in its own window and updates by itself.
fn done_page(err: Option<&str>) -> Response {
    match err {
        None => hq_core::auth::routes::plain_response(StatusCode::OK, "Google Calendar is connected", "You can close this page and go back to Campaign HQ."),
        Some(e) => hq_core::auth::routes::plain_response(StatusCode::BAD_REQUEST, "Google Calendar did not connect", &format!("{e} Close this page and go back to Campaign HQ to try again.")),
    }
}

async fn callback(State(state): State<AppState>, MaybeUser(user): MaybeUser, Query(q): Query<CallbackQ>) -> Response {
    let outside = user.is_none() && on_this_computer(&state);
    let back = if outside { done_page } else { back };
    match finish_connect(&state, user, q).await {
        Ok(()) => back(None),
        Err(e) => {
            let msg = match &e {
                AppError::Internal(_) => "Something went wrong while connecting. Please try again.".to_string(),
                other => other.to_string(),
            };
            back(Some(&msg))
        }
    }
}

fn form(pairs: &[(&str, &str)]) -> String {
    pairs.iter().map(|(k, v)| format!("{}={}", k, urlencoding::encode(v))).collect::<Vec<_>>().join("&")
}

async fn finish_connect(state: &AppState, user: Option<User>, q: CallbackQ) -> Result<()> {
    let st = q.state.clone().filter(|s| s.len() >= 20 && s.len() <= 100).ok_or_else(|| invalid("That sign-in link is not valid. Press Connect again."))?;
    let key = format!("schedule.oauth.{st}");
    let saved = state.secrets.get(&key).await?.ok_or_else(|| invalid("That sign-in link was already used or has expired. Press Connect again."))?;
    state.secrets.delete(&key).await?;
    let saved: Value = serde_json::from_str(&saved).unwrap_or_default();
    let at = saved["at"].as_str().and_then(time::parse).unwrap_or_else(|| time::now_utc() - CDuration::days(1));
    if time::now_utc() - at > CDuration::minutes(15) {
        return Err(invalid("That sign-in took too long. Press Connect again."));
    }
    // The one-time state value was only ever given to the person who pressed Connect.
    let user = match (user, saved["user_id"].as_str()) {
        (None, Some(id)) if on_this_computer(state) => {
            let id = id.to_string();
            state
                .db
                .call(move |c| {
                    let on: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE id = ?1 AND disabled_at IS NULL", [&id], |r| r.get(0))?;
                    if on == 1 { hq_core::auth::get_user(c, &id) } else { Ok(None) }
                })
                .await?
        }
        (u, _) => u,
    };
    let user = user.ok_or_else(|| invalid("Please sign in to Campaign HQ in this browser, then press Connect again."))?;
    if saved["user_id"].as_str() != Some(user.id.as_str()) || need_connect(&user).is_err() {
        return Err(invalid("Please finish connecting in the same browser and account that pressed Connect."));
    }
    if let Some(e) = q.error {
        return Err(invalid(if e == "access_denied" {
            "You said no on Google's screen, so nothing was connected.".to_string()
        } else {
            "Google did not finish the sign-in. Please try again.".to_string()
        }));
    }
    if let Some(iss) = &q.iss {
        if iss != "https://accounts.google.com" && std::env::var("HQ_URL_GOOGLE_ACCOUNTS").is_err() {
            return Err(invalid("That sign-in did not come from Google. Press Connect again."));
        }
    }
    let code = q.code.ok_or_else(|| invalid("Google did not send a sign-in code. Press Connect again."))?;
    let client_id: String = state.settings.get("schedule.google.client_id").await?.unwrap_or_default();
    let secret = state.secrets.get("schedule.google.client_secret").await?.unwrap_or_default();
    let verifier = saved["verifier"].as_str().unwrap_or("").to_string();
    let redirect = redirect_uri(state);
    let body = form(&[
        ("code", &code),
        ("client_id", &client_id),
        ("client_secret", &secret),
        ("redirect_uri", &redirect),
        ("grant_type", "authorization_code"),
        ("code_verifier", &verifier),
    ]);
    let res = state
        .http
        .post(format!("{}/token", oauth_base()))
        .header("content-type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|_| upstream("Could not reach Google. Check the internet connection and try again."))?;
    let code_ok = res.status().is_success();
    let v: Value = res.json().await.unwrap_or_default();
    if !code_ok {
        return Err(match v["error"].as_str() {
            Some("invalid_client") | Some("unauthorized_client") => invalid("Google did not accept the client ID or secret. Copy both again from Google Cloud."),
            Some("redirect_uri_mismatch") => invalid("Google says the redirect address does not match. Copy the address shown on this card into Google Cloud."),
            _ => invalid("Google did not accept that sign-in. Press Connect again."),
        });
    }
    let scopes = v["scope"].as_str().unwrap_or("").to_string();
    if !scopes.split(' ').any(|s| s.ends_with("/auth/calendar.events.owned") || s.ends_with("/auth/calendar.events") || s.ends_with("/auth/calendar")) {
        return Err(invalid("Please tick the box that lets Campaign HQ see and change your calendar events, then connect again."));
    }
    let refresh = v["refresh_token"]
        .as_str()
        .ok_or_else(|| invalid("Google did not give a lasting sign-in. Remove Campaign HQ from your Google account's third-party access, then connect again."))?;
    state.secrets.set("schedule.google.refresh_token", refresh).await?;
    let exp = time::now_utc() + CDuration::seconds(v["expires_in"].as_i64().unwrap_or(3600) - 60);
    state
        .secrets
        .set("schedule.google.access", &json!({ "token": v["access_token"], "exp": time::fmt(exp) }).to_string())
        .await?;
    set_conn(state, &Conn { status: "connected".into(), account: None, scopes: Some(scopes), connected_at: Some(time::now()), error: None }).await?;
    let account = load_calendars(state).await?;
    let mut c = conn(state).await?;
    c.account = account;
    set_conn(state, &c).await?;
    audit::log(state, Some(&user), "schedule.google.connected", &format!("{} connected Google Calendar", user.first_name()), None, json!({})).await?;
    queue_all(state).await?;
    changed(state, "");
    Ok(())
}

async fn disconnect(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_connect(&user)?;
    // Stop live push and give the sign-in back to Google; failures here do not stop the disconnect.
    let chans = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT id, channel_id, channel_resource_id FROM sch_calendars WHERE provider = 'google' AND channel_id IS NOT NULL")?;
            let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await?;
    for (_, ch, res) in chans {
        let _ = api(&state, reqwest::Method::POST, "/channels/stop", Some(json!({ "id": ch, "resourceId": res })), None).await;
    }
    if let Some(rt) = state.secrets.get("schedule.google.refresh_token").await? {
        let _ = state
            .http
            .post(format!("{}/revoke", oauth_base()))
            .header("content-type", "application/x-www-form-urlencoded")
            .body(form(&[("token", &rt)]))
            .send()
            .await;
    }
    state.secrets.delete_prefix("schedule.google.refresh_token").await?;
    state.secrets.delete_prefix("schedule.google.access").await?;
    state.secrets.delete_prefix("schedule.google.channel.").await?;
    state
        .db
        .tx(|tx| {
            tx.execute("DELETE FROM sch_events WHERE source = 'google'", [])?;
            // What stayed out of Google while it was connected stays out if it is connected again.
            tx.execute("UPDATE sch_events SET only_here = 1 WHERE source = 'hq' AND calendar_id IS NULL", [])?;
            tx.execute(
                "UPDATE sch_events SET calendar_id = NULL, external_id = NULL, etag = NULL, html_link = NULL, sync_state = 'local',
                   sync_error = NULL WHERE source = 'hq' AND calendar_id IN (SELECT id FROM sch_calendars WHERE provider = 'google')",
                [],
            )?;
            tx.execute("DELETE FROM sch_calendars WHERE provider = 'google'", [])?;
            Ok(())
        })
        .await?;
    set_conn(&state, &Conn { status: "disconnected".into(), ..Default::default() }).await?;
    audit::log(&state, Some(&user), "schedule.google.disconnected", &format!("{} disconnected Google Calendar", user.first_name()), None, json!({})).await?;
    changed(&state, "");
    Ok(Json(json!({ "ok": true })))
}

async fn sync_now(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    if conn(&state).await?.status != "connected" {
        return Err(conflict("Google Calendar is not connected."));
    }
    let n = queue_all(&state).await?;
    Ok(Json(json!({ "ok": true, "calendars": n })))
}

async fn refresh_calendars(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_connect(&user)?;
    if conn(&state).await?.status != "connected" {
        return Err(conflict("Google Calendar is not connected."));
    }
    load_calendars(&state).await?;
    changed(&state, "");
    Ok(Json(json!({ "ok": true })))
}

/// `POST /api/schedule/refresh`: reads every connected calendar now (Google and links), waits up to 25 seconds, and says
/// how it went in plain words. Safe to press again and again: a read already on its way is not started twice.
pub(crate) async fn refresh_now(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let begun = time::now();
    let c = conn(&state).await?;
    let ids: Vec<(String, String)> = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT id, provider FROM sch_calendars WHERE shown = 1 AND provider IN ('google', 'ical')")?;
            let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(v)
        })
        .await?;
    let live = c.status == "connected";
    let mut jobs = Vec::new();
    for (id, provider) in &ids {
        if provider == "google" && !live {
            continue;
        }
        let kind = if provider == "google" { "schedule.google.sync" } else { "schedule.ical.sync" };
        let key = if provider == "google" { format!("schedule.google.sync.{id}") } else { format!("schedule.ical.{id}") };
        state.jobs.enqueue_unique(kind, &key, json!({ "calendar_id": id }), time::now_utc()).await?;
        jobs.push(id.clone());
    }
    let mut left = jobs.clone();
    let mut rows: Vec<Value> = Vec::new();
    for i in 0..50 {
        rows = state.db.call(|c| db::rows(c, "SELECT id, name, provider, last_sync_at, error, event_count FROM sch_calendars WHERE shown = 1", [])).await?;
        left.retain(|id| {
            !rows.iter().any(|r| r["id"].as_str() == Some(id) && r["last_sync_at"].as_str().is_some_and(|t| t >= begun.as_str()))
        });
        // A calendar that cannot be read never gets a new time: give the first tries a moment, then say why.
        let waiting = left.iter().any(|id| i < 12 || !rows.iter().any(|r| r["id"].as_str() == Some(id) && !r["error"].is_null()));
        if !waiting {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let c = conn(&state).await?;
    let problems: Vec<Value> = left
        .iter()
        .filter_map(|id| rows.iter().find(|r| r["id"].as_str() == Some(id)))
        .map(|r| json!({ "name": r["name"], "error": r["error"].as_str().unwrap_or("It did not answer yet. Try again in a minute.") }))
        .collect();
    Ok(Json(json!({
        "ok": problems.is_empty() && c.status != "needs_reconnect",
        "connected": !jobs.is_empty(),
        "needs_reconnect": c.status == "needs_reconnect",
        "problems": problems,
    })))
}

/// Queues a read of every shown Google calendar. Returns how many.
pub async fn queue_all(state: &AppState) -> Result<usize> {
    let ids: Vec<String> = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT id FROM sch_calendars WHERE provider = 'google' AND shown = 1")?;
            let rows = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await?;
    for id in &ids {
        state.jobs.enqueue_unique("schedule.google.sync", &format!("schedule.google.sync.{id}"), json!({ "calendar_id": id }), time::now_utc()).await?;
    }
    Ok(ids.len())
}

// ------------------------------------------------------------------------------------------------------------
// Talking to Google

async fn access_token(state: &AppState, force: bool) -> Result<String> {
    if !force {
        if let Some(s) = state.secrets.get("schedule.google.access").await? {
            let v: Value = serde_json::from_str(&s).unwrap_or_default();
            if let (Some(t), Some(exp)) = (v["token"].as_str(), v["exp"].as_str().and_then(time::parse)) {
                if exp > time::now_utc() {
                    return Ok(t.to_string());
                }
            }
        }
    }
    let rt = state
        .secrets
        .get("schedule.google.refresh_token")
        .await?
        .ok_or_else(|| conflict("Google Calendar is not connected."))?;
    let client_id: String = state.settings.get("schedule.google.client_id").await?.unwrap_or_default();
    let secret = state.secrets.get("schedule.google.client_secret").await?.unwrap_or_default();
    let res = state
        .http
        .post(format!("{}/token", oauth_base()))
        .header("content-type", "application/x-www-form-urlencoded")
        .body(form(&[("client_id", &client_id), ("client_secret", &secret), ("refresh_token", &rt), ("grant_type", "refresh_token")]))
        .send()
        .await
        .map_err(|_| upstream("Could not reach Google. Campaign HQ will try again in a few minutes."))?;
    let ok = res.status().is_success();
    let v: Value = res.json().await.unwrap_or_default();
    if !ok {
        let msg = match v["error"].as_str() {
            Some("invalid_grant") => "Google Calendar stopped letting Campaign HQ in (the sign-in was removed or expired). An admin needs to press Reconnect.",
            Some("invalid_client") | Some("unauthorized_client") => "Google no longer accepts the client ID or secret. An admin needs to check them on the Google Calendar card.",
            _ => "",
        };
        if !msg.is_empty() {
            mark_dead(state, msg).await?;
            return Err(upstream(msg));
        }
        return Err(upstream("Google did not answer as expected. Campaign HQ will try again in a few minutes."));
    }
    let token = v["access_token"].as_str().unwrap_or("").to_string();
    let exp = time::now_utc() + CDuration::seconds(v["expires_in"].as_i64().unwrap_or(3600) - 60);
    state.secrets.set("schedule.google.access", &json!({ "token": token, "exp": time::fmt(exp) }).to_string()).await?;
    Ok(token)
}

async fn mark_dead(state: &AppState, msg: &str) -> Result<()> {
    let mut c = conn(state).await?;
    let first = c.status == "connected";
    c.status = "needs_reconnect".into();
    c.error = Some(msg.to_string());
    set_conn(state, &c).await?;
    if first {
        let mut n = notify::Notice::new(notify::To::Role(Role::Admin), "problem", "Google Calendar needs to be reconnected");
        n.body = Some(msg.to_string());
        n.route = Some("/settings/connections/google".into());
        n.tone = Some("rose".into());
        notify::send(state, n).await?;
        state.bus.publish("schedule.event.changed", json!({ "id": null }));
    }
    Ok(())
}

/// One call to the Calendar API with the current sign-in (refreshed once on a 401).
pub async fn api(
    state: &AppState,
    method: reqwest::Method,
    path_q: &str,
    body: Option<Value>,
    if_match: Option<&str>,
) -> Result<(StatusCode, Value)> {
    let mut force = false;
    loop {
        let token = access_token(state, force).await?;
        let mut req = state.http.request(method.clone(), format!("{}{}", api_base(), path_q)).bearer_auth(&token);
        if let Some(e) = if_match {
            req = req.header("If-Match", e);
        }
        if let Some(b) = &body {
            req = req.json(b);
        }
        let res = req.send().await.map_err(|_| upstream("Could not reach Google Calendar. Campaign HQ will try again in a few minutes."))?;
        let st = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        if st == StatusCode::UNAUTHORIZED && !force {
            force = true;
            continue;
        }
        let v: Value = res.json().await.unwrap_or(Value::Null);
        if st == StatusCode::FORBIDDEN {
            let reason = v["error"]["errors"][0]["reason"].as_str().unwrap_or("");
            if reason == "accessNotConfigured" || v["error"]["status"] == "PERMISSION_DENIED" && v.to_string().contains("has not been used") {
                return Err(upstream("The Google Calendar API is turned off for this Google Cloud project. Turn it on in Google Cloud, then press Sync now."));
            }
            if matches!(reason, "rateLimitExceeded" | "userRateLimitExceeded") {
                return Err(upstream("Google asked Campaign HQ to slow down. It will try again in a few minutes."));
            }
        }
        if st == StatusCode::TOO_MANY_REQUESTS {
            return Err(upstream("Google asked Campaign HQ to slow down. It will try again in a few minutes."));
        }
        return Ok((st, v));
    }
}

/// Reads the calendar list into `sch_calendars`. Returns the account (the primary calendar's id).
pub async fn load_calendars(state: &AppState) -> Result<Option<String>> {
    let mut items: Vec<Value> = Vec::new();
    let mut page: Option<String> = None;
    for _ in 0..10 {
        let q = match &page {
            Some(p) => format!("/users/me/calendarList?maxResults=250&pageToken={}", urlencoding::encode(p)),
            None => "/users/me/calendarList?maxResults=250".to_string(),
        };
        let (st, v) = api(state, reqwest::Method::GET, &q, None, None).await?;
        if !st.is_success() {
            return Err(upstream("Google Calendar did not send the list of calendars. Please try again."));
        }
        items.extend(v["items"].as_array().cloned().unwrap_or_default());
        page = v["nextPageToken"].as_str().map(str::to_string);
        if page.is_none() {
            break;
        }
    }
    let account = items.iter().find(|i| i["primary"] == true).and_then(|i| i["id"].as_str()).map(str::to_string);
    let acc2 = account.clone();
    state
        .db
        .tx(move |tx| {
            let has_target: i64 = tx.query_row("SELECT COUNT(*) FROM sch_calendars WHERE provider = 'google' AND write_target = 1", [], |r| r.get(0))?;
            let mut seen = Vec::new();
            for i in &items {
                let Some(ext) = i["id"].as_str() else { continue };
                if i["deleted"] == true {
                    continue;
                }
                seen.push(ext.to_string());
                let name = i["summaryOverride"].as_str().or(i["summary"].as_str()).unwrap_or(ext).chars().take(120).collect::<String>();
                let access = match i["accessRole"].as_str().unwrap_or("reader") {
                    "owner" => "owner",
                    "writer" => "writer",
                    _ => "reader",
                };
                let primary = i["primary"] == true;
                let mode = if access == "reader" { "read_only" } else { "two_way" };
                let existing: Option<String> = tx
                    .query_row("SELECT id FROM sch_calendars WHERE provider = 'google' AND external_id = ?1", [ext], |r| r.get(0))
                    .optional()?;
                match existing {
                    Some(id) => {
                        tx.execute(
                            "UPDATE sch_calendars SET name = ?2, access = ?3, is_primary = ?4, mode = ?5, time_zone = ?6, account = ?7 WHERE id = ?1",
                            params![id, name, access, primary as i64, mode, i["timeZone"].as_str(), acc2],
                        )?;
                    }
                    None => {
                        tx.execute(
                            "INSERT INTO sch_calendars (id, provider, account, external_id, name, tone, access, shown, write_target, mode,
                               time_zone, is_primary, created_at) VALUES (?1, 'google', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                            params![
                                ids::new_id("cal"),
                                acc2,
                                ext,
                                name,
                                if primary { "rose" } else { "slate" },
                                access,
                                primary as i64,
                                (primary && has_target == 0 && access != "reader") as i64,
                                mode,
                                i["timeZone"].as_str(),
                                primary as i64,
                                time::now()
                            ],
                        )?;
                    }
                }
            }
            // Calendars gone from the account: their Google events go too.
            let mut st = tx.prepare("SELECT id, external_id FROM sch_calendars WHERE provider = 'google'")?;
            let all = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            for (id, ext) in all {
                if !seen.contains(&ext) {
                    tx.execute("DELETE FROM sch_events WHERE calendar_id = ?1 AND source = 'google'", [&id])?;
                    tx.execute("UPDATE sch_events SET calendar_id = NULL, external_id = NULL, etag = NULL, sync_state = 'local' WHERE calendar_id = ?1", [&id])?;
                    tx.execute("DELETE FROM sch_calendars WHERE id = ?1", [&id])?;
                }
            }
            // If no calendar is picked for new events (or the picked one went away), the primary one is.
            let target: i64 = tx.query_row("SELECT COUNT(*) FROM sch_calendars WHERE provider = 'google' AND write_target = 1", [], |r| r.get(0))?;
            if target == 0 {
                tx.execute(
                    "UPDATE sch_calendars SET write_target = 1 WHERE id = (SELECT id FROM sch_calendars WHERE provider = 'google'
                       AND is_primary = 1 AND access IN ('owner', 'writer') LIMIT 1)",
                    [],
                )?;
            }
            Ok(())
        })
        .await?;
    Ok(account)
}

#[derive(Clone, Debug)]
struct Cal {
    id: String,
    ext: String,
    access: String,
    mode: String,
    sync_token: Option<String>,
    channel_id: Option<String>,
    channel_resource_id: Option<String>,
    channel_expires_at: Option<String>,
    last_sync_at: Option<String>,
}

async fn cal(state: &AppState, id: &str) -> Result<Option<Cal>> {
    let id = id.to_string();
    state
        .db
        .call(move |c| {
            Ok(c.query_row(
                "SELECT id, external_id, access, mode, sync_token, channel_id, channel_resource_id, channel_expires_at, last_sync_at
                 FROM sch_calendars WHERE id = ?1 AND provider = 'google'",
                [&id],
                |r| {
                    Ok(Cal {
                        id: r.get(0)?,
                        ext: r.get(1)?,
                        access: r.get(2)?,
                        mode: r.get(3)?,
                        sync_token: r.get(4)?,
                        channel_id: r.get(5)?,
                        channel_resource_id: r.get(6)?,
                        channel_expires_at: r.get(7)?,
                        last_sync_at: r.get(8)?,
                    })
                },
            )
            .optional()?)
        })
        .await
}

/// Our event id in Google: 32 characters from [0-9a-f] (Google allows a-v and 0-9).
pub fn google_id(our_id: &str) -> String {
    ids::sha256_hex(our_id)[..32].to_string()
}

/// What we write to Google for one of our events. Never attendees; private events carry no description.
pub fn body(e: &EventRow, tz: Tz, base: &str, type_label: &str) -> Value {
    if e.source == "google" {
        return theirs(e, tz);
    }
    let title = if e.status == "tentative" { format!("Hold: {}", e.title) } else { e.title.clone() };
    let (start, end) = if e.all_day {
        let end = NaiveDate::parse_from_str(&e.end_date, "%Y-%m-%d").map(|d| d + CDuration::days(1)).map(|d| d.to_string()).unwrap_or_default();
        (json!({ "date": e.start_date }), json!({ "date": end }))
    } else {
        (json!({ "dateTime": e.start_at, "timeZone": tz.name() }), json!({ "dateTime": e.end_at, "timeZone": tz.name() }))
    };
    let mut b = json!({
        "summary": title,
        "location": e.location.clone().or(e.address.clone()).unwrap_or_default(),
        "description": if e.private { String::new() } else { format!("Campaign HQ event ({type_label}). Briefing and details: {base}") },
        "start": start,
        "end": end,
        "status": "confirmed",
        "visibility": if e.private { "private" } else { "default" },
        "transparency": if e.type_key == "deadline" { "transparent" } else { "opaque" },
        "extendedProperties": { "private": { "hqEventId": e.id } },
        "source": { "title": "Campaign HQ", "url": base },
        "reminders": { "useDefault": true },
    });
    if let Some(l) = &e.link {
        if !e.private {
            b["description"] = json!(format!("{}\nJoin: {l}", b["description"].as_str().unwrap_or("")));
        }
    }
    b
}

/// One that was made in Google: only what Campaign HQ shows and can change goes back, so its description, reminders
/// and the rest stay as they were written there.
fn theirs(e: &EventRow, tz: Tz) -> Value {
    // A "maybe" keeps its own name and stays a "maybe" there: our "Hold:" is only for events made here.
    let status = if e.status == "tentative" { "tentative" } else { "confirmed" };
    let mut b = body(&EventRow { source: "hq".into(), status: "confirmed".into(), ..e.clone() }, tz, "", "");
    let visibility = if e.private { "private" } else { "default" };
    let mut out = json!({ "start": b["start"].take(), "end": b["end"].take(), "status": status, "visibility": visibility });
    // A name or place that fills our 200 characters was probably cut short when read, so Google's own is left alone.
    if e.title.chars().count() < 200 {
        out["summary"] = b["summary"].take();
    }
    let place = e.location.clone().unwrap_or_default();
    if place.chars().count() < 200 {
        out["location"] = json!(place);
    }
    // Long notes were cut short when read, so those are left alone in Google.
    let notes = e.notes.clone().unwrap_or_default();
    if notes.chars().count() < 5000 {
        out["description"] = json!(notes);
    }
    out
}

/// An event made here, not yet in Google, that is plainly this same one: same name, same start and end.
fn same_here(c: &rusqlite::Connection, item: &Value, cal: &Cal, tz: Tz) -> Result<Option<EventRow>> {
    if cal.mode == "read_only" || !matches!(cal.access.as_str(), "owner" | "writer") {
        return Ok(None);
    }
    let Some(g) = from_google(item, None, cal, tz) else { return Ok(None) };
    let id: Option<String> = c
        .query_row(
            "SELECT id FROM sch_events WHERE source = 'hq' AND calendar_id IS NULL AND external_id IS NULL AND only_here = 0 AND deleted_at IS NULL
               AND series_id IS NULL AND lower(trim(title)) = lower(?1) AND start_at = ?2 AND end_at = ?3 LIMIT 1",
            params![g.title, g.start_at, g.end_at],
            |r| r.get(0),
        )
        .optional()?;
    match id {
        Some(id) => model::get(c, &id),
        None => Ok(None),
    }
}

/// Reads one Google event into a row. Returns None for kinds we skip (working location, focus time, birthdays).
fn from_google(item: &Value, existing: Option<EventRow>, cal: &Cal, tz: Tz) -> Option<EventRow> {
    let kind = item["eventType"].as_str().unwrap_or("default");
    if matches!(kind, "workingLocation" | "focusTime" | "birthday" | "fromGmail") && existing.is_none() {
        return None;
    }
    let mut e = existing.unwrap_or_else(|| {
        let mut e = routes::blank(None);
        e.source = "google".into();
        e.calendar_id = Some(cal.id.clone());
        e.sync_state = "synced".into();
        e
    });
    let mut title = item["summary"].as_str().unwrap_or("(No title)").trim().to_string();
    let mut status = if item["status"] == "tentative" { "tentative" } else { "confirmed" };
    if let Some(rest) = title.strip_prefix("Hold: ") {
        title = rest.to_string();
        status = "tentative";
    }
    if kind == "outOfOffice" {
        title = if title.is_empty() { "Out of office".into() } else { title };
    }
    let (s, en) = (&item["start"], &item["end"]);
    if let (Some(sd), Some(ed)) = (s["date"].as_str(), en["date"].as_str()) {
        let sd = NaiveDate::parse_from_str(sd, "%Y-%m-%d").ok()?;
        let ed = NaiveDate::parse_from_str(ed, "%Y-%m-%d").ok()?.pred_opt()?.max(sd);
        let t = model::all_day(sd, ed, tz).ok()?;
        (e.start_at, e.end_at, e.start_date, e.end_date, e.all_day) = (t.0, t.1, t.2, t.3, true);
    } else {
        let sa = chrono::DateTime::parse_from_rfc3339(s["dateTime"].as_str()?).ok()?.with_timezone(&Utc);
        let ea = chrono::DateTime::parse_from_rfc3339(en["dateTime"].as_str()?).ok()?.with_timezone(&Utc);
        let ea = if ea <= sa { sa + CDuration::minutes(1) } else { ea };
        let ed = (ea - CDuration::seconds(1)).with_timezone(&tz).date_naive();
        let sdl = sa.with_timezone(&tz).date_naive();
        (e.start_at, e.end_at, e.start_date, e.end_date, e.all_day) = (time::fmt(sa), time::fmt(ea), sdl.to_string(), ed.max(sdl).to_string(), false);
    }
    e.title = title.chars().take(200).collect();
    e.status = status.into();
    if e.source == "google" {
        e.location = item["location"].as_str().map(|s| s.chars().take(200).collect());
        e.notes = item["description"].as_str().map(|s| s.chars().take(5000).collect());
        e.private = matches!(item["visibility"].as_str(), Some("private") | Some("confidential"));
        e.type_key = if kind == "outOfOffice" { "personal".into() } else { crate::quick::guess_type(&e.title).unwrap_or("other").to_string() };
        let organizer_self = item["organizer"]["self"].as_bool().unwrap_or(true);
        let has_attendees = item["attendees"].as_array().is_some_and(|a| !a.is_empty());
        e.read_only = cal.mode == "read_only"
            || !matches!(cal.access.as_str(), "owner" | "writer")
            || !organizer_self
            || has_attendees
            || item["locked"] == true
            || item["recurringEventId"].is_string()
            || item["privateCopy"] == true;
    } else {
        e.location = item["location"].as_str().filter(|s| !s.is_empty()).map(|s| s.chars().take(200).collect()).or(if e.address.is_some() { e.location.clone() } else { None });
    }
    e.external_id = item["id"].as_str().map(str::to_string);
    e.etag = item["etag"].as_str().map(str::to_string);
    e.external_updated = item["updated"].as_str().map(str::to_string);
    e.html_link = item["htmlLink"].as_str().map(str::to_string);
    e.recurring_id = item["recurringEventId"].as_str().map(str::to_string);
    e.updated_at = time::now();
    e.sync_state = "synced".into();
    e.sync_error = None;
    Some(e)
}

/// Reads one calendar (changes since the last read, or everything from 30 days ago).
pub async fn sync_calendar(state: &AppState, cal_id: &str) -> Result<usize> {
    if conn(state).await?.status != "connected" {
        return Ok(0);
    }
    let Some(c) = cal(state, cal_id).await? else { return Ok(0) };
    let tz = routes::tz(state);
    let ext = urlencoding::encode(&c.ext).to_string();
    let mut token = c.sync_token.clone();
    let mut changed_n = 0usize;
    'outer: loop {
        let mut page: Option<String> = None;
        let mut items: Vec<Value> = Vec::new();
        let next_sync;
        loop {
            let mut q = format!("/calendars/{ext}/events?singleEvents=true&showDeleted=true&maxResults=2500");
            match (&page, &token) {
                (Some(p), _) => q.push_str(&format!("&pageToken={}", urlencoding::encode(p))),
                (None, Some(t)) => q.push_str(&format!("&syncToken={}", urlencoding::encode(t))),
                (None, None) => q.push_str(&format!("&timeMin={}", urlencoding::encode(&time::fmt(time::now_utc() - CDuration::days(30))))),
            }
            if page.is_some() {
                if let Some(t) = &token {
                    q.push_str(&format!("&syncToken={}", urlencoding::encode(t)));
                } else {
                    q.push_str(&format!("&timeMin={}", urlencoding::encode(&time::fmt(time::now_utc() - CDuration::days(30)))));
                }
            }
            let (st, v) = api(state, reqwest::Method::GET, &q, None, None).await?;
            if st == StatusCode::GONE {
                // The saved sync token is too old: read everything again.
                token = None;
                continue 'outer;
            }
            if st == StatusCode::NOT_FOUND {
                cal_error(state, &c.id, "Google says this calendar is gone or no longer shared with this account.").await?;
                return Ok(0);
            }
            if !st.is_success() {
                cal_error(state, &c.id, "Google Calendar did not send the events. Campaign HQ will try again in a few minutes.").await?;
                return Err(upstream("Google Calendar did not send the events."));
            }
            items.extend(v["items"].as_array().cloned().unwrap_or_default());
            page = v["nextPageToken"].as_str().map(str::to_string);
            if page.is_none() {
                next_sync = v["nextSyncToken"].as_str().map(str::to_string);
                break;
            }
        }
        let full = token.is_none();
        let c2 = c.clone();
        let (n, ids, up) = state
            .db
            .tx(move |tx| {
                let mut n = 0usize;
                let mut ids = Vec::new();
                let mut seen: Vec<String> = Vec::new();
                for item in &items {
                    let Some(gid) = item["id"].as_str() else { continue };
                    seen.push(gid.to_string());
                    let ours = item["extendedProperties"]["private"]["hqEventId"].as_str().map(str::to_string);
                    // Our own repeating events: their days are made here from the series, not read back one by one.
                    if ours.as_deref().is_some_and(|o| o.starts_with("ser_"))
                        || item["recurringEventId"].as_str().map(|r| series::is_ours(tx, &c2.id, r)).transpose()?.unwrap_or(false)
                    {
                        continue;
                    }
                    let existing = match model::by_external(tx, &c2.id, gid)? {
                        Some(e) => Some(e),
                        None => match &ours {
                            Some(id) => model::get(tx, id)?,
                            // Typed in both places before they were joined: one event, not two.
                            None if item["status"] != "cancelled" => same_here(tx, item, &c2, tz)?,
                            None => None,
                        },
                    };
                    if item["status"] == "cancelled" {
                        // Just brought back with Undo and still waiting to be written there: that wins.
                        if existing.as_ref().is_some_and(|e| e.deleted_at.is_none() && e.sync_state == "dirty" && e.etag.is_none() && e.external_id.is_some()) {
                            continue;
                        }
                        if let Some(mut e) = existing {
                            if e.source == "google" && e.deleted_at.is_none() {
                                tx.execute("DELETE FROM sch_events WHERE id = ?1", [&e.id])?;
                                ids.push(e.id);
                                n += 1;
                            } else if e.deleted_at.is_none() && e.status != "cancelled" {
                                e.deleted_at = Some(time::now());
                                e.sync_state = "synced".into();
                                e.updated_at = time::now();
                                model::save(tx, &e)?;
                                model::note_change(tx, &e.id, None, "google", "Deleted in Google Calendar")?;
                                ids.push(e.id);
                                n += 1;
                            }
                        }
                        continue;
                    }
                    if let Some(e) = &existing {
                        if e.etag.as_deref() == item["etag"].as_str() && e.etag.is_some() {
                            continue;
                        }
                        if e.deleted_at.is_some() && (e.source == "hq" || e.sync_state == "dirty") {
                            // Deleted here and still waiting to be deleted there: the push handles it.
                            continue;
                        }
                    }
                    let was_dirty = existing.as_ref().is_some_and(|e| e.sync_state == "dirty");
                    let is_new = existing.is_none();
                    let Some(mut row) = from_google(item, existing, &c2, tz) else { continue };
                    if row.source == "google" {
                        row.deleted_at = None; // brought back in Google
                    }
                    // Linked again (after a disconnect, or matched above): later changes here must reach Google.
                    row.calendar_id.get_or_insert_with(|| c2.id.clone());
                    model::save(tx, &row)?;
                    if !is_new && (row.source == "hq" || was_dirty) {
                        model::note_change(
                            tx,
                            &row.id,
                            None,
                            "google",
                            if was_dirty { "Changed in Google Calendar at the same time; the change made here was not applied" } else { "Changed in Google Calendar" },
                        )?;
                    }
                    ids.push(row.id.clone());
                    n += 1;
                }
                if full {
                    // A full read lists everything from 30 days ago: Google events we have that it did not list are gone.
                    let cutoff = time::fmt(time::now_utc() - CDuration::days(30));
                    let mut st = tx.prepare(
                        "SELECT id, external_id FROM sch_events WHERE calendar_id = ?1 AND source = 'google' AND end_at >= ?2 AND deleted_at IS NULL",
                    )?;
                    let rows = st
                        .query_map(params![c2.id, cutoff], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    for (id, ext) in rows {
                        if ext.is_none_or(|x| !seen.contains(&x)) {
                            tx.execute("DELETE FROM sch_events WHERE id = ?1", [&id])?;
                            ids.push(id);
                            n += 1;
                        }
                    }
                }
                // The first read of the calendar new events go to: what was already planned here goes over too.
                let first: bool = tx.query_row("SELECT write_target = 1 AND full_sync_at IS NULL FROM sch_calendars WHERE id = ?1", [&c2.id], |r| r.get(0))?;
                let mut up: Vec<String> = Vec::new();
                if first {
                    let mut st = tx.prepare(
                        "UPDATE sch_events SET calendar_id = ?1, sync_state = 'dirty'
                           WHERE source = 'hq' AND calendar_id IS NULL AND only_here = 0 AND deleted_at IS NULL AND series_id IS NULL AND ref_type IS NULL
                             AND for_user_id IS NULL AND key_kind IS NULL AND status IN ('confirmed', 'tentative') AND end_at >= ?2
                           RETURNING id",
                    )?;
                    up = st.query_map(params![c2.id, time::now()], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
                }
                let count: i64 = tx.query_row("SELECT COUNT(*) FROM sch_events WHERE calendar_id = ?1 AND deleted_at IS NULL", [&c2.id], |r| r.get(0))?;
                tx.execute(
                    "UPDATE sch_calendars SET sync_token = ?2, last_sync_at = ?3, error = NULL, event_count = ?4,
                       full_sync_at = CASE WHEN ?5 THEN ?3 ELSE full_sync_at END WHERE id = ?1",
                    params![c2.id, next_sync, time::now(), count, full],
                )?;
                Ok((n, ids, up))
            })
            .await?;
        for id in up {
            queue_push(state, &id).await?;
        }
        changed_n += n;
        adopt_repeating(state, &c, tz).await?;
        for id in ids.iter().take(50) {
            changed(state, id);
        }
        if ids.len() > 50 {
            changed(state, "");
        }
        break;
    }
    Ok(changed_n)
}

/// Repeating events made in Google: read each one's rule once, so the page can say how it repeats.
async fn adopt_repeating(state: &AppState, c: &Cal, tz: Tz) -> Result<()> {
    let cid = c.id.clone();
    let missing: Vec<String> = state
        .db
        .call(move |db| {
            let mut st = db.prepare(
                "SELECT DISTINCT e.recurring_id FROM sch_events e WHERE e.calendar_id = ?1 AND e.source = 'google'
                   AND e.recurring_id IS NOT NULL AND e.series_id IS NULL AND e.deleted_at IS NULL LIMIT 20",
            )?;
            let v = st.query_map([cid], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(v)
        })
        .await?;
    let ext = urlencoding::encode(&c.ext).to_string();
    for rid in missing {
        let (st, v) = api(state, reqwest::Method::GET, &format!("/calendars/{ext}/events/{}", urlencoding::encode(&rid)), None, None).await?;
        let cid = c.id.clone();
        if st.is_success() {
            state.db.tx(move |tx| series::adopt_google(tx, &cid, &v, tz)).await?;
        } else {
            // Not readable: link nothing, but do not ask again on every sync.
            state
                .db
                .call(move |db| Ok(db.execute("UPDATE sch_events SET series_id = '' WHERE calendar_id = ?1 AND recurring_id = ?2", params![cid, rid])?))
                .await?;
        }
    }
    Ok(())
}

async fn cal_error(state: &AppState, id: &str, msg: &str) -> Result<()> {
    let (id, msg) = (id.to_string(), msg.to_string());
    state.db.call(move |c| Ok(c.execute("UPDATE sch_calendars SET error = ?2 WHERE id = ?1", params![id, msg])?)).await?;
    Ok(())
}

async fn event_error(state: &AppState, id: &str, msg: &str) -> Result<()> {
    let (id2, msg) = (id.to_string(), msg.to_string());
    state.db.call(move |c| Ok(c.execute("UPDATE sch_events SET sync_state = 'error', sync_error = ?2 WHERE id = ?1", params![id2, msg])?)).await?;
    changed(state, id);
    Ok(())
}

/// Writes one of our events to Google (create, change or delete).
pub async fn push_event(state: &AppState, event_id: &str) -> Result<()> {
    if conn(state).await?.status != "connected" {
        return Ok(());
    }
    let Ok(e) = routes::load(state, event_id).await else { return Ok(()) };
    if e.source == "ical" || e.read_only || e.sync_state != "dirty" {
        return Ok(());
    }
    let Some(cal_id) = e.calendar_id.clone() else { return Ok(()) };
    let Some(c) = cal(state, &cal_id).await? else { return Ok(()) };
    if c.mode == "read_only" || !matches!(c.access.as_str(), "owner" | "writer") {
        return event_error(state, &e.id, "That Google calendar can't be changed from Campaign HQ.").await;
    }
    let tz = routes::tz(state);
    let ext = urlencoding::encode(&c.ext).to_string();
    let read_at = e.updated_at.clone();
    let type_label: String = {
        let k = e.type_key.clone();
        state
            .db
            .call(move |c| Ok(c.query_row("SELECT label FROM sch_event_types WHERE key = ?1", [k], |r| r.get(0)).optional()?))
            .await?
            .unwrap_or_else(|| "Event".into())
    };
    let base = state.cfg.url("/schedule");
    let gone = e.deleted_at.is_some() || matches!(e.status.as_str(), "cancelled" | "declined" | "requested");
    if gone {
        if let Some(x) = &e.external_id {
            let (st, _) = api(state, reqwest::Method::DELETE, &format!("/calendars/{ext}/events/{}?sendUpdates=none", urlencoding::encode(x)), None, e.etag.as_deref()).await?;
            if st == StatusCode::PRECONDITION_FAILED {
                // Changed in Google at the same moment: keep it, and take Google's version.
                return take_google(state, &e, &c, tz, "Changed in Google Calendar at the same time, so it was not deleted there").await;
            }
            if !(st.is_success() || st == StatusCode::NOT_FOUND || st == StatusCode::GONE) {
                return event_error(state, &e.id, "Google Calendar did not delete it yet. Campaign HQ will try again.").await;
            }
        }
        mark_synced(state, &e.id, &read_at, None).await?;
        return Ok(());
    }
    let b = body(&e, tz, &base, &type_label);
    let (st, v) = match &e.external_id {
        None => {
            let mut b2 = b.clone();
            b2["id"] = json!(google_id(&e.id));
            let (st, v) = api(state, reqwest::Method::POST, &format!("/calendars/{ext}/events?sendUpdates=none"), Some(b2), None).await?;
            if st == StatusCode::CONFLICT {
                // Already there (an earlier try, or a restore): change it in place.
                api(state, reqwest::Method::PATCH, &format!("/calendars/{ext}/events/{}?sendUpdates=none", google_id(&e.id)), Some(b), None).await?
            } else {
                (st, v)
            }
        }
        Some(x) => {
            let (st, v) = api(state, reqwest::Method::PATCH, &format!("/calendars/{ext}/events/{}?sendUpdates=none", urlencoding::encode(x)), Some(b), e.etag.as_deref()).await?;
            if st == StatusCode::PRECONDITION_FAILED {
                return take_google(state, &e, &c, tz, "Changed in Google Calendar at the same time; the change made here was not applied").await;
            }
            if (st == StatusCode::NOT_FOUND || st == StatusCode::GONE) && e.etag.is_none() {
                // Brought back with Undo, but Google no longer has the old one: write it as a new event.
                let id = e.id.clone();
                state.db.call(move |c| Ok(c.execute("UPDATE sch_events SET external_id = NULL WHERE id = ?1", [id])?)).await?;
                state.jobs.enqueue("schedule.google.push", json!({ "event_id": e.id })).await?;
                return Ok(());
            }
            if st == StatusCode::NOT_FOUND || st == StatusCode::GONE {
                let (id, ra) = (e.id.clone(), read_at.clone());
                state
                    .db
                    .call(move |c| {
                        c.execute(
                            "UPDATE sch_events SET deleted_at = ?2, sync_state = 'synced', sync_error = NULL WHERE id = ?1 AND updated_at = ?3",
                            params![id, time::now(), ra],
                        )?;
                        model::note_change(c, &id, None, "google", "Deleted in Google Calendar")
                    })
                    .await?;
                changed(state, &e.id);
                return Ok(());
            }
            (st, v)
        }
    };
    if !st.is_success() {
        let msg = v["error"]["message"].as_str().map(|_| "Google Calendar did not accept this event. Campaign HQ will try again.").unwrap_or("Google Calendar did not accept this event. Campaign HQ will try again.");
        return event_error(state, &e.id, msg).await;
    }
    mark_synced(state, &e.id, &read_at, Some(&v)).await
}

async fn mark_synced(state: &AppState, id: &str, read_at: &str, v: Option<&Value>) -> Result<()> {
    let (id2, ra) = (id.to_string(), read_at.to_string());
    let (gid, etag, link, upd) = match v {
        Some(v) => (v["id"].as_str().map(str::to_string), v["etag"].as_str().map(str::to_string), v["htmlLink"].as_str().map(str::to_string), v["updated"].as_str().map(str::to_string)),
        None => (None, None, None, None),
    };
    let still = state
        .db
        .call(move |c| {
            let n = c.execute(
                "UPDATE sch_events SET sync_state = 'synced', sync_error = NULL,
                   external_id = COALESCE(?3, external_id), etag = COALESCE(?4, etag), html_link = COALESCE(?5, html_link),
                   external_updated = COALESCE(?6, external_updated)
                 WHERE id = ?1 AND updated_at = ?2",
                params![id2, ra, gid, etag, link, upd],
            )?;
            if n == 0 {
                // Changed again while we were writing: keep the new id and etag, and write once more.
                c.execute(
                    "UPDATE sch_events SET external_id = COALESCE(?2, external_id), etag = COALESCE(?3, etag),
                       html_link = COALESCE(?4, html_link) WHERE id = ?1",
                    params![id2, gid, etag, link],
                )?;
            }
            Ok(n == 0)
        })
        .await?;
    if still {
        state.jobs.enqueue("schedule.google.push", json!({ "event_id": id })).await?;
    }
    changed(state, id);
    Ok(())
}

async fn take_google(state: &AppState, e: &EventRow, c: &Cal, tz: Tz, note: &str) -> Result<()> {
    let Some(x) = &e.external_id else { return Ok(()) };
    let (st, v) = api(state, reqwest::Method::GET, &format!("/calendars/{}/events/{}", urlencoding::encode(&c.ext), urlencoding::encode(x)), None, None).await?;
    if !st.is_success() {
        return event_error(state, &e.id, "Google Calendar changed this at the same time. Press Sync now to see its version.").await;
    }
    let mut cur = e.clone();
    cur.deleted_at = None;
    let Some(row) = from_google(&v, Some(cur), c, tz) else { return Ok(()) };
    let note = note.to_string();
    state
        .db
        .tx(move |tx| {
            model::save(tx, &row)?;
            model::note_change(tx, &row.id, None, "google", &note)
        })
        .await?;
    changed(state, &e.id);
    Ok(())
}

// ------------------------------------------------------------------------------------------------------------
// Live push from Google

async fn watch(state: &AppState, c: &Cal) -> Result<()> {
    if !state.cfg.https() {
        return Ok(());
    }
    // Stop the old channel first (best effort).
    if let (Some(ch), Some(res)) = (&c.channel_id, &c.channel_resource_id) {
        let _ = api(state, reqwest::Method::POST, "/channels/stop", Some(json!({ "id": ch, "resourceId": res })), None).await;
    }
    let ch_id = format!("hq-{}", ids::short_code(24));
    let token = ids::token();
    state.secrets.set(&format!("schedule.google.channel.{}", c.id), &json!({ "channel": ch_id, "token": token }).to_string()).await?;
    let (st, v) = api(
        state,
        reqwest::Method::POST,
        &format!("/calendars/{}/events/watch", urlencoding::encode(&c.ext)),
        Some(json!({ "id": ch_id, "type": "web_hook", "address": state.cfg.url(HOOK), "token": token, "params": { "ttl": "604800" } })),
        None,
    )
    .await?;
    if !st.is_success() {
        // No live push (for example the address is not reachable by Google): the 5-minute check carries on.
        return Ok(());
    }
    let exp = v["expiration"]
        .as_str()
        .and_then(|s| s.parse::<i64>().ok())
        .or_else(|| v["expiration"].as_i64())
        .and_then(chrono::DateTime::from_timestamp_millis)
        .map(time::fmt);
    let (id, res) = (c.id.clone(), v["resourceId"].as_str().map(str::to_string));
    state
        .db
        .call(move |c| {
            Ok(c.execute(
                "UPDATE sch_calendars SET channel_id = ?2, channel_resource_id = ?3, channel_expires_at = ?4 WHERE id = ?1",
                params![id, ch_id, res, exp],
            )?)
        })
        .await?;
    Ok(())
}

fn eq_ct(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// `POST /hooks/schedule/google`: Google says a watched calendar changed. Checked by channel id and our token
/// (in headers) before anything else; the body is never read.
async fn hook(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let h = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let (ch, token, rstate) = (h("x-goog-channel-id"), h("x-goog-channel-token"), h("x-goog-resource-state"));
    if ch.is_empty() || ch.len() > 100 {
        return StatusCode::OK.into_response();
    }
    let ch2 = ch.clone();
    let cal_id: Option<String> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT id FROM sch_calendars WHERE channel_id = ?1 AND provider = 'google'", [ch2], |r| r.get(0)).optional()?))
        .await
        .unwrap_or(None);
    let Some(cal_id) = cal_id else { return StatusCode::OK.into_response() };
    let saved = state.secrets.get(&format!("schedule.google.channel.{cal_id}")).await.ok().flatten().unwrap_or_default();
    let saved: Value = serde_json::from_str(&saved).unwrap_or_default();
    let good = saved["channel"].as_str() == Some(ch.as_str()) && saved["token"].as_str().is_some_and(|t| eq_ct(t, &token));
    if !good {
        return StatusCode::FORBIDDEN.into_response();
    }
    if rstate == "exists" || rstate == "not_exists" {
        let _ = state
            .jobs
            .enqueue_unique("schedule.google.sync", &format!("schedule.google.sync.{cal_id}"), json!({ "calendar_id": cal_id }), time::now_utc() + CDuration::seconds(2))
            .await;
    }
    StatusCode::OK.into_response()
}

// ------------------------------------------------------------------------------------------------------------
// Jobs

pub fn register(r: &mut JobRegistry) {
    r.on("schedule.google.sync", |state: AppState, job: Job| async move {
        let id = job.payload["calendar_id"].as_str().unwrap_or("").to_string();
        match sync_calendar(&state, &id).await {
            Ok(_) => Ok(()),
            Err(AppError::Upstream(m)) if conn(&state).await?.status != "connected" => {
                tracing::info!("schedule: google sync stopped: {m}");
                Ok(())
            }
            Err(e) => Err(e),
        }
    });
    r.on("schedule.google.push", |state: AppState, job: Job| async move {
        let id = job.payload["event_id"].as_str().unwrap_or("").to_string();
        match push_event(&state, &id).await {
            Ok(()) => Ok(()),
            Err(AppError::Upstream(m)) => {
                event_error(&state, &id, &m).await?;
                Ok(())
            }
            Err(e) => Err(e),
        }
    });
    r.on("schedule.google.tick", |state: AppState, _job: Job| async move { tick(&state).await });
    r.every("schedule.google.tick", Duration::from_secs(5 * 60));
}

/// Every 5 minutes: read calendars without live push (or not read in 30 minutes), renew push channels, and try
/// again for events that did not reach Google.
pub async fn tick(state: &AppState) -> Result<()> {
    if conn(state).await?.status != "connected" {
        return Ok(());
    }
    let cals: Vec<String> = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT id FROM sch_calendars WHERE provider = 'google' AND shown = 1")?;
            let rows = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await?;
    let now = time::now_utc();
    for id in cals {
        let Some(c) = cal(state, &id).await? else { continue };
        let exp = c.channel_expires_at.as_deref().and_then(time::parse);
        let live = exp.is_some_and(|e| e > now);
        if state.cfg.https() && exp.is_none_or(|e| e - now < CDuration::hours(24)) {
            let _ = watch(state, &c).await;
        }
        let stale = c.last_sync_at.as_deref().and_then(time::parse).is_none_or(|t| now - t > CDuration::minutes(30));
        if !live || stale {
            state.jobs.enqueue_unique("schedule.google.sync", &format!("schedule.google.sync.{id}"), json!({ "calendar_id": id }), now).await?;
        }
    }
    let cutoff = time::fmt(now - CDuration::minutes(1));
    let retry: Vec<String> = state
        .db
        .call(move |c| {
            let mut st = c.prepare(
                "SELECT id FROM sch_events WHERE source != 'ical' AND read_only = 0 AND calendar_id IS NOT NULL AND sync_state IN ('dirty','error')
                   AND updated_at < ?1 LIMIT 100",
            )?;
            let rows = st.query_map([cutoff], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await?;
    for id in retry {
        let id2 = id.clone();
        state.db.call(move |c| Ok(c.execute("UPDATE sch_events SET sync_state = 'dirty' WHERE id = ?1 AND sync_state = 'error'", [id2])?)).await?;
        queue_push(state, &id).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_bodies() {
        let g = google_id("evt_abc");
        assert_eq!(g.len(), 32);
        assert!(g.chars().all(|c| c.is_ascii_digit() || ('a'..='v').contains(&c)));
        let tz: Tz = "America/New_York".parse().unwrap();
        let mut e = routes::blank(None);
        e.title = "Coffee".into();
        e.start_date = "2027-01-05".into();
        e.end_date = "2027-01-06".into();
        e.all_day = true;
        e.private = true;
        e.status = "tentative".into();
        let b = body(&e, tz, "https://hq.example.org/schedule", "Other");
        assert_eq!(b["summary"], "Hold: Coffee");
        assert_eq!(b["end"]["date"], "2027-01-07");
        assert_eq!(b["description"], "");
        assert_eq!(b["visibility"], "private");
        assert!(b.get("attendees").is_none());
        assert_eq!(b["extendedProperties"]["private"]["hqEventId"], e.id);
        assert_eq!(pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }
}
