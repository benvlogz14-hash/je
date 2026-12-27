//! Broadcast routes: list, create, edit, audience preview, send (with approval), schedule, cancel, duplicate,
//! recipients and stats.

use hq_core::audience::RuleSet;
use hq_core::contacts::Contact;
use hq_core::messaging::Content;
use hq_core::prelude::*;
use rusqlite::types::Value as SqlValue;

use crate::util::{self, blocked_reason, check_content, person_json, reason_group};

pub const APPROVAL_SETTING: &str = "automations.broadcast_approval";

const COLS: &str = "b.id, b.name, b.channel_id, b.audience_json, b.content_json, b.flow_id, b.status, b.scheduled_at,
  b.started_at, b.finished_at, b.approval_id, b.refcode, b.stats_json, b.created_by, b.created_at, b.updated_at,
  u.name AS created_by_name, f.name AS flow_name, ch.name AS channel_name, ch.kind AS channel_kind";
const FROM: &str = "FROM bc_broadcasts b LEFT JOIN users u ON u.id = b.created_by
  LEFT JOIN flow_flows f ON f.id = b.flow_id LEFT JOIN msg_channels ch ON ch.id = b.channel_id";

/// Adds `audience_text` and a one-line `preview` of the message.
fn decorate(mut v: Value) -> Value {
    let rules: RuleSet = serde_json::from_value(v["audience"].clone()).unwrap_or_default();
    v["audience_text"] = json!(audience::describe(&rules));
    let preview = serde_json::from_value::<Content>(v["content"].clone())
        .map(|c| c.preview())
        .unwrap_or_else(|_| {
            v["flow_name"].as_str().map(|n| format!("Starts the flow \"{n}\"")).unwrap_or_default()
        });
    v["preview"] = json!(preview);
    v
}

pub fn load(c: &Connection, id: &str) -> Result<Value> {
    let v = db::row(c, &format!("SELECT {COLS} {FROM} WHERE b.id = ?1"), [id])?
        .ok_or_else(|| not_found("broadcast"))?;
    Ok(decorate(v))
}

#[derive(Deserialize)]
pub struct ListQ {
    status: Option<String>,
}

/// `GET /api/broadcasts?status=draft|scheduled|sent|...`
pub async fn list(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ListQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let status = q.status.filter(|s| !s.is_empty() && s != "all");
    let items = state
        .db
        .call(move |c| {
            let rows = db::rows(
                c,
                &format!(
                    "SELECT {COLS} {FROM} WHERE (?1 IS NULL OR b.status = ?1)
                     ORDER BY CASE b.status WHEN 'sending' THEN 0 WHEN 'needs_approval' THEN 1 WHEN 'scheduled' THEN 2
                       WHEN 'draft' THEN 3 ELSE 4 END,
                       COALESCE(b.finished_at, b.scheduled_at, b.updated_at) DESC LIMIT 300"
                ),
                params![status],
            )?;
            Ok(rows.into_iter().map(decorate).collect::<Vec<_>>())
        })
        .await?;
    let counts = state
        .db
        .call(|c| db::rows(c, "SELECT status, COUNT(*) AS n FROM bc_broadcasts GROUP BY status", []))
        .await?;
    Ok(Json(json!({ "items": items, "next": null, "counts": counts })))
}

#[derive(Deserialize, Default)]
pub struct BroadcastIn {
    name: Option<String>,
    #[serde(default)]
    channel_id: Option<String>,
    #[serde(default)]
    audience: Option<RuleSet>,
    #[serde(default)]
    content: Option<Content>,
    #[serde(default)]
    flow_id: Option<String>,
    #[serde(default)]
    refcode: Option<String>,
    /// `"content"` or `"flow"`: which of the two to keep when both are sent.
    #[serde(default)]
    send_kind: Option<String>,
    #[serde(default)]
    scheduled_at: Option<String>,
}

fn check_audience(r: &RuleSet) -> Result<()> {
    let problems = audience::validate(r);
    if let Some(p) = problems.first() {
        return Err(invalid(p.clone()));
    }
    if r.rules.len() > 30 {
        return Err(invalid("An audience can have up to 30 rules."));
    }
    Ok(())
}

async fn check_refs(state: &AppState, channel: Option<String>, flow: Option<String>) -> Result<()> {
    state
        .db
        .call(move |c| {
            if let Some(ch) = channel {
                let n: i64 = db::one(c, "SELECT COUNT(*) FROM msg_channels WHERE id = ?1", [&ch])?;
                if n == 0 {
                    return Err(invalid("Please pick one of your connected accounts."));
                }
            }
            if let Some(f) = flow {
                let n: i64 = db::one(c, "SELECT COUNT(*) FROM flow_flows WHERE id = ?1 AND status <> 'archived'", [&f])?;
                if n == 0 {
                    return Err(invalid("That flow is not there any more. Please pick another."));
                }
            }
            Ok(())
        })
        .await
}

fn clean_name(n: &str) -> Result<String> {
    let t = n.trim();
    if t.is_empty() {
        return Err(invalid("Please give the broadcast a name."));
    }
    if t.chars().count() > 120 {
        return Err(invalid("Please keep the name under 120 characters."));
    }
    Ok(t.to_string())
}

fn clean_when(s: Option<&str>) -> Result<Option<String>> {
    match s.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(w) => {
            let t = time::parse(w).ok_or_else(|| invalid("Please pick a date and time for sending."))?;
            Ok(Some(time::fmt(t)))
        }
    }
}

/// `POST /api/broadcasts` with `{ name, channel_id, audience, content | flow_id, refcode }`: a draft.
pub async fn create(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<BroadcastIn>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let name = clean_name(b.name.as_deref().unwrap_or(""))?;
    let audience = b.audience.unwrap_or_default();
    check_audience(&audience)?;
    let flow_mode = b.send_kind.as_deref() == Some("flow") || (b.content.is_none() && b.flow_id.is_some());
    let (content, flow_id) = if flow_mode { (None, b.flow_id.filter(|f| !f.is_empty())) } else { (b.content, None) };
    if let Some(c) = &content {
        check_content(c)?;
    }
    let refcode = match b.refcode.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(r) => Some(links::clean_refcode(r)?),
        None => None,
    };
    let channel = b.channel_id.filter(|c| !c.is_empty());
    check_refs(&state, channel.clone(), flow_id.clone()).await?;
    let scheduled = clean_when(b.scheduled_at.as_deref())?;
    let id = ids::new_id("brd");
    let (bid, by, n2) = (id.clone(), user.id.clone(), name.clone());
    let aud = db::json_text(&audience)?;
    let cont = content.as_ref().map(db::json_text).transpose()?;
    state
        .db
        .call(move |c| {
            let now = time::now();
            c.execute(
                "INSERT INTO bc_broadcasts (id, name, channel_id, audience_json, content_json, flow_id, status, scheduled_at,
                   refcode, stats_json, created_by, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'draft', ?7, ?8, '{}', ?9, ?10, ?10)",
                params![bid, n2, channel, aud, cont, flow_id, scheduled, refcode, by, now],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "broadcasts.broadcast.created", &format!("{} started a broadcast draft: {}", user.first_name(), name), Some(("broadcast", &id)), json!({})).await?;
    state.bus.publish("broadcasts.broadcast.changed", json!({ "id": id, "status": "draft" }));
    let i = id.clone();
    Ok(Json(state.db.call(move |c| load(c, &i)).await?))
}

fn can_decide_for(user: &User, status: &str) -> bool {
    status == "needs_approval" && approvals::may_decide(user, None)
}

/// `GET /api/broadcasts/{id}`: the broadcast, live stats, blocked reasons and the approval (with `can_decide`).
pub async fn detail(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let i = id.clone();
    let mut v = state.db.call(move |c| load(c, &i)).await?;
    let i = id.clone();
    let (stats, reasons, approval) = state
        .db
        .call(move |c| {
            let st = crate::send::compute_stats(c, &i)?;
            let reasons = db::rows(
                c,
                "SELECT reason, COUNT(*) AS n FROM bc_recipients WHERE broadcast_id = ?1 AND status IN ('blocked','failed','skipped')
                 GROUP BY reason ORDER BY n DESC LIMIT 12",
                [&i],
            )?;
            let aid: Option<String> = c
                .query_row("SELECT approval_id FROM bc_broadcasts WHERE id = ?1", [&i], |r| r.get(0))
                .optional()?
                .flatten();
            let approval = match aid {
                Some(a) => approvals::get(c, &a)?,
                None => None,
            };
            Ok((st, reasons, approval))
        })
        .await?;
    if let Some(s) = stats {
        v["stats"] = s;
    }
    v["blocked_reasons"] = json!(reasons);
    let status = v["status"].as_str().unwrap_or("").to_string();
    v["can_decide"] = json!(can_decide_for(&user, &status));
    v["approval"] = approval.unwrap_or(Value::Null);
    v["needs_approval_setting"] = json!(state.settings.get_or(APPROVAL_SETTING, true).await?);
    Ok(Json(v))
}

/// `PATCH /api/broadcasts/{id}`: change a draft. A broadcast waiting for a yes or scheduled goes back to a draft.
pub async fn update(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<BroadcastIn>,
) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let i = id.clone();
    let cur = state.db.call(move |c| load(c, &i)).await?;
    let status = cur["status"].as_str().unwrap_or("").to_string();
    if !matches!(status.as_str(), "draft" | "needs_approval" | "scheduled" | "cancelled" | "failed") {
        return Err(conflict("This broadcast has already gone out, so it cannot be changed. Duplicate it to send something similar."));
    }
    if let Some(a) = cur["approval_id"].as_str().filter(|_| status == "needs_approval") {
        approvals::cancel(&state, a).await?;
    }
    state.jobs.cancel_key(&format!("broadcasts.start:{id}")).await?;
    let name = match b.name.as_deref() {
        Some(n) => clean_name(n)?,
        None => cur["name"].as_str().unwrap_or("").to_string(),
    };
    let audience = match b.audience {
        Some(a) => a,
        None => serde_json::from_value(cur["audience"].clone()).unwrap_or_default(),
    };
    check_audience(&audience)?;
    let mut content: Option<Content> = serde_json::from_value(cur["content"].clone()).ok();
    let mut flow_id = cur["flow_id"].as_str().map(String::from);
    match b.send_kind.as_deref() {
        Some("flow") => {
            content = None;
            flow_id = b.flow_id.clone().filter(|f| !f.is_empty()).or(flow_id);
        }
        Some("content") => {
            flow_id = None;
            if b.content.is_some() {
                content = b.content.clone();
            }
        }
        _ => {
            if b.content.is_some() {
                content = b.content.clone();
                flow_id = None;
            } else if let Some(f) = b.flow_id.clone().filter(|f| !f.is_empty()) {
                flow_id = Some(f);
                content = None;
            }
        }
    }
    if let Some(c) = &content {
        check_content(c)?;
    }
    let channel = match b.channel_id {
        Some(c) if c.is_empty() => None,
        Some(c) => Some(c),
        None => cur["channel_id"].as_str().map(String::from),
    };
    check_refs(&state, channel.clone(), flow_id.clone()).await?;
    let refcode = match b.refcode {
        Some(r) if r.trim().is_empty() => None,
        Some(r) => Some(links::clean_refcode(&r)?),
        None => cur["refcode"].as_str().map(String::from),
    };
    let scheduled = match b.scheduled_at {
        Some(s) => clean_when(Some(&s))?,
        None => cur["scheduled_at"].as_str().map(String::from),
    };
    let aud = db::json_text(&audience)?;
    let cont = content.as_ref().map(db::json_text).transpose()?;
    let i = id.clone();
    let n2 = name.clone();
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE bc_broadcasts SET name = ?2, channel_id = ?3, audience_json = ?4, content_json = ?5, flow_id = ?6,
                   refcode = ?7, scheduled_at = ?8, status = 'draft', approval_id = NULL, updated_at = ?9 WHERE id = ?1",
                params![i, n2, channel, aud, cont, flow_id, refcode, scheduled, time::now()],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "broadcasts.broadcast.updated", &format!("{} edited the broadcast {}", user.first_name(), name), Some(("broadcast", &id)), json!({})).await?;
    state.bus.publish("broadcasts.broadcast.changed", json!({ "id": id, "status": "draft" }));
    let i = id.clone();
    Ok(Json(state.db.call(move |c| load(c, &i)).await?))
}

/// `DELETE /api/broadcasts/{id}`: only a broadcast that never went out.
pub async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let i = id.clone();
    let cur = state.db.call(move |c| load(c, &i)).await?;
    let status = cur["status"].as_str().unwrap_or("");
    if matches!(status, "sending" | "sent") {
        return Err(conflict("A broadcast that went out stays on the list so its numbers are kept."));
    }
    if let Some(a) = cur["approval_id"].as_str().filter(|_| status == "needs_approval") {
        approvals::cancel(&state, a).await?;
    }
    state.jobs.cancel_key(&format!("broadcasts.start:{id}")).await?;
    let i = id.clone();
    state.db.call(move |c| Ok(db::exec(c, "DELETE FROM bc_broadcasts WHERE id = ?1", [&i])?)).await?;
    let name = cur["name"].as_str().unwrap_or("a broadcast").to_string();
    audit::log(&state, Some(&user), "broadcasts.broadcast.deleted", &format!("{} deleted the broadcast {}", user.first_name(), name), Some(("broadcast", &id)), json!({})).await?;
    state.bus.publish("broadcasts.broadcast.changed", json!({ "id": id, "status": "deleted" }));
    Ok(Json(json!({ "ok": true })))
}

/// `POST /api/broadcasts/{id}/duplicate`: a new draft with the same audience and message.
pub async fn duplicate(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let new_id = ids::new_id("brd");
    let (i, n, by) = (id.clone(), new_id.clone(), user.id.clone());
    let name = state
        .db
        .call(move |c| {
            let old: Option<String> = c.query_row("SELECT name FROM bc_broadcasts WHERE id = ?1", [&i], |r| r.get(0)).optional()?;
            let Some(old) = old else { return Err(not_found("broadcast")) };
            let name: String = format!("Copy of {old}").chars().take(120).collect();
            let now = time::now();
            c.execute(
                "INSERT INTO bc_broadcasts (id, name, channel_id, audience_json, content_json, flow_id, status, refcode,
                   stats_json, created_by, created_at, updated_at)
                 SELECT ?2, ?3, channel_id, audience_json, content_json, flow_id, 'draft', refcode, '{}', ?4, ?5, ?5
                 FROM bc_broadcasts WHERE id = ?1",
                params![i, n, name, by, now],
            )?;
            Ok(name)
        })
        .await?;
    audit::log(&state, Some(&user), "broadcasts.broadcast.duplicated", &format!("{} made a copy of a broadcast: {}", user.first_name(), name), Some(("broadcast", &new_id)), json!({})).await?;
    state.bus.publish("broadcasts.broadcast.changed", json!({ "id": new_id, "status": "draft" }));
    Ok(Json(state.db.call(move |c| load(c, &new_id)).await?))
}

#[derive(Deserialize)]
pub struct PreviewIn {
    #[serde(default)]
    audience: RuleSet,
    #[serde(default)]
    channel_id: Option<String>,
    #[serde(default)]
    limit: Option<i64>,
}

/// The ids of everyone in an audience (and on one account when given), newest conversations first.
pub fn audience_ids(c: &Connection, rules: &RuleSet, channel: Option<&str>, max: i64) -> Result<Vec<String>> {
    let (w, mut p) = audience::where_sql(rules);
    p.push(match channel {
        Some(ch) => SqlValue::Text(ch.to_string()),
        None => SqlValue::Null,
    });
    p.push(SqlValue::Integer(max));
    let n = p.len();
    let sql = format!(
        "SELECT c.id FROM msg_contacts c WHERE {w} AND (?{a} IS NULL OR c.channel_id = ?{a})
         ORDER BY COALESCE(c.last_inbound_at, '') DESC, c.id LIMIT ?{b}",
        a = n - 1,
        b = n
    );
    // where_sql uses plain `?` placeholders; numbered ones after them continue the count.
    let mut st = c.prepare(&sql)?;
    let ids = st
        .query_map(rusqlite::params_from_iter(p), |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids)
}

/// Who would get it right now and who cannot, with reasons.
pub fn preview_of(c: &Connection, rules: &RuleSet, channel: Option<&str>, sample: i64, show_money: bool) -> Result<Value> {
    let ids = audience_ids(c, rules, channel, 50_000)?;
    let now = time::now_utc();
    let people = util::load_contacts(c, &ids)?;
    let (mut ok, mut opted, mut window, mut blocked, mut paused) = (0, 0, 0, 0, 0);
    let mut can = Vec::new();
    let mut cannot = Vec::new();
    for p in &people {
        match blocked_reason(p, now) {
            None => {
                ok += 1;
                if (can.len() as i64) < sample {
                    can.push(person_json(p, show_money));
                }
            }
            Some(r) => {
                match reason_group(&r) {
                    "opted_out" => opted += 1,
                    "blocked" => blocked += 1,
                    "paused" => paused += 1,
                    _ => window += 1,
                }
                if (cannot.len() as i64) < sample {
                    let mut j = person_json(p, show_money);
                    j["reason"] = json!(r);
                    cannot.push(j);
                }
            }
        }
    }
    Ok(json!({
        "total": people.len(),
        "can_message_now": ok,
        "cannot": { "opted_out": opted, "outside_window": window, "blocked": blocked, "paused": paused },
        "description": audience::describe(rules),
        "sample_can": can,
        "sample_cannot": cannot,
    }))
}

/// `POST /api/broadcasts/audience/preview` with `{ audience, channel_id }`: counts plus a few names on each side.
pub async fn preview(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PreviewIn>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    check_audience(&b.audience)?;
    let sample = util::limit(b.limit, 8, 50);
    let show = user.can(Perm::ViewDonors);
    let ch = b.channel_id.filter(|c| !c.is_empty());
    Ok(Json(state.db.call(move |c| preview_of(c, &b.audience, ch.as_deref(), sample, show)).await?))
}

#[derive(Deserialize, Default)]
pub struct SendIn {
    /// Send later: a UTC time. Empty or missing = as soon as it is approved (or now).
    #[serde(default)]
    when: Option<String>,
}

/// `POST /api/broadcasts/{id}/send` with `{ when }`: asks for a yes when the setting is on, else schedules or starts.
pub async fn send(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    body: Option<Json<SendIn>>,
) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let b = body.map(|j| j.0).unwrap_or_default();
    let when = clean_when(b.when.as_deref())?;
    if let Some(w) = &when {
        if time::parse(w).map(|t| t < time::now_utc() - chrono::Duration::minutes(5)).unwrap_or(false) {
            return Err(invalid("That time has already passed. Pick a time in the future, or send it now."));
        }
    }
    let i = id.clone();
    let cur = state.db.call(move |c| load(c, &i)).await?;
    let status = cur["status"].as_str().unwrap_or("");
    if !matches!(status, "draft" | "cancelled" | "failed") {
        return Err(conflict(match status {
            "needs_approval" => "This broadcast is already waiting for a yes.",
            "scheduled" => "This broadcast is already scheduled.",
            _ => "This broadcast has already gone out.",
        }));
    }
    if cur["content"].is_null() && cur["flow_id"].is_null() {
        return Err(invalid("Write a message or pick a flow before sending."));
    }
    // A donate button with no donate page would fail for every single person, so say so before anything is asked or sent.
    if cur["content"].to_string().contains(crate::util::DONATE_TOKEN)
        && hq_core::campaign::Campaign::load(&state).await?.donate_url.is_empty()
    {
        return Err(invalid("This message has a Donate button, but there is no donate page yet. Add your ActBlue page in Settings, Campaign, or remove the button."));
    }
    let rules: RuleSet = serde_json::from_value(cur["audience"].clone()).unwrap_or_default();
    let ch = cur["channel_id"].as_str().map(String::from);
    let pv = state.db.call(move |c| preview_of(c, &rules, ch.as_deref(), 0, false)).await?;
    if pv["total"].as_i64().unwrap_or(0) == 0 {
        return Err(invalid("Nobody matches this audience yet. Change who gets it and try again."));
    }
    let name = cur["name"].as_str().unwrap_or("").to_string();
    let need_yes: bool = state.settings.get_or(APPROVAL_SETTING, true).await?;
    if need_yes {
        let when_text = when.clone();
        let preview = json!({
            "kind": "broadcast",
            "name": name,
            "audience": cur["audience_text"],
            "total": pv["total"],
            "can_message_now": pv["can_message_now"],
            "cannot": pv["cannot"],
            "message": cur["preview"],
            "content": cur["content"],
            "flow_name": cur["flow_name"],
            "channel": cur["channel_name"],
            "scheduled_at": when_text,
        });
        let summary = format!(
            "{} people can get it now, out of {} in the audience. {}",
            pv["can_message_now"], pv["total"], cur["audience_text"].as_str().unwrap_or("")
        );
        let aid = approvals::request(
            &state,
            approvals::NewApproval {
                kind: "broadcast".into(),
                title: format!("Send the broadcast \"{name}\""),
                summary: Some(summary),
                preview,
                ref_type: Some("broadcast".into()),
                ref_id: Some(id.clone()),
                requested_by: Some(user.id.clone()),
                for_role: None,
                on_approve_job: Some("broadcasts.approved".into()),
                on_decline_job: Some("broadcasts.declined".into()),
                job_payload: json!({ "id": id }),
            },
        )
        .await?;
        let (i, a) = (id.clone(), aid.clone());
        state
            .db
            .call(move |c| {
                c.execute(
                    "UPDATE bc_broadcasts SET status = 'needs_approval', approval_id = ?2, scheduled_at = ?3, updated_at = ?4 WHERE id = ?1",
                    params![i, a, when, time::now()],
                )?;
                Ok(())
            })
            .await?;
        audit::log(&state, Some(&user), "broadcasts.broadcast.approval_requested", &format!("{} asked for a yes to send the broadcast {}", user.first_name(), name), Some(("broadcast", &id)), json!({ "approval_id": aid })).await?;
        state.bus.publish("broadcasts.broadcast.changed", json!({ "id": id, "status": "needs_approval" }));
    } else {
        let i = id.clone();
        let w = when.clone();
        state
            .db
            .call(move |c| {
                c.execute("UPDATE bc_broadcasts SET scheduled_at = ?2, updated_at = ?3 WHERE id = ?1", params![i, w, time::now()])?;
                Ok(())
            })
            .await?;
        crate::send::schedule(&state, &id).await?;
        let what = if when.is_some() { "scheduled" } else { "started sending" };
        audit::log(&state, Some(&user), "broadcasts.broadcast.sent", &format!("{} {what} the broadcast {}", user.first_name(), name), Some(("broadcast", &id)), json!({})).await?;
    }
    let i = id.clone();
    Ok(Json(state.db.call(move |c| load(c, &i)).await?))
}

#[derive(Deserialize)]
pub struct DecideIn {
    decision: String,
    #[serde(default)]
    note: Option<String>,
}

/// `POST /api/broadcasts/{id}/decide` with `{ decision: "approve" | "decline", note }`: the yes or no, from here.
pub async fn decide(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<DecideIn>,
) -> Result<Json<Value>> {
    user.need(Perm::Approve)?;
    let i = id.clone();
    let cur = state.db.call(move |c| load(c, &i)).await?;
    let Some(aid) = cur["approval_id"].as_str().filter(|_| cur["status"] == "needs_approval") else {
        return Err(conflict("This broadcast is not waiting for a yes."));
    };
    let note = b.note.map(|n| n.chars().take(500).collect::<String>());
    approvals::decide(&state, aid, &user, &b.decision, note).await?;
    // The decision queues broadcasts.approved or broadcasts.declined; the worker runs it within moments.
    let i = id.clone();
    Ok(Json(state.db.call(move |c| load(c, &i)).await?))
}

/// `POST /api/broadcasts/{id}/cancel`: stop a scheduled one (or one waiting for a yes), or stop one that is sending.
pub async fn cancel(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let i = id.clone();
    let cur = state.db.call(move |c| load(c, &i)).await?;
    let status = cur["status"].as_str().unwrap_or("").to_string();
    if !matches!(status.as_str(), "scheduled" | "needs_approval" | "sending") {
        return Err(conflict("Only a scheduled broadcast, one waiting for a yes, or one that is sending can be stopped."));
    }
    if let Some(a) = cur["approval_id"].as_str().filter(|_| status == "needs_approval") {
        approvals::cancel(&state, a).await?;
    }
    state.jobs.cancel_key(&format!("broadcasts.start:{id}")).await?;
    let (i, who) = (id.clone(), user.first_name().to_string());
    state
        .db
        .call(move |c| {
            let now = time::now();
            c.execute("UPDATE bc_broadcasts SET status = 'cancelled', finished_at = CASE WHEN started_at IS NULL THEN NULL ELSE ?2 END, updated_at = ?2 WHERE id = ?1", params![i, now])?;
            c.execute(
                "UPDATE bc_recipients SET status = 'skipped', reason = ?2, at = ?3 WHERE broadcast_id = ?1 AND status = 'pending'",
                params![i, format!("{who} stopped the broadcast before it reached them."), now],
            )?;
            if let Some(s) = crate::send::compute_stats(c, &i)? {
                c.execute("UPDATE bc_broadcasts SET stats_json = ?2 WHERE id = ?1", params![i, s.to_string()])?;
            }
            Ok(())
        })
        .await?;
    let name = cur["name"].as_str().unwrap_or("").to_string();
    let verb = if status == "sending" { "stopped sending" } else { "cancelled" };
    audit::log(&state, Some(&user), "broadcasts.broadcast.cancelled", &format!("{} {verb} the broadcast {}", user.first_name(), name), Some(("broadcast", &id)), json!({})).await?;
    state.bus.publish("broadcasts.broadcast.changed", json!({ "id": id, "status": "cancelled" }));
    let i = id.clone();
    Ok(Json(state.db.call(move |c| load(c, &i)).await?))
}

#[derive(Deserialize)]
pub struct RecipientsQ {
    status: Option<String>,
    limit: Option<i64>,
    cursor: Option<i64>,
}

/// `GET /api/broadcasts/{id}/recipients?status&limit&cursor`: each person's result and reason.
pub async fn recipients(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Query(q): Query<RecipientsQ>,
) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let show = user.can(Perm::ViewDonors);
    let limit = util::limit(q.limit, 50, 200);
    let offset = q.cursor.unwrap_or(0).max(0);
    let status = q.status.filter(|s| !s.is_empty() && s != "all");
    let (items, total) = state
        .db
        .call(move |c| {
            let total: i64 = db::one(
                c,
                "SELECT COUNT(*) FROM bc_recipients WHERE broadcast_id = ?1 AND (?2 IS NULL OR status = ?2)",
                params![id, status],
            )?;
            let mut st = c.prepare(
                "SELECT r.status, r.reason, r.at, r.message_id, m.status AS msg_status, c.*
                 FROM bc_recipients r JOIN msg_contacts c ON c.id = r.contact_id
                 LEFT JOIN msg_messages m ON m.id = r.message_id
                 WHERE r.broadcast_id = ?1 AND (?2 IS NULL OR r.status = ?2)
                 ORDER BY COALESCE(r.at, '') DESC, c.id LIMIT ?3 OFFSET ?4",
            )?;
            let rows = st
                .query_map(params![id, status, limit, offset], |r| {
                    let contact = Contact::from_row(r)?;
                    let mut j = person_json(&contact, show);
                    j["status"] = json!(r.get::<_, String>("status")?);
                    j["reason"] = json!(r.get::<_, Option<String>>("reason")?);
                    j["at"] = json!(r.get::<_, Option<String>>("at")?);
                    j["message_status"] = json!(r.get::<_, Option<String>>("msg_status")?);
                    Ok(j)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok((rows, total))
        })
        .await?;
    let next = (offset + limit < total).then(|| (offset + limit).to_string());
    Ok(Json(json!({ "items": items, "next": next, "total": total })))
}

/// `GET /api/broadcasts/settings`
pub async fn get_settings(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let approval: bool = state.settings.get_or(APPROVAL_SETTING, true).await?;
    let per_minute: i64 = state.settings.get_or("broadcasts.per_minute", 60).await?;
    Ok(Json(json!({ "broadcast_approval": approval, "per_minute": per_minute, "can_change": user.can(Perm::ManageSettings) })))
}

#[derive(Deserialize)]
pub struct SettingsIn {
    broadcast_approval: Option<bool>,
}

/// `PATCH /api/broadcasts/settings` with `{ broadcast_approval }` (owners and admins).
pub async fn set_settings(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<SettingsIn>) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    if let Some(a) = b.broadcast_approval {
        state.settings.set(APPROVAL_SETTING, &a, Some(&user.id)).await?;
        let what = if a { "turned on" } else { "turned off" };
        audit::log(&state, Some(&user), "broadcasts.settings.changed", &format!("{} {what} the yes needed before a broadcast goes out", user.first_name()), None, json!({})).await?;
    }
    get_settings(State(state), AuthUser(user)).await
}
