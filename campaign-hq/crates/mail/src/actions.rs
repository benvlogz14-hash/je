//! What a press does to the mailbox itself: read or unread, Archive, Delete (to the Trash folder), and Undo.
//! Only the mailbox's owner gets here (the routes check), and an Undo belongs to the person who pressed.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Instant;

use hq_core::prelude::*;

use crate::change::{self, Dest, Spot};
use crate::imap::Place;
use crate::store::{self, Mail};
use crate::sync::{self, Account};
use crate::{place, send};

/// How long Undo works.
const UNDO: Duration = Duration::from_secs(600);

/// Whether emails can be deleted, archived and marked in the mailbox itself, and if not, why.
pub fn can_change(a: &Account) -> std::result::Result<(), &'static str> {
    if a.sample || a.kind == "imap" {
        return Ok(());
    }
    Err("This address is connected with Google sign-in, which only lets Campaign HQ read. Delete it in Gmail, or connect the address with an app password.")
}

/// A row as it was, to put back.
#[derive(Clone)]
struct Kept {
    id: String,
    external_id: String,
    received_at: String,
    unread: i64,
    read_here: i64,
    nonce: Vec<u8>,
    sealed: Vec<u8>,
    sample: i64,
    created_at: String,
}

struct Undo {
    at: Instant,
    user_id: String,
    mailbox: String,
    thread: String,
    dest: Dest,
    /// The emails that were moved on the server: their Message-ID and where they were.
    moved: Vec<(String, Place)>,
    rows: Vec<Kept>,
    needs_reply: bool,
}

static UNDOS: LazyLock<Mutex<HashMap<String, Undo>>> = LazyLock::new(Default::default);
/// One thing at a time per mailbox (a change) or per email (reading it whole), in the order they were pressed.
static LINE: LazyLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = LazyLock::new(Default::default);

pub(crate) fn line(mailbox: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut l = LINE.lock().unwrap();
    l.retain(|_, m| Arc::strong_count(m) > 1);
    l.entry(mailbox.to_string()).or_default().clone()
}

/// Marks emails read or unread in the mailbox itself.
pub async fn seen(state: &AppState, acct: &Account, mails: &[&Mail], read: bool) -> Result<()> {
    let spots: Vec<Spot> = mails.iter().filter_map(|m| place::spot(&m.external_id)).collect();
    if spots.is_empty() || acct.kind != "imap" || acct.sample {
        return Ok(());
    }
    let l = line(&acct.user_id);
    let _turn = l.lock().await;
    change::seen(&sync::login(state, acct).await?, &spots, read).await
}

/// Opening an email marks it read in the mailbox too, without making the person wait for it.
pub fn opened(state: &AppState, acct: &Account, mails: &[Mail]) {
    let new: Vec<Mail> = mails.iter().filter(|m| m.unread && place::in_inbox(&m.external_id)).cloned().collect();
    if new.is_empty() || acct.kind != "imap" || acct.sample {
        return;
    }
    let (state, acct) = (state.clone(), acct.clone());
    tokio::spawn(async move {
        if let Err(e) = seen(&state, &acct, &new.iter().collect::<Vec<_>>(), true).await {
            tracing::info!(error = %e.reason(), "an email could not be marked read in the mailbox");
        }
    });
}

/// Moves a conversation to the Trash, or out of the inbox. Returns what Undo needs.
pub async fn move_out(state: &AppState, user: &User, acct: &Account, thread: &str, dest: Dest) -> Result<String> {
    can_change(acct).map_err(invalid)?;
    let l = line(&acct.user_id);
    let _turn = l.lock().await;
    let mut mails = store::mine(state, &acct.user_id, Some(thread)).await?;
    if dest == Dest::Archive {
        mails.retain(|m| place::in_inbox(&m.external_id));
        if mails.is_empty() {
            return Err(invalid("This is not in your inbox, so there is nothing to archive."));
        }
    }
    if mails.is_empty() {
        return Err(not_found("email"));
    }
    let on_server: Vec<(&Mail, Spot)> = mails.iter().filter_map(|m| place::spot(&m.external_id).map(|s| (m, s))).collect();
    let exts: Vec<String> = mails.iter().map(|m| m.external_id.clone()).collect();
    // A read that is running right now must not bring them back.
    exts.iter().for_each(|e| sync::set_gone(&acct.user_id, e, true));
    if !on_server.is_empty() && !acct.sample {
        let spots: Vec<Spot> = on_server.iter().map(|(_, s)| *s).collect();
        let done = async { change::move_out(&sync::login(state, acct).await?, &spots, dest).await }.await;
        if let Err(e) = done {
            exts.iter().for_each(|e| sync::set_gone(&acct.user_id, e, false));
            return Err(e);
        }
    }
    let moved = on_server.iter().filter_map(|(m, s)| Some((send::msg_id(&m.p.message_id)?, s.place))).collect();
    let (mb, k, list) = (acct.user_id.clone(), thread.to_string(), exts);
    let (rows, needs_reply) = state
        .db
        .tx(move |tx| {
            let mut rows = Vec::new();
            for e in &list {
                let got = tx
                    .query_row(
                        "SELECT id, external_id, received_at, unread, read_here, nonce, sealed, sample, created_at FROM mail_messages WHERE user_id = ?1 AND external_id = ?2",
                        params![mb, e],
                        |r| {
                            Ok(Kept {
                                id: r.get(0)?,
                                external_id: r.get(1)?,
                                received_at: r.get(2)?,
                                unread: r.get(3)?,
                                read_here: r.get(4)?,
                                nonce: r.get(5)?,
                                sealed: r.get(6)?,
                                sample: r.get(7)?,
                                created_at: r.get(8)?,
                            })
                        },
                    )
                    .optional()?;
                rows.extend(got);
                tx.execute("DELETE FROM mail_messages WHERE user_id = ?1 AND external_id = ?2", params![mb, e])?;
            }
            let n = tx.execute("UPDATE mail_threads SET needs_reply = 0 WHERE user_id = ?1 AND thread_key = ?2 AND needs_reply = 1", params![mb, k])?;
            Ok((rows, n > 0))
        })
        .await?;
    let token = ids::new_id("undo");
    let mut u = UNDOS.lock().unwrap();
    u.retain(|_, x| x.at.elapsed() < UNDO);
    u.insert(token.clone(), Undo { at: Instant::now(), user_id: user.id.clone(), mailbox: acct.user_id.clone(), thread: thread.to_string(), dest, moved, rows, needs_reply });
    Ok(token)
}

/// Puts a conversation back. Returns its key.
pub async fn undo(state: &AppState, user: &User, token: &str) -> Result<String> {
    let late = || invalid("It is too late to undo that here. Deleted email stays in the Trash folder of your mailbox for a while.");
    let u = {
        let mut all = UNDOS.lock().unwrap();
        all.retain(|_, x| x.at.elapsed() < UNDO);
        if !all.get(token).is_some_and(|x| x.user_id == user.id) {
            return Err(late());
        }
        all.remove(token).ok_or_else(late)?
    };
    let acct = sync::account(state, &u.mailbox).await?.filter(|a| store::owns(&user.id, &a.user_id)).ok_or_else(|| not_found("mailbox"))?;
    let l = line(&acct.user_id);
    let _turn = l.lock().await;
    if !u.moved.is_empty() && !acct.sample {
        let back = async { change::put_back(&sync::login(state, &acct).await?, u.dest, &u.moved).await }.await;
        match back {
            Ok(n) if n > 0 => {}
            r => {
                // It can be tried again.
                let token = token.to_string();
                UNDOS.lock().unwrap().insert(token, u);
                return Err(r.err().unwrap_or_else(|| invalid("We could not find that email to put it back. Look in the Trash folder of your mailbox.")));
            }
        }
    }
    u.rows.iter().for_each(|r| sync::set_gone(&acct.user_id, &r.external_id, false));
    let (mb, thread, rows, needs) = (acct.user_id.clone(), u.thread.clone(), u.rows, u.needs_reply);
    state
        .db
        .tx(move |tx| {
            for r in &rows {
                tx.execute(
                    "INSERT OR IGNORE INTO mail_messages (id, user_id, external_id, thread_key, received_at, unread, read_here, nonce, sealed, sample, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                    params![r.id, mb, r.external_id, thread, r.received_at, r.unread, r.read_here, r.nonce, r.sealed, r.sample, r.created_at],
                )?;
            }
            if needs {
                tx.execute("UPDATE mail_threads SET needs_reply = 1 WHERE user_id = ?1 AND thread_key = ?2", params![mb, thread])?;
            }
            Ok(())
        })
        .await?;
    if !acct.sample {
        // Moving gave the emails new numbers. They are read before anyone else gets a turn: until then, another Delete or
        // Archive would point at the old numbers, change nothing in the mailbox, and the email would come back.
        sync::queue(state, &acct.user_id).await?;
        let _ = tokio::time::timeout(Duration::from_secs(20), sync::check(state, &acct.user_id)).await;
    }
    Ok(u.thread)
}
