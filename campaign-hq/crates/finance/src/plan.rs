//! Looking ahead: the budget (by category and month, budget against actual), the week-by-week cash forecast to
//! election day, and debts and candidate loans.

use chrono::{Duration, NaiveDate};
use hq_core::prelude::*;

use crate::calc;
use crate::common::{self, clean, ds, FinSettings, Now};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/budget", get(get_budget).put(put_budget))
        .route("/budget/starter", post(starter_budget))
        .route("/budget/copy", post(copy_budget))
        .route("/forecast", get(forecast))
        .route("/debts", get(list_debts).post(add_debt))
        .route("/debts/{id}", patch(edit_debt).delete(remove_debt))
}

// ---------------------------------------------------------------- budget

#[derive(Deserialize, Default)]
struct BudgetQ {
    from: Option<String>,
    to: Option<String>,
}

fn month_or(s: Option<&str>, d: NaiveDate) -> Result<NaiveDate> {
    match s.filter(|s| !s.trim().is_empty()) {
        Some(s) => calc::parse_month(s).ok_or_else(|| invalid("Please pick a month like 2027-03.")),
        None => Ok(d),
    }
}

/// `GET /budget?from=YYYY-MM&to=YYYY-MM` (this month when left out): every money-out category with its budget and
/// what was spent, month by month, plus what is left.
async fn get_budget(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<BudgetQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let now = Now::load(&state).await?;
    let from = month_or(q.from.as_deref(), now.today)?;
    let to = month_or(q.to.as_deref(), from)?;
    if to < from {
        return Err(invalid("The last month is before the first month."));
    }
    let months = calc::months_between(from, to);
    if months.len() > 36 {
        return Err(invalid("Please pick three years or less."));
    }
    let today = now.today;
    let v = state
        .db
        .call(move |c| {
            let cats = db::rows(
                c,
                // A hidden category still shows for months it was used in, so the page adds up to the ledger.
                "SELECT id, name, tone, group_name, system_key, share_bp, help, archived FROM fin_categories
                 WHERE direction = 'out' AND (archived = 0
                    OR EXISTS (SELECT 1 FROM fin_budgets b WHERE b.category_id = fin_categories.id AND b.month >= ?1 AND b.month <= ?2)
                    OR EXISTS (SELECT 1 FROM fin_transactions t WHERE t.category_id = fin_categories.id AND t.deleted_at IS NULL
                               AND substr(t.date, 1, 7) >= ?1 AND substr(t.date, 1, 7) <= ?2))
                 ORDER BY archived, sort, name",
                params![months[0], months[months.len() - 1]],
            )?;
            let mut rows = Vec::new();
            let mut month_tot: Vec<(i64, i64)> = vec![(0, 0); months.len()];
            for cat in cats {
                let id = cat["id"].as_str().unwrap_or_default().to_string();
                let mut cells = Vec::new();
                let (mut b_tot, mut s_tot) = (0i64, 0i64);
                for (i, m) in months.iter().enumerate() {
                    let start = calc::parse_month(m).unwrap();
                    let (mf, mt) = calc::month_bounds(start);
                    let b: i64 = db::one(c, "SELECT COALESCE(SUM(amount_cents),0) FROM fin_budgets WHERE category_id = ?1 AND month = ?2", params![id, m])?;
                    let s: i64 = db::one(
                        c,
                        "SELECT COALESCE(SUM(amount_cents),0) FROM fin_transactions WHERE category_id = ?1 AND direction = 'out' AND deleted_at IS NULL AND date >= ?2 AND date <= ?3",
                        params![id, ds(mf), ds(mt)],
                    )?;
                    b_tot += b;
                    s_tot += s;
                    month_tot[i].0 += b;
                    month_tot[i].1 += s;
                    cells.push(json!({ "month": m, "budget_cents": b, "spent_cents": s, "left_cents": b - s }));
                }
                let mut row = cat.clone();
                row["cells"] = json!(cells);
                row["budget_cents"] = json!(b_tot);
                row["spent_cents"] = json!(s_tot);
                row["left_cents"] = json!(b_tot - s_tot);
                row["over"] = json!(b_tot > 0 && s_tot > b_tot);
                rows.push(row);
            }
            // Spending with no category, so the totals still match the ledger.
            let mut uncategorized = 0i64;
            let mut none_cells = Vec::new();
            for (i, m) in months.iter().enumerate() {
                let (mf, mt) = calc::month_bounds(calc::parse_month(m).unwrap());
                let n: i64 = db::one(
                    c,
                    "SELECT COALESCE(SUM(amount_cents),0) FROM fin_transactions WHERE category_id IS NULL AND direction = 'out' AND deleted_at IS NULL AND date >= ?1 AND date <= ?2",
                    params![ds(mf), ds(mt)],
                )?;
                uncategorized += n;
                month_tot[i].1 += n;
                none_cells.push(json!({ "month": m, "budget_cents": 0, "spent_cents": n, "left_cents": -n }));
            }
            let totals: Vec<Value> = months
                .iter()
                .zip(month_tot.iter())
                .map(|(m, (b, s))| json!({ "month": m, "budget_cents": b, "spent_cents": s, "left_cents": b - s }))
                .collect();
            let b_all: i64 = month_tot.iter().map(|x| x.0).sum();
            let s_all: i64 = month_tot.iter().map(|x| x.1).sum::<i64>();
            Ok(json!({
                "months": months,
                "current_month": calc::month_key(today),
                "rows": rows,
                "totals": totals,
                "uncategorized_cents": uncategorized,
                "uncategorized_cells": none_cells,
                "budget_cents": b_all,
                "spent_cents": s_all,
                "left_cents": b_all - s_all,
            }))
        })
        .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct BudgetIn {
    category_id: String,
    month: String,
    amount_cents: i64,
}

async fn put_budget(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<BudgetIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let month = calc::parse_month(&b.month).map(calc::month_key).ok_or_else(|| invalid("Please pick a month like 2027-03."))?;
    if b.amount_cents < 0 || b.amount_cents > 10_000_000_000 {
        return Err(invalid("Please enter an amount of zero or more."));
    }
    let (cid, m2, amount) = (b.category_id.clone(), month.clone(), b.amount_cents);
    let name = state
        .db
        .tx(move |tx| {
            let name: Option<String> = tx.query_row("SELECT name FROM fin_categories WHERE id = ?1 AND direction = 'out'", [&cid], |r| r.get(0)).optional()?;
            let name = name.ok_or_else(|| invalid("Please pick a money-out category."))?;
            if amount == 0 {
                tx.execute("DELETE FROM fin_budgets WHERE category_id = ?1 AND month = ?2", params![cid, m2])?;
            } else {
                tx.execute(
                    "INSERT INTO fin_budgets (id, category_id, month, amount_cents) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(category_id, month) DO UPDATE SET amount_cents = excluded.amount_cents",
                    params![ids::new_id("fbud"), cid, m2, amount],
                )?;
            }
            Ok(name)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "finance.budget.changed",
        &format!("{} set the {} budget for {} to {}", user.first_name(), name, month, money::fmt_whole(b.amount_cents)),
        Some(("category", &b.category_id)),
        json!({ "month": month }),
    )
    .await?;
    state.bus.publish("finance.budget.changed", json!({ "category_id": b.category_id, "month": month }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct StarterIn {
    total_cents: i64,
    from: Option<String>,
    to: Option<String>,
}

/// Spreads a total over the months using the starter shares (mail 25%, digital 15% and so on), evenly by month.
async fn starter_budget(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<StarterIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    if b.total_cents <= 0 || b.total_cents > 10_000_000_000 {
        return Err(invalid("Please enter the total you expect to spend, more than zero."));
    }
    let now = Now::load(&state).await?;
    let from = month_or(b.from.as_deref(), now.today)?;
    let to = month_or(b.to.as_deref(), now.election.unwrap_or(from + Duration::days(150)))?;
    if to < from {
        return Err(invalid("The last month is before the first month."));
    }
    let months = calc::months_between(from, to);
    if months.is_empty() || months.len() > 36 {
        return Err(invalid("Please pick three years or less."));
    }
    let total = b.total_cents;
    let ms = months.clone();
    let n = state
        .db
        .tx(move |tx| {
            let cats = db::rows(tx, "SELECT id, share_bp FROM fin_categories WHERE direction = 'out' AND archived = 0 AND share_bp > 0", [])?;
            let bp_sum: i64 = cats.iter().map(|c| c["share_bp"].as_i64().unwrap_or(0)).sum();
            if bp_sum == 0 {
                return Err(invalid("None of your categories has a starter share. Set budgets one by one instead."));
            }
            let mut n = 0;
            for cat in &cats {
                let id = cat["id"].as_str().unwrap_or_default();
                let share = total * cat["share_bp"].as_i64().unwrap_or(0) / bp_sum;
                let per = share / ms.len() as i64;
                // Round each month to whole dollars; the last month takes the remainder.
                let per = per / 100 * 100;
                for (i, m) in ms.iter().enumerate() {
                    let amt = if i + 1 == ms.len() { share - per * (ms.len() as i64 - 1) } else { per };
                    tx.execute(
                        "INSERT INTO fin_budgets (id, category_id, month, amount_cents) VALUES (?1, ?2, ?3, ?4)
                         ON CONFLICT(category_id, month) DO UPDATE SET amount_cents = excluded.amount_cents",
                        params![ids::new_id("fbud"), id, m, amt],
                    )?;
                    n += 1;
                }
            }
            Ok(n)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "finance.budget.starter",
        &format!("{} filled in a starter budget of {} from {} to {}", user.first_name(), money::fmt_whole(total), months[0], months[months.len() - 1]),
        None,
        json!({}),
    )
    .await?;
    state.bus.publish("finance.budget.changed", json!({}));
    Ok(Json(json!({ "cells": n, "months": months })))
}

#[derive(Deserialize)]
struct CopyIn {
    from_month: String,
    to_month: String,
}

/// Copies one month's budget onto another (overwriting what was there).
async fn copy_budget(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<CopyIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let f = calc::parse_month(&b.from_month).map(calc::month_key).ok_or_else(|| invalid("Please pick a month like 2027-03."))?;
    let t = calc::parse_month(&b.to_month).map(calc::month_key).ok_or_else(|| invalid("Please pick a month like 2027-03."))?;
    if f == t {
        return Err(invalid("Please pick two different months."));
    }
    let (f2, t2) = (f.clone(), t.clone());
    let n = state
        .db
        .tx(move |tx| {
            let src = db::rows(tx, "SELECT category_id, amount_cents FROM fin_budgets WHERE month = ?1", [&f2])?;
            if src.is_empty() {
                return Err(invalid("That month has no budget to copy."));
            }
            for r in &src {
                tx.execute(
                    "INSERT INTO fin_budgets (id, category_id, month, amount_cents) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(category_id, month) DO UPDATE SET amount_cents = excluded.amount_cents",
                    params![ids::new_id("fbud"), r["category_id"].as_str(), t2, r["amount_cents"].as_i64()],
                )?;
            }
            Ok(src.len())
        })
        .await?;
    audit::log(&state, Some(&user), "finance.budget.copied", &format!("{} copied the {} budget to {}", user.first_name(), f, t), None, json!({})).await?;
    state.bus.publish("finance.budget.changed", json!({}));
    Ok(Json(json!({ "copied": n })))
}

// ---------------------------------------------------------------- forecast

/// What the forecast is built from, week by week. The page applies the what-if sliders to these parts.
#[derive(Clone, Debug, Serialize)]
pub struct Week {
    pub week: String,
    pub end: String,
    pub online_cents: i64,
    pub monthly_donors_cents: i64,
    pub checks_cents: i64,
    pub events_cents: i64,
    pub events: Vec<Value>,
    pub budget_out_cents: i64,
    pub bills_out_cents: i64,
    pub debts_due_cents: i64,
    pub balance_cents: i64,
    pub election: bool,
}

pub fn build_forecast(c: &Connection, now: &Now, s: &FinSettings, see_private: bool) -> Result<Value> {
    let today = now.today;
    let start = calc::week_start(today);
    let last = match now.election {
        Some(e) if e >= today => calc::week_start(e) + Duration::days(6),
        _ => start + Duration::days(7 * 26 - 1),
    }
    .min(start + Duration::days(7 * 104 - 1));
    let cash = common::cash_at(c, today, now.tz, s.paid_out())?;

    // The recent raising pace. One-time online gifts (net of fees) over the last 28 days, per week.
    let online_28: i64 = db::one(
        c,
        "SELECT COALESCE(SUM(amount_cents - COALESCE(fee_cents,0)),0) FROM ab_contributions
         WHERE local_date > ?1 AND local_date <= ?2 AND recurring = 0 AND status != 'refunded'",
        params![ds(today - Duration::days(28)), ds(today)],
    )?;
    let online_week = online_28 / 4;
    // Monthly donors still giving: monthly x 12 / 52 per week (weekly pledges x 1).
    let monthly: i64 = db::one(
        c,
        "SELECT COALESCE(SUM(CASE WHEN period = 'weekly' THEN amount_cents * 52 ELSE amount_cents * 12 END),0) FROM ab_recurring WHERE status = 'active'",
        [],
    )?;
    let monthly_week = (monthly as f64 / 52.0 * 0.96).round() as i64; // about 4% goes to fees
    // Checks and other money in on the ledger over the last 90 days, per week (loans and transfers left out).
    let checks_90: i64 = db::one(
        c,
        "SELECT COALESCE(SUM(t.amount_cents),0) FROM fin_transactions t LEFT JOIN fin_categories k ON k.id = t.category_id
         WHERE t.deleted_at IS NULL AND t.in_kind = 0 AND t.direction = 'in' AND t.date > ?1 AND t.date <= ?2
           AND COALESCE(k.system_key,'') NOT IN ('candidate_loan','other_loan','transfer_in','vendor_refund')",
        params![ds(today - Duration::days(90)), ds(today)],
    )?;
    let checks_week = checks_90 / 13;

    // Fundraising events ahead with a goal.
    let events = db::rows(
        c,
        "SELECT id, title, start_date, goal_cents, private FROM sch_events
         WHERE deleted_at IS NULL AND goal_cents > 0 AND status IN ('confirmed','tentative') AND start_date >= ?1 AND start_date <= ?2
         ORDER BY start_date",
        params![ds(today), ds(last)],
    )?;
    // Repeating bills (used where a category-month has no budget, so nothing is counted twice).
    let recurring = db::rows(c, "SELECT * FROM fin_recurring WHERE active = 1 AND direction = 'out'", [])?;
    let debts = db::rows(c, "SELECT id, name, balance_cents, due_date FROM fin_debts WHERE closed_at IS NULL AND kind = 'unpaid_bill' AND balance_cents > 0", [])?;

    // Budget per category-month, and what was already spent of it.
    let mut budget_cache: std::collections::HashMap<String, Vec<(String, i64)>> = Default::default();
    let budgeted_cat_month = |c: &Connection, m: &str| -> Result<Vec<(String, i64)>> {
        let rows = db::rows(c, "SELECT category_id, amount_cents FROM fin_budgets WHERE month = ?1 AND amount_cents > 0", [m])?;
        Ok(rows.iter().map(|r| (r["category_id"].as_str().unwrap_or("").to_string(), r["amount_cents"].as_i64().unwrap_or(0))).collect())
    };

    let mut weeks = Vec::new();
    let mut balance = cash.total_cents;
    let mut ws = start;
    let mut lowest = (balance, ds(today));
    while ws <= last {
        let we = ws + Duration::days(6);
        // Budget: each day from today on gets its month's budget / days in month, less what was already spent this month.
        let mut budget_out = 0i64;
        let mut bills_out = 0i64;
        let mut d = ws.max(today);
        while d <= we {
            let m = calc::month_key(d);
            if !budget_cache.contains_key(&m) {
                budget_cache.insert(m.clone(), budgeted_cat_month(c, &m)?);
            }
            let cells = &budget_cache[&m];
            let (mf, mt) = calc::month_bounds(d);
            let days_left = (mt - today.max(mf)).num_days() + 1;
            for (cat, amt) in cells {
                // Spread what is left of this month's budget over the days left in it.
                let spent: i64 = if mf <= today && today <= mt {
                    db::one(
                        c,
                        "SELECT COALESCE(SUM(amount_cents),0) FROM fin_transactions WHERE category_id = ?1 AND direction='out' AND deleted_at IS NULL AND date >= ?2 AND date <= ?3",
                        params![cat, ds(mf), ds(today)],
                    )?
                } else {
                    0
                };
                let left = (amt - spent).max(0);
                let per_day = if mf <= today && today <= mt { left as f64 / days_left as f64 } else { *amt as f64 / calc::days_in_month(d) as f64 };
                budget_out += per_day.round() as i64;
            }
            d += Duration::days(1);
        }
        for r in &recurring {
            let next = match r["next_date"].as_str().and_then(|s| time::parse_date(s).ok()) {
                Some(n) => n,
                None => continue,
            };
            let end = r["end_date"].as_str().and_then(|s| time::parse_date(s).ok());
            let cadence = r["cadence"].as_str().unwrap_or("monthly");
            let cat = r["category_id"].as_str().unwrap_or("");
            for day in calc::occurrences(next, cadence, end, ws.max(today), we) {
                let m = calc::month_key(day);
                if !budget_cache.contains_key(&m) {
                    budget_cache.insert(m.clone(), budgeted_cat_month(c, &m)?);
                }
                let budgeted = budget_cache[&m].iter().any(|(k, _)| k == cat && !cat.is_empty());
                if !budgeted {
                    bills_out += r["amount_cents"].as_i64().unwrap_or(0);
                }
            }
        }
        let mut debts_due = 0i64;
        for dbt in &debts {
            let due = dbt["due_date"].as_str().and_then(|s| time::parse_date(s).ok()).unwrap_or(today);
            let due = due.max(today);
            if due >= ws && due <= we {
                debts_due += dbt["balance_cents"].as_i64().unwrap_or(0);
            }
        }
        let wk_events: Vec<Value> = events
            .iter()
            .filter(|e| e["start_date"].as_str().map(|d| d >= ds(ws).as_str() && d <= ds(we).as_str()).unwrap_or(false))
            .map(|e| {
                let private = e["private"].as_i64() == Some(1) && !see_private;
                json!({ "id": e["id"], "title": if private { json!("Private fundraiser") } else { e["title"].clone() }, "date": e["start_date"], "goal_cents": e["goal_cents"] })
            })
            .collect();
        let events_cents: i64 = wk_events.iter().map(|e| e["goal_cents"].as_i64().unwrap_or(0)).sum();
        // A partial first week only counts the days left.
        let frac = if ws < today { ((we - today).num_days() + 1) as f64 / 7.0 } else { 1.0 };
        let online = (online_week as f64 * frac).round() as i64;
        let mon = (monthly_week as f64 * frac).round() as i64;
        let chk = (checks_week as f64 * frac).round() as i64;
        balance += online + mon + chk + events_cents - budget_out - bills_out - debts_due;
        if balance < lowest.0 {
            lowest = (balance, ds(we));
        }
        let election = now.election.map(|e| e >= ws && e <= we).unwrap_or(false);
        weeks.push(Week {
            week: ds(ws),
            end: ds(we),
            online_cents: online,
            monthly_donors_cents: mon,
            checks_cents: chk,
            events_cents,
            events: wk_events,
            budget_out_cents: budget_out,
            bills_out_cents: bills_out,
            debts_due_cents: debts_due,
            balance_cents: balance,
            election,
        });
        ws += Duration::days(7);
    }
    let has_budget: i64 = db::one(c, "SELECT COUNT(*) FROM fin_budgets WHERE month >= ?1", [calc::month_key(today)])?;
    Ok(json!({
        "today": ds(today),
        "election_date": now.election.map(ds),
        "start_cash_cents": cash.total_cents,
        "reserve_cents": s.reserve_cents,
        "pace": {
            "online_week_cents": online_week,
            "monthly_donors_week_cents": monthly_week,
            "checks_week_cents": checks_week,
            "burn_30d_cents": common::burn(c, today, 30)?,
        },
        "weeks": weeks,
        "end_cents": balance,
        "lowest_cents": lowest.0,
        "lowest_week": lowest.1,
        "has_budget": has_budget > 0,
        "notes": [
            "Online raising repeats the last four weeks of one-time ActBlue gifts, after fees.",
            "Monthly donors count every pledge still active.",
            "Checks repeat the last 90 days of other money in (loans and transfers left out).",
            "Events count their goal in the week they happen.",
            "Spending follows the budget from today on; repeating bills count only where a month has no budget for their category.",
        ],
    }))
}

async fn forecast(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let now = Now::load(&state).await?;
    let s = FinSettings::load(&state).await?;
    let see_private = matches!(user.role, Role::Owner | Role::Admin | Role::Candidate);
    let v = state.db.call(move |c| build_forecast(c, &now, &s, see_private)).await?;
    Ok(Json(v))
}

// ---------------------------------------------------------------- debts and loans

async fn list_debts(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let items = state
        .db
        .call(|c| db::rows(c, "SELECT * FROM fin_debts ORDER BY closed_at IS NOT NULL, kind, due_date, name", []))
        .await?;
    let open: i64 = items.iter().filter(|d| d["closed_at"].is_null()).map(|d| d["balance_cents"].as_i64().unwrap_or(0)).sum();
    let candidate: i64 = items
        .iter()
        .filter(|d| d["closed_at"].is_null() && d["kind"] == "candidate_loan")
        .map(|d| d["balance_cents"].as_i64().unwrap_or(0))
        .sum();
    Ok(Json(json!({ "items": items, "next": null, "open_cents": open, "candidate_loans_cents": candidate })))
}

#[derive(Deserialize, Default)]
struct DebtIn {
    name: Option<String>,
    kind: Option<String>,
    lender: Option<String>,
    original_cents: Option<i64>,
    balance_cents: Option<i64>,
    incurred_date: Option<String>,
    due_date: Option<String>,
    notes: Option<String>,
    closed: Option<bool>,
    /// Paying some or all of it: writes the payment into the ledger and takes it off what is owed.
    pay_cents: Option<i64>,
    paid_on: Option<String>,
    category_id: Option<String>,
}

fn check_debt(b: &DebtIn) -> Result<()> {
    if let Some(k) = &b.kind {
        if !["candidate_loan", "loan", "unpaid_bill"].contains(&k.as_str()) {
            return Err(invalid("Please choose a candidate loan, another loan or an unpaid bill."));
        }
    }
    for v in [b.original_cents, b.balance_cents].into_iter().flatten() {
        if !(0..=10_000_000_000).contains(&v) {
            return Err(invalid("Please enter an amount of zero or more."));
        }
    }
    for d in [&b.incurred_date, &b.due_date, &b.paid_on].into_iter().flatten() {
        if !d.trim().is_empty() {
            time::parse_date(d)?;
        }
    }
    Ok(())
}

fn kind_words(k: &str) -> &'static str {
    match k {
        "candidate_loan" => "candidate loan",
        "unpaid_bill" => "unpaid bill",
        _ => "loan",
    }
}

async fn add_debt(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<DebtIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    check_debt(&b)?;
    let name = clean(b.name.clone(), 120).ok_or_else(|| invalid("Please say who it is owed to or what it is for."))?;
    let original = b.original_cents.or(b.balance_cents).filter(|v| *v > 0).ok_or_else(|| invalid("Please enter the amount owed."))?;
    let balance = b.balance_cents.unwrap_or(original);
    let kind = b.kind.clone().unwrap_or_else(|| "unpaid_bill".into());
    let id = ids::new_id("fdebt");
    let (did, n2, k2) = (id.clone(), name.clone(), kind.clone());
    state
        .db
        .tx(move |tx| {
            tx.execute(
                "INSERT INTO fin_debts (id, name, kind, original_cents, balance_cents, incurred_date, due_date, notes, lender)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![did, n2, k2, original, balance, clean(b.incurred_date, 10), clean(b.due_date, 10), clean(b.notes, 500), clean(b.lender, 120)],
            )?;
            Ok(())
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "finance.debt.added",
        &format!("{} added a {} {} ({})", user.first_name(), money::fmt_whole(balance), kind_words(&kind), name),
        Some(("debt", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("finance.debt.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

async fn edit_debt(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<DebtIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    check_debt(&b)?;
    let did = id.clone();
    let today = Now::load(&state).await?.today;
    let by = user.id.clone();
    let paid = b.pay_cents;
    let (name, txn) = state
        .db
        .tx(move |tx| {
            let cur: Option<String> = tx.query_row("SELECT name FROM fin_debts WHERE id = ?1", [&did], |r| r.get(0)).optional()?;
            let cur = cur.ok_or_else(|| not_found("debt"))?;
            let mut txn = None;
            if let Some(cents) = b.pay_cents {
                let (kind, lender, owed): (String, Option<String>, i64) =
                    tx.query_row("SELECT kind, lender, balance_cents FROM fin_debts WHERE id = ?1 AND closed_at IS NULL", [&did], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                        .optional()?
                        .ok_or_else(|| conflict("That is already paid off."))?;
                if cents <= 0 {
                    return Err(invalid("Please enter an amount more than zero."));
                }
                if cents > owed {
                    return Err(invalid(&format!("Only {} is still owed.", money::fmt(owed))));
                }
                let cat = match clean(b.category_id.clone(), 40) {
                    Some(k) => Some(k),
                    None if kind != "unpaid_bill" => {
                        let key = if kind == "candidate_loan" { "repay_candidate" } else { "repay_other" };
                        tx.query_row("SELECT id FROM fin_categories WHERE system_key = ?1", [key], |r| r.get(0)).optional()?
                    }
                    None => None,
                };
                let what = if kind == "unpaid_bill" { cur.clone() } else { format!("Loan repayment: {cur}") };
                let t = crate::ledger::Txn {
                    date: Some(clean(b.paid_on.clone(), 10).unwrap_or_else(|| ds(today))),
                    direction: Some("out".into()),
                    amount_cents: Some(cents),
                    category_id: cat,
                    payee: Some(clean(lender, 120).unwrap_or_else(|| cur.clone())),
                    memo: Some(what),
                    ..Default::default()
                };
                txn = Some(crate::ledger::write_line(tx, t, &by)?);
                let left = owed - cents;
                tx.execute("UPDATE fin_debts SET balance_cents = ?2, closed_at = ?3 WHERE id = ?1", params![did, left, if left == 0 { Some(time::now()) } else { None }])?;
            }
            if let Some(n) = clean(b.name.clone(), 120) {
                tx.execute("UPDATE fin_debts SET name = ?2 WHERE id = ?1", params![did, n])?;
            }
            if let Some(v) = &b.kind {
                tx.execute("UPDATE fin_debts SET kind = ?2 WHERE id = ?1", params![did, v])?;
            }
            if let Some(v) = &b.lender {
                tx.execute("UPDATE fin_debts SET lender = ?2 WHERE id = ?1", params![did, clean(Some(v.clone()), 120)])?;
            }
            if let Some(v) = b.original_cents {
                tx.execute("UPDATE fin_debts SET original_cents = ?2 WHERE id = ?1", params![did, v])?;
            }
            if let Some(v) = b.balance_cents {
                tx.execute("UPDATE fin_debts SET balance_cents = ?2 WHERE id = ?1", params![did, v])?;
            }
            if let Some(v) = &b.incurred_date {
                tx.execute("UPDATE fin_debts SET incurred_date = ?2 WHERE id = ?1", params![did, clean(Some(v.clone()), 10)])?;
            }
            if let Some(v) = &b.due_date {
                tx.execute("UPDATE fin_debts SET due_date = ?2 WHERE id = ?1", params![did, clean(Some(v.clone()), 10)])?;
            }
            if let Some(v) = &b.notes {
                tx.execute("UPDATE fin_debts SET notes = ?2 WHERE id = ?1", params![did, clean(Some(v.clone()), 500)])?;
            }
            if let Some(v) = b.closed {
                let at = if v { Some(time::now()) } else { None };
                tx.execute("UPDATE fin_debts SET closed_at = ?2 WHERE id = ?1", params![did, at])?;
                if v {
                    tx.execute("UPDATE fin_debts SET balance_cents = 0 WHERE id = ?1", params![did])?;
                }
            }
            Ok((cur, txn))
        })
        .await?;
    let what = match paid {
        Some(c) => format!("{} recorded a {} payment on {}", user.first_name(), money::fmt(c), name),
        None => format!("{} changed the debt {}", user.first_name(), name),
    };
    audit::log(&state, Some(&user), "finance.debt.changed", &what, Some(("debt", &id)), json!({})).await?;
    state.bus.publish("finance.debt.changed", json!({ "id": id }));
    if let Some(t) = &txn {
        state.bus.publish("finance.transaction.added", json!({ "id": t }));
    }
    Ok(Json(json!({ "id": id, "transaction_id": txn })))
}

async fn remove_debt(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let did = id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let cur: Option<String> = tx.query_row("SELECT name FROM fin_debts WHERE id = ?1", [&did], |r| r.get(0)).optional()?;
            let cur = cur.ok_or_else(|| not_found("debt"))?;
            tx.execute("DELETE FROM fin_debts WHERE id = ?1", [&did])?;
            Ok(cur)
        })
        .await?;
    audit::log(&state, Some(&user), "finance.debt.removed", &format!("{} removed the debt {}", user.first_name(), name), Some(("debt", &id)), json!({})).await?;
    state.bus.publish("finance.debt.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}
