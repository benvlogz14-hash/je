//! A small in-memory limit on failed sign-in attempts, per address and per email.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::error::AppError;

pub const WINDOW: Duration = Duration::from_secs(15 * 60);
pub const MAX_PER_EMAIL: usize = 5;
pub const MAX_PER_ADDRESS: usize = 20;

pub const TOO_MANY: &str =
    "Too many sign-in attempts. Please wait 15 minutes and try again, or ask a teammate for a sign-in link.";

#[derive(Default)]
pub struct RateLimiter {
    failures: Mutex<HashMap<String, Vec<Instant>>>,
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

    /// Refuses when either the address or the email has had too many failures recently.
    pub fn check(&self, ip: Option<&str>, email: &str) -> Result<(), AppError> {
        let now = Instant::now();
        let mut map = self.failures.lock().unwrap();
        let email_key = format!("e:{}", email.trim().to_lowercase());
        if Self::recent(&mut map, &email_key, now) >= MAX_PER_EMAIL {
            return Err(AppError::TooMany(TOO_MANY.into()));
        }
        if let Some(ip) = ip {
            if Self::recent(&mut map, &format!("a:{ip}"), now) >= MAX_PER_ADDRESS {
                return Err(AppError::TooMany(TOO_MANY.into()));
            }
        }
        Ok(())
    }

    pub fn fail(&self, ip: Option<&str>, email: &str) {
        let now = Instant::now();
        let mut map = self.failures.lock().unwrap();
        map.entry(format!("e:{}", email.trim().to_lowercase()))
            .or_default()
            .push(now);
        if let Some(ip) = ip {
            map.entry(format!("a:{ip}")).or_default().push(now);
        }
        if map.len() > 10_000 {
            map.retain(|_, v| v.iter().any(|t| now.duration_since(*t) < WINDOW));
        }
    }

    /// A good sign-in clears the email's count.
    pub fn succeed(&self, email: &str) {
        self.failures
            .lock()
            .unwrap()
            .remove(&format!("e:{}", email.trim().to_lowercase()));
    }
}
