//! The `flows` module: the flow engine behind every DM automation.
//!
//! * `graph`: the flow graph (the contract in ARCHITECTURE.md), its node data, payloads and merge tags.
//! * `validate`: the plain-English problem list shown before publishing.
//! * `engine`: runs: starting, stepping through nodes, waits as jobs, taps, answers, the AI step and handoff.
//! * `triggers`: trigger settings and the inbound handler (priority 10) that starts and moves runs.
//! * `templates`: ready-made campaign flows.
//! * `api`: the routes under `/api/flows`.

pub mod api;
pub mod engine;
pub mod graph;
pub mod templates;
pub mod triggers;
pub mod validate;

pub use graph::{merge, Graph, MergeCtx, Node, MERGE_TAGS, NODE_TYPES, TRIGGER_KINDS};
pub use validate::{validate, validate_with, Known, Problem};

use hq_core::prelude::*;

/// The module's own tables (the shared ones are in the kernel's migrations).
pub const MIGRATIONS: &[(&str, &str)] = &[(
    "flows_001_versions",
    "CREATE TABLE flows_versions (
       flow_id TEXT NOT NULL,
       version INTEGER NOT NULL,
       graph_json TEXT NOT NULL,
       triggers_json TEXT,
       note TEXT,
       published_at TEXT NOT NULL,
       published_by TEXT,
       PRIMARY KEY (flow_id, version)
     );
     ALTER TABLE flow_flows ADD COLUMN draft_rev INTEGER NOT NULL DEFAULT 0;
     CREATE TABLE flows_trigger_state (
       trigger_id TEXT PRIMARY KEY,
       last_variant INTEGER NOT NULL,
       updated_at TEXT NOT NULL
     );
     CREATE INDEX flows_ev_click ON flow_events(contact_id, kind);",
)];

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("flows", api::routes)
        .migrations(MIGRATIONS)
        .jobs(jobs)
        .start(|state| {
            Box::pin(async move {
                triggers::register(&state);
                spawn_click_listener(state.clone());
                Ok(())
            })
        })
}

fn jobs(r: &mut JobRegistry) {
    r.on("flows.resume", resume_job);
    r.on("flows.webhook", webhook_job);
}

/// A wait ran out: move the run on (only if it is still waiting on that same step and time).
async fn resume_job(state: AppState, job: Job) -> Result<()> {
    let run_id = job.payload["run_id"].as_str().unwrap_or("").to_string();
    let node_id = job.payload["node_id"].as_str().unwrap_or("").to_string();
    let until = job.payload["until"].as_str().unwrap_or("").to_string();
    if run_id.is_empty() || node_id.is_empty() {
        return Ok(());
    }
    let rid = run_id.clone();
    let Some(run) = state.db.call(move |c| engine::load_run(c, &rid)).await? else { return Ok(()) };
    if run.status != "waiting" || run.wait_until.as_deref() != Some(until.as_str()) {
        return Ok(());
    }
    // A job that runs early (a clock change) waits for the rest.
    if let Some(when) = time::parse(&until) {
        if when > time::now_utc() + chrono::Duration::seconds(1) {
            state
                .jobs
                .enqueue_unique("flows.resume", &format!("flows.resume:{run_id}"), job.payload.clone(), when)
                .await?;
            return Ok(());
        }
    }
    let _guard = engine::lock_contact(&run.contact_id).await;
    engine::step(&state, &run_id, engine::Input::Timer { node_id, until }).await?;
    Ok(())
}

/// A webhook action: posts ids and the flow's name to a public https address. No names, emails or message text.
async fn webhook_job(state: AppState, job: Job) -> Result<()> {
    let url = job.payload["url"].as_str().unwrap_or("").to_string();
    if url.is_empty() {
        return Ok(());
    }
    let checked = hq_core::http::check_public_url(&url).await?;
    if checked.scheme() != "https" {
        return Err(invalid("Webhooks only go to https addresses."));
    }
    let fid = job.payload["flow_id"].as_str().unwrap_or("").to_string();
    let name: Option<String> = {
        let f = fid.clone();
        state
            .db
            .call(move |c| Ok(c.query_row("SELECT name FROM flow_flows WHERE id = ?1", [&f], |r| r.get(0)).optional()?))
            .await?
    };
    let body = json!({
        "event": "flow.webhook",
        "flow_id": fid,
        "flow_name": name,
        "run_id": job.payload["run_id"],
        "node_id": job.payload["node_id"],
        "contact_id": job.payload["contact_id"],
        "at": time::now(),
    });
    let res = hq_core::http::public_client()
        .post(checked.as_str())
        .json(&body)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| upstream("The webhook address did not answer."))?;
    if !res.status().is_success() {
        return Err(upstream(&format!("The webhook address answered with an error ({}).", res.status().as_u16())));
    }
    Ok(())
}

/// A tracked link made by a flow was opened: count it as a click on that step of the person's latest run.
fn spawn_click_listener(state: AppState) {
    let mut rx = state.bus.subscribe();
    tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(ev) if ev.topic == "links.link.clicked" => {
                    if ev.data["source_type"] != "flow" {
                        continue;
                    }
                    let link_id = ev.data["id"].as_str().unwrap_or("").to_string();
                    if let Err(e) = record_click(&state, &link_id).await {
                        tracing::warn!(error = %e.reason(), "could not count a flow link click");
                    }
                }
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(_) => break,
            }
        }
    });
}

async fn record_click(state: &AppState, link_id: &str) -> Result<()> {
    let lid = link_id.to_string();
    state
        .db
        .call(move |c| {
            let Some(link) = db::row(c, "SELECT id, source_id, node_id, contact_id, kind FROM links WHERE id = ?1 AND source_type = 'flow'", [&lid])? else {
                return Ok(());
            };
            let (Some(fid), Some(cid)) = (link["source_id"].as_str(), link["contact_id"].as_str()) else { return Ok(()) };
            let rid: Option<String> = c
                .query_row(
                    "SELECT id FROM flow_runs WHERE flow_id = ?1 AND contact_id = ?2 ORDER BY started_at DESC LIMIT 1",
                    params![fid, cid],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(rid) = rid else { return Ok(()) };
            if let Some(run) = engine::load_run(c, &rid)? {
                engine::event(c, &run, link["node_id"].as_str(), "click", json!({ "link_id": lid, "kind": link["kind"], "link": true }))?;
            }
            Ok(())
        })
        .await
}
