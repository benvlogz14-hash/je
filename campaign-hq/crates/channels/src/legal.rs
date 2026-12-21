//! The public legal pages Meta asks for (`/legal/privacy`, `/legal/terms`, `/legal/data-deletion`) and the two
//! details they need that the campaign settings do not have: a contact email and a mailing address.
//!
//! The pages say exactly what this module and the rest of Campaign HQ keep, why, for how long, who sees it and how
//! to have it deleted. They are a plain starting point, not legal advice: the Meta card tells admins to have a lawyer
//! read them.

use axum::http::header;
use axum::response::{Html, IntoResponse, Response};
use hq_core::prelude::*;

use crate::hooks::escape;
use crate::privacy::WEBHOOK_KEEP_DAYS;

pub const KEY_EMAIL: &str = "channels.legal.contact_email";
pub const KEY_ADDRESS: &str = "channels.legal.mailing_address";
pub const KEY_UPDATED: &str = "channels.legal.updated_at";

/// What the pages are filled from.
#[derive(Debug, Clone, Default)]
pub struct Legal {
    pub who: String,
    pub email: String,
    pub address: String,
    pub updated_at: Option<String>,
    pub paid_for_by: String,
    pub ai_on: bool,
}

impl Legal {
    pub fn filled(&self) -> bool {
        !self.email.is_empty() && !self.address.is_empty()
    }
}

pub async fn load(state: &AppState) -> Result<Legal> {
    let c = Campaign::load(state).await.unwrap_or_else(|_| Campaign::from_pairs(Vec::new()));
    let who = [c.committee_name.trim(), c.name.trim()].into_iter().find(|s| !s.is_empty()).unwrap_or("This campaign").to_string();
    let email: String = state.settings.get(KEY_EMAIL).await?.unwrap_or_default();
    let address: String = state.settings.get(KEY_ADDRESS).await?.unwrap_or_default();
    let updated_at: Option<String> = state.settings.get(KEY_UPDATED).await?;
    let ai_on = state.secrets.has("ai.anthropic_key").await.unwrap_or(false);
    Ok(Legal { who, email, address, updated_at, paid_for_by: c.paid_for_by.trim().to_string(), ai_on })
}

pub fn urls(state: &AppState) -> Value {
    json!({
        "privacy": state.cfg.url("/legal/privacy"),
        "terms": state.cfg.url("/legal/terms"),
        "data_deletion": state.cfg.url("/legal/data-deletion"),
    })
}

async fn view(state: &AppState) -> Result<Value> {
    let l = load(state).await?;
    Ok(json!({
        "contact_email": l.email,
        "mailing_address": l.address,
        "updated_at": l.updated_at,
        "committee": l.who,
        "filled": l.filled(),
        "ai_on": l.ai_on,
        "urls": urls(state),
    }))
}

/// `GET /api/channels/legal`
pub async fn get_legal(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    Ok(Json(view(&state).await?))
}

#[derive(Deserialize)]
pub struct LegalIn {
    contact_email: Option<String>,
    mailing_address: Option<String>,
}

pub fn clean_email(s: &str) -> Result<String> {
    let e = s.trim().to_string();
    if e.is_empty() {
        return Ok(e);
    }
    let ok = e.len() <= 200
        && !e.chars().any(|c| c.is_whitespace() || c == '<' || c == '>' || c == '"')
        && e.split_once('@').map(|(a, b)| !a.is_empty() && b.contains('.') && !b.starts_with('.') && !b.ends_with('.')).unwrap_or(false);
    if ok {
        Ok(e)
    } else {
        Err(invalid("Type an email address people can write to, like info@janedoeforsenate.org."))
    }
}

pub fn clean_address(s: &str) -> Result<String> {
    let lines: Vec<&str> = s.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let a = lines.join("\n");
    if a.chars().count() > 300 || lines.len() > 6 {
        return Err(invalid("Keep the mailing address to 6 lines and 300 letters."));
    }
    Ok(a)
}

/// `POST /api/channels/legal { contact_email, mailing_address }`
pub async fn save_legal(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<LegalIn>) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let email = b.contact_email.as_deref().map(clean_email).transpose()?;
    let address = b.mailing_address.as_deref().map(clean_address).transpose()?;
    if email.is_none() && address.is_none() {
        return Err(bad("Send contact_email or mailing_address."));
    }
    if let Some(e) = email {
        if e.is_empty() {
            state.settings.delete(KEY_EMAIL).await?;
        } else {
            state.settings.set(KEY_EMAIL, &e, Some(&user.id)).await?;
        }
    }
    if let Some(a) = address {
        if a.is_empty() {
            state.settings.delete(KEY_ADDRESS).await?;
        } else {
            state.settings.set(KEY_ADDRESS, &a, Some(&user.id)).await?;
        }
    }
    state.settings.set(KEY_UPDATED, &time::now(), Some(&user.id)).await?;
    audit::log(&state, Some(&user), "channels.legal.saved", &format!("{} updated the contact details on the privacy pages", user.first_name()), None, json!({})).await?;
    Ok(Json(view(&state).await?))
}

// ---------------------------------------------------------------------------------------------------------------
// The pages.

fn date(at: Option<&str>) -> String {
    at.and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|d| d.format("%B %-d, %Y").to_string()).unwrap_or_default()
}

fn contact_html(l: &Legal) -> String {
    let mut out = String::new();
    if !l.email.is_empty() {
        out.push_str(&format!("<p>Email: <a href=\"mailto:{0}\">{0}</a></p>", escape(&l.email)));
    } else {
        out.push_str("<p>Send us a message on Instagram or Facebook.</p>");
    }
    if !l.address.is_empty() {
        out.push_str(&format!("<p>Post: {}</p>", l.address.lines().map(escape).collect::<Vec<_>>().join("<br>")));
    }
    out
}

fn write_to(l: &Legal) -> String {
    if l.email.is_empty() {
        "send us a message on Instagram or Facebook".into()
    } else {
        format!("email <a href=\"mailto:{0}\">{0}</a>", escape(&l.email))
    }
}

/// These pages carry their own styles and no scripts, so their policy allows inline styles and nothing else.
const PAGE_CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/// The shared page frame (also used by the deletion status page).
pub fn page(l: &Legal, title: &str, current: &str, body: &str) -> Response {
    let mut res = page_html(l, title, current, body).into_response();
    res.headers_mut().insert(header::CONTENT_SECURITY_POLICY, header::HeaderValue::from_static(PAGE_CSP));
    res
}

fn page_html(l: &Legal, title: &str, current: &str, body: &str) -> Html<String> {
    let nav = [("privacy", "Privacy policy", "/legal/privacy"), ("terms", "Terms of service", "/legal/terms"), ("data-deletion", "Deleting your data", "/legal/data-deletion")]
        .iter()
        .map(|(k, label, href)| {
            if *k == current {
                format!("<a href=\"{href}\" aria-current=\"page\">{label}</a>")
            } else {
                format!("<a href=\"{href}\">{label}</a>")
            }
        })
        .collect::<Vec<_>>()
        .join("");
    let updated = date(l.updated_at.as_deref());
    let updated = if updated.is_empty() { String::new() } else { format!("<p class=\"small\">Last updated {updated}.</p>") };
    let paid = if l.paid_for_by.is_empty() { String::new() } else { format!("<p class=\"paid\">Paid for by {}</p>", escape(&l.paid_for_by)) };
    Html(format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
<title>{title} · {who}</title><meta name=\"robots\" content=\"noindex\">\
<style>\
:root{{color-scheme:light}}\
body{{font:17px/1.55 -apple-system,BlinkMacSystemFont,\"SF Pro Text\",system-ui,sans-serif;max-width:720px;margin:0 auto;padding:32px 20px 64px;color:#1d1d1f;background:#fbfaf7}}\
header{{margin-bottom:28px}}.org{{font-weight:600;color:#6e6e73;font-size:15px;margin:0 0 6px}}\
h1{{font-size:30px;line-height:1.2;margin:0 0 8px;letter-spacing:-0.01em}}h2{{font-size:20px;margin:32px 0 8px}}\
nav{{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 0}}nav a{{padding:6px 14px;border-radius:999px;background:#eef0f5;color:#1d1d1f;text-decoration:none;font-size:15px}}\
nav a[aria-current]{{background:#dfe9ff;color:#0b3a8c;font-weight:600}}a{{color:#0b57d0}}\
ul{{padding-left:22px}}li{{margin:4px 0}}.small{{color:#6e6e73;font-size:14px}}.box{{background:#fff;border-radius:18px;padding:16px 20px;box-shadow:0 1px 2px rgba(0,0,0,.05)}}\
.paid{{margin-top:40px;border:1px solid #c7c7cc;display:inline-block;padding:6px 12px;font-size:14px}}\
code{{font:15px ui-monospace,Menlo,monospace;background:#eef0f5;padding:1px 6px;border-radius:6px}}\
</style></head><body><header><p class=\"org\">{who}</p><h1>{title}</h1>{updated}<nav aria-label=\"Legal pages\">{nav}</nav></header>\
<main>{body}</main>{paid}</body></html>",
        title = escape(title),
        who = escape(&l.who),
    ))
}

fn privacy_body(l: &Legal) -> String {
    let who = escape(&l.who);
    let ai = if l.ai_on {
        "<li><strong>Anthropic</strong>, the maker of the Claude AI, when we use its features: to suggest or write answers from replies our team wrote, to sum up long conversations, or to hand a question to a person. Only the text needed for that goes to it, and under Anthropic's business terms it is not used to train its AI.</li>"
    } else {
        "<li>We do not currently use AI services on your messages. If we switch them on, we will update this page first.</li>"
    };
    format!(
        "<p>This page explains what {who} keeps when you message or comment on our Instagram account or Facebook Page, why we keep it, who sees it, how long we keep it and how to have it deleted. We use a tool called Campaign HQ to answer these messages.</p>\
<h2>What we keep</h2><ul>\
<li>The messages you send us and our replies, with the time each was sent.</li>\
<li>Comments you leave on our posts that reach us, and any reply we posted under them.</li>\
<li>Your name, username and profile picture as Instagram or Facebook shows them, and the ID number Meta gives your account for our Page. We do not see your password, your friends or anything you did not send us.</li>\
<li>Anything you choose to tell us in a conversation, such as an email address, phone number or ZIP code when you sign up to volunteer or attend an event, and your answers to our questions.</li>\
<li>Notes and labels our team adds to the conversation (for example \"volunteer\" or \"asked about yard signs\").</li>\
<li>Whether you asked us to stop messaging you (STOP), or to talk to a person (HUMAN).</li>\
<li>If you tap a link we send, the time you tapped it, the kind of browser you used and a scrambled (hashed) version of your internet address, so we know the link worked. We cannot turn the scrambled address back into the real one.</li>\
<li>If you give to the campaign through ActBlue, we may link your gift to your conversation so we can thank you. ActBlue has its own privacy policy for what you give them.</li>\
</ul>\
<h2>Why we keep it</h2><ul>\
<li>To read and answer your messages.</li>\
<li>To send you what you asked for. When you comment or message a word we asked for (such as VOLUNTEER), our tool sends you one automatic reply with what you asked for. Automatic messages only go out within 24 hours of your last message to us.</li>\
<li>To remember your choices, so that once you write STOP we do not message you again.</li>\
<li>To count, in total, how many people our messages helped (for example how many signed up to volunteer).</li>\
</ul><p>We do not sell your information, and we do not share it with advertisers or data brokers.</p>\
<h2>Who sees it</h2><ul>\
<li>Members of our campaign team who answer messages. What each person sees depends on their role, and each one signs in with their own account.</li>\
<li><strong>Meta</strong> (Instagram and Facebook) carries the messages between you and us. Meta's own privacy policy covers what it does.</li>\
<li>The company that hosts our copy of Campaign HQ stores the data for us and is not allowed to use it for anything else.</li>\
{ai}\
<li>Anyone the law requires us to share it with, such as a court order.</li>\
</ul>\
<h2>How long we keep it</h2><ul>\
<li>Raw copies of the notices Meta sends us when you message or comment are deleted after {WEBHOOK_KEEP_DAYS} days.</li>\
<li>Conversations, contact details and notes are kept until our team deletes them or you ask us to delete them, and no longer than the campaign needs them.</li>\
<li>Records of donations are kept as long as election law requires, even after a deletion request. Only their link to your conversation is removed.</li>\
</ul>\
<h2>Your choices</h2><ul>\
<li>Reply <code>STOP</code> at any time and we will not message you again. Reply <code>START</code> if you change your mind.</li>\
<li>Reply <code>HUMAN</code> to stop the automatic replies and reach a person on our team.</li>\
<li>Ask us what we hold about you, or to correct it: {write}.</li>\
</ul>\
<h2>Deleting your data</h2><p>You can ask us to delete everything we hold about you at any time. See <a href=\"/legal/data-deletion\">Deleting your data</a> for how. You will get a confirmation code you can check on this site.</p>\
<h2>Children</h2><p>Our messages are meant for adults. If you think a child under 13 has sent us information, tell us and we will delete it.</p>\
<h2>Changes</h2><p>If we change what we keep or why, we will update this page and the date at the top.</p>\
<h2>Contact us</h2><div class=\"box\"><p><strong>{who}</strong></p>{contact}</div>",
        write = write_to(l),
        contact = contact_html(l),
    )
}

fn terms_body(l: &Legal) -> String {
    let who = escape(&l.who);
    format!(
        "<p>These terms cover messaging {who} on Instagram and Facebook Messenger. By messaging us or commenting on our posts, you agree to them. Our <a href=\"/legal/privacy\">privacy policy</a> explains what we keep and why.</p>\
<h2>What we do</h2><ul>\
<li>Our team reads and answers messages sent to our Instagram account and Facebook Page.</li>\
<li>When you comment or message a word we asked for, our tool sends you one automatic reply with what you asked for, such as a sign-up link. We may also reply publicly under your comment to say we sent it.</li>\
<li>We may send you updates you asked for, but only within 24 hours of your last message to us, as Meta's rules require. A member of our team may answer a question you asked for up to 7 days.</li>\
</ul>\
<h2>What we ask of you</h2><ul>\
<li>Do not send us anything unlawful, threatening or abusive, or anyone else's private information.</li>\
<li>Do not pretend to be someone else.</li>\
<li>We may stop answering, or block, accounts that break these rules.</li>\
</ul>\
<h2>Stopping messages</h2><p>Reply <code>STOP</code> at any time and we will not message you again. Reply <code>START</code> to start again, or <code>HUMAN</code> to reach a person.</p>\
<h2>No promises about answers</h2><p>We try to answer everyone, but we cannot promise to answer every message or to answer by a certain time. Automatic replies are general information, not advice. Links we send may lead to other sites, such as ActBlue, which have their own terms.</p>\
<h2>Messages cost nothing from us</h2><p>We never charge for messages. Your phone or internet provider's usual charges may apply.</p>\
<h2>Changes</h2><p>We may update these terms. The date at the top shows when they last changed.</p>\
<h2>Contact us</h2><div class=\"box\"><p><strong>{who}</strong></p>{contact}</div>",
        contact = contact_html(l),
    )
}

fn deletion_body(l: &Legal) -> String {
    let who = escape(&l.who);
    format!(
        "<p>You can ask {who} to delete everything we hold about you from your messages and comments on Instagram and Facebook. You do not need to give a reason.</p>\
<h2>How to ask</h2><ol>\
<li><strong>Message us</strong> on Instagram or Facebook and say you want your data deleted.</li>\
<li><strong>Or</strong> {write} and tell us your Instagram username or the name on your Facebook account, so we can find your conversation.</li>\
</ol><p>A member of our team deletes it with our tool as soon as they see your request, and within 30 days at the latest. We then tell you a confirmation code. You can check any code on the <a href=\"/legal/deletion-status\">deletion status page</a>.</p>\
<h2>From your Facebook settings</h2><p>If you used Facebook to sign in to our app, you can also remove it in Facebook (Settings and privacy, Settings, Apps and websites), then choose View removed apps and websites, our app, and Send request. Facebook sends the request to us and we delete what is linked to that account straight away, then show you a confirmation code. Facebook identifies people to apps differently from how it identifies them to Pages, so this may not find the messages you sent our Page. To be sure your messages are deleted, also ask us in one of the two ways above.</p>\
<h2>What we delete</h2><ul>\
<li>Your messages and our replies, and the comments of yours that reached us, with any public reply we posted under them.</li>\
<li>Your name, username, profile picture and Meta ID number as we stored them.</li>\
<li>Details you gave us in a conversation (such as an email address or ZIP code), your answers to our questions, our notes and labels about you, and the record of which links you tapped.</li>\
<li>Raw copies of the notices Meta sent us about you.</li>\
</ul>\
<h2>What we have to keep</h2><p>Election law requires campaigns to keep records of donations. If you gave to the campaign, the record of your gift stays, but its link to your conversation is removed. A short note that a deletion happened, with its confirmation code and no personal details, stays too, so we can show it was done.</p>\
<p>Deleted messages cannot be recovered, and if you message us again later, a new conversation starts.</p>\
<h2>Contact us</h2><div class=\"box\"><p><strong>{who}</strong></p>{contact}</div>",
        write = write_to(l),
        contact = contact_html(l),
    )
}

async fn load_or_default(state: &AppState) -> Legal {
    load(state).await.unwrap_or_else(|_| Legal { who: "This campaign".into(), ..Default::default() })
}

/// `GET /legal/privacy`
pub async fn privacy_page(State(state): State<AppState>) -> Response {
    let l = load_or_default(&state).await;
    page(&l, "Privacy policy", "privacy", &privacy_body(&l))
}

/// `GET /legal/terms`
pub async fn terms_page(State(state): State<AppState>) -> Response {
    let l = load_or_default(&state).await;
    page(&l, "Terms of service", "terms", &terms_body(&l))
}

/// `GET /legal/data-deletion`
pub async fn deletion_page(State(state): State<AppState>) -> Response {
    let l = load_or_default(&state).await;
    page(&l, "Deleting your data", "data-deletion", &deletion_body(&l))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails_and_addresses() {
        assert_eq!(clean_email(" info@janedoeforsenate.org ").unwrap(), "info@janedoeforsenate.org");
        assert_eq!(clean_email("").unwrap(), "");
        for bad in ["nope", "a@b", "a b@c.org", "<x>@y.org", "@y.org", "a@.org"] {
            assert!(clean_email(bad).is_err(), "{bad}");
        }
        assert_eq!(clean_address("  PO Box 12 \n\n Hartford, CT 06101 ").unwrap(), "PO Box 12\nHartford, CT 06101");
        assert!(clean_address(&"x".repeat(301)).is_err());
    }

    #[test]
    fn pages_escape_what_people_type() {
        let l = Legal { who: "Jane <Doe> for State Senate".into(), email: "info@example.org".into(), address: "1 Main St\n<b>Town</b>".into(), ..Default::default() };
        let html = page_html(&l, "Privacy policy", "privacy", &privacy_body(&l)).0;
        assert!(html.contains("Jane &lt;Doe&gt; for State Senate"));
        assert!(html.contains("&lt;b&gt;Town&lt;/b&gt;"));
        assert!(!html.contains("<b>Town"));
        assert!(html.contains("mailto:info@example.org"));
        assert!(html.contains("30 days"));
        assert!(!html.contains('\u{2014}'), "no long dashes");
        let empty = Legal { who: "This campaign".into(), ..Default::default() };
        assert!(deletion_body(&empty).contains("send us a message on Instagram or Facebook"));
    }
}
