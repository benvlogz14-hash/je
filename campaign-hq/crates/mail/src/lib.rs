//! Each person's own email, private to them, answered from here.
//!
//! A person connects their own mailboxes, up to ten (the Emails page): an app password over IMAP (the default; Gmail,
//! Outlook, iCloud, Yahoo or any IMAP server) or Google sign-in with the `gmail.readonly` scope through the campaign's
//! own Google project. The last 30 days of each inbox and Sent folder are copied here, then new mail about every minute
//! while the person has Campaign HQ open, all in one list. Older email can be searched for in the mailbox itself.
//! Every email is sealed with that mailbox's own key ([`store`]); every route reaches the signed-in person's own
//! mailboxes only, so nobody else, the campaign's owner included, can read them. The person can share one thread with
//! the team or chosen people, and take it back.
//!
//! An answer or a new email goes out ([`send`], [`smtp`]) only when the mailbox's owner presses Send, from the address
//! they chose, with that mailbox's app password. Reading in the background never changes anything in the mailbox itself; what a
//! person presses does ([`actions`], [`change`]): opening marks read, Archive, and Delete, which moves to the Trash.
//!
//! Other parts of Campaign HQ use [`facts_for`] (the morning brief, for the person's own brief only).

pub mod actions;
pub mod boxes;
pub mod change;
pub mod connector;
pub mod files;
pub mod gmail;
pub mod imap;
pub mod place;
mod routes;
mod drafts;
pub mod sample;
pub mod send;
pub mod smtp;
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
), (
    // `user_id` in these tables is the mailbox's id: the person's user id for their first address, `<user id>~<random>`
    // for the others (see `store::owns`). The sending server is only kept for "another provider".
    "mail_002_sending",
    "ALTER TABLE mail_accounts ADD COLUMN smtp_host TEXT;
     ALTER TABLE mail_accounts ADD COLUMN smtp_port INTEGER;",
), (
    // What the person calls the address, how far the Sent folder was read, and lost connections in a row.
    "mail_003_sent_and_names",
    "ALTER TABLE mail_accounts ADD COLUMN label TEXT;
     ALTER TABLE mail_accounts ADD COLUMN sent_validity INTEGER;
     ALTER TABLE mail_accounts ADD COLUMN sent_uid INTEGER;
     ALTER TABLE mail_accounts ADD COLUMN fails INTEGER NOT NULL DEFAULT 0;",
), (
    // Which connection this is (an address that is disconnected and connected again is a new one), whether there is
    // more to read, and the address's colour in the list.
    "mail_004_connection_and_color",
    "ALTER TABLE mail_accounts ADD COLUMN conn TEXT;
     ALTER TABLE mail_accounts ADD COLUMN more INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE mail_accounts ADD COLUMN color TEXT;",
), (
    // What a person typed and has not sent yet, sealed like their email.
    "mail_005_drafts",
    "CREATE TABLE mail_drafts (user_id TEXT NOT NULL, key TEXT NOT NULL, nonce BLOB NOT NULL, sealed BLOB NOT NULL,
     updated_at TEXT NOT NULL, PRIMARY KEY (user_id, key));",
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
                    if let Err(e) = standin::smtp(Default::default()).await {
                        tracing::warn!(error = %e, "practice sending could not start");
                    }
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

/// What the morning brief may say about a person's own email, over all their addresses: whether it is connected, how
/// many are unread, and the threads that need a reply or are unread (newest first, at most `limit`). Only ever called for that person's own
/// brief: `user_id` is the brief's owner.
pub async fn facts_for(state: &AppState, user_id: &str, limit: usize) -> Result<Option<Value>> {
    let accts = sync::accounts(state, user_id).await?;
    let Some(first) = accts.first() else { return Ok(None) };
    let mails = store::mine_all(state, user_id, None).await?;
    let (needs, _) = routes::flags(state, user_id).await?;
    let groups = routes::group(&mails);
    let unread = mails.iter().filter(|m| m.unread).count();
    let mut list = Vec::new();
    for (key, ms) in &groups {
        let nr = needs.contains(key);
        let un = ms.iter().any(|m| m.unread);
        if !(nr || un) {
            continue;
        }
        let m = routes::newest_in(ms);
        let who = match (&m.p.sent, m.p.from_name.is_empty()) {
            (true, _) => m.p.to.clone(),
            (_, true) => m.p.from_addr.clone(),
            _ => m.p.from_name.clone(),
        };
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
        "address": first.address,
        "addresses": accts.iter().map(|a| &a.address).collect::<Vec<_>>(),
        "status": accts.iter().find(|a| a.status == "error").unwrap_or(first).status,
        "unread": unread,
        "needs_reply": needs_count,
        "threads": list,
    })))
}
