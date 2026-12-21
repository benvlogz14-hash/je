//! The weekly summary for the candidate: numbers the app counts itself, written up in plain words.
//!
//! Claude only rewords the numbers it is given; the code then checks that every number in the text is one of them
//! and falls back to a plain summary written in code when it is not (or when Claude is not connected).

use chrono::{Datelike, Duration, Weekday};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;
use hq_core::services::AiTier;

use crate::answers::facts;
use crate::client::{self, Call};
use crate::drafts::clean;

/// What the summary is written from. Totals only, never a donor's name.
#[derive(Clone, Debug, Serialize, Default, PartialEq)]
pub struct Numbers {
    pub from: String,
    pub to: String,
    pub raised_cents: i64,
    pub gifts: i64,
    pub new_donors: i64,
    pub prev_raised_cents: i64,
    pub messages_in: i64,
    pub new_people: i64,
    pub open_conversations: i64,
    pub assistant_replies: i64,
    pub open_questions: i64,
    pub tasks_done: i64,
    pub tasks_open: i64,
    pub approvals_waiting: i64,
    pub events_next_week: i64,
    pub next_events: Vec<String>,
    pub days_to_election: Option<i64>,
}

/// The week that just ended (seven local days up to yesterday).
pub async fn compute(state: &AppState, today: chrono::NaiveDate) -> Result<Numbers> {
    let tz = time::tz(state);
    let from = today - Duration::days(7);
    let to = today - Duration::days(1);
    let prev_from = from - Duration::days(7);
    let (a, b) = time::range_bounds_utc(&from.to_string(), &to.to_string(), tz)?;
    let (pa, pb) = time::range_bounds_utc(&prev_from.to_string(), &(from - Duration::days(1)).to_string(), tz)?;
    let (na, nb) = time::range_bounds_utc(&today.to_string(), &(today + Duration::days(6)).to_string(), tz)?;
    let campaign = Campaign::load(state).await?;
    let days = campaign.days_to_election(today);
    let (f, t) = (from.to_string(), to.to_string());
    let mut n = state
        .db
        .call(move |c| {
            let one = |sql: &str, p: &[&dyn rusqlite::ToSql]| -> Result<i64> { Ok(c.query_row(sql, p, |r| r.get::<_, i64>(0))?) };
            let raised = one(
                "SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0) FROM ab_contributions WHERE paid_at >= ?1 AND paid_at < ?2",
                &[&a, &b],
            )?;
            let gifts = one("SELECT COUNT(*) FROM ab_contributions WHERE paid_at >= ?1 AND paid_at < ?2 AND status <> 'refunded'", &[&a, &b])?;
            let new_donors = one(
                "SELECT COUNT(*) FROM (SELECT donor_id, MIN(paid_at) AS first FROM ab_contributions WHERE donor_id IS NOT NULL GROUP BY donor_id)
                 WHERE first >= ?1 AND first < ?2",
                &[&a, &b],
            )?;
            let prev = one(
                "SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0) FROM ab_contributions WHERE paid_at >= ?1 AND paid_at < ?2",
                &[&pa, &pb],
            )?;
            let messages_in = one("SELECT COUNT(*) FROM msg_messages WHERE direction = 'in' AND at >= ?1 AND at < ?2", &[&a, &b])?;
            let new_people = one("SELECT COUNT(*) FROM msg_contacts WHERE first_seen_at >= ?1 AND first_seen_at < ?2", &[&a, &b])?;
            let open_conversations = one("SELECT COUNT(*) FROM msg_contacts WHERE status = 'open'", &[])?;
            let assistant_replies = one(
                "SELECT COUNT(*) FROM ai_usage WHERE feature = 'dm_reply' AND ok = 1 AND at >= ?1 AND at < ?2",
                &[&a, &b],
            )?;
            let open_questions = one("SELECT COUNT(*) FROM kb_gaps WHERE resolved_at IS NULL", &[])?;
            let tasks_done = one("SELECT COUNT(*) FROM tasks WHERE status = 'done' AND done_at >= ?1 AND done_at < ?2", &[&a, &b])?;
            let tasks_open = one("SELECT COUNT(*) FROM tasks WHERE status <> 'done'", &[])?;
            let approvals_waiting = one("SELECT COUNT(*) FROM approvals WHERE status = 'pending'", &[])?;
            let events = one(
                "SELECT COUNT(*) FROM sch_events WHERE start_at >= ?1 AND start_at < ?2 AND status IN ('confirmed','tentative')",
                &[&na, &nb],
            )?;
            let mut st = c.prepare(
                "SELECT title FROM sch_events WHERE start_at >= ?1 AND start_at < ?2 AND status = 'confirmed' AND private = 0
                 ORDER BY start_at LIMIT 3",
            )?;
            let next_events =
                st.query_map(params![na, nb], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(Numbers {
                from: f,
                to: t,
                raised_cents: raised,
                gifts,
                new_donors,
                prev_raised_cents: prev,
                messages_in,
                new_people,
                open_conversations,
                assistant_replies,
                open_questions,
                tasks_done,
                tasks_open,
                approvals_waiting,
                events_next_week: events,
                next_events,
                days_to_election: None,
            })
        })
        .await?;
    n.days_to_election = days.filter(|d| *d >= 0);
    Ok(n)
}

fn plural(n: i64, one: &str, many: &str) -> String {
    if n == 1 {
        format!("1 {one}")
    } else {
        format!("{} {many}", n)
    }
}

/// The facts as lines, which is also what Claude is given.
pub fn lines(n: &Numbers) -> Vec<String> {
    let mut v = vec![
        format!("Raised this week: {} from {}", money::fmt_whole(n.raised_cents), plural(n.gifts, "gift", "gifts")),
        format!("Raised the week before: {}", money::fmt_whole(n.prev_raised_cents)),
        format!("New donors this week: {}", n.new_donors),
        format!("Messages from supporters this week: {}", n.messages_in),
        format!("New people who messaged us this week: {}", n.new_people),
        format!("Replies the assistant sent from approved answers this week: {}", n.assistant_replies),
        format!("Conversations waiting for the team now: {}", n.open_conversations),
        format!("Questions the assistant could not answer, waiting for an approved answer: {}", n.open_questions),
        format!("Team tasks finished this week: {}, still open: {}", n.tasks_done, n.tasks_open),
        format!("Things waiting for a yes: {}", n.approvals_waiting),
        format!("Events on the schedule in the next 7 days: {}", n.events_next_week),
    ];
    if !n.next_events.is_empty() {
        v.push(format!("Coming up: {}", n.next_events.join("; ")));
    }
    if let Some(d) = n.days_to_election {
        v.push(format!("Days until the election: {d}"));
    }
    v
}

/// The summary written in code, used without Claude or when Claude's wording does not check out.
pub fn plain(n: &Numbers) -> String {
    let mut s = Vec::new();
    let change = if n.prev_raised_cents > 0 && n.raised_cents > n.prev_raised_cents {
        format!(", up from {} the week before", money::fmt_whole(n.prev_raised_cents))
    } else if n.prev_raised_cents > 0 && n.raised_cents < n.prev_raised_cents {
        format!(", down from {} the week before", money::fmt_whole(n.prev_raised_cents))
    } else {
        String::new()
    };
    s.push(format!("This week you raised {} from {}{change}.", money::fmt_whole(n.raised_cents), plural(n.gifts, "gift", "gifts")));
    if n.new_donors > 0 {
        s.push(format!("{} gave for the first time.", plural(n.new_donors, "new donor", "new donors")));
    }
    s.push(format!(
        "Supporters sent {}, and {} reached out for the first time.",
        plural(n.messages_in, "message", "messages"),
        plural(n.new_people, "new person", "new people")
    ));
    if n.assistant_replies > 0 {
        s.push(format!("The assistant answered {} from your approved answers.", plural(n.assistant_replies, "question", "questions")));
    }
    if n.open_questions > 0 {
        s.push(format!("{} still need an approved answer.", plural(n.open_questions, "question", "questions")));
    }
    if n.approvals_waiting > 0 {
        s.push(format!("{} waiting for your yes.", plural(n.approvals_waiting, "thing is", "things are")));
    }
    if n.events_next_week > 0 {
        let mut e = format!("You have {} on the schedule in the next 7 days", plural(n.events_next_week, "event", "events"));
        if !n.next_events.is_empty() {
            e.push_str(&format!(", starting with {}", n.next_events.join(", ")));
        }
        e.push('.');
        s.push(e);
    }
    if let Some(d) = n.days_to_election {
        s.push(format!("{} to go until the election.", plural(d, "day", "days")));
    }
    s.join(" ")
}

/// True when every number in `text` appears in the facts.
pub fn numbers_check(text: &str, n: &Numbers) -> bool {
    let allowed = facts(&lines(n).join("\n"));
    facts(text).into_iter().filter(|f| f.starts_with("num:")).all(|f| allowed.contains(&f) || f == "num:7")
}

/// Writes the summary (Claude when connected and within budget, else the plain one) and keeps it.
pub async fn write(state: &AppState, by: Option<&User>) -> Result<Value> {
    let tz = time::tz(state);
    let today = time::local_date(time::now_utc(), tz);
    let today = chrono::NaiveDate::parse_from_str(&today, "%Y-%m-%d").map_err(|_| bad("Bad date."))?;
    write_for(state, by, today).await
}

/// Writes the summary for the week before `today` (campaign dates).
pub async fn write_for(state: &AppState, by: Option<&User>, today: chrono::NaiveDate) -> Result<Value> {
    let n = compute(state, today).await?;
    let mut text = plain(&n);
    let mut how = "plain";
    let campaign = Campaign::load(state).await?;
    if state.secrets.has(client::SECRET_KEY).await? {
        let first = if campaign.candidate_first_name.trim().is_empty() { "the candidate".to_string() } else { campaign.candidate_first_name.clone() };
        let system = format!(
            "You write a short weekly note for {first}, a political candidate who is busy and not technical. \
             Use only the facts given, exactly as given: never add, round, estimate or work out a number, and never guess why something happened. \
             Five to seven short sentences, warm and direct, plain words, no em dashes, no headings or lists. Start with the money. Speak to them as you."
        );
        let msg = format!("The facts for the week of {} to {}:\n- {}", n.from, n.to, lines(&n).join("\n- "));
        match client::call(
            state,
            Call {
                feature: "summary".into(),
                tier: AiTier::Smart,
                system,
                messages: vec![("user".into(), msg)],
                max_tokens: 900,
                user_id: by.map(|u| u.id.clone()),
                ..Default::default()
            },
        )
        .await
        {
            Ok(a) if !a.refused && !a.text.trim().is_empty() && numbers_check(&a.text, &n) => {
                text = clean(&a.text);
                how = "claude";
            }
            Ok(_) => tracing::info!("the weekly summary used the plain wording (Claude's did not check out)"),
            Err(e) => tracing::info!(reason = %e.reason(), "the weekly summary used the plain wording"),
        }
    }
    let week = week_key(today);
    let out = json!({ "week": week, "from": n.from, "to": n.to, "at": time::now(), "text": text, "written_by": how, "numbers": n });
    state.settings.set("ai.summary", &out, by.map(|u| u.id.as_str())).await?;
    state.bus.publish("ai.summary.changed", json!({ "week": week }));
    Ok(out)
}

pub fn week_key(d: chrono::NaiveDate) -> String {
    let w = d.iso_week();
    format!("{}-W{:02}", w.year(), w.week())
}

/// The hourly job: on Monday from 8 a.m. (campaign time), once a week, write it and ring the candidate's bell.
pub async fn weekly_tick(state: &AppState, now: chrono::DateTime<chrono::Utc>) -> Result<bool> {
    let tz = time::tz(state);
    let local = now.with_timezone(&tz);
    if local.weekday() != Weekday::Mon || chrono::Timelike::hour(&local) < 8 {
        return Ok(false);
    }
    let on: bool = state.settings.get_or("ai.weekly_summary", true).await?;
    if !on {
        return Ok(false);
    }
    let week = week_key(local.date_naive());
    let last: Option<Value> = state.settings.get("ai.summary").await?;
    if last.as_ref().and_then(|v| v["week"].as_str()) == Some(week.as_str()) {
        return Ok(false);
    }
    write_for(state, None, local.date_naive()).await?;
    let mut n = Notice::new(To::Role(Role::Candidate), "team", "Your weekly summary is ready");
    n.body = Some("How the campaign did last week, in a few sentences.".into());
    n.route = Some("/automations/answers".into());
    notify::send(state, n).await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Numbers {
        Numbers {
            raised_cents: 482_500,
            gifts: 61,
            new_donors: 14,
            prev_raised_cents: 390_000,
            messages_in: 230,
            new_people: 41,
            open_questions: 3,
            events_next_week: 2,
            next_events: vec!["Town hall".into()],
            days_to_election: Some(120),
            ..Default::default()
        }
    }

    #[test]
    fn plain_summary_uses_only_the_numbers() {
        let n = sample();
        let s = plain(&n);
        assert!(s.contains("$4,825"));
        assert!(s.contains("up from $3,900"));
        assert!(numbers_check(&s, &n), "{s}");
        assert!(!s.contains('\u{2014}'));
    }

    #[test]
    fn invented_numbers_fail_the_check() {
        let n = sample();
        assert!(!numbers_check("You raised $9,999 this week.", &n));
        assert!(numbers_check("You raised $4,825 from 61 gifts.", &n));
    }
}
