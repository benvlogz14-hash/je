//! `/api/connections`: every card, connect / change / test / disconnect for the key-only connectors, the daily check
//! and the health list for the Home banner.

use std::collections::BTreeMap;
use std::sync::Arc;

use hq_core::connectors::{ConnStatus, Connector, Level, GROUPS};
use hq_core::prelude::*;

use crate::builtin::SOON;
use crate::keyed::{self, Keyed};
use crate::{pull, sample, slack};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list))
        .route("/health", get(health))
        .route("/check", post(check_all))
        .route("/slack/alerts", get(get_alerts).put(put_alerts))
        .route("/mobilize/events", get(mobilize_events))
        .route("/openfec/lookup", get(fec_lookup))
        .route("/{id}", get(one).put(connect).delete(disconnect))
        .route("/{id}/test", post(test))
        .route("/{id}/pull", post(pull_now))
}

fn need(user: &User) -> Result<()> {
    if user.can(Perm::ManageConnections) {
        Ok(())
    } else {
        Err(forbidden("Only an owner or admin can see or change the campaign's connections."))
    }
}

/// The last check of each connection (setting `connections.checks`), kept by the hub.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CheckRec {
    pub at: String,
    pub level: String,
    pub summary: String,
    pub error: Option<String>,
}

async fn checks(state: &AppState) -> Result<BTreeMap<String, CheckRec>> {
    Ok(state.settings.get("connections.checks").await?.unwrap_or_default())
}

async fn save_check(state: &AppState, id: &str, s: &ConnStatus) -> Result<CheckRec> {
    let mut all = checks(state).await?;
    let rec = CheckRec { at: time::now(), level: s.level.as_str().into(), summary: s.summary.clone(), error: s.last_error.clone() };
    all.insert(id.to_string(), rec.clone());
    state.settings.set("connections.checks", &all, None).await?;
    Ok(rec)
}

/// Where a card stands: the connector's own status, made "needs attention" by a failed check in the last 36 hours,
/// and the labelled sample status when the campaign is the sample one and nothing real is connected.
async fn merged(
    state: &AppState,
    c: &Arc<dyn Connector>,
    user: Option<&User>,
    recs: &BTreeMap<String, CheckRec>,
    samples: &BTreeMap<String, sample::SampleStatus>,
) -> Result<(ConnStatus, Option<String>, bool)> {
    let id = c.info().id;
    let mut s = match c.status(state, user).await {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!(connector = id, error = %e.reason(), "a connection could not say where it stands");
            ConnStatus { last_error: Some("Campaign HQ could not read this connection's state. Open it to check.".into()), ..ConnStatus::new(Level::Attention, "Could not be read") }
        }
    };
    let rec = recs.get(id);
    if let Some(r) = rec {
        let fresh = time::parse(&r.at).map(|t| time::now_utc() - t < chrono::Duration::hours(36)).unwrap_or(false);
        if fresh && r.level == "attention" && s.level == Level::Connected {
            s.level = Level::Attention;
            s.summary = r.summary.clone();
            s.last_error = r.error.clone().or(s.last_error);
        }
    }
    let mut is_sample = false;
    if s.level == Level::Off {
        if let Some(x) = samples.get(id) {
            s = x.to_status();
            is_sample = true;
        }
    }
    Ok((s, rec.map(|r| r.at.clone()), is_sample))
}

fn card(c: &Arc<dyn Connector>, s: &ConnStatus, checked: Option<String>, is_sample: bool) -> Value {
    let i = c.info();
    let k = keyed::def(i.id);
    let mut v = json!({
        "id": i.id, "group": i.group, "name": i.name, "about": i.about, "icon": i.icon, "tone": i.tone,
        "page": i.page, "per_person": i.per_person, "steps": i.steps, "link": i.link, "link_label": i.link_label,
        "level": s.level, "summary": s.summary, "last_sync_at": s.last_sync_at, "last_error": s.last_error,
        "masks": s.masks, "last_checked_at": checked, "can_test": c.can_check() || k.is_some_and(|d| d.test_sends),
        "keyed": k.is_some(), "sample": is_sample,
    });
    if let Some(d) = k {
        v["fields"] = json!(d.fields);
        v["test_sends"] = json!(d.test_sends);
        v["use_today"] = json!(d.use_today);
        v["tested_with_real_account"] = json!(false);
        v["brings_people"] = json!(pull::pulls(d.kind));
    }
    v
}

async fn cards(state: &AppState, user: Option<&User>) -> Result<Vec<Value>> {
    let recs = checks(state).await?;
    let samples = sample::statuses(state).await?;
    let mut out = Vec::new();
    for c in state.services.connectors() {
        let (s, checked, is_sample) = merged(state, &c, user, &recs, &samples).await?;
        out.push(card(&c, &s, checked, is_sample));
    }
    Ok(out)
}

async fn list(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let all = cards(&state, Some(&user)).await?;
    let groups: Vec<Value> = GROUPS
        .iter()
        .map(|(gid, label)| {
            let items: Vec<&Value> = all.iter().filter(|c| c["group"] == *gid).collect();
            let soon: Vec<Value> = SOON
                .iter()
                .filter(|s| s.group == *gid)
                .map(|s| json!({ "id": s.id, "group": s.group, "name": s.name, "icon": s.icon, "about": s.about, "today": s.today, "level": "soon", "page": "/settings/connections/imports" }))
                .collect();
            json!({ "id": gid, "label": label, "items": items, "soon": soon })
        })
        .filter(|g| g["items"].as_array().is_some_and(|a| !a.is_empty()) || g["soon"].as_array().is_some_and(|a| !a.is_empty()))
        .collect();
    let count = |l: &str| all.iter().filter(|c| c["level"] == l).count();
    Ok(Json(json!({
        "groups": groups,
        "counts": { "connected": count("connected"), "attention": count("attention"), "off": count("off"), "soon": SOON.len() },
        "alerts": slack::alerts(&state).await?,
    })))
}

async fn one(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    let c = state.services.connector(&id).ok_or_else(|| not_found("connection"))?;
    let recs = checks(&state).await?;
    let samples = sample::statuses(&state).await?;
    let (s, checked, is_sample) = merged(&state, &c, Some(&user), &recs, &samples).await?;
    Ok(Json(card(&c, &s, checked, is_sample)))
}

/// The cards that need a look, for the Home banner. Everyone may ask; only owners and admins get any.
async fn health(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    if !user.can(Perm::ManageConnections) {
        return Ok(Json(json!({ "items": [] })));
    }
    let items: Vec<Value> = cards(&state, None)
        .await?
        .into_iter()
        .filter(|c| c["level"] == "attention" && c["per_person"] != true)
        .map(|c| json!({ "id": c["id"], "name": c["name"], "summary": c["summary"], "sample": c["sample"] }))
        .collect();
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
struct ConnectBody {
    #[serde(default)]
    values: BTreeMap<String, String>,
}

/// Connect or Change a key-only connector: checks the form, runs the read-only test (except Slack, whose test posts
/// a message), and saves only when the service accepted it.
async fn connect(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<ConnectBody>,
) -> Result<Json<Value>> {
    need(&user)?;
    let d = keyed::def(&id).ok_or_else(|| match state.services.connector(&id) {
        Some(_) => invalid("This one is connected on its own page. Press Open on its card."),
        None => not_found("connection"),
    })?;
    let was = keyed::vals(&state, d).await?.is_some();
    let v = keyed::merge_input(&state, d, &b.values).await?;
    let mut message = "Saved. Press Test to post a hello message in Slack.".to_string();
    if !d.test_sends {
        message = keyed::test(&state, d.kind, &v).await.map_err(invalid)?;
    }
    let changed = was && keyed::vals(&state, d).await?.as_ref() != Some(&v);
    keyed::save(&state, d, &v, &user).await?;
    if pull::pulls(d.kind) {
        if changed {
            pull::forget(&state, d.info.id).await?;
        }
        state.jobs.enqueue(&format!("connections.pull.{}", d.info.id), json!({})).await?;
    }
    if !d.test_sends {
        keyed::record_test(&state, d, true, &message).await?;
        let s = Keyed(d).status(&state, None).await?;
        save_check(&state, d.info.id, &s).await?;
    }
    let verb = if was { "changed" } else { "connected" };
    audit::log(&state, Some(&user), &format!("connections.{id}.{verb}"), &format!("{} {verb} {}", user.first_name(), d.info.name), None, json!({})).await?;
    state.bus.publish("connections.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true, "message": message })))
}

async fn disconnect(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    let d = keyed::def(&id).ok_or_else(|| match state.services.connector(&id) {
        Some(_) => invalid("This one is disconnected on its own page. Press Open on its card."),
        None => not_found("connection"),
    })?;
    keyed::remove(&state, d).await?;
    if pull::pulls(d.kind) {
        pull::forget(&state, d.info.id).await?;
    }
    let mut all = checks(&state).await?;
    if all.remove(&id).is_some() {
        state.settings.set("connections.checks", &all, None).await?;
    }
    if d.kind == keyed::Kind::Slack {
        state.settings.delete("connections.slack.alerts").await?;
    }
    audit::log(&state, Some(&user), &format!("connections.{id}.disconnected"), &format!("{} disconnected {}", user.first_name(), d.info.name), None, json!({})).await?;
    state.bus.publish("connections.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize, Default)]
struct TestBody {
    /// Slack's test posts a message: the person must say yes first.
    #[serde(default)]
    confirm: bool,
}

async fn test(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    body: Option<Json<TestBody>>,
) -> Result<Json<Value>> {
    need(&user)?;
    let b = body.map(|b| b.0).unwrap_or_default();
    let c = state.services.connector(&id).ok_or_else(|| not_found("connection"))?;
    if let Some(d) = keyed::def(&id).filter(|d| d.test_sends) {
        let Some(v) = keyed::vals(&state, d).await? else { return Err(invalid(format!("Connect {} first.", d.info.name))) };
        if !b.confirm {
            return Err(invalid("This test posts \"Campaign HQ is connected\" in your Slack channel. Confirm to send it."));
        }
        let r = keyed::test(&state, d.kind, &v).await;
        let (ok, msg) = match r {
            Ok(m) => (true, m),
            Err(m) => (false, m),
        };
        keyed::record_test(&state, d, ok, &msg).await?;
        let s = Keyed(d).status(&state, None).await?;
        save_check(&state, &id, &s).await?;
        audit::log(&state, Some(&user), "connections.slack.tested", &format!("{} sent a test message to Slack", user.first_name()), None, json!({ "ok": ok })).await?;
        state.bus.publish("connections.changed", json!({ "id": id }));
        return Ok(Json(json!({ "ok": ok, "message": msg, "level": s.level })));
    }
    if !c.can_check() {
        return Err(invalid("There is nothing to test from here. Open its page to check it."));
    }
    let s = match c.check(&state).await? {
        Some(s) => s,
        None => return Err(invalid(format!("Connect {} first.", c.info().name))),
    };
    save_check(&state, &id, &s).await?;
    state.bus.publish("connections.changed", json!({ "id": id }));
    let ok = s.level == Level::Connected;
    Ok(Json(json!({ "ok": ok, "message": if ok { s.summary.clone() } else { s.last_error.clone().unwrap_or(s.summary.clone()) }, "level": s.level })))
}

async fn check_all(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let n = daily_check(&state, true).await?;
    state.bus.publish("connections.changed", json!({ "id": null }));
    Ok(Json(json!({ "checked": n })))
}

/// Runs each connected service's read-only check once a day (or now, with `force`), records it, and tells the
/// owners and admins (and Slack, when that alert is on) about each connection that has just started needing
/// attention. Nothing is sent to the services themselves beyond the read-only checks. Returns how many were checked.
pub async fn daily_check(state: &AppState, force: bool) -> Result<usize> {
    let before = checks(state).await?;
    let mut n = 0;
    for c in state.services.connectors() {
        let i = c.info();
        if i.per_person || !c.can_check() {
            continue;
        }
        if !force {
            if let Some(r) = before.get(i.id) {
                if time::parse(&r.at).map(|t| time::now_utc() - t < chrono::Duration::hours(23)).unwrap_or(false) {
                    continue;
                }
            }
        }
        let prev_level = match c.status(state, None).await {
            Ok(s) => s.level,
            Err(_) => Level::Off,
        };
        let s = match c.check(state).await {
            Ok(Some(s)) => s,
            Ok(None) => continue,
            Err(e) => ConnStatus { last_error: Some(e.reason()), ..ConnStatus::new(Level::Attention, "The check did not work") },
        };
        n += 1;
        let was_bad = before.get(i.id).map(|r| r.level == "attention").unwrap_or(false) || prev_level == Level::Attention;
        save_check(state, i.id, &s).await?;
        if s.level == Level::Attention && !was_bad {
            let mut note = notify::Notice::new(notify::To::Perm(Perm::ManageConnections), "problem", &format!("{} needs attention", i.name));
            note.body = Some(s.last_error.clone().unwrap_or(s.summary.clone()));
            note.route = Some(format!("/settings/connections#conn-{}", i.id));
            note.tone = Some("rose".into());
            notify::send(state, note).await?;
            slack::alert(state, "problems", &format!("Campaign HQ: {} needs attention. Open Settings, Connections to fix it.", i.name)).await?;
        }
    }
    Ok(n)
}

async fn get_alerts(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    Ok(Json(json!(slack::alerts(&state).await?)))
}

async fn put_alerts(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<slack::Alerts>) -> Result<Json<Value>> {
    need(&user)?;
    let d = keyed::def("slack").expect("slack");
    if keyed::vals(&state, d).await?.is_none() && (b.big_gifts || b.approvals || b.problems) {
        return Err(invalid("Connect Slack first."));
    }
    state.settings.set("connections.slack.alerts", &b, Some(&user.id)).await?;
    let on: Vec<&str> = [(b.big_gifts, "big gifts"), (b.approvals, "approvals waiting"), (b.problems, "connection problems")]
        .iter()
        .filter(|x| x.0)
        .map(|x| x.1)
        .collect();
    let what = if on.is_empty() { "switched off every Slack alert".to_string() } else { format!("set Slack alerts to {}", on.join(", ")) };
    audit::log(&state, Some(&user), "connections.slack.alerts", &format!("{} {what}", user.first_name()), None, json!({})).await?;
    state.bus.publish("connections.changed", json!({ "id": "slack" }));
    Ok(Json(json!(b)))
}

#[derive(Deserialize)]
struct Lookup {
    q: String,
}

fn bringer(id: &str) -> Result<&'static keyed::Def> {
    keyed::def(id).filter(|d| pull::pulls(d.kind)).ok_or_else(|| not_found("connection"))
}

/// The page's Refresh: read anything new now.
async fn pull_now(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    bringer(&id)?;
    let r = pull::run(&state, &id).await?.ok_or_else(|| invalid("Connect it first."))?;
    Ok(Json(json!({ "ok": r.error.is_none(), "error": r.error, "waiting": pull::waiting(&state, &id).await? })))
}

/// Federal candidates by name with what they raised and have left (public filings; candidates only, never donors).
async fn fec_lookup(State(state): State<AppState>, AuthUser(user): AuthUser, Query(l): Query<Lookup>) -> Result<Json<Value>> {
    need(&user)?;
    let q = l.q.trim();
    if q.chars().count() < 3 || q.chars().count() > 80 {
        return Err(invalid("Type at least 3 letters of a candidate's name."));
    }
    let d = keyed::def("openfec").expect("openfec");
    let Some(v) = keyed::vals(&state, d).await? else { return Err(invalid("Connect OpenFEC first.")) };
    Ok(Json(json!({ "items": keyed::fec_totals(&state, &v, q).await.map_err(upstream)? })))
}

async fn mobilize_events(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let d = keyed::def("mobilize").expect("mobilize");
    let Some(v) = keyed::vals(&state, d).await? else { return Err(invalid("Connect Mobilize first.")) };
    let (items, total) = keyed::mobilize_events(&state, &v, 10).await.map_err(upstream)?;
    Ok(Json(json!({ "items": items, "total": total })))
}
