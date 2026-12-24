//! Report preview for a period, and the two exports: a draft .fec (Form 3) for federal campaigns and a clean
//! contributions / expenditures CSV with TRACER's fields for Colorado. Both are drafts for the treasurer.

use std::collections::HashMap;

use chrono::NaiveDate;
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;
use serde_json::Map;

use super::checks::{self, Gift};
use super::fec::{self, amount, text, Record};
use super::rulesets::{CompSettings, RuleSet};
use crate::common::{csv_cell, csv_money, ds, FinSettings};

/// One line of Schedule A (an itemized receipt).
#[derive(Clone, Debug, Serialize)]
pub struct ReceiptLine {
    pub id: String,
    pub date: String,
    pub name: String,
    pub first: String,
    pub last: String,
    pub kind: String,
    pub addr: String,
    pub city: String,
    pub state: String,
    pub zip: String,
    pub employer: String,
    pub occupation: String,
    pub cents: i64,
    pub aggregate_cents: i64,
    pub election: String,
    pub conduit: Option<String>,
    pub in_kind: bool,
    pub line: &'static str,
    pub method: String,
}

/// One line of Schedule B (an itemized payment).
#[derive(Clone, Debug, Serialize)]
pub struct PaymentLine {
    pub id: String,
    pub date: String,
    pub payee: String,
    pub addr: String,
    pub city: String,
    pub state: String,
    pub zip: String,
    pub purpose: String,
    pub category: String,
    pub cents: i64,
    pub aggregate_cents: i64,
    pub line: String,
    pub fec_code: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct LoanLine {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub lender: String,
    pub original_cents: i64,
    pub balance_cents: i64,
    pub incurred: String,
    pub due: String,
}

pub struct Report {
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub totals: HashMap<&'static str, i64>,
    pub cycle_totals: HashMap<&'static str, i64>,
    pub receipts: Vec<ReceiptLine>,
    pub unitemized_cents: i64,
    pub payments: Vec<PaymentLine>,
    pub unitemized_payments_cents: i64,
    /// The part of it that is refunds and loan repayments, which the preview shows on their own rows.
    pub unitemized_own_rows_cents: i64,
    pub loans: Vec<LoanLine>,
    pub debts: Vec<LoanLine>,
}

fn sa_line(kind: &str) -> &'static str {
    match kind {
        "party" => "11b",
        "pac" => "11c",
        "candidate" => "11d",
        "candidate_loan" => "13a",
        "loan" => "13b",
        _ => "11a",
    }
}

/// Builds everything the preview and the exports show, for `f` to `t`.
pub fn build(c: &Connection, tz: Tz, fs: &FinSettings, rules: &RuleSet, f: NaiveDate, t: NaiveDate) -> Result<Report> {
    let cycle = NaiveDate::parse_from_str(&rules.cycle_start, "%Y-%m-%d").unwrap_or(f).min(f);
    // The report lines count from this rule set's cycle (the office decides how long it is).
    let mut fs = fs.clone();
    fs.cycle_start = rules.cycle_start.clone();
    if rules.key == "federal" {
        fs.itemize_cents = rules.itemize.cents;
    }
    // The lists below show each gift in full and ActBlue's fees as a payment, so the totals have to as well.
    fs.fees_as_spending = true;
    let totals = crate::reports::buckets(c, tz, &fs, f, t)?;
    let cycle_totals = crate::reports::buckets(c, tz, &fs, cycle, t)?;
    let gifts = checks::load_gifts(c, rules.primary.as_deref())?;
    let (fs_, ts_) = (ds(f), ds(t));
    // A refund is its own line of money out, so gifts are listed as given.
    let gross = |g: &Gift| g.cents + g.refunded_cents;
    let mut sorted: Vec<&Gift> = gifts.iter().filter(|g| gross(g) > 0 && !g.other_money && g.date.as_str() <= ts_.as_str()).collect();
    sorted.sort_by(|a, b| a.date.cmp(&b.date).then(a.id.cmp(&b.id)));
    // Aggregates: for the cycle (federal) or for the period (Colorado), per giver.
    let mut agg: HashMap<String, i64> = HashMap::new();
    let mut lines = Vec::new();
    let period_basis = rules.itemize.basis == "period";
    let start = if period_basis { fs_.clone() } else { ds(cycle) };
    // Period totals per giver, to know who passes the line by the end of the period.
    let mut period_total: HashMap<String, i64> = HashMap::new();
    for g in sorted.iter().filter(|g| g.date >= start) {
        *period_total.entry(g.donor_key.clone()).or_default() += gross(g);
    }
    let mut unitemized = 0;
    for g in sorted.iter().filter(|g| g.date >= start) {
        let total = agg.entry(g.donor_key.clone()).or_default();
        *total += gross(g);
        if g.date.as_str() < fs_.as_str() {
            continue;
        }
        let person = g.kind == "individual" || g.kind == "business" || g.kind == "llc";
        let itemize = !person || (g.kind == "llc" && rules.llc_rule == "colorado") || rules.itemize.hit(*period_total.get(&g.donor_key).unwrap_or(&0));
        if !itemize {
            unitemized += gross(g);
            continue;
        }
        lines.push(ReceiptLine {
            id: g.id.clone(),
            date: g.date.clone(),
            name: g.name.clone(),
            first: g.first.clone(),
            last: g.last.clone(),
            kind: g.kind.clone(),
            addr: g.addr.clone(),
            city: g.city.clone(),
            state: g.state.clone(),
            zip: g.zip.clone(),
            employer: g.employer.clone(),
            occupation: g.occupation.clone(),
            cents: gross(g),
            aggregate_cents: *total,
            election: g.election.clone(),
            conduit: g.conduit.clone(),
            in_kind: g.in_kind,
            line: sa_line(&g.kind),
            method: g.method.clone(),
        });
    }
    // Payments: itemized over $200 a payee for the cycle (federal) or $20 or more in the period (Colorado).
    let mut pay = db::rows(
        c,
        "SELECT t.id, t.date, t.amount_cents, COALESCE(v.name, t.payee, '') AS payee, COALESCE(t.memo, '') AS memo,
                COALESCE(k.name, '') AS category, COALESCE(k.report_line, '17') AS line, COALESCE(k.fec_code, '') AS fec_code,
                COALESCE(v.addr1, '') AS addr1, COALESCE(v.city, '') AS city, COALESCE(v.state, '') AS state, COALESCE(v.zip, '') AS zip
         FROM fin_transactions t LEFT JOIN fin_categories k ON k.id = t.category_id LEFT JOIN fin_vendors v ON v.id = t.vendor_id
         WHERE t.deleted_at IS NULL AND t.direction = 'out' AND t.date >= ?1 AND t.date <= ?2
         ORDER BY t.date, t.id",
        params![start, ts_],
    )?;
    let s = |r: &Value, k: &str| r[k].as_str().unwrap_or("").trim().to_string();
    // ActBlue's fees (one payment for the days before the period, one for the period) and the gifts given back through it.
    let before = f - chrono::Duration::days(1);
    for (a, b) in [(start.clone(), before), (fs_.clone(), t)] {
        let Ok(a) = NaiveDate::parse_from_str(&a, "%Y-%m-%d") else { continue };
        if a > b {
            continue;
        }
        let fees = crate::common::ab_sums(c, a, b, tz)?.fees_cents;
        if fees > 0 {
            pay.push(json!({ "id": format!("abfees:{}", ds(b)), "date": ds(b), "amount_cents": fees, "payee": "ActBlue", "memo": "Credit card processing fees", "category": "ActBlue fees", "line": "17" }));
        }
    }
    let back = db::rows(
        c,
        "SELECT lineitem_id, first_name, last_name, addr1, city, state, zip, refunded_at, COALESCE(refund_cents, amount_cents) AS cents
         FROM ab_contributions WHERE refunded_at IS NOT NULL AND refunded_at >= ?1 AND refunded_at < ?2",
        params![
            crate::common::start_utc(NaiveDate::parse_from_str(&start, "%Y-%m-%d").unwrap_or(f), tz),
            crate::common::end_utc(t, tz)
        ],
    )?;
    for r in back {
        let day = time::parse(&s(&r, "refunded_at")).map(|x| ds(x.with_timezone(&tz).date_naive())).unwrap_or_else(|| ts_.clone());
        pay.push(json!({ "id": format!("abback:{}", s(&r, "lineitem_id")), "date": day, "amount_cents": r["cents"], "payee": format!("{} {}", s(&r, "first_name"), s(&r, "last_name")).trim(),
            "memo": "Refund of a contribution", "category": "Refunds to donors", "line": "20a", "addr1": r["addr1"], "city": r["city"], "state": r["state"], "zip": r["zip"] }));
    }
    pay.sort_by(|a, b| a["date"].as_str().cmp(&b["date"].as_str()).then(a["id"].as_str().cmp(&b["id"].as_str())));
    let mut pay_total: HashMap<String, i64> = HashMap::new();
    for r in &pay {
        *pay_total.entry(s(r, "payee").to_lowercase()).or_default() += r["amount_cents"].as_i64().unwrap_or(0);
    }
    let pay_line = Threshold2 { cents: if rules.key == "federal" { 20_000 } else { rules.itemize.cents.max(1) }, inclusive: rules.key != "federal" };
    let mut pay_agg: HashMap<String, i64> = HashMap::new();
    let mut payments = Vec::new();
    let (mut unitemized_pay, mut small_own_rows) = (0, 0);
    for r in &pay {
        let key = s(r, "payee").to_lowercase();
        let cents = r["amount_cents"].as_i64().unwrap_or(0);
        let a = pay_agg.entry(key.clone()).or_default();
        *a += cents;
        if s(r, "date").as_str() < fs_.as_str() {
            continue;
        }
        if !pay_line.hit(*pay_total.get(&key).unwrap_or(&0)) {
            unitemized_pay += cents;
            if s(r, "line").starts_with("20") || s(r, "line").starts_with("19") {
                small_own_rows += cents;
            }
            continue;
        }
        let memo = s(r, "memo");
        payments.push(PaymentLine {
            id: s(r, "id"),
            date: s(r, "date"),
            payee: s(r, "payee"),
            addr: s(r, "addr1"),
            city: s(r, "city"),
            state: s(r, "state"),
            zip: s(r, "zip"),
            purpose: if memo.is_empty() { s(r, "category") } else { memo },
            category: s(r, "category"),
            cents,
            aggregate_cents: *a,
            line: s(r, "line"),
            fec_code: s(r, "fec_code"),
        });
    }
    let debts_rows = db::rows(
        c,
        "SELECT id, name, kind, COALESCE(lender, '') AS lender, original_cents, balance_cents, COALESCE(incurred_date, '') AS incurred,
                COALESCE(due_date, '') AS due
         FROM fin_debts WHERE closed_at IS NULL AND balance_cents > 0 ORDER BY incurred_date, id",
        [],
    )?;
    let (mut loans, mut debts) = (Vec::new(), Vec::new());
    for r in debts_rows {
        let l = LoanLine {
            id: s(&r, "id"),
            name: s(&r, "name"),
            kind: s(&r, "kind"),
            lender: s(&r, "lender"),
            original_cents: r["original_cents"].as_i64().unwrap_or(0),
            balance_cents: r["balance_cents"].as_i64().unwrap_or(0),
            incurred: s(&r, "incurred"),
            due: s(&r, "due"),
        };
        if l.kind == "unpaid_bill" { debts.push(l) } else { loans.push(l) }
    }
    Ok(Report { from: f, to: t, totals, cycle_totals, receipts: lines, unitemized_cents: unitemized, payments, unitemized_payments_cents: unitemized_pay, unitemized_own_rows_cents: small_own_rows, loans, debts })
}

struct Threshold2 {
    cents: i64,
    inclusive: bool,
}

impl Threshold2 {
    fn hit(&self, c: i64) -> bool {
        if self.inclusive { c >= self.cents } else { c > self.cents }
    }
}

/// The summary for the preview: the totals a person checks before the treasurer files.
pub fn summary(r: &Report, rules: &RuleSet) -> Value {
    let g = |k: &str| r.totals.get(k).copied().unwrap_or(0);
    let itemized: i64 = r.receipts.iter().filter(|l| matches!(l.kind.as_str(), "individual" | "business" | "llc")).map(|l| l.cents).sum();
    let by_purpose = {
        let mut m: HashMap<String, i64> = HashMap::new();
        // Refunds and loan repayments have their own rows.
        for p in r.payments.iter().filter(|p| !p.line.starts_with("20") && !p.line.starts_with("19")) {
            *m.entry(if p.category.is_empty() { "No category yet".into() } else { p.category.clone() }).or_default() += p.cents;
        }
        let mut v: Vec<(String, i64)> = m.into_iter().collect();
        v.sort_by(|a, b| b.1.cmp(&a.1));
        v.into_iter().map(|(k, c)| json!({ "category": k, "cents": c })).collect::<Vec<_>>()
    };
    let start = g("cash_start");
    let receipts = g("total_receipts");
    let disb = g("total_disbursements");
    json!({
        "from": ds(r.from), "to": ds(r.to),
        "rule_set": rules.key,
        "receipts": {
            "itemized_people_cents": itemized,
            "unitemized_people_cents": r.unitemized_cents,
            "party_cents": g("party"), "pac_cents": g("pac"), "candidate_cents": g("candidate_gift"),
            "loans_cents": g("loans"), "other_cents": g("other_receipts") + g("offsets") + g("transfer_in"),
            "total_cents": receipts,
        },
        "disbursements": {
            "operating_cents": g("operating"), "refunds_cents": g("total_refunds"), "loan_repayments_cents": g("total_repay"),
            "other_cents": g("other_out") + g("transfer_out"), "total_cents": disb,
            "itemized_cents": r.payments.iter().map(|p| p.cents).sum::<i64>(), "unitemized_cents": r.unitemized_payments_cents,
            "by_category": by_purpose,
            // Payments too small to list, and gifts of goods or services (money in and money out at once).
            "small_cents": r.unitemized_payments_cents - r.unitemized_own_rows_cents,
            "in_kind_cents": disb - r.payments.iter().map(|p| p.cents).sum::<i64>() - r.unitemized_payments_cents,
        },
        "cash": {
            "start_cents": start, "receipts_cents": receipts, "disbursements_cents": disb, "end_cents": g("cash_end"),
            "adds_up": start + receipts - disb == g("cash_end"),
        },
        "debts_cents": g("debts"),
        "counts": { "receipts": r.receipts.len(), "payments": r.payments.len(), "loans": r.loans.len(), "debts": r.debts.len() },
    })
}

// ---------------------------------------------------------------- .fec

fn election_code(election: &str, rules: &RuleSet) -> Value {
    let year = |d: &Option<String>| d.as_deref().and_then(|s| s.get(0..4)).map(str::to_string);
    let (p, y) = if election == "primary" { ("P", year(&rules.primary)) } else { ("G", year(&rules.general)) };
    match y {
        Some(y) => Value::String(format!("{p}{y}")),
        None => Value::Null,
    }
}

pub fn tid(prefix: &str, id: &str) -> String {
    // Stable ids (an amendment refers back to them): the prefix and an FNV-1a hash of our own id, 18 characters.
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in id.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{prefix}{h:016X}")
}

/// Every record of the draft .fec, in order, so they can be checked and written.
pub fn fec_records(r: &Report, rules: &RuleSet, cs: &CompSettings, camp: &Campaign, report_code: &str, today: NaiveDate) -> Vec<Record> {
    let cmte = if cs.fec_committee_id.is_empty() { "C00000000".to_string() } else { cs.fec_committee_id.clone() };
    let mut out = Vec::new();
    let mut o = Map::new();
    o.insert("record_type".into(), json!("HDR"));
    o.insert("ef_type".into(), json!("FEC"));
    o.insert("fec_version".into(), json!(fec::VERSION));
    o.insert("soft_name".into(), json!("Campaign HQ"));
    o.insert("soft_ver".into(), json!(env!("CARGO_PKG_VERSION")));
    o.insert("rpt_id".into(), Value::Null);
    o.insert("rpt_number".into(), Value::Null);
    o.insert("hdrcomment".into(), json!("DRAFT for the treasurer to validate and file in FECFile"));
    out.push(Record { layout: "HDR", check: "HDR", full: true, obj: o });

    let (tfirst, tlast) = checks::split_name(&cs.treasurer_name);
    let digits: String = camp.district.chars().filter(|c| c.is_ascii_digit()).collect();
    let district = if rules.office == "senate" || digits.is_empty() { "00".to_string() } else { format!("{:0>2}", digits.chars().rev().take(2).collect::<String>().chars().rev().collect::<String>()) };
    let st = camp.state.trim().to_uppercase();
    let opt_state = if st.len() == 2 { json!(st) } else { Value::Null };
    let g = |m: &HashMap<&'static str, i64>, k: &str| m.get(k).copied().unwrap_or(0);
    let mut f3 = Map::new();
    let put = |m: &mut Map<String, Value>, k: &str, v: Value| {
        m.insert(k.into(), v);
    };
    put(&mut f3, "form_type", json!("F3N"));
    put(&mut f3, "filer_committee_id_number", json!(cmte));
    put(&mut f3, "committee_name", text(&camp.committee_name, 200));
    put(&mut f3, "change_of_address", Value::Null);
    for k in ["street_1", "street_2", "city", "zip"] {
        put(&mut f3, k, Value::Null);
    }
    // The committee's own mailing address is not kept here: the treasurer fills it in FECFile.
    put(&mut f3, "state", Value::Null);
    put(&mut f3, "election_state", opt_state.clone());
    put(&mut f3, "election_district", json!(district));
    put(&mut f3, "report_code", text(report_code, 3));
    let pre = report_code.starts_with("12") || report_code.starts_with("30");
    let election = if report_code == "12P" { "primary" } else { "general" };
    put(&mut f3, "election_code", if pre { election_code(election, rules) } else { Value::Null });
    put(&mut f3, "date_of_election", if pre { json!(if election == "primary" { rules.primary.clone() } else { rules.general.clone() }) } else { Value::Null });
    put(&mut f3, "state_of_election", if pre { opt_state.clone() } else { Value::Null });
    put(&mut f3, "coverage_from_date", json!(ds(r.from)));
    put(&mut f3, "coverage_through_date", json!(ds(r.to)));
    put(&mut f3, "treasurer_last_name", json!(fec::clean_text(&tlast)));
    put(&mut f3, "treasurer_first_name", json!(fec::clean_text(&tfirst)));
    for k in ["treasurer_middle_name", "treasurer_prefix", "treasurer_suffix"] {
        put(&mut f3, k, Value::Null);
    }
    put(&mut f3, "date_signed", json!(ds(today)));
    let itemized_period: i64 = r.receipts.iter().filter(|l| l.line == "11a").map(|l| l.cents).sum();
    let lines = |m: &HashMap<&'static str, i64>, itemized: i64, unitemized: i64| -> Vec<(&'static str, i64)> {
        let contributions = itemized + unitemized + g(m, "party") + g(m, "pac") + g(m, "candidate_gift");
        let refunds = g(m, "total_refunds");
        vec![
            ("L6a_total_contributions", contributions),
            ("L6b_total_contribution_refunds", refunds),
            ("L6c_net_contributions", contributions - refunds),
            ("L7a_total_operating_expenditures", g(m, "operating")),
            ("L7b_total_offsets_to_operating_expenditures", g(m, "offsets")),
            ("L7c_net_operating_expenditures", g(m, "operating") - g(m, "offsets")),
            ("L11ai_individuals_itemized", itemized),
            ("L11aii_individuals_unitemized", unitemized),
            ("L11aiii_total_individual", itemized + unitemized),
            ("L11b_political_party_committees", g(m, "party")),
            ("L11c_other_political_committees", g(m, "pac")),
            ("L11d_the_candidate", g(m, "candidate_gift")),
            ("L11e_total_contributions", contributions),
            ("L12_transfers_from_other_authorized_committees", g(m, "transfer_in")),
            ("L13a_loans_made_or_guaranteed_by_the_candidate", g(m, "candidate_loan")),
            ("L13b_all_other_loans", g(m, "other_loan")),
            ("L13c_total_loans", g(m, "loans")),
            ("L14_offsets_to_operating_expenditures", g(m, "offsets")),
            ("L15_other_receipts", g(m, "other_receipts")),
            ("L16_total_receipts", g(m, "total_receipts")),
            ("L17_operating_expenditures", g(m, "operating")),
            ("L18_transfers_to_other_authorized_committees", g(m, "transfer_out")),
            ("L19a_loan_repayments_of_loans_made_or_guaranteed_by_candidate", g(m, "repay_candidate")),
            ("L19b_loan_repayments_of_all_other_loans", g(m, "repay_other")),
            ("L19c_total_loan_repayments", g(m, "total_repay")),
            ("L20a_refunds_to_individuals", g(m, "refunds")),
            ("L20b_refunds_to_political_party_committees", g(m, "refunds_party")),
            ("L20c_refunds_to_other_political_committees", g(m, "refunds_committee")),
            ("L20d_total_contribution_refunds", refunds),
            ("L21_other_disbursements", g(m, "other_out")),
            ("L22_total_disbursements", g(m, "total_disbursements")),
        ]
    };
    let period_ind = g(&r.totals, "individual");
    for (k, v) in lines(&r.totals, itemized_period, (period_ind - itemized_period).max(0)) {
        put(&mut f3, &format!("{k}_period"), amount(v));
    }
    let cyc_ind = g(&r.cycle_totals, "individual");
    let cyc_item = g(&r.cycle_totals, "itemized_individual").min(cyc_ind);
    for (k, v) in lines(&r.cycle_totals, cyc_item, cyc_ind - cyc_item) {
        put(&mut f3, &format!("{k}_ytd"), amount(v));
    }
    put(&mut f3, "L8_cash_on_hand_at_close_period", amount(g(&r.totals, "cash_end")));
    put(&mut f3, "L9_debts_owed_to_committee_period", amount(0));
    put(&mut f3, "L10_debts_owed_by_committee_period", amount(g(&r.totals, "debts")));
    put(&mut f3, "L23_cash_on_hand_beginning_reporting_period", amount(g(&r.totals, "cash_start")));
    put(&mut f3, "L24_total_receipts_period", amount(g(&r.totals, "total_receipts")));
    put(&mut f3, "L25_subtotals_period", amount(g(&r.totals, "cash_start") + g(&r.totals, "total_receipts")));
    put(&mut f3, "L26_total_disbursements_period", amount(g(&r.totals, "total_disbursements")));
    put(&mut f3, "L27_cash_on_hand_at_close_period", amount(g(&r.totals, "cash_end")));
    // Negative cash would fail the schema's minimum of 0: let the check say so rather than hide it.
    out.push(Record { layout: "F3", check: "F3", full: true, obj: f3 });

    for l in &r.receipts {
        let mut a = Map::new();
        let (check, full, form, entity, ttype) = match l.line {
            "11b" => ("PARTY_RECEIPT", true, "SA11B", "COM", Some("PARTY_RECEIPT")),
            "11c" => ("PAC_RECEIPT", true, "SA11C", "COM", Some("PAC_RECEIPT")),
            "11d" => ("SchA", false, "SA11D", "CAN", None),
            "13a" => ("SchA", false, "SA13A", "CAN", None),
            "13b" => ("SchA", false, "SA13B", "ORG", None),
            _ if l.kind == "individual" => ("INDIVIDUAL_RECEIPT", true, "SA11AI", "IND", Some("INDIVIDUAL_RECEIPT")),
            _ => ("SchA", false, "SA11AI", "ORG", None),
        };
        put(&mut a, "form_type", json!(form));
        put(&mut a, "filer_committee_id_number", json!(cmte));
        if let Some(t) = ttype {
            put(&mut a, "transaction_type_identifier", json!(t));
            put(&mut a, "aggregation_group", json!("GENERAL"));
            // Not a column of the file; tells the schema this is a Form 3 (so the election code is required).
            put(&mut a, "report_type", json!("F3"));
        }
        put(&mut a, "transaction_id", json!(tid("SA", &l.id)));
        put(&mut a, "back_reference_tran_id_number", Value::Null);
        put(&mut a, "back_reference_sched_name", Value::Null);
        put(&mut a, "entity_type", json!(entity));
        let org = matches!(entity, "ORG" | "COM");
        put(&mut a, "contributor_organization_name", if org { text(&l.name, 200) } else { Value::Null });
        put(&mut a, "contributor_last_name", if org { Value::Null } else { text(&l.last, 30) });
        put(&mut a, "contributor_first_name", if org { Value::Null } else { text(&l.first, 20) });
        for k in ["contributor_middle_name", "contributor_prefix", "contributor_suffix", "contributor_street_2"] {
            put(&mut a, k, Value::Null);
        }
        put(&mut a, "contributor_street_1", text(&l.addr, 34));
        put(&mut a, "contributor_city", text(&l.city, 30));
        put(&mut a, "contributor_state", text(&l.state.to_uppercase(), 2));
        put(&mut a, "contributor_zip", text(&l.zip.replace('-', ""), 9));
        put(&mut a, "election_code", election_code(&l.election, rules));
        put(&mut a, "election_other_description", Value::Null);
        put(&mut a, "contribution_date", json!(l.date));
        put(&mut a, "contribution_amount", amount(l.cents));
        put(&mut a, "contribution_aggregate", amount(l.aggregate_cents));
        put(&mut a, "contribution_purpose_descrip", if l.in_kind { text("In-kind", 100) } else { Value::Null });
        put(&mut a, "contributor_employer", if entity == "IND" { text(&l.employer, 38) } else { Value::Null });
        put(&mut a, "contributor_occupation", if entity == "IND" { text(&l.occupation, 38) } else { Value::Null });
        if entity == "COM" {
            put(&mut a, "donor_committee_fec_id", Value::Null);
            put(&mut a, "donor_committee_name", text(&l.name, 200));
        }
        put(&mut a, "conduit_name", l.conduit.as_deref().map(|c| text(c, 200)).unwrap_or(Value::Null));
        put(&mut a, "memo_code", Value::Null);
        put(&mut a, "memo_text_description", l.conduit.as_deref().map(|c| text(&format!("Earmarked through {c}"), 100)).unwrap_or(Value::Null));
        out.push(Record { layout: "SchA", check, full, obj: a });
    }
    for p in &r.payments {
        let mut b = Map::new();
        let form = match p.line.as_str() {
            "18" => "SB18",
            "19a" => "SB19A",
            "19b" => "SB19B",
            "20a" => "SB20A",
            "20b" => "SB20B",
            "20c" => "SB20C",
            "21" => "SB21",
            _ => "SB17",
        };
        put(&mut b, "form_type", json!(form));
        put(&mut b, "filer_committee_id_number", json!(cmte));
        put(&mut b, "transaction_id", json!(tid("SB", &p.id)));
        put(&mut b, "entity_type", json!("ORG"));
        put(&mut b, "payee_organization_name", text(&p.payee, 200));
        put(&mut b, "payee_street_1", text(&p.addr, 34));
        put(&mut b, "payee_city", text(&p.city, 30));
        put(&mut b, "payee_state", text(&p.state.to_uppercase(), 2));
        put(&mut b, "payee_zip", text(&p.zip.replace('-', ""), 9));
        put(&mut b, "election_code", election_code("general", rules));
        put(&mut b, "expenditure_date", json!(p.date));
        put(&mut b, "expenditure_amount", amount(p.cents));
        put(&mut b, "expenditure_purpose_descrip", text(&p.purpose, 100));
        put(&mut b, "category_code", text(&p.fec_code, 3));
        put(&mut b, "memo_code", Value::Null);
        out.push(Record { layout: "SchB", check: "SchB", full: false, obj: b });
    }
    for l in &r.loans {
        let mut c = Map::new();
        put(&mut c, "form_type", json!(if l.kind == "candidate_loan" { "SC/13A" } else { "SC/13B" }));
        put(&mut c, "filer_committee_id_number", json!(cmte));
        put(&mut c, "transaction_id", json!(tid("SC", &l.id)));
        put(&mut c, "entity_type", json!(if l.kind == "candidate_loan" { "CAN" } else { "ORG" }));
        let lender = if l.lender.is_empty() { l.name.clone() } else { l.lender.clone() };
        if l.kind == "candidate_loan" {
            let (f, la) = checks::split_name(if l.lender.is_empty() { &camp.candidate_name } else { &lender });
            put(&mut c, "lender_last_name", text(&la, 30));
            put(&mut c, "lender_first_name", text(&f, 20));
        } else {
            put(&mut c, "lender_organization_name", text(&lender, 200));
        }
        put(&mut c, "election_code", election_code("general", rules));
        put(&mut c, "loan_amount", amount(l.original_cents));
        put(&mut c, "loan_payment_to_date", amount(l.original_cents - l.balance_cents));
        put(&mut c, "loan_balance", amount(l.balance_cents));
        put(&mut c, "loan_incurred_date", if l.incurred.is_empty() { Value::Null } else { json!(l.incurred) });
        put(&mut c, "loan_due_date", text(&l.due, 15));
        put(&mut c, "personal_funds", json!(l.kind == "candidate_loan"));
        out.push(Record { layout: "SchC", check: "SchC", full: false, obj: c });
    }
    for d in &r.debts {
        let mut x = Map::new();
        put(&mut x, "form_type", json!("SD10"));
        put(&mut x, "filer_committee_id_number", json!(cmte));
        put(&mut x, "transaction_id", json!(tid("SD", &d.id)));
        put(&mut x, "entity_type", json!("ORG"));
        put(&mut x, "creditor_organization_name", text(if d.lender.is_empty() { &d.name } else { &d.lender }, 200));
        put(&mut x, "purpose_of_debt_or_obligation", text(&d.name, 100));
        put(&mut x, "balance_at_close", amount(d.balance_cents));
        out.push(Record { layout: "SchD", check: "SchD", full: false, obj: x });
    }
    let mut t = Map::new();
    put(&mut t, "rec_type", json!("TEXT"));
    put(&mut t, "filer_committee_id_number", json!(cmte));
    put(&mut t, "transaction_id_number", json!("TEXT1"));
    put(&mut t, "back_reference_tran_id_number", Value::Null);
    put(&mut t, "back_reference_sched_form_name", json!("F3N"));
    put(&mut t, "text4000", json!("DRAFT made by Campaign HQ for the treasurer to review, validate and file in FECFile. Campaign HQ does not file. Check every line before filing."));
    out.push(Record { layout: "Text", check: "Text", full: true, obj: t });
    out
}

/// The problems the schemas found, per record, in plain words.
pub fn fec_problems(records: &[Record]) -> Vec<Value> {
    records
        .iter()
        .enumerate()
        .filter_map(|(i, r)| {
            let p = r.problems();
            (!p.is_empty()).then(|| {
                json!({ "record": i + 1, "type": r.obj.get("form_type").or_else(|| r.obj.get("record_type")).or_else(|| r.obj.get("rec_type")).cloned().unwrap_or(Value::Null), "problems": p })
            })
        })
        .collect()
}

// ---------------------------------------------------------------- TRACER CSV

/// TRACER-style contributions: one row per itemized gift, plus one "non-itemized" total row.
pub fn tracer_contributions(r: &Report) -> String {
    let mut out = String::from(
        "Contribution Date,Amount,Contribution Type,Receipt Type,Contributor Type,Last Name,First Name,Organization Name,Address 1,City,State,Zip,Employer,Occupation,Electioneering,Explanation,Aggregate For Period\r\n",
    );
    for l in &r.receipts {
        let org = !matches!(l.kind.as_str(), "individual" | "candidate" | "candidate_loan");
        let ctype = match l.kind.as_str() {
            "individual" => "Individual",
            "llc" => "LLC",
            "business" => "Business",
            "pac" => "Political Committee",
            "party" => "Political Party",
            "candidate" | "candidate_loan" => "Candidate",
            _ => "Other",
        };
        let receipt = if l.kind.ends_with("loan") { "Loan" } else { "Contribution" };
        let ctype2 = if l.in_kind { "Non-Monetary (Itemized)" } else { "Monetary (Itemized)" };
        let expl = l.conduit.as_deref().map(|c| format!("Earmarked through {c}")).unwrap_or_default();
        let row = [
            l.date.clone(),
            csv_money(l.cents),
            ctype2.into(),
            receipt.into(),
            ctype.into(),
            if org { String::new() } else { l.last.clone() },
            if org { String::new() } else { l.first.clone() },
            if org { l.name.clone() } else { String::new() },
            l.addr.clone(),
            l.city.clone(),
            l.state.clone(),
            l.zip.clone(),
            l.employer.clone(),
            l.occupation.clone(),
            "No".into(),
            expl,
            csv_money(l.aggregate_cents),
        ];
        out.push_str(&row.iter().map(|c| csv_cell(c)).collect::<Vec<_>>().join(","));
        out.push_str("\r\n");
    }
    if r.unitemized_cents > 0 {
        let row = [ds(r.to), csv_money(r.unitemized_cents), "Monetary (Non-Itemized)".into(), "Contribution".into(), "Individual".into()];
        out.push_str(&row.iter().map(|c| csv_cell(c)).collect::<Vec<_>>().join(","));
        out.push_str(",,,,,,,,,,,,\r\n");
    }
    out
}

pub fn tracer_expenditures(r: &Report) -> String {
    let mut out = String::from("Expenditure Date,Amount,Expenditure Type,Payee Type,Organization Name,Address 1,City,State,Zip,Purpose,Category,Explanation\r\n");
    for p in &r.payments {
        let kind = if p.line.starts_with("20") { "Returned Contribution" } else if p.line.starts_with("19") { "Loan Repayment" } else { "Monetary (Itemized)" };
        let row = [p.date.clone(), csv_money(p.cents), kind.into(), if p.line == "20a" { "Individual" } else { "Business" }.into(), p.payee.clone(), p.addr.clone(), p.city.clone(), p.state.clone(), p.zip.clone(), p.purpose.clone(), p.category.clone(), String::new()];
        out.push_str(&row.iter().map(|c| csv_cell(c)).collect::<Vec<_>>().join(","));
        out.push_str("\r\n");
    }
    if r.unitemized_payments_cents > 0 {
        let row = [ds(r.to), csv_money(r.unitemized_payments_cents), "Monetary (Non-Itemized)".into()];
        out.push_str(&row.iter().map(|c| csv_cell(c)).collect::<Vec<_>>().join(","));
        out.push_str(",,,,,,,,,\r\n");
    }
    out
}
