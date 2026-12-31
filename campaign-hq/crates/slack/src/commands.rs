//! `/hq` and @Campaign HQ in Slack. The person is found by the email Slack verified; someone with no active Campaign
//! HQ account gets a polite no and nothing else. Answers carry counts and amounts, never a donor's name or contact
//! details, never private messages, and nothing can be approved or sent from here.

use hq_core::auth::{self, User};
use hq_core::chrono::{Datelike, Duration as Days, NaiveDate};
use hq_core::money;
use hq_core::prelude::*;
use hq_core::tasks::{self, NewTask};

use crate::{api, conn, store, text};

pub const HELP: &str = "Here is what you can ask:\n\
• `/hq today` today's schedule\n\
• `/hq raised` money raised this week\n\
• `/hq calls` call time done this week\n\
• `/hq task Order yard signs` adds a to-do for you\n\
• `/hq help` this list\n\
To approve or send anything, open Campaign HQ.";

const REFUSED: &str = "Sorry, I can only answer people on the campaign's Campaign HQ team. Ask the campaign manager to invite you with the same email you use in Slack.";

/// The Campaign HQ person behind a Slack account, asked fresh every time.
async fn who(state: &AppState, slack_user: &str) -> Result<Option<User>> {
    if !store::slack_id(slack_user) {
        return Ok(None);
    }
    let Some(keys) = conn::keys(state).await? else { return Ok(None) };
    let ws = conn::workspace(state).await?;
    let Ok(v) = api::get(state, &keys.bot, "users.info", &[("user", slack_user)]).await else { return Ok(None) };
    let u = &v["user"];
    let outsider = u["is_bot"] == true
        || u["deleted"] == true
        || u["is_restricted"] == true
        || u["is_ultra_restricted"] == true
        || u["is_stranger"] == true
        || u["team_id"].as_str() != Some(ws.team_id.as_str());
    let email = u["profile"]["email"].as_str().unwrap_or("").trim().to_lowercase();
    if outsider || email.is_empty() {
        return Ok(None);
    }
    crate::sync::remember(state, u).await?;
    state
        .db
        .call(move |c| {
            let id: Option<String> = c.query_row("SELECT id FROM users WHERE lower(email) = ?1 AND disabled_at IS NULL", [&email], |r| r.get(0)).optional()?;
            Ok(match id {
                Some(i) => auth::get_user(c, &i)?,
                None => None,
            })
        })
        .await
}

fn clock(at: &str, tz: hq_core::chrono_tz::Tz) -> String {
    time::parse(at).map(|t| t.with_timezone(&tz).format("%-I:%M %P").to_string()).unwrap_or_default()
}

pub fn today(state: &AppState) -> NaiveDate {
    time::now_utc().with_timezone(&state.settings.tz()).date_naive()
}

/// Today's schedule as lines. `private_too` shows the details of private events (only ever to someone who may see
/// them, and never in a channel). Events about donors never name them.
pub async fn schedule_lines(state: &AppState, private_too: bool) -> Result<Vec<String>> {
    let tz = state.settings.tz();
    let day = today(state);
    let (from, to) = time::day_bounds_utc(day, tz);
    let (from, to) = (time::fmt(from), time::fmt(to));
    let date = day.format("%Y-%m-%d").to_string();
    let rows = state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT title, start_at, end_at, all_day, location, private, status, ref_type FROM sch_events
                 WHERE deleted_at IS NULL AND status IN ('confirmed','tentative')
                   AND ((all_day = 0 AND start_at < ?2 AND end_at > ?1) OR (all_day = 1 AND start_date <= ?3 AND end_date >= ?3))
                 ORDER BY all_day DESC, start_at LIMIT 30",
                params![from, to, date],
            )
        })
        .await?;
    Ok(rows
        .iter()
        .map(|e| {
            let hidden = e["private"].as_i64() == Some(1) || e["private"] == true;
            let title = match e["ref_type"].as_str() {
                _ if hidden && !private_too => "Busy".to_string(),
                Some("pledge" | "call_item") => "Call a donor".to_string(),
                Some("conversation") => "Follow up with a supporter".to_string(),
                _ => e["title"].as_str().unwrap_or("").chars().take(100).collect(),
            };
            let all_day = e["all_day"].as_i64() == Some(1) || e["all_day"] == true;
            let when = if all_day { "All day".to_string() } else { clock(e["start_at"].as_str().unwrap_or(""), tz) };
            let place = e["location"].as_str().filter(|p| !p.is_empty() && !(hidden && !private_too)).map(|p| format!(" ({})", p.chars().take(80).collect::<String>()));
            let unsure = if e["status"] == "tentative" { " (not confirmed)" } else { "" };
            format!("• {when}  {}{}{unsure}", text::escape(&title), place.map(|p| text::escape(&p)).unwrap_or_default())
        })
        .collect())
}

fn week_start(d: NaiveDate) -> NaiveDate {
    d - Days::days(d.weekday().num_days_from_monday() as i64)
}

async fn raised(state: &AppState) -> Result<String> {
    let tz = state.settings.tz();
    let day = today(state);
    let from = week_start(day);
    let t = state
        .db
        .call(move |c| {
            let all = hq_fundraising::raised::load(c, from, day, tz)?;
            Ok(hq_fundraising::raised::totals(&all, from, day))
        })
        .await?;
    Ok(format!("Raised this week (since Monday): {}.", money::fmt(t.raised)))
}

async fn calls(state: &AppState) -> Result<String> {
    let tz = state.settings.tz();
    let day = today(state);
    let from = time::fmt(time::day_bounds_utc(week_start(day), tz).0);
    let to = time::fmt(time::day_bounds_utc(week_start(day) + Days::days(6), tz).1);
    let now = time::now();
    let (blocks, done, made) = state
        .db
        .call(move |c| {
            let blocks: i64 = c.query_row(
                "SELECT COUNT(*) FROM sch_events WHERE type_key = 'call_time' AND status = 'confirmed' AND all_day = 0 AND ref_type IS NULL
                   AND deleted_at IS NULL AND start_at >= ?1 AND start_at < ?2 AND end_at <= ?3",
                params![from, to, now],
                |r| r.get(0),
            )?;
            let (done, made): (i64, i64) = c.query_row(
                "SELECT COUNT(*), COALESCE(SUM(calls), 0) FROM sch_call_sessions WHERE finished_at >= ?1 AND finished_at < ?2",
                params![from, to],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            Ok((blocks, done, made))
        })
        .await?;
    let s = |n: i64| if n == 1 { "" } else { "s" };
    Ok(format!("Call time this week: {made} call{} made, {done} session{} finished. {blocks} block{} on the schedule so far.", s(made), s(done), s(blocks)))
}

/// What `/hq <words>` says back to this person.
pub async fn answer(state: &AppState, user: &User, words: &str) -> Result<String> {
    let words = words.trim();
    let (verb, rest) = words.split_once(char::is_whitespace).unwrap_or((words, ""));
    Ok(match verb.to_lowercase().as_str() {
        "today" | "schedule" => {
            let private = matches!(user.role, Role::Owner | Role::Admin | Role::Candidate);
            let lines = schedule_lines(state, private).await?;
            if lines.is_empty() {
                "Nothing is on the schedule today.".into()
            } else {
                format!("Today's schedule:\n{}", lines.join("\n"))
            }
        }
        "raised" | "money" => {
            user.need(Perm::ViewMoney)?;
            raised(state).await?
        }
        "calls" => {
            user.need(Perm::UseTeam)?;
            calls(state).await?
        }
        "task" | "todo" => {
            user.need(Perm::UseTeam)?;
            let title: String = text::unescape(rest.trim()).chars().take(200).collect();
            if title.is_empty() {
                return Ok("Write what needs doing after the word task, like `/hq task Order yard signs`.".into());
            }
            tasks::create(
                state,
                NewTask { title: title.clone(), notes: Some("Added from Slack".into()), assignee_id: Some(user.id.clone()), due_date: None, ref_type: None, ref_id: None, created_by: Some(user.id.clone()) },
            )
            .await?;
            format!("Added to your to-dos: {}", text::escape(&title))
        }
        _ => HELP.into(),
    })
}

async fn reply(state: &AppState, slack_user: &str, words: &str) -> String {
    match who(state, slack_user).await {
        Ok(Some(user)) => match answer(state, &user, words).await {
            Ok(a) => a,
            Err(e) => text::escape(&e.reason()),
        },
        Ok(None) => REFUSED.into(),
        Err(_) => "Something went wrong. Please try again in a moment.".into(),
    }
}

/// A slash command's payload to the answer only that person sees.
pub async fn slash(state: &AppState, payload: &Value) -> String {
    let ws = conn::workspace(state).await.unwrap_or_default();
    if payload["command"] != "/hq" || payload["team_id"].as_str() != Some(ws.team_id.as_str()) {
        return REFUSED.into();
    }
    reply(state, payload["user_id"].as_str().unwrap_or(""), payload["text"].as_str().unwrap_or("")).await
}

/// `@Campaign HQ today`: answered privately, so amounts are not put in front of the whole channel.
pub async fn mention(state: &AppState, e: &Value) -> Result<()> {
    let Some(keys) = conn::keys(state).await? else { return Ok(()) };
    let (user, channel) = (e["user"].as_str().unwrap_or(""), e["channel"].as_str().unwrap_or(""));
    if !store::slack_id(user) || !store::slack_id(channel) || e["bot_id"].is_string() || e["subtype"].is_string() {
        return Ok(());
    }
    let ws = conn::workspace(state).await?;
    let text_in = e["text"].as_str().unwrap_or("");
    let words = text_in.split_once(&format!("<@{}>", ws.bot_user_id)).map(|x| x.1).unwrap_or("").trim().trim_start_matches([':', ',']);
    let answer = reply(state, user, words).await;
    let mut body = json!({ "channel": channel, "user": user, "text": answer });
    if let Some(t) = e["thread_ts"].as_str().filter(|t| store::good_ts(t)) {
        body["thread_ts"] = json!(t);
    }
    if let Err(f) = api::post(state, &keys.bot, "chat.postEphemeral", &body).await {
        tracing::warn!("could not answer a mention: {}", f.words());
    }
    Ok(())
}
