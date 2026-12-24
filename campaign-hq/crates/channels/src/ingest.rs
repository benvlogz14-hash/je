//! What happens when someone writes, taps, comments or replies to a story, on Meta or in the simulator: the person is
//! found or added, the message is stored, STOP and HUMAN are honoured, and the event goes to the automations. When
//! nothing handles it, the conversation opens for the team.

use chrono::Duration as CDuration;
use hq_core::contacts::ContactSeed;
use hq_core::messaging::{CommentRef, Content, InboundEvent, InboundKind, OutMessage, Origin};
use hq_core::prelude::*;

use crate::graph;
use crate::sender;
use crate::store::{self, clip, Channel, Line};

pub fn default_stop_words() -> Vec<String> {
    ["stop", "stopall", "unsubscribe", "cancel", "end", "quit"].iter().map(|s| s.to_string()).collect()
}
pub fn default_human_words() -> Vec<String> {
    ["human", "agent", "person", "representative", "real person"].iter().map(|s| s.to_string()).collect()
}
const START_WORDS: &[&str] = &["start", "unstop", "resume"];

#[derive(Clone, Debug)]
pub struct CommentIn {
    pub id: String,
    pub post: Option<String>,
    pub live: bool,
}

/// One inbound event in our own words, before the person is looked up.
#[derive(Clone, Debug)]
pub struct Incoming {
    pub channel: Channel,
    pub from_external: String,
    pub from_name: Option<String>,
    pub from_username: Option<String>,
    pub kind: InboundKind,
    pub text: Option<String>,
    pub payload: Option<String>,
    pub external_mid: Option<String>,
    pub comment: Option<CommentIn>,
    pub referral: Option<String>,
    pub attachments: Value,
    pub at: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Received {
    pub contact_id: String,
    pub message_id: Option<String>,
    pub duplicate: bool,
    pub handled: bool,
    pub note: String,
}

fn kind_str(k: InboundKind) -> &'static str {
    match k {
        InboundKind::Message => "text",
        InboundKind::QuickReply => "quick_reply",
        InboundKind::Postback => "postback",
        InboundKind::Comment | InboundKind::LiveComment => "comment",
        InboundKind::StoryReply => "story_reply",
        InboundKind::StoryMention => "story_mention",
        InboundKind::Referral => "text",
    }
}

fn source_for(inc: &Incoming) -> String {
    match inc.kind {
        InboundKind::Comment | InboundKind::LiveComment => {
            format!("comment:{}", inc.comment.as_ref().and_then(|c| c.post.clone()).unwrap_or_default())
        }
        InboundKind::StoryReply | InboundKind::StoryMention => "story".into(),
        InboundKind::Referral => format!("ref:{}", inc.referral.clone().unwrap_or_default()),
        _ => if inc.channel.is_simulator() { "simulator".into() } else { "dm".into() },
    }
}

fn describe(inc: &Incoming, who: &str) -> String {
    let t = inc.text.as_deref().map(|t| clip(t, 80)).unwrap_or_default();
    match inc.kind {
        InboundKind::Message => format!("{who} sent a message: \"{t}\""),
        InboundKind::QuickReply => format!("{who} tapped \"{t}\""),
        InboundKind::Postback => format!("{who} tapped the button \"{t}\""),
        InboundKind::Comment => format!("{who} commented \"{t}\""),
        InboundKind::LiveComment => format!("{who} commented on the live video: \"{t}\""),
        InboundKind::StoryReply => format!("{who} replied to the story: \"{t}\""),
        InboundKind::StoryMention => format!("{who} mentioned the campaign in their story"),
        InboundKind::Referral => format!("{who} opened a link with the code \"{}\"", inc.referral.clone().unwrap_or_default()),
    }
}

fn word_match(text: &str, words: &[String]) -> bool {
    let t: String = text.trim().trim_matches(|c: char| !c.is_alphanumeric() && c != ' ').to_lowercase();
    !t.is_empty() && words.iter().any(|w| w.trim().to_lowercase() == t)
}

/// Stores an inbound event and hands it on. Duplicates (the same message or comment delivered twice) are skipped.
pub async fn receive(state: &AppState, inc: Incoming) -> Result<Received> {
    receive_with(state, inc, false).await
}

/// `receive`, or with `quiet` for something old that was only now fetched (history, or the computer was off): it is
/// stored and shown to the team, STOP and START are still honoured, but no automation, reply or notice follows.
pub async fn receive_with(state: &AppState, inc: Incoming, quiet: bool) -> Result<Received> {
    let is_comment = matches!(inc.kind, InboundKind::Comment | InboundKind::LiveComment);
    let i2 = inc.clone();
    let stored = state
        .db
        .tx(move |tx| {
            let inc = i2;
            if let Some(mid) = inc.external_mid.as_deref() {
                let dup: i64 = db::one(tx, "SELECT COUNT(*) FROM msg_messages WHERE channel_id = ?1 AND external_id = ?2", params![inc.channel.id, mid])?;
                if dup > 0 {
                    return Ok(None);
                }
            }
            let seed = ContactSeed {
                name: inc.from_name.clone(),
                username: inc.from_username.clone(),
                source: Some(source_for(&inc)),
                ..Default::default()
            };
            let (contact, is_new) = contacts::upsert_external(tx, &inc.channel.id, &inc.from_external, seed)?;
            if let Some(cm) = &inc.comment {
                let n = tx.execute(
                    "INSERT OR IGNORE INTO msg_comments (id, channel_id, post_external_id, external_id, contact_id, from_external_id, username, text, at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![ids::new_id("cmt"), inc.channel.id, cm.post, cm.id, contact.id, inc.from_external, inc.from_username, inc.text, inc.at],
                )?;
                if n == 0 {
                    return Ok(None);
                }
            }
            let mid = ids::new_id("msg");
            let content = if inc.attachments.is_null() { None } else { Some(serde_json::to_string(&json!({ "attachments": inc.attachments }))?) };
            tx.execute(
                "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, content_json, payload, external_id, origin, comment_id, status, at)
                 VALUES (?1, ?2, ?3, 'in', ?4, ?5, ?6, ?7, ?8, 'contact', ?9, 'received', ?10)",
                params![mid, contact.id, inc.channel.id, kind_str(inc.kind), inc.text, content, inc.payload, inc.external_mid, inc.comment.as_ref().map(|c| c.id.clone()), inc.at],
            )?;
            let preview = match inc.kind {
                InboundKind::StoryMention => "Mentioned you in their story".to_string(),
                InboundKind::Comment | InboundKind::LiveComment => format!("Commented: {}", inc.text.clone().unwrap_or_default()),
                _ => inc.text.clone().unwrap_or_else(|| "Sent an attachment".into()),
            };
            // Times only move forward: a message fetched late never hides a newer one or shortens the reply window.
            tx.execute(
                "UPDATE msg_contacts SET
                   last_message_text = CASE WHEN last_message_at IS NULL OR ?2 >= last_message_at THEN ?3 ELSE last_message_text END,
                   last_message_dir = CASE WHEN last_message_at IS NULL OR ?2 >= last_message_at THEN 'in' ELSE last_message_dir END,
                   last_message_at = CASE WHEN last_message_at IS NULL OR ?2 >= last_message_at THEN ?2 ELSE last_message_at END,
                   last_inbound_at = CASE WHEN ?4 = 1 OR COALESCE(last_inbound_at, '') > ?2 THEN last_inbound_at ELSE ?2 END,
                   unread = unread + 1, updated_at = ?5
                 WHERE id = ?1",
                params![contact.id, inc.at, clip(&preview, 200), is_comment as i64, time::now()],
            )?;
            let who = contact.display_name();
            store::log(tx, Line {
                channel_id: Some(&inc.channel.id), contact_id: Some(&contact.id), comment_id: inc.comment.as_ref().map(|c| c.id.as_str()),
                message_id: Some(&mid), kind: "inbound", status: "ok", summary: &describe(&inc, &who),
            })?;
            Ok(Some((contact, is_new, mid)))
        })
        .await?;
    let Some((contact, is_new, mid)) = stored else {
        return Ok(Received { contact_id: String::new(), message_id: None, duplicate: true, handled: false, note: "Already received.".into() });
    };
    state.bus.publish("inbox.message.new", json!({ "id": mid, "contact_id": contact.id }));

    // The person's profile, once, where Meta allows it (they have to have messaged us first).
    if is_new && !is_comment && !inc.channel.is_simulator() {
        let _ = state
            .jobs
            .enqueue_unique("channels.profile", &format!("channels.profile:{}", contact.id), json!({ "contact_id": contact.id }), time::now_utc())
            .await;
    }

    let who = contact.display_name();
    let text = inc.text.clone().unwrap_or_default();
    let words_apply = matches!(inc.kind, InboundKind::Message | InboundKind::QuickReply | InboundKind::StoryReply);
    if quiet {
        if words_apply {
            let stop: Vec<String> = state.settings.get("messaging.stop_words").await?.unwrap_or_else(default_stop_words);
            let start: Vec<String> = START_WORDS.iter().map(|s| s.to_string()).collect();
            let out = word_match(&text, &stop);
            if out || word_match(&text, &start) {
                let (cid, at) = (contact.id.clone(), out.then(|| inc.at.clone()));
                state.db.call(move |c| Ok(c.execute("UPDATE msg_contacts SET opted_out_at = ?2 WHERE id = ?1", params![cid, at])?)).await?;
                if let (true, Some(f)) = (out, state.services.flows()) {
                    let _ = f.stop_for(state, &contact.id, "They asked us to stop messaging them.").await;
                }
            }
        }
        let summary = "This arrived while Campaign HQ was not watching, so no automation or automatic reply ran.";
        if is_comment {
            let (chid, cid, cmt) = (inc.channel.id.clone(), contact.id.clone(), inc.comment.as_ref().map(|c| c.id.clone()));
            state
                .db
                .call(move |c| store::log(c, Line { channel_id: Some(&chid), contact_id: Some(&cid), comment_id: cmt.as_deref(), kind: "unhandled", status: "skipped", summary, ..Default::default() }).map(|_| ()))
                .await?;
        } else {
            open_for_team(state, &contact.id, &inc.channel, summary).await?;
        }
        return Ok(Received { contact_id: contact.id, message_id: Some(mid), duplicate: false, handled: false, note: "Kept as history.".into() });
    }
    if words_apply {
        let stop: Vec<String> = state.settings.get("messaging.stop_words").await?.unwrap_or_else(default_stop_words);
        let human: Vec<String> = state.settings.get("messaging.human_words").await?.unwrap_or_else(default_human_words);
        if word_match(&text, &stop) && contact.opted_out_at.is_none() {
            opt_out(state, &contact.id, &who, &inc.channel).await?;
            return Ok(Received { contact_id: contact.id, message_id: Some(mid), duplicate: false, handled: true, note: "They opted out.".into() });
        }
        if contact.opted_out_at.is_some() && word_match(&text, &START_WORDS.iter().map(|s| s.to_string()).collect::<Vec<_>>()) {
            opt_in(state, &contact.id, &who, &inc.channel).await?;
            return Ok(Received { contact_id: contact.id, message_id: Some(mid), duplicate: false, handled: true, note: "They opted back in.".into() });
        }
        if word_match(&text, &human) {
            hand_to_team(state, &contact.id, &who, &inc.channel).await?;
            return Ok(Received { contact_id: contact.id, message_id: Some(mid), duplicate: false, handled: true, note: "Handed to the team.".into() });
        }
    }
    if contact.opted_out_at.is_some() {
        open_for_team(state, &contact.id, &inc.channel, &format!("{who} wrote after opting out, so no automation answered. Shown to the team.")).await?;
        return Ok(Received { contact_id: contact.id, message_id: Some(mid), duplicate: false, handled: false, note: "Opted out: shown to the team.".into() });
    }

    let ev = InboundEvent {
        channel_id: inc.channel.id.clone(),
        contact_id: contact.id.clone(),
        is_new_contact: is_new,
        kind: inc.kind,
        text: inc.text.clone(),
        payload: inc.payload.clone(),
        message_id: Some(mid.clone()),
        comment: inc.comment.as_ref().map(|c| CommentRef { comment_id: c.id.clone(), post_external_id: c.post.clone(), text: inc.text.clone() }),
        referral: inc.referral.clone(),
        at: inc.at.clone(),
    };
    let handled = state.services.dispatch_inbound(state, &ev).await;
    let (chid, cid, cmt) = (inc.channel.id.clone(), contact.id.clone(), inc.comment.as_ref().map(|c| c.id.clone()));
    if handled {
        let summary = "An automation picked this up.".to_string();
        state
            .db
            .call(move |c| {
                if let Some(cm) = cmt.as_deref() {
                    c.execute("UPDATE msg_comments SET trigger_id = COALESCE(trigger_id, 'automation') WHERE channel_id = ?1 AND external_id = ?2", params![chid, cm])?;
                }
                store::log(c, Line { channel_id: Some(&chid), contact_id: Some(&cid), comment_id: cmt.as_deref(), kind: "handled", status: "ok", summary: &summary, ..Default::default() })?;
                Ok(())
            })
            .await?;
    } else if is_comment {
        let summary = "No automation matched this comment, so nothing was sent.".to_string();
        state
            .db
            .call(move |c| {
                store::log(c, Line { channel_id: Some(&chid), contact_id: Some(&cid), comment_id: cmt.as_deref(), kind: "unhandled", status: "skipped", summary: &summary, ..Default::default() })?;
                Ok(())
            })
            .await?;
    } else {
        open_for_team(state, &contact.id, &inc.channel, "No automation answered, so the conversation is open for the team.").await?;
    }
    Ok(Received {
        contact_id: contact.id,
        message_id: Some(mid),
        duplicate: false,
        handled,
        note: if handled { "Handled by an automation.".into() } else { "Open for the team.".into() },
    })
}

async fn open_for_team(state: &AppState, contact_id: &str, ch: &Channel, summary: &str) -> Result<()> {
    let (cid, chid, s) = (contact_id.to_string(), ch.id.clone(), summary.to_string());
    state
        .db
        .call(move |c| {
            c.execute("UPDATE msg_contacts SET status = 'open', snoozed_until = NULL, updated_at = ?2 WHERE id = ?1", params![cid, time::now()])?;
            store::log(c, Line { channel_id: Some(&chid), contact_id: Some(&cid), kind: "unhandled", status: "ok", summary: &s, ..Default::default() })?;
            Ok(())
        })
        .await?;
    state.bus.publish("inbox.conversation.changed", json!({ "id": contact_id }));
    Ok(())
}

async fn confirm(state: &AppState, contact_id: &str, text: String) {
    let msg = OutMessage { contact_id: contact_id.into(), content: Content::text(text), origin: Origin::System, human_agent: false, reply_to_comment: None, typing_seconds: None };
    if let Err(e) = sender::deliver(state, msg, None, true).await {
        tracing::warn!(error = %e.reason(), "could not send a confirmation");
    }
}

pub async fn opt_out(state: &AppState, contact_id: &str, who: &str, ch: &Channel) -> Result<()> {
    let (cid, chid, s) = (contact_id.to_string(), ch.id.clone(), format!("{who} asked us to stop. They will not get any more messages."));
    state
        .db
        .call(move |c| {
            c.execute("UPDATE msg_contacts SET opted_out_at = ?2, updated_at = ?2 WHERE id = ?1", params![cid, time::now()])?;
            store::log(c, Line { channel_id: Some(&chid), contact_id: Some(&cid), kind: "opt_out", status: "ok", summary: &s, ..Default::default() })?;
            Ok(())
        })
        .await?;
    if let Some(f) = state.services.flows() {
        let _ = f.stop_for(state, contact_id, "They asked us to stop messaging them.").await;
    }
    let campaign = Campaign::load(state).await?;
    let name = if campaign.name.trim().is_empty() { "us".to_string() } else { campaign.name.clone() };
    confirm(state, contact_id, format!("You will not get any more messages from {name}. Reply START if you change your mind.")).await;
    // The confirmation must be the last message: mark it opted out again in case a send raced in between.
    state.bus.publish("inbox.conversation.changed", json!({ "id": contact_id }));
    Ok(())
}

async fn opt_in(state: &AppState, contact_id: &str, who: &str, ch: &Channel) -> Result<()> {
    let (cid, chid, s) = (contact_id.to_string(), ch.id.clone(), format!("{who} opted back in to messages."));
    state
        .db
        .call(move |c| {
            c.execute("UPDATE msg_contacts SET opted_out_at = NULL, updated_at = ?2 WHERE id = ?1", params![cid, time::now()])?;
            store::log(c, Line { channel_id: Some(&chid), contact_id: Some(&cid), kind: "opt_in", status: "ok", summary: &s, ..Default::default() })?;
            Ok(())
        })
        .await?;
    confirm(state, contact_id, "Welcome back. You will get our messages again. Reply STOP at any time.".into()).await;
    state.bus.publish("inbox.conversation.changed", json!({ "id": contact_id }));
    Ok(())
}

async fn hand_to_team(state: &AppState, contact_id: &str, who: &str, ch: &Channel) -> Result<()> {
    let until = time::fmt(time::now_utc() + CDuration::days(7));
    let (cid, chid, s) = (contact_id.to_string(), ch.id.clone(), format!("{who} asked for a person. Automation is paused for them and the conversation is open for the team."));
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE msg_contacts SET automation_paused_until = ?2, status = 'open', updated_at = ?3 WHERE id = ?1",
                params![cid, until, time::now()],
            )?;
            store::log(c, Line { channel_id: Some(&chid), contact_id: Some(&cid), kind: "human", status: "ok", summary: &s, ..Default::default() })?;
            Ok(())
        })
        .await?;
    if let Some(f) = state.services.flows() {
        let _ = f.stop_for(state, contact_id, "They asked for a person.").await;
    }
    confirm(state, contact_id, "Thanks. Someone from the team will reply here soon.".into()).await;
    let mut n = notify::Notice::new(notify::To::Perm(hq_core::auth::Perm::ViewInbox), "inbox", &format!("{who} asked to talk to a person"));
    n.route = Some(format!("/inbox/{contact_id}"));
    n.tone = Some("peach".into());
    let _ = notify::send(state, n).await;
    state.bus.publish("inbox.conversation.changed", json!({ "id": contact_id }));
    Ok(())
}

/// A message the account sent from somewhere else (the Instagram app, Meta Business Suite). Our own sends come back as
/// echoes too: those are already stored under their message id and are skipped. A person typing elsewhere pauses
/// automation, like a reply from the inbox.
pub async fn record_echo(state: &AppState, ch: &Channel, to_external: &str, mid: &str, text: Option<String>, at: &str) -> Result<bool> {
    let pause: i64 = state.settings.get_or("messaging.pause_hours", sender::DEFAULT_PAUSE_HOURS).await?;
    let (ch, to, mid, at) = (ch.clone(), to_external.to_string(), mid.to_string(), at.to_string());
    let r = state
        .db
        .tx(move |tx| {
            let known: i64 = db::one(tx, "SELECT COUNT(*) FROM msg_messages WHERE channel_id = ?1 AND external_id = ?2", params![ch.id, mid])?;
            if known > 0 {
                return Ok(None);
            }
            let Some(contact) = contacts::by_external(tx, &ch.id, &to)? else { return Ok(None) };
            let id = ids::new_id("msg");
            let t = text.clone().unwrap_or_else(|| "Sent an attachment".into());
            tx.execute(
                "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, external_id, origin, status, at)
                 VALUES (?1, ?2, ?3, 'out', 'text', ?4, ?5, 'agent', 'sent', ?6)",
                params![id, contact.id, ch.id, t, mid, at],
            )?;
            let sent = time::parse(&at).unwrap_or_else(time::now_utc);
            let until = time::fmt(sent + CDuration::hours(pause.max(0)));
            tx.execute(
                "UPDATE msg_contacts SET
                   last_message_text = CASE WHEN last_message_at IS NULL OR ?2 >= last_message_at THEN ?3 ELSE last_message_text END,
                   last_message_dir = CASE WHEN last_message_at IS NULL OR ?2 >= last_message_at THEN 'out' ELSE last_message_dir END,
                   last_message_at = CASE WHEN last_message_at IS NULL OR ?2 >= last_message_at THEN ?2 ELSE last_message_at END,
                   last_outbound_at = CASE WHEN COALESCE(last_outbound_at, '') > ?2 THEN last_outbound_at ELSE ?2 END,
                   automation_paused_until = CASE WHEN ?4 > ?5 AND ?4 > COALESCE(automation_paused_until, '') THEN ?4 ELSE automation_paused_until END,
                   updated_at = ?5 WHERE id = ?1",
                params![contact.id, at, clip(&t, 200), until, time::now()],
            )?;
            let s = format!("Someone replied to {} from {} directly, so automation is paused for them.", contact.display_name(), ch.label());
            store::log(tx, Line { channel_id: Some(&ch.id), contact_id: Some(&contact.id), message_id: Some(&id), kind: "echo", status: "ok", summary: &s, ..Default::default() })?;
            Ok(Some((id, contact.id)))
        })
        .await?;
    if let Some((id, cid)) = r {
        state.bus.publish("inbox.message.new", json!({ "id": id, "contact_id": cid }));
        return Ok(true);
    }
    Ok(false)
}

/// Read receipts: by message id (Instagram) or by a time mark (Messenger's watermark, in milliseconds).
pub async fn mark_read(state: &AppState, ch: &Channel, from_external: &str, mid: Option<String>, watermark_ms: Option<i64>, status: &'static str) -> Result<usize> {
    let (chid, from) = (ch.id.clone(), from_external.to_string());
    let (n, cid) = state
        .db
        .call(move |c| {
            let Some(contact) = contacts::by_external(c, &chid, &from)? else { return Ok((0, None)) };
            let upto: Option<String> = match (mid, watermark_ms) {
                (Some(m), _) => c
                    .query_row("SELECT at FROM msg_messages WHERE channel_id = ?1 AND external_id = ?2", params![chid, m], |r| r.get(0))
                    .optional()?,
                (None, Some(w)) => chrono::DateTime::from_timestamp_millis(w).map(time::fmt),
                _ => None,
            };
            let Some(upto) = upto else { return Ok((0, None)) };
            let col = if status == "read" { "read_at" } else { "delivered_at" };
            let allowed = if status == "read" { "('sent','delivered')" } else { "('sent')" };
            let sql = format!(
                "UPDATE msg_messages SET status = ?3, {col} = ?4 WHERE contact_id = ?1 AND direction = 'out' AND status IN {allowed} AND at <= ?2"
            );
            let n = c.execute(&sql, params![contact.id, upto, status, time::now()])?;
            Ok((n, Some(contact.id)))
        })
        .await?;
    if n > 0 {
        if let Some(cid) = cid {
            state.bus.publish("inbox.conversation.changed", json!({ "id": cid }));
        }
    }
    Ok(n)
}

/// The person deleted a message they sent: its words are removed here too.
pub async fn mark_deleted(state: &AppState, ch: &Channel, mid: &str) -> Result<()> {
    let (chid, mid) = (ch.id.clone(), mid.to_string());
    let cid: Option<String> = state
        .db
        .call(move |c| {
            let cid: Option<String> = c
                .query_row("SELECT contact_id FROM msg_messages WHERE channel_id = ?1 AND external_id = ?2", params![chid, mid], |r| r.get(0))
                .optional()?;
            c.execute(
                "UPDATE msg_messages SET text = 'They deleted this message.', content_json = '{\"deleted\":true}', payload = NULL WHERE channel_id = ?1 AND external_id = ?2",
                params![chid, mid],
            )?;
            if let Some(id) = &cid {
                store::log(c, Line { channel_id: Some(&chid), contact_id: Some(id), kind: "deleted", status: "ok", summary: "They deleted a message, so its words were removed here too.", ..Default::default() })?;
            }
            Ok(cid)
        })
        .await?;
    if let Some(cid) = cid {
        state.bus.publish("inbox.conversation.changed", json!({ "id": cid }));
    }
    Ok(())
}

/// The `channels.profile` job: the person's name, username, picture and whether they follow us, once.
pub async fn profile_job(state: AppState, job: Job) -> Result<()> {
    let cid = job.payload["contact_id"].as_str().unwrap_or_default().to_string();
    let c2 = cid.clone();
    let found = state
        .db
        .call(move |c| {
            let Some(contact) = contacts::get(c, &c2)? else { return Ok(None) };
            let ch = store::channel(c, &contact.channel_id)?;
            Ok(ch.map(|ch| (contact, ch)))
        })
        .await?;
    let Some((contact, ch)) = found else { return Ok(()) };
    if ch.is_simulator() {
        return Ok(());
    }
    let Some(token) = state.secrets.get(&format!("channel.{}.token", ch.id)).await? else { return Ok(()) };
    let fields = if ch.kind == "instagram" {
        "name,username,profile_pic,follower_count,is_user_follow_business"
    } else {
        "first_name,last_name,profile_pic"
    };
    let url = format!("{}/{}?fields={fields}", graph::base_for(&ch), graph::enc(&contact.external_id));
    let v = match graph::get(&state.http, &url, &token).await {
        Ok(v) => v,
        Err(e) if e.is_rate_limit() || e.code == -1 => return Err(upstream(e.plain())),
        Err(e) => {
            let s = format!("Could not look up {}'s profile: {}", contact.display_name(), e.plain());
            let (chid, cid) = (ch.id.clone(), contact.id.clone());
            state.db.call(move |c| store::log(c, Line { channel_id: Some(&chid), contact_id: Some(&cid), kind: "profile", status: "failed", summary: &s, ..Default::default() }).map(|_| ())).await?;
            return Ok(());
        }
    };
    let name = v["name"].as_str().map(|s| s.to_string()).or_else(|| {
        let f = v["first_name"].as_str().unwrap_or("");
        let l = v["last_name"].as_str().unwrap_or("");
        let n = format!("{f} {l}").trim().to_string();
        if n.is_empty() { None } else { Some(n) }
    });
    let seed = ContactSeed {
        name,
        username: v["username"].as_str().map(|s| s.to_string()),
        avatar_url: v["profile_pic"].as_str().map(|s| s.to_string()),
        is_follower: v["is_user_follow_business"].as_bool(),
        follower_count: v["follower_count"].as_i64(),
        source: None,
    };
    let (chid, ext) = (ch.id.clone(), contact.external_id.clone());
    state.db.call(move |c| contacts::upsert_external(c, &chid, &ext, seed).map(|_| ())).await?;
    state.bus.publish("inbox.conversation.changed", json!({ "id": cid }));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_words_match_whole_messages() {
        let w = default_stop_words();
        assert!(word_match("STOP", &w));
        assert!(word_match("  stop! ", &w));
        assert!(!word_match("please don't stop", &w));
        assert!(word_match("Real person", &default_human_words()));
    }
}
