//! Shared pieces: merge tags, per-person links in a message, and the checks before an automated message goes out.

use chrono::{DateTime, Utc};
use hq_core::contacts::Contact;
use hq_core::messaging::{Button, Card, Content};
use hq_core::prelude::*;

/// The word a donate button carries in a draft; replaced by a tracked donate link made for each person.
pub const DONATE_TOKEN: &str = "{{donate}}";

/// Fills `{{first_name}}`, `{{name}}`, `{{username}}`, `{{candidate}}` and `{{campaign}}`.
pub fn merge(text: &str, contact: &Contact, candidate: &str, campaign: &str) -> String {
    let first = contact.first_name().unwrap_or_else(|| "there".into());
    let name = contact.name.clone().unwrap_or_default();
    let username = contact.username.clone().unwrap_or_default();
    text.replace("{{first_name}}", &first)
        .replace("{{name}}", &name)
        .replace("{{username}}", &username)
        .replace("{{candidate}}", candidate)
        .replace("{{campaign}}", campaign)
}

/// Why an automated message cannot go to this person right now, in plain English, or `None` when it can.
pub fn blocked_reason(contact: &Contact, now: DateTime<Utc>) -> Option<String> {
    if contact.automation_paused(now) {
        if contact.opted_out_at.is_none() && contact.blocked_at.is_none() {
            return Some("A teammate is talking with them right now, so automated messages are paused.".into());
        }
    }
    let w = contacts::window(contact, now);
    if w.open {
        None
    } else {
        Some(w.reason)
    }
}

/// A short label for the reason, used to group blocked people.
pub fn reason_group(reason: &str) -> &'static str {
    let r = reason.to_lowercase();
    if r.contains("stop") || r.contains("opted") {
        "opted_out"
    } else if r.contains("blocked") {
        "blocked"
    } else if r.contains("teammate") || r.contains("paused") {
        "paused"
    } else if r.contains("24 hours") || r.contains("not messaged") || r.contains("write again") || r.contains("window") {
        "outside_window"
    } else {
        "other"
    }
}

/// Where the link was made from (for `links.source_type`).
#[derive(Clone)]
pub struct LinkSource {
    pub source_type: &'static str,
    pub source_id: String,
    pub refcode: Option<String>,
    pub by: Option<String>,
}

/// The message for one person: merge tags filled in, every link button turned into a tracked link made for them
/// (a donate button into a tracked ActBlue link with the ref code), so clicks and gifts are tied to the person.
pub async fn personalize(
    state: &AppState,
    content: &Content,
    contact: &Contact,
    src: &LinkSource,
    candidate: &str,
    campaign: &str,
) -> Result<Content> {
    let m = |s: &str| merge(s, contact, candidate, campaign);
    Ok(match content {
        Content::Text { text, quick_replies, buttons } => Content::Text {
            text: m(text),
            quick_replies: quick_replies.clone(),
            buttons: personal_buttons(state, buttons, contact, src, &m).await?,
        },
        Content::Image { url, caption } => Content::Image { url: url.clone(), caption: caption.as_deref().map(m) },
        Content::Card { card } => Content::Card { card: personal_card(state, card, contact, src, &m).await? },
        Content::Cards { cards } => {
            let mut out = Vec::new();
            for c in cards {
                out.push(personal_card(state, c, contact, src, &m).await?);
            }
            Content::Cards { cards: out }
        }
    })
}

async fn personal_card(
    state: &AppState,
    card: &Card,
    contact: &Contact,
    src: &LinkSource,
    m: &(impl Fn(&str) -> String + Sync),
) -> Result<Card> {
    Ok(Card {
        title: m(&card.title),
        subtitle: card.subtitle.as_deref().map(m),
        image_url: card.image_url.clone(),
        buttons: personal_buttons(state, &card.buttons, contact, src, m).await?,
    })
}

async fn personal_buttons(
    state: &AppState,
    buttons: &[Button],
    contact: &Contact,
    src: &LinkSource,
    m: &(impl Fn(&str) -> String + Sync),
) -> Result<Vec<Button>> {
    let mut out = Vec::new();
    for b in buttons {
        match b {
            Button::Url { title, url } => {
                let donate = url.trim() == DONATE_TOKEN;
                let link = links::create(
                    state,
                    links::NewLink {
                        url: if donate { String::new() } else { url.trim().to_string() },
                        kind: if donate { "donate".into() } else { "generic".into() },
                        label: Some(title.clone()),
                        refcode: if donate { src.refcode.clone() } else { None },
                        source_type: Some(src.source_type.into()),
                        source_id: Some(src.source_id.clone()),
                        contact_id: Some(contact.id.clone()),
                        created_by: src.by.clone(),
                        ..Default::default()
                    },
                )
                .await?;
                out.push(Button::Url { title: m(title), url: link.short_url });
            }
            Button::Postback { title, payload } => {
                out.push(Button::Postback { title: m(title), payload: payload.clone() })
            }
        }
    }
    Ok(out)
}

/// Checks a draft message: Meta's limits plus our own rules for link buttons.
pub fn check_content(c: &Content) -> Result<()> {
    c.validate()?;
    let buttons: Vec<&Button> = match c {
        Content::Text { buttons, .. } => buttons.iter().collect(),
        Content::Card { card } => card.buttons.iter().collect(),
        Content::Cards { cards } => cards.iter().flat_map(|c| c.buttons.iter()).collect(),
        Content::Image { .. } => vec![],
    };
    for b in buttons {
        match b {
            Button::Url { title, url } => {
                if title.trim().is_empty() {
                    return Err(invalid("Each button needs a label."));
                }
                if title.chars().count() > 20 {
                    return Err(invalid("Please keep button labels to 20 characters."));
                }
                let u = url.trim();
                if u != DONATE_TOKEN && !(u.starts_with("https://") || u.starts_with("http://")) {
                    return Err(invalid("A link button needs a full web address, starting with https://."));
                }
            }
            Button::Postback { title, .. } => {
                if title.trim().is_empty() {
                    return Err(invalid("Each button needs a label."));
                }
            }
        }
    }
    if let Content::Text { text, .. } = c {
        if text.chars().count() > 1000 {
            return Err(invalid("Please keep the message under 1,000 characters."));
        }
    }
    Ok(())
}

/// Does the message have a donate button?
pub fn has_donate(c: &Content) -> bool {
    let check = |bs: &[Button]| bs.iter().any(|b| matches!(b, Button::Url { url, .. } if url.trim() == DONATE_TOKEN));
    match c {
        Content::Text { buttons, .. } => check(buttons),
        Content::Card { card } => check(&card.buttons),
        Content::Cards { cards } => cards.iter().any(|c| check(&c.buttons)),
        Content::Image { .. } => false,
    }
}

/// A person as a row for lists: name, handle and avatar; what they gave only for people who may see donors.
pub fn person_json(c: &Contact, show_money: bool) -> Value {
    json!({
        "id": c.id,
        "name": c.display_name(),
        "username": c.username,
        "avatar_url": c.avatar_url,
        "donated_cents": if show_money { json!(c.donated_cents) } else { Value::Null },
    })
}

/// Loads people by id in one query, keeping their order.
pub fn load_contacts(c: &Connection, ids: &[String]) -> Result<Vec<Contact>> {
    let mut out = Vec::with_capacity(ids.len());
    let mut st = c.prepare_cached("SELECT * FROM msg_contacts WHERE id = ?1")?;
    for id in ids {
        if let Some(ct) = st.query_row([id], Contact::from_row).optional()? {
            out.push(ct);
        }
    }
    Ok(out)
}

/// Parses `?limit=` with bounds.
pub fn limit(v: Option<i64>, default: i64, max: i64) -> i64 {
    v.unwrap_or(default).clamp(1, max)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contact() -> Contact {
        let now = time::now();
        Contact {
            id: "con_1".into(),
            channel_id: "chn_1".into(),
            external_id: "x".into(),
            name: Some("Ana Ruiz".into()),
            username: Some("ana".into()),
            avatar_url: None,
            email: None,
            phone: None,
            zip: None,
            is_follower: None,
            follower_count: None,
            fields: json!({}),
            source: None,
            first_seen_at: now.clone(),
            last_inbound_at: Some(now.clone()),
            last_outbound_at: None,
            last_message_at: None,
            last_message_text: None,
            last_message_dir: None,
            unread: 0,
            status: "closed".into(),
            snoozed_until: None,
            assigned_to: None,
            automation_paused_until: None,
            opted_out_at: None,
            blocked_at: None,
            disclosed_at: None,
            donor_id: None,
            donated_cents: 0,
            notes: None,
            created_at: now.clone(),
            updated_at: now,
        }
    }

    #[test]
    fn merge_tags() {
        let c = contact();
        assert_eq!(merge("Hi {{first_name}}, from {{candidate}}", &c, "Jane", "X"), "Hi Ana, from Jane");
        let mut c2 = contact();
        c2.name = None;
        c2.username = None;
        assert_eq!(merge("Hi {{first_name}}", &c2, "Jane", "X"), "Hi there");
    }

    #[test]
    fn reasons() {
        let now = time::now_utc();
        let c = contact();
        assert!(blocked_reason(&c, now).is_none());
        let mut c2 = contact();
        c2.opted_out_at = Some(time::now());
        assert_eq!(reason_group(&blocked_reason(&c2, now).unwrap()), "opted_out");
        let mut c3 = contact();
        c3.last_inbound_at = Some(time::fmt(now - chrono::Duration::hours(30)));
        assert_eq!(reason_group(&blocked_reason(&c3, now).unwrap()), "outside_window");
        let mut c4 = contact();
        c4.last_inbound_at = None;
        assert_eq!(reason_group(&blocked_reason(&c4, now).unwrap()), "outside_window");
    }

    #[test]
    fn content_checks() {
        let ok = Content::Text {
            text: "Hi".into(),
            quick_replies: vec![],
            buttons: vec![Button::Url { title: "Chip in".into(), url: DONATE_TOKEN.into() }],
        };
        assert!(check_content(&ok).is_ok());
        assert!(has_donate(&ok));
        let bad = Content::Text {
            text: "Hi".into(),
            quick_replies: vec![],
            buttons: vec![Button::Url { title: "Go".into(), url: "javascript:alert(1)".into() }],
        };
        assert!(check_content(&bad).is_err());
    }
}
