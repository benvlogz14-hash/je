//! Sequences: a list of steps, each sent a while after the one before (or at a set time of day). People are
//! subscribed by a flow action, from their page, or here. The `sequences.tick` job (every minute) sends the steps that
//! are due, only inside Meta's 24 hour window; outside it the step is skipped and the reason recorded in
//! `bc_seq_deliveries`. People who opt out are taken out of every sequence.

use chrono::{DateTime, Duration as CDuration, NaiveTime, Utc};
use chrono_tz::Tz;
use hq_core::messaging::{Content, OutMessage, Origin, SendStatus};
use hq_core::prelude::*;

use crate::util::{self, blocked_reason, check_content, person_json, LinkSource};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Step {
    #[serde(default)]
    pub id: String,
    /// Hours after the previous step (or after joining, for the first step).
    #[serde(default)]
    pub wait_hours: f64,
    /// Optional `HH:MM` in the campaign's zone: the step goes at the next such time after the wait.
    #[serde(default)]
    pub send_at: Option<String>,
    #[serde(default)]
    pub content: Option<Content>,
    #[serde(default)]
    pub flow_id: Option<String>,
}

pub fn register(r: &mut JobRegistry) {
    r.on("sequences.tick", |state: AppState, _job: Job| async move { tick(&state, time::now_utc()).await });
    r.every("sequences.tick", Duration::from_secs(60));
}

fn parse_hhmm(s: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(s.trim(), "%H:%M").ok()
}

/// When a step is due: `wait_hours` after `prev`, moved to the next `send_at` time of day when one is set.
pub fn due_at(prev: DateTime<Utc>, step: &Step, tz: Tz) -> DateTime<Utc> {
    let t = prev + CDuration::seconds((step.wait_hours.max(0.0) * 3600.0) as i64);
    match step.send_at.as_deref().and_then(parse_hhmm) {
        None => t,
        Some(hm) => {
            let d = t.with_timezone(&tz).date_naive();
            let cand = time::local_to_utc(d, hm, tz);
            if cand >= t {
                cand
            } else {
                time::local_to_utc(d.succ_opt().unwrap_or(d), hm, tz)
            }
        }
    }
}

fn clean_steps(steps: Vec<Step>, c: &Connection) -> Result<Vec<Step>> {
    if steps.len() > 30 {
        return Err(invalid("A sequence can have up to 30 steps."));
    }
    let mut out = Vec::new();
    for (k, mut s) in steps.into_iter().enumerate() {
        if s.id.trim().is_empty() || s.id.len() > 40 {
            s.id = format!("s{}", k + 1);
        }
        if !(0.0..=24.0 * 365.0).contains(&s.wait_hours) {
            return Err(invalid("Each wait must be between 0 hours and a year."));
        }
        if let Some(t) = s.send_at.as_deref().filter(|t| !t.trim().is_empty()) {
            if parse_hhmm(t).is_none() {
                return Err(invalid("Please use a time like 09:30 for the time of day."));
            }
        } else {
            s.send_at = None;
        }
        s.flow_id = s.flow_id.filter(|f| !f.trim().is_empty());
        match (&s.content, &s.flow_id) {
            (Some(ct), _) => {
                check_content(ct).map_err(|e| invalid(format!("Step {}: {}", k + 1, e.reason())))?;
                s.flow_id = None;
            }
            (None, Some(f)) => {
                let n: i64 = db::one(c, "SELECT COUNT(*) FROM flow_flows WHERE id = ?1", [f])?;
                if n == 0 {
                    return Err(invalid(format!("Step {}: that flow is not there any more.", k + 1)));
                }
            }
            (None, None) => return Err(invalid(format!("Step {} needs a message or a flow.", k + 1))),
        }
        out.push(s);
    }
    Ok(out)
}

fn decorate(c: &Connection, mut v: Value) -> Result<Value> {
    let id = v["id"].as_str().unwrap_or("").to_string();
    let counts = db::row(
        c,
        "SELECT COALESCE(SUM(status = 'active'), 0) AS active, COALESCE(SUM(status = 'done'), 0) AS done,
                COALESCE(SUM(status = 'stopped'), 0) AS stopped FROM seq_subscriptions WHERE sequence_id = ?1",
        [&id],
    )?
    .unwrap_or_else(|| json!({}));
    let since = time::fmt(time::now_utc() - CDuration::days(7));
    let sent_7d: i64 = db::one(c, "SELECT COUNT(*) FROM bc_seq_deliveries WHERE sequence_id = ?1 AND status = 'sent' AND at >= ?2", params![id, since])?;
    let skipped_7d: i64 = db::one(c, "SELECT COUNT(*) FROM bc_seq_deliveries WHERE sequence_id = ?1 AND status <> 'sent' AND at >= ?2", params![id, since])?;
    v["active"] = counts["active"].clone();
    v["done"] = counts["done"].clone();
    v["stopped"] = counts["stopped"].clone();
    v["sent_7d"] = json!(sent_7d);
    v["skipped_7d"] = json!(skipped_7d);
    v["step_count"] = json!(v["steps"].as_array().map(|a| a.len()).unwrap_or(0));
    Ok(v)
}

fn load(c: &Connection, id: &str) -> Result<Value> {
    let v = db::row(
        c,
        "SELECT s.id, s.name, s.status, s.steps_json, s.created_by, u.name AS created_by_name, s.created_at, s.updated_at
         FROM seq_sequences s LEFT JOIN users u ON u.id = s.created_by WHERE s.id = ?1",
        [id],
    )?
    .ok_or_else(|| not_found("sequence"))?;
    decorate(c, v)
}

/// `GET /api/broadcasts/sequences`
pub async fn list(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let items = state
        .db
        .call(|c| {
            let rows = db::rows(
                c,
                "SELECT s.id, s.name, s.status, s.steps_json, s.created_at, s.updated_at FROM seq_sequences s
                 WHERE s.status <> 'archived' ORDER BY CASE s.status WHEN 'live' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, s.updated_at DESC",
                [],
            )?;
            rows.into_iter().map(|r| decorate(c, r)).collect::<Result<Vec<_>>>()
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

#[derive(Deserialize)]
pub struct SeqIn {
    name: Option<String>,
    #[serde(default)]
    steps: Option<Vec<Step>>,
    #[serde(default)]
    status: Option<String>,
}

fn clean_name(n: &str) -> Result<String> {
    let t = n.trim();
    if t.is_empty() {
        return Err(invalid("Please give the sequence a name."));
    }
    Ok(t.chars().take(120).collect())
}

/// `POST /api/broadcasts/sequences` with `{ name, steps }`
pub async fn create(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<SeqIn>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let name = clean_name(b.name.as_deref().unwrap_or(""))?;
    let steps = b.steps.unwrap_or_default();
    let id = ids::new_id("seq");
    let (i, n, by) = (id.clone(), name.clone(), user.id.clone());
    state
        .db
        .call(move |c| {
            let steps = clean_steps(steps, c)?;
            let now = time::now();
            c.execute(
                "INSERT INTO seq_sequences (id, name, status, steps_json, created_by, created_at, updated_at) VALUES (?1, ?2, 'draft', ?3, ?4, ?5, ?5)",
                params![i, n, db::json_text(&steps)?, by, now],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "broadcasts.sequence.created", &format!("{} made a sequence: {}", user.first_name(), name), Some(("sequence", &id)), json!({})).await?;
    state.bus.publish("broadcasts.sequence.changed", json!({ "id": id }));
    Ok(Json(state.db.call(move |c| load(c, &id)).await?))
}

/// `GET /api/broadcasts/sequences/{id}`: the sequence with per-step numbers.
pub async fn detail(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let v = state
        .db
        .call(move |c| {
            let mut v = load(c, &id)?;
            let per = db::rows(
                c,
                "SELECT step, status, COUNT(*) AS n FROM bc_seq_deliveries WHERE sequence_id = ?1 GROUP BY step, status",
                [&id],
            )?;
            let waiting = db::rows(c, "SELECT step, COUNT(*) AS n FROM seq_subscriptions WHERE sequence_id = ?1 AND status = 'active' GROUP BY step", [&id])?;
            let reasons = db::rows(
                c,
                "SELECT reason, COUNT(*) AS n FROM bc_seq_deliveries WHERE sequence_id = ?1 AND status <> 'sent' GROUP BY reason ORDER BY n DESC LIMIT 8",
                [&id],
            )?;
            v["step_stats"] = json!(per);
            v["waiting"] = json!(waiting);
            v["skip_reasons"] = json!(reasons);
            Ok(v)
        })
        .await?;
    Ok(Json(v))
}

/// `PATCH /api/broadcasts/sequences/{id}` with `{ name, steps, status: draft|live|paused|archived }`
pub async fn update(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<SeqIn>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let name = b.name.as_deref().map(clean_name).transpose()?;
    if let Some(s) = &b.status {
        if !matches!(s.as_str(), "draft" | "live" | "paused" | "archived") {
            return Err(invalid("A sequence is a draft, live, paused or archived."));
        }
    }
    let (i, st, steps) = (id.clone(), b.status.clone(), b.steps);
    let name2 = name.clone();
    let cur_name = state
        .db
        .call(move |c| {
            let cur = load(c, &i)?;
            let steps_json = match steps {
                Some(s) => db::json_text(&clean_steps(s, c)?)?,
                None => cur["steps"].to_string(),
            };
            if st.as_deref() == Some("live") && serde_json::from_str::<Vec<Step>>(&steps_json).map(|v| v.is_empty()).unwrap_or(true) {
                return Err(invalid("Add at least one step before turning the sequence on."));
            }
            c.execute(
                "UPDATE seq_sequences SET name = COALESCE(?2, name), status = COALESCE(?3, status), steps_json = ?4, updated_at = ?5 WHERE id = ?1",
                params![i, name2, st, steps_json, time::now()],
            )?;
            Ok(name2.unwrap_or_else(|| cur["name"].as_str().unwrap_or("").to_string()))
        })
        .await?;
    let what = match b.status.as_deref() {
        Some("live") => "turned on",
        Some("paused") => "paused",
        Some("archived") => "archived",
        _ => "edited",
    };
    audit::log(&state, Some(&user), "broadcasts.sequence.updated", &format!("{} {what} the sequence {}", user.first_name(), cur_name), Some(("sequence", &id)), json!({})).await?;
    state.bus.publish("broadcasts.sequence.changed", json!({ "id": id }));
    Ok(Json(state.db.call(move |c| load(c, &id)).await?))
}

/// `DELETE /api/broadcasts/sequences/{id}`: archives it when anyone ever joined (to keep its history), else deletes.
pub async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let i = id.clone();
    let name = state
        .db
        .call(move |c| {
            let cur = load(c, &i)?;
            let n: i64 = db::one(c, "SELECT COUNT(*) FROM seq_subscriptions WHERE sequence_id = ?1", [&i])?;
            if n > 0 {
                c.execute("UPDATE seq_sequences SET status = 'archived', updated_at = ?2 WHERE id = ?1", params![i, time::now()])?;
                c.execute("UPDATE seq_subscriptions SET status = 'stopped' WHERE sequence_id = ?1 AND status = 'active'", [&i])?;
            } else {
                c.execute("DELETE FROM seq_sequences WHERE id = ?1", [&i])?;
            }
            Ok(cur["name"].as_str().unwrap_or("").to_string())
        })
        .await?;
    audit::log(&state, Some(&user), "broadcasts.sequence.deleted", &format!("{} removed the sequence {}", user.first_name(), name), Some(("sequence", &id)), json!({})).await?;
    state.bus.publish("broadcasts.sequence.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct SubsQ {
    status: Option<String>,
    limit: Option<i64>,
}

/// `GET /api/broadcasts/sequences/{id}/subscribers?status`
pub async fn subscribers(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Query(q): Query<SubsQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let show = user.can(Perm::ViewDonors);
    let limit = util::limit(q.limit, 100, 500);
    let status = q.status.filter(|s| !s.is_empty() && s != "all");
    let items = state
        .db
        .call(move |c| {
            let mut st = c.prepare(
                "SELECT s.step AS sub_step, s.next_at AS sub_next, s.status AS sub_status, s.started_at AS sub_started, c.*
                 FROM seq_subscriptions s JOIN msg_contacts c ON c.id = s.contact_id
                 WHERE s.sequence_id = ?1 AND (?2 IS NULL OR s.status = ?2) ORDER BY s.started_at DESC LIMIT ?3",
            )?;
            let rows = st
                .query_map(params![id, status, limit], |r| {
                    let ct = hq_core::contacts::Contact::from_row(r)?;
                    let mut j = person_json(&ct, show);
                    j["step"] = json!(r.get::<_, i64>("sub_step")?);
                    j["next_at"] = json!(r.get::<_, Option<String>>("sub_next")?);
                    j["status"] = json!(r.get::<_, String>("sub_status")?);
                    j["started_at"] = json!(r.get::<_, String>("sub_started")?);
                    Ok(j)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

#[derive(Deserialize)]
pub struct ContactIn {
    contact_id: String,
}

/// Subscribes a person (again from the start if they were in it before). Used by the route and by tests.
pub async fn subscribe_contact(state: &AppState, seq_id: &str, contact_id: &str) -> Result<()> {
    let (s, c2) = (seq_id.to_string(), contact_id.to_string());
    let tz = time::tz(state);
    state
        .db
        .call(move |c| {
            let row: Option<(String, String)> = c
                .query_row("SELECT status, steps_json FROM seq_sequences WHERE id = ?1", [&s], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            let Some((status, steps)) = row else { return Err(not_found("sequence")) };
            if status == "archived" {
                return Err(invalid("That sequence was removed."));
            }
            let ct = hq_core::contacts::get(c, &c2)?.ok_or_else(|| not_found("person"))?;
            if ct.opted_out_at.is_some() {
                return Err(invalid("They asked us to stop messaging them, so they cannot join a sequence."));
            }
            let steps: Vec<Step> = serde_json::from_str(&steps).unwrap_or_default();
            let now = time::now_utc();
            let next = steps.first().map(|st| time::fmt(due_at(now, st, tz)));
            c.execute(
                "INSERT INTO seq_subscriptions (id, sequence_id, contact_id, step, next_at, status, started_at)
                 VALUES (?1, ?2, ?3, 0, ?4, 'active', ?5)
                 ON CONFLICT(sequence_id, contact_id) DO UPDATE SET step = 0, next_at = excluded.next_at, status = 'active', started_at = excluded.started_at",
                params![ids::new_id("sqs"), s, c2, next, time::fmt(now)],
            )?;
            Ok(())
        })
        .await
}

/// `POST /api/broadcasts/sequences/{id}/subscribe` with `{ contact_id }`
pub async fn subscribe(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<ContactIn>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    subscribe_contact(&state, &id, &b.contact_id).await?;
    let (i, cid) = (id.clone(), b.contact_id.clone());
    let (sname, pname) = state
        .db
        .call(move |c| {
            let s: String = db::one(c, "SELECT name FROM seq_sequences WHERE id = ?1", [&i])?;
            let p = hq_core::contacts::get(c, &cid)?.map(|p| p.display_name()).unwrap_or_default();
            Ok((s, p))
        })
        .await?;
    audit::log(&state, Some(&user), "broadcasts.sequence.subscribed", &format!("{} added {} to the sequence {}", user.first_name(), pname, sname), Some(("contact", &b.contact_id)), json!({ "sequence_id": id })).await?;
    state.bus.publish("broadcasts.sequence.changed", json!({ "id": id }));
    state.bus.publish("inbox.conversation.changed", json!({ "id": b.contact_id }));
    Ok(Json(json!({ "ok": true })))
}

/// `POST /api/broadcasts/sequences/{id}/unsubscribe` with `{ contact_id }`
pub async fn unsubscribe(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<ContactIn>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let (i, cid) = (id.clone(), b.contact_id.clone());
    let n = state
        .db
        .call(move |c| Ok(c.execute("UPDATE seq_subscriptions SET status = 'stopped', next_at = NULL WHERE sequence_id = ?1 AND contact_id = ?2 AND status = 'active'", params![i, cid])?))
        .await?;
    if n == 0 {
        return Err(invalid("They are not in this sequence."));
    }
    audit::log(&state, Some(&user), "broadcasts.sequence.unsubscribed", &format!("{} took someone out of a sequence", user.first_name()), Some(("contact", &b.contact_id)), json!({ "sequence_id": id })).await?;
    state.bus.publish("broadcasts.sequence.changed", json!({ "id": id }));
    state.bus.publish("inbox.conversation.changed", json!({ "id": b.contact_id }));
    Ok(Json(json!({ "ok": true })))
}

/// `GET /api/broadcasts/sequences/for-contact/{contact_id}`: the sequences this person is in (for their page).
pub async fn for_contact(State(state): State<AppState>, AuthUser(user): AuthUser, Path(contact_id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let items = state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT q.id, q.name, q.status AS sequence_status, s.step, s.next_at, s.status, s.started_at,
                        json_array_length(q.steps_json) AS step_count
                 FROM seq_subscriptions s JOIN seq_sequences q ON q.id = s.sequence_id
                 WHERE s.contact_id = ?1 ORDER BY s.started_at DESC",
                [contact_id],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

struct Due {
    sub_id: String,
    seq_id: String,
    contact_id: String,
    step: i64,
    next_at: Option<String>,
    started_at: String,
    steps: Vec<Step>,
}

/// Sends what is due. Safe to run twice: each step is claimed (the step number moves on) before it is sent.
pub async fn tick(state: &AppState, now: DateTime<Utc>) -> Result<()> {
    let tz = time::tz(state);
    let now_s = time::fmt(now);
    let due: Vec<Due> = state
        .db
        .call(move |c| {
            // Anyone who opted out or blocked us leaves every sequence.
            c.execute(
                "UPDATE seq_subscriptions SET status = 'stopped', next_at = NULL WHERE status = 'active' AND contact_id IN (
                   SELECT id FROM msg_contacts WHERE opted_out_at IS NOT NULL OR blocked_at IS NOT NULL)",
                [],
            )?;
            let mut st = c.prepare(
                "SELECT s.id, s.sequence_id, s.contact_id, s.step, s.next_at, s.started_at, q.steps_json
                 FROM seq_subscriptions s JOIN seq_sequences q ON q.id = s.sequence_id
                 WHERE s.status = 'active' AND q.status = 'live' AND (s.next_at IS NULL OR s.next_at <= ?1)
                 ORDER BY s.next_at LIMIT 200",
            )?;
            let v = st
                .query_map([&now_s], |r| {
                    let steps: String = r.get(6)?;
                    Ok(Due {
                        sub_id: r.get(0)?,
                        seq_id: r.get(1)?,
                        contact_id: r.get(2)?,
                        step: r.get(3)?,
                        next_at: r.get(4)?,
                        started_at: r.get(5)?,
                        steps: serde_json::from_str(&steps).unwrap_or_default(),
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(v)
        })
        .await?;
    if due.is_empty() {
        return Ok(());
    }
    let campaign = Campaign::load(state).await?;
    let mut changed = std::collections::BTreeSet::new();
    for d in due {
        let k = d.step.max(0) as usize;
        let Some(step) = d.steps.get(k).cloned() else {
            let sid = d.sub_id.clone();
            state.db.call(move |c| Ok(db::exec(c, "UPDATE seq_subscriptions SET status = 'done', next_at = NULL WHERE id = ?1", [&sid])?)).await?;
            changed.insert(d.seq_id.clone());
            continue;
        };
        if d.next_at.is_none() {
            // Joined by a flow without a time yet: work out when the first due step is.
            let start = time::parse(&d.started_at).unwrap_or(now);
            let at = due_at(start, &step, tz);
            let (sid, at_s) = (d.sub_id.clone(), time::fmt(at));
            state.db.call(move |c| Ok(db::exec(c, "UPDATE seq_subscriptions SET next_at = ?2 WHERE id = ?1 AND next_at IS NULL", params![sid, at_s])?)).await?;
            if at > now {
                continue;
            }
        }
        // Claim the step: move on first, so a second run never sends it twice.
        let next = d.steps.get(k + 1).map(|s| time::fmt(due_at(now, s, tz)));
        let (sid, old) = (d.sub_id.clone(), d.step);
        let claimed = state
            .db
            .call(move |c| {
                Ok(c.execute(
                    "UPDATE seq_subscriptions SET step = step + 1, next_at = ?3, status = CASE WHEN ?3 IS NULL THEN 'done' ELSE 'active' END
                     WHERE id = ?1 AND step = ?2 AND status = 'active'",
                    params![sid, old, next],
                )?)
            })
            .await?;
        if claimed == 0 {
            continue;
        }
        changed.insert(d.seq_id.clone());
        let cid = d.contact_id.clone();
        let contact = state.db.call(move |c| hq_core::contacts::get(c, &cid)).await?;
        let (status, reason, message_id) = match contact {
            None => ("skipped", Some("This person is no longer in Campaign HQ.".to_string()), None),
            Some(p) => match blocked_reason(&p, now) {
                Some(r) => ("skipped", Some(r), None),
                None => match send_step(state, &step, &p, &d.seq_id, &campaign).await {
                    Ok(x) => x,
                    Err(e) => ("failed", Some(e.reason()), None),
                },
            },
        };
        let (sid, seq, cid, step_id) = (d.sub_id.clone(), d.seq_id.clone(), d.contact_id.clone(), step.id.clone());
        state
            .db
            .call(move |c| {
                c.execute(
                    "INSERT INTO bc_seq_deliveries (id, subscription_id, sequence_id, contact_id, step, step_id, status, reason, message_id, at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![ids::new_id("sqd"), sid, seq, cid, old, step_id, status, reason, message_id, time::now()],
                )?;
                Ok(())
            })
            .await?;
    }
    for id in changed {
        state.bus.publish("broadcasts.sequence.changed", json!({ "id": id }));
    }
    Ok(())
}

async fn send_step(
    state: &AppState,
    step: &Step,
    p: &hq_core::contacts::Contact,
    seq_id: &str,
    campaign: &Campaign,
) -> Result<(&'static str, Option<String>, Option<String>)> {
    if let Some(flow) = &step.flow_id {
        let Some(flows) = state.services.flows() else {
            return Ok(("failed", Some("Flows are not running yet, so the flow could not start.".into()), None));
        };
        flows.start(state, flow, &p.id, "sequence step").await?;
        return Ok(("sent", None, None));
    }
    let Some(content) = &step.content else {
        return Ok(("failed", Some("This step has no message.".into()), None));
    };
    let sender = state.services.sender()?;
    let src = LinkSource { source_type: "sequence", source_id: seq_id.to_string(), refcode: Some("dm_sequence".into()), by: None };
    let personal = util::personalize(state, content, p, &src, &campaign.candidate_name, &campaign.name).await?;
    let out = sender
        .send(
            state,
            OutMessage {
                contact_id: p.id.clone(),
                content: personal,
                origin: Origin::Sequence { id: seq_id.to_string() },
                human_agent: false,
                reply_to_comment: None,
                typing_seconds: None,
            },
        )
        .await?;
    Ok(match out.status {
        SendStatus::Sent => ("sent", None, Some(out.message_id)),
        SendStatus::Blocked { reason } => ("blocked", Some(reason), Some(out.message_id)),
        SendStatus::Failed { reason } => ("failed", Some(reason), Some(out.message_id)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn due_times() {
        let tz: Tz = "America/New_York".parse().unwrap();
        let prev = time::parse("2026-12-20T15:00:00Z").unwrap(); // 10:00 in New York
        let s = Step { id: "s1".into(), wait_hours: 2.0, send_at: None, content: None, flow_id: None };
        assert_eq!(time::fmt(due_at(prev, &s, tz)), "2026-12-20T17:00:00Z");
        let s = Step { send_at: Some("09:00".into()), ..s };
        // 12:00 local after the wait, so the next 9 am is tomorrow.
        assert_eq!(time::fmt(due_at(prev, &s, tz)), "2026-12-21T14:00:00Z");
        let s = Step { wait_hours: 0.0, send_at: Some("18:30".into()), ..s };
        assert_eq!(time::fmt(due_at(prev, &s, tz)), "2026-12-20T23:30:00Z");
    }
}
