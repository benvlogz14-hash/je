//! The built-in phone simulator: a pretend Instagram account the team can comment on and message as made-up
//! supporters. Everything goes through the same path as a real account (`ingest::receive`, the inbound handlers,
//! the Sender and its rules); only the last step, talking to Meta, is skipped.

use hq_core::messaging::{Content, InboundKind, OutMessage, Origin, SendStatus};
use hq_core::prelude::*;

use crate::ingest::{self, CommentIn, Incoming};
use crate::store::{self, clip, Channel};

/// The made-up supporters you can be in the simulator. Never real people.
pub const SUPPORTERS: &[(&str, &str, &str)] = &[
    ("sim_u1", "Sam Rivera", "sam.rivera.sample"),
    ("sim_u2", "Priya Patel", "priya.p.sample"),
    ("sim_u3", "Marcus Lee", "marcus.lee.sample"),
    ("sim_u4", "Ava Thompson", "ava.t.sample"),
];

/// Sample posts on the simulator account, made once.
const POSTS: &[(&str, &str, &str)] = &[
    ("sim_post_townhall", "post", "Town hall this Thursday at 7pm at the Riverside library. Send us a message that says RSVP to save a seat."),
    ("sim_post_volunteer", "reel", "Saturday canvass kickoff! Comment VOLUNTEER to get a shift."),
    ("sim_post_schools", "post", "Our plan for smaller class sizes. Comment PLAN to get the one-page summary."),
];

/// Makes the simulator account and its sample posts when they are missing. Called from the start hook.
pub async fn ensure(state: &AppState) -> Result<String> {
    state
        .db
        .tx(|tx| {
            let id = match store::simulator(tx)? {
                Some(ch) => ch.id,
                None => {
                    let id = ids::new_id("chn");
                    let now = time::now();
                    tx.execute(
                        "INSERT INTO msg_channels (id, kind, name, external_id, username, status, config_json, connected_at, created_at)
                         VALUES (?1, 'simulator', 'Phone simulator', 'sim_account', 'janedoe.sample', 'connected', ?2, ?3, ?3)",
                        params![id, json!({ "sample": true }).to_string(), now],
                    )?;
                    id
                }
            };
            // The first version of this post asked for a TOWNHALL comment that no sample automation answers.
            tx.execute(
                "UPDATE msg_posts SET caption = ?2 WHERE channel_id = ?1 AND external_id = 'sim_post_townhall' AND caption LIKE '%Comment TOWNHALL%'",
                params![id, POSTS[0].2],
            )?;
            let have: i64 = db::one(tx, "SELECT COUNT(*) FROM msg_posts WHERE channel_id = ?1", [id.as_str()])?;
            if have == 0 {
                let now = time::now_utc();
                for (i, (ext, kind, caption)) in POSTS.iter().enumerate() {
                    let at = time::fmt(now - chrono::Duration::hours(3 + 20 * i as i64));
                    tx.execute(
                        "INSERT OR IGNORE INTO msg_posts (id, channel_id, external_id, kind, caption, permalink, thumb_url, posted_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, NULL, NULL, ?6)",
                        params![ids::new_id("pst"), id, ext, kind, caption, at],
                    )?;
                }
            }
            Ok(id)
        })
        .await
}

async fn sim(state: &AppState) -> Result<Channel> {
    ensure(state).await?;
    state.db.call(|c| store::simulator(c)?.ok_or_else(|| not_found("simulator"))).await
}

fn supporter(id: &str) -> Result<(&'static str, &'static str, &'static str)> {
    SUPPORTERS
        .iter()
        .find(|(s, _, _)| *s == id)
        .copied()
        .ok_or_else(|| invalid("Pick one of the sample supporters."))
}

/// `GET /api/channels/simulator`: the account, its posts and the sample supporters with where each one stands.
pub async fn overview(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let ch = sim(&state).await?;
    let chid = ch.id.clone();
    let (posts, people, handled_before) = state
        .db
        .call(move |c| {
            let posts = db::rows(
                c,
                "SELECT p.external_id, p.kind, p.caption, p.posted_at,
                   (SELECT COUNT(*) FROM msg_comments m WHERE m.channel_id = p.channel_id AND m.post_external_id = p.external_id) AS comments
                 FROM msg_posts p WHERE p.channel_id = ?1 AND COALESCE(p.kind, 'post') != 'story' ORDER BY p.posted_at DESC",
                [chid.as_str()],
            )?;
            let mut people = Vec::new();
            for (ext, name, username) in SUPPORTERS {
                let row = db::row(
                    c,
                    "SELECT id, is_follower, opted_out_at, automation_paused_until, last_inbound_at, last_message_text, last_message_at, disclosed_at
                     FROM msg_contacts WHERE channel_id = ?1 AND external_id = ?2",
                    params![chid, ext],
                )?;
                let r = row.unwrap_or(Value::Null);
                people.push(json!({
                    "id": ext, "name": name, "username": username,
                    "contact_id": r["id"], "is_follower": r["is_follower"].as_i64().map(|f| f == 1).unwrap_or(true),
                    "opted_out": !r["opted_out_at"].is_null(),
                    "paused_until": r["automation_paused_until"], "last_inbound_at": r["last_inbound_at"],
                    "last_message_text": r["last_message_text"], "last_message_at": r["last_message_at"],
                    "told_automated": !r["disclosed_at"].is_null(),
                }));
            }
            let handled: i64 = db::one(c, "SELECT COUNT(*) FROM channels_log WHERE channel_id = ?1 AND kind = 'handled'", [chid.as_str()])?;
            Ok((posts, people, handled > 0 || !try_words(c, &chid)?.is_empty()))
        })
        .await?;
    let has_handlers = handled_before || state.services.flows().is_some();
    let chid = ch.id.clone();
    let words = state.db.call(move |c| try_words(c, &chid)).await?;
    Ok(Json(json!({
        "channel": ch.public(),
        "posts": posts,
        "supporters": people,
        "automations_ready": has_handlers,
        "try": words,
    })))
}

/// The words that start a live automation on this account right now (keyword and comment triggers of live flows),
/// so the simulator can suggest things to try. Reads the Flows tables only when they exist.
fn try_words(c: &rusqlite::Connection, chid: &str) -> Result<Vec<Value>> {
    let have: i64 = db::one(c, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('flow_triggers', 'flow_flows')", [])?;
    if have < 2 {
        return Ok(Vec::new());
    }
    let posts: Vec<String> = {
        let mut st = c.prepare("SELECT external_id FROM msg_posts WHERE channel_id = ?1 AND COALESCE(kind, 'post') != 'story' ORDER BY posted_at DESC")?;
        let v = st.query_map([chid], |r| r.get::<_, String>(0))?.collect::<std::result::Result<Vec<_>, _>>()?;
        v
    };
    let mut st = c.prepare(
        "SELECT t.kind, t.config_json, f.name FROM flow_triggers t JOIN flow_flows f ON f.id = t.flow_id
         WHERE f.status = 'live' AND t.enabled = 1 AND t.kind IN ('keyword', 'comment')
           AND (t.channel_id IS NULL OR t.channel_id = ?1)
         ORDER BY f.name, t.created_at",
    )?;
    let rows = st
        .query_map([chid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut out = Vec::new();
    for (kind, cfg, flow) in rows {
        let cfg: Value = serde_json::from_str(&cfg).unwrap_or(Value::Null);
        let Some(word) = cfg["keywords"].as_array().and_then(|k| k.iter().find_map(|w| w.as_str())).map(|w| clip(w, 40)) else {
            continue;
        };
        let post = if kind == "comment" {
            // A comment word is only worth suggesting on a post of this account that it listens to.
            match &cfg["posts"] {
                Value::Array(list) => posts.iter().find(|p| list.iter().any(|x| x.as_str() == Some(p.as_str()))).cloned(),
                _ => posts.first().cloned(),
            }
        } else {
            None
        };
        if kind == "comment" && post.is_none() {
            continue;
        }
        out.push(json!({ "kind": if kind == "comment" { "comment" } else { "message" }, "word": word, "flow": flow, "post": post }));
        if out.len() >= 8 {
            break;
        }
    }
    Ok(out)
}

#[derive(Deserialize)]
pub struct ThreadQ {
    supporter: String,
}

/// `GET /api/channels/simulator/thread?supporter=sim_u1`: the conversation as the supporter sees it, the comments
/// they left with the public replies, and the step-by-step log of what the automation did.
pub async fn thread(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ThreadQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let (ext, _, _) = supporter(&q.supporter)?;
    let ch = sim(&state).await?;
    let chid = ch.id.clone();
    let out = state
        .db
        .call(move |c| {
            let cid: Option<String> = c
                .query_row("SELECT id FROM msg_contacts WHERE channel_id = ?1 AND external_id = ?2", params![chid, ext], |r| r.get(0))
                .optional()?;
            let Some(cid) = cid else {
                return Ok(json!({ "contact_id": null, "messages": [], "comments": [], "log": [] }));
            };
            let messages = db::rows(
                c,
                "SELECT id, direction, kind, text, content_json, payload, origin, status, error, comment_id, at
                 FROM msg_messages WHERE contact_id = ?1 AND direction IN ('in','out') ORDER BY at, rowid",
                [cid.as_str()],
            )?;
            let comments = db::rows(
                c,
                "SELECT external_id AS comment_id, post_external_id, text, at, private_reply_at, public_reply
                 FROM msg_comments WHERE contact_id = ?1 ORDER BY at",
                [cid.as_str()],
            )?;
            let log = db::rows(
                c,
                "SELECT id, kind, status, summary, comment_id, message_id, at FROM channels_log WHERE contact_id = ?1 ORDER BY at DESC, id DESC LIMIT 80",
                [cid.as_str()],
            )?;
            Ok(json!({ "contact_id": cid, "messages": messages, "comments": comments, "log": log }))
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct ActIn {
    supporter: String,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    post: Option<String>,
    #[serde(default)]
    payload: Option<String>,
    #[serde(default)]
    title: Option<String>,
    /// message | quick_reply | postback
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    live: bool,
}

fn base(ch: &Channel, ext: &str, name: &str, username: &str, kind: InboundKind) -> Incoming {
    Incoming {
        channel: ch.clone(),
        from_external: ext.to_string(),
        from_name: Some(name.to_string()),
        from_username: Some(username.to_string()),
        kind,
        text: None,
        payload: None,
        external_mid: None,
        comment: None,
        referral: None,
        attachments: Value::Null,
        at: time::now(),
    }
}

fn need_text(t: &Option<String>, what: &str) -> Result<String> {
    let t = t.as_deref().map(str::trim).unwrap_or_default();
    if t.is_empty() {
        return Err(invalid(format!("Type a {what} first.")));
    }
    Ok(clip(t, 1000))
}

async fn run(state: &AppState, user: &User, inc: Incoming) -> Result<Json<Value>> {
    let r = ingest::receive(state, inc).await?;
    let _ = user;
    Ok(Json(json!({
        "contact_id": r.contact_id, "message_id": r.message_id, "duplicate": r.duplicate, "handled": r.handled, "note": r.note,
    })))
}

/// `POST /api/channels/simulator/comment { supporter, post, text, live? }`: leave a comment on a sample post.
pub async fn comment(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ActIn>) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let (ext, name, username) = supporter(&b.supporter)?;
    let text = need_text(&b.text, "comment")?;
    let ch = sim(&state).await?;
    let post = b.post.clone().filter(|p| !p.is_empty()).ok_or_else(|| invalid("Pick a post to comment on."))?;
    let (chid, p2) = (ch.id.clone(), post.clone());
    let known: i64 = state
        .db
        .call(move |c| db::one(c, "SELECT COUNT(*) FROM msg_posts WHERE channel_id = ?1 AND external_id = ?2", params![chid, p2]))
        .await?;
    if known == 0 {
        return Err(invalid("That post is not on the simulator account."));
    }
    let mut inc = base(&ch, ext, name, username, if b.live { InboundKind::LiveComment } else { InboundKind::Comment });
    inc.text = Some(text);
    inc.comment = Some(CommentIn { id: format!("sim_c_{}", ids::short_code(12)), post: Some(post), live: b.live });
    run(&state, &user, inc).await
}

/// `POST /api/channels/simulator/message { supporter, text }` or `{ supporter, kind: "quick_reply" | "postback",
/// payload, title }`: write in the conversation or tap a quick reply or button.
pub async fn message(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ActIn>) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let (ext, name, username) = supporter(&b.supporter)?;
    let ch = sim(&state).await?;
    let kind = match b.kind.as_deref().unwrap_or("message") {
        "quick_reply" => InboundKind::QuickReply,
        "postback" => InboundKind::Postback,
        "message" => InboundKind::Message,
        _ => return Err(invalid("Unknown kind of message.")),
    };
    let mut inc = base(&ch, ext, name, username, kind);
    inc.external_mid = Some(format!("sim_in_{}", ids::short_code(14)));
    match kind {
        InboundKind::Message => inc.text = Some(need_text(&b.text, "message")?),
        _ => {
            let payload = b.payload.as_deref().map(str::trim).filter(|p| !p.is_empty()).ok_or_else(|| invalid("That button has nothing to send."))?;
            inc.payload = Some(clip(payload, 1000));
            inc.text = Some(clip(b.title.as_deref().unwrap_or(payload), 200));
        }
    }
    run(&state, &user, inc).await
}

/// `POST /api/channels/simulator/story-reply { supporter, text }`: reply to the account's story.
pub async fn story_reply(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ActIn>) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let (ext, name, username) = supporter(&b.supporter)?;
    let ch = sim(&state).await?;
    let mut inc = base(&ch, ext, name, username, InboundKind::StoryReply);
    inc.external_mid = Some(format!("sim_in_{}", ids::short_code(14)));
    inc.text = Some(need_text(&b.text, "reply")?);
    inc.attachments = json!([{ "type": "story", "story_id": "sim_story_1" }]);
    run(&state, &user, inc).await
}

/// `POST /api/channels/simulator/story-mention { supporter }`: mention the account in the supporter's own story.
pub async fn story_mention(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ActIn>) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let (ext, name, username) = supporter(&b.supporter)?;
    let ch = sim(&state).await?;
    let mut inc = base(&ch, ext, name, username, InboundKind::StoryMention);
    inc.external_mid = Some(format!("sim_in_{}", ids::short_code(14)));
    inc.attachments = json!([{ "type": "story_mention" }]);
    run(&state, &user, inc).await
}

#[derive(Deserialize)]
pub struct FollowIn {
    supporter: String,
    following: bool,
}

/// `POST /api/channels/simulator/follow { supporter, following }`: whether the supporter follows the account
/// (automations can check it before sending a link).
pub async fn follow(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<FollowIn>) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let (ext, name, username) = supporter(&b.supporter)?;
    let ch = sim(&state).await?;
    let (chid, f) = (ch.id.clone(), b.following);
    state
        .db
        .tx(move |tx| {
            let seed = contacts::ContactSeed {
                name: Some(name.to_string()),
                username: Some(username.to_string()),
                source: Some("simulator".into()),
                ..Default::default()
            };
            let (contact, _) = contacts::upsert_external(tx, &chid, ext, seed)?;
            tx.execute("UPDATE msg_contacts SET is_follower = ?2, updated_at = ?3 WHERE id = ?1", params![contact.id, f as i64, time::now()])?;
            Ok(())
        })
        .await?;
    Ok(Json(json!({ "supporter": ext, "following": f })))
}

/// `POST /api/channels/simulator/team-reply { supporter, text }`: answer as the campaign, through the Sender, so the
/// window and opt-out rules can be tried out.
pub async fn team_reply(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ActIn>) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let (ext, _, _) = supporter(&b.supporter)?;
    let text = need_text(&b.text, "reply")?;
    let ch = sim(&state).await?;
    let chid = ch.id.clone();
    let cid: Option<String> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT id FROM msg_contacts WHERE channel_id = ?1 AND external_id = ?2", params![chid, ext], |r| r.get(0)).optional()?))
        .await?;
    let cid = cid.ok_or_else(|| invalid("This supporter has not written yet, so there is nobody to reply to."))?;
    let out = crate::sender::deliver(
        &state,
        OutMessage {
            contact_id: cid,
            content: Content::Text { text, quick_replies: vec![], buttons: vec![] },
            origin: Origin::Agent { user_id: user.id.clone() },
            human_agent: false,
            reply_to_comment: None,
            typing_seconds: None,
        },
        None,
        false,
    )
    .await?;
    let (status, reason) = match &out.status {
        SendStatus::Sent => ("sent", None),
        SendStatus::Blocked { reason } => ("blocked", Some(reason.clone())),
        SendStatus::Failed { reason } => ("failed", Some(reason.clone())),
    };
    Ok(Json(json!({ "message_id": out.message_id, "status": status, "reason": reason })))
}

/// `POST /api/channels/simulator/reset`: forgets every simulated supporter, message and comment (only the simulator's).
pub async fn reset(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let ch = sim(&state).await?;
    let chid = ch.id.clone();
    let n = state
        .db
        .tx(move |tx| {
            tx.execute("DELETE FROM channels_log WHERE channel_id = ?1", [chid.as_str()])?;
            tx.execute("DELETE FROM channels_public_replies WHERE channel_id = ?1", [chid.as_str()])?;
            tx.execute("DELETE FROM msg_comments WHERE channel_id = ?1", [chid.as_str()])?;
            tx.execute("DELETE FROM msg_messages WHERE channel_id = ?1", [chid.as_str()])?;
            Ok(tx.execute("DELETE FROM msg_contacts WHERE channel_id = ?1", [chid.as_str()])?)
        })
        .await?;
    audit::log(&state, Some(&user), "channels.simulator.reset", &format!("{} cleared the phone simulator", user.first_name()), Some(("channel", &ch.id)), json!({})).await?;
    state.bus.publish("inbox.message.new", json!({ "channel_id": ch.id }));
    Ok(Json(json!({ "cleared": n })))
}
