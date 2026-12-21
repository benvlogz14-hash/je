//! `HQ_PORT=4313 HQ_DEMO=1 cargo run -p hq-finance --example finance-dev` serves the kernel, this module and web/.
//!
//! With `HQ_FIN_SAMPLE=1` (or `HQ_DEMO=1` when the shared sample campaign leaves the ledger empty) it fills in made-up money for "Jane Doe for State Senate" (dev only, never in crates/demo):
//! about four months of ActBlue gifts and monthly donors, a ledger of spending and checks, a starter budget to election
//! day, repeating bills, a candidate loan and an unpaid bill, two fundraisers with goals, Connecticut report dates and
//! limits. Every name is invented.

use chrono::{Duration, NaiveDate};
use hq_core::prelude::*;
use hq_finance::calc;

fn main() {
    let on = |k: &str| std::env::var(k).map(|v| v.trim() == "1").unwrap_or(false);
    // Home is mounted too: the shell asks for its bell on every page, as in the full app.
    let mut mods = vec![hq_finance::module(), hq_home::module()];
    if on("HQ_FIN_SAMPLE") {
        // Only this module's sample money, straight away.
        mods.push(ModuleDef::new("financedemo", Router::new).start(|state| Box::pin(async move { seed(&state).await })));
    } else if on("HQ_DEMO") {
        // The shared sample campaign (crates/demo) runs after start hooks and may bring its own money. Wait for it,
        // and add this module's sample money only if it left the ledger empty.
        mods.push(ModuleDef::new("financedemo", Router::new).start(|state| {
            Box::pin(async move {
                tokio::spawn(async move {
                    for _ in 0..180 {
                        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                        if state.settings.get::<bool>("campaign.sample_data").await.ok().flatten().unwrap_or(false) {
                            break;
                        }
                    }
                    let empty = state.db.call(|c| db::one::<i64>(c, "SELECT COUNT(*) FROM fin_transactions", [])).await.map(|n| n == 0).unwrap_or(false);
                    if empty {
                        if let Err(e) = seed(&state).await {
                            tracing::warn!("finance sample data was not added: {}", e.reason());
                        }
                    }
                });
                Ok(())
            })
        }));
    }
    hq_devkit::serve(mods);
}

const FIRST: &[&str] = &[
    "Avery", "Blake", "Cameron", "Dana", "Elliot", "Frankie", "Gray", "Harper", "Indy", "Jordan", "Kendall", "Logan", "Marlow", "Noel",
    "Oakley", "Parker", "Quinn", "Reese", "Sage", "Tatum", "Umber", "Vale", "Wren", "Yael", "Zion", "Rowan", "Emery", "Finley",
];
const LAST: &[&str] = &[
    "Ashford", "Brightwater", "Calloway", "Dunmore", "Everly", "Fairbrook", "Glenhaven", "Hollis", "Ironwood", "Juniper", "Kestrel",
    "Larkspur", "Merriweather", "Northcott", "Oakhurst", "Pembrook", "Quillon", "Redfern", "Stonebridge", "Thornbury", "Underhill",
    "Vantwood", "Whitlock", "Yarrow",
];
const TOWNS: &[(&str, &str)] = &[("Maple Hollow", "06401"), ("Cedar Point", "06402"), ("Riverbend", "06403"), ("Elm Harbor", "06404")];
const JOBS: &[(&str, &str)] = &[
    ("Teacher", "Riverbend Schools"),
    ("Nurse", "Cedar Point Clinic"),
    ("Engineer", "Harbor Works"),
    ("Retired", "Retired"),
    ("Attorney", "Self-employed"),
    ("Owner", "Maple Hollow Bakery"),
    ("Analyst", "Northcott Insurance"),
];

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 33
    }
    fn pick<T: Copy>(&mut self, v: &[T]) -> T {
        v[(self.next() as usize) % v.len()]
    }
    fn chance(&mut self, pct: u64) -> bool {
        self.next() % 100 < pct
    }
}

fn d(x: NaiveDate) -> String {
    x.format("%Y-%m-%d").to_string()
}

async fn seed(state: &AppState) -> Result<()> {
    if state.settings.get::<bool>("financedemo.seeded").await?.unwrap_or(false) {
        return Ok(());
    }
    if state.settings.get::<String>("campaign.timezone").await?.unwrap_or_default().is_empty() {
        state.settings.set("campaign.timezone", "America/New_York", None).await?;
    }
    let camp = Campaign::load(state).await?;
    let election = match camp.election_date.as_deref().and_then(|s| time::parse_date(s).ok()) {
        Some(e) => e,
        None => {
            state.settings.set("campaign.election_date", "2027-11-02", None).await?;
            NaiveDate::from_ymd_opt(2027, 11, 2).unwrap()
        }
    };
    state.settings.set("campaign.goal_cents", &25_000_000i64, None).await?;
    let tz = time::tz(state);
    let today = time::parse_date(&time::today(tz))?;
    let limits = hq_finance::rules::preset("ct", Some("state_senate"))?;
    state.settings.set("finance.limits", &limits, None).await?;
    let mut fs = hq_finance::common::FinSettings::load(state).await?;
    fs.reserve_cents = 500_000;
    state.settings.set("finance.settings", &fs, None).await?;

    state
        .db
        .tx(move |tx| {
            let now = time::now();
            let mut rng = Rng(20261221);
            let cat = |key: &str| -> Option<String> { tx.query_row("SELECT id FROM fin_categories WHERE system_key = ?1", [key], |r| r.get(0)).ok() };
            let acc: String = tx.query_row("SELECT id FROM fin_accounts ORDER BY sort LIMIT 1", [], |r| r.get(0))?;
            tx.execute("UPDATE fin_accounts SET opening_cents = 1850000, opening_date = '2026-08-01' WHERE id = ?1", [&acc])?;
            tx.execute(
                "INSERT INTO fin_accounts (id, name, kind, opening_cents, opening_date, sort) VALUES (?1, 'Petty cash', 'cash', 20000, '2026-08-01', 2)",
                [ids::new_id("facc")],
            )?;

            // ActBlue gifts: about 120 days, more on weekdays and around two email pushes.
            let start = today - Duration::days(120);
            let mut n = 0;
            let mut donors: Vec<(String, String, String, (&str, &str), (&str, &str))> = Vec::new();
            for i in 0..120 {
                let f = rng.pick(FIRST);
                let l = rng.pick(LAST);
                donors.push((format!("abd_demo{i:03}"), f.into(), l.into(), rng.pick(TOWNS), rng.pick(JOBS)));
            }
            let mut day = start;
            while day <= today {
                let push = matches!((today - day).num_days(), 2 | 3 | 30 | 31 | 60);
                let count = 1 + rng.next() % if push { 12 } else { 4 };
                for _ in 0..count {
                    let dn = &donors[(rng.next() as usize) % donors.len()];
                    let amount: i64 = match rng.next() % 100 {
                        0..=34 => 2_500,
                        35..=59 => 5_000,
                        60..=74 => 10_000,
                        75..=84 => 25_000,
                        85..=92 => 1_000,
                        93..=97 => 50_000,
                        _ => 100_000,
                    };
                    let fee = (amount as f64 * 0.0395).round() as i64;
                    let paid = format!("{}T{:02}:{:02}:00Z", d(day), 13 + rng.next() % 10, rng.next() % 60);
                    let disbursed = if (today - day).num_days() > 4 { Some(format!("{}T20:00:00Z", d(day + Duration::days(4)))) } else { None };
                    let missing = rng.chance(8);
                    let (occ, emp) = if missing { ("", "") } else { dn.4 };
                    n += 1;
                    let id = format!("demo-li-{n:05}");
                    tx.execute(
                        "INSERT INTO ab_contributions (lineitem_id, receipt_id, paid_at, local_date, amount_cents, fee_cents, donor_id, first_name, last_name, email,
                           city, state, zip, occupation, employer, refcode, form_name, disbursed_at, disbursement_id, recipient_election, source, created_at, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'CT', ?12, ?13, ?14, ?15, 'jane-doe-main', ?16, ?17, 'general', 'demo', ?18, ?18)",
                        params![
                            id, format!("AB{:09}", 100_000_000 + n), paid, d(day), amount, fee, dn.0, dn.1, dn.2,
                            format!("{}.{}@example.com", dn.1.to_lowercase(), dn.2.to_lowercase()), dn.3 .0, dn.3 .1, occ, emp,
                            if push { "email" } else { "web" }, disbursed, disbursed.as_ref().map(|_| format!("demo-dis-{}", d(day))), now
                        ],
                    )?;
                }
                day += Duration::days(1);
            }
            // Two refunds.
            tx.execute("UPDATE ab_contributions SET refunded_at = ?1, refund_cents = amount_cents, status = 'refunded' WHERE lineitem_id IN ('demo-li-00040','demo-li-00090')", [format!("{}T16:00:00Z", d(today - Duration::days(20)))])?;
            // Monthly donors.
            for i in 0..38 {
                let amt = [1_000i64, 1_500, 2_500, 5_000][i % 4];
                tx.execute(
                    "INSERT INTO ab_recurring (id, donor_id, started_at, amount_cents, period, charges, status) VALUES (?1, ?2, ?3, ?4, 'monthly', 3, 'active')",
                    params![format!("demo-rec-{i}"), donors[i].0, format!("{}T12:00:00Z", d(start)), amt],
                )?;
            }

            // The ledger.
            let add = |date: NaiveDate, dir: &str, cents: i64, key: &str, payee: &str, memo: &str, method: &str, extra: Option<(&str, &str, &str)>| -> Result<String> {
                let id = ids::new_id("txn");
                let vendor: Option<String> = if dir == "out" {
                    match tx.query_row("SELECT id FROM fin_vendors WHERE name = ?1", [payee], |r| r.get::<_, String>(0)) {
                        Ok(v) => Some(v),
                        Err(_) => {
                            let v = ids::new_id("fven");
                            tx.execute("INSERT INTO fin_vendors (id, name, city, state, created_at) VALUES (?1, ?2, 'Maple Hollow', 'CT', ?3)", params![v, payee, now])?;
                            Some(v)
                        }
                    }
                } else {
                    None
                };
                let deposited = if dir == "in" && method != "in_kind" && (today - date).num_days() > 7 { Some(d(date + Duration::days(2))) } else { None };
                tx.execute(
                    "INSERT INTO fin_transactions (id, date, direction, amount_cents, category_id, account_id, vendor_id, payee, memo, method, contributor_type, in_kind,
                       deposited_on, contributor_employer, contributor_occupation, contributor_city, source, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 'manual', ?17, ?17)",
                    params![
                        id, d(date), dir, cents, cat(key), acc, vendor, payee, memo, method,
                        if dir == "in" { extra.map(|e| e.0) } else { None }, (method == "in_kind") as i64, deposited,
                        extra.map(|e| e.1), extra.map(|e| e.2), if dir == "in" { Some("Riverbend") } else { None }, now
                    ],
                )?;
                Ok(id)
            };
            let mut w = start;
            while w <= today {
                let back = (today - w).num_days();
                if back % 14 == 3 {
                    add(w, "out", 240_000, "staff", "Payroll Partners", "Field organizer pay", "ach", None)?;
                }
                if back % 7 == 1 {
                    add(w, "out", 35_000 + (rng.next() % 40) as i64 * 1_000, "digital", "Pixelpath Ads", "Online ads for the email list", "card", None)?;
                }
                if back % 30 == 10 {
                    add(w, "out", 420_000, "mail", "Shoreline Print", "Postcards to likely voters", "check", None)?;
                }
                if back % 30 == 18 {
                    add(w, "out", 150_000, "consultants", "Brightline Strategy", "General consulting", "ach", None)?;
                }
                if back % 21 == 5 {
                    add(w, "out", 18_000 + (rng.next() % 20) as i64 * 500, "field", "Canvass Supply Co.", "Clipboards, maps and walk lists", "card", None)?;
                }
                if back % 45 == 12 {
                    add(w, "out", 62_000, "events", "Elm Harbor Hall", "Room for the town hall", "check", None)?;
                }
                if back % 30 == 25 {
                    add(w, "out", 35_000, "compliance", "Ledgerwise Compliance", "Treasurer services", "ach", None)?;
                }
                if back % 17 == 4 {
                    let f = rng.pick(FIRST);
                    let l = rng.pick(LAST);
                    let job = rng.pick(JOBS);
                    add(w, "in", [10_000i64, 25_000, 50_000][(rng.next() % 3) as usize], "checks", &format!("{f} {l}"), "Check at a house party", "check", Some(("individual", job.1, job.0)))?;
                }
                w += Duration::days(1);
            }
            add(today - Duration::days(70), "in", 1_000_000, "candidate_loan", "Jane Doe", "Loan from the candidate", "check", Some(("candidate", "", "")))?;
            add(today - Duration::days(40), "in", 100_000, "pac", "Riverbend Teachers PAC", "PAC contribution", "check", Some(("pac", "", "")))?;
            add(today - Duration::days(25), "in", 25_000, "in_kind", "Marlow Pembrook", "Coffee and pastries for volunteers", "in_kind", Some(("individual", "Maple Hollow Bakery", "Owner")))?;
            add(today - Duration::days(6), "in", 50_000, "checks", "Rowan Thornbury", "Check mailed to the office", "check", Some(("individual", "Harbor Works", "Engineer")))?;
            add(today - Duration::days(9), "out", 4_500, "office", "Corner Store", "misc", "cash", None)?;
            add(today - Duration::days(2), "out", 12_900, "office", "Cloudsheet Software", "Volunteer scheduling software", "card", None)?;

            // Repeating bills.
            let (_, me) = calc::month_bounds(today);
            let first_next = me + Duration::days(1);
            for (name, cents, key, vendor) in [("Field office rent", 150_000i64, "office", "Main Street Realty"), ("Phone and internet", 18_900, "office", "Riverbend Telecom")] {
                let vid = ids::new_id("fven");
                tx.execute("INSERT INTO fin_vendors (id, name, created_at) VALUES (?1, ?2, ?3)", params![vid, vendor, now])?;
                tx.execute(
                    "INSERT INTO fin_recurring (id, name, direction, amount_cents, category_id, vendor_id, account_id, cadence, next_date, active)
                     VALUES (?1, ?2, 'out', ?3, ?4, ?5, ?6, 'monthly', ?7, 1)",
                    params![ids::new_id("frec"), name, cents, cat(key), vid, acc, d(first_next)],
                )?;
            }

            // Debts.
            tx.execute(
                "INSERT INTO fin_debts (id, name, kind, original_cents, balance_cents, incurred_date, notes, lender) VALUES (?1, 'Loan from Jane Doe', 'candidate_loan', 1000000, 1000000, ?2, 'Repay after the election if money allows.', 'Jane Doe')",
                params![ids::new_id("fdebt"), d(today - Duration::days(70))],
            )?;
            tx.execute(
                "INSERT INTO fin_debts (id, name, kind, original_cents, balance_cents, incurred_date, due_date, lender) VALUES (?1, 'Lawn signs (Shoreline Print)', 'unpaid_bill', 240000, 240000, ?2, ?3, 'Shoreline Print')",
                params![ids::new_id("fdebt"), d(today - Duration::days(5)), d(today + Duration::days(20))],
            )?;

            // A starter budget of $240,000 from this month to election day.
            let months = calc::months_between(today, election);
            let cats = db::rows(tx, "SELECT id, share_bp FROM fin_categories WHERE direction = 'out' AND share_bp > 0", [])?;
            let total = 24_000_000i64;
            for c in &cats {
                let share = total * c["share_bp"].as_i64().unwrap_or(0) / 10_000;
                // Lighter at the start, heavier near the election.
                let weights: Vec<f64> = (0..months.len()).map(|i| 1.0 + i as f64 / months.len() as f64 * 2.0).collect();
                let sum: f64 = weights.iter().sum();
                for (i, m) in months.iter().enumerate() {
                    let amt = ((share as f64 * weights[i] / sum) / 100.0).round() as i64 * 100;
                    tx.execute("INSERT OR REPLACE INTO fin_budgets (id, category_id, month, amount_cents) VALUES (?1, ?2, ?3, ?4)", params![ids::new_id("fbud"), c["id"].as_str(), m, amt])?;
                }
            }
            // Last month's budget too, so budget against actual has history.
            let (lm, _) = calc::month_bounds(today - Duration::days(31));
            for c in &cats {
                let amt = 6_000_000 * c["share_bp"].as_i64().unwrap_or(0) / 10_000 / 100 * 100;
                tx.execute("INSERT OR REPLACE INTO fin_budgets (id, category_id, month, amount_cents) VALUES (?1, ?2, ?3, ?4)", params![ids::new_id("fbud"), c["id"].as_str(), calc::month_key(lm), amt])?;
            }

            // Reports: Connecticut dates for the election year, and last quarter filed.
            for p in calc::ct_periods(chrono::Datelike::year(&election), Some(election)) {
                tx.execute(
                    "INSERT INTO fin_periods (id, name, report_code, start_date, end_date, due_date, notes) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![ids::new_id("fper"), p.name, p.report_code, p.start_date, p.end_date, p.due_date, p.notes],
                )?;
            }
            tx.execute(
                "INSERT INTO fin_periods (id, name, report_code, start_date, end_date, due_date, filed_at, notes) VALUES (?1, 'Third quarter 2026', 'CT-Q3', '2026-07-01', '2026-09-30', '2026-10-10', '2026-10-08T15:00:00Z', 'Filed by the treasurer.')",
                [ids::new_id("fper")],
            )?;
            tx.execute(
                "INSERT INTO fin_periods (id, name, report_code, start_date, end_date, due_date, notes) VALUES (?1, 'Fourth quarter 2026', 'CT-Q4', '2026-10-01', '2026-12-31', '2027-01-10', ?2)",
                params![ids::new_id("fper"), "Dates from background research, not confirmed. Check them with your treasurer."],
            )?;

            // Two fundraisers with goals.
            for (title, days, goal) in [("House party in Maple Hollow", 18i64, 750_000i64), ("Spring fundraising dinner", 75, 2_500_000)] {
                let day = today + Duration::days(days);
                let at = format!("{}T23:00:00Z", d(day));
                tx.execute(
                    "INSERT INTO sch_events (id, title, type_key, start_at, end_at, start_date, end_date, goal_cents, status, created_at, updated_at)
                     VALUES (?1, ?2, 'fundraiser', ?3, ?3, ?4, ?4, ?5, 'confirmed', ?6, ?6)",
                    params![ids::new_id("evt"), title, at, d(day), goal, now],
                )?;
            }
            Ok(())
        })
        .await?;
    state.settings.set("financedemo.seeded", &true, None).await?;
    tracing::info!("finance sample data added");
    Ok(())
}
