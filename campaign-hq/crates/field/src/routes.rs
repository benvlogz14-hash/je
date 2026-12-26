//! Field API, mounted at `/api/field` (signed in). Share links live in `canvass::public_routes`.

use axum::body::Body;
use axum::extract::DefaultBodyLimit;
use axum::http::HeaderMap;
use axum::response::Response;
use futures::StreamExt;
use hq_core::prelude::*;
use tokio::io::AsyncWriteExt;

use crate::canvass::{self, ResultsBody, Sender};
use crate::universe::{self, Filters};
use crate::voterfile::{self, fields_for, guess_kind, guess_mapping, preset_label, problems, uploads_dir, KINDS, PRESETS};
use crate::{dashboard, is_manager, lists, need_manage};

/// The biggest voter file we take (a statewide list is about 1.5 GB).
pub const MAX_UPLOAD: usize = 4 * 1024 * 1024 * 1024 - 1;

/// The note a person ticks once before the first import.
pub const USE_NOTE: &str = "Voter files are public records sold for election purposes only. In Colorado (and most states) you may use them \
for political campaigning, election work, research or journalism, never for selling things or any commercial or personal purpose. \
Do not give the file to anyone outside the campaign.";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/status", get(status))
        .route("/files", post(upload).layer(DefaultBodyLimit::max(MAX_UPLOAD)))
        .route("/imports", get(imports))
        .route("/imports/{id}", get(import_one).patch(import_patch).delete(import_delete))
        .route("/imports/{id}/start", post(import_start))
        .route("/voters", get(voters))
        .route("/voters/{id}", get(voter))
        .route("/options", get(options))
        .route("/streets", get(streets))
        .route("/universe/count", post(universe_count))
        .route("/lists", get(lists_all))
        .route("/lists/cut", post(lists_cut))
        .route("/lists/{id}", get(list_one).patch(list_patch).delete(list_delete))
        .route("/lists/{id}/shares", get(shares).post(share_new))
        .route("/shares/{id}", delete(share_off))
        .route("/mine", get(mine))
        .route("/team", get(team))
        .route("/script", get(script_get).put(script_put))
        .route("/canvass/{id}", get(canvass_get))
        .route("/canvass/{id}/results", post(canvass_post))
        .route("/dashboard", get(dash))
        .route("/export.csv", get(export))
}

fn no_viewers(user: &User) -> Result<()> {
    if matches!(user.role, Role::Viewer) {
        return Err(forbidden("Viewers can see the Field dashboard's totals only."));
    }
    Ok(())
}

// ------------------------------------------------------------------------------------------------- status and imports

async fn status(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    no_viewers(&user)?;
    let agreed: Option<Value> = state.settings.get("field.use_agreed").await?;
    let v = state
        .db
        .call(|c| {
            let voters: i64 = db::one(c, "SELECT COUNT(*) FROM fld_voters WHERE removed_at IS NULL", [])?;
            let removed: i64 = db::one(c, "SELECT COUNT(*) FROM fld_voters WHERE removed_at IS NOT NULL", [])?;
            let linked: i64 = db::one(c, "SELECT COUNT(*) FROM fld_voters WHERE removed_at IS NULL AND (donor_id IS NOT NULL OR contact_id IS NOT NULL)", [])?;
            let elections = db::rows(c, "SELECT date, kind, description, voters FROM fld_elections ORDER BY date DESC LIMIT 12", [])?;
            Ok(json!({ "voters": voters, "removed": removed, "linked": linked, "elections": elections }))
        })
        .await?;
    Ok(Json(json!({
        "counts": v,
        "agreed": agreed,
        "use_note": USE_NOTE,
        "presets": PRESETS.iter().map(|p| json!({ "id": p.0, "kind": p.1, "label": p.2 })).collect::<Vec<_>>(),
        "kinds": KINDS.iter().map(|k| json!({ "id": k.0, "label": k.1 })).collect::<Vec<_>>(),
    })))
}

/// The file itself, streamed to disk (a statewide file never sits in memory). CSV, tab or pipe separated text only.
async fn upload(State(state): State<AppState>, AuthUser(user): AuthUser, headers: HeaderMap, body: Body) -> Result<Json<Value>> {
    need_manage(&user)?;
    let name: String = headers
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(|s| percent_decode(s))
        .unwrap_or_else(|| "voter-file.csv".into())
        .chars()
        .filter(|c| !c.is_control() && *c != '/' && *c != '\\')
        .take(120)
        .collect();
    let lower = name.to_lowercase();
    if lower.ends_with(".xlsx") || lower.ends_with(".xls") || lower.ends_with(".zip") {
        return Err(invalid("Please upload the voter file as CSV or text (the state's file is a .txt or .csv). If it came zipped, unzip it first."));
    }
    let dir = uploads_dir(&state);
    tokio::fs::create_dir_all(&dir).await?;
    let file_id = ids::new_id("fup");
    let path = dir.join(&file_id);
    let mut f = tokio::fs::File::create(&path).await?;
    let mut stream = body.into_data_stream();
    let mut bytes: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(_) => {
                drop(f);
                let _ = tokio::fs::remove_file(&path).await;
                return Err(invalid("The upload stopped part way. Please try again."));
            }
        };
        bytes += chunk.len() as u64;
        f.write_all(&chunk).await?;
    }
    f.flush().await?;
    drop(f);
    if bytes == 0 {
        let _ = tokio::fs::remove_file(&path).await;
        return Err(invalid("That file is empty."));
    }
    let p2 = path.clone();
    let sniffed = tokio::task::spawn_blocking(move || voterfile::sniff(&p2, 8)).await.map_err(|_| internal("sniff"))?;
    let (headers, _) = match sniffed {
        Ok(v) => v,
        Err(m) => {
            let _ = tokio::fs::remove_file(&path).await;
            return Err(invalid(m));
        }
    };
    let (kind, preset) = guess_kind(&headers);
    let layout = hq_imports::detect::layout_key(&headers);
    let id = ids::new_id("fim");
    let (i2, uid, hj, fname) = (id.clone(), user.id.clone(), serde_json::to_string(&headers)?, name.clone());
    state
        .db
        .call(move |c| {
            // A layout someone fixed before wins over the guess.
            let saved: Option<(String, String, String)> = c
                .query_row("SELECT kind, preset, mapping_json FROM fld_layouts WHERE key = ?1", [&layout], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()?;
            let (k, p, m) = match saved {
                Some((k, p, m)) => (k, p, m),
                None => (kind.to_string(), preset.to_string(), serde_json::to_string(&guess_mapping(kind, &headers))?),
            };
            c.execute(
                "INSERT INTO fld_imports (id, kind, preset, filename, path, bytes, headers_json, mapping_json, status, mark_removed, created_by, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'preview', 1, ?9, ?10)",
                params![i2, k, p, fname, file_id, bytes as i64, hj, m, uid, time::now()],
            )?;
            Ok(())
        })
        .await?;
    Ok(Json(json!({ "id": id })))
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

async fn imports(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_manage(&user)?;
    let v = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT i.id, i.kind, i.preset, i.filename, i.bytes, i.status, i.counts_json, i.error, i.created_at, i.done_at, i.millis, i.job_id,
                        u.name AS by_name
                 FROM fld_imports i LEFT JOIN users u ON u.id = i.created_by ORDER BY i.created_at DESC LIMIT 30",
                [],
            )
        })
        .await?;
    Ok(Json(json!({ "imports": v })))
}

async fn import_one(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let i2 = id.clone();
    let row = state
        .db
        .call(move |c| db::row(c, "SELECT * FROM fld_imports WHERE id = ?1", [i2]))
        .await?
        .ok_or_else(|| not_found("import"))?;
    let kind = row["kind"].as_str().unwrap_or("voters").to_string();
    let mapping: hq_imports::detect::Mapping = serde_json::from_value(row["mapping"].clone()).unwrap_or_default();
    let mut sample: Vec<Vec<String>> = vec![];
    if row["status"].as_str() == Some("preview") {
        if let Some(f) = row["path"].as_str().filter(|f| ids::is_id(f, "fup")) {
            let p = uploads_dir(&state).join(f);
            sample = tokio::task::spawn_blocking(move || voterfile::sniff(&p, 6).map(|x| x.1).unwrap_or_default()).await.unwrap_or_default();
        }
    }
    let fields: Vec<Value> = fields_for(&kind).iter().map(|f| json!({ "id": f.0, "label": f.1 })).collect();
    let probs = problems(&kind, &mapping);
    let preset = row["preset"].as_str().unwrap_or("").to_string();
    let mut out = row.clone();
    out.as_object_mut().map(|o| o.remove("path"));
    Ok(Json(json!({
        "import": out,
        "sample": sample,
        "fields": fields,
        "problems": probs,
        "preset_label": preset_label(&preset),
        "guess_note": if preset.starts_with("co_") {
            "We matched this to Colorado's file. The state did not publish its exact columns, so check each one below before you start."
        } else {
            "We guessed which column is which from the names. Check each one below before you start."
        },
    })))
}

#[derive(Deserialize)]
struct ImportPatch {
    kind: Option<String>,
    preset: Option<String>,
    mapping: Option<hq_imports::detect::Mapping>,
    mark_removed: Option<bool>,
}

async fn import_patch(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<ImportPatch>) -> Result<Json<Value>> {
    need_manage(&user)?;
    state
        .db
        .tx(move |tx| {
            let row = db::row(tx, "SELECT status, headers_json, kind FROM fld_imports WHERE id = ?1", [&id])?.ok_or_else(|| not_found("import"))?;
            if row["status"].as_str() != Some("preview") {
                return Err(conflict("This import already started."));
            }
            let headers: Vec<String> = serde_json::from_value(row["headers"].clone()).unwrap_or_default();
            let mut kind = row["kind"].as_str().unwrap_or("voters").to_string();
            if let Some(k) = b.kind.filter(|k| KINDS.iter().any(|x| x.0 == k)) {
                if k != kind {
                    tx.execute("UPDATE fld_imports SET mapping_json = ?2 WHERE id = ?1", params![id, serde_json::to_string(&guess_mapping(&k, &headers))?])?;
                }
                kind = k;
                tx.execute("UPDATE fld_imports SET kind = ?2 WHERE id = ?1", params![id, kind])?;
            }
            if let Some(p) = b.preset.filter(|p| PRESETS.iter().any(|x| x.0 == p && x.1 == kind)) {
                tx.execute("UPDATE fld_imports SET preset = ?2 WHERE id = ?1", params![id, p])?;
            }
            if let Some(m) = b.mapping {
                let allowed: Vec<&str> = fields_for(&kind).iter().map(|f| f.0).collect();
                let clean: hq_imports::detect::Mapping =
                    m.into_iter().filter(|(k, v)| allowed.contains(&k.as_str()) && headers.contains(v)).collect();
                tx.execute("UPDATE fld_imports SET mapping_json = ?2 WHERE id = ?1", params![id, serde_json::to_string(&clean)?])?;
            }
            if let Some(r) = b.mark_removed {
                tx.execute("UPDATE fld_imports SET mark_removed = ?2 WHERE id = ?1", params![id, r as i64])?;
            }
            Ok(())
        })
        .await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct StartBody {
    #[serde(default)]
    agree: bool,
}

async fn import_start(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<StartBody>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let agreed: Option<Value> = state.settings.get("field.use_agreed").await?;
    if agreed.is_none() {
        if !b.agree {
            return Err(invalid("Tick the box to say the campaign will use the voter file for election purposes only."));
        }
        state
            .settings
            .set("field.use_agreed", &json!({ "by": user.id, "name": user.name, "at": time::now() }), Some(&user.id))
            .await?;
        audit::log(&state, Some(&user), "field.use_agreed", &format!("{} agreed to use the voter file for election purposes only", user.name), None, json!({})).await?;
    }
    let i2 = id.clone();
    let row = state.db.call(move |c| db::row(c, "SELECT * FROM fld_imports WHERE id = ?1", [i2])).await?.ok_or_else(|| not_found("import"))?;
    if row["status"].as_str() != Some("preview") {
        return Err(conflict("This import already started."));
    }
    let kind = row["kind"].as_str().unwrap_or("voters").to_string();
    let mapping: hq_imports::detect::Mapping = serde_json::from_value(row["mapping"].clone()).unwrap_or_default();
    let probs = problems(&kind, &mapping);
    if let Some(p) = probs.first() {
        return Err(invalid(*p));
    }
    let job = state.jobs.enqueue("field.import", json!({ "import_id": id })).await?;
    let headers: Vec<String> = serde_json::from_value(row["headers"].clone()).unwrap_or_default();
    let layout = hq_imports::detect::layout_key(&headers);
    let (i2, j2, mj, preset) = (id.clone(), job.clone(), serde_json::to_string(&mapping)?, row["preset"].as_str().unwrap_or("").to_string());
    state
        .db
        .call(move |c| {
            c.execute("UPDATE fld_imports SET status = 'running', job_id = ?2 WHERE id = ?1", params![i2, j2])?;
            c.execute(
                "INSERT INTO fld_layouts (key, kind, preset, mapping_json, saved_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, preset = excluded.preset, mapping_json = excluded.mapping_json, saved_at = excluded.saved_at",
                params![layout, kind, preset, mj, time::now()],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "field.import.started", &format!("{} started a voter file import", user.name), Some(("field_import", &id)), json!({})).await?;
    state.bus.publish("field.voters.changed", json!({ "import_id": id }));
    Ok(Json(json!({ "job_id": job })))
}

async fn import_delete(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let i2 = id.clone();
    let path: Option<String> = state
        .db
        .call(move |c| {
            let row = db::row(c, "SELECT status, path FROM fld_imports WHERE id = ?1", [&i2])?.ok_or_else(|| not_found("import"))?;
            if row["status"].as_str() == Some("running") {
                return Err(conflict("This import is still running. Wait for it to finish."));
            }
            c.execute("DELETE FROM fld_imports WHERE id = ?1", [&i2])?;
            Ok(row["path"].as_str().map(str::to_string))
        })
        .await?;
    if let Some(p) = path.filter(|p| ids::is_id(p, "fup")) {
        let _ = tokio::fs::remove_file(uploads_dir(&state).join(p)).await;
    }
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------------------------------------- voters

#[derive(Deserialize, Default)]
#[serde(default)]
struct VoterQ {
    q: Option<String>,
    party: Option<String>,
    city: Option<String>,
    removed: bool,
    page: i64,
}

async fn voters(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<VoterQ>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let v = state
        .db
        .call(move |c| {
            let mut w = vec![if q.removed { "v.removed_at IS NOT NULL" } else { "v.removed_at IS NULL" }.to_string()];
            let mut vals: Vec<String> = vec![];
            hq_imports::text::prepare(c)?;
            if let Some(t) = q.q.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
                for word in t.split_whitespace().take(4) {
                    vals.push(format!("%{}%", hq_imports::text::fold(word).replace(['%', '_'], "")));
                    let i = vals.len();
                    w.push(format!(
                        "(fold(v.first_name) LIKE ?{i} OR fold(v.last_name) LIKE ?{i} OR fold(v.address) LIKE ?{i} OR v.voter_id LIKE ?{i} OR v.zip LIKE ?{i})"
                    ));
                }
            }
            if let Some(p) = q.party.filter(|p| !p.is_empty()) {
                vals.push(p);
                w.push(format!("v.party = ?{}", vals.len()));
            }
            if let Some(ct) = q.city.filter(|p| !p.is_empty()) {
                vals.push(hq_imports::text::fold(&ct));
                w.push(format!("fold(v.city) = ?{}", vals.len()));
            }
            let wh = w.join(" AND ");
            let total: i64 = c.query_row(&format!("SELECT COUNT(*) FROM fld_voters v WHERE {wh}"), rusqlite::params_from_iter(vals.iter()), |r| r.get(0))?;
            let page = q.page.max(0);
            let rows = db::rows(
                c,
                &format!(
                    "SELECT v.id, v.voter_id, v.first_name, v.last_name, v.address, v.city, v.zip, v.party, v.birth_year, v.precinct, v.donor_id, v.removed_at,
                            (SELECT k.result FROM fld_knocks k WHERE k.voter_ref = v.id ORDER BY k.at DESC LIMIT 1) AS last_result,
                            (SELECT COUNT(*) FROM fld_history h WHERE h.voter_id = v.voter_id) AS votes
                     FROM fld_voters v WHERE {wh} ORDER BY v.last_name, v.first_name LIMIT 50 OFFSET {}",
                    page * 50
                ),
                rusqlite::params_from_iter(vals.iter()),
            )?;
            Ok(json!({ "voters": rows, "total": total, "page": page }))
        })
        .await?;
    Ok(Json(v))
}

async fn voter(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let v = state
        .db
        .call(move |c| {
            let v = db::row(c, "SELECT * FROM fld_voters WHERE id = ?1", [&id])?.ok_or_else(|| not_found("voter"))?;
            let vid = v["voter_id"].as_str().unwrap_or("").to_string();
            let history = db::rows(
                c,
                "SELECT h.election_date AS date, h.election_type AS kind, h.method, h.party, e.description FROM fld_history h
                 LEFT JOIN fld_elections e ON e.date = h.election_date WHERE h.voter_id = ?1 ORDER BY h.election_date DESC",
                [&vid],
            )?;
            let elections = db::rows(c, "SELECT date, kind, description FROM fld_elections ORDER BY date DESC LIMIT 8", [])?;
            let knocks = db::rows(
                c,
                "SELECT k.id, k.result, k.support, k.issues_json, k.notes, k.follow_json, k.by_name, k.at, l.name AS list_name
                 FROM fld_knocks k LEFT JOIN fld_lists l ON l.id = k.list_id WHERE k.voter_ref = ?1 ORDER BY k.at DESC LIMIT 50",
                [&id],
            )?;
            let changes = db::rows(c, "SELECT what, at, before_json, after_json FROM fld_voter_changes WHERE voter_ref = ?1 ORDER BY id DESC LIMIT 20", [&id])?;
            let household = db::rows(
                c,
                "SELECT id, first_name, last_name, birth_year, party FROM fld_voters WHERE household_key = ?1 AND id != ?2 AND removed_at IS NULL ORDER BY birth_year",
                params![v["household_key"].as_str().unwrap_or(""), id],
            )?;
            let donor = match v["donor_id"].as_str() {
                Some(d) => db::row(c, "SELECT id, first_name, last_name, gift_count, total_cents, last_gift_at FROM ab_donors WHERE id = ?1", [d])?,
                None => None,
            };
            Ok(json!({ "voter": v, "history": history, "elections": elections, "knocks": knocks, "changes": changes, "household": household, "donor": donor }))
        })
        .await?;
    Ok(Json(v))
}

// ------------------------------------------------------------------------------------------------- universe and lists

async fn options(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_manage(&user)?;
    let v = state
        .db
        .call(|c| {
            let g = |sql: &str| db::rows(c, sql, []);
            Ok(json!({
                "parties": g("SELECT party AS value, COUNT(*) AS n FROM fld_voters WHERE removed_at IS NULL GROUP BY party ORDER BY n DESC")?
                    .into_iter().map(|mut r| { r["label"] = json!(voterfile::party_label(r["value"].as_str().unwrap_or(""))); r }).collect::<Vec<_>>(),
                "cities": g("SELECT city AS value, COUNT(*) AS n FROM fld_voters WHERE removed_at IS NULL AND city IS NOT NULL GROUP BY LOWER(city) ORDER BY n DESC LIMIT 300")?,
                "zips": g("SELECT zip AS value, COUNT(*) AS n FROM fld_voters WHERE removed_at IS NULL AND zip IS NOT NULL GROUP BY zip ORDER BY zip LIMIT 300")?,
                "precincts": g("SELECT precinct AS value, COUNT(*) AS n FROM fld_voters WHERE removed_at IS NULL AND precinct IS NOT NULL GROUP BY precinct ORDER BY precinct LIMIT 1000")?,
                "districts": g("SELECT house_district AS value, COUNT(*) AS n FROM fld_voters WHERE removed_at IS NULL AND house_district IS NOT NULL GROUP BY house_district ORDER BY house_district LIMIT 200")?,
                "elections": g("SELECT date, kind, description, voters FROM fld_elections ORDER BY date DESC LIMIT 20")?,
            }))
        })
        .await?;
    Ok(Json(v))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct StreetQ {
    q: String,
}

async fn streets(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<StreetQ>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let like = format!("{}%", q.q.trim().to_lowercase().replace(['%', '_'], ""));
    let v = state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT street_key AS value, MIN(street) AS label, MIN(city) AS city, COUNT(DISTINCT household_key) AS doors FROM fld_voters
                 WHERE removed_at IS NULL AND street_key LIKE ?1 GROUP BY street_key ORDER BY street_key LIMIT 20",
                [like],
            )
        })
        .await?;
    Ok(Json(json!({ "streets": v })))
}

#[derive(Deserialize)]
struct FiltersBody {
    #[serde(default)]
    filters: Filters,
}

async fn universe_count(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<FiltersBody>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let f = b.filters.clean();
    let described = universe::describe(&f);
    let (voters, doors) = state.db.call(move |c| universe::count(c, &f)).await?;
    Ok(Json(json!({ "voters": voters, "doors": doors, "described": described })))
}

#[derive(Deserialize)]
struct CutBody {
    #[serde(default)]
    filters: Filters,
    #[serde(default)]
    per: Option<usize>,
    #[serde(default)]
    name: Option<String>,
}

async fn lists_cut(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<CutBody>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let f = b.filters.clean();
    let per = b.per.unwrap_or(50);
    let name = b.name.unwrap_or_default();
    let uid = user.id.clone();
    let made = state.db.tx(move |tx| lists::create_lists(tx, &f, per, &name, Some(&uid), false)).await?;
    audit::log(
        &state,
        Some(&user),
        "field.lists.cut",
        &format!("{} cut {} walk {}", user.name, made.len(), if made.len() == 1 { "list" } else { "lists" }),
        None,
        json!({ "lists": made }),
    )
    .await?;
    state.bus.publish("field.lists.changed", json!({}));
    Ok(Json(json!({ "ids": made })))
}

const LIST_SQL: &str = "SELECT l.id, l.name, l.described, l.status, l.doors, l.voters, l.due_date, l.assignee_id, l.created_at, u.name AS assignee_name,
        (SELECT COUNT(DISTINCT k.household_key) FROM fld_knocks k WHERE k.list_id = l.id) AS knocked,
        (SELECT COUNT(DISTINCT k.household_key) FROM fld_knocks k WHERE k.list_id = l.id AND k.result = 'talked') AS talked,
        (SELECT MAX(k.at) FROM fld_knocks k WHERE k.list_id = l.id) AS last_at,
        (SELECT COUNT(*) FROM fld_shares s WHERE s.list_id = l.id AND s.revoked_at IS NULL AND s.expires_at > ?1) AS shares
     FROM fld_lists l LEFT JOIN users u ON u.id = l.assignee_id";

#[derive(Deserialize, Default)]
#[serde(default)]
struct ListQ {
    status: Option<String>,
}

async fn lists_all(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ListQ>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let status = q.status.filter(|s| matches!(s.as_str(), "open" | "done" | "archived")).unwrap_or_else(|| "open".into());
    let v = state
        .db
        .call(move |c| db::rows(c, &format!("{LIST_SQL} WHERE l.status = ?2 ORDER BY l.created_at DESC, l.name LIMIT 500"), params![time::now(), status]))
        .await?;
    Ok(Json(json!({ "lists": v })))
}

/// Lists assigned to me (any team member; managers also see the rest on the Walk lists page).
async fn mine(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    no_viewers(&user)?;
    let uid = user.id.clone();
    let v = state
        .db
        .call(move |c| db::rows(c, &format!("{LIST_SQL} WHERE l.assignee_id = ?2 AND l.status = 'open' ORDER BY l.due_date, l.name"), params![time::now(), uid]))
        .await?;
    Ok(Json(json!({ "lists": v })))
}

async fn team(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_manage(&user)?;
    let v = state
        .db
        .call(|c| db::rows(c, "SELECT id, name, role FROM users WHERE disabled_at IS NULL AND role != 'viewer' ORDER BY name", []))
        .await?;
    Ok(Json(json!({ "people": v })))
}

async fn list_one(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let v = state
        .db
        .call(move |c| {
            let list = db::row(c, &format!("{LIST_SQL} WHERE l.id = ?2"), params![time::now(), id])?.ok_or_else(|| not_found("walk list"))?;
            let doors = db::rows(
                c,
                "SELECT d.seq, d.address, d.street, d.side, d.city, d.zip, d.household_key AS key,
                        (SELECT COUNT(*) FROM fld_list_voters lv WHERE lv.list_id = d.list_id AND lv.household_key = d.household_key) AS voters,
                        (SELECT k.result FROM fld_knocks k WHERE k.list_id = d.list_id AND k.household_key = d.household_key ORDER BY k.at DESC LIMIT 1) AS result
                 FROM fld_list_doors d WHERE d.list_id = ?1 ORDER BY d.seq",
                [&id],
            )?;
            Ok(json!({ "list": list, "doors": doors }))
        })
        .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct ListPatch {
    name: Option<String>,
    /// "" = nobody.
    assignee_id: Option<String>,
    /// "" = no date.
    due_date: Option<String>,
    status: Option<String>,
}

async fn list_patch(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<ListPatch>) -> Result<Json<Value>> {
    need_manage(&user)?;
    if let Some(d) = b.due_date.as_deref().filter(|d| !d.is_empty()) {
        time::parse_date(d)?;
    }
    let (i2, by) = (id.clone(), user.id.clone());
    let assigned = state
        .db
        .tx(move |tx| {
            let old = db::row(tx, "SELECT assignee_id, name FROM fld_lists WHERE id = ?1", [&i2])?.ok_or_else(|| not_found("walk list"))?;
            let now = time::now();
            if let Some(n) = b.name.map(|n| n.trim().chars().take(100).collect::<String>()).filter(|n| !n.is_empty()) {
                tx.execute("UPDATE fld_lists SET name = ?2, updated_at = ?3 WHERE id = ?1", params![i2, n, now])?;
            }
            let mut assigned = None;
            if let Some(a) = b.assignee_id {
                let a = a.trim().to_string();
                if a.is_empty() {
                    tx.execute("UPDATE fld_lists SET assignee_id = NULL, updated_at = ?2 WHERE id = ?1", params![i2, now])?;
                } else {
                    let ok: i64 = db::one(tx, "SELECT COUNT(*) FROM users WHERE id = ?1 AND disabled_at IS NULL AND role != 'viewer'", [&a])?;
                    if ok == 0 {
                        return Err(invalid("Pick someone on the team (viewers can't walk lists)."));
                    }
                    tx.execute("UPDATE fld_lists SET assignee_id = ?2, updated_at = ?3 WHERE id = ?1", params![i2, a, now])?;
                    if old["assignee_id"].as_str() != Some(a.as_str()) && a != by {
                        assigned = Some((a, old["name"].as_str().unwrap_or("").to_string()));
                    }
                }
            }
            if let Some(d) = b.due_date {
                tx.execute("UPDATE fld_lists SET due_date = ?2, updated_at = ?3 WHERE id = ?1", params![i2, (!d.is_empty()).then_some(d), now])?;
            }
            if let Some(s) = b.status.filter(|s| matches!(s.as_str(), "open" | "done" | "archived")) {
                tx.execute("UPDATE fld_lists SET status = ?2, updated_at = ?3 WHERE id = ?1", params![i2, s, now])?;
            }
            Ok(assigned)
        })
        .await?;
    if let Some((to, name)) = assigned {
        let mut n = notify::Notice::new(notify::To::User(to), "team", "You have a walk list");
        n.body = Some(format!("{} gave you {name}. Open it on your phone to start knocking.", user.name));
        n.route = Some(format!("/field/canvass/{id}"));
        notify::send(&state, n).await?;
    }
    state.bus.publish("field.lists.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

async fn list_delete(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let i2 = id.clone();
    let kept = state
        .db
        .tx(move |tx| {
            let knocks: i64 = db::one(tx, "SELECT COUNT(*) FROM fld_knocks WHERE list_id = ?1", [&i2])?;
            if knocks > 0 {
                // Results stay; the list is put away.
                tx.execute("UPDATE fld_lists SET status = 'archived', updated_at = ?2 WHERE id = ?1", params![i2, time::now()])?;
                tx.execute("UPDATE fld_shares SET revoked_at = ?2 WHERE list_id = ?1 AND revoked_at IS NULL", params![i2, time::now()])?;
                return Ok(true);
            }
            tx.execute("DELETE FROM fld_list_doors WHERE list_id = ?1", [&i2])?;
            tx.execute("DELETE FROM fld_list_voters WHERE list_id = ?1", [&i2])?;
            tx.execute("DELETE FROM fld_shares WHERE list_id = ?1", [&i2])?;
            tx.execute("DELETE FROM fld_lists WHERE id = ?1", [&i2])?;
            Ok(false)
        })
        .await?;
    state.bus.publish("field.lists.changed", json!({ "id": id }));
    Ok(Json(json!({ "archived": kept })))
}

// ------------------------------------------------------------------------------------------------- share links

async fn shares(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let v = state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT s.id, s.name, s.expires_at, s.revoked_at, s.created_at, s.last_used_at,
                        (SELECT COUNT(DISTINCT k.client_id) FROM fld_knocks k WHERE k.by_share = s.id) AS doors
                 FROM fld_shares s WHERE s.list_id = ?1 ORDER BY s.created_at DESC",
                [id],
            )
        })
        .await?;
    // With no public address the links only open on this computer; the page says so.
    Ok(Json(json!({ "shares": v, "online": online(&state).is_some() })))
}

fn online(state: &AppState) -> Option<String> {
    state.cfg.public_url.as_deref().filter(|u| !u.is_empty()).map(|u| u.trim_end_matches('/').to_string())
}

#[derive(Deserialize)]
struct ShareBody {
    name: String,
    #[serde(default)]
    days: Option<i64>,
}

async fn share_new(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<ShareBody>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let name: String = b.name.trim().chars().filter(|c| !c.is_control()).take(80).collect();
    if name.is_empty() {
        return Err(invalid("Type the volunteer's name, so their results say who knocked."));
    }
    let days = b.days.unwrap_or(7).clamp(1, 30);
    let token = format!("{}{}", ids::token(), ids::token()).chars().filter(|c| c.is_ascii_alphanumeric()).take(43).collect::<String>();
    let expires = time::fmt(time::now_utc() + chrono::Duration::days(days));
    let sid = ids::new_id("fsh");
    let (s2, i2, h, n2, e2, u2) = (sid.clone(), id.clone(), canvass::hash_token(&token), name.clone(), expires.clone(), user.id.clone());
    state
        .db
        .call(move |c| {
            let st: Option<String> = c.query_row("SELECT status FROM fld_lists WHERE id = ?1", [&i2], |r| r.get(0)).optional()?;
            match st.as_deref() {
                None => return Err(not_found("walk list")),
                Some("archived") => return Err(invalid("This list was put away. Open it again before sharing it.")),
                _ => {}
            }
            c.execute(
                "INSERT INTO fld_shares (id, list_id, token_hash, name, expires_at, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![s2, i2, h, n2, e2, u2, time::now()],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "field.share.made", &format!("{} shared a walk list with {name}", user.name), Some(("field_list", &id)), json!({})).await?;
    let path = format!("/walk/{token}");
    Ok(Json(json!({ "id": sid, "url": online(&state).map(|u| format!("{u}{path}")), "path": path, "expires_at": expires })))
}

async fn share_off(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let n = state
        .db
        .call(move |c| Ok(c.execute("UPDATE fld_shares SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL", params![id, time::now()])?))
        .await?;
    Ok(Json(json!({ "ok": n > 0 })))
}

// ------------------------------------------------------------------------------------------------- script

async fn script_get(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    no_viewers(&user)?;
    let s: Option<String> = state.settings.get("field.script").await?;
    Ok(Json(json!({ "script": s.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| canvass::DEFAULT_SCRIPT.to_string()), "default": canvass::DEFAULT_SCRIPT })))
}

#[derive(Deserialize)]
struct ScriptBody {
    script: String,
}

async fn script_put(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ScriptBody>) -> Result<Json<Value>> {
    need_manage(&user)?;
    let s: String = b.script.chars().take(2000).collect();
    state.settings.set("field.script", s.trim(), Some(&user.id)).await?;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------------------------------------- canvassing

/// A manager, or the person the list is assigned to.
async fn may_walk(state: &AppState, user: &User, list: &str) -> Result<()> {
    no_viewers(user)?;
    if is_manager(user) {
        return Ok(());
    }
    let (l, u) = (list.to_string(), user.id.clone());
    let n: i64 = state.db.call(move |c| db::one(c, "SELECT COUNT(*) FROM fld_lists WHERE id = ?1 AND assignee_id = ?2", params![l, u])).await?;
    if n == 0 {
        return Err(forbidden("This walk list isn't assigned to you."));
    }
    Ok(())
}

async fn canvass_get(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    may_walk(&state, &user, &id).await?;
    let v = state.db.call(move |c| canvass::list_payload(c, &id, false)).await?;
    Ok(Json(v))
}

async fn canvass_post(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<ResultsBody>) -> Result<Json<Value>> {
    may_walk(&state, &user, &id).await?;
    let tz = time::tz(&state);
    let who = Sender { user_id: Some(user.id.clone()), share_id: None, name: user.name.clone() };
    let (i2, w2) = (id.clone(), who.clone());
    let saved = state.db.tx(move |tx| canvass::save_results(tx, &i2, &b.results, &w2, tz, time::now_utc(), false)).await?;
    canvass::after_save(&state, &id, &saved, &who, Some(&user)).await?;
    Ok(Json(json!({ "accepted": saved.accepted, "new": saved.new, "already": saved.already, "refused": saved.refused })))
}

// ------------------------------------------------------------------------------------------------- dashboard

async fn dash(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    // Everyone signed in sees totals; names of lists and volunteers only for the team (not viewers).
    let names = !matches!(user.role, Role::Viewer);
    let v = state.db.call(move |c| dashboard::dashboard(c, names, None)).await?;
    Ok(Json(v))
}

async fn export(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Response> {
    if !user.can(Perm::ExportData) {
        return Err(forbidden("Only owners and admins can download voter data."));
    }
    let (body, n) = state.db.call(|c| dashboard::export_csv(c)).await?;
    audit::log(&state, Some(&user), "field.export", &format!("{} downloaded {n} door knocking results", user.name), None, json!({})).await?;
    use axum::http::header;
    let mut res = Response::new(Body::from(body));
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, "text/csv; charset=utf-8".parse().expect("header"));
    h.insert(header::CONTENT_DISPOSITION, "attachment; filename=\"door-knocking.csv\"".parse().expect("header"));
    h.insert(header::CACHE_CONTROL, "no-store".parse().expect("header"));
    Ok(res)
}
