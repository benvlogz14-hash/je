//! Notes: a shared note system. A note is private (only its owner), shared with chosen people (each may view or
//! edit) or shared with the whole team (view, or edit). Each person can pin a note and keep it as a sticky note on
//! their own Stickies board, where it sits where they put it.
//!
//! Notes are open to everyone signed in, but a viewer only reads: they never make or change notes, and a note shared
//! with them is read-only for them whatever the share says. Nobody ever sees a note that is not theirs or shared with
//! them (a private note answers "not found" to everyone else).
//!
//! Edits carry the version they started from; a change on top of a newer version is refused with "Someone else just
//! changed this note" (the page offers to load the new one). Deleting keeps the note for Undo.
//!
//! Live: `team.note.changed` with `{ id }` (and `version` after an edit), ids only.

use hq_core::auth::User;
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;
use rusqlite::types::Value as SqlValue;

use crate::util;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/notes", get(list).post(create))
        .route("/notes/{id}", get(one).patch(update).delete(remove))
        .route("/notes/{id}/share", put(share))
        .route("/notes/{id}/prefs", post(prefs))
        .route("/notes/{id}/restore", post(restore))
}

const MAX_BODY: usize = 20_000;

fn is_viewer(u: &User) -> bool {
    u.role == Role::Viewer
}

/// What one person may do with one note.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Access {
    see: bool,
    edit: bool,
    owner: bool,
}

fn access(c: &Connection, note_id: &str, u: &User) -> Result<Option<(Access, Value)>> {
    let Some(n) = db::row(
        c,
        "SELECT id, owner_id, share, team_can_edit, version, title, deleted_at FROM notes WHERE id = ?1",
        [note_id],
    )?
    else {
        return Ok(None);
    };
    let owner = n["owner_id"].as_str() == Some(u.id.as_str());
    let share: Option<i64> = c
        .query_row(
            "SELECT can_edit FROM note_shares WHERE note_id = ?1 AND user_id = ?2",
            params![note_id, u.id],
            |r| r.get(0),
        )
        .optional()?;
    let team = n["share"].as_str() == Some("team");
    let people = n["share"].as_str() == Some("people");
    let see = owner || team || (people && share.is_some());
    let edit = !is_viewer(u)
        && (owner
            || (team && n["team_can_edit"].as_i64() == Some(1))
            || (people && share == Some(1)));
    Ok(Some((Access { see, edit, owner }, n)))
}

/// The note if this person may see it (not deleted, unless `deleted_ok`), else "not found".
fn need(c: &Connection, id: &str, u: &User, deleted_ok: bool) -> Result<(Access, Value)> {
    match access(c, id, u)? {
        Some((a, n)) if a.see && (deleted_ok || n["deleted_at"].is_null()) => Ok((a, n)),
        _ => Err(not_found("note")),
    }
}

const NOTE_COLS: &str = "n.id, n.owner_id, o.name AS owner_name, o.tone AS owner_tone, n.title, n.body, n.color, n.tags_json,
    n.share, n.team_can_edit, n.version, n.created_at, n.updated_at, n.updated_by, b.name AS updated_by_name, n.deleted_at,
    COALESCE(p.pinned, 0) AS pinned, COALESCE(p.sticky, 0) AS sticky, COALESCE(p.x, 0) AS x, COALESCE(p.y, 0) AS y,
    COALESCE(p.z, 0) AS z, s.can_edit AS my_share_edit";

/// The FROM part, joined for the person `?1`.
const NOTE_FROM: &str = "FROM notes n
    LEFT JOIN users o ON o.id = n.owner_id
    LEFT JOIN users b ON b.id = n.updated_by
    LEFT JOIN note_prefs p ON p.note_id = n.id AND p.user_id = ?1
    LEFT JOIN note_shares s ON s.note_id = n.id AND s.user_id = ?1";

/// Who may see a note, as SQL over `n` and `s` for the person `?1`.
const VISIBLE: &str =
    "(n.owner_id = ?1 OR n.share = 'team' OR (n.share = 'people' AND s.user_id IS NOT NULL))";

fn decorate(c: &Connection, mut n: Value, u: &User) -> Result<Value> {
    let owner = n["owner_id"].as_str() == Some(u.id.as_str());
    let share = n["share"].as_str().unwrap_or("private").to_string();
    let edit = !is_viewer(u)
        && (owner
            || (share == "team" && n["team_can_edit"].as_i64() == Some(1))
            || (share == "people" && n["my_share_edit"].as_i64() == Some(1)));
    // db::rows reads `tags_json` as JSON and names it `tags`.
    if !n["tags"].is_array() {
        n["tags"] = json!([]);
    }
    if let Some(o) = n.as_object_mut() {
        o.remove("my_share_edit");
    }
    n["mine"] = json!(owner);
    n["can_edit"] = json!(edit);
    n["can_share"] = json!(owner && !is_viewer(u));
    // Only the owner sees exactly who a note is shared with; others see how many.
    let shared = db::rows(
        c,
        "SELECT u.id, u.name, u.tone, u.role, s.can_edit FROM note_shares s JOIN users u ON u.id = s.user_id
         WHERE s.note_id = ?1 ORDER BY u.name COLLATE NOCASE",
        [n["id"].as_str().unwrap_or("")],
    )?;
    n["shared_count"] = json!(shared.len());
    n["shared_with"] = if owner { json!(shared) } else { Value::Null };
    Ok(n)
}

fn get_note(c: &Connection, id: &str, u: &User) -> Result<Value> {
    let n = db::row(
        c,
        &format!("SELECT {NOTE_COLS} {NOTE_FROM} WHERE n.id = ?2"),
        params![u.id, id],
    )?
    .ok_or_else(|| not_found("note"))?;
    decorate(c, n, u)
}

#[derive(Deserialize, Default)]
struct ListQuery {
    q: Option<String>,
    tag: Option<String>,
    /// all (default) | mine | shared (with me by someone else) | stickies
    show: Option<String>,
}

/// `GET /api/team/notes?q&tag&show`: `{ items, tags }`, pinned first, then the most recently changed.
async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(q): Query<ListQuery>,
) -> Result<Json<Value>> {
    let mut wh: Vec<String> = vec![VISIBLE.into(), "n.deleted_at IS NULL".into()];
    let mut args: Vec<SqlValue> = vec![SqlValue::Text(user.id.clone())];
    if let Some(text) = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        args.push(SqlValue::Text(util::like(&util::clip(text, 100))));
        let p = args.len();
        wh.push(format!("(n.title LIKE ?{p} ESCAPE '\\' OR n.body LIKE ?{p} ESCAPE '\\' OR n.tags_json LIKE ?{p} ESCAPE '\\')"));
    }
    match q.show.as_deref().unwrap_or("all") {
        "all" => {}
        "mine" => wh.push("n.owner_id = ?1".into()),
        "shared" => wh.push("n.owner_id <> ?1".into()),
        "stickies" => wh.push("COALESCE(p.sticky, 0) = 1".into()),
        _ => return Err(invalid("Please pick which notes to show from the list.")),
    }
    let tag = q
        .tag
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase());
    let sql = format!(
        "SELECT {NOTE_COLS} {NOTE_FROM} WHERE {} ORDER BY COALESCE(p.pinned, 0) DESC, n.updated_at DESC, n.id DESC LIMIT 500",
        wh.join(" AND ")
    );
    let u = user.clone();
    let out = state
        .db
        .call(move |c| {
            let rows = db::rows(c, &sql, rusqlite::params_from_iter(args.iter()))?;
            let mut items = Vec::new();
            let mut tags: Vec<String> = Vec::new();
            for r in rows {
                let n = decorate(c, r, &u)?;
                let note_tags: Vec<String> = n["tags"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(|t| t.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                for t in &note_tags {
                    if !tags.iter().any(|x| x.eq_ignore_ascii_case(t)) {
                        tags.push(t.clone());
                    }
                }
                if let Some(want) = &tag {
                    if !note_tags.iter().any(|t| t.to_lowercase() == *want) {
                        continue;
                    }
                }
                items.push(n);
            }
            tags.sort_by_key(|t| t.to_lowercase());
            Ok(json!({ "items": items, "tags": tags }))
        })
        .await?;
    Ok(Json(out))
}

/// `GET /api/team/notes/{id}`
async fn one(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    let out = state
        .db
        .call(move |c| {
            need(c, &id, &user, false)?;
            get_note(c, &id, &user)
        })
        .await?;
    Ok(Json(out))
}

fn clean_tags(v: &Value) -> Result<Vec<String>> {
    let Some(list) = v.as_array() else {
        return Err(invalid("Please send tags as a list."));
    };
    let mut out: Vec<String> = Vec::new();
    for t in list {
        let t = t
            .as_str()
            .unwrap_or("")
            .trim()
            .trim_start_matches('#')
            .to_string();
        if t.is_empty() {
            continue;
        }
        if t.chars().count() > 30 {
            return Err(invalid("Please keep each tag under 30 characters."));
        }
        if t.chars().any(|c| c.is_control()) {
            return Err(invalid("That tag has characters we cannot use."));
        }
        if !out.iter().any(|x| x.eq_ignore_ascii_case(&t)) {
            out.push(t);
        }
    }
    if out.len() > 10 {
        return Err(invalid("Please use at most 10 tags on a note."));
    }
    Ok(out)
}

fn clean_body(s: &str) -> Result<String> {
    // The body keeps its own line breaks and spaces (checklists and lists depend on them).
    if s.chars().count() > MAX_BODY {
        return Err(invalid(format!(
            "Please keep a note under {MAX_BODY} characters."
        )));
    }
    Ok(s.trim_end().to_string())
}

#[derive(Deserialize)]
struct NewBody {
    #[serde(default)]
    title: String,
    #[serde(default)]
    body: String,
    color: Option<String>,
    #[serde(default)]
    tags: Option<Value>,
    /// Start as a sticky note on your board.
    #[serde(default)]
    sticky: bool,
    #[serde(default)]
    pinned: bool,
}

/// `POST /api/team/notes` with `{ title, body, color, tags, sticky, pinned }`: a new private note. Not for viewers.
async fn create(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<NewBody>,
) -> Result<Json<Value>> {
    if is_viewer(&user) {
        return Err(forbidden(
            "Viewers can read notes shared with them, but cannot make notes.",
        ));
    }
    let title = util::text(&b.title, 200, "title")?;
    let body = clean_body(&b.body)?;
    let color = util::tone(b.color.as_deref().unwrap_or("butter"))?;
    let tags = match &b.tags {
        Some(t) => clean_tags(t)?,
        None => Vec::new(),
    };
    let id = ids::new_id("not");
    let (nid, u) = (id.clone(), user.clone());
    let out = state
        .db
        .tx(move |tx| {
            let now = time::now();
            tx.execute(
                "INSERT INTO notes (id, owner_id, title, body, color, tags_json, created_at, updated_at, updated_by)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?2)",
                params![nid, u.id, title, body, color, serde_json::to_string(&tags)?, now],
            )?;
            if b.sticky || b.pinned {
                let z: i64 = db::one(tx, "SELECT COALESCE(MAX(z), 0) + 1 FROM note_prefs WHERE user_id = ?1", [&u.id])?;
                let count: i64 = db::one(tx, "SELECT COUNT(*) FROM note_prefs WHERE user_id = ?1 AND sticky = 1", [&u.id])?;
                // New stickies land in a loose grid so they do not cover each other.
                let (x, y) = (((count % 4) as f64) * 0.24 + 0.01, ((count / 4) as f64) * 230.0 + 12.0);
                tx.execute(
                    "INSERT INTO note_prefs (note_id, user_id, pinned, sticky, x, y, z) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![nid, u.id, b.pinned as i64, b.sticky as i64, x, y, z],
                )?;
            }
            get_note(tx, &nid, &u)
        })
        .await?;
    state.bus.publish("team.note.changed", json!({ "id": id }));
    Ok(Json(out))
}

/// `PATCH /api/team/notes/{id}` with `{ version, title?, body?, color?, tags? }`: a change by someone who may edit.
/// `version` is the one the change started from; if the note has moved on since, the reply is 409 "Someone else just
/// changed this note" and nothing is saved.
async fn update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(patch): Json<Value>,
) -> Result<Json<Value>> {
    let obj = patch
        .as_object()
        .cloned()
        .ok_or_else(|| invalid("Please send the changes as a form."))?;
    let version = obj
        .get("version")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| invalid("Please reload the note and try again."))?;
    let title = match obj.get("title") {
        Some(v) => Some(util::text(v.as_str().unwrap_or(""), 200, "title")?),
        None => None,
    };
    let body = match obj.get("body") {
        Some(v) => Some(clean_body(v.as_str().unwrap_or(""))?),
        None => None,
    };
    let color = match obj.get("color").and_then(|v| v.as_str()) {
        Some(c) => Some(util::tone(c)?),
        None => None,
    };
    let tags = match obj.get("tags") {
        Some(t) => Some(clean_tags(t)?),
        None => None,
    };
    let (nid, u) = (id.clone(), user.clone());
    let out = state
        .db
        .tx(move |tx| {
            let (a, n) = need(tx, &nid, &u, false)?;
            if !a.edit {
                return Err(forbidden(if is_viewer(&u) {
                    "Viewers can read this note but not change it."
                } else {
                    "This note is shared with you to read only. Ask its owner if you need to change it."
                }));
            }
            if n["version"].as_i64() != Some(version) {
                return Err(conflict("Someone else just changed this note. Load their version to keep going."));
            }
            let now = time::now();
            if let Some(t) = &title {
                tx.execute("UPDATE notes SET title = ?2 WHERE id = ?1", params![nid, t])?;
            }
            if let Some(b) = &body {
                tx.execute("UPDATE notes SET body = ?2 WHERE id = ?1", params![nid, b])?;
            }
            if let Some(c) = &color {
                tx.execute("UPDATE notes SET color = ?2 WHERE id = ?1", params![nid, c])?;
            }
            if let Some(t) = &tags {
                tx.execute("UPDATE notes SET tags_json = ?2 WHERE id = ?1", params![nid, serde_json::to_string(t)?])?;
            }
            tx.execute(
                "UPDATE notes SET version = version + 1, updated_at = ?2, updated_by = ?3 WHERE id = ?1",
                params![nid, now, u.id],
            )?;
            get_note(tx, &nid, &u)
        })
        .await?;
    state.bus.publish(
        "team.note.changed",
        json!({ "id": id, "version": out["version"] }),
    );
    Ok(Json(out))
}

#[derive(Deserialize)]
struct SharePerson {
    id: String,
    #[serde(default)]
    can_edit: bool,
}

#[derive(Deserialize)]
struct ShareBody {
    /// private | people | team
    share: String,
    #[serde(default)]
    team_can_edit: bool,
    #[serde(default)]
    people: Vec<SharePerson>,
}

/// `PUT /api/team/notes/{id}/share` with `{ share: "private" | "people" | "team", team_can_edit, people: [{ id,
/// can_edit }] }`: only the note's owner. A viewer is always read-only. New people get a line under their bell, and
/// the change is written to the activity feed (the title only when the whole team can see the note).
async fn share(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<ShareBody>,
) -> Result<Json<Value>> {
    let mode = match b.share.as_str() {
        "private" | "people" | "team" => b.share.clone(),
        _ => {
            return Err(invalid(
                "Please pick only me, chosen people or the whole team.",
            ))
        }
    };
    if b.people.len() > 200 {
        return Err(invalid("Please pick fewer people."));
    }
    let (nid, u) = (id.clone(), user.clone());
    let people = b.people;
    let team_edit = b.team_can_edit;
    let (note, added, names_now, before_mode) = state
        .db
        .tx(move |tx| {
            let (a, n) = need(tx, &nid, &u, false)?;
            if !a.owner || is_viewer(&u) {
                return Err(forbidden("Only the person who made this note can change who sees it."));
            }
            let before_mode = n["share"].as_str().unwrap_or("private").to_string();
            let before: Vec<String> = {
                let mut st = tx.prepare("SELECT user_id FROM note_shares WHERE note_id = ?1")?;
                let rows = st.query_map([&nid], |r| r.get::<_, String>(0))?;
                rows.collect::<rusqlite::Result<_>>()?
            };
            tx.execute("DELETE FROM note_shares WHERE note_id = ?1", [&nid])?;
            let mut names_now = Vec::new();
            let mut added = Vec::new();
            if mode == "people" {
                for p in &people {
                    if p.id == u.id {
                        continue;
                    }
                    let row: Option<(String, String)> = tx
                        .query_row(
                            "SELECT name, role FROM users WHERE id = ?1 AND disabled_at IS NULL",
                            [&p.id],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .optional()?;
                    let Some((name, role)) = row else {
                        return Err(invalid("Please pick people who are on the team."));
                    };
                    let edit = p.can_edit && role != "viewer";
                    tx.execute(
                        "INSERT OR REPLACE INTO note_shares (note_id, user_id, can_edit) VALUES (?1, ?2, ?3)",
                        params![nid, p.id, edit as i64],
                    )?;
                    names_now.push(name.clone());
                    if !before.contains(&p.id) {
                        added.push((p.id.clone(), name));
                    }
                }
                if names_now.is_empty() {
                    return Err(invalid("Please pick at least one person, or keep it to yourself."));
                }
            }
            tx.execute(
                "UPDATE notes SET share = ?2, team_can_edit = ?3 WHERE id = ?1",
                params![nid, mode, (mode == "team" && team_edit) as i64],
            )?;
            // People who lost access also lose their pin and sticky for it.
            tx.execute(
                "DELETE FROM note_prefs WHERE note_id = ?1 AND user_id <> ?2
                   AND ?3 <> 'team' AND user_id NOT IN (SELECT user_id FROM note_shares WHERE note_id = ?1)",
                params![nid, u.id, mode],
            )?;
            Ok((get_note(tx, &nid, &u)?, added, names_now, before_mode))
        })
        .await?;
    let title = note["title"].as_str().unwrap_or("").to_string();
    let label = if title.trim().is_empty() {
        "a note".to_string()
    } else {
        util::clip(&title, 60)
    };
    let first = user.first_name().to_string();
    // Bell lines for the people who can see it now and could not before.
    let mut notices: Vec<Notice> = added
        .iter()
        .map(|(pid, _)| {
            let mut n = Notice::new(
                To::User(pid.clone()),
                "team",
                &format!("{first} shared a note with you: {label}"),
            );
            n.route = Some(format!("/team/notes?note={id}"));
            n.tone = Some("butter".into());
            n
        })
        .collect();
    if note["share"] == "team" && before_mode != "team" {
        let mut n = Notice::new(
            To::Everyone,
            "team",
            &format!("{first} shared a note with the team: {label}"),
        );
        n.route = Some(format!("/team/notes?note={id}"));
        n.tone = Some("butter".into());
        notices.push(n);
    }
    for n in notices {
        hq_core::notify::send(&state, n).await?;
    }
    let summary = match note["share"].as_str() {
        Some("team") => format!(
            "{first} shared the note {label} with the whole team{}",
            if note["team_can_edit"] == 1 {
                ", who can edit it"
            } else {
                ""
            }
        ),
        Some("people") => format!(
            "{first} shared a note with {}",
            names_now
                .iter()
                .map(|n| util::first_name(n))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        _ => format!("{first} made a note private again"),
    };
    audit::log(
        &state,
        Some(&user),
        "team.note.shared",
        &summary,
        Some(("note", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("team.note.changed", json!({ "id": id }));
    Ok(Json(note))
}

/// `POST /api/team/notes/{id}/prefs` with any of `{ pinned, sticky, x, y, z }`: your own pin and sticky note (and
/// where the sticky sits on your board: `x` a share of the board's width, `y` pixels from the top). Everyone who can
/// see the note may set these for themselves; nobody else sees them.
async fn prefs(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<Value>,
) -> Result<Json<Value>> {
    let obj = b
        .as_object()
        .cloned()
        .ok_or_else(|| invalid("Please send the changes as a form."))?;
    let flag = |k: &str| {
        obj.get(k)
            .and_then(|v| v.as_bool().or_else(|| v.as_i64().map(|n| n != 0)))
    };
    let num = |k: &str| {
        obj.get(k)
            .and_then(|v| v.as_f64())
            .filter(|f| f.is_finite())
    };
    let pinned = flag("pinned");
    let sticky = flag("sticky");
    let x = num("x").map(|v| v.clamp(0.0, 1.0));
    let y = num("y").map(|v| v.clamp(0.0, 20_000.0));
    let z = num("z").map(|v| v.clamp(0.0, 1e9) as i64);
    let (nid, u) = (id.clone(), user.clone());
    let out = state
        .db
        .tx(move |tx| {
            need(tx, &nid, &u, false)?;
            let exists: Option<i64> = tx
                .query_row(
                    "SELECT 1 FROM note_prefs WHERE note_id = ?1 AND user_id = ?2",
                    params![nid, u.id],
                    |r| r.get(0),
                )
                .optional()?;
            if exists.is_none() {
                let count: i64 = db::one(tx, "SELECT COUNT(*) FROM note_prefs WHERE user_id = ?1 AND sticky = 1", [&u.id])?;
                let top: i64 = db::one(tx, "SELECT COALESCE(MAX(z), 0) + 1 FROM note_prefs WHERE user_id = ?1", [&u.id])?;
                tx.execute(
                    "INSERT INTO note_prefs (note_id, user_id, x, y, z) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![nid, u.id, ((count % 4) as f64) * 0.24 + 0.01, ((count / 4) as f64) * 230.0 + 12.0, top],
                )?;
            }
            if let Some(p) = pinned {
                tx.execute("UPDATE note_prefs SET pinned = ?3 WHERE note_id = ?1 AND user_id = ?2", params![nid, u.id, p as i64])?;
            }
            if let Some(s) = sticky {
                tx.execute("UPDATE note_prefs SET sticky = ?3 WHERE note_id = ?1 AND user_id = ?2", params![nid, u.id, s as i64])?;
                if s && z.is_none() {
                    tx.execute(
                        "UPDATE note_prefs SET z = (SELECT COALESCE(MAX(z), 0) + 1 FROM note_prefs WHERE user_id = ?2)
                         WHERE note_id = ?1 AND user_id = ?2",
                        params![nid, u.id],
                    )?;
                }
            }
            if let Some(x) = x {
                tx.execute("UPDATE note_prefs SET x = ?3 WHERE note_id = ?1 AND user_id = ?2", params![nid, u.id, x])?;
            }
            if let Some(y) = y {
                tx.execute("UPDATE note_prefs SET y = ?3 WHERE note_id = ?1 AND user_id = ?2", params![nid, u.id, y])?;
            }
            if let Some(z) = z {
                tx.execute("UPDATE note_prefs SET z = ?3 WHERE note_id = ?1 AND user_id = ?2", params![nid, u.id, z])?;
            }
            get_note(tx, &nid, &u)
        })
        .await?;
    // Only this person's own layout changed; other people's screens have nothing to reload.
    state
        .bus
        .publish("team.note.arranged", json!({ "id": id, "user": user.id }));
    Ok(Json(out))
}

/// `DELETE /api/team/notes/{id}`: only the note's owner. The note is kept for Undo (`/restore`).
async fn remove(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    let (nid, u) = (id.clone(), user.clone());
    let (title, shared) = state
        .db
        .tx(move |tx| {
            let (a, n) = need(tx, &nid, &u, false)?;
            if !a.owner || is_viewer(&u) {
                return Err(forbidden(
                    "Only the person who made this note can delete it.",
                ));
            }
            tx.execute(
                "UPDATE notes SET deleted_at = ?2 WHERE id = ?1",
                params![nid, time::now()],
            )?;
            Ok((
                n["title"].as_str().unwrap_or("").to_string(),
                n["share"].as_str().unwrap_or("private").to_string(),
            ))
        })
        .await?;
    if shared != "private" {
        let label = if shared == "team" && !title.trim().is_empty() {
            format!("the note {}", util::clip(&title, 60))
        } else {
            "a shared note".to_string()
        };
        audit::log(
            &state,
            Some(&user),
            "team.note.deleted",
            &format!("{} deleted {label}", user.first_name()),
            Some(("note", &id)),
            json!({}),
        )
        .await?;
    }
    state
        .bus
        .publish("team.note.changed", json!({ "id": id, "deleted": true }));
    Ok(Json(json!({ "ok": true })))
}

/// `POST /api/team/notes/{id}/restore`: puts a deleted note back (its owner).
async fn restore(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    let (nid, u) = (id.clone(), user.clone());
    let (out, was_gone) = state
        .db
        .tx(move |tx| {
            let (a, _) = need(tx, &nid, &u, true)?;
            if !a.owner {
                return Err(forbidden(
                    "Only the person who made this note can put it back.",
                ));
            }
            let was_gone = tx.execute(
                "UPDATE notes SET deleted_at = NULL WHERE id = ?1 AND deleted_at IS NOT NULL",
                [&nid],
            )? > 0;
            Ok((get_note(tx, &nid, &u)?, was_gone))
        })
        .await?;
    // The activity list said it was deleted, so it says when a shared note comes back.
    let shared = out["share"].as_str().unwrap_or("private");
    if was_gone && shared != "private" {
        let title = out["title"].as_str().unwrap_or("");
        let label = if shared == "team" && !title.trim().is_empty() {
            format!("the note {}", util::clip(title, 60))
        } else {
            "a shared note".to_string()
        };
        audit::log(
            &state,
            Some(&user),
            "team.note.restored",
            &format!("{} put back {label}", user.first_name()),
            Some(("note", &id)),
            json!({}),
        )
        .await?;
    }
    state.bus.publish("team.note.changed", json!({ "id": id }));
    Ok(Json(out))
}
