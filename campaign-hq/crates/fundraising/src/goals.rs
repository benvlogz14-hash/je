//! Goals with pace: how far along, how much is needed per day, and whether we are on track.

use hq_core::chrono::NaiveDate;
use hq_core::prelude::*;

use crate::{today, ymd, DK};

const GOAL_COLS: &str = "id, name, kind, target, start_date, end_date, refcode, form_name, tone, pinned, created_at";

/// Progress on one goal as of `today`.
pub fn progress(c: &Connection, g: &Value, today: NaiveDate) -> Result<Value> {
    let kind = g["kind"].as_str().unwrap_or("amount");
    let start = g["start_date"].as_str().unwrap_or("");
    let end = g["end_date"].as_str().unwrap_or("");
    let refcode = g["refcode"].as_str().filter(|s| !s.is_empty()).map(|s| s.to_string());
    let form = g["form_name"].as_str().filter(|s| !s.is_empty()).map(|s| s.to_string());
    let target = g["target"].as_i64().unwrap_or(0);
    let scope = "local_date BETWEEN ?1 AND ?2 AND (?3 IS NULL OR refcode = ?3) AND (?4 IS NULL OR form_name = ?4)";
    let prog: i64 = match kind {
        "donors" => db::one(c, &format!("SELECT COUNT(DISTINCT {DK}) FROM ab_contributions WHERE {scope}"), params![start, end, refcode, form])?,
        "new_donors" => db::one(
            c,
            &format!(
                "SELECT COUNT(*) FROM (SELECT {DK} AS dk, MIN(local_date) AS first FROM ab_contributions GROUP BY dk) x
                 WHERE x.first BETWEEN ?1 AND ?2 AND EXISTS (SELECT 1 FROM ab_contributions c WHERE COALESCE(c.donor_id, LOWER(c.email), c.lineitem_id) = x.dk
                   AND c.local_date = x.first AND (?3 IS NULL OR c.refcode = ?3) AND (?4 IS NULL OR c.form_name = ?4))"
            ),
            params![start, end, refcode, form],
        )?,
        "recurring" => db::one(
            c,
            "SELECT COALESCE(SUM(CASE WHEN period = 'weekly' THEN amount_cents * 52 / 12 ELSE amount_cents END),0) FROM ab_recurring
             WHERE status = 'active' AND (?1 IS NULL OR refcode = ?1) AND (?2 IS NULL OR form_name = ?2)",
            params![refcode, form],
        )?,
        _ => db::one(c, &format!("SELECT COALESCE(SUM(amount_cents),0) FROM ab_contributions WHERE {scope}"), params![start, end, refcode, form])?,
    };
    let (s, e) = (
        NaiveDate::parse_from_str(start, "%Y-%m-%d").unwrap_or(today),
        NaiveDate::parse_from_str(end, "%Y-%m-%d").unwrap_or(today),
    );
    let total_days = ((e - s).num_days() + 1).max(1);
    // Days left, counting today and the closing day.
    let days_left = if today > e { 0 } else if today < s { total_days } else { (e - today).num_days() + 1 };
    let elapsed = if today < s { 0 } else if today > e { total_days } else { (today - s).num_days() + 1 };
    let remaining = (target - prog).max(0);
    let pace_needed = if days_left > 0 { remaining / days_left } else { 0 };
    let planned = target * elapsed / total_days;
    // Straight-line plan: on track when progress is at least the share of the target for the days gone by
    // (yesterday's share while today is still under way).
    let planned_by_yesterday = target * (elapsed - 1).max(0) / total_days;
    let on_track = prog >= target || prog >= planned_by_yesterday;
    // Projected finish: progress so far plus the last 14 days' average per day for the days left (money goals).
    let projected = if kind == "amount" && days_left > 0 {
        let from14 = ymd((today - hq_core::chrono::Duration::days(13)).max(s));
        let last14: i64 = db::one(
            c,
            "SELECT COALESCE(SUM(amount_cents),0) FROM ab_contributions WHERE local_date BETWEEN ?1 AND ?2 AND (?3 IS NULL OR refcode = ?3) AND (?4 IS NULL OR form_name = ?4)",
            params![from14, ymd(today), refcode, form],
        )?;
        let n = ((today - NaiveDate::parse_from_str(&from14, "%Y-%m-%d").unwrap_or(today)).num_days() + 1).max(1);
        // Today is counted in both, so add the rest of the days at the recent rate.
        json!(prog + last14 / n * (days_left - 1).max(0))
    } else {
        Value::Null
    };
    let mut out = g.clone();
    out["pinned"] = json!(g["pinned"].as_i64() == Some(1));
    out["progress"] = json!(prog);
    out["share"] = json!(if target > 0 { prog as f64 / target as f64 } else { 0.0 });
    out["days_left"] = json!(days_left);
    out["days_total"] = json!(total_days);
    out["planned_to_date"] = json!(planned);
    out["pace_needed_per_day"] = json!(pace_needed);
    out["on_track"] = json!(on_track);
    out["projected"] = projected;
    out["active"] = json!(today >= s && today <= e);
    out["done"] = json!(prog >= target);
    Ok(out)
}

/// `GET /api/fundraising/goals/active`: goals running today, pinned first.
pub async fn active(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let t = today(&state);
    let items = state
        .db
        .call(move |c| {
            let rows = db::rows(
                c,
                &format!("SELECT {GOAL_COLS} FROM fr_goals WHERE start_date <= ?1 AND end_date >= ?1 ORDER BY pinned DESC, end_date, created_at"),
                params![ymd(t)],
            )?;
            rows.iter().map(|g| progress(c, g, t)).collect::<Result<Vec<_>>>()
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

/// `GET /api/fundraising/goals`: every goal (running, upcoming and finished).
pub async fn list(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let t = today(&state);
    let items = state
        .db
        .call(move |c| {
            let rows = db::rows(c, &format!("SELECT {GOAL_COLS} FROM fr_goals ORDER BY end_date DESC, created_at DESC LIMIT 200"), [])?;
            rows.iter().map(|g| progress(c, g, t)).collect::<Result<Vec<_>>>()
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

#[derive(Deserialize, Default)]
pub struct GoalBody {
    pub name: Option<String>,
    pub kind: Option<String>,
    pub target: Option<i64>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub refcode: Option<String>,
    pub form_name: Option<String>,
    pub pinned: Option<bool>,
}

fn kind_word(k: &str) -> &'static str {
    match k {
        "donors" => "donors",
        "new_donors" => "first-time donors",
        "recurring" => "monthly donor income",
        _ => "money raised",
    }
}

struct CleanGoal {
    name: String,
    kind: String,
    target: i64,
    start: String,
    end: String,
    refcode: Option<String>,
    form: Option<String>,
    pinned: bool,
}

fn clean(b: GoalBody, cur: Option<&Value>) -> Result<CleanGoal> {
    let pick = |v: Option<String>, k: &str| v.or_else(|| cur.and_then(|c| c[k].as_str().map(|s| s.to_string())));
    let name = pick(b.name, "name").unwrap_or_default().trim().to_string();
    if name.is_empty() {
        return Err(invalid("Please give the goal a name."));
    }
    if name.chars().count() > 80 {
        return Err(invalid("Please keep the goal's name under 80 characters."));
    }
    let kind = pick(b.kind, "kind").unwrap_or_else(|| "amount".into());
    if !matches!(kind.as_str(), "amount" | "donors" | "recurring" | "new_donors") {
        return Err(invalid("A goal counts money raised, donors, first-time donors or monthly donor income."));
    }
    let target = b.target.or_else(|| cur.and_then(|c| c["target"].as_i64())).unwrap_or(0);
    if target <= 0 || target > 1_000_000_000_00 {
        return Err(invalid("Please set a target above zero."));
    }
    let start = pick(b.start_date, "start_date").ok_or_else(|| invalid("Please pick when the goal starts."))?;
    let end = pick(b.end_date, "end_date").ok_or_else(|| invalid("Please pick when the goal ends."))?;
    let (s, e) = (time::parse_date(&start)?, time::parse_date(&end)?);
    if e < s {
        return Err(invalid("The goal ends before it starts."));
    }
    let refcode = match b.refcode.or_else(|| cur.and_then(|c| c["refcode"].as_str().map(|s| s.to_string()))) {
        Some(r) if !r.trim().is_empty() => Some(links::clean_refcode(&r)?),
        _ => None,
    };
    let form = b.form_name.or_else(|| cur.and_then(|c| c["form_name"].as_str().map(|s| s.to_string()))).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let pinned = b.pinned.unwrap_or_else(|| cur.map(|c| c["pinned"].as_i64() == Some(1)).unwrap_or(false));
    Ok(CleanGoal { name, kind, target, start: ymd(s), end: ymd(e), refcode, form, pinned })
}

/// `POST /api/fundraising/goals` with `{ name, kind, target, start_date, end_date, refcode, form_name, pinned }`
pub async fn create(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<GoalBody>) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let g = clean(b, None)?;
    let id = ids::new_id("gol");
    let (i, by) = (id.clone(), user.id.clone());
    let (name, kind, target) = (g.name.clone(), g.kind.clone(), g.target);
    let t = today(&state);
    let out = state
        .db
        .tx(move |tx| {
            if g.pinned {
                tx.execute("UPDATE fr_goals SET pinned = 0", [])?;
            }
            tx.execute(
                "INSERT INTO fr_goals (id, name, kind, target, start_date, end_date, refcode, form_name, pinned, created_by, created_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                params![i, g.name, g.kind, g.target, g.start, g.end, g.refcode, g.form, g.pinned as i64, by, time::now()],
            )?;
            let row = db::row(tx, &format!("SELECT {GOAL_COLS} FROM fr_goals WHERE id = ?1"), params![i])?.ok_or_else(|| not_found("goal"))?;
            progress(tx, &row, t)
        })
        .await?;
    let target_txt = if matches!(kind.as_str(), "amount" | "recurring") { money::fmt_whole(target) } else { target.to_string() };
    let summary = format!("{} set a goal: {} ({} {})", user.first_name(), name, target_txt, kind_word(&kind));
    audit::log(&state, Some(&user), "fundraising.goal.changed", &summary, Some(("goal", &id)), json!({})).await?;
    state.bus.publish("fundraising.goal.changed", json!({ "id": id }));
    Ok(Json(out))
}

/// `PATCH /api/fundraising/goals/{id}`
pub async fn edit(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<GoalBody>) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let i = id.clone();
    let cur = state
        .db
        .call(move |c| db::row(c, &format!("SELECT {GOAL_COLS} FROM fr_goals WHERE id = ?1"), params![i]))
        .await?
        .ok_or_else(|| not_found("goal"))?;
    let g = clean(b, Some(&cur))?;
    let name = g.name.clone();
    let i = id.clone();
    let t = today(&state);
    let out = state
        .db
        .tx(move |tx| {
            if g.pinned {
                tx.execute("UPDATE fr_goals SET pinned = 0 WHERE id <> ?1", params![i])?;
            }
            tx.execute(
                "UPDATE fr_goals SET name=?2, kind=?3, target=?4, start_date=?5, end_date=?6, refcode=?7, form_name=?8, pinned=?9 WHERE id=?1",
                params![i, g.name, g.kind, g.target, g.start, g.end, g.refcode, g.form, g.pinned as i64],
            )?;
            let row = db::row(tx, &format!("SELECT {GOAL_COLS} FROM fr_goals WHERE id = ?1"), params![i])?.ok_or_else(|| not_found("goal"))?;
            progress(tx, &row, t)
        })
        .await?;
    let summary = format!("{} changed the goal {}", user.first_name(), name);
    audit::log(&state, Some(&user), "fundraising.goal.changed", &summary, Some(("goal", &id)), json!({})).await?;
    state.bus.publish("fundraising.goal.changed", json!({ "id": id }));
    Ok(Json(out))
}

/// `DELETE /api/fundraising/goals/{id}`
pub async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let i = id.clone();
    let name: Option<String> = state
        .db
        .tx(move |tx| {
            let n: Option<String> = tx.query_row("SELECT name FROM fr_goals WHERE id = ?1", params![i], |r| r.get(0)).optional()?;
            tx.execute("DELETE FROM fr_goals WHERE id = ?1", params![i])?;
            Ok(n)
        })
        .await?;
    let Some(name) = name else { return Err(not_found("goal")) };
    let summary = format!("{} removed the goal {}", user.first_name(), name);
    audit::log(&state, Some(&user), "fundraising.goal.changed", &summary, Some(("goal", &id)), json!({})).await?;
    state.bus.publish("fundraising.goal.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}
