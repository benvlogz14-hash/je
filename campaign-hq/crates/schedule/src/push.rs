//! Putting things from other pages on the schedule: a to-do as a time block, a pledge or call-sheet person to call
//! back, an inbox conversation to follow up. [`push`] is the shared call (other modules and the automations use it);
//! `POST /api/schedule/push` is the button on those pages. The same thing pushed again moves its block instead of
//! adding a second one (`push_key`). Pushed items stay in Campaign HQ (they are not written to Google Calendar).

use chrono::{Duration as CDuration, NaiveDate};
use hq_core::prelude::*;

use crate::model::{self, EventRow};
use crate::routes;

/// One thing to put on the schedule.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Push {
    /// Dedupe key: the same key again moves the existing block (e.g. `task:tsk_1`, `pledge:plg_2`).
    pub key: String,
    pub title: String,
    pub date: String,
    /// HH:MM; None = all day.
    pub start_time: Option<String>,
    pub minutes: i64,
    pub type_key: Option<String>,
    pub tone: Option<String>,
    /// Whose schedule (None = the candidate's).
    pub for_user_id: Option<String>,
    pub notes: Option<String>,
    /// What it came from: task | pledge | call_item | conversation | automation | ...
    pub ref_type: String,
    pub ref_id: Option<String>,
    /// The page "Open" goes to, e.g. `/inbox/con_1`.
    pub ref_route: Option<String>,
    pub ref_label: Option<String>,
}

/// Puts it on the schedule, or moves the block already there for the same key. Returns the event and whether it
/// was new.
pub async fn push(state: &AppState, by: Option<&User>, p: Push) -> Result<(EventRow, bool)> {
    let tz = routes::tz(state);
    let date = time::parse_date(&p.date)?;
    let title = p.title.trim().chars().take(200).collect::<String>();
    if title.is_empty() {
        return Err(invalid("Please give it a name."));
    }
    if p.key.trim().is_empty() || p.key.len() > 200 {
        return Err(invalid("Missing what this came from."));
    }
    let tone = crate::series::clean_tone(p.tone.as_deref())?;
    let types = routes::type_minutes(state).await?;
    let type_key = p.type_key.clone().filter(|k| types.contains_key(k)).unwrap_or_else(|| "other".into());
    let key = p.key.clone();
    let existing = state
        .db
        .call(move |c| Ok(model::list_where(c, "push_key = ?1", [&key])?.pop()))
        .await?;
    let is_new = existing.as_ref().is_none_or(|e| e.deleted_at.is_some());
    let mut e = existing.unwrap_or_else(|| routes::blank(by));
    e.deleted_at = None;
    e.title = title;
    e.type_key = type_key;
    if e.notes.is_none() || is_new {
        e.notes = model::text(p.notes.as_deref(), 5000, "notes")?;
    }
    e.owner_id = p.for_user_id.clone();
    let t = match p.start_time.as_deref().filter(|s| !s.is_empty()) {
        Some(st) => {
            let a = model::parse_hm(st)?;
            let mins = p.minutes.clamp(5, 24 * 60);
            let end = date.and_time(a) + CDuration::minutes(mins);
            e.all_day = false;
            model::timed(date, a, end.date(), end.time(), tz)?
        }
        None => {
            e.all_day = true;
            model::all_day(date, date, tz)?
        }
    };
    (e.start_at, e.end_at, e.start_date, e.end_date) = t;
    e.updated_at = time::now();
    e.updated_by = by.map(|u| u.id.clone());
    let (e2, p2, u) = (e.clone(), p.clone(), by.cloned());
    state
        .db
        .tx(move |tx| {
            model::save(tx, &e2)?;
            tx.execute(
                "UPDATE sch_events SET push_key = ?2, ref_type = ?3, ref_id = ?4, ref_route = ?5, ref_label = ?6, tone = ?7, for_user_id = ?8 WHERE id = ?1",
                params![e2.id, p2.key, p2.ref_type, p2.ref_id, p2.ref_route, p2.ref_label, tone, p2.for_user_id],
            )?;
            model::note_change(tx, &e2.id, u.as_ref(), "hq", if is_new { "Put on the schedule" } else { "Moved" })?;
            Ok(())
        })
        .await?;
    routes::changed(state, &e.id);
    Ok((e, is_new))
}

#[derive(Deserialize)]
pub struct PushIn {
    /// task | pledge | call_item | conversation
    pub kind: String,
    pub id: String,
    pub date: Option<String>,
    pub start_time: Option<String>,
    pub minutes: Option<i64>,
    pub title: Option<String>,
    pub for_user_id: Option<String>,
}

/// The button on other pages: looks the thing up (as the person may see it) and pushes it.
pub async fn push_route(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PushIn>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let tz = routes::tz(&state);
    let today = time::parse_date(&time::today(tz))?;
    let id = b.id.clone();
    let (title, notes, route, label, type_key, due): (String, Option<String>, String, String, &str, Option<String>) = match b.kind.as_str() {
        "task" => {
            user.need(Perm::UseTeam)?;
            let row: Option<(String, Option<String>, Option<String>)> = state
                .db
                .call(move |c| Ok(c.query_row("SELECT title, notes, due_date FROM tasks WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?))
                .await?;
            let (t, n, due) = row.ok_or_else(|| not_found("to-do"))?;
            (t, n, "/team/tasks".into(), "Open the to-do".into(), "other", due)
        }
        "pledge" => {
            user.need(Perm::ViewDonors)?;
            let row: Option<(String, i64, Option<String>, Option<String>)> = state
                .db
                .call(move |c| Ok(c.query_row("SELECT name, amount_cents, due_date, donor_id FROM fr_pledges WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).optional()?))
                .await?;
            let (n, cents, due, donor) = row.ok_or_else(|| not_found("pledge"))?;
            let route = donor.map(|d| format!("/fundraising/donors/{d}")).unwrap_or_else(|| "/fundraising/calltime".into());
            (format!("Call {n} about their {} pledge", money(cents)), None, route, "Open the donor".into(), "call_time", due)
        }
        "call_item" => {
            user.need(Perm::UseCallTime)?;
            let row: Option<(String, String, Option<String>, Option<String>)> = state
                .db
                .call(move |c| Ok(c.query_row("SELECT name, sheet_id, follow_up_date, why FROM fr_call_items WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).optional()?))
                .await?;
            let (n, sheet, due, why) = row.ok_or_else(|| not_found("person on the call sheet"))?;
            (format!("Call back {n}"), why, format!("/fundraising/calltime/{sheet}"), "Open the call sheet".into(), "call_time", due)
        }
        "conversation" => {
            user.need(Perm::ViewInbox)?;
            let row: Option<(Option<String>, Option<String>)> = state
                .db
                .call(move |c| Ok(c.query_row("SELECT name, username FROM msg_contacts WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?))
                .await?;
            let (n, u) = row.ok_or_else(|| not_found("conversation"))?;
            let who = n.or(u.map(|u| format!("@{u}"))).unwrap_or_else(|| "this person".into());
            (format!("Follow up with {who}"), None, format!("/inbox/{}", b.id), "Open the conversation".into(), "other", None)
        }
        _ => return Err(invalid("Campaign HQ can put to-dos, pledges, call-sheet people and conversations on the schedule.")),
    };
    let date = match b.date.as_deref().filter(|d| !d.is_empty()) {
        Some(d) => d.to_string(),
        None => due.filter(|d| time::parse_date(d).is_ok_and(|x| x >= today)).unwrap_or_else(|| next_weekday(today).to_string()),
    };
    let start = b.start_time.clone().filter(|s| !s.is_empty()).or_else(|| Some("10:00".into()));
    let p = Push {
        key: format!("{}:{}", b.kind, b.id),
        title: b.title.clone().filter(|t| !t.trim().is_empty()).unwrap_or(title),
        date,
        start_time: start,
        minutes: b.minutes.unwrap_or(if b.kind == "task" { 60 } else { 15 }),
        type_key: Some(type_key.into()),
        tone: None,
        for_user_id: b.for_user_id.clone().filter(|s| !s.is_empty()),
        notes,
        ref_type: b.kind.clone(),
        ref_id: Some(b.id.clone()),
        ref_route: Some(route),
        ref_label: Some(label),
    };
    let (e, is_new) = push(&state, Some(&user), p).await?;
    audit::log(
        &state,
        Some(&user),
        "schedule.pushed",
        &format!("{} put \u{201c}{}\u{201d} on the schedule for {}", user.first_name(), e.title, e.start_date),
        Some(("event", &e.id)),
        json!({ "kind": b.kind }),
    )
    .await?;
    let v = routes::view_one(&state, &user, e).await?;
    Ok(Json(json!({ "event": v, "new": is_new })))
}

/// The next Monday to Friday after `d`.
pub fn next_weekday(d: NaiveDate) -> NaiveDate {
    use chrono::Datelike;
    let mut x = d + CDuration::days(1);
    while x.weekday().number_from_monday() > 5 {
        x += CDuration::days(1);
    }
    x
}

fn money(cents: i64) -> String {
    let d = cents / 100;
    let c = cents % 100;
    let mut s = d.to_string();
    let mut i = s.len() as i64 - 3;
    while i > 0 {
        s.insert(i as usize, ',');
        i -= 3;
    }
    if c == 0 { format!("${s}") } else { format!("${s}.{c:02}") }
}

/// Open to-dos for the side list on the week (drag one onto the grid to block time for it).
pub async fn todos(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    if !user.can(Perm::UseTeam) || !user.can(Perm::EditSchedule) {
        return Ok(Json(json!({ "items": [] })));
    }
    let items = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT t.id, t.title, t.due_date, t.assignee_id, u.name AS assignee_name,
                        (SELECT e.start_date FROM sch_events e WHERE e.push_key = 'task:' || t.id AND e.deleted_at IS NULL) AS scheduled_on
                   FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
                  WHERE t.status != 'done'
                  ORDER BY t.due_date IS NULL, t.due_date, t.created_at DESC LIMIT 40",
                [],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

/// Broadcasts set to go out in a range, for the calendar (read only; they open the broadcast).
pub async fn broadcasts(state: &AppState, user: &User, from: &str, to: &str) -> Result<Vec<Value>> {
    if !user.can(Perm::ViewInbox) {
        return Ok(Vec::new());
    }
    let (f, t) = (from.to_string(), to.to_string());
    state
        .db
        .call(move |c| {
            let exists: bool = c
                .query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bc_broadcasts'", [], |_| Ok(()))
                .optional()?
                .is_some();
            if !exists {
                return Ok(Vec::new());
            }
            db::rows(
                c,
                "SELECT id, name, status, scheduled_at, '/automations/broadcasts/' || id AS route FROM bc_broadcasts
                  WHERE status IN ('scheduled','needs_approval') AND scheduled_at >= ?1 AND scheduled_at < ?2 ORDER BY scheduled_at",
                params![f, t],
            )
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn money_and_weekdays() {
        assert_eq!(money(250000), "$2,500");
        assert_eq!(money(5050), "$50.50");
        let fri = NaiveDate::from_ymd_opt(2026, 12, 25).unwrap();
        assert_eq!(next_weekday(fri), NaiveDate::from_ymd_opt(2026, 12, 28).unwrap());
    }
}
