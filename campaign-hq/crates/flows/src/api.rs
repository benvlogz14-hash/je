//! The routes under `/api/flows`. Reading flows, numbers and templates is open to everyone signed in (no person's
//! details are in those replies); changing anything needs `edit_automations`; the runs list (names of people) needs
//! `view_inbox`.

use std::collections::HashMap;

use hq_core::prelude::*;

use crate::engine::{self, StartOpts};
use crate::graph::{Graph, NODE_TYPES, TRIGGER_KINDS};
use crate::templates;
use crate::triggers;
use crate::validate::{validate_with, Known, Problem};

const MAX_NODES: usize = 400;
const MAX_GRAPH_BYTES: usize = 512 * 1024;
const MAX_TRIGGERS: i64 = 20;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list).post(create))
        .route("/ping", get(ping))
        .route("/templates", get(list_templates))
        .route("/from-template", post(from_template))
        .route("/validate", post(validate_draft))
        .route("/import", post(import))
        .route("/merge-tags", get(merge_tags))
        .route("/lookups", get(lookups))
        .route("/runs/{run_id}", get(run_detail))
        .route("/runs/{run_id}/stop", post(run_stop))
        .route("/triggers/{tid}", patch(trigger_update).delete(trigger_delete))
        .route("/{id}", get(detail).patch(update).delete(remove))
        .route("/{id}/graph", put(save_graph))
        .route("/{id}/validate", post(validate_flow))
        .route("/{id}/publish", post(publish))
        .route("/{id}/pause", post(pause))
        .route("/{id}/resume", post(resume))
        .route("/{id}/archive", post(archive))
        .route("/{id}/restore", post(restore))
        .route("/{id}/duplicate", post(duplicate))
        .route("/{id}/export", get(export))
        .route("/{id}/start", post(start))
        .route("/{id}/test", post(test_run))
        .route("/{id}/stats", get(stats))
        .route("/{id}/stats/nodes", get(node_stats))
        .route("/{id}/runs", get(runs))
        .route("/{id}/versions", get(versions))
        .route("/{id}/versions/{v}", get(version_get))
        .route("/{id}/versions/{v}/restore", post(version_restore))
        .route("/{id}/triggers", get(trigger_list).post(trigger_create))
}

async fn ping() -> Json<Value> {
    Json(json!({ "module": "flows", "ok": true }))
}

// ----- helpers -----------------------------------------------------------------------------------------------------

fn clip(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

fn clean_name(raw: Option<&str>) -> Result<String> {
    let n = clip(raw.unwrap_or(""), 80);
    if n.is_empty() {
        return Err(invalid("Give the flow a name."));
    }
    Ok(n)
}

fn clean_refcode(raw: &str) -> Result<Option<String>> {
    let r = raw.trim();
    if r.is_empty() {
        return Ok(None);
    }
    if r.len() > 40 || !r.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(invalid("The ref code may use letters, numbers, dashes and underscores (up to 40)."));
    }
    Ok(Some(r.to_string()))
}

/// Reads a graph sent by the builder, with plain errors.
pub fn parse_graph(v: &Value) -> Result<Graph> {
    if v.is_null() {
        return Ok(Graph { version: 1, start: None, nodes: vec![] });
    }
    let text = serde_json::to_string(v)?;
    if text.len() > MAX_GRAPH_BYTES {
        return Err(invalid("This flow is too big to save. Split it into two flows joined with a Start another flow step."));
    }
    let g: Graph = serde_json::from_value(v.clone())
        .map_err(|_| invalid("The flow's steps could not be read. Every step needs an id, a type and its settings."))?;
    if g.nodes.len() > MAX_NODES {
        return Err(invalid(format!("A flow can have at most {MAX_NODES} steps.")));
    }
    for n in &g.nodes {
        if !NODE_TYPES.contains(&n.kind.as_str()) {
            return Err(invalid(format!("\"{}\" is not a kind of step we know.", clip(&n.kind, 30))));
        }
    }
    Ok(g)
}

fn flow_row(c: &Connection, id: &str) -> Result<Value> {
    db::row(
        c,
        "SELECT id, name, description, folder, status, graph_json, published_json, version, published_at, published_by,
                template_key, refcode, created_by, created_at, updated_at, draft_rev
         FROM flow_flows WHERE id = ?1",
        [id],
    )?
    .ok_or_else(|| not_found("flow"))
}

fn trigger_rows(c: &Connection, flow_id: &str) -> Result<Vec<Value>> {
    let mut list = db::rows(
        c,
        "SELECT id, flow_id, kind, channel_id, config_json, enabled, hits, last_hit_at, created_at
         FROM flow_triggers WHERE flow_id = ?1 ORDER BY created_at, id",
        [flow_id],
    )?;
    for t in list.iter_mut() {
        let kind = t["kind"].as_str().unwrap_or("").to_string();
        t["summary"] = json!(triggers::summary(&kind, &t["config"]));
        t["enabled"] = json!(t["enabled"].as_i64() == Some(1));
    }
    Ok(list)
}

fn known_for(c: &Connection, flow_id: Option<&str>, donate_ready: bool) -> Result<Known> {
    let col = |sql: &str| -> Result<Vec<String>> {
        let mut st = c.prepare(sql)?;
        let v = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(v)
    };
    let comment_started = match flow_id {
        Some(id) => {
            let n: i64 = db::one(
                c,
                "SELECT COUNT(*) FROM flow_triggers WHERE flow_id = ?1 AND kind IN ('comment','live_comment') AND enabled = 1",
                [id],
            )?;
            n > 0
        }
        None => false,
    };
    Ok(Known {
        fields: Some(col("SELECT key FROM msg_fields")?),
        flows: Some(col("SELECT id FROM flow_flows WHERE status != 'archived'")?),
        users: Some(col("SELECT id FROM users")?),
        donate_ready: Some(donate_ready),
        comment_started,
    })
}

async fn donate_ready(state: &AppState) -> Result<bool> {
    Ok(!Campaign::load(state).await?.donate_url.trim().is_empty())
}

fn problems_json(p: &[Problem]) -> Value {
    let errors = p.iter().filter(|x| x.is_error()).count();
    json!({ "ok": errors == 0, "errors": errors, "warnings": p.len() - errors, "problems": p })
}

/// The full flow as the builder reads it.
fn detail_value(c: &Connection, id: &str, donate_ready: bool) -> Result<Value> {
    let mut f = flow_row(c, id)?;
    let graph = parse_graph(&f["graph"]).unwrap_or_default();
    let known = known_for(c, Some(id), donate_ready)?;
    let problems = validate_with(&graph, &known);
    let changed = f["published"].is_null() || f["published"] != f["graph"];
    f["triggers"] = json!(trigger_rows(c, id)?);
    f["problems"] = problems_json(&problems);
    f["unpublished_changes"] = json!(changed);
    f["has_published"] = json!(!f["published"].is_null());
    if let Some(o) = f.as_object_mut() {
        o.remove("published");
    }
    Ok(f)
}

fn changed(state: &AppState, id: &str) {
    state.bus.publish("flows.flow.changed", json!({ "id": id }));
}

fn need_edit(user: &User) -> Result<()> {
    user.need(Perm::EditAutomations)
}

// ----- list and create ---------------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ListQ {
    status: Option<String>,
    q: Option<String>,
}

/// `GET /api/flows?status=live|draft|paused|archived|all`: every flow (archived ones only when asked) with its
/// triggers and last 7 days.
async fn list(State(state): State<AppState>, AuthUser(_user): AuthUser, Query(q): Query<ListQ>) -> Result<Json<Value>> {
    let status = q.status.unwrap_or_default();
    if !status.is_empty() && !matches!(status.as_str(), "draft" | "live" | "paused" | "archived" | "all") {
        return Err(invalid("Pick a status: draft, live, paused, archived or all."));
    }
    let search = q.q.map(|s| clip(&s, 80).to_lowercase()).unwrap_or_default();
    let since = time::fmt(time::now_utc() - chrono::Duration::days(7));
    let items = state
        .db
        .call(move |c| {
            let rows = db::rows(
                c,
                "SELECT f.id, f.name, f.status, f.description, f.folder, f.version, f.template_key, f.updated_at, f.published_at,
                   (SELECT COUNT(*) FROM flow_runs r WHERE r.flow_id = f.id AND r.flow_version > 0 AND r.started_at >= ?1) AS runs_7d,
                   (SELECT COUNT(*) FROM flow_runs r WHERE r.flow_id = f.id AND r.flow_version > 0 AND r.started_at >= ?1 AND r.status = 'done') AS done_7d,
                   (SELECT COALESCE(SUM(a.amount_cents), 0) FROM attributions a WHERE a.source_type = 'flow' AND a.source_id = f.id) AS raised_cents
                 FROM flow_flows f
                 WHERE (?2 = '' AND f.status != 'archived') OR ?2 = 'all' OR f.status = ?2
                 ORDER BY CASE f.status WHEN 'live' THEN 0 WHEN 'paused' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END, f.updated_at DESC",
                params![since, status],
            )?;
            let mut out = Vec::new();
            for mut r in rows {
                if !search.is_empty() {
                    let hay = format!("{} {}", r["name"].as_str().unwrap_or(""), r["description"].as_str().unwrap_or("")).to_lowercase();
                    if !hay.contains(&search) {
                        continue;
                    }
                }
                let id = r["id"].as_str().unwrap_or("").to_string();
                let trig: Vec<Value> = trigger_rows(c, &id)?
                    .into_iter()
                    .map(|t| json!({ "id": t["id"], "kind": t["kind"], "summary": t["summary"], "enabled": t["enabled"] }))
                    .collect();
                let runs = r["runs_7d"].as_i64().unwrap_or(0);
                let done = r["done_7d"].as_i64().unwrap_or(0);
                r["triggers"] = json!(trig);
                r["completion_rate"] = if runs > 0 { json!((done as f64 / runs as f64 * 1000.0).round() / 1000.0) } else { Value::Null };
                if let Some(o) = r.as_object_mut() {
                    o.remove("done_7d");
                }
                out.push(r);
            }
            Ok(out)
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
pub struct CreateBody {
    name: Option<String>,
    description: Option<String>,
    folder: Option<String>,
    refcode: Option<String>,
    graph: Option<Value>,
}

/// `POST /api/flows { name, description?, folder?, refcode?, graph? }`: a new draft. With no graph it starts with
/// one message step.
async fn create(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<CreateBody>) -> Result<Json<Value>> {
    need_edit(&user)?;
    let name = clean_name(b.name.as_deref())?;
    let graph = match b.graph {
        Some(g) if !g.is_null() => parse_graph(&g)?,
        _ => parse_graph(&json!({
            "version": 1, "start": "n1",
            "nodes": [{ "id": "n1", "type": "message", "x": 80, "y": 120, "title": "First message",
                        "data": { "parts": [{ "kind": "text", "text": "Hi {{first_name}}! Thanks for reaching out." }] } }]
        }))?,
    };
    let refcode = clean_refcode(b.refcode.as_deref().unwrap_or(""))?;
    let id = insert_flow(
        &state,
        NewFlow {
            name: name.clone(),
            description: b.description.map(|d| clip(&d, 400)).filter(|d| !d.is_empty()),
            folder: b.folder.map(|d| clip(&d, 60)).filter(|d| !d.is_empty()),
            refcode,
            template_key: None,
            graph,
            triggers: vec![],
            created_by: Some(user.id.clone()),
        },
    )
    .await?;
    audit::log(&state, Some(&user), "flows.flow.created", &format!("{} made the flow \"{}\"", user.first_name(), name), Some(("flow", &id)), json!({})).await?;
    changed(&state, &id);
    let dr = donate_ready(&state).await?;
    Ok(Json(state.db.call(move |c| detail_value(c, &id, dr)).await?))
}

struct NewFlow {
    name: String,
    description: Option<String>,
    folder: Option<String>,
    refcode: Option<String>,
    template_key: Option<String>,
    graph: Graph,
    triggers: Vec<(String, Value, bool)>,
    created_by: Option<String>,
}

async fn insert_flow(state: &AppState, f: NewFlow) -> Result<String> {
    let id = ids::new_id("flw");
    let fid = id.clone();
    let graph_text = serde_json::to_string(&f.graph)?;
    state
        .db
        .tx(move |tx| {
            let now = time::now();
            tx.execute(
                "INSERT INTO flow_flows (id, name, description, folder, status, graph_json, version, template_key, refcode, created_by, created_at, updated_at, draft_rev)
                 VALUES (?1, ?2, ?3, ?4, 'draft', ?5, 0, ?6, ?7, ?8, ?9, ?9, 1)",
                params![fid, f.name, f.description, f.folder, graph_text, f.template_key, f.refcode, f.created_by, now],
            )?;
            for (kind, config, enabled) in &f.triggers {
                tx.execute(
                    "INSERT INTO flow_triggers (id, flow_id, kind, channel_id, config_json, enabled, created_at) VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6)",
                    params![ids::new_id("ftr"), fid, kind, config.to_string(), *enabled as i64, now],
                )?;
            }
            Ok(())
        })
        .await?;
    Ok(id)
}

// ----- one flow ----------------------------------------------------------------------------------------------------

/// `GET /api/flows/:id`: the draft graph, triggers, problems and whether there are unpublished changes.
async fn detail(State(state): State<AppState>, AuthUser(_user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    let dr = donate_ready(&state).await?;
    Ok(Json(state.db.call(move |c| detail_value(c, &id, dr)).await?))
}

#[derive(Deserialize)]
pub struct UpdateBody {
    name: Option<String>,
    description: Option<String>,
    folder: Option<String>,
    refcode: Option<String>,
}

/// `PATCH /api/flows/:id { name?, description?, folder?, refcode? }`.
async fn update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<UpdateBody>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    let name = match &b.name {
        Some(n) => Some(clean_name(Some(n))?),
        None => None,
    };
    let refcode = match &b.refcode {
        Some(r) => Some(clean_refcode(r)?),
        None => None,
    };
    let (fid, desc, folder) = (id.clone(), b.description.map(|d| clip(&d, 400)), b.folder.map(|d| clip(&d, 60)));
    let title = state
        .db
        .tx(move |tx| {
            let f = flow_row(tx, &fid)?;
            let now = time::now();
            if let Some(n) = &name {
                tx.execute("UPDATE flow_flows SET name = ?2, updated_at = ?3 WHERE id = ?1", params![fid, n, now])?;
            }
            if let Some(d) = &desc {
                tx.execute("UPDATE flow_flows SET description = NULLIF(?2, ''), updated_at = ?3 WHERE id = ?1", params![fid, d, now])?;
            }
            if let Some(d) = &folder {
                tx.execute("UPDATE flow_flows SET folder = NULLIF(?2, ''), updated_at = ?3 WHERE id = ?1", params![fid, d, now])?;
            }
            if let Some(r) = &refcode {
                tx.execute("UPDATE flow_flows SET refcode = ?2, updated_at = ?3 WHERE id = ?1", params![fid, r, now])?;
            }
            Ok(name.unwrap_or_else(|| f["name"].as_str().unwrap_or("").to_string()))
        })
        .await?;
    audit::log(&state, Some(&user), "flows.flow.updated", &format!("{} changed the details of \"{}\"", user.first_name(), title), Some(("flow", &id)), json!({})).await?;
    changed(&state, &id);
    let dr = donate_ready(&state).await?;
    Ok(Json(state.db.call(move |c| detail_value(c, &id, dr)).await?))
}

/// `DELETE /api/flows/:id`: deletes a draft or archived flow. Live and paused flows are archived first.
async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_edit(&user)?;
    let fid = id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let f = flow_row(tx, &fid)?;
            if matches!(f["status"].as_str(), Some("live") | Some("paused")) {
                return Err(invalid("Archive this flow before deleting it. Archiving stops it and keeps its numbers."));
            }
            let active: i64 = db::one(tx, "SELECT COUNT(*) FROM flow_runs WHERE flow_id = ?1 AND status IN ('active','waiting')", [&fid])?;
            if active > 0 {
                return Err(invalid("People are still in this flow. Archive it first to stop their runs."));
            }
            tx.execute("DELETE FROM flow_triggers WHERE flow_id = ?1", [&fid])?;
            tx.execute("DELETE FROM flows_versions WHERE flow_id = ?1", [&fid])?;
            tx.execute("DELETE FROM flow_flows WHERE id = ?1", [&fid])?;
            Ok(f["name"].as_str().unwrap_or("").to_string())
        })
        .await?;
    audit::log(&state, Some(&user), "flows.flow.deleted", &format!("{} deleted the flow \"{}\"", user.first_name(), name), Some(("flow", &id)), json!({})).await?;
    changed(&state, &id);
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct GraphBody {
    graph: Value,
    /// The `draft_rev` the builder loaded. When someone else saved since, the save is refused.
    base_rev: Option<i64>,
}

/// `PUT /api/flows/:id/graph { graph, base_rev }`: saves the draft. Replies `{ draft_rev, problems }`; a stale
/// `base_rev` gets a 409 with a plain message.
async fn save_graph(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<GraphBody>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    let graph = parse_graph(&b.graph)?;
    let text = serde_json::to_string(&graph)?;
    let dr = donate_ready(&state).await?;
    let fid = id.clone();
    let (rev, problems) = state
        .db
        .tx(move |tx| {
            let f = flow_row(tx, &fid)?;
            if f["status"] == "archived" {
                return Err(invalid("This flow is archived. Restore it to change it."));
            }
            let cur = f["draft_rev"].as_i64().unwrap_or(0);
            if let Some(base) = b.base_rev {
                if base != cur {
                    return Err(conflict("Someone else saved this flow while you were editing. Reload it to see their changes, then make yours again."));
                }
            }
            let rev = cur + 1;
            tx.execute("UPDATE flow_flows SET graph_json = ?2, draft_rev = ?3, updated_at = ?4 WHERE id = ?1", params![fid, text, rev, time::now()])?;
            let known = known_for(tx, Some(&fid), dr)?;
            Ok((rev, validate_with(&graph, &known)))
        })
        .await?;
    changed(&state, &id);
    Ok(Json(json!({ "draft_rev": rev, "problems": problems_json(&problems) })))
}

#[derive(Deserialize)]
pub struct ValidateBody {
    graph: Value,
    #[serde(default)]
    comment_started: bool,
}

/// `POST /api/flows/validate { graph, comment_started? }`: checks a graph that is not saved.
async fn validate_draft(State(state): State<AppState>, AuthUser(_user): AuthUser, Json(b): Json<ValidateBody>) -> Result<Json<Value>> {
    let graph = parse_graph(&b.graph)?;
    let dr = donate_ready(&state).await?;
    let problems = state
        .db
        .call(move |c| {
            let mut k = known_for(c, None, dr)?;
            k.comment_started = b.comment_started;
            Ok(validate_with(&graph, &k))
        })
        .await?;
    Ok(Json(problems_json(&problems)))
}

/// `POST /api/flows/:id/validate`: checks the saved draft.
async fn validate_flow(State(state): State<AppState>, AuthUser(_user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    let dr = donate_ready(&state).await?;
    let problems = state
        .db
        .call(move |c| {
            let f = flow_row(c, &id)?;
            let graph = parse_graph(&f["graph"])?;
            Ok(validate_with(&graph, &known_for(c, Some(&id), dr)?))
        })
        .await?;
    Ok(Json(problems_json(&problems)))
}

#[derive(Deserialize, Default)]
pub struct PublishBody {
    note: Option<String>,
}

/// `POST /api/flows/:id/publish { note? }`: checks the draft and makes it the live version. People already in a run
/// keep the version they started on.
async fn publish(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    body: Option<Json<PublishBody>>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    let note = body.and_then(|b| b.0.note).map(|n| clip(&n, 200)).filter(|n| !n.is_empty());
    let dr = donate_ready(&state).await?;
    let (fid, uid) = (id.clone(), user.id.clone());
    let (name, version) = state
        .db
        .tx(move |tx| {
            let f = flow_row(tx, &fid)?;
            if f["status"] == "archived" {
                return Err(invalid("This flow is archived. Restore it before publishing."));
            }
            let graph = parse_graph(&f["graph"])?;
            let problems = validate_with(&graph, &known_for(tx, Some(&fid), dr)?);
            let errors: Vec<&Problem> = problems.iter().filter(|p| p.is_error()).collect();
            if let Some(first) = errors.first() {
                let more = if errors.len() > 1 { format!(" ({} more to fix.)", errors.len() - 1) } else { String::new() };
                return Err(invalid(format!("Fix this before publishing: {}{more}", first.message)));
            }
            let version = f["version"].as_i64().unwrap_or(0) + 1;
            let text = serde_json::to_string(&graph)?;
            let trig = json!(trigger_rows(tx, &fid)?
                .into_iter()
                .map(|t| json!({ "kind": t["kind"], "config": t["config"], "enabled": t["enabled"], "channel_id": t["channel_id"] }))
                .collect::<Vec<_>>());
            let now = time::now();
            tx.execute(
                "INSERT OR REPLACE INTO flows_versions (flow_id, version, graph_json, triggers_json, note, published_at, published_by)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![fid, version, text, trig.to_string(), note, now, uid],
            )?;
            tx.execute(
                "UPDATE flow_flows SET published_json = ?2, version = ?3, status = 'live', published_at = ?4, published_by = ?5, updated_at = ?4 WHERE id = ?1",
                params![fid, text, version, now, uid],
            )?;
            Ok((f["name"].as_str().unwrap_or("").to_string(), version))
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "flows.flow.published",
        &format!("{} published version {} of \"{}\"", user.first_name(), version, name),
        Some(("flow", &id)),
        json!({ "version": version }),
    )
    .await?;
    changed(&state, &id);
    Ok(Json(state.db.call(move |c| detail_value(c, &id, dr)).await?))
}

async fn set_status(state: &AppState, user: &User, id: &str, to: &str) -> Result<Value> {
    need_edit(user)?;
    let (fid, to_s) = (id.to_string(), to.to_string());
    let (name, from) = state
        .db
        .tx(move |tx| {
            let f = flow_row(tx, &fid)?;
            let from = f["status"].as_str().unwrap_or("").to_string();
            match to_s.as_str() {
                "paused" if from != "live" => return Err(invalid("Only a live flow can be paused.")),
                "live" if from == "archived" => return Err(invalid("Restore this flow first.")),
                "live" if f["published"].is_null() => return Err(invalid("Publish this flow first.")),
                "draft" if from != "archived" => return Err(invalid("This flow is not archived.")),
                _ => {}
            }
            // A restored flow that was published comes back paused, so nothing starts until someone resumes it.
            let to_final = if to_s == "draft" && !f["published"].is_null() { "paused".to_string() } else { to_s.clone() };
            tx.execute("UPDATE flow_flows SET status = ?2, updated_at = ?3 WHERE id = ?1", params![fid, to_final, time::now()])?;
            Ok((f["name"].as_str().unwrap_or("").to_string(), from))
        })
        .await?;
    let mut stopped = 0;
    if to == "archived" {
        // Everyone still in it is stopped.
        let fid = id.to_string();
        let people: Vec<String> = state
            .db
            .call(move |c| {
                let mut st = c.prepare("SELECT DISTINCT contact_id FROM flow_runs WHERE flow_id = ?1 AND status IN ('active','waiting')")?;
                let v = st.query_map([&fid], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(v)
            })
            .await?;
        for cid in people {
            let _g = engine::lock_contact(&cid).await;
            stopped += stop_flow_runs(state, id, &cid, "The flow was archived.").await?;
        }
    }
    let verb = match to {
        "paused" => "paused",
        "live" => "resumed",
        "archived" => "archived",
        _ => "restored",
    };
    audit::log(state, Some(user), &format!("flows.flow.{verb}"), &format!("{} {} \"{}\"", user.first_name(), verb, name), Some(("flow", id)), json!({ "from": from, "stopped_runs": stopped })).await?;
    changed(state, id);
    let dr = donate_ready(state).await?;
    let fid = id.to_string();
    state.db.call(move |c| detail_value(c, &fid, dr)).await
}

/// Stops one person's live runs of one flow (caller holds their lock).
async fn stop_flow_runs(state: &AppState, flow_id: &str, contact_id: &str, why: &str) -> Result<usize> {
    let (fid, cid, w) = (flow_id.to_string(), contact_id.to_string(), why.to_string());
    let ids: Vec<String> = state
        .db
        .tx(move |tx| {
            let mut st = tx.prepare("SELECT id FROM flow_runs WHERE flow_id = ?1 AND contact_id = ?2 AND status IN ('active','waiting')")?;
            let ids: Vec<String> = st.query_map(params![fid, cid], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            drop(st);
            for rid in &ids {
                if let Some(mut r) = engine::load_run(tx, rid)? {
                    r.status = "stopped".into();
                    r.ended_at = Some(time::now());
                    r.end_reason = Some(w.clone());
                    r.waiting_for = None;
                    r.wait_until = None;
                    engine::save_run(tx, &r)?;
                    engine::event(tx, &r, r.node_id.clone().as_deref(), "end", json!({ "status": "stopped", "reason": w }))?;
                }
            }
            Ok(ids)
        })
        .await?;
    for rid in &ids {
        state.jobs.cancel_key(&format!("flows.resume:{rid}")).await?;
        state.bus.publish("flows.run.changed", json!({ "id": rid, "flow_id": flow_id }));
    }
    Ok(ids.len())
}

/// `POST /api/flows/:id/pause`: no new runs start; people already in it carry on.
async fn pause(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    Ok(Json(set_status(&state, &user, &id, "paused").await?))
}
/// `POST /api/flows/:id/resume`: live again.
async fn resume(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    Ok(Json(set_status(&state, &user, &id, "live").await?))
}
/// `POST /api/flows/:id/archive`: stops it and everyone in it; numbers are kept.
async fn archive(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    Ok(Json(set_status(&state, &user, &id, "archived").await?))
}
/// `POST /api/flows/:id/restore`: back from the archive (paused if it was published, else a draft).
async fn restore(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    Ok(Json(set_status(&state, &user, &id, "draft").await?))
}

/// `POST /api/flows/:id/duplicate`: a draft copy with the same steps and triggers (they only fire once it is published).
async fn duplicate(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_edit(&user)?;
    let fid = id.clone();
    let (f, trig) = state.db.call(move |c| Ok((flow_row(c, &fid)?, trigger_rows(c, &fid)?))).await?;
    let name = clip(&format!("Copy of {}", f["name"].as_str().unwrap_or("flow")), 80);
    let new_id = insert_flow(
        &state,
        NewFlow {
            name: name.clone(),
            description: f["description"].as_str().map(String::from),
            folder: f["folder"].as_str().map(String::from),
            refcode: f["refcode"].as_str().map(String::from),
            template_key: f["template_key"].as_str().map(String::from),
            graph: parse_graph(&f["graph"])?,
            triggers: trig
                .iter()
                .map(|t| (t["kind"].as_str().unwrap_or("").to_string(), t["config"].clone(), t["enabled"].as_bool().unwrap_or(true)))
                .collect(),
            created_by: Some(user.id.clone()),
        },
    )
    .await?;
    audit::log(&state, Some(&user), "flows.flow.duplicated", &format!("{} copied \"{}\"", user.first_name(), f["name"].as_str().unwrap_or("")), Some(("flow", &new_id)), json!({ "from": id })).await?;
    changed(&state, &new_id);
    let dr = donate_ready(&state).await?;
    Ok(Json(state.db.call(move |c| detail_value(c, &new_id, dr)).await?))
}

/// `GET /api/flows/:id/export`: the flow as a file another campaign can import (no people or numbers in it).
async fn export(State(state): State<AppState>, AuthUser(_user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    let (f, trig) = state.db.call(move |c| Ok((flow_row(c, &id)?, trigger_rows(c, &id)?))).await?;
    Ok(Json(json!({
        "format": "campaign-hq-flow",
        "format_version": 1,
        "name": f["name"],
        "description": f["description"],
        "refcode": f["refcode"],
        "template_key": f["template_key"],
        "graph": f["graph"],
        "triggers": trig.iter().map(|t| json!({ "kind": t["kind"], "config": t["config"], "enabled": t["enabled"] })).collect::<Vec<_>>(),
        "exported_at": time::now(),
    })))
}

/// `POST /api/flows/import { format: "campaign-hq-flow", name, graph, triggers }`: a new draft from an exported file.
async fn import(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<Value>) -> Result<Json<Value>> {
    need_edit(&user)?;
    if b["format"] != "campaign-hq-flow" {
        return Err(invalid("This file is not a Campaign HQ flow."));
    }
    let name = clean_name(b["name"].as_str())?;
    let graph = parse_graph(&b["graph"])?;
    let mut trig = Vec::new();
    if let Some(list) = b["triggers"].as_array() {
        if list.len() as i64 > MAX_TRIGGERS {
            return Err(invalid(format!("A flow can have at most {MAX_TRIGGERS} triggers.")));
        }
        for t in list {
            let kind = t["kind"].as_str().unwrap_or("").to_string();
            let config = triggers::clean_config(&kind, &t["config"])?;
            // Imported triggers start switched off, so nothing fires before the team has looked.
            trig.push((kind, config, false));
        }
    }
    let refcode = clean_refcode(b["refcode"].as_str().unwrap_or(""))?;
    let id = insert_flow(
        &state,
        NewFlow {
            name: name.clone(),
            description: b["description"].as_str().map(|d| clip(d, 400)).filter(|d| !d.is_empty()),
            folder: None,
            refcode,
            template_key: b["template_key"].as_str().filter(|k| templates::get(k).is_some()).map(String::from),
            graph,
            triggers: trig,
            created_by: Some(user.id.clone()),
        },
    )
    .await?;
    audit::log(&state, Some(&user), "flows.flow.imported", &format!("{} imported the flow \"{}\"", user.first_name(), name), Some(("flow", &id)), json!({})).await?;
    changed(&state, &id);
    let dr = donate_ready(&state).await?;
    Ok(Json(state.db.call(move |c| detail_value(c, &id, dr)).await?))
}

// ----- starting and testing ----------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct StartBody {
    contact_id: Option<String>,
    /// For tests: a simulator supporter id (`sim_u1`) instead of a contact id.
    supporter: Option<String>,
}

/// `POST /api/flows/:id/start { contact_id }` → `{ run_id }`: a teammate puts one person into the live flow.
async fn start(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<StartBody>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    let cid = clip(b.contact_id.as_deref().unwrap_or(""), 64);
    if cid.is_empty() {
        return Err(invalid("Pick the person to start this flow for."));
    }
    let run_id = {
        let _g = engine::lock_contact(&cid).await;
        engine::start_locked(&state, &id, &cid, StartOpts { why: format!("Started by {}", user.first_name()), ..Default::default() }).await?
    };
    audit::log(&state, Some(&user), "flows.run.started", &format!("{} started a flow for a supporter", user.first_name()), Some(("flow", &id)), json!({ "run_id": run_id, "contact_id": cid })).await?;
    Ok(Json(json!({ "run_id": run_id })))
}

/// `POST /api/flows/:id/test { contact_id | supporter }` → `{ run_id }`: runs the saved draft for a sample supporter
/// in the phone simulator. Only simulator people can be test subjects, so a draft never reaches a real person.
async fn test_run(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<StartBody>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    let cid_in = clip(b.contact_id.as_deref().unwrap_or(""), 64);
    let sup = clip(b.supporter.as_deref().unwrap_or(""), 32);
    let cid = state
        .db
        .call(move |c| {
            let found: Option<(String, String)> = if !cid_in.is_empty() {
                c.query_row(
                    "SELECT m.id, ch.kind FROM msg_contacts m JOIN msg_channels ch ON ch.id = m.channel_id WHERE m.id = ?1",
                    [&cid_in],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?
            } else if !sup.is_empty() {
                c.query_row(
                    "SELECT m.id, ch.kind FROM msg_contacts m JOIN msg_channels ch ON ch.id = m.channel_id WHERE ch.kind = 'simulator' AND m.external_id = ?1",
                    [&sup],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?
            } else {
                return Err(invalid("Pick a sample supporter to test with."));
            };
            match found {
                None if !sup.is_empty() => Err(invalid("Send a message as this supporter in the phone simulator first, then test again.")),
                None => Err(not_found("person")),
                Some((_, kind)) if kind != "simulator" => Err(invalid("Test runs only go to sample supporters in the phone simulator.")),
                Some((id, _)) => Ok(id),
            }
        })
        .await?;
    let run_id = {
        let _g = engine::lock_contact(&cid).await;
        engine::start_locked(&state, &id, &cid, StartOpts { test: true, why: format!("Test run by {}", user.first_name()), ..Default::default() }).await?
    };
    Ok(Json(json!({ "run_id": run_id, "contact_id": cid })))
}

// ----- numbers -----------------------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct StatsQ {
    days: Option<i64>,
    version: Option<i64>,
    /// `1` counts test runs too.
    test: Option<i64>,
}

fn stats_window(q: &StatsQ) -> (String, i64, bool) {
    let days = q.days.unwrap_or(30).clamp(1, 3650);
    (time::fmt(time::now_utc() - chrono::Duration::days(days)), q.version.unwrap_or(0), q.test == Some(1))
}

/// `GET /api/flows/:id/stats?days=30&version=`: the funnel for the flow (counts only, no people).
async fn stats(State(state): State<AppState>, AuthUser(_user): AuthUser, Path(id): Path<String>, Query(q): Query<StatsQ>) -> Result<Json<Value>> {
    let (since, version, test) = stats_window(&q);
    let days = q.days.unwrap_or(30).clamp(1, 3650);
    let out = state
        .db
        .call(move |c| {
            let f = flow_row(c, &id)?;
            let vmin: i64 = if test { i64::MIN } else { 1 };
            let runs = db::row(
                c,
                "SELECT COUNT(*) AS started,
                   COALESCE(SUM(status = 'done'), 0) AS completed,
                   COALESCE(SUM(status = 'stopped'), 0) AS stopped,
                   COALESCE(SUM(status = 'failed'), 0) AS failed,
                   COALESCE(SUM(status IN ('active','waiting')), 0) AS in_progress,
                   COUNT(DISTINCT contact_id) AS people
                 FROM flow_runs WHERE flow_id = ?1 AND started_at >= ?2 AND flow_version >= ?3 AND (?4 = 0 OR flow_version = ?4)",
                params![id, since, vmin, version],
            )?
            .unwrap_or(Value::Null);
            let ev = db::rows(
                c,
                "SELECT e.kind, COUNT(*) AS n, COUNT(DISTINCT e.contact_id) AS people FROM flow_events e
                 WHERE e.flow_id = ?1 AND e.at >= ?2 AND COALESCE(e.flow_version, 0) >= ?3 AND (?4 = 0 OR e.flow_version = ?4)
                 GROUP BY e.kind",
                params![id, since, vmin, version],
            )?;
            let mut kinds = serde_json::Map::new();
            for r in ev {
                kinds.insert(r["kind"].as_str().unwrap_or("").to_string(), json!({ "count": r["n"], "people": r["people"] }));
            }
            let money = db::row(
                c,
                "SELECT COALESCE(SUM(amount_cents), 0) AS raised_cents, COUNT(*) AS gifts, COUNT(DISTINCT contact_id) AS donors
                 FROM attributions WHERE source_type = 'flow' AND source_id = ?1 AND at >= ?2",
                params![id, since],
            )?
            .unwrap_or(Value::Null);
            let by_trigger = db::rows(
                c,
                "SELECT COALESCE(trigger_kind, 'manual') AS trigger, COUNT(*) AS started, COALESCE(SUM(status = 'done'), 0) AS completed
                 FROM flow_runs WHERE flow_id = ?1 AND started_at >= ?2 AND flow_version >= ?3 AND (?4 = 0 OR flow_version = ?4)
                 GROUP BY 1 ORDER BY 2 DESC",
                params![id, since, vmin, version],
            )?;
            let started = runs["started"].as_i64().unwrap_or(0);
            let completed = runs["completed"].as_i64().unwrap_or(0);
            let goals = db::rows(
                c,
                "SELECT json_extract(detail_json, '$.name') AS name, COUNT(*) AS count FROM flow_events
                 WHERE flow_id = ?1 AND kind = 'goal' AND at >= ?2 AND COALESCE(flow_version, 0) >= ?3 GROUP BY 1",
                params![id, since, vmin],
            )?;
            let count = |k: &str| kinds.get(k).and_then(|v| v["count"].as_i64()).unwrap_or(0);
            Ok(json!({
                "flow_id": id,
                "version": f["version"],
                "days": days,
                "started": started,
                "completed": completed,
                "completion_rate": if started > 0 { json!((completed as f64 / started as f64 * 1000.0).round() / 1000.0) } else { Value::Null },
                "stopped": runs["stopped"],
                "failed": runs["failed"],
                "in_progress": runs["in_progress"],
                "people": runs["people"],
                "sent": count("sent"),
                "clicked": count("click"),
                "replied": count("reply"),
                "answers_saved": count("input_ok"),
                "handoffs": count("handoff"),
                "errors": count("error"),
                "goals": goals,
                "raised_cents": money["raised_cents"],
                "gifts": money["gifts"],
                "donors": money["donors"],
                "by_trigger": by_trigger,
                "events": kinds,
            }))
        })
        .await?;
    Ok(Json(out))
}

/// `GET /api/flows/:id/stats/nodes?days=30&version=`: per-step numbers for the builder's badges.
async fn node_stats(State(state): State<AppState>, AuthUser(_user): AuthUser, Path(id): Path<String>, Query(q): Query<StatsQ>) -> Result<Json<Value>> {
    let (since, version, test) = stats_window(&q);
    let out = state
        .db
        .call(move |c| {
            flow_row(c, &id)?;
            let vmin: i64 = if test { i64::MIN } else { 1 };
            let rows = db::rows(
                c,
                "SELECT node_id, kind, COUNT(*) AS n, COUNT(DISTINCT contact_id) AS people FROM flow_events
                 WHERE flow_id = ?1 AND node_id IS NOT NULL AND at >= ?2 AND COALESCE(flow_version, 0) >= ?3 AND (?4 = 0 OR flow_version = ?4)
                 GROUP BY node_id, kind",
                params![id, since, vmin, version],
            )?;
            let outlets = db::rows(
                c,
                "SELECT node_id, COALESCE(json_extract(detail_json, '$.outlet'), json_extract(detail_json, '$.branch')) AS outlet, COUNT(*) AS n
                 FROM flow_events WHERE flow_id = ?1 AND kind IN ('click','branch') AND node_id IS NOT NULL AND at >= ?2
                   AND COALESCE(flow_version, 0) >= ?3 AND (?4 = 0 OR flow_version = ?4)
                 GROUP BY 1, 2",
                params![id, since, vmin, version],
            )?;
            let money = db::rows(
                c,
                "SELECT node_id, COALESCE(SUM(amount_cents), 0) AS raised_cents, COUNT(*) AS gifts FROM attributions
                 WHERE source_type = 'flow' AND source_id = ?1 AND node_id IS NOT NULL AND at >= ?2 GROUP BY node_id",
                params![id, since],
            )?;
            let mut nodes: HashMap<String, Value> = HashMap::new();
            let blank = || json!({ "entered": 0, "people": 0, "sent": 0, "clicked": 0, "replied": 0, "answers_saved": 0, "answers_rejected": 0, "errors": 0, "ended_here": 0, "outlets": {}, "raised_cents": 0, "gifts": 0 });
            for r in rows {
                let nid = r["node_id"].as_str().unwrap_or("").to_string();
                let e = nodes.entry(nid).or_insert_with(blank);
                let n = r["n"].clone();
                match r["kind"].as_str().unwrap_or("") {
                    "enter" => {
                        e["entered"] = n;
                        e["people"] = r["people"].clone();
                    }
                    "sent" => e["sent"] = n,
                    "click" => e["clicked"] = n,
                    "reply" => e["replied"] = n,
                    "input_ok" => e["answers_saved"] = n,
                    "input_bad" => e["answers_rejected"] = n,
                    "error" => e["errors"] = n,
                    "end" => e["ended_here"] = n,
                    _ => {}
                }
            }
            for r in outlets {
                let nid = r["node_id"].as_str().unwrap_or("").to_string();
                let Some(o) = r["outlet"].as_str() else { continue };
                let e = nodes.entry(nid).or_insert_with(blank);
                e["outlets"][o] = r["n"].clone();
            }
            for r in money {
                let nid = r["node_id"].as_str().unwrap_or("").to_string();
                let e = nodes.entry(nid).or_insert_with(blank);
                e["raised_cents"] = r["raised_cents"].clone();
                e["gifts"] = r["gifts"].clone();
            }
            Ok(json!({ "flow_id": id, "nodes": nodes }))
        })
        .await?;
    Ok(Json(out))
}

// ----- runs --------------------------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct RunsQ {
    status: Option<String>,
    limit: Option<i64>,
}

/// `GET /api/flows/:id/runs?status=&limit=`: who is in the flow and where (needs inbox access: it names people).
async fn runs(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Query(q): Query<RunsQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let status = q.status.unwrap_or_default();
    if !status.is_empty() && !matches!(status.as_str(), "active" | "waiting" | "done" | "stopped" | "failed" | "live") {
        return Err(invalid("Pick a status: live, active, waiting, done, stopped or failed."));
    }
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let items = state
        .db
        .call(move |c| {
            flow_row(c, &id)?;
            db::rows(
                c,
                "SELECT r.id, r.flow_version, r.contact_id, r.trigger_kind, r.status, r.node_id, r.waiting_for, r.wait_until,
                        r.started_at, r.updated_at, r.ended_at, r.end_reason, r.flow_version < 0 AS test,
                        m.name AS contact_name, m.username AS contact_username
                 FROM flow_runs r LEFT JOIN msg_contacts m ON m.id = r.contact_id
                 WHERE r.flow_id = ?1 AND (?2 = '' OR r.status = ?2 OR (?2 = 'live' AND r.status IN ('active','waiting')))
                 ORDER BY r.started_at DESC LIMIT ?3",
                params![id, status, limit],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

/// `GET /api/flows/runs/:run_id`: one run with every step it took.
async fn run_detail(State(state): State<AppState>, AuthUser(user): AuthUser, Path(run_id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let out = state
        .db
        .call(move |c| {
            let run = db::row(
                c,
                "SELECT r.id, r.flow_id, r.flow_version, r.contact_id, r.trigger_id, r.trigger_kind, r.status, r.node_id, r.waiting_for,
                        r.wait_until, r.started_at, r.updated_at, r.ended_at, r.end_reason, f.name AS flow_name,
                        m.name AS contact_name, m.username AS contact_username
                 FROM flow_runs r LEFT JOIN flow_flows f ON f.id = r.flow_id LEFT JOIN msg_contacts m ON m.id = r.contact_id
                 WHERE r.id = ?1",
                [&run_id],
            )?
            .ok_or_else(|| not_found("run"))?;
            let events = db::rows(c, "SELECT id, node_id, kind, detail_json, at FROM flow_events WHERE run_id = ?1 ORDER BY at, rowid", [&run_id])?;
            let mut run = run;
            run["events"] = json!(events);
            Ok(run)
        })
        .await?;
    Ok(Json(out))
}

/// `POST /api/flows/runs/:run_id/stop`: takes one person out of a run.
async fn run_stop(State(state): State<AppState>, AuthUser(user): AuthUser, Path(run_id): Path<String>) -> Result<Json<Value>> {
    need_edit(&user)?;
    let rid = run_id.clone();
    let run = state.db.call(move |c| engine::load_run(c, &rid)).await?.ok_or_else(|| not_found("run"))?;
    if !run.is_live() {
        return Err(invalid("This run has already finished."));
    }
    let _g = engine::lock_contact(&run.contact_id).await;
    let why = format!("Stopped by {}.", user.first_name());
    let rid = run_id.clone();
    let w = why.clone();
    let stopped = state
        .db
        .tx(move |tx| {
            let Some(mut r) = engine::load_run(tx, &rid)? else { return Ok(None) };
            if !r.is_live() {
                return Ok(None);
            }
            r.status = "stopped".into();
            r.ended_at = Some(time::now());
            r.end_reason = Some(w.clone());
            r.waiting_for = None;
            r.wait_until = None;
            engine::save_run(tx, &r)?;
            engine::event(tx, &r, r.node_id.clone().as_deref(), "end", json!({ "status": "stopped", "reason": w }))?;
            Ok(Some(r.flow_id))
        })
        .await?;
    if let Some(fid) = stopped {
        state.jobs.cancel_key(&format!("flows.resume:{run_id}")).await?;
        state.bus.publish("flows.run.changed", json!({ "id": run_id, "flow_id": fid }));
        audit::log(&state, Some(&user), "flows.run.stopped", &format!("{} stopped a flow run", user.first_name()), Some(("flow", &fid)), json!({ "run_id": run_id })).await?;
    }
    Ok(Json(json!({ "ok": true })))
}

// ----- templates ---------------------------------------------------------------------------------------------------

/// `GET /api/flows/templates`: the gallery.
async fn list_templates(AuthUser(_user): AuthUser) -> Json<Value> {
    let items: Vec<Value> = templates::all()
        .into_iter()
        .map(|t| {
            let steps = t.graph["nodes"].as_array().map(|a| a.len()).unwrap_or(0);
            json!({
                "key": t.key, "name": t.name, "description": t.description, "category": t.category, "goal": t.goal,
                "needs": t.needs, "refcode": t.refcode, "steps": steps,
                "fields": t.fields.iter().map(|(k, l, ty)| json!({ "key": k, "label": l, "type": ty })).collect::<Vec<_>>(),
                "triggers": t.triggers.iter().map(|(k, c)| json!({ "kind": k, "config": c, "summary": triggers::summary(k, c) })).collect::<Vec<_>>(),
                "graph": t.graph,
            })
        })
        .collect();
    Json(json!({ "items": items }))
}

#[derive(Deserialize)]
pub struct FromTemplateBody {
    key: String,
    name: Option<String>,
}

/// `POST /api/flows/from-template { key, name? }`: a draft made from a template, with its triggers (switched on,
/// but nothing fires until it is published) and any custom fields it saves to.
async fn from_template(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<FromTemplateBody>) -> Result<Json<Value>> {
    need_edit(&user)?;
    let t = templates::get(b.key.trim()).ok_or_else(|| not_found("template"))?;
    let name = match b.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        Some(n) => clean_name(Some(n))?,
        None => t.name.to_string(),
    };
    let fields: Vec<(String, String, String)> = t.fields.iter().map(|(k, l, ty)| (k.to_string(), l.to_string(), ty.to_string())).collect();
    state
        .db
        .call(move |c| {
            for (k, l, ty) in &fields {
                c.execute("INSERT OR IGNORE INTO msg_fields (key, label, type, created_at) VALUES (?1, ?2, ?3, ?4)", params![k, l, ty, time::now()])?;
            }
            Ok(())
        })
        .await?;
    let mut trig = Vec::new();
    for (k, c) in &t.triggers {
        trig.push((k.to_string(), triggers::clean_config(k, c)?, true));
    }
    let id = insert_flow(
        &state,
        NewFlow {
            name: name.clone(),
            description: Some(t.description.to_string()),
            folder: Some(t.category.to_string()),
            refcode: t.refcode.map(String::from),
            template_key: Some(t.key.to_string()),
            graph: parse_graph(&t.graph)?,
            triggers: trig,
            created_by: Some(user.id.clone()),
        },
    )
    .await?;
    audit::log(&state, Some(&user), "flows.flow.created", &format!("{} made \"{}\" from a template", user.first_name(), name), Some(("flow", &id)), json!({ "template": t.key })).await?;
    changed(&state, &id);
    let dr = donate_ready(&state).await?;
    let mut d = state.db.call(move |c| detail_value(c, &id, dr)).await?;
    d["needs"] = json!(t.needs);
    d["goal"] = json!(t.goal);
    Ok(Json(d))
}

/// `GET /api/flows/merge-tags`: the tags the builder offers.
async fn merge_tags(State(state): State<AppState>, AuthUser(_user): AuthUser) -> Result<Json<Value>> {
    let fields = state.db.call(|c| db::rows(c, "SELECT key, label, type FROM msg_fields ORDER BY label", [])).await?;
    let mut items: Vec<Value> = crate::graph::MERGE_TAGS.iter().map(|tag| json!({ "tag": tag, "label": tag.trim_matches(|c| c == '{' || c == '}').replace(['_', '.'], " ") })).collect();
    for f in fields {
        items.push(json!({ "tag": format!("{{{{field.{}}}}}", f["key"].as_str().unwrap_or("")), "label": f["label"] }));
    }
    Ok(Json(json!({ "items": items, "node_types": NODE_TYPES, "trigger_kinds": TRIGGER_KINDS })))
}

/// `GET /api/flows/lookups`: the lists the builder's pickers need in one reply: custom fields, tags, teammates (id,
/// name, role), sequences, other flows, channels, whether a donate page is set, and the campaign and candidate names
/// for the phone preview. No supporters' details. Needs `view_inbox` (the same as the Flows screens).
async fn lookups(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let campaign = Campaign::load(&state).await?;
    let donate_ready = !campaign.donate_url.trim().is_empty();
    let mut out = state
        .db
        .call(|c| {
            Ok(json!({
                "fields": db::rows(c, "SELECT key, label, type FROM msg_fields ORDER BY label COLLATE NOCASE", [])?,
                "tags": db::rows(c, "SELECT name, tone FROM msg_tags ORDER BY name COLLATE NOCASE LIMIT 500", [])?,
                "teammates": db::rows(c, "SELECT id, name, role FROM users ORDER BY name COLLATE NOCASE", [])?,
                "sequences": db::rows(c, "SELECT id, name, status FROM seq_sequences WHERE status != 'archived' ORDER BY name COLLATE NOCASE", [])?,
                "flows": db::rows(c, "SELECT id, name, status FROM flow_flows WHERE status != 'archived' ORDER BY name COLLATE NOCASE", [])?,
                "channels": db::rows(c, "SELECT id, kind, name, username, status FROM msg_channels ORDER BY created_at", [])?,
            }))
        })
        .await?;
    out["donate_ready"] = json!(donate_ready);
    // Meta fetches pictures from the app's own web address.
    out["online"] = json!(state.cfg.public_url.as_deref().is_some_and(|u| u.starts_with("https://")));
    out["campaign"] = json!({ "name": campaign.name, "candidate": campaign.candidate_name, "candidate_first_name": campaign.candidate_first_name });
    Ok(Json(out))
}

// ----- versions ----------------------------------------------------------------------------------------------------

/// `GET /api/flows/:id/versions`: every published version, newest first, with how many runs used it.
async fn versions(State(state): State<AppState>, AuthUser(_user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    let items = state
        .db
        .call(move |c| {
            flow_row(c, &id)?;
            db::rows(
                c,
                "SELECT v.version, v.note, v.published_at, u.name AS published_by_name,
                   (SELECT COUNT(*) FROM flow_runs r WHERE r.flow_id = v.flow_id AND r.flow_version = v.version) AS runs
                 FROM flows_versions v LEFT JOIN users u ON u.id = v.published_by
                 WHERE v.flow_id = ?1 AND v.version > 0 ORDER BY v.version DESC",
                [&id],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

/// `GET /api/flows/:id/versions/:v`: one published version's steps and triggers.
async fn version_get(State(state): State<AppState>, AuthUser(_user): AuthUser, Path((id, v)): Path<(String, i64)>) -> Result<Json<Value>> {
    let out = state
        .db
        .call(move |c| {
            db::row(
                c,
                "SELECT flow_id, version, graph_json, triggers_json, note, published_at FROM flows_versions WHERE flow_id = ?1 AND version = ?2 AND version > 0",
                params![id, v],
            )?
            .ok_or_else(|| not_found("version"))
        })
        .await?;
    Ok(Json(out))
}

/// `POST /api/flows/:id/versions/:v/restore`: copies an older version into the draft (publish to make it live).
async fn version_restore(State(state): State<AppState>, AuthUser(user): AuthUser, Path((id, v)): Path<(String, i64)>) -> Result<Json<Value>> {
    need_edit(&user)?;
    let fid = id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let f = flow_row(tx, &fid)?;
            if f["status"] == "archived" {
                return Err(invalid("This flow is archived. Restore it first."));
            }
            let g: String = tx
                .query_row("SELECT graph_json FROM flows_versions WHERE flow_id = ?1 AND version = ?2 AND version > 0", params![fid, v], |r| r.get(0))
                .optional()?
                .ok_or_else(|| not_found("version"))?;
            tx.execute("UPDATE flow_flows SET graph_json = ?2, draft_rev = draft_rev + 1, updated_at = ?3 WHERE id = ?1", params![fid, g, time::now()])?;
            Ok(f["name"].as_str().unwrap_or("").to_string())
        })
        .await?;
    audit::log(&state, Some(&user), "flows.flow.version_restored", &format!("{} brought back version {} of \"{}\" as the draft", user.first_name(), v, name), Some(("flow", &id)), json!({ "version": v })).await?;
    changed(&state, &id);
    let dr = donate_ready(&state).await?;
    Ok(Json(state.db.call(move |c| detail_value(c, &id, dr)).await?))
}

// ----- triggers ----------------------------------------------------------------------------------------------------

/// `GET /api/flows/:id/triggers`.
async fn trigger_list(State(state): State<AppState>, AuthUser(_user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    let items = state.db.call(move |c| {
        flow_row(c, &id)?;
        trigger_rows(c, &id)
    }).await?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
pub struct TriggerBody {
    kind: Option<String>,
    config: Option<Value>,
    enabled: Option<bool>,
    channel_id: Option<String>,
}

fn check_channel(c: &Connection, ch: &Option<String>) -> Result<Option<String>> {
    match ch.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(id) => {
            let n: i64 = db::one(c, "SELECT COUNT(*) FROM msg_channels WHERE id = ?1", [id])?;
            if n == 0 {
                return Err(invalid("Pick one of the connected accounts."));
            }
            Ok(Some(id.to_string()))
        }
    }
}

/// `POST /api/flows/:id/triggers { kind, config, enabled?, channel_id? }`.
async fn trigger_create(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<TriggerBody>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    let kind = b.kind.unwrap_or_default();
    let config = triggers::clean_config(&kind, b.config.as_ref().unwrap_or(&Value::Null))?;
    let enabled = b.enabled.unwrap_or(true);
    let (fid, ch) = (id.clone(), b.channel_id);
    let k2 = kind.clone();
    let tid = state
        .db
        .tx(move |tx| {
            let f = flow_row(tx, &fid)?;
            if f["status"] == "archived" {
                return Err(invalid("This flow is archived. Restore it first."));
            }
            let n: i64 = db::one(tx, "SELECT COUNT(*) FROM flow_triggers WHERE flow_id = ?1", [&fid])?;
            if n >= MAX_TRIGGERS {
                return Err(invalid(format!("A flow can have at most {MAX_TRIGGERS} triggers.")));
            }
            let channel = check_channel(tx, &ch)?;
            let tid = ids::new_id("ftr");
            tx.execute(
                "INSERT INTO flow_triggers (id, flow_id, kind, channel_id, config_json, enabled, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![tid, fid, k2, channel, config.to_string(), enabled as i64, time::now()],
            )?;
            tx.execute("UPDATE flow_flows SET updated_at = ?2 WHERE id = ?1", params![fid, time::now()])?;
            Ok(tid)
        })
        .await?;
    audit::log(&state, Some(&user), "flows.trigger.added", &format!("{} added a trigger to a flow", user.first_name()), Some(("flow", &id)), json!({ "trigger_id": tid, "kind": kind })).await?;
    changed(&state, &id);
    let items = state.db.call(move |c| trigger_rows(c, &id)).await?;
    let t = items.into_iter().find(|t| t["id"] == tid.as_str()).unwrap_or(Value::Null);
    Ok(Json(t))
}

/// `PATCH /api/flows/triggers/:tid { config?, enabled?, channel_id? }`.
async fn trigger_update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(tid): Path<String>,
    Json(b): Json<TriggerBody>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    let t2 = tid.clone();
    let fid = state
        .db
        .tx(move |tx| {
            let t = db::row(tx, "SELECT id, flow_id, kind FROM flow_triggers WHERE id = ?1", [&t2])?.ok_or_else(|| not_found("trigger"))?;
            let kind = t["kind"].as_str().unwrap_or("").to_string();
            let fid = t["flow_id"].as_str().unwrap_or("").to_string();
            if let Some(k) = b.kind.as_deref() {
                if k != kind {
                    return Err(invalid("A trigger's kind cannot change. Add a new trigger instead."));
                }
            }
            if let Some(cfg) = &b.config {
                let clean = triggers::clean_config(&kind, cfg)?;
                tx.execute("UPDATE flow_triggers SET config_json = ?2 WHERE id = ?1", params![t2, clean.to_string()])?;
            }
            if let Some(en) = b.enabled {
                tx.execute("UPDATE flow_triggers SET enabled = ?2 WHERE id = ?1", params![t2, en as i64])?;
            }
            if b.channel_id.is_some() {
                let ch = check_channel(tx, &b.channel_id)?;
                tx.execute("UPDATE flow_triggers SET channel_id = ?2 WHERE id = ?1", params![t2, ch])?;
            }
            tx.execute("UPDATE flow_flows SET updated_at = ?2 WHERE id = ?1", params![fid, time::now()])?;
            Ok(fid)
        })
        .await?;
    audit::log(&state, Some(&user), "flows.trigger.changed", &format!("{} changed a flow trigger", user.first_name()), Some(("flow", &fid)), json!({ "trigger_id": tid })).await?;
    changed(&state, &fid);
    let items = state.db.call(move |c| trigger_rows(c, &fid)).await?;
    Ok(Json(items.into_iter().find(|t| t["id"] == tid.as_str()).unwrap_or(Value::Null)))
}

/// `DELETE /api/flows/triggers/:tid`.
async fn trigger_delete(State(state): State<AppState>, AuthUser(user): AuthUser, Path(tid): Path<String>) -> Result<Json<Value>> {
    need_edit(&user)?;
    let t2 = tid.clone();
    let fid = state
        .db
        .tx(move |tx| {
            let fid: String = tx
                .query_row("SELECT flow_id FROM flow_triggers WHERE id = ?1", [&t2], |r| r.get(0))
                .optional()?
                .ok_or_else(|| not_found("trigger"))?;
            tx.execute("DELETE FROM flow_triggers WHERE id = ?1", [&t2])?;
            tx.execute("DELETE FROM flows_trigger_state WHERE trigger_id = ?1", [&t2])?;
            Ok(fid)
        })
        .await?;
    audit::log(&state, Some(&user), "flows.trigger.removed", &format!("{} removed a flow trigger", user.first_name()), Some(("flow", &fid)), json!({ "trigger_id": tid })).await?;
    changed(&state, &fid);
    Ok(Json(json!({ "ok": true })))
}
