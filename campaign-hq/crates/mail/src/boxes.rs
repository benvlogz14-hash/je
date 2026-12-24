//! Adding a mailbox to a person: which id it gets, the limit, and never the same address twice.

use hq_core::prelude::*;

use crate::sync::{self, Account};
use crate::{actions, send, store};

/// The most addresses one person can connect.
pub const MAX: usize = 10;

/// The colours an address can have in the list. The pages know what each one looks like.
pub const COLORS: &[&str] = &["blue", "red", "green", "yellow", "purple", "orange", "teal", "pink", "brown", "gray"];

/// Gives every address without a colour a free one (one connected before there were colours: the same one each time).
pub fn color_in(all: &mut [Account]) {
    for i in 0..all.len() {
        if all[i].color.is_none() {
            all[i].color = Some(free_color(all).into());
        }
    }
}

/// The first colour none of these addresses has.
fn free_color(all: &[Account]) -> &'static str {
    COLORS.iter().find(|c| !all.iter().any(|a| a.color.as_deref() == Some(**c))).copied().unwrap_or(COLORS[all.len() % COLORS.len()])
}

pub struct New {
    pub kind: &'static str,
    pub address: String,
    pub provider: String,
    pub host: Option<String>,
    pub port: Option<i64>,
    pub tls: bool,
    pub smtp_host: Option<String>,
    pub smtp_port: Option<i64>,
}

/// What connecting this address would do: add a mailbox (None), or sign in again to one that stopped working.
pub fn check(have: &[Account], kind: &str, address: &str) -> Result<Option<String>> {
    if let Some(a) = have.iter().find(|a| a.address.eq_ignore_ascii_case(address)) {
        if a.kind == kind && a.status == "error" && !a.sample {
            return Ok(Some(a.user_id.clone()));
        }
        return Err(AppError::Conflict(if a.kind != kind {
            "You already connected that address the other way. Disconnect it first, then connect it again.".into()
        } else {
            "You already connected that address.".into()
        }));
    }
    if have.len() >= MAX {
        return Err(invalid(format!("You can connect up to {MAX} addresses. Disconnect one you no longer need first.")));
    }
    Ok(None)
}

/// Writes the mailbox down and returns its id. The first one's id is the person's user id; the others get a random
/// ending. An address that stopped working and is signed in to again keeps its id, its email and its shares.
pub async fn add(state: &AppState, user: &User, n: New) -> Result<String> {
    let uid = user.id.clone();
    // The timer leaves it alone until its password is saved (the caller queues the first read).
    let next = time::fmt(time::now_utc() + chrono::Duration::minutes(2));
    state
        .db
        .tx(move |tx| {
            let have = sync::account_rows(tx, &uid)?;
            if let Some(id) = check(&have, n.kind, &n.address)? {
                tx.execute(
                    "UPDATE mail_accounts SET provider = ?2, host = ?3, port = ?4, tls = ?5, smtp_host = ?6, smtp_port = ?7,
                            status = 'connected', last_error = NULL, fails = 0, next_sync_at = ?8 WHERE user_id = ?1",
                    params![id, n.provider, n.host, n.port, n.tls as i64, n.smtp_host, n.smtp_port, next],
                )?;
                return Ok(id);
            }
            let id = if have.iter().any(|a| a.user_id == uid) { store::new_mailbox_id(&uid) } else { uid };
            // Addresses from before there were colours keep the one they are shown with.
            for a in &have {
                tx.execute("UPDATE mail_accounts SET color = ?2 WHERE user_id = ?1", params![a.user_id, a.color])?;
            }
            let color = free_color(&have);
            tx.execute(
                "INSERT INTO mail_accounts (user_id, kind, address, provider, host, port, tls, status, connected_at, next_sync_at, smtp_host, smtp_port, conn, color)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'connected', ?8, ?9, ?10, ?11, ?12, ?13)",
                params![id, n.kind, n.address, n.provider, n.host, n.port, n.tls as i64, time::now(), next, n.smtp_host, n.smtp_port, ids::new_id("con"), color],
            )?;
            Ok(id)
        })
        .await
}

/// The person's mailbox with this id, or a 404: nobody else's is ever found.
pub async fn one(state: &AppState, user: &User, mailbox: &str) -> Result<Account> {
    if !store::owns(&user.id, mailbox) {
        return Err(not_found("mailbox"));
    }
    sync::accounts(state, &user.id).await?.into_iter().find(|a| a.user_id == mailbox).ok_or_else(|| not_found("mailbox"))
}

/// A mailbox as the screens list it. `last_error` is why the last check failed, also when it is being tried again
/// quietly; `status` turns to error when the person has to know without asking.
pub fn json(a: &Account, unread: i64, kept: i64) -> Value {
    let can = send::can_send(a);
    let change = actions::can_change(a);
    json!({
        "id": a.user_id, "address": a.address, "provider": a.provider, "kind": a.kind, "status": a.status,
        "last_error": a.last_error, "last_sync_at": a.last_sync_at, "unread": unread, "sample": a.sample,
        "practice": send::is_practice(a), "can_send": can.is_ok(), "why_not_send": can.err(),
        "checking": sync::checking(&a.user_id), "kept": kept, "color": a.color,
        "getting": !a.sample && a.status != "error" && (a.more || (a.last_sync_at.is_none() && a.last_error.is_none())),
        "sign_in": a.status == "error" && a.fails == 0,
        "label": a.label, "can_change": change.is_ok(),
    })
}
