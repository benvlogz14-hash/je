//! Two modules that work on the same contacts.
//!
//! - `people` (`/api/people`): everyone the campaign knows in one place, copied together from donors and DMs, plus
//!   people and organizations added by hand or from a spreadsheet. Notes, tags, lists (hand-picked, or a saved filter
//!   that keeps itself up to date) and pathways (boards that move people through stages).
//! - `outreach` (`/api/outreach`): texts and picture texts through the campaign's own Twilio account and email through
//!   its own SendGrid account: to many people at once or one to one. Nothing leaves without a person pressing Send
//!   (and, by default, a yes from the candidate or an admin for a mass send). While sample data is on, every send is
//!   practice: it looks sent here and nothing goes out.
//!
//! Replies and opt-outs also arrive on a computer no webhook can reach: `poll` asks Twilio and SendGrid for them.
//!
//! NOT TESTED WITH REAL ACCOUNTS: the requests follow Twilio's and SendGrid's public documentation and were run
//! against the stand-in in `crates/connections/src/standin.rs`.

pub mod blasts;
pub mod filter;
pub mod hooks;
pub mod lines;
pub mod merge;
pub mod money;
pub mod pathways;
pub mod people;
pub mod poll;
pub mod provider;
pub mod sample;
pub mod sync;
pub mod threads;

use hq_core::prelude::*;

const PEOPLE_MIGRATIONS: &[(&str, &str)] = &[
    ("people_001_people", include_str!("people.sql")),
    ("people_002_stage_auto", "ALTER TABLE ppl_stages ADD COLUMN auto_when TEXT; -- gift | reply"),
    ("people_003_merges", "CREATE TABLE ppl_merges (id TEXT PRIMARY KEY, keep_id TEXT NOT NULL, gone_id TEXT NOT NULL, gone_name TEXT NOT NULL, undo_json TEXT NOT NULL, by_name TEXT, at TEXT NOT NULL);"),
];
const OUTREACH_MIGRATIONS: &[(&str, &str)] = &[("outreach_001_messages", include_str!("outreach.sql")), ("outreach_002_told", "ALTER TABLE out_blasts ADD COLUMN told_cents INTEGER NOT NULL DEFAULT 0;"), ("outreach_003_checked", "ALTER TABLE out_messages ADD COLUMN checked_at TEXT;")];

pub fn people_module() -> ModuleDef {
    ModuleDef::new("people", people::routes).migrations(PEOPLE_MIGRATIONS).jobs(|r| {
        r.on("people.sync", |state: AppState, _job: Job| async move {
            sync::run(&state).await?;
            Ok(())
        });
        r.on("people.lines", |state: AppState, _job: Job| async move { lines::run(&state).await });
        r.every("people.sync", Duration::from_secs(60));
    })
}

pub fn outreach_module() -> ModuleDef {
    ModuleDef::new("outreach", blasts::routes)
        .migrations(OUTREACH_MIGRATIONS)
        .public_routes(hooks::public_routes)
        .jobs(|r| {
            blasts::jobs(r);
            poll::jobs(r);
        })
}

/// Both, in the order they must be mounted.
pub fn modules() -> Vec<ModuleDef> {
    vec![people_module(), outreach_module()]
}

/// Text a person typed: trimmed, `None` when empty.
pub(crate) fn clean(s: Option<String>, max: usize) -> Option<String> {
    s.map(|s| s.trim().chars().take(max).collect::<String>()).filter(|s| !s.is_empty())
}

/// A US phone number as `+1` and ten digits; other countries as typed after a `+`.
pub fn e164(s: &str) -> Option<String> {
    let d: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
    if s.trim().starts_with('+') && !d.starts_with('1') {
        return (8..=15).contains(&d.len()).then(|| format!("+{d}"));
    }
    match d.len() {
        10 if !d.starts_with(['0', '1']) => Some(format!("+1{d}")),
        11 if d.starts_with('1') => Some(format!("+{d}")),
        _ => None,
    }
}

/// An email address that could be real, in lower case.
pub fn email_ok(s: &str) -> Option<String> {
    let t = s.trim().to_lowercase();
    let (a, b) = t.split_once('@')?;
    let fine = !a.is_empty()
        && b.contains('.')
        && !b.starts_with('.')
        && !b.ends_with('.')
        && t.len() <= 254
        && !t.contains(|c: char| c.is_whitespace() || c.is_control() || matches!(c, ',' | ';' | '<' | '>' | '"' | '(' | ')'))
        && t.matches('@').count() == 1;
    fine.then_some(t)
}

#[cfg(test)]
mod tests {
    #[test]
    fn phones_and_emails() {
        assert_eq!(super::e164("(303) 555-0142").as_deref(), Some("+13035550142"));
        assert_eq!(super::e164("1-303-555-0142").as_deref(), Some("+13035550142"));
        assert_eq!(super::e164("555-0142"), None);
        assert_eq!(super::email_ok(" Ana@Example.com ").as_deref(), Some("ana@example.com"));
        assert_eq!(super::email_ok("a@b"), None);
        assert_eq!(super::email_ok("a@b.co,c@d.co"), None);
    }
}
