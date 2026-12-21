//! The `growth` module: growth tools.
//!
//! A growth tool is a friendly wrapper over a flow, its trigger and a tracked link (`gr_tools`): comment-to-DM,
//! story replies, keywords, the welcome message, ref links and QR codes (ig.me / m.me with a `ref`), ice breakers,
//! the persistent menu and a public bio link page at `/p/<slug>`. See `README.md` for the endpoints.

use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use hq_core::prelude::*;
use std::collections::BTreeMap;

pub mod page;
pub mod qr;
pub mod tools;

use tools::{Chan, Ctx, Plan};

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("growth", routes).public_routes(page::routes)
}

/// Mounted at `/api/growth`, for signed-in people only.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list))
        .route("/tools", get(list).post(create))
        .route("/tools/{id}", get(detail).patch(update).delete(remove))
        .route("/tools/{id}/qr.svg", get(qr_svg))
        .route("/tools/{id}/qr.png", get(qr_png))
        .route("/channels", get(channels))
        .route("/slug-free", get(slug_free))
}

#[derive(Deserialize, Default)]
pub struct ListQ {
    pub kind: Option<String>,
}

const TOOL_SQL: &str = "SELECT g.id, g.kind, g.name, g.channel_id, g.flow_id, g.trigger_id, g.link_id, g.config_json, g.enabled,
       g.created_by, g.created_at, g.updated_at,
       ch.name AS channel_name, ch.kind AS channel_kind, ch.username AS channel_username,
       l.code AS link_code, l.clicks AS link_clicks,
       COALESCE((SELECT t.hits FROM flow_triggers t WHERE t.id = g.trigger_id), 0) AS trigger_hits,
       COALESCE((SELECT COUNT(*) FROM flow_runs r WHERE r.trigger_id = g.trigger_id), 0) AS runs,
       COALESCE((SELECT SUM(a.amount_cents) FROM attributions a WHERE (a.source_type = 'growth' AND a.source_id = g.id)
          OR (a.source_type = 'flow' AND a.source_id = g.flow_id AND g.kind IN ('comment_to_dm','story_reply','keyword'))), 0) AS raised_cents,
       COALESCE((SELECT SUM(k.clicks) FROM links k WHERE k.source_type = 'growth' AND k.source_id = g.id AND k.id IS NOT g.link_id), 0) AS button_clicks
     FROM gr_tools g
       LEFT JOIN msg_channels ch ON ch.id = g.channel_id
       LEFT JOIN links l ON l.id = g.link_id";

/// Adds what the page shows: a plain summary, the main address, the public page.
fn decorate(cfg: &Config, mut v: Value) -> Value {
    let kind = v["kind"].as_str().unwrap_or("").to_string();
    let config = v["config"].clone();
    v["summary"] = json!(tools::summary(&kind, &config));
    let short = v["link_code"].as_str().map(|c| cfg.url(&format!("/l/{c}")));
    v["short_url"] = json!(short);
    let target = match kind.as_str() {
        "ref_link" | "qr_code" => config["url"].as_str().map(String::from),
        "bio_page" => config["slug"].as_str().map(|s| cfg.url(&format!("/p/{s}"))),
        _ => None,
    };
    v["target_url"] = json!(target);
    v["page_url"] = json!(config["slug"].as_str().filter(|_| kind == "bio_page").map(|s| cfg.url(&format!("/p/{s}"))));
    v["owns_flow"] = json!(config["_flows"].is_object());
    v["has_qr"] = json!(short.is_some() || target.is_some());
    v["clicks"] = json!(v["link_clicks"].as_i64().unwrap_or(0) + v["button_clicks"].as_i64().unwrap_or(0));
    // Internal bookkeeping stays inside.
    if let Some(o) = v["config"].as_object_mut() {
        o.remove("_flows");
        o.remove("_links");
        o.remove("_old_trigger");
    }
    v
}

fn load(c: &Connection, cfg: &Config, id: &str) -> Result<Option<Value>> {
    Ok(db::row(c, &format!("{TOOL_SQL} WHERE g.id = ?1"), [id])?.map(|v| decorate(cfg, v)))
}

/// `GET /api/growth/tools?kind=`
async fn list(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ListQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let cfg = state.cfg.clone();
    let kind = q.kind.filter(|k| tools::KINDS.contains(&k.as_str()));
    let items = state
        .db
        .call(move |c| {
            let rows = db::rows(c, &format!("{TOOL_SQL} WHERE (?1 IS NULL OR g.kind = ?1) ORDER BY g.enabled DESC, g.updated_at DESC LIMIT 300"), [kind])?;
            let counts = db::rows(c, "SELECT kind, COUNT(*) AS n FROM gr_tools GROUP BY kind", [])?;
            Ok(json!({ "items": rows.into_iter().map(|v| decorate(&cfg, v)).collect::<Vec<_>>(), "counts": counts }))
        })
        .await?;
    Ok(Json(json!({ "items": items["items"], "counts": items["counts"], "can_edit": user.can(Perm::EditAutomations) })))
}

/// `GET /api/growth/channels`: the accounts a tool can be for, with whether a chat link can be made for each.
async fn channels(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let out = state
        .db
        .call(|c| {
            let ids: Vec<String> = db::rows(c, "SELECT id FROM msg_channels ORDER BY created_at", [])
                .unwrap_or_default()
                .into_iter()
                .filter_map(|v| v["id"].as_str().map(String::from))
                .collect();
            let mut out = Vec::new();
            for id in ids {
                if let Some(ch) = tools::load_channel(c, &id)? {
                    let link = tools::ref_url(&ch, "example").ok();
                    out.push(json!({ "id": ch.id, "name": ch.name, "platform": ch.platform, "username": ch.username, "can_link": link.is_some() }));
                }
            }
            Ok(out)
        })
        .await?;
    Ok(Json(json!({ "items": out })))
}

#[derive(Deserialize)]
pub struct SlugQ {
    pub slug: String,
    pub except: Option<String>,
}

/// `GET /api/growth/slug-free?slug=&except=`
async fn slug_free(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<SlugQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let slug = q.slug.trim().to_lowercase();
    let except = q.except.unwrap_or_default();
    let taken = state.db.call(move |c| slug_taken(c, &slug, &except)).await?;
    Ok(Json(json!({ "free": !taken })))
}

fn slug_taken(c: &Connection, slug: &str, except: &str) -> Result<bool> {
    Ok(db::one::<i64>(
        c,
        "SELECT COUNT(*) FROM gr_tools WHERE kind = 'bio_page' AND id <> ?2 AND lower(json_extract(config_json, '$.slug')) = ?1",
        params![slug, except],
    )? > 0)
}

fn ref_taken(c: &Connection, r: &str, channel: Option<&str>, own_triggers: &[String]) -> Result<bool> {
    let ids: Vec<String> = db::rows(
        c,
        "SELECT id FROM flow_triggers WHERE kind = 'ref_link' AND enabled = 1 AND lower(json_extract(config_json, '$.ref')) = ?1
           AND (channel_id IS NULL OR ?2 IS NULL OR channel_id = ?2)",
        params![r, channel],
    )?
    .into_iter()
    .filter_map(|v| v["id"].as_str().map(String::from))
    .collect();
    Ok(ids.iter().any(|i| !own_triggers.contains(i)))
}

/// `GET /api/growth/tools/{id}`
async fn detail(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let cfg = state.cfg.clone();
    let out = state
        .db
        .call(move |c| {
            let Some(mut v) = load(c, &cfg, &id)? else { return Err(not_found("That growth tool is gone.")) };
            let raw: Value = db::one::<String>(c, "SELECT config_json FROM gr_tools WHERE id = ?1", [&id])
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            // The flows this tool uses, with how many people each reached.
            let mut flow_ids: Vec<String> = flow_map(&raw).values().map(|(f, _)| f.clone()).collect();
            if flow_ids.is_empty() {
                if let Some(f) = v["flow_id"].as_str() {
                    flow_ids.push(f.to_string());
                }
            }
            let mut flows = Vec::new();
            for f in flow_ids {
                if let Some(row) = db::row(
                    c,
                    "SELECT f.id, f.name, f.status,
                       (SELECT COUNT(*) FROM flow_runs r WHERE r.flow_id = f.id) AS runs,
                       (SELECT COUNT(*) FROM flow_runs r WHERE r.flow_id = f.id AND r.status = 'done') AS done
                     FROM flow_flows f WHERE f.id = ?1",
                    [&f],
                )? {
                    flows.push(row);
                }
            }
            v["flows"] = json!(flows);
            let links = db::rows(
                c,
                "SELECT id, code, label, url, kind, clicks FROM links WHERE source_type = 'growth' AND source_id = ?1 ORDER BY created_at",
                [&id],
            )?;
            let links: Vec<Value> = links
                .into_iter()
                .map(|mut l| {
                    let code = l["code"].as_str().unwrap_or("").to_string();
                    l["short_url"] = json!(cfg.url(&format!("/l/{code}")));
                    l
                })
                .collect();
            v["links"] = json!(links);
            v["channel_items"] = channel_items(v["kind"].as_str().unwrap_or(""), &v["config"]);
            Ok(v)
        })
        .await?;
    Ok(Json(out))
}

/// What the page writes to the account through the Channels module (ice breakers and the menu).
fn channel_items(kind: &str, cfg: &Value) -> Value {
    match kind {
        "ice_breakers" => {
            let qs = cfg["questions"].as_array().cloned().unwrap_or_default();
            json!(qs
                .iter()
                .enumerate()
                .map(|(i, q)| json!({ "question": q.as_str().map(String::from).or_else(|| q["question"].as_str().map(String::from)).unwrap_or_default(), "payload": format!("ice_breaker:{}", i + 1) }))
                .collect::<Vec<_>>())
        }
        "menu" => {
            let items = cfg["items"].as_array().cloned().unwrap_or_default();
            json!(items
                .iter()
                .enumerate()
                .map(|(i, it)| match it["url"].as_str() {
                    Some(u) => json!({ "title": it["title"], "url": u }),
                    None => json!({ "title": it["title"], "payload": format!("menu:{}", i + 1) }),
                })
                .collect::<Vec<_>>())
        }
        _ => Value::Null,
    }
}

/// `{ key: (flow_id, trigger_id) }` for a tool made here.
fn flow_map(cfg: &Value) -> BTreeMap<String, (String, String)> {
    cfg["_flows"]
        .as_object()
        .map(|o| {
            o.iter()
                .filter_map(|(k, v)| Some((k.clone(), (v["flow"].as_str()?.to_string(), v["trigger"].as_str()?.to_string()))))
                .collect()
        })
        .unwrap_or_default()
}

fn link_map(cfg: &Value) -> BTreeMap<String, (String, String)> {
    cfg["_links"]
        .as_object()
        .map(|o| {
            o.iter()
                .filter_map(|(k, v)| Some((k.clone(), (v["id"].as_str()?.to_string(), v["url"].as_str()?.to_string()))))
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Deserialize, Default)]
pub struct ToolIn {
    pub kind: Option<String>,
    pub name: Option<String>,
    pub channel_id: Option<String>,
    pub config: Option<Value>,
    pub enabled: Option<bool>,
}

fn clean_name(s: &str) -> Result<String> {
    let t = s.trim();
    if t.is_empty() {
        return Err(invalid("Please give the tool a name."));
    }
    if t.chars().count() > 80 {
        return Err(invalid("Please keep the name under 80 characters."));
    }
    Ok(t.to_string())
}

struct Built {
    plan: Plan,
    chan: Option<Chan>,
}

async fn build(state: &AppState, id: &str, kind: &str, name: &str, channel_id: Option<String>, cfg: &Value, own_triggers: Vec<String>) -> Result<Built> {
    let campaign = Campaign::load(state).await?;
    let (chan, taken_slug, taken_ref) = {
        let cfg2 = cfg.clone();
        let id2 = id.to_string();
        let kind2 = kind.to_string();
        state
            .db
            .call(move |c| {
                let chan = match channel_id.as_deref().filter(|s| !s.is_empty()) {
                    Some(ch) => Some(tools::load_channel(c, ch)?.ok_or_else(|| invalid("That account is not connected any more."))?),
                    None => None,
                };
                let slug = cfg2["slug"].as_str().unwrap_or("").trim().to_lowercase();
                let taken_slug = kind2 == "bio_page" && !slug.is_empty() && slug_taken(c, &slug, &id2)?;
                let r = cfg2["ref"].as_str().unwrap_or("").trim().to_lowercase();
                let taken_ref = (kind2 == "ref_link" || kind2 == "qr_code") && !r.is_empty() && ref_taken(c, &r, chan.as_ref().map(|c| c.id.as_str()), &own_triggers)?;
                Ok((chan, taken_slug, taken_ref))
            })
            .await?
    };
    if taken_slug {
        return Err(conflict("Another bio page already uses that address. Please pick another."));
    }
    if taken_ref {
        return Err(conflict("Another link already uses that link word on this account. Please pick another."));
    }
    let cfgu = state.cfg.clone();
    let page_url = move |p: &str| cfgu.url(p);
    let plan = tools::plan(&Ctx { kind, name, chan: chan.as_ref(), cfg, donate_url: &campaign.donate_url, page_url: &page_url })?;
    Ok(Built { plan, chan })
}

/// Makes the tracked links a plan needs, reusing the ones whose address did not change.
async fn make_links(state: &AppState, id: &str, by: &str, plan: &Plan, old: &BTreeMap<String, (String, String)>) -> Result<BTreeMap<String, (String, String)>> {
    let mut out = BTreeMap::new();
    for l in &plan.links {
        if let Some((lid, url)) = old.get(&l.key) {
            if url == &l.url {
                out.insert(l.key.clone(), (lid.clone(), url.clone()));
                continue;
            }
        }
        let made = links::create(
            state,
            links::NewLink {
                url: l.url.clone(),
                kind: if l.donate { "donate".into() } else { "generic".into() },
                label: Some(l.label.clone()),
                refcode: l.refcode.clone(),
                source_type: Some("growth".into()),
                source_id: Some(id.to_string()),
                created_by: Some(by.to_string()),
                ..Default::default()
            },
        )
        .await?;
        out.insert(l.key.clone(), (made.id, l.url.clone()));
    }
    Ok(out)
}

/// Writes the flows and triggers a plan owns: updates the ones that are there, adds new ones, removes the rest.
fn write_flows(
    tx: &Transaction,
    plan: &Plan,
    channel_id: Option<&str>,
    old: &BTreeMap<String, (String, String)>,
    enabled: bool,
    by: &str,
) -> Result<BTreeMap<String, (String, String)>> {
    let now = time::now();
    let refcode = plan.config["refcode"].as_str().map(String::from);
    let status = if enabled { "live" } else { "paused" };
    let mut out = BTreeMap::new();
    for f in &plan.flows {
        let graph = db::json_text(&f.graph)?;
        let tcfg = db::json_text(&f.trigger_config)?;
        let existing = old.get(&f.key).filter(|(fid, _)| {
            db::one::<i64>(tx, "SELECT COUNT(*) FROM flow_flows WHERE id = ?1", [fid]).unwrap_or(0) > 0
        });
        match existing {
            Some((fid, tid)) => {
                tx.execute(
                    "UPDATE flow_flows SET name = ?2, graph_json = ?3, published_json = ?3, version = version + 1, published_at = ?4,
                       published_by = ?5, refcode = ?6, status = ?7, updated_at = ?4 WHERE id = ?1",
                    params![fid, f.name, graph, now, by, refcode, status],
                )?;
                let n = tx.execute(
                    "UPDATE flow_triggers SET kind = ?2, channel_id = ?3, config_json = ?4, enabled = ?5 WHERE id = ?1",
                    params![tid, f.trigger_kind, channel_id, tcfg, enabled],
                )?;
                let tid = if n == 0 {
                    let t = ids::new_id("ftr");
                    tx.execute(
                        "INSERT INTO flow_triggers (id, flow_id, kind, channel_id, config_json, enabled, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![t, fid, f.trigger_kind, channel_id, tcfg, enabled, now],
                    )?;
                    t
                } else {
                    tid.clone()
                };
                out.insert(f.key.clone(), (fid.clone(), tid));
            }
            None => {
                let fid = ids::new_id("flw");
                tx.execute(
                    "INSERT INTO flow_flows (id, name, description, folder, status, graph_json, published_json, version, published_at, published_by,
                       refcode, created_by, created_at, updated_at)
                     VALUES (?1, ?2, ?3, 'Growth tools', ?4, ?5, ?5, 1, ?6, ?7, ?8, ?7, ?6, ?6)",
                    params![fid, f.name, "Made by a growth tool. Edit it from Growth tools to keep the two in step.", status, graph, now, by, refcode],
                )?;
                let tid = ids::new_id("ftr");
                tx.execute(
                    "INSERT INTO flow_triggers (id, flow_id, kind, channel_id, config_json, enabled, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![tid, fid, f.trigger_kind, channel_id, tcfg, enabled, now],
                )?;
                out.insert(f.key.clone(), (fid, tid));
            }
        }
    }
    // Flows the tool no longer needs (a question or menu item taken out).
    for (k, (fid, _)) in old {
        if !out.contains_key(k) {
            let runs: i64 = db::one(tx, "SELECT COUNT(*) FROM flow_runs WHERE flow_id = ?1", [fid]).unwrap_or(0);
            if runs > 0 {
                tx.execute("UPDATE flow_flows SET status = 'archived', updated_at = ?2 WHERE id = ?1", params![fid, now])?;
                tx.execute("UPDATE flow_triggers SET enabled = 0 WHERE flow_id = ?1", [fid])?;
            } else {
                tx.execute("DELETE FROM flow_flows WHERE id = ?1", [fid])?;
            }
        }
    }
    Ok(out)
}

fn bookkeeping(plan: &Plan, flows: &BTreeMap<String, (String, String)>, links: &BTreeMap<String, (String, String)>, old_trigger: Option<&str>) -> Value {
    let mut cfg = plan.config.clone();
    cfg["_flows"] = json!(flows.iter().map(|(k, (f, t))| (k.clone(), json!({ "flow": f, "trigger": t }))).collect::<serde_json::Map<_, _>>());
    cfg["_links"] = json!(links.iter().map(|(k, (i, u))| (k.clone(), json!({ "id": i, "url": u }))).collect::<serde_json::Map<_, _>>());
    if let Some(t) = old_trigger {
        cfg["_old_trigger"] = json!(t);
    }
    cfg
}

fn first_of(flows: &BTreeMap<String, (String, String)>) -> (Option<String>, Option<String>) {
    let pick = flows.get("main").or_else(|| flows.values().next());
    (pick.map(|p| p.0.clone()), pick.map(|p| p.1.clone()))
}

/// `POST /api/growth/tools` with `{ kind, name, channel_id, config, enabled }`.
async fn create(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ToolIn>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let kind = b.kind.unwrap_or_default();
    if !tools::KINDS.contains(&kind.as_str()) {
        return Err(invalid("Please pick a kind of growth tool."));
    }
    let name = clean_name(b.name.as_deref().unwrap_or(""))?;
    let cfg = b.config.unwrap_or_else(|| json!({}));
    let enabled = b.enabled.unwrap_or(true);
    let id = ids::new_id("grt");
    let built = build(&state, &id, &kind, &name, b.channel_id.clone(), &cfg, vec![]).await?;
    let links = make_links(&state, &id, &user.id, &built.plan, &BTreeMap::new()).await?;
    let plan = built.plan;
    let channel_id = built.chan.map(|c| c.id);
    let (i, k, n, by) = (id.clone(), kind.clone(), name.clone(), user.id.clone());
    state
        .db
        .tx(move |tx| {
            let flows = write_flows(tx, &plan, channel_id.as_deref(), &BTreeMap::new(), enabled, &by)?;
            let config = bookkeeping(&plan, &flows, &links, None);
            let (flow_id, trigger_id) = first_of(&flows);
            let link_id = links.get("main").map(|l| l.0.clone());
            let now = time::now();
            tx.execute(
                "INSERT INTO gr_tools (id, kind, name, channel_id, flow_id, trigger_id, link_id, config_json, enabled, created_by, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
                params![i, k, n, channel_id, flow_id, trigger_id, link_id, db::json_text(&config)?, enabled, by, now],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "growth.tool.created", &format!("{} made a growth tool: {}", user.first_name(), name), Some(("growth_tool", &id)), json!({ "kind": kind })).await?;
    state.bus.publish("growth.tool.changed", json!({ "id": id }));
    detail(State(state), AuthUser(user), Path(id)).await
}

/// `PATCH /api/growth/tools/{id}` with any of `{ name, channel_id, config, enabled }`.
async fn update(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<ToolIn>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let i2 = id.clone();
    let row = state
        .db
        .call(move |c| db::row(c, "SELECT * FROM gr_tools WHERE id = ?1", [&i2]))
        .await?
        .ok_or_else(|| not_found("That growth tool is gone."))?;
    let kind = row["kind"].as_str().unwrap_or("").to_string();
    let old_cfg = row["config"].clone();
    let name = match &b.name {
        Some(n) => clean_name(n)?,
        None => row["name"].as_str().unwrap_or("").to_string(),
    };
    let enabled = b.enabled.unwrap_or(row["enabled"].as_i64().unwrap_or(1) == 1);
    let channel_id = match &b.channel_id {
        Some(c) if c.is_empty() => None,
        Some(c) => Some(c.clone()),
        None => row["channel_id"].as_str().map(String::from),
    };
    let old_flows = flow_map(&old_cfg);
    let owned = !old_flows.is_empty() || old_cfg["_links"].is_object();
    let old_trigger = row["trigger_id"].as_str().map(String::from);

    if b.config.is_some() || (owned && (b.channel_id.is_some() || b.name.is_some())) {
        // The tool is (re)built from its settings. A sample tool that pointed at a shared flow gets flows of its own,
        // and the trigger it used is switched off (kept, so it can be turned back on in Flows).
        let mut cfg = b.config.clone().unwrap_or_else(|| old_cfg.clone());
        if let Some(o) = cfg.as_object_mut() {
            o.remove("_flows");
            o.remove("_links");
            o.remove("_old_trigger");
        }
        let own_triggers: Vec<String> = old_flows.values().map(|(_, t)| t.clone()).chain(old_trigger.clone()).collect();
        let built = build(&state, &id, &kind, &name, channel_id.clone(), &cfg, own_triggers).await?;
        let links = make_links(&state, &id, &user.id, &built.plan, &link_map(&old_cfg)).await?;
        let plan = built.plan;
        let ch = built.chan.map(|c| c.id);
        let (i, n, by) = (id.clone(), name.clone(), user.id.clone());
        let shared_trigger = if owned { None } else { old_trigger.clone() };
        state
            .db
            .tx(move |tx| {
                let flows = write_flows(tx, &plan, ch.as_deref(), &old_flows, enabled, &by)?;
                if let Some(t) = shared_trigger.as_deref() {
                    tx.execute("UPDATE flow_triggers SET enabled = 0 WHERE id = ?1", [t])?;
                }
                let prev_old = old_cfg["_old_trigger"].as_str().map(String::from).or(shared_trigger);
                let config = bookkeeping(&plan, &flows, &links, prev_old.as_deref());
                let (flow_id, trigger_id) = first_of(&flows);
                let link_id = links.get("main").map(|l| l.0.clone());
                tx.execute(
                    "UPDATE gr_tools SET name = ?2, channel_id = ?3, flow_id = ?4, trigger_id = ?5, link_id = ?6, config_json = ?7, enabled = ?8, updated_at = ?9 WHERE id = ?1",
                    params![i, n, ch, flow_id, trigger_id, link_id, db::json_text(&config)?, enabled, time::now()],
                )?;
                Ok(())
            })
            .await?;
    } else {
        // Only on/off (or a name for a sample tool): switch its triggers and flows.
        let (i, n) = (id.clone(), name.clone());
        state
            .db
            .tx(move |tx| {
                let now = time::now();
                if owned {
                    for (fid, tid) in old_flows.values() {
                        tx.execute("UPDATE flow_triggers SET enabled = ?2 WHERE id = ?1", params![tid, enabled])?;
                        tx.execute(
                            "UPDATE flow_flows SET status = ?2, updated_at = ?3 WHERE id = ?1 AND status IN ('live','paused')",
                            params![fid, if enabled { "live" } else { "paused" }, now],
                        )?;
                    }
                } else if let Some(t) = old_trigger.as_deref() {
                    tx.execute("UPDATE flow_triggers SET enabled = ?2 WHERE id = ?1", params![t, enabled])?;
                }
                tx.execute("UPDATE gr_tools SET name = ?2, enabled = ?3, updated_at = ?4 WHERE id = ?1", params![i, n, enabled, now])?;
                Ok(())
            })
            .await?;
    }
    let what = match b.enabled {
        Some(true) if b.config.is_none() => "turned on",
        Some(false) if b.config.is_none() => "turned off",
        _ => "edited",
    };
    audit::log(&state, Some(&user), "growth.tool.updated", &format!("{} {} the growth tool {}", user.first_name(), what, name), Some(("growth_tool", &id)), json!({ "enabled": enabled })).await?;
    state.bus.publish("growth.tool.changed", json!({ "id": id }));
    detail(State(state), AuthUser(user), Path(id)).await
}

/// `DELETE /api/growth/tools/{id}`: the tool and the flows it made (flows that ran are archived, so their history stays).
async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let i2 = id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let Some(row) = db::row(tx, "SELECT * FROM gr_tools WHERE id = ?1", [&i2])? else {
                return Err(not_found("That growth tool is gone."));
            };
            let cfg = row["config"].clone();
            let now = time::now();
            for (fid, _) in flow_map(&cfg).values() {
                let runs: i64 = db::one(tx, "SELECT COUNT(*) FROM flow_runs WHERE flow_id = ?1", [fid]).unwrap_or(0);
                if runs > 0 {
                    tx.execute("UPDATE flow_flows SET status = 'archived', updated_at = ?2 WHERE id = ?1", params![fid, now])?;
                    tx.execute("UPDATE flow_triggers SET enabled = 0 WHERE flow_id = ?1", [fid])?;
                } else {
                    tx.execute("DELETE FROM flow_flows WHERE id = ?1", [fid])?;
                }
            }
            if flow_map(&cfg).is_empty() {
                if let Some(t) = row["trigger_id"].as_str() {
                    tx.execute("UPDATE flow_triggers SET enabled = 0 WHERE id = ?1", [t])?;
                }
            }
            tx.execute("DELETE FROM gr_tools WHERE id = ?1", [&i2])?;
            Ok(row["name"].as_str().unwrap_or("").to_string())
        })
        .await?;
    audit::log(&state, Some(&user), "growth.tool.deleted", &format!("{} deleted the growth tool {}", user.first_name(), name), Some(("growth_tool", &id)), json!({})).await?;
    state.bus.publish("growth.tool.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize, Default)]
pub struct QrQ {
    pub size: Option<u32>,
    pub download: Option<String>,
}

/// The address a tool's QR code opens: its tracked link when it has one (so scans are counted), else its address.
async fn qr_text(state: &AppState, id: &str) -> Result<(String, String)> {
    let cfg = state.cfg.clone();
    let i = id.to_string();
    state
        .db
        .call(move |c| {
            let v = load(c, &cfg, &i)?.ok_or_else(|| not_found("That growth tool is gone."))?;
            let text = v["short_url"].as_str().or(v["target_url"].as_str()).map(String::from).ok_or_else(|| invalid("This tool has no link to put in a QR code."))?;
            let name: String = v["name"].as_str().unwrap_or("qr").chars().filter(|c| c.is_ascii_alphanumeric() || *c == ' ' || *c == '-').collect();
            Ok((text, name.trim().replace(' ', "-").to_lowercase()))
        })
        .await
}

fn file_name(name: &str, ext: &str) -> String {
    let n = if name.is_empty() { "qr-code".to_string() } else { format!("{name}-qr") };
    format!("attachment; filename=\"{n}.{ext}\"")
}

async fn qr_svg(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Query(q): Query<QrQ>) -> Result<Response> {
    user.need(Perm::ViewInbox)?;
    let (text, name) = qr_text(&state, &id).await?;
    let svg = qr::svg(&text, q.size.unwrap_or(600).clamp(120, 2400))?;
    let mut res = (StatusCode::OK, [(header::CONTENT_TYPE, "image/svg+xml"), (header::CACHE_CONTROL, "private, max-age=60")], svg).into_response();
    if q.download.is_some() {
        if let Ok(h) = HeaderValue::from_str(&file_name(&name, "svg")) {
            res.headers_mut().insert(header::CONTENT_DISPOSITION, h);
        }
    }
    Ok(res)
}

async fn qr_png(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Query(q): Query<QrQ>) -> Result<Response> {
    user.need(Perm::ViewInbox)?;
    let (text, name) = qr_text(&state, &id).await?;
    let png = qr::png(&text, q.size.unwrap_or(600).clamp(120, 2400))?;
    let mut res = (StatusCode::OK, [(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "private, max-age=60")], png).into_response();
    if q.download.is_some() {
        if let Ok(h) = HeaderValue::from_str(&file_name(&name, "png")) {
            res.headers_mut().insert(header::CONTENT_DISPOSITION, h);
        }
    }
    Ok(res)
}
