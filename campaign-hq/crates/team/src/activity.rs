//! The activity feed: every change anyone (or anything) made, in plain English, newest first, with filters.

use hq_core::prelude::*;
use rusqlite::types::Value as SqlValue;

use crate::util;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/activity", get(list))
        .route("/activity/areas", get(areas))
}

/// The part of the app each `kind` prefix belongs to, as people say it.
pub fn area_label(prefix: &str) -> &'static str {
    match prefix {
        "team" => "Team",
        "settings" => "Settings",
        "actblue" => "ActBlue",
        "fundraising" => "Fundraising",
        "finance" => "Finance",
        "inbox" => "Inbox",
        "channels" => "Instagram and Facebook",
        "flows" => "Flows",
        "broadcasts" => "Broadcasts",
        "growth" => "Growth tools",
        "schedule" => "Calendar",
        "ai" => "Assistant",
        "home" => "Home",
        "data" => "Data",
        "automation" | "automations" | "sequences" => "Automations",
        "approvals" => "Approvals",
        "mail" => "Email",
        "auth" | "people" => "People",
        "core" | "system" => "Campaign HQ",
        _ => "Other",
    }
}

#[derive(Deserialize, Default)]
struct ListQuery {
    /// the first part of the kind: team, finance, fundraising...
    area: Option<String>,
    /// a person's id, `me`, or `system` (things the app did by itself)
    actor: Option<String>,
    q: Option<String>,
    target_type: Option<String>,
    target_id: Option<String>,
    from: Option<String>,
    to: Option<String>,
    cursor: Option<String>,
    limit: Option<i64>,
}

/// `GET /api/team/activity?area&actor&q&target_type&target_id&from&to&cursor&limit`:
/// `{ items: [{ id, at, actor_id, actor_name, actor_tone, kind, area, area_label, summary, target_type, target_id }], next }`.
async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(q): Query<ListQuery>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let mut wh: Vec<String> = Vec::new();
    let mut args: Vec<SqlValue> = Vec::new();
    let push = |v: SqlValue, args: &mut Vec<SqlValue>| {
        args.push(v);
        format!("?{}", args.len())
    };
    if let Some(a) = q.area.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if a.len() > 24 || !a.chars().all(|c| c.is_ascii_lowercase() || c == '_') {
            return Err(invalid("Please pick a part of the app from the list."));
        }
        let p = push(SqlValue::Text(format!("{a}.")), &mut args);
        wh.push(format!("substr(a.kind, 1, length({p})) = {p}"));
    }
    match q.actor.as_deref().map(str::trim) {
        None | Some("") => {}
        Some("system") => wh.push("a.actor_id IS NULL".into()),
        Some(id) => {
            let id = if id == "me" { user.id.clone() } else { id.to_string() };
            let p = push(SqlValue::Text(id), &mut args);
            wh.push(format!("a.actor_id = {p}"));
        }
    }
    if let Some(text) = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let p = push(SqlValue::Text(util::like(&util::clip(text, 100))), &mut args);
        wh.push(format!("a.summary LIKE {p} ESCAPE '\\'"));
    }
    if let Some(t) = q.target_type.as_deref().filter(|s| !s.is_empty()) {
        let p = push(SqlValue::Text(t.into()), &mut args);
        wh.push(format!("a.target_type = {p}"));
    }
    if let Some(t) = q.target_id.as_deref().filter(|s| !s.is_empty()) {
        let p = push(SqlValue::Text(t.into()), &mut args);
        wh.push(format!("a.target_id = {p}"));
    }
    match (q.from.as_deref().filter(|s| !s.is_empty()), q.to.as_deref().filter(|s| !s.is_empty())) {
        (None, None) => {}
        (f, t) => {
            let tz = time::tz(&state);
            let today = time::today(tz);
            let (start, end) = time::range_bounds_utc(f.unwrap_or("2000-01-01"), t.unwrap_or(&today), tz)?;
            let p1 = push(SqlValue::Text(start), &mut args);
            let p2 = push(SqlValue::Text(end), &mut args);
            wh.push(format!("a.at >= {p1} AND a.at < {p2}"));
        }
    }
    if let Some((at, id)) = util::split_cursor(q.cursor.as_deref()) {
        let p1 = push(SqlValue::Text(at), &mut args);
        let p2 = push(SqlValue::Text(id), &mut args);
        wh.push(format!("(a.at < {p1} OR (a.at = {p1} AND a.id < {p2}))"));
    }
    let n = util::limit(q.limit, 50, 200);
    let where_sql = if wh.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", wh.join(" AND "))
    };
    let sql = format!(
        "SELECT a.id, a.at, a.actor_id, COALESCE(u.name, a.actor_name) AS actor_name, u.tone AS actor_tone, a.kind,
                a.summary, a.target_type, a.target_id
         FROM activity a LEFT JOIN users u ON u.id = a.actor_id
         {where_sql} ORDER BY a.at DESC, a.id DESC LIMIT {}",
        n + 1
    );
    let rows = state
        .db
        .call(move |c| db::rows(c, &sql, rusqlite::params_from_iter(args.iter())))
        .await?;
    let more = rows.len() as i64 > n;
    let items: Vec<Value> = rows
        .into_iter()
        .take(n as usize)
        .map(|mut r| {
            let area = r["kind"]
                .as_str()
                .and_then(|k| k.split('.').next())
                .unwrap_or("")
                .to_string();
            r["area_label"] = Value::from(area_label(&area));
            r["area"] = Value::from(area);
            r
        })
        .collect();
    let next = if more {
        items.last().map(|r| {
            format!(
                "{}|{}",
                r["at"].as_str().unwrap_or(""),
                r["id"].as_str().unwrap_or("")
            )
        })
    } else {
        None
    };
    Ok(Json(json!({ "items": items, "next": next })))
}

/// `GET /api/team/activity/areas`: `{ items: [{ area, label, count }] }` for the filter chips.
async fn areas(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let rows = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT CASE WHEN instr(kind, '.') > 0 THEN substr(kind, 1, instr(kind, '.') - 1) ELSE kind END AS area,
                        COUNT(*) AS count
                 FROM activity GROUP BY area ORDER BY count DESC",
                [],
            )
        })
        .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|mut r| {
            let a = r["area"].as_str().unwrap_or("").to_string();
            r["label"] = Value::from(area_label(&a));
            r
        })
        .collect();
    Ok(Json(json!({ "items": items })))
}

#[cfg(test)]
mod tests {
    use super::area_label;

    #[test]
    fn every_module_that_writes_activity_has_a_plain_area_name() {
        for p in ["automation", "mail", "broadcasts", "flows", "schedule", "approvals", "core", "ai"] {
            assert_ne!(area_label(p), "Other", "{p} has no area name");
        }
        assert_eq!(area_label("automation"), "Automations");
        assert_eq!(area_label("something-new"), "Other");
    }
}
