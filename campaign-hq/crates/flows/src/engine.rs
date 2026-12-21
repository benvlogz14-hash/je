//! Runs: one person moving through one flow. Starting, stepping through nodes, waiting (as jobs, so waits survive a
//! restart), taps, answers, the AI step, handoff, and the per-step events the numbers are counted from.

use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::sync::{Arc, Mutex, OnceLock};

use chrono::{DateTime, Datelike, Duration as CDuration, NaiveTime, Utc};
use hq_core::chrono_tz::Tz;
use hq_core::contacts::Contact;
use hq_core::messaging::{Button, Card, Content, OutMessage, Origin, QuickReply, SendStatus};
use hq_core::prelude::*;
use hq_core::services::{AiMessage, AiRequest, AiTier};

use crate::graph::*;

/// How long a handoff pauses automation for the person (until a teammate closes it sooner).
pub const HANDOFF_PAUSE_DAYS: i64 = 7;
const MAX_STEPS: usize = 60;
const MAX_DEPTH: i64 = 5;

// ----- one person at a time ----------------------------------------------------------------------------------------

fn locks() -> &'static Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>> {
    static L: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Everything that changes a person's runs holds their lock, so two messages arriving together cannot both move
/// the same run.
pub async fn lock_contact(contact_id: &str) -> tokio::sync::OwnedMutexGuard<()> {
    let m = {
        let mut map = locks().lock().unwrap();
        if map.len() > 5000 {
            map.retain(|_, v| Arc::strong_count(v) > 1);
        }
        map.entry(contact_id.to_string()).or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))).clone()
    };
    m.lock_owned().await
}

// ----- runs in the database ----------------------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize)]
pub struct Run {
    pub id: String,
    pub flow_id: String,
    pub flow_version: i64,
    pub contact_id: String,
    pub trigger_id: Option<String>,
    pub trigger_kind: Option<String>,
    pub status: String,
    pub node_id: Option<String>,
    pub waiting_for: Option<String>,
    pub wait_until: Option<String>,
    pub vars: Value,
    pub comment_id: Option<String>,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub end_reason: Option<String>,
}

impl Run {
    fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Run> {
        let vars: String = r.get("vars_json")?;
        Ok(Run {
            id: r.get("id")?,
            flow_id: r.get("flow_id")?,
            flow_version: r.get("flow_version")?,
            contact_id: r.get("contact_id")?,
            trigger_id: r.get("trigger_id")?,
            trigger_kind: r.get("trigger_kind")?,
            status: r.get("status")?,
            node_id: r.get("node_id")?,
            waiting_for: r.get("waiting_for")?,
            wait_until: r.get("wait_until")?,
            vars: serde_json::from_str(&vars).unwrap_or_else(|_| json!({})),
            comment_id: r.get("comment_id")?,
            started_at: r.get("started_at")?,
            ended_at: r.get("ended_at")?,
            end_reason: r.get("end_reason")?,
        })
    }
    pub fn is_live(&self) -> bool {
        matches!(self.status.as_str(), "active" | "waiting")
    }
    fn var_i(&self, k: &str) -> i64 {
        self.vars.get(k).and_then(|v| v.as_i64()).unwrap_or(0)
    }
    fn set_var(&mut self, k: &str, v: Value) {
        if !self.vars.is_object() {
            self.vars = json!({});
        }
        self.vars[k] = v;
    }
    fn del_var(&mut self, k: &str) {
        if let Some(o) = self.vars.as_object_mut() {
            o.remove(k);
        }
    }
    pub fn is_test(&self) -> bool {
        self.flow_version < 0
    }
}

pub fn load_run(c: &Connection, id: &str) -> Result<Option<Run>> {
    Ok(c.query_row("SELECT * FROM flow_runs WHERE id = ?1", [id], Run::from_row).optional()?)
}

pub fn save_run(c: &Connection, r: &Run) -> Result<()> {
    c.execute(
        "UPDATE flow_runs SET status = ?2, node_id = ?3, waiting_for = ?4, wait_until = ?5, vars_json = ?6,
           updated_at = ?7, ended_at = ?8, end_reason = ?9 WHERE id = ?1",
        params![
            r.id,
            r.status,
            r.node_id,
            r.waiting_for,
            r.wait_until,
            serde_json::to_string(&r.vars)?,
            time::now(),
            r.ended_at,
            r.end_reason
        ],
    )?;
    Ok(())
}

/// One line in `flow_events`: the numbers per step are counted from these.
pub fn event(c: &Connection, r: &Run, node: Option<&str>, kind: &str, detail: Value) -> Result<()> {
    c.execute(
        "INSERT INTO flow_events (id, run_id, flow_id, flow_version, node_id, contact_id, kind, detail_json, at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            ids::new_id("fev"),
            r.id,
            r.flow_id,
            r.flow_version,
            node,
            r.contact_id,
            kind,
            if detail.is_null() { None } else { Some(serde_json::to_string(&detail)?) },
            time::now()
        ],
    )?;
    Ok(())
}

pub fn load_graph(c: &Connection, flow_id: &str, version: i64) -> Result<Option<Graph>> {
    let raw: Option<String> = c
        .query_row(
            "SELECT graph_json FROM flows_versions WHERE flow_id = ?1 AND version = ?2",
            params![flow_id, version],
            |r| r.get(0),
        )
        .optional()?;
    // Flows published outside the builder (the sample campaign, growth tools) may have no saved version row yet: the
    // flow's own published graph is that version.
    let raw = match raw {
        Some(r) => Some(r),
        None => c
            .query_row(
                "SELECT published_json FROM flow_flows WHERE id = ?1 AND version = ?2",
                params![flow_id, version],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten(),
    };
    Ok(raw.and_then(|s| serde_json::from_str(&s).ok()))
}

fn random_unit() -> f64 {
    let mut h = RandomState::new().build_hasher();
    h.write_u64(time::now_utc().timestamp_nanos_opt().unwrap_or(0) as u64);
    (h.finish() >> 11) as f64 / (1u64 << 53) as f64
}

/// Picks the next of `n` variants for `key`, never the same one twice in a row (when there are two or more).
pub fn pick_variant(c: &Connection, key: &str, n: usize) -> Result<usize> {
    if n <= 1 {
        return Ok(0);
    }
    let last: Option<i64> = c
        .query_row("SELECT last_variant FROM flows_trigger_state WHERE trigger_id = ?1", [key], |r| r.get(0))
        .optional()?
        .flatten();
    let mut pick = (random_unit() * n as f64) as usize % n;
    if Some(pick as i64) == last {
        pick = (pick + 1 + (random_unit() * (n - 1) as f64) as usize % (n - 1)) % n;
        if Some(pick as i64) == last {
            pick = (pick + 1) % n;
        }
    }
    c.execute(
        "INSERT INTO flows_trigger_state (trigger_id, last_variant, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(trigger_id) DO UPDATE SET last_variant = excluded.last_variant, updated_at = excluded.updated_at",
        params![key, pick as i64, time::now()],
    )?;
    Ok(pick)
}

// ----- answers -----------------------------------------------------------------------------------------------------

/// Checks an answer to an `ask` and gives back what to save.
pub fn check_input(kind: &str, raw: &str) -> Option<Value> {
    let t = raw.trim();
    if t.is_empty() {
        return None;
    }
    match kind {
        "email" => {
            let t = t.trim_end_matches('.');
            let (user, domain) = t.split_once('@')?;
            let ok = !user.is_empty()
                && domain.contains('.')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
                && !t.contains(char::is_whitespace)
                && domain.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
                && t.len() <= 254;
            ok.then(|| Value::String(t.to_lowercase()))
        }
        "phone" => {
            let digits: String = t.chars().filter(|c| c.is_ascii_digit()).collect();
            let junk = t.chars().any(|c| c.is_alphabetic());
            if junk || digits.len() < 10 || digits.len() > 15 {
                return None;
            }
            Some(Value::String(if digits.len() == 10 { format!("+1{digits}") } else { format!("+{digits}") }))
        }
        "zip" => {
            let d: String = t.chars().filter(|c| c.is_ascii_digit()).collect();
            let shape_ok = t.chars().all(|c| c.is_ascii_digit() || c == '-' || c == ' ');
            if !shape_ok {
                return None;
            }
            match d.len() {
                5 => Some(Value::String(d)),
                9 => Some(Value::String(format!("{}-{}", &d[..5], &d[5..]))),
                _ => None,
            }
        }
        "number" => {
            let cleaned: String = t.chars().filter(|c| !matches!(c, ',' | '$' | ' ')).collect();
            let n: f64 = cleaned.parse().ok()?;
            if !n.is_finite() {
                return None;
            }
            if n.fract() == 0.0 && n.abs() < 1e15 {
                Some(json!(n as i64))
            } else {
                Some(json!(n))
            }
        }
        "date" => parse_date_loose(t).map(|d| Value::String(d.format("%Y-%m-%d").to_string())),
        "yes_no" => {
            let w = t.to_lowercase();
            let w = w.trim_matches(|c: char| !c.is_alphanumeric());
            match w {
                "yes" | "y" | "yeah" | "yep" | "yup" | "sure" | "ok" | "okay" | "of course" | "absolutely" | "si" | "sí" => Some(json!(true)),
                "no" | "n" | "nope" | "nah" | "not now" | "no thanks" => Some(json!(false)),
                _ => None,
            }
        }
        _ => (t.chars().count() <= 1000).then(|| Value::String(t.to_string())),
    }
}

fn parse_date_loose(t: &str) -> Option<chrono::NaiveDate> {
    use chrono::NaiveDate;
    if let Ok(d) = NaiveDate::parse_from_str(t, "%Y-%m-%d") {
        return Some(d);
    }
    let parts: Vec<&str> = t.split(['/', '-', '.']).collect();
    if parts.len() == 3 {
        let m: u32 = parts[0].parse().ok()?;
        let d: u32 = parts[1].parse().ok()?;
        let mut y: i32 = parts[2].parse().ok()?;
        if parts[2].len() == 2 {
            y += 2000;
        }
        return NaiveDate::from_ymd_opt(y, m, d);
    }
    None
}

fn retry_default(kind: &str) -> &'static str {
    match kind {
        "email" => "That does not look like an email address. Could you try again?",
        "phone" => "That does not look like a phone number. Could you send it with the area code?",
        "zip" => "That does not look like a ZIP code. Could you send the 5 digits?",
        "number" => "Could you send that as a number?",
        "date" => "Could you send the date like 11/03/2026?",
        "yes_no" => "Sorry, was that a yes or a no?",
        _ => "Sorry, I did not catch that. Could you try again?",
    }
}

// ----- times -------------------------------------------------------------------------------------------------------

pub fn parse_hhmm(s: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(s.trim(), "%H:%M").ok()
}

/// The next moment at `time` (campaign zone) on one of `days` (1 = Monday ... 7 = Sunday; 0 also means Sunday;
/// empty = any day), strictly after `now`.
pub fn next_until(now: DateTime<Utc>, tz: Tz, at: NaiveTime, days: &[u32]) -> DateTime<Utc> {
    let today = now.with_timezone(&tz).date_naive();
    for i in 0..9 {
        let date = today + CDuration::days(i);
        let wd = date.weekday().number_from_monday();
        if !days.is_empty() && !days.iter().any(|d| *d == wd || (*d == 0 && wd == 7)) {
            continue;
        }
        let cand = time::local_to_utc(date, at, tz);
        if cand > now {
            return cand;
        }
    }
    now + CDuration::days(1)
}

// ----- starting ----------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Default)]
pub struct StartOpts {
    pub trigger_id: Option<String>,
    pub trigger_kind: Option<String>,
    pub comment_id: Option<String>,
    /// The words that started it (a keyword message, a comment).
    pub text: Option<String>,
    /// Test run of the draft (in the simulator).
    pub test: bool,
    pub why: String,
    pub vars: Option<Value>,
    pub depth: i64,
}

/// Starts a run (the caller holds the person's lock). Refuses people who opted out, blocked us or are being
/// handled by the team, and flows that are not live (unless `test`). A live run of the same flow for this person is
/// replaced.
pub async fn start_locked(state: &AppState, flow_id: &str, contact_id: &str, o: StartOpts) -> Result<String> {
    let (fid, cid, test) = (flow_id.to_string(), contact_id.to_string(), o.test);
    let now = time::now_utc();
    let prepared = state
        .db
        .tx(move |tx| {
            let contact = hq_core::contacts::get(tx, &cid)?.ok_or_else(|| not_found("person"))?;
            if contact.opted_out_at.is_some() {
                return Err(invalid("They asked us to stop messaging them, so the flow was not started."));
            }
            if contact.blocked_at.is_some() {
                return Err(invalid("They blocked this account, so the flow was not started."));
            }
            if contact.automation_paused(now) && !test {
                return Err(invalid("A teammate is handling this conversation, so automation is paused for them."));
            }
            let flow = db::row(tx, "SELECT id, name, status, version, published_json, graph_json, draft_rev FROM flow_flows WHERE id = ?1", [&fid])?
                .ok_or_else(|| not_found("flow"))?;
            let version = if test {
                // The draft, saved as a test snapshot so the run keeps what it started on.
                let rev = flow["draft_rev"].as_i64().unwrap_or(0);
                let v = -(rev + 1);
                let graph = flow["graph"].clone();
                tx.execute(
                    "INSERT OR REPLACE INTO flows_versions (flow_id, version, graph_json, published_at, published_by, note)
                     VALUES (?1, ?2, ?3, ?4, NULL, 'test')",
                    params![fid, v, serde_json::to_string(&graph)?, time::now()],
                )?;
                v
            } else {
                if flow["status"] != "live" || flow["published"].is_null() {
                    return Err(invalid("This flow is not live. Publish it first."));
                }
                flow["version"].as_i64().unwrap_or(0)
            };
            // One live run per person per flow: a new start replaces the old one.
            let old: Vec<String> = {
                let mut st = tx.prepare("SELECT id FROM flow_runs WHERE flow_id = ?1 AND contact_id = ?2 AND status IN ('active','waiting')")?;
                let v = st.query_map(params![fid, cid], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
                v
            };
            for rid in &old {
                if let Some(mut r) = load_run(tx, rid)? {
                    r.status = "stopped".into();
                    r.ended_at = Some(time::now());
                    r.end_reason = Some("Started again.".into());
                    r.waiting_for = None;
                    r.wait_until = None;
                    save_run(tx, &r)?;
                    event(tx, &r, r.node_id.clone().as_deref(), "end", json!({ "status": "stopped", "reason": "Started again." }))?;
                }
            }
            Ok((old, version, contact))
        })
        .await?;
    let (old, version, _contact) = prepared;
    for rid in &old {
        state.jobs.cancel_key(&format!("flows.resume:{rid}")).await?;
    }

    let mut vars = o.vars.clone().filter(|v| v.is_object()).unwrap_or_else(|| json!({}));
    if let Some(t) = o.text.as_deref().filter(|t| !t.trim().is_empty()) {
        vars["trigger_text"] = json!(t);
        vars["last_text"] = json!(t);
    }
    vars["_depth"] = json!(o.depth);
    let run_id = ids::new_id("run");
    let r = Run {
        id: run_id.clone(),
        flow_id: flow_id.to_string(),
        flow_version: version,
        contact_id: contact_id.to_string(),
        trigger_id: o.trigger_id.clone(),
        trigger_kind: o.trigger_kind.clone(),
        status: "active".into(),
        node_id: None,
        waiting_for: None,
        wait_until: None,
        vars,
        comment_id: o.comment_id.clone(),
        started_at: time::now(),
        ended_at: None,
        end_reason: None,
    };
    let (r2, why) = (r.clone(), o.why.clone());
    state
        .db
        .tx(move |tx| {
            tx.execute(
                "INSERT INTO flow_runs (id, flow_id, flow_version, contact_id, trigger_id, trigger_kind, status, vars_json, comment_id, started_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', ?7, ?8, ?9, ?9)",
                params![r2.id, r2.flow_id, r2.flow_version, r2.contact_id, r2.trigger_id, r2.trigger_kind, serde_json::to_string(&r2.vars)?, r2.comment_id, r2.started_at],
            )?;
            event(tx, &r2, None, "start", json!({ "why": why, "trigger": r2.trigger_kind, "test": r2.flow_version < 0 }))?;
            Ok(())
        })
        .await?;
    step(state, &run_id, Input::Begin).await?;
    Ok(run_id)
}

/// Stops every live run for a person (they opted out, asked for a person, a teammate took over).
pub async fn stop_all_locked(state: &AppState, contact_id: &str, why: &str) -> Result<usize> {
    let (cid, why_s) = (contact_id.to_string(), why.to_string());
    let stopped = state
        .db
        .tx(move |tx| {
            let mut st = tx.prepare("SELECT id FROM flow_runs WHERE contact_id = ?1 AND status IN ('active','waiting')")?;
            let ids: Vec<String> = st.query_map([&cid], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            drop(st);
            let mut out = Vec::new();
            for id in ids {
                if let Some(mut r) = load_run(tx, &id)? {
                    r.status = "stopped".into();
                    r.ended_at = Some(time::now());
                    r.end_reason = Some(why_s.clone());
                    r.waiting_for = None;
                    r.wait_until = None;
                    save_run(tx, &r)?;
                    event(tx, &r, r.node_id.clone().as_deref(), "end", json!({ "status": "stopped", "reason": why_s }))?;
                    out.push((r.id.clone(), r.flow_id.clone()));
                }
            }
            Ok(out)
        })
        .await?;
    for (rid, fid) in &stopped {
        state.jobs.cancel_key(&format!("flows.resume:{rid}")).await?;
        state.bus.publish("flows.run.changed", json!({ "id": rid, "flow_id": fid }));
    }
    Ok(stopped.len())
}

// ----- stepping ----------------------------------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub enum Input {
    Begin,
    /// The person wrote something while the run waited.
    Text(String),
    /// A button or quick reply: `flow:<run>:<node>:<outlet>`.
    Tap { node_id: String, outlet: String, payload: String },
    /// A wait ran out (`flows.resume`).
    Timer { node_id: String, until: String },
}

struct Ctx {
    state: AppState,
    run: Run,
    graph: Graph,
    flow_name: String,
    refcode: Option<String>,
    merge: MergeCtx,
    skip_enter: Option<String>,
}

enum Next {
    Go(Option<String>),
    Wait,
    Stop,
}

enum Sent {
    Ok,
    Park,
    Stop,
}

impl Ctx {
    fn render(&self, s: &str) -> String {
        let mut m = self.merge.clone();
        m.vars = self.run.vars.clone();
        merge(s, &m)
    }

    async fn ev(&self, node: Option<&str>, kind: &str, detail: Value) -> Result<()> {
        let (r, n, k) = (self.run.clone(), node.map(String::from), kind.to_string());
        self.state.db.call(move |c| event(c, &r, n.as_deref(), &k, detail)).await
    }

    fn finish(&mut self, status: &str, reason: &str) {
        self.run.status = status.into();
        self.run.ended_at = Some(time::now());
        self.run.end_reason = Some(reason.into());
        self.run.waiting_for = None;
        self.run.wait_until = None;
    }

    fn wait(&mut self, node: &str, what: &str, minutes: Option<i64>) {
        self.run.status = "waiting".into();
        self.run.node_id = Some(node.into());
        self.run.waiting_for = Some(what.into());
        self.run.wait_until = minutes.filter(|m| *m > 0).map(|m| time::fmt(time::now_utc() + CDuration::minutes(m)));
    }

    async fn refresh_contact(&mut self) -> Result<Contact> {
        let cid = self.run.contact_id.clone();
        let c = self
            .state
            .db
            .call(move |c| hq_core::contacts::get(c, &cid))
            .await?
            .ok_or_else(|| not_found("person"))?;
        self.merge.first_name = c.first_name();
        self.merge.name = c.name.clone();
        self.merge.username = c.username.clone();
        self.merge.fields = c.fields.clone();
        self.merge.email = c.email.clone();
        self.merge.phone = c.phone.clone();
        self.merge.zip = c.zip.clone();
        Ok(c)
    }

    /// Sends one message. A message outside Meta's window parks the run on this step (it carries on when the person
    /// writes again); an opted-out or blocked person ends it.
    async fn send(&mut self, node_id: &str, content: Content, typing: Option<f32>, part: usize) -> Result<Sent> {
        let sender = match self.state.services.sender() {
            Ok(s) => s,
            Err(_) => {
                self.ev(Some(node_id), "error", json!({ "reason": "Messaging is not connected yet." })).await?;
                self.finish("failed", "Messaging is not connected yet.");
                return Ok(Sent::Stop);
            }
        };
        let private = self.run.comment_id.clone().filter(|_| self.run.vars.get("_pr_used").is_none());
        if private.is_some() {
            self.run.set_var("_pr_used", json!(true));
        }
        let msg = OutMessage {
            contact_id: self.run.contact_id.clone(),
            content,
            origin: Origin::Flow { flow_id: self.run.flow_id.clone(), node_id: node_id.into(), run_id: self.run.id.clone() },
            human_agent: false,
            reply_to_comment: private.clone(),
            typing_seconds: typing,
        };
        let out = match sender.send(&self.state, msg).await {
            Ok(o) => o,
            Err(e) => {
                let reason = e.reason();
                self.ev(Some(node_id), "error", json!({ "reason": reason })).await?;
                self.finish("failed", &reason);
                return Ok(Sent::Stop);
            }
        };
        match out.status {
            SendStatus::Sent => {
                self.ev(Some(node_id), "sent", json!({ "message_id": out.message_id, "part": part, "private_reply": private.is_some() })).await?;
                Ok(Sent::Ok)
            }
            SendStatus::Blocked { reason } => {
                self.ev(Some(node_id), "error", json!({ "reason": reason, "blocked": true })).await?;
                let c = self.refresh_contact().await?;
                if c.opted_out_at.is_some() || c.blocked_at.is_some() || c.automation_paused(time::now_utc()) {
                    self.finish("stopped", &reason);
                    return Ok(Sent::Stop);
                }
                // Outside the window: carry on from here when they write again.
                self.run.set_var("_resume_part", json!(part));
                self.wait(node_id, "window", None);
                Ok(Sent::Park)
            }
            SendStatus::Failed { reason } => {
                self.ev(Some(node_id), "error", json!({ "reason": reason })).await?;
                self.finish("failed", &reason);
                Ok(Sent::Stop)
            }
        }
    }
}

/// Moves a run on. Returns whether the input was used (a run waiting on a tap does not use typed words unless the
/// message has an "other reply" path). The caller holds the person's lock.
pub async fn step(state: &AppState, run_id: &str, input: Input) -> Result<bool> {
    let rid = run_id.to_string();
    let loaded = state
        .db
        .call(move |c| {
            let Some(run) = load_run(c, &rid)? else { return Ok(None) };
            let graph = load_graph(c, &run.flow_id, run.flow_version)?;
            let flow = db::row(c, "SELECT name, refcode FROM flow_flows WHERE id = ?1", [&run.flow_id])?;
            Ok(Some((run, graph, flow)))
        })
        .await?;
    let Some((run, graph, flow)) = loaded else { return Ok(false) };
    let campaign = Campaign::load(state).await?;
    let mut ctx = Ctx {
        state: state.clone(),
        graph: graph.unwrap_or_default(),
        flow_name: flow.as_ref().and_then(|f| f["name"].as_str()).unwrap_or("").to_string(),
        refcode: flow.as_ref().and_then(|f| f["refcode"].as_str()).map(String::from).filter(|s| !s.is_empty()),
        merge: MergeCtx { candidate: campaign.candidate_name.clone(), campaign: campaign.name.clone(), ..Default::default() },
        run,
        skip_enter: None,
    };
    if ctx.graph.nodes.is_empty() {
        ctx.finish("failed", "This version of the flow could not be found.");
        persist(state, &ctx).await?;
        return Ok(false);
    }
    ctx.refresh_contact().await?;
    let prev_wait = ctx.run.wait_until.clone();
    let used = match drive(&mut ctx, input).await {
        Ok(u) => u,
        Err(e) => {
            let reason = e.reason();
            tracing::warn!(run = %ctx.run.id, error = %reason, "a flow run failed");
            let _ = ctx.ev(ctx.run.node_id.clone().as_deref(), "error", json!({ "reason": reason })).await;
            ctx.finish("failed", &reason);
            true
        }
    };
    if used {
        persist(state, &ctx).await?;
        if prev_wait.is_some() || ctx.run.wait_until.is_none() {
            state.jobs.cancel_key(&format!("flows.resume:{}", ctx.run.id)).await?;
        }
        if let (Some(until), Some(node)) = (ctx.run.wait_until.clone(), ctx.run.node_id.clone()) {
            if ctx.run.status == "waiting" {
                let when = time::parse(&until).unwrap_or_else(time::now_utc);
                state.jobs.cancel_key(&format!("flows.resume:{}", ctx.run.id)).await?;
                state
                    .jobs
                    .enqueue_unique(
                        "flows.resume",
                        &format!("flows.resume:{}", ctx.run.id),
                        json!({ "run_id": ctx.run.id, "node_id": node, "until": until }),
                        when,
                    )
                    .await?;
            }
        }
    }
    Ok(used)
}

async fn persist(state: &AppState, ctx: &Ctx) -> Result<()> {
    let r = ctx.run.clone();
    let ended = !r.is_live();
    state
        .db
        .call(move |c| {
            save_run(c, &r)?;
            if ended {
                let already: i64 = db::one(c, "SELECT COUNT(*) FROM flow_events WHERE run_id = ?1 AND kind = 'end'", [&r.id])?;
                if already == 0 {
                    event(c, &r, r.node_id.as_deref(), "end", json!({ "status": r.status, "reason": r.end_reason }))?;
                }
            }
            Ok(())
        })
        .await?;
    state.bus.publish("flows.run.changed", json!({ "id": ctx.run.id, "flow_id": ctx.run.flow_id }));
    Ok(())
}

async fn drive(ctx: &mut Ctx, input: Input) -> Result<bool> {
    match input {
        Input::Begin => {
            let start = ctx.graph.start.clone();
            run_from(ctx, start).await?;
            Ok(true)
        }
        Input::Timer { node_id, until } => {
            if ctx.run.status != "waiting" || ctx.run.node_id.as_deref() != Some(&node_id) || ctx.run.wait_until.as_deref() != Some(&until) {
                return Ok(false);
            }
            let Some(node) = ctx.graph.node(&node_id).cloned() else { return Ok(false) };
            let next = match (node.kind.as_str(), ctx.run.waiting_for.as_deref()) {
                ("delay", _) => node.data::<DelayData>().ok().and_then(|d| d.next),
                ("message", _) => node.data::<MessageData>().ok().and_then(|d| d.next),
                ("ask", _) => {
                    ctx.ev(Some(&node_id), "branch", json!({ "outlet": "timeout" })).await?;
                    node.data::<AskData>().ok().and_then(|d| d.timeout_next)
                }
                _ => None,
            };
            ctx.run.wait_until = None;
            ctx.run.status = "active".into();
            run_from(ctx, next).await?;
            Ok(true)
        }
        Input::Tap { node_id, outlet, payload } => on_tap(ctx, &node_id, &outlet, &payload).await,
        Input::Text(text) => on_text(ctx, &text).await,
    }
}

async fn run_from(ctx: &mut Ctx, mut at: Option<String>) -> Result<()> {
    for _ in 0..MAX_STEPS {
        let Some(id) = at.clone() else {
            ctx.finish("done", "Reached the end of the flow.");
            return Ok(());
        };
        let Some(node) = ctx.graph.node(&id).cloned() else {
            ctx.finish("failed", "A step in the flow is missing.");
            return Ok(());
        };
        ctx.run.status = "active".into();
        ctx.run.node_id = Some(id.clone());
        ctx.run.waiting_for = None;
        ctx.run.wait_until = None;
        if ctx.skip_enter.take().as_deref() != Some(id.as_str()) {
            ctx.ev(Some(&id), "enter", Value::Null).await?;
        }
        match exec(ctx, &node).await? {
            Next::Go(n) => at = n,
            Next::Wait | Next::Stop => return Ok(()),
        }
    }
    ctx.finish("failed", "The flow went through too many steps at once, so it was stopped. Add a delay or a question in the loop.");
    Ok(())
}

// ----- one step ----------------------------------------------------------------------------------------------------

async fn exec(ctx: &mut Ctx, node: &Node) -> Result<Next> {
    match node.kind.as_str() {
        "message" => exec_message(ctx, node).await,
        "ask" => {
            let d: AskData = node.data().map_err(|_| invalid("A question in this flow could not be read."))?;
            ctx.run.set_var("_tries", json!(0));
            match send_ask(ctx, node, &d, &d.prompt.clone()).await? {
                Sent::Ok => {
                    ctx.wait(&node.id, "reply", d.wait_minutes);
                    Ok(Next::Wait)
                }
                Sent::Park => Ok(Next::Wait),
                Sent::Stop => Ok(Next::Stop),
            }
        }
        "condition" => {
            let d: ConditionData = node.data().unwrap_or_default();
            let (cid, vars, rules) = (ctx.run.contact_id.clone(), ctx.run.vars.clone(), d.rules.clone());
            let yes = ctx.state.db.call(move |c| hq_core::audience::matches(c, &cid, &rules, &vars)).await?;
            ctx.ev(Some(&node.id), "branch", json!({ "outlet": if yes { "then" } else { "else" } })).await?;
            Ok(Next::Go(if yes { d.then } else { d.else_ }))
        }
        "split" => {
            let d: SplitData = node.data().unwrap_or_default();
            let total: f64 = d.branches.iter().map(|b| b.weight.max(0.0)).sum();
            if d.branches.is_empty() {
                return Ok(Next::Go(None));
            }
            let mut roll = random_unit() * if total > 0.0 { total } else { d.branches.len() as f64 };
            let mut pick = &d.branches[d.branches.len() - 1];
            for b in &d.branches {
                let w = if total > 0.0 { b.weight.max(0.0) } else { 1.0 };
                if roll < w {
                    pick = b;
                    break;
                }
                roll -= w;
            }
            ctx.ev(Some(&node.id), "branch", json!({ "outlet": pick.id, "label": pick.label })).await?;
            Ok(Next::Go(pick.next.clone()))
        }
        "delay" => {
            let d: DelayData = node.data().unwrap_or_default();
            let now = time::now_utc();
            let when = if let Some(u) = &d.until {
                let at = parse_hhmm(&u.time).ok_or_else(|| invalid("A delay in this flow has a time the app cannot read."))?;
                Some(next_until(now, time::tz(&ctx.state), at, &u.days))
            } else {
                d.seconds.filter(|s| *s > 0).map(|s| now + CDuration::seconds(s))
            };
            match when {
                None => Ok(Next::Go(d.next)),
                Some(w) => {
                    ctx.run.status = "waiting".into();
                    ctx.run.waiting_for = Some("delay".into());
                    ctx.run.wait_until = Some(time::fmt(w));
                    Ok(Next::Wait)
                }
            }
        }
        "action" => {
            let d: ActionData = node.data().unwrap_or_default();
            for a in &d.actions {
                if do_action(ctx, node, a).await? {
                    ctx.finish("stopped", "They were opted out by the flow.");
                    return Ok(Next::Stop);
                }
            }
            Ok(Next::Go(d.next))
        }
        "ai" => {
            let d: AiData = node.data().unwrap_or_default();
            ctx.run.set_var("_ai_turns", json!(0));
            let pending = ctx.run.vars.get("last_text").and_then(|v| v.as_str()).map(String::from);
            match pending {
                Some(text) if !text.trim().is_empty() => ai_turn(ctx, node, &d, &text).await,
                _ => {
                    ctx.wait(&node.id, "ai", None);
                    Ok(Next::Wait)
                }
            }
        }
        "follow_gate" => {
            let d: FollowGateData = node.data().unwrap_or_default();
            if follows(ctx).await? != Some(false) {
                ctx.ev(Some(&node.id), "branch", json!({ "outlet": "next", "already": true })).await?;
                return Ok(Next::Go(d.next));
            }
            ctx.run.set_var("_follow_tries", json!(0));
            let text = ctx.render(&d.prompt);
            match send_follow(ctx, node, &d, text).await? {
                Sent::Ok => {
                    ctx.wait(&node.id, "follow", None);
                    Ok(Next::Wait)
                }
                Sent::Park => Ok(Next::Wait),
                Sent::Stop => Ok(Next::Stop),
            }
        }
        "comment_reply" => {
            let d: CommentReplyData = node.data().unwrap_or_default();
            let variants: Vec<String> = d.variants.iter().filter(|v| !v.trim().is_empty()).cloned().collect();
            match (ctx.run.comment_id.clone(), variants.is_empty()) {
                (Some(cm), false) => {
                    let key = format!("node:{}:{}", ctx.run.flow_id, node.id);
                    let n = variants.len();
                    let i = ctx.state.db.call(move |c| pick_variant(c, &key, n)).await?;
                    let text = ctx.render(&variants[i]);
                    match ctx.state.services.sender() {
                        Ok(s) => match s.reply_publicly(&ctx.state, &cm, &text).await {
                            Ok(()) => ctx.ev(Some(&node.id), "sent", json!({ "public_reply": true, "variant": i })).await?,
                            Err(e) => ctx.ev(Some(&node.id), "error", json!({ "reason": e.reason() })).await?,
                        },
                        Err(e) => ctx.ev(Some(&node.id), "error", json!({ "reason": e.reason() })).await?,
                    }
                }
                _ => ctx.ev(Some(&node.id), "error", json!({ "reason": "There was no comment to reply to, so this step was skipped." })).await?,
            }
            Ok(Next::Go(d.next))
        }
        "handoff" => {
            let d: HandoffData = node.data().unwrap_or_default();
            if let Some(m) = d.message.as_deref().filter(|m| !m.trim().is_empty()) {
                let text = ctx.render(m);
                if let Sent::Stop = ctx.send(&node.id, Content::text(text), None, 0).await? {
                    return Ok(Next::Stop);
                }
            }
            let note = d.note.as_deref().map(|n| ctx.render(n)).filter(|n| !n.trim().is_empty());
            hand_to_team(ctx, Some(&node.id), note, d.assign_to.clone()).await?;
            ctx.finish("done", "Handed to the team.");
            Ok(Next::Stop)
        }
        "start_flow" => {
            let d: StartFlowData = node.data().unwrap_or_default();
            let depth = ctx.run.var_i("_depth");
            if depth >= MAX_DEPTH {
                ctx.finish("failed", "Flows started each other too many times in a row, so this one was stopped.");
                return Ok(Next::Stop);
            }
            ctx.ev(Some(&node.id), "branch", json!({ "outlet": "start_flow", "flow_id": d.flow_id })).await?;
            ctx.finish("done", "Moved on to another flow.");
            persist(&ctx.state, ctx).await?;
            let mut vars = ctx.run.vars.clone();
            if let Some(o) = vars.as_object_mut() {
                o.retain(|k, _| !k.starts_with('_'));
            }
            let o = StartOpts {
                why: format!("Started by the flow \"{}\".", ctx.flow_name),
                vars: Some(vars),
                depth: depth + 1,
                comment_id: None,
                trigger_kind: Some("flow".into()),
                ..Default::default()
            };
            if let Err(e) = Box::pin(start_locked(&ctx.state, &d.flow_id, &ctx.run.contact_id, o)).await {
                ctx.ev(Some(&node.id), "error", json!({ "reason": e.reason() })).await?;
            }
            Ok(Next::Stop)
        }
        "end" => {
            ctx.finish("done", "Reached the end of the flow.");
            Ok(Next::Stop)
        }
        _ => {
            ctx.finish("failed", "This flow has a step the app does not know.");
            Ok(Next::Stop)
        }
    }
}

async fn exec_message(ctx: &mut Ctx, node: &Node) -> Result<Next> {
    let d: MessageData = node.data().map_err(|_| invalid("A message in this flow could not be read."))?;
    let from = if ctx.run.vars.get("_resume_node").and_then(|v| v.as_str()) == Some(node.id.as_str()) {
        ctx.run.var_i("_resume_part").max(0) as usize
    } else {
        0
    };
    ctx.run.del_var("_resume_part");
    ctx.run.del_var("_resume_node");
    let contents = build_message(ctx, node, &d).await?;
    for (i, content) in contents.into_iter().enumerate() {
        if i < from {
            continue;
        }
        let typing = if i == from { d.typing_seconds } else { None };
        match ctx.send(&node.id, content, typing, i).await? {
            Sent::Ok => {}
            Sent::Park => {
                ctx.run.set_var("_resume_node", json!(node.id));
                return Ok(Next::Wait);
            }
            Sent::Stop => return Ok(Next::Stop),
        }
    }
    if d.waits_for_tap() {
        let minutes = d.wait_minutes.filter(|_| d.next.is_some());
        ctx.wait(&node.id, "choice", minutes);
        return Ok(Next::Wait);
    }
    Ok(Next::Go(d.next))
}

/// The message as it goes out: one `Content` per part, the buttons and quick replies on the last text or card part.
async fn build_message(ctx: &mut Ctx, node: &Node, d: &MessageData) -> Result<Vec<Content>> {
    let mut buttons = Vec::new();
    for b in &d.buttons {
        let title = ctx.render(&b.title);
        match b.action.as_str() {
            "next" => buttons.push(Button::Postback { title, payload: payload(&ctx.run.id, &node.id, &b.id) }),
            "url" | "donate" => {
                let donate = b.action == "donate";
                let link = hq_core::links::create(
                    &ctx.state,
                    hq_core::links::NewLink {
                        url: if donate { String::new() } else { b.url.clone().unwrap_or_default() },
                        kind: if donate { "donate".into() } else { "generic".into() },
                        label: Some(format!("{}: {}", ctx.flow_name, b.title)),
                        refcode: if donate { ctx.refcode.clone() } else { None },
                        source_type: Some("flow".into()),
                        source_id: Some(ctx.run.flow_id.clone()),
                        node_id: Some(node.id.clone()),
                        contact_id: Some(ctx.run.contact_id.clone()),
                        created_by: None,
                        amount_cents: if donate { b.amount_cents } else { None },
                        recurring: donate && b.recurring,
                    },
                )
                .await;
                match link {
                    Ok(l) => buttons.push(Button::Url { title, url: l.short_url }),
                    Err(e) => {
                        ctx.ev(Some(&node.id), "error", json!({ "reason": e.reason(), "button": b.id })).await?;
                        if !donate {
                            if let Some(u) = b.url.clone().filter(|u| u.starts_with("https://") || u.starts_with("http://")) {
                                buttons.push(Button::Url { title, url: u });
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    let quick: Vec<QuickReply> = d
        .quick_replies
        .iter()
        .map(|q| QuickReply { title: ctx.render(&q.title), payload: payload(&ctx.run.id, &node.id, &q.id) })
        .collect();
    let last_carrier = d.parts.iter().rposition(|p| matches!(p, Part::Text { .. } | Part::Card { .. }));
    let mut out = Vec::new();
    for (i, p) in d.parts.iter().enumerate() {
        let carry = Some(i) == last_carrier;
        out.push(match p {
            Part::Text { text } => Content::Text {
                text: ctx.render(text),
                quick_replies: if carry { quick.clone() } else { vec![] },
                buttons: if carry { buttons.clone() } else { vec![] },
            },
            Part::Image { url } => Content::Image { url: url.clone(), caption: None },
            Part::Card { title, subtitle, image_url } => Content::Card {
                card: Card {
                    title: ctx.render(title),
                    subtitle: subtitle.as_deref().map(|s| ctx.render(s)),
                    image_url: image_url.clone().filter(|u| !u.trim().is_empty()),
                    buttons: if carry { buttons.clone() } else { vec![] },
                },
            },
        });
    }
    // Quick replies cannot ride on a card: send them with a short line after it.
    if let Some(i) = last_carrier {
        if matches!(d.parts[i], Part::Card { .. }) && !quick.is_empty() {
            out.push(Content::Text { text: "Pick one:".into(), quick_replies: quick, buttons: vec![] });
        }
    }
    Ok(out)
}

async fn send_ask(ctx: &mut Ctx, node: &Node, d: &AskData, text: &str) -> Result<Sent> {
    let mut quick: Vec<QuickReply> = d
        .suggestion_titles()
        .iter()
        .enumerate()
        .map(|(i, t)| QuickReply { title: ctx.render(t), payload: payload(&ctx.run.id, &node.id, &format!("s{i}")) })
        .collect();
    if let Some(s) = d.skip_label.as_deref().filter(|s| !s.trim().is_empty()) {
        quick.push(QuickReply { title: ctx.render(s), payload: payload(&ctx.run.id, &node.id, "skip") });
    }
    let content = Content::Text { text: ctx.render(text), quick_replies: quick, buttons: vec![] };
    let r = ctx.send(&node.id, content, None, 0).await?;
    if let Sent::Park = r {
        ctx.run.set_var("_resume_node", json!(node.id));
    }
    Ok(r)
}

async fn send_follow(ctx: &mut Ctx, node: &Node, d: &FollowGateData, text: String) -> Result<Sent> {
    let title = d.button_title.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "I followed".into());
    let content = Content::Text {
        text,
        quick_replies: vec![],
        // Each new prompt gets its own payload, so a second tap is not mistaken for the first one delivered twice.
        buttons: vec![Button::Postback { title, payload: payload(&ctx.run.id, &node.id, &match ctx.run.var_i("_follow_tries") {
            0 => "check".to_string(),
            n => format!("check{n}"),
        }) }],
    };
    let r = ctx.send(&node.id, content, None, 0).await?;
    if let Sent::Park = r {
        ctx.run.set_var("_resume_node", json!(node.id));
    }
    Ok(r)
}

async fn follows(ctx: &mut Ctx) -> Result<Option<bool>> {
    let Ok(s) = ctx.state.services.sender() else { return Ok(None) };
    match s.is_follower(&ctx.state, &ctx.run.contact_id).await {
        Ok(v) => Ok(v),
        Err(e) => {
            tracing::warn!(error = %e.reason(), "could not check a follow");
            Ok(None)
        }
    }
}

// ----- the person answered -----------------------------------------------------------------------------------------

async fn on_text(ctx: &mut Ctx, text: &str) -> Result<bool> {
    if !ctx.run.is_live() {
        return Ok(false);
    }
    let Some(node_id) = ctx.run.node_id.clone() else { return Ok(false) };
    let Some(node) = ctx.graph.node(&node_id).cloned() else { return Ok(false) };
    ctx.run.set_var("last_text", json!(text));
    match ctx.run.waiting_for.as_deref() {
        Some("reply") if node.kind == "ask" => {
            let d: AskData = node.data().unwrap_or_default();
            answer(ctx, &node, &d, text).await?;
            Ok(true)
        }
        Some("ai") if node.kind == "ai" => {
            let d: AiData = node.data().unwrap_or_default();
            ctx.ev(Some(&node.id), "reply", Value::Null).await?;
            match ai_turn(ctx, &node, &d, text).await? {
                Next::Go(n) => run_from(ctx, n).await?,
                Next::Wait | Next::Stop => {}
            }
            Ok(true)
        }
        Some("window") => {
            // They wrote again, so Meta's window is open: send what was held back.
            ctx.ev(Some(&node.id), "reply", json!({ "reopened": true })).await?;
            ctx.skip_enter = Some(node.id.clone());
            run_from(ctx, Some(node.id.clone())).await?;
            Ok(true)
        }
        Some("choice") if node.kind == "message" => {
            let d: MessageData = node.data().unwrap_or_default();
            // A typed answer that matches a quick reply counts as the tap.
            if let Some(q) = d.quick_replies.iter().find(|q| q.title.trim().eq_ignore_ascii_case(text.trim())) {
                ctx.ev(Some(&node.id), "click", json!({ "outlet": q.id, "typed": true })).await?;
                run_from(ctx, q.next.clone()).await?;
                return Ok(true);
            }
            match d.other_reply_next {
                Some(n) => {
                    ctx.ev(Some(&node.id), "reply", json!({ "outlet": "other_reply" })).await?;
                    run_from(ctx, Some(n)).await?;
                    Ok(true)
                }
                None => Ok(false),
            }
        }
        _ => Ok(false),
    }
}

async fn answer(ctx: &mut Ctx, node: &Node, d: &AskData, text: &str) -> Result<()> {
    let kind = d.kind().to_string();
    match check_input(&kind, text) {
        Some(value) => {
            ctx.ev(Some(&node.id), "reply", Value::Null).await?;
            if let Some(f) = d.save_to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let (cid, key, v) = (ctx.run.contact_id.clone(), f.to_string(), value.clone());
                ctx.state.db.call(move |c| hq_core::contacts::set_field(c, &cid, &key, &v)).await?;
                ctx.run.set_var(f, value.clone());
                ctx.state.bus.publish("inbox.conversation.changed", json!({ "id": ctx.run.contact_id }));
                ctx.refresh_contact().await?;
            }
            ctx.run.set_var("answer", value);
            ctx.ev(Some(&node.id), "input_ok", json!({ "kind": kind, "field": d.save_to })).await?;
            run_from(ctx, d.next.clone()).await
        }
        None => {
            let tries = ctx.run.var_i("_tries") + 1;
            ctx.run.set_var("_tries", json!(tries));
            ctx.ev(Some(&node.id), "input_bad", json!({ "kind": kind, "try": tries })).await?;
            if tries >= d.max_tries.unwrap_or(2).max(1) {
                if d.fail_next.is_some() {
                    ctx.ev(Some(&node.id), "branch", json!({ "outlet": "fail" })).await?;
                    return run_from(ctx, d.fail_next.clone()).await;
                }
                ctx.finish("done", "They did not give an answer the flow could use.");
                return Ok(());
            }
            let retry = d.retry_text.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| retry_default(&kind).into());
            match send_ask(ctx, node, d, &retry).await? {
                Sent::Ok => ctx.wait(&node.id, "reply", d.wait_minutes),
                Sent::Park | Sent::Stop => {}
            }
            Ok(())
        }
    }
}

async fn on_tap(ctx: &mut Ctx, node_id: &str, outlet: &str, payload: &str) -> Result<bool> {
    let Some(node) = ctx.graph.node(node_id).cloned() else { return Ok(false) };
    // A tap on an older message of a finished run picks the flow up again from that button.
    if !ctx.run.is_live() {
        // Only a run that finished normally is picked up again (not one that was stopped, replaced or failed).
        if ctx.run.status != "done" {
            return Ok(false);
        }
        ctx.run.status = "active".into();
        ctx.run.ended_at = None;
        ctx.run.end_reason = None;
    }
    ctx.run.node_id = Some(node_id.into());
    let detail = json!({ "outlet": outlet, "payload": payload });
    match node.kind.as_str() {
        "message" => {
            let d: MessageData = node.data().unwrap_or_default();
            let next = d
                .buttons
                .iter()
                .find(|b| b.id == outlet && b.action == "next")
                .map(|b| b.next.clone())
                .or_else(|| d.quick_replies.iter().find(|q| q.id == outlet).map(|q| q.next.clone()));
            let Some(next) = next else { return Ok(false) };
            ctx.ev(Some(node_id), "click", detail).await?;
            run_from(ctx, next).await?;
            Ok(true)
        }
        "ask" => {
            let d: AskData = node.data().unwrap_or_default();
            if outlet == "skip" {
                ctx.ev(Some(node_id), "click", detail).await?;
                ctx.ev(Some(node_id), "branch", json!({ "outlet": "skip" })).await?;
                run_from(ctx, d.next.clone()).await?;
                return Ok(true);
            }
            let titles = d.suggestion_titles();
            let Some(t) = outlet.strip_prefix('s').and_then(|i| i.parse::<usize>().ok()).and_then(|i| titles.get(i)) else {
                return Ok(false);
            };
            ctx.ev(Some(node_id), "click", detail).await?;
            ctx.run.set_var("last_text", json!(t));
            answer(ctx, &node, &d, &t.clone()).await?;
            Ok(true)
        }
        "follow_gate" if outlet.starts_with("check") => {
            let d: FollowGateData = node.data().unwrap_or_default();
            ctx.ev(Some(node_id), "click", detail).await?;
            if follows(ctx).await? != Some(false) {
                ctx.ev(Some(node_id), "branch", json!({ "outlet": "next" })).await?;
                run_from(ctx, d.next.clone()).await?;
                return Ok(true);
            }
            let tries = ctx.run.var_i("_follow_tries") + 1;
            ctx.run.set_var("_follow_tries", json!(tries));
            if tries >= 2 && d.else_next.is_some() {
                ctx.ev(Some(node_id), "branch", json!({ "outlet": "else" })).await?;
                run_from(ctx, d.else_next.clone()).await?;
                return Ok(true);
            }
            let text = d
                .not_yet_text
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "It looks like you are not following yet. Follow us, then tap the button again.".into());
            let text = ctx.render(&text);
            if let Sent::Ok = send_follow(ctx, &node, &d, text).await? {
                ctx.wait(node_id, "follow", None);
            }
            Ok(true)
        }
        _ => Ok(false),
    }
}

// ----- the AI step -------------------------------------------------------------------------------------------------

async fn ai_turn(ctx: &mut Ctx, node: &Node, d: &AiData, text: &str) -> Result<Next> {
    let turns = ctx.run.var_i("_ai_turns");
    let Some(ai) = ctx.state.services.ai() else {
        ctx.ev(Some(&node.id), "handoff", json!({ "reason": "The assistant is not set up." })).await?;
        return ai_handoff(ctx, node, d).await;
    };
    let answers: Vec<Value> = if d.use_answers {
        ctx.state
            .db
            .call(|c| db::rows(c, "SELECT title, body FROM kb_articles WHERE enabled = 1 ORDER BY uses DESC, updated_at DESC LIMIT 40", []))
            .await?
    } else {
        vec![]
    };
    let cid = ctx.run.contact_id.clone();
    let history: Vec<Value> = ctx
        .state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT direction, text FROM msg_messages WHERE contact_id = ?1 AND direction IN ('in','out') AND text IS NOT NULL ORDER BY at DESC LIMIT 8",
                [&cid],
            )
        })
        .await?;
    let mut messages: Vec<AiMessage> = history
        .iter()
        .rev()
        .map(|m| AiMessage {
            role: if m["direction"] == "in" { "user".into() } else { "assistant".into() },
            text: m["text"].as_str().unwrap_or("").chars().take(1000).collect(),
        })
        .collect();
    if messages.last().map(|m| m.role != "user" || m.text != text).unwrap_or(true) {
        messages.push(AiMessage { role: "user".into(), text: text.chars().take(1000).collect() });
    }
    let mut system = format!(
        "You answer Instagram and Facebook messages for {campaign}, the campaign of {candidate}. Keep replies short, friendly and plain (under 600 characters), no em dashes. Never invent facts, numbers, dates or voting rules. If you are not sure, or the person wants a person, set handoff to true.\n\nWhat this conversation is about: {instr}",
        campaign = ctx.merge.campaign,
        candidate = ctx.merge.candidate,
        instr = d.instructions.trim()
    );
    if d.use_answers {
        system.push_str("\n\nAnswer only from these approved answers. If none of them answers the question, set handoff to true.\n");
        for a in &answers {
            system.push_str(&format!("\nQ: {}\nA: {}\n", a["title"].as_str().unwrap_or(""), a["body"].as_str().unwrap_or("")));
        }
    }
    let req = AiRequest {
        feature: "flows.ai".into(),
        system,
        messages,
        max_tokens: 400,
        tier: AiTier::Fast,
        json_schema: Some(json!({ "type": "object", "properties": {
            "reply": { "type": "string" }, "handoff": { "type": "boolean" } }, "required": ["reply", "handoff"] })),
        user_id: None,
        contact_id: Some(ctx.run.contact_id.clone()),
        cache_system: true,
    };
    let reply = match ai.ask(&ctx.state, req).await {
        Ok(r) => r,
        Err(e) => {
            ctx.ev(Some(&node.id), "handoff", json!({ "reason": e.reason() })).await?;
            return ai_handoff(ctx, node, d).await;
        }
    };
    let (answer_text, wants_handoff) = match &reply.json {
        Some(j) => (j["reply"].as_str().unwrap_or("").trim().to_string(), j["handoff"].as_bool().unwrap_or(false)),
        None => (reply.text.trim().to_string(), false),
    };
    if wants_handoff || answer_text.is_empty() {
        ctx.ev(Some(&node.id), "handoff", json!({ "reason": "The assistant was not sure." })).await?;
        return ai_handoff(ctx, node, d).await;
    }
    let clean: String = answer_text.replace('\u{2014}', ", ").chars().take(TEXT_MAX).collect();
    match ctx.send(&node.id, Content::text(clean), None, 0).await? {
        Sent::Ok => {}
        Sent::Park => return Ok(Next::Wait),
        Sent::Stop => return Ok(Next::Stop),
    }
    let turns = turns + 1;
    ctx.run.set_var("_ai_turns", json!(turns));
    ctx.run.del_var("last_text");
    if turns >= d.max_turns.max(1) {
        return Ok(Next::Go(d.next.clone()));
    }
    ctx.wait(&node.id, "ai", None);
    Ok(Next::Wait)
}

async fn ai_handoff(ctx: &mut Ctx, node: &Node, d: &AiData) -> Result<Next> {
    if d.handoff_next.is_some() {
        return Ok(Next::Go(d.handoff_next.clone()));
    }
    hand_to_team(ctx, Some(&node.id), Some("The assistant could not answer this, so it needs a person.".into()), None).await?;
    ctx.finish("done", "Handed to the team.");
    Ok(Next::Stop)
}

/// Pauses automation for the person, opens the conversation, leaves a note and tells the team.
async fn hand_to_team(ctx: &mut Ctx, node: Option<&str>, note: Option<String>, assign: Option<String>) -> Result<()> {
    let until = time::fmt(time::now_utc() + CDuration::days(HANDOFF_PAUSE_DAYS));
    let (cid, flow_name, run) = (ctx.run.contact_id.clone(), ctx.flow_name.clone(), ctx.run.clone());
    let (note2, assign2, node2) = (note.clone(), assign.clone().filter(|s| !s.is_empty()), node.map(String::from));
    let who = ctx
        .state
        .db
        .tx(move |tx| {
            let Some(contact) = hq_core::contacts::get(tx, &cid)? else { return Err(not_found("person")) };
            let assign_ok = match &assign2 {
                Some(u) => db::one::<i64>(tx, "SELECT COUNT(*) FROM users WHERE id = ?1", [u])? > 0,
                None => false,
            };
            tx.execute(
                "UPDATE msg_contacts SET automation_paused_until = ?2, status = 'open', snoozed_until = NULL,
                   assigned_to = CASE WHEN ?3 IS NOT NULL THEN ?3 ELSE assigned_to END, updated_at = ?4 WHERE id = ?1",
                params![cid, until, if assign_ok { assign2.clone() } else { None }, time::now()],
            )?;
            let text = match &note2 {
                Some(n) => format!("From the flow \"{flow_name}\": {n}"),
                None => format!("The flow \"{flow_name}\" handed this conversation to the team."),
            };
            tx.execute(
                "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, origin, flow_id, node_id, run_id, status, at)
                 VALUES (?1, ?2, ?3, 'note', 'system', ?4, 'system', ?5, ?6, ?7, 'sent', ?8)",
                params![ids::new_id("msg"), cid, contact.channel_id, text, run.flow_id, node2, run.id, time::now()],
            )?;
            event(tx, &run, node2.as_deref(), "handoff", json!({ "assigned": assign_ok }))?;
            Ok(contact.display_name())
        })
        .await?;
    let mut n = hq_core::notify::Notice::new(hq_core::notify::To::Perm(hq_core::auth::Perm::ViewInbox), "inbox", &format!("{who} needs a person"));
    n.body = Some(format!("The flow \"{}\" handed the conversation to the team.", ctx.flow_name));
    n.route = Some(format!("/inbox/{}", ctx.run.contact_id));
    n.tone = Some("peach".into());
    let _ = hq_core::notify::send(&ctx.state, n).await;
    ctx.state.bus.publish("inbox.conversation.changed", json!({ "id": ctx.run.contact_id }));
    Ok(())
}

// ----- actions -----------------------------------------------------------------------------------------------------

/// Runs one action. Returns true when the action opted the person out (the run must stop).
async fn do_action(ctx: &mut Ctx, node: &Node, a: &ActionDef) -> Result<bool> {
    let state = ctx.state.clone();
    let cid = ctx.run.contact_id.clone();
    let by = format!("flow:{}", ctx.run.flow_id);
    let detail = json!({ "action": a.kind });
    let mut contact_changed = true;
    match a.kind.as_str() {
        "add_tag" | "remove_tag" => {
            let tag = ctx.render(a.tag.as_deref().unwrap_or("")).trim().to_string();
            if tag.is_empty() {
                return Ok(false);
            }
            let add = a.kind == "add_tag";
            state
                .db
                .call(move |c| {
                    if add {
                        hq_core::contacts::add_tag(c, &cid, &tag, &by)?;
                    } else {
                        hq_core::contacts::remove_tag(c, &cid, &tag)?;
                    }
                    Ok(())
                })
                .await?;
        }
        "set_field" => {
            let key = a.key.clone().unwrap_or_default().trim().to_string();
            let value = match &a.value {
                Some(Value::String(s)) => Value::String(ctx.render(s)),
                Some(v) => v.clone(),
                None => Value::Null,
            };
            let (k2, v2) = (key.clone(), value.clone());
            state.db.call(move |c| hq_core::contacts::set_field(c, &cid, &k2, &v2)).await?;
            ctx.run.set_var(&key, value);
            ctx.refresh_contact().await?;
        }
        "notify_team" => {
            contact_changed = false;
            let text = ctx.render(a.text.as_deref().unwrap_or(""));
            let mut n = hq_core::notify::Notice::new(hq_core::notify::To::Perm(hq_core::auth::Perm::ViewInbox), "automation", &text.chars().take(140).collect::<String>());
            n.body = Some(format!("From the flow \"{}\".", ctx.flow_name));
            n.route = Some(format!("/inbox/{}", ctx.run.contact_id));
            hq_core::notify::send(&state, n).await?;
        }
        "assign" => {
            let uid = a.user_id.clone().unwrap_or_default();
            state
                .db
                .call(move |c| {
                    let ok: i64 = db::one(c, "SELECT COUNT(*) FROM users WHERE id = ?1", [&uid])?;
                    if ok > 0 {
                        c.execute("UPDATE msg_contacts SET assigned_to = ?2, updated_at = ?3 WHERE id = ?1", params![cid, uid, time::now()])?;
                    }
                    Ok(())
                })
                .await?;
        }
        "open_conversation" | "close_conversation" => {
            let status = if a.kind == "open_conversation" { "open" } else { "closed" };
            state
                .db
                .call(move |c| {
                    c.execute("UPDATE msg_contacts SET status = ?2, snoozed_until = NULL, updated_at = ?3 WHERE id = ?1", params![cid, status, time::now()])?;
                    Ok(())
                })
                .await?;
        }
        "subscribe" | "unsubscribe" => {
            contact_changed = false;
            let seq = a.sequence_id.clone().unwrap_or_default();
            let sub = a.kind == "subscribe";
            let found = state
                .db
                .call(move |c| {
                    let steps: Option<String> = c
                        .query_row("SELECT steps_json FROM seq_sequences WHERE id = ?1 AND status != 'archived'", [&seq], |r| r.get(0))
                        .optional()?;
                    let Some(steps) = steps else { return Ok(false) };
                    let now = time::now_utc();
                    if sub {
                        let first_wait = serde_json::from_str::<Value>(&steps)
                            .ok()
                            .and_then(|v| v.get(0).and_then(|s| s.get("wait_hours")).and_then(|h| h.as_f64()))
                            .unwrap_or(0.0);
                        let next_at = time::fmt(now + CDuration::seconds((first_wait * 3600.0) as i64));
                        c.execute(
                            "INSERT INTO seq_subscriptions (id, sequence_id, contact_id, step, next_at, status, started_at)
                             VALUES (?1, ?2, ?3, 0, ?4, 'active', ?5)
                             ON CONFLICT(sequence_id, contact_id) DO UPDATE SET status = 'active', step = 0, next_at = excluded.next_at
                               WHERE seq_subscriptions.status != 'active'",
                            params![ids::new_id("sub"), seq, cid, next_at, time::fmt(now)],
                        )?;
                    } else {
                        c.execute(
                            "UPDATE seq_subscriptions SET status = 'stopped' WHERE sequence_id = ?1 AND contact_id = ?2 AND status = 'active'",
                            params![seq, cid],
                        )?;
                    }
                    Ok(true)
                })
                .await?;
            if !found {
                ctx.ev(Some(&node.id), "error", json!({ "reason": "The sequence in this action no longer exists." })).await?;
                return Ok(false);
            }
            state.bus.publish("broadcasts.sequence.changed", json!({ "id": a.sequence_id }));
        }
        "create_task" => {
            contact_changed = false;
            let title = ctx.render(a.title.as_deref().unwrap_or(""));
            hq_core::tasks::create(
                &state,
                hq_core::tasks::NewTask {
                    title,
                    notes: Some(format!("Made by the flow \"{}\".", ctx.flow_name)),
                    ref_type: Some("contact".into()),
                    ref_id: Some(ctx.run.contact_id.clone()),
                    ..Default::default()
                },
            )
            .await?;
        }
        "webhook" => {
            contact_changed = false;
            state
                .jobs
                .enqueue(
                    "flows.webhook",
                    json!({ "url": a.url, "flow_id": ctx.run.flow_id, "run_id": ctx.run.id, "node_id": node.id, "contact_id": ctx.run.contact_id }),
                )
                .await?;
        }
        "goal" => {
            contact_changed = false;
            ctx.ev(Some(&node.id), "goal", json!({ "name": a.name })).await?;
        }
        "opt_out" => {
            state
                .db
                .call(move |c| {
                    c.execute("UPDATE msg_contacts SET opted_out_at = ?2, updated_at = ?2 WHERE id = ?1 AND opted_out_at IS NULL", params![cid, time::now()])?;
                    Ok(())
                })
                .await?;
            ctx.ev(Some(&node.id), "branch", detail).await?;
            state.bus.publish("inbox.conversation.changed", json!({ "id": ctx.run.contact_id }));
            return Ok(true);
        }
        _ => {
            contact_changed = false;
        }
    }
    if contact_changed {
        state.bus.publish("inbox.conversation.changed", json!({ "id": ctx.run.contact_id }));
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_are_checked() {
        assert_eq!(check_input("email", " Sam@Example.org "), Some(json!("sam@example.org")));
        assert_eq!(check_input("email", "sam at example"), None);
        assert_eq!(check_input("phone", "(555) 010-2030"), Some(json!("+15550102030")));
        assert_eq!(check_input("phone", "call me"), None);
        assert_eq!(check_input("zip", "12345"), Some(json!("12345")));
        assert_eq!(check_input("zip", "123456789"), Some(json!("12345-6789")));
        assert_eq!(check_input("zip", "abcde"), None);
        assert_eq!(check_input("number", "$1,200"), Some(json!(1200)));
        assert_eq!(check_input("date", "11/3/26"), Some(json!("2026-11-03")));
        assert_eq!(check_input("yes_no", "Yep!"), Some(json!(true)));
        assert_eq!(check_input("yes_no", "maybe"), None);
        assert_eq!(check_input("text", "  "), None);
    }

    #[test]
    fn next_until_respects_zone_and_days() {
        let tz: Tz = "America/New_York".parse().unwrap();
        // Saturday 2026-12-19 15:00 UTC = 10:00 in New York.
        let now = time::parse("2026-12-19T15:00:00Z").unwrap();
        let at = parse_hhmm("09:00").unwrap();
        // Weekdays only: Monday 2026-12-21 09:00 EST = 14:00 UTC.
        assert_eq!(time::fmt(next_until(now, tz, at, &[1, 2, 3, 4, 5])), "2026-12-21T14:00:00Z");
        // Any day: Sunday 09:00.
        assert_eq!(time::fmt(next_until(now, tz, at, &[])), "2026-12-20T14:00:00Z");
        // Later today.
        assert_eq!(time::fmt(next_until(now, tz, parse_hhmm("18:30").unwrap(), &[])), "2026-12-19T23:30:00Z");
    }
}
