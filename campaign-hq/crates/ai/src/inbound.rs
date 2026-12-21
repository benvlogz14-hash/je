//! The DM assistant: an `InboundHandler` at priority 50 (after flows at 10). Only when `ai.dm_replies` is on, and
//! only for a plain message from someone the team is not already handling. It answers from approved answers or
//! hands the conversation to the team.

use async_trait::async_trait;
use hq_core::contacts;
use hq_core::messaging::{Content, InboundEvent, InboundKind, OutMessage, Origin};
use hq_core::prelude::*;
use hq_core::services::InboundHandler;

use crate::answers::{self, Outcome};
use crate::client;

pub const PRIORITY: i32 = 50;
pub const DEFAULT_DAILY_LIMIT: i64 = 12;

pub struct DmAssistant;

#[async_trait]
impl InboundHandler for DmAssistant {
    async fn handle(&self, state: &AppState, ev: &InboundEvent) -> Result<bool> {
        handle(state, ev).await
    }
}

pub async fn handle(state: &AppState, ev: &InboundEvent) -> Result<bool> {
    if !matches!(ev.kind, InboundKind::Message | InboundKind::StoryReply) {
        return Ok(false);
    }
    let Some(question) = ev.text.as_deref().map(str::trim).filter(|t| !t.is_empty()) else {
        return Ok(false);
    };
    let s = client::settings(state).await?;
    if !s.dm_replies || !state.secrets.has(client::SECRET_KEY).await? {
        return Ok(false);
    }
    // Without a way to send, answering would only cost money.
    let Ok(sender) = state.services.sender() else {
        return Ok(false);
    };
    let cid = ev.contact_id.clone();
    let now = time::now_utc();
    let limit: i64 = state.settings.get_or("ai.dm_daily_limit", DEFAULT_DAILY_LIMIT).await?;
    let since = time::fmt(now - chrono::Duration::hours(24));
    let (contact, replies_today, history) = state
        .db
        .call({
            let cid = cid.clone();
            let skip = ev.message_id.clone();
            move |c| {
                let contact = contacts::get(c, &cid)?;
                let n: i64 = db::one(
                    c,
                    "SELECT COUNT(*) FROM ai_usage WHERE contact_id = ?1 AND feature = 'dm_reply' AND at >= ?2",
                    params![cid, since],
                )?;
                Ok((contact, n, history(c, &cid, skip.as_deref())?))
            }
        })
        .await?;
    let Some(contact) = contact else { return Ok(false) };
    if contact.opted_out_at.is_some() || contact.blocked_at.is_some() || contact.automation_paused(now) {
        return Ok(false);
    }
    if replies_today >= limit {
        return Ok(false);
    }
    let outcome = match answers::respond(state, question, history, Some(cid.clone()), None, "dm_reply").await {
        Ok(o) => o,
        // Not connected, over budget, Claude down: leave it for the team (the inbox shows it as usual).
        Err(e) => {
            tracing::info!(reason = %e.reason(), "the DM assistant did not answer");
            return Ok(false);
        }
    };
    let (text, handoff, reason, gap, used) = match outcome {
        Outcome::Answered { text, used } => (text, false, None, false, used),
        Outcome::Bot { text } => (text, false, None, false, vec![]),
        Outcome::Handoff { text, reason, gap } => (text, true, Some(reason), gap, vec![]),
    };
    let msg = OutMessage {
        contact_id: cid.clone(),
        content: Content::text(text),
        origin: Origin::Ai,
        human_agent: false,
        reply_to_comment: None,
        typing_seconds: Some(1.0),
    };
    if let Err(e) = sender.send(state, msg).await {
        tracing::warn!(reason = %e.reason(), "the DM assistant's reply was not sent");
    }
    if !used.is_empty() {
        let ids: Vec<String> = used.iter().map(|u| u.id.clone()).collect();
        state
            .db
            .call(move |c| {
                for id in ids {
                    c.execute("UPDATE kb_articles SET uses = uses + 1 WHERE id = ?1", params![id])?;
                }
                Ok(())
            })
            .await?;
        state.bus.publish("ai.answers.used", json!({ "contact_id": cid }));
    }
    if handoff {
        hand_to_team(state, &cid, question, gap, reason.as_deref().unwrap_or("")).await?;
    }
    Ok(true)
}

/// The last few messages before this one, oldest first, as `(user|assistant, text)`.
fn history(c: &Connection, contact_id: &str, skip: Option<&str>) -> Result<Vec<(String, String)>> {
    let mut st = c.prepare(
        "SELECT id, direction, text FROM msg_messages
         WHERE contact_id = ?1 AND direction IN ('in','out') AND text IS NOT NULL AND text <> ''
         ORDER BY at DESC, id DESC LIMIT 8",
    )?;
    let mut v: Vec<(String, String)> = st
        .query_map(params![contact_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter(|(id, _, _)| Some(id.as_str()) != skip)
        .map(|(_, dir, text)| (if dir == "in" { "user".to_string() } else { "assistant".to_string() }, text))
        .collect();
    // The newest inbound line is the question itself when the message id was not given.
    if skip.is_none() && v.first().is_some_and(|(r, _)| r == "user") {
        v.remove(0);
    }
    v.reverse();
    Ok(v)
}

/// Opens the conversation for the team, pauses automation for this person and keeps the question as a gap.
pub async fn hand_to_team(state: &AppState, contact_id: &str, question: &str, gap: bool, reason: &str) -> Result<()> {
    let hours: i64 = state.settings.get_or("messaging.pause_hours", 12i64).await?;
    let until = time::fmt(time::now_utc() + chrono::Duration::hours(hours.max(1)));
    let (cid, now) = (contact_id.to_string(), time::now());
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE msg_contacts SET status = 'open', snoozed_until = NULL, automation_paused_until = ?2, updated_at = ?3 WHERE id = ?1",
                params![cid, until, now],
            )?;
            Ok(())
        })
        .await?;
    if gap {
        answers::record_gap(state, question, Some(contact_id.to_string())).await?;
    }
    tracing::info!(contact = contact_id, reason, "the DM assistant handed a conversation to the team");
    state.bus.publish("inbox.conversation.changed", json!({ "id": contact_id }));
    state.bus.publish("ai.handoff", json!({ "contact_id": contact_id }));
    Ok(())
}
