//! Tasks: a list and a board (to do, doing, done), assignees, due dates, priority, a link to a thing.
//! Live: `team.task.changed` with the task id. Assigning someone puts a line under their bell; a job reminds people
//! of tasks due today or overdue once a day (after 8 in the morning, campaign time).

use hq_core::auth::User;
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;
use rusqlite::types::Value as SqlValue;

use crate::util;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/tasks", get(list).post(create))
        .route("/tasks/{id}", get(one).patch(update).delete(remove))
}

pub const STATUSES: &[&str] = &["todo", "doing", "done"];

fn status_label(s: &str) -> &'static str {
    match s {
        "doing" => "doing",
        "done" => "done",
        _ => "to do",
    }
}

#[derive(Deserialize, Default)]
struct ListQuery {
    /// open (to do and doing, the default) | todo | doing | done | all
    status: Option<String>,
    /// a person's id, `me` or `none`
    assignee: Option<String>,
    q: Option<String>,
    ref_type: Option<String>,
    ref_id: Option<String>,
    /// overdue | today | week | none
    due: Option<String>,
    /// due (default) | priority | created | updated | title | board
    sort: Option<String>,
    dir: Option<String>,
    limit: Option<i64>,
}

const TASK_COLS: &str = "t.id, t.title, t.notes, t.status, t.assignee_id, a.name AS assignee_name, a.tone AS assignee_tone,
    t.due_date, t.due_time, t.priority, t.ref_type, t.ref_id, t.sort, t.created_by, c.name AS created_by_name, t.created_at,
    t.updated_at, t.done_at";
const TASK_FROM: &str =
    "FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN users c ON c.id = t.created_by";

fn decorate(mut t: Value, today: &str) -> Value {
    let due = t["due_date"].as_str().unwrap_or("").to_string();
    let open = t["status"].as_str() != Some("done");
    t["overdue"] = Value::Bool(open && !due.is_empty() && due.as_str() < today);
    t["due_today"] = Value::Bool(open && due == today);
    t
}

/// `GET /api/team/tasks?status&assignee&q&ref_type&ref_id&due&sort&dir&limit`:
/// `{ items, counts: { todo, doing, done, mine, overdue } }`.
async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(q): Query<ListQuery>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let tz = time::tz(&state);
    let today = time::today(tz);
    let week_end = time::parse_date(&today)?
        .checked_add_signed(chrono::Duration::days(7))
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| today.clone());
    let mut wh: Vec<String> = Vec::new();
    let mut args: Vec<SqlValue> = Vec::new();
    let arg = |v: SqlValue, args: &mut Vec<SqlValue>| {
        args.push(v);
        format!("?{}", args.len())
    };
    match q.status.as_deref().unwrap_or("open") {
        "open" => wh.push("t.status <> 'done'".into()),
        "all" => {}
        s if STATUSES.contains(&s) => {
            let p = arg(SqlValue::Text(s.into()), &mut args);
            wh.push(format!("t.status = {p}"));
        }
        _ => return Err(invalid("Please pick to do, doing, done or all.")),
    }
    match q.assignee.as_deref().map(str::trim) {
        None | Some("") => {}
        Some("none") => wh.push("t.assignee_id IS NULL".into()),
        Some(a) => {
            let id = if a == "me" { user.id.clone() } else { a.to_string() };
            let p = arg(SqlValue::Text(id), &mut args);
            wh.push(format!("t.assignee_id = {p}"));
        }
    }
    if let Some(text) = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let p = arg(SqlValue::Text(util::like(&util::clip(text, 100))), &mut args);
        wh.push(format!(
            "(t.title LIKE {p} ESCAPE '\\' OR t.notes LIKE {p} ESCAPE '\\')"
        ));
    }
    if let Some(rt) = q.ref_type.as_deref().filter(|s| !s.is_empty()) {
        let p = arg(SqlValue::Text(rt.into()), &mut args);
        wh.push(format!("t.ref_type = {p}"));
    }
    if let Some(ri) = q.ref_id.as_deref().filter(|s| !s.is_empty()) {
        let p = arg(SqlValue::Text(ri.into()), &mut args);
        wh.push(format!("t.ref_id = {p}"));
    }
    match q.due.as_deref() {
        None | Some("") | Some("any") => {}
        Some("overdue") => {
            let p = arg(SqlValue::Text(today.clone()), &mut args);
            wh.push(format!("t.status <> 'done' AND t.due_date < {p}"));
        }
        Some("today") => {
            let p = arg(SqlValue::Text(today.clone()), &mut args);
            wh.push(format!("t.due_date = {p}"));
        }
        Some("week") => {
            let p = arg(SqlValue::Text(today.clone()), &mut args);
            let p2 = arg(SqlValue::Text(week_end.clone()), &mut args);
            wh.push(format!("t.due_date >= {p} AND t.due_date <= {p2}"));
        }
        Some("none") => wh.push("t.due_date IS NULL".into()),
        Some(_) => return Err(invalid("Please pick a due date filter from the list.")),
    }
    let desc = q.dir.as_deref() == Some("desc");
    // Only these orderings exist, so nothing the browser sends ends up in the SQL.
    let order = match q.sort.as_deref().unwrap_or("due") {
        "due" => format!(
            "t.due_date IS NULL, t.due_date {}, t.priority DESC, t.created_at",
            if desc { "DESC" } else { "ASC" }
        ),
        "priority" => "t.priority DESC, t.due_date IS NULL, t.due_date, t.created_at".into(),
        "created" => format!("t.created_at {}", if desc { "ASC" } else { "DESC" }),
        "updated" => "t.updated_at DESC".into(),
        "title" => format!("t.title COLLATE NOCASE {}", if desc { "DESC" } else { "ASC" }),
        "board" => "t.sort, t.created_at".into(),
        _ => return Err(invalid("Please pick a sort order from the list.")),
    };
    let n = util::limit(q.limit, 300, 1000);
    let where_sql = if wh.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", wh.join(" AND "))
    };
    let sql = format!("SELECT {TASK_COLS} {TASK_FROM} {where_sql} ORDER BY {order} LIMIT {n}");
    let uid = user.id.clone();
    let td = today.clone();
    let (items, counts) = state
        .db
        .call(move |c| {
            let items = db::rows(c, &sql, rusqlite::params_from_iter(args.iter()))?;
            let counts = db::row(
                c,
                "SELECT
                   COALESCE(SUM(status = 'todo'), 0) AS todo,
                   COALESCE(SUM(status = 'doing'), 0) AS doing,
                   COALESCE(SUM(status = 'done'), 0) AS done,
                   COALESCE(SUM(status <> 'done' AND assignee_id = ?1), 0) AS mine,
                   COALESCE(SUM(status <> 'done' AND due_date < ?2), 0) AS overdue
                 FROM tasks",
                params![uid, td],
            )?;
            Ok((items, counts))
        })
        .await?;
    let items: Vec<Value> = items.into_iter().map(|t| decorate(t, &today)).collect();
    Ok(Json(json!({ "items": items, "counts": counts, "today": today })))
}

fn get_task(c: &Connection, id: &str, today: &str) -> Result<Value> {
    let t = db::row(c, &format!("SELECT {TASK_COLS} {TASK_FROM} WHERE t.id = ?1"), [id])?
        .ok_or_else(|| not_found("task"))?;
    Ok(decorate(t, today))
}

/// `GET /api/team/tasks/{id}`
async fn one(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let today = time::today(time::tz(&state));
    Ok(Json(state.db.call(move |c| get_task(c, &id, &today)).await?))
}

fn check_ref(rt: Option<&str>, ri: Option<&str>) -> Result<(Option<String>, Option<String>)> {
    let rt = rt.map(str::trim).filter(|s| !s.is_empty());
    let ri = ri.map(str::trim).filter(|s| !s.is_empty());
    match (rt, ri) {
        (None, None) => Ok((None, None)),
        (Some(t), Some(i))
            if t.len() <= 24
                && t.chars().all(|c| c.is_ascii_lowercase() || c == '_')
                && i.len() <= 80
                && i.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')) =>
        {
            Ok((Some(t.into()), Some(i.into())))
        }
        _ => Err(invalid("That link to another part of the app is not valid.")),
    }
}

fn check_assignee(c: &Connection, id: Option<&str>) -> Result<Option<String>> {
    match id.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(a) => {
            let role: Option<String> = c
                .query_row(
                    "SELECT role FROM users WHERE id = ?1 AND disabled_at IS NULL",
                    [a],
                    |r| r.get(0),
                )
                .optional()?;
            match role.as_deref() {
                None => return Err(invalid("Please pick someone on the team.")),
                // They could never open it or tick it off.
                Some("viewer") => return Err(invalid("A viewer can only look, so a to-do cannot be given to them.")),
                Some(_) => {}
            }
            Ok(Some(a.to_string()))
        }
    }
}

fn check_due(d: Option<&str>) -> Result<Option<String>> {
    match d.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(d) => {
            time::parse_date(d)?;
            Ok(Some(d.to_string()))
        }
    }
}

/// `HH:MM` (24 hour) in the campaign zone; a time needs a date.
fn check_time(t: Option<&str>) -> Result<Option<String>> {
    match t.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(t) if t.len() == 5 && chrono::NaiveTime::parse_from_str(t, "%H:%M").is_ok() => Ok(Some(t.to_string())),
        Some(_) => Err(invalid("Please use a time like 14:30.")),
    }
}

fn check_priority(p: i64) -> Result<i64> {
    if (0..=2).contains(&p) {
        Ok(p)
    } else {
        Err(invalid("Please pick normal, high or urgent."))
    }
}

#[derive(Deserialize)]
struct NewBody {
    #[serde(default)]
    title: String,
    notes: Option<String>,
    assignee_id: Option<String>,
    due_date: Option<String>,
    due_time: Option<String>,
    #[serde(default)]
    priority: i64,
    status: Option<String>,
    ref_type: Option<String>,
    ref_id: Option<String>,
}

fn assign_notice(by: &User, to: &str, task_id: &str, title: &str) -> Notice {
    let mut n = Notice::new(
        To::User(to.to_string()),
        "team",
        &format!("{} gave you a task: {}", by.first_name(), util::clip(title, 80)),
    );
    n.route = Some(format!("/team/tasks?task={task_id}"));
    n.tone = Some("butter".into());
    n
}

/// `POST /api/team/tasks` with `{ title, notes, assignee_id, due_date, priority, status, ref_type, ref_id }`.
async fn create(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<NewBody>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let title = util::text(&b.title, 200, "task name")?;
    if title.is_empty() {
        return Err(invalid("Please give the task a name."));
    }
    let notes = util::opt_text(b.notes.as_deref(), 4000, "notes")?;
    let due = check_due(b.due_date.as_deref())?;
    let due_time = if due.is_some() { check_time(b.due_time.as_deref())? } else { None };
    let priority = check_priority(b.priority)?;
    let status = b.status.unwrap_or_else(|| "todo".into());
    if !STATUSES.contains(&status.as_str()) {
        return Err(invalid("Please pick to do, doing or done."));
    }
    let (rt, ri) = check_ref(b.ref_type.as_deref(), b.ref_id.as_deref())?;
    let id = ids::new_id("tsk");
    let tid = id.clone();
    let me = user.clone();
    let today = time::today(time::tz(&state));
    let assignee_in = b.assignee_id.clone();
    let (task, noticed) = state
        .db
        .tx(move |tx| {
            let assignee = check_assignee(tx, assignee_in.as_deref())?;
            let now = time::now();
            let sort: f64 = db::one(tx, "SELECT COALESCE(MIN(sort), 0) - 1 FROM tasks", [])?;
            tx.execute(
                "INSERT INTO tasks (id, title, notes, status, assignee_id, due_date, priority, ref_type, ref_id, sort,
                   created_by, created_at, updated_at, done_at, due_time)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?13, ?14)",
                params![
                    tid,
                    title,
                    notes,
                    status,
                    assignee,
                    due,
                    priority,
                    rt,
                    ri,
                    sort,
                    me.id,
                    now,
                    (status == "done").then(|| now.clone()),
                    due_time
                ],
            )?;
            let mut noticed = Vec::new();
            if let Some(a) = assignee.as_deref().filter(|a| *a != me.id) {
                noticed = hq_core::notify::write(tx, &assign_notice(&me, a, &tid, &title))?;
            }
            Ok((get_task(tx, &tid, &today)?, noticed))
        })
        .await?;
    if !noticed.is_empty() {
        state
            .bus
            .publish("notify.new", json!({ "ids": noticed, "kind": "team", "to": "user" }));
    }
    let who = task["assignee_name"]
        .as_str()
        .filter(|_| task["assignee_id"].as_str() != Some(user.id.as_str()))
        .map(|n| format!(" for {}", util::first_name(n)))
        .unwrap_or_default();
    audit::log(
        &state,
        Some(&user),
        "team.task.added",
        &format!(
            "{} added a task{}: {}",
            user.first_name(),
            who,
            util::clip(task["title"].as_str().unwrap_or(""), 80)
        ),
        Some(("task", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("team.task.changed", json!({ "id": id }));
    Ok(Json(task))
}

/// `PATCH /api/team/tasks/{id}` with any of `{ title, notes, status, assignee_id, due_date, due_time, priority, sort,
/// ref_type, ref_id }` (`null` clears notes, assignee, due date, time and the link).
async fn update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(patch): Json<Value>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let obj = patch
        .as_object()
        .cloned()
        .ok_or_else(|| invalid("Please send the changes as a form."))?;
    let s = |k: &str| obj.get(k).and_then(|v| v.as_str()).map(str::to_string);
    let has = |k: &str| obj.contains_key(k);
    // Check everything before touching the database.
    let title = match s("title") {
        Some(t) => {
            let t = util::text(&t, 200, "task name")?;
            if t.is_empty() {
                return Err(invalid("Please give the task a name."));
            }
            Some(t)
        }
        None if has("title") => return Err(invalid("Please give the task a name.")),
        None => None,
    };
    let notes = if has("notes") {
        Some(util::opt_text(s("notes").as_deref(), 4000, "notes")?)
    } else {
        None
    };
    let status = match s("status") {
        Some(st) if STATUSES.contains(&st.as_str()) => Some(st),
        Some(_) => return Err(invalid("Please pick to do, doing or done.")),
        None => None,
    };
    let due = if has("due_date") {
        Some(check_due(s("due_date").as_deref())?)
    } else {
        None
    };
    let due_time = if has("due_time") {
        Some(check_time(s("due_time").as_deref())?)
    } else {
        None
    };
    let priority = match obj.get("priority") {
        Some(v) => Some(check_priority(
            v.as_i64().ok_or_else(|| invalid("Please pick normal, high or urgent."))?,
        )?),
        None => None,
    };
    let sort = match obj.get("sort") {
        Some(v) => Some(
            v.as_f64()
                .filter(|f| f.is_finite())
                .ok_or_else(|| invalid("We could not move that task."))?,
        ),
        None => None,
    };
    let reference = if has("ref_type") || has("ref_id") {
        Some(check_ref(s("ref_type").as_deref(), s("ref_id").as_deref())?)
    } else {
        None
    };
    let assignee_given = has("assignee_id");
    let assignee_in = s("assignee_id");
    let tid = id.clone();
    let me = user.clone();
    let today = time::today(time::tz(&state));
    let (before, after, noticed) = state
        .db
        .tx(move |tx| {
            let before = get_task(tx, &tid, &today)?;
            let now = time::now();
            let assignee = if assignee_given {
                Some(check_assignee(tx, assignee_in.as_deref())?)
            } else {
                None
            };
            if let Some(t) = &title {
                tx.execute("UPDATE tasks SET title = ?2 WHERE id = ?1", params![tid, t])?;
            }
            if let Some(n) = &notes {
                tx.execute("UPDATE tasks SET notes = ?2 WHERE id = ?1", params![tid, n])?;
            }
            if let Some(st) = &status {
                tx.execute(
                    "UPDATE tasks SET status = ?2,
                       done_at = CASE WHEN ?2 = 'done' THEN COALESCE(done_at, ?3) ELSE NULL END
                     WHERE id = ?1",
                    params![tid, st, now],
                )?;
            }
            if let Some(d) = &due {
                tx.execute("UPDATE tasks SET due_date = ?2 WHERE id = ?1", params![tid, d])?;
            }
            if let Some(t) = &due_time {
                tx.execute("UPDATE tasks SET due_time = ?2 WHERE id = ?1", params![tid, t])?;
            }
            // A time without a day means nothing: clearing the day clears the time.
            tx.execute("UPDATE tasks SET due_time = NULL WHERE id = ?1 AND due_date IS NULL", [&tid])?;
            if let Some(p) = priority {
                tx.execute("UPDATE tasks SET priority = ?2 WHERE id = ?1", params![tid, p])?;
            }
            if let Some(so) = sort {
                tx.execute("UPDATE tasks SET sort = ?2 WHERE id = ?1", params![tid, so])?;
            }
            if let Some((rt, ri)) = &reference {
                tx.execute(
                    "UPDATE tasks SET ref_type = ?2, ref_id = ?3 WHERE id = ?1",
                    params![tid, rt, ri],
                )?;
            }
            if let Some(a) = &assignee {
                tx.execute(
                    "UPDATE tasks SET assignee_id = ?2 WHERE id = ?1",
                    params![tid, a],
                )?;
            }
            tx.execute("UPDATE tasks SET updated_at = ?2 WHERE id = ?1", params![tid, now])?;
            let after = get_task(tx, &tid, &today)?;
            let mut noticed = Vec::new();
            if let Some(Some(a)) = &assignee {
                if before["assignee_id"].as_str() != Some(a.as_str()) && *a != me.id {
                    noticed = hq_core::notify::write(
                        tx,
                        &assign_notice(&me, a, &tid, after["title"].as_str().unwrap_or("")),
                    )?;
                }
            }
            Ok((before, after, noticed))
        })
        .await?;
    if !noticed.is_empty() {
        state
            .bus
            .publish("notify.new", json!({ "ids": noticed, "kind": "team", "to": "user" }));
    }
    let name = util::clip(after["title"].as_str().unwrap_or(""), 80);
    let first = user.first_name().to_string();
    let summary = if before["status"] != after["status"] {
        match after["status"].as_str() {
            Some("done") => Some(format!("{first} finished the task: {name}")),
            Some(s) => Some(format!("{first} moved the task {name} to {}", status_label(s))),
            None => None,
        }
    } else if before["assignee_id"] != after["assignee_id"] {
        Some(match after["assignee_name"].as_str() {
            Some(n) => format!("{first} gave the task {name} to {}", util::first_name(n)),
            None => format!("{first} unassigned the task {name}"),
        })
    } else if sort.is_some() && obj.len() == 1 {
        None // reordering on the board is not worth a line in the feed
    } else {
        Some(format!("{first} updated the task: {name}"))
    };
    if let Some(summary) = summary {
        audit::log(
            &state,
            Some(&user),
            "team.task.changed",
            &summary,
            Some(("task", &id)),
            json!({}),
        )
        .await?;
    }
    state.bus.publish("team.task.changed", json!({ "id": id }));
    Ok(Json(after))
}

/// `DELETE /api/team/tasks/{id}`: by whoever made it, whoever has it, or an owner or admin.
async fn remove(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let tid = id.clone();
    let me = user.clone();
    let title = state
        .db
        .tx(move |tx| {
            let row: Option<(String, Option<String>, Option<String>)> = tx
                .query_row(
                    "SELECT title, created_by, assignee_id FROM tasks WHERE id = ?1",
                    [&tid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((title, by, to)) = row else {
                return Err(not_found("task"));
            };
            let mine = by.as_deref() == Some(me.id.as_str()) || to.as_deref() == Some(me.id.as_str());
            if !mine && !me.can(Perm::ManagePeople) {
                return Err(forbidden(
                    "Only the person who made this task, the person doing it, or an owner or admin can delete it.",
                ));
            }
            tx.execute("DELETE FROM tasks WHERE id = ?1", [&tid])?;
            tx.execute("DELETE FROM team_task_reminders WHERE task_id = ?1", [&tid])?;
            Ok(title)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "team.task.deleted",
        &format!("{} deleted the task: {}", user.first_name(), util::clip(&title, 80)),
        Some(("task", &id)),
        json!({}),
    )
    .await?;
    state
        .bus
        .publish("team.task.changed", json!({ "id": id, "deleted": true }));
    Ok(Json(json!({ "ok": true })))
}

/// Reminds assignees of open tasks due today or earlier: at most once a day per task, and only from 8 in the
/// morning (campaign time). Safe to run twice. Returns how many reminders went out.
pub async fn send_reminders(state: &AppState, now: chrono::DateTime<chrono::Utc>) -> Result<usize> {
    let tz = time::tz(state);
    let local = now.with_timezone(&tz);
    if chrono::Timelike::hour(&local) < 8 {
        return Ok(0);
    }
    let today = time::local_date(now, tz);
    let ids = state
        .db
        .tx(move |tx| {
            let due = db::rows(
                tx,
                "SELECT id, title, assignee_id, due_date FROM tasks
                 WHERE status <> 'done' AND assignee_id IS NOT NULL AND due_date IS NOT NULL AND due_date <= ?1",
                [&today],
            )?;
            let mut out = Vec::new();
            for t in due {
                let tid = t["id"].as_str().unwrap_or_default();
                let fresh = tx.execute(
                    "INSERT OR IGNORE INTO team_task_reminders (task_id, day) VALUES (?1, ?2)",
                    params![tid, today],
                )?;
                if fresh == 0 {
                    continue;
                }
                let overdue = t["due_date"].as_str().unwrap_or("") < today.as_str();
                let title = util::clip(t["title"].as_str().unwrap_or(""), 80);
                let mut n = Notice::new(
                    To::User(t["assignee_id"].as_str().unwrap_or_default().to_string()),
                    "team",
                    &if overdue {
                        format!("Overdue: {title}")
                    } else {
                        format!("Due today: {title}")
                    },
                );
                n.route = Some(format!("/team/tasks?task={tid}"));
                n.tone = Some(if overdue { "rose" } else { "butter" }.into());
                out.extend(hq_core::notify::write(tx, &n)?);
            }
            Ok(out)
        })
        .await?;
    if !ids.is_empty() {
        state
            .bus
            .publish("notify.new", json!({ "ids": ids, "kind": "team", "to": "user" }));
    }
    Ok(ids.len())
}
