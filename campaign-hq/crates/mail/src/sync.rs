//! Keeping each person's inbox copy up to date: the last 30 days the first time, then new mail every few minutes
//! (the `mail.tick` job queues one `mail.sync` per connected mailbox when it is due). A failed read is written on the
//! account in plain words, the person hears about it once under the bell, and the next try waits 15 minutes.

use std::collections::HashSet;

use chrono::{Duration as CDuration, TimeZone, Utc};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::{gmail, imap, store, text};

/// How far back the first read goes.
pub const DAYS: i64 = 30;
/// The most emails read in one go.
pub const LIMIT: usize = 400;
/// The most bytes read of one email (attachments past this are not read).
pub const MAX_BYTES: usize = 300_000;
/// How often new mail is read.
pub const EVERY_MIN: i64 = 5;
/// How long a failed read waits.
pub const RETRY_MIN: i64 = 15;
/// Emails sent from Campaign HQ are kept under `sent:<id>`; they were never in the server's inbox, so a read leaves them.
pub const SENT: &str = "sent:";
/// Emails older than this are let go (unless the thread is shared).
pub const KEEP_DAYS: i64 = 60;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Account {
    /// The mailbox's id: the person's user id, or `<user id>~<random>` (see [`store::owns`]).
    pub user_id: String,
    pub kind: String,
    pub address: String,
    pub provider: String,
    pub host: Option<String>,
    pub port: Option<i64>,
    pub tls: bool,
    pub status: String,
    pub last_error: Option<String>,
    pub uid_validity: Option<i64>,
    pub last_uid: Option<i64>,
    pub connected_at: String,
    pub last_sync_at: Option<String>,
    pub next_sync_at: Option<String>,
    pub sample: bool,
    /// The server that sends (None: worked out from the provider or the IMAP server, see [`crate::smtp`]).
    pub smtp_host: Option<String>,
    pub smtp_port: Option<i64>,
}

const COLS: &str = "user_id, kind, address, provider, host, port, tls, status, last_error, uid_validity, last_uid, connected_at,
    last_sync_at, next_sync_at, sample, smtp_host, smtp_port";

fn read_row(r: &rusqlite::Row) -> rusqlite::Result<Account> {
    Ok(Account {
        user_id: r.get(0)?,
        kind: r.get(1)?,
        address: r.get(2)?,
        provider: r.get(3)?,
        host: r.get(4)?,
        port: r.get(5)?,
        tls: r.get::<_, i64>(6)? != 0,
        status: r.get(7)?,
        last_error: r.get(8)?,
        uid_validity: r.get(9)?,
        last_uid: r.get(10)?,
        connected_at: r.get(11)?,
        last_sync_at: r.get(12)?,
        next_sync_at: r.get(13)?,
        sample: r.get::<_, i64>(14)? != 0,
        smtp_host: r.get(15)?,
        smtp_port: r.get(16)?,
    })
}

/// One mailbox by its id.
pub fn account_row(c: &Connection, mailbox: &str) -> Result<Option<Account>> {
    Ok(c.query_row(&format!("SELECT {COLS} FROM mail_accounts WHERE user_id = ?1"), [mailbox], read_row).optional()?)
}

/// A person's mailboxes, the first one (whose id is their user id) first, then in the order they were connected.
pub fn account_rows(c: &Connection, user_id: &str) -> Result<Vec<Account>> {
    let mut st = c.prepare(&format!(
        "SELECT {COLS} FROM mail_accounts WHERE {} = ?1 ORDER BY (user_id = ?1) DESC, connected_at, user_id",
        store::owner_sql("user_id")
    ))?;
    let v = st.query_map([user_id], read_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v.into_iter().filter(|a| store::owns(user_id, &a.user_id)).collect())
}

pub async fn accounts(state: &AppState, user_id: &str) -> Result<Vec<Account>> {
    let uid = user_id.to_string();
    state.db.call(move |c| account_rows(c, &uid)).await
}

pub async fn account(state: &AppState, user_id: &str) -> Result<Option<Account>> {
    let uid = user_id.to_string();
    state.db.call(move |c| account_row(c, &uid)).await
}

pub fn password_key(uid: &str) -> String {
    format!("mail.{uid}.password")
}

fn when(ts: Option<i64>, fallback: i64) -> String {
    let t = ts.filter(|t| *t > 0).unwrap_or(fallback);
    Utc.timestamp_opt(t, 0).single().map(time::fmt).unwrap_or_else(time::now)
}

/// The `mail.tick` job: queues a read for everyone who is due.
pub async fn tick(state: &AppState) -> Result<usize> {
    let now = time::now();
    let due: Vec<String> = state
        .db
        .call(move |c| {
            let mut st = c.prepare("SELECT user_id FROM mail_accounts WHERE sample = 0 AND (next_sync_at IS NULL OR next_sync_at <= ?1)")?;
            let v = st.query_map([&now], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
            Ok(v)
        })
        .await?;
    for uid in &due {
        queue(state, uid).await?;
    }
    Ok(due.len())
}

pub async fn queue(state: &AppState, uid: &str) -> Result<()> {
    state.jobs.enqueue_unique("mail.sync", &format!("mail.sync:{uid}"), json!({ "user_id": uid }), time::now_utc()).await?;
    Ok(())
}

/// Reads one mailbox (its id). Safe to run twice: emails already kept are skipped.
pub async fn run(state: &AppState, uid: &str) -> Result<usize> {
    let Some(acct) = account(state, uid).await? else { return Ok(0) };
    if acct.sample {
        return Ok(0);
    }
    let result = match acct.kind.as_str() {
        "gmail" => run_gmail(state, &acct).await,
        _ => run_imap(state, &acct).await,
    };
    let uid2 = uid.to_string();
    match result {
        Ok(n) => {
            let next = time::fmt(time::now_utc() + CDuration::minutes(EVERY_MIN));
            state
                .db
                .call(move |c| {
                    c.execute(
                        "UPDATE mail_accounts SET status = 'connected', last_error = NULL, last_sync_at = ?2, next_sync_at = ?3 WHERE user_id = ?1",
                        params![uid2, time::now(), next],
                    )?;
                    Ok(())
                })
                .await?;
            prune(state, uid).await?;
            state.bus.publish("mail.inbox.changed", json!({}));
            Ok(n)
        }
        Err(e) => {
            let msg = match &e {
                AppError::Internal(_) => "Something went wrong while reading your email. We will try again soon.".to_string(),
                other => other.to_string(),
            };
            let was_ok = acct.status != "error";
            let next = time::fmt(time::now_utc() + CDuration::minutes(RETRY_MIN));
            let m2 = msg.clone();
            state
                .db
                .call(move |c| {
                    c.execute("UPDATE mail_accounts SET status = 'error', last_error = ?2, next_sync_at = ?3 WHERE user_id = ?1", params![uid2, m2, next])?;
                    Ok(())
                })
                .await?;
            if was_ok {
                let mut n = Notice::new(To::User(store::owner_of(uid).to_string()), "mail.error", "Your email stopped updating");
                n.body = Some(format!("{}: {msg}", acct.address));
                n.route = Some("/inbox/email".into());
                n.tone = Some("warn".into());
                notify::send(state, n).await?;
            }
            state.bus.publish("mail.inbox.changed", json!({}));
            Ok(0)
        }
    }
}

async fn run_imap(state: &AppState, acct: &Account) -> Result<usize> {
    let password = state.secrets.get(&password_key(&acct.user_id)).await?.ok_or_else(|| invalid("The app password is missing. Connect your email again."))?;
    let server = imap::Server { host: acct.host.clone().unwrap_or_default(), port: acct.port.unwrap_or(993) as u16, tls: acct.tls };
    let since = (time::now_utc() - CDuration::days(DAYS)).date_naive();
    let known = match (acct.uid_validity, acct.last_uid) {
        (Some(v), Some(l)) => Some((v as u32, l as u32)),
        _ => None,
    };
    let fallback = time::now_utc().timestamp();
    let mut added = 0;
    // The highest email read, and the UIDVALIDITY it belongs to.
    let mut top = 0u32;
    let (tx, mut rx) = tokio::sync::mpsc::channel::<(u32, Vec<imap::Fetched>)>(2);
    let save = async {
        while let Some((validity, mails)) = rx.recv().await {
            for f in &mails {
                let ext = format!("imap:{validity}:{}", f.uid);
                let p = text::parse(&f.raw);
                let conv = store::conversation_of(&p, &ext);
                let at = when(f.internal.or(Some(p.date)), fallback);
                if store::save(state, &acct.user_id, &ext, &conv, &at, !f.seen, &p, false).await? {
                    added += 1;
                }
                top = top.max(f.uid);
            }
            state.bus.publish("mail.inbox.changed", json!({}));
        }
        Ok::<(), AppError>(())
    };
    // Dropping `rx` when saving fails ends the read too. An email that was saved before the connection broke stays; the
    // next read starts over from the last finished one and skips what is already kept.
    let read = imap::fetch(&server, &acct.address, &password, since, known, LIMIT, MAX_BYTES, tx);
    let (b, saved) = tokio::join!(read, async move { save.await });
    saved?;
    let b = b?;
    let before = if known.map(|(v, _)| v) == Some(b.uid_validity) { acct.last_uid.unwrap_or(0) as u32 } else { 0 };
    let highest = before.max(top);
    // Unread marks follow the server; mail gone from the server's inbox is dropped here.
    let unseen: HashSet<String> = b.unseen.iter().map(|u| format!("imap:{}:{u}", b.uid_validity)).collect();
    let present: HashSet<String> = b.present.iter().map(|u| format!("imap:{}:{u}", b.uid_validity)).collect();
    let since_s = time::fmt(time::now_utc() - CDuration::days(DAYS - 1));
    let (uid, validity) = (acct.user_id.clone(), b.uid_validity as i64);
    state
        .db
        .tx(move |tx| {
            let mut st = tx.prepare("SELECT external_id, received_at FROM mail_messages WHERE user_id = ?1")?;
            let all: Vec<(String, String)> = st.query_map([&uid], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
            drop(st);
            for (ext, at) in all.into_iter().filter(|(e, _)| !e.starts_with(SENT)) {
                if !ext.starts_with(&format!("imap:{validity}:")) {
                    tx.execute("DELETE FROM mail_messages WHERE user_id = ?1 AND external_id = ?2", params![uid, ext])?;
                    continue;
                }
                if at >= since_s && !present.contains(&ext) {
                    tx.execute("DELETE FROM mail_messages WHERE user_id = ?1 AND external_id = ?2", params![uid, ext])?;
                    continue;
                }
                tx.execute(
                    "UPDATE mail_messages SET unread = ?3 WHERE user_id = ?1 AND external_id = ?2",
                    params![uid, ext, unseen.contains(&ext) as i64],
                )?;
            }
            tx.execute("UPDATE mail_accounts SET uid_validity = ?2, last_uid = ?3 WHERE user_id = ?1", params![uid, validity, highest as i64])?;
            Ok(())
        })
        .await?;
    Ok(added)
}

async fn run_gmail(state: &AppState, acct: &Account) -> Result<usize> {
    let uid = acct.user_id.clone();
    let known: HashSet<String> = state
        .db
        .call(move |c| {
            let mut st = c.prepare("SELECT external_id FROM mail_messages WHERE user_id = ?1")?;
            let v = st.query_map([&uid], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<HashSet<_>>>()?;
            Ok(v)
        })
        .await?
        .into_iter()
        .filter_map(|e| e.strip_prefix("gmail:").map(str::to_string))
        .collect();
    let b = gmail::fetch(state, &acct.user_id, DAYS, &known, LIMIT, MAX_BYTES).await?;
    let fallback = time::now_utc().timestamp();
    let mut added = 0;
    for f in &b.mails {
        let ext = format!("gmail:{}", f.id);
        let p = text::parse(&f.raw);
        let at = when(f.internal.or(Some(p.date)), fallback);
        if store::save(state, &acct.user_id, &ext, &format!("gmail-thread:{}", f.thread_id), &at, f.unread, &p, false).await? {
            added += 1;
        }
    }
    let unread: HashSet<String> = b.unread.iter().map(|i| format!("gmail:{i}")).collect();
    let present: HashSet<String> = b.present.iter().map(|i| format!("gmail:{i}")).collect();
    let since_s = time::fmt(time::now_utc() - CDuration::days(DAYS - 1));
    let uid = acct.user_id.clone();
    state
        .db
        .tx(move |tx| {
            let mut st = tx.prepare("SELECT external_id, received_at FROM mail_messages WHERE user_id = ?1")?;
            let all: Vec<(String, String)> = st.query_map([&uid], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
            drop(st);
            for (ext, at) in all.into_iter().filter(|(e, _)| !e.starts_with(SENT)) {
                if at >= since_s && !present.contains(&ext) {
                    tx.execute("DELETE FROM mail_messages WHERE user_id = ?1 AND external_id = ?2", params![uid, ext])?;
                } else {
                    tx.execute("UPDATE mail_messages SET unread = ?3 WHERE user_id = ?1 AND external_id = ?2", params![uid, ext, unread.contains(&ext) as i64])?;
                }
            }
            Ok(())
        })
        .await?;
    Ok(added)
}

/// Lets go of email older than [`KEEP_DAYS`], except in threads the person shared.
pub async fn prune(state: &AppState, uid: &str) -> Result<usize> {
    let cutoff = time::fmt(time::now_utc() - CDuration::days(KEEP_DAYS));
    let uid = uid.to_string();
    state
        .db
        .call(move |c| {
            Ok(c.execute(
                "DELETE FROM mail_messages WHERE user_id = ?1 AND received_at < ?2
                   AND thread_key NOT IN (SELECT thread_key FROM mail_shares WHERE owner_id = ?1)",
                params![uid, cutoff],
            )?)
        })
        .await
}
