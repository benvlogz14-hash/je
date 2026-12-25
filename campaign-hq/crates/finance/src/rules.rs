//! Limits and rules: contribution limits as settings (with labelled presets) and the alerts for the legal timers:
//! deposit within 10 days, ask for missing donor details within 30 days, fix or refund an over-limit gift within
//! 60 days, a 48-hour notice for large gifts just before an election, and report deadlines.

use std::collections::{HashMap, HashSet};

use chrono::{Duration, NaiveDate};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::common::{self, ds, FinSettings, Now};
use crate::compliance::{checks, rulesets::RuleSet};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/limits", get(get_limits).put(put_limits))
        .route("/limits/preset", post(apply_preset))
        .route("/alerts", get(alerts))
        .route("/alerts/done", post(alert_done))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct LimitRow {
    /// individual | pac | party | candidate_committee | other
    pub who: String,
    pub label: String,
    /// election | primary | general | year | cycle
    pub per: String,
    pub amount_cents: i64,
    pub from: Option<String>,
    pub to: Option<String>,
    pub source: String,
    pub unsure: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Limits {
    pub preset: String,
    pub office: Option<String>,
    pub rows: Vec<LimitRow>,
    pub note: String,
}

fn row(who: &str, label: &str, per: &str, cents: i64, from: Option<&str>, to: Option<&str>, source: &str, unsure: bool) -> LimitRow {
    LimitRow {
        who: who.into(),
        label: label.into(),
        per: per.into(),
        amount_cents: cents,
        from: from.map(str::to_string),
        to: to.map(str::to_string),
        source: source.into(),
        unsure,
    }
}

const FED_SRC: &str = "Federal Register, FEC Notice 2025-01 (January 30, 2025)";
const STATE_NOTE: &str = "From background research, not confirmed. Check with your treasurer.";

pub const CT_OFFICES: &[(&str, &str, i64)] = &[
    ("governor", "Governor", 350_000),
    ("statewide", "Other statewide office", 200_000),
    ("state_senate", "State Senator", 100_000),
    ("probate", "Probate Judge", 100_000),
    ("state_rep", "State Representative", 25_000),
    ("town_chief", "Chief executive of a town", 100_000),
    ("municipal", "Other municipal office", 25_000),
];

pub const NY_OFFICES: &[(&str, &str, i64)] = &[
    ("statewide", "Statewide office", 900_000),
    ("state_senate", "State Senate", 500_000),
    ("assembly", "Assembly", 300_000),
];

/// The presets: federal (verified for 2024-11-06 to 2026-11-03, provisional after), Connecticut and New York by office.
pub fn preset(name: &str, office: Option<&str>) -> Result<Limits> {
    match name {
        "federal" => Ok(Limits {
            preset: "federal".into(),
            office: None,
            note: "Federal limits for House and Senate candidates. Primary and general count as separate elections. The 2027 to 2028 limits were not yet published when this was set up; the $3,500 for that cycle is a placeholder until the FEC announces it.".into(),
            rows: vec![
                row("individual", "A person, per election (2025 to 2026)", "election", 350_000, Some("2024-11-06"), Some("2026-11-03"), FED_SRC, false),
                row("individual", "A person, per election (2027 to 2028, not yet published)", "election", 350_000, Some("2026-11-04"), None, "Placeholder: the 2027 to 2028 figure was not yet published. Check the FEC's limits page.", true),
                row("candidate_committee", "Another candidate's committee, per election", "election", 200_000, None, None, "From background research. Check with your treasurer.", true),
                row("pac", "A multicandidate PAC, per election", "election", 500_000, None, None, "From background research. Check with your treasurer.", true),
            ],
        }),
        "ct" => {
            let o = office.and_then(|o| CT_OFFICES.iter().find(|x| x.0 == o)).copied().unwrap_or(CT_OFFICES[2]);
            Ok(Limits {
                preset: "ct".into(),
                office: Some(o.0.into()),
                note: format!("Connecticut limits for {}. {STATE_NOTE}", o.1),
                rows: vec![
                    row("individual", &format!("A person, per primary ({})", o.1), "primary", o.2, None, None, STATE_NOTE, true),
                    row("individual", &format!("A person, per election ({})", o.1), "general", o.2, None, None, STATE_NOTE, true),
                ],
            })
        }
        "ny" => {
            let o = office.and_then(|o| NY_OFFICES.iter().find(|x| x.0 == o)).copied().unwrap_or(NY_OFFICES[1]);
            Ok(Limits {
                preset: "ny".into(),
                office: Some(o.0.into()),
                note: format!("New York State limits for {}. {STATE_NOTE}", o.1),
                rows: vec![
                    row("individual", &format!("A person, primary ({})", o.1), "primary", o.2, None, None, STATE_NOTE, true),
                    row("individual", &format!("A person, general ({})", o.1), "general", o.2, None, None, STATE_NOTE, true),
                ],
            })
        }
        _ => Err(invalid("Please pick one of the sets of rules on the list.")),
    }
}

pub async fn load_limits(state: &AppState) -> Result<Limits> {
    if let Some(l) = state.settings.get::<Limits>("finance.limits").await? {
        if l.preset != "compliance" {
            return Ok(l);
        }
    }
    let (cs, rules, _, _) = crate::compliance::load_rules(state).await?;
    if cs.rule_set.is_empty() { preset("federal", None) } else { Ok(from_rules(&rules)) }
}

/// Keeps the saved limits in step with the Compliance rules (Fundraising reads them for call time and donor pages),
/// unless someone chose or typed other limits. `None`: the rules were taken off.
pub(crate) async fn follow_compliance(state: &AppState, rules: Option<&RuleSet>, by: &str) -> Result<()> {
    follow_itemize(state, rules, by).await?;
    let cur = state.settings.get::<Limits>("finance.limits").await?;
    if cur.as_ref().is_some_and(|l| l.preset != "compliance") {
        return Ok(());
    }
    match rules {
        Some(r) => state.settings.set("finance.limits", &from_rules(r), Some(by)).await?,
        None if cur.is_some() => state.settings.delete("finance.limits").await?,
        None => return Ok(()),
    }
    state.bus.publish("finance.limits.changed", json!({}));
    Ok(())
}

/// Donor lists use the rule set's own "name this donor" figure (Colorado: $20 or more), unless someone typed theirs.
/// The saved figure means "over", so "$20 or more" is kept as $19.99.
async fn follow_itemize(state: &AppState, rules: Option<&RuleSet>, by: &str) -> Result<()> {
    let mut s = FinSettings::load(state).await?;
    let usual = FinSettings::default().itemize_cents;
    let want = rules.filter(|r| r.itemize.cents > 0).map_or(usual, |r| r.itemize.cents - i64::from(r.itemize.inclusive));
    // $200 and $19.99 are the figures the app sets by itself.
    if s.itemize_cents != want && (s.itemize_cents == usual || s.itemize_cents == 1_999) {
        s.itemize_cents = want;
        state.settings.set("finance.settings", &s, Some(by)).await?;
    }
    Ok(())
}

/// The limits of the rule set picked on the Compliance page (federal, Colorado or the campaign's own figures), so both
/// pages say the same.
fn from_rules(rules: &RuleSet) -> Limits {
    let rows = rules
        .limits
        .iter()
        .map(|l| LimitRow {
            who: match l.who {
                "individual" | "party" | "candidate_committee" => l.who.into(),
                "pac" | "multicandidate_pac" => "pac".into(),
                _ => "other".into(),
            },
            label: l.label.clone(),
            per: l.per.into(),
            amount_cents: l.cents,
            from: None,
            to: None,
            source: crate::compliance::rulesets::source(l.source).map(|s| s.label.to_string()).unwrap_or_else(|| "Your own figure".into()),
            unsure: l.unsure,
        })
        .collect();
    Limits {
        preset: "compliance".into(),
        office: Some(rules.office.clone()),
        rows,
        note: format!("{}, {}: the rules picked on the Compliance page.", rules.name, rules.office_label),
    }
}

async fn get_limits(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let l = load_limits(&state).await?;
    let s = FinSettings::load(&state).await?;
    let now = Now::load(&state).await?;
    let active: Vec<&LimitRow> = l.rows.iter().filter(|r| row_active(r, now.today)).collect();
    let (cs, rules, _, _) = crate::compliance::load_rules(&state).await?;
    let offices = json!({
        "ct": CT_OFFICES.iter().map(|o| json!({ "id": o.0, "label": o.1, "amount_cents": o.2 })).collect::<Vec<_>>(),
        "ny": NY_OFFICES.iter().map(|o| json!({ "id": o.0, "label": o.1, "amount_cents": o.2 })).collect::<Vec<_>>(),
    });
    Ok(Json(json!({
        "limits": l,
        "active": active,
        "offices": offices,
        "compliance": if cs.rule_set.is_empty() { None } else { Some(format!("{}, {}", rules.name, rules.office_label)) },
        "cash_cap_cents": s.cash_cap_cents,
        "late_gift_cents": s.late_gift_cents,
        "late_window_days": s.late_window_days,
        "itemize_cents": s.itemize_cents,
        "can_edit": user.can(Perm::EditFinance),
    })))
}

fn row_active(r: &LimitRow, today: NaiveDate) -> bool {
    let d = ds(today);
    r.from.as_deref().map(|f| f <= d.as_str()).unwrap_or(true) && r.to.as_deref().map(|t| t >= d.as_str()).unwrap_or(true)
}

async fn put_limits(State(state): State<AppState>, AuthUser(user): AuthUser, Json(mut l): Json<Limits>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    if l.rows.len() > 40 {
        return Err(invalid("Please keep it to 40 limits or fewer."));
    }
    for r in l.rows.iter_mut() {
        if !["individual", "pac", "party", "candidate_committee", "other"].contains(&r.who.as_str()) {
            return Err(invalid("Please pick who each limit is for."));
        }
        if !["election", "primary", "general", "year", "cycle"].contains(&r.per.as_str()) {
            return Err(invalid("Please pick what each limit covers (per election, per year and so on)."));
        }
        if !(0..=1_000_000_000).contains(&r.amount_cents) {
            return Err(invalid("Please enter a limit of zero or more."));
        }
        for d in [&r.from, &r.to].into_iter().flatten() {
            if !d.is_empty() {
                time::parse_date(d)?;
            }
        }
        r.label = r.label.trim().chars().take(120).collect();
        r.source = r.source.trim().chars().take(200).collect();
        if r.label.is_empty() {
            return Err(invalid("Every limit needs a label."));
        }
    }
    l.preset = if l.preset.is_empty() { "custom".into() } else { l.preset.chars().take(20).collect() };
    l.note = l.note.chars().take(500).collect();
    state.settings.set("finance.limits", &l, Some(&user.id)).await?;
    audit::log(&state, Some(&user), "finance.limits.changed", &format!("{} changed the contribution limits", user.first_name()), None, json!({})).await?;
    state.bus.publish("finance.settings.changed", json!({}));
    Ok(Json(json!({ "limits": l })))
}

#[derive(Deserialize)]
struct PresetIn {
    preset: String,
    office: Option<String>,
}

async fn apply_preset(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PresetIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let l = if b.preset == "compliance" {
        let (cs, rules, _, _) = crate::compliance::load_rules(&state).await?;
        if cs.rule_set.is_empty() {
            return Err(invalid("Pick your rules on the Compliance page first."));
        }
        from_rules(&rules)
    } else {
        preset(&b.preset, b.office.as_deref())?
    };
    state.settings.set("finance.limits", &l, Some(&user.id)).await?;
    let label = match l.preset.as_str() {
        "compliance" => "Compliance page's",
        "federal" => "federal",
        "ct" => "Connecticut",
        _ => "New York",
    };
    audit::log(&state, Some(&user), "finance.limits.changed", &format!("{} switched to the {} contribution limits", user.first_name(), label), None, json!({})).await?;
    state.bus.publish("finance.settings.changed", json!({}));
    Ok(Json(json!({ "limits": l })))
}

// ---------------------------------------------------------------- alerts

#[derive(Clone, Debug, Serialize)]
pub struct Alert {
    pub key: String,
    pub kind: String,
    pub title: String,
    pub detail: String,
    pub who: Option<String>,
    pub amount_cents: Option<i64>,
    pub date: Option<String>,
    pub due_date: Option<String>,
    pub days_left: Option<i64>,
    pub route: String,
    pub tone: String,
}

fn tone_for(days: Option<i64>) -> String {
    match days {
        Some(d) if d < 0 => "danger".into(),
        Some(d) if d <= 3 => "warning".into(),
        _ => "info".into(),
    }
}

fn person(first: &Value, last: &Value) -> String {
    format!("{} {}", first.as_str().unwrap_or(""), last.as_str().unwrap_or("")).trim().to_string()
}

/// What the timers need besides the ledger: the settings, the limits, what was handled, and the Compliance rules once
/// they are picked (then its checks replace the plain ones here, so the two pages never disagree).
#[derive(Clone)]
pub struct Watch {
    pub settings: FinSettings,
    pub limits: Limits,
    pub done: HashSet<String>,
    pub rules: Option<RuleSet>,
}

impl Watch {
    async fn load(state: &AppState) -> Result<Watch> {
        let (cs, rules, _, _) = crate::compliance::load_rules(state).await?;
        Ok(Watch {
            settings: FinSettings::load(state).await?,
            limits: load_limits(state).await?,
            done: load_done(state).await?,
            rules: (!cs.rule_set.is_empty()).then_some(rules),
        })
    }
}

/// Every open alert. Names are filled only for people who may see donors (`names`).
pub fn build_alerts(c: &Connection, now: &Now, w: &Watch, names: bool) -> Result<Vec<Alert>> {
    let (s, limits, done) = (&w.settings, &w.limits, &w.done);
    let today = now.today;
    let mut out: Vec<Alert> = Vec::new();
    let mut push = |mut a: Alert| {
        let handled = done.contains(&a.key);
        // A giver's key can hold their name or email, and everyone who can see money gets these: send a fingerprint.
        if let Some((kind, rest)) = a.key.split_once(':').filter(|(k, _)| matches!(*k, "details" | "limit")) {
            a.key = format!("{kind}:{}", crate::compliance::report::tid("", rest));
        }
        if !handled && !done.contains(&a.key) {
            out.push(a);
        }
    };
    let hide = |n: String| if names { Some(n) } else { None };

    // 1. Checks and cash not yet deposited: 10 days.
    for r in db::rows(
        c,
        "SELECT id, date, amount_cents, payee, method FROM fin_transactions WHERE deleted_at IS NULL AND direction = 'in' AND in_kind = 0
           AND deposited_on IS NULL AND method IN ('check','cash') AND date >= ?1 ORDER BY date",
        [ds(today - Duration::days(120))],
    )? {
        let d = time::parse_date(r["date"].as_str().unwrap_or(""))?;
        let due = d + Duration::days(10);
        let left = time::days_between(today, due);
        let what = if r["method"] == "cash" { "Cash" } else { "A check" };
        push(Alert {
            key: format!("deposit:{}", r["id"].as_str().unwrap_or("")),
            kind: "deposit".into(),
            title: format!("{what} for {} needs depositing", money::fmt(r["amount_cents"].as_i64().unwrap_or(0))),
            detail: "Gifts have to be deposited within 10 days of receipt. Mark the date it went in on the ledger.".into(),
            who: hide(r["payee"].as_str().unwrap_or("").to_string()),
            amount_cents: r["amount_cents"].as_i64(),
            date: Some(ds(d)),
            due_date: Some(ds(due)),
            days_left: Some(left),
            route: format!("/finance/ledger?open={}", r["id"].as_str().unwrap_or("")),
            tone: tone_for(Some(left)),
        });
    }

    if let Some(rules) = &w.rules {
        let gifts = checks::load_gifts(c, rules.primary.as_deref())?;
        let handled: HashSet<String> = db::rows(c, "SELECT key FROM fin_compliance_marks", [])?.iter().filter_map(|r| r["key"].as_str().map(str::to_string)).collect();
        for i in checks::run(rules, &gifts, &HashSet::new()) {
            let kind = match i.kind {
                "over_limit" => "limit",
                "details" => "details",
                "notice" => "notice48",
                _ => continue,
            };
            let left = i.due_date.as_deref().and_then(|d| time::parse_date(d).ok()).map(|d| time::days_between(today, d));
            if handled.contains(&i.key) || left.is_some_and(|l| l < -60) {
                continue;
            }
            push(Alert {
                key: i.key.clone(),
                kind: kind.into(),
                title: i.title.clone(),
                detail: i.detail.clone(),
                who: i.who.clone().and_then(hide),
                amount_cents: Some(i.cents),
                date: Some(i.date.clone()),
                due_date: i.due_date.clone(),
                days_left: left,
                route: "/finance/compliance".into(),
                tone: tone_for(left),
            });
        }
    }

    // People's gifts this cycle, for the missing-details and over-limit checks.
    struct G {
        key: String,
        date: String,
        cents: i64,
        name: String,
        missing: bool,
        election: &'static str,
        id: String,
    }
    let mut gifts: Vec<G> = Vec::new();
    let people = common::People::load(c)?;
    for r in db::rows(
        c,
        "SELECT receipt_id, lineitem_id, donor_id, first_name, last_name, email, zip, employer, occupation, local_date, amount_cents,
                COALESCE(refund_cents, 0) AS refund_cents, recipient_election
         FROM ab_contributions WHERE local_date >= ?1 ORDER BY local_date",
        [s.cycle_start.clone()],
    )? {
        let key = common::ab_person_key(&r);
        let missing = r["employer"].as_str().map(|s| s.trim().is_empty()).unwrap_or(true) || r["occupation"].as_str().map(|s| s.trim().is_empty()).unwrap_or(true);
        let election = if r["recipient_election"].as_str().unwrap_or("").to_lowercase().contains("primary") { "primary" } else { "general" };
        gifts.push(G {
            key,
            date: r["local_date"].as_str().unwrap_or("").to_string(),
            cents: r["amount_cents"].as_i64().unwrap_or(0) - r["refund_cents"].as_i64().unwrap_or(0),
            name: person(&r["first_name"], &r["last_name"]),
            missing,
            election,
            id: format!("ab:{}", r["lineitem_id"].as_str().or(r["receipt_id"].as_str()).unwrap_or("")),
        });
    }
    for r in db::rows(
        c,
        "SELECT t.id, t.date, t.amount_cents, t.payee, t.contributor_zip, t.contributor_employer, t.contributor_occupation FROM fin_transactions t
         LEFT JOIN fin_categories k ON k.id = t.category_id
         WHERE t.deleted_at IS NULL AND t.direction = 'in' AND t.date >= ?1 AND (k.report_line = '11a' OR (k.id IS NULL AND t.contributor_type = 'individual'))
         ORDER BY t.date",
        [s.cycle_start.clone()],
    )? {
        let name = r["payee"].as_str().unwrap_or("").trim().to_string();
        if name.is_empty() {
            continue;
        }
        let missing = r["contributor_employer"].as_str().map(|s| s.trim().is_empty()).unwrap_or(true) || r["contributor_occupation"].as_str().map(|s| s.trim().is_empty()).unwrap_or(true);
        gifts.push(G {
            key: people.key(&name, r["contributor_zip"].as_str().unwrap_or("")),
            date: r["date"].as_str().unwrap_or("").to_string(),
            cents: r["amount_cents"].as_i64().unwrap_or(0),
            name,
            missing,
            election: "general",
            id: format!("txn:{}", r["id"].as_str().unwrap_or("")),
        });
    }
    if w.rules.is_some() {
        gifts.clear(); // checked above, by the Compliance rules
    }
    gifts.sort_by(|a, b| a.date.cmp(&b.date));

    // 2. Missing employer or occupation for people over the listing line: ask within 30 days.
    let mut total: HashMap<&str, i64> = HashMap::new();
    for g in &gifts {
        *total.entry(g.key.as_str()).or_default() += g.cents;
    }
    let mut asked: HashSet<&str> = HashSet::new();
    for g in gifts.iter().rev() {
        if !g.missing || total[g.key.as_str()] <= s.itemize_cents || asked.contains(g.key.as_str()) {
            continue;
        }
        asked.insert(g.key.as_str());
        let d = match time::parse_date(&g.date) {
            Ok(d) => d,
            Err(_) => continue,
        };
        let due = d + Duration::days(30);
        let left = time::days_between(today, due);
        if left < -60 {
            continue;
        }
        push(Alert {
            key: format!("details:{}", g.key),
            kind: "details".into(),
            title: "A donor's employer or occupation is missing".into(),
            detail: format!("Their gifts this cycle add up to {}, so reports list them by name. Ask them for the missing details within 30 days of the gift.", money::fmt(total[g.key.as_str()])),
            who: hide(g.name.clone()),
            amount_cents: Some(g.cents),
            date: Some(g.date.clone()),
            due_date: Some(ds(due)),
            days_left: Some(left),
            route: "/finance/reports".into(),
            tone: tone_for(Some(left)),
        });
    }

    // 3. Over the limit for an election: fix or refund within 60 days of the gift that went over.
    let limit_for = |per: &str| -> Option<i64> {
        limits
            .rows
            .iter()
            .filter(|r| r.who == "individual" && row_active(r, today))
            .find(|r| r.per == per || r.per == "election" || (per == "general" && r.per == "cycle"))
            .map(|r| r.amount_cents)
    };
    let mut running: HashMap<(String, &str), i64> = HashMap::new();
    let mut flagged: HashSet<(String, &str)> = HashSet::new();
    for g in &gifts {
        let k = (g.key.clone(), g.election);
        let run = running.entry(k.clone()).or_default();
        *run += g.cents;
        if let Some(limit) = limit_for(g.election) {
            if *run > limit && !flagged.contains(&k) {
                flagged.insert(k.clone());
                let d = match time::parse_date(&g.date) {
                    Ok(d) => d,
                    Err(_) => continue,
                };
                let due = d + Duration::days(60);
                let left = time::days_between(today, due);
                push(Alert {
                    key: format!("limit:{}:{}", g.key, g.election),
                    kind: "limit".into(),
                    title: format!("A donor is over the {} limit", if g.election == "primary" { "primary" } else { "per-election" }),
                    detail: format!(
                        "Their gifts for this election add up to {}, over the {} limit. Move the extra to another election (with their written OK) or refund it within 60 days.",
                        money::fmt(*run),
                        money::fmt(limit)
                    ),
                    who: hide(g.name.clone()),
                    amount_cents: Some(*run - limit),
                    date: Some(g.date.clone()),
                    due_date: Some(ds(due)),
                    days_left: Some(left),
                    route: "/finance/limits".into(),
                    tone: tone_for(Some(left)),
                });
            }
        }
    }

    // 4. Large gifts in the last weeks before the election: a 48-hour notice.
    if let Some(e) = now.election {
        // "Less than 20 days but more than 48 hours before the day of an election" (election day begins at 12:01 a.m.):
        // from the 19th day before through the 3rd day before. Loans and in-kind gifts count too (Compliance checks them).
        let open = e - Duration::days(s.late_window_days);
        let close = e - Duration::days(3);
        for g in &gifts {
            if g.cents < s.late_gift_cents {
                continue;
            }
            let d = match time::parse_date(&g.date) {
                Ok(d) => d,
                Err(_) => continue,
            };
            if d <= open || d > close {
                continue;
            }
            let due = d + Duration::days(2);
            let left = time::days_between(today, due);
            push(Alert {
                key: format!("notice48:{}", g.id),
                kind: "notice48".into(),
                title: format!("A {} gift needs a 48-hour notice", money::fmt_whole(g.cents)),
                detail: format!("Gifts of {} or more in the last {} days before the election have to be reported within 48 hours.", money::fmt_whole(s.late_gift_cents), s.late_window_days),
                who: hide(g.name.clone()),
                amount_cents: Some(g.cents),
                date: Some(g.date.clone()),
                due_date: Some(ds(due)),
                days_left: Some(left),
                route: "/finance/reports".into(),
                tone: tone_for(Some(left)),
            });
        }
    }

    // 5. Reports due in the next two weeks, or late.
    for p in db::rows(
        c,
        "SELECT id, name, due_date FROM fin_periods WHERE filed_at IS NULL AND due_date IS NOT NULL AND due_date <= ?1 ORDER BY due_date",
        [ds(today + Duration::days(14))],
    )? {
        let due = time::parse_date(p["due_date"].as_str().unwrap_or(""))?;
        let left = time::days_between(today, due);
        push(Alert {
            key: format!("report:{}", p["id"].as_str().unwrap_or("")),
            kind: "report".into(),
            title: if left < 0 { format!("The {} report is late", p["name"].as_str().unwrap_or("")) } else { format!("The {} report is due soon", p["name"].as_str().unwrap_or("")) },
            detail: "Check the tie-out, file it, then mark it filed.".into(),
            who: None,
            amount_cents: None,
            date: None,
            due_date: Some(ds(due)),
            days_left: Some(left),
            route: "/finance/reports".into(),
            tone: tone_for(Some(left)),
        });
    }

    out.sort_by(|a, b| a.days_left.unwrap_or(999).cmp(&b.days_left.unwrap_or(999)));
    Ok(out)
}

async fn load_done(state: &AppState) -> Result<HashSet<String>> {
    Ok(state.settings.get::<Vec<String>>("finance.alerts_done").await?.unwrap_or_default().into_iter().collect())
}

async fn alerts(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let now = Now::load(&state).await?;
    let w = Watch::load(&state).await?;
    let names = user.can(Perm::ViewDonors);
    let items = state.db.call(move |c| build_alerts(c, &now, &w, names)).await?;
    let urgent = items.iter().filter(|a| a.days_left.map(|d| d <= 3).unwrap_or(false)).count();
    Ok(Json(json!({ "items": items, "next": null, "urgent": urgent })))
}

#[derive(Deserialize)]
struct DoneIn {
    key: String,
    done: Option<bool>,
}

async fn alert_done(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<DoneIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let key: String = b.key.chars().take(200).collect();
    if key.is_empty() {
        return Err(invalid("Please pick an alert."));
    }
    let mut list: Vec<String> = state.settings.get::<Vec<String>>("finance.alerts_done").await?.unwrap_or_default();
    if b.done.unwrap_or(true) {
        if !list.contains(&key) {
            list.push(key.clone());
        }
        if list.len() > 2000 {
            let drop = list.len() - 2000;
            list.drain(0..drop);
        }
    } else {
        list.retain(|k| k != &key);
    }
    state.settings.set("finance.alerts_done", &list, Some(&user.id)).await?;
    audit::log(&state, Some(&user), "finance.alert.done", &format!("{} marked a money alert as handled", user.first_name()), None, json!({ "kind": key.split(':').next() })).await?;
    state.bus.publish("finance.alerts.changed", json!({}));
    Ok(Json(json!({ "ok": true })))
}

/// The bell for legal timers with 3 days or less left (once per alert). Titles never carry a donor's name.
pub async fn send_timer_notices(state: &AppState) -> Result<usize> {
    let now = Now::load(state).await?;
    let w = Watch::load(state).await?;
    let list = state.db.call(move |c| build_alerts(c, &now, &w, false)).await?;
    let mut sent: Vec<String> = state.settings.get::<Vec<String>>("finance.alerts_notified").await?.unwrap_or_default();
    let mut n = 0;
    for a in list.iter().filter(|a| a.kind != "report" && a.days_left.map(|d| (0..=3).contains(&d)).unwrap_or(false)) {
        if sent.contains(&a.key) {
            continue;
        }
        let mut notice = Notice::new(To::Everyone, "money", &a.title);
        notice.body = Some(match a.days_left {
            Some(0) => "Due today.".to_string(),
            Some(1) => "Due tomorrow.".to_string(),
            Some(d) => format!("Due in {d} days."),
            None => String::new(),
        });
        notice.route = Some(a.route.clone());
        notice.tone = Some("warning".into());
        notify::send(state, notice).await?;
        sent.push(a.key.clone());
        n += 1;
    }
    if n > 0 {
        if sent.len() > 2000 {
            let drop = sent.len() - 2000;
            sent.drain(0..drop);
        }
        state.settings.set("finance.alerts_notified", &sent, None).await?;
    }
    Ok(n)
}
