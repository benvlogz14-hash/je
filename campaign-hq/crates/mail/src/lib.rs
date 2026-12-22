//! The candidate's own email, read only, private to them.
//!
//! Each person connects their own mailbox (Settings, Connections, Email): an app password over IMAP (the default;
//! Gmail, Outlook, iCloud, Yahoo or any IMAP server) or Google sign-in with the `gmail.readonly` scope through the
//! campaign's own Google project. The last 30 days of the inbox are copied here, then new mail every few minutes.
//! Every email is sealed with that person's own key ([`store`]); no route takes another person's id, so nobody else,
//! the campaign's owner included, can read it. The person can share one thread with the team or chosen people, and
//! take it back. Nothing is ever sent from here: this build only reads.
//!
//! Other parts of Campaign HQ use [`facts_for`] (the morning brief, for the person's own brief only).

pub mod connector;
pub mod gmail;
pub mod imap;
mod routes;
pub mod sample;
pub mod standin;
pub mod store;
pub mod sync;
pub mod text;

use hq_core::prelude::*;

pub const MIGRATIONS: &[(&str, &str)] = &[(
    "mail_001_mailboxes",
    "CREATE TABLE mail_accounts (
        user_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,             -- imap | gmail
        address TEXT NOT NULL,
        provider TEXT NOT NULL,         -- gmail | outlook | icloud | yahoo | other | practice
        host TEXT,
        port INTEGER,
        tls INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'connected',  -- connected | error
        last_error TEXT,
        uid_validity INTEGER,
        last_uid INTEGER,
        connected_at TEXT NOT NULL,
        last_sync_at TEXT,
        next_sync_at TEXT,
        sample INTEGER NOT NULL DEFAULT 0
    );
    -- One row per email. Everything that says what it is (who, subject, words) is in `sealed`, encrypted with the
    -- owner's own key; only the time, the unread mark and a hashed thread key are in the clear.
    CREATE TABLE mail_messages (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        external_id TEXT NOT NULL,
        thread_key TEXT NOT NULL,
        received_at TEXT NOT NULL,
        unread INTEGER NOT NULL DEFAULT 0,
        read_here INTEGER NOT NULL DEFAULT 0,
        nonce BLOB NOT NULL,
        sealed BLOB NOT NULL,
        sample INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE (user_id, external_id)
    );
    CREATE INDEX mail_messages_user ON mail_messages (user_id, received_at);
    CREATE INDEX mail_messages_thread ON mail_messages (user_id, thread_key);
    CREATE TABLE mail_threads (
        user_id TEXT NOT NULL,
        thread_key TEXT NOT NULL,
        needs_reply INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, thread_key)
    );
    CREATE TABLE mail_shares (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        thread_key TEXT NOT NULL,
        audience TEXT NOT NULL,         -- team | people
        note TEXT,
        created_at TEXT NOT NULL,
        sample INTEGER NOT NULL DEFAULT 0,
        UNIQUE (owner_id, thread_key)
    );
    CREATE TABLE mail_share_people (
        share_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        PRIMARY KEY (share_id, user_id)
    );",
)];

pub fn module() -> ModuleDef {
    ModuleDef::new("mail", routes::routes)
        .migrations(MIGRATIONS)
        .public_routes(routes::public_routes)
        .jobs(jobs)
        .start(|state| {
            Box::pin(async move {
                state.services.add_connector(std::sync::Arc::new(connector::Email));
                // The practice mailbox: dev mode only, when asked for (the browser tests connect to it).
                if state.cfg.dev && std::env::var("HQ_MAIL_STANDIN").map(|v| v == "1").unwrap_or(false) && imap::practice().is_none() {
                    let mb = std::sync::Arc::new(std::sync::Mutex::new(sample::practice_mailbox()));
                    match standin::imap(mb).await {
                        Ok(a) => tracing::info!(%a, "practice mailbox ready"),
                        Err(e) => tracing::warn!(error = %e, "practice mailbox could not start"),
                    }
                }
                Ok(())
            })
        })
}

fn jobs(r: &mut JobRegistry) {
    r.on("mail.tick", |state: AppState, _job: Job| async move {
        sync::tick(&state).await?;
        Ok(())
    });
    r.every("mail.tick", Duration::from_secs(60));
    r.on("mail.sync", |state: AppState, job: Job| async move {
        if let Some(uid) = job.payload["user_id"].as_str() {
            sync::run(&state, uid).await?;
        }
        Ok(())
    });
}

/// What the morning brief may say about a person's own email: whether it is connected, how many are unread, and the
/// threads that need a reply or are unread (newest first, at most `limit`). Only ever called for that person's own
/// brief: `user_id` is the brief's owner.
pub async fn facts_for(state: &AppState, user_id: &str, limit: usize) -> Result<Option<Value>> {
    let Some(acct) = sync::account(state, user_id).await? else { return Ok(None) };
    let mails = store::mine(state, user_id, None).await?;
    let uid = user_id.to_string();
    let needs: std::collections::HashSet<String> = state
        .db
        .call(move |c| {
            let mut st = c.prepare("SELECT thread_key FROM mail_threads WHERE user_id = ?1 AND needs_reply = 1")?;
            let v = st.query_map([&uid], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<_>>()?;
            Ok(v)
        })
        .await?;
    let groups = routes::group(&mails);
    let unread = mails.iter().filter(|m| m.unread).count();
    let mut list = Vec::new();
    for (key, ms) in &groups {
        let nr = needs.contains(key);
        let un = ms.iter().any(|m| m.unread);
        if !(nr || un) {
            continue;
        }
        let m = ms[0];
        let who = if m.p.from_name.is_empty() { m.p.from_addr.clone() } else { m.p.from_name.clone() };
        list.push(json!({
            "from": who,
            "subject": ms[ms.len() - 1].p.subject,
            "snippet": m.p.snippet.chars().take(140).collect::<String>(),
            "needs_reply": nr,
            "unread": un,
            "received_at": m.received_at,
        }));
    }
    // Needs-reply first, then newest.
    list.sort_by(|a, b| {
        b["needs_reply"].as_bool().cmp(&a["needs_reply"].as_bool()).then(b["received_at"].as_str().cmp(&a["received_at"].as_str()))
    });
    let needs_count = list.iter().filter(|v| v["needs_reply"] == json!(true)).count();
    list.truncate(limit);
    Ok(Some(json!({
        "address": acct.address,
        "status": acct.status,
        "unread": unread,
        "needs_reply": needs_count,
        "threads": list,
    })))
}
