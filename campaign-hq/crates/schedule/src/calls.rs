//! Call time, taken by the hand. When a call time block starts, the person it is for gets a full-screen "Time to make
//! your calls" with one big button that opens ActBlue's own Call Time. The calls are logged there; when she comes back
//! we ask one thing: how many. Everyone who works on the campaign sees whether each block was done, skipped or missed.
//!
//! Nothing is read from or written to ActBlue here: we only open its page.

use std::collections::HashMap;

use chrono::{DateTime, Duration as CDuration, Utc};
use chrono_tz::Tz;
use hq_core::prelude::*;

use crate::routes;

/// The page to open until someone saves the exact address of their Call Time tab.
pub const ACTBLUE: &str = "https://secure.actblue.com/";
/// The full screen comes up this long before the block.
const EARLY_MIN: i64 = 5;
/// The team is told when nothing has happened this long after the start.
const LATE_MIN: i64 = 15;
/// A session nobody closed stops asking after this long.
const STALE_HOURS: i64 = 12;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct CallSettings {
    pub on: bool,
    pub url: Option<String>,
    /// Blocks before this moment are never called missed (set the first time the app runs with this).
    pub since: Option<String>,
}

impl Default for CallSettings {
    fn default() -> Self {
        CallSettings { on: true, url: None, since: None }
    }
}

const KEY: &str = "schedule.calls";

pub async fn settings(state: &AppState) -> Result<CallSettings> {
    Ok(state.settings.get::<CallSettings>(KEY).await?.unwrap_or_default())
}

pub async fn seed(state: &AppState) -> Result<()> {
    let mut s = settings(state).await?;
    if s.since.is_none() {
        s.since = Some(time::now());
        state.settings.set(KEY, &s, None).await?;
    }
    Ok(())
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/calls/now", get(now_for_me))
        .route("/calls/start", post(start))
        .route("/calls/later", post(later))
        .route("/calls/skip", post(skip))
        .route("/calls/finish", post(finish))
        .route("/calls/team", get(team))
        .route("/calls/settings", patch(change_settings))
}

#[derive(Clone, Debug, Default)]
struct Block {
    id: String,
    start_at: String,
    end_at: String,
    date: String,
    for_user_id: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
struct Session {
    id: String,
    event_id: Option<String>,
    user_id: String,
    started_at: Option<String>,
    snoozed_until: Option<String>,
    finished_at: Option<String>,
    calls: Option<i64>,
    skipped_at: Option<String>,
    skip_reason: Option<String>,
    created_at: String,
}

const SCOLS: &str = "id, event_id, user_id, started_at, snoozed_until, finished_at, calls, skipped_at, skip_reason, created_at";

fn sessions(c: &Connection, where_sql: &str, p: impl rusqlite::Params) -> Result<Vec<Session>> {
    let mut st = c.prepare(&format!("SELECT {SCOLS} FROM sch_call_sessions WHERE {where_sql}"))?;
    let v = st
        .query_map(p, |r| {
            Ok(Session {
                id: r.get(0)?,
                event_id: r.get(1)?,
                user_id: r.get(2)?,
                started_at: r.get(3)?,
                snoozed_until: r.get(4)?,
                finished_at: r.get(5)?,
                calls: r.get(6)?,
                skipped_at: r.get(7)?,
                skip_reason: r.get(8)?,
                created_at: r.get(9)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v)
}

/// Call time blocks that touch a stretch of time. A single call put on the schedule from a pledge is not a block.
fn blocks(c: &Connection, from: &str, to: &str) -> Result<Vec<Block>> {
    let mut st = c.prepare(
        "SELECT id, start_at, end_at, start_date, for_user_id FROM sch_events
         WHERE deleted_at IS NULL AND type_key = 'call_time' AND status = 'confirmed' AND all_day = 0 AND ref_type IS NULL
           AND start_at < ?2 AND end_at > ?1 ORDER BY start_at, id",
    )?;
    let v = st
        .query_map(params![from, to], |r| Ok(Block { id: r.get(0)?, start_at: r.get(1)?, end_at: r.get(2)?, date: r.get(3)?, for_user_id: r.get(4)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v)
}

/// A block with nobody named on it is the candidate's.
fn is_mine(b: &Block, user: &User) -> bool {
    match &b.for_user_id {
        Some(u) => *u == user.id,
        None => user.role == Role::Candidate,
    }
}

fn block_json(b: &Block, tz: Tz) -> Value {
    let clock = |s: &str| time::parse(s).map(|d| d.with_timezone(&tz).format("%-I:%M %p").to_string()).unwrap_or_default();
    json!({ "event_id": b.id, "date": b.date, "start_at": b.start_at, "end_at": b.end_at, "start": clock(&b.start_at), "end": clock(&b.end_at) })
}

/// `{ on, url, url_set, show, block, session }`. `show` is what to put on screen: `ask` (time to start), `calling`
/// (started, not closed yet) or null. `block` is the one happening now, else the next one today.
async fn now_for_me(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::UseCallTime)?;
    Ok(Json(view_for(&state, &user, time::now_utc()).await?))
}

async fn view_for(state: &AppState, user: &User, now: DateTime<Utc>) -> Result<Value> {
    let s = settings(state).await?;
    let tz = routes::tz(state);
    let u = user.clone();
    let today = now.with_timezone(&tz).date_naive().to_string();
    let (open, block, sess) = state
        .db
        .call(move |c| {
            let stale = time::fmt(now - CDuration::hours(STALE_HOURS));
            let open = sessions(
                c,
                "user_id = ?1 AND started_at > ?2 AND finished_at IS NULL AND skipped_at IS NULL ORDER BY started_at DESC LIMIT 1",
                params![u.id, stale],
            )?
            .pop();
            let mine: Vec<Block> = blocks(c, &time::fmt(now), &time::fmt(now + CDuration::hours(24)))?.into_iter().filter(|b| b.date == today && is_mine(b, &u)).collect();
            let mut pick = None;
            for b in mine {
                let sess = sessions(c, "event_id = ?1", [&b.id])?.pop();
                if sess.as_ref().is_some_and(|x| x.finished_at.is_some() || x.skipped_at.is_some()) {
                    continue;
                }
                pick = Some((b, sess));
                break;
            }
            let (b, x) = match pick {
                Some((b, x)) => (Some(b), x),
                None => (None, None),
            };
            Ok((open, b, x))
        })
        .await?;
    let due = block.as_ref().and_then(|b| time::parse(&b.start_at)).is_some_and(|st| now >= st - CDuration::minutes(EARLY_MIN));
    let waiting = sess.as_ref().and_then(|x| x.snoozed_until.as_deref()).and_then(time::parse).is_some_and(|t| t > now);
    let show = if open.is_some() {
        Some("calling")
    } else if s.on && due && !waiting {
        Some("ask")
    } else {
        None
    };
    Ok(json!({
        "on": s.on, "url": s.url.clone().unwrap_or_else(|| ACTBLUE.into()), "url_set": s.url.is_some(),
        "show": show, "block": block.map(|b| block_json(&b, tz)), "session": open.or(sess),
    }))
}

/// The person's own block, or an error in plain words.
async fn my_block(state: &AppState, user: &User, id: &str) -> Result<()> {
    let (id, u) = (id.to_string(), user.clone());
    let ok = state
        .db
        .call(move |c| {
            let b = c
                .query_row(
                    "SELECT id, start_at, end_at, start_date, for_user_id FROM sch_events WHERE id = ?1 AND deleted_at IS NULL AND type_key = 'call_time'",
                    [&id],
                    |r| Ok(Block { id: r.get(0)?, start_at: r.get(1)?, end_at: r.get(2)?, date: r.get(3)?, for_user_id: r.get(4)? }),
                )
                .optional()?;
            Ok(b.map(|b| is_mine(&b, &u)))
        })
        .await?;
    match ok {
        None => Err(not_found("That call time")),
        Some(false) => Err(invalid("That call time is on someone else's schedule.")),
        Some(true) => Ok(()),
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Which {
    event_id: Option<String>,
    id: Option<String>,
    calls: Option<i64>,
    reason: Option<String>,
}

async fn done(state: &AppState, user: &User) -> Result<Json<Value>> {
    routes::changed(state, "");
    Ok(Json(view_for(state, user, time::now_utc()).await?))
}

/// Starts (or carries on) a block, or calls outside any block when no `event_id` is given.
async fn start(State(state): State<AppState>, AuthUser(user): AuthUser, Json(w): Json<Which>) -> Result<Json<Value>> {
    user.need(Perm::UseCallTime)?;
    if let Some(e) = &w.event_id {
        my_block(&state, &user, e).await?;
    }
    let uid = user.id.clone();
    let stale = time::fmt(time::now_utc() - CDuration::hours(STALE_HOURS));
    state
        .db
        .tx(move |tx| {
            let now = time::now();
            if w.event_id.is_none() {
                let open: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM sch_call_sessions WHERE user_id = ?1 AND started_at > ?2 AND finished_at IS NULL AND skipped_at IS NULL",
                    params![uid, stale],
                    |r| r.get(0),
                )?;
                if open > 0 {
                    return Ok(());
                }
            }
            tx.execute(
                "INSERT INTO sch_call_sessions (id, event_id, user_id, started_at, created_at) VALUES (?1, ?2, ?3, ?4, ?4)
                 ON CONFLICT(event_id) DO UPDATE SET started_at = COALESCE(started_at, excluded.started_at), snoozed_until = NULL, skipped_at = NULL, skip_reason = NULL
                 WHERE finished_at IS NULL",
                params![ids::new_id("cts"), w.event_id, uid, now],
            )?;
            Ok(())
        })
        .await?;
    done(&state, &user).await
}

async fn later(State(state): State<AppState>, AuthUser(user): AuthUser, Json(w): Json<Which>) -> Result<Json<Value>> {
    user.need(Perm::UseCallTime)?;
    let e = w.event_id.ok_or_else(|| invalid("Which call time?"))?;
    my_block(&state, &user, &e).await?;
    let uid = user.id.clone();
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO sch_call_sessions (id, event_id, user_id, snoozed_until, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(event_id) DO UPDATE SET snoozed_until = excluded.snoozed_until WHERE started_at IS NULL",
                params![ids::new_id("cts"), e, uid, time::fmt(time::now_utc() + CDuration::minutes(10)), time::now()],
            )?;
            Ok(())
        })
        .await?;
    done(&state, &user).await
}

/// "I can't today", with an optional few words for the team.
async fn skip(State(state): State<AppState>, AuthUser(user): AuthUser, Json(w): Json<Which>) -> Result<Json<Value>> {
    user.need(Perm::UseCallTime)?;
    let e = w.event_id.ok_or_else(|| invalid("Which call time?"))?;
    my_block(&state, &user, &e).await?;
    let reason: Option<String> = w.reason.map(|r| r.trim().chars().take(200).collect()).filter(|r: &String| !r.is_empty());
    let (uid, r2) = (user.id.clone(), reason.clone());
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO sch_call_sessions (id, event_id, user_id, skipped_at, skip_reason, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?4)
                 ON CONFLICT(event_id) DO UPDATE SET skipped_at = excluded.skipped_at, skip_reason = excluded.skip_reason WHERE finished_at IS NULL",
                params![ids::new_id("cts"), e, uid, time::now(), r2],
            )?;
            Ok(())
        })
        .await?;
    tell_team(&state, &user, &format!("{} can't do call time today", user.first_name()), reason).await?;
    done(&state, &user).await
}

/// "I'm done": how many calls. The calls themselves are in ActBlue.
async fn finish(State(state): State<AppState>, AuthUser(user): AuthUser, Json(w): Json<Which>) -> Result<Json<Value>> {
    user.need(Perm::UseCallTime)?;
    let id = w.id.ok_or_else(|| invalid("Start your calls first."))?;
    let calls = w.calls.filter(|n| (0..=500).contains(n)).ok_or_else(|| invalid("Please pick how many calls you made, from 0 to 500."))?;
    let uid = user.id.clone();
    let n = state
        .db
        .call(move |c| {
            Ok(c.execute(
                "UPDATE sch_call_sessions SET finished_at = ?3, calls = ?4 WHERE id = ?1 AND user_id = ?2 AND started_at IS NOT NULL AND finished_at IS NULL",
                params![id, uid, time::now(), calls],
            )?)
        })
        .await?;
    if n == 0 {
        return Err(not_found("Those calls"));
    }
    let words = if calls == 1 { "1 call".to_string() } else { format!("{calls} calls") };
    tell_team(&state, &user, &format!("{} finished call time: {words}", user.first_name()), None).await?;
    done(&state, &user).await
}

/// A line under the bell of the people who run the campaign (never the person themselves).
async fn tell_team(state: &AppState, who: &User, title: &str, body: Option<String>) -> Result<()> {
    for id in managers(state, Some(who.id.clone())).await? {
        let mut n = notify::Notice::new(notify::To::User(id), "schedule", title);
        n.body = body.clone();
        n.route = Some("/".into());
        notify::send(state, n).await?;
    }
    Ok(())
}

async fn managers(state: &AppState, but: Option<String>) -> Result<Vec<String>> {
    state
        .db
        .call(move |c| {
            let mut st = c.prepare("SELECT id FROM users WHERE disabled_at IS NULL AND role IN ('owner','admin') AND id IS NOT ?1")?;
            let v = st.query_map([but], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(v)
        })
        .await
}

fn first_word(name: &str) -> String {
    name.split_whitespace().next().unwrap_or(name).to_string()
}

/// The last seven days and today, for the card on the team's Home.
async fn team(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let s = settings(&state).await?;
    let tz = routes::tz(&state);
    let now = time::now_utc();
    let day0 = now.with_timezone(&tz).date_naive() - CDuration::days(7);
    let today = now.with_timezone(&tz).date_naive().to_string();
    let since = s.since.clone().unwrap_or_else(time::now);
    let t2 = today.clone();
    let (items, who) = state
        .db
        .call(move |c| {
            let mut names: HashMap<String, String> = HashMap::new();
            let mut cand: Option<String> = None;
            let mut st = c.prepare("SELECT id, name, role FROM users")?;
            for r in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))? {
                let (id, name, role) = r?;
                if role == "candidate" && cand.is_none() {
                    cand = Some(first_word(&name));
                }
                names.insert(id, first_word(&name));
            }
            let cand = cand.unwrap_or_else(|| "The candidate".into());
            let mut out: Vec<(String, Value)> = Vec::new();
            for b in blocks(c, &time::fmt(now - CDuration::days(9)), &time::fmt(now + CDuration::days(1)))? {
                if b.date < day0.to_string() || b.date > t2 {
                    continue;
                }
                let x = sessions(c, "event_id = ?1", [&b.id])?.pop();
                let (st, en) = (time::parse(&b.start_at).unwrap_or(now), time::parse(&b.end_at).unwrap_or(now));
                let state = match &x {
                    Some(x) if x.finished_at.is_some() => "done",
                    Some(x) if x.skipped_at.is_some() => "skipped",
                    Some(x) if x.started_at.is_some() && now < en + CDuration::hours(STALE_HOURS) => "calling",
                    Some(x) if x.started_at.is_some() => "no_count",
                    _ if now < st => "upcoming",
                    _ if now < en => "waiting",
                    _ if b.start_at < since => continue,
                    _ => "missed",
                };
                let mut v = block_json(&b, tz);
                v["state"] = json!(state);
                v["calls"] = json!(x.as_ref().and_then(|x| x.calls));
                v["reason"] = json!(x.as_ref().and_then(|x| x.skip_reason.clone()));
                v["who"] = json!(b.for_user_id.as_ref().and_then(|u| names.get(u)).cloned().unwrap_or_else(|| cand.clone()));
                out.push((b.start_at.clone(), v));
            }
            // Calls made outside any block.
            for x in sessions(c, "event_id IS NULL AND finished_at IS NOT NULL AND created_at > ?1", [time::fmt(now - CDuration::days(7))])? {
                let at = x.started_at.clone().unwrap_or_default();
                let b = Block { date: time::parse(&at).map(|d| d.with_timezone(&tz).date_naive().to_string()).unwrap_or_default(), start_at: at.clone(), end_at: x.finished_at.clone().unwrap_or_default(), ..Default::default() };
                let mut v = block_json(&b, tz);
                v["event_id"] = Value::Null;
                v["state"] = json!("done");
                v["calls"] = json!(x.calls);
                v["who"] = json!(names.get(&x.user_id).cloned().unwrap_or_default());
                out.push((at, v));
            }
            out.sort_by_key(|x| std::cmp::Reverse(x.0.clone()));
            Ok((out.into_iter().map(|x| x.1).collect::<Vec<_>>(), cand))
        })
        .await?;
    let calls: i64 = items.iter().filter_map(|v| v["calls"].as_i64()).sum();
    let count = |k: &str| items.iter().filter(|v| v["state"] == k).count();
    Ok(Json(json!({
        "who": who, "today": today, "calls": calls, "done": count("done"), "missed": count("missed"), "skipped": count("skipped"), "items": items,
        "settings": { "on": s.on, "url": s.url, "default_url": ACTBLUE }, "can_edit": user.can(Perm::EditSchedule) && user.role != Role::Candidate,
    })))
}

/// Only ActBlue's own pages: this address is opened full screen for someone who will type a password into it.
fn clean_url(raw: &str) -> Result<Option<String>> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    let bad = || invalid("Please paste the address of your ActBlue Call Time page. It starts with https:// and has actblue.com in it.");
    let rest = raw.strip_prefix("https://").ok_or_else(bad)?;
    let host = rest.split(['/', '?', '#']).next().unwrap_or("").to_ascii_lowercase();
    let ours = host == "actblue.com" || host.ends_with(".actblue.com");
    if !ours || raw.len() > 500 || raw.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '"' | '\'' | '<' | '>' | '\\' | '@')) {
        return Err(bad());
    }
    Ok(Some(raw.to_string()))
}

async fn change_settings(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<Value>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let mut s = settings(&state).await?;
    if let Some(on) = b.get("on").and_then(Value::as_bool) {
        s.on = on;
    }
    if let Some(u) = b.get("url") {
        s.url = clean_url(u.as_str().unwrap_or(""))?;
    }
    state.settings.set(KEY, &s, Some(&user.id)).await?;
    audit::log(&state, Some(&user), "schedule.calls.settings", &format!("{} changed the call time screen", user.first_name()), None, json!({ "on": s.on })).await?;
    routes::changed(&state, "");
    Ok(Json(json!({ "on": s.on, "url": s.url })))
}

/// Tells the people who run the campaign, once, when a block started a while ago and nobody pressed Start.
pub async fn late(state: &AppState, now: DateTime<Utc>) -> Result<usize> {
    if !settings(state).await?.on {
        return Ok(0);
    }
    let tz = routes::tz(state);
    let due = state
        .db
        .call(move |c| {
            let mut v = Vec::new();
            for b in blocks(c, &time::fmt(now), &time::fmt(now))? {
                let Some(st) = time::parse(&b.start_at) else { continue };
                if now < st + CDuration::minutes(LATE_MIN) {
                    continue;
                }
                let x = sessions(c, "event_id = ?1", [&b.id])?.pop();
                if x.is_some_and(|x| x.started_at.is_some() || x.skipped_at.is_some()) {
                    continue;
                }
                if c.execute("INSERT OR IGNORE INTO sch_reminders (event_id, kind, at) VALUES (?1, 'calls_late', ?2)", params![b.id, time::now()])? == 1 {
                    let name: Option<String> = match &b.for_user_id {
                        Some(u) => c.query_row("SELECT name FROM users WHERE id = ?1", [u], |r| r.get(0)).optional()?,
                        None => c.query_row("SELECT name FROM users WHERE role = 'candidate' AND disabled_at IS NULL ORDER BY created_at LIMIT 1", [], |r| r.get(0)).optional()?,
                    };
                    v.push((b, name.map(|n| first_word(&n)).unwrap_or_else(|| "The candidate".into())));
                }
            }
            Ok(v)
        })
        .await?;
    for (b, name) in &due {
        let at = time::parse(&b.start_at).map(|d| d.with_timezone(&tz).format("%-I:%M %p").to_string()).unwrap_or_default();
        for id in managers(state, b.for_user_id.clone()).await? {
            let mut n = notify::Notice::new(notify::To::User(id), "schedule", &format!("{name} has not started call time yet"));
            n.body = Some(format!("It was set for {at}."));
            n.route = Some("/".into());
            notify::send(state, n).await?;
        }
    }
    Ok(due.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_actblue_pages() {
        assert_eq!(clean_url("").unwrap(), None);
        assert!(clean_url(" https://secure.actblue.com/entities/1/call-time ").unwrap().is_some());
        for bad in ["http://secure.actblue.com/", "https://actblue.com.evil.example/", "https://notactblue.com/", "https://secure.actblue.com@evil.example/", "javascript:alert(1)", "https://evil.example/actblue.com"] {
            assert!(clean_url(bad).is_err(), "{bad}");
        }
    }
}
