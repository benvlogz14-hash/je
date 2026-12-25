//! Finance, Compliance (`/api/finance/compliance/...`): the rule set the campaign chose, the checks on every gift,
//! the compliance calendar, report preview and draft exports, letters and the "Paid for by" helper.
//!
//! Campaign HQ checks, warns, drafts and prepares; the treasurer reviews and files. It never holds filing passwords
//! and never files. Who sees what: people who can edit finance (owner, admin, staff) see everything; the candidate
//! sees a summary (counts and deadlines, no donor names); viewers see counts only.

use std::collections::{HashMap, HashSet};

use axum::response::Response;
use chrono::{Duration as CDuration, NaiveDate};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::common::{ds, FinSettings, Now, RangeQ};

pub mod checks;
pub mod fec;
pub mod letters;
pub mod report;
pub mod rulesets;

use checks::Issue;
use rulesets::{CompSettings, RuleSet};

pub const MIGRATION: (&str, &str) = (
    "finance_002_compliance",
    "CREATE TABLE fin_compliance_marks (
       key TEXT PRIMARY KEY,
       note TEXT,
       fix TEXT,
       by_id TEXT,
       by_name TEXT,
       at TEXT NOT NULL
     );",
);

pub const NOT_LEGAL_ADVICE: &str = "Not legal advice. Your treasurer files and is responsible.";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/compliance", get(overview))
        .route("/compliance/settings", get(get_settings).put(put_settings))
        .route("/compliance/handled", post(mark_handled))
        .route("/compliance/letter", get(letter))
        .route("/compliance/letter.txt", get(letter_txt))
        .route("/compliance/thank-you", get(thank_you))
        .route("/compliance/report", get(report_preview))
        .route("/compliance/report.fec", get(report_fec))
        .route("/compliance/report.csv", get(report_csv))
        .route("/compliance/contractors", post(put_contractors))
        .route("/compliance/disclaimer/check", post(check_disclaimer))
        .route("/compliance/schedule", post(push_schedule))
}

/// full | summary | counts
fn access(u: &User) -> &'static str {
    if u.can(Perm::EditFinance) {
        "full"
    } else if u.role == Role::Candidate {
        "summary"
    } else {
        "counts"
    }
}

pub async fn load_settings(state: &AppState) -> Result<CompSettings> {
    Ok(state.settings.get::<CompSettings>("compliance.settings").await?.unwrap_or_default())
}

pub async fn load_rules(state: &AppState) -> Result<(CompSettings, RuleSet, Campaign, Now)> {
    let cs = load_settings(state).await?;
    let camp = Campaign::load(state).await?;
    let now = Now::load(state).await?;
    let rules = rulesets::build(&cs, camp.election_date.as_deref(), &camp.state, now.today);
    Ok((cs, rules, camp, now))
}

#[derive(Clone, Debug, Serialize)]
struct Mark {
    note: Option<String>,
    fix: Option<String>,
    by_name: Option<String>,
    at: String,
}

fn marks(c: &Connection) -> Result<HashMap<String, Mark>> {
    let rows = db::rows(c, "SELECT key, note, fix, by_name, at FROM fin_compliance_marks", [])?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let s = |k: &str| r[k].as_str().map(str::to_string);
            (s("key").unwrap_or_default(), Mark { note: s("note"), fix: s("fix"), by_name: s("by_name"), at: s("at").unwrap_or_default() })
        })
        .collect())
}

async fn contractors(state: &AppState) -> Result<HashSet<String>> {
    let v: Vec<String> = state.settings.get("compliance.contractors").await?.unwrap_or_default();
    Ok(v.into_iter().collect())
}

/// Everything the checks found, with what has been handled, plus the gifts (for letters).
async fn scan(state: &AppState, rules: &RuleSet) -> Result<(Vec<Issue>, HashMap<String, Mark>, HashMap<String, checks::Gift>)> {
    let list = contractors(state).await?;
    let r = rules.clone();
    state
        .db
        .call(move |c| {
            let gifts = checks::load_gifts(c, r.primary.as_deref())?;
            let issues = checks::run(&r, &gifts, &list);
            let m = marks(c)?;
            let by_id = gifts.into_iter().map(|g| (g.id.clone(), g)).collect();
            Ok((issues, m, by_id))
        })
        .await
}

fn days_left(today: NaiveDate, due: Option<&str>) -> Option<i64> {
    due.and_then(|d| time::parse_date(d).ok()).map(|d| time::days_between(today, d))
}

/// The compliance calendar: reports due, the late-gift windows, the fixes with a deadline, the module's own periods.
fn deadlines(c: &Connection, rules: &RuleSet, issues: &[Issue], marks: &HashMap<String, Mark>, today: NaiveDate) -> Result<Vec<Value>> {
    let mut out = Vec::new();
    let t = ds(today);
    let soon = ds(today + CDuration::days(400));
    let since = ds(today - CDuration::days(14));
    let periods = db::rows(c, "SELECT id, name, start_date, end_date, due_date, filed_at FROM fin_periods WHERE due_date IS NOT NULL", [])?;
    let period_dues: HashSet<String> = periods.iter().filter_map(|p| p["due_date"].as_str().map(str::to_string)).collect();
    for d in &rules.calendar {
        if d.due < since || d.due > soon || period_dues.contains(&d.due) {
            continue;
        }
        out.push(json!({
            "key": d.key, "kind": "report", "title": d.name, "from": d.from, "through": d.through, "due_date": d.due,
            "days_left": days_left(today, Some(&d.due)), "source": d.source, "unsure": d.unsure, "route": "/finance/compliance",
        }));
    }
    for p in periods {
        let due = p["due_date"].as_str().unwrap_or("").to_string();
        if due < since || p["filed_at"].as_str().is_some_and(|s| !s.is_empty()) {
            continue;
        }
        out.push(json!({
            "key": format!("period:{}", p["id"].as_str().unwrap_or("")), "kind": "report", "title": p["name"], "from": p["start_date"],
            "through": p["end_date"], "due_date": due, "days_left": days_left(today, Some(&due)), "source": null, "unsure": false,
            "route": "/finance/reports",
        }));
    }
    if let Some(n) = &rules.notice {
        for (label, e) in [("primary", rules.primary.as_deref()), ("general", rules.general.as_deref())] {
            let Some(e) = e.and_then(|s| time::parse_date(s).ok()) else { continue };
            let open = e - CDuration::days(n.open_days);
            let close = e - CDuration::days(n.close_days);
            if close < today - CDuration::days(1) {
                continue;
            }
            let is_open = open <= today && today <= close;
            out.push(json!({
                "key": format!("window:{label}:{}", ds(e)), "kind": "window",
                "title": format!("{} window for the {label}", n.name), "from": ds(open), "through": ds(close),
                "due_date": if is_open { ds(close) } else { ds(open) }, "open_now": is_open,
                "days_left": days_left(today, Some(&if is_open { ds(close) } else { ds(open) })), "source": n.source, "unsure": false,
                "route": "/finance/compliance",
            }));
        }
    }
    for i in issues.iter().filter(|i| i.due_date.is_some() && !marks.contains_key(&i.key)) {
        let due = i.due_date.clone().unwrap_or_default();
        if due < since {
            // Still shown in the issues list; the calendar keeps the last two weeks.
        }
        out.push(json!({
            "key": format!("fix:{}", i.key), "kind": "fix", "title": format!("Deadline: {}", i.title), "due_date": due,
            "days_left": days_left(today, Some(&due)), "issue": i.key, "source": i.source, "unsure": false, "route": "/finance/compliance",
        }));
    }
    out.sort_by(|a, b| a["due_date"].as_str().cmp(&b["due_date"].as_str()));
    let _ = t;
    Ok(out)
}

fn counts(issues: &[Issue], marks: &HashMap<String, Mark>, today: NaiveDate) -> Value {
    let open: Vec<&Issue> = issues.iter().filter(|i| !marks.contains_key(&i.key)).collect();
    let mut by_kind: HashMap<&str, i64> = HashMap::new();
    for i in &open {
        *by_kind.entry(i.kind).or_default() += 1;
    }
    let urgent = open.iter().filter(|i| days_left(today, i.due_date.as_deref()).is_some_and(|d| d <= 7)).count();
    json!({
        "open": open.len(), "high": open.iter().filter(|i| i.severity == "high").count(), "urgent": urgent,
        "handled": issues.len() - open.len(), "by_kind": by_kind,
    })
}

fn sources_json(rules: &RuleSet) -> Value {
    json!(rules.sources)
}

/// `GET /api/finance/compliance`
async fn overview(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let (cs, rules, camp, now) = load_rules(&state).await?;
    let (issues, m, _) = scan(&state, &rules).await?;
    let today = now.today;
    let (r2, i2, m2) = (rules.clone(), issues.clone(), m.clone());
    let cal = state.db.call(move |c| deadlines(c, &r2, &i2, &m2, today)).await?;
    let level = access(&user);
    let mut body = json!({
        "access": level,
        "note": NOT_LEGAL_ADVICE,
        "chosen": !cs.rule_set.is_empty(),
        "rules": {
            "key": rules.key, "name": rules.name, "office_label": rules.office_label, "cycle_start": rules.cycle_start,
            "cycle_end": rules.cycle_end, "primary": rules.primary, "general": rules.general, "notes": rules.notes,
            "filing": rules.filing,
        },
        "counts": counts(&issues, &m, today),
        "deadlines": cal.iter().filter(|d| d["kind"] != "fix" || level == "full").cloned().collect::<Vec<_>>(),
        "today": ds(today),
    });
    if level == "counts" {
        body["deadlines"] = json!(cal.iter().filter(|d| d["kind"] == "report" || d["kind"] == "window").cloned().collect::<Vec<_>>());
        return Ok(Json(body));
    }
    body["rules"] = json!(rules);
    body["sources"] = sources_json(&rules);
    body["disclaimer"] = letters::disclaimer(&rules, &cs, &camp);
    if level == "full" {
        body["settings"] = json!(cs);
        body["offices"] = json!({
            "federal": rulesets::OFFICES_FEDERAL.iter().map(|o| json!({ "value": o.0, "label": o.1 })).collect::<Vec<_>>(),
            "colorado": rulesets::OFFICES_COLORADO.iter().map(|o| json!({ "value": o.0, "label": o.1 })).collect::<Vec<_>>(),
        });
        body["contractors"] = json!(contractors(&state).await?.len());
        let names = user.can(Perm::ViewDonors);
        let mut list: Vec<Value> = issues
            .iter()
            .map(|i| {
                let mut v = json!(i);
                v["days_left"] = json!(days_left(today, i.due_date.as_deref()));
                v["handled"] = json!(m.get(&i.key));
                v["source_link"] = json!(rulesets::source(i.source));
                if !names {
                    v["who"] = Value::Null;
                }
                v
            })
            .collect();
        list.sort_by(|a, b| {
            let rank = |v: &Value| (v["handled"].is_null() as i32 * -1, match v["severity"].as_str() { Some("high") => 0, Some("medium") => 1, _ => 2 });
            rank(a).cmp(&rank(b)).then(a["days_left"].as_i64().unwrap_or(9999).cmp(&b["days_left"].as_i64().unwrap_or(9999)))
        });
        body["issues"] = json!(list);
    }
    Ok(Json(body))
}

async fn get_settings(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let (cs, rules, _, _) = load_rules(&state).await?;
    Ok(Json(json!({
        "settings": cs, "rules": { "key": rules.key, "name": rules.name, "office_label": rules.office_label, "cycle_start": rules.cycle_start, "cycle_end": rules.cycle_end, "primary": rules.primary, "general": rules.general },
        "offices": {
            "federal": rulesets::OFFICES_FEDERAL.iter().map(|o| json!({ "value": o.0, "label": o.1 })).collect::<Vec<_>>(),
            "colorado": rulesets::OFFICES_COLORADO.iter().map(|o| json!({ "value": o.0, "label": o.1 })).collect::<Vec<_>>(),
        },
    })))
}

/// `PUT /api/finance/compliance/settings`: the rule set. Also moves Finance's own cycle start to this office's cycle.
async fn put_settings(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<CompSettings>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let cs = rulesets::clean(b)?;
    let before = load_settings(&state).await?;
    state.settings.set("compliance.settings", &cs, Some(&user.id)).await?;
    let (_, rules, _, _) = load_rules(&state).await?;
    if !cs.rule_set.is_empty() {
        let mut fs = FinSettings::load(&state).await?;
        if fs.cycle_start != rules.cycle_start {
            fs.cycle_start = rules.cycle_start.clone();
            state.settings.set("finance.settings", &fs, Some(&user.id)).await?;
            state.bus.publish("finance.settings.changed", json!({}));
        }
    }
    crate::rules::follow_compliance(&state, (!cs.rule_set.is_empty()).then_some(&rules), &user.id).await?;
    if before.rule_set != cs.rule_set || before.office != cs.office {
        audit::log(
            &state,
            Some(&user),
            "finance.compliance.rules",
            &format!("{} set the compliance rules to {} ({})", user.first_name(), rules.name, rules.office_label),
            None,
            json!({ "rule_set": cs.rule_set, "office": cs.office }),
        )
        .await?;
    }
    state.bus.publish("finance.compliance.changed", json!({}));
    Ok(Json(json!({ "settings": cs, "rules": { "key": rules.key, "name": rules.name, "cycle_start": rules.cycle_start, "cycle_end": rules.cycle_end, "primary": rules.primary, "general": rules.general } })))
}

#[derive(Deserialize)]
struct HandledIn {
    key: String,
    #[serde(default = "yes")]
    handled: bool,
    note: Option<String>,
    fix: Option<String>,
}

fn yes() -> bool {
    true
}

/// `POST /api/finance/compliance/handled` with `{ key, handled, note, fix }`: marks an issue handled (with a note and
/// who), or opens it again. Written to Activity either way.
async fn mark_handled(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<HandledIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let key = b.key.trim().to_string();
    if key.is_empty() || key.len() > 200 {
        return Err(invalid("Which item?"));
    }
    let note = crate::common::clean(b.note, 1000);
    let fix = crate::common::clean(b.fix, 40);
    let (_, rules, _, _) = load_rules(&state).await?;
    let (issues, _, _) = scan(&state, &rules).await?;
    let issue = issues.iter().find(|i| i.key == key).cloned();
    if b.handled && issue.is_none() {
        return Err(not_found("item"));
    }
    let (k2, n2, f2, uid, uname) = (key.clone(), note.clone(), fix.clone(), user.id.clone(), user.name.clone());
    let on = b.handled;
    state
        .db
        .call(move |c| {
            if on {
                c.execute(
                    "INSERT INTO fin_compliance_marks (key, note, fix, by_id, by_name, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(key) DO UPDATE SET note = excluded.note, fix = excluded.fix, by_id = excluded.by_id, by_name = excluded.by_name, at = excluded.at",
                    params![k2, n2, f2, uid, uname, time::now()],
                )?;
            } else {
                c.execute("DELETE FROM fin_compliance_marks WHERE key = ?1", [&k2])?;
            }
            Ok(())
        })
        .await?;
    let what = issue.as_ref().map(|i| i.title.clone()).unwrap_or_else(|| "a compliance item".into());
    let summary = if on {
        format!("{} marked \"{}\" as handled{}", user.first_name(), what, note.as_deref().map(|n| format!(": {n}")).unwrap_or_default())
    } else {
        format!("{} opened \"{}\" again", user.first_name(), what)
    };
    audit::log(&state, Some(&user), "finance.compliance.handled", &summary, Some(("compliance", &key)), json!({ "handled": on, "fix": fix })).await?;
    state.bus.publish("finance.compliance.changed", json!({ "key": key }));
    Ok(Json(json!({ "ok": true, "key": key, "handled": on })))
}

#[derive(Deserialize)]
struct LetterQ {
    key: String,
}

async fn find_letter(state: &AppState, user: &User, key: &str) -> Result<Value> {
    user.need(Perm::EditFinance)?;
    user.need(Perm::ViewDonors)?;
    let (cs, rules, camp, _) = load_rules(state).await?;
    let (issues, _, gifts) = scan(state, &rules).await?;
    let issue = issues.iter().find(|i| i.key == key).ok_or_else(|| not_found("item"))?;
    let kind = issue.letter.ok_or_else(|| invalid("There is no letter for this one."))?;
    let gift = gifts.get(&issue.gift_id).ok_or_else(|| not_found("gift"))?;
    let mut d = letters::draft(kind, &rules, &cs, &camp, gift, issue).ok_or_else(|| invalid("There is no letter for this one."))?;
    d["note"] = json!("A draft. Campaign HQ never sends it: copy it into your email or print it.");
    Ok(d)
}

/// `GET /api/finance/compliance/letter?key=`: the draft letter for an issue (never sent).
async fn letter(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<LetterQ>) -> Result<Json<Value>> {
    let d = find_letter(&state, &user, &q.key).await?;
    audit::log(&state, Some(&user), "finance.compliance.letter", &format!("{} drafted a letter: {}", user.first_name(), d["subject"].as_str().unwrap_or("")), Some(("compliance", &q.key)), json!({})).await?;
    Ok(Json(d))
}

#[derive(Deserialize)]
struct ThankQ {
    name: String,
    cents: i64,
    date: String,
}

/// `GET /api/finance/compliance/thank-you?name=&cents=&date=`: a thank-you draft for one gift (never sent).
async fn thank_you(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ThankQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let (cs, rules, camp, _) = load_rules(&state).await?;
    let name: String = q.name.trim().chars().take(120).collect();
    let date: String = q.date.chars().take(10).collect();
    Ok(Json(letters::thank_you(&rules, &cs, &camp, &name, q.cents, &date)))
}

fn text_reply(name: &str, ctype: &str, body: String) -> Response {
    use axum::http::header;
    let mut res = Response::new(axum::body::Body::from(body));
    let h = res.headers_mut();
    let safe: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || "-_.".contains(c) { c } else { '-' }).collect();
    h.insert(header::CONTENT_TYPE, ctype.parse().unwrap());
    h.insert(header::CONTENT_DISPOSITION, format!("attachment; filename=\"{safe}\"").parse().unwrap());
    h.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    h.insert("x-content-type-options", "nosniff".parse().unwrap());
    res
}

async fn letter_txt(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<LetterQ>) -> Result<Response> {
    let d = find_letter(&state, &user, &q.key).await?;
    let mut body = format!("DRAFT. Not sent. {NOT_LEGAL_ADVICE}\r\n\r\nSubject: {}\r\n\r\n{}\r\n\r\nBefore you send it:\r\n", d["subject"].as_str().unwrap_or(""), d["body"].as_str().unwrap_or("").replace('\n', "\r\n"));
    for h in d["how"].as_array().cloned().unwrap_or_default() {
        body.push_str(&format!("- {}\r\n", h.as_str().unwrap_or("")));
    }
    audit::log(&state, Some(&user), "finance.compliance.letter", &format!("{} downloaded a draft letter: {}", user.first_name(), d["subject"].as_str().unwrap_or("")), Some(("compliance", &q.key)), json!({})).await?;
    Ok(text_reply(&format!("letter-{}.txt", d["kind"].as_str().unwrap_or("draft")), "text/plain; charset=utf-8", body))
}

#[derive(Deserialize, Default)]
struct ReportQ {
    from: Option<String>,
    to: Option<String>,
    /// Q1 | Q2 | Q3 | YE | 12P | 12G | 30G
    code: Option<String>,
    /// contributions | expenditures
    kind: Option<String>,
}

const CODES: &[&str] = &["Q1", "Q2", "Q3", "YE", "12P", "12G", "30G", "TER"];

async fn build_report(state: &AppState, q: &ReportQ) -> Result<(report::Report, RuleSet, CompSettings, Campaign, Now)> {
    let (cs, rules, camp, now) = load_rules(state).await?;
    let (f, t) = RangeQ { from: q.from.clone(), to: q.to.clone() }.resolve(now.today)?;
    if (t - f).num_days() > 800 {
        return Err(invalid("Pick a period of two years or less."));
    }
    let fs = FinSettings::load(state).await?;
    let (tz, r2) = (now.tz, rules.clone());
    let rep = state.db.call(move |c| report::build(c, tz, &fs, &r2, f, t)).await?;
    Ok((rep, rules, cs, camp, now))
}

fn code_of(q: &ReportQ) -> Result<String> {
    let c = q.code.clone().unwrap_or_else(|| "Q1".into()).to_uppercase();
    if !CODES.contains(&c.as_str()) {
        return Err(invalid("Pick a report type from the list."));
    }
    Ok(c)
}

/// `GET /api/finance/compliance/report?from&to&code`: totals for everyone who can see money; the Schedule A and B lists
/// and the .fec check only for people who can edit finance.
async fn report_preview(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ReportQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let code = code_of(&q)?;
    let (rep, rules, cs, camp, now) = build_report(&state, &q).await?;
    let mut body = json!({ "summary": report::summary(&rep, &rules), "note": NOT_LEGAL_ADVICE, "filing": rules.filing, "code": code });
    if access(&user) == "full" {
        let names = user.can(Perm::ViewDonors);
        let mut receipts = json!(rep.receipts);
        if !names {
            for r in receipts.as_array_mut().unwrap() {
                for k in ["name", "first", "last", "addr", "city", "zip", "employer", "occupation"] {
                    r[k] = Value::Null;
                }
            }
        }
        body["schedule_a"] = receipts;
        let mut payments = json!(rep.payments);
        if !names {
            // A refund is paid to a donor.
            for r in payments.as_array_mut().unwrap().iter_mut().filter(|r| r["line"].as_str().is_some_and(|l| l.starts_with("20"))) {
                for k in ["payee", "addr", "city", "state", "zip", "purpose"] {
                    r[k] = Value::Null;
                }
            }
        }
        body["schedule_b"] = payments;
        body["loans"] = json!(rep.loans);
        body["debts"] = json!(rep.debts);
        if rules.filing == "fecfile" {
            let recs = report::fec_records(&rep, &rules, &cs, &camp, &code, now.today);
            let problems = report::fec_problems(&recs);
            body["fec"] = json!({ "records": recs.len(), "problems": problems, "version": fec::VERSION, "committee_id": cs.fec_committee_id });
        }
        body["can_export"] = json!(user.can(Perm::ExportData) && user.can(Perm::ViewDonors));
    }
    Ok(Json(body))
}

/// `GET /api/finance/compliance/report.fec?from&to&code`: the draft .fec (Form 3).
async fn report_fec(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ReportQ>) -> Result<Response> {
    user.need(Perm::ExportData)?;
    user.need(Perm::ViewDonors)?;
    let code = code_of(&q)?;
    let (rep, rules, cs, camp, now) = build_report(&state, &q).await?;
    if rules.filing != "fecfile" {
        return Err(invalid("The .fec file is for federal campaigns. Pick Federal (FEC) in the compliance rules first."));
    }
    let recs = report::fec_records(&rep, &rules, &cs, &camp, &code, now.today);
    let text = fec::write(&recs);
    audit::log(&state, Some(&user), "finance.export", &format!("{} downloaded a draft .fec for {} to {}", user.first_name(), ds(rep.from), ds(rep.to)), None, json!({ "records": recs.len() })).await?;
    Ok(text_reply(&format!("DRAFT-form3-{}-{}-to-{}.fec", code, ds(rep.from), ds(rep.to)), "text/plain; charset=us-ascii", text))
}

/// `GET /api/finance/compliance/report.csv?from&to&kind=contributions|expenditures`: clean CSVs with TRACER's fields.
async fn report_csv(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ReportQ>) -> Result<Response> {
    user.need(Perm::ExportData)?;
    user.need(Perm::ViewDonors)?;
    let (rep, _, _, _, _) = build_report(&state, &q).await?;
    let kind = q.kind.clone().unwrap_or_else(|| "contributions".into());
    let body = match kind.as_str() {
        "contributions" => report::tracer_contributions(&rep),
        "expenditures" => report::tracer_expenditures(&rep),
        _ => return Err(invalid("Pick contributions or expenditures.")),
    };
    audit::log(&state, Some(&user), "finance.export", &format!("{} downloaded the {kind} for {} to {}", user.first_name(), ds(rep.from), ds(rep.to)), None, json!({})).await?;
    Ok(crate::common::csv_reply(&format!("DRAFT-{kind}-{}-to-{}.csv", ds(rep.from), ds(rep.to)), body))
}

#[derive(Deserialize)]
struct ContractorsIn {
    /// One name a line (or a CSV's first column). Empty clears the list.
    text: String,
}

/// `POST /api/finance/compliance/contractors`: the federal contractor list to match gifts against.
async fn put_contractors(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ContractorsIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    if b.text.len() > 2_000_000 {
        return Err(invalid("That list is too long. Keep it under 2 MB."));
    }
    let mut names: Vec<String> = b
        .text
        .lines()
        .map(|l| l.split(',').next().unwrap_or("").trim().trim_matches('"').trim().to_lowercase())
        .filter(|n| n.len() >= 3 && n.len() <= 200 && n != "name")
        .collect();
    names.sort();
    names.dedup();
    names.truncate(20_000);
    state.settings.set("compliance.contractors", &names, Some(&user.id)).await?;
    audit::log(&state, Some(&user), "finance.compliance.contractors", &format!("{} loaded a federal contractor list ({} names)", user.first_name(), names.len()), None, json!({})).await?;
    state.bus.publish("finance.compliance.changed", json!({}));
    Ok(Json(json!({ "ok": true, "names": names.len() })))
}

#[derive(Deserialize)]
struct CheckIn {
    text: String,
}

/// `POST /api/finance/compliance/disclaimer/check` with `{ text }`: warns, never blocks.
async fn check_disclaimer(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<CheckIn>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    if b.text.len() > 20_000 {
        return Err(invalid("That is too long to check."));
    }
    let (cs, rules, camp, _) = load_rules(&state).await?;
    Ok(Json(letters::check_text(&rules, &cs, &camp, &b.text)))
}

/// Puts the next deadlines on the schedule (only where the schedule module is mounted) and to-dos for the owners on
/// the urgent ones. Each key is pushed once per due date. Returns how many were added.
pub async fn push_deadlines(state: &AppState, by: Option<&User>) -> Result<usize> {
    let (_, rules, _, now) = load_rules(state).await?;
    let (issues, m, _) = scan(state, &rules).await?;
    let today = now.today;
    let (r2, i2, m2) = (rules.clone(), issues.clone(), m.clone());
    let (cal, has_schedule, owners) = state
        .db
        .call(move |c| {
            let cal = deadlines(c, &r2, &i2, &m2, today)?;
            let has: i64 = db::one(c, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'sch_events'", [])?;
            let owners = db::rows(c, "SELECT id FROM users WHERE role = 'owner' AND (disabled_at IS NULL) ORDER BY created_at", []).or_else(|_| db::rows(c, "SELECT id FROM users WHERE role = 'owner' ORDER BY created_at", []))?;
            Ok((cal, has > 0, owners))
        })
        .await?;
    let mut pushed: HashMap<String, String> = state.settings.get("compliance.pushed").await?.unwrap_or_default();
    let mut tasked: HashSet<String> = state.settings.get("compliance.tasked").await?.unwrap_or_default();
    let owner = owners.first().and_then(|o| o["id"].as_str()).map(str::to_string);
    let mut n = 0;
    for d in &cal {
        let (Some(key), Some(due), Some(left)) = (d["key"].as_str(), d["due_date"].as_str(), d["days_left"].as_i64()) else { continue };
        if !(0..=14).contains(&left) || d["kind"] == "window" && d["open_now"] == true {
            continue;
        }
        let title = d["title"].as_str().unwrap_or("Compliance deadline").to_string();
        if has_schedule && pushed.get(key).map(String::as_str) != Some(due) {
            let p = hq_schedule::push::Push {
                key: format!("compliance:{key}"),
                title: title.clone(),
                date: due.to_string(),
                start_time: None,
                minutes: 0,
                type_key: Some("deadline".into()),
                tone: Some("rose".into()),
                for_user_id: owner.clone(),
                notes: Some(format!("From Finance, Compliance. {NOT_LEGAL_ADVICE}")),
                ref_type: "compliance".into(),
                ref_id: Some(key.to_string()),
                ref_route: Some("/finance/compliance".into()),
                ref_label: Some("Open Compliance".into()),
            };
            match hq_schedule::push::push(state, by, p).await {
                Ok(_) => {
                    pushed.insert(key.to_string(), due.to_string());
                    n += 1;
                }
                Err(e) => hq_core::tracing::warn!(error = %e, "could not put a compliance deadline on the schedule"),
            }
        }
        if left <= 3 && !tasked.contains(key) {
            if let Some(o) = &owner {
                hq_core::tasks::create(
                    state,
                    hq_core::tasks::NewTask {
                        title: format!("Compliance: {title}"),
                        notes: Some(format!("Due {due}. Open Finance, Compliance for the details. {NOT_LEGAL_ADVICE}")),
                        assignee_id: Some(o.clone()),
                        due_date: Some(due.to_string()),
                        ref_type: Some("compliance".into()),
                        ref_id: Some(key.to_string()),
                        created_by: by.map(|u| u.id.clone()),
                    },
                )
                .await?;
                tasked.insert(key.to_string());
            }
        }
    }
    state.settings.set("compliance.pushed", &pushed, None).await?;
    state.settings.set("compliance.tasked", &tasked, None).await?;
    Ok(n)
}

/// `POST /api/finance/compliance/schedule`: put the next two weeks' deadlines on the schedule now.
async fn push_schedule(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let n = push_deadlines(&state, Some(&user)).await?;
    Ok(Json(json!({ "ok": true, "added": n })))
}

/// The hourly job: the bell for new high-risk issues (never with a donor's name), deadlines onto the schedule.
pub async fn tick(state: &AppState) -> Result<()> {
    let (cs, rules, _, _) = load_rules(state).await?;
    if cs.rule_set.is_empty() {
        return Ok(());
    }
    let (issues, m, _) = scan(state, &rules).await?;
    let mut told: HashSet<String> = state.settings.get("compliance.notified").await?.unwrap_or_default();
    let fresh: Vec<&Issue> = issues.iter().filter(|i| i.severity == "high" && !m.contains_key(&i.key) && !told.contains(&i.key)).collect();
    if !fresh.is_empty() {
        let title = if fresh.len() == 1 { fresh[0].title.clone() } else { format!("{} gifts need a compliance check", fresh.len()) };
        let mut n = Notice::new(To::Perm(Perm::EditFinance), "money", &title);
        n.body = Some(format!("Open Finance, Compliance to see what to do and by when. {NOT_LEGAL_ADVICE}"));
        n.route = Some("/finance/compliance".into());
        n.tone = Some("rose".into());
        hq_core::notify::send(state, n).await?;
        for i in fresh {
            told.insert(i.key.clone());
        }
        state.settings.set("compliance.notified", &told, None).await?;
    }
    push_deadlines(state, None).await?;
    Ok(())
}
