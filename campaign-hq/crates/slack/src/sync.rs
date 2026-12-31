//! Reading Slack: the first 30 days when a channel is picked, what was missed while the app was closed, and a slow
//! look now and then in case the live connection dropped something. Also what happens when a message arrives (from
//! here or live): it is stored once, names are looked up and mentions ring the bell.

use std::time::Duration;

use hq_core::auth;
use hq_core::notify::{self, Notice, To};
use hq_core::prelude::*;

use crate::store::{self, Channel, Incoming};
use crate::{api, conn, runtime, text};

const PAGE: &str = "100";
/// Older pages read per channel in one go; the rest waits for the next round.
const PAGES_PER_ROUND: usize = 5;
const HISTORY_DAYS: i64 = 30;

/// Tells the open screens a room changed (ids only: every browser gets these).
pub fn ping(state: &AppState, channel: &str, id: &str, new: bool) {
    let topic = if new { "team.chat.new" } else { "team.chat.changed" };
    state.bus.publish(topic, json!({ "room": format!("slack:{channel}"), "id": id }));
}

/// Looks up the names of Slack people we have not met.
pub async fn know(state: &AppState, token: &str, ids_wanted: Vec<String>) -> Result<()> {
    let wanted = state
        .db
        .call(move |c| {
            let mut out = Vec::new();
            for id in ids_wanted {
                let fresh: Option<String> = c.query_row("SELECT fetched_at FROM sl_users WHERE id = ?1", [&id], |r| r.get(0)).optional()?;
                let old = time::fmt(time::now_utc() - hq_core::chrono::Duration::days(1));
                if store::slack_id(&id) && fresh.is_none_or(|f| f < old) && !out.contains(&id) {
                    out.push(id);
                }
            }
            Ok(out)
        })
        .await?;
    for id in wanted.into_iter().take(40) {
        let Ok(v) = api::get(state, token, "users.info", &[("user", &id)]).await else { break };
        remember(state, &v["user"]).await?;
    }
    Ok(())
}

/// Saves one Slack person's name and email.
pub async fn remember(state: &AppState, u: &Value) -> Result<()> {
    let id = u["id"].as_str().unwrap_or("").to_string();
    if !store::slack_id(&id) {
        return Ok(());
    }
    let pick = |v: &Value| v.as_str().filter(|s| !s.trim().is_empty()).map(|s| s.trim().chars().take(80).collect::<String>());
    let name = pick(&u["profile"]["display_name"])
        .or_else(|| pick(&u["profile"]["real_name"]))
        .or_else(|| pick(&u["real_name"]))
        .or_else(|| pick(&u["name"]))
        .unwrap_or_else(|| "Someone".into());
    let email = pick(&u["profile"]["email"]);
    let bot = u["is_bot"] == true;
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO sl_users (id, name, email, bot, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET name = ?2, email = ?3, bot = ?4, fetched_at = ?5",
                params![id, name, email, bot as i64, time::now()],
            )?;
            Ok(())
        })
        .await
}

/// Who a set of messages names, so their names can be looked up.
fn people_in(list: &[Incoming]) -> Vec<String> {
    let mut out = Vec::new();
    for m in list {
        out.extend(m.user.iter().cloned());
        out.extend(text::mentioned(&m.text));
    }
    out
}

/// Stores messages from Slack. `ring` is off for history being read for the first time.
pub async fn keep(state: &AppState, token: &str, channel: &str, list: Vec<Incoming>, ring: bool) -> Result<usize> {
    if list.is_empty() {
        return Ok(0);
    }
    know(state, token, people_in(&list)).await?;
    let ws = conn::workspace(state).await?;
    let ch = channel.to_string();
    let (fresh, bells) = state
        .db
        .tx(move |c| {
            let Some(chan) = store::channel(c, &ch)? else { return Ok((Vec::new(), Vec::new())) };
            let (mut fresh, mut bells) = (Vec::new(), Vec::new());
            for m in &list {
                let new = store::upsert(c, &ch, m, &ws.bot_id)?;
                let id: String = c.query_row("SELECT id FROM sl_messages WHERE channel = ?1 AND ts = ?2", params![ch, m.ts], |r| r.get(0))?;
                fresh.push((id, new));
                if new && ring {
                    bells.extend(mention_bells(c, &chan, m, &ws.bot_id)?);
                }
            }
            Ok((fresh, bells))
        })
        .await?;
    ring_all(state, bells).await?;
    let new = fresh.iter().filter(|f| f.1).count();
    // One screen reload is enough for a big batch.
    for (id, is_new) in fresh.iter().rev().take(5) {
        ping(state, channel, id, *is_new);
    }
    Ok(new)
}

/// The bell lines for a new Slack message that names someone on the team.
fn mention_bells(c: &Connection, ch: &Channel, m: &Incoming, our_bot: &str) -> Result<Vec<(String, Notice)>> {
    if m.bot_id.as_deref() == Some(our_bot) {
        return Ok(Vec::new());
    }
    let names = store::names(c)?;
    let mut out = Vec::new();
    for slack in text::mentioned(&m.text) {
        if m.user.as_deref() == Some(slack.as_str()) {
            continue;
        }
        let who: Option<String> = c
            .query_row(
                "SELECT u.id FROM sl_users s JOIN users u ON lower(u.email) = lower(s.email)
                 WHERE s.id = ?1 AND s.bot = 0 AND u.disabled_at IS NULL",
                [&slack],
                |r| r.get(0),
            )
            .optional()?;
        let Some(uid) = who else { continue };
        let Some(user) = auth::get_user(c, &uid)? else { continue };
        if !store::may_see(&user, ch) || !store::once(c, "sl_posted", &format!("bell:{}:{}:{uid}", ch.id, m.ts))? {
            continue;
        }
        let author = m.user.as_ref().and_then(|u| names.users.get(u).cloned()).unwrap_or_else(|| "Someone".into());
        out.push((uid.clone(), bell(&uid, ch, &author, &text::plain(&m.text, &names))));
    }
    Ok(out)
}

pub fn bell(uid: &str, ch: &Channel, author: &str, words: &str) -> Notice {
    let mut n = Notice::new(To::User(uid.to_string()), "team", &format!("{author} mentioned you in #{}", ch.name));
    n.body = Some(words.chars().take(120).collect());
    n.route = Some(format!("/team?room=slack:{}", ch.id));
    n.tone = Some("butter".into());
    n
}

pub async fn ring_all(state: &AppState, bells: Vec<(String, Notice)>) -> Result<()> {
    for (_, n) in bells {
        notify::send(state, n).await?;
    }
    Ok(())
}

fn read_page(v: &Value) -> (Vec<Incoming>, Option<String>) {
    let list = v["messages"].as_array().map(|a| a.iter().filter_map(store::incoming).collect()).unwrap_or_default();
    let next = v["response_metadata"]["next_cursor"].as_str().filter(|c| !c.is_empty() && v["has_more"] == true).map(str::to_string);
    (list, next)
}

async fn history(state: &AppState, token: &str, channel: &str, oldest: &str, cursor: Option<&str>) -> std::result::Result<Value, api::Fail> {
    // "latest" makes Slack hand back the newest first; a day ahead forgives a wrong clock on either side.
    let latest = store::ts_at(time::now_utc().timestamp() + 86_400, 0);
    let mut q = vec![("channel", channel), ("oldest", oldest), ("latest", latest.as_str()), ("limit", PAGE), ("include_all_metadata", "true")];
    if let Some(c) = cursor {
        q.push(("cursor", c));
    }
    api::get(state, token, "conversations.history", &q).await
}

async fn replies(state: &AppState, token: &str, channel: &str, parent: &str, ring: bool) -> std::result::Result<(), api::Fail> {
    let v = api::get(state, token, "conversations.replies", &[("channel", channel), ("ts", parent), ("limit", "200"), ("include_all_metadata", "true")]).await?;
    let list: Vec<Incoming> = v["messages"].as_array().map(|a| a.iter().filter_map(store::incoming).filter(|m| m.ts != parent).collect()).unwrap_or_default();
    keep(state, token, channel, list, ring).await.map_err(|_| api::Fail::Unknown)?;
    Ok(())
}

/// Reads one page into the store, with the threads under it.
async fn take(state: &AppState, token: &str, channel: &str, list: Vec<Incoming>, ring: bool) -> std::result::Result<(), api::Fail> {
    let parents: Vec<(String, String)> = list.iter().filter(|m| m.reply_count > 0).filter_map(|m| m.latest_reply.clone().map(|l| (m.ts.clone(), l))).collect();
    keep(state, token, channel, list, ring).await.map_err(|_| api::Fail::Unknown)?;
    for (parent, latest) in parents {
        let ch = channel.to_string();
        let have = state
            .db
            .call(move |c| Ok(c.query_row("SELECT 1 FROM sl_messages WHERE channel = ?1 AND ts = ?2", params![ch, latest], |_| Ok(())).optional()?.is_some()))
            .await
            .unwrap_or(false);
        if !have {
            replies(state, token, channel, &parent, ring).await?;
        }
    }
    Ok(())
}

async fn update(state: &AppState, channel: &str, sql: &'static str, values: Vec<Option<String>>) -> Result<()> {
    let ch = channel.to_string();
    state
        .db
        .call(move |c| {
            let mut all: Vec<Option<String>> = vec![Some(ch)];
            all.extend(values);
            c.execute(sql, rusqlite::params_from_iter(all))?;
            Ok(())
        })
        .await
}

/// Messages we hold inside the newest page's time range that Slack no longer has were deleted while we were away.
async fn forget_missing(state: &AppState, channel: &str, list: &[Incoming]) -> Result<()> {
    let Some(low) = list.iter().map(|m| m.ts.clone()).min() else { return Ok(()) };
    let high = list.iter().map(|m| m.ts.clone()).max().unwrap_or_default();
    let have: Vec<String> = list.iter().map(|m| m.ts.clone()).collect();
    let ch = channel.to_string();
    let gone = state
        .db
        .tx(move |c| {
            let mut st = c.prepare(
                "SELECT id, ts FROM sl_messages WHERE channel = ?1 AND ts >= ?2 AND ts <= ?3 AND thread_ts IS NULL
                   AND deleted_at IS NULL AND status = 'ok'",
            )?;
            let rows = st.query_map(params![ch, low, high], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            let gone: Vec<(String, String)> = rows.into_iter().filter(|r| !have.contains(&r.1)).collect();
            for (_, ts) in &gone {
                store::delete_ts(c, &ch, ts)?;
            }
            Ok(gone)
        })
        .await?;
    for (id, _) in gone {
        ping(state, channel, &id, false);
    }
    Ok(())
}

/// Catches one channel up. `deep` also looks again at the newest page and recent threads (edits and deletions made
/// while the app was closed).
async fn channel(state: &AppState, token: &str, ch: &Channel, deep: bool) -> std::result::Result<(), api::Fail> {
    let db = |_| api::Fail::Unknown;
    let month_ago = store::ts_at(time::now_utc().timestamp() - HISTORY_DAYS * 86_400, 0);
    let first = ch.synced_at.is_none();
    let mut cursor = ch.backfill_cursor.clone();
    let mut oldest = ch.backfill_oldest.clone().unwrap_or_else(|| month_ago.clone());
    // An unfinished backfill goes first, so a second gap never overwrites it.
    if cursor.is_none() {
        oldest = match (&ch.last_ts, first) {
            (Some(ts), false) => ts.clone(),
            _ => month_ago.clone(),
        };
        let v = history(state, token, &ch.id, &oldest, None).await?;
        let (list, next) = read_page(&v);
        let newest = list.iter().map(|m| m.ts.clone()).max();
        take(state, token, &ch.id, list, !first).await?;
        cursor = next;
        let last = newest.clone().max(ch.last_ts.clone());
        update(
            state,
            &ch.id,
            "UPDATE sl_channels SET last_ts = ?2, synced_at = ?3, backfill_cursor = ?4, backfill_oldest = ?5, error = NULL WHERE id = ?1",
            vec![last.clone(), Some(time::now()), cursor.clone(), cursor.as_ref().map(|_| oldest.clone())],
        )
        .await
        .map_err(db)?;
        if first {
            // Nothing from before the channel was picked counts as unread.
            update(state, &ch.id, "UPDATE sl_channels SET picked_ts = ?2 WHERE id = ?1", vec![Some(last.unwrap_or_else(|| "0".into()))]).await.map_err(db)?;
        }
    }
    let mut pages = 0;
    while let Some(c) = cursor.clone() {
        if pages >= PAGES_PER_ROUND {
            runtime::of(state).kick.notify_one();
            break;
        }
        pages += 1;
        let v = history(state, token, &ch.id, &oldest, Some(&c)).await?;
        let (list, next) = read_page(&v);
        // Older pages are history: no bells for them.
        take(state, token, &ch.id, list, false).await?;
        cursor = next;
        update(state, &ch.id, "UPDATE sl_channels SET backfill_cursor = ?2, backfill_oldest = ?3 WHERE id = ?1", vec![cursor.clone(), cursor.as_ref().map(|_| oldest.clone())])
            .await
            .map_err(db)?;
    }
    if deep && !first {
        let v = history(state, token, &ch.id, &month_ago, None).await?;
        let (list, _) = read_page(&v);
        forget_missing(state, &ch.id, &list).await.map_err(db)?;
        // Every parent with replies on the newest page, so a late reply to an older message is found.
        let parents: Vec<String> = list.iter().filter(|m| m.reply_count > 0).take(20).map(|m| m.ts.clone()).collect();
        keep(state, token, &ch.id, list, true).await.map_err(db)?;
        for p in parents {
            replies(state, token, &ch.id, &p, false).await?;
        }
    }
    Ok(())
}

/// Catches every picked channel up.
pub async fn run(state: &AppState, deep: bool) -> Result<()> {
    let rt = runtime::of(state);
    let _one = rt.syncing.lock().await;
    if crate::practice(state).await? {
        return Ok(());
    }
    let Some(keys) = conn::keys(state).await? else { return Ok(()) };
    let list = state.db.call(|c| store::channels(c, false)).await?;
    for ch in list {
        match channel(state, &keys.bot, &ch, deep).await {
            Ok(()) => {}
            Err(api::Fail::Refused(code)) => {
                let words = api::words(&code);
                if matches!(code.as_str(), "invalid_auth" | "token_revoked" | "account_inactive" | "token_expired") {
                    conn::set_problem(state, Some(&words)).await?;
                    break;
                }
                update(state, &ch.id, "UPDATE sl_channels SET error = ?2 WHERE id = ?1", vec![Some(words)]).await?;
            }
            // Busy or offline: the next round tries again.
            Err(_) => break,
        }
    }
    Ok(())
}

/// The quiet loop: a look every half minute while the live connection is down, every five minutes while it is up, and
/// at once when something asks.
pub fn spawn(state: AppState) {
    tokio::spawn(async move {
        let rt = runtime::of(&state);
        let mut deep = true;
        loop {
            if let Err(e) = run(&state, deep).await {
                tracing::warn!("reading Slack failed: {}", e.reason());
            }
            let wait = Duration::from_secs(if rt.is_live() { 300 } else { 30 });
            tokio::select! {
                _ = hq_core::app::stopped(&state) => break,
                _ = tokio::time::sleep(wait) => deep = false,
                // A new connection or channel: look again, thoroughly.
                _ = rt.kick.notified() => deep = true,
            }
            // Several kicks in a row become one round.
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    });
}
