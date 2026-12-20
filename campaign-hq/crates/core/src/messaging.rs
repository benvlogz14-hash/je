//! The messaging types shared by channels, inbox, flows, broadcasts and the AI.

use serde::{Deserialize, Serialize};

use crate::error::{invalid, Result};

pub const MAX_QUICK_REPLIES: usize = 13;
pub const MAX_BUTTONS: usize = 3;
pub const MAX_CARDS: usize = 10;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Content {
    /// At most 13 quick replies and 3 buttons.
    Text {
        text: String,
        #[serde(default)]
        quick_replies: Vec<QuickReply>,
        #[serde(default)]
        buttons: Vec<Button>,
    },
    Image {
        url: String,
        #[serde(default)]
        caption: Option<String>,
    },
    Card {
        card: Card,
    },
    /// At most 10.
    Cards {
        cards: Vec<Card>,
    },
}

impl Content {
    /// Plain text with nothing to tap.
    pub fn text(s: impl Into<String>) -> Content {
        Content::Text {
            text: s.into(),
            quick_replies: Vec::new(),
            buttons: Vec::new(),
        }
    }

    /// A short line for previews and the inbox list.
    pub fn preview(&self) -> String {
        match self {
            Content::Text { text, .. } => text.clone(),
            Content::Image { caption, .. } => caption.clone().unwrap_or_else(|| "Photo".into()),
            Content::Card { card } => card.title.clone(),
            Content::Cards { cards } => cards
                .first()
                .map(|c| c.title.clone())
                .unwrap_or_else(|| "Cards".into()),
        }
    }

    /// `text` | `image` | `card` | `cards` (the `msg_messages.kind` value).
    pub fn kind(&self) -> &'static str {
        match self {
            Content::Text { .. } => "text",
            Content::Image { .. } => "image",
            Content::Card { .. } => "card",
            Content::Cards { .. } => "cards",
        }
    }

    /// Checks the limits Meta enforces, with plain messages.
    pub fn validate(&self) -> Result<()> {
        match self {
            Content::Text {
                text,
                quick_replies,
                buttons,
            } => {
                if text.trim().is_empty() {
                    return Err(invalid("A message needs some text."));
                }
                if quick_replies.len() > MAX_QUICK_REPLIES {
                    return Err(invalid("A message can have at most 13 quick replies."));
                }
                if buttons.len() > MAX_BUTTONS {
                    return Err(invalid("A message can have at most 3 buttons."));
                }
            }
            Content::Image { url, .. } => {
                if !url.starts_with("https://") && !url.starts_with("http://") {
                    return Err(invalid("A picture needs a web address."));
                }
            }
            Content::Card { card } => card.validate()?,
            Content::Cards { cards } => {
                if cards.is_empty() {
                    return Err(invalid("Add at least one card."));
                }
                if cards.len() > MAX_CARDS {
                    return Err(invalid("A message can have at most 10 cards."));
                }
                for c in cards {
                    c.validate()?;
                }
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Card {
    pub title: String,
    #[serde(default)]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub image_url: Option<String>,
    #[serde(default)]
    pub buttons: Vec<Button>,
}

impl Card {
    fn validate(&self) -> Result<()> {
        if self.title.trim().is_empty() {
            return Err(invalid("Each card needs a title."));
        }
        if self.buttons.len() > MAX_BUTTONS {
            return Err(invalid("A card can have at most 3 buttons."));
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct QuickReply {
    pub title: String,
    pub payload: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Button {
    Url { title: String, url: String },
    Postback { title: String, payload: String },
}

/// Where an outgoing message came from.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Origin {
    Flow {
        flow_id: String,
        node_id: String,
        run_id: String,
    },
    Broadcast {
        id: String,
    },
    Sequence {
        id: String,
    },
    Agent {
        user_id: String,
    },
    Ai,
    System,
}

impl Origin {
    /// The `msg_messages.origin` value: flow | broadcast | sequence | agent | ai | system.
    pub fn as_str(&self) -> &'static str {
        match self {
            Origin::Flow { .. } => "flow",
            Origin::Broadcast { .. } => "broadcast",
            Origin::Sequence { .. } => "sequence",
            Origin::Agent { .. } => "agent",
            Origin::Ai => "ai",
            Origin::System => "system",
        }
    }

    /// Automated means anything but a teammate typing.
    pub fn automated(&self) -> bool {
        !matches!(self, Origin::Agent { .. })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct OutMessage {
    pub contact_id: String,
    pub content: Content,
    pub origin: Origin,
    /// A person is replying: Meta allows 7 days instead of 24 hours.
    #[serde(default)]
    pub human_agent: bool,
    /// Send as the private reply to this comment id.
    #[serde(default)]
    pub reply_to_comment: Option<String>,
    #[serde(default)]
    pub typing_seconds: Option<f32>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SendOutcome {
    /// The `msg_messages.id` recorded for this send (also for blocked and failed sends).
    pub message_id: String,
    pub status: SendStatus,
}

/// Reasons are plain English.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SendStatus {
    Sent,
    Blocked { reason: String },
    Failed { reason: String },
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum InboundKind {
    Message,
    QuickReply,
    Postback,
    Comment,
    LiveComment,
    StoryReply,
    StoryMention,
    Referral,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct CommentRef {
    pub comment_id: String,
    pub post_external_id: Option<String>,
    pub text: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct InboundEvent {
    pub channel_id: String,
    pub contact_id: String,
    pub is_new_contact: bool,
    pub kind: InboundKind,
    pub text: Option<String>,
    pub payload: Option<String>,
    /// `msg_messages.id`
    pub message_id: Option<String>,
    pub comment: Option<CommentRef>,
    pub referral: Option<String>,
    pub at: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn content_shape() {
        let c = Content::Text {
            text: "Hi".into(),
            quick_replies: vec![QuickReply {
                title: "Yes".into(),
                payload: "y".into(),
            }],
            buttons: vec![Button::Url {
                title: "Give".into(),
                url: "https://x.org".into(),
            }],
        };
        let v = serde_json::to_value(&c).unwrap();
        assert_eq!(v["type"], "text");
        assert_eq!(v["buttons"][0]["type"], "url");
        let back: Content =
            serde_json::from_value(json!({ "type": "text", "text": "Hello" })).unwrap();
        assert_eq!(back, Content::text("Hello"));
        assert!(Content::text(" ").validate().is_err());
        assert_eq!(
            serde_json::to_value(Origin::Ai).unwrap(),
            json!({ "kind": "ai" })
        );
        assert_eq!(
            serde_json::to_value(SendStatus::Blocked { reason: "x".into() }).unwrap(),
            json!({ "status": "blocked", "reason": "x" })
        );
    }
}
