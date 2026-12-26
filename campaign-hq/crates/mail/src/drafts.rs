//! What a person typed and has not sent yet: one per conversation, and one for a new email. It is kept on this
//! computer, sealed with a key of its own, so it is still there after the app is closed. Only the person who typed it
//! can read it: every route looks under the signed-in person's own id.

use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use hq_core::prelude::*;
use rand::RngCore;

use crate::routes::{need, valid_key};

#[derive(Deserialize, Serialize, Default)]
pub struct Draft {
    #[serde(default)]
    pub to: String,
    #[serde(default)]
    pub cc: String,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub body: String,
    /// Names of the files that were attached. The files are not kept, so the person is told to add them again.
    #[serde(default)]
    pub files: Vec<String>,
}

fn check(key: &str) -> Result<()> {
    if key == "new" {
        Ok(())
    } else {
        valid_key(key)
    }
}

async fn cipher(state: &AppState, uid: &str, make: bool) -> Result<Option<XChaCha20Poly1305>> {
    let name = format!("maildraft.{uid}");
    let b64 = base64::engine::general_purpose::STANDARD;
    let saved = crate::store::secret(state, &name).await?.and_then(|k| <[u8; 32]>::try_from(b64.decode(k.trim()).ok()?).ok());
    let key = match saved {
        Some(k) => k,
        None if make => {
            let mut k = [0u8; 32];
            rand::rng().fill_bytes(&mut k);
            state.secrets.set(&name, &b64.encode(k)).await?;
            k
        }
        None => return Ok(None),
    };
    Ok(Some(XChaCha20Poly1305::new(&key.into())))
}

pub async fn read(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    check(&key)?;
    let (uid, k) = (user.id.clone(), key.clone());
    let row: Option<(Vec<u8>, Vec<u8>)> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT nonce, sealed FROM mail_drafts WHERE user_id = ?1 AND key = ?2", params![uid, k], |r| Ok((r.get(0)?, r.get(1)?))).optional()?))
        .await?;
    let mut draft: Option<Draft> = None;
    if let (Some((nonce, sealed)), Some(c)) = (row, cipher(&state, &user.id, false).await?) {
        if nonce.len() == 24 {
            let aad = format!("{}|{key}", user.id);
            draft = c.decrypt(XNonce::from_slice(&nonce), Payload { msg: &sealed, aad: aad.as_bytes() }).ok().and_then(|p| serde_json::from_slice(&p).ok());
        }
    }
    Ok(Json(json!({ "draft": draft })))
}

/// Saves what is typed. Nothing typed: nothing is kept.
pub async fn save(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>, Json(d): Json<Draft>) -> Result<Json<Value>> {
    need(&user)?;
    check(&key)?;
    if d.files.is_empty() && [&d.to, &d.cc, &d.subject, &d.body].iter().all(|s| s.trim().is_empty()) {
        return forget(State(state), AuthUser(user), Path(key)).await;
    }
    if d.body.len() > 200_000 || d.to.len() + d.cc.len() + d.subject.len() + d.files.iter().map(String::len).sum::<usize>() > 20_000 {
        return Err(invalid("That is too long to keep."));
    }
    let Some(c) = cipher(&state, &user.id, true).await? else { return Err(internal("no draft key")) };
    let mut nonce = [0u8; 24];
    rand::rng().fill_bytes(&mut nonce);
    let aad = format!("{}|{key}", user.id);
    let sealed = c
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: &serde_json::to_vec(&d)?, aad: aad.as_bytes() })
        .map_err(|_| internal("could not seal a draft"))?;
    let (uid, now) = (user.id.clone(), time::now());
    state
        .db
        .call(move |c| {
            Ok(c.execute(
                "INSERT INTO mail_drafts (user_id, key, nonce, sealed, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (user_id, key) DO UPDATE SET nonce = ?3, sealed = ?4, updated_at = ?5",
                params![uid, key, nonce.to_vec(), sealed, now],
            )?)
        })
        .await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn forget(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    check(&key)?;
    state.db.call(move |c| Ok(c.execute("DELETE FROM mail_drafts WHERE user_id = ?1 AND key = ?2", params![user.id, key])?)).await?;
    Ok(Json(json!({ "ok": true })))
}
