//! Which email a kept row is, in the mailbox itself. The `external_id` says it:
//!
//! - `imap:<uid validity>:<uid>` in the inbox, `imapsent:...` in the Sent folder;
//! - `imapall:...` (Gmail's All Mail) and `imapold:...` (the inbox) for older email found by a search;
//! - `gmail:<id>`, `gmailsent:<id>` and `gmailold:<id>` for an address signed in with Google;
//! - `sent:<message id>` sent from Campaign HQ and not seen in the Sent folder yet; `sample:<n>` made up.

use crate::change::Spot;
use crate::imap::Place;

pub const SENT_HERE: &str = "sent:";
/// Older email found by a search: kept for a few days, not in the list.
pub const FOUND: &[&str] = &["imapall:", "imapold:", "gmailold:"];

pub fn ext(place: Place, validity: u32, uid: u32) -> String {
    let p = match place {
        Place::Inbox => "imap",
        Place::Sent => "imapsent",
        Place::All => "imapall",
    };
    format!("{p}:{validity}:{uid}")
}

/// Where an IMAP email is on the server. None for the others.
pub fn spot(external_id: &str) -> Option<Spot> {
    let mut parts = external_id.split(':');
    let place = match parts.next()? {
        "imap" | "imapold" => Place::Inbox,
        "imapsent" => Place::Sent,
        "imapall" => Place::All,
        _ => return None,
    };
    let (validity, uid) = (parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
    parts.next().is_none().then_some(Spot { place, validity, uid })
}

/// Google's id for an email read with Google sign-in.
pub fn gmail_id(external_id: &str) -> Option<&str> {
    ["gmail:", "gmailsent:", "gmailold:"].iter().find_map(|p| external_id.strip_prefix(p))
}

pub fn found(external_id: &str) -> bool {
    FOUND.iter().any(|p| external_id.starts_with(p))
}

/// Whether an email is in the inbox itself (not in Sent, and not found by a search).
pub fn in_inbox(external_id: &str) -> bool {
    ["imap:", "gmail:", "sample:"].iter().any(|p| external_id.starts_with(p))
}
