//! Where each person's email is kept, and the one rule about it: it is theirs.
//!
//! Every email is sealed (XChaCha20-Poly1305) with a key that belongs to that one person (`mail.<user id>.key`,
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

pub fn key_name(user_id: &str) -> String {
    format!("mail.{user_id}.key")
}

/// The person's mail key, made the first time it is needed.
pub async fn key(state: &AppState, user_id: &str) -> Result<[u8; 32]> {
    let name = key_name(user_id);
    if let Some(k) = state.secrets.get(&name).await? {
        let bytes = base64::engine::general_purpose::STANDARD.decode(k.trim()).map_err(|_| internal("bad mail key"))?;
        return bytes.try_into().map_err(|_| internal("bad mail key length"));
    }
    let mut k = [0u8; 32];
    rand::rng().fill_bytes(&mut k);
    state.secrets.set(&name, &base64::engine::general_purpose::STANDARD.encode(k)).await?;
    Ok(k)
}

/// The key if the person has one (None after a disconnect).
pub async fn key_if_any(state: &AppState, user_id: &str) -> Result<Option<[u8; 32]>> {
    match state.secrets.get(&key_name(user_id)).await? {
        None => Ok(None),
        Some(k) => {
            let bytes = base64::engine::general_purpose::STANDARD.decode(k.trim()).map_err(|_| internal("bad mail key"))?;
            Ok(Some(bytes.try_into().map_err(|_| internal("bad mail key length"))?))
        }
    }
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

/// The person's own email (all of it, or one thread), opened with their own key. Nobody else's key is ever used,
/// so this cannot return anyone else's mail.
pub async fn mine(state: &AppState, user_id: &str, thread: Option<&str>) -> Result<Vec<Mail>> {
    let Some(k) = key_if_any(state, user_id).await? else {
        return Ok(Vec::new());
    };
    let uid = user_id.to_string();
    let t = thread.map(str::to_string);
    let rs = state.db.call(move |c| rows(c, &uid, t.as_deref())).await?;
    Ok(rs
        .into_iter()
        .filter_map(|r| {
            let p = open(&k, &aad(user_id, &r.external_id), &r.nonce, &r.sealed)?;
            Some(Mail { id: r.id, thread_key: r.thread_key, received_at: r.received_at, unread: r.unread, p })
        })
        .collect())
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
                "SELECT s.id, s.owner_id, s.thread_key, s.audience, s.note, s.created_at, u.name AS owner_name
                 FROM mail_shares s LEFT JOIN users u ON u.id = s.owner_id
                 WHERE s.id = ?1 AND s.owner_id <> ?2
                   AND ((s.audience = 'team' AND ?3 = 1)
                        OR EXISTS (SELECT 1 FROM mail_share_people p WHERE p.share_id = s.id AND p.user_id = ?2))",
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

/// Saves one email for its owner (sealed). Returns false when it was already there.
pub async fn save(state: &AppState, user_id: &str, external_id: &str, conversation: &str, received_at: &str, unread: bool, p: &Parsed, sample: bool) -> Result<bool> {
    let k = key(state, user_id).await?;
    let (nonce, sealed) = seal(&k, &aad(user_id, external_id), p)?;
    let tk = thread_key(user_id, conversation);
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

/// Removes everything about a person's email: their messages, threads, shares, account and every secret
/// (password, sign-in, the key that opens the sealed rows).
pub async fn wipe(state: &AppState, user_id: &str) -> Result<()> {
    let uid = user_id.to_string();
    state
        .db
        .tx(move |tx| {
            tx.execute("DELETE FROM mail_share_people WHERE share_id IN (SELECT id FROM mail_shares WHERE owner_id = ?1)", [&uid])?;
            tx.execute("DELETE FROM mail_shares WHERE owner_id = ?1", [&uid])?;
            tx.execute("DELETE FROM mail_threads WHERE user_id = ?1", [&uid])?;
            tx.execute("DELETE FROM mail_messages WHERE user_id = ?1", [&uid])?;
            tx.execute("DELETE FROM mail_accounts WHERE user_id = ?1", [&uid])?;
            Ok(())
        })
        .await?;
    state.secrets.delete_prefix(&format!("mail.{user_id}.")).await?;
    Ok(())
}
