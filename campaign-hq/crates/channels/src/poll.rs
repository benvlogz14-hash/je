//! Fetching messages and comments with the Graph API, for a computer that Meta's webhook cannot reach. Every account
//! is checked each minute (comments every three). What is found goes to the same `ingest` functions the webhook uses,
//! so nothing is doubled. Polling never sends anything itself.
//!
//! History (anything from before the first check, at most 7 days) and anything already over an hour old when first seen
//! is stored without automations, automatic replies or notices.

use chrono::{DateTime, Duration as CDuration, Utc};
use hq_core::messaging::InboundKind;
use hq_core::prelude::*;

use crate::graph::{self, enc, GraphError};
use crate::ingest::{self, CommentIn, Incoming};
use crate::store::{self, Channel};

pub const EVERY_SECONDS: u64 = 60;
pub const COMMENTS_EVERY_SECONDS: u64 = 180;
const HISTORY_DAYS: i64 = 7;
const LIVE_MINUTES: i64 = 60;
/// Our own send may not be saved yet, so a message of ours is only looked at once it is this old.
const OWN_SETTLE_SECONDS: i64 = 60;
const MAX_PAGES: usize = 4;
const REFRESH_GAP_SECONDS: i64 = 10;

/// The `channels.poll` job.
pub async fn job(state: AppState, job: Job) -> Result<()> {
    run(&state, job.payload["comments"].as_bool() == Some(true)).await
}

/// `POST /api/channels/refresh`: check now. At most once every 10 seconds.
pub async fn refresh(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let last: Option<String> = state.settings.get("channels.poll.refresh_at").await?;
    let since = last.and_then(|s| time::parse(&s)).map(|t| (time::now_utc() - t).num_seconds());
    if let Some(s) = since.filter(|s| (0..REFRESH_GAP_SECONDS).contains(s)) {
        return Ok(Json(json!({ "queued": false, "wait_seconds": REFRESH_GAP_SECONDS - s })));
    }
    state.settings.set("channels.poll.refresh_at", &time::now(), None).await?;
    state.jobs.enqueue_unique("channels.poll", "channels.poll.now", json!({ "comments": true }), time::now_utc()).await?;
    Ok(Json(json!({ "queued": true, "wait_seconds": REFRESH_GAP_SECONDS })))
}

#[derive(Default)]
struct PollState {
    history_until: String,
    messages_ok_at: Option<String>,
    comments_checked_at: Option<String>,
    comments_ok_at: Option<String>,
    next_try_at: Option<String>,
    backoff: i64,
}

enum Fail {
    Meta(GraphError),
    Ours(AppError),
}
impl From<GraphError> for Fail {
    fn from(e: GraphError) -> Fail {
        Fail::Meta(e)
    }
}
impl From<AppError> for Fail {
    fn from(e: AppError) -> Fail {
        Fail::Ours(e)
    }
}

/// Checks every connected account once. `all_comments` looks at comments even if it is not yet their turn.
pub async fn run(state: &AppState, all_comments: bool) -> Result<()> {
    let channels = state
        .db
        .call(|c| {
            let old = time::fmt(time::now_utc() - CDuration::days(45));
            c.execute("DELETE FROM channels_seen WHERE seen_at < ?1", [old])?;
            store::channels(c)
        })
        .await?;
    for ch in channels {
        if ch.is_simulator() || ch.status == "disconnected" {
            continue;
        }
        let Some(token) = state.secrets.get(&format!("channel.{}.token", ch.id)).await? else { continue };
        if let Err(e) = check(state, &ch, &token, all_comments).await {
            tracing::warn!(channel = %ch.id, error = %e.reason(), "could not check an account for messages");
        }
    }
    Ok(())
}

async fn load(state: &AppState, id: &str) -> Result<PollState> {
    let id = id.to_string();
    state
        .db
        .call(move |c| {
            c.execute("INSERT OR IGNORE INTO channels_poll (channel_id, history_until) VALUES (?1, ?2)", params![id, time::now()])?;
            Ok(c.query_row(
                "SELECT history_until, messages_ok_at, comments_checked_at, comments_ok_at, next_try_at, backoff_minutes FROM channels_poll WHERE channel_id = ?1",
                [id.as_str()],
                |r| Ok(PollState { history_until: r.get(0)?, messages_ok_at: r.get(1)?, comments_checked_at: r.get(2)?, comments_ok_at: r.get(3)?, next_try_at: r.get(4)?, backoff: r.get(5)? }),
            )?)
        })
        .await
}

async fn check(state: &AppState, ch: &Channel, token: &str, all_comments: bool) -> Result<()> {
    let mut st = load(state, &ch.id).await?;
    let now = time::now_utc();
    if st.next_try_at.as_deref().and_then(time::parse).is_some_and(|t| t > now) {
        return Ok(());
    }
    let started = time::fmt(now);
    let comments_due = all_comments
        || st.comments_checked_at.as_deref().and_then(time::parse).map(|t| (now - t).num_seconds() >= COMMENTS_EVERY_SECONDS as i64 - 10).unwrap_or(true);

    let mut failed: Option<Fail> = None;
    match messages(state, ch, token, &st).await {
        Ok(()) => st.messages_ok_at = Some(started.clone()),
        Err(e) => failed = Some(e),
    }
    let slowed = matches!(&failed, Some(Fail::Meta(e)) if e.is_rate_limit() || e.is_token_problem());
    if comments_due && !slowed {
        st.comments_checked_at = Some(started.clone());
        match comments(state, ch, token, &st).await {
            Ok(()) => st.comments_ok_at = Some(started.clone()),
            Err(e) => failed = Some(e),
        }
    }

    // A comments error stays on show until comments have worked again.
    let comments_behind = st.comments_checked_at > st.comments_ok_at;
    let (error, rate_limited) = match &failed {
        Some(Fail::Meta(e)) => (Some(e.plain()), e.is_rate_limit()),
        Some(Fail::Ours(e)) => (Some(format!("Could not save what Meta sent: {}", e.reason())), false),
        None => (None, false),
    };
    st.backoff = if rate_limited { (st.backoff * 2).clamp(5, 60) } else { 0 };
    let next = rate_limited.then(|| time::fmt(now + CDuration::minutes(st.backoff)));
    let token_bad = matches!(&failed, Some(Fail::Meta(e)) if e.is_token_problem());
    let id = ch.id.clone();
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE channels_poll SET last_checked_at = ?2, messages_ok_at = ?3, comments_checked_at = ?4, comments_ok_at = ?5,
                   last_error = CASE WHEN ?6 IS NULL AND ?9 = 1 THEN last_error ELSE ?6 END, next_try_at = ?7, backoff_minutes = ?8
                 WHERE channel_id = ?1",
                params![id, started, st.messages_ok_at, st.comments_checked_at, st.comments_ok_at, error, next, st.backoff, comments_behind as i64],
            )?;
            if token_bad {
                store::set_status(c, &id, "needs_attention", error.as_deref())?;
            }
            Ok(())
        })
        .await?;
    Ok(())
}

/// The oldest thing worth reading: since the last good check (with some overlap), and never more than 7 days back.
fn since(last_ok: &Option<String>) -> DateTime<Utc> {
    let floor = time::now_utc() - CDuration::days(HISTORY_DAYS);
    last_ok.as_deref().and_then(time::parse).map(|t| (t - CDuration::minutes(10)).max(floor)).unwrap_or(floor)
}

fn when(v: &Value) -> Option<DateTime<Utc>> {
    let s = v.as_str()?;
    DateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%z").ok().map(|d| d.with_timezone(&Utc)).or_else(|| time::parse(s))
}

fn text_of(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(str::to_string)
}

fn is_us(ch: &Channel, from: &Value) -> bool {
    let id = from["id"].as_str();
    let own = [ch.external_id.clone(), ch.cfg_str("ig_id"), (ch.kind == "messenger").then(|| ch.cfg_str("page_id")).flatten()];
    let by_id = id.is_some() && own.iter().any(|o| o.as_deref() == id);
    let by_name = ch.username.is_some() && from["username"].as_str() == ch.username.as_deref();
    by_id || by_name
}

async fn seen(state: &AppState, ch: &Channel, key: &str) -> Result<bool> {
    let (chid, key) = (ch.id.clone(), key.to_string());
    state.db.call(move |c| Ok(db::one::<i64>(c, "SELECT COUNT(*) FROM channels_seen WHERE channel_id = ?1 AND external_id = ?2", params![chid, key])? > 0)).await
}

async fn mark(state: &AppState, ch: &Channel, key: &str) -> Result<()> {
    let (chid, key) = (ch.id.clone(), key.to_string());
    state
        .db
        .call(move |c| {
            c.execute("INSERT OR IGNORE INTO channels_seen (channel_id, external_id, seen_at) VALUES (?1, ?2, ?3)", params![chid, key, time::now()])?;
            Ok(())
        })
        .await
}

/// Old when first seen: from before the first check, or more than an hour ago.
fn quiet(at: DateTime<Utc>, st: &PollState) -> bool {
    time::parse(&st.history_until).is_some_and(|h| at <= h) || time::now_utc() - at > CDuration::minutes(LIVE_MINUTES)
}

fn node(ch: &Channel) -> String {
    if ch.api() == "instagram" {
        "me".into()
    } else {
        enc(&graph::send_node(ch))
    }
}

async fn messages(state: &AppState, ch: &Channel, token: &str, st: &PollState) -> std::result::Result<(), Fail> {
    let from_time = since(&st.messages_ok_at);
    let platform = if ch.kind == "instagram" { "instagram" } else { "messenger" };
    let url = format!(
        "{}/{}/conversations?platform={platform}&limit=25&fields=id,updated_time,participants,messages.limit(20)%7Bid,created_time,from,to,message,attachments%7D",
        graph::base_for(ch),
        node(ch)
    );
    let mut found: Vec<(DateTime<Utc>, Value)> = Vec::new();
    let mut after: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let page = match &after {
            Some(a) => format!("{url}&after={}", enc(a)),
            None => url.clone(),
        };
        let v = graph::get(&state.http, &page, token).await?;
        let mut older = false;
        for conv in v["data"].as_array().into_iter().flatten() {
            if when(&conv["updated_time"]).is_some_and(|t| t < from_time) {
                older = true;
                continue;
            }
            for m in conv["messages"]["data"].as_array().into_iter().flatten() {
                if let Some(at) = when(&m["created_time"]).filter(|t| *t >= from_time) {
                    found.push((at, m.clone()));
                }
            }
        }
        after = v["paging"]["next"].as_str().and_then(|_| text_of(&v["paging"]["cursors"]["after"]));
        if older || after.is_none() {
            break;
        }
    }
    found.sort_by_key(|(at, _)| *at);
    for (at, m) in found {
        message(state, ch, st, at, &m).await?;
    }
    Ok(())
}

async fn message(state: &AppState, ch: &Channel, st: &PollState, at: DateTime<Utc>, m: &Value) -> Result<()> {
    let Some(mid) = text_of(&m["id"]) else { return Ok(()) };
    if seen(state, ch, &mid).await? {
        return Ok(());
    }
    let text = text_of(&m["message"]);
    let stamp = time::fmt(at.min(time::now_utc()));
    if is_us(ch, &m["from"]) {
        if (time::now_utc() - at).num_seconds() < OWN_SETTLE_SECONDS {
            return Ok(()); // looked at again next time
        }
        let Some(to) = text_of(&m["to"]["data"][0]["id"]) else { return Ok(()) };
        if sent_from_here(state, ch, &to, text.as_deref().unwrap_or(""), at).await? {
            return mark(state, ch, &mid).await;
        }
        ingest::record_echo(state, ch, &to, &mid, text, &stamp).await?;
        // Not marked when we do not know the person yet: their own message may come in the next check.
        let (chid, m2) = (ch.id.clone(), mid.clone());
        let stored: i64 = state.db.call(move |c| db::one(c, "SELECT COUNT(*) FROM msg_messages WHERE channel_id = ?1 AND external_id = ?2", params![chid, m2])).await?;
        if stored > 0 {
            mark(state, ch, &mid).await?;
        }
        return Ok(());
    }
    let Some(from) = text_of(&m["from"]["id"]) else { return Ok(()) };
    // The same shape the webhook gives attachments.
    let attachments: Vec<Value> = m["attachments"]["data"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|a| {
            let (kind, url) = if a["image_data"]["url"].is_string() {
                ("image", &a["image_data"]["url"])
            } else if a["video_data"]["url"].is_string() {
                ("video", &a["video_data"]["url"])
            } else {
                ("file", &a["file_url"])
            };
            json!({ "type": kind, "payload": { "url": url } })
        })
        .collect();
    let inc = Incoming {
        channel: ch.clone(),
        from_external: from,
        from_name: text_of(&m["from"]["name"]),
        from_username: text_of(&m["from"]["username"]),
        kind: InboundKind::Message,
        text,
        payload: None,
        external_mid: Some(mid.clone()),
        comment: None,
        referral: None,
        attachments: if attachments.is_empty() { Value::Null } else { Value::Array(attachments) },
        at: stamp,
    };
    ingest::receive_with(state, inc, quiet(at, st)).await?;
    mark(state, ch, &mid).await
}

/// Meta only gives one id back for a message sent in parts, so also match our own sends by their words.
async fn sent_from_here(state: &AppState, ch: &Channel, to: &str, text: &str, at: DateTime<Utc>) -> Result<bool> {
    let (chid, to, text) = (ch.id.clone(), to.to_string(), text.to_string());
    let (from, until) = (time::fmt(at - CDuration::minutes(10)), time::fmt(at + CDuration::minutes(10)));
    let quoted = serde_json::to_string(&text)?;
    let inner = quoted[1..quoted.len() - 1].to_string();
    state
        .db
        .call(move |c| {
            let n: i64 = db::one(
                c,
                "SELECT COUNT(*) FROM msg_messages m JOIN msg_contacts p ON p.id = m.contact_id
                 WHERE m.channel_id = ?1 AND p.external_id = ?2 AND m.direction = 'out' AND m.content_json IS NOT NULL
                   AND m.at BETWEEN ?3 AND ?4
                   AND (?5 = '' OR instr(m.content_json, ?6) > 0 OR instr(?5, m.text) > 0)",
                params![chid, to, from, until, text, inner],
            )?;
            Ok(n > 0)
        })
        .await
}

async fn comments(state: &AppState, ch: &Channel, token: &str, st: &PollState) -> std::result::Result<(), Fail> {
    let from_time = since(&st.comments_ok_at);
    let ig = ch.kind == "instagram";
    let base = graph::base_for(ch);
    let url = if ig {
        let who = if ch.api() == "instagram" { "me".to_string() } else { enc(ch.external_id.as_deref().unwrap_or("me")) };
        format!("{base}/{who}/media?limit=10&fields=id,comments.limit(50)%7Bid,text,timestamp,username,from,replies%7Bid,text,timestamp,username,from%7D%7D")
    } else {
        format!("{base}/{}/feed?limit=10&fields=id,comments.filter(stream).order(reverse_chronological).limit(50)%7Bid,message,created_time,from%7D", node(ch))
    };
    let v = graph::get(&state.http, &url, token).await?;
    let mut found: Vec<(DateTime<Utc>, String, Value)> = Vec::new();
    for post in v["data"].as_array().into_iter().flatten() {
        let Some(pid) = text_of(&post["id"]) else { continue };
        for c in post["comments"]["data"].as_array().into_iter().flatten() {
            for c in std::iter::once(c).chain(c["replies"]["data"].as_array().into_iter().flatten()) {
                let at = when(if ig { &c["timestamp"] } else { &c["created_time"] });
                if let Some(at) = at.filter(|t| *t >= from_time) {
                    found.push((at, pid.clone(), c.clone()));
                }
            }
        }
    }
    found.sort_by_key(|(at, _, _)| *at);
    for (at, post, c) in found {
        let Some(id) = text_of(&c["id"]) else { continue };
        let key = format!("c:{id}");
        let from = &c["from"];
        let Some(from_id) = text_of(&from["id"]) else { continue };
        if is_us(ch, from) || seen(state, ch, &key).await? {
            continue;
        }
        let inc = Incoming {
            channel: ch.clone(),
            from_external: from_id,
            from_name: text_of(&from["name"]),
            from_username: text_of(&from["username"]).or_else(|| text_of(&c["username"])),
            kind: InboundKind::Comment,
            text: text_of(if ig { &c["text"] } else { &c["message"] }),
            payload: None,
            external_mid: None,
            comment: Some(CommentIn { id, post: Some(post), live: false }),
            referral: None,
            attachments: Value::Null,
            at: time::fmt(at.min(time::now_utc())),
        };
        ingest::receive_with(state, inc, quiet(at, st)).await?;
        mark(state, ch, &key).await?;
    }
    Ok(())
}
