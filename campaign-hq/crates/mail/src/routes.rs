//! `/api/mail/...`: a person's own mailboxes (only theirs), answering from them, the threads others shared with them,
//! and connecting.
//!
//! Every route reads the signed-in person's own mailboxes only. A mailbox id from outside goes through [`boxes::one`]
//! and a thread through [`own_thread`]; both answer 404 for anything that is not this person's, and no role (owner
//! included) can open or send from someone else's mailbox. A shared thread is reached only by its
//! share id, and only by the people it was shared with; anything else answers 404.

use std::collections::BTreeMap;

use axum::extract::DefaultBodyLimit;
use axum::response::{IntoResponse, Redirect, Response};
use chrono::Duration as CDuration;
use hq_core::prelude::*;

use crate::store::{self, Mail};
use crate::sync::{self, Account};
use crate::change::Dest;
use crate::{actions, boxes, files, gmail, imap, place, send, smtp, text};

/// The biggest request that sends an email (its files travel as base64, a third bigger).
const MAX_SEND: usize = 32_000_000;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/account", get(get_account).patch(rename).delete(disconnect))
        .route("/account/imap", post(connect_imap))
        .route("/account/gmail", post(connect_gmail))
        .route("/account/sync", post(sync_now))
        .route("/threads", get(threads))
        .route("/threads/{key}", get(thread).patch(mark))
        .route("/threads/{key}/share", post(share).delete(unshare))
        .route("/threads/{key}/todo", post(todo))
        .route("/threads/{key}/schedule", post(schedule))
        .route("/threads/{key}/reply", post(reply).layer(DefaultBodyLimit::max(MAX_SEND)))
        .route("/threads/{key}/delete", post(delete))
        .route("/threads/{key}/archive", post(archive))
        .route("/undo", post(undo))
        .route("/drafts/{key}", get(crate::drafts::read).put(crate::drafts::save).delete(crate::drafts::forget))
        .route("/send", post(send_new).layer(DefaultBodyLimit::max(MAX_SEND)))
        .route("/messages/{id}/files", get(file_list))
        .route("/messages/{id}/files/{n}", get(file_one))
        .route("/search", post(search))
        .route("/contacts", get(contacts))
        .route("/shared", get(shared_list))
        .route("/shared/{id}", get(shared_one))
        .route("/people", get(people))
}

pub fn public_routes() -> Router<AppState> {
    Router::new().route(gmail::CALLBACK, get(gmail_callback))
}

pub(crate) fn need(user: &User) -> Result<()> {
    if !user.can(Perm::UseTeam) {
        return Err(forbidden("Email is for the campaign team. Ask an owner if you need it."));
    }
    Ok(())
}

pub(crate) fn valid_key(k: &str) -> Result<()> {
    if k.len() == 25 && k.starts_with('t') && k[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err(not_found("email"))
    }
}

/// Which of the person's own mailboxes this conversation is in; a 404 when it is in none of them.
async fn own_thread(state: &AppState, user: &User, key: &str) -> Result<String> {
    valid_key(key)?;
    store::mailbox_of_thread(state, &user.id, key).await?.ok_or_else(|| not_found("email"))
}

#[derive(Deserialize)]
struct BoxQ {
    mailbox: Option<String>,
    /// The page asking by itself, not a press: just checking a moment ago is not worth saying.
    quiet: Option<String>,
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
    let all = sync::accounts(&state, &user.id).await?;
    let ids: Vec<String> = all.iter().map(|a| a.user_id.clone()).collect();
    let counts: Vec<(i64, i64, i64)> = state
        .db
        .call(move |c| {
            let mut out = Vec::new();
            for id in &ids {
                let u: i64 = c.query_row("SELECT COUNT(*) FROM mail_messages WHERE user_id = ?1 AND unread = 1 AND read_here = 0", [id], |r| r.get(0))?;
                let n: i64 = c.query_row(
                    "SELECT COUNT(*) FROM mail_threads t WHERE t.user_id = ?1 AND t.needs_reply = 1
                     AND EXISTS (SELECT 1 FROM mail_messages m WHERE m.user_id = t.user_id AND m.thread_key = t.thread_key)",
                    [id],
                    |r| r.get(0),
                )?;
                let k: i64 = c.query_row(
                    "SELECT COUNT(*) FROM mail_messages WHERE user_id = ?1 AND external_id NOT LIKE 'imapall:%' AND external_id NOT LIKE 'imapold:%' AND external_id NOT LIKE 'gmailold:%'",
                    [id],
                    |r| r.get(0),
                )?;
                out.push((u, n, k));
            }
            Ok(out)
        })
        .await?;
    let mailboxes: Vec<Value> = all.iter().zip(&counts).map(|(a, (u, _, k))| boxes::json(a, *u, *k)).collect();
    let (unread, needs) = counts.iter().fold((0, 0), |(u, n), (a, b, _)| (u + a, n + b));
    let client = gmail::client(&state).await?.is_some();
    let practice = if state.cfg.dev { imap::practice() } else { None };
    let presets: Vec<Value> = imap::PRESETS
        .iter()
        .map(|p| json!({ "id": p.id, "label": p.label, "host": p.host, "port": p.port, "help": p.help, "link": p.link }))
        .collect();
    Ok(Json(json!({
        "connected": !all.is_empty(),
        "account": all.first().map(account_json),
        "mailboxes": mailboxes,
        "max_mailboxes": boxes::MAX,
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
    /// The sending server, for "another provider" (left out: worked out from the IMAP server).
    smtp_host: Option<String>,
    smtp_port: Option<u16>,
}

fn server_name(h: &str, example: &str) -> Result<String> {
    if h.len() > 200 || !h.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-')) {
        return Err(invalid(format!("Type only the server name, like {example}.")));
    }
    Ok(h.to_ascii_lowercase())
}

async fn connect_imap(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ImapIn>) -> Result<Json<Value>> {
    need(&user)?;
    let address = send::address(&b.address).map_err(|_| invalid("Please type the whole email address, like name@gmail.com."))?;
    // App passwords are often shown with spaces ("abcd efgh ijkl mnop"): Google accepts them without.
    let password: String = if b.provider == "gmail" { b.password.chars().filter(|c| !c.is_whitespace()).collect() } else { b.password.trim().to_string() };
    if password.is_empty() || password.len() > 300 {
        return Err(invalid("Please paste the app password."));
    }
    // Google's app passwords are always 16 letters; anything else is the normal password, which never works.
    if b.provider == "gmail" && !(password.len() == 16 && password.bytes().all(|c| c.is_ascii_alphabetic())) {
        return Err(invalid(format!(
            "That does not look like an app password. Google's app passwords are 16 letters, like abcd efgh ijkl mnop. It is not your normal Google password. Make one here: {}",
            imap::APP_PASSWORDS
        )));
    }
    let (host, port, tls, provider) = match b.provider.as_str() {
        "practice" => {
            let p = imap::practice().filter(|_| state.cfg.dev).ok_or_else(|| invalid("There is no practice mailbox here."))?;
            (p.ip().to_string(), p.port(), false, "practice".to_string())
        }
        "other" => {
            let h = b.host.as_deref().map(str::trim).filter(|h| !h.is_empty()).ok_or_else(|| invalid("Please type the mail server's name (your provider lists it as the IMAP server)."))?;
            (server_name(h, "imap.example.com")?, b.port.unwrap_or(993), true, "other".to_string())
        }
        id => {
            let p = imap::preset(id).ok_or_else(|| invalid("Pick your email provider."))?;
            (p.host.to_string(), p.port, true, p.id.to_string())
        }
    };
    let (mut smtp_host, mut smtp_port) = (None, None);
    if provider == "other" {
        let h = b.smtp_host.as_deref().map(str::trim).filter(|h| !h.is_empty());
        smtp_host = Some(match h {
            Some(h) => server_name(h, "smtp.example.com")?,
            None => smtp::guess(&host),
        });
        let p = b.smtp_port.unwrap_or(465);
        if !smtp::PORTS.contains(&p) {
            return Err(invalid("The sending port is usually 465 or 587."));
        }
        smtp_port = Some(p as i64);
    }
    // Said before the mail server is asked anything.
    boxes::check(&sync::accounts(&state, &user.id).await?, "imap", &address)?;
    let server = imap::Server { host: host.clone(), port, tls };
    imap::test(&server, &address, &password).await?;
    let id = boxes::add(
        &state,
        &user,
        boxes::New { kind: "imap", address: address.clone(), provider, host: Some(host), port: Some(port as i64), tls, smtp_host, smtp_port },
    )
    .await?;
    state.secrets.set(&sync::password_key(&id), &password).await?;
    connected(&state, &user, &id, "their email").await?;
    Ok(Json(json!({ "ok": true, "address": address, "mailbox_id": id })))
}

async fn connected(state: &AppState, user: &User, mailbox: &str, what: &str) -> Result<()> {
    crate::sample::clear_for(state, &user.id).await?;
    audit::log(state, Some(user), "mail.connected", &format!("{} connected {what}", user.first_name()), None, json!({})).await?;
    sync::queue(state, mailbox).await?;
    state.bus.publish("mail.inbox.changed", json!({}));
    Ok(())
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
        let signed = gmail::finish(&state, user, q.state, q.code, q.error).await?;
        need(&signed.user)?;
        // The address decides: a new one is one more mailbox, one that stopped working is signed in to again.
        let id = boxes::add(
            &state,
            &signed.user,
            boxes::New { kind: "gmail", address: signed.address.clone(), provider: "gmail".into(), host: None, port: None, tls: true, smtp_host: None, smtp_port: None },
        )
        .await?;
        signed.keep(&state, &id).await?;
        connected(&state, &signed.user, &id, "their Gmail").await?;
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

/// How long a press on Refresh waits for the answer. A longer read goes on, and the page says so.
const PRESS_WAITS: std::time::Duration = std::time::Duration::from_secs(45);

/// Checks for new email in one mailbox (`?mailbox=`), or all of them. A press reads right now, whatever the timer says,
/// and answers how it went for each address. `?quiet=1` is the page asking by itself: it only asks for a read soon.
async fn sync_now(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<BoxQ>) -> Result<Json<Value>> {
    need(&user)?;
    let list = match &q.mailbox {
        Some(id) => vec![boxes::one(&state, &user, id).await?],
        None => sync::accounts(&state, &user.id).await?,
    };
    if q.quiet.is_some() {
        for a in list.iter().filter(|a| !a.sample) {
            // An address whose password was refused is only tried again by a press or its own timer.
            let refused = a.status == "error" && a.fails == 0;
            let just = a.last_error.is_none() && a.last_sync_at.as_deref().and_then(time::parse).is_some_and(|l| time::now_utc() - l < CDuration::seconds(30));
            if !refused && !just {
                sync::queue(&state, &a.user_id).await?;
            }
        }
        return Ok(Json(json!({ "ok": true })));
    }
    if list.is_empty() {
        return Err(invalid("Connect your email first."));
    }
    let until = tokio::time::Instant::now() + PRESS_WAITS;
    let reads: Vec<_> = list
        .iter()
        .map(|a| {
            // On its own, so it goes on when the page is closed.
            let (state, id) = (state.clone(), a.user_id.clone());
            tokio::spawn(async move { sync::check(&state, &id).await })
        })
        .collect();
    let mut results = Vec::new();
    for (a, read) in list.iter().zip(reads) {
        let mut v = json!({ "id": a.user_id, "address": a.address, "label": a.label, "sample": a.sample, "new": 0, "more": false, "checking": false, "error": null });
        match tokio::time::timeout_at(until, read).await {
            Err(_) => v["checking"] = json!(true),
            Ok(Ok(Ok(out))) => {
                v["new"] = json!(out.new);
                v["more"] = json!(out.more);
                v["error"] = json!(out.error);
            }
            Ok(_) => v["error"] = json!("Something went wrong while reading your email. Press Refresh to try again."),
        }
        results.push(v);
    }
    let new: i64 = results.iter().filter_map(|r| r["new"].as_i64()).sum();
    Ok(Json(json!({ "ok": true, "new": new, "results": results })))
}

#[derive(Deserialize)]
struct ChangeIn {
    label: Option<String>,
    color: Option<String>,
}

/// What the person calls one of their addresses ("Campaign"; empty: just the address), and its colour in the list.
async fn rename(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<BoxQ>, Json(b): Json<ChangeIn>) -> Result<Json<Value>> {
    need(&user)?;
    let a = boxes::one(&state, &user, q.mailbox.as_deref().unwrap_or(&user.id)).await?;
    let label = b.label.map(|l| text::clean_line(&l).trim().chars().take(40).collect::<String>());
    if b.color.as_deref().is_some_and(|c| !boxes::COLORS.contains(&c)) {
        return Err(invalid("Pick one of the colors."));
    }
    let (l, uid) = (label.clone(), user.id.clone());
    state
        .db
        .tx(move |tx| {
            if let Some(l) = l {
                tx.execute("UPDATE mail_accounts SET label = NULLIF(?2, '') WHERE user_id = ?1", params![a.user_id, l])?;
            }
            if let Some(c) = b.color {
                // The others keep the colour they are shown with now.
                let all = sync::account_rows(tx, &uid)?;
                if all.iter().any(|x| x.user_id != a.user_id && x.color.as_ref() == Some(&c)) {
                    return Err(conflict("Another of your addresses has that color. Pick a different one."));
                }
                for x in &all {
                    tx.execute("UPDATE mail_accounts SET color = ?2 WHERE user_id = ?1", params![x.user_id, if x.user_id == a.user_id { Some(&c) } else { x.color.as_ref() }])?;
                }
            }
            Ok(())
        })
        .await?;
    state.bus.publish("mail.inbox.changed", json!({}));
    Ok(Json(json!({ "ok": true, "label": label.filter(|l| !l.is_empty()) })))
}

/// Disconnects one mailbox (`?mailbox=`, or the first one) and deletes its copy here. The others stay.
async fn disconnect(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<BoxQ>) -> Result<Json<Value>> {
    need(&user)?;
    let a = match &q.mailbox {
        Some(id) => boxes::one(&state, &user, id).await?,
        None => match sync::accounts(&state, &user.id).await?.into_iter().next() {
            Some(a) => a,
            None => return Ok(Json(json!({ "ok": true }))),
        },
    };
    if a.kind == "gmail" {
        gmail::revoke(&state, &a.user_id).await;
    }
    let _ = state.jobs.cancel_key(&format!("mail.sync:{}", a.user_id)).await;
    store::wipe(&state, &a.user_id).await?;
    files::forget();
    audit::log(&state, Some(&user), "mail.disconnected", &format!("{} disconnected their email and its copy here was deleted", user.first_name()), None, json!({})).await?;
    state.bus.publish("mail.inbox.changed", json!({}));
    state.bus.publish("mail.shared.changed", json!({}));
    Ok(Json(json!({ "ok": true })))
}

// ----------------------------------------------------------------------------------- threads

/// The newest email someone else wrote (the newest of all when the person wrote every one).
pub fn newest_in<'a>(mails: &[&'a Mail]) -> &'a Mail {
    mails.iter().find(|m| !m.p.sent).unwrap_or(&mails[0])
}

fn name_of(m: &Mail) -> String {
    if m.p.from_name.is_empty() { m.p.from_addr.clone() } else { m.p.from_name.clone() }
}

/// A thread as a list row. `own` is false for someone it was shared with, who sees the owner's name instead of "You".
fn summary(key: &str, mails: &[&Mail], needs: bool, shared: bool, own: bool) -> Value {
    let newest = mails[0];
    let oldest = mails[mails.len() - 1];
    let from = newest_in(mails);
    let people: Vec<String> = if own && from.p.sent {
        vec![format!("To {}", from.p.to)]
    } else {
        let mut v: Vec<String> = Vec::new();
        for m in mails.iter().rev() {
            let n = if own && m.p.sent { "You".to_string() } else { name_of(m) };
            if !n.is_empty() && !v.contains(&n) {
                v.push(n);
            }
        }
        v
    };
    json!({
        "key": key,
        "subject": oldest.p.subject,
        "from_name": from.p.from_name,
        "from_addr": from.p.from_addr,
        "people": people,
        "snippet": if own && newest.p.sent { format!("You: {}", newest.p.snippet) } else { newest.p.snippet.clone() },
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

/// The keys of the person's threads that need a reply, and of the ones they shared, over all their mailboxes.
pub async fn flags(state: &AppState, uid: &str) -> Result<(std::collections::HashSet<String>, std::collections::HashSet<String>)> {
    let uid = uid.to_string();
    state
        .db
        .call(move |c| {
            let mut st = c.prepare(&format!("SELECT thread_key FROM mail_threads WHERE {} = ?1 AND needs_reply = 1", store::owner_sql("user_id")))?;
            let needs = st.query_map([&uid], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<_>>()?;
            let mut st = c.prepare(&format!("SELECT thread_key FROM mail_shares WHERE {} = ?1", store::owner_sql("owner_id")))?;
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
    /// Only this one of the person's mailboxes.
    mailbox: Option<String>,
}

fn matches(m: &Mail, q: &str) -> bool {
    let q = q.to_lowercase();
    [&m.p.subject, &m.p.from_name, &m.p.from_addr, &m.p.body, &m.p.to].iter().any(|f| f.to_lowercase().contains(&q))
}

async fn threads(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ListQ>) -> Result<Json<Value>> {
    need(&user)?;
    let only = q.mailbox.as_deref().filter(|m| !m.is_empty());
    if let Some(m) = only {
        boxes::one(&state, &user, m).await?;
    }
    let accts = sync::accounts(&state, &user.id).await?;
    let mails = store::mine_all(&state, &user.id, only).await?;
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
            "sent" => ms.iter().any(|m| m.p.sent && !place::found(&m.external_id)),
            // Words are looked for everywhere; without any, this is the inbox.
            _ => query.is_some() || nr || ms.iter().any(|m| place::in_inbox(&m.external_id)),
        };
        if ok {
            items.push(row(&accts, &key, &ms, nr, shared.contains(&key)));
        }
    }
    let total = items.len();
    items.truncate(q.limit.unwrap_or(200).min(500));
    Ok(Json(json!({ "items": items, "total": total, "next": null })))
}

/// One of the person's own conversations as a list row.
fn row(accts: &[Account], key: &str, ms: &[&Mail], needs: bool, shared: bool) -> Value {
    let a = accts.iter().find(|a| a.user_id == ms[0].mailbox);
    let mut v = summary(key, ms, needs, shared, true);
    v["mailbox_id"] = json!(ms[0].mailbox);
    v["mailbox_address"] = json!(a.map(|a| &a.address));
    v["mailbox_color"] = json!(a.map(|a| &a.color));
    v["mailbox_label"] = json!(a.and_then(|a| a.label.as_ref()));
    v["can_change"] = json!(a.is_some_and(|a| actions::can_change(a).is_ok()));
    v["in_inbox"] = json!(ms.iter().any(|m| place::in_inbox(&m.external_id)));
    v["files"] = json!(ms.iter().any(|m| !m.p.shown_files().is_empty()));
    v
}

#[derive(Deserialize)]
struct SearchIn {
    q: String,
    mailbox: Option<String>,
}

/// Looks through all of the person's email in the mailboxes themselves (older than what is kept here). An address that
/// does not answer is named, and never keeps the others from answering.
async fn search(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<SearchIn>) -> Result<Json<Value>> {
    need(&user)?;
    let words: String = text::clean_line(&b.q).trim().chars().take(100).collect();
    if words.chars().count() < 2 {
        return Err(invalid("Type a name or a word to look for."));
    }
    let list = match b.mailbox.as_deref().filter(|m| !m.is_empty()) {
        Some(m) => vec![boxes::one(&state, &user, m).await?],
        None => sync::accounts(&state, &user.id).await?,
    };
    let found = futures::future::join_all(list.iter().map(|a| async {
        tokio::time::timeout(Duration::from_secs(150), sync::search(&state, a, &words, 30)).await.unwrap_or_else(|_| Err(upstream("The mail server is slow.".to_string())))
    }))
    .await;
    let (needs, shared) = flags(&state, &user.id).await?;
    let (mut items, mut failed) = (Vec::new(), Vec::new());
    for (a, r) in list.iter().zip(found) {
        match r {
            Ok(keys) => {
                let mails = store::mine(&state, &a.user_id, None).await?;
                for (key, ms) in group(&mails).into_iter().filter(|(k, _)| keys.contains(k)) {
                    items.push(row(&list, &key, &ms, needs.contains(&key), shared.contains(&key)));
                }
            }
            Err(e) => {
                tracing::info!(error = %e.reason(), "a mailbox could not be searched");
                failed.push(a.address.clone());
            }
        }
    }
    items.sort_by(|a, b| b["last_at"].as_str().cmp(&a["last_at"].as_str()));
    Ok(Json(json!({ "items": items, "failed": failed })))
}

/// The people this person writes with, from their own email only: the ones they wrote to first, then the most frequent.
async fn contacts(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let own: Vec<String> = sync::accounts(&state, &user.id).await?.into_iter().map(|a| a.address.to_lowercase()).collect();
    let mut by: BTreeMap<String, (String, i64)> = BTreeMap::new();
    let mut add = |addr: &str, name: &str, score: i64| {
        let low = addr.to_lowercase();
        let machine = ["no-reply", "noreply", "donotreply", "do-not-reply", "mailer-daemon", "notifications@", "bounce"].iter().any(|w| low.contains(w));
        if own.contains(&low) || machine || send::address(addr).is_err() {
            return;
        }
        let e = by.entry(low).or_default();
        if e.0.is_empty() && !name.contains('@') {
            e.0 = text::clean_line(name).chars().take(80).collect();
        }
        e.1 += score;
    };
    for m in store::mine_all(&state, &user.id, None).await? {
        if m.p.sent {
            m.p.to_addrs.iter().chain(&m.p.cc_addrs).for_each(|a| add(a, "", 5));
        } else {
            add(&m.p.from_addr, &m.p.from_name, 1);
        }
    }
    let mut v: Vec<(String, (String, i64))> = by.into_iter().collect();
    v.sort_by(|a, b| b.1 .1.cmp(&a.1 .1).then(a.0.cmp(&b.0)));
    v.truncate(500);
    Ok(Json(json!({ "items": v.into_iter().map(|(a, (n, _))| json!({ "address": a, "name": n })).collect::<Vec<_>>() })))
}

fn message_json(m: &Mail) -> Value {
    json!({
        "files": m.p.shown_files().iter().map(|f| file_json(f)).collect::<Vec<_>>(),
        "files_known": m.p.files_known() || !files::can_open(m),
        "can_open": files::can_open(m),
        "id": m.id, "from_name": m.p.from_name, "from_addr": m.p.from_addr, "to": m.p.to, "cc": m.p.cc,
        "subject": m.p.subject, "body": m.p.body, "received_at": m.received_at, "unread": m.unread,
        "truncated": m.p.truncated, "attachments": m.p.attachments,
        "sent": m.p.sent,
    })
}

fn file_json(f: &text::File) -> Value {
    json!({ "index": f.index, "name": f.name, "mime": f.mime, "size": f.size, "program": files::is_program(&f.name),
        "picture": matches!(f.mime.as_str(), "image/png" | "image/jpeg" | "image/gif" | "image/webp") })
}

/// One of the person's own emails and its mailbox; a 404 for anyone else's.
async fn own_message(state: &AppState, user: &User, id: &str) -> Result<(Mail, Account)> {
    let m = store::one(state, &user.id, id).await?.ok_or_else(|| not_found("email"))?;
    let a = boxes::one(state, user, &m.mailbox).await?;
    Ok((m, a))
}

async fn file_list(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    let (m, a) = own_message(&state, &user, &id).await?;
    let list = files::list(&state, &a, m).await?;
    Ok(Json(json!({ "items": list.iter().filter(|f| !f.small).map(file_json).collect::<Vec<_>>() })))
}

#[derive(Deserialize)]
struct ViewQ {
    view: Option<String>,
}

async fn file_one(State(state): State<AppState>, AuthUser(user): AuthUser, Path((id, n)): Path<(String, usize)>, Query(q): Query<ViewQ>) -> Result<Response> {
    need(&user)?;
    let (m, a) = own_message(&state, &user, &id).await?;
    let (f, bytes) = files::one(&state, &a, &m, n).await?;
    if files::is_program(&f.name) {
        return Err(invalid("This file is a program, and programs that come by email are often harmful, so it is not opened here."));
    }
    files::answer(&f, bytes, q.view.is_some())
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
    let mb = own_thread(&state, &user, &key).await?;
    let acct = boxes::one(&state, &user, &mb).await?;
    let own: Vec<String> = sync::accounts(&state, &user.id).await?.into_iter().map(|a| a.address).collect();
    let mails = store::mine(&state, &mb, Some(&key)).await?;
    if mails.is_empty() {
        return Err(not_found("email"));
    }
    let (uid, k) = (mb.clone(), key.clone());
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
    actions::opened(&state, &acct, &mails);
    let share = share_info(&state, &mb, &key).await?;
    let can = send::can_send(&acct);
    let change = actions::can_change(&acct);
    // Oldest first, like a conversation.
    let msgs: Vec<Value> = mails.iter().rev().map(message_json).collect();
    Ok(Json(json!({
        "key": key,
        "subject": mails.last().map(|m| m.p.subject.clone()).unwrap_or_default(),
        "needs_reply": needs,
        "share": share,
        "messages": msgs,
        "mailbox_id": mb,
        "mailbox_address": acct.address,
        "can_send": can.is_ok(),
        "why_not_send": can.err(),
        "practice": send::is_practice(&acct),
        "mailbox_label": acct.label,
        "mailbox_color": acct.color,
        "can_change": change.is_ok(),
        "why_not_change": change.err(),
        "in_inbox": mails.iter().any(|m| place::in_inbox(&m.external_id)),
        // Who an answer would go to, so the person sees it before pressing Send.
        "reply": send::plan(&mails, &own).map(|p| json!({ "to": p.to, "all_to": p.all_to, "all_cc": p.all_cc })),
    })))
}

// ----------------------------------------------------------------------------------- sending

#[derive(Deserialize)]
struct FileIn {
    name: String,
    /// base64
    data: String,
}

fn take(list: Vec<FileIn>) -> Result<Vec<send::Attached>> {
    use base64::Engine;
    let mut out = Vec::new();
    for f in list {
        let bytes = base64::engine::general_purpose::STANDARD.decode(f.data.as_bytes()).map_err(|_| invalid("One of the files did not come through. Attach it again."))?;
        out.push(send::Attached { name: f.name, bytes });
    }
    send::check_files(&mut out)?;
    Ok(out)
}

#[derive(Deserialize)]
struct ReplyIn {
    #[serde(default)]
    body: String,
    #[serde(default)]
    all: bool,
    #[serde(default)]
    files: Vec<FileIn>,
}

/// Answers a conversation from the address it came to.
async fn reply(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>, Json(b): Json<ReplyIn>) -> Result<Json<Value>> {
    need(&user)?;
    let mb = own_thread(&state, &user, &key).await?;
    let acct = boxes::one(&state, &user, &mb).await?;
    let own: Vec<String> = sync::accounts(&state, &user.id).await?.into_iter().map(|a| a.address).collect();
    let mails = store::mine(&state, &mb, Some(&key)).await?;
    let p = send::plan(&mails, &own).ok_or_else(|| not_found("email"))?;
    if p.to.is_empty() {
        return Err(invalid("This email has no address to answer."));
    }
    let (to, cc) = if b.all { (p.all_to, p.all_cc) } else { (p.to, Vec::new()) };
    let files = take(b.files)?;
    let out = send::Outgoing { to, cc, subject: p.subject, body: b.body, in_reply_to: p.in_reply_to, refs: p.refs, thread: Some(key), files, ..Default::default() };
    let d = send::send(&state, &user, &acct, out).await?;
    Ok(Json(json!({ "ok": true, "key": d.thread, "mailbox_id": mb, "practice": d.practice })))
}

#[derive(Deserialize)]
struct SendIn {
    mailbox_id: String,
    to: String,
    #[serde(default)]
    cc: String,
    #[serde(default)]
    subject: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    files: Vec<FileIn>,
    /// One of the person's own emails to pass on, and which of its files go along.
    forward_of: Option<String>,
    #[serde(default)]
    keep: Vec<usize>,
}

/// The forwarded email as text, under a short heading like every mail program writes.
fn quoted(m: &Mail) -> String {
    let who = |name: &str, addr: &str| if name.is_empty() { addr.to_string() } else { format!("{name} <{addr}>") };
    let when = time::parse(&m.received_at).map(|t| t.format("%B %-d, %Y").to_string()).unwrap_or_default();
    format!(
        "---------- Forwarded message ----------\nFrom: {}\nDate: {when}\nSubject: {}\nTo: {}\n\n{}",
        who(&m.p.from_name, &m.p.from_addr),
        m.p.subject,
        m.p.to,
        m.p.body
    )
}

/// A new email from one of the person's own addresses, or one of their emails passed on.
async fn send_new(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<SendIn>) -> Result<Json<Value>> {
    need(&user)?;
    let acct = boxes::one(&state, &user, &b.mailbox_id).await?;
    let to = send::recipients(&b.to)?;
    let cc = if b.cc.trim().is_empty() { Vec::new() } else { send::recipients(&b.cc)? };
    let mut files = take(b.files)?;
    let mut text = String::new();
    if let Some(id) = &b.forward_of {
        let (mut m, from) = own_message(&state, &user, id).await?;
        if m.p.cut {
            // Only the start of a long email is kept: pass on all of it.
            files::list(&state, &from, m).await?;
            m = own_message(&state, &user, id).await?.0;
        }
        text = quoted(&m);
        for n in b.keep.iter().take(send::MAX_FILES) {
            let (f, bytes) = files::one(&state, &from, &m, *n).await?;
            files.push(send::Attached { name: f.name, bytes });
        }
    }
    let out = send::Outgoing { to, cc, subject: b.subject, body: b.body, quoted: text, files, ..Default::default() };
    let d = send::send(&state, &user, &acct, out).await?;
    Ok(Json(json!({ "ok": true, "key": d.thread, "mailbox_id": acct.user_id, "practice": d.practice })))
}

// ----------------------------------------------------------------------------------- deleting, archiving, Undo

async fn out_of(state: AppState, user: User, key: String, dest: Dest) -> Result<Json<Value>> {
    need(&user)?;
    let mb = own_thread(&state, &user, &key).await?;
    let acct = boxes::one(&state, &user, &mb).await?;
    let token = actions::move_out(&state, &user, &acct, &key, dest).await?;
    state.bus.publish("mail.inbox.changed", json!({}));
    state.bus.publish("mail.shared.changed", json!({}));
    Ok(Json(json!({ "ok": true, "undo": token })))
}

/// Moves a conversation to the mailbox's Trash folder. Never a permanent delete.
async fn delete(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>) -> Result<Json<Value>> {
    out_of(state, user, key, Dest::Trash).await
}

async fn archive(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>) -> Result<Json<Value>> {
    out_of(state, user, key, Dest::Archive).await
}

#[derive(Deserialize)]
struct UndoIn {
    undo: String,
}

async fn undo(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<UndoIn>) -> Result<Json<Value>> {
    need(&user)?;
    let key = actions::undo(&state, &user, &b.undo).await?;
    state.bus.publish("mail.inbox.changed", json!({}));
    state.bus.publish("mail.shared.changed", json!({}));
    Ok(Json(json!({ "ok": true, "key": key })))
}

#[derive(Deserialize)]
struct MarkIn {
    needs_reply: Option<bool>,
    unread: Option<bool>,
}

async fn mark(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>, Json(b): Json<MarkIn>) -> Result<Json<Value>> {
    need(&user)?;
    let mb = own_thread(&state, &user, &key).await?;
    if let Some(u) = b.unread {
        // The mailbox itself first, so the next check for new email agrees with what is shown here.
        let acct = boxes::one(&state, &user, &mb).await?;
        let mails = store::mine(&state, &mb, Some(&key)).await?;
        let theirs = mails.iter().filter(|m| place::in_inbox(&m.external_id));
        let which: Vec<&Mail> = if u { theirs.take(1).collect() } else { theirs.collect() };
        actions::seen(&state, &acct, &which, !u).await?;
    }
    let (uid, k) = (mb, key.clone());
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
                        "UPDATE mail_messages SET unread = 1 WHERE id = (SELECT id FROM mail_messages WHERE user_id = ?1 AND thread_key = ?2 AND external_id NOT LIKE 'sent:%' AND external_id NOT LIKE 'imapsent:%' AND external_id NOT LIKE 'gmailsent:%' ORDER BY received_at DESC LIMIT 1)",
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
    let mb = own_thread(&state, &user, &key).await?;
    let mails = store::mine(&state, &mb, Some(&key)).await?;
    let subject = mails.last().map(|m| m.p.subject.clone()).ok_or_else(|| not_found("email"))?;
    if b.audience != "team" && b.audience != "people" {
        return Err(invalid("Share it with the whole team or with chosen people."));
    }
    let note = b.note.map(|n| n.trim().chars().take(500).collect::<String>()).filter(|n| !n.is_empty());
    let (uid, owner, k, aud, people) = (user.id.clone(), mb.clone(), key.clone(), b.audience.clone(), b.people.clone());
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
            let existing: Option<String> = tx.query_row("SELECT id FROM mail_shares WHERE owner_id = ?1 AND thread_key = ?2", params![owner, k], |r| r.get(0)).optional()?;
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
                        params![id, owner, k, aud, note, time::now()],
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
    Ok(Json(json!({ "id": share_id, "share": share_info(&state, &mb, &key).await? })))
}

async fn unshare(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    let mb = own_thread(&state, &user, &key).await?;
    let (uid, k) = (mb, key.clone());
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
                &format!(
                    "SELECT s.id, s.owner_id, s.thread_key, s.audience, s.note, s.created_at, u.name AS owner_name
                 FROM mail_shares s LEFT JOIN users u ON u.id = {owner}
                 WHERE {owner} <> ?1
                   AND (s.audience = 'team' OR EXISTS (SELECT 1 FROM mail_share_people p WHERE p.share_id = s.id AND p.user_id = ?1))
                 ORDER BY s.created_at DESC LIMIT 200",
                    owner = store::owner_sql("s.owner_id")
                ),
                [&uid],
            )
        })
        .await?;
    let mut items = Vec::new();
    for s in shares {
        let id = s["id"].as_str().unwrap_or("");
        if let Some((_, mails)) = store::shared_with(&state, &user, id).await? {
            let refs: Vec<&Mail> = mails.iter().collect();
            let mut v = summary(s["thread_key"].as_str().unwrap_or(""), &refs, false, true, false);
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
    let mb = own_thread(&state, &user, &key).await?;
    let mails = store::mine(&state, &mb, Some(&key)).await?;
    if mails.is_empty() {
        return Err(not_found("email"));
    }
    let newest = newest_in(&mails.iter().collect::<Vec<_>>());
    let who = if newest.p.sent { newest.p.to.clone() } else { name_of(newest) };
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
    let mb = own_thread(&state, &user, &key).await?;
    let mails = store::mine(&state, &mb, Some(&key)).await?;
    if mails.is_empty() {
        return Err(not_found("email"));
    }
    let newest = newest_in(&mails.iter().collect::<Vec<_>>());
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
