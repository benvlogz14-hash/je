//! Stand-ins for tests and the practice mailbox: a tiny IMAP server (plain TCP on 127.0.0.1, read only, enough of
//! IMAP4rev1 for what Campaign HQ asks: CAPABILITY, LOGIN, EXAMINE/SELECT, UID SEARCH, UID FETCH, NOOP, LOGOUT), a
//! tiny SMTP server that keeps what it was given and sends nothing on, and a stand-in for Google's sign-in and the
//! Gmail API. None of them is used by the real program unless dev mode and
//! `HQ_MAIL_STANDIN=1` ask for the practice mailbox.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use base64::Engine;
use chrono::{TimeZone, Utc};
use hq_core::prelude::*;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

/// One email in the stand-in mailbox.
#[derive(Clone, Debug)]
pub struct StandinMail {
    pub uid: u32,
    pub seen: bool,
    /// Unix seconds.
    pub at: i64,
    pub raw: Vec<u8>,
}

#[derive(Default)]
pub struct Mailbox {
    pub user: String,
    pub password: String,
    pub validity: u32,
    pub mails: Vec<StandinMail>,
    /// Every command line received (passwords included: tests only).
    pub log: Vec<String>,
    /// Hang up instead of answering a search (a connection that drops at a bad moment).
    pub drop_on_search: bool,
    /// More addresses on the same server, each with its own password and inbox.
    pub others: Vec<(String, String, Vec<StandinMail>)>,
}

pub type Shared = Arc<Mutex<Mailbox>>;

/// Writes a plain email.
pub fn email(from: &str, to: &str, subject: &str, body: &str, message_id: &str, refs: Option<&str>, at: i64) -> Vec<u8> {
    let date = Utc.timestamp_opt(at, 0).single().unwrap_or_else(Utc::now).to_rfc2822();
    let mut s = format!("From: {from}\r\nTo: {to}\r\nSubject: {subject}\r\nDate: {date}\r\nMessage-ID: <{message_id}>\r\n");
    if let Some(r) = refs {
        s.push_str(&format!("In-Reply-To: <{r}>\r\nReferences: <{r}>\r\n"));
    }
    s.push_str("MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n");
    s.push_str(&body.replace('\n', "\r\n"));
    s.push_str("\r\n");
    s.into_bytes()
}

/// Starts the stand-in IMAP server on 127.0.0.1 (a free port) and returns its address.
pub async fn imap(mailbox: Shared) -> std::io::Result<SocketAddr> {
    let l = TcpListener::bind("127.0.0.1:0").await?;
    let addr = l.local_addr()?;
    crate::imap::allow_practice(addr);
    tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = l.accept().await else { break };
            let mb = mailbox.clone();
            tokio::spawn(async move {
                let _ = serve(sock, mb).await;
            });
        }
    });
    Ok(addr)
}

fn unquote(s: &str) -> (String, &str) {
    let s = s.trim_start();
    if let Some(rest) = s.strip_prefix('"') {
        let mut out = String::new();
        let mut esc = false;
        for (i, c) in rest.char_indices() {
            if esc {
                out.push(c);
                esc = false;
            } else if c == '\\' {
                esc = true;
            } else if c == '"' {
                return (out, &rest[i + 1..]);
            } else {
                out.push(c);
            }
        }
        (out, "")
    } else {
        let end = s.find(' ').unwrap_or(s.len());
        (s[..end].to_string(), &s[end..])
    }
}

fn uid_set(spec: &str, all: &[u32]) -> Vec<u32> {
    let max = all.iter().copied().max().unwrap_or(0);
    let mut out = Vec::new();
    for part in spec.split(',') {
        if let Some((a, b)) = part.split_once(':') {
            let a: u32 = if a == "*" { max } else { a.parse().unwrap_or(0) };
            let b: u32 = if b == "*" { max } else { b.parse().unwrap_or(0) };
            let (lo, hi) = (a.min(b), a.max(b));
            out.extend(all.iter().copied().filter(|u| *u >= lo && *u <= hi));
        } else if let Ok(u) = part.parse::<u32>() {
            if all.contains(&u) {
                out.push(u);
            }
        }
    }
    out.sort_unstable();
    out.dedup();
    out
}

fn imap_date(t: i64) -> String {
    Utc.timestamp_opt(t, 0).single().unwrap_or_else(Utc::now).format("%d-%b-%Y %H:%M:%S +0000").to_string()
}

async fn serve(sock: tokio::net::TcpStream, mb: Shared) -> std::io::Result<()> {
    let (r, mut w) = sock.into_split();
    let mut r = BufReader::new(r);
    w.write_all(b"* OK [CAPABILITY IMAP4rev1] Campaign HQ stand-in ready\r\n").await?;
    let mut authed = false;
    let mut mails: Vec<StandinMail> = Vec::new();
    loop {
        let mut line = String::new();
        if r.read_line(&mut line).await? == 0 {
            return Ok(());
        }
        let line = line.trim_end().to_string();
        mb.lock().unwrap().log.push(line.clone());
        let (tag, rest) = line.split_once(' ').unwrap_or((line.as_str(), ""));
        let (cmd, args) = rest.split_once(' ').unwrap_or((rest, ""));
        let cmd = cmd.to_ascii_uppercase();
        let mut out = String::new();
        match cmd.as_str() {
            "CAPABILITY" => out.push_str(&format!("* CAPABILITY IMAP4rev1\r\n{tag} OK done\r\n")),
            "NOOP" => out.push_str(&format!("{tag} OK done\r\n")),
            "LOGOUT" => {
                w.write_all(format!("* BYE see you\r\n{tag} OK done\r\n").as_bytes()).await?;
                return Ok(());
            }
            "LOGIN" => {
                let (u, rest) = unquote(args);
                let (p, _) = unquote(rest);
                let inbox = {
                    let m = mb.lock().unwrap();
                    if u == m.user && p == m.password {
                        Some(m.mails.clone())
                    } else {
                        m.others.iter().find(|o| o.0 == u && o.1 == p).map(|o| o.2.clone())
                    }
                };
                if let Some(i) = inbox {
                    mails = i;
                    authed = true;
                    out.push_str(&format!("{tag} OK [CAPABILITY IMAP4rev1] signed in\r\n"));
                } else {
                    out.push_str(&format!("{tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n"));
                }
            }
            "EXAMINE" | "SELECT" if authed => {
                let m = mb.lock().unwrap();
                let next = mails.iter().map(|x| x.uid).max().unwrap_or(0) + 1;
                out.push_str(&format!(
                    "* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)\r\n* {} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY {}] ok\r\n* OK [UIDNEXT {next}] ok\r\n{tag} OK [READ-ONLY] done\r\n",
                    mails.len(),
                    m.validity
                ));
            }
            "UID" if authed => {
                let (sub, rest) = args.split_once(' ').unwrap_or((args, ""));
                if sub.eq_ignore_ascii_case("SEARCH") && mb.lock().unwrap().drop_on_search {
                    return Ok(());
                }
                let mut sorted = mails.clone();
                sorted.sort_by_key(|x| x.uid);
                let uids: Vec<u32> = sorted.iter().map(|x| x.uid).collect();
                match sub.to_ascii_uppercase().as_str() {
                    "SEARCH" => {
                        let up = rest.to_ascii_uppercase();
                        let words: Vec<&str> = up.split_whitespace().collect();
                        let mut since: Option<i64> = None;
                        let mut unseen = false;
                        let mut set: Option<Vec<u32>> = None;
                        let mut i = 0;
                        while i < words.len() {
                            match words[i] {
                                "SINCE" if i + 1 < words.len() => {
                                    since = chrono::NaiveDate::parse_from_str(&words[i + 1].to_lowercase(), "%d-%b-%Y")
                                        .ok()
                                        .and_then(|d| d.and_hms_opt(0, 0, 0))
                                        .map(|d| d.and_utc().timestamp());
                                    i += 1;
                                }
                                "UNSEEN" => unseen = true,
                                "UID" if i + 1 < words.len() => {
                                    set = Some(uid_set(words[i + 1], &uids));
                                    i += 1;
                                }
                                _ => {}
                            }
                            i += 1;
                        }
                        let hits: Vec<String> = sorted
                            .iter()
                            .filter(|x| since.is_none_or(|s| x.at >= s))
                            .filter(|x| !unseen || !x.seen)
                            .filter(|x| set.as_ref().is_none_or(|s| s.contains(&x.uid)))
                            .map(|x| x.uid.to_string())
                            .collect();
                        out.push_str(&format!("* SEARCH {}\r\n{tag} OK done\r\n", hits.join(" ")).replace("SEARCH \r\n", "SEARCH\r\n"));
                    }
                    "FETCH" => {
                        let (spec, items) = rest.split_once(' ').unwrap_or((rest, ""));
                        let want_body = items.to_ascii_uppercase().contains("BODY");
                        let cap: Option<usize> = items.split('<').nth(1).and_then(|s| s.split('>').next()).and_then(|s| s.split('.').nth(1)).and_then(|n| n.parse().ok());
                        let mut bytes: Vec<u8> = Vec::new();
                        for u in uid_set(spec, &uids) {
                            let seq = sorted.iter().position(|x| x.uid == u).unwrap_or(0) + 1;
                            let x = &sorted[seq - 1];
                            let flags = if x.seen { "\\Seen" } else { "" };
                            if want_body {
                                let raw = match cap {
                                    Some(c) if x.raw.len() > c => &x.raw[..c],
                                    _ => &x.raw[..],
                                };
                                bytes.extend_from_slice(
                                    format!("* {seq} FETCH (UID {u} FLAGS ({flags}) INTERNALDATE \"{}\" BODY[]<0> {{{}}}\r\n", imap_date(x.at), raw.len()).as_bytes(),
                                );
                                bytes.extend_from_slice(raw);
                                bytes.extend_from_slice(b")\r\n");
                            } else {
                                bytes.extend_from_slice(format!("* {seq} FETCH (UID {u} FLAGS ({flags}))\r\n").as_bytes());
                            }
                        }
                        bytes.extend_from_slice(format!("{tag} OK done\r\n").as_bytes());
                        w.write_all(&bytes).await?;
                        continue;
                    }
                    _ => out.push_str(&format!("{tag} BAD not here\r\n")),
                }
            }
            _ if !authed => out.push_str(&format!("{tag} NO sign in first\r\n")),
            _ => out.push_str(&format!("{tag} BAD not here\r\n")),
        }
        w.write_all(out.as_bytes()).await?;
    }
}

// ----------------------------------------------------------------------------------- SMTP

/// One email the stand-in SMTP server took.
#[derive(Clone, Debug)]
pub struct Taken {
    pub user: String,
    pub password: String,
    pub from: String,
    pub to: Vec<String>,
    pub data: String,
}

#[derive(Default)]
pub struct Outbox {
    pub taken: Vec<Taken>,
    /// The addresses and passwords it lets in (none listed: any).
    pub accept: Vec<(String, String)>,
}

pub type SharedOutbox = Arc<Mutex<Outbox>>;

/// Starts the stand-in SMTP server on 127.0.0.1 (a free port) and returns its address. It keeps the last 200 emails in memory and passes nothing on.
pub async fn smtp(out: SharedOutbox) -> std::io::Result<SocketAddr> {
    let l = TcpListener::bind("127.0.0.1:0").await?;
    let addr = l.local_addr()?;
    crate::smtp::allow_practice(addr);
    tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = l.accept().await else { break };
            let out = out.clone();
            tokio::spawn(async move {
                let _ = serve_smtp(sock, out).await;
            });
        }
    });
    Ok(addr)
}

async fn serve_smtp(sock: tokio::net::TcpStream, out: SharedOutbox) -> std::io::Result<()> {
    let (r, mut w) = sock.into_split();
    let mut r = BufReader::new(r);
    w.write_all(b"220 Campaign HQ stand-in ready\r\n").await?;
    let (mut user, mut password, mut from, mut to) = (String::new(), String::new(), String::new(), Vec::new());
    let path = |s: &str| s.split('<').nth(1).and_then(|x| x.split('>').next()).unwrap_or("").to_string();
    loop {
        let mut line = String::new();
        if r.read_line(&mut line).await? == 0 {
            return Ok(());
        }
        let line = line.trim_end().to_string();
        let up = line.to_ascii_uppercase();
        let say: &str = if up.starts_with("EHLO") || up.starts_with("HELO") {
            "250-standin\r\n250-8BITMIME\r\n250 AUTH PLAIN\r\n"
        } else if up.starts_with("AUTH PLAIN ") {
            let raw = base64::engine::general_purpose::STANDARD.decode(&line[11..]).unwrap_or_default();
            let raw = String::from_utf8_lossy(&raw).to_string();
            let mut parts = raw.split('\0').skip(1);
            user = parts.next().unwrap_or("").to_string();
            password = parts.next().unwrap_or("").to_string();
            let accept = &out.lock().unwrap().accept;
            if !accept.is_empty() && !accept.iter().any(|(u, p)| *u == user && *p == password) {
                user.clear();
                "535 5.7.8 no\r\n"
            } else {
                "235 ok\r\n"
            }
        } else if up.starts_with("QUIT") {
            w.write_all(b"221 bye\r\n").await?;
            return Ok(());
        } else if up.starts_with("NOOP") || up.starts_with("RSET") {
            "250 ok\r\n"
        } else if user.is_empty() {
            "530 sign in first\r\n"
        } else if up.starts_with("MAIL FROM:") {
            from = path(&line);
            to.clear();
            "250 ok\r\n"
        } else if up.starts_with("RCPT TO:") {
            to.push(path(&line));
            "250 ok\r\n"
        } else if up == "DATA" {
            w.write_all(b"354 go on\r\n").await?;
            let mut data = String::new();
            loop {
                let mut l = String::new();
                if r.read_line(&mut l).await? == 0 {
                    return Ok(());
                }
                if l == ".\r\n" {
                    break;
                }
                data.push_str(l.strip_prefix('.').unwrap_or(&l));
            }
            let mut o = out.lock().unwrap();
            if o.taken.len() >= 200 {
                o.taken.remove(0);
            }
            o.taken.push(Taken { user: user.clone(), password: password.clone(), from: from.clone(), to: to.clone(), data });
            "250 taken\r\n"
        } else {
            "502 not here\r\n"
        };
        w.write_all(say.as_bytes()).await?;
    }
}

// ----------------------------------------------------------------------------------- Gmail

/// A stand-in Gmail mailbox: message id -> (thread id, labels, internal ms, raw).
#[derive(Default)]
pub struct Gmail {
    pub address: String,
    pub messages: Vec<(String, String, Vec<String>, i64, Vec<u8>)>,
    pub tokens_issued: usize,
    pub refused_refresh: bool,
}

pub type SharedGmail = Arc<Mutex<Gmail>>;

/// Starts a stand-in for Google's token endpoint and the Gmail API on 127.0.0.1. Point `HQ_URL_GOOGLE_OAUTH` and
/// `HQ_URL_GOOGLE_API` at the address it returns.
pub async fn gmail(g: SharedGmail) -> std::io::Result<SocketAddr> {
    use axum::extract::{Path as P, Query as Q, State as S};
    async fn token(S(g): S<SharedGmail>, body: String) -> axum::response::Response {
        use axum::response::IntoResponse;
        let mut m = g.lock().unwrap();
        if body.contains("grant_type=refresh_token") && m.refused_refresh {
            return (axum::http::StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_grant" }))).into_response();
        }
        m.tokens_issued += 1;
        Json(json!({
            "access_token": format!("standin-access-{}", m.tokens_issued),
            "expires_in": 3600,
            "refresh_token": "standin-refresh",
            "scope": crate::gmail::SCOPE,
            "token_type": "Bearer"
        }))
        .into_response()
    }
    async fn profile(S(g): S<SharedGmail>) -> Json<Value> {
        Json(json!({ "emailAddress": g.lock().unwrap().address }))
    }
    async fn list(S(g): S<SharedGmail>, Q(q): Q<HashMap<String, String>>) -> Json<Value> {
        let m = g.lock().unwrap();
        let unread = q.get("q").is_some_and(|s| s.contains("is:unread"));
        let mut items: Vec<&(String, String, Vec<String>, i64, Vec<u8>)> = m.messages.iter().filter(|x| !unread || x.2.iter().any(|l| l == "UNREAD")).collect();
        items.sort_by_key(|x| std::cmp::Reverse(x.3));
        Json(json!({ "messages": items.iter().map(|x| json!({ "id": x.0, "threadId": x.1 })).collect::<Vec<_>>(), "resultSizeEstimate": items.len() }))
    }
    async fn one(S(g): S<SharedGmail>, P(id): P<String>) -> axum::response::Response {
        use axum::response::IntoResponse;
        let m = g.lock().unwrap();
        match m.messages.iter().find(|x| x.0 == id) {
            Some(x) => Json(json!({
                "id": x.0, "threadId": x.1, "labelIds": x.2, "internalDate": x.3.to_string(),
                "raw": base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&x.4)
            }))
            .into_response(),
            None => (axum::http::StatusCode::NOT_FOUND, Json(json!({ "error": { "message": "Not Found" } }))).into_response(),
        }
    }
    let app = Router::new()
        .route("/token", axum::routing::post(token))
        .route("/revoke", axum::routing::post(|| async { "" }))
        .route("/gmail/v1/users/me/profile", axum::routing::get(profile))
        .route("/gmail/v1/users/me/messages", axum::routing::get(list))
        .route("/gmail/v1/users/me/messages/{id}", axum::routing::get(one))
        .with_state(g);
    let l = TcpListener::bind("127.0.0.1:0").await?;
    let addr = l.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(l, app).await;
    });
    Ok(addr)
}

