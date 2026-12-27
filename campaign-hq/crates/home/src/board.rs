//! Home's front-page board: the signed-in person's to-dos, sending a to-do or an announcement to the candidate (or
//! the team), and announcements with read receipts. Everything stays inside the app: nothing here emails or texts.
//!
//! To-dos are Team's tasks (the same `tasks` rows): this file only reads and writes the ones assigned to the person
//! asking, so it works for every role, including a viewer keeping their own list.
//!
//! Who may send to others: owners, admins and staff (the roles that run the campaign day to day). The candidate and
//! viewers may add to-dos for themselves only.
//!
//! Live: `team.task.changed` with the task id, `home.announcement.changed` with the announcement id (ids only).

use chrono::Timelike;
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

/// Owners, admins and staff may send to-dos and announcements to other people.
pub fn can_send(u: &User) -> bool {
    matches!(u.role, Role::Owner | Role::Admin | Role::Staff)
}

fn need_send(u: &User) -> Result<()> {
    if can_send(u) {
        Ok(())
    } else {
        Err(forbidden(
            "Only owners, admins and staff can send to-dos and announcements to other people. You can add your own to-dos.",
        ))
    }
}

/// Trims text and checks its length; `what` finishes "Please keep the ... under N characters."
fn text(s: &str, max: usize, what: &str) -> Result<String> {
    let t = s.trim();
    if t.chars().count() > max {
        return Err(invalid(format!(
            "Please keep the {what} under {max} characters."
        )));
    }
    Ok(t.to_string())
}

fn opt_text(s: Option<&str>, max: usize, what: &str) -> Result<Option<String>> {
    match s {
        None => Ok(None),
        Some(s) => {
            let t = text(s, max, what)?;
            Ok((!t.is_empty()).then_some(t))
        }
    }
}

/// The first `n` characters on one line, with "..." when cut.
pub fn clip(s: &str, n: usize) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() <= n {
        return s;
    }
    let mut out: String = s.chars().take(n.saturating_sub(3)).collect();
    out = out.trim_end().to_string();
    out.push_str("...");
    out
}

fn first_name(name: &str) -> String {
    name.split_whitespace().next().unwrap_or(name).to_string()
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

/// `HH:MM` (24 hour), only allowed with a date.
fn check_time(t: Option<&str>, has_date: bool) -> Result<Option<String>> {
    match t.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(t) => {
            let ok = chrono::NaiveTime::parse_from_str(t, "%H:%M").is_ok() && t.len() == 5;
            if !ok {
                return Err(invalid("Please use a time like 14:30."));
            }
            if !has_date {
                return Err(invalid("Please pick a day for the time too."));
            }
            Ok(Some(t.to_string()))
        }
    }
}

fn check_priority(p: i64) -> Result<i64> {
    if (0..=2).contains(&p) {
        Ok(p)
    } else {
        Err(invalid("Please pick normal, high or urgent."))
    }
}

/// The candidate (the first active person with the candidate role), as `{ id, name, first_name, tone }`.
pub fn candidate(c: &Connection) -> Result<Option<Value>> {
    let row = db::row(
        c,
        "SELECT id, name, tone FROM users WHERE role = 'candidate' AND disabled_at IS NULL
         ORDER BY created_at, id LIMIT 1",
        [],
    )?;
    Ok(row.map(|mut r| {
        let f = first_name(r["name"].as_str().unwrap_or(""));
        r["first_name"] = json!(f);
        r
    }))
}

fn active_user(c: &Connection, id: &str) -> Result<Option<(String, String)>> {
    Ok(c.query_row(
        "SELECT id, name FROM users WHERE id = ?1 AND disabled_at IS NULL",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?)
}

// ------------------------------------------------------------------------------------------------- to-dos

const TODO_COLS: &str = "t.id, t.title, t.notes, t.status, t.assignee_id, t.due_date, t.due_time, t.priority, t.created_by,
    c.name AS created_by_name, t.created_at, t.updated_at, t.done_at";

fn decorate(mut t: Value, me: &str, today: &str, hhmm: &str) -> Value {
    let due = t["due_date"].as_str().unwrap_or("").to_string();
    let at = t["due_time"].as_str().unwrap_or("").to_string();
    let open = t["status"].as_str() != Some("done");
    let late = !due.is_empty()
        && (due.as_str() < today || (due == today && !at.is_empty() && at.as_str() < hhmm));
    t["overdue"] = json!(open && late);
    t["due_today"] = json!(open && due == today);
    t["done"] = json!(!open);
    let from = t["created_by"].as_str().unwrap_or("");
    t["sent_by_other"] = json!(!from.is_empty() && from != me);
    t
}

fn now_hhmm(state: &AppState) -> String {
    let local = time::now_utc().with_timezone(&time::tz(state));
    format!("{:02}:{:02}", local.hour(), local.minute())
}

fn get_todo(c: &Connection, id: &str, me: &str, today: &str, hhmm: &str) -> Result<Value> {
    let t = db::row(
        c,
        &format!("SELECT {TODO_COLS} FROM tasks t LEFT JOIN users c ON c.id = t.created_by WHERE t.id = ?1"),
        [id],
    )?
    .ok_or_else(|| not_found("to-do"))?;
    Ok(decorate(t, me, today, hhmm))
}

/// `GET /api/home/todos`: `{ items, counts: { open, overdue }, today }`. The person's own open to-dos (soonest first),
/// then the ones they finished in the last 12 hours, so a tick does not make a row vanish at once.
pub async fn todos(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    let today = time::today(time::tz(&state));
    let hhmm = now_hhmm(&state);
    let since = time::fmt(time::now_utc() - chrono::Duration::hours(12));
    let me = user.id.clone();
    let (items, td) = (today.clone(), hhmm.clone());
    let rows = state
        .db
        .call(move |c| {
            db::rows(
                c,
                &format!(
                    "SELECT {TODO_COLS} FROM tasks t LEFT JOIN users c ON c.id = t.created_by
                     WHERE t.assignee_id = ?1 AND (t.status <> 'done' OR t.done_at >= ?2)
                     ORDER BY t.status = 'done', t.due_date IS NULL, t.due_date, t.due_time IS NULL, t.due_time,
                              t.priority DESC, t.created_at DESC
                     LIMIT 100"
                ),
                params![me, since],
            )
        })
        .await?;
    let list: Vec<Value> = rows
        .into_iter()
        .map(|t| decorate(t, &user.id, &items, &td))
        .collect();
    let open = list.iter().filter(|t| t["done"] == json!(false)).count();
    let overdue = list.iter().filter(|t| t["overdue"] == json!(true)).count();
    Ok(Json(
        json!({ "items": list, "counts": { "open": open, "overdue": overdue }, "today": today, "now": hhmm }),
    ))
}

#[derive(Deserialize)]
pub struct TodoBody {
    #[serde(default)]
    title: String,
    notes: Option<String>,
    due_date: Option<String>,
    due_time: Option<String>,
    #[serde(default)]
    priority: i64,
    /// Who it is for (sending only). Empty means the candidate.
    to: Option<String>,
}

struct CleanTodo {
    title: String,
    notes: Option<String>,
    due: Option<String>,
    at: Option<String>,
    priority: i64,
}

fn clean_todo(b: &TodoBody) -> Result<CleanTodo> {
    let title = text(&b.title, 200, "to-do")?;
    if title.is_empty() {
        return Err(invalid("Please say what needs doing."));
    }
    let notes = opt_text(b.notes.as_deref(), 4000, "note")?;
    let due = check_due(b.due_date.as_deref())?;
    let at = check_time(b.due_time.as_deref(), due.is_some())?;
    Ok(CleanTodo {
        title,
        notes,
        due,
        at,
        priority: check_priority(b.priority)?,
    })
}

fn insert_task(tx: &Transaction, id: &str, t: &CleanTodo, assignee: &str, by: &str) -> Result<()> {
    let now = time::now();
    let sort: f64 = db::one(tx, "SELECT COALESCE(MIN(sort), 0) - 1 FROM tasks", [])?;
    tx.execute(
        "INSERT INTO tasks (id, title, notes, status, assignee_id, due_date, due_time, priority, sort, created_by,
           created_at, updated_at)
         VALUES (?1, ?2, ?3, 'todo', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
        params![id, t.title, t.notes, assignee, t.due, t.at, t.priority, sort, by, now],
    )?;
    Ok(())
}

/// `POST /api/home/todos` with `{ title, notes, due_date, due_time, priority }`: a to-do for yourself. Everyone
/// signed in may keep their own list.
pub async fn add_todo(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<TodoBody>,
) -> Result<Json<Value>> {
    let t = clean_todo(&b)?;
    let id = ids::new_id("tsk");
    let (tid, me) = (id.clone(), user.id.clone());
    let today = time::today(time::tz(&state));
    let hhmm = now_hhmm(&state);
    let title = t.title.clone();
    let row = state
        .db
        .tx(move |tx| {
            insert_task(tx, &tid, &t, &me, &me)?;
            get_todo(tx, &tid, &me, &today, &hhmm)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "team.task.added",
        &format!("{} added a to-do: {}", user.first_name(), clip(&title, 80)),
        Some(("task", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("team.task.changed", json!({ "id": id }));
    Ok(Json(row))
}

#[derive(Deserialize)]
pub struct TickBody {
    done: bool,
}

/// `PATCH /api/home/todos/{id}` with `{ done }`: tick or untick one of your own to-dos (or one you sent). When the
/// candidate finishes a to-do someone sent them, the sender hears about it under the bell.
pub async fn tick_todo(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<TickBody>,
) -> Result<Json<Value>> {
    if !ids::is_id(&id, "tsk") {
        return Err(not_found("to-do"));
    }
    let (tid, me) = (id.clone(), user.clone());
    let today = time::today(time::tz(&state));
    let hhmm = now_hhmm(&state);
    let first = user.first_name().to_string();
    let (row, before_done, noticed) = state
        .db
        .tx(move |tx| {
            let before = get_todo(tx, &tid, &me.id, &today, &hhmm)?;
            let mine = before["assignee_id"].as_str() == Some(me.id.as_str())
                || before["created_by"].as_str() == Some(me.id.as_str());
            if !mine {
                return Err(forbidden("You can only tick your own to-dos."));
            }
            let was = before["done"] == json!(true);
            let now = time::now();
            if b.done {
                tx.execute(
                    "UPDATE tasks SET status = 'done', done_at = COALESCE(done_at, ?2), updated_at = ?2 WHERE id = ?1",
                    params![tid, now],
                )?;
            } else {
                tx.execute(
                    "UPDATE tasks SET status = 'todo', done_at = NULL, updated_at = ?2 WHERE id = ?1",
                    params![tid, now],
                )?;
            }
            let after = get_todo(tx, &tid, &me.id, &today, &hhmm)?;
            let mut noticed = Vec::new();
            let sender = before["created_by"].as_str().unwrap_or("");
            if b.done && !was && !sender.is_empty() && sender != me.id {
                let mut n = Notice::new(
                    To::User(sender.to_string()),
                    "team",
                    &format!("{first} finished: {}", clip(after["title"].as_str().unwrap_or(""), 80)),
                );
                n.route = Some(format!("/team/tasks?task={tid}"));
                n.tone = Some("mint".into());
                noticed = hq_core::notify::write(tx, &n)?;
            }
            Ok((after, was, noticed))
        })
        .await?;
    if !noticed.is_empty() {
        state.bus.publish(
            "notify.new",
            json!({ "ids": noticed, "kind": "team", "to": "user" }),
        );
    }
    if b.done != before_done {
        let name = clip(row["title"].as_str().unwrap_or(""), 80);
        let summary = if b.done {
            format!("{} finished the task: {name}", user.first_name())
        } else {
            format!("{} moved the task {name} to to do", user.first_name())
        };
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
    Ok(Json(row))
}

// ------------------------------------------------------------------------------------------------- sending

/// `GET /api/home/send/options` (owners, admins, staff): who things can be sent to:
/// `{ candidate: { id, name, first_name, tone } | null, people: [{ id, name, role, tone }] }` (everyone active but you).
pub async fn send_options(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> Result<Json<Value>> {
    need_send(&user)?;
    let me = user.id.clone();
    let out = state
        .db
        .call(move |c| {
            let cand = candidate(c)?;
            let people = db::rows(
                c,
                "SELECT id, name, role, tone FROM users WHERE disabled_at IS NULL AND id <> ?1
                 ORDER BY CASE role WHEN 'candidate' THEN 0 WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 WHEN 'staff' THEN 3 ELSE 4 END,
                          name COLLATE NOCASE",
                [&me],
            )?;
            Ok(json!({ "candidate": cand, "people": people }))
        })
        .await?;
    Ok(Json(out))
}

/// `POST /api/home/send/todo` with `{ title, notes, due_date, due_time, priority, to }` (owners, admins, staff): a
/// to-do for the candidate (or for `to`). It shows on their Home and under their bell.
pub async fn send_todo(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<TodoBody>,
) -> Result<Json<Value>> {
    need_send(&user)?;
    let t = clean_todo(&b)?;
    let id = ids::new_id("tsk");
    let (tid, me) = (id.clone(), user.clone());
    let to_in =
        b.to.clone()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
    let today = time::today(time::tz(&state));
    let hhmm = now_hhmm(&state);
    let (row, to_name, noticed) = state
        .db
        .tx(move |tx| {
            let (to_id, to_name) = match to_in {
                Some(to) => active_user(tx, &to)?.ok_or_else(|| invalid("Please pick someone on the team."))?,
                None => {
                    let cand = candidate(tx)?.ok_or_else(|| {
                        invalid("There is no candidate on the team yet. Invite them on Settings, Team members first.")
                    })?;
                    (
                        cand["id"].as_str().unwrap_or_default().to_string(),
                        cand["name"].as_str().unwrap_or_default().to_string(),
                    )
                }
            };
            let title = t.title.clone();
            insert_task(tx, &tid, &t, &to_id, &me.id)?;
            let mut noticed = Vec::new();
            if to_id != me.id {
                let mut n = Notice::new(
                    To::User(to_id.clone()),
                    "team",
                    &format!("{} sent you a to-do: {}", me.first_name(), clip(&title, 80)),
                );
                n.route = Some("/".into());
                n.tone = Some("sky".into());
                noticed = hq_core::notify::write(tx, &n)?;
            }
            Ok((get_todo(tx, &tid, &me.id, &today, &hhmm)?, to_name, noticed))
        })
        .await?;
    if !noticed.is_empty() {
        state.bus.publish(
            "notify.new",
            json!({ "ids": noticed, "kind": "team", "to": "user" }),
        );
    }
    audit::log(
        &state,
        Some(&user),
        "team.task.added",
        &format!(
            "{} sent {} a to-do: {}",
            user.first_name(),
            first_name(&to_name),
            clip(row["title"].as_str().unwrap_or(""), 80)
        ),
        Some(("task", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("team.task.changed", json!({ "id": id }));
    Ok(Json(row))
}

// ------------------------------------------------------------------------------------------------- announcements

#[derive(Deserialize)]
pub struct AnnounceBody {
    #[serde(default)]
    headline: String,
    body: Option<String>,
    /// normal | big
    importance: Option<String>,
    /// candidate (default) | team | people
    audience: Option<String>,
    #[serde(default)]
    people: Vec<String>,
}

/// `POST /api/home/announcements` with `{ headline, body, importance: "normal" | "big", audience: "candidate" |
/// "team" | "people", people: [ids] }` (owners, admins, staff). Each person gets a line under the bell; a big one
/// also stays at the top of their Home until they press Got it.
pub async fn announce(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<AnnounceBody>,
) -> Result<Json<Value>> {
    need_send(&user)?;
    let headline = text(&b.headline, 120, "headline")?;
    if headline.is_empty() {
        return Err(invalid("Please write a headline."));
    }
    let body = opt_text(b.body.as_deref(), 2000, "message")?;
    let importance = match b.importance.as_deref().unwrap_or("normal") {
        "normal" => "normal",
        "big" => "big",
        _ => return Err(invalid("Please pick normal or big.")),
    };
    let audience = match b.audience.as_deref().unwrap_or("candidate") {
        "candidate" => "candidate",
        "team" => "team",
        "people" => "people",
        _ => return Err(invalid("Please pick who it is for.")),
    };
    if b.people.len() > 200 {
        return Err(invalid("Please pick fewer people."));
    }
    let picked = b.people.clone();
    let id = ids::new_id("ann");
    let (aid, me) = (id.clone(), user.clone());
    let (h2, b2) = (headline.clone(), body.clone());
    let (names, noticed) = state
        .db
        .tx(move |tx| {
            let mut to: Vec<(String, String)> = Vec::new();
            match audience {
                "candidate" => {
                    let cand = candidate(tx)?.ok_or_else(|| {
                        invalid("There is no candidate on the team yet. Invite them on Settings, Team members first.")
                    })?;
                    to.push((
                        cand["id"].as_str().unwrap_or_default().to_string(),
                        cand["name"].as_str().unwrap_or_default().to_string(),
                    ));
                }
                "team" => {
                    let mut st = tx.prepare("SELECT id, name FROM users WHERE disabled_at IS NULL AND id <> ?1 ORDER BY name")?;
                    let rows = st.query_map([&me.id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
                    for r in rows {
                        to.push(r?);
                    }
                }
                _ => {
                    for p in &picked {
                        let p = p.trim();
                        if p.is_empty() || p == me.id || to.iter().any(|(i, _)| i == p) {
                            continue;
                        }
                        to.push(active_user(tx, p)?.ok_or_else(|| invalid("Please pick people who are on the team."))?);
                    }
                }
            }
            to.retain(|(i, _)| *i != me.id);
            if to.is_empty() {
                return Err(invalid("Please pick who it is for."));
            }
            let now = time::now();
            tx.execute(
                "INSERT INTO announcements (id, headline, body, importance, audience, sent_by, sent_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![aid, h2, b2, importance, audience, me.id, now],
            )?;
            let mut noticed = Vec::new();
            for (uid, _) in &to {
                tx.execute(
                    "INSERT INTO announcement_recipients (announcement_id, user_id) VALUES (?1, ?2)",
                    params![aid, uid],
                )?;
                let title = if importance == "big" {
                    format!("Big announcement from {}: {}", me.first_name(), clip(&h2, 80))
                } else {
                    format!("{}: {}", me.first_name(), clip(&h2, 80))
                };
                let mut n = Notice::new(To::User(uid.clone()), "announcement", &title);
                n.body = b2.as_deref().map(|s| clip(s, 140));
                n.route = Some("/".into());
                n.tone = Some(if importance == "big" { "rose" } else { "sky" }.into());
                noticed.extend(hq_core::notify::write(tx, &n)?);
            }
            Ok((to.into_iter().map(|(_, n)| n).collect::<Vec<_>>(), noticed))
        })
        .await?;
    if !noticed.is_empty() {
        state.bus.publish(
            "notify.new",
            json!({ "ids": noticed, "kind": "announcement", "to": "user" }),
        );
    }
    let who = match audience {
        "team" => "the team".to_string(),
        _ if names.len() == 1 => first_name(&names[0]),
        _ => format!("{} people", names.len()),
    };
    audit::log(
        &state,
        Some(&user),
        "home.announcement.sent",
        &format!(
            "{} sent {}announcement to {who}: {}",
            user.first_name(),
            if importance == "big" { "a big " } else { "an " },
            clip(&headline, 80)
        ),
        Some(("announcement", &id)),
        json!({}),
    )
    .await?;
    state
        .bus
        .publish("home.announcement.changed", json!({ "id": id }));
    let me = user.clone();
    let aid = id.clone();
    let out = state.db.call(move |c| sent_one(c, &aid, &me)).await?;
    Ok(Json(out))
}

const ANN_COLS: &str =
    "a.id, a.headline, a.body, a.importance, a.audience, a.sent_by, s.name AS sent_by_name,
    s.tone AS sent_by_tone, a.sent_at";

/// One announcement as its sender sees it, with who has read it.
fn sent_one(c: &Connection, id: &str, viewer: &User) -> Result<Value> {
    let mut a = db::row(
        c,
        &format!("SELECT {ANN_COLS} FROM announcements a LEFT JOIN users s ON s.id = a.sent_by WHERE a.id = ?1"),
        [id],
    )?
    .ok_or_else(|| not_found("announcement"))?;
    let recipients = db::rows(
        c,
        "SELECT u.id, u.name, u.tone, r.read_at FROM announcement_recipients r JOIN users u ON u.id = r.user_id
         WHERE r.announcement_id = ?1 ORDER BY r.read_at IS NULL, r.read_at, u.name",
        [id],
    )?;
    let read = recipients
        .iter()
        .filter(|r| !r["read_at"].is_null())
        .count();
    a["recipients"] = json!(recipients);
    a["read_count"] = json!(read);
    a["total"] = json!(recipients.len());
    a["mine"] = json!(a["sent_by"].as_str() == Some(viewer.id.as_str()));
    Ok(a)
}

/// `GET /api/home/announcements`: `{ big: [...], items: [...], sent: [...], can_send }`.
/// `big` are big announcements to you that you have not pressed Got it on (oldest first); `items` everything sent to
/// you in the last 30 days (newest first, with `read_at`); `sent` (owners, admins and staff) what you sent, with who
/// has read it (owners and admins see everything the team sent).
pub async fn announcements(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> Result<Json<Value>> {
    let since = time::fmt(time::now_utc() - chrono::Duration::days(30));
    let u = user.clone();
    let out = state
        .db
        .call(move |c| {
            let big = db::rows(
                c,
                &format!(
                    "SELECT {ANN_COLS}, r.read_at FROM announcements a
                     JOIN announcement_recipients r ON r.announcement_id = a.id AND r.user_id = ?1
                     LEFT JOIN users s ON s.id = a.sent_by
                     WHERE a.importance = 'big' AND r.read_at IS NULL AND a.withdrawn_at IS NULL
                     ORDER BY a.sent_at, a.id LIMIT 10"
                ),
                [&u.id],
            )?;
            let items = db::rows(
                c,
                &format!(
                    "SELECT {ANN_COLS}, r.read_at FROM announcements a
                     JOIN announcement_recipients r ON r.announcement_id = a.id AND r.user_id = ?1
                     LEFT JOIN users s ON s.id = a.sent_by
                     WHERE a.withdrawn_at IS NULL AND (a.sent_at >= ?2 OR r.read_at IS NULL)
                     ORDER BY a.sent_at DESC, a.id DESC LIMIT 30"
                ),
                params![u.id, since],
            )?;
            let mut sent = Vec::new();
            if can_send(&u) {
                let everyone = matches!(u.role, Role::Owner | Role::Admin);
                let ids: Vec<String> = {
                    let mut st = c.prepare(
                        "SELECT id FROM announcements WHERE withdrawn_at IS NULL AND sent_at >= ?1
                           AND (?2 = 1 OR sent_by = ?3)
                         ORDER BY sent_at DESC, id DESC LIMIT 20",
                    )?;
                    let rows = st.query_map(params![since, everyone as i64, u.id], |r| r.get::<_, String>(0))?;
                    rows.collect::<rusqlite::Result<_>>()?
                };
                for id in ids {
                    sent.push(sent_one(c, &id, &u)?);
                }
            }
            let unread: i64 = db::one(
                c,
                "SELECT COUNT(*) FROM announcement_recipients r JOIN announcements a ON a.id = r.announcement_id
                 WHERE r.user_id = ?1 AND r.read_at IS NULL AND a.withdrawn_at IS NULL",
                [&u.id],
            )?;
            Ok(json!({ "big": big, "items": items, "sent": sent, "unread": unread, "can_send": can_send(&u) }))
        })
        .await?;
    Ok(Json(out))
}

/// `POST /api/home/announcements/{id}/read`: Got it. Only someone it was sent to can mark it read; the sender then
/// sees it as read.
pub async fn read_announcement(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    if !ids::is_id(&id, "ann") {
        return Err(not_found("announcement"));
    }
    let (aid, me) = (id.clone(), user.id.clone());
    let read_at = state
        .db
        .tx(move |tx| {
            let row: Option<Option<String>> = tx
                .query_row(
                    "SELECT read_at FROM announcement_recipients WHERE announcement_id = ?1 AND user_id = ?2",
                    params![aid, me],
                    |r| r.get(0),
                )
                .optional()?;
            match row {
                None => Err(not_found("announcement")),
                Some(Some(at)) => Ok(at),
                Some(None) => {
                    let now = time::now();
                    tx.execute(
                        "UPDATE announcement_recipients SET read_at = ?3 WHERE announcement_id = ?1 AND user_id = ?2",
                        params![aid, me, now],
                    )?;
                    Ok(now)
                }
            }
        })
        .await?;
    state
        .bus
        .publish("home.announcement.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id, "read_at": read_at })))
}

/// `DELETE /api/home/announcements/{id}`: takes an announcement back (its sender, or an owner or admin). It leaves
/// everyone's Home; the bell lines already sent stay.
pub async fn withdraw(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    if !ids::is_id(&id, "ann") {
        return Err(not_found("announcement"));
    }
    let (aid, me) = (id.clone(), user.clone());
    let headline = state
        .db
        .tx(move |tx| {
            let row: Option<(String, Option<String>)> = tx
                .query_row(
                    "SELECT headline, sent_by FROM announcements WHERE id = ?1 AND withdrawn_at IS NULL",
                    [&aid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((headline, by)) = row else {
                return Err(not_found("announcement"));
            };
            let allowed = by.as_deref() == Some(me.id.as_str()) || matches!(me.role, Role::Owner | Role::Admin);
            if !allowed {
                return Err(forbidden("Only the person who sent it, or an owner or admin, can take it back."));
            }
            tx.execute("UPDATE announcements SET withdrawn_at = ?2 WHERE id = ?1", params![aid, time::now()])?;
            Ok(headline)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "home.announcement.withdrawn",
        &format!(
            "{} took back the announcement: {}",
            user.first_name(),
            clip(&headline, 80)
        ),
        Some(("announcement", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish(
        "home.announcement.changed",
        json!({ "id": id, "withdrawn": true }),
    );
    Ok(Json(json!({ "ok": true })))
}
