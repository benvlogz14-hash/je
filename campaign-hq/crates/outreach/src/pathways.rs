//! Pathways: boards that move people and organizations through stages (a volunteer's first shift, a donor's second
//! gift, or anything the campaign wants to keep track of). The same contact can be in more than one stage.

use hq_core::prelude::*;

use crate::filter::Filter;
use crate::people::{changed, exists, tone};
use crate::clean;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/paths", get(list).post(create))
        .route("/paths/{id}", get(board).patch(update).delete(remove))
        .route("/paths/{id}/stages", post(add_stage))
        .route("/stages/{id}", patch(update_stage).delete(delete_stage))
        .route("/cards", post(add_card))
        .route("/cards/{id}", patch(update_card).delete(delete_card))
}

fn board_changed(state: &AppState, path: &str) {
    state.bus.publish("people.path.changed", json!({ "id": path }));
}

/// Ready-made boards: `(key, name, tone, stages)`.
pub const TEMPLATES: &[(&str, &str, &str, &[(&str, &str)])] = &[
    ("volunteers", "Volunteers", "peach", &[("Interested", "sky"), ("Contacted", "butter"), ("Signed up for a shift", "peach"), ("Showed up", "mint"), ("Leader", "lavender")]),
    ("donors", "Donors", "mint", &[("To ask", "sky"), ("Asked", "butter"), ("Gave", "mint"), ("Thanked", "sage"), ("Asked to give monthly", "lavender")]),
    ("endorsements", "Endorsements", "lavender", &[("To reach", "sky"), ("Talking", "butter"), ("Questionnaire sent", "peach"), ("Endorsed", "mint")]),
    ("partners", "Partners and vendors", "sky", &[("Looking into", "sky"), ("Talking", "butter"), ("Working together", "mint"), ("Not now", "slate")]),
];

pub fn make(c: &Connection, name: &str, tone: &str, stages: &[(String, String)], by: Option<&str>) -> Result<String> {
    let (id, now) = (ids::new_id("pth"), time::now());
    c.execute(
        "INSERT INTO ppl_paths (id, name, tone, sort, created_by, created_at, updated_at) VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(sort), 0) + 1 FROM ppl_paths), ?4, ?5, ?5)",
        params![id, name, tone, by, now],
    )?;
    for (i, (n, t)) in stages.iter().enumerate() {
        c.execute("INSERT INTO ppl_stages (id, path_id, name, tone, sort) VALUES (?1, ?2, ?3, ?4, ?5)", params![ids::new_id("stg"), id, n, t, i as i64])?;
        // "Gave" fills itself on the ready-made donor board.
        if n == "Gave" {
            c.execute("UPDATE ppl_stages SET auto_when = 'gift' WHERE path_id = ?1 AND name = 'Gave'", [&id])?;
        }
    }
    Ok(id)
}

async fn list(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let items = state
        .db
        .call(|c| {
            let mut v = db::rows(c, "SELECT p.id, p.name, p.tone, p.feed_list_id, (SELECT COUNT(DISTINCT person_id) FROM ppl_cards k WHERE k.path_id = p.id) AS people FROM ppl_paths p ORDER BY p.sort, p.name", [])?;
            for p in &mut v {
                p["stages"] = json!(db::rows(c, "SELECT s.id, s.name, s.tone, (SELECT COUNT(*) FROM ppl_cards k WHERE k.stage_id = s.id) AS n FROM ppl_stages s WHERE s.path_id = ?1 ORDER BY s.sort", [p["id"].as_str().unwrap_or("")])?);
            }
            Ok(v)
        })
        .await?;
    let templates: Vec<Value> = TEMPLATES.iter().map(|(k, n, t, s)| json!({ "key": k, "name": n, "tone": t, "stages": s.iter().map(|x| x.0).collect::<Vec<_>>() })).collect();
    Ok(Json(json!({ "items": items, "templates": templates })))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct PathBody {
    name: Option<String>,
    tone: Option<String>,
    template: Option<String>,
    stages: Vec<String>,
    /// A list id; `""` switches it off.
    feed_list_id: Option<String>,
}

async fn create(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PathBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let t = TEMPLATES.iter().find(|t| Some(t.0) == b.template.as_deref());
    let name = clean(b.name, 80).or_else(|| t.map(|t| t.1.to_string())).ok_or_else(|| invalid("Please name the pathway."))?;
    let stages: Vec<(String, String)> = match t {
        Some(t) => t.3.iter().map(|(n, t)| (n.to_string(), t.to_string())).collect(),
        None => {
            let s: Vec<String> = b.stages.into_iter().filter_map(|s| clean(Some(s), 60)).take(20).collect();
            let s = if s.is_empty() { vec!["To do".into(), "In progress".into(), "Done".into()] } else { s };
            s.into_iter().enumerate().map(|(i, n)| (n, ["sky", "butter", "peach", "mint", "lavender", "rose", "sage"][i % 7].to_string())).collect()
        }
    };
    let tn = tone(b.tone, t.map(|t| t.2).unwrap_or("lavender"));
    let id = state.db.tx(move |c| make(c, &name, &tn, &stages, Some(&user.id))).await?;
    board_changed(&state, &id);
    Ok(Json(json!({ "id": id })))
}

/// `GET /api/people/paths/{id}`: the board, with every card.
async fn board(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let v = state
        .db
        .call(move |c| {
            let mut p = db::row(c, "SELECT id, name, tone, feed_list_id FROM ppl_paths WHERE id = ?1", [&id])?.ok_or_else(|| not_found("pathway"))?;
            p["stages"] = json!(db::rows(c, "SELECT id, name, tone, add_tag, auto_when, sort FROM ppl_stages WHERE path_id = ?1 ORDER BY sort", [&id])?);
            p["cards"] = json!(db::rows(
                c,
                "SELECT k.id, k.stage_id, k.person_id, k.assigned_to, u.name AS assigned_name, k.moved_at, p.name, p.kind, p.city, p.phone, p.email, COALESCE(d.total_cents, 0) AS total_cents,
                    (SELECT x.name FROM ppl_org_people o JOIN ppl_people x ON x.id = o.person_id WHERE o.org_id = p.id ORDER BY x.name LIMIT 1) AS main_contact,
                    (SELECT body FROM ppl_notes n WHERE n.person_id = p.id ORDER BY n.at DESC LIMIT 1) AS last_note,
                    (SELECT COUNT(*) FROM ppl_notes n WHERE n.person_id = p.id) AS notes
                 FROM ppl_cards k JOIN ppl_people p ON p.id = k.person_id LEFT JOIN ab_donors d ON d.id = p.donor_id LEFT JOIN users u ON u.id = k.assigned_to
                 WHERE k.path_id = ?1 ORDER BY k.sort, k.moved_at LIMIT 3000",
                [&id]
            )?);
            p["team"] = json!(db::rows(c, "SELECT id, name FROM users WHERE disabled_at IS NULL AND role != 'viewer' ORDER BY name", [])?);
            Ok(p)
        })
        .await?;
    Ok(Json(v))
}

async fn update(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<PathBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let pid = id.clone();
    state
        .db
        .tx(move |c| {
            let n: i64 = c.query_row("SELECT COUNT(*) FROM ppl_paths WHERE id = ?1", [&pid], |r| r.get(0))?;
            if n == 0 {
                return Err(not_found("pathway"));
            }
            if let Some(n) = b.name {
                c.execute("UPDATE ppl_paths SET name = ?2, updated_at = ?3 WHERE id = ?1", params![pid, clean(Some(n), 80).ok_or_else(|| invalid("Please name the pathway."))?, time::now()])?;
            }
            if b.tone.is_some() {
                c.execute("UPDATE ppl_paths SET tone = ?2 WHERE id = ?1", params![pid, tone(b.tone, "lavender")])?;
            }
            if let Some(l) = b.feed_list_id {
                let l = clean(Some(l), 60);
                if let Some(l) = &l {
                    let n: i64 = c.query_row("SELECT COUNT(*) FROM ppl_lists WHERE id = ?1", [l], |r| r.get(0))?;
                    if n == 0 {
                        return Err(not_found("list"));
                    }
                }
                c.execute("UPDATE ppl_paths SET feed_list_id = ?2 WHERE id = ?1", params![pid, l])?;
                feed(c)?;
            }
            Ok(())
        })
        .await?;
    board_changed(&state, &id);
    Ok(Json(json!({ "ok": true })))
}

/// The board goes; the people stay.
async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let pid = id.clone();
    state
        .db
        .tx(move |c| {
            if c.execute("DELETE FROM ppl_paths WHERE id = ?1", [&pid])? == 0 {
                return Err(not_found("pathway"));
            }
            for t in ["ppl_stages", "ppl_cards", "ppl_fed"] {
                c.execute(&format!("DELETE FROM {t} WHERE path_id = ?1"), [&pid])?;
            }
            Ok(())
        })
        .await?;
    board_changed(&state, &id);
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct StageBody {
    name: Option<String>,
    tone: Option<String>,
    add_tag: Option<String>,
    /// `gift` or `reply`: cards from earlier stages come here by themselves when that happens; empty = off.
    auto_when: Option<String>,
    /// Its new place, 0 first.
    sort: Option<i64>,
}

async fn add_stage(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<StageBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let name = clean(b.name, 60).ok_or_else(|| invalid("Please name the stage."))?;
    let pid = id.clone();
    let sid = state
        .db
        .tx(move |c| {
            let n: i64 = c.query_row("SELECT COUNT(*) FROM ppl_paths WHERE id = ?1", [&pid], |r| r.get(0))?;
            if n == 0 {
                return Err(not_found("pathway"));
            }
            let s = ids::new_id("stg");
            c.execute(
                "INSERT INTO ppl_stages (id, path_id, name, tone, sort) VALUES (?1, ?2, ?3, ?4, (SELECT COALESCE(MAX(sort), -1) + 1 FROM ppl_stages WHERE path_id = ?2))",
                params![s, pid, name, tone(b.tone, "sky")],
            )?;
            Ok(s)
        })
        .await?;
    board_changed(&state, &id);
    Ok(Json(json!({ "id": sid })))
}

fn stage_path(c: &Connection, stage: &str) -> Result<String> {
    c.query_row("SELECT path_id FROM ppl_stages WHERE id = ?1", [stage], |r| r.get(0)).optional()?.ok_or_else(|| not_found("stage"))
}

async fn update_stage(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<StageBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let path = state
        .db
        .tx(move |c| {
            let path = stage_path(c, &id)?;
            if let Some(n) = b.name {
                c.execute("UPDATE ppl_stages SET name = ?2 WHERE id = ?1", params![id, clean(Some(n), 60).ok_or_else(|| invalid("Please name the stage."))?])?;
            }
            if b.tone.is_some() {
                c.execute("UPDATE ppl_stages SET tone = ?2 WHERE id = ?1", params![id, tone(b.tone, "sky")])?;
            }
            if let Some(t) = b.add_tag {
                c.execute("UPDATE ppl_stages SET add_tag = ?2 WHERE id = ?1", params![id, clean(Some(t), 40)])?;
            }
            if let Some(w) = b.auto_when {
                if !["", "gift", "reply"].contains(&w.as_str()) {
                    return Err(invalid("Pick when cards should come here."));
                }
                c.execute("UPDATE ppl_stages SET auto_when = NULLIF(?2, '') WHERE id = ?1", params![id, w])?;
            }
            if let Some(to) = b.sort {
                let mut all: Vec<String> = {
                    let mut st = c.prepare("SELECT id FROM ppl_stages WHERE path_id = ?1 AND id != ?2 ORDER BY sort")?;
                    let v = st.query_map([&path, &id], |r| r.get(0))?.collect::<hq_core::rusqlite::Result<_>>()?;
                    v
                };
                all.insert((to.max(0) as usize).min(all.len()), id.clone());
                for (i, s) in all.iter().enumerate() {
                    c.execute("UPDATE ppl_stages SET sort = ?2 WHERE id = ?1", params![s, i as i64])?;
                }
            }
            Ok(path)
        })
        .await?;
    board_changed(&state, &path);
    Ok(Json(json!({ "ok": true })))
}

async fn delete_stage(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let path = state
        .db
        .tx(move |c| {
            let path = stage_path(c, &id)?;
            let n: i64 = c.query_row("SELECT COUNT(*) FROM ppl_cards WHERE stage_id = ?1", [&id], |r| r.get(0))?;
            if n > 0 {
                return Err(invalid("Move or remove this stage's cards first."));
            }
            c.execute("DELETE FROM ppl_stages WHERE id = ?1", [&id])?;
            Ok(path)
        })
        .await?;
    board_changed(&state, &path);
    Ok(Json(json!({ "ok": true })))
}

fn moved(c: &Connection, person: &str, path: &str, stage: &str, by: Option<&str>) -> Result<()> {
    let (p, s, tag): (String, String, Option<String>) = c.query_row(
        "SELECT a.name, s.name, s.add_tag FROM ppl_stages s JOIN ppl_paths a ON a.id = s.path_id WHERE s.id = ?1",
        [stage],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    if let Some(t) = tag {
        c.execute("INSERT OR IGNORE INTO ppl_tags (person_id, tag) VALUES (?1, ?2)", [person, &t])?;
    }
    c.execute(
        "INSERT INTO ppl_moves (id, person_id, path_id, what, by_name, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![ids::new_id("mov"), person, path, format!("{p}: {s}"), by, time::now()],
    )?;
    Ok(())
}

/// Puts a contact in a stage (nothing changes when they are there already). Returns the card.
pub fn put_card(c: &Connection, stage: &str, person: &str, assigned: Option<&str>, by: Option<&str>) -> Result<String> {
    let path = stage_path(c, stage)?;
    exists(c, person)?;
    let have: Option<String> = c.query_row("SELECT id FROM ppl_cards WHERE stage_id = ?1 AND person_id = ?2", [stage, person], |r| r.get(0)).optional()?;
    if let Some(h) = have {
        return Ok(h);
    }
    let id = ids::new_id("crd");
    c.execute(
        "INSERT INTO ppl_cards (id, path_id, stage_id, person_id, assigned_to, sort, created_at, moved_at)
         VALUES (?1, ?2, ?3, ?4, ?5, (SELECT COALESCE(MAX(sort), 0) + 1 FROM ppl_cards WHERE stage_id = ?3), ?6, ?6)",
        params![id, path, stage, person, assigned, time::now()],
    )?;
    c.execute("INSERT OR IGNORE INTO ppl_fed (path_id, person_id) VALUES (?1, ?2)", [&path, person])?;
    moved(c, person, &path, stage, by)?;
    Ok(id)
}

#[derive(Deserialize)]
struct NewCard {
    stage_id: String,
    person_id: String,
}

async fn add_card(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<NewCard>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let person = b.person_id.clone();
    let id = state.db.tx(move |c| put_card(c, &b.stage_id, &b.person_id, None, Some(&user.name))).await?;
    board_changed(&state, "");
    changed(&state, &person);
    Ok(Json(json!({ "id": id })))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct CardBody {
    stage_id: Option<String>,
    /// The card it goes in front of; missing = last.
    before: Option<String>,
    /// A teammate's id; `""` = nobody.
    assigned_to: Option<String>,
}

async fn update_card(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<CardBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let (path, person) = state
        .db
        .tx(move |c| {
            let (path, person, was): (String, String, String) =
                c.query_row("SELECT path_id, person_id, stage_id FROM ppl_cards WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?.ok_or_else(|| not_found("card"))?;
            if let Some(to) = b.stage_id {
                if stage_path(c, &to)? != path {
                    return Err(invalid("That stage is on another pathway."));
                }
                if to != was {
                    let twin: i64 = c.query_row("SELECT COUNT(*) FROM ppl_cards WHERE stage_id = ?1 AND person_id = ?2", [&to, &person], |r| r.get(0))?;
                    if twin > 0 {
                        return Err(conflict("They are already in that stage."));
                    }
                }
                let sort: f64 = match &b.before {
                    Some(x) => {
                        let at: Option<f64> = c.query_row("SELECT sort FROM ppl_cards WHERE id = ?1 AND stage_id = ?2", [x, &to], |r| r.get(0)).optional()?;
                        let at = at.ok_or_else(|| not_found("card"))?;
                        let prev: Option<f64> = c.query_row("SELECT MAX(sort) FROM ppl_cards WHERE stage_id = ?1 AND sort < ?2 AND id != ?3", params![to, at, id], |r| r.get(0))?;
                        (prev.unwrap_or(at - 2.0) + at) / 2.0
                    }
                    None => c.query_row("SELECT COALESCE(MAX(sort), 0) + 1 FROM ppl_cards WHERE stage_id = ?1", [&to], |r| r.get(0))?,
                };
                c.execute("UPDATE ppl_cards SET stage_id = ?2, sort = ?3 WHERE id = ?1", params![id, to, sort])?;
                if to != was {
                    c.execute("UPDATE ppl_cards SET moved_at = ?2 WHERE id = ?1", params![id, time::now()])?;
                    moved(c, &person, &path, &to, Some(&user.name))?;
                }
            }
            if let Some(a) = b.assigned_to {
                let a = clean(Some(a), 60);
                if let Some(a) = &a {
                    let n: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE id = ?1 AND role != 'viewer'", [a], |r| r.get(0))?;
                    if n == 0 {
                        return Err(not_found("teammate"));
                    }
                }
                c.execute("UPDATE ppl_cards SET assigned_to = ?2 WHERE id = ?1", params![id, a])?;
            }
            Ok((path, person))
        })
        .await?;
    board_changed(&state, &path);
    changed(&state, &person);
    Ok(Json(json!({ "ok": true })))
}

async fn delete_card(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let person = state
        .db
        .tx(move |c| {
            let (person, path, name): (String, String, String) = c
                .query_row("SELECT k.person_id, k.path_id, a.name FROM ppl_cards k JOIN ppl_paths a ON a.id = k.path_id WHERE k.id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()?
                .ok_or_else(|| not_found("card"))?;
            c.execute("DELETE FROM ppl_cards WHERE id = ?1", [&id])?;
            c.execute(
                "INSERT INTO ppl_moves (id, person_id, path_id, what, by_name, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![ids::new_id("mov"), person, path, format!("Taken off {name}"), user.name, time::now()],
            )?;
            Ok(person)
        })
        .await?;
    board_changed(&state, "");
    changed(&state, &person);
    Ok(Json(json!({ "ok": true })))
}

/// Everyone on a pathway's list joins its first stage once.
pub fn feed(c: &Connection) -> Result<usize> {
    let paths: Vec<(String, String)> = {
        let mut st = c.prepare("SELECT id, feed_list_id FROM ppl_paths WHERE feed_list_id IS NOT NULL")?;
        let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<hq_core::rusqlite::Result<_>>()?;
        v
    };
    let mut n = 0;
    for (path, list) in paths {
        let Some(first) = c.query_row("SELECT id FROM ppl_stages WHERE path_id = ?1 ORDER BY sort LIMIT 1", [&path], |r| r.get::<_, String>(0)).optional()? else { continue };
        for p in (Filter { list: Some(list), ..Default::default() }).ids(c)? {
            let fed: i64 = c.query_row("SELECT COUNT(*) FROM ppl_fed WHERE path_id = ?1 AND person_id = ?2", [&path, &p], |r| r.get(0))?;
            if fed == 0 {
                put_card(c, &first, &p, None, Some("Automatically"))?;
                n += 1;
            }
        }
    }
    Ok(n)
}

/// Cards that move themselves: from any earlier stage of the board, when the person gives or texts back after they
/// arrived where they are.
pub fn auto(c: &Connection) -> Result<usize> {
    let stages: Vec<(String, String, i64, String)> = {
        let mut st = c.prepare("SELECT id, path_id, sort, auto_when FROM ppl_stages WHERE auto_when IS NOT NULL ORDER BY path_id, sort")?;
        let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<hq_core::rusqlite::Result<_>>()?;
        v
    };
    let mut n = 0;
    for (stage, path, sort, when) in stages {
        let (table, happened) = match when.as_str() {
            "gift" => ("ab_contributions", "SELECT 1 FROM ab_contributions x JOIN ppl_people p ON p.donor_id = x.donor_id WHERE p.id = k.person_id AND x.paid_at > k.moved_at AND x.status != 'refunded'"),
            _ => ("out_messages", "SELECT 1 FROM out_messages x WHERE x.person_id = k.person_id AND x.direction = 'in' AND x.channel = 'sms' AND x.at > k.moved_at"),
        };
        let there: i64 = c.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1", [table], |r| r.get(0))?;
        if there == 0 {
            continue;
        }
        let cards: Vec<(String, String)> = {
            let mut st = c.prepare(&format!("SELECT k.id, k.person_id FROM ppl_cards k JOIN ppl_stages s ON s.id = k.stage_id WHERE k.path_id = ?1 AND s.sort < ?2 AND EXISTS ({happened})"))?;
            let v = st.query_map(params![path, sort], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<hq_core::rusqlite::Result<_>>()?;
            v
        };
        for (card, person) in cards {
            // OR IGNORE: someone who already has a card there keeps the one they have.
            let hit = c.execute(
                "UPDATE OR IGNORE ppl_cards SET stage_id = ?2, moved_at = ?3, sort = (SELECT COALESCE(MAX(sort), 0) + 1 FROM ppl_cards WHERE stage_id = ?2) WHERE id = ?1",
                params![card, stage, time::now()],
            )?;
            if hit > 0 {
                moved(c, &person, &path, &stage, Some("Automatically"))?;
                n += 1;
            }
        }
    }
    Ok(n)
}
