// `HQ_PORT=4314 HQ_DEMO=1 cargo run -p hq-channels --example channels-dev` serves the kernel, this module and web/.
//
// In the full app the Flows module answers people. Here a small sample bot stands in for it, so the phone simulator
// shows automation working: comment TOWNHALL, VOLUNTEER or PLAN on a sample post, or say hi in the conversation.
// The bot is sample code for the dev server only; it goes through the real Sender and its rules.

use std::sync::Arc;

use async_trait::async_trait;
use hq_core::messaging::{Button, Content, InboundEvent, InboundKind, OutMessage, Origin, QuickReply};
use hq_core::prelude::*;
use hq_core::services::InboundHandler;

struct SampleBot;

fn qr(title: &str, payload: &str) -> QuickReply {
    QuickReply { title: title.into(), payload: payload.into() }
}

fn out(contact: &str, content: Content, comment: Option<String>) -> OutMessage {
    OutMessage {
        contact_id: contact.into(),
        content,
        origin: Origin::System,
        human_agent: false,
        reply_to_comment: comment,
        typing_seconds: None,
    }
}

fn text(t: &str, qrs: Vec<QuickReply>, buttons: Vec<Button>) -> Content {
    Content::Text { text: t.into(), quick_replies: qrs, buttons }
}

#[async_trait]
impl InboundHandler for SampleBot {
    async fn handle(&self, state: &AppState, ev: &InboundEvent) -> Result<bool> {
        let sender = state.services.sender()?;
        let words = ev.text.clone().unwrap_or_default().to_lowercase();
        match ev.kind {
            InboundKind::Comment | InboundKind::LiveComment => {
                let Some(cm) = &ev.comment else { return Ok(false) };
                let reply = if words.contains("townhall") {
                    text("Thanks for asking about the town hall! It is Thursday at 7pm at the Riverside library. Want a reminder?", vec![qr("Remind me", "townhall_remind"), qr("No thanks", "no_thanks")], vec![])
                } else if words.contains("volunteer") {
                    text("You are amazing. Which shift works for you on Saturday?", vec![qr("Morning", "shift_am"), qr("Afternoon", "shift_pm")], vec![])
                } else if words.contains("plan") {
                    text("Here is the one-page summary of the class size plan.", vec![], vec![Button::Url { title: "Read the plan".into(), url: "https://example.org/plan".into() }])
                } else {
                    return Ok(false);
                };
                sender.send(state, out(&ev.contact_id, reply, Some(cm.comment_id.clone()))).await?;
                let _ = sender.reply_publicly(state, &cm.comment_id, "Just sent you a message!").await;
                Ok(true)
            }
            InboundKind::QuickReply | InboundKind::Postback => {
                let p = ev.payload.clone().unwrap_or_default();
                let reply = match p.as_str() {
                    "townhall_remind" => text("Done. We will remind you on Thursday morning.", vec![], vec![]),
                    "shift_am" | "shift_pm" => text("Great, you are on the list. A team member will confirm by Friday.", vec![], vec![Button::Url { title: "Volunteer page".into(), url: "https://example.org/volunteer".into() }]),
                    "no_thanks" => text("No problem. Write any time.", vec![], vec![]),
                    _ => return Ok(false),
                };
                sender.send(state, out(&ev.contact_id, reply, None)).await?;
                Ok(true)
            }
            InboundKind::Message if ["hi", "hello", "hey"].iter().any(|w| words.trim_matches(|c: char| !c.is_alphanumeric()) == *w) => {
                let reply = text("Hi! Thanks for writing to Jane Doe for State Senate. What can we help with?", vec![qr("Town hall", "townhall_remind"), qr("Volunteer", "shift_am")], vec![]);
                sender.send(state, out(&ev.contact_id, reply, None)).await?;
                Ok(true)
            }
            InboundKind::StoryMention => {
                sender.send(state, out(&ev.contact_id, text("Thank you for sharing! It means a lot to the whole team.", vec![], vec![]), None)).await?;
                Ok(true)
            }
            _ => Ok(false),
        }
    }
}

fn sample_bot() -> ModuleDef {
    ModuleDef::new("channels_sample_bot", Router::new).start(|state| {
        Box::pin(async move {
            state.services.add_inbound(900, Arc::new(SampleBot));
            Ok(())
        })
    })
}

fn main() {
    // Home is mounted too: the shell asks for its bell on every page, as in the full app.
    hq_devkit::serve(vec![hq_channels::module(), hq_home::module(), sample_bot()]);
}
