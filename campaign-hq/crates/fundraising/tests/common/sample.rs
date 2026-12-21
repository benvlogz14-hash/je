//! Made-up ActBlue data for "Jane Doe for State Senate", for tests and the dev server. Nothing here is a real person:
//! names are mixed from two short lists, emails use example.org and phone numbers use the 555-01xx fiction range.
//!
//! The same seed always gives the same rows, so tests can rely on what is there.

#![allow(dead_code)]

use hq_core::chrono::{DateTime, Datelike, Duration, TimeZone, Timelike, Utc};
use hq_core::chrono_tz::Tz;
use rusqlite::{params, Connection};

pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    pub fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    /// 0..n
    pub fn below(&mut self, n: u64) -> u64 {
        if n == 0 { 0 } else { self.next() % n }
    }
    pub fn chance(&mut self, pct: u64) -> bool {
        self.below(100) < pct
    }
    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len() as u64) as usize]
    }
}

const FIRST: [&str; 40] = [
    "Avery", "Blake", "Cameron", "Dana", "Emerson", "Frankie", "Gray", "Harper", "Indigo", "Jules", "Kendall", "Logan",
    "Marlow", "Noel", "Oakley", "Parker", "Quinn", "Reese", "Sage", "Tatum", "Umber", "Vale", "Wren", "Xen", "Yael",
    "Zion", "Arden", "Briar", "Cove", "Dell", "Ellis", "Fable", "Glen", "Haven", "Ira", "Juniper", "Kit", "Lane", "Mica",
    "Nico",
];
const LAST: [&str; 40] = [
    "Ashgrove", "Birchfield", "Copperline", "Dunmore", "Elmstead", "Fernhall", "Glenwick", "Hollowell", "Ivywood",
    "Juniperton", "Kestrel", "Larkspur", "Millbrook", "Northvale", "Oakhurst", "Pinecrest", "Quarrystone", "Riverside",
    "Stonebridge", "Thornbury", "Underhill", "Valemont", "Willowby", "Yarrow", "Zephyrine", "Amberley", "Bramblewood",
    "Cedarholm", "Dovecote", "Emberly", "Foxglove", "Greystone", "Heathrow", "Inglenook", "Jasperly", "Kingsmere",
    "Lindenwood", "Meadowlark", "Nettlefield", "Orchardly",
];
const CITIES: [(&str, &str, &str); 8] = [
    ("Albany", "NY", "12207"),
    ("Troy", "NY", "12180"),
    ("Schenectady", "NY", "12305"),
    ("Saratoga Springs", "NY", "12866"),
    ("Delmar", "NY", "12054"),
    ("Cohoes", "NY", "12047"),
    ("Clifton Park", "NY", "12065"),
    ("Rensselaer", "NY", "12144"),
];
const AWAY: [(&str, &str, &str); 8] = [
    ("Hoboken", "NJ", "07030"),
    ("Hartford", "CT", "06103"),
    ("Philadelphia", "PA", "19103"),
    ("Oakland", "CA", "94612"),
    ("Boston", "MA", "02108"),
    ("Orlando", "FL", "32801"),
    ("Austin", "TX", "78701"),
    ("Chicago", "IL", "60601"),
];
const JOBS: [(&str, &str); 8] = [
    ("Teacher", "Albany City Schools"),
    ("Nurse", "Capital Region Hospital"),
    ("Engineer", "Hudson Valley Works"),
    ("Retired", "Retired"),
    ("Attorney", "Self-employed"),
    ("Small business owner", "Self-employed"),
    ("Software developer", "Example Tech Co"),
    ("Professor", "State University"),
];
/// Ref codes and how often each is used (out of 100). "" means no ref code.
pub const REFCODES: [(&str, u64); 8] = [
    ("email_dec", 26),
    ("ig_bio", 16),
    ("sms_eoy", 14),
    ("fb_ads", 12),
    ("door_qr", 7),
    ("mailer_fall", 6),
    ("launch_party", 5),
    ("", 14),
];
pub const FORM: &str = "janedoe";
pub const FORM_MONTHLY: &str = "janedoe-monthly";
pub const FORM_EVENT: &str = "janedoe-holiday-party";
pub const TEST_NAME: &str = "Ask amounts test";

#[derive(Debug, Default)]
pub struct Counts {
    pub donors: usize,
    pub gifts: usize,
    pub recurring: usize,
}

/// One gift to insert.
struct Gift {
    at: DateTime<Utc>,
    cents: i64,
    recurring: bool,
    recurrence: i64,
    refcode: String,
    form: String,
    test: Option<String>,
    express: bool,
    mobile: bool,
    election: &'static str,
}

fn pick_refcode(r: &mut Rng) -> String {
    let mut n = r.below(100);
    for (code, w) in REFCODES {
        if n < w {
            return code.to_string();
        }
        n -= w;
    }
    String::new()
}

/// A time of day weighted toward lunch and evenings, in the campaign's zone.
fn at_on(r: &mut Rng, tz: Tz, day: hq_core::chrono::NaiveDate) -> DateTime<Utc> {
    let hours = [7, 8, 9, 10, 11, 12, 12, 13, 13, 14, 15, 16, 17, 18, 19, 19, 20, 20, 20, 21, 21, 22, 23, 6];
    let h = *r.pick(&hours);
    let m = r.below(60) as u32;
    let naive = day.and_hms_opt(h, m, r.below(60) as u32).unwrap();
    tz.from_local_datetime(&naive).earliest().map(|d| d.with_timezone(&Utc)).unwrap_or_else(|| Utc.from_utc_datetime(&naive))
}

/// Fills the ActBlue mirror with a few months of made-up gifts ending at `now`. With `extras`, also adds labels and
/// costs for the ref codes and a pinned goal (what the dev server shows; tests make their own).
pub fn fill(c: &Connection, tz: Tz, now: DateTime<Utc>, seed: u64, extras: bool) -> rusqlite::Result<Counts> {
    let mut r = Rng::new(seed);
    let today = now.with_timezone(&tz).date_naive();
    let stamp = hq_core::time::fmt(now);
    let mut counts = Counts::default();
    c.execute_batch("BEGIN")?;
    for (name, kind, default) in [(FORM, "donate", 1), (FORM_MONTHLY, "donate", 0), (FORM_EVENT, "event", 0)] {
        c.execute(
            "INSERT OR IGNORE INTO ab_forms (name, url, kind, is_default, first_seen) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![name, format!("https://secure.actblue.com/donate/{name}"), kind, default, stamp],
        )?;
    }
    let n_donors = 260usize;
    let mut lineitem = 0u64;
    for i in 0..n_donors {
        let first = FIRST[i % FIRST.len()];
        let last = LAST[(i * 7 + i / FIRST.len()) % LAST.len()];
        let (city, st, zip) = if r.chance(78) { *r.pick(&CITIES) } else { *r.pick(&AWAY) };
        let job = *r.pick(&JOBS);
        let id = format!("dnr_s{i:03}");
        let email = format!("{}.{}{}@example.org", first.to_lowercase(), last.to_lowercase(), i);
        let phone = if r.chance(70) { Some(format!("(518) 555-01{:02}", i % 100)) } else { None };
        // What kind of donor: 0 small, 1 monthly, 2 big.
        let kind = match i {
            0 | 1 => 2,
            2..=4 => 2,
            _ if r.chance(16) => 1,
            _ if r.chance(10) => 2,
            _ => 0,
        };
        let missing_job = matches!(i, 2 | 3 | 4) || (kind == 2 && r.chance(15));
        let mut gifts: Vec<Gift> = Vec::new();
        let mut rec_row: Option<(String, DateTime<Utc>, i64, i64, DateTime<Utc>, &str, Option<DateTime<Utc>>, String)> = None;
        match (i, kind) {
            (0, _) => {
                // Over the per-election limit: two $2,000 gifts in the primary.
                for d in [70i64, 9] {
                    let day = today - Duration::days(d);
                    gifts.push(Gift { at: at_on(&mut r, tz, day), cents: 200_000, recurring: false, recurrence: 0, refcode: "launch_party".into(), form: FORM_EVENT.into(), test: None, express: false, mobile: false, election: "P2026" });
                }
            }
            (1, _) => {
                for d in [120i64, 40, 12] {
                    let day = today - Duration::days(d);
                    gifts.push(Gift { at: at_on(&mut r, tz, day), cents: 100_000, recurring: false, recurrence: 0, refcode: "email_dec".into(), form: FORM.into(), test: None, express: true, mobile: false, election: "P2026" });
                }
            }
            (_, 1) => {
                let started = today - Duration::days(30 + r.below(170) as i64);
                let cents = *r.pick(&[500i64, 1_000, 1_000, 1_500, 2_000, 2_500, 2_700, 5_000]);
                let cancelled = r.chance(22);
                let stop = if cancelled { Some(started + Duration::days(31 * (1 + r.below(4) as i64))) } else { None };
                let code = pick_refcode(&mut r);
                let mut d = started;
                let mut n = 0;
                let hour_at = at_on(&mut r, tz, started);
                let (h, m) = (hour_at.with_timezone(&tz).hour(), hour_at.with_timezone(&tz).minute());
                while d <= today && stop.map(|s| d < s).unwrap_or(true) {
                    n += 1;
                    let naive = d.and_hms_opt(h, m, 0).unwrap();
                    let at = tz.from_local_datetime(&naive).earliest().unwrap().with_timezone(&Utc);
                    if at <= now {
                        gifts.push(Gift { at, cents, recurring: true, recurrence: n, refcode: code.clone(), form: FORM_MONTHLY.into(), test: None, express: false, mobile: r.chance(60), election: "P2026" });
                    }
                    d = d.checked_add_months(hq_core::chrono::Months::new(1)).unwrap();
                }
                let first_at = gifts.first().map(|g| g.at).unwrap_or(now);
                let last_at = gifts.last().map(|g| g.at).unwrap_or(now);
                let status = if cancelled { "cancelled" } else { "active" };
                let cancel_at = stop.map(|s| tz.from_local_datetime(&s.and_hms_opt(9, 0, 0).unwrap()).earliest().unwrap().with_timezone(&Utc).min(now));
                rec_row = Some((format!("AB9{i:05}"), first_at, cents, gifts.len() as i64, last_at, status, cancel_at, code));
            }
            (_, k) => {
                let n = if k == 2 { 1 + r.below(3) } else { 1 + r.below(4) };
                for _ in 0..n {
                    let day = today - Duration::days(r.below(180) as i64);
                    let cents = if k == 2 {
                        *r.pick(&[25_000i64, 25_000, 50_000, 50_000, 100_000, 27_000])
                    } else {
                        *r.pick(&[500i64, 1_000, 1_000, 1_500, 2_000, 2_500, 2_500, 2_500, 5_000, 5_000, 10_000, 3_500, 7_500, 1_800])
                    };
                    let event = r.chance(8);
                    let test = if !event && r.chance(45) { Some(if r.chance(50) { "A: $25 first" } else { "B: $50 first" }.to_string()) } else { None };
                    let code = if event { "launch_party".to_string() } else { pick_refcode(&mut r) };
                    gifts.push(Gift {
                        at: at_on(&mut r, tz, day),
                        cents,
                        recurring: false,
                        recurrence: 0,
                        refcode: code,
                        form: if event { FORM_EVENT.into() } else { FORM.into() },
                        test,
                        express: r.chance(30),
                        mobile: r.chance(55),
                        election: "P2026",
                    });
                }
            }
        }
        // A few gifts earlier today so "Latest gifts" has something fresh.
        if i % 31 == 5 {
            let back = Duration::minutes(15 + r.below(240) as i64);
            let at = (now - back).max(tz.from_local_datetime(&today.and_hms_opt(0, 5, 0).unwrap()).earliest().unwrap().with_timezone(&Utc));
            gifts.push(Gift { at, cents: *r.pick(&[1_000i64, 2_500, 5_000]), recurring: false, recurrence: 0, refcode: "sms_eoy".into(), form: FORM.into(), test: None, express: true, mobile: true, election: "P2026" });
        }
        gifts.retain(|g| g.at <= now);
        if gifts.is_empty() {
            continue;
        }
        gifts.sort_by_key(|g| g.at);
        c.execute(
            "INSERT INTO ab_donors (id, match_key, email, first_name, last_name, phone, addr1, city, state, zip, country, occupation, employer, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'US',?11,?12,?13,?13)",
            params![
                id, email.to_lowercase(), email, first, last, phone, format!("{} Example St", 10 + i), city, st, zip,
                if missing_job { None } else { Some(job.0) }, if missing_job { None } else { Some(job.1) }, stamp
            ],
        )?;
        counts.donors += 1;
        for g in &gifts {
            lineitem += 1;
            let li = format!("li_s{lineitem:05}");
            let refunded = lineitem % 97 == 13;
            let fee = (g.cents as f64 * 0.0395).round() as i64;
            let local = g.at.with_timezone(&tz).date_naive().format("%Y-%m-%d").to_string();
            c.execute(
                "INSERT INTO ab_contributions (lineitem_id, receipt_id, paid_at, local_date, amount_cents, fee_cents, kind, recurring, recurring_period,
                   recurrence_number, donor_id, first_name, last_name, email, phone, addr1, city, state, zip, country, occupation, employer,
                   refcode, form_name, recipient, recipient_election, ab_test_name, ab_test_variation, is_express, is_mobile, payment_method,
                   refunded_at, refund_cents, status, source, created_at, updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,'US',?20,?21,?22,?23,'Friends of Jane Doe',?24,?25,?26,?27,?28,'card',?29,?30,?31,'demo',?3,?3)",
                params![
                    li, format!("AB{lineitem:07}"), hq_core::time::fmt(g.at), local, g.cents, fee,
                    if g.form == FORM_EVENT { "event" } else { "contribution" }, g.recurring as i64,
                    if g.recurring { "monthly" } else { "once" }, if g.recurring { Some(g.recurrence) } else { None },
                    id, first, last, email, phone, format!("{} Example St", 10 + i), city, st, zip,
                    if missing_job { None } else { Some(job.0) }, if missing_job { None } else { Some(job.1) },
                    if g.refcode.is_empty() { None } else { Some(g.refcode.clone()) }, g.form, g.election,
                    g.test.as_ref().map(|_| TEST_NAME), g.test.clone(), g.express as i64, g.mobile as i64,
                    if refunded { Some(hq_core::time::fmt((g.at + Duration::days(2)).min(now))) } else { None },
                    if refunded { Some(g.cents) } else { None },
                    if refunded { "refunded" } else { "paid" },
                ],
            )?;
            counts.gifts += 1;
        }
        if let Some((rid, started, cents, charges, last_at, status, cancel_at, code)) = rec_row {
            c.execute(
                "INSERT INTO ab_recurring (id, donor_id, started_at, amount_cents, period, charges, last_charge_at, status, cancelled_at, form_name, refcode)
                 VALUES (?1,?2,?3,?4,'monthly',?5,?6,?7,?8,?9,?10)",
                params![rid, id, hq_core::time::fmt(started), cents, charges, hq_core::time::fmt(last_at), status, cancel_at.map(hq_core::time::fmt), FORM_MONTHLY, if code.is_empty() { None } else { Some(code) }],
            )?;
            counts.recurring += 1;
        }
    }
    // Donor totals, the way the ingest keeps them.
    c.execute_batch(
        "UPDATE ab_donors SET
           gift_count    = (SELECT COUNT(*) FROM ab_contributions c WHERE c.donor_id = ab_donors.id AND c.status <> 'refunded'),
           total_cents   = (SELECT COALESCE(SUM(c.amount_cents - COALESCE(c.refund_cents,0)),0) FROM ab_contributions c WHERE c.donor_id = ab_donors.id),
           refund_cents  = (SELECT COALESCE(SUM(c.refund_cents),0) FROM ab_contributions c WHERE c.donor_id = ab_donors.id),
           largest_cents = (SELECT COALESCE(MAX(c.amount_cents),0) FROM ab_contributions c WHERE c.donor_id = ab_donors.id AND c.status <> 'refunded'),
           first_gift_at = (SELECT MIN(c.paid_at) FROM ab_contributions c WHERE c.donor_id = ab_donors.id),
           last_gift_at  = (SELECT MAX(c.paid_at) FROM ab_contributions c WHERE c.donor_id = ab_donors.id),
           first_refcode = (SELECT c.refcode FROM ab_contributions c WHERE c.donor_id = ab_donors.id ORDER BY c.paid_at LIMIT 1),
           last_refcode  = (SELECT c.refcode FROM ab_contributions c WHERE c.donor_id = ab_donors.id ORDER BY c.paid_at DESC LIMIT 1),
           recurring_active = EXISTS (SELECT 1 FROM ab_recurring r WHERE r.donor_id = ab_donors.id AND r.status = 'active'),
           recurring_cents  = (SELECT COALESCE(SUM(r.amount_cents),0) FROM ab_recurring r WHERE r.donor_id = ab_donors.id AND r.status = 'active');",
    )?;
    if extras {
        for (code, label, channel, campaign) in [
            ("email_dec", "December email series", "email", "December push"),
            ("ig_bio", "Instagram bio link", "instagram", ""),
            ("sms_eoy", "End of year text", "sms", "December push"),
            ("fb_ads", "Facebook ads", "ads", "December push"),
            ("door_qr", "QR code on door hangers", "door", "Field"),
            ("mailer_fall", "Fall mailer", "mail", "Field"),
            ("launch_party", "Launch party", "event", ""),
        ] {
            c.execute(
                "INSERT OR IGNORE INTO fr_refcodes (code, label, channel, campaign, created_at) VALUES (?1,?2,?3,NULLIF(?4,''),?5)",
                params![code, label, channel, campaign, stamp],
            )?;
        }
        for (id, code, days_ago, cents, note) in [
            ("rcc_s1", "fb_ads", 40i64, 40_000i64, "First ad buy"),
            ("rcc_s2", "fb_ads", 12, 60_000, "December ad buy"),
            ("rcc_s3", "mailer_fall", 75, 120_000, "Printing and postage"),
        ] {
            let d = (today - Duration::days(days_ago)).format("%Y-%m-%d").to_string();
            c.execute(
                "INSERT OR IGNORE INTO fr_refcode_costs (id, code, date, amount_cents, note, created_at) VALUES (?1,?2,?3,?4,?5,?6)",
                params![id, code, d, cents, note, stamp],
            )?;
        }
        let start = today.with_day(1).unwrap();
        let end = start.checked_add_months(hq_core::chrono::Months::new(1)).unwrap() - Duration::days(1);
        c.execute(
            "INSERT OR IGNORE INTO fr_goals (id, name, kind, target, start_date, end_date, pinned, created_at) VALUES ('gol_s1', ?1, 'amount', 2500000, ?2, ?3, 1, ?4)",
            params![format!("{} push", start.format("%B")), start.format("%Y-%m-%d").to_string(), end.format("%Y-%m-%d").to_string(), stamp],
        )?;
        c.execute(
            "INSERT OR IGNORE INTO fr_goals (id, name, kind, target, start_date, end_date, pinned, created_at) VALUES ('gol_s2', '120 people giving', 'donors', 120, ?1, ?2, 0, ?3)",
            params![(today - Duration::days(60)).format("%Y-%m-%d").to_string(), (today + Duration::days(40)).format("%Y-%m-%d").to_string(), stamp],
        )?;
    }
    c.execute_batch("COMMIT")?;
    Ok(counts)
}
