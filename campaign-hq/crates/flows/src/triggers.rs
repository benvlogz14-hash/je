//! Triggers: what starts a flow, and the order an inbound message or comment is handled in
//! (ARCHITECTURE.md: waiting runs, taps, triggers, the default reply, then the AI and the team).

use std::sync::Arc;

use async_trait::async_trait;
use hq_core::messaging::{InboundEvent, InboundKind};
use hq_core::prelude::*;
use hq_core::services::{FlowStarter, InboundHandler};

use crate::engine::{self, Input, StartOpts};
use crate::graph::{parse_payload, TRIGGER_KINDS};

/// The priority the flows handler is registered at.
pub const PRIORITY: i32 = 10;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct TriggerConfig {
    #[serde(default, rename = "match", skip_serializing_if = "Option::is_none")]
    pub match_: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keywords: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub exclude: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub posts: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub once_per_person: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub public_replies: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cooldown_hours: Option<f64>,
    #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")]
    pub ref_: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

fn clean_list(v: &[String], max: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for s in v {
        let t: String = s.trim().chars().take(max).collect();
        if !t.is_empty() && !out.iter().any(|o| o.eq_ignore_ascii_case(&t)) {
            out.push(t);
        }
    }
    out
}

/// Checks and tidies a trigger's settings for its kind. Errors are written for the person.
pub fn clean_config(kind: &str, raw: &Value) -> Result<Value> {
    if !TRIGGER_KINDS.contains(&kind) {
        return Err(invalid("Pick what starts this flow."));
    }
    let mut c: TriggerConfig = if raw.is_null() {
        TriggerConfig::default()
    } else {
        serde_json::from_value(raw.clone()).map_err(|_| invalid("The trigger settings could not be read. Please check them and try again."))?
    };
    c.keywords = clean_list(&c.keywords, 60);
    c.exclude = clean_list(&c.exclude, 60);
    c.public_replies = clean_list(&c.public_replies, 1000);
    if c.keywords.len() > 30 || c.exclude.len() > 30 {
        return Err(invalid("A trigger can have at most 30 keywords."));
    }
    if c.public_replies.len() > 10 {
        return Err(invalid("A comment trigger can have at most 10 public replies."));
    }
    let mode = c.match_.clone().unwrap_or_else(|| "contains".into());
    let keep_match = matches!(kind, "keyword" | "comment");
    if keep_match && !matches!(mode.as_str(), "is" | "contains" | "starts_with") {
        return Err(invalid("Pick how the keyword is matched: is, contains or starts with."));
    }
    let mut out = TriggerConfig::default();
    match kind {
        "keyword" => {
            if c.keywords.is_empty() {
                return Err(invalid("Add at least one keyword."));
            }
            out.match_ = Some(mode);
            out.keywords = c.keywords;
            out.exclude = c.exclude;
        }
        "comment" => {
            let posts = match &c.posts {
                None | Some(Value::Null) => json!("any"),
                Some(Value::String(s)) if s == "any" => json!("any"),
                Some(Value::Array(a)) => {
                    let list: Vec<String> = a.iter().filter_map(|x| x.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
                    if list.is_empty() {
                        return Err(invalid("Pick at least one post, or choose any post."));
                    }
                    if list.len() > 50 {
                        return Err(invalid("Pick at most 50 posts."));
                    }
                    json!(list)
                }
                _ => return Err(invalid("Pick the posts this works on, or choose any post.")),
            };
            out.posts = Some(posts);
            out.match_ = Some(mode);
            out.keywords = c.keywords;
            out.exclude = c.exclude;
            out.once_per_person = Some(c.once_per_person.unwrap_or(true));
            out.public_replies = c.public_replies;
        }
        "story_reply" | "live_comment" => out.keywords = c.keywords,
        "default_reply" => {
            let h = c.cooldown_hours.unwrap_or(12.0);
            if !(0.0..=24.0 * 30.0).contains(&h) {
                return Err(invalid("The quiet time between default replies is 0 to 720 hours."));
            }
            out.cooldown_hours = Some(h);
        }
        "ref_link" => {
            let r = c.ref_.unwrap_or_default().trim().to_string();
            if r.is_empty() || r.len() > 60 || !r.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_') {
                return Err(invalid("The link word may use letters, numbers, dashes and underscores (up to 60)."));
            }
            out.ref_ = Some(r);
        }
        "ice_breaker" => {
            let q = c.question.unwrap_or_default().trim().to_string();
            if q.is_empty() || q.chars().count() > 80 {
                return Err(invalid("Write the starter question (up to 80 characters)."));
            }
            out.question = Some(q);
        }
        "menu" => {
            let t = c.title.unwrap_or_default().trim().to_string();
            if t.is_empty() || t.chars().count() > 30 {
                return Err(invalid("Write the menu item's title (up to 30 characters)."));
            }
            out.title = Some(t);
        }
        _ => {}
    }
    Ok(serde_json::to_value(out)?)
}

/// One line about a trigger for the flow list.
pub fn summary(kind: &str, config: &Value) -> String {
    let c: TriggerConfig = serde_json::from_value(config.clone()).unwrap_or_default();
    let words = |v: &[String]| v.iter().map(|k| k.to_uppercase()).collect::<Vec<_>>().join(", ");
    let how = |m: &Option<String>| match m.as_deref() {
        Some("is") => "is exactly",
        Some("starts_with") => "starts with",
        _ => "contains",
    };
    match kind {
        "keyword" => format!("A message that {} {}", how(&c.match_), words(&c.keywords)),
        "comment" => {
            let posts = match &c.posts {
                Some(Value::Array(a)) if a.len() == 1 => "one post".to_string(),
                Some(Value::Array(a)) => format!("{} posts", a.len()),
                _ => "any post".to_string(),
            };
            if c.keywords.is_empty() {
                format!("Any comment on {posts}")
            } else {
                format!("A comment that {} {} on {posts}", how(&c.match_), words(&c.keywords))
            }
        }
        "story_reply" if c.keywords.is_empty() => "Any reply to a story".into(),
        "story_reply" => format!("A story reply with {}", words(&c.keywords)),
        "story_mention" => "Someone mentions us in their story".into(),
        "welcome" => "Someone messages us for the first time".into(),
        "default_reply" => format!("Any message nothing else answered (at most every {} hours)", c.cooldown_hours.unwrap_or(12.0)),
        "ref_link" => format!("Someone opens the link or QR code \"{}\"", c.ref_.unwrap_or_default()),
        "ice_breaker" => format!("Starter question: {}", c.question.unwrap_or_default()),
        "menu" => format!("Menu item: {}", c.title.unwrap_or_default()),
        "live_comment" if c.keywords.is_empty() => "Any comment on a live video".into(),
        "live_comment" => format!("A live comment with {}", words(&c.keywords)),
        _ => kind.replace('_', " "),
    }
}

/// Lower-case words separated by single spaces (letters and numbers only), so "Volunteer!" matches "volunteer".
pub fn norm(s: &str) -> String {
    let mapped: String = s.chars().map(|c| if c.is_alphanumeric() { c.to_lowercase().next().unwrap_or(c) } else { ' ' }).collect();
    mapped.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn contains_words(text: &str, kw: &str) -> bool {
    format!(" {text} ").contains(&format!(" {kw} "))
}

/// Does `text` match? Returns a score (3 exact, 2 starts with, 1 contains) or None. Keywords made only of emoji or
/// punctuation are matched as written.
pub fn keyword_hit(mode: &str, keywords: &[String], exclude: &[String], text: &str) -> Option<u8> {
    let t = norm(text);
    let raw = text.to_lowercase();
    for x in exclude {
        let nx = norm(x);
        let hit = if nx.is_empty() { raw.contains(&x.to_lowercase()) } else { contains_words(&t, &nx) };
        if hit {
            return None;
        }
    }
    let mut best = None;
    for k in keywords {
        let nk = norm(k);
        if nk.is_empty() {
            if raw.contains(&k.to_lowercase()) && !k.trim().is_empty() {
                best = best.max(Some(1));
            }
            continue;
        }
        let score = match mode {
            "is" => (t == nk).then_some(3),
            "starts_with" => (t == nk || t.starts_with(&format!("{nk} "))).then_some(2),
            _ => {
                if t == nk {
                    Some(3)
                } else {
                    contains_words(&t, &nk).then_some(1)
                }
            }
        };
        best = best.max(score);
    }
    best
}

#[derive(Clone, Debug)]
struct Trig {
    id: String,
    flow_id: String,
    kind: String,
    cfg: TriggerConfig,
    created_at: String,
}

async fn live_triggers(state: &AppState, channel_id: &str) -> Result<Vec<Trig>> {
    let ch = channel_id.to_string();
    state
        .db
        .call(move |c| {
            let mut st = c.prepare(
                "SELECT t.id, t.flow_id, t.kind, t.config_json, t.created_at FROM flow_triggers t JOIN flow_flows f ON f.id = t.flow_id
                 WHERE t.enabled = 1 AND f.status = 'live' AND f.published_json IS NOT NULL AND (t.channel_id IS NULL OR t.channel_id = ?1)
                 ORDER BY t.created_at",
            )?;
            let rows = st
                .query_map([&ch], |r| {
                    let cfg: String = r.get(3)?;
                    Ok(Trig {
                        id: r.get(0)?,
                        flow_id: r.get(1)?,
                        kind: r.get(2)?,
                        cfg: serde_json::from_str(&cfg).unwrap_or_default(),
                        created_at: r.get(4)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await
}

fn eq_ci(a: &str, b: &str) -> bool {
    norm(a) == norm(b) && !norm(a).is_empty() || a.trim().eq_ignore_ascii_case(b.trim())
}

/// The best trigger for this event, with how sure we are. Comment triggers are checked separately.
fn pick(trigs: &[Trig], ev: &InboundEvent) -> Option<Trig> {
    let text = ev.text.clone().unwrap_or_default();
    let payload = ev.payload.clone().unwrap_or_default();
    let mut best: Option<(u8, usize)> = None;
    let mut consider = |score: u8, i: usize| {
        if best.map(|(s, b)| score > s || (score == s && trigs[i].created_at < trigs[b].created_at)).unwrap_or(true) {
            best = Some((score, i));
        }
    };
    for (i, t) in trigs.iter().enumerate() {
        match (t.kind.as_str(), ev.kind) {
            ("ref_link", _) => {
                if let (Some(r), Some(want)) = (ev.referral.as_deref(), t.cfg.ref_.as_deref()) {
                    if r.trim().eq_ignore_ascii_case(want.trim()) {
                        consider(20, i);
                    }
                }
            }
            ("ice_breaker", InboundKind::Message | InboundKind::Postback | InboundKind::QuickReply) => {
                let q = t.cfg.question.clone().unwrap_or_default();
                if payload == format!("ice:{}", t.id) || (!q.is_empty() && (eq_ci(&payload, &q) || eq_ci(&text, &q))) {
                    consider(15, i);
                }
            }
            ("menu", InboundKind::Message | InboundKind::Postback | InboundKind::QuickReply) => {
                let title = t.cfg.title.clone().unwrap_or_default();
                if payload == format!("menu:{}", t.id) || (!title.is_empty() && (eq_ci(&payload, &title) || (ev.kind != InboundKind::Message && eq_ci(&text, &title)))) {
                    consider(15, i);
                }
            }
            ("keyword", InboundKind::Message | InboundKind::QuickReply | InboundKind::Postback | InboundKind::StoryReply) => {
                if let Some(s) = keyword_hit(t.cfg.match_.as_deref().unwrap_or("contains"), &t.cfg.keywords, &t.cfg.exclude, &text) {
                    consider(10 + s, i);
                }
            }
            ("story_reply", InboundKind::StoryReply) => {
                if t.cfg.keywords.is_empty() {
                    consider(5, i);
                } else if let Some(s) = keyword_hit("contains", &t.cfg.keywords, &[], &text) {
                    consider(6 + s, i);
                }
            }
            ("story_mention", InboundKind::StoryMention) => consider(5, i),
            ("live_comment", InboundKind::LiveComment) => {
                if t.cfg.keywords.is_empty() {
                    consider(5, i);
                } else if let Some(s) = keyword_hit("contains", &t.cfg.keywords, &[], &text) {
                    consider(6 + s, i);
                }
            }
            ("welcome", InboundKind::Message) if ev.is_new_contact => consider(2, i),
            _ => {}
        }
    }
    best.map(|(_, i)| trigs[i].clone())
}

async fn hit(state: &AppState, trigger_id: &str) -> Result<()> {
    let id = trigger_id.to_string();
    state
        .db
        .call(move |c| {
            c.execute("UPDATE flow_triggers SET hits = hits + 1, last_hit_at = ?2 WHERE id = ?1", params![id, time::now()])?;
            Ok(())
        })
        .await
}

async fn start_from_trigger(state: &AppState, t: &Trig, ev: &InboundEvent, comment_id: Option<String>) -> Result<Option<String>> {
    let o = StartOpts {
        trigger_id: Some(t.id.clone()),
        trigger_kind: Some(t.kind.clone()),
        comment_id,
        text: ev.text.clone(),
        why: crate::triggers::summary(&t.kind, &serde_json::to_value(&t.cfg)?),
        ..Default::default()
    };
    match engine::start_locked(state, &t.flow_id, &ev.contact_id, o).await {
        Ok(id) => {
            hit(state, &t.id).await?;
            Ok(Some(id))
        }
        Err(e) => {
            tracing::warn!(trigger = %t.id, error = %e.reason(), "a trigger matched but its flow could not start");
            Ok(None)
        }
    }
}

/// A comment (or live comment) on a post: the comment triggers, once per person, with a public reply.
async fn on_comment(state: &AppState, ev: &InboundEvent, trigs: &[Trig]) -> Result<bool> {
    let Some(cm) = ev.comment.clone() else { return Ok(false) };
    let text = cm.text.clone().or_else(|| ev.text.clone()).unwrap_or_default();
    let post = cm.post_external_id.clone().unwrap_or_default();
    let mut candidates: Vec<(u8, Trig)> = Vec::new();
    for t in trigs.iter().filter(|t| t.kind == "comment") {
        let score_post = match &t.cfg.posts {
            Some(Value::Array(list)) => {
                let ids: Vec<String> = list.iter().filter_map(|x| x.as_str().map(String::from)).collect();
                let (ids2, ch) = (ids.clone(), ev.channel_id.clone());
                let externals: Vec<String> = state
                    .db
                    .call(move |c| {
                        let mut out = Vec::new();
                        for i in &ids2 {
                            let e: Option<String> = c
                                .query_row("SELECT external_id FROM msg_posts WHERE id = ?1 AND channel_id = ?2", params![i, ch], |r| r.get(0))
                                .optional()?;
                            out.push(e.unwrap_or_else(|| i.clone()));
                        }
                        Ok(out)
                    })
                    .await?;
                if !externals.iter().any(|e| *e == post) {
                    continue;
                }
                2
            }
            _ => 0,
        };
        let kw = if t.cfg.keywords.is_empty() {
            if !t.cfg.exclude.iter().any(|x| keyword_hit("contains", &[x.clone()], &[], &text).is_some()) {
                Some(0)
            } else {
                None
            }
        } else {
            keyword_hit(t.cfg.match_.as_deref().unwrap_or("contains"), &t.cfg.keywords, &t.cfg.exclude, &text)
        };
        let Some(kw) = kw else { continue };
        candidates.push((score_post * 10 + kw, t.clone()));
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.created_at.cmp(&b.1.created_at)));
    for (_, t) in candidates {
        if t.cfg.once_per_person.unwrap_or(true) {
            let (tid, cid) = (t.id.clone(), ev.contact_id.clone());
            let before: i64 = state
                .db
                .call(move |c| db::one(c, "SELECT COUNT(*) FROM flow_runs WHERE trigger_id = ?1 AND contact_id = ?2 AND flow_version > 0", params![tid, cid]))
                .await?;
            if before > 0 {
                continue;
            }
        }
        let Some(run_id) = start_from_trigger(state, &t, ev, Some(cm.comment_id.clone())).await? else { continue };
        // The public reply under the comment, rotated so the same words never appear twice in a row.
        let mut public = None;
        // A flow that has its own "reply under the comment" step already answered in public; a second public reply
        // under the same comment looks like spam, so the trigger's wording is only used when the flow did not reply.
        let rid = run_id.clone();
        let flow_replied: i64 = state
            .db
            .call(move |c| {
                db::one(
                    c,
                    "SELECT COUNT(*) FROM flow_events WHERE run_id = ?1 AND kind = 'sent' AND json_extract(detail_json, '$.public_reply') = 1",
                    [rid.as_str()],
                )
            })
            .await?;
        if !t.cfg.public_replies.is_empty() && flow_replied == 0 {
            let (key, n) = (t.id.clone(), t.cfg.public_replies.len());
            let i = state.db.call(move |c| engine::pick_variant(c, &key, n)).await?;
            let reply = t.cfg.public_replies[i].clone();
            if let Ok(sender) = state.services.sender() {
                match sender.reply_publicly(state, &cm.comment_id, &reply).await {
                    Ok(()) => public = Some(reply),
                    Err(e) => tracing::warn!(error = %e.reason(), "the public reply did not go out"),
                }
            }
        }
        let (tid, ch, cmid, rid) = (t.id.clone(), ev.channel_id.clone(), cm.comment_id.clone(), run_id);
        state
            .db
            .call(move |c| {
                c.execute(
                    "UPDATE msg_comments SET trigger_id = ?3, public_reply = COALESCE(?4, public_reply) WHERE channel_id = ?1 AND external_id = ?2",
                    params![ch, cmid, tid, public],
                )?;
                if let Some(r) = engine::load_run(c, &rid)? {
                    engine::event(c, &r, None, "branch", json!({ "public_reply": public.is_some() }))?;
                }
                Ok(())
            })
            .await?;
        return Ok(true);
    }
    Ok(false)
}

/// The newest run waiting on this person for something they can type.
async fn waiting_run(state: &AppState, contact_id: &str) -> Result<Option<String>> {
    let cid = contact_id.to_string();
    state
        .db
        .call(move |c| {
            Ok(c.query_row(
                "SELECT id FROM flow_runs WHERE contact_id = ?1 AND status = 'waiting' AND waiting_for IN ('reply','ai','window','choice')
                 ORDER BY updated_at DESC LIMIT 1",
                [&cid],
                |r| r.get::<_, String>(0),
            )
            .optional()?)
        })
        .await
}

/// Handles an inbound event for the flows, in the order ARCHITECTURE.md gives. Returns whether a flow took it.
pub async fn handle(state: &AppState, ev: &InboundEvent) -> Result<bool> {
    let cid = ev.contact_id.clone();
    let Some(contact) = state.db.call(move |c| hq_core::contacts::get(c, &cid)).await? else { return Ok(false) };
    // Opted out, blocked or being handled by a person: no automation.
    if contact.opted_out_at.is_some() || contact.blocked_at.is_some() || contact.automation_paused(time::now_utc()) {
        return Ok(false);
    }
    let _guard = engine::lock_contact(&ev.contact_id).await;
    let is_comment = matches!(ev.kind, InboundKind::Comment | InboundKind::LiveComment);

    // A tap on a button or quick reply.
    if let Some(p) = ev.payload.as_deref() {
        if let Some(tap) = parse_payload(p) {
            let (rid, pl, cid) = (tap.run_id.clone(), p.to_string(), ev.contact_id.clone());
            let (owner, seen) = state
                .db
                .call(move |c| {
                    let owner: Option<String> = c.query_row("SELECT contact_id FROM flow_runs WHERE id = ?1", [&rid], |r| r.get(0)).optional()?;
                    let seen: i64 = db::one(
                        c,
                        "SELECT COUNT(*) FROM flow_events WHERE run_id = ?1 AND kind = 'click' AND json_extract(detail_json, '$.payload') = ?2",
                        params![rid, pl],
                    )?;
                    Ok((owner, seen))
                })
                .await?;
            if owner.as_deref() != Some(cid.as_str()) {
                return Ok(false);
            }
            if seen > 0 {
                // The same tap twice (a double tap, or Meta delivering it again) is handled once.
                return Ok(true);
            }
            let used = engine::step(state, &tap.run_id, Input::Tap { node_id: tap.node_id, outlet: tap.outlet, payload: p.to_string() }).await?;
            if used {
                return Ok(true);
            }
        }
    }

    // A run waiting for this person's answer.
    if !is_comment && matches!(ev.kind, InboundKind::Message | InboundKind::QuickReply | InboundKind::StoryReply) {
        if let Some(text) = ev.text.as_deref().filter(|t| !t.trim().is_empty()) {
            if let Some(rid) = waiting_run(state, &ev.contact_id).await? {
                if engine::step(state, &rid, Input::Text(text.to_string())).await? {
                    return Ok(true);
                }
            }
        }
    }

    let trigs = live_triggers(state, &ev.channel_id).await?;
    if is_comment && ev.kind == InboundKind::Comment {
        return on_comment(state, ev, &trigs).await;
    }
    if let Some(t) = pick(&trigs, ev) {
        if start_from_trigger(state, &t, ev, ev.comment.as_ref().map(|c| c.comment_id.clone()).filter(|_| ev.kind == InboundKind::LiveComment)).await?.is_some() {
            return Ok(true);
        }
    }
    if is_comment {
        return Ok(false);
    }

    // The default reply, at most once per quiet period per person.
    if matches!(ev.kind, InboundKind::Message | InboundKind::StoryReply) {
        for t in trigs.iter().filter(|t| t.kind == "default_reply") {
            let hours = t.cfg.cooldown_hours.unwrap_or(12.0);
            let since = time::fmt(time::now_utc() - chrono::Duration::seconds((hours * 3600.0) as i64));
            let (tid, cid) = (t.id.clone(), ev.contact_id.clone());
            let recent: i64 = state
                .db
                .call(move |c| db::one(c, "SELECT COUNT(*) FROM flow_runs WHERE trigger_id = ?1 AND contact_id = ?2 AND started_at > ?3", params![tid, cid, since]))
                .await?;
            if recent > 0 {
                continue;
            }
            if start_from_trigger(state, t, ev, None).await?.is_some() {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

pub struct FlowsInbound;

#[async_trait]
impl InboundHandler for FlowsInbound {
    async fn handle(&self, state: &AppState, ev: &InboundEvent) -> Result<bool> {
        handle(state, ev).await
    }
}

pub struct Starter;

#[async_trait]
impl FlowStarter for Starter {
    async fn start(&self, state: &AppState, flow_id: &str, contact_id: &str, why: &str) -> Result<String> {
        let _g = engine::lock_contact(contact_id).await;
        engine::start_locked(state, flow_id, contact_id, StartOpts { why: why.to_string(), trigger_kind: Some("manual".into()), ..Default::default() }).await
    }
    async fn stop_for(&self, state: &AppState, contact_id: &str, why: &str) -> Result<usize> {
        let _g = engine::lock_contact(contact_id).await;
        engine::stop_all_locked(state, contact_id, why).await
    }
}

pub fn register(state: &AppState) {
    state.services.add_inbound(PRIORITY, Arc::new(FlowsInbound));
    state.services.set_flows(Arc::new(Starter));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keywords_match_like_a_person_expects() {
        let k = vec!["volunteer".to_string(), "yard sign".to_string()];
        assert_eq!(keyword_hit("is", &k, &[], "Volunteer!"), Some(3));
        assert_eq!(keyword_hit("is", &k, &[], "I want to volunteer"), None);
        assert_eq!(keyword_hit("contains", &k, &[], "I want to volunteer"), Some(1));
        assert_eq!(keyword_hit("contains", &k, &[], "can I get a YARD SIGN?"), Some(1));
        assert_eq!(keyword_hit("contains", &k, &[], "volunteering"), None);
        assert_eq!(keyword_hit("starts_with", &k, &[], "volunteer please"), Some(2));
        assert_eq!(keyword_hit("starts_with", &k, &[], "please volunteer"), None);
        assert_eq!(keyword_hit("contains", &k, &["not".into()], "not volunteer"), None);
        assert_eq!(keyword_hit("contains", &["🔥".into()], &[], "love it 🔥"), Some(1));
    }

    #[test]
    fn configs_are_cleaned() {
        let c = clean_config("comment", &json!({ "keywords": [" Donate ", "donate"], "public_replies": ["Sent!", "Check your DMs."] })).unwrap();
        assert_eq!(c["keywords"], json!(["Donate"]));
        assert_eq!(c["posts"], json!("any"));
        assert_eq!(c["once_per_person"], json!(true));
        assert!(clean_config("keyword", &json!({ "keywords": [] })).is_err());
        assert!(clean_config("keyword", &json!({ "keywords": ["x"], "match": "regex" })).is_err());
        assert!(clean_config("ref_link", &json!({ "ref": "bad word" })).is_err());
        assert_eq!(clean_config("default_reply", &json!({})).unwrap()["cooldown_hours"], json!(12.0));
        assert!(clean_config("teleport", &json!({})).is_err());
        assert_eq!(summary("comment", &c), "A comment that contains DONATE on any post");
    }
}
