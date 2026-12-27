//! Core routes: sign-in, sign-out, first-run setup, invites, one-time links, bootstrap and the shared settings.

use axum::extract::{FromRequestParts, Path, State};
use axum::http::request::Parts;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::*;
use crate::audit;
use crate::campaign::Campaign;
use crate::error::{bad, AppError, Result};
use crate::state::AppState;

/// The caller's address and browser, for sessions and the sign-in limit.
pub struct ClientMeta {
    pub ip: Option<String>,
    pub user_agent: Option<String>,
}

impl<S: Send + Sync> FromRequestParts<S> for ClientMeta {
    type Rejection = std::convert::Infallible;
    async fn from_request_parts(
        parts: &mut Parts,
        _: &S,
    ) -> std::result::Result<Self, Self::Rejection> {
        Ok(ClientMeta {
            ip: client_ip(&parts.extensions, &parts.headers),
            user_agent: parts
                .headers
                .get(header::USER_AGENT)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string()),
        })
    }
}

/// `{ user, perms }`
pub fn me_json(user: &User) -> Value {
    json!({ "user": user, "perms": user.perms() })
}

fn signed_in(state: &AppState, token: &str, body: Value) -> Response {
    let mut res = Json(body).into_response();
    res.headers_mut()
        .append(header::SET_COOKIE, session_cookie(token, state.cfg.https()));
    res
}

#[derive(Deserialize)]
pub struct LoginBody {
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub password: String,
}

const WRONG: &str = "That email and password do not match. Please try again.";

/// A real Argon2id hash with the default cost, checked when there is no account, so a missing account takes as long
/// as a wrong password.
pub(crate) const DUMMY: &str =
    "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$Zq2hRrDpkiJmHNVqPvbBAjtvV0sQLG6PnfB9x1kHH3s";

/// `POST /api/auth/login` with `{ email, password }`.
pub async fn login(
    State(state): State<AppState>,
    meta: ClientMeta,
    Json(b): Json<LoginBody>,
) -> Result<Response> {
    let email = b.email.trim().to_string();
    if email.is_empty() || b.password.is_empty() {
        return Err(invalid("Please enter your email and password."));
    }
    if email.chars().count() > super::ratelimit::MAX_EMAIL_LEN || b.password.chars().count() > 200 {
        return Err(invalid(WRONG));
    }
    // Reserve the attempt before the slow check, so simultaneous guesses all count.
    state.limiter.reserve(meta.ip.as_deref(), &email)?;
    let e = email.clone();
    let found: Option<(User, Option<String>)> = state
        .db
        .call(move |c| {
            Ok(c.query_row(
                "SELECT id, email, name, role, title, tone, simple_view, password_hash
                 FROM users WHERE email = ?1 AND disabled_at IS NULL",
                [&e],
                |r| {
                    Ok((
                        User::from_row(r)?,
                        r.get::<_, Option<String>>("password_hash")?,
                    ))
                },
            )
            .optional()?)
        })
        .await?;
    // Always run one hash check so a missing account takes as long as a wrong password.
    let (user, hash) = match found {
        Some((u, Some(h))) => (Some(u), h),
        Some((_, None)) | None => (None, DUMMY.to_string()),
    };
    let ok = match verify_password_async(b.password.clone(), hash).await {
        Ok(ok) => ok && user.is_some(),
        Err(e) => {
            // The server was too busy to check: this attempt does not count.
            state.limiter.release(meta.ip.as_deref(), &email);
            return Err(e);
        }
    };
    let Some(user) = user.filter(|_| ok) else {
        // 422, not 401: a 401 would send the sign-in page back to itself instead of showing the message.
        return Err(invalid(WRONG));
    };
    state.limiter.succeed(meta.ip.as_deref(), &email);
    let uid = user.id.clone();
    let (ip, ua) = (meta.ip.clone(), meta.user_agent.clone());
    let token = state
        .db
        .call(move |c| create_session(c, &uid, ua.as_deref(), ip.as_deref()))
        .await?;
    Ok(signed_in(&state, &token, me_json(&user)))
}

/// `POST /api/auth/logout`
pub async fn logout(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
) -> Result<Response> {
    if let Some(token) = cookie_token(&headers) {
        state.db.call(move |c| delete_session(c, &token)).await?;
    }
    let mut res = Json(json!({ "ok": true })).into_response();
    res.headers_mut()
        .append(header::SET_COOKIE, clear_cookie(state.cfg.https()));
    Ok(res)
}

/// `GET /api/auth/me`
pub async fn me(AuthUser(user): AuthUser) -> Json<Value> {
    Json(me_json(&user))
}

#[derive(Deserialize)]
pub struct SetupBody {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub password: String,
    pub title: Option<String>,
    /// The one-time code from the server's start-up log (not needed in dev mode).
    #[serde(default)]
    pub setup_code: String,
    /// Any of the campaign fields (`name`, `candidate_name`, `office`, `state`, `district`, `election_date`,
    /// `timezone`, `committee_name`, `donate_url`, `paid_for_by`, `goal_cents`, ...).
    #[serde(default)]
    pub campaign: Value,
}

/// `POST /api/auth/setup`: only while nobody has an account. Creates the owner and the campaign basics, signs in.
pub async fn setup(
    State(state): State<AppState>,
    meta: ClientMeta,
    Json(b): Json<SetupBody>,
) -> Result<Response> {
    let email = clean_email(&b.email)?;
    let name = clean_name(&b.name)?;
    check_password(&b.password)?;
    let campaign_patch = if b.campaign.is_null() {
        Vec::new()
    } else {
        Campaign::validate_patch(&b.campaign)?
    };
    // Cheap check first, so a signed-out browser cannot make the server hash passwords once it is set up.
    if state.db.call(|c| count_users(c)).await? > 0 {
        return Err(already_set_up());
    }
    // A brand-new server is reachable by anyone who finds its address, so creating the owner needs the code the
    // server printed when it started. Wrong codes count like wrong passwords.
    if !state.cfg.dev {
        state.limiter.reserve(meta.ip.as_deref(), "setup-code")?;
        if !setup_code_matches(&state, &b.setup_code) {
            return Err(invalid(if b.setup_code.trim().is_empty() {
                "Please enter the setup code. It is in the server's log, on the line that says to open /setup."
            } else {
                "That setup code is not right. Copy it again from the server's log."
            }));
        }
        state.limiter.succeed(meta.ip.as_deref(), "setup-code");
    }
    let hash = hash_password_async(b.password.clone()).await?;
    let (ip, ua) = (meta.ip.clone(), meta.user_agent.clone());
    let title = b.title.clone();
    let (user, token) = state
        .db
        .tx(move |tx| {
            if count_users(tx)? > 0 {
                return Err(already_set_up());
            }
            let user = insert_user(
                tx,
                NewUser {
                    email,
                    name,
                    role: Some(Role::Owner),
                    title,
                    tone: Some("sky".into()),
                    password_hash: Some(hash),
                    simple_view: Some(false),
                    created_by: None,
                },
            )?;
            let token = create_session(tx, &user.id, ua.as_deref(), ip.as_deref())?;
            Ok((user, token))
        })
        .await?;
    if !campaign_patch.is_empty() {
        state
            .settings
            .set_many(campaign_patch, Some(&user.id))
            .await?;
    }
    audit::log(
        &state,
        Some(&user),
        "team.setup.done",
        &format!("{} set up Campaign HQ", user.first_name()),
        Some(("user", &user.id)),
        json!({}),
    )
    .await?;
    Ok(signed_in(&state, &token, me_json(&user)))
}

fn already_set_up() -> AppError {
    AppError::Conflict("This campaign is already set up. Please sign in.".into())
}

/// `GET /api/auth/invite/:token`: what the invite page shows before the person picks a password.
pub async fn invite_info(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Result<Json<Value>> {
    let inv = state
        .db
        .call(move |c| find_invite(c, &token, "invite", time::now_utc()))
        .await?
        .ok_or_else(expired_invite)?;
    Ok(Json(json!({
        "email": inv.email,
        "name": inv.name,
        "role": inv.role,
        "expires_at": inv.expires_at,
    })))
}

fn expired_invite() -> AppError {
    AppError::NotFound(
        "This invite has expired or was already used. Please ask the person who invited you for a new one."
            .into(),
    )
}

#[derive(Deserialize)]
pub struct AcceptBody {
    #[serde(default)]
    pub token: String,
    pub name: Option<String>,
    #[serde(default)]
    pub password: String,
}

/// `POST /api/auth/accept-invite` with `{ token, name, password }`: creates the account and signs in.
pub async fn accept_invite(
    State(state): State<AppState>,
    meta: ClientMeta,
    Json(b): Json<AcceptBody>,
) -> Result<Response> {
    check_password(&b.password)?;
    let token = b.token.trim().to_string();
    // Cheap check first (the token is checked again, and used, inside the transaction below).
    let t = token.clone();
    if state
        .db
        .call(move |c| find_invite(c, &t, "invite", time::now_utc()))
        .await?
        .is_none()
    {
        return Err(expired_invite());
    }
    let hash = hash_password_async(b.password.clone()).await?;
    let (ip, ua) = (meta.ip.clone(), meta.user_agent.clone());
    let name = b.name.clone();
    let (user, session, inviter) = state
        .db
        .tx(move |tx| {
            let inv =
                find_invite(tx, &token, "invite", time::now_utc())?.ok_or_else(expired_invite)?;
            if !use_invite(tx, &inv.id)? {
                return Err(expired_invite());
            }
            let name = name
                .filter(|n| !n.trim().is_empty())
                .or(inv.name.clone())
                .unwrap_or_default();
            let user = insert_user(
                tx,
                NewUser {
                    email: inv.email.clone().unwrap_or_default(),
                    name,
                    role: inv.role.or(Some(Role::Staff)),
                    title: None,
                    tone: None,
                    password_hash: Some(hash),
                    simple_view: None,
                    created_by: inv.created_by.clone(),
                },
            )?;
            let session = create_session(tx, &user.id, ua.as_deref(), ip.as_deref())?;
            Ok((user, session, inv.created_by))
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "team.person.joined",
        &format!(
            "{} joined the team as {}",
            user.first_name(),
            article(user.role)
        ),
        Some(("user", &user.id)),
        json!({ "invited_by": inviter }),
    )
    .await?;
    Ok(signed_in(&state, &session, me_json(&user)))
}

fn article(r: Role) -> String {
    match r {
        Role::Owner | Role::Admin => format!("an {}", r.as_str()),
        _ => format!("a {}", r.as_str()),
    }
}

#[derive(Deserialize)]
pub struct PasswordBody {
    pub current_password: Option<String>,
    #[serde(default)]
    pub new_password: String,
}

/// `POST /api/auth/password` with `{ current_password, new_password }`. Signs out every other browser.
pub async fn change_password(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: axum::http::HeaderMap,
    Json(b): Json<PasswordBody>,
) -> Result<Json<Value>> {
    check_password(&b.new_password)?;
    let uid = user.id.clone();
    let current_hash: Option<String> = state
        .db
        .call(move |c| {
            Ok(c.query_row(
                "SELECT password_hash FROM users WHERE id = ?1",
                [&uid],
                |r| r.get(0),
            )?)
        })
        .await?;
    if let Some(h) = current_hash {
        let given = b.current_password.clone().unwrap_or_default();
        if !verify_password_async(given, h).await? {
            return Err(invalid("Your current password is not right."));
        }
    }
    let hash = hash_password_async(b.new_password.clone()).await?;
    let uid = user.id.clone();
    let keep = cookie_token(&headers).map(|t| ids::sha256_hex(&t));
    state
        .db
        .tx(move |tx| {
            tx.execute(
                "UPDATE users SET password_hash = ?2 WHERE id = ?1",
                rusqlite::params![uid, hash],
            )?;
            tx.execute(
                "DELETE FROM sessions WHERE user_id = ?1 AND token_hash IS NOT ?2",
                rusqlite::params![uid, keep],
            )?;
            Ok(())
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "team.password.changed",
        &format!("{} changed their password", user.first_name()),
        Some(("user", &user.id)),
        json!({}),
    )
    .await?;
    Ok(Json(json!({ "ok": true })))
}

fn link_expired() -> Response {
    plain_response(
        StatusCode::GONE,
        "This sign-in link has expired",
        "Each sign-in link works once and only for a day. Please ask a teammate for a new link, or sign in with your password.",
    )
}

/// `GET /auth/link/:token`: a one-time sign-in link. It only shows a "Sign in" button: apps that preview links
/// (mail, chat) open addresses on their own, and must not use the link up. The button posts back to the same address.
pub async fn login_link(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Result<Response> {
    let t = token.clone();
    let found = state
        .db
        .call(move |c| find_invite(c, &t, "login_link", time::now_utc()))
        .await?;
    let Some(inv) = found else {
        return Ok(link_expired());
    };
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    };
    let who = inv
        .name
        .as_deref()
        .map(|n| format!(" as {}", esc(n)))
        .unwrap_or_default();
    let action = format!("/auth/link/{}", urlencoding::encode(&token));
    let page = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"referrer\" content=\"same-origin\"><title>Sign in to Campaign HQ</title></head><body style=\"font-family:-apple-system,system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1d1d1f;line-height:1.5\"><h1 style=\"font-size:1.6rem\">Sign in to Campaign HQ</h1><p>This link signs you in{who}. It works once.</p><form method=\"post\" action=\"{action}\"><button type=\"submit\" style=\"font:inherit;font-weight:600;padding:.7rem 1.4rem;border:0;border-radius:999px;background:#0a84ff;color:#fff;cursor:pointer\">Sign in</button></form></body></html>",
        action = esc(&action)
    );
    let mut res = (StatusCode::OK, Html(page)).into_response();
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        ),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    // `same-origin`, not `no-referrer`: with `no-referrer` the browser sends `Origin: null` on the button's own POST,
    // which looks like a form on another site. The address (with its token) still never goes to another site.
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("same-origin"),
    );
    Ok(res)
}

/// True when a request came from a page on another site (`Sec-Fetch-Site: cross-site` or `same-site`, or an `Origin`
/// that is not this server). A browser that says `Sec-Fetch-Site: same-origin` is believed even when its `Origin` is
/// `null` (a page with a strict referrer policy sends that for its own forms).
pub fn cross_site(headers: &axum::http::HeaderMap) -> bool {
    let get = |n: &str| headers.get(n).and_then(|v| v.to_str().ok()).map(str::to_string);
    match get("sec-fetch-site").as_deref() {
        Some("cross-site") | Some("same-site") => return true,
        Some("same-origin") => return false,
        _ => {}
    }
    match (get("origin"), get("host")) {
        (Some(o), _) if o == "null" => true,
        (Some(o), Some(h)) => {
            let host = o.split_once("://").map(|(_, rest)| rest).unwrap_or(&o);
            !host.eq_ignore_ascii_case(&h)
        }
        _ => false,
    }
}

/// `POST /auth/link/:token`: uses the one-time link, signs the browser in and goes to the app.
pub async fn login_link_use(
    State(state): State<AppState>,
    meta: ClientMeta,
    headers: axum::http::HeaderMap,
    Path(token): Path<String>,
) -> Result<Response> {
    // Only the page's own button may use the link: a form on another site could otherwise sign this browser into
    // somebody else's account.
    if cross_site(&headers) {
        return Ok(plain_response(
            StatusCode::FORBIDDEN,
            "Open the link directly",
            "This sign-in link has to be opened from the message it came in. Copy it into the address bar and try again.",
        ));
    }
    let (ip, ua) = (meta.ip.clone(), meta.user_agent.clone());
    let found = state
        .db
        .tx(move |tx| {
            let Some(inv) = find_invite(tx, &token, "login_link", time::now_utc())? else {
                return Ok(None);
            };
            let Some(uid) = inv.user_id.clone() else {
                return Ok(None);
            };
            let active: Option<String> = tx
                .query_row(
                    "SELECT id FROM users WHERE id = ?1 AND disabled_at IS NULL",
                    [&uid],
                    |r| r.get(0),
                )
                .optional()?;
            if active.is_none() || !use_invite(tx, &inv.id)? {
                return Ok(None);
            }
            Ok(Some(create_session(
                tx,
                &uid,
                ua.as_deref(),
                ip.as_deref(),
            )?))
        })
        .await?;
    match found {
        Some(session) => {
            let mut res = Redirect::to("/").into_response();
            res.headers_mut().append(
                header::SET_COOKIE,
                session_cookie(&session, state.cfg.https()),
            );
            res.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            Ok(res)
        }
        None => Ok(link_expired()),
    }
}

/// A tiny page as a full answer, with its own Content-Security-Policy (its styles are inline).
pub fn plain_response(status: StatusCode, title: &str, body: &str) -> Response {
    let mut res = (status, Html(plain_page(title, body))).into_response();
    res.headers_mut().insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"),
    );
    res
}

/// A tiny page for the few places the server answers a browser directly.
pub fn plain_page(title: &str, body: &str) -> String {
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    };
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{t}</title></head><body style=\"font-family:-apple-system,system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1d1d1f;line-height:1.5\"><h1 style=\"font-size:1.6rem\">{t}</h1><p>{b}</p><p><a href=\"/\">Go to Campaign HQ</a></p></body></html>",
        t = esc(title),
        b = esc(body)
    )
}

// ----- bootstrap and shared settings ------------------------------------------------------------------------------

/// The person's appearance choices (stored per person as `appearance.<user id>`).
pub async fn appearance_for(state: &AppState, user: &User) -> Result<Value> {
    let stored: Option<Value> = state
        .settings
        .get(&format!("appearance.{}", user.id))
        .await?;
    let mut out = json!({
        "theme": "auto",
        "text_size": "default",
        "reduce_motion": false,
        "reduce_transparency": false,
    });
    if let Some(Value::Object(m)) = stored {
        for (k, v) in m {
            out[&k] = v;
        }
    }
    out["simple_view"] = Value::Bool(user.simple_view);
    Ok(out)
}

/// `GET /api/bootstrap`: everything the screens need to start.
pub async fn bootstrap(
    State(state): State<AppState>,
    MaybeUser(user): MaybeUser,
) -> Result<Response> {
    let Some(user) = user else {
        let n = state.db.call(|c| count_users(c)).await?;
        if n == 0 {
            return Ok(
                Json(json!({ "setup_needed": true, "setup_code_required": !state.cfg.dev, "version": state.cfg.version }))
                    .into_response(),
            );
        }
        return Err(AppError::Unauthorized);
    };
    let campaign = Campaign::load(&state).await?;
    let sample_data: bool = state.settings.get_or("campaign.sample_data", false).await?;
    let appearance = appearance_for(&state, &user).await?;
    let online = presence::online(&state);
    let people_online = state
        .db
        .call(move |c| {
            let users = list_users(c)?;
            Ok(users
                .into_iter()
                .filter(|u| online.contains(&u.id))
                .map(|u| json!({ "id": u.id, "name": u.name, "role": u.role, "title": u.title, "tone": u.tone }))
                .collect::<Vec<_>>())
        })
        .await?;
    let setup_needed = campaign.name.trim().is_empty();
    // True while the campaign still has the made-up name a new copy starts with, so the screens can ask for the real one.
    let stand_in = !sample_data && campaign.candidate_name == "Jane Doe";
    let mut shown = serde_json::to_value(&campaign)?;
    shown["stand_in_name"] = Value::Bool(stand_in);
    // The same for the owner's account, which a new copy also starts with a made-up name.
    let stand_in_you = !sample_data && user.email == "owner@example.org" && user.name == "Morgan Lee";
    shown["stand_in_your_name"] = Value::Bool(stand_in_you);
    Ok(Json(json!({
        "user": user,
        "perms": user.perms(),
        "campaign": shown,
        "appearance": appearance,
        "sample_data": sample_data,
        "setup_needed": setup_needed,
        "version": state.cfg.version,
        "people_online": people_online,
    }))
    .into_response())
}

/// `GET /api/settings/campaign`
pub async fn get_campaign(
    State(state): State<AppState>,
    AuthUser(_): AuthUser,
) -> Result<Json<Value>> {
    let c = Campaign::load(&state).await?;
    let sample: bool = state.settings.get_or("campaign.sample_data", false).await?;
    let mut v = serde_json::to_value(c)?;
    v["sample_data"] = Value::Bool(sample);
    Ok(Json(v))
}

/// `PATCH /api/settings/campaign` with any campaign fields (ManageSettings).
pub async fn patch_campaign(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(patch): Json<Value>,
) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let pairs = Campaign::validate_patch(&patch)?;
    if pairs.is_empty() {
        return Err(bad("Nothing to change."));
    }
    let fields: Vec<String> = pairs
        .iter()
        .map(|(k, _)| k.trim_start_matches("campaign.").replace('_', " "))
        .collect();
    let before = Campaign::load(&state).await?.candidate_name;
    state.settings.set_many(pairs, Some(&user.id)).await?;
    // The account the program made for the candidate follows the candidate's name.
    let after = Campaign::load(&state).await?.candidate_name;
    if after != before && !after.trim().is_empty() {
        state
            .db
            .call(move |c| {
                c.execute(
                    "UPDATE users SET name = ?1 WHERE email = 'candidate@example.org' AND (name = ?2 OR name = 'Jane Doe')",
                    rusqlite::params![after.trim(), before.trim()],
                )?;
                Ok(())
            })
            .await?;
    }
    audit::log(
        &state,
        Some(&user),
        "settings.campaign.changed",
        &format!(
            "{} updated the campaign {}",
            user.first_name(),
            join_words(&fields)
        ),
        None,
        json!({ "fields": fields }),
    )
    .await?;
    get_campaign(State(state), AuthUser(user)).await
}

fn join_words(list: &[String]) -> String {
    match list.len() {
        0 => String::new(),
        1 => list[0].clone(),
        2 => format!("{} and {}", list[0], list[1]),
        _ => format!(
            "{} and {}",
            list[..list.len() - 1].join(", "),
            list[list.len() - 1]
        ),
    }
}

/// `GET /api/settings/appearance`
pub async fn get_appearance(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> Result<Json<Value>> {
    Ok(Json(appearance_for(&state, &user).await?))
}

/// `PATCH /api/settings/appearance` with any of `theme` (light | ocean | sunset | flag | gray, or auto | dark from older versions; "system" also means auto), `text_size`
/// (small | default | large | larger | largest), `reduce_motion`, `reduce_transparency`, `simple_view`. Applies to the
/// signed-in person.
pub async fn patch_appearance(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(patch): Json<Value>,
) -> Result<Json<Value>> {
    let obj = patch
        .as_object()
        .ok_or_else(|| invalid("Please send your choices as a form."))?;
    let key = format!("appearance.{}", user.id);
    let mut stored: Map<String, Value> = state
        .settings
        .get::<Map<String, Value>>(&key)
        .await?
        .unwrap_or_default();
    let mut simple: Option<bool> = None;
    for (k, v) in obj {
        match k.as_str() {
            "theme" => {
                let s = match v.as_str().unwrap_or("") {
                    // "system" is accepted too and means the same as "auto": follow this device.
                    "auto" | "system" => "auto",
                    "light" => "light",
                    "dark" => "dark",
                    "gray" => "gray",
                    "ocean" => "ocean",
                    "sunset" => "sunset",
                    "flag" => "flag",
                    _ => {
                        return Err(invalid(
                            "Please pick a look from the list.",
                        ))
                    }
                };
                stored.insert(k.clone(), Value::from(s));
            }
            "text_size" => {
                let s = v.as_str().unwrap_or("");
                if !matches!(s, "small" | "default" | "large" | "larger" | "largest") {
                    return Err(invalid("Please pick a text size from the list."));
                }
                stored.insert(k.clone(), Value::from(s));
            }
            "reduce_motion" | "reduce_transparency" => {
                let b = v
                    .as_bool()
                    .ok_or_else(|| invalid("Please switch it on or off."))?;
                stored.insert(k.clone(), Value::Bool(b));
            }
            "simple_view" => {
                simple = Some(
                    v.as_bool()
                        .ok_or_else(|| invalid("Please switch the simple view on or off."))?,
                );
            }
            _ => {}
        }
    }
    state.settings.set(&key, &stored, Some(&user.id)).await?;
    let mut user = user;
    if let Some(s) = simple {
        let uid = user.id.clone();
        state
            .db
            .call(move |c| {
                c.execute(
                    "UPDATE users SET simple_view = ?2 WHERE id = ?1",
                    rusqlite::params![uid, s as i64],
                )?;
                Ok(())
            })
            .await?;
        user.simple_view = s;
    }
    Ok(Json(appearance_for(&state, &user).await?))
}
