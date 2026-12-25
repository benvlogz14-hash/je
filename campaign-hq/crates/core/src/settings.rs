//! Settings (plain JSON values, keys `<module>.<name>`) and Secrets (encrypted at rest, never returned by any API).

use std::path::Path;
use std::sync::{Arc, RwLock};

use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use chrono_tz::Tz;
use rand::RngCore;
use rusqlite::OptionalExtension;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};

use crate::db::Db;
use crate::error::{internal, Result};
use crate::events::EventBus;
use crate::time;

#[derive(Clone)]
pub struct Settings {
    db: Db,
    bus: EventBus,
    tz: Arc<RwLock<Tz>>,
}

impl Settings {
    pub fn new(db: Db, bus: EventBus) -> Settings {
        Settings {
            db,
            bus,
            tz: Arc::new(RwLock::new(time::DEFAULT_TZ)),
        }
    }

    /// Reads the campaign time zone into memory (called at startup).
    pub async fn load_cache(&self) -> Result<()> {
        if let Some(name) = self.get::<String>("campaign.timezone").await? {
            if let Some(tz) = time::parse_tz(&name) {
                *self.tz.write().unwrap() = tz;
            }
        }
        Ok(())
    }

    /// The campaign time zone (from memory).
    pub fn tz(&self) -> Tz {
        *self.tz.read().unwrap()
    }

    /// `state.settings.get::<T>("finance.limits").await?` gives `Option<T>`.
    /// A stored value that no longer fits `T` reads as `None`.
    pub async fn get<T: DeserializeOwned + Send + 'static>(&self, key: &str) -> Result<Option<T>> {
        let key = key.to_string();
        let raw: Option<String> = self
            .db
            .call(move |c| {
                Ok(
                    c.query_row("SELECT value FROM settings WHERE key = ?1", [&key], |r| {
                        r.get(0)
                    })
                    .optional()?,
                )
            })
            .await?;
        Ok(raw.and_then(|s| serde_json::from_str(&s).ok()))
    }

    /// `state.settings.get_or("ai.monthly_budget_cents", 4000).await?`
    pub async fn get_or<T: DeserializeOwned + Send + 'static>(
        &self,
        key: &str,
        default: T,
    ) -> Result<T> {
        Ok(self.get(key).await?.unwrap_or(default))
    }

    /// Every setting whose key starts with `prefix`, as `(key, value)`.
    pub async fn with_prefix(&self, prefix: &str) -> Result<Vec<(String, Value)>> {
        let like = format!("{}%", prefix.replace('%', "").replace('_', "\\_"));
        self.db
            .call(move |c| {
                let mut st = c.prepare(
                    "SELECT key, value FROM settings WHERE key LIKE ?1 ESCAPE '\\' ORDER BY key",
                )?;
                let rows = st
                    .query_map([&like], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(rows
                    .into_iter()
                    .map(|(k, v)| {
                        let val = serde_json::from_str(&v).unwrap_or(Value::Null);
                        (k, val)
                    })
                    .collect())
            })
            .await
    }

    /// `state.settings.set("finance.limits", &value, Some(&user.id)).await?`. Publishes `settings.changed` with the key.
    pub async fn set<T: Serialize + ?Sized>(
        &self,
        key: &str,
        value: &T,
        by: Option<&str>,
    ) -> Result<()> {
        let text = serde_json::to_string(value)?;
        let k = key.to_string();
        let by = by.map(|s| s.to_string());
        self.db
            .call(move |c| {
                c.execute(
                    "INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
                       updated_by = excluded.updated_by",
                    rusqlite::params![k, text, time::now(), by],
                )?;
                Ok(())
            })
            .await?;
        self.after_change(key, Some(&serde_json::to_value(value)?));
        Ok(())
    }

    /// Sets several keys in one transaction (one `settings.changed` per key).
    pub async fn set_many(&self, pairs: Vec<(String, Value)>, by: Option<&str>) -> Result<()> {
        let by = by.map(|s| s.to_string());
        let list = pairs.clone();
        self.db
            .tx(move |tx| {
                let now = time::now();
                for (k, v) in &list {
                    tx.execute(
                        "INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4)
                         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
                           updated_by = excluded.updated_by",
                        rusqlite::params![k, serde_json::to_string(v)?, now, by],
                    )?;
                }
                Ok(())
            })
            .await?;
        for (k, v) in &pairs {
            self.after_change(k, Some(v));
        }
        Ok(())
    }

    pub async fn delete(&self, key: &str) -> Result<()> {
        let k = key.to_string();
        self.db
            .call(move |c| {
                c.execute("DELETE FROM settings WHERE key = ?1", [&k])?;
                Ok(())
            })
            .await?;
        self.after_change(key, None);
        Ok(())
    }

    fn after_change(&self, key: &str, value: Option<&Value>) {
        if key == "campaign.timezone" {
            let tz = value
                .and_then(|v| v.as_str())
                .and_then(time::parse_tz)
                .unwrap_or(time::DEFAULT_TZ);
            *self.tz.write().unwrap() = tz;
        }
        self.bus.publish("settings.changed", json!({ "key": key }));
    }
}

/// Tokens and keys, encrypted with XChaCha20-Poly1305 (a fresh random nonce per value, the key name as
/// associated data). The key comes from `HQ_SECRET_KEY` (base64, 32 bytes) or `<data>/secret.key`.
#[derive(Clone)]
pub struct Secrets {
    db: Db,
    cipher: Arc<XChaCha20Poly1305>,
}

impl Secrets {
    pub fn new(db: Db, key: [u8; 32]) -> Secrets {
        Secrets {
            db,
            cipher: Arc::new(XChaCha20Poly1305::new((&key).into())),
        }
    }

    pub async fn set(&self, key: &str, value: &str) -> Result<()> {
        let mut nonce = [0u8; 24];
        rand::rng().fill_bytes(&mut nonce);
        let ct = self
            .cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: value.as_bytes(),
                    aad: key.as_bytes(),
                },
            )
            .map_err(|_| internal("could not encrypt a secret"))?;
        let k = key.to_string();
        self.db
            .call(move |c| {
                c.execute(
                    "INSERT INTO secrets (key, nonce, value, updated_at) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(key) DO UPDATE SET nonce = excluded.nonce, value = excluded.value,
                       updated_at = excluded.updated_at",
                    rusqlite::params![k, nonce.to_vec(), ct, time::now()],
                )?;
                Ok(())
            })
            .await
    }

    /// `Option<String>`; a value that cannot be decrypted (a different key) reads as an error.
    pub async fn get(&self, key: &str) -> Result<Option<String>> {
        let k = key.to_string();
        let row: Option<(Vec<u8>, Vec<u8>)> = self
            .db
            .call(move |c| {
                Ok(c.query_row(
                    "SELECT nonce, value FROM secrets WHERE key = ?1",
                    [&k],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?)
            })
            .await?;
        let Some((nonce, ct)) = row else {
            return Ok(None);
        };
        if nonce.len() != 24 {
            return Err(internal(format!("secret {key} has a bad nonce")));
        }
        let pt = self
            .cipher
            .decrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: &ct,
                    aad: key.as_bytes(),
                },
            )
            .map_err(|_| {
                internal(format!(
                    "secret {key} could not be decrypted (was the secret key changed?)"
                ))
            })?;
        Ok(Some(
            String::from_utf8(pt).map_err(|_| internal("secret is not text"))?,
        ))
    }

    pub async fn has(&self, key: &str) -> Result<bool> {
        let k = key.to_string();
        self.db
            .call(move |c| {
                Ok(
                    c.query_row("SELECT 1 FROM secrets WHERE key = ?1", [&k], |_| Ok(()))
                        .optional()?
                        .is_some(),
                )
            })
            .await
    }

    pub async fn delete(&self, key: &str) -> Result<()> {
        let k = key.to_string();
        self.db
            .call(move |c| {
                c.execute("DELETE FROM secrets WHERE key = ?1", [&k])?;
                Ok(())
            })
            .await
    }

    /// Removes every secret whose key starts with `prefix` (e.g. `channel.chn_123.`).
    pub async fn delete_prefix(&self, prefix: &str) -> Result<usize> {
        let like = format!("{}%", prefix.replace('%', "").replace('_', "\\_"));
        self.db
            .call(move |c| {
                Ok(c.execute("DELETE FROM secrets WHERE key LIKE ?1 ESCAPE '\\'", [&like])?)
            })
            .await
    }
}

/// Loads the 32-byte secret key: `HQ_SECRET_KEY` (base64) when set, else `<data>/secret.key`, created on first
/// run with owner-only permissions.
pub fn load_secret_key(data_dir: &Path) -> Result<[u8; 32]> {
    if let Ok(b64) = std::env::var("HQ_SECRET_KEY") {
        let b64 = b64.trim();
        if !b64.is_empty() {
            return decode_key(b64).ok_or_else(|| {
                internal("HQ_SECRET_KEY must be 32 bytes written as base64 (44 characters).")
            });
        }
    }
    let path = data_dir.join("secret.key");
    // An empty file is what is left when the computer stopped while it was first being written: nothing was locked
    // with it yet that could still be read, so a new one is made.
    if path.metadata().is_ok_and(|m| m.len() == 0) {
        std::fs::remove_file(&path)?;
    }
    if path.exists() {
        let text = std::fs::read_to_string(&path)?;
        return decode_key(text.trim())
            .ok_or_else(|| internal(format!("{} is not a valid key", path.display())));
    }
    let mut key = [0u8; 32];
    rand::rng().fill_bytes(&mut key);
    let text = base64::engine::general_purpose::STANDARD.encode(key);
    // Written beside it and moved into place, so it is never half there.
    let part = data_dir.join("secret.key.part");
    let _ = std::fs::remove_file(&part);
    write_private(&part, text.as_bytes())?;
    std::fs::rename(&part, &path)?;
    Ok(key)
}

fn decode_key(b64: &str) -> Option<[u8; 32]> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(b64))
        .ok()?;
    bytes.try_into().ok()
}

/// Writes a file only the owner can read (0600 on Unix).
pub fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    Ok(())
}
