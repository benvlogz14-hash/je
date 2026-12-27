//! Call time: lists of people to call (built from donors by simple rules), one-tap outcomes, notes and follow-up
//! dates, promises tracked until the matching gift arrives, and dollars raised per hour on the phone.
//!
//! The clock: "Start calling" opens a session; every logged call keeps it going; ten quiet minutes close it at the
//! last call. A call logged without starting the clock counts as three minutes, so the hours are never zero.

use std::collections::HashMap;

use hq_core::chrono::{DateTime, NaiveDate, Utc};
use hq_core::prelude::*;

use crate::donors::donor_limits;
use crate::{full_name, nice_ask, today, ymd, Limits, Q};

const IDLE_MINUTES: i64 = 10;
const UNTIMED_CALL_MINUTES: i64 = 3;

pub const STATUSES: [&str; 8] = ["todo", "reached", "left_message", "no_answer", "pledged", "gave", "declined", "skip"];

fn need(user: &User) -> Result<()> {
    user.need(Perm::UseCallTime)?;
    user.need(Perm::ViewDonors)
}

fn nice_date(s: &str) -> String {
    time::parse(s)
        .map(|d| d.format("%b %-d, %Y").to_string())
        .or_else(|| NaiveDate::parse_from_str(&s.chars().take(10).collect::<String>(), "%Y-%m-%d").ok().map(|d| d.format("%b %-d, %Y").to_string()))
        .unwrap_or_default()
}

/// One person a rule suggests calling.
#[derive(Clone, Debug, Serialize)]
pub struct Suggestion {
    pub donor_id: String,
    pub name: String,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub why: String,
    pub ask_cents: i64,
    pub total_cents: i64,
}

pub const RULES: [(&str, &str); 5] = [
    ("lapsed", "Gave before, but not lately"),
    ("top", "Biggest past givers"),
    ("lapsed_monthly", "Monthly donors who stopped"),
    ("open_pledges", "Promised but not given yet"),
    ("can_give_more", "Can still give more"),
];

/// People a rule suggests, best first. Leaves out anyone marked do not contact and anyone who has given the most
/// the law allows.
pub fn suggest_for(c: &Connection, rule: &str, limit: i64, days: i64, now: DateTime<Utc>, l: &Limits) -> Result<Vec<Suggestion>> {
    let cutoff = time::fmt(now - hq_core::chrono::Duration::days(days));
    let base = "SELECT d.id, d.first_name, d.last_name, d.phone, d.email, d.total_cents, d.largest_cents, d.last_gift_at, d.gift_count
                FROM ab_donors d WHERE d.do_not_contact = 0 AND d.total_cents > 0";
    let (sql, p): (String, Vec<rusqlite::types::Value>) = match rule {
        "lapsed" => (format!("{base} AND d.last_gift_at < ?1 ORDER BY d.total_cents DESC, d.last_gift_at DESC LIMIT ?2"), vec![cutoff.clone().into(), (limit * 3).into()]),
        "top" => (format!("{base} ORDER BY d.total_cents DESC LIMIT ?1"), vec![(limit * 3).into()]),
        "lapsed_monthly" => (
            format!(
                "{base} AND d.recurring_active = 0 AND EXISTS (SELECT 1 FROM ab_recurring r WHERE r.donor_id = d.id AND r.status IN ('cancelled','lapsed'))
                 ORDER BY (SELECT MAX(r.amount_cents) FROM ab_recurring r WHERE r.donor_id = d.id) DESC LIMIT ?1"
            ),
            vec![(limit * 3).into()],
        ),
        "open_pledges" => (
            "SELECT d.id, d.first_name, d.last_name, d.phone, d.email, d.total_cents, d.largest_cents, d.last_gift_at, d.gift_count
             FROM ab_donors d WHERE d.do_not_contact = 0 AND EXISTS (SELECT 1 FROM fr_pledges p WHERE p.donor_id = d.id AND p.status = 'open')
             ORDER BY (SELECT SUM(p.amount_cents) FROM fr_pledges p WHERE p.donor_id = d.id AND p.status = 'open') DESC LIMIT ?1"
                .to_string(),
            vec![(limit * 3).into()],
        ),
        "can_give_more" => (format!("{base} AND d.total_cents < ?1 ORDER BY d.total_cents DESC LIMIT ?2"), vec![l.per_election_cents.into(), (limit * 3).into()]),
        _ => return Err(invalid("Please pick who to call from the list.")),
    };
    let rows = db::rows(c, &sql, rusqlite::params_from_iter(p.iter()))?;
    let mut out = Vec::new();
    for r in rows {
        if out.len() as i64 >= limit {
            break;
        }
        let id = r["id"].as_str().unwrap_or("").to_string();
        let lim = donor_limits(c, &id, l)?;
        let room = lim["can_still_give_cents"].as_i64().unwrap_or(0);
        if room <= 0 && rule != "open_pledges" {
            continue;
        }
        let total = r["total_cents"].as_i64().unwrap_or(0);
        let largest = r["largest_cents"].as_i64().unwrap_or(0);
        let last = r["last_gift_at"].as_str().unwrap_or("");
        let (why, ask) = match rule {
            "lapsed" => (format!("Gave {} in all. Last gift was {}.", money::fmt_whole(total), nice_date(last)), nice_ask(largest.max(2_500))),
            "top" => (
                format!("Has given {} over {}. Largest was {}.", money::fmt_whole(total), match r["gift_count"].as_i64().unwrap_or(0) { 1 => "1 gift".to_string(), n => format!("{n} gifts") }, money::fmt_whole(largest)),
                nice_ask(largest * 3 / 2),
            ),
            "lapsed_monthly" => {
                let (amt, ended): (i64, Option<String>) = c.query_row(
                    "SELECT amount_cents, COALESCE(cancelled_at, last_charge_at) FROM ab_recurring WHERE donor_id = ?1 AND status IN ('cancelled','lapsed')
                     ORDER BY COALESCE(cancelled_at, last_charge_at) DESC LIMIT 1",
                    params![id],
                    |x| Ok((x.get(0)?, x.get(1)?)),
                )?;
                (
                    format!("Gave {} a month until {}. Ask them to start again.", money::fmt_whole(amt), ended.as_deref().map(nice_date).unwrap_or_else(|| "recently".into())),
                    amt,
                )
            }
            "open_pledges" => {
                let (amt, at): (i64, String) = c.query_row(
                    "SELECT SUM(amount_cents), MIN(pledged_at) FROM fr_pledges WHERE donor_id = ?1 AND status = 'open'",
                    params![id],
                    |x| Ok((x.get(0)?, x.get(1)?)),
                )?;
                (format!("Promised {} on {}. The gift has not arrived yet.", money::fmt_whole(amt), nice_date(&at)), amt)
            }
            _ => (format!("Has given {}. Can still give {} this election.", money::fmt_whole(total), money::fmt_whole(room)), nice_ask(largest.max(2_500) * 2)),
        };
        let ask = if rule == "open_pledges" { ask } else { ask.min(room).max(0) };
        out.push(Suggestion {
            donor_id: id,
            name: full_name(r["first_name"].as_str(), r["last_name"].as_str()),
            phone: r["phone"].as_str().filter(|s| !s.trim().is_empty()).map(|s| s.to_string()),
            email: r["email"].as_str().map(|s| s.to_string()),
            why,
            ask_cents: ask,
            total_cents: total,
        });
    }
    // People with a phone number first, keeping the rule's order otherwise.
    out.sort_by_key(|s| s.phone.is_none());
    Ok(out)
}

/// `GET /api/fundraising/calltime/suggest?rule&limit&days`
pub async fn suggest(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    need(&user)?;
    let q = Q(q);
    let rule = q.get("rule").unwrap_or("lapsed").to_string();
    let limit = q.int("limit", "how many people")?.unwrap_or(25).clamp(1, 200);
    let days = q.int("days", "the number of days")?.unwrap_or(120).clamp(7, 3650);
    let l = Limits::load(&state).await?;
    let now = time::now_utc();
    let items = state.db.call(move |c| suggest_for(c, &rule, limit, days, now, &l)).await?;
    Ok(Json(json!({ "items": items, "rules": RULES.iter().map(|(id, label)| json!({ "id": id, "label": label })).collect::<Vec<_>>() })))
}

/// Hours on the phone for the sessions matching a WHERE fragment.
fn hours(c: &Connection, filter: &str, p: &[&dyn rusqlite::ToSql]) -> Result<f64> {
    let h: f64 = c.query_row(
        &format!("SELECT COALESCE(SUM((julianday(COALESCE(ended_at, last_at)) - julianday(started_at)) * 24.0), 0.0) FROM fr_call_sessions WHERE {filter}"),
        p,
        |r| r.get(0),
    )?;
    Ok(h.max(0.0))
}

/// Calls, conversations, promises, money that arrived and the hourly rates, for one sheet or for all.
pub fn stats_for(c: &Connection, sheet: Option<&str>) -> Result<Value> {
    let (calls, reached, pledged_n, pledged_cents, todo, total): (i64, i64, i64, i64, i64, i64) = c.query_row(
        "SELECT COALESCE(SUM(CASE WHEN status NOT IN ('todo','skip') THEN 1 ELSE 0 END),0),
                COALESCE(SUM(CASE WHEN status IN ('reached','pledged','gave','declined') THEN 1 ELSE 0 END),0),
                COALESCE(SUM(CASE WHEN status IN ('pledged','gave') THEN 1 ELSE 0 END),0),
                COALESCE(SUM(CASE WHEN status IN ('pledged','gave') THEN COALESCE(pledged_cents,0) ELSE 0 END),0),
                COALESCE(SUM(CASE WHEN status = 'todo' THEN 1 ELSE 0 END),0),
                COUNT(*)
         FROM fr_call_items i WHERE (?1 IS NULL OR i.sheet_id = ?1)
           AND i.sheet_id IN (SELECT id FROM fr_call_sheets WHERE ?1 IS NOT NULL OR archived = 0)",
        params![sheet],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
    )?;
    let src = match sheet {
        Some(s) => format!("call:{s}:%"),
        None => "call:%".to_string(),
    };
    let raised: i64 = db::one(
        c,
        "SELECT COALESCE(SUM(x.amount_cents),0) FROM fr_pledges p JOIN ab_contributions x ON x.lineitem_id = p.fulfilled_lineitem_id
         WHERE p.status = 'fulfilled' AND p.source LIKE ?1",
        params![src],
    )?;
    let h = match sheet {
        Some(s) => hours(c, "sheet_id = ?1", &[&s])?,
        None => hours(c, "1 = 1", &[])?,
    };
    let per = |v: i64| if h >= 0.05 { json!((v as f64 / h).round() as i64) } else { Value::Null };
    Ok(json!({
        "people": total, "left": todo, "calls": calls, "reached": reached, "pledges": pledged_n,
        "pledged_cents": pledged_cents, "raised_cents": raised, "hours": (h * 100.0).round() / 100.0,
        "raised_per_hour_cents": per(raised), "pledged_per_hour_cents": per(pledged_cents),
        "calls_per_hour": if h >= 0.05 { json!(((calls as f64 / h) * 10.0).round() / 10.0) } else { Value::Null },
        "connect_rate": if calls > 0 { json!(reached as f64 / calls as f64) } else { Value::Null },
    }))
}

/// `GET /api/fundraising/calltime`: sheets, overall numbers, open promises and follow-ups due.
pub async fn overview(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    match_pledges(&state).await?;
    let t = ymd(today(&state));
    let out = state
        .db
        .call(move |c| {
            let sheets = sheet_rows(c, false)?;
            let stats = stats_for(c, None)?;
            let (open_n, open_cents): (i64, i64) =
                c.query_row("SELECT COUNT(*), COALESCE(SUM(amount_cents),0) FROM fr_pledges WHERE status = 'open'", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
            let due = db::rows(
                c,
                "SELECT i.id, i.sheet_id, i.name, i.follow_up_date, i.notes, i.status, s.name AS sheet_name FROM fr_call_items i
                 JOIN fr_call_sheets s ON s.id = i.sheet_id
                 WHERE s.archived = 0 AND i.follow_up_date IS NOT NULL AND i.follow_up_date <= ?1 AND i.status NOT IN ('gave','declined','skip')
                 ORDER BY i.follow_up_date LIMIT 30",
                params![t],
            )?;
            Ok(json!({ "sheets": sheets, "stats": stats, "open_pledges": { "count": open_n, "cents": open_cents }, "follow_ups": due,
                       "rules": RULES.iter().map(|(id, label)| json!({ "id": id, "label": label })).collect::<Vec<_>>() }))
        })
        .await?;
    Ok(Json(out))
}

fn sheet_rows(c: &Connection, archived: bool) -> Result<Vec<Value>> {
    let rows = db::rows(
        c,
        "SELECT s.id, s.name, s.note, s.created_at, s.archived, s.created_by,
                (SELECT COUNT(*) FROM fr_call_items i WHERE i.sheet_id = s.id) AS people,
                (SELECT COUNT(*) FROM fr_call_items i WHERE i.sheet_id = s.id AND i.status = 'todo') AS left_count,
                (SELECT COALESCE(SUM(i.pledged_cents),0) FROM fr_call_items i WHERE i.sheet_id = s.id AND i.status IN ('pledged','gave')) AS pledged_cents,
                (SELECT COALESCE(SUM(i.ask_cents),0) FROM fr_call_items i WHERE i.sheet_id = s.id AND i.status = 'todo') AS asking_cents,
                (SELECT MAX(i.called_at) FROM fr_call_items i WHERE i.sheet_id = s.id) AS last_call_at
         FROM fr_call_sheets s WHERE s.archived = ?1 ORDER BY s.created_at DESC LIMIT 100",
        params![archived as i64],
    )?;
    Ok(rows
        .into_iter()
        .map(|mut r| {
            r["archived"] = json!(r["archived"].as_i64() == Some(1));
            r["left"] = r["left_count"].take();
            r.as_object_mut().map(|o| o.remove("left_count"));
            r
        })
        .collect())
}

/// `GET /api/fundraising/calltime/sheets?archived=1`
pub async fn sheets(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    need(&user)?;
    let archived = Q(q).flag("archived").unwrap_or(false);
    let items = state.db.call(move |c| sheet_rows(c, archived)).await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

#[derive(Deserialize)]
pub struct NewSheet {
    pub name: Option<String>,
    pub note: Option<String>,
    pub rule: Option<String>,
    pub limit: Option<i64>,
    pub days: Option<i64>,
    #[serde(default)]
    pub donor_ids: Vec<String>,
}

/// `POST /api/fundraising/calltime/sheets` with `{ name, note, rule, limit, days }` or `{ name, donor_ids }`
pub async fn create_sheet(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<NewSheet>) -> Result<Json<Value>> {
    need(&user)?;
    let rule = b.rule.clone().unwrap_or_else(|| if b.donor_ids.is_empty() { "lapsed".into() } else { "manual".into() });
    let label = RULES.iter().find(|(id, _)| *id == rule).map(|(_, l)| l.to_string());
    if rule != "manual" && label.is_none() {
        return Err(invalid("Please pick who to call from the list."));
    }
    let name = b.name.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| s.to_string()).unwrap_or_else(|| {
        let tz = time::tz(&state);
        let d = time::now_utc().with_timezone(&tz).format("%b %-d").to_string();
        format!("{} ({d})", label.clone().unwrap_or_else(|| "Call list".into()))
    });
    if name.chars().count() > 80 {
        return Err(invalid("Please keep the list's name under 80 characters."));
    }
    let note = b.note.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if note.as_ref().map(|n| n.chars().count() > 1000).unwrap_or(false) {
        return Err(invalid("Please keep the note under 1,000 characters."));
    }
    if b.donor_ids.len() > 500 {
        return Err(invalid("A call list can hold up to 500 people."));
    }
    let limit = b.limit.unwrap_or(25).clamp(1, 200);
    let days = b.days.unwrap_or(120).clamp(7, 3650);
    let l = Limits::load(&state).await?;
    let now = time::now_utc();
    let id = ids::new_id("cls");
    let (sid, by, nm, donor_ids) = (id.clone(), user.id.clone(), name.clone(), b.donor_ids.clone());
    let added = state
        .db
        .tx(move |tx| {
            let people: Vec<Suggestion> = if rule == "manual" {
                let mut v = Vec::new();
                for d in &donor_ids {
                    let r = db::row(tx, "SELECT id, first_name, last_name, phone, email, total_cents, largest_cents, do_not_contact FROM ab_donors WHERE id = ?1", params![d])?;
                    let Some(r) = r else { continue };
                    if r["do_not_contact"].as_i64() == Some(1) {
                        continue;
                    }
                    let lim = donor_limits(tx, d, &l)?;
                    let room = lim["can_still_give_cents"].as_i64().unwrap_or(0);
                    let total = r["total_cents"].as_i64().unwrap_or(0);
                    v.push(Suggestion {
                        donor_id: d.clone(),
                        name: full_name(r["first_name"].as_str(), r["last_name"].as_str()),
                        phone: r["phone"].as_str().filter(|s| !s.trim().is_empty()).map(|s| s.to_string()),
                        email: r["email"].as_str().map(|s| s.to_string()),
                        why: if total > 0 { format!("Has given {} so far.", money::fmt_whole(total)) } else { "Added by hand.".into() },
                        ask_cents: nice_ask(r["largest_cents"].as_i64().unwrap_or(0).max(2_500)).min(room.max(0)),
                        total_cents: total,
                    });
                }
                v
            } else {
                suggest_for(tx, &rule, limit, days, now, &l)?
            };
            tx.execute(
                "INSERT INTO fr_call_sheets (id, name, note, created_by, created_at) VALUES (?1,?2,?3,?4,?5)",
                params![sid, nm, note, by, time::now()],
            )?;
            for (i, p) in people.iter().enumerate() {
                tx.execute(
                    "INSERT INTO fr_call_items (id, sheet_id, donor_id, name, phone, email, why, ask_cents, sort) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    params![ids::new_id("cli"), sid, p.donor_id, p.name, p.phone, p.email, p.why, p.ask_cents, i as i64],
                )?;
            }
            Ok(people.len())
        })
        .await?;
    let summary = format!("{} made a call list: {} ({} people)", user.first_name(), name, added);
    audit::log(&state, Some(&user), "fundraising.calltime.sheet_created", &summary, Some(("call_sheet", &id)), json!({})).await?;
    state.bus.publish("fundraising.call.changed", json!({ "sheet_id": id }));
    Ok(Json(json!({ "id": id, "people": added })))
}

fn open_session(c: &Connection, sheet: &str, user: &str) -> Result<Option<(String, String)>> {
    Ok(c
        .query_row(
            "SELECT id, last_at FROM fr_call_sessions WHERE sheet_id = ?1 AND user_id = ?2 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1",
            params![sheet, user],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

/// `GET /api/fundraising/calltime/sheets/{id}`
pub async fn sheet(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    match_pledges(&state).await?;
    close_idle(&state, time::now_utc()).await?;
    let l = Limits::load(&state).await?;
    let uid = user.id.clone();
    let out = state
        .db
        .call(move |c| {
            let s = db::row(c, "SELECT id, name, note, created_at, archived, created_by FROM fr_call_sheets WHERE id = ?1", params![id])?
                .ok_or_else(|| not_found("call list"))?;
            let items = db::rows(
                c,
                "SELECT i.id, i.donor_id, i.name, i.phone, i.email, i.why, i.ask_cents, i.sort, i.status, i.pledged_cents, i.notes,
                        i.follow_up_date, i.called_at, d.city, d.state, d.employer, d.occupation, d.total_cents, d.gift_count,
                        d.last_gift_at, d.largest_cents, d.recurring_active, d.recurring_cents, d.notes AS donor_notes, d.do_not_contact,
                        (SELECT p.id FROM fr_pledges p WHERE p.source = 'call:' || i.sheet_id || ':' || i.id ORDER BY p.created_at DESC LIMIT 1) AS pledge_id,
                        (SELECT p.status FROM fr_pledges p WHERE p.source = 'call:' || i.sheet_id || ':' || i.id ORDER BY p.created_at DESC LIMIT 1) AS pledge_status,
                        (SELECT p.due_date FROM fr_pledges p WHERE p.source = 'call:' || i.sheet_id || ':' || i.id ORDER BY p.created_at DESC LIMIT 1) AS pledge_due
                 FROM fr_call_items i LEFT JOIN ab_donors d ON d.id = i.donor_id
                 WHERE i.sheet_id = ?1 ORDER BY i.sort, i.name",
                params![id],
            )?;
            let mut out_items = Vec::new();
            for mut it in items {
                if let Some(d) = it["donor_id"].as_str().map(|s| s.to_string()) {
                    let lim = donor_limits(c, &d, &l)?;
                    it["can_still_give_cents"] = lim["can_still_give_cents"].clone();
                    // They may have given since the list was made: never ask someone still to be called for more
                    // than can be taken.
                    if it["status"] == "todo" {
                        if let (Some(ask), Some(room)) = (it["ask_cents"].as_i64(), lim["can_still_give_cents"].as_i64()) {
                            it["ask_cents"] = json!(ask.min(room.max(0)));
                        }
                    }
                    let recent = db::rows(
                        c,
                        "SELECT paid_at, amount_cents, recurring FROM ab_contributions WHERE donor_id = ?1 ORDER BY paid_at DESC LIMIT 5",
                        params![d],
                    )?;
                    it["recent_gifts"] = json!(recent);
                }
                it["recurring_active"] = json!(it["recurring_active"].as_i64() == Some(1));
                it["do_not_contact"] = json!(it["do_not_contact"].as_i64() == Some(1));
                out_items.push(it);
            }
            let stats = stats_for(c, Some(&id))?;
            let clock = open_session(c, &id, &uid)?;
            let started = match &clock {
                Some((sid, _)) => c.query_row("SELECT started_at FROM fr_call_sessions WHERE id = ?1", params![sid], |r| r.get::<_, String>(0)).optional()?,
                None => None,
            };
            let mut s = s;
            s["archived"] = json!(s["archived"].as_i64() == Some(1));
            Ok(json!({ "sheet": s, "items": out_items, "stats": stats, "clock": { "running": clock.is_some(), "started_at": started } }))
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct EditSheet {
    pub name: Option<String>,
    pub note: Option<String>,
    pub archived: Option<bool>,
}

/// `PATCH /api/fundraising/calltime/sheets/{id}` with `{ name, note, archived }`
pub async fn edit_sheet(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<EditSheet>) -> Result<Json<Value>> {
    need(&user)?;
    if let Some(n) = &b.name {
        if n.trim().is_empty() || n.trim().chars().count() > 80 {
            return Err(invalid("Please give the list a name under 80 characters."));
        }
    }
    let i = id.clone();
    let (name, note, archived) = (b.name.clone(), b.note.clone(), b.archived);
    let nm: String = state
        .db
        .tx(move |tx| {
            let cur: Option<String> = tx.query_row("SELECT name FROM fr_call_sheets WHERE id = ?1", params![i], |r| r.get(0)).optional()?;
            let Some(cur) = cur else { return Err(not_found("call list")) };
            if let Some(n) = &name {
                tx.execute("UPDATE fr_call_sheets SET name = ?2 WHERE id = ?1", params![i, n.trim()])?;
            }
            if let Some(n) = &note {
                tx.execute("UPDATE fr_call_sheets SET note = NULLIF(?2,'') WHERE id = ?1", params![i, n.trim()])?;
            }
            if let Some(a) = archived {
                tx.execute("UPDATE fr_call_sheets SET archived = ?2 WHERE id = ?1", params![i, a as i64])?;
            }
            Ok(name.map(|n| n.trim().to_string()).unwrap_or(cur))
        })
        .await?;
    let summary = match b.archived {
        Some(true) => format!("{} put away the call list {}", user.first_name(), nm),
        Some(false) => format!("{} brought back the call list {}", user.first_name(), nm),
        None => format!("{} renamed or changed the call list {}", user.first_name(), nm),
    };
    audit::log(&state, Some(&user), "fundraising.calltime.sheet_changed", &summary, Some(("call_sheet", &id)), json!({})).await?;
    state.bus.publish("fundraising.call.changed", json!({ "sheet_id": id }));
    Ok(Json(json!({ "ok": true })))
}

/// `DELETE /api/fundraising/calltime/sheets/{id}` (promises already made stay on the promises list).
pub async fn delete_sheet(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    user.need(Perm::EditFundraising).or_else(|_| {
        // The candidate may remove lists they made themselves.
        Ok::<(), AppError>(())
    })?;
    let i = id.clone();
    let uid = user.id.clone();
    let staff = user.can(Perm::EditFundraising);
    let nm: String = state
        .db
        .tx(move |tx| {
            let row: Option<(String, Option<String>)> =
                tx.query_row("SELECT name, created_by FROM fr_call_sheets WHERE id = ?1", params![i], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
            let Some((name, by)) = row else { return Err(not_found("call list")) };
            if !staff && by.as_deref() != Some(uid.as_str()) {
                return Err(forbidden("Only the person who made this list, or staff, can delete it."));
            }
            tx.execute("DELETE FROM fr_call_items WHERE sheet_id = ?1", params![i])?;
            tx.execute("DELETE FROM fr_call_sessions WHERE sheet_id = ?1", params![i])?;
            tx.execute("DELETE FROM fr_call_sheets WHERE id = ?1", params![i])?;
            Ok(name)
        })
        .await?;
    let summary = format!("{} deleted the call list {}", user.first_name(), nm);
    audit::log(&state, Some(&user), "fundraising.calltime.sheet_deleted", &summary, Some(("call_sheet", &id)), json!({})).await?;
    state.bus.publish("fundraising.call.changed", json!({ "sheet_id": id }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct NewItem {
    pub donor_id: Option<String>,
    pub name: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub ask_cents: Option<i64>,
    pub why: Option<String>,
}

/// `POST /api/fundraising/calltime/sheets/{id}/items` with `{ donor_id }` or `{ name, phone, email, ask_cents, why }`
pub async fn add_item(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<NewItem>) -> Result<Json<Value>> {
    need(&user)?;
    let l = Limits::load(&state).await?;
    let sid = id.clone();
    let item_id = ids::new_id("cli");
    let iid = item_id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let exists: Option<i64> = tx.query_row("SELECT 1 FROM fr_call_sheets WHERE id = ?1", params![sid], |r| r.get(0)).optional()?;
            if exists.is_none() {
                return Err(not_found("call list"));
            }
            let sort: i64 = db::one(tx, "SELECT COALESCE(MAX(sort),0) + 1 FROM fr_call_items WHERE sheet_id = ?1", params![sid])?;
            let (donor_id, name, phone, email, why, ask) = match b.donor_id.as_deref().filter(|s| !s.is_empty()) {
                Some(d) => {
                    let r = db::row(tx, "SELECT first_name, last_name, phone, email, total_cents, largest_cents, do_not_contact FROM ab_donors WHERE id = ?1", params![d])?
                        .ok_or_else(|| not_found("donor"))?;
                    if r["do_not_contact"].as_i64() == Some(1) {
                        return Err(invalid("This person asked not to be contacted."));
                    }
                    let dup: Option<i64> = tx.query_row("SELECT 1 FROM fr_call_items WHERE sheet_id = ?1 AND donor_id = ?2", params![sid, d], |r| r.get(0)).optional()?;
                    if dup.is_some() {
                        return Err(conflict("This person is already on the list."));
                    }
                    let room = donor_limits(tx, d, &l)?["can_still_give_cents"].as_i64().unwrap_or(0);
                    let total = r["total_cents"].as_i64().unwrap_or(0);
                    (
                        Some(d.to_string()),
                        full_name(r["first_name"].as_str(), r["last_name"].as_str()),
                        r["phone"].as_str().map(|s| s.to_string()),
                        r["email"].as_str().map(|s| s.to_string()),
                        b.why.clone().unwrap_or_else(|| if total > 0 { format!("Has given {} so far.", money::fmt_whole(total)) } else { "Added by hand.".into() }),
                        b.ask_cents.unwrap_or_else(|| nice_ask(r["largest_cents"].as_i64().unwrap_or(0).max(2_500))).min(room.max(0)),
                    )
                }
                None => {
                    let n = b.name.as_deref().map(str::trim).filter(|s| !s.is_empty()).ok_or_else(|| invalid("Please give the person's name."))?;
                    if n.chars().count() > 120 {
                        return Err(invalid("Please keep the name under 120 characters."));
                    }
                    (None, n.to_string(), b.phone.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()), b.email.clone(),
                     b.why.clone().unwrap_or_else(|| "Added by hand.".into()), b.ask_cents.unwrap_or(0).max(0))
                }
            };
            tx.execute(
                "INSERT INTO fr_call_items (id, sheet_id, donor_id, name, phone, email, why, ask_cents, sort) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![iid, sid, donor_id, name, phone, email, why, ask, sort],
            )?;
            Ok(name)
        })
        .await?;
    let summary = format!("{} added {} to a call list", user.first_name(), name);
    audit::log(&state, Some(&user), "fundraising.calltime.item_added", &summary, Some(("call_sheet", &id)), json!({ "item_id": item_id })).await?;
    state.bus.publish("fundraising.call.changed", json!({ "sheet_id": id }));
    Ok(Json(json!({ "id": item_id })))
}

#[derive(Deserialize)]
pub struct Clock {
    pub action: String,
}

/// `POST /api/fundraising/calltime/sheets/{id}/clock` with `{ action: "start" | "stop" }`
pub async fn clock(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<Clock>) -> Result<Json<Value>> {
    need(&user)?;
    let (sid, uid) = (id.clone(), user.id.clone());
    let action = b.action.clone();
    let out = state
        .db
        .tx(move |tx| {
            let exists: Option<i64> = tx.query_row("SELECT 1 FROM fr_call_sheets WHERE id = ?1", params![sid], |r| r.get(0)).optional()?;
            if exists.is_none() {
                return Err(not_found("call list"));
            }
            let now = time::now();
            match action.as_str() {
                "start" => {
                    if let Some((s, _)) = open_session(tx, &sid, &uid)? {
                        let started: String = tx.query_row("SELECT started_at FROM fr_call_sessions WHERE id = ?1", params![s], |r| r.get(0))?;
                        return Ok(json!({ "running": true, "started_at": started }));
                    }
                    tx.execute(
                        "INSERT INTO fr_call_sessions (id, sheet_id, user_id, started_at, last_at) VALUES (?1,?2,?3,?4,?4)",
                        params![ids::new_id("ccs"), sid, uid, now],
                    )?;
                    Ok(json!({ "running": true, "started_at": now }))
                }
                "stop" => {
                    tx.execute("UPDATE fr_call_sessions SET ended_at = ?3 WHERE sheet_id = ?1 AND user_id = ?2 AND ended_at IS NULL", params![sid, uid, now])?;
                    Ok(json!({ "running": false, "started_at": null }))
                }
                _ => Err(invalid("The clock can start or stop.")),
            }
        })
        .await?;
    state.bus.publish("fundraising.call.changed", json!({ "sheet_id": id }));
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct EditItem {
    pub notes: Option<String>,
    pub follow_up_date: Option<String>,
    pub ask_cents: Option<i64>,
    pub sort: Option<i64>,
    pub phone: Option<String>,
}

fn sheet_of_item(c: &Connection, id: &str) -> Result<(String, String, Option<String>)> {
    c.query_row("SELECT sheet_id, name, donor_id FROM fr_call_items WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?
        .ok_or_else(|| not_found("person on this list"))
}

/// `PATCH /api/fundraising/calltime/items/{id}` with `{ notes, follow_up_date, ask_cents, sort, phone }`
pub async fn edit_item(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<EditItem>) -> Result<Json<Value>> {
    need(&user)?;
    if b.notes.as_ref().map(|n| n.chars().count() > 2000).unwrap_or(false) {
        return Err(invalid("Please keep notes under 2,000 characters."));
    }
    let fu = match b.follow_up_date.as_deref() {
        Some("") => Some(None),
        Some(d) => Some(Some(ymd(time::parse_date(d)?))),
        None => None,
    };
    if let Some(a) = b.ask_cents {
        if !(0..=100_000_000).contains(&a) {
            return Err(invalid("Please enter an ask of $0 or more."));
        }
    }
    let i = id.clone();
    let (notes, ask, sort, phone) = (b.notes.clone(), b.ask_cents, b.sort, b.phone.clone());
    let sheet = state
        .db
        .tx(move |tx| {
            let (sheet, _, _) = sheet_of_item(tx, &i)?;
            if let Some(n) = &notes {
                tx.execute("UPDATE fr_call_items SET notes = NULLIF(?2,'') WHERE id = ?1", params![i, n.trim()])?;
            }
            if let Some(f) = &fu {
                tx.execute("UPDATE fr_call_items SET follow_up_date = ?2 WHERE id = ?1", params![i, f])?;
            }
            if let Some(a) = ask {
                tx.execute("UPDATE fr_call_items SET ask_cents = ?2 WHERE id = ?1", params![i, a])?;
            }
            if let Some(s) = sort {
                tx.execute("UPDATE fr_call_items SET sort = ?2 WHERE id = ?1", params![i, s])?;
            }
            if let Some(p) = &phone {
                tx.execute("UPDATE fr_call_items SET phone = NULLIF(?2,'') WHERE id = ?1", params![i, p.trim()])?;
            }
            Ok(sheet)
        })
        .await?;
    state.bus.publish("fundraising.call.changed", json!({ "sheet_id": sheet }));
    Ok(Json(json!({ "ok": true })))
}

/// `DELETE /api/fundraising/calltime/items/{id}`
pub async fn delete_item(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    let i = id.clone();
    let (sheet, name) = state
        .db
        .tx(move |tx| {
            let (sheet, name, _) = sheet_of_item(tx, &i)?;
            tx.execute("DELETE FROM fr_call_items WHERE id = ?1", params![i])?;
            Ok((sheet, name))
        })
        .await?;
    let summary = format!("{} took {} off a call list", user.first_name(), name);
    audit::log(&state, Some(&user), "fundraising.calltime.item_removed", &summary, Some(("call_sheet", &sheet)), json!({})).await?;
    state.bus.publish("fundraising.call.changed", json!({ "sheet_id": sheet }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct Outcome {
    pub status: String,
    pub pledged_cents: Option<i64>,
    pub due_date: Option<String>,
    pub notes: Option<String>,
    pub follow_up_date: Option<String>,
}

fn outcome_words(s: &str) -> &'static str {
    match s {
        "reached" => "talked with",
        "left_message" => "left a message for",
        "no_answer" => "got no answer from",
        "pledged" => "got a promise from",
        "declined" => "heard no from",
        "skip" => "skipped",
        "gave" => "got a gift from",
        _ => "reset the call for",
    }
}

/// `POST /api/fundraising/calltime/items/{id}/outcome` with `{ status, pledged_cents, due_date, notes, follow_up_date }`
pub async fn outcome(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<Outcome>) -> Result<Json<Value>> {
    need(&user)?;
    let status = b.status.trim().to_string();
    if !STATUSES.contains(&status.as_str()) || status == "gave" {
        return Err(invalid("Please pick what happened on the call."));
    }
    let pledged = if status == "pledged" {
        let p = b.pledged_cents.unwrap_or(0);
        if p < 100 || p > 100_000_000 {
            return Err(invalid("Please enter how much they promised (at least $1)."));
        }
        Some(p)
    } else {
        None
    };
    let due = match b.due_date.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(d) => Some(ymd(time::parse_date(d)?)),
        None => None,
    };
    let fu = match b.follow_up_date.as_deref() {
        Some("") => Some(None),
        Some(d) => Some(Some(ymd(time::parse_date(d)?))),
        None => None,
    };
    if b.notes.as_ref().map(|n| n.chars().count() > 2000).unwrap_or(false) {
        return Err(invalid("Please keep notes under 2,000 characters."));
    }
    let i = id.clone();
    let uid = user.id.clone();
    let notes = b.notes.clone();
    let st = status.clone();
    let now_dt = time::now_utc();
    let (sheet, name) = state
        .db
        .tx(move |tx| {
            let (sheet, name, donor_id) = sheet_of_item(tx, &i)?;
            let now = time::fmt(now_dt);
            let called = if st == "todo" { None } else { Some(now.clone()) };
            tx.execute(
                "UPDATE fr_call_items SET status = ?2, pledged_cents = ?3, called_at = COALESCE(?4, called_at), called_by = COALESCE(?5, called_by) WHERE id = ?1",
                params![i, st, pledged, called, if st == "todo" { None } else { Some(uid.clone()) }],
            )?;
            if let Some(n) = &notes {
                tx.execute("UPDATE fr_call_items SET notes = NULLIF(?2,'') WHERE id = ?1", params![i, n.trim()])?;
            }
            if let Some(f) = &fu {
                tx.execute("UPDATE fr_call_items SET follow_up_date = ?2 WHERE id = ?1", params![i, f])?;
            }
            // Promises: one per person on a list; changing the outcome away from "promised" cancels an open one.
            let source = format!("call:{sheet}:{i}");
            let existing: Option<(String, String)> = tx
                .query_row("SELECT id, status FROM fr_pledges WHERE source = ?1 ORDER BY created_at DESC LIMIT 1", params![source], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            match (pledged, existing) {
                (Some(amount), Some((pid, ps))) if ps == "open" => {
                    tx.execute("UPDATE fr_pledges SET amount_cents = ?2, due_date = ?3, notes = COALESCE(?4, notes) WHERE id = ?1", params![pid, amount, due, notes])?;
                }
                (Some(amount), Some((_, ps))) if ps == "fulfilled" => {
                    let _ = amount;
                }
                (Some(amount), _) => {
                    tx.execute(
                        "INSERT INTO fr_pledges (id, donor_id, name, amount_cents, pledged_at, due_date, status, source, notes, created_by, created_at)
                         VALUES (?1,?2,?3,?4,?5,?6,'open',?7,?8,?9,?5)",
                        params![ids::new_id("plg"), donor_id, name, amount, now, due, source, notes, uid],
                    )?;
                }
                (None, Some((pid, ps))) if ps == "open" => {
                    tx.execute("UPDATE fr_pledges SET status = 'cancelled' WHERE id = ?1", params![pid])?;
                }
                _ => {}
            }
            // The clock.
            if st != "todo" {
                let cutoff = time::fmt(now_dt - hq_core::chrono::Duration::minutes(IDLE_MINUTES));
                match open_session(tx, &sheet, &uid)? {
                    Some((sid, last)) if last >= cutoff => {
                        tx.execute("UPDATE fr_call_sessions SET last_at = ?2, calls = calls + 1 WHERE id = ?1", params![sid, now])?;
                    }
                    other => {
                        if let Some((sid, last)) = other {
                            tx.execute("UPDATE fr_call_sessions SET ended_at = ?2 WHERE id = ?1", params![sid, last])?;
                        }
                        let started = time::fmt(now_dt - hq_core::chrono::Duration::minutes(UNTIMED_CALL_MINUTES));
                        tx.execute(
                            "INSERT INTO fr_call_sessions (id, sheet_id, user_id, started_at, last_at, calls) VALUES (?1,?2,?3,?4,?5,1)",
                            params![ids::new_id("ccs"), sheet, uid, started, now],
                        )?;
                    }
                }
            }
            Ok((sheet, name))
        })
        .await?;
    let summary = match pledged {
        Some(p) => format!("{} got a {} promise from {}", user.first_name(), money::fmt_whole(p), name),
        None => format!("{} {} {}", user.first_name(), outcome_words(&status), name),
    };
    audit::log(&state, Some(&user), "fundraising.calltime.outcome", &summary, Some(("call_sheet", &sheet)), json!({ "item_id": id, "status": status })).await?;
    state.bus.publish("fundraising.call.changed", json!({ "sheet_id": sheet, "item_id": id }));
    if pledged.is_some() {
        state.bus.publish("fundraising.pledge.changed", json!({ "item_id": id }));
        match_pledges(&state).await?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// `GET /api/fundraising/calltime/pledges?status=open|fulfilled|lapsed|cancelled|all`
pub async fn pledges(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    need(&user)?;
    match_pledges(&state).await?;
    let q = Q(q);
    let status = q.get("status").unwrap_or("open").to_string();
    if !matches!(status.as_str(), "open" | "fulfilled" | "lapsed" | "cancelled" | "all") {
        return Err(invalid("Please pick which promises to show."));
    }
    let items = state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT p.id, p.donor_id, p.name, p.amount_cents, p.pledged_at, p.due_date, p.status, p.fulfilled_lineitem_id, p.source, p.notes,
                        x.amount_cents AS received_cents, x.paid_at AS received_at, d.phone, d.email
                 FROM fr_pledges p LEFT JOIN ab_contributions x ON x.lineitem_id = p.fulfilled_lineitem_id
                 LEFT JOIN ab_donors d ON d.id = p.donor_id
                 WHERE (?1 = 'all' OR p.status = ?1) ORDER BY p.pledged_at DESC LIMIT 300",
                params![status],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

#[derive(Deserialize)]
pub struct EditPledge {
    pub status: Option<String>,
    pub notes: Option<String>,
    pub due_date: Option<String>,
}

/// `PATCH /api/fundraising/calltime/pledges/{id}` with `{ status: open|lapsed|cancelled, notes, due_date }`
pub async fn edit_pledge(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<EditPledge>) -> Result<Json<Value>> {
    need(&user)?;
    if let Some(s) = &b.status {
        if !matches!(s.as_str(), "open" | "lapsed" | "cancelled") {
            return Err(invalid("A promise can be open, written off or cancelled. Kept promises are marked when the gift arrives."));
        }
    }
    let due = match b.due_date.as_deref() {
        Some("") => Some(None),
        Some(d) => Some(Some(ymd(time::parse_date(d)?))),
        None => None,
    };
    let i = id.clone();
    let (st, notes) = (b.status.clone(), b.notes.clone());
    let (name, amount) = state
        .db
        .tx(move |tx| {
            let row: Option<(String, i64, String)> =
                tx.query_row("SELECT name, amount_cents, status FROM fr_pledges WHERE id = ?1", params![i], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
            let Some((name, amount, cur)) = row else { return Err(not_found("promise")) };
            if cur == "fulfilled" && st.is_some() {
                return Err(conflict("This promise was already kept: the gift arrived."));
            }
            if let Some(s) = &st {
                tx.execute("UPDATE fr_pledges SET status = ?2 WHERE id = ?1", params![i, s])?;
            }
            if let Some(n) = &notes {
                tx.execute("UPDATE fr_pledges SET notes = NULLIF(?2,'') WHERE id = ?1", params![i, n.trim()])?;
            }
            if let Some(d) = &due {
                tx.execute("UPDATE fr_pledges SET due_date = ?2 WHERE id = ?1", params![i, d])?;
            }
            Ok((name, amount))
        })
        .await?;
    let summary = match b.status.as_deref() {
        Some("lapsed") => format!("{} wrote off {}'s {} promise", user.first_name(), name, money::fmt_whole(amount)),
        Some("cancelled") => format!("{} cancelled {}'s {} promise", user.first_name(), name, money::fmt_whole(amount)),
        Some("open") => format!("{} reopened {}'s {} promise", user.first_name(), name, money::fmt_whole(amount)),
        _ => format!("{} updated {}'s promise", user.first_name(), name),
    };
    audit::log(&state, Some(&user), "fundraising.pledge.changed", &summary, Some(("pledge", &id)), json!({})).await?;
    state.bus.publish("fundraising.pledge.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

/// Matches open promises to the first later gift from the same donor that no other promise has claimed. A gift up
/// to a day before the promise was logged counts too (people often give while still on the phone). Returns how many
/// promises were kept. Safe to run twice.
pub async fn match_pledges(state: &AppState) -> Result<usize> {
    let kept: Vec<(String, String, i64, Option<String>)> = state
        .db
        .tx(|tx| {
            let open = db::rows(tx, "SELECT id, donor_id, name, pledged_at, source, created_by FROM fr_pledges WHERE status = 'open' AND donor_id IS NOT NULL ORDER BY pledged_at", [])?;
            let mut kept = Vec::new();
            for p in open {
                let pid = p["id"].as_str().unwrap_or("").to_string();
                let donor = p["donor_id"].as_str().unwrap_or("");
                let Some(at) = p["pledged_at"].as_str().and_then(time::parse) else { continue };
                let from = time::fmt(at - hq_core::chrono::Duration::days(1));
                let gift: Option<(String, i64)> = tx
                    .query_row(
                        "SELECT lineitem_id, amount_cents FROM ab_contributions c WHERE c.donor_id = ?1 AND c.paid_at >= ?2 AND c.status = 'paid'
                           AND NOT EXISTS (SELECT 1 FROM fr_pledges p WHERE p.fulfilled_lineitem_id = c.lineitem_id)
                         ORDER BY c.paid_at LIMIT 1",
                        params![donor, from],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((li, cents)) = gift else { continue };
                tx.execute("UPDATE fr_pledges SET status = 'fulfilled', fulfilled_lineitem_id = ?2 WHERE id = ?1", params![pid, li])?;
                if let Some(src) = p["source"].as_str() {
                    if let Some(item) = src.strip_prefix("call:").and_then(|s| s.split(':').nth(1)) {
                        tx.execute("UPDATE fr_call_items SET status = 'gave' WHERE id = ?1 AND status = 'pledged'", params![item])?;
                    }
                }
                kept.push((pid, p["name"].as_str().unwrap_or("A donor").to_string(), cents, p["created_by"].as_str().map(|s| s.to_string())));
            }
            Ok(kept)
        })
        .await?;
    for (pid, name, cents, by) in &kept {
        let summary = format!("{name}'s promise was kept: {} arrived", money::fmt_whole(*cents));
        audit::log(state, None, "fundraising.pledge.kept", &summary, Some(("pledge", pid)), json!({})).await?;
        state.bus.publish("fundraising.pledge.changed", json!({ "id": pid }));
        if let Some(uid) = by {
            let mut n = notify::Notice::new(notify::To::User(uid.clone()), "money", &format!("{name} kept their promise"));
            n.body = Some(format!("{} arrived through ActBlue.", money::fmt_whole(*cents)));
            n.route = Some("/fundraising/calltime".into());
            n.tone = Some("mint".into());
            notify::send(state, n).await?;
        }
    }
    if !kept.is_empty() {
        state.bus.publish("fundraising.call.changed", json!({}));
    }
    Ok(kept.len())
}

/// Closes call-time clocks with no call for ten minutes, at the time of their last call.
pub async fn close_idle(state: &AppState, now: DateTime<Utc>) -> Result<usize> {
    let cutoff = time::fmt(now - hq_core::chrono::Duration::minutes(IDLE_MINUTES));
    state
        .db
        .call(move |c| Ok(c.execute("UPDATE fr_call_sessions SET ended_at = last_at WHERE ended_at IS NULL AND last_at < ?1", params![cutoff])?))
        .await
}
