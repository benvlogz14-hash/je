//! Connecting Meta: the app id and secret, the webhook address and verify token, signing in with Facebook (Pages and
//! the Instagram accounts linked to them) or with Instagram (Instagram Login), the webhook subscription, the Test
//! button, and keeping Instagram Login tokens fresh.

use axum::http::header::HOST;
use axum::http::{HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Redirect, Response};
use chrono::Duration as CDuration;
use hq_core::prelude::*;

use crate::graph::{self, enc, GraphError};
use crate::hooks::{SECRET_IG, SECRET_META};
use crate::store::{self, Channel};

const FB_SCOPES: &str = "pages_show_list,pages_manage_metadata,pages_messaging,pages_read_engagement,pages_read_user_content,pages_manage_engagement,instagram_basic,instagram_manage_messages,instagram_manage_comments,business_management";
const IG_SCOPES: &str = "instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments";

const FETCHED_NOTE: &str = "Meta cannot reach this computer, so messages are fetched every minute instead. Comments are fetched every 3 minutes.";

fn reachable(state: &AppState) -> bool {
    state.cfg.public_url.as_deref().is_some_and(|u| u.starts_with("https://"))
}

fn www_facebook() -> String {
    http::endpoint("META_WWW", "https://www.facebook.com")
}
fn www_instagram() -> String {
    http::endpoint("IG_WWW", "https://www.instagram.com")
}
fn api_instagram() -> String {
    http::endpoint("IG_API", "https://api.instagram.com")
}
fn ig_root() -> String {
    http::endpoint("IG_GRAPH", "https://graph.instagram.com")
}

pub async fn verify_token(state: &AppState) -> Result<String> {
    if let Some(t) = state.settings.get::<String>("channels.meta.verify_token").await? {
        if !t.is_empty() {
            return Ok(t);
        }
    }
    let t = format!("hq-{}", &ids::token()[..24]);
    state.settings.set("channels.meta.verify_token", &t, None).await?;
    Ok(t)
}

/// `GET /api/channels/meta/setup`: everything the Meta card shows. Secrets are only ever "set" or "not set".
pub async fn get_setup(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    Ok(Json(setup_view(&state).await?))
}

pub async fn setup_view(state: &AppState) -> Result<Value> {
    let token = verify_token(state).await?;
    let app_id: Option<String> = state.settings.get("channels.meta.app_id").await?;
    let ig_app_id: Option<String> = state.settings.get("channels.instagram.app_id").await?;
    let has_secret = state.secrets.has(SECRET_META).await?;
    let has_ig_secret = state.secrets.has(SECRET_IG).await?;
    let verified_at: Option<String> = state.settings.get("channels.meta.verified_at").await?;
    let last_webhook_at: Option<String> = state.settings.get("channels.meta.last_webhook_at").await?;
    let public = state.cfg.public_url.clone();
    let https = public.as_deref().map(|u| u.starts_with("https://")).unwrap_or(false);
    let (channels, recent, sim) = state
        .db
        .call(|c| {
            let chs = store::channels(c)?;
            let sim = chs.iter().find(|c| c.is_simulator()).map(|c| c.id.clone());
            let mut list: Vec<Value> = chs
                .into_iter()
                .filter(|c| !c.is_simulator())
                .map(|ch| {
                    let mut v = ch.public();
                    v["connected_at"] = json!(ch.connected_at);
                    v["api"] = json!(ch.api());
                    v["token_expires_at"] = json!(ch.cfg_str("token_expires_at"));
                    v["ice_breakers"] = ch.config.get("ice_breakers").cloned().unwrap_or(json!([]));
                    v["menu"] = ch.config.get("menu").cloned().unwrap_or(json!([]));
                    v
                })
                .collect();
            for v in &mut list {
                let id = v["id"].as_str().unwrap_or_default().to_string();
                store::add_check(c, &id, v)?;
            }
            let recent = db::rows(
                c,
                "SELECT received_at, source, status, error FROM msg_webhook_events WHERE source != 'simulator' ORDER BY received_at DESC LIMIT 5",
                [],
            )?;
            Ok((list, recent, sim))
        })
        .await?;
    let url = |p: &str| public.as_ref().map(|u| format!("{u}{p}"));
    Ok(json!({
        "app_id": app_id,
        "has_app_secret": has_secret,
        "instagram_app_id": ig_app_id,
        "has_instagram_secret": has_ig_secret,
        "public_url": public,
        "https": https,
        "webhook_url": url("/hooks/meta"),
        "verify_token": token,
        "verified_at": verified_at,
        "last_webhook_at": last_webhook_at,
        "redirect_url": state.cfg.url("/oauth/meta/callback"),
        "deletion_url": url("/hooks/meta/data-deletion"),
        "deauthorize_url": url("/hooks/meta/deauthorize"),
        "privacy_hint": url("/legal/deletion-status"),
        "can_connect_facebook": app_id.is_some() && has_secret,
        "can_connect_instagram": (ig_app_id.is_some() || app_id.is_some()) && (has_ig_secret || has_secret),
        "channels": channels,
        "polling": {
            "every_seconds": crate::poll::EVERY_SECONDS,
            "comments_every_seconds": crate::poll::COMMENTS_EVERY_SECONDS,
            "note": if https { "Messages also get fetched every minute, in case Meta's delivery does not arrive." } else { FETCHED_NOTE },
        },
        "simulator_id": sim,
        "recent_webhooks": recent,
    }))
}

#[derive(Deserialize)]
pub struct SetupIn {
    app_id: Option<String>,
    app_secret: Option<String>,
    instagram_app_id: Option<String>,
    instagram_app_secret: Option<String>,
    #[serde(default)]
    clear: bool,
}

fn clean_id(v: &str, what: &str) -> Result<Option<String>> {
    let v = v.trim();
    if v.is_empty() {
        return Ok(None);
    }
    if !v.chars().all(|c| c.is_ascii_digit()) || v.len() > 30 {
        return Err(invalid(format!("The {what} is a number of up to 30 digits. Copy it from the top of your app in the Meta dashboard.")));
    }
    Ok(Some(v.to_string()))
}

fn clean_secret(v: &str) -> Result<String> {
    let v = v.trim();
    if v.len() < 16 || v.len() > 128 || !v.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(invalid("That does not look like an app secret. In the Meta dashboard open App settings, Basic, press Show next to App secret and copy all of it."));
    }
    Ok(v.to_string())
}

/// `POST /api/channels/meta/setup`
pub async fn save_setup(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<SetupIn>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    if b.clear {
        state.settings.delete("channels.meta.app_id").await?;
        state.settings.delete("channels.instagram.app_id").await?;
        state.secrets.delete(SECRET_META).await?;
        state.secrets.delete(SECRET_IG).await?;
        audit::log(&state, Some(&user), "channels.meta.cleared", &format!("{} removed the Meta app details", user.first_name()), None, json!({})).await?;
        return Ok(Json(setup_view(&state).await?));
    }
    if let Some(id) = b.app_id.as_deref() {
        match clean_id(id, "app ID")? {
            Some(id) => state.settings.set("channels.meta.app_id", &id, Some(&user.id)).await?,
            None => state.settings.delete("channels.meta.app_id").await?,
        }
    }
    if let Some(id) = b.instagram_app_id.as_deref() {
        match clean_id(id, "Instagram app ID")? {
            Some(id) => state.settings.set("channels.instagram.app_id", &id, Some(&user.id)).await?,
            None => state.settings.delete("channels.instagram.app_id").await?,
        }
    }
    if let Some(s) = b.app_secret.as_deref().filter(|s| !s.trim().is_empty()) {
        state.secrets.set(SECRET_META, &clean_secret(s)?).await?;
    }
    if let Some(s) = b.instagram_app_secret.as_deref().filter(|s| !s.trim().is_empty()) {
        state.secrets.set(SECRET_IG, &clean_secret(s)?).await?;
    }
    audit::log(&state, Some(&user), "channels.meta.saved", &format!("{} saved the Meta app details", user.first_name()), None, json!({})).await?;
    Ok(Json(setup_view(&state).await?))
}

/// `POST /api/channels/meta/verify-token`: a new verify token (paste it into Meta again).
pub async fn rotate_token(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    state.settings.delete("channels.meta.verify_token").await?;
    state.settings.delete("channels.meta.verified_at").await?;
    verify_token(&state).await?;
    audit::log(&state, Some(&user), "channels.meta.token", &format!("{} made a new webhook verify token", user.first_name()), None, json!({})).await?;
    Ok(Json(setup_view(&state).await?))
}

// ---------------------------------------------------------------------------------------------------------------
// OAuth

#[derive(Deserialize)]
pub struct StartQ {
    kind: Option<String>,
}

fn back(q: &str) -> Response {
    Redirect::to(&format!("/settings/connections/meta?{q}")).into_response()
}

fn back_error(msg: &str) -> Response {
    back(&format!("meta_error={}", enc(msg)))
}

/// `GET /oauth/meta/start?kind=facebook|instagram`: sends an owner or admin to Meta's sign-in.
pub async fn oauth_start(State(state): State<AppState>, MaybeUser(user): MaybeUser, Query(q): Query<StartQ>) -> Response {
    let Some(user) = user else { return Redirect::to("/login").into_response() };
    if !user.can(Perm::ManageConnections) {
        return (StatusCode::FORBIDDEN, "Only an owner or admin can connect Instagram and Facebook.").into_response();
    }
    let kind = if q.kind.as_deref() == Some("instagram") { "instagram" } else { "facebook" };
    let app_id: Option<String> = state.settings.get("channels.meta.app_id").await.ok().flatten();
    let ig_app_id: Option<String> = state.settings.get("channels.instagram.app_id").await.ok().flatten();
    let client = if kind == "instagram" { ig_app_id.or(app_id) } else { app_id };
    let Some(client) = client else {
        return back_error("Add the Meta app ID and app secret first, then press Connect again.");
    };
    let st = ids::token();
    let (s2, k2, u2) = (st.clone(), kind.to_string(), user.id.clone());
    let saved = state
        .db
        .call(move |c| {
            let old = time::fmt(time::now_utc() - CDuration::minutes(30));
            c.execute("DELETE FROM channels_oauth WHERE created_at < ?1", [old])?;
            c.execute("INSERT INTO channels_oauth (state, kind, user_id, created_at) VALUES (?1, ?2, ?3, ?4)", params![s2, k2, u2, time::now()])?;
            Ok(())
        })
        .await;
    if saved.is_err() {
        return back_error("Something went wrong on our side. Please try again.");
    }
    let redirect = state.cfg.url("/oauth/meta/callback");
    let url = if kind == "instagram" {
        format!(
            "{}/oauth/authorize?client_id={}&redirect_uri={}&response_type=code&scope={}&state={}",
            www_instagram(), enc(&client), enc(&redirect), enc(IG_SCOPES), enc(&st)
        )
    } else {
        format!(
            "{}/{}/dialog/oauth?client_id={}&redirect_uri={}&response_type=code&scope={}&state={}",
            www_facebook(), graph::VERSION, enc(&client), enc(&redirect), enc(FB_SCOPES), enc(&st)
        )
    };
    Redirect::to(&url).into_response()
}

#[derive(Deserialize)]
pub struct CallbackQ {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    error_reason: Option<String>,
}

/// On one computer the app is opened at 127.0.0.1, but Meta only takes a `localhost` return address, where the browser
/// is not signed in. This sends the browser on to 127.0.0.1, so the person lands back in the app they were using.
fn home_address(state: &AppState, signed_in: bool, headers: &HeaderMap, uri: &Uri) -> Option<String> {
    let own_computer = state.cfg.public_url.as_deref().is_none_or(str::is_empty);
    let host = headers.get(HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    let at_localhost = host.split(':').next() == Some("localhost");
    (own_computer && !signed_in && at_localhost).then(|| format!("http://127.0.0.1:{}{}", state.cfg.port, uri.path_and_query().map_or("", |p| p.as_str())))
}

/// `GET /oauth/meta/callback`: Meta sends the person back here with a one-time code.
pub async fn oauth_callback(State(state): State<AppState>, MaybeUser(signed_in): MaybeUser, headers: HeaderMap, uri: Uri, Query(q): Query<CallbackQ>) -> Response {
    if let Some(to) = home_address(&state, signed_in.is_some(), &headers, &uri) {
        return Redirect::to(&to).into_response();
    }
    let Some(st) = q.state.clone().filter(|s| !s.is_empty() && s.len() < 200) else {
        return back_error("That sign-in link was not started here. Press Connect again.");
    };
    let s2 = st.clone();
    let row: Option<(String, String, String)> = state
        .db
        .call(move |c| {
            let r = c
                .query_row("SELECT kind, user_id, created_at FROM channels_oauth WHERE state = ?1", [s2.as_str()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()?;
            c.execute("DELETE FROM channels_oauth WHERE state = ?1", [s2.as_str()])?;
            Ok(r)
        })
        .await
        .ok()
        .flatten();
    let Some((kind, user_id, created)) = row else {
        return back_error("That sign-in link was already used or was not started here. Press Connect again.");
    };
    if time::parse(&created).map(|t| time::now_utc() - t > CDuration::minutes(15)).unwrap_or(true) {
        return back_error("The sign-in took longer than 15 minutes. Press Connect again.");
    }
    if q.error.is_some() || q.error_reason.is_some() {
        return back_error("The Meta sign-in was cancelled, so nothing was connected.");
    }
    let Some(code) = q.code.map(|c| c.trim_end_matches("#_").to_string()).filter(|c| !c.is_empty()) else {
        return back_error("Meta did not send a sign-in code. Press Connect again.");
    };
    let user = state.db.call(move |c| hq_core::auth::get_user(c, &user_id)).await.ok().flatten();
    let res = if kind == "instagram" { connect_instagram(&state, &code).await } else { connect_facebook(&state, &code).await };
    match res {
        Ok(names) => {
            let who = user.as_ref().map(|u| u.first_name().to_string()).unwrap_or_else(|| "Someone".into());
            let _ = audit::log(&state, user.as_ref(), "channels.channel.connected", &format!("{who} connected {}", names.join(" and ")), None, json!({})).await;
            state.bus.publish("settings.changed", json!({ "key": "channels.status" }));
            back(&format!("connected={}", names.len()))
        }
        Err(msg) => back_error(&msg),
    }
}

fn need<'a>(v: &'a Value, key: &str) -> std::result::Result<&'a str, String> {
    v.get(key).and_then(|x| x.as_str()).filter(|s| !s.is_empty()).ok_or_else(|| "Meta's answer was missing something we need. Press Connect again.".to_string())
}

fn explain(e: GraphError) -> String {
    if e.code == 100 || e.code == 400 || e.code == 101 {
        "Meta did not accept the sign-in. Check that the app ID and app secret are right and that this address is listed under Valid OAuth Redirect URIs in the Meta dashboard.".into()
    } else {
        e.plain()
    }
}

/// Creates or updates a channel row and stores its token. Returns its id.
async fn upsert_channel(state: &AppState, kind: &str, external_id: &str, name: &str, username: Option<String>, avatar: Option<String>, cfg: Value, token: &str) -> Result<String> {
    let (k, e, n) = (kind.to_string(), external_id.to_string(), name.to_string());
    let id = state
        .db
        .call(move |c| {
            let existing: Option<(String, String)> = c
                .query_row("SELECT id, config_json FROM msg_channels WHERE kind = ?1 AND external_id = ?2", params![k, e], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            let now = time::now();
            match existing {
                Some((id, old)) => {
                    let mut merged: Value = serde_json::from_str(&old).unwrap_or(json!({}));
                    if let (Some(m), Some(n2)) = (merged.as_object_mut(), cfg.as_object()) {
                        for (kk, vv) in n2 {
                            m.insert(kk.clone(), vv.clone());
                        }
                    }
                    c.execute(
                        "UPDATE msg_channels SET name = ?2, username = ?3, avatar_url = ?4, status = 'connected', last_error = NULL, config_json = ?5, connected_at = ?6 WHERE id = ?1",
                        params![id, n, username, avatar, serde_json::to_string(&merged)?, now],
                    )?;
                    Ok(id)
                }
                None => {
                    let id = ids::new_id("chn");
                    c.execute(
                        "INSERT INTO msg_channels (id, kind, name, external_id, username, avatar_url, status, config_json, connected_at, created_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'connected', ?7, ?8, ?8)",
                        params![id, k, n, e, username, avatar, serde_json::to_string(&cfg)?, now],
                    )?;
                    Ok(id)
                }
            }
        })
        .await?;
    state.secrets.set(&format!("channel.{id}.token"), token).await?;
    Ok(id)
}

async fn connect_facebook(state: &AppState, code: &str) -> std::result::Result<Vec<String>, String> {
    let app_id: String = state.settings.get("channels.meta.app_id").await.ok().flatten().ok_or("Add the Meta app ID first.")?;
    let secret = state.secrets.get(SECRET_META).await.ok().flatten().ok_or("Add the Meta app secret first.")?;
    let base = graph::facebook_base();
    let redirect = state.cfg.url("/oauth/meta/callback");
    let short = graph::get_plain(&state.http, &format!(
        "{base}/oauth/access_token?client_id={}&redirect_uri={}&client_secret={}&code={}", enc(&app_id), enc(&redirect), enc(&secret), enc(code)
    )).await.map_err(explain)?;
    let short = need(&short, "access_token")?.to_string();
    let long = graph::get_plain(&state.http, &format!(
        "{base}/oauth/access_token?grant_type=fb_exchange_token&client_id={}&client_secret={}&fb_exchange_token={}", enc(&app_id), enc(&secret), enc(&short)
    )).await.map_err(explain)?;
    let user_token = need(&long, "access_token")?.to_string();
    let me = graph::get(&state.http, &format!("{base}/me?fields=id,name"), &user_token).await.map_err(explain)?;
    let meta_user = me["id"].as_str().unwrap_or_default().to_string();
    let pages = graph::get(
        &state.http,
        &format!("{base}/me/accounts?fields=id,name,access_token,picture%7Burl%7D,instagram_business_account%7Bid,username,name,profile_picture_url%7D&limit=50"),
        &user_token,
    )
    .await
    .map_err(explain)?;
    let list = pages["data"].as_array().cloned().unwrap_or_default();
    if list.is_empty() {
        return Err("Your Facebook account did not share any Pages with the app. Press Connect again and tick the campaign's Page (and its Instagram account).".into());
    }
    let mut names = Vec::new();
    for p in list {
        let (Some(pid), Some(ptoken)) = (p["id"].as_str(), p["access_token"].as_str()) else { continue };
        let pname = p["name"].as_str().unwrap_or("Facebook Page").to_string();
        let avatar = p["picture"]["data"]["url"].as_str().map(|s| s.to_string());
        let cfg = json!({ "api": "facebook", "page_id": pid, "token_kind": "page", "meta_user_id": meta_user, "token_set_at": time::now() });
        let chid = upsert_channel(state, "messenger", pid, &pname, None, avatar.clone(), cfg, ptoken).await.map_err(|e| e.reason())?;
        let sub = graph::post(&state.http, &format!("{base}/{}/subscribed_apps?subscribed_fields={}", enc(pid), enc(graph::PAGE_FIELDS)), ptoken, &json!({})).await;
        note_subscription(state, &chid, sub.err()).await;
        names.push(pname.clone());
        if let Some(ig) = p.get("instagram_business_account").filter(|v| v.is_object()) {
            if let Some(igid) = ig["id"].as_str() {
                let uname = ig["username"].as_str().map(|s| s.to_string());
                let display = uname.as_ref().map(|u| format!("@{u}")).unwrap_or_else(|| format!("{pname} on Instagram"));
                let cfg = json!({ "api": "facebook", "page_id": pid, "ig_id": igid, "token_kind": "page", "meta_user_id": meta_user, "token_set_at": time::now() });
                upsert_channel(state, "instagram", igid, &display, uname, ig["profile_picture_url"].as_str().map(|s| s.to_string()), cfg, ptoken)
                    .await
                    .map_err(|e| e.reason())?;
                names.push(display);
            }
        }
    }
    if names.is_empty() {
        return Err("Meta did not give us a token for any Page. Make sure you are an admin of the campaign's Page, then press Connect again.".into());
    }
    Ok(names)
}

async fn note_subscription(state: &AppState, chid: &str, err: Option<GraphError>) {
    // Without a public address the subscription cannot work and is not needed: messages are fetched instead.
    if let Some(e) = err.filter(|_| reachable(state)) {
        let msg = format!("Connected, but Meta would not send us its messages yet: {} Press Test to try again.", e.plain());
        let id = chid.to_string();
        let _ = state.db.call(move |c| store::set_status(c, &id, "needs_attention", Some(&msg))).await;
    }
}

async fn connect_instagram(state: &AppState, code: &str) -> std::result::Result<Vec<String>, String> {
    let meta_app: Option<String> = state.settings.get("channels.meta.app_id").await.ok().flatten();
    let ig_app: Option<String> = state.settings.get("channels.instagram.app_id").await.ok().flatten();
    let client = ig_app.or(meta_app).ok_or("Add the app ID first.")?;
    let secret = match state.secrets.get(SECRET_IG).await.ok().flatten() {
        Some(s) => s,
        None => state.secrets.get(SECRET_META).await.ok().flatten().ok_or("Add the app secret first.")?,
    };
    let redirect = state.cfg.url("/oauth/meta/callback");
    let short = graph::post_form(&state.http, &format!("{}/oauth/access_token", api_instagram()), &[
        ("client_id", &client), ("client_secret", &secret), ("grant_type", "authorization_code"), ("redirect_uri", &redirect), ("code", code),
    ])
    .await
    .map_err(explain)?;
    // Two shapes are in use: the fields at the top, or inside a "data" list.
    let first = short.get("data").and_then(|d| d.get(0)).cloned().unwrap_or(short.clone());
    let short_token = need(&first, "access_token")?.to_string();
    let long = graph::get_plain(&state.http, &format!(
        "{}/access_token?grant_type=ig_exchange_token&client_secret={}&access_token={}", ig_root(), enc(&secret), enc(&short_token)
    )).await.map_err(explain)?;
    let token = need(&long, "access_token")?.to_string();
    let expires_in = long["expires_in"].as_i64().unwrap_or(60 * 86_400);
    let base = graph::instagram_base();
    let me = graph::get(&state.http, &format!("{base}/me?fields=user_id,username,name,profile_picture_url"), &token).await.map_err(explain)?;
    let igid = me["user_id"].as_str().map(|s| s.to_string()).or_else(|| me["user_id"].as_i64().map(|n| n.to_string()))
        .or_else(|| me["id"].as_str().map(|s| s.to_string()))
        .ok_or("Meta did not tell us which Instagram account this is. Press Connect again.")?;
    let uname = me["username"].as_str().map(|s| s.to_string());
    let display = uname.as_ref().map(|u| format!("@{u}")).unwrap_or_else(|| "Instagram".into());
    let cfg = json!({
        "api": "instagram", "ig_id": igid, "token_kind": "instagram_login", "token_set_at": time::now(),
        "token_expires_at": time::fmt(time::now_utc() + CDuration::seconds(expires_in)),
    });
    let chid = upsert_channel(state, "instagram", &igid, &display, uname, me["profile_picture_url"].as_str().map(|s| s.to_string()), cfg, &token)
        .await
        .map_err(|e| e.reason())?;
    let sub = graph::post(&state.http, &format!("{base}/me/subscribed_apps?subscribed_fields={}", enc(graph::IG_FIELDS)), &token, &json!({})).await;
    note_subscription(state, &chid, sub.err()).await;
    Ok(vec![display])
}

// ---------------------------------------------------------------------------------------------------------------
// Test, subscribe, disconnect

async fn load_channel(state: &AppState, id: &str) -> Result<Channel> {
    let i = id.to_string();
    state.db.call(move |c| store::channel(c, &i)?.ok_or_else(|| not_found("account"))).await
}

/// `POST /api/channels/{id}/test`: checks the token, the account and the webhook subscription, in plain words.
pub async fn test(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    let ch = load_channel(&state, &id).await?;
    let mut checks = Vec::new();
    if ch.is_simulator() {
        checks.push(json!({ "label": "The simulator works", "ok": true, "detail": "It needs no connection. Open it from Settings, Connections or at /simulator." }));
        return Ok(Json(json!({ "ok": true, "checks": checks })));
    }
    let token = state.secrets.get(&format!("channel.{}.token", ch.id)).await?;
    let Some(token) = token else {
        checks.push(json!({ "label": "Signed in to Meta", "ok": false, "detail": "There is no sign-in saved for this account. Press Connect again." }));
        return finish_test(&state, &ch, checks).await;
    };
    let base = graph::base_for(&ch);
    let node = if ch.kind == "instagram" { ch.external_id.clone().unwrap_or_default() } else { graph::send_node(&ch) };
    let fields = if ch.kind == "instagram" { "id,username" } else { "id,name" };
    match graph::get(&state.http, &format!("{base}/{}?fields={fields}", enc(&node)), &token).await {
        Ok(_) => checks.push(json!({ "label": "Signed in to Meta", "ok": true, "detail": format!("Meta recognises {}.", ch.name) })),
        Err(e) => checks.push(json!({ "label": "Signed in to Meta", "ok": false, "detail": e.plain() })),
    }
    if reachable(&state) {
    let sub_node = graph::send_node(&ch);
    let sub_url = if ch.api() == "instagram" { format!("{base}/me/subscribed_apps") } else { format!("{base}/{}/subscribed_apps", enc(&sub_node)) };
    match graph::get(&state.http, &sub_url, &token).await {
        Ok(v) if v["data"].as_array().map(|a| !a.is_empty()).unwrap_or(false) => checks.push(json!({ "label": "Meta sends us its messages", "ok": true, "detail": "The account is subscribed to the webhook." })),
        Ok(_) => checks.push(json!({ "label": "Meta sends us its messages", "ok": false, "detail": "The account is not subscribed yet. Press Fix the subscription." })),
        Err(e) => checks.push(json!({ "label": "Meta sends us its messages", "ok": false, "detail": e.plain() })),
    }
        let last: Option<String> = state.settings.get("channels.meta.last_webhook_at").await?;
        checks.push(json!({ "label": "A public address", "ok": true, "detail": match last { Some(t) => format!("The last message from Meta arrived at {t}."), None => "Nothing has arrived from Meta yet. Send the account a message from another Instagram or Facebook account to check.".into() } }));
    } else {
        checks.push(json!({ "label": "Messages reach the Inbox", "ok": true, "detail": FETCHED_NOTE }));
    }
    let _ = user;
    finish_test(&state, &ch, checks).await
}

async fn finish_test(state: &AppState, ch: &Channel, checks: Vec<Value>) -> Result<Json<Value>> {
    let ok = checks.iter().take(2).all(|c| c["ok"] == true);
    let first_bad = checks.iter().find(|c| c["ok"] == false).and_then(|c| c["detail"].as_str()).map(|s| s.to_string());
    let (id, status) = (ch.id.clone(), if ok { "connected" } else { "needs_attention" });
    let err = if ok { None } else { first_bad };
    state.db.call(move |c| store::set_status(c, &id, status, err.as_deref())).await?;
    state.bus.publish("settings.changed", json!({ "key": "channels.status" }));
    Ok(Json(json!({ "ok": ok, "checks": checks })))
}

/// `POST /api/channels/{id}/subscribe`: asks Meta again to send this account's messages and comments here.
pub async fn subscribe(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    let ch = load_channel(&state, &id).await?;
    if ch.is_simulator() {
        return Ok(Json(json!({ "ok": true })));
    }
    let token = state.secrets.get(&format!("channel.{}.token", ch.id)).await?.ok_or_else(|| invalid("This account is not signed in. Press Connect again."))?;
    let base = graph::base_for(&ch);
    let url = if ch.api() == "instagram" {
        format!("{base}/me/subscribed_apps?subscribed_fields={}", enc(graph::IG_FIELDS))
    } else {
        format!("{base}/{}/subscribed_apps?subscribed_fields={}", enc(&graph::send_node(&ch)), enc(graph::PAGE_FIELDS))
    };
    if let Err(e) = graph::post(&state.http, &url, &token, &json!({})).await {
        if reachable(&state) {
            return Err(upstream(e.plain()));
        }
        return Ok(Json(json!({ "ok": true, "note": FETCHED_NOTE })));
    }
    let i = ch.id.clone();
    state.db.call(move |c| store::set_status(c, &i, "connected", None)).await?;
    audit::log(&state, Some(&user), "channels.channel.subscribed", &format!("{} renewed the webhook subscription for {}", user.first_name(), ch.name), Some(("channel", &ch.id)), json!({})).await?;
    state.bus.publish("settings.changed", json!({ "key": "channels.status" }));
    Ok(Json(json!({ "ok": true })))
}

/// `DELETE /api/channels/{id}`: disconnects an account. People and conversations stay.
pub async fn disconnect(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    let ch = load_channel(&state, &id).await?;
    if ch.is_simulator() {
        return Err(invalid("The simulator is built in and cannot be disconnected."));
    }
    state.secrets.delete(&format!("channel.{}.token", ch.id)).await?;
    let i = ch.id.clone();
    state.db.call(move |c| store::set_status(c, &i, "disconnected", Some("Disconnected by a teammate. Connect it again to keep messaging."))).await?;
    audit::log(&state, Some(&user), "channels.channel.disconnected", &format!("{} disconnected {}", user.first_name(), ch.name), Some(("channel", &ch.id)), json!({})).await?;
    state.bus.publish("settings.changed", json!({ "key": "channels.status" }));
    Ok(Json(json!({ "ok": true })))
}

/// The `channels.refresh_tokens` job (twice a day): Instagram Login tokens last 60 days and can be renewed after the
/// first day. Page tokens do not expire.
pub async fn refresh_job(state: AppState, _job: Job) -> Result<()> {
    let chans = state.db.call(|c| store::channels(c)).await?;
    let now = time::now_utc();
    for ch in chans.into_iter().filter(|c| c.cfg_str("token_kind").as_deref() == Some("instagram_login") && c.status != "disconnected") {
        let Some(exp) = ch.cfg_str("token_expires_at").and_then(|s| time::parse(&s)) else { continue };
        let set = ch.cfg_str("token_set_at").and_then(|s| time::parse(&s)).unwrap_or(now);
        if exp - now > CDuration::days(10) || now - set < CDuration::hours(24) {
            continue;
        }
        let Some(token) = state.secrets.get(&format!("channel.{}.token", ch.id)).await? else { continue };
        let url = format!("{}/refresh_access_token?grant_type=ig_refresh_token&access_token={}", ig_root(), enc(&token));
        match graph::get_plain(&state.http, &url).await {
            Ok(v) if v["access_token"].as_str().is_some() => {
                let t = v["access_token"].as_str().unwrap_or_default().to_string();
                let secs = v["expires_in"].as_i64().unwrap_or(60 * 86_400);
                state.secrets.set(&format!("channel.{}.token", ch.id), &t).await?;
                let mut cfg = ch.config.clone();
                cfg["token_set_at"] = json!(time::now());
                cfg["token_expires_at"] = json!(time::fmt(now + CDuration::seconds(secs)));
                let i = ch.id.clone();
                state.db.call(move |c| { store::set_config(c, &i, &cfg)?; store::set_status(c, &i, "connected", None) }).await?;
            }
            other => {
                let reason = match other { Err(e) => e.plain(), _ => "Meta did not send a new token.".into() };
                if exp - now < CDuration::days(7) {
                    let msg = format!("The Instagram sign-in ends soon and could not be renewed: {reason} Press Connect again.");
                    let i = ch.id.clone();
                    let m2 = msg.clone();
                    state.db.call(move |c| store::set_status(c, &i, "needs_attention", Some(&m2))).await?;
                    let mut n = notify::Notice::new(notify::To::Role(Role::Admin), "connection", &format!("{} needs to be reconnected soon", ch.name));
                    n.body = Some(msg);
                    n.route = Some("/settings/connections/meta".into());
                    n.tone = Some("warn".into());
                    let _ = notify::send(&state, n).await;
                }
            }
        }
    }
    Ok(())
}
