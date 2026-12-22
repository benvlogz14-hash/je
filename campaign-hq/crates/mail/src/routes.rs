//! `/api/mail/...`: a person's own mailbox (only theirs), the threads others shared with them, and connecting.
//!
//! Every route reads the signed-in person's own rows only (`user.id`). There is no route that takes another
//! person's id, and no role (owner included) can open someone else's mailbox. A shared thread is reached only by its
//! share id, and only by the people it was shared with; anything else answers 404.

use std::collections::BTreeMap;

use axum::response::{IntoResponse, Redirect, Response};
use chrono::Duration as CDuration;
use hq_core::prelude::*;

use crate::store::{self, Mail};
use crate::sync::{self, Account};
use crate::{gmail, imap};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/account", get(get_account).delete(disconnect))
        .route("/account/imap", post(connect_imap))
        .route("/account/gmail", post(connect_gmail))
        .route("/account/sync", post(sync_now))
        .route("/threads", get(threads))
        .route("/threads/{key}", get(thread).patch(mark))
        .route("/threads/{key}/share", post(share).delete(unshare))
        .route("/threads/{key}/todo", post(todo))
        .route("/threads/{key}/schedule", post(schedule))
        .route("/shared", get(shared_list))
        .route("/shared/{id}", get(shared_one))
        .route("/people", get(people))
}

pub fn public_routes() -> Router<AppState> {
    Router::new().route(gmail::CALLBACK, get(gmail_callback))
}

fn need(user: &User) -> Result<()> {
    if !user.can(Perm::UseTeam) {
        return Err(forbidden("Email is for the campaign team. Ask an owner if you need it."));
    }
    Ok(())
}

fn valid_key(k: &str) -> Result<()> {
    if k.len() == 25 && k.starts_with('t') && k[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err(not_found("email"))
    }
}

fn account_json(a: &Account) -> Value {
    json!({
        "kind": a.kind, "address": a.address, "provider": a.provider, "status": a.status, "last_error": a.last_error,
        "connected_at": a.connected_at, "last_sync_at": a.last_sync_at, "sample": a.sample,
        "host": a.host, "port": a.port,
    })
}

async fn get_account(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let a = sync::account(&state, &user.id).await?;
    let uid = user.id.clone();
    let (unread, needs) = state
        .db
        .call(move |c| {
            let u: i64 = c.query_row("SELECT COUNT(*) FROM mail_messages WHERE user_id = ?1 AND unread = 1 AND read_here = 0", [&uid], |r| r.get(0))?;
            let n: i64 = c.query_row("SELECT COUNT(*) FROM mail_threads WHERE user_id = ?1 AND needs_reply = 1", [&uid], |r| r.get(0))?;
            Ok((u, n))
        })
        .await?;
    let client = gmail::client(&state).await?.is_some();
    let practice = if state.cfg.dev { imap::practice() } else { None };
    let presets: Vec<Value> = imap::PRESETS
        .iter()
        .map(|p| json!({ "id": p.id, "label": p.label, "host": p.host, "port": p.port, "help": p.help, "link": p.link }))
        .collect();
    Ok(Json(json!({
        "connected": a.is_some(),
        "account": a.as_ref().map(account_json),
        "unread": unread,
        "needs_reply": needs,
        "presets": presets,
        "practice": practice.map(|p| json!({ "host": p.ip().to_string(), "port": p.port() })),
        "gmail": { "client_ready": client, "redirect_uri": state.cfg.url(gmail::CALLBACK), "scope": gmail::SCOPE },
        "can_manage_google": user.can(Perm::ManageConnections),
    })))
}

#[derive(Deserialize)]
struct ImapIn {
    provider: String,
    address: String,
    password: String,
    host: Option<String>,
    port: Option<u16>,
}

fn clean_address(a: &str) -> Result<String> {
    let a = a.trim().to_string();
    if a.len() > 254 || !a.contains('@') || a.contains(char::is_whitespace) || a.starts_with('@') || a.ends_with('@') {
        return Err(invalid("Please type the whole email address, like name@gmail.com."));
    }
    Ok(a)
}

async fn connect_imap(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ImapIn>) -> Result<Json<Value>> {
    need(&user)?;
    let address = clean_address(&b.address)?;
    // App passwords are often shown with spaces ("abcd efgh ijkl mnop"): Google accepts them without.
    let password: String = if b.provider == "gmail" { b.password.chars().filter(|c| !c.is_whitespace()).collect() } else { b.password.trim().to_string() };
    if password.is_empty() || password.len() > 300 {
        return Err(invalid("Please paste the app password."));
    }
    let (host, port, tls, provider) = match b.provider.as_str() {
        "practice" => {
            let p = imap::practice().filter(|_| state.cfg.dev).ok_or_else(|| invalid("There is no practice mailbox here."))?;
            (p.ip().to_string(), p.port(), false, "practice".to_string())
        }
        "other" => {
            let h = b.host.as_deref().map(str::trim).filter(|h| !h.is_empty()).ok_or_else(|| invalid("Please type the mail server's name (your provider lists it as the IMAP server)."))?;
            if h.len() > 200 || h.contains(['/', ' ', ':', '@']) {
                return Err(invalid("Type only the server name, like imap.example.com."));
            }
            (h.to_ascii_lowercase(), b.port.unwrap_or(993), true, "other".to_string())
        }
        id => {
            let p = imap::preset(id).ok_or_else(|| invalid("Pick your email provider."))?;
            (p.host.to_string(), p.port, true, p.id.to_string())
        }
    };
    let server = imap::Server { host: host.clone(), port, tls };
    imap::test(&server, &address, &password).await?;
    // A new connection starts clean: anything from an earlier mailbox goes first.
    store::wipe(&state, &user.id).await?;
    state.secrets.set(&sync::password_key(&user.id), &password).await?;
    let (uid, a2, h2, p2) = (user.id.clone(), address.clone(), host.clone(), provider.clone());
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO mail_accounts (user_id, kind, address, provider, host, port, tls, status, connected_at)
                 VALUES (?1, 'imap', ?2, ?3, ?4, ?5, ?6, 'connected', ?7)",
                params![uid, a2, p2, h2, port as i64, tls as i64, time::now()],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "mail.connected", &format!("{} connected their email", user.first_name()), None, json!({})).await?;
    sync::queue(&state, &user.id).await?;
    state.bus.publish("mail.inbox.changed", json!({}));
    Ok(Json(json!({ "ok": true, "address": address })))
}

async fn connect_gmail(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    Ok(Json(json!({ "url": gmail::begin(&state, &user).await? })))
}

#[derive(Deserialize)]
struct CallbackQ {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

async fn gmail_callback(State(state): State<AppState>, MaybeUser(user): MaybeUser, Query(q): Query<CallbackQ>) -> Response {
    let r = async {
        let (user, address) = gmail::finish(&state, user, q.state, q.code, q.error).await?;
        need(&user)?;
        let rt = state.secrets.get(&gmail::refresh_key(&user.id)).await?;
        let at = state.secrets.get(&format!("mail.{}.gmail_access", user.id)).await?;
        store::wipe(&state, &user.id).await?;
        // Put the sign-in back after the wipe (it removes every mail secret of this person).
        if let Some(rt) = rt {
            state.secrets.set(&gmail::refresh_key(&user.id), &rt).await?;
        }
        if let Some(at) = at {
            state.secrets.set(&format!("mail.{}.gmail_access", user.id), &at).await?;
        }
        let (uid, a2) = (user.id.clone(), address.clone());
        state
            .db
            .call(move |c| {
                c.execute(
                    "INSERT INTO mail_accounts (user_id, kind, address, provider, tls, status, connected_at) VALUES (?1, 'gmail', ?2, 'gmail', 1, 'connected', ?3)",
                    params![uid, a2, time::now()],
                )?;
                Ok(())
            })
            .await?;
        audit::log(&state, Some(&user), "mail.connected", &format!("{} connected their Gmail", user.first_name()), None, json!({})).await?;
        sync::queue(&state, &user.id).await?;
        state.bus.publish("mail.inbox.changed", json!({}));
        Ok::<(), AppError>(())
    }
    .await;
    match r {
        Ok(()) => Redirect::to("/inbox/email?connected=1").into_response(),
        Err(e) => {
            let msg = match &e {
                AppError::Internal(_) => "Something went wrong while connecting. Please try again.".to_string(),
                other => other.to_string(),
            };
            Redirect::to(&format!("/inbox/email?error={}", urlencoding::encode(&msg))).into_response()
        }
    }
}

async fn sync_now(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let a = sync::account(&state, &user.id).await?.ok_or_else(|| invalid("Connect your email first."))?;
    if a.sample {
        return Ok(Json(json!({ "ok": true, "sample": true })));
    }
    if let Some(last) = a.last_sync_at.as_deref().and_then(time::parse) {
        if time::now_utc() - last < CDuration::seconds(30) && a.status != "error" {
            return Err(AppError::TooMany("It just checked. Please wait half a minute.".into()));
        }
    }
    sync::queue(&state, &user.id).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn disconnect(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    if let Some(a) = sync::account(&state, &user.id).await? {
        if a.kind == "gmail" {
            gmail::revoke(&state, &user.id).await;
        }
    }
    let _ = state.jobs.cancel_key(&format!("mail.sync:{}", user.id)).await;
    store::wipe(&state, &user.id).await?;
    audit::log(&state, Some(&user), "mail.disconnected", &format!("{} disconnected their email and its copy here was deleted", user.first_name()), None, json!({})).await?;
    state.bus.publish("mail.inbox.changed", json!({}));
    Ok(Json(json!({ "ok": true })))
}

// ----------------------------------------------------------------------------------- threads

/// A thread as a list row.
fn summary(key: &str, mails: &[&Mail], needs: bool, shared: bool) -> Value {
    let newest = mails[0];
    let oldest = mails[mails.len() - 1];
    let people: Vec<String> = {
        let mut v: Vec<String> = Vec::new();
        for m in mails.iter().rev() {
            let n = if m.p.from_name.is_empty() { m.p.from_addr.clone() } else { m.p.from_name.clone() };
            if !n.is_empty() && !v.contains(&n) {
                v.push(n);
            }
        }
        v
    };
    json!({
        "key": key,
        "subject": oldest.p.subject,
        "from_name": newest.p.from_name,
        "from_addr": newest.p.from_addr,
        "people": people,
        "snippet": newest.p.snippet,
        "last_at": newest.received_at,
        "count": mails.len(),
        "unread": mails.iter().filter(|m| m.unread).count(),
        "needs_reply": needs,
        "shared": shared,
    })
}

pub fn group(mails: &[Mail]) -> Vec<(String, Vec<&Mail>)> {
    let mut by: BTreeMap<String, Vec<&Mail>> = BTreeMap::new();
    for m in mails {
        by.entry(m.thread_key.clone()).or_default().push(m);
    }
    let mut v: Vec<(String, Vec<&Mail>)> = by.into_iter().collect();
    v.sort_by(|a, b| b.1[0].received_at.cmp(&a.1[0].received_at));
    v
}

async fn flags(state: &AppState, uid: &str) -> Result<(std::collections::HashSet<String>, std::collections::HashSet<String>)> {
    let uid = uid.to_string();
    state
        .db
        .call(move |c| {
            let mut st = c.prepare("SELECT thread_key FROM mail_threads WHERE user_id = ?1 AND needs_reply = 1")?;
            let needs = st.query_map([&uid], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<_>>()?;
            let mut st = c.prepare("SELECT thread_key FROM mail_shares WHERE owner_id = ?1")?;
            let shared = st.query_map([&uid], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<_>>()?;
            Ok((needs, shared))
        })
        .await
}

#[derive(Deserialize)]
struct ListQ {
    q: Option<String>,
    show: Option<String>,
    limit: Option<usize>,
}

fn matches(m: &Mail, q: &str) -> bool {
    let q = q.to_lowercase();
    [&m.p.subject, &m.p.from_name, &m.p.from_addr, &m.p.body, &m.p.to].iter().any(|f| f.to_lowercase().contains(&q))
}

async fn threads(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ListQ>) -> Result<Json<Value>> {
    need(&user)?;
    let mails = store::mine(&state, &user.id, None).await?;
    let (needs, shared) = flags(&state, &user.id).await?;
    let query = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| s.chars().take(100).collect::<String>());
    let show = q.show.as_deref().unwrap_or("all");
    let mut items = Vec::new();
    for (key, ms) in group(&mails) {
        if let Some(qq) = &query {
            if !ms.iter().any(|m| matches(m, qq)) {
                continue;
            }
        }
        let unread = ms.iter().any(|m| m.unread);
        let nr = needs.contains(&key);
        let ok = match show {
            "unread" => unread,
            "needs_reply" => nr,
            "shared" => shared.contains(&key),
            _ => true,
        };
        if ok {
            items.push(summary(&key, &ms, nr, shared.contains(&key)));
        }
    }
    let total = items.len();
    items.truncate(q.limit.unwrap_or(200).min(500));
    Ok(Json(json!({ "items": items, "total": total, "next": null })))
}

fn message_json(m: &Mail) -> Value {
    json!({
        "id": m.id, "from_name": m.p.from_name, "from_addr": m.p.from_addr, "to": m.p.to, "cc": m.p.cc,
        "subject": m.p.subject, "body": m.p.body, "received_at": m.received_at, "unread": m.unread,
        "truncated": m.p.truncated, "attachments": m.p.attachments,
    })
}

async fn share_info(state: &AppState, owner: &str, key: &str) -> Result<Option<Value>> {
    let (o, k) = (owner.to_string(), key.to_string());
    state
        .db
        .call(move |c| {
            let Some(mut s) = db::row(c, "SELECT id, audience, note, created_at FROM mail_shares WHERE owner_id = ?1 AND thread_key = ?2", params![o, k])? else {
                return Ok(None);
            };
            let people = db::rows(
                c,
                "SELECT u.id, u.name FROM mail_share_people p JOIN users u ON u.id = p.user_id WHERE p.share_id = ?1 ORDER BY u.name",
                [s["id"].as_str().unwrap_or("")],
            )?;
            s["people"] = json!(people);
            Ok(Some(s))
        })
        .await
}

async fn thread(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    valid_key(&key)?;
    let mails = store::mine(&state, &user.id, Some(&key)).await?;
    if mails.is_empty() {
        return Err(not_found("email"));
    }
    let (uid, k) = (user.id.clone(), key.clone());
    let needs: bool = state
        .db
        .call(move |c| {
            c.execute("UPDATE mail_messages SET read_here = 1 WHERE user_id = ?1 AND thread_key = ?2", params![uid, k])?;
            Ok(c.query_row("SELECT needs_reply FROM mail_threads WHERE user_id = ?1 AND thread_key = ?2", params![uid, k], |r| r.get::<_, i64>(0))
                .optional()?
                .unwrap_or(0)
                != 0)
        })
        .await?;
    let share = share_info(&state, &user.id, &key).await?;
    // Oldest first, like a conversation.
    let msgs: Vec<Value> = mails.iter().rev().map(message_json).collect();
    Ok(Json(json!({
        "key": key,
        "subject": mails.last().map(|m| m.p.subject.clone()).unwrap_or_default(),
        "needs_reply": needs,
        "share": share,
        "messages": msgs,
    })))
}

#[derive(Deserialize)]
struct MarkIn {
    needs_reply: Option<bool>,
    unread: Option<bool>,
}

async fn mark(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>, Json(b): Json<MarkIn>) -> Result<Json<Value>> {
    need(&user)?;
    valid_key(&key)?;
    let (uid, k) = (user.id.clone(), key.clone());
    let found = state
        .db
        .call(move |c| {
            let n: i64 = c.query_row("SELECT COUNT(*) FROM mail_messages WHERE user_id = ?1 AND thread_key = ?2", params![uid, k], |r| r.get(0))?;
            if n == 0 {
                return Ok(false);
            }
            if let Some(nr) = b.needs_reply {
                c.execute(
                    "INSERT INTO mail_threads (user_id, thread_key, needs_reply) VALUES (?1, ?2, ?3)
                     ON CONFLICT(user_id, thread_key) DO UPDATE SET needs_reply = excluded.needs_reply",
                    params![uid, k, nr as i64],
                )?;
            }
            if let Some(u) = b.unread {
                c.execute("UPDATE mail_messages SET read_here = ?3 WHERE user_id = ?1 AND thread_key = ?2", params![uid, k, (!u) as i64])?;
                if u {
                    c.execute(
                        "UPDATE mail_messages SET unread = 1 WHERE id = (SELECT id FROM mail_messages WHERE user_id = ?1 AND thread_key = ?2 ORDER BY received_at DESC LIMIT 1)",
                        params![uid, k],
                    )?;
                }
            }
            Ok(true)
        })
        .await?;
    if !found {
        return Err(not_found("email"));
    }
    state.bus.publish("mail.inbox.changed", json!({}));
    Ok(Json(json!({ "ok": true })))
}

// ----------------------------------------------------------------------------------- sharing

#[derive(Deserialize)]
struct ShareIn {
    audience: String,
    #[serde(default)]
    people: Vec<String>,
    note: Option<String>,
}

async fn share(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>, Json(b): Json<ShareIn>) -> Result<Json<Value>> {
    need(&user)?;
    valid_key(&key)?;
    let mails = store::mine(&state, &user.id, Some(&key)).await?;
    let subject = mails.last().map(|m| m.p.subject.clone()).ok_or_else(|| not_found("email"))?;
    if b.audience != "team" && b.audience != "people" {
        return Err(invalid("Share it with the whole team or with chosen people."));
    }
    let note = b.note.map(|n| n.trim().chars().take(500).collect::<String>()).filter(|n| !n.is_empty());
    let (uid, k, aud, people) = (user.id.clone(), key.clone(), b.audience.clone(), b.people.clone());
    let (share_id, recipients) = state
        .db
        .tx(move |tx| {
            // Only teammates who can use the team tools, never the owner of the mailbox themself.
            let mut chosen = Vec::new();
            if aud == "people" {
                for p in people.iter().take(50) {
                    let role: Option<String> = tx.query_row("SELECT role FROM users WHERE id = ?1 AND disabled_at IS NULL", [p], |r| r.get(0)).optional()?;
                    match role.as_deref() {
                        Some(r) if r != "viewer" && p != &uid => chosen.push(p.clone()),
                        _ => {}
                    }
                }
                if chosen.is_empty() {
                    return Err(invalid("Pick at least one person to share it with."));
                }
            }
            let existing: Option<String> = tx.query_row("SELECT id FROM mail_shares WHERE owner_id = ?1 AND thread_key = ?2", params![uid, k], |r| r.get(0)).optional()?;
            let id = match existing {
                Some(id) => {
                    tx.execute("UPDATE mail_shares SET audience = ?2, note = ?3 WHERE id = ?1", params![id, aud, note])?;
                    tx.execute("DELETE FROM mail_share_people WHERE share_id = ?1", [&id])?;
                    id
                }
                None => {
                    let id = ids::new_id("shr");
                    tx.execute(
                        "INSERT INTO mail_shares (id, owner_id, thread_key, audience, note, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![id, uid, k, aud, note, time::now()],
                    )?;
                    id
                }
            };
            for p in &chosen {
                tx.execute("INSERT OR IGNORE INTO mail_share_people (share_id, user_id) VALUES (?1, ?2)", params![id, p])?;
            }
            let recipients: Vec<String> = if aud == "team" {
                let mut st = tx.prepare("SELECT id FROM users WHERE role <> 'viewer' AND id <> ?1 AND disabled_at IS NULL")?;
                let v = st.query_map([&uid], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
                v
            } else {
                chosen
            };
            Ok((id, recipients))
        })
        .await?;
    for r in &recipients {
        let mut n = notify::Notice::new(notify::To::User(r.clone()), "team", &format!("{} shared an email with you", user.first_name()));
        n.body = Some(subject.chars().take(140).collect());
        n.route = Some(format!("/inbox/email?shared={share_id}"));
        notify::send(&state, n).await?;
    }
    audit::log(
        &state,
        Some(&user),
        "mail.shared",
        &format!("{} shared an email {}", user.first_name(), if b.audience == "team" { "with the team" } else { "with chosen people" }),
        None,
        json!({}),
    )
    .await?;
    state.bus.publish("mail.shared.changed", json!({ "id": share_id }));
    Ok(Json(json!({ "id": share_id, "share": share_info(&state, &user.id, &key).await? })))
}

async fn unshare(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    valid_key(&key)?;
    let (uid, k) = (user.id.clone(), key.clone());
    let n = state
        .db
        .tx(move |tx| {
            tx.execute(
                "DELETE FROM mail_share_people WHERE share_id IN (SELECT id FROM mail_shares WHERE owner_id = ?1 AND thread_key = ?2)",
                params![uid, k],
            )?;
            Ok(tx.execute("DELETE FROM mail_shares WHERE owner_id = ?1 AND thread_key = ?2", params![uid, k])?)
        })
        .await?;
    if n == 0 {
        return Err(not_found("shared email"));
    }
    audit::log(&state, Some(&user), "mail.unshared", &format!("{} stopped sharing an email", user.first_name()), None, json!({})).await?;
    state.bus.publish("mail.shared.changed", json!({}));
    Ok(Json(json!({ "ok": true })))
}

async fn shared_list(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let uid = user.id.clone();
    let shares: Vec<Value> = state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT s.id, s.owner_id, s.thread_key, s.audience, s.note, s.created_at, u.name AS owner_name
                 FROM mail_shares s LEFT JOIN users u ON u.id = s.owner_id
                 WHERE s.owner_id <> ?1
                   AND (s.audience = 'team' OR EXISTS (SELECT 1 FROM mail_share_people p WHERE p.share_id = s.id AND p.user_id = ?1))
                 ORDER BY s.created_at DESC LIMIT 200",
                [&uid],
            )
        })
        .await?;
    let mut items = Vec::new();
    for s in shares {
        let id = s["id"].as_str().unwrap_or("");
        if let Some((_, mails)) = store::shared_with(&state, &user, id).await? {
            let refs: Vec<&Mail> = mails.iter().collect();
            let mut v = summary(s["thread_key"].as_str().unwrap_or(""), &refs, false, true);
            v["key"] = json!(null);
            v["unread"] = json!(0);
            v["needs_reply"] = json!(null);
            v["id"] = s["id"].clone();
            v["owner_name"] = s["owner_name"].clone();
            v["note"] = s["note"].clone();
            v["shared_at"] = s["created_at"].clone();
            items.push(v);
        }
    }
    Ok(Json(json!({ "items": items, "next": null })))
}

async fn shared_one(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    let (share, mails) = store::shared_with(&state, &user, &id).await?.ok_or_else(|| not_found("shared email"))?;
    let msgs: Vec<Value> = mails.iter().rev().map(message_json).collect();
    Ok(Json(json!({
        "id": share["id"], "owner_name": share["owner_name"], "note": share["note"], "shared_at": share["created_at"],
        "audience": share["audience"],
        "subject": mails.last().map(|m| m.p.subject.clone()).unwrap_or_default(),
        "messages": msgs,
    })))
}

async fn people(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let uid = user.id.clone();
    let items = state
        .db
        .call(move |c| db::rows(c, "SELECT id, name, role, title FROM users WHERE role <> 'viewer' AND id <> ?1 AND disabled_at IS NULL ORDER BY name", [&uid]))
        .await?;
    Ok(Json(json!({ "items": items })))
}

// ----------------------------------------------------------------------------------- to-dos and the schedule

#[derive(Deserialize)]
struct TodoIn {
    title: Option<String>,
    due_date: Option<String>,
}

async fn todo(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>, Json(b): Json<TodoIn>) -> Result<Json<Value>> {
    need(&user)?;
    valid_key(&key)?;
    let mails = store::mine(&state, &user.id, Some(&key)).await?;
    let newest = mails.first().ok_or_else(|| not_found("email"))?;
    let who = if newest.p.from_name.is_empty() { newest.p.from_addr.clone() } else { newest.p.from_name.clone() };
    let title = b
        .title
        .map(|t| t.trim().chars().take(200).collect::<String>())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| format!("Reply to {who}: {}", newest.p.subject).chars().take(200).collect());
    let due = b.due_date.filter(|d| !d.trim().is_empty());
    let id = hq_core::tasks::create(
        &state,
        hq_core::tasks::NewTask {
            title,
            notes: Some("From an email in your inbox.".into()),
            assignee_id: Some(user.id.clone()),
            due_date: due,
            ref_type: Some("email".into()),
            ref_id: None,
            created_by: Some(user.id.clone()),
        },
    )
    .await?;
    Ok(Json(json!({ "id": id })))
}

#[derive(Deserialize)]
struct ScheduleIn {
    title: Option<String>,
    date: String,
    start_time: Option<String>,
    minutes: Option<i64>,
}

async fn schedule(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>, Json(b): Json<ScheduleIn>) -> Result<Json<Value>> {
    need(&user)?;
    user.need(Perm::EditSchedule)?;
    valid_key(&key)?;
    let mails = store::mine(&state, &user.id, Some(&key)).await?;
    let newest = mails.first().ok_or_else(|| not_found("email"))?;
    let title = b
        .title
        .map(|t| t.trim().chars().take(200).collect::<String>())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| newest.p.subject.chars().take(200).collect());
    let start = b.start_time.filter(|s| !s.is_empty());
    if let Some(s) = &start {
        if chrono::NaiveTime::parse_from_str(s, "%H:%M").is_err() {
            return Err(invalid("Pick a time like 10:30."));
        }
    }
    let p = hq_schedule::push::Push {
        // The same email again moves its block instead of adding a second one.
        key: format!("email:{}", key),
        title,
        date: b.date,
        start_time: start,
        minutes: b.minutes.unwrap_or(30).clamp(5, 600),
        type_key: None,
        tone: None,
        for_user_id: Some(user.id.clone()),
        notes: None,
        ref_type: "email".into(),
        ref_id: None,
        ref_route: Some(format!("/inbox/email?thread={key}")),
        ref_label: Some("Open the email".into()),
    };
    let (e, new) = hq_schedule::push::push(&state, Some(&user), p).await?;
    Ok(Json(json!({ "id": e.id, "new": new, "date": e.start_date })))
}
