//! Who is asking: people, roles, permissions, sessions, passwords, invites and one-time sign-in links.
//!
//! Sign-in is a session cookie (`hq_session`, HttpOnly, SameSite=Lax, Secure on https, 90 days, renewed on use).
//! Only a SHA-256 of the cookie value is stored. Passwords are hashed with Argon2id.

pub mod presence;
pub mod ratelimit;
pub mod routes;

use std::fmt;
use std::str::FromStr;

use argon2::password_hash::{
    rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString,
};
use argon2::Argon2;
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, HeaderValue};
use chrono::Duration;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{forbidden, internal, invalid, AppError, Result};
use crate::ids;
use crate::state::AppState;
use crate::time;

pub const COOKIE: &str = "hq_session";
pub const SESSION_DAYS: i64 = 90;
/// A session is renewed (expiry pushed out, cookie sent again) at most this often.
pub const RENEW_AFTER_MINUTES: i64 = 60;
pub const INVITE_DAYS: i64 = 7;
pub const LOGIN_LINK_HOURS: i64 = 24;
pub const MIN_PASSWORD: usize = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Owner,
    Admin,
    Staff,
    Candidate,
    Viewer,
}

impl Role {
    pub const ALL: [Role; 5] = [
        Role::Owner,
        Role::Admin,
        Role::Staff,
        Role::Candidate,
        Role::Viewer,
    ];

    pub fn as_str(&self) -> &'static str {
        match self {
            Role::Owner => "owner",
            Role::Admin => "admin",
            Role::Staff => "staff",
            Role::Candidate => "candidate",
            Role::Viewer => "viewer",
        }
    }

    /// "Owner", "Admin", ... for sentences.
    pub fn label(&self) -> &'static str {
        match self {
            Role::Owner => "Owner",
            Role::Admin => "Admin",
            Role::Staff => "Staff",
            Role::Candidate => "Candidate",
            Role::Viewer => "Viewer",
        }
    }

    /// The permission table in ARCHITECTURE.md.
    pub fn can(&self, p: Perm) -> bool {
        use Perm::*;
        use Role::*;
        match p {
            ViewMoney => true,
            ViewDonors | UseCallTime | ViewInbox | ReplyInbox | EditSchedule | UseTeam | UseAi => {
                *self != Viewer
            }
            ExportData | ManagePeople | ManageConnections | ManageSettings => {
                matches!(self, Owner | Admin)
            }
            EditFundraising | EditFinance | EditAutomations | SendBroadcasts => {
                matches!(self, Owner | Admin | Staff)
            }
            Approve => matches!(self, Owner | Admin | Candidate),
        }
    }

    pub fn perms(&self) -> Vec<Perm> {
        Perm::ALL.iter().copied().filter(|p| self.can(*p)).collect()
    }
}

impl fmt::Display for Role {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for Role {
    type Err = AppError;
    fn from_str(s: &str) -> Result<Role> {
        match s.trim().to_ascii_lowercase().as_str() {
            "owner" => Ok(Role::Owner),
            "admin" => Ok(Role::Admin),
            "staff" => Ok(Role::Staff),
            "candidate" => Ok(Role::Candidate),
            "viewer" => Ok(Role::Viewer),
            _ => Err(invalid(
                "Please pick a role: owner, admin, staff, candidate or viewer.",
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Perm {
    ViewMoney,
    ViewDonors,
    ExportData,
    EditFundraising,
    UseCallTime,
    EditFinance,
    ViewInbox,
    ReplyInbox,
    EditAutomations,
    SendBroadcasts,
    Approve,
    EditSchedule,
    UseTeam,
    UseAi,
    ManagePeople,
    ManageConnections,
    ManageSettings,
}

impl Perm {
    pub const ALL: [Perm; 17] = [
        Perm::ViewMoney,
        Perm::ViewDonors,
        Perm::ExportData,
        Perm::EditFundraising,
        Perm::UseCallTime,
        Perm::EditFinance,
        Perm::ViewInbox,
        Perm::ReplyInbox,
        Perm::EditAutomations,
        Perm::SendBroadcasts,
        Perm::Approve,
        Perm::EditSchedule,
        Perm::UseTeam,
        Perm::UseAi,
        Perm::ManagePeople,
        Perm::ManageConnections,
        Perm::ManageSettings,
    ];

    /// The snake_case name used in `/api/bootstrap` (`view_money`, ...).
    pub fn as_str(&self) -> &'static str {
        match self {
            Perm::ViewMoney => "view_money",
            Perm::ViewDonors => "view_donors",
            Perm::ExportData => "export_data",
            Perm::EditFundraising => "edit_fundraising",
            Perm::UseCallTime => "use_call_time",
            Perm::EditFinance => "edit_finance",
            Perm::ViewInbox => "view_inbox",
            Perm::ReplyInbox => "reply_inbox",
            Perm::EditAutomations => "edit_automations",
            Perm::SendBroadcasts => "send_broadcasts",
            Perm::Approve => "approve",
            Perm::EditSchedule => "edit_schedule",
            Perm::UseTeam => "use_team",
            Perm::UseAi => "use_ai",
            Perm::ManagePeople => "manage_people",
            Perm::ManageConnections => "manage_connections",
            Perm::ManageSettings => "manage_settings",
        }
    }

    /// What a person without it is told.
    fn refusal(&self) -> &'static str {
        match self {
            Perm::ViewMoney => "You do not have access to the money numbers.",
            Perm::ViewDonors => "You do not have access to donor names and contact details.",
            Perm::ExportData => "Only an owner or admin can export data.",
            Perm::EditFundraising => "You can look at fundraising but not change it.",
            Perm::UseCallTime => "You do not have access to call time.",
            Perm::EditFinance => "You can look at the finances but not change them.",
            Perm::ViewInbox => "You do not have access to the inbox.",
            Perm::ReplyInbox => "You can read the inbox but not reply.",
            Perm::EditAutomations => "You can look at automations but not change them.",
            Perm::SendBroadcasts => "You are not allowed to send broadcasts.",
            Perm::Approve => "Only an owner, an admin or the candidate can approve this.",
            Perm::EditSchedule => "You can look at the schedule but not change it.",
            Perm::UseTeam => "You do not have access to the team tools.",
            Perm::UseAi => "You do not have access to the assistant.",
            Perm::ManagePeople => "Only an owner or admin can manage people.",
            Perm::ManageConnections => "Only an owner or admin can manage connections.",
            Perm::ManageSettings => "Only an owner or admin can change settings.",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct User {
    pub id: String,
    pub email: String,
    pub name: String,
    pub role: Role,
    pub title: Option<String>,
    pub tone: String,
    pub simple_view: bool,
}

impl User {
    pub fn can(&self, p: Perm) -> bool {
        self.role.can(p)
    }

    /// `user.need(Perm::EditFinance)?` gives a 403 with a plain message when not allowed.
    pub fn need(&self, p: Perm) -> Result<()> {
        if self.can(p) {
            Ok(())
        } else {
            Err(forbidden(p.refusal()))
        }
    }

    pub fn first_name(&self) -> &str {
        self.name.split_whitespace().next().unwrap_or(&self.name)
    }

    pub fn perms(&self) -> Vec<&'static str> {
        self.role.perms().iter().map(|p| p.as_str()).collect()
    }

    pub(crate) fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<User> {
        let role: String = r.get("role")?;
        Ok(User {
            id: r.get("id")?,
            email: r.get("email")?,
            name: r.get("name")?,
            role: role.parse().unwrap_or(Role::Viewer),
            title: r.get("title")?,
            tone: r.get("tone")?,
            simple_view: r.get::<_, i64>("simple_view")? != 0,
        })
    }
}

const USER_COLS: &str = "id, email, name, role, title, tone, simple_view";

/// A person by id (disabled people included; check `is_active` when it matters).
pub fn get_user(c: &Connection, id: &str) -> Result<Option<User>> {
    Ok(c.query_row(
        &format!("SELECT {USER_COLS} FROM users WHERE id = ?1"),
        [id],
        User::from_row,
    )
    .optional()?)
}

/// An active person by email.
pub fn user_by_email(c: &Connection, email: &str) -> Result<Option<User>> {
    Ok(c.query_row(
        &format!("SELECT {USER_COLS} FROM users WHERE email = ?1 AND disabled_at IS NULL"),
        [email.trim()],
        User::from_row,
    )
    .optional()?)
}

/// Every active person, owners first.
pub fn list_users(c: &Connection) -> Result<Vec<User>> {
    let mut st = c.prepare(&format!(
        "SELECT {USER_COLS} FROM users WHERE disabled_at IS NULL
         ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'candidate' THEN 2
                  WHEN 'staff' THEN 3 ELSE 4 END, name"
    ))?;
    let out = st
        .query_map([], User::from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(out)
}

pub fn count_users(c: &Connection) -> Result<i64> {
    Ok(c.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))?)
}

/// Details for a new person.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct NewUser {
    pub email: String,
    pub name: String,
    pub role: Option<Role>,
    pub title: Option<String>,
    pub tone: Option<String>,
    /// Already hashed with [`hash_password`], or `None` for a person who signs in with links only.
    pub password_hash: Option<String>,
    pub simple_view: Option<bool>,
    pub created_by: Option<String>,
}

/// Checks an email address enough to catch typing mistakes.
pub fn clean_email(email: &str) -> Result<String> {
    let e = email.trim().to_string();
    let ok = e.len() <= 254
        && e.split_once('@')
            .map(|(a, b)| {
                !a.is_empty() && b.contains('.') && !b.starts_with('.') && !b.ends_with('.')
            })
            .unwrap_or(false)
        && !e.chars().any(|c| c.is_whitespace() || c == '<' || c == '>');
    if ok {
        Ok(e)
    } else {
        Err(invalid(
            "Please enter a full email address, like name@example.org.",
        ))
    }
}

pub fn clean_name(name: &str) -> Result<String> {
    let n = name.trim();
    if n.is_empty() {
        return Err(invalid("Please enter a name."));
    }
    if n.chars().count() > 80 {
        return Err(invalid("Please keep the name under 80 characters."));
    }
    Ok(n.to_string())
}

/// Adds a person. A role is required for anyone but the first owner; candidates start in the simple view.
pub fn insert_user(c: &Connection, u: NewUser) -> Result<User> {
    let email = clean_email(&u.email)?;
    let name = clean_name(&u.name)?;
    let role = u.role.unwrap_or(Role::Staff);
    if user_by_email(c, &email)?.is_some()
        || c.query_row("SELECT 1 FROM users WHERE email = ?1", [&email], |_| Ok(()))
            .optional()?
            .is_some()
    {
        return Err(AppError::Conflict(
            "Someone with that email already has an account.".into(),
        ));
    }
    let id = ids::new_id("usr");
    let tone = u.tone.unwrap_or_else(|| "sky".into());
    let simple = u.simple_view.unwrap_or(role == Role::Candidate);
    c.execute(
        "INSERT INTO users (id, email, name, role, title, tone, password_hash, simple_view, created_at, created_by)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        rusqlite::params![
            id,
            email,
            name,
            role.as_str(),
            u.title,
            tone,
            u.password_hash,
            simple as i64,
            time::now(),
            u.created_by
        ],
    )?;
    get_user(c, &id)?.ok_or_else(|| internal("user vanished after insert"))
}

// ----- passwords -------------------------------------------------------------------------------------------------

/// Checks a new password: at least 8 characters, at most 200.
pub fn check_password(pw: &str) -> Result<()> {
    let n = pw.chars().count();
    if n < MIN_PASSWORD {
        return Err(invalid(format!(
            "Please use a password with at least {MIN_PASSWORD} characters."
        )));
    }
    if n > 200 {
        return Err(invalid(
            "Please use a password shorter than 200 characters.",
        ));
    }
    Ok(())
}

/// Argon2id hash (PHC string). Slow on purpose: call it on a blocking thread (or use [`hash_password_async`]).
pub fn hash_password(pw: &str) -> Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| internal(format!("password hashing failed: {e}")))
}

pub fn verify_password(pw: &str, hash: &str) -> bool {
    match PasswordHash::new(hash) {
        Ok(parsed) => Argon2::default()
            .verify_password(pw.as_bytes(), &parsed)
            .is_ok(),
        Err(_) => false,
    }
}

/// How many password hashes may run at once. Each Argon2 check holds about 19 MB, so without a cap a burst of
/// signed-out sign-ins could use more memory than a small server has.
const HASH_PERMITS: usize = 2;
/// How long a password check waits for a free slot before the caller is told the server is busy.
const HASH_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

fn hash_slots() -> &'static tokio::sync::Semaphore {
    static SLOTS: std::sync::OnceLock<tokio::sync::Semaphore> = std::sync::OnceLock::new();
    SLOTS.get_or_init(|| tokio::sync::Semaphore::new(HASH_PERMITS))
}

/// The message when every hashing slot is busy.
pub const BUSY: &str = "The server is busy, please try again in a moment.";

async fn hash_slot() -> Result<tokio::sync::SemaphorePermit<'static>> {
    match tokio::time::timeout(HASH_WAIT, hash_slots().acquire()).await {
        Ok(Ok(permit)) => Ok(permit),
        _ => Err(AppError::TooMany(BUSY.into())),
    }
}

pub async fn hash_password_async(pw: String) -> Result<String> {
    let _slot = hash_slot().await?;
    tokio::task::spawn_blocking(move || hash_password(&pw)).await?
}

/// Checks a password on a blocking thread, at most [`HASH_PERMITS`] at a time. `Err` only when the server is busy.
pub async fn verify_password_async(pw: String, hash: String) -> Result<bool> {
    let _slot = hash_slot().await?;
    Ok(tokio::task::spawn_blocking(move || verify_password(&pw, &hash))
        .await
        .unwrap_or(false))
}

// ----- first-run setup code ------------------------------------------------------------------------------------

/// The one-time setup code: `HQ_SETUP_CODE` when set, else 10 random letters and digits (no look-alikes).
pub fn new_setup_code() -> String {
    if let Ok(c) = std::env::var("HQ_SETUP_CODE") {
        let c = normalize_setup_code(&c);
        if c.len() >= 6 {
            return c;
        }
    }
    use rand::Rng;
    const ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    let mut rng = rand::rng();
    (0..10)
        .map(|_| ALPHABET[rng.random_range(0..ALPHABET.len())] as char)
        .collect()
}

/// Upper case, spaces and dashes taken out, so "abcd-efgh" and "ABCD EFGH" both work.
pub fn normalize_setup_code(c: &str) -> String {
    c.chars()
        .filter(|ch| !ch.is_whitespace() && *ch != '-')
        .flat_map(|ch| ch.to_uppercase())
        .take(64)
        .collect()
}

/// The code this server's first-run setup needs (tests and the start-up log read it).
pub fn setup_code(state: &AppState) -> &str {
    &state.setup_code
}

/// Compares the typed code with the real one in constant time.
pub fn setup_code_matches(state: &AppState, given: &str) -> bool {
    let a = crate::ids::sha256_hex(&normalize_setup_code(given));
    let b = crate::ids::sha256_hex(&state.setup_code);
    a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ----- sessions --------------------------------------------------------------------------------------------------

/// Starts a session and returns the cookie value (the only time the raw token exists).
pub fn create_session(
    c: &Connection,
    user_id: &str,
    user_agent: Option<&str>,
    ip: Option<&str>,
) -> Result<String> {
    let token = ids::token();
    let now = time::now_utc();
    c.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_used_at, user_agent, ip)
         VALUES (?1, ?2, ?3, ?4, ?3, ?5, ?6)",
        rusqlite::params![
            ids::sha256_hex(&token),
            user_id,
            time::fmt(now),
            time::fmt(now + Duration::days(SESSION_DAYS)),
            user_agent.map(|s| s.chars().take(300).collect::<String>()),
            ip
        ],
    )?;
    Ok(token)
}

pub fn delete_session(c: &Connection, token: &str) -> Result<()> {
    c.execute(
        "DELETE FROM sessions WHERE token_hash = ?1",
        [ids::sha256_hex(token)],
    )?;
    Ok(())
}

/// Signs a person out everywhere (e.g. after a password change or when they are removed).
pub fn delete_sessions_for(c: &Connection, user_id: &str) -> Result<usize> {
    Ok(c.execute("DELETE FROM sessions WHERE user_id = ?1", [user_id])?)
}

/// The person behind a cookie value, and whether the session was renewed just now (send the cookie again).
pub fn session_user(
    c: &Connection,
    token: &str,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<Option<(User, bool)>> {
    let hash = ids::sha256_hex(token);
    let found = c
        .query_row(
            "SELECT u.id, u.email, u.name, u.role, u.title, u.tone, u.simple_view,
                        s.expires_at AS s_expires, s.last_used_at AS s_used
                 FROM sessions s JOIN users u ON u.id = s.user_id
                 WHERE s.token_hash = ?1 AND u.disabled_at IS NULL",
            [&hash],
            |r| {
                Ok((
                    User::from_row(r)?,
                    r.get::<_, String>("s_expires")?,
                    r.get::<_, Option<String>>("s_used")?,
                ))
            },
        )
        .optional()?;
    let Some((user, expires, used)) = found else {
        return Ok(None);
    };
    let expired = time::parse(&expires).map(|e| e <= now).unwrap_or(true);
    if expired {
        c.execute("DELETE FROM sessions WHERE token_hash = ?1", [&hash])?;
        return Ok(None);
    }
    let stale = used
        .and_then(|u| time::parse(&u))
        .map(|u| now - u >= Duration::minutes(RENEW_AFTER_MINUTES))
        .unwrap_or(true);
    if stale {
        c.execute(
            "UPDATE sessions SET last_used_at = ?2, expires_at = ?3 WHERE token_hash = ?1",
            rusqlite::params![
                hash,
                time::fmt(now),
                time::fmt(now + Duration::days(SESSION_DAYS))
            ],
        )?;
    }
    Ok(Some((user, stale)))
}

/// The `Set-Cookie` value that signs a browser in.
pub fn session_cookie(token: &str, secure: bool) -> HeaderValue {
    let v = format!(
        "{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}{}",
        SESSION_DAYS * 86400,
        if secure { "; Secure" } else { "" }
    );
    HeaderValue::from_str(&v).unwrap_or_else(|_| HeaderValue::from_static(""))
}

/// The `Set-Cookie` value that signs a browser out.
pub fn clear_cookie(secure: bool) -> HeaderValue {
    let v = format!(
        "{COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{}",
        if secure { "; Secure" } else { "" }
    );
    HeaderValue::from_str(&v).unwrap_or_else(|_| HeaderValue::from_static(""))
}

/// Reads the session cookie from request headers.
pub fn cookie_token(headers: &HeaderMap) -> Option<String> {
    for v in headers.get_all(header::COOKIE) {
        let Ok(s) = v.to_str() else { continue };
        for part in s.split(';') {
            if let Some((k, val)) = part.trim().split_once('=') {
                if k.trim() == COOKIE && !val.trim().is_empty() {
                    return Some(val.trim().to_string());
                }
            }
        }
    }
    None
}

/// The signed-in person, put on the request by the session middleware.
#[derive(Clone, Debug)]
pub(crate) struct SessionInfo {
    pub user: User,
}

/// Axum extractor: the signed-in person, or 401.
#[derive(Clone, Debug)]
pub struct AuthUser(pub User);

/// Axum extractor: the signed-in person, if any.
#[derive(Clone, Debug)]
pub struct MaybeUser(pub Option<User>);

async fn user_from_parts(parts: &Parts, state: &AppState) -> Result<Option<User>> {
    if let Some(info) = parts.extensions.get::<SessionInfo>() {
        return Ok(Some(info.user.clone()));
    }
    let Some(token) = cookie_token(&parts.headers) else {
        return Ok(None);
    };
    let found = state
        .db
        .call(move |c| session_user(c, &token, time::now_utc()))
        .await?;
    Ok(found.map(|(u, _)| u))
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;
    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self> {
        match user_from_parts(parts, state).await? {
            Some(u) => Ok(AuthUser(u)),
            None => Err(AppError::Unauthorized),
        }
    }
}

impl FromRequestParts<AppState> for MaybeUser {
    type Rejection = AppError;
    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self> {
        Ok(MaybeUser(user_from_parts(parts, state).await?))
    }
}

// ----- invites and one-time sign-in links -------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize)]
pub struct Invite {
    pub id: String,
    pub kind: String,
    pub email: Option<String>,
    pub name: Option<String>,
    pub role: Option<Role>,
    pub user_id: Option<String>,
    pub created_by: Option<String>,
    pub created_at: String,
    pub expires_at: String,
    pub used_at: Option<String>,
}

impl Invite {
    fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Invite> {
        let role: Option<String> = r.get("role")?;
        Ok(Invite {
            id: r.get("id")?,
            kind: r.get("kind")?,
            email: r.get("email")?,
            name: r.get("name")?,
            role: role.and_then(|s| s.parse().ok()),
            user_id: r.get("user_id")?,
            created_by: r.get("created_by")?,
            created_at: r.get("created_at")?,
            expires_at: r.get("expires_at")?,
            used_at: r.get("used_at")?,
        })
    }
}

/// A new invite and the secret token for its address (`/invite/<token>`). The token is not stored.
#[derive(Clone, Debug, Serialize)]
pub struct IssuedInvite {
    pub invite: Invite,
    pub token: String,
    pub url: String,
}

/// Invites a new person by email with a role. Any older unused invite for the same email stops working.
pub fn create_invite(
    c: &Connection,
    cfg: &crate::state::Config,
    email: &str,
    name: Option<&str>,
    role: Role,
    created_by: Option<&str>,
) -> Result<IssuedInvite> {
    let email = clean_email(email)?;
    if c.query_row("SELECT 1 FROM users WHERE email = ?1", [&email], |_| Ok(()))
        .optional()?
        .is_some()
    {
        return Err(AppError::Conflict(
            "Someone with that email already has an account.".into(),
        ));
    }
    if role == Role::Owner {
        return Err(invalid(
            "A new person cannot be invited as an owner. Invite them as an admin.",
        ));
    }
    let now = time::now_utc();
    c.execute(
        "UPDATE invites SET expires_at = ?2 WHERE kind = 'invite' AND email = ?1 AND used_at IS NULL AND expires_at > ?2",
        rusqlite::params![email, time::fmt(now)],
    )?;
    let token = ids::token();
    let id = ids::new_id("inv");
    c.execute(
        "INSERT INTO invites (id, token_hash, kind, email, name, role, created_by, created_at, expires_at)
         VALUES (?1, ?2, 'invite', ?3, ?4, ?5, ?6, ?7, ?8)",
        rusqlite::params![
            id,
            ids::sha256_hex(&token),
            email,
            name.map(|s| s.trim()).filter(|s| !s.is_empty()),
            role.as_str(),
            created_by,
            time::fmt(now),
            time::fmt(now + Duration::days(INVITE_DAYS))
        ],
    )?;
    let invite = c.query_row(
        "SELECT * FROM invites WHERE id = ?1",
        [&id],
        Invite::from_row,
    )?;
    Ok(IssuedInvite {
        invite,
        url: cfg.url(&format!("/invite/{token}")),
        token,
    })
}

/// A one-time sign-in link for someone who already has an account (`/auth/link/<token>`).
pub fn create_login_link(
    c: &Connection,
    cfg: &crate::state::Config,
    user_id: &str,
    created_by: Option<&str>,
    valid_for: Option<Duration>,
) -> Result<IssuedInvite> {
    let user = get_user(c, user_id)?.ok_or_else(|| crate::error::not_found("person"))?;
    let now = time::now_utc();
    let token = ids::token();
    let id = ids::new_id("inv");
    let expires = now + valid_for.unwrap_or_else(|| Duration::hours(LOGIN_LINK_HOURS));
    c.execute(
        "INSERT INTO invites (id, token_hash, kind, email, name, role, user_id, created_by, created_at, expires_at)
         VALUES (?1, ?2, 'login_link', ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        rusqlite::params![
            id,
            ids::sha256_hex(&token),
            user.email,
            user.name,
            user.role.as_str(),
            user.id,
            created_by,
            time::fmt(now),
            time::fmt(expires)
        ],
    )?;
    let invite = c.query_row(
        "SELECT * FROM invites WHERE id = ?1",
        [&id],
        Invite::from_row,
    )?;
    Ok(IssuedInvite {
        invite,
        url: cfg.url(&format!("/auth/link/{token}")),
        token,
    })
}

/// An unused, unexpired invite or link by its token.
pub fn find_invite(
    c: &Connection,
    token: &str,
    kind: &str,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<Option<Invite>> {
    Ok(c.query_row(
        "SELECT * FROM invites WHERE token_hash = ?1 AND kind = ?2 AND used_at IS NULL AND expires_at > ?3",
        rusqlite::params![ids::sha256_hex(token), kind, time::fmt(now)],
        Invite::from_row,
    )
    .optional()?)
}

/// Marks an invite or link used. Returns false when someone else used it first.
pub fn use_invite(c: &Connection, id: &str) -> Result<bool> {
    Ok(c.execute(
        "UPDATE invites SET used_at = ?2 WHERE id = ?1 AND used_at IS NULL",
        rusqlite::params![id, time::now()],
    )? == 1)
}

/// Lists invites that are still waiting to be accepted.
pub fn pending_invites(c: &Connection) -> Result<Vec<Invite>> {
    let mut st = c.prepare(
        "SELECT * FROM invites WHERE kind = 'invite' AND used_at IS NULL AND expires_at > ?1 ORDER BY created_at DESC",
    )?;
    let out = st
        .query_map([time::now()], Invite::from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(out)
}

/// Stops an invite from working.
pub fn revoke_invite(c: &Connection, id: &str) -> Result<bool> {
    Ok(c.execute(
        "UPDATE invites SET expires_at = ?2 WHERE id = ?1 AND used_at IS NULL",
        rusqlite::params![id, time::now()],
    )? == 1)
}

/// True for addresses a reverse proxy in front of the app connects from: this computer, a private network (Docker,
/// Fly.io's private network, a home or office LAN).
pub fn is_proxy_peer(ip: std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip.to_canonical() {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || (v4.octets()[0] == 100 && (v4.octets()[1] & 0xc0) == 64),
        IpAddr::V6(v6) => v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00,
    }
}

/// The client address. When the connection comes from this computer or a private network (a reverse proxy such as
/// Caddy, Fly.io's proxy or Docker's), the visitor's address is read from the proxy's headers: `Fly-Client-IP` when
/// present, else the **last** `X-Forwarded-For` entry (a proxy appends the address it saw, while anything before it
/// was sent by the browser and could be made up). A connection from the public internet is taken as it is.
pub fn client_ip(parts_ext: &axum::http::Extensions, headers: &HeaderMap) -> Option<String> {
    let peer = parts_ext
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|ci| ci.0.ip().to_canonical());
    let parse = |s: &str| s.trim().parse::<std::net::IpAddr>().ok().map(|ip| ip.to_canonical().to_string());
    let fly = headers
        .get("fly-client-ip")
        .and_then(|v| v.to_str().ok())
        .and_then(parse);
    let forwarded = headers
        .get_all("x-forwarded-for")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|s| s.split(','))
        .map(|s| s.trim().to_string())
        .rfind(|s| !s.is_empty())
        .and_then(|s| parse(&s));
    match peer {
        Some(ip) if is_proxy_peer(ip) => fly.or(forwarded).or(Some(ip.to_string())),
        Some(ip) => Some(ip.to_string()),
        None => fly.or(forwarded),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_table() {
        use Perm::*;
        let yes = |r: Role, p: Perm| assert!(r.can(p), "{r} should have {p:?}");
        let no = |r: Role, p: Perm| assert!(!r.can(p), "{r} should not have {p:?}");
        // (perm, owner, admin, staff, candidate, viewer)
        let table: &[(Perm, [bool; 5])] = &[
            (ViewMoney, [true, true, true, true, true]),
            (ViewDonors, [true, true, true, true, false]),
            (ExportData, [true, true, false, false, false]),
            (EditFundraising, [true, true, true, false, false]),
            (UseCallTime, [true, true, true, true, false]),
            (EditFinance, [true, true, true, false, false]),
            (ViewInbox, [true, true, true, true, false]),
            (ReplyInbox, [true, true, true, true, false]),
            (EditAutomations, [true, true, true, false, false]),
            (SendBroadcasts, [true, true, true, false, false]),
            (Approve, [true, true, false, true, false]),
            (EditSchedule, [true, true, true, true, false]),
            (UseTeam, [true, true, true, true, false]),
            (UseAi, [true, true, true, true, false]),
            (ManagePeople, [true, true, false, false, false]),
            (ManageConnections, [true, true, false, false, false]),
            (ManageSettings, [true, true, false, false, false]),
        ];
        assert_eq!(table.len(), Perm::ALL.len());
        for (p, row) in table {
            for (i, r) in Role::ALL.iter().enumerate() {
                if row[i] {
                    yes(*r, *p)
                } else {
                    no(*r, *p)
                }
            }
        }
        assert_eq!(Perm::ViewMoney.as_str(), "view_money");
        assert_eq!(
            serde_json::to_value(Perm::EditFinance).unwrap(),
            serde_json::json!("edit_finance")
        );
        assert_eq!(
            serde_json::to_value(Role::Candidate).unwrap(),
            serde_json::json!("candidate")
        );
    }

    #[test]
    fn passwords_hash_and_verify() {
        let h = hash_password("correct horse").unwrap();
        assert!(h.starts_with("$argon2id$"));
        assert!(verify_password("correct horse", &h));
        assert!(!verify_password("wrong horse", &h));
        assert!(check_password("short").is_err());
    }

    #[test]
    fn the_dummy_hash_is_real() {
        // If it did not parse, a missing account would answer instantly and give itself away.
        let parsed = PasswordHash::new(routes::DUMMY).expect("a valid PHC string");
        assert_eq!(parsed.algorithm.as_str(), "argon2id");
        let real = hash_password("x").unwrap();
        let params = |h: &PasswordHash| {
            h.params
                .iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            params(&parsed),
            params(&PasswordHash::new(&real).unwrap()),
            "same cost as real hashes"
        );
        assert!(!verify_password("anything", routes::DUMMY));
    }

    #[test]
    fn reads_cookie() {
        let mut h = HeaderMap::new();
        h.insert(
            header::COOKIE,
            HeaderValue::from_static("a=1; hq_session=abc; b=2"),
        );
        assert_eq!(cookie_token(&h).as_deref(), Some("abc"));
        assert!(session_cookie("t", true)
            .to_str()
            .unwrap()
            .contains("Secure"));
        assert!(!session_cookie("t", false)
            .to_str()
            .unwrap()
            .contains("Secure"));
    }
}
