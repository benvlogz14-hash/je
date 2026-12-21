//! Talking to Meta: the Graph API (graph.facebook.com for Pages and Instagram through a Page, graph.instagram.com for
//! Instagram Login), message formats, and plain-English readings of Meta's errors.
//!
//! Tokens go in the `Authorization: Bearer` header so they never land in a log line or an address.

use hq_core::messaging::{Button, Card, Content};
use hq_core::prelude::*;

use crate::store::{clip, Channel};

pub const VERSION: &str = "v27.0";

/// Fields the webhook subscription asks for (Page subscription covers Messenger and Instagram through the Page).
pub const PAGE_FIELDS: &str =
    "messages,messaging_postbacks,messaging_optins,messaging_referrals,message_reads,message_deliveries,message_echoes,feed";
pub const IG_FIELDS: &str = "messages,messaging_postbacks,messaging_seen,messaging_referral,comments,live_comments";

pub fn facebook_base() -> String {
    format!("{}/{VERSION}", http::endpoint("META_GRAPH", "https://graph.facebook.com"))
}

pub fn instagram_base() -> String {
    format!("{}/{VERSION}", http::endpoint("IG_GRAPH", "https://graph.instagram.com"))
}

/// The base address for one account's calls.
pub fn base_for(ch: &Channel) -> String {
    if ch.api() == "instagram" {
        instagram_base()
    } else {
        facebook_base()
    }
}

/// The node that sends messages and owns the messenger profile: the Page (Messenger and Instagram through a Page),
/// or the Instagram account itself (Instagram Login).
pub fn send_node(ch: &Channel) -> String {
    if ch.api() == "instagram" {
        ch.external_id.clone().unwrap_or_else(|| "me".into())
    } else {
        ch.cfg_str("page_id")
            .or_else(|| ch.external_id.clone())
            .unwrap_or_else(|| "me".into())
    }
}

/// An error Meta sent back, kept in its parts so we can explain it.
#[derive(Clone, Debug)]
pub struct GraphError {
    pub http: u16,
    pub code: i64,
    pub subcode: i64,
    pub message: String,
}

impl GraphError {
    fn transport(e: reqwest::Error) -> GraphError {
        GraphError {
            http: 0,
            code: -1,
            subcode: 0,
            message: if e.is_timeout() { "timeout".into() } else { "unreachable".into() },
        }
    }

    pub fn is_rate_limit(&self) -> bool {
        matches!(self.code, 4 | 17 | 32 | 613 | 80002 | 80006) || self.http == 429
    }

    pub fn is_token_problem(&self) -> bool {
        self.code == 190 || self.code == 102
    }

    pub fn is_window(&self) -> bool {
        self.subcode == 2018278 || self.subcode == 2534022 || self.code == 551 && self.subcode == 1545041
    }

    /// What went wrong, for a person.
    pub fn plain(&self) -> String {
        if self.code == -1 {
            return if self.message == "timeout" {
                "Meta took too long to answer. We will try again.".into()
            } else {
                "We could not reach Meta. Check this computer's internet connection.".into()
            };
        }
        if self.is_token_problem() {
            return "The connection to Meta has expired or was removed. Reconnect the account under Settings, Connections.".into();
        }
        if self.is_rate_limit() {
            return "Meta asked us to slow down for a while.".into();
        }
        if self.is_window() {
            return "Meta says this person has not written in the last 24 hours, so it only allows a reply after they write again.".into();
        }
        match (self.code, self.subcode) {
            (551, _) => "This person cannot receive messages from us right now (they may have blocked the account or limited their messages).".into(),
            (10, _) | (200..=299, _) => "Meta has not given this app permission to do that yet. The app may still need Meta's review, or the account owner needs to reconnect and allow messaging.".into(),
            (100, 2534023) | (100, 2018001) => "This person could not be found. They may have deleted their account.".into(),
            (100, _) if self.message.to_lowercase().contains("comment") => {
                "Meta would not let us reply to this comment. It may have been deleted, already got its one private reply, or be more than 7 days old.".into()
            }
            (100, _) => "Meta did not accept that message. Shorten it or remove a button, then try again.".into(),
            (1, _) | (2, _) => "Meta had a problem on its side. We will try again.".into(),
            _ => format!("Meta did not accept it (error {}).", self.code),
        }
    }
}

fn parse_error(http: u16, body: &Value) -> GraphError {
    let e = body.get("error").cloned().unwrap_or(Value::Null);
    GraphError {
        http,
        code: e
            .get("code")
            .and_then(|v| v.as_i64())
            .or_else(|| body.get("code").and_then(|v| v.as_i64()))
            .unwrap_or(http as i64),
        subcode: e.get("error_subcode").and_then(|v| v.as_i64()).unwrap_or(0),
        message: e
            .get("message")
            .or_else(|| body.get("error_message"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    }
}

async fn finish(res: std::result::Result<reqwest::Response, reqwest::Error>) -> std::result::Result<Value, GraphError> {
    let res = res.map_err(GraphError::transport)?;
    let status = res.status().as_u16();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    if status >= 400 || body.get("error").is_some() || body.get("error_type").is_some() {
        return Err(parse_error(status, &body));
    }
    Ok(body)
}

pub async fn get(http: &reqwest::Client, url: &str, token: &str) -> std::result::Result<Value, GraphError> {
    finish(http.get(url).bearer_auth(token).send().await).await
}

/// A GET with no token (the token exchanges carry the app secret as a parameter).
pub async fn get_plain(http: &reqwest::Client, url: &str) -> std::result::Result<Value, GraphError> {
    finish(http.get(url).send().await).await
}

pub async fn post(http: &reqwest::Client, url: &str, token: &str, body: &Value) -> std::result::Result<Value, GraphError> {
    finish(http.post(url).bearer_auth(token).json(body).send().await).await
}

pub async fn post_form(http: &reqwest::Client, url: &str, form: &[(&str, &str)]) -> std::result::Result<Value, GraphError> {
    finish(http.post(url).form(form).send().await).await
}

pub async fn delete_call(http: &reqwest::Client, url: &str, token: &str, body: &Value) -> std::result::Result<Value, GraphError> {
    finish(http.delete(url).bearer_auth(token).json(body).send().await).await
}

pub fn enc(s: &str) -> String {
    urlencoding::encode(s).into_owned()
}

// ---------------------------------------------------------------------------------------------------------------
// Message formats

/// Instagram allows 1,000 characters of text, Messenger 2,000.
pub fn text_limit(kind: &str) -> usize {
    if kind == "instagram" {
        1000
    } else {
        2000
    }
}

fn button_json(b: &Button) -> Value {
    match b {
        Button::Url { title, url } => json!({ "type": "web_url", "url": url, "title": clip(title, 20) }),
        Button::Postback { title, payload } => {
            json!({ "type": "postback", "title": clip(title, 20), "payload": clip(payload, 1000) })
        }
    }
}

fn element_json(c: &Card) -> Value {
    let mut el = json!({ "title": clip(&c.title, 80) });
    if let Some(s) = c.subtitle.as_deref().filter(|s| !s.trim().is_empty()) {
        el["subtitle"] = json!(clip(s, 80));
    }
    if let Some(u) = c.image_url.as_deref().filter(|s| !s.trim().is_empty()) {
        el["image_url"] = json!(u);
    }
    if !c.buttons.is_empty() {
        el["buttons"] = Value::Array(c.buttons.iter().take(3).map(button_json).collect());
    }
    el
}

/// Our `Content` as one or more Meta `message` objects, within the platform's limits. Where a platform lacks
/// something it degrades: a picture's caption becomes a second text message, a long text with buttons keeps its
/// buttons only when the text fits the 640-character button template (otherwise the links are written out).
pub fn to_meta(content: &Content, kind: &str) -> Vec<Value> {
    match content {
        Content::Text { text, quick_replies, buttons } => {
            let text = clip(text, text_limit(kind));
            let mut msg = if buttons.is_empty() {
                json!({ "text": text })
            } else if text.chars().count() <= 640 {
                json!({ "attachment": { "type": "template", "payload": {
                    "template_type": "button", "text": text,
                    "buttons": buttons.iter().take(3).map(button_json).collect::<Vec<_>>(),
                } } })
            } else {
                let mut t = text.clone();
                for b in buttons {
                    if let Button::Url { title, url } = b {
                        t.push_str(&format!("\n{title}: {url}"));
                    }
                }
                json!({ "text": clip(&t, text_limit(kind)) })
            };
            if !quick_replies.is_empty() {
                msg["quick_replies"] = Value::Array(
                    quick_replies
                        .iter()
                        .take(13)
                        .map(|q| json!({ "content_type": "text", "title": clip(&q.title, 20), "payload": clip(&q.payload, 1000) }))
                        .collect(),
                );
            }
            vec![msg]
        }
        Content::Image { url, caption } => {
            let mut v = vec![json!({ "attachment": { "type": "image", "payload": { "url": url } } })];
            if let Some(c) = caption.as_deref().filter(|s| !s.trim().is_empty()) {
                v.push(json!({ "text": clip(c, text_limit(kind)) }));
            }
            v
        }
        Content::Card { card } => vec![json!({ "attachment": { "type": "template", "payload": {
            "template_type": "generic", "elements": [element_json(card)] } } })],
        Content::Cards { cards } => vec![json!({ "attachment": { "type": "template", "payload": {
            "template_type": "generic",
            "elements": cards.iter().take(10).map(element_json).collect::<Vec<_>>(),
        } } })],
    }
}

/// Sends one message object. Returns Meta's message id.
pub async fn send_one(
    http: &reqwest::Client,
    ch: &Channel,
    token: &str,
    recipient: Value,
    message: Value,
    human_agent: bool,
) -> std::result::Result<String, GraphError> {
    let mut body = json!({ "recipient": recipient, "message": message });
    if human_agent {
        body["messaging_type"] = json!("MESSAGE_TAG");
        body["tag"] = json!("HUMAN_AGENT");
    } else {
        body["messaging_type"] = json!("RESPONSE");
    }
    let url = format!("{}/{}/messages", base_for(ch), send_node(ch));
    let r = post(http, &url, token, &body).await?;
    Ok(r.get("message_id")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string())
}

/// "Typing..." in the person's app (best effort).
pub async fn typing(http: &reqwest::Client, ch: &Channel, token: &str, psid: &str) {
    let url = format!("{}/{}/messages", base_for(ch), send_node(ch));
    let _ = post(http, &url, token, &json!({ "recipient": { "id": psid }, "sender_action": "typing_on" })).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use hq_core::messaging::QuickReply;

    #[test]
    fn maps_text_buttons_and_quick_replies() {
        let c = Content::Text {
            text: "Want to help?".into(),
            quick_replies: vec![QuickReply { title: "Yes, count me in today please".into(), payload: "yes".into() }],
            buttons: vec![Button::Url { title: "Give".into(), url: "https://x.org".into() }],
        };
        let m = to_meta(&c, "instagram");
        assert_eq!(m.len(), 1);
        assert_eq!(m[0]["attachment"]["payload"]["template_type"], "button");
        assert_eq!(m[0]["attachment"]["payload"]["buttons"][0]["type"], "web_url");
        assert!(m[0]["quick_replies"][0]["title"].as_str().unwrap().chars().count() <= 20);
    }

    #[test]
    fn long_text_with_buttons_degrades_to_links() {
        let long = "a".repeat(700);
        let c = Content::Text {
            text: long,
            quick_replies: vec![],
            buttons: vec![Button::Url { title: "Give".into(), url: "https://x.org".into() }],
        };
        let m = to_meta(&c, "messenger");
        assert!(m[0]["text"].as_str().unwrap().ends_with("Give: https://x.org"));
        let img = Content::Image { url: "https://x.org/a.png".into(), caption: Some("Hi".into()) };
        assert_eq!(to_meta(&img, "instagram").len(), 2);
        let text = Content::text("x".repeat(1500));
        assert_eq!(to_meta(&text, "instagram")[0]["text"].as_str().unwrap().chars().count(), 1000);
    }

    #[test]
    fn errors_read_plainly() {
        let e = parse_error(400, &json!({ "error": { "code": 10, "error_subcode": 2018278, "message": "x" } }));
        assert!(e.is_window());
        let e = parse_error(400, &json!({ "error": { "code": 613, "message": "x" } }));
        assert!(e.is_rate_limit());
        let e = parse_error(400, &json!({ "error": { "code": 190, "message": "x" } }));
        assert!(e.plain().contains("Reconnect"));
    }
}
