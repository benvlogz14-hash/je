//! The Sender: the only way anything is sent. Every rule in ARCHITECTURE.md "Sending rules" is checked here, every
//! attempt is recorded in `msg_messages` (sent, blocked or failed, with a plain reason) and in the activity log.

use std::sync::Arc;

use async_trait::async_trait;
use chrono::{DateTime, Duration as CDuration, Utc};
use hq_core::contacts::Contact;
use hq_core::messaging::{Content, OutMessage, Origin, SendOutcome, SendStatus};
use hq_core::prelude::*;
use hq_core::services::Sender;

use crate::graph;
use crate::store::{self, clip, Channel, Line};

pub const DEFAULT_HOURLY_CAP: i64 = 200;
pub const DEFAULT_BUSY_POST: i64 = 20;
pub const DEFAULT_PAUSE_HOURS: i64 = 12;

pub fn default_wordings() -> Vec<String> {
    vec![
        "Thanks! Check your messages.".into(),
        "Sent you a message!".into(),
        "Just sent it to your inbox.".into(),
        "Look in your messages for the details.".into(),
    ]
}

pub struct HqSender;

pub fn register(state: &AppState) {
    state.services.set_sender(Arc::new(HqSender));
}

#[async_trait]
impl Sender for HqSender {
    async fn send(&self, state: &AppState, msg: OutMessage) -> Result<SendOutcome> {
        deliver(state, msg, None, false).await
    }

    async fn reply_publicly(&self, state: &AppState, comment_id: &str, text: &str) -> Result<()> {
        reply_publicly(state, comment_id, text).await
    }

    async fn is_follower(&self, state: &AppState, contact_id: &str) -> Result<Option<bool>> {
        is_follower(state, contact_id).await
    }
}

/// The comment a private reply answers: when it was made and whether it already got its one private reply.
#[derive(Clone, Debug)]
pub struct CommentInfo {
    pub at: String,
    pub private_reply_at: Option<String>,
}

/// The rules, as one pure function so they can be tested with any `now`. `None` = allowed, `Some(reason)` = blocked.
pub fn check(
    contact: &Contact,
    channel: &Channel,
    msg: &OutMessage,
    comment: Option<&CommentInfo>,
    now: DateTime<Utc>,
    confirmation: bool,
) -> Option<String> {
    if channel.status == "disconnected" {
        return Some(format!(
            "{} is not connected, so nothing can be sent. Reconnect it under Settings, Connections.",
            channel.label()
        ));
    }
    if contact.blocked_at.is_some() {
        return Some("They blocked this account.".into());
    }
    if contact.opted_out_at.is_some() && !confirmation {
        return Some("They asked us to stop messaging them.".into());
    }
    let automated = msg.origin.automated();
    if automated && !confirmation && contact.automation_paused(now) {
        let until = contact
            .automation_paused_until
            .as_deref()
            .and_then(time::parse)
            .map(|t| t.format("%b %-d at %-I:%M %p UTC").to_string())
            .unwrap_or_default();
        return Some(format!(
            "A teammate is handling this conversation, so automated messages are paused until {until}."
        ));
    }
    if let Some(cid) = msg.reply_to_comment.as_deref() {
        let Some(info) = comment else {
            return Some(format!("We could not find the comment {cid} this was meant to answer."));
        };
        if info.private_reply_at.is_some() {
            return Some("This comment already got its private reply. Meta allows one per comment.".into());
        }
        let at = time::parse(&info.at).unwrap_or(now);
        if now > at + CDuration::days(contacts::HUMAN_WINDOW_DAYS) {
            return Some("Meta only allows a private reply within 7 days of a comment, and this comment is older.".into());
        }
        return None;
    }
    let human = !automated && msg.human_agent && channel.config.get("human_agent").and_then(|v| v.as_bool()).unwrap_or(true);
    // The one confirmation after STOP may still go out inside the window.
    let probe;
    let contact = if confirmation && contact.opted_out_at.is_some() {
        probe = Contact { opted_out_at: None, ..contact.clone() };
        &probe
    } else {
        contact
    };
    let w = if human { contacts::human_window(contact, now) } else { contacts::window(contact, now) };
    if w.open {
        None
    } else if !automated && !human && contacts::human_window(contact, now).open {
        Some(format!(
            "{} Tick \"Reply as a person\" to use Meta's 7 day allowance for replies a teammate writes.",
            w.reason
        ))
    } else {
        Some(w.reason)
    }
}

struct Ctx {
    contact: Contact,
    channel: Channel,
    comment: Option<CommentInfo>,
    #[allow(dead_code)]
    post: Option<String>,
    sent_last_hour: i64,
}

async fn load(state: &AppState, msg: &OutMessage) -> Result<Ctx> {
    let cid = msg.contact_id.clone();
    let comment_id = msg.reply_to_comment.clone();
    state
        .db
        .call(move |c| {
            let contact = contacts::get(c, &cid)?.ok_or_else(|| not_found("person"))?;
            let channel = store::channel(c, &contact.channel_id)?.ok_or_else(|| not_found("channel"))?;
            let (comment, post) = match comment_id {
                Some(id) => {
                    let r = c
                        .query_row(
                            "SELECT at, private_reply_at, post_external_id FROM msg_comments WHERE channel_id = ?1 AND external_id = ?2",
                            params![channel.id, id],
                            |r| Ok((CommentInfo { at: r.get(0)?, private_reply_at: r.get(1)? }, r.get::<_, Option<String>>(2)?)),
                        )
                        .optional()?;
                    match r {
                        Some((i, p)) => (Some(i), p),
                        None => (None, None),
                    }
                }
                None => (None, None),
            };
            let since = time::fmt(time::now_utc() - CDuration::hours(1));
            let sent_last_hour: i64 = db::one(
                c,
                "SELECT COUNT(*) FROM msg_messages WHERE channel_id = ?1 AND direction = 'out' AND status IN ('sent','delivered','read') AND origin != 'agent' AND at >= ?2",
                params![channel.id, since],
            )?;
            Ok(Ctx { contact, channel, comment, post, sent_last_hour })
        })
        .await
}

/// Writes (or updates, for a retried send) the message row. Returns its id.
#[allow(clippy::too_many_arguments)]
fn record(
    c: &Connection,
    existing: Option<&str>,
    msg: &OutMessage,
    channel_id: &str,
    content: &Content,
    status: &str,
    error: Option<&str>,
    external_id: Option<&str>,
) -> Result<String> {
    let (flow_id, node_id, run_id, broadcast_id, user_id) = match &msg.origin {
        Origin::Flow { flow_id, node_id, run_id } => (Some(flow_id.clone()), Some(node_id.clone()), Some(run_id.clone()), None, None),
        Origin::Broadcast { id } => (None, None, None, Some(id.clone()), None),
        Origin::Agent { user_id } => (None, None, None, None, Some(user_id.clone())),
        _ => (None, None, None, None, None),
    };
    let text = content.preview();
    let cj = serde_json::to_string(content)?;
    let now = time::now();
    if let Some(id) = existing {
        c.execute(
            "UPDATE msg_messages SET status = ?2, error = ?3, external_id = COALESCE(?4, external_id), text = ?5, content_json = ?6, at = ?7 WHERE id = ?1",
            params![id, status, error, external_id, text, cj, now],
        )?;
        return Ok(id.to_string());
    }
    let id = ids::new_id("msg");
    c.execute(
        "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, content_json, external_id, origin,
           user_id, flow_id, node_id, run_id, broadcast_id, comment_id, status, error, at)
         VALUES (?1, ?2, ?3, 'out', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        params![
            id, msg.contact_id, channel_id, content.kind(), text, cj, external_id, msg.origin.as_str(), user_id,
            flow_id, node_id, run_id, broadcast_id, msg.reply_to_comment, status, error, now
        ],
    )?;
    Ok(id)
}

fn with_disclosure(content: &Content, line: &str) -> Option<Content> {
    match content {
        Content::Text { text, quick_replies, buttons } => Some(Content::Text {
            text: format!("{line}\n\n{text}"),
            quick_replies: quick_replies.clone(),
            buttons: buttons.clone(),
        }),
        _ => None,
    }
}

/// Sends one message through the channel's transport (Meta or the simulator). Returns Meta's id for each part.
async fn transport(state: &AppState, ch: &Channel, contact: &Contact, msg: &OutMessage, content: &Content) -> std::result::Result<String, graph::GraphError> {
    if ch.is_simulator() {
        return Ok(format!("sim_{}", ids::new_id("mid")));
    }
    let token = state
        .secrets
        .get(&format!("channel.{}.token", ch.id))
        .await
        .ok()
        .flatten()
        .ok_or(graph::GraphError { http: 0, code: 190, subcode: 0, message: "no token".into() })?;
    let parts = graph::to_meta(content, &ch.kind);
    // The "Human Agent" tag needs Meta's extra approval, so it is only used once the ordinary 24 hours are over.
    let human = matches!(msg.origin, Origin::Agent { .. }) && msg.human_agent && msg.reply_to_comment.is_none() && !contacts::window(contact, time::now_utc()).open;
    if let Some(secs) = msg.typing_seconds.filter(|s| *s > 0.0) {
        if msg.reply_to_comment.is_none() {
            graph::typing(&state.http, ch, &token, &contact.external_id).await;
            tokio::time::sleep(std::time::Duration::from_millis((secs.min(3.0) * 1000.0) as u64)).await;
        }
    }
    let mut first = String::new();
    for (i, part) in parts.into_iter().enumerate() {
        let recipient = match (&msg.reply_to_comment, i) {
            (Some(cid), 0) => json!({ "comment_id": cid }),
            (Some(_), _) => break, // a private reply is one message
            _ => json!({ "id": contact.external_id }),
        };
        let mid = graph::send_one(&state.http, ch, &token, recipient, part, human).await?;
        if i == 0 {
            first = mid;
        }
    }
    Ok(first)
}

/// Sends a message after checking every rule. `existing` is the row of a queued send being retried; `confirmation`
/// is the one reply to STOP (or HUMAN), which may go to someone who just opted out.
pub async fn deliver(state: &AppState, msg: OutMessage, existing: Option<String>, confirmation: bool) -> Result<SendOutcome> {
    msg.content.validate()?;
    let ctx = load(state, &msg).await?;
    let now = time::now_utc();
    let ch = ctx.channel.clone();
    let contact = ctx.contact.clone();
    let who = contact.display_name();

    if let Some(reason) = check(&contact, &ch, &msg, ctx.comment.as_ref(), now, confirmation) {
        let (m, chid, content, r) = (msg.clone(), ch.id.clone(), msg.content.clone(), reason.clone());
        let summary = format!("Did not send to {who}: {reason}");
        let id = state
            .db
            .call(move |c| {
                let id = record(c, existing.as_deref(), &m, &chid, &content, "blocked", Some(&r), None)?;
                store::log(c, Line {
                    channel_id: Some(&chid), contact_id: Some(&m.contact_id), comment_id: m.reply_to_comment.as_deref(),
                    message_id: Some(&id), kind: if m.reply_to_comment.is_some() { "private_reply" } else { "send" },
                    status: "blocked", summary: &summary,
                })?;
                Ok(id)
            })
            .await?;
        state.bus.publish("inbox.message.new", json!({ "id": id, "contact_id": msg.contact_id }));
        return Ok(SendOutcome { message_id: id, status: SendStatus::Blocked { reason } });
    }

    // Pacing: automated sends stay well under Meta's limits; the rest wait their turn as a job.
    let cap: i64 = state.settings.get_or("channels.hourly_cap", DEFAULT_HOURLY_CAP).await?;
    if msg.origin.automated() && !confirmation && !ch.is_simulator() && ctx.sent_last_hour >= cap.max(1) {
        let delay = 60 + (ctx.sent_last_hour - cap).max(0) * 3600 / cap.max(1);
        return queue_retry(state, msg, existing, &ch, delay, "We are pacing messages to stay well inside Meta's limits").await;
    }

    // The first automated message a person ever gets says that the replies are automated.
    let campaign = Campaign::load(state).await?;
    let mut content = msg.content.clone();
    let mut disclose = false;
    if msg.origin.automated() && campaign.disclosure_enabled && contact.disclosed_at.is_none() {
        if let Some(c2) = with_disclosure(&content, campaign.disclosure_line.trim()) {
            content = c2;
            disclose = true;
        } else if msg.reply_to_comment.is_none() {
            let pre = Content::text(campaign.disclosure_line.trim());
            if transport(state, &ch, &contact, &msg, &pre).await.is_ok() {
                let (m, chid) = (msg.clone(), ch.id.clone());
                state.db.call(move |c| record(c, None, &m, &chid, &pre, "sent", None, None).map(|_| ())).await?;
                disclose = true;
            }
        }
    }

    match transport(state, &ch, &contact, &msg, &content).await {
        Ok(mid) => {
            let pause_hours: i64 = state.settings.get_or("messaging.pause_hours", DEFAULT_PAUSE_HOURS).await?;
            let (m, chid, cont) = (msg.clone(), ch.id.clone(), content.clone());
            let label = match &msg.origin {
                Origin::Agent { .. } => "A teammate's reply",
                Origin::Flow { .. } => "An automated message",
                Origin::Broadcast { .. } => "A broadcast message",
                Origin::Sequence { .. } => "A sequence message",
                Origin::Ai => "An AI reply",
                Origin::System => "A message",
            };
            let summary = if msg.reply_to_comment.is_some() {
                format!("Sent the private reply to {who}'s comment.")
            } else {
                format!("{label} went to {who}: \"{}\"", clip(&content.preview(), 80))
            };
            let mid2 = if mid.is_empty() { None } else { Some(mid) };
            let id = state
                .db
                .call(move |c| {
                    let id = record(c, existing.as_deref(), &m, &chid, &cont, "sent", None, mid2.as_deref())?;
                    let now_s = time::now();
                    let paused = match m.origin {
                        Origin::Agent { .. } => Some(time::fmt(time::now_utc() + CDuration::hours(pause_hours.max(0)))),
                        _ => None,
                    };
                    c.execute(
                        "UPDATE msg_contacts SET last_outbound_at = ?2, last_message_at = ?2, last_message_text = ?3,
                           last_message_dir = 'out', updated_at = ?2,
                           disclosed_at = CASE WHEN ?4 = 1 AND disclosed_at IS NULL THEN ?2 ELSE disclosed_at END,
                           automation_paused_until = COALESCE(?5, automation_paused_until)
                         WHERE id = ?1",
                        params![m.contact_id, now_s, clip(&cont.preview(), 200), disclose as i64, paused],
                    )?;
                    if let Some(cid) = m.reply_to_comment.as_deref() {
                        c.execute(
                            "UPDATE msg_comments SET private_reply_at = ?3 WHERE channel_id = ?1 AND external_id = ?2",
                            params![chid, cid, now_s],
                        )?;
                    }
                    store::log(c, Line {
                        channel_id: Some(&chid), contact_id: Some(&m.contact_id), comment_id: m.reply_to_comment.as_deref(),
                        message_id: Some(&id), kind: if m.reply_to_comment.is_some() { "private_reply" } else { "send" },
                        status: "sent", summary: &summary,
                    })?;
                    Ok(id)
                })
                .await?;
            state.bus.publish("inbox.message.new", json!({ "id": id, "contact_id": msg.contact_id }));
            if matches!(msg.origin, Origin::Agent { .. }) {
                state.bus.publish("inbox.conversation.changed", json!({ "id": msg.contact_id }));
            }
            Ok(SendOutcome { message_id: id, status: SendStatus::Sent })
        }
        Err(e) if e.is_rate_limit() || e.code == -1 || e.code == 1 || e.code == 2 => {
            let delay = if e.is_rate_limit() { 15 * 60 } else { 2 * 60 };
            queue_retry(state, msg, existing, &ch, delay, &e.plain()).await
        }
        Err(e) => {
            let reason = e.plain();
            if e.is_token_problem() {
                let chid = ch.id.clone();
                let r = reason.clone();
                state.db.call(move |c| store::set_status(c, &chid, "needs_attention", Some(&r))).await?;
                state.bus.publish("settings.changed", json!({ "key": "channels.status" }));
                let mut n = notify::Notice::new(notify::To::Role(Role::Admin), "connection", &format!("{} needs to be reconnected", ch.name));
                n.body = Some("Messages cannot go out until an owner or admin reconnects it under Settings, Connections.".into());
                n.route = Some("/settings/connections/meta".into());
                n.tone = Some("bad".into());
                let _ = notify::send(state, n).await;
            }
            let (m, chid, cont, r) = (msg.clone(), ch.id.clone(), content.clone(), reason.clone());
            let status = if e.is_window() { "blocked" } else { "failed" };
            let summary = format!("Could not send to {who}: {reason}");
            let id = state
                .db
                .call(move |c| {
                    let id = record(c, existing.as_deref(), &m, &chid, &cont, status, Some(&r), None)?;
                    store::log(c, Line {
                        channel_id: Some(&chid), contact_id: Some(&m.contact_id), comment_id: m.reply_to_comment.as_deref(),
                        message_id: Some(&id), kind: if m.reply_to_comment.is_some() { "private_reply" } else { "send" },
                        status, summary: &summary,
                    })?;
                    Ok(id)
                })
                .await?;
            state.bus.publish("inbox.message.new", json!({ "id": id, "contact_id": msg.contact_id }));
            Ok(SendOutcome {
                message_id: id,
                status: if e.is_window() { SendStatus::Blocked { reason } } else { SendStatus::Failed { reason } },
            })
        }
    }
}

async fn queue_retry(state: &AppState, msg: OutMessage, existing: Option<String>, ch: &Channel, delay_secs: i64, why: &str) -> Result<SendOutcome> {
    let minutes = (delay_secs + 59) / 60;
    let reason = format!("{why}. It will go out automatically in about {minutes} minute{}.", if minutes == 1 { "" } else { "s" });
    let (m, chid, content, r) = (msg.clone(), ch.id.clone(), msg.content.clone(), reason.clone());
    let summary = format!("Waiting to send: {reason}");
    let id = state
        .db
        .call(move |c| {
            let id = record(c, existing.as_deref(), &m, &chid, &content, "queued", Some(&r), None)?;
            store::log(c, Line {
                channel_id: Some(&chid), contact_id: Some(&m.contact_id), comment_id: m.reply_to_comment.as_deref(),
                message_id: Some(&id), kind: "send", status: "queued", summary: &summary,
            })?;
            Ok(id)
        })
        .await?;
    state
        .jobs
        .enqueue_unique(
            "channels.send",
            &format!("channels.send:{id}"),
            json!({ "message_id": id, "msg": msg }),
            time::now_utc() + CDuration::seconds(delay_secs),
        )
        .await?;
    state.bus.publish("inbox.message.new", json!({ "id": id, "contact_id": msg.contact_id }));
    Ok(SendOutcome { message_id: id, status: SendStatus::Failed { reason } })
}

/// The `channels.send` job: a queued send's turn has come. Safe to run twice (a sent row is left alone).
pub async fn retry_job(state: AppState, job: Job) -> Result<()> {
    let id = job.payload["message_id"].as_str().unwrap_or_default().to_string();
    let msg: OutMessage = serde_json::from_value(job.payload["msg"].clone())?;
    let i2 = id.clone();
    let status: Option<String> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT status FROM msg_messages WHERE id = ?1", [i2], |r| r.get(0)).optional()?))
        .await?;
    if status.as_deref() != Some("queued") {
        return Ok(());
    }
    deliver(&state, msg, Some(id), false).await?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------
// Public replies under comments, with the governor for busy posts

pub async fn reply_publicly(state: &AppState, comment_id: &str, text: &str) -> Result<()> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err(invalid("A public reply needs some text."));
    }
    let cid = comment_id.to_string();
    let window_start = time::fmt(time::now_utc() - CDuration::minutes(10));
    let found = state
        .db
        .call(move |c| {
            let row = c
                .query_row(
                    "SELECT channel_id, post_external_id, contact_id, username FROM msg_comments WHERE external_id = ?1 ORDER BY at DESC LIMIT 1",
                    [cid.as_str()],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?)),
                )
                .optional()?;
            let Some((chid, post, contact, user)) = row else { return Ok(None) };
            let ch = store::channel(c, &chid)?.ok_or_else(|| not_found("channel"))?;
            let recent: i64 = db::one(
                c,
                "SELECT COUNT(*) FROM channels_public_replies WHERE channel_id = ?1 AND post_external_id IS ?2 AND status = 'sent' AND at >= ?3",
                params![chid, post, window_start],
            )?;
            let mut st = c.prepare(
                "SELECT text FROM channels_public_replies WHERE channel_id = ?1 AND post_external_id IS ?2 AND status = 'sent' ORDER BY at DESC LIMIT 3",
            )?;
            let last: Vec<String> = st.query_map(params![chid, post], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            Ok(Some((ch, post, contact, user, recent, last)))
        })
        .await?;
    let Some((ch, post, contact, user, recent, last)) = found else {
        return Err(not_found("comment"));
    };
    let who = user.map(|u| format!("@{u}")).unwrap_or_else(|| "someone".into());
    let busy: i64 = state.settings.get_or("channels.busy_post_per_10min", DEFAULT_BUSY_POST).await?;
    let record_reply = |status: &'static str, text: String, reason: Option<String>| {
        let (chid, post, cid, contact) = (ch.id.clone(), post.clone(), comment_id.to_string(), contact.clone());
        let summary = match status {
            "sent" => format!("Replied publicly under {who}'s comment: \"{}\"", clip(&text, 80)),
            "skipped" => format!("Did not reply publicly under {who}'s comment: {}", reason.clone().unwrap_or_default()),
            _ => format!("The public reply under {who}'s comment failed: {}", reason.clone().unwrap_or_default()),
        };
        async move {
            state
                .db
                .call(move |c| {
                    c.execute(
                        "INSERT INTO channels_public_replies (id, channel_id, post_external_id, comment_id, text, status, reason, at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                        params![ids::new_id("chp"), chid, post, cid, text, status, reason, time::now()],
                    )?;
                    if status == "sent" {
                        c.execute(
                            "UPDATE msg_comments SET public_reply = ?3 WHERE channel_id = ?1 AND external_id = ?2",
                            params![chid, cid, text],
                        )?;
                    }
                    store::log(c, Line {
                        channel_id: Some(&chid), contact_id: contact.as_deref(), comment_id: Some(&cid),
                        kind: "public_reply", status, summary: &summary, ..Default::default()
                    })?;
                    Ok(())
                })
                .await
        }
    };
    if recent >= busy.max(1) {
        record_reply(
            "skipped",
            text,
            Some("this post is getting a lot of comments, so public replies are paused for a few minutes to keep the account from looking like spam. The private message still goes out.".into()),
        )
        .await?;
        return Ok(());
    }
    // Rotate wordings: never post the same words twice in a row on one post.
    let mut chosen = text.clone();
    if last.iter().any(|t| t == &chosen) {
        let mut pool: Vec<String> = state.settings.get("channels.public_reply_wordings").await?.unwrap_or_else(default_wordings);
        pool.retain(|w| !w.trim().is_empty() && !last.contains(w));
        if let Some(w) = pool.into_iter().nth((recent as usize) % 4) {
            chosen = w;
        }
    }
    if ch.is_simulator() {
        record_reply("sent", chosen, None).await?;
        return Ok(());
    }
    let token = state.secrets.get(&format!("channel.{}.token", ch.id)).await?;
    let Some(token) = token else {
        record_reply("failed", chosen, Some("the account is not connected".into())).await?;
        return Err(invalid("This account is not connected. Reconnect it under Settings, Connections."));
    };
    let url = if ch.kind == "instagram" {
        format!("{}/{}/replies", graph::base_for(&ch), graph::enc(comment_id))
    } else {
        format!("{}/{}/comments", graph::base_for(&ch), graph::enc(comment_id))
    };
    match graph::post(&state.http, &url, &token, &json!({ "message": chosen })).await {
        Ok(_) => {
            record_reply("sent", chosen, None).await?;
            Ok(())
        }
        Err(e) => {
            let r = e.plain();
            record_reply("failed", chosen, Some(r.clone())).await?;
            Err(upstream(r))
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Followers

/// Instagram's `is_user_follow_business` profile field (it is not always returned: then the answer is unknown).
pub async fn is_follower(state: &AppState, contact_id: &str) -> Result<Option<bool>> {
    let cid = contact_id.to_string();
    let (contact, ch) = state
        .db
        .call(move |c| {
            let contact = contacts::get(c, &cid)?.ok_or_else(|| not_found("person"))?;
            let ch = store::channel(c, &contact.channel_id)?.ok_or_else(|| not_found("channel"))?;
            Ok((contact, ch))
        })
        .await?;
    if ch.is_simulator() || ch.kind != "instagram" {
        return Ok(contact.is_follower);
    }
    let Some(token) = state.secrets.get(&format!("channel.{}.token", ch.id)).await? else {
        return Ok(contact.is_follower);
    };
    let url = format!("{}/{}?fields=is_user_follow_business", graph::base_for(&ch), graph::enc(&contact.external_id));
    match graph::get(&state.http, &url, &token).await {
        Ok(v) => {
            let f = v.get("is_user_follow_business").and_then(|b| b.as_bool());
            if let Some(f) = f {
                let id = contact.id.clone();
                state
                    .db
                    .call(move |c| {
                        c.execute("UPDATE msg_contacts SET is_follower = ?2, updated_at = ?3 WHERE id = ?1", params![id, f as i64, time::now()])?;
                        Ok(())
                    })
                    .await?;
            }
            Ok(f.or(contact.is_follower))
        }
        Err(_) => Ok(contact.is_follower),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contact(last_inbound: Option<&str>) -> Contact {
        Contact {
            id: "con_1".into(), channel_id: "chn_1".into(), external_id: "1".into(), name: Some("Sam".into()),
            username: None, avatar_url: None, email: None, phone: None, zip: None, is_follower: None,
            follower_count: None, fields: json!({}), source: None, first_seen_at: "2026-12-01T00:00:00Z".into(),
            last_inbound_at: last_inbound.map(|s| s.into()), last_outbound_at: None, last_message_at: None,
            last_message_text: None, last_message_dir: None, unread: 0, status: "open".into(), snoozed_until: None,
            assigned_to: None, automation_paused_until: None, opted_out_at: None, blocked_at: None, disclosed_at: None,
            donor_id: None, donated_cents: 0, notes: None, created_at: "2026-12-01T00:00:00Z".into(),
            updated_at: "2026-12-01T00:00:00Z".into(),
        }
    }

    fn channel() -> Channel {
        Channel {
            id: "chn_1".into(), kind: "instagram".into(), name: "@jane".into(), external_id: Some("9".into()),
            username: None, avatar_url: None, status: "connected".into(), config: json!({}), last_error: None,
            connected_at: None,
        }
    }

    fn out(origin: Origin) -> OutMessage {
        OutMessage { contact_id: "con_1".into(), content: Content::text("Hi"), origin, human_agent: false, reply_to_comment: None, typing_seconds: None }
    }

    #[test]
    fn window_edges() {
        let last = "2026-12-20T10:00:00Z";
        let now_ok = time::parse("2026-12-21T09:59:59Z").unwrap();
        let now_late = time::parse("2026-12-21T10:00:01Z").unwrap();
        let c = contact(Some(last));
        assert_eq!(check(&c, &channel(), &out(Origin::Ai), None, now_ok, false), None);
        let r = check(&c, &channel(), &out(Origin::Ai), None, now_late, false).unwrap();
        assert!(r.contains("more than 24 hours"), "{r}");
        // A teammate may use the 7 day allowance when they say so.
        let mut m = out(Origin::Agent { user_id: "usr_1".into() });
        assert!(check(&c, &channel(), &m, None, now_late, false).unwrap().contains("Reply as a person"));
        m.human_agent = true;
        assert_eq!(check(&c, &channel(), &m, None, now_late, false), None);
    }

    #[test]
    fn opt_out_pause_and_comments() {
        let now = time::parse("2026-12-20T11:00:00Z").unwrap();
        let mut c = contact(Some("2026-12-20T10:00:00Z"));
        c.opted_out_at = Some("2026-12-20T10:30:00Z".into());
        assert!(check(&c, &channel(), &out(Origin::Ai), None, now, false).unwrap().contains("stop"));
        assert_eq!(check(&c, &channel(), &out(Origin::System), None, now, true), None);
        c.opted_out_at = None;
        c.automation_paused_until = Some("2026-12-20T20:00:00Z".into());
        assert!(check(&c, &channel(), &out(Origin::Ai), None, now, false).unwrap().contains("teammate"));
        assert_eq!(check(&c, &channel(), &out(Origin::Agent { user_id: "u".into() }), None, now, false), None);
        c.automation_paused_until = None;
        let mut m = out(Origin::Ai);
        m.reply_to_comment = Some("c1".into());
        let fresh = CommentInfo { at: "2026-12-19T11:00:00Z".into(), private_reply_at: None };
        let none_inbound = contact(None);
        assert_eq!(check(&none_inbound, &channel(), &m, Some(&fresh), now, false), None);
        let old = CommentInfo { at: "2026-12-12T10:00:00Z".into(), private_reply_at: None };
        assert!(check(&none_inbound, &channel(), &m, Some(&old), now, false).unwrap().contains("7 days"));
        let done = CommentInfo { at: "2026-12-19T11:00:00Z".into(), private_reply_at: Some("x".into()) };
        assert!(check(&none_inbound, &channel(), &m, Some(&done), now, false).unwrap().contains("one per comment"));
    }
}
