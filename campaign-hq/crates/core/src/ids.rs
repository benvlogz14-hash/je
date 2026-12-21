//! Ids and random tokens.
//!
//! Prefixes: `usr`, `con` (contact), `msg`, `flw`, `run`, `trg`, `brd`, `seq`, `lnk`, `evt` (schedule event), `txn`,
//! `tsk`, `apr`, `job`, `chn`, `don` (donor), `imp`; the kernel also uses `ses`, `inv`, `act` (activity), `ntf`, `fil`, `clk`, `tag`.

use base64::Engine;
use rand::Rng;

/// `new_id("con")` gives `con_01jf...` (prefix + lower-case ULID).
///
/// Ids made one after another in this program always sort in the order they were made, even inside the same
/// millisecond (a monotonic generator), so `ORDER BY at, id` keeps things like chat messages in order.
pub fn new_id(prefix: &str) -> String {
    use std::sync::{Mutex, OnceLock};
    static GEN: OnceLock<Mutex<ulid::Generator>> = OnceLock::new();
    let id = GEN
        .get_or_init(|| Mutex::new(ulid::Generator::new()))
        .lock()
        .ok()
        .and_then(|mut g| g.generate().ok())
        .unwrap_or_else(ulid::Ulid::new);
    format!("{prefix}_{}", id.to_string().to_lowercase())
}

/// True when `id` looks like `<prefix>_<26 lower-case ULID characters>`.
pub fn is_id(id: &str, prefix: &str) -> bool {
    match id.strip_prefix(prefix).and_then(|r| r.strip_prefix('_')) {
        Some(rest) => {
            rest.len() == 26
                && rest
                    .bytes()
                    .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
        }
        None => false,
    }
}

/// A random secret token (32 bytes, URL-safe base64, 43 characters).
pub fn token() -> String {
    let mut bytes = [0u8; 32];
    rand::rng().fill(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// A short random code from letters and digits that are hard to confuse (no 0, o, 1, l, i).
pub fn short_code(len: usize) -> String {
    const ALPHABET: &[u8] = b"23456789abcdefghjkmnpqrstuvwxyz";
    let mut rng = rand::rng();
    (0..len)
        .map(|_| ALPHABET[rng.random_range(0..ALPHABET.len())] as char)
        .collect()
}

/// Lower-case hex SHA-256 of a string (how tokens are stored).
pub fn sha256_hex(s: &str) -> String {
    use sha2::Digest;
    hex::encode(sha2::Sha256::digest(s.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_have_prefix_and_ulid() {
        let id = new_id("con");
        assert!(id.starts_with("con_"));
        assert_eq!(id.len(), 30);
        assert!(is_id(&id, "con"));
        assert!(!is_id(&id, "usr"));
        assert!(!is_id("con_../../etc", "con"));
        assert_ne!(new_id("con"), new_id("con"));
    }

    #[test]
    fn ids_made_one_after_another_sort_in_order() {
        let ids: Vec<String> = (0..500).map(|_| new_id("msg")).collect();
        let mut sorted = ids.clone();
        sorted.sort();
        assert_eq!(ids, sorted);
    }

    #[test]
    fn tokens_are_long_and_distinct() {
        let a = token();
        assert_eq!(a.len(), 43);
        assert_ne!(a, token());
        assert_eq!(short_code(7).len(), 7);
    }
}
