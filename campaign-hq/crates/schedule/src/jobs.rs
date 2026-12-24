//! Background work: reminders under the bell, reading other calendars by their iCal address.

use chrono::{Duration as CDuration, Utc};
use hq_core::prelude::*;

use crate::model::{self, EventRow};
use crate::routes;

pub fn register(r: &mut JobRegistry) {
    crate::requests::register(r);
    crate::google::register(r);
    crate::series::register(r);
    crate::routines::register(r);
    crate::rules::register(r);
    r.on("schedule.reminders", |state: AppState, _job: Job| async move { reminders(&state).await?; crate::calls::late(&state, time::now_utc()).await.map(|_| ()) });
    r.every("schedule.reminders", Duration::from_secs(60));
    r.on("schedule.ical.sync", |state: AppState, job: Job| async move {
        match job.payload["calendar_id"].as_str() {
            Some(id) => ical_sync(&state, id).await,
            None => ical_all(&state).await,
        }
    });
    r.on("schedule.ical.tick", |state: AppState, _job: Job| async move { ical_all(&state).await });
    r.every("schedule.ical.tick", Duration::from_secs(5 * 60));
}

async fn remember(state: &AppState, event_id: &str, kind: &str) -> Result<bool> {
    let (e, k) = (event_id.to_string(), kind.to_string());
    state
        .db
        .call(move |c| Ok(c.execute("INSERT OR IGNORE INTO sch_reminders (event_id, kind, at) VALUES (?1, ?2, ?3)", params![e, k, time::now()])? == 1))
        .await
}

fn who_for(e: &EventRow) -> Vec<notify::To> {
    // The candidate always; the staff lead and owner when set. Private events only reach the candidate and admins.
    let mut v = vec![notify::To::Role(Role::Candidate)];
    if !e.private {
        for id in [&e.staff_lead_id, &e.owner_id].into_iter().flatten() {
            v.push(notify::To::User(id.clone()));
        }
    }
    v
}

/// Bell notices: before events (and when to leave), key dates coming up, briefings missing the day before, and
/// requests waiting more than 3 days. Each is sent once (`sch_reminders`).
pub async fn reminders(state: &AppState) -> Result<()> {
    let s = model::settings(state).await?;
    let tz = routes::tz(state);
    let now = time::now_utc();
    let from = time::fmt(now - CDuration::minutes(5));
    let to = time::fmt(now + CDuration::days(15));
    let events = state.db.call(move |c| model::in_range(c, &from, &to, true)).await?;
    for e in &events {
        if e.busy || e.source != "hq" && e.source != "google" {
            continue;
        }
        let Some(start) = time::parse(&e.start_at) else { continue };
        let title = if e.private { "A private event".to_string() } else { format!("\u{201c}{}\u{201d}", e.title) };
        let local = start.with_timezone(&tz).format("%-I:%M %p").to_string();
        if e.status == "requested" {
            if let Some(created) = time::parse(&e.created_at) {
                if now - created > CDuration::days(3) && remember(state, &e.id, "waiting").await? {
                    let mut n = notify::Notice::new(notify::To::Role(Role::Candidate), "schedule", &format!("A request has waited 3 days: {}", e.title));
                    n.route = Some("/schedule/requests".into());
                    notify::send(state, n).await?;
                }
            }
            continue;
        }
        if !matches!(e.status.as_str(), "confirmed" | "tentative") {
            continue;
        }
        if let Some(kind) = &e.key_kind {
            for d in [14i64, 7, 3, 1] {
                let date = chrono::NaiveDate::parse_from_str(&e.start_date, "%Y-%m-%d").ok();
                let today = now.with_timezone(&tz).date_naive();
                if date.is_some_and(|dd| (dd - today).num_days() == d) && remember(state, &e.id, &format!("key{d}")).await? {
                    let mut n = notify::Notice::new(notify::To::Everyone, "schedule", &format!("{} in {} {}", e.title, d, if d == 1 { "day" } else { "days" }));
                    n.body = Some(format!("On {}.{}", e.start_date, e.source_url.as_ref().map(|u| format!(" Source: {u}")).unwrap_or_default()));
                    n.route = Some("/schedule".into());
                    n.tone = Some("rose".into());
                    let _ = kind;
                    notify::send(state, n).await?;
                }
            }
            continue;
        }
        if e.all_day {
            continue;
        }
        let before = e.reminder_minutes.unwrap_or(s.reminder_minutes);
        if before > 0 && start - now <= CDuration::minutes(before) && start > now && remember(state, &e.id, "start").await? {
            for to in who_for(e) {
                let mut n = notify::Notice::new(to, "schedule", &format!("{title} at {local}"));
                n.body = e.location.clone().filter(|_| !e.private);
                n.route = Some("/schedule".into());
                notify::send(state, n).await?;
            }
        }
        if let Some(leave) = model::leave_by(e, &s) {
            if leave - now <= CDuration::minutes(15) && leave > now - CDuration::minutes(5) && remember(state, &e.id, "leave").await? {
                let mut n = notify::Notice::new(notify::To::Role(Role::Candidate), "schedule", &format!("Leave by {} for {title}", leave.with_timezone(&tz).format("%-I:%M %p")));
                n.body = Some(format!("{} drive.", model::human_minutes(e.travel_before_min)));
                n.route = Some("/schedule".into());
                notify::send(state, n).await?;
            }
        }
        let needs_briefing = matches!(e.type_key.as_str(), "fundraiser" | "donor_meeting" | "forum" | "press" | "endorsement" | "community" | "meet_greet");
        let empty = e.briefing.as_object().is_none_or(|o| o.get("purpose").is_none() && o.get("run_of_show").is_none());
        if needs_briefing && empty && start - now <= CDuration::hours(24) && start > now && e.source == "hq" && remember(state, &e.id, "briefing").await? {
            let mut n = notify::Notice::new(notify::To::Role(Role::Admin), "schedule", &format!("No briefing yet for {title}"));
            n.body = Some(format!("It starts at {local}. Add what she needs to know."));
            n.route = Some("/schedule".into());
            notify::send(state, n).await?;
        }
    }
    let _ = Utc::now();
    Ok(())
}

async fn ical_all(state: &AppState) -> Result<()> {
    let ids: Vec<String> = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT id FROM sch_calendars WHERE provider = 'ical' AND shown = 1")?;
            let rows = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await?;
    for id in ids {
        if let Err(e) = ical_sync(state, &id).await {
            tracing::info!("schedule: calendar link {id} not read: {e}");
        }
    }
    Ok(())
}

/// Checks that an address answers with a calendar.
pub async fn try_ical(url: &str) -> Result<()> {
    let no = || invalid("We could not open that address. Copy it again from Google Calendar and check the internet connection.");
    let res = http::fetch_public(url).await.map_err(|_| no())?;
    if !res.status().is_success() {
        return Err(invalid("Google did not accept that address. Copy the Secret address in iCal format again (not the public one)."));
    }
    let bytes = http::read_capped(res, 8_000_000).await.map_err(|_| no())?.ok_or_else(|| invalid("That calendar is too big to read (over 8 MB)."))?;
    if !String::from_utf8_lossy(&bytes).contains("BEGIN:VCALENDAR") {
        return Err(invalid("That address did not send a calendar. Use the Secret address in iCal format. It ends in .ics."));
    }
    Ok(())
}

/// Reads one calendar link through the public-address guard.
pub async fn ical_sync(state: &AppState, cal_id: &str) -> Result<()> {
    let Some(url) = state.secrets.get(&format!("schedule.ical.{cal_id}")).await? else { return Ok(()) };
    let res = match http::fetch_public(&url).await {
        Ok(r) => r,
        Err(e) => {
            set_cal_error(state, cal_id, Some("Could not read this calendar link. Check that the address still works.")).await?;
            return Err(e);
        }
    };
    if !res.status().is_success() {
        set_cal_error(state, cal_id, Some("The calendar link answered with an error. It may have been reset; paste the new address.")).await?;
        return Ok(());
    }
    let Some(bytes) = http::read_capped(res, 8_000_000)
        .await
        .map_err(|_| upstream("The calendar link sent something that could not be read."))?
    else {
        set_cal_error(state, cal_id, Some("That calendar is too big to read (over 8 MB).")).await?;
        return Ok(());
    };
    let text = String::from_utf8_lossy(&bytes).into_owned();
    apply_ical(state, cal_id, &text).await?;
    Ok(())
}

async fn set_cal_error(state: &AppState, id: &str, msg: Option<&str>) -> Result<()> {
    let (id, msg) = (id.to_string(), msg.map(str::to_string));
    state.db.call(move |c| Ok(c.execute("UPDATE sch_calendars SET error = ?2 WHERE id = ?1", params![id, msg])?)).await?;
    Ok(())
}

/// Stores the occurrences of an iCal text (30 days back to a year ahead) as read-only events of that calendar.
pub async fn apply_ical(state: &AppState, cal_id: &str, text: &str) -> Result<usize> {
    let parsed = crate::ical::parse(text);
    if parsed.is_empty() && !text.contains("BEGIN:VCALENDAR") {
        set_cal_error(state, cal_id, Some("That address did not send a calendar. Use the secret address in iCal format (it ends in .ics).")).await?;
        return Ok(0);
    }
    let tz = routes::tz(state);
    let now = time::now_utc();
    let occ = crate::ical::occurrences(&parsed, tz, now - CDuration::days(30), now + CDuration::days(365));
    let cal = cal_id.to_string();
    let n = occ.len();
    state
        .db
        .tx(move |tx| {
            let mut keep = Vec::new();
            for o in occ.iter().take(5000) {
                let key: String = o.key.chars().take(300).collect();
                keep.push(key.clone());
                let mut e = model::by_external(tx, &cal, &key)?.unwrap_or_else(|| {
                    let mut e = routes::blank(None);
                    e.source = "ical".into();
                    e.calendar_id = Some(cal.clone());
                    e.read_only = true;
                    e.sync_state = "synced".into();
                    e.external_id = Some(key.clone());
                    e
                });
                e.title = o.title.chars().take(200).collect();
                e.location = o.location.clone().map(|s| s.chars().take(200).collect());
                e.notes = o.description.clone().map(|s| s.chars().take(5000).collect());
                e.all_day = o.all_day;
                e.start_at = time::fmt(o.start_at);
                e.end_at = time::fmt(o.end_at);
                e.start_date = o.start_date.to_string();
                e.end_date = o.end_date.to_string();
                e.status = if o.tentative { "tentative".into() } else { "confirmed".into() };
                e.private = o.private;
                e.type_key = crate::quick::guess_type(&e.title).unwrap_or("other").to_string();
                e.updated_at = time::now();
                model::save(tx, &e)?;
            }
            let mut st = tx.prepare("SELECT id, external_id FROM sch_events WHERE calendar_id = ?1 AND source = 'ical'")?;
            let rows = st.query_map([&cal], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            for (id, ext) in rows {
                if ext.is_none_or(|x| !keep.contains(&x)) {
                    tx.execute("DELETE FROM sch_events WHERE id = ?1", [id])?;
                }
            }
            tx.execute(
                "UPDATE sch_calendars SET last_sync_at = ?2, error = NULL, event_count = ?3 WHERE id = ?1",
                params![cal, time::now(), keep.len() as i64],
            )?;
            Ok(())
        })
        .await?;
    routes::changed(state, "");
    Ok(n)
}
