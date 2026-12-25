//! Where each person's email is kept, and the one rule about it: it is theirs.
//!
//! A person can connect several addresses. Each one is a mailbox with its own id, which is what the `user_id` column
//! of the `mail_*` tables holds: the person's user id for the first, `<user id>~<short random>` for the others.
//! [`owns`] is the one rule for whose mailbox an id is, and [`mailboxes_of`] lists a person's.
//!
//! Every email is sealed (XChaCha20-Poly1305) with a key that belongs to that one mailbox (`mail.<mailbox id>.key`,
//! kept in the encrypted secrets store). Only the time it arrived, whether it is unread and a hashed thread key stay
//! in the clear, so the list can be sorted without opening anything. Disconnecting deletes the key with the rows,
//! so a copy of the database made before then cannot be read either.
//!
//! Who may read what is decided here and nowhere else: [`mine`] for the person's own mailbox, [`shared_with`] for a
//! thread its owner shared. The owner of the campaign has no way around either.

use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use hq_core::prelude::*;
use rand::RngCore;
use sha2::{Digest, Sha256};

use crate::text::Parsed;

/// Between the user id and the random part in an extra mailbox's id (never part of a user id).
pub const SEP: char = '~';

/// Whether this mailbox is this person's. Every route that is given a mailbox id asks here first.
pub fn owns(user_id: &str, mailbox: &str) -> bool {
    !user_id.is_empty() && (mailbox == user_id || mailbox.strip_prefix(user_id).is_some_and(|r| r.len() > 1 && r.starts_with(SEP)))
}

/// The user id of a mailbox's owner.
pub fn owner_of(mailbox: &str) -> &str {
    mailbox.split(SEP).next().unwrap_or(mailbox)
}

/// SQL for the owner's user id of the mailbox id in `col` (a column name written in the code, never outside text).
pub fn owner_sql(col: &str) -> String {
    format!("(CASE WHEN instr({col}, '~') > 0 THEN substr({col}, 1, instr({col}, '~') - 1) ELSE {col} END)")
}

/// An id for one more mailbox of this person.
pub fn new_mailbox_id(user_id: &str) -> String {
    format!("{user_id}{SEP}{}", ids::short_code(10))
}

/// The ids of a person's mailboxes, the first one connected first.
pub async fn mailboxes_of(state: &AppState, user_id: &str) -> Result<Vec<String>> {
    Ok(crate::sync::accounts(state, user_id).await?.into_iter().map(|a| a.user_id).collect())
}

/// Which of this person's mailboxes a thread is in. None when it is in none of them (the caller answers 404).
pub async fn mailbox_of_thread(state: &AppState, user_id: &str, thread: &str) -> Result<Option<String>> {
    let (uid, t) = (user_id.to_string(), thread.to_string());
    let found: Vec<String> = state
        .db
        .call(move |c| {
            let mut st = c.prepare(&format!("SELECT DISTINCT user_id FROM mail_messages WHERE thread_key = ?1 AND {} = ?2", owner_sql("user_id")))?;
            let v = st.query_map(params![t, uid], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
            Ok(v)
        })
        .await?;
    Ok(found.into_iter().find(|m| owns(user_id, m)))
}

pub fn key_name(user_id: &str) -> String {
    format!("mail.{user_id}.key")
}

/// A saved secret, or None when there is none. One that the program's own key no longer opens (that key was replaced)
/// counts as none too: what it protected is read again from the mailbox, or signed in to again.
pub(crate) async fn secret(state: &AppState, name: &str) -> Result<Option<String>> {
    match state.secrets.get(name).await {
        Err(e) if e.reason().contains("could not be decrypted") => {
            tracing::warn!("a saved mail secret does not open any more (the program's key changed)");
            Ok(None)
        }
        r => r,
    }
}

/// The person's mail key, made the first time it is needed.
pub async fn key(state: &AppState, user_id: &str) -> Result<[u8; 32]> {
    if let Some(k) = key_if_any(state, user_id).await? {
        return Ok(k);
    }
    let mut k = [0u8; 32];
    rand::rng().fill_bytes(&mut k);
    state.secrets.set(&key_name(user_id), &base64::engine::general_purpose::STANDARD.encode(k)).await?;
    Ok(k)
}

/// The key if the person has one (None after a disconnect).
pub async fn key_if_any(state: &AppState, user_id: &str) -> Result<Option<[u8; 32]>> {
    let k = secret(state, &key_name(user_id)).await?;
    Ok(k.and_then(|k| base64::engine::general_purpose::STANDARD.decode(k.trim()).ok()?.try_into().ok()))
}

pub fn seal(key: &[u8; 32], aad: &str, p: &Parsed) -> Result<(Vec<u8>, Vec<u8>)> {
    let mut nonce = [0u8; 24];
    rand::rng().fill_bytes(&mut nonce);
    let msg = serde_json::to_vec(p)?;
    let ct = XChaCha20Poly1305::new(key.into())
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: &msg, aad: aad.as_bytes() })
        .map_err(|_| internal("could not seal an email"))?;
    Ok((nonce.to_vec(), ct))
}

pub fn open(key: &[u8; 32], aad: &str, nonce: &[u8], ct: &[u8]) -> Option<Parsed> {
    if nonce.len() != 24 {
        return None;
    }
    let pt = XChaCha20Poly1305::new(key.into())
        .decrypt(XNonce::from_slice(nonce), Payload { msg: ct, aad: aad.as_bytes() })
        .ok()?;
    serde_json::from_slice(&pt).ok()
}

/// The associated data that ties a sealed email to its owner and its row (a row copied to someone else's mailbox
/// would not open).
pub fn aad(user_id: &str, external_id: &str) -> String {
    format!("{user_id}|{external_id}")
}

/// A thread key that says nothing about the thread: a hash of the owner and the conversation's first message id
/// (or Gmail's thread id, or the subject without "Re:" when there is no id at all).
pub fn thread_key(user_id: &str, conversation: &str) -> String {
    let d = Sha256::digest(format!("{user_id}\u{1f}{}", conversation.trim().to_ascii_lowercase()).as_bytes());
    format!("t{}", &hex::encode(d)[..24])
}

pub fn conversation_of(p: &Parsed, external_id: &str) -> String {
    if !p.root_id.is_empty() {
        return format!("id:{}", p.root_id);
    }
    let mut s = p.subject.trim().to_ascii_lowercase();
    loop {
        let t = s.trim_start();
        let stripped = ["re:", "fw:", "fwd:", "aw:"].iter().find_map(|x| t.strip_prefix(x));
        match stripped {
            Some(r) => s = r.to_string(),
            None => break,
        }
    }
    let s = s.trim();
    if s.is_empty() || s == "(no subject)" {
        format!("ext:{external_id}")
    } else {
        format!("subject:{s}")
    }
}

/// One stored email, opened.
#[derive(Clone, Debug, Serialize)]
pub struct Mail {
    pub id: String,
    /// The id of the mailbox it is in.
    #[serde(skip)]
    pub mailbox: String,
    /// Which email it is in the mailbox (see [`crate::place`]).
    #[serde(skip)]
    pub external_id: String,
    pub thread_key: String,
    pub received_at: String,
    pub unread: bool,
    #[serde(flatten)]
    pub p: Parsed,
}

#[derive(Debug)]
struct Row {
    id: String,
    external_id: String,
    thread_key: String,
    received_at: String,
    unread: bool,
    nonce: Vec<u8>,
    sealed: Vec<u8>,
}

fn rows(c: &Connection, user_id: &str, thread: Option<&str>) -> Result<Vec<Row>> {
    let sql = format!(
        "SELECT id, external_id, thread_key, received_at, unread AND NOT read_here, nonce, sealed FROM mail_messages
         WHERE user_id = ?1 {} ORDER BY received_at DESC, id DESC",
        if thread.is_some() { "AND thread_key = ?2" } else { "" }
    );
    let mut st = c.prepare(&sql)?;
    let map = |r: &rusqlite::Row| -> rusqlite::Result<Row> {
        Ok(Row {
            id: r.get(0)?,
            external_id: r.get(1)?,
            thread_key: r.get(2)?,
            received_at: r.get(3)?,
            unread: r.get::<_, i64>(4)? != 0,
            nonce: r.get(5)?,
            sealed: r.get(6)?,
        })
    };
    let out = match thread {
        Some(t) => st.query_map(params![user_id, t], map)?.collect::<rusqlite::Result<Vec<_>>>()?,
        None => st.query_map(params![user_id], map)?.collect::<rusqlite::Result<Vec<_>>>()?,
    };
    Ok(out)
}

/// The email in one mailbox (all of it, or one thread), opened with that mailbox's own key. No other key is ever used,
/// so this cannot return anyone else's mail. The caller has checked whose mailbox it is ([`owns`]).
pub async fn mine(state: &AppState, user_id: &str, thread: Option<&str>) -> Result<Vec<Mail>> {
    let Some(k) = key_if_any(state, user_id).await? else {
        return Ok(Vec::new());
    };
    let uid = user_id.to_string();
    let t = thread.map(str::to_string);
    let rs = state.db.call(move |c| rows(c, &uid, t.as_deref())).await?;
    let all = rs.len();
    let out: Vec<Mail> = rs
        .into_iter()
        .filter_map(|r| {
            let p = open(&k, &aad(user_id, &r.external_id), &r.nonce, &r.sealed)?;
            Some(Mail { id: r.id, mailbox: user_id.to_string(), external_id: r.external_id, thread_key: r.thread_key, received_at: r.received_at, unread: r.unread, p })
        })
        .collect();
    if out.len() < all {
        // Never just hidden: the mailbox is read again, which replaces them.
        crate::sync::mend(state, user_id).await;
    }
    Ok(out)
}

/// The email in all of a person's own mailboxes, or in one of them (`only`, which must be theirs).
pub async fn mine_all(state: &AppState, user_id: &str, only: Option<&str>) -> Result<Vec<Mail>> {
    let mut out = Vec::new();
    for mb in mailboxes_of(state, user_id).await? {
        if only.is_none_or(|o| o == mb) {
            out.extend(mine(state, &mb, None).await?);
        }
    }
    out.sort_by(|a, b| b.received_at.cmp(&a.received_at).then_with(|| b.id.cmp(&a.id)));
    Ok(out)
}

/// A shared thread, opened for someone it was shared with. None (a 404 to the caller) when the share does not
/// exist, was taken back, or does not include this person.
pub async fn shared_with(state: &AppState, viewer: &User, share_id: &str) -> Result<Option<(Value, Vec<Mail>)>> {
    let sid = share_id.to_string();
    let vid = viewer.id.clone();
    let team_ok = viewer.can(Perm::UseTeam);
    let share: Option<Value> = state
        .db
        .call(move |c| {
            db::row(
                c,
                &format!(
                    "SELECT s.id, s.owner_id, s.thread_key, s.audience, s.note, s.created_at, u.name AS owner_name
                 FROM mail_shares s LEFT JOIN users u ON u.id = {owner}
                 WHERE s.id = ?1 AND {owner} <> ?2
                   AND ((s.audience = 'team' AND ?3 = 1)
                        OR EXISTS (SELECT 1 FROM mail_share_people p WHERE p.share_id = s.id AND p.user_id = ?2))",
                    owner = owner_sql("s.owner_id")
                ),
                params![sid, vid, team_ok as i64],
            )
        })
        .await?;
    let Some(share) = share else { return Ok(None) };
    let owner = share["owner_id"].as_str().unwrap_or("").to_string();
    let thread = share["thread_key"].as_str().unwrap_or("").to_string();
    let mails = mine(state, &owner, Some(&thread)).await?;
    if mails.is_empty() {
        return Ok(None);
    }
    Ok(Some((share, mails)))
}

/// Saves one email in a mailbox (sealed). Returns false when it was already there.
pub async fn save(state: &AppState, user_id: &str, external_id: &str, conversation: &str, received_at: &str, unread: bool, p: &Parsed, sample: bool) -> Result<bool> {
    save_in(state, user_id, external_id, &thread_key(user_id, conversation), received_at, unread, p, sample).await
}

/// The same, into a thread whose key is already known (an answer goes into the thread it answers).
pub async fn save_in(state: &AppState, user_id: &str, external_id: &str, thread: &str, received_at: &str, unread: bool, p: &Parsed, sample: bool) -> Result<bool> {
    let k = key(state, user_id).await?;
    let (nonce, sealed) = seal(&k, &aad(user_id, external_id), p)?;
    let tk = thread.to_string();
    let (uid, ext, at) = (user_id.to_string(), external_id.to_string(), received_at.to_string());
    state
        .db
        .call(move |c| {
            let n = c.execute(
                "INSERT INTO mail_messages (id, user_id, external_id, thread_key, received_at, unread, nonce, sealed, sample, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(user_id, external_id) DO NOTHING",
                params![ids::new_id("eml"), uid, ext, tk, at, unread as i64, nonce, sealed, sample as i64, time::now()],
            )?;
            Ok(n > 0)
        })
        .await
}

/// A read of one mailbox that is going on: the connection it belongs to and the key its emails are sealed with. What a
/// read saves counts only while that same connection is there, so disconnecting in the middle of one leaves nothing.
#[derive(Clone)]
pub struct Reading {
    pub mailbox: String,
    pub stamp: String,
    pub key: [u8; 32],
}

/// SQL for what tells one connection of an address from the next.
pub const STAMP: &str = "COALESCE(conn, connected_at)";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Saved {
    New,
    Have,
    /// The address was disconnected in the meantime.
    Gone,
}

/// Whether the connection a read belongs to is still there.
pub fn still(c: &Connection, r: &Reading) -> Result<bool> {
    Ok(c.query_row(&format!("SELECT 1 FROM mail_accounts WHERE user_id = ?1 AND {STAMP} = ?2"), params![r.mailbox, r.stamp], |_| Ok(())).optional()?.is_some())
}

/// Saves one email a read brought in.
pub async fn save_read(state: &AppState, r: &Reading, external_id: &str, conversation: &str, received_at: &str, unread: bool, p: &Parsed) -> Result<Saved> {
    let (nonce, sealed) = seal(&r.key, &aad(&r.mailbox, external_id), p)?;
    let (r, tk) = (r.clone(), thread_key(&r.mailbox, conversation));
    let (ext, at) = (external_id.to_string(), received_at.to_string());
    state
        .db
        .tx(move |tx| {
            if !still(tx, &r)? {
                return Ok(Saved::Gone);
            }
            let n = tx.execute(
                "INSERT INTO mail_messages (id, user_id, external_id, thread_key, received_at, unread, nonce, sealed, sample, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9) ON CONFLICT(user_id, external_id) DO NOTHING",
                params![ids::new_id("eml"), r.mailbox, ext, tk, at, unread as i64, nonce, sealed, time::now()],
            )?;
            Ok(if n > 0 { Saved::New } else { Saved::Have })
        })
        .await
}

/// Which emails are kept in a mailbox and can be opened. Rows that this key does not open are let go, so they are read
/// again instead of staying hidden.
pub async fn kept(state: &AppState, r: &Reading) -> Result<Vec<String>> {
    let r = r.clone();
    state
        .db
        .tx(move |tx| {
            let mut good = Vec::new();
            let mut bad = 0;
            for row in rows(tx, &r.mailbox, None)? {
                if open(&r.key, &aad(&r.mailbox, &row.external_id), &row.nonce, &row.sealed).is_some() {
                    good.push(row.external_id);
                } else if still(tx, &r)? {
                    tx.execute("DELETE FROM mail_messages WHERE id = ?1", [&row.id])?;
                    bad += 1;
                }
            }
            if bad > 0 {
                tracing::warn!(bad, "emails that could not be opened are read again");
            }
            Ok(good)
        })
        .await
}

/// One email by its id, with the person's own mailbox it is in. None for anyone else's.
pub async fn one(state: &AppState, user_id: &str, id: &str) -> Result<Option<Mail>> {
    let mid = id.to_string();
    let found: Option<(String, String)> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT user_id, thread_key FROM mail_messages WHERE id = ?1", [&mid], |r| Ok((r.get(0)?, r.get(1)?))).optional()?))
        .await?;
    let Some((mailbox, thread)) = found.filter(|(m, _)| owns(user_id, m)) else { return Ok(None) };
    Ok(mine(state, &mailbox, Some(&thread)).await?.into_iter().find(|m| m.id == id))
}

/// Writes down more about an email already kept (its full list of attachments).
pub async fn update(state: &AppState, m: &Mail) -> Result<()> {
    let k = key(state, &m.mailbox).await?;
    let (nonce, sealed) = seal(&k, &aad(&m.mailbox, &m.external_id), &m.p)?;
    let (id, mb) = (m.id.clone(), m.mailbox.clone());
    state
        .db
        .call(move |c| {
            c.execute("UPDATE mail_messages SET nonce = ?3, sealed = ?4 WHERE id = ?1 AND user_id = ?2", params![id, mb, nonce, sealed])?;
            Ok(())
        })
        .await
}

/// Lets go of some emails in one mailbox (they left it).
pub async fn drop_rows(state: &AppState, mailbox: &str, externals: Vec<String>) -> Result<()> {
    let mb = mailbox.to_string();
    state
        .db
        .tx(move |tx| {
            for e in &externals {
                tx.execute("DELETE FROM mail_messages WHERE user_id = ?1 AND external_id = ?2", params![mb, e])?;
            }
            Ok(())
        })
        .await
}

/// Removes everything about one mailbox: its messages, threads, shares, account and every secret
/// (password, sign-in, the key that opens the sealed rows).
pub async fn wipe(state: &AppState, user_id: &str) -> Result<()> {
    let uid = user_id.to_string();
    state
        .db
        .tx(move |tx| {
            tx.execute("DELETE FROM mail_share_people WHERE share_id IN (SELECT id FROM mail_shares WHERE owner_id = ?1)", [&uid])?;
            tx.execute("DELETE FROM mail_shares WHERE owner_id = ?1", [&uid])?;
            // Answers typed for these conversations go with them.
            tx.execute(
                &format!("DELETE FROM mail_drafts WHERE user_id = {} AND key IN (SELECT thread_key FROM mail_messages WHERE user_id = ?1)", owner_sql("?1")),
                [&uid],
            )?;
            tx.execute("DELETE FROM mail_threads WHERE user_id = ?1", [&uid])?;
            tx.execute("DELETE FROM mail_messages WHERE user_id = ?1", [&uid])?;
            tx.execute("DELETE FROM mail_accounts WHERE user_id = ?1", [&uid])?;
            Ok(())
        })
        .await?;
    state.secrets.delete_prefix(&format!("mail.{user_id}.")).await?;
    Ok(())
}
