//! A small in-memory limit on sign-in attempts.
//!
//! Every attempt is **reserved before** the slow password check, in one locked step, so a burst of simultaneous
//! guesses cannot all slip past the count. A good sign-in hands its reservation back.
//!
//! Three counts, each over 15 minutes:
//! - the email and address together: a hard stop after [`MAX_PER_PAIR`] attempts;
//! - the address alone: a hard stop after [`MAX_PER_ADDRESS`] attempts;
//! - the email alone, from anywhere: a growing wait between attempts after [`MAX_PER_EMAIL`], never a 15-minute lock,
//!   so strangers cannot lock the candidate out of their own account.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::error::AppError;

pub const WINDOW: Duration = Duration::from_secs(15 * 60);
pub const MAX_PER_PAIR: usize = 5;
pub const MAX_PER_EMAIL: usize = 5;
pub const MAX_PER_ADDRESS: usize = 20;
/// The longest wait the email-only count asks for.
pub const MAX_EMAIL_WAIT: Duration = Duration::from_secs(30);
/// Longest email address kept as a key (the longest a real address can be).
pub const MAX_EMAIL_LEN: usize = 254;

pub const TOO_MANY: &str =
    "Too many sign-in attempts. Please wait 15 minutes and try again, or ask a teammate for a sign-in link.";
pub const SLOW_DOWN: &str =
    "There have been several sign-in attempts for this email. Please wait a few seconds and try again.";

#[derive(Default)]
pub struct RateLimiter {
    attempts: Mutex<HashMap<String, Vec<Instant>>>,
}

fn norm(email: &str) -> String {
    let e = email.trim().to_lowercase();
    e.chars().take(MAX_EMAIL_LEN).collect()
}

fn keys(ip: Option<&str>, email: &str) -> (String, Option<String>, Option<String>) {
    let e = norm(email);
    // No address known (tests, unusual set-ups): every such caller shares one.
    let ip = ip.unwrap_or("unknown");
    (
        format!("e:{e}"),
        Some(format!("p:{e}|{ip}")),
        Some(format!("a:{ip}")),
    )
}

impl RateLimiter {
    fn recent(map: &mut HashMap<String, Vec<Instant>>, key: &str, now: Instant) -> usize {
        match map.get_mut(key) {
            Some(list) => {
                list.retain(|t| now.duration_since(*t) < WINDOW);
                list.len()
            }
            None => 0,
        }
    }

    /// Checks the counts and records this attempt in one step. Call it before the password check; call
    /// [`RateLimiter::succeed`] (right password) or [`RateLimiter::release`] (the check never ran) afterwards.
    pub fn reserve(&self, ip: Option<&str>, email: &str) -> Result<(), AppError> {
        let now = Instant::now();
        let (ek, pk, ak) = keys(ip, email);
        let mut map = self.attempts.lock().unwrap();
        if let Some(pk) = &pk {
            if Self::recent(&mut map, pk, now) >= MAX_PER_PAIR {
                return Err(AppError::TooMany(TOO_MANY.into()));
            }
        }
        if let Some(ak) = &ak {
            if Self::recent(&mut map, ak, now) >= MAX_PER_ADDRESS {
                return Err(AppError::TooMany(TOO_MANY.into()));
            }
        }
        let n = Self::recent(&mut map, &ek, now);
        if n >= MAX_PER_EMAIL {
            // 1 s, 2 s, 4 s ... up to 30 s since the last attempt for this email.
            let shift = (n - MAX_PER_EMAIL).min(5) as u32;
            let wait = Duration::from_secs(1u64 << shift).min(MAX_EMAIL_WAIT);
            let last = map.get(&ek).and_then(|l| l.last().copied());
            if last.is_some_and(|t| now.duration_since(t) < wait) {
                return Err(AppError::TooMany(SLOW_DOWN.into()));
            }
        }
        map.entry(ek).or_default().push(now);
        if let Some(pk) = pk {
            map.entry(pk).or_default().push(now);
        }
        if let Some(ak) = ak {
            map.entry(ak).or_default().push(now);
        }
        if map.len() > 10_000 {
            map.retain(|_, v| v.iter().any(|t| now.duration_since(*t) < WINDOW));
        }
        Ok(())
    }

    /// Hands one reserved attempt back (the password was never checked, for example the server was busy).
    pub fn release(&self, ip: Option<&str>, email: &str) {
        let (ek, pk, ak) = keys(ip, email);
        let mut map = self.attempts.lock().unwrap();
        for k in [Some(ek), pk, ak].into_iter().flatten() {
            if let Some(list) = map.get_mut(&k) {
                list.pop();
                if list.is_empty() {
                    map.remove(&k);
                }
            }
        }
    }

    /// A good sign-in clears the email's counts and hands the address its attempt back.
    pub fn succeed(&self, ip: Option<&str>, email: &str) {
        let (ek, pk, ak) = keys(ip, email);
        let mut map = self.attempts.lock().unwrap();
        map.remove(&ek);
        if let Some(pk) = pk {
            map.remove(&pk);
        }
        if let Some(ak) = ak {
            if let Some(list) = map.get_mut(&ak) {
                list.pop();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pair_locks_after_five_and_strangers_do_not_lock_others() {
        let l = RateLimiter::default();
        for _ in 0..MAX_PER_PAIR {
            l.reserve(Some("1.1.1.1"), "a@x.org").unwrap();
        }
        assert!(l.reserve(Some("1.1.1.1"), "a@x.org").is_err());
        // Twenty strangers each failing once do not stop a 21st person.
        let l = RateLimiter::default();
        for i in 0..20 {
            l.reserve(Some(&format!("9.9.9.{i}")), &format!("s{i}@x.org"))
                .unwrap();
        }
        l.reserve(Some("8.8.8.8"), "staff@x.org").unwrap();
    }

    #[test]
    fn email_alone_slows_down_instead_of_locking() {
        let l = RateLimiter::default();
        for i in 0..MAX_PER_EMAIL {
            l.reserve(Some(&format!("9.9.9.{i}")), "cand@x.org").unwrap();
        }
        let e = l.reserve(Some("7.7.7.7"), "cand@x.org").unwrap_err();
        assert!(matches!(e, AppError::TooMany(m) if m == SLOW_DOWN));
    }

    #[test]
    fn success_and_release_hand_attempts_back() {
        let l = RateLimiter::default();
        for _ in 0..MAX_PER_PAIR {
            l.reserve(Some("1.1.1.1"), "a@x.org").unwrap();
            l.release(Some("1.1.1.1"), "a@x.org");
        }
        l.reserve(Some("1.1.1.1"), "a@x.org").unwrap();
        l.succeed(Some("1.1.1.1"), "a@x.org");
        for _ in 0..MAX_PER_PAIR {
            l.reserve(Some("1.1.1.1"), "a@x.org").unwrap();
        }
    }
}
