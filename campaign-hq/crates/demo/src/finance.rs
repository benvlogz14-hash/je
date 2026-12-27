//! Finance: accounts, categories, vendors, a year of spending and other money in, budgets, a candidate loan, an
//! unpaid bill, repeating costs and reporting periods. ActBlue money is never copied here.

use hq_core::chrono::{Datelike, NaiveDate};
use hq_core::prelude::*;

use crate::fundraising::add_months_date;
use crate::util::*;
use crate::Ctx;

struct Cats {
    ids: Vec<(String, String)>,
}

impl Cats {
    fn id(&self, name: &str) -> String {
        self.ids.iter().find(|c| c.0 == name).map(|c| c.1.clone()).unwrap_or_default()
    }
}

const OUT: &[(&str, &str, &str)] = &[
    ("Staff and payroll", "Staff", "sky"),
    ("Consultants", "Staff", "lavender"),
    ("Digital ads", "Advertising", "rose"),
    ("Printing and mail", "Advertising", "peach"),
    ("Yard signs and literature", "Advertising", "butter"),
    ("Events", "Events", "mint"),
    ("Travel and mileage", "Operations", "sage"),
    ("Office and rent", "Operations", "slate"),
    ("Software and tools", "Operations", "sky"),
    ("Compliance and legal", "Operations", "lavender"),
    ("Bank and card fees", "Operations", "slate"),
    ("Polling and research", "Research", "peach"),
    ("Food and supplies", "Operations", "butter"),
];
const IN: &[(&str, &str, &str)] = &[
    ("Checks and cash gifts", "Contributions", "mint"),
    ("PAC and party gifts", "Contributions", "sage"),
    ("Candidate loan", "Loans", "lavender"),
    ("Interest", "Other income", "sky"),
];

pub(crate) fn seed(tx: &Transaction, cx: &mut Ctx) -> Result<()> {
    let mut rng = Rng::new(0xF1_2026);
    let t0 = cx.now - days(400);

    // Accounts.
    let acct = |rng: &mut Rng, name: &str, kind: &str, opening: i64, sort: i64| -> Result<String> {
        let id = sid(rng, "acc", t0);
        ins(
            tx,
            "fin_accounts",
            &[
                ("id", &id),
                ("name", &name),
                ("kind", &kind),
                ("opening_cents", &opening),
                ("opening_date", &ds(cx.today - days(400))),
                ("sort", &sort),
            ],
        )?;
        Ok(id)
    };
    let operating = acct(&mut rng, "Operating account (Shoreline Community Bank)", "bank", 0, 0)?;
    let savings = acct(&mut rng, "Savings (Shoreline Community Bank)", "bank", 500_000, 1)?;
    let card = acct(&mut rng, "Campaign debit card", "card", 0, 2)?;
    let cash = acct(&mut rng, "Petty cash", "cash", 20_000, 3)?;

    // Categories: reuse one the finance module already made with the same name, else add a sample one.
    let mut cats = Cats { ids: Vec::new() };
    for (dir, list) in [("out", OUT), ("in", IN)] {
        for (i, (name, group, tone)) in list.iter().enumerate() {
            let existing: Option<String> = tx
                .query_row(
                    "SELECT id FROM fin_categories WHERE name = ?1 COLLATE NOCASE AND direction = ?2 AND archived = 0",
                    params![name, dir],
                    |r| r.get(0),
                )
                .optional()?;
            let id = match existing {
                Some(id) => id,
                None => {
                    let id = sid(&mut rng, "cat", t0);
                    ins(
                        tx,
                        "fin_categories",
                        &[
                            ("id", &id),
                            ("name", name),
                            ("direction", &dir),
                            ("group_name", group),
                            ("tone", tone),
                            ("sort", &(i as i64 + 100)),
                        ],
                    )?;
                    id
                }
            };
            cats.ids.push((name.to_string(), id));
        }
    }

    // Vendors (made-up businesses).
    let vendors: &[(&str, &str, &str, &str)] = &[
        ("Shoreline Payroll Services", "Staff and payroll", "New Haven", "06511"),
        ("Harbor Digital Strategies", "Consultants", "Hartford", "06103"),
        ("Meta ads", "Digital ads", "Menlo Park", "94025"),
        ("Search ads", "Digital ads", "Mountain View", "94043"),
        ("Shoreline Print Co.", "Printing and mail", "Branford", "06405"),
        ("Shoreline Sign Shop", "Yard signs and literature", "Guilford", "06437"),
        ("Bayview Hall", "Events", "Madison", "06443"),
        ("Coastline Catering", "Events", "Branford", "06405"),
        ("Green Street Office Rentals", "Office and rent", "Branford", "06405"),
        ("Canvasly", "Software and tools", "Boston", "02116"),
        ("Bellbird Texting", "Software and tools", "Providence", "02906"),
        ("Ledgerline Compliance", "Compliance and legal", "Hartford", "06103"),
        ("Northpoint Research", "Polling and research", "New Haven", "06511"),
        ("Bluefin Bagels", "Food and supplies", "Branford", "06405"),
        ("Shoreline Community Bank", "Bank and card fees", "Branford", "06405"),
        ("Post office", "Printing and mail", "Branford", "06405"),
    ];
    let mut vid: Vec<(String, String)> = Vec::new();
    for (name, cat, city, zip) in vendors {
        let id = sid(&mut rng, "ven", t0);
        ins(
            tx,
            "fin_vendors",
            &[
                ("id", &id),
                ("name", name),
                ("addr1", &format!("{} Main Street", 10 + name.len() * 7)),
                ("city", city),
                ("state", &if zip.starts_with('0') && !zip.starts_with("02") { "CT" } else if zip.starts_with("02") { if *city == "Providence" { "RI" } else { "MA" } } else { "CA" }),
                ("zip", zip),
                ("default_category_id", &cats.id(cat)),
                ("created_at", &ts(t0)),
            ],
        )?;
        vid.push((name.to_string(), id));
    }
    let v = |name: &str| vid.iter().find(|x| x.0 == name).map(|x| x.1.clone()).unwrap_or_default();

    let mut n = 0usize;
    let mut check_no = 1040i64;
    let mut put = |rng: &mut Rng, t: T| -> Result<()> {
        if t.date > cx.today {
            return Ok(());
        }
        let at = at_local(t.date, 11, 0, cx.tz);
        let id = sid(rng, "txn", at);
        let reference = if t.method == "check" {
            check_no += 1;
            Some(check_no.to_string())
        } else {
            t.reference.clone()
        };
        let reconciled = (cx.today - t.date).num_days() > 40;
        ins(
            tx,
            "fin_transactions",
            &[
                ("id", &id),
                ("date", &ds(t.date)),
                ("direction", &t.dir),
                ("amount_cents", &t.cents),
                ("category_id", &cats.id(t.cat)),
                ("account_id", &t.account),
                ("vendor_id", &t.vendor),
                ("payee", &t.payee),
                ("memo", &t.memo),
                ("method", &t.method),
                ("reference", &reference),
                ("contributor_type", &t.ctype),
                ("in_kind", &t.in_kind),
                ("event_id", &t.event),
                ("refcode", &t.refcode),
                ("source", &"demo"),
                ("reconciled", &reconciled),
                ("created_by", &t.by),
                ("created_at", &ts(at)),
                ("updated_at", &ts(at)),
            ],
        )?;
        n += 1;
        Ok(())
    };
    let base = |date: NaiveDate, dir: &'static str, cents: i64, cat: &'static str, vendor: &str, payee: &str, memo: &str, method: &'static str, account: &str, by: &str| T {
        date,
        dir,
        cents,
        cat,
        vendor: if vendor.is_empty() { None } else { Some(vendor.to_string()) },
        payee: payee.to_string(),
        memo: memo.to_string(),
        method,
        account: account.to_string(),
        reference: None,
        ctype: None,
        in_kind: false,
        event: None,
        refcode: None,
        by: by.to_string(),
    };
    let fin = cx.people.admin.id.clone();
    let staff = cx.people.staff.id.clone();
    let digital = cx.people.digital.id.clone();

    // Payroll every other Friday; bigger once the field director joined.
    let mut d = cx.today - days(300);
    while d.weekday() != hq_core::chrono::Weekday::Fri {
        d = d.succ_opt().unwrap_or(d);
    }
    while d <= cx.today {
        let age = (cx.today - d).num_days();
        let cents = if age > 130 { 380_000 } else { 620_000 } + rng.range(-2000, 2000);
        put(&mut rng, base(d, "out", cents, "Staff and payroll", &v("Shoreline Payroll Services"), "Shoreline Payroll Services", "Staff payroll and payroll taxes", "ach", &operating, &fin))?;
        d += days(14);
    }
    // Monthly costs.
    for m in 0..12 {
        let first = add_months_date(NaiveDate::from_ymd_opt(cx.today.year(), cx.today.month(), 1).unwrap_or(cx.today), -m);
        let age = (cx.today - first).num_days();
        if age <= 330 {
            put(&mut rng, base(first, "out", 110_000, "Office and rent", &v("Green Street Office Rentals"), "Green Street Office Rentals", "Field office rent", "check", &operating, &fin))?;
        }
        put(&mut rng, base(first + days(2), "out", 18_900, "Software and tools", &v("Canvasly"), "Canvasly", "Voter file and volunteer tool, monthly", "card", &card, &digital))?;
        let rr = rng.range(0, 6000);
        put(&mut rng, base(first + days(4), "out", 9_900 + rr, "Software and tools", &v("Bellbird Texting"), "Bellbird Texting", "Texting plan and credits", "card", &card, &digital))?;
        put(&mut rng, base(first + days(9), "out", 45_000, "Compliance and legal", &v("Ledgerline Compliance"), "Ledgerline Compliance", "Treasurer and compliance services", "ach", &operating, &fin))?;
        if age <= 240 {
            put(&mut rng, base(first + days(1), "out", 250_000, "Consultants", &v("Harbor Digital Strategies"), "Harbor Digital Strategies", "Digital strategy retainer", "ach", &operating, &fin))?;
        }
        put(&mut rng, base(first + days(27).min(days(26)), "out", 1_200, "Bank and card fees", &v("Shoreline Community Bank"), "Shoreline Community Bank", "Monthly account fee", "other", &operating, &fin))?;
        let rr = rng.range(0, 14_000);
        put(&mut rng, base(first + days(20), "out", 12_000 + rr, "Travel and mileage", "", "Jane Doe", "Mileage for district events", "ach", &operating, &fin))?;
        let mut interest = base(first + days(27), "in", 300 + rng.range(0, 500), "Interest", "", "Shoreline Community Bank", "Savings interest", "other", &savings, &fin);
        interest.ctype = Some("other".into());
        put(&mut rng, interest)?;
        for _ in 0..rng.range(1, 4) {
            let day = first + days(rng.range(0, 27));
            let acc = if rng.chance(0.4) { &cash } else { &card };
            let rr = rng.range(0, 6500);
            put(&mut rng, base(day, "out", 1_800 + rr, "Food and supplies", &v("Bluefin Bagels"), "Bluefin Bagels", "Coffee and bagels for volunteers", if acc == &cash { "cash" } else { "card" }, acc, &staff))?;
        }
    }
    // Ads, weekly from about 200 days ago, tagged with the ref code they promoted.
    let mut a = 200i64;
    while a >= 0 {
        let d = cx.today - days(a);
        let code = match a {
            x if x > 180 => "fb_post_healthcare",
            x if x > 60 => "fb_post_endorsement",
            _ => "fb_post_costs",
        };
        let mut t = base(d, "out", 25_000 + rng.range(0, 65_000), "Digital ads", &v("Meta ads"), "Meta ads", "Instagram and Facebook ads", "card", &card, &digital);
        t.refcode = Some(code.into());
        put(&mut rng, t)?;
        if a % 28 == 0 {
            let rr = rng.range(0, 20_000);
            put(&mut rng, base(d + days(1), "out", 15_000 + rr, "Digital ads", &v("Search ads"), "Search ads", "Search ads for the name", "card", &card, &digital))?;
        }
        a -= 7;
    }
    // Printing, mail and signs.
    for (ago, cents, cat, vendor, memo) in [
        (330i64, 240_000i64, "Yard signs and literature", "Shoreline Sign Shop", "Yard signs (500)"),
        (300, 85_000, "Printing and mail", "Shoreline Print Co.", "Palm cards (10,000)"),
        (240, 420_000, "Printing and mail", "Shoreline Print Co.", "Spring mailer, design and print"),
        (238, 310_000, "Printing and mail", "Post office", "Spring mailer postage"),
        (200, 36_000, "Printing and mail", "Shoreline Print Co.", "Door hangers with the QR code"),
        (150, 180_000, "Yard signs and literature", "Shoreline Sign Shop", "Yard signs, second order (350)"),
        (120, 560_000, "Printing and mail", "Shoreline Print Co.", "Fall mailer, design and print"),
        (118, 340_000, "Printing and mail", "Post office", "Fall mailer postage"),
        (90, 43_000, "Printing and mail", "Shoreline Print Co.", "Door hangers, second run"),
        (35, 98_000, "Printing and mail", "Shoreline Print Co.", "Holiday cards for donors"),
    ] {
        let d = cx.today - days(ago);
        put(&mut rng, base(d, "out", cents, cat, &v(vendor), vendor, memo, "check", &operating, &fin))?;
    }
    put(&mut rng, base(cx.today - days(120), "out", 850_000, "Polling and research", &v("Northpoint Research"), "Northpoint Research", "District poll, 400 likely voters", "check", &operating, &fin))?;
    // Events: venue and catering for each fundraiser in the last year, checks collected at them.
    let year_events: Vec<_> = cx.fundraisers.iter().filter(|e| e.date <= cx.today && (cx.today - e.date).num_days() <= 365).cloned().collect();
    for e in &year_events {
        let mut venue = base(e.date - days(10), "out", 40_000 + rng.range(0, 90_000), "Events", &v("Bayview Hall"), "Bayview Hall", &format!("Venue deposit: {}", e.title), "check", &operating, &staff);
        venue.event = Some(e.id.clone());
        put(&mut rng, venue)?;
        let mut food = base(e.date, "out", 30_000 + rng.range(0, 70_000), "Events", &v("Coastline Catering"), "Coastline Catering", &format!("Food: {}", e.title), "card", &card, &staff);
        food.event = Some(e.id.clone());
        put(&mut rng, food)?;
        for _ in 0..rng.range(2, 6) {
            let first = rng.pick(crate::names::FIRST);
            let last = rng.pick(crate::names::LAST);
            let mut chk = base(e.date + days(2), "in", *rng.pick(&[10_000i64, 25_000, 25_000, 50_000]), "Checks and cash gifts", "", &format!("{first} {last}"), &format!("Check at {}", e.title), "check", &operating, &fin);
            chk.ctype = Some("individual".into());
            chk.event = Some(e.id.clone());
            chk.reference = Some(rng.range(1000, 9999).to_string());
            chk.method = "other";
            put(&mut rng, chk)?;
        }
        let mut wine = base(e.date, "in", 18_000, "Checks and cash gifts", "", "Shoreline wine shop (in kind)", &format!("Donated wine for {}", e.title), "in_kind", &operating, &fin);
        wine.in_kind = true;
        wine.ctype = Some("other".into());
        wine.event = Some(e.id.clone());
        put(&mut rng, wine)?;
    }
    // Committees and the candidate's own loan.
    for (ago, cents, payee, ctype) in [
        (310i64, 100_000i64, "Shoreline Teachers PAC", "pac"),
        (190, 75_000, "Building Trades Council PAC", "pac"),
        (95, 50_000, "Town Democratic Committee", "party"),
        (40, 100_000, "Shoreline Teachers PAC", "pac"),
    ] {
        let mut t = base(cx.today - days(ago), "in", cents, "PAC and party gifts", "", payee, "Committee contribution", "check", &operating, &fin);
        t.ctype = Some(ctype.into());
        t.method = "other";
        put(&mut rng, t)?;
    }
    let loan_day = cx.today - days(360);
    let mut loan = base(loan_day, "in", 1_000_000, "Candidate loan", "", "Jane Doe", "Loan from the candidate", "ach", &operating, &fin);
    loan.ctype = Some("candidate".into());
    put(&mut rng, loan)?;
    drop(put);
    cx.report.transactions = n;

    ins(
        tx,
        "fin_debts",
        &[
            ("id", &sid(&mut rng, "dbt", at_local(loan_day, 10, 0, cx.tz))),
            ("name", &"Loan from Jane Doe"),
            ("kind", &"candidate_loan"),
            ("original_cents", &1_000_000i64),
            ("balance_cents", &1_000_000i64),
            ("incurred_date", &ds(loan_day)),
            ("notes", &"To be repaid after the election if money allows."),
        ],
    )?;
    ins(
        tx,
        "fin_debts",
        &[
            ("id", &sid(&mut rng, "dbt", cx.now - days(6))),
            ("name", &"Shoreline Print Co. invoice for the January mailer"),
            ("kind", &"unpaid_bill"),
            ("original_cents", &245_000i64),
            ("balance_cents", &245_000i64),
            ("incurred_date", &ds(cx.today - days(6))),
            ("due_date", &ds(cx.today + days(14))),
        ],
    )?;

    // Budgets: last 11 months and the next 6, per spending category.
    let budget: &[(&str, i64)] = &[
        ("Staff and payroll", 1_250_000),
        ("Consultants", 250_000),
        ("Digital ads", 260_000),
        ("Printing and mail", 300_000),
        ("Yard signs and literature", 50_000),
        ("Events", 150_000),
        ("Travel and mileage", 25_000),
        ("Office and rent", 110_000),
        ("Software and tools", 35_000),
        ("Compliance and legal", 45_000),
        ("Bank and card fees", 1_500),
        ("Polling and research", 80_000),
        ("Food and supplies", 12_000),
    ];
    let this_month = NaiveDate::from_ymd_opt(cx.today.year(), cx.today.month(), 1).unwrap_or(cx.today);
    for m in -11..=6 {
        let month = add_months_date(this_month, m);
        let key = month.format("%Y-%m").to_string();
        for (cat, cents) in budget {
            let grow = if m > 0 { 1.0 + 0.08 * m as f64 } else { 1.0 };
            ins(
                tx,
                "fin_budgets",
                &[
                    ("id", &sid(&mut rng, "bud", at_local(month, 9, 0, cx.tz))),
                    ("category_id", &cats.id(cat)),
                    ("month", &key),
                    ("amount_cents", &(((*cents as f64) * grow) as i64 / 100 * 100)),
                ],
            )?;
        }
    }

    // Repeating costs.
    let next_first = add_months_date(this_month, 1);
    for (name, cents, cat, vendor, cadence, next) in [
        ("Field office rent", 110_000i64, "Office and rent", "Green Street Office Rentals", "monthly", next_first),
        ("Canvasly subscription", 18_900, "Software and tools", "Canvasly", "monthly", next_first + days(2)),
        ("Treasurer and compliance", 45_000, "Compliance and legal", "Ledgerline Compliance", "monthly", next_first + days(9)),
        ("Digital strategy retainer", 250_000, "Consultants", "Harbor Digital Strategies", "monthly", next_first + days(1)),
        ("Weekly ad budget", 45_000, "Digital ads", "Meta ads", "weekly", cx.today + days(3)),
    ] {
        ins(
            tx,
            "fin_recurring",
            &[
                ("id", &sid(&mut rng, "frc", t0)),
                ("name", &name),
                ("direction", &"out"),
                ("amount_cents", &cents),
                ("category_id", &cats.id(cat)),
                ("vendor_id", &v(vendor)),
                ("account_id", &if cadence == "weekly" { card.clone() } else { operating.clone() }),
                ("cadence", &cadence),
                ("next_date", &ds(next)),
            ],
        )?;
    }

    // Reporting periods: the last six quarters (filed) and this one.
    let q_month = ((cx.today.month0() / 3) * 3) + 1;
    let q_start = NaiveDate::from_ymd_opt(cx.today.year(), q_month, 1).unwrap_or(cx.today);
    for k in (0..=6).rev() {
        let s = add_months_date(q_start, -3 * k);
        let e = add_months_date(s, 3) - days(1);
        let due = add_months_date(s, 3) + days(9);
        let name = format!("Q{} {} report", (s.month0() / 3) + 1, s.year());
        let filed = (due < cx.today).then(|| ts(at_local(due - days(2), 15, 0, cx.tz)));
        ins(
            tx,
            "fin_periods",
            &[
                ("id", &sid(&mut rng, "per", at_local(s, 9, 0, cx.tz))),
                ("name", &name),
                ("start_date", &ds(s)),
                ("end_date", &ds(e)),
                ("due_date", &ds(due)),
                ("filed_at", &filed),
                ("notes", &(k == 0).then_some("Due soon: check that every expense has a receipt.")),
            ],
        )?;
    }
    let _ = savings;
    compliance_samples(tx, cx, &mut rng, &cats, &operating)?;
    Ok(())
}

/// Made-up gifts that each trip one compliance check (Finance, Compliance): two checks from one person that go over
/// the limit, a gift of $100 or more with no occupation or employer, an LLC, and cash over the $100 cap.
fn compliance_samples(tx: &Transaction, cx: &Ctx, rng: &mut Rng, cats: &Cats, account: &str) -> Result<()> {
    // The donor-detail columns come with the finance module's own migration; without it there is no Compliance page.
    let has: i64 = tx.query_row("SELECT COUNT(*) FROM pragma_table_info('fin_transactions') WHERE name = 'contributor_addr'", [], |r| r.get(0))?;
    if has == 0 {
        return Ok(());
    }
    // The other checks and cash gifts came with the giver's job written down, as a careful treasurer would have it.
    let jobs: [(&str, &str); 6] = [("Teacher", "City Schools"), ("Nurse", "County Hospital"), ("Engineer", "Mesa Engineering"), ("Retired", "Retired"), ("Attorney", "Self-employed"), ("Owner", "Self-employed")];
    let gifts: Vec<String> = db::rows(tx, "SELECT id FROM fin_transactions WHERE source = 'demo' AND contributor_type = 'individual' AND direction = 'in' ORDER BY date, id", params![])?
        .iter()
        .filter_map(|r| r["id"].as_str().map(str::to_string))
        .collect();
    for (i, id) in gifts.iter().enumerate() {
        let (occupation, employer) = jobs[i % jobs.len()];
        tx.execute("UPDATE fin_transactions SET contributor_occupation = ?2, contributor_employer = ?3 WHERE id = ?1", params![id, occupation, employer])?;
    }
    let cat = cats.id("Checks and cash gifts");
    // A few recent things to fix, each still inside its deadline.
    #[allow(clippy::type_complexity)]
    let rows: &[(i64, i64, &str, &str, &str, &str, &str, &str, &str)] = &[
        // (days ago, cents, payee, method, type, employer, occupation, memo, street)
        (30, 150_000, "Jordan Ellis", "check", "individual", "Front Range Clinic", "Nurse", "House party", "418 Larch St"),
        (5, 125_000, "Jordan Ellis", "check", "individual", "Front Range Clinic", "Nurse", "Second gift", "418 Larch St"),
        (20, 15_000, "Riley Brooks", "check", "individual", "", "", "Mailed in", "77 Aspen Ct"),
        (16, 20_000, "Summit Ridge Partners LLC", "check", "other", "", "", "Business check", "1200 Market St"),
        (6, 14_000, "Casey Lindqvist", "cash", "individual", "City Library", "Librarian", "Cash at the meet and greet", "9 Spruce Way"),
    ];
    for (ago, cents, payee, method, ctype, employer, occupation, memo, street) in rows {
        let date = cx.today - days(*ago);
        let at = at_local(date, 12, 0, cx.tz);
        let id = sid(rng, "txn", at);
        let opt = |v: &str| if v.is_empty() { None } else { Some(v.to_string()) };
        ins(
            tx,
            "fin_transactions",
            &[
                ("id", &id),
                ("date", &ds(date)),
                ("direction", &"in"),
                ("amount_cents", cents),
                ("category_id", &cat),
                ("account_id", &account),
                ("payee", payee),
                ("memo", memo),
                ("method", method),
                ("contributor_type", ctype),
                ("contributor_addr", street),
                ("contributor_city", &"Denver"),
                ("contributor_state", &"CO"),
                ("contributor_zip", &"80202"),
                ("contributor_employer", &opt(employer)),
                ("contributor_occupation", &opt(occupation)),
                ("in_kind", &false),
                ("source", &"demo"),
                ("reconciled", &false),
                ("created_at", &ts(at)),
                ("updated_at", &ts(at)),
            ],
        )?;
    }
    // Checks and cash more than a week old have been taken to the bank.
    tx.execute(
        "UPDATE fin_transactions SET deposited_on = date(date, '+3 days') WHERE source = 'demo' AND direction = 'in' AND method IN ('check', 'cash') AND date <= ?1",
        [ds(cx.today - days(7))],
    )?;
    Ok(())
}

/// The compliance rules the sample uses: Colorado, with the office left open ("Another office") and the person limit
/// typed in, so the sample never claims an office for the candidate.
pub(crate) fn sample_rules() -> Value {
    json!({ "rule_set": "colorado", "office": "other", "custom": { "limit_cents": 250_000, "per": "election" } })
}

/// Puts those rules in only when no rules were picked yet.
pub(crate) async fn compliance_settings(state: &AppState) -> Result<()> {
    if state.settings.get::<Value>("compliance.settings").await?.is_none() {
        state.settings.set("compliance.settings", &sample_rules(), None).await?;
    }
    Ok(())
}

struct T {
    date: NaiveDate,
    dir: &'static str,
    cents: i64,
    cat: &'static str,
    vendor: Option<String>,
    payee: String,
    memo: String,
    method: &'static str,
    account: String,
    reference: Option<String>,
    ctype: Option<String>,
    in_kind: bool,
    event: Option<String>,
    refcode: Option<String>,
    by: String,
}
