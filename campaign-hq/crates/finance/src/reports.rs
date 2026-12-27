//! Reporting periods and deadlines, the report tie-out (FEC Form 3 summary lines and a simple state profile),
//! and the exports a treasurer needs: itemized receipts and disbursements.

use std::collections::HashMap;

use chrono::{Duration, NaiveDate};
use hq_core::chrono_tz::Tz;
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::calc;
use crate::common::{self, clean, csv_cell, csv_money, ds, FinSettings, Now};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/periods", get(list_periods).post(add_period))
        .route("/periods/presets", post(add_presets))
        .route("/periods/{id}", patch(edit_period).delete(remove_period))
        .route("/periods/{id}/file", post(file_period))
        .route("/reports/tieout", get(tieout))
        .route("/reports/profiles/state", get(get_state_profile).put(put_state_profile))
        .route("/reports/itemized", get(itemized))
        .route("/reports/itemized/export", get(itemized_csv))
        .route("/reports/disbursements", get(disbursements))
        .route("/reports/disbursements/export", get(disbursements_csv))
}

// ---------------------------------------------------------------- periods

async fn list_periods(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let now = Now::load(&state).await?;
    let today = ds(now.today);
    let mut items = state
        .db
        .call(|c| db::rows(c, "SELECT id, name, report_code, start_date, end_date, due_date, filed_at, notes, reminders_json FROM fin_periods ORDER BY start_date, due_date", []))
        .await?;
    for p in items.iter_mut() {
        let due = p["due_date"].as_str().and_then(|d| time::parse_date(d).ok());
        let days = due.map(|d| time::days_between(now.today, d));
        p["days_left"] = json!(days);
        let status = if !p["filed_at"].is_null() {
            "filed"
        } else if p["end_date"].as_str().map(|e| e >= today.as_str()).unwrap_or(false) {
            "open"
        } else if days.map(|d| d < 0).unwrap_or(false) {
            "late"
        } else {
            "due"
        };
        p["status"] = json!(status);
    }
    let next = items.iter().find(|p| p["filed_at"].is_null() && p["days_left"].as_i64().map(|d| d >= 0).unwrap_or(false)).cloned();
    Ok(Json(json!({ "items": items, "next": null, "upcoming": next, "election_date": now.election.map(ds) })))
}

#[derive(Deserialize, Default)]
struct PeriodIn {
    name: Option<String>,
    report_code: Option<String>,
    start_date: Option<String>,
    end_date: Option<String>,
    due_date: Option<String>,
    notes: Option<String>,
}

fn check_period(start: &str, end: &str, due: Option<&str>) -> Result<()> {
    let s = time::parse_date(start)?;
    let e = time::parse_date(end)?;
    if e < s {
        return Err(invalid("The period ends before it starts."));
    }
    if let Some(d) = due.filter(|d| !d.is_empty()) {
        time::parse_date(d)?;
    }
    Ok(())
}

async fn add_period(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PeriodIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let name = clean(b.name, 80).ok_or_else(|| invalid("Please name the report, like \"October quarterly\"."))?;
    let start = clean(b.start_date, 10).ok_or_else(|| invalid("Please pick the first day the report covers."))?;
    let end = clean(b.end_date, 10).ok_or_else(|| invalid("Please pick the last day the report covers."))?;
    let due = clean(b.due_date, 10);
    check_period(&start, &end, due.as_deref())?;
    let id = ids::new_id("fper");
    let (pid, n2) = (id.clone(), name.clone());
    let (code, notes) = (clean(b.report_code, 12), clean(b.notes, 300));
    state
        .db
        .tx(move |tx| {
            tx.execute(
                "INSERT INTO fin_periods (id, name, report_code, start_date, end_date, due_date, notes) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![pid, n2, code, start, end, due, notes],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "finance.period.added", &format!("{} added the report {}", user.first_name(), name), Some(("period", &id)), json!({})).await?;
    state.bus.publish("finance.period.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

async fn edit_period(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<PeriodIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let pid = id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let cur = db::row(tx, "SELECT name, start_date, end_date, due_date FROM fin_periods WHERE id = ?1", [&pid])?.ok_or_else(|| not_found("report"))?;
            let start = clean(b.start_date, 10).unwrap_or_else(|| cur["start_date"].as_str().unwrap_or("").to_string());
            let end = clean(b.end_date, 10).unwrap_or_else(|| cur["end_date"].as_str().unwrap_or("").to_string());
            let due = match b.due_date {
                Some(d) => clean(Some(d), 10),
                None => cur["due_date"].as_str().map(str::to_string),
            };
            check_period(&start, &end, due.as_deref())?;
            let name = clean(b.name, 80).unwrap_or_else(|| cur["name"].as_str().unwrap_or("").to_string());
            tx.execute(
                "UPDATE fin_periods SET name = ?2, start_date = ?3, end_date = ?4, due_date = ?5, reminders_json = CASE WHEN due_date IS ?5 THEN reminders_json ELSE '[]' END WHERE id = ?1",
                params![pid, name, start, end, due],
            )?;
            if let Some(c) = b.report_code {
                tx.execute("UPDATE fin_periods SET report_code = ?2 WHERE id = ?1", params![pid, clean(Some(c), 12)])?;
            }
            if let Some(n) = b.notes {
                tx.execute("UPDATE fin_periods SET notes = ?2 WHERE id = ?1", params![pid, clean(Some(n), 300)])?;
            }
            Ok(name)
        })
        .await?;
    audit::log(&state, Some(&user), "finance.period.changed", &format!("{} changed the report {}", user.first_name(), name), Some(("period", &id)), json!({})).await?;
    state.bus.publish("finance.period.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

async fn remove_period(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let pid = id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let n: Option<String> = tx.query_row("SELECT name FROM fin_periods WHERE id = ?1", [&pid], |r| r.get(0)).optional()?;
            let n = n.ok_or_else(|| not_found("report"))?;
            tx.execute("DELETE FROM fin_periods WHERE id = ?1", [&pid])?;
            Ok(n)
        })
        .await?;
    audit::log(&state, Some(&user), "finance.period.removed", &format!("{} removed the report {}", user.first_name(), name), Some(("period", &id)), json!({})).await?;
    state.bus.publish("finance.period.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

#[derive(Deserialize)]
struct PresetIn {
    profile: String,
    year: Option<i32>,
}

/// Adds a year of reports from a preset (federal, Colorado, Connecticut or New York). Reports already there (same code and
/// dates) are skipped.
async fn add_presets(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PresetIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let now = Now::load(&state).await?;
    let year = b.year.unwrap_or_else(|| now.election.map(|e| chrono::Datelike::year(&e)).unwrap_or(chrono::Datelike::year(&now.today)));
    if !(2020..=2040).contains(&year) {
        return Err(invalid("Please pick a year between 2020 and 2040."));
    }
    let list = match b.profile.as_str() {
        "fec" => calc::fec_periods(year, now.election),
        "co" => calc::co_periods(year),
        "ct" => calc::ct_periods(year, now.election),
        "ny" => calc::ny_periods(year, now.election),
        _ => return Err(invalid("Please pick federal, Colorado, Connecticut or New York.")),
    };
    if list.is_empty() {
        return Err(invalid("Colorado's dates for that year are not published yet. Add them with Add one."));
    }
    let label = match b.profile.as_str() {
        "fec" => "federal",
        "co" => "Colorado",
        "ct" => "Connecticut",
        _ => "New York",
    };
    let added = state
        .db
        .tx(move |tx| {
            let mut n = 0;
            for p in list {
                let dup: i64 = db::one(tx, "SELECT COUNT(*) FROM fin_periods WHERE report_code = ?1 AND start_date = ?2 AND end_date = ?3", params![p.report_code, p.start_date, p.end_date])?;
                if dup > 0 {
                    continue;
                }
                tx.execute(
                    "INSERT INTO fin_periods (id, name, report_code, start_date, end_date, due_date, notes) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![ids::new_id("fper"), format!("{} {}", p.name, year), p.report_code, p.start_date, p.end_date, p.due_date, p.notes],
                )?;
                n += 1;
            }
            Ok(n)
        })
        .await?;
    audit::log(&state, Some(&user), "finance.period.presets", &format!("{} added {} {} report dates for {}", user.first_name(), added, label, year), None, json!({})).await?;
    state.bus.publish("finance.period.changed", json!({}));
    Ok(Json(json!({ "added": added, "year": year })))
}

#[derive(Deserialize, Default)]
struct FileIn {
    filed: Option<bool>,
}

/// Marks a report filed (keeping a copy of the tie-out numbers at that moment) or not filed.
async fn file_period(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<FileIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let filed = b.filed.unwrap_or(true);
    let now = Now::load(&state).await?;
    let s = FinSettings::load(&state).await?;
    let pid = id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let p = db::row(tx, "SELECT name, start_date, end_date FROM fin_periods WHERE id = ?1", [&pid])?.ok_or_else(|| not_found("report"))?;
            if filed {
                let f = time::parse_date(p["start_date"].as_str().unwrap_or(""))?;
                let t = time::parse_date(p["end_date"].as_str().unwrap_or(""))?;
                let snap = build_tieout(tx, now.tz, &s, f, t)?;
                tx.execute("UPDATE fin_periods SET filed_at = ?2, snapshot_json = ?3 WHERE id = ?1", params![pid, time::now(), snap.to_string()])?;
            } else {
                tx.execute("UPDATE fin_periods SET filed_at = NULL WHERE id = ?1", params![pid])?;
            }
            Ok(p["name"].as_str().unwrap_or("").to_string())
        })
        .await?;
    let what = if filed { "marked the report {} as filed" } else { "marked the report {} as not filed yet" };
    audit::log(&state, Some(&user), "finance.period.filed", &format!("{} {}", user.first_name(), what.replace("{}", &name)), Some(("period", &id)), json!({})).await?;
    state.bus.publish("finance.period.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id, "filed": filed })))
}

/// The bell, 7, 3 and 1 days before each report not yet filed is due (once each; a report added late gets one).
pub async fn send_reminders(state: &AppState) -> Result<usize> {
    let now = Now::load(state).await?;
    let today = now.today;
    let due = state
        .db
        .tx(move |tx| {
            let rows = db::rows(
                tx,
                "SELECT id, name, due_date, reminders_json FROM fin_periods WHERE filed_at IS NULL AND due_date IS NOT NULL AND due_date >= ?1 AND due_date <= ?2",
                params![ds(today), ds(today + Duration::days(7))],
            )?;
            let mut out = Vec::new();
            for r in rows {
                let d = match r["due_date"].as_str().and_then(|s| time::parse_date(s).ok()) {
                    Some(d) => d,
                    None => continue,
                };
                let left = time::days_between(today, d);
                let mut sent: Vec<i64> = serde_json::from_value(r["reminders"].clone()).unwrap_or_default();
                let mark = [1i64, 3, 7].into_iter().find(|t| left <= *t);
                if let Some(m) = mark {
                    if !sent.contains(&m) {
                        for t in [1i64, 3, 7] {
                            if t >= m && !sent.contains(&t) {
                                sent.push(t);
                            }
                        }
                        tx.execute("UPDATE fin_periods SET reminders_json = ?2 WHERE id = ?1", params![r["id"].as_str(), serde_json::to_string(&sent)?])?;
                        out.push((r["id"].as_str().unwrap_or("").to_string(), r["name"].as_str().unwrap_or("").to_string(), left, d));
                    }
                }
            }
            Ok(out)
        })
        .await?;
    for (id, name, left, d) in &due {
        let when = match left {
            0 => "today".to_string(),
            1 => "tomorrow".to_string(),
            n => format!("in {n} days"),
        };
        let mut n = Notice::new(To::Everyone, "money", &format!("The {name} report is due {when}"));
        n.body = Some(format!("Due {}. Check the tie-out, then mark it filed once it is in.", d.format("%B %-d")));
        n.route = Some("/finance/reports".into());
        n.tone = Some(if *left <= 1 { "warning".into() } else { "info".into() });
        notify::send(state, n).await?;
        state.bus.publish("finance.period.changed", json!({ "id": id }));
    }
    Ok(due.len())
}

// ---------------------------------------------------------------- the tie-out

/// The report line of money in. A gift marked as from a PAC, a party or the candidate goes on its own line even when it
/// was filed under checks or has no category; a person's gift with no category still counts as a person's gift.
pub(crate) const LINE_IN: &str = "CASE WHEN COALESCE(k.report_line, '') IN ('', '11a') AND t.contributor_type = 'pac' THEN '11c'
     WHEN COALESCE(k.report_line, '') IN ('', '11a') AND t.contributor_type = 'party' THEN '11b'
     WHEN COALESCE(k.report_line, '') IN ('', '11a') AND t.contributor_type = 'candidate' THEN '11d'
     WHEN COALESCE(k.report_line, '') != '' THEN k.report_line WHEN t.contributor_type = 'individual' THEN '11a' ELSE '15' END";

/// Every individual gift from the cycle start to `t`: (key, date, cents, from ActBlue, row).
fn individual_gifts(c: &Connection, cycle: NaiveDate, t: NaiveDate, net_fees: bool) -> Result<Vec<(String, String, i64, bool, Value)>> {
    let mut out = Vec::new();
    let ab = db::rows(
        c,
        "SELECT receipt_id, lineitem_id, donor_id, first_name, last_name, email, addr1, city, state, zip, employer, occupation,
                local_date, amount_cents, COALESCE(fee_cents,0) AS fee_cents
         FROM ab_contributions WHERE local_date >= ?1 AND local_date <= ?2",
        params![ds(cycle), ds(t)],
    )?;
    for r in ab {
        let cents = r["amount_cents"].as_i64().unwrap_or(0) - if net_fees { r["fee_cents"].as_i64().unwrap_or(0) } else { 0 };
        out.push((common::ab_person_key(&r), r["local_date"].as_str().unwrap_or("").to_string(), cents, true, r));
    }
    let led = db::rows(
        c,
        &format!("SELECT t.id, t.date, t.amount_cents, t.payee, t.contributor_addr, t.contributor_city, t.contributor_state, t.contributor_zip,
                t.contributor_employer, t.contributor_occupation, t.in_kind, t.memo
         FROM fin_transactions t LEFT JOIN fin_categories k ON k.id = t.category_id
         WHERE t.deleted_at IS NULL AND t.direction = 'in' AND t.date >= ?1 AND t.date <= ?2
           AND ({LINE_IN}) = '11a'"),
        params![ds(cycle), ds(t)],
    )?;
    let people = common::People::load(c)?;
    for r in led {
        let key = people.key(r["payee"].as_str().unwrap_or(""), r["contributor_zip"].as_str().unwrap_or(""));
        out.push((key, r["date"].as_str().unwrap_or("").to_string(), r["amount_cents"].as_i64().unwrap_or(0), false, r));
    }
    Ok(out)
}

/// The amounts every report line is built from, for days `f` to `t`.
pub(crate) fn buckets(c: &Connection, tz: Tz, s: &FinSettings, f: NaiveDate, t: NaiveDate) -> Result<HashMap<&'static str, i64>> {
    let mut b: HashMap<&'static str, i64> = HashMap::new();
    let net_fees = !s.fees_as_spending;
    // Individuals, split by whether their cycle total passes the listing line by the end of the period.
    let gifts = individual_gifts(c, s.cycle().min(f), t, net_fees)?;
    let mut agg: HashMap<String, i64> = HashMap::new();
    for (k, _, cents, _, _) in &gifts {
        *agg.entry(k.clone()).or_default() += cents;
    }
    let (fs, ts) = (ds(f), ds(t));
    let (mut item, mut unitem) = (0i64, 0i64);
    for (k, d, cents, _, _) in &gifts {
        if d.as_str() < fs.as_str() || d.as_str() > ts.as_str() {
            continue;
        }
        if agg.get(k).copied().unwrap_or(0) > s.itemize_cents {
            item += cents;
        } else {
            unitem += cents;
        }
    }
    b.insert("itemized_individual", item);
    b.insert("unitemized_individual", unitem);
    b.insert("individual", item + unitem);
    // The ledger, by each category's report line. No category: money in is "other receipts", money out is spending.
    let rows = db::rows(
        c,
        &format!("SELECT t.direction, CASE WHEN t.direction = 'in' THEN {LINE_IN} WHEN COALESCE(k.report_line, '') != '' THEN k.report_line ELSE '17' END AS line, t.in_kind, SUM(t.amount_cents) AS cents
         FROM fin_transactions t LEFT JOIN fin_categories k ON k.id = t.category_id
         WHERE t.deleted_at IS NULL AND t.date >= ?1 AND t.date <= ?2
         GROUP BY t.direction, line, t.in_kind"),
        params![fs, ts],
    )?;
    let mut line = |k: &'static str, v: i64| *b.entry(k).or_default() += v;
    for r in &rows {
        let cents = r["cents"].as_i64().unwrap_or(0);
        let in_kind = r["in_kind"].as_i64() == Some(1);
        match (r["direction"].as_str().unwrap_or(""), r["line"].as_str().unwrap_or("")) {
            ("in", "11a") => {
                // Ledger gifts from people are already counted in the individual split above.
                if in_kind {
                    line("operating", cents); // a gift of goods or services is spending too
                }
            }
            ("in", l) => {
                let k = match l {
                    "11b" => "party",
                    "11c" => "pac",
                    "11d" => "candidate_gift",
                    "12" => "transfer_in",
                    "13a" => "candidate_loan",
                    "13b" => "other_loan",
                    "14" => "offsets",
                    _ => "other_receipts",
                };
                line(k, cents);
                if in_kind {
                    line("operating", cents);
                }
            }
            (_, l) => {
                let k = match l {
                    "18" => "transfer_out",
                    "19a" => "repay_candidate",
                    "19b" => "repay_other",
                    "20a" => "refunds",
                    "20b" => "refunds_party",
                    "20c" => "refunds_committee",
                    "21" => "other_out",
                    _ => "operating",
                };
                line(k, cents);
            }
        }
    }
    let ab = common::ab_sums(c, f, t, tz)?;
    if s.fees_as_spending {
        line("operating", ab.fees_cents);
    }
    line("refunds", ab.refunds_cents);
    if s.fees_as_spending {
        b.insert("fees", ab.fees_cents);
    }
    let g = |b: &HashMap<&str, i64>, k: &str| b.get(k).copied().unwrap_or(0);
    let contributions = g(&b, "individual") + g(&b, "party") + g(&b, "pac") + g(&b, "candidate_gift");
    let loans = g(&b, "candidate_loan") + g(&b, "other_loan");
    let receipts = contributions + g(&b, "transfer_in") + loans + g(&b, "offsets") + g(&b, "other_receipts");
    let refunds = g(&b, "refunds") + g(&b, "refunds_party") + g(&b, "refunds_committee");
    let repay = g(&b, "repay_candidate") + g(&b, "repay_other");
    let disb = g(&b, "operating") + g(&b, "transfer_out") + repay + refunds + g(&b, "other_out");
    // Cash at the start (end of the day before), on the "when given" basis the report uses.
    let start_cash = common::cash_at(c, f - Duration::days(1), tz, false)?.total_cents;
    b.insert("contributions", contributions);
    b.insert("loans", loans);
    b.insert("total_receipts", receipts);
    b.insert("total_refunds", refunds);
    b.insert("total_repay", repay);
    b.insert("total_disbursements", disb);
    b.insert("cash_start", start_cash);
    b.insert("cash_end", start_cash + receipts - disb);
    b.insert("debts", common::debts_open(c)?);
    Ok(b)
}

/// FEC Form 3 summary lines: (line, label, bucket or formula).
const FEC_LINES: &[(&str, &str, &str)] = &[
    ("6a", "Total contributions (other than loans)", "contributions"),
    ("6b", "Total contribution refunds", "total_refunds"),
    ("6c", "Net contributions (6a minus 6b)", "=6a-6b"),
    ("7a", "Total operating expenditures", "operating"),
    ("7b", "Total offsets to operating expenditures", "offsets"),
    ("7c", "Net operating expenditures (7a minus 7b)", "=7a-7b"),
    ("8", "Cash on hand at close of period", "cash_end"),
    ("9", "Debts owed to the committee", "zero"),
    ("10", "Debts owed by the committee", "debts"),
    ("11a(i)", "Individuals, itemized", "itemized_individual"),
    ("11a(ii)", "Individuals, unitemized", "unitemized_individual"),
    ("11a(iii)", "Individuals, total", "individual"),
    ("11b", "Political party committees", "party"),
    ("11c", "Other political committees (such as PACs)", "pac"),
    ("11d", "The candidate", "candidate_gift"),
    ("11e", "Total contributions", "contributions"),
    ("12", "Transfers from other authorized committees", "transfer_in"),
    ("13a", "Loans made or guaranteed by the candidate", "candidate_loan"),
    ("13b", "All other loans", "other_loan"),
    ("13c", "Total loans", "loans"),
    ("14", "Offsets to operating expenditures", "offsets"),
    ("15", "Other receipts", "other_receipts"),
    ("16", "Total receipts", "total_receipts"),
    ("17", "Operating expenditures", "operating"),
    ("18", "Transfers to other authorized committees", "transfer_out"),
    ("19a", "Repayments of loans made or guaranteed by the candidate", "repay_candidate"),
    ("19b", "Repayments of all other loans", "repay_other"),
    ("19c", "Total loan repayments", "total_repay"),
    ("20a", "Refunds to individuals", "refunds"),
    ("20b", "Refunds to political party committees", "refunds_party"),
    ("20c", "Refunds to other political committees", "refunds_committee"),
    ("20d", "Total contribution refunds", "total_refunds"),
    ("21", "Other disbursements", "other_out"),
    ("22", "Total disbursements", "total_disbursements"),
    ("23", "Cash on hand at beginning of period", "cash_start"),
    ("24", "Total receipts this period", "total_receipts"),
    ("25", "Subtotal (23 plus 24)", "=23+24"),
    ("26", "Total disbursements this period", "total_disbursements"),
    ("27", "Cash on hand at close of period", "cash_end"),
];

fn fec_lines(a: &HashMap<&'static str, i64>, b: &HashMap<&'static str, i64>) -> Vec<Value> {
    let mut done: HashMap<&str, (i64, i64)> = HashMap::new();
    let mut out = Vec::new();
    for (code, label, src) in FEC_LINES {
        let pick = |m: &HashMap<&'static str, i64>| m.get(src).copied().unwrap_or(0);
        let (va, vb) = match *src {
            "zero" => (0, 0),
            "=6a-6b" => (done["6a"].0 - done["6b"].0, done["6a"].1 - done["6b"].1),
            "=7a-7b" => (done["7a"].0 - done["7b"].0, done["7a"].1 - done["7b"].1),
            "=23+24" => (done["23"].0 + done["24"].0, done["23"].1 + done["24"].1),
            _ => (pick(a), pick(b)),
        };
        done.insert(code, (va, vb));
        let section = match *code {
            "6a" | "6b" | "6c" | "7a" | "7b" | "7c" | "8" | "9" | "10" => "Summary",
            "23" | "24" | "25" | "26" | "27" => "Cash on hand",
            c if c.starts_with("1") && c.len() <= 8 && (c.starts_with("11") || c.starts_with("12") || c.starts_with("13") || c.starts_with("14") || c.starts_with("15") || c.starts_with("16")) => "Receipts",
            _ => "Disbursements",
        };
        out.push(json!({ "line": code, "label": label, "section": section, "period_cents": va, "cycle_cents": vb }));
    }
    out
}

/// What a state profile line can add up.
const SOURCES: &[(&str, &str)] = &[
    ("cash_start", "Cash at the start"),
    ("itemized_individual", "Gifts from people listed by name"),
    ("unitemized_individual", "Gifts from people not listed"),
    ("individual", "All gifts from people"),
    ("party", "Party committees"),
    ("pac", "PACs and other committees"),
    ("candidate_gift", "The candidate's own money"),
    ("transfer_in", "Transfers in"),
    ("candidate_loan", "Loans from the candidate"),
    ("other_loan", "Other loans"),
    ("offsets", "Refunds and rebates from vendors"),
    ("other_receipts", "Other money in"),
    ("total_receipts", "All money in"),
    ("operating", "Campaign spending"),
    ("transfer_out", "Transfers out"),
    ("repay_candidate", "Loan repayments to the candidate"),
    ("repay_other", "Other loan repayments"),
    ("total_refunds", "Refunds to donors"),
    ("other_out", "Other money out"),
    ("total_disbursements", "All money out"),
    ("cash_end", "Cash at the end"),
    ("debts", "Money still owed"),
];

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProfileLine {
    pub code: String,
    pub label: String,
    pub sources: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Profile {
    pub name: String,
    pub note: String,
    pub lines: Vec<ProfileLine>,
}

fn default_state_profile() -> Profile {
    let l = |code: &str, label: &str, s: &[&str]| ProfileLine { code: code.into(), label: label.into(), sources: s.iter().map(|x| x.to_string()).collect() };
    Profile {
        name: "State summary page".into(),
        note: "A plain starting layout. Match the line numbers and labels to your state's form, and check with your treasurer.".into(),
        lines: vec![
            l("1", "Cash on hand at the start", &["cash_start"]),
            l("2", "Gifts from people, itemized", &["itemized_individual"]),
            l("3", "Gifts from people, not itemized", &["unitemized_individual"]),
            l("4", "Gifts from committees", &["party", "pac"]),
            l("5", "Candidate's own money and loans", &["candidate_gift", "candidate_loan"]),
            l("6", "Other money in", &["transfer_in", "other_loan", "offsets", "other_receipts"]),
            l("7", "Total money in", &["total_receipts"]),
            l("8", "Spending", &["operating", "other_out", "transfer_out"]),
            l("9", "Refunds and loan repayments", &["total_refunds", "repay_candidate", "repay_other"]),
            l("10", "Total money out", &["total_disbursements"]),
            l("11", "Cash on hand at the end", &["cash_end"]),
            l("12", "Money still owed", &["debts"]),
        ],
    }
}

async fn load_state_profile(state: &AppState) -> Result<Profile> {
    Ok(state.settings.get::<Profile>("finance.profile.state").await?.unwrap_or_else(default_state_profile))
}

#[derive(Deserialize, Default)]
struct TieQ {
    from: Option<String>,
    to: Option<String>,
    period_id: Option<String>,
    profile: Option<String>,
}

pub fn build_tieout(c: &Connection, tz: Tz, s: &FinSettings, f: NaiveDate, t: NaiveDate) -> Result<Value> {
    let a = buckets(c, tz, s, f, t)?;
    let cyc = s.cycle().min(f);
    let mut b = buckets(c, tz, s, cyc, t)?;
    // Cycle column: the cash lines are for the same end date, starting from the cycle's start.
    b.insert("cash_end", a["cash_end"]);
    let book_cash = common::cash_at(c, t, tz, false)?.total_cents;
    let uncategorized: i64 = db::one(c, "SELECT COUNT(*) FROM fin_transactions WHERE deleted_at IS NULL AND category_id IS NULL AND date >= ?1 AND date <= ?2", params![ds(f), ds(t)])?;
    let missing: i64 = db::one(
        c,
        "SELECT COUNT(*) FROM ab_contributions WHERE local_date >= ?1 AND local_date <= ?2 AND (COALESCE(employer,'') = '' OR COALESCE(occupation,'') = '')",
        params![ds(f), ds(t)],
    )?;
    let weak = db::rows(
        c,
        "SELECT t.memo FROM fin_transactions t WHERE t.deleted_at IS NULL AND t.direction = 'out' AND t.date >= ?1 AND t.date <= ?2",
        params![ds(f), ds(t)],
    )?
    .iter()
    .filter(|r| calc::weak_purpose(r["memo"].as_str().unwrap_or("")))
    .count();
    // Checks and cash: the people listed by name on this report whose job is not written down.
    let typed_missing = itemized_rows(c, s, f, t)?.iter().filter(|r| r["source"] == "Ledger" && r["missing_details"] == true).count() as i64;
    let missing_text = match (missing, typed_missing) {
        (0, 0) => "Every ActBlue gift, and every check or cash gift listed by name, has an employer and occupation.".to_string(),
        (a, 0) => format!("{} missing an employer or occupation. Ask the donors.", if a == 1 { "1 ActBlue gift is".into() } else { format!("{a} ActBlue gifts are") }),
        (0, l) => format!("{} missing an employer or occupation. Ask the donors.", if l == 1 { "1 check or cash gift is".into() } else { format!("{l} check or cash gifts are") }),
        (a, l) => format!("{} gifts are missing an employer or occupation ({a} from ActBlue, {l} by check or cash). Ask the donors.", a + l),
    };
    let checks = vec![
        json!({ "ok": a["cash_end"] == book_cash, "title": "Cash at the end matches the books",
                 "detail": format!("The report ends with {}; the books say {} on {}.", money::fmt(a["cash_end"]), money::fmt(book_cash), t.format("%B %-d, %Y")) }),
        json!({ "ok": uncategorized == 0, "title": "Every entry has a category",
                 "detail": if uncategorized == 0 { "Nothing is waiting for a category.".to_string() } else { format!("{} no category yet, so the report puts that money on the other receipts or operating spending lines.", if uncategorized == 1 { "1 entry has".to_string() } else { format!("{uncategorized} entries have") }) } }),
        json!({ "ok": missing + typed_missing == 0, "title": "Donor details are complete", "detail": missing_text }),
        json!({ "ok": weak == 0, "title": "Every payment says what it was for",
                 "detail": if weak == 0 { "No vague descriptions.".to_string() } else { format!("{} no clear purpose, such as \"misc\", \"expenses\" or nothing at all.", if weak == 1 { "1 payment has".to_string() } else { format!("{weak} payments have") }) } }),
    ];
    Ok(json!({
        "from": ds(f),
        "to": ds(t),
        "cycle_from": ds(cyc),
        "lines": fec_lines(&a, &b),
        "period": a,
        "cycle": b,
        "book_cash_cents": book_cash,
        "checks": checks,
        "fees_as_spending": s.fees_as_spending,
        "itemize_cents": s.itemize_cents,
        "notes": [
            "Gifts count on the day they were given, whichever way the dashboard counts ActBlue money.",
            if s.fees_as_spending { "ActBlue's fees are on line 17 as spending, and gifts are at their full amount. Ask your treasurer whether that is how your committee reports them." } else { "Gifts are counted after ActBlue's fees. Ask your treasurer whether that is how your committee reports them." },
            "Gifts of goods or services are counted on both sides (as a gift and as spending), so they do not change cash.",
            "People are listed by name once their total for the cycle passes the listing line.",
        ],
    }))
}

async fn tieout(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<TieQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let now = Now::load(&state).await?;
    let s = FinSettings::load(&state).await?;
    let profile = if q.profile.as_deref() == Some("state") { Some(load_state_profile(&state).await?) } else { None };
    let (f, t, period) = match q.period_id.as_deref().filter(|s| !s.is_empty()) {
        Some(pid) => {
            let pid = pid.to_string();
            let p = state.db.call(move |c| db::row(c, "SELECT * FROM fin_periods WHERE id = ?1", [&pid])?.ok_or_else(|| not_found("report"))).await?;
            (time::parse_date(p["start_date"].as_str().unwrap_or(""))?, time::parse_date(p["end_date"].as_str().unwrap_or(""))?, Some(p))
        }
        None => {
            let (f, t) = common::RangeQ { from: q.from, to: q.to }.resolve(now.today)?;
            (f, t, None)
        }
    };
    let mut v = state.db.call(move |c| build_tieout(c, now.tz, &s, f, t)).await?;
    if let Some(p) = profile {
        let lines: Vec<Value> = p
            .lines
            .iter()
            .map(|l| {
                let sum = |side: &str| -> i64 { l.sources.iter().map(|k| v[side][k.as_str()].as_i64().unwrap_or(0)).sum() };
                json!({ "line": l.code, "label": l.label, "section": "Summary", "period_cents": sum("period"), "cycle_cents": sum("cycle") })
            })
            .collect();
        v["lines"] = json!(lines);
        v["profile"] = json!({ "name": p.name, "note": p.note });
    }
    v["period_row"] = json!(period);
    Ok(Json(v))
}

async fn get_state_profile(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let p = load_state_profile(&state).await?;
    let sources: Vec<Value> = SOURCES.iter().map(|(k, l)| json!({ "key": k, "label": l })).collect();
    Ok(Json(json!({ "profile": p, "sources": sources })))
}

async fn put_state_profile(State(state): State<AppState>, AuthUser(user): AuthUser, Json(mut p): Json<Profile>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    p.name = clean(Some(p.name), 80).ok_or_else(|| invalid("Please name the layout."))?;
    p.note = clean(Some(p.note), 300).unwrap_or_default();
    if p.lines.is_empty() || p.lines.len() > 60 {
        return Err(invalid("A layout needs between 1 and 60 lines."));
    }
    for l in p.lines.iter_mut() {
        l.code = clean(Some(l.code.clone()), 12).unwrap_or_default();
        l.label = clean(Some(l.label.clone()), 120).ok_or_else(|| invalid("Every line needs a label."))?;
        l.sources.retain(|s| SOURCES.iter().any(|(k, _)| k == s));
        l.sources.dedup();
    }
    state.settings.set("finance.profile.state", &p, Some(&user.id)).await?;
    audit::log(&state, Some(&user), "finance.profile.changed", &format!("{} changed the state report layout", user.first_name()), None, json!({})).await?;
    state.bus.publish("finance.settings.changed", json!({}));
    Ok(Json(json!({ "profile": p })))
}

// ---------------------------------------------------------------- itemized receipts

fn itemized_rows(c: &Connection, s: &FinSettings, f: NaiveDate, t: NaiveDate) -> Result<Vec<Value>> {
    let gifts = individual_gifts(c, s.cycle().min(f), t, false)?;
    let mut agg: HashMap<String, i64> = HashMap::new();
    let mut running: HashMap<String, i64> = HashMap::new();
    let mut sorted = gifts;
    sorted.sort_by(|a, b| a.1.cmp(&b.1));
    for (k, _, cents, _, _) in &sorted {
        *agg.entry(k.clone()).or_default() += cents;
    }
    let (fs, ts) = (ds(f), ds(t));
    let mut out = Vec::new();
    for (k, d, cents, from_ab, r) in &sorted {
        let run = running.entry(k.clone()).or_default();
        *run += cents;
        if d.as_str() < fs.as_str() || d.as_str() > ts.as_str() || agg[k] <= s.itemize_cents {
            continue;
        }
        let (name, addr, city, st, zip, emp, occ) = if *from_ab {
            (
                format!("{} {}", r["first_name"].as_str().unwrap_or(""), r["last_name"].as_str().unwrap_or("")).trim().to_string(),
                r["addr1"].clone(),
                r["city"].clone(),
                r["state"].clone(),
                r["zip"].clone(),
                r["employer"].clone(),
                r["occupation"].clone(),
            )
        } else {
            (
                r["payee"].as_str().unwrap_or("").to_string(),
                r["contributor_addr"].clone(),
                r["contributor_city"].clone(),
                r["contributor_state"].clone(),
                r["contributor_zip"].clone(),
                r["contributor_employer"].clone(),
                r["contributor_occupation"].clone(),
            )
        };
        let missing = emp.as_str().map(|s| s.trim().is_empty()).unwrap_or(true) || occ.as_str().map(|s| s.trim().is_empty()).unwrap_or(true);
        out.push(json!({
            "date": d, "name": name, "addr1": addr, "city": city, "state": st, "zip": zip, "employer": emp, "occupation": occ,
            "amount_cents": cents, "aggregate_cents": *run, "source": if *from_ab { "ActBlue" } else { "Ledger" },
            "in_kind": r["in_kind"].as_i64() == Some(1), "missing_details": missing,
        }));
    }
    out.sort_by(|a, b| a["name"].as_str().unwrap_or("").to_lowercase().cmp(&b["name"].as_str().unwrap_or("").to_lowercase()).then(a["date"].as_str().cmp(&b["date"].as_str())));
    Ok(out)
}

async fn itemized(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<common::RangeQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let now = Now::load(&state).await?;
    let s = FinSettings::load(&state).await?;
    let (f, t) = q.resolve(now.today)?;
    let th = s.itemize_cents;
    let rows = state.db.call(move |c| itemized_rows(c, &s, f, t)).await?;
    let total: i64 = rows.iter().map(|r| r["amount_cents"].as_i64().unwrap_or(0)).sum();
    let missing = rows.iter().filter(|r| r["missing_details"] == true).count();
    Ok(Json(json!({ "items": rows, "next": null, "total_cents": total, "missing": missing, "itemize_cents": th, "from": ds(f), "to": ds(t) })))
}

async fn itemized_csv(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<common::RangeQ>) -> Result<axum::response::Response> {
    user.need(Perm::ExportData)?;
    user.need(Perm::ViewDonors)?;
    let now = Now::load(&state).await?;
    let s = FinSettings::load(&state).await?;
    let (f, t) = q.resolve(now.today)?;
    let rows = state.db.call(move |c| itemized_rows(c, &s, f, t)).await?;
    let mut out = String::from("Date,Name,Address,City,State,ZIP,Employer,Occupation,Amount,Total for the cycle,Where it came from,Gift of goods or services\n");
    for r in &rows {
        let st = |k: &str| r[k].as_str().unwrap_or("").to_string();
        let line = [
            st("date"), st("name"), st("addr1"), st("city"), st("state"), st("zip"), st("employer"), st("occupation"),
            csv_money(r["amount_cents"].as_i64().unwrap_or(0)), csv_money(r["aggregate_cents"].as_i64().unwrap_or(0)), st("source"),
            if r["in_kind"] == true { "Yes".into() } else { "No".into() },
        ];
        out.push_str(&line.iter().map(|x| csv_cell(x)).collect::<Vec<_>>().join(","));
        out.push('\n');
    }
    audit::log(&state, Some(&user), "finance.export", &format!("{} downloaded the itemized receipts ({} gifts)", user.first_name(), rows.len()), None, json!({})).await?;
    Ok(common::csv_reply(&format!("itemized-receipts-{}-to-{}.csv", ds(f), ds(t)), out))
}

// ---------------------------------------------------------------- disbursements

fn disbursement_data(c: &Connection, tz: Tz, s: &FinSettings, f: NaiveDate, t: NaiveDate, see_donors: bool) -> Result<Value> {
    let mut by_cat = db::rows(
        c,
        "SELECT COALESCE(k.name, 'No category yet') AS name, k.report_line, k.fec_code, COALESCE(k.tone,'slate') AS tone, COUNT(*) AS payments, SUM(t.amount_cents) AS cents
         FROM fin_transactions t LEFT JOIN fin_categories k ON k.id = t.category_id
         WHERE t.deleted_at IS NULL AND t.direction = 'out' AND t.date >= ?1 AND t.date <= ?2
         GROUP BY k.id ORDER BY cents DESC",
        params![ds(f), ds(t)],
    )?;
    let lines = db::rows(
        c,
        "SELECT t.id, t.date, t.amount_cents, COALESCE(v.name, t.payee, '') AS payee, t.memo, k.name AS category, k.report_line, k.fec_code,
                k.system_key, v.addr1, v.city, v.state, v.zip, t.vendor_id
         FROM fin_transactions t LEFT JOIN fin_categories k ON k.id = t.category_id LEFT JOIN fin_vendors v ON v.id = t.vendor_id
         WHERE t.deleted_at IS NULL AND t.direction = 'out' AND t.date >= ?1 AND t.date <= ?2
         ORDER BY t.date",
        params![ds(f), ds(t)],
    )?;
    // Payees whose total for the cycle passes $200 are listed one by one.
    let cyc = db::rows(
        c,
        "SELECT lower(COALESCE(v.name, t.payee, '')) AS k, SUM(t.amount_cents) AS cents FROM fin_transactions t LEFT JOIN fin_vendors v ON v.id = t.vendor_id
         WHERE t.deleted_at IS NULL AND t.direction = 'out' AND t.date >= ?1 AND t.date <= ?2 GROUP BY k",
        params![ds(s.cycle().min(f)), ds(t)],
    )?;
    let agg: HashMap<String, i64> = cyc.iter().map(|r| (r["k"].as_str().unwrap_or("").to_string(), r["cents"].as_i64().unwrap_or(0))).collect();
    let mut itemized = Vec::new();
    let mut weak = 0usize;
    for mut l in lines {
        let key = l["payee"].as_str().unwrap_or("").to_lowercase();
        let is_weak = calc::weak_purpose(l["memo"].as_str().unwrap_or(""));
        if is_weak {
            weak += 1;
        }
        l["weak_purpose"] = json!(is_weak);
        l["cycle_cents"] = json!(agg.get(&key).copied().unwrap_or(0));
        let refund = l["report_line"].as_str().is_some_and(|x| x.starts_with("20"));
        if refund && !see_donors {
            for k in ["payee", "addr1", "city", "state", "zip", "memo", "vendor_id"] {
                l[k] = Value::Null;
            }
            l["hidden"] = json!(true);
        }
        if agg.get(&key).copied().unwrap_or(0) > s.itemize_cents {
            itemized.push(l);
        }
    }
    // The rest of the tie-out's money out, so this page adds up to the same total: what never went through the ledger.
    let ab = common::ab_sums(c, f, t, tz)?;
    let goods: i64 = db::one(
        c,
        "SELECT COALESCE(SUM(amount_cents),0) FROM fin_transactions WHERE deleted_at IS NULL AND direction = 'in' AND in_kind = 1 AND date >= ?1 AND date <= ?2",
        params![ds(f), ds(t)],
    )?;
    for (name, line, cents) in [
        ("ActBlue fees", "17", if s.fees_as_spending { ab.fees_cents } else { 0 }),
        ("ActBlue refunds to donors", "20a", ab.refunds_cents),
        ("Gifts of goods or services, used", "17", goods),
    ] {
        if cents != 0 {
            by_cat.push(json!({ "name": name, "report_line": line, "fec_code": null, "tone": "slate", "payments": null, "cents": cents }));
        }
    }
    let total: i64 = by_cat.iter().map(|r| r["cents"].as_i64().unwrap_or(0)).sum();
    Ok(json!({ "from": ds(f), "to": ds(t), "by_category": by_cat, "itemized": itemized, "total_cents": total, "weak": weak, "itemize_cents": s.itemize_cents }))
}

async fn disbursements(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<common::RangeQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let now = Now::load(&state).await?;
    let s = FinSettings::load(&state).await?;
    let (f, t) = q.resolve(now.today)?;
    let see = user.can(Perm::ViewDonors);
    Ok(Json(state.db.call(move |c| disbursement_data(c, now.tz, &s, f, t, see)).await?))
}

async fn disbursements_csv(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<common::RangeQ>) -> Result<axum::response::Response> {
    user.need(Perm::ExportData)?;
    let now = Now::load(&state).await?;
    let s = FinSettings::load(&state).await?;
    let (f, t) = q.resolve(now.today)?;
    let see = user.can(Perm::ViewDonors);
    let v = state.db.call(move |c| disbursement_data(c, now.tz, &s, f, t, see)).await?;
    let mut out = String::from("By category\nCategory,Report line,FEC code,Payments,Amount\n");
    for r in v["by_category"].as_array().into_iter().flatten() {
        let st = |k: &str| r[k].as_str().unwrap_or("").to_string();
        let line = [st("name"), st("report_line"), st("fec_code"), r["payments"].as_i64().map(|n| n.to_string()).unwrap_or_default(), csv_money(r["cents"].as_i64().unwrap_or(0))];
        out.push_str(&line.iter().map(|x| csv_cell(x)).collect::<Vec<_>>().join(","));
        out.push('\n');
    }
    out.push_str(&format!("In all,,,,{}\n", csv_money(v["total_cents"].as_i64().unwrap_or(0))));
    out.push_str("\nPayees listed by name\nDate,Paid to,Address,City,State,ZIP,What it was for,Category,Report line,FEC code,Amount,Total to this payee for the cycle\n");
    for r in v["itemized"].as_array().into_iter().flatten() {
        let st = |k: &str| r[k].as_str().unwrap_or("").to_string();
        let line = [
            st("date"), st("payee"), st("addr1"), st("city"), st("state"), st("zip"), st("memo"), st("category"), st("report_line"), st("fec_code"),
            csv_money(r["amount_cents"].as_i64().unwrap_or(0)), csv_money(r["cycle_cents"].as_i64().unwrap_or(0)),
        ];
        out.push_str(&line.iter().map(|x| csv_cell(x)).collect::<Vec<_>>().join(","));
        out.push('\n');
    }
    audit::log(&state, Some(&user), "finance.export", &format!("{} downloaded the disbursements", user.first_name()), None, json!({})).await?;
    Ok(common::csv_reply(&format!("disbursements-{}-to-{}.csv", ds(f), ds(t)), out))
}
