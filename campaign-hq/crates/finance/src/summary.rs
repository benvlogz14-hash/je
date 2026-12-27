//! The headline numbers: `/summary` (the shape other modules read), `/overview` (the Finance front page),
//! `/cash` (how cash on hand is worked out) and `/settings`.

use chrono::{Duration, NaiveDate};
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;

use crate::calc;
use crate::common::{self, ds, FinSettings, Now, RangeQ};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/summary", get(summary))
        .route("/overview", get(overview))
        .route("/cash", get(cash))
        .route("/settings", get(get_settings).patch(patch_settings))
}

/// The numbers in `GET /api/finance/summary`, exactly as ARCHITECTURE.md lists them.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Summary {
    pub cash_on_hand_cents: i64,
    pub raised_cents: i64,
    pub other_income_cents: i64,
    pub spent_cents: i64,
    pub net_cents: i64,
    pub burn_30d_cents: i64,
    pub runway_days: Option<i64>,
    pub days_to_election: Option<i64>,
    pub budget_cents: i64,
    pub budget_used_cents: i64,
    pub debts_cents: i64,
}

/// Budget for the months a range touches, and money out over those whole months.
pub fn budget_for(c: &Connection, f: NaiveDate, t: NaiveDate) -> Result<(i64, i64)> {
    let months = calc::months_between(f, t);
    let (mf, _) = calc::month_bounds(f);
    let (_, mt) = calc::month_bounds(t);
    let mut budget = 0i64;
    for m in &months {
        budget += db::one::<i64>(c, "SELECT COALESCE(SUM(amount_cents),0) FROM fin_budgets WHERE month = ?1", [m])?;
    }
    let (_, used) = common::ledger_sums(c, mf, mt)?;
    Ok((budget, used))
}

pub fn compute(c: &Connection, now: &Now, s: &FinSettings, f: NaiveDate, t: NaiveDate) -> Result<Summary> {
    let tz: Tz = now.tz;
    let cash = common::cash_at(c, now.today, tz, s.paid_out())?;
    let ab = common::ab_sums(c, f, t, tz)?;
    let (other, spent) = common::ledger_sums(c, f, t)?;
    let burn30 = common::burn(c, now.today, 30)?;
    let (budget, used) = budget_for(c, f, t)?;
    Ok(Summary {
        cash_on_hand_cents: cash.total_cents,
        raised_cents: ab.gross_cents,
        other_income_cents: other,
        spent_cents: spent,
        net_cents: ab.gross_cents - ab.fees_cents - ab.refunds_cents + other - spent,
        burn_30d_cents: burn30,
        runway_days: calc::runway_days(cash.total_cents, burn30),
        days_to_election: now.days_to_election(),
        budget_cents: budget,
        budget_used_cents: used,
        debts_cents: common::debts_open(c)?,
    })
}

async fn summary(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<RangeQ>) -> Result<Json<Summary>> {
    user.need(Perm::ViewMoney)?;
    let now = Now::load(&state).await?;
    let s = FinSettings::load(&state).await?;
    let (f, t) = q.resolve(now.today)?;
    let out = state.db.call(move |c| compute(c, &now, &s, f, t)).await?;
    Ok(Json(out))
}

/// Everything the Finance front page draws, in one reply.
async fn overview(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let now = Now::load(&state).await?;
    let s = FinSettings::load(&state).await?;
    let (mf, mt) = calc::month_bounds(now.today);
    let v = state
        .db
        .call(move |c| {
            let tz = now.tz;
            let sum = compute(c, &now, &s, mf, mt)?;
            let cash = common::cash_at(c, now.today, tz, s.paid_out())?;
            let burn90 = common::burn(c, now.today, 90)?;
            // Twelve weeks of money in and out, Monday to Sunday.
            let this_week = calc::week_start(now.today);
            let mut weeks = Vec::new();
            for i in (0..12).rev() {
                let ws = this_week - Duration::days(7 * i);
                let we = ws + Duration::days(6);
                let ab = common::ab_sums(c, ws, we, tz)?;
                let (inn, out) = common::ledger_sums(c, ws, we)?;
                weeks.push(json!({
                    "week": ds(ws),
                    "actblue_cents": ab.gross_cents - ab.fees_cents - ab.refunds_cents,
                    "other_in_cents": inn,
                    "in_cents": ab.gross_cents - ab.fees_cents - ab.refunds_cents + inn,
                    "out_cents": out,
                }));
            }
            // Spending by category, this month.
            let by_cat = db::rows(
                c,
                "SELECT COALESCE(k.id, '') AS id, COALESCE(k.name, 'No category yet') AS name, COALESCE(k.tone, 'slate') AS tone,
                        SUM(t.amount_cents) AS cents
                 FROM fin_transactions t LEFT JOIN fin_categories k ON k.id = t.category_id
                 WHERE t.deleted_at IS NULL AND t.direction = 'out' AND t.date >= ?1 AND t.date <= ?2
                 GROUP BY k.id ORDER BY cents DESC",
                params![ds(mf), ds(mt)],
            )?;
            // Budget bars for this month.
            let month = calc::month_key(now.today);
            let bars = db::rows(
                c,
                "SELECT k.id, k.name, k.tone, b.amount_cents AS budget_cents,
                        COALESCE((SELECT SUM(t.amount_cents) FROM fin_transactions t WHERE t.category_id = k.id AND t.deleted_at IS NULL
                                  AND t.direction = 'out' AND t.date >= ?2 AND t.date <= ?3), 0) AS spent_cents
                 FROM fin_budgets b JOIN fin_categories k ON k.id = b.category_id
                 WHERE b.month = ?1 AND b.amount_cents > 0 ORDER BY b.amount_cents DESC",
                params![month, ds(mf), ds(mt)],
            )?;
            let ab_month = common::ab_sums(c, mf, mt, tz)?;
            let on_the_way = if s.paid_out() { common::ab_on_the_way(c)? } else { 0 };
            let txn_count: i64 = db::one(c, "SELECT COUNT(*) FROM fin_transactions WHERE deleted_at IS NULL", [])?;
            let ab_count: i64 = db::one(c, "SELECT COUNT(*) FROM ab_contributions", [])?;
            let next_deadline = db::row(
                c,
                "SELECT id, name, due_date, end_date FROM fin_periods WHERE filed_at IS NULL AND due_date >= ?1 ORDER BY due_date LIMIT 1",
                [ds(now.today)],
            )?;
            let debts = db::rows(
                c,
                "SELECT id, name, kind, balance_cents, due_date FROM fin_debts WHERE closed_at IS NULL AND balance_cents > 0 ORDER BY balance_cents DESC LIMIT 5",
                [],
            )?;
            // Someone has said what the bank held: a balance, or $0 on a date.
            let starting_set: bool = db::one(c, "SELECT EXISTS(SELECT 1 FROM fin_accounts WHERE opening_date IS NOT NULL OR opening_cents != 0)", [])?;
            Ok(json!({
                "starting_set": starting_set,
                "summary": sum,
                "cash": cash,
                "basis": s.actblue_basis,
                "on_the_way_cents": on_the_way,
                "reserve_cents": s.reserve_cents,
                "free_to_spend_cents": cash.total_cents - s.reserve_cents - common::debts_open(c)?,
                "burn_90d_cents": burn90,
                // The same 30-day pace as weeks_left and the Forecast page, so the numbers agree.
                "weekly_burn_cents": (sum.burn_30d_cents as f64 / 30.0 * 7.0).round() as i64,
                "weeks_left": calc::weeks_left(cash.total_cents, sum.burn_30d_cents),
                "month": month,
                "month_from": ds(mf),
                "month_to": ds(mt),
                "raised_month_cents": ab_month.gross_cents,
                "fees_month_cents": ab_month.fees_cents,
                "refunds_month_cents": ab_month.refunds_cents,
                "gifts_month": ab_month.gifts,
                "weeks": weeks,
                "by_category": by_cat,
                "budget": bars,
                "next_deadline": next_deadline,
                "debts": debts,
                "election_date": now.election.map(ds),
                "today": ds(now.today),
                "empty": txn_count == 0 && ab_count == 0,
            }))
        })
        .await?;
    Ok(Json(v))
}

/// Cash on hand, piece by piece, with what the counting choice means in plain words.
async fn cash(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let now = Now::load(&state).await?;
    let s = FinSettings::load(&state).await?;
    let v = state
        .db
        .call(move |c| {
            let given = common::cash_at(c, now.today, now.tz, false)?;
            let paid = common::cash_at(c, now.today, now.tz, true)?;
            let accounts = db::rows(c, "SELECT id, name, kind, opening_cents, opening_date FROM fin_accounts WHERE archived = 0 ORDER BY sort, name", [])?;
            Ok(json!({
                "basis": s.actblue_basis,
                "cash": if s.paid_out() { &paid } else { &given },
                "when_given": given,
                "when_paid_out": paid,
                "on_the_way_cents": common::ab_on_the_way(c)?,
                "accounts": accounts,
                "explain": {
                    "given": "Count ActBlue gifts the day the donor gives, minus ActBlue's fee. The number moves the moment money comes in, a few days before the bank sees it.",
                    "paid_out": "Count ActBlue gifts only once ActBlue sends them to your bank. The number matches your bank statement, but new gifts show up a few days later.",
                    "formula": "Money in the bank = starting balances + ActBlue money + other money in (checks, cash, transfers) - money out.",
                },
            }))
        })
        .await?;
    Ok(Json(v))
}

async fn get_settings(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let s = FinSettings::load(&state).await?;
    let camp = Campaign::load(&state).await?;
    Ok(Json(json!({ "settings": s, "election_date": camp.election_date, "can_edit": user.can(Perm::EditFinance) })))
}

async fn patch_settings(State(state): State<AppState>, AuthUser(user): AuthUser, Json(patch): Json<Value>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let cur = FinSettings::load(&state).await?;
    let mut base = serde_json::to_value(&cur)?;
    let obj = patch.as_object().ok_or_else(|| bad("Please send the changes as a form."))?;
    for (k, v) in obj {
        if base.get(k).is_some() {
            base[k] = v.clone();
        }
    }
    let next: FinSettings = serde_json::from_value(base).map_err(|_| invalid("Some of those settings are not in the right form."))?;
    if next.actblue_basis != "given" && next.actblue_basis != "paid_out" {
        return Err(invalid("Please choose when ActBlue money counts: when given or when paid out."));
    }
    time::parse_date(&next.cycle_start)?;
    for (v, what) in [(next.reserve_cents, "The safety cushion"), (next.itemize_cents, "The donor listing line"), (next.late_gift_cents, "The 48-hour notice amount"), (next.cash_cap_cents, "The cash limit")] {
        if !(0..=1_000_000_000).contains(&v) {
            return Err(invalid(&format!("{what} has to be zero or more.")));
        }
    }
    if !(1..=60).contains(&next.late_window_days) {
        return Err(invalid("The 48-hour notice window has to be between 1 and 60 days."));
    }
    state.settings.set("finance.settings", &next, Some(&user.id)).await?;
    let mut what = Vec::new();
    if next.actblue_basis != cur.actblue_basis {
        what.push(if next.paid_out() { "counts ActBlue money when it is paid out" } else { "counts ActBlue money when it is given" });
    }
    let summary = if what.is_empty() {
        format!("{} changed the money settings", user.first_name())
    } else {
        format!("{} changed the money settings: the campaign now {}", user.first_name(), what.join(", "))
    };
    audit::log(&state, Some(&user), "finance.settings.changed", &summary, None, json!({})).await?;
    state.bus.publish("finance.settings.changed", json!({}));
    Ok(Json(json!({ "settings": next })))
}
