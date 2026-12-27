//! ActBlue mirror and fundraising objects: about 18 months of gifts, donors, recurring pledges, ref codes, forms,
//! an A/B test, goals, call time and pledges.

use std::collections::{BTreeMap, HashMap, HashSet};

use hq_core::chrono::{DateTime, Datelike, NaiveDate, Utc, Weekday};
use hq_core::prelude::*;

use crate::names::*;
use crate::util::*;
use crate::{Ctx, Donor, Gift, PlanEvent, DEFAULT_FORM};

/// Days of giving history.
const HISTORY_DAYS: i64 = 548;
/// About how many people have given.
const DONORS: usize = 1300;
/// The sample's limit for one person (the same as `finance::sample_rules`), so no sample donor is over it.
const LIMIT_CENTS: i64 = 250_000;
/// Recurring pledges started over the campaign.
const PLEDGES: usize = 190;
/// The month the Instagram automations started (days before today).
const DM_START_DAYS: i64 = 270;

const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

fn mon_yy(d: NaiveDate) -> String {
    format!("{}{:02}", MONTHS[d.month0() as usize], d.year() % 100)
}

fn season_title(d: NaiveDate, town: &str, i: usize) -> String {
    let kind = match d.month() {
        12 => "Holiday party",
        1 | 2 => "Winter brunch",
        3..=5 => {
            if i % 2 == 0 {
                "Spring house party"
            } else {
                "Coffee with Jane"
            }
        }
        6..=8 => "Summer clambake",
        _ => {
            if i % 2 == 0 {
                "Fall reception"
            } else {
                "House party"
            }
        }
    };
    format!("{kind} in {town}")
}

/// The campaign's fundraising events, past and the next six weeks, relative to today.
pub(crate) fn plan_events(today: NaiveDate) -> Vec<PlanEvent> {
    let towns = ["Guilford", "Madison", "Durham", "Branford", "North Branford", "Killingworth", "Guilford", "Madison"];
    let mut out = vec![PlanEvent {
        id: String::new(),
        date: today - days(HISTORY_DAYS - 3),
        title: "Campaign launch in Branford".into(),
        town: "Branford".into(),
        refcode: "event_launch".into(),
        goal_cents: 1_500_000,
        lift: 60.0,
    }];
    let back = [498i64, 452, 401, 352, 300, 252, 203, 151, 112, 76, 41, 13];
    let lifts = [16.0, 11.0, 18.0, 30.0, 14.0, 26.0, 24.0, 15.0, 14.0, 34.0, 24.0, 20.0];
    for (i, (b, lift)) in back.iter().zip(lifts).enumerate() {
        let date = today - days(*b);
        let town = towns[i % towns.len()];
        let slug = town.to_lowercase().replace(' ', "_");
        out.push(PlanEvent {
            id: String::new(),
            date,
            title: season_title(date, town, i),
            town: town.into(),
            refcode: format!("event_{slug}_{}", mon_yy(date)),
            goal_cents: 500_000 + (lift as i64) * 20_000,
            lift,
        });
    }
    for (i, (ahead, town, title)) in [
        (8i64, "Madison", "End-of-year toast in Madison"),
        (26, "Guilford", "Winter brunch in Guilford"),
        (38, "Branford", "Session kickoff reception in Branford"),
    ]
    .iter()
    .enumerate()
    {
        let date = today + days(*ahead);
        let slug = town.to_lowercase();
        out.push(PlanEvent {
            id: String::new(),
            date,
            title: title.to_string(),
            town: town.to_string(),
            refcode: format!("event_{slug}_{}", mon_yy(date)),
            goal_cents: [800_000, 600_000, 1_200_000][i],
            lift: 0.0,
        });
    }
    let mut rng = Rng::new(0xE7E7);
    for e in out.iter_mut() {
        let at = e.date.and_hms_opt(23, 0, 0).map(|n| n.and_utc()).unwrap_or_default();
        e.id = sid(&mut rng, "evt", at);
    }
    out
}

#[derive(Clone, Copy, PartialEq)]
enum Src {
    General,
    Deadline,
    Event,
    Blast,
}

/// One gift before it has a donor.
struct Slot {
    at: DateTime<Utc>,
    amount: i64,
    refcode: Option<String>,
    form: &'static str,
    kind: &'static str,
    /// Some(pledge index) for recurring charges.
    pledge: Option<usize>,
    recurrence: i64,
    ab: Option<(&'static str, &'static str)>,
}

struct Pledge {
    start: DateTime<Utc>,
    amount: i64,
    duration: Option<i64>,
    form: &'static str,
    refcode: Option<String>,
    status: &'static str,
    cancelled_at: Option<DateTime<Utc>>,
    charges: i64,
    last_charge: DateTime<Utc>,
    donor: usize,
    receipt: String,
}

fn one_time_amount(rng: &mut Rng, src: Src) -> i64 {
    if rng.chance(0.07) {
        return rng.range(5, 301) * 100;
    }
    let table: &[(i64, f64)] = match src {
        Src::Event => &[(25, 6.0), (50, 12.0), (100, 22.0), (150, 6.0), (200, 8.0), (250, 14.0), (500, 6.0)],
        Src::Deadline => &[(5, 7.0), (10, 14.0), (15, 6.0), (20, 8.0), (25, 18.0), (27, 7.0), (35, 4.0), (50, 12.0), (100, 8.0), (250, 2.0)],
        _ => &[
            (5, 4.0),
            (10, 10.0),
            (15, 5.0),
            (20, 7.0),
            (25, 16.0),
            (27, 6.0),
            (35, 4.0),
            (50, 14.0),
            (75, 3.0),
            (100, 12.0),
            (150, 2.0),
            (200, 3.0),
            (250, 5.0),
            (500, 2.0),
        ],
    };
    rng.pick_w(table) * 100
}

fn gift_time(rng: &mut Rng, d: NaiveDate, src: Src, cx: &Ctx) -> DateTime<Utc> {
    let (h, m) = match src {
        Src::Event => (rng.range(17, 22) as u32, rng.range(0, 60) as u32),
        Src::Deadline => {
            let hs: &[(u32, f64)] = &[(9, 1.0), (12, 2.0), (17, 2.0), (20, 3.0), (21, 3.0), (22, 3.0), (23, 3.0)];
            (rng.pick_w(hs), rng.range(0, 60) as u32)
        }
        _ => {
            let hs: &[(u32, f64)] = &[
                (7, 1.0),
                (8, 2.0),
                (9, 3.0),
                (10, 3.0),
                (11, 3.0),
                (12, 4.0),
                (13, 3.0),
                (14, 3.0),
                (15, 3.0),
                (16, 3.0),
                (17, 3.0),
                (18, 4.0),
                (19, 5.0),
                (20, 5.0),
                (21, 4.0),
                (22, 2.0),
                (23, 1.0),
            ];
            (rng.pick_w(hs), rng.range(0, 60) as u32)
        }
    };
    let t = at_local(d, h, m, cx.tz) + secs(rng.range(0, 60));
    if t > cx.now {
        cx.now - mins(rng.range(5, 240))
    } else {
        t
    }
}

/// A general-day ref code, by how far into the campaign the day is.
fn general_refcode(rng: &mut Rng, d: NaiveDate, cx: &Ctx) -> Option<String> {
    let age = (cx.today - d).num_days();
    let t = 1.0 - age as f64 / HISTORY_DAYS as f64;
    let dm = if age <= DM_START_DAYS { 0.06 + 0.12 * (1.0 - age as f64 / DM_START_DAYS as f64) } else { 0.0 };
    let canvass = matches!(d.month(), 5..=10);
    let w = [
        0.18,                                // none
        0.10,                                // website
        0.10 + 0.05 * t,                     // ig_bio
        dm,                                  // ig_dm_donate
        0.10,                                // fb post
        0.15,                                // email newsletter
        0.05,                                // sms check-in
        if canvass { 0.08 } else { 0.015 },  // door_qr
    ];
    match rng.weighted(&w) {
        0 => None,
        1 => Some("website_donate".into()),
        2 => Some("ig_bio".into()),
        3 => Some("ig_dm_donate".into()),
        4 => Some(fb_post_for(age).into()),
        5 => Some(format!("email_newsletter_{}", mon_yy(d))),
        6 => Some("sms_checkin".into()),
        _ => Some("door_qr".into()),
    }
}

fn fb_post_for(age: i64) -> &'static str {
    match age {
        a if a > 480 => "fb_post_launch",
        a if a > 330 => "fb_post_schools",
        a if a > 180 => "fb_post_healthcare",
        a if a > 60 => "fb_post_endorsement",
        _ => "fb_post_costs",
    }
}

/// Quarter-end days within reach: Mar 31, Jun 30, Sep 30, Dec 31.
fn quarter_end(d: NaiveDate) -> Option<NaiveDate> {
    let (m, last) = match d.month() {
        1..=3 => (3, 31),
        4..=6 => (6, 30),
        7..=9 => (9, 30),
        _ => (12, 31),
    };
    NaiveDate::from_ymd_opt(d.year(), m, last)
}

pub(crate) fn seed(tx: &Transaction, cx: &mut Ctx) -> Result<()> {
    let mut rng = Rng::new(0xF00D_2026);
    let start = cx.today - days(HISTORY_DAYS - 1);

    // 1. One-time gift slots, day by day.
    let mut slots: Vec<Slot> = Vec::with_capacity(4500);
    let events: HashMap<NaiveDate, &PlanEvent> =
        cx.fundraisers.iter().filter(|e| e.date <= cx.today).map(|e| (e.date, e)).collect();
    let mut next_blast = start + days(9);
    for i in 0..HISTORY_DAYS {
        let d = start + days(i);
        let t = i as f64 / (HISTORY_DAYS - 1) as f64;
        let mut base = 1.6 + 7.0 * t.powf(1.6);
        base *= match d.weekday() {
            Weekday::Tue | Weekday::Wed | Weekday::Thu => 1.12,
            Weekday::Sat | Weekday::Sun => 0.8,
            _ => 1.0,
        };
        let mut counts: Vec<(Src, f64, Option<String>)> = vec![(Src::General, base, None)];
        if let Some(q) = quarter_end(d) {
            let left = (q - d).num_days();
            if (0..=3).contains(&left) {
                let lift = [26.0, 15.0, 9.0, 5.0][left as usize] * (0.6 + t);
                counts.push((Src::Deadline, lift, Some(mon_yy(q))));
            }
        }
        let month_last = d.succ_opt().map(|n| n.month() != d.month()).unwrap_or(false);
        if month_last && quarter_end(d) != Some(d) {
            counts.push((Src::Deadline, 3.0 + 3.0 * t, Some(mon_yy(d))));
        }
        if let Some(e) = events.get(&d) {
            counts.push((Src::Event, e.lift, Some(e.refcode.clone())));
        }
        if let Some(e) = events.get(&(d - days(1))) {
            counts.push((Src::Event, e.lift * 0.3, Some(e.refcode.clone())));
        }
        if d >= next_blast {
            counts.push((Src::Blast, 4.0 + 5.0 * t, Some(format!("email_newsletter_{}", mon_yy(d)))));
            next_blast = d + days(rng.range(8, 14));
        }
        // Today only up to now.
        let frac_today = if d == cx.today {
            let (s, e) = hq_core::time::day_bounds_utc(d, cx.tz);
            ((cx.now - s).num_seconds() as f64 / (e - s).num_seconds() as f64).clamp(0.0, 1.0)
        } else {
            1.0
        };
        for (src, lambda, tag) in counts {
            let lambda = lambda * frac_today;
            let n = lambda.floor() as i64 + i64::from(rng.chance(lambda.fract()));
            for _ in 0..n {
                let refcode = match src {
                    Src::General => general_refcode(&mut rng, d, cx),
                    Src::Event => {
                        if rng.chance(0.8) {
                            tag.clone()
                        } else {
                            general_refcode(&mut rng, d, cx)
                        }
                    }
                    Src::Blast => {
                        if rng.chance(0.7) {
                            tag.clone()
                        } else {
                            general_refcode(&mut rng, d, cx)
                        }
                    }
                    Src::Deadline => {
                        let q = tag.clone().unwrap_or_default();
                        match rng.weighted(&[0.45, 0.2, 0.1, 0.1, 0.15]) {
                            0 => Some(format!("email_deadline_{q}")),
                            1 => Some(format!("sms_deadline_{q}")),
                            2 => Some("fb_post_deadline".into()),
                            3 if (cx.today - d).num_days() <= DM_START_DAYS => Some("ig_dm_deadline".into()),
                            _ => general_refcode(&mut rng, d, cx),
                        }
                    }
                };
                let rc = refcode.as_deref().unwrap_or("");
                let form: &'static str = if rc.starts_with("event_") {
                    "jane-doe-events"
                } else if rc.contains("deadline") && rng.chance(0.7) {
                    "jane-doe-deadline"
                } else if rc.starts_with("ig_dm") {
                    "jane-doe-dm"
                } else {
                    DEFAULT_FORM
                };
                let at = gift_time(&mut rng, d, src, cx);
                let mut amount = one_time_amount(&mut rng, src);
                let age = (cx.today - d).num_days();
                let ab = if form == DEFAULT_FORM && age <= 100 {
                    if rng.chance(0.5) {
                        if amount < 5000 && rng.chance(0.3) {
                            amount = 5000;
                        }
                        Some(("Ask amounts, fall push", "Lead with $50"))
                    } else {
                        Some(("Ask amounts, fall push", "Lead with $25"))
                    }
                } else if form == DEFAULT_FORM && (140..=200).contains(&age) {
                    Some(("Monthly upsell wording", if rng.chance(0.5) { "Become a monthly supporter" } else { "Make it monthly" }))
                } else {
                    None
                };
                let kind = if src == Src::Event && rng.chance(0.35) { "event" } else { "contribution" };
                slots.push(Slot { at, amount, refcode, form, kind, pledge: None, recurrence: 0, ab });
            }
        }
    }

    // 2. Recurring pledges and their monthly charges.
    let mut pledges: Vec<Pledge> = Vec::with_capacity(PLEDGES);
    for _ in 0..PLEDGES {
        let age = ((1.0 - rng.f().powf(0.75)) * (HISTORY_DAYS - 5) as f64) as i64;
        let d = cx.today - days(age);
        let start_at = gift_time(&mut rng, d, Src::General, cx);
        let amount = rng.pick_w(&[(5, 10.0), (10, 25.0), (15, 10.0), (20, 10.0), (25, 20.0), (27, 8.0), (50, 10.0), (100, 4.0)]) * 100;
        let duration = if rng.chance(0.25) { Some(*rng.pick(&[6i64, 12])) } else { None };
        let form = if rng.chance(0.6) { "jane-doe-monthly" } else { DEFAULT_FORM };
        let refcode = if rng.chance(0.4) {
            Some(if age <= DM_START_DAYS && rng.chance(0.5) { "ig_dm_monthly".to_string() } else { "email_monthly_ask".to_string() })
        } else {
            general_refcode(&mut rng, d, cx)
        };
        // How many monthly charges fit between the start and now.
        let mut months_due = 1i64;
        loop {
            let next = add_months(start_at, months_due);
            if next > cx.now {
                break;
            }
            months_due += 1;
        }
        let roll = rng.f();
        let (status, charges, cancelled) = if let Some(dur) = duration.filter(|dur| *dur <= months_due) {
            ("completed", dur, None)
        } else if roll < 0.25 && months_due > 1 {
            let k = rng.range(1, months_due.min(9) + 1);
            let c = add_months(start_at, k - 1) + days(rng.range(3, 25));
            ("cancelled", k, Some(c.min(cx.now - hours(1))))
        } else if roll < 0.29 && months_due > 2 {
            let k = rng.range(2, months_due + 1);
            ("lapsed", k, None)
        } else {
            ("active", months_due, None)
        };
        let last_charge = add_months(start_at, charges - 1);
        pledges.push(Pledge {
            start: start_at,
            amount,
            duration,
            form,
            refcode,
            status,
            cancelled_at: cancelled,
            charges,
            last_charge,
            donor: usize::MAX,
            receipt: String::new(),
        });
    }
    for (pi, p) in pledges.iter().enumerate() {
        for k in 0..p.charges {
            let at = add_months(p.start, k);
            if at > cx.now {
                break;
            }
            slots.push(Slot {
                at,
                amount: p.amount,
                refcode: p.refcode.clone(),
                form: p.form,
                kind: "contribution",
                pledge: Some(pi),
                recurrence: k + 1,
                ab: None,
            });
        }
    }
    slots.sort_by_key(|s| s.at);

    // 3. Donors: exactly DONORS people, the first gift of each chosen at random positions among the first-time
    //    gifts and pledge starts; everything else is a repeat gift from someone who already gave.
    let starters: Vec<usize> = slots
        .iter()
        .enumerate()
        .filter(|(_, s)| s.pledge.is_none() || s.recurrence == 1)
        .map(|(i, _)| i)
        .collect();
    let mut chosen = starters.clone();
    rng.shuffle(&mut chosen[1..]);
    let new_set: HashSet<usize> = chosen.iter().take(DONORS).copied().chain(std::iter::once(starters[0])).collect();

    let mut emails: HashSet<String> = HashSet::new();
    let mut loyalty: Vec<f64> = Vec::new();
    let mut donor_of_slot: Vec<usize> = vec![0; slots.len()];
    // What each donor has given or pledged so far: a repeat gift only goes to someone with room left.
    let mut given: Vec<i64> = Vec::new();
    for (i, s) in slots.iter().enumerate() {
        // A pledge's later charges are counted when it starts.
        let need = match s.pledge {
            Some(pi) if s.recurrence == 1 => s.amount * pledges[pi].charges,
            Some(_) => 0,
            None => s.amount,
        };
        let d = if let Some(pi) = s.pledge.filter(|_| s.recurrence > 1) {
            pledges[pi].donor
        } else if new_set.contains(&i) || cx.donors.is_empty() {
            let di = cx.donors.len();
            cx.donors.push(make_donor(&mut rng, di, s.at, &mut emails));
            loyalty.push(0.15 + 6.0 * rng.f().powi(4));
            given.push(0);
            di
        } else {
            let di = rng.weighted(&loyalty);
            if given[di] + need <= LIMIT_CENTS {
                di
            } else {
                let open: Vec<f64> = loyalty.iter().zip(&given).map(|(w, g)| if g + need <= LIMIT_CENTS { *w } else { 0.0 }).collect();
                rng.weighted(&open)
            }
        };
        given[d] += need;
        if let Some(pi) = s.pledge.filter(|_| s.recurrence == 1) {
            pledges[pi].donor = d;
        }
        donor_of_slot[i] = d;
    }

    // 4. Write the gifts.
    let mut receipt_no = 41_200_000i64;
    for p in pledges.iter_mut() {
        receipt_no += rng.range(1, 40);
        p.receipt = format!("AB{receipt_no}");
    }
    let refund_pick: HashSet<usize> = {
        let one_time: Vec<usize> = slots
            .iter()
            .enumerate()
            .filter(|(_, s)| s.pledge.is_none() && s.at < cx.now - days(10))
            .map(|(i, _)| i)
            .collect();
        let mut v = one_time;
        rng.shuffle(&mut v);
        v.into_iter().take(14).collect()
    };
    let import_id = sid(&mut rng, "imp", cx.now - days(1));
    let created = ts(cx.now - days(1));
    let mut lineitem = 812_400_000i64;
    for (i, s) in slots.iter().enumerate() {
        lineitem += rng.range(1, 30);
        let di = donor_of_slot[i];
        let receipt = match s.pledge {
            Some(pi) => pledges[pi].receipt.clone(),
            None => {
                receipt_no += rng.range(1, 40);
                format!("AB{receipt_no}")
            }
        };
        let paid = ts(s.at);
        let local = ds(local_day(s.at, cx.tz));
        let fee = (s.amount * 395 + 5000) / 10000;
        let (status, refunded_at, refund_cents, disputed_at) = if refund_pick.contains(&i) {
            let k = refund_pick.iter().filter(|x| **x < i).count();
            let when = (s.at + days(rng.range(2, 9))).min(cx.now - hours(3));
            if k < 2 {
                ("disputed", None, None, Some(ts(when)))
            } else {
                ("refunded", Some(ts(when)), Some(s.amount), None)
            }
        } else {
            ("paid", None, None, None)
        };
        let disb_day = next_weekday(local_day(s.at, cx.tz), Weekday::Tue) + days(7);
        let (disb_id, disb_at) = if disb_day < cx.today && status == "paid" {
            (Some(format!("DSB{}", disb_day.format("%Y%m%d"))), Some(ts(at_local(disb_day, 10, 0, cx.tz))))
        } else {
            (None, None)
        };
        let method = rng.pick_w(&[("card", 0.66), ("apple_pay", 0.16), ("paypal", 0.08), ("venmo", 0.06), ("other", 0.04)]);
        let card = if method == "card" {
            Some(rng.pick_w(&[("visa", 0.5), ("mastercard", 0.3), ("amex", 0.15), ("discover", 0.05)]))
        } else {
            None
        };
        let express = rng.chance(0.42);
        let (rec, period, dur, recno) = match s.pledge {
            Some(pi) => (1i64, Some("monthly"), pledges[pi].duration, Some(s.recurrence)),
            None => (0, Some("once"), None, None),
        };
        let dn = &cx.donors[di];
        let job = JOBS[(di * 7 + 3) % JOBS.len()];
        let lid = lineitem.to_string();
        ins(
            tx,
            "ab_contributions",
            &[
                ("lineitem_id", &lid),
                ("receipt_id", &receipt),
                ("paid_at", &paid),
                ("local_date", &local),
                ("amount_cents", &s.amount),
                ("fee_cents", &fee),
                ("kind", &s.kind),
                ("recurring", &rec),
                ("recurring_period", &period),
                ("recurring_duration", &dur),
                ("recurrence_number", &recno),
                ("donor_id", &dn.id),
                ("first_name", &dn.first),
                ("last_name", &dn.last),
                ("email", &dn.email),
                ("phone", &dn.phone),
                ("addr1", &street(di)),
                ("city", &dn.city),
                ("state", &dn.state),
                ("zip", &dn.zip),
                ("country", &"United States"),
                ("occupation", &job.0),
                ("employer", &job.1),
                ("refcode", &s.refcode),
                ("form_name", &s.form),
                ("form_kind", &"page"),
                ("form_owner", &"Friends of Jane Doe"),
                ("recipient", &"Friends of Jane Doe"),
                ("entity_id", &"204811"),
                ("recipient_election", &"General"),
                ("ab_test_name", &s.ab.map(|a| a.0)),
                ("ab_test_variation", &s.ab.map(|a| a.1)),
                ("is_express", &express),
                ("express_signup", &(!express && rng.chance(0.1))),
                ("is_mobile", &rng.chance(0.56)),
                ("payment_method", &method),
                ("card_type", &card),
                ("text_opt_in", &rng.chance(0.3)),
                ("disbursement_id", &disb_id),
                ("disbursed_at", &disb_at),
                ("refunded_at", &refunded_at),
                ("refund_cents", &refund_cents),
                ("disputed_at", &disputed_at),
                ("status", &status),
                ("source", &"demo"),
                ("import_id", &import_id),
                ("created_at", &created),
                ("updated_at", &created),
            ],
        )?;
        // As a real import counts it: a disputed gift is still a gift until ActBlue takes it back.
        let refunded = status == "refunded";
        cx.gifts.push(Gift {
            lineitem_id: lid,
            donor: di,
            paid_at: s.at,
            amount_cents: s.amount,
            refcode: s.refcode.clone(),
            refunded,
        });
    }
    cx.report.contributions = slots.len();

    // 5. Donor totals.
    struct Agg {
        first: Option<DateTime<Utc>>,
        last: Option<DateTime<Utc>>,
        count: i64,
        total: i64,
        largest: i64,
        refund: i64,
        first_rc: Option<String>,
        last_rc: Option<String>,
        event: bool,
    }
    let mut agg: Vec<Agg> = (0..cx.donors.len())
        .map(|_| Agg { first: None, last: None, count: 0, total: 0, largest: 0, refund: 0, first_rc: None, last_rc: None, event: false })
        .collect();
    for g in &cx.gifts {
        let a = &mut agg[g.donor];
        if a.first.is_none() {
            a.first = Some(g.paid_at);
            a.first_rc = g.refcode.clone();
        }
        a.last = Some(g.paid_at);
        if g.refcode.is_some() {
            a.last_rc = g.refcode.clone();
        }
        if g.refunded {
            a.refund += g.amount_cents;
        } else {
            a.count += 1;
            a.total += g.amount_cents;
            a.largest = a.largest.max(g.amount_cents);
        }
        if g.refcode.as_deref().map(|r| r.starts_with("event_")).unwrap_or(false) {
            a.event = true;
        }
        if let Some(rc) = &g.refcode {
            let d = &mut cx.donors[g.donor];
            if !d.refcodes.contains(rc) {
                d.refcodes.push(rc.clone());
            }
        }
    }
    let mut monthly: Vec<i64> = vec![0; cx.donors.len()];
    for p in &pledges {
        if p.status == "active" && p.donor != usize::MAX {
            monthly[p.donor] += p.amount;
        }
    }
    let notes = [
        "Met Jane at the launch. Prefers email.",
        "Hosted a house party last spring.",
        "Retired teacher, cares most about schools.",
        "Asked to be invited to the next brunch.",
        "Owns a shop on the green; offered window space for a sign.",
    ];
    for (i, d) in cx.donors.iter_mut().enumerate() {
        let a = &agg[i];
        d.total_cents = a.total;
        d.gift_count = a.count;
        d.largest_cents = a.largest;
        d.recurring_active = monthly[i] > 0;
        let mut tags: Vec<&str> = Vec::new();
        if monthly[i] > 0 {
            tags.push("monthly");
        }
        if a.event {
            tags.push("event guest");
        }
        if a.total >= 50_000 {
            tags.push("major");
        }
        if d.state != "CT" {
            tags.push("out of state");
        }
        let job = JOBS[(i * 7 + 3) % JOBS.len()];
        let created = ts(a.first.unwrap_or(cx.now));
        let note = if a.total >= 75_000 { Some(notes[i % notes.len()]) } else { None };
        ins(
            tx,
            "ab_donors",
            &[
                ("id", &d.id),
                ("match_key", &d.email.to_lowercase()),
                ("email", &d.email),
                ("first_name", &d.first),
                ("last_name", &d.last),
                ("phone", &d.phone),
                ("addr1", &street(i)),
                ("city", &d.city),
                ("state", &d.state),
                ("zip", &d.zip),
                ("country", &"United States"),
                ("occupation", &job.0),
                ("employer", &job.1),
                ("first_gift_at", &a.first.map(ts)),
                ("last_gift_at", &a.last.map(ts)),
                ("gift_count", &a.count),
                ("total_cents", &a.total),
                ("largest_cents", &a.largest),
                ("refund_cents", &a.refund),
                ("recurring_active", &(monthly[i] > 0)),
                ("recurring_cents", &monthly[i]),
                ("first_refcode", &a.first_rc),
                ("last_refcode", &a.last_rc),
                ("tags_json", &js(&json!(tags))),
                ("notes", &note),
                ("do_not_contact", &(i % 431 == 17)),
                ("created_at", &created),
                ("updated_at", &ts(a.last.unwrap_or(cx.now))),
            ],
        )?;
    }
    cx.report.donors = cx.donors.len();

    for p in &pledges {
        ins(
            tx,
            "ab_recurring",
            &[
                ("id", &p.receipt),
                ("donor_id", &cx.donors[p.donor].id),
                ("started_at", &ts(p.start)),
                ("amount_cents", &p.amount),
                ("period", &"monthly"),
                ("duration", &p.duration),
                ("charges", &p.charges),
                ("last_charge_at", &ts(p.last_charge)),
                ("status", &p.status),
                ("cancelled_at", &p.cancelled_at.map(ts)),
                ("form_name", &p.form),
                ("refcode", &p.refcode),
            ],
        )?;
    }
    cx.report.recurring = pledges.len();

    // 6. Imports and recent webhook deliveries.
    let total = slots.len() as i64;
    ins(
        tx,
        "ab_imports",
        &[
            ("id", &import_id),
            ("kind", &"demo"),
            ("filename", &"Sample gifts (made up)"),
            ("csv_type", &"paid_contributions"),
            ("date_from", &ds(start)),
            ("date_to", &ds(cx.today)),
            ("started_at", &ts(cx.now - days(1))),
            ("finished_at", &ts(cx.now - days(1) + secs(4))),
            ("rows_total", &total),
            ("rows_new", &total),
            ("status", &"done"),
            ("by_user", &cx.people.owner.id),
        ],
    )?;
    // No ActBlue sync row: the API is not connected in the sample, so a "sync ran 2 hours ago" line would contradict
    // the "Not connected" badge beside it.
    // The ActBlue module adds the result columns; without it (a single module's dev server) the plain row is written.
    let full = has_col(tx, "ab_webhook_events", "result")?;
    for g in cx.gifts.iter().rev().take(8) {
        let d = &cx.donors[g.donor];
        let payload = json!({
            "sample": true,
            "donor": { "firstname": d.first, "lastname": d.last, "email": d.email },
            "contribution": { "createdAt": ts(g.paid_at), "refcodes": { "refcode": g.refcode } },
            "lineitems": [{ "lineitemId": g.lineitem_id, "amount": format!("{}.{:02}", g.amount_cents / 100, g.amount_cents % 100) }],
        });
        let id = sid(&mut rng, "abw", g.paid_at + secs(2));
        let received = ts(g.paid_at + secs(2));
        let processed = ts(g.paid_at + secs(3));
        let payload = js(&payload);
        let mut cols: Vec<(&str, &dyn hq_core::rusqlite::ToSql)> =
            vec![("id", &id), ("received_at", &received), ("kind", &"contribution"), ("payload", &payload), ("status", &"done")];
        if full {
            // Read the same way as a real delivery: the gift is already in from the sample import.
            cols.extend([
                ("result", &"unchanged" as &dyn hq_core::rusqlite::ToSql),
                ("processed_at", &processed),
                ("lineitem_ids", &g.lineitem_id),
                ("amount_cents", &g.amount_cents),
            ]);
        }
        ins(tx, "ab_webhook_events", &cols)?;
    }

    // 7. Forms.
    let forms: &[(&str, &str, bool, i64)] = &[
        (DEFAULT_FORM, "Main donation page", true, HISTORY_DAYS),
        ("jane-doe-deadline", "Deadline page", false, HISTORY_DAYS - 80),
        ("jane-doe-monthly", "Monthly supporters", false, HISTORY_DAYS - 20),
        ("jane-doe-events", "Events and tickets", false, HISTORY_DAYS - 3),
        ("jane-doe-dm", "Instagram and Messenger", false, DM_START_DAYS),
    ];
    // The campaign's own main page stays the main one.
    let has_main = tx.query_row("SELECT 1 FROM ab_forms WHERE is_default = 1", [], |_| Ok(())).optional()?.is_some();
    for (name, kind, default, age) in forms {
        let default = &(*default && !has_main);
        ins_new(
            tx,
            "ab_forms",
            &[
                ("name", name),
                ("url", &format!("https://secure.actblue.com/donate/{name}")),
                ("kind", kind),
                ("is_default", default),
                ("first_seen", &ds(cx.today - days(*age))),
            ],
        )?;
    }

    // 8. What each ref code means, and what was spent on some of them.
    let mut codes: BTreeMap<String, ()> = BTreeMap::new();
    for g in &cx.gifts {
        if let Some(r) = &g.refcode {
            codes.insert(r.clone(), ());
        }
    }
    for e in &cx.fundraisers {
        codes.insert(e.refcode.clone(), ());
    }
    for extra in ["ig_dm_yearend", "ig_bio", "door_qr"] {
        codes.insert(extra.to_string(), ());
    }
    for code in codes.keys() {
        let (label, channel, campaign) = describe_code(code, cx);
        ins_new(
            tx,
            "fr_refcodes",
            &[
                ("code", code),
                ("label", &label),
                ("channel", &channel),
                ("campaign", &campaign),
                ("created_at", &ts(cx.now - days(HISTORY_DAYS))),
                ("created_by", &"demo"),
            ],
        )?;
    }
    // Ad spend on Facebook posts, weekly while each ran; text message costs; door hangers with the QR code.
    for (code, from, to, weekly) in [
        ("fb_post_launch", 547i64, 480i64, 25_000i64),
        ("fb_post_schools", 480, 330, 18_000),
        ("fb_post_healthcare", 330, 180, 22_000),
        ("fb_post_endorsement", 180, 60, 30_000),
        ("fb_post_costs", 60, 0, 35_000),
    ] {
        let mut a = from;
        while a > to {
            let date = cx.today - days(a);
            let amt = weekly + rng.range(-4000, 4000);
            cost(tx, &mut rng, code, date, amt, "Boosted post, weekly spend", cx)?;
            a -= 7;
        }
    }
    for e in cx.fundraisers.iter().filter(|e| e.date <= cx.today && e.lift > 0.0) {
        let q = e.date;
        if let Some(qe) = quarter_end(q) {
            let code = format!("sms_deadline_{}", mon_yy(qe));
            if codes.contains_key(&code) {
                let rr = rng.range(0, 3000);
                cost(tx, &mut rng, &code, qe - days(2), 9_500 + rr, "Text message credits", cx)?;
            }
        }
    }
    cost(tx, &mut rng, "door_qr", cx.today - days(200), 18_000, "Door hangers with the QR code (2,000)", cx)?;
    cost(tx, &mut rng, "door_qr", cx.today - days(90), 21_500, "Door hangers, second print run", cx)?;
    cost(tx, &mut rng, "sms_checkin", cx.today - days(30), 6_400, "Text message credits", cx)?;

    // 9. Goals.
    let month_start = NaiveDate::from_ymd_opt(cx.today.year(), cx.today.month(), 1).unwrap_or(cx.today);
    let month_end = add_months_date(month_start, 1) - days(1);
    let q_end = quarter_end(cx.today).unwrap_or(month_end);
    let q_start = add_months_date(q_end - days(q_end.day() as i64 - 1), -2);
    let goals: &[(&str, &str, i64, NaiveDate, NaiveDate, bool, &str)] = &[
        ("Year-end push", "amount", 3_000_000, month_start, month_end, true, "mint"),
        ("This quarter", "amount", 7_500_000, q_start, q_end, false, "sky"),
        ("1,500 donors before session", "donors", 1500, start, cx.today + days(100), true, "peach"),
        ("Monthly supporters: $3,000 a month", "recurring", 300_000, start, cx.today + days(120), false, "lavender"),
        ("New donors this month", "new_donors", 120, month_start, month_end, false, "butter"),
        ("Last quarter's deadline", "amount", 6_000_000, add_months_date(q_start, -3), q_start - days(1), false, "sage"),
    ];
    for (name, kind, target, s, e, pinned, tone) in goals {
        ins(
            tx,
            "fr_goals",
            &[
                ("id", &sid(&mut rng, "gol", at_local(*s, 9, 0, cx.tz))),
                ("name", name),
                ("kind", kind),
                ("target", target),
                ("start_date", &ds(*s)),
                ("end_date", &ds(*e)),
                ("tone", tone),
                ("pinned", pinned),
                ("created_by", &cx.people.admin.id),
                ("created_at", &ts(at_local(*s, 9, 0, cx.tz))),
            ],
        )?;
    }

    // 10. Call time: sheets of people to call, from the biggest and the lapsed donors.
    let mut by_total: Vec<usize> = (0..cx.donors.len())
        // Nobody who has reached the limit: a call sheet never asks for money that cannot be taken.
        .filter(|i| cx.donors[*i].phone.len() > 5 && cx.donors[*i].total_cents <= LIMIT_CENTS - 10_000)
        .collect();
    by_total.sort_by_key(|i| -cx.donors[*i].total_cents);
    let sheets = [
        ("Year-end asks: top supporters", "Thank them for the year and ask for a year-end gift.", 0usize, 28usize),
        ("Lapsed $250+ donors", "Gave $250 or more last year, nothing in the last six months.", 28, 22),
        ("House party follow-ups", "Guests from the last house party who have not given yet.", 50, 18),
    ];
    for (si, (name, note, from, count)) in sheets.iter().enumerate() {
        let created = cx.now - days(6 - si as i64 * 2);
        let sheet_id = sid(&mut rng, "cls", created);
        ins(
            tx,
            "fr_call_sheets",
            &[
                ("id", &sheet_id),
                ("name", name),
                ("note", note),
                ("created_by", &cx.people.admin.id),
                ("created_at", &ts(created)),
            ],
        )?;
        for (k, di) in by_total.iter().skip(*from).take(*count).enumerate() {
            let d = &cx.donors[*di];
            let status = if si == 2 {
                "todo"
            } else {
                rng.pick_w(&[("todo", 0.45), ("reached", 0.1), ("left_message", 0.15), ("no_answer", 0.1), ("pledged", 0.1), ("gave", 0.06), ("declined", 0.04)])
            };
            let ask = ((d.largest_cents.max(10_000) * 3 / 2) / 5000).max(2) * 5000;
            let ask = ask.min(50_000).min(LIMIT_CENTS - d.total_cents);
            let pledged = matches!(status, "pledged" | "gave").then_some(ask * if rng.chance(0.5) { 1 } else { 2 } / 2);
            let called = (status != "todo").then(|| ts(cx.now - hours(rng.range(2, 120))));
            let why = if si == 1 {
                format!("Gave {} in total, last gift months ago", hq_core::money::fmt_whole(d.total_cents))
            } else {
                format!("{} gifts, {} in total", d.gift_count, hq_core::money::fmt_whole(d.total_cents))
            };
            let note = match status {
                "left_message" => Some("Left a voicemail, try again Thursday evening."),
                "pledged" => Some("Will give after the holidays."),
                "declined" => Some("Tapped out this year, try again in the spring."),
                "reached" => Some("Wants to talk about school funding first."),
                _ => None,
            };
            ins(
                tx,
                "fr_call_items",
                &[
                    ("id", &sid(&mut rng, "cli", created)),
                    ("sheet_id", &sheet_id),
                    ("donor_id", &d.id),
                    ("name", &format!("{} {}", d.first, d.last)),
                    ("phone", &d.phone),
                    ("email", &d.email),
                    ("why", &why),
                    ("ask_cents", &ask),
                    ("sort", &(k as i64)),
                    ("status", &status),
                    ("pledged_cents", &pledged),
                    ("notes", &note),
                    ("follow_up_date", &(status == "left_message").then(|| ds(cx.today + days(3)))),
                    ("called_at", &called),
                    ("called_by", &called.as_ref().map(|_| cx.people.candidate.id.clone())),
                ],
            )?;
        }
        // Clocked call time on the two lists that were called, so "raised per hour on the phone" has numbers. The
        // Fundraising module makes this table, so it is only there when that module is part of the program.
        if si < 2 && has_table(tx, "fr_call_sessions")? {
            for (back, mins, calls) in [(2i64 + si as i64, 85i64, 14i64), (1, 50, 9)] {
                let start = cx.now - days(back) - hours(3);
                let end = start + secs(mins * 60);
                ins(
                    tx,
                    "fr_call_sessions",
                    &[
                        ("id", &sid(&mut rng, "cts", start)),
                        ("sheet_id", &sheet_id),
                        ("user_id", &cx.people.candidate.id),
                        ("started_at", &ts(start)),
                        ("last_at", &ts(end)),
                        ("ended_at", &ts(end)),
                        ("calls", &calls),
                    ],
                )?;
            }
        }
        cx.call_sheets.push(sheet_id);
    }
    // Pledges made on calls.
    let mut used: Vec<usize> = Vec::new();
    for (k, first) in by_total.iter().skip(3).step_by(5).take(9).enumerate() {
        let pledged_at = cx.now - days(rng.range(3, 60));
        let status = ["open", "open", "open", "fulfilled", "fulfilled", "lapsed", "open", "fulfilled", "cancelled"][k];
        // Call time marks a promise kept when the donor gives from a day before it on (`match_pledges`), so an open
        // promise goes to a donor with no gift since then; otherwise it depended on the hour the sample was made.
        let gave_since = |di: usize| cx.gifts.iter().any(|g| g.donor == di && g.paid_at >= pledged_at - days(1));
        let di = if status == "open" {
            by_total.iter().skip(3).copied().find(|&di| !used.contains(&di) && !gave_since(di)).unwrap_or(*first)
        } else {
            *first
        };
        used.push(di);
        let di = &di;
        let d = &cx.donors[*di];
        let fulfilled = if status == "fulfilled" {
            cx.gifts.iter().rev().find(|g| g.donor == *di && !g.refunded).map(|g| g.lineitem_id.clone())
        } else {
            None
        };
        ins(
            tx,
            "fr_pledges",
            &[
                ("id", &sid(&mut rng, "plg", pledged_at)),
                ("donor_id", &d.id),
                ("name", &format!("{} {}", d.first, d.last)),
                ("amount_cents", &(25_000i64 + 5_000 * (k as i64 % 4))),
                ("pledged_at", &ts(pledged_at)),
                ("due_date", &ds(local_day(pledged_at, cx.tz) + days(21))),
                ("status", &status),
                ("fulfilled_lineitem_id", &fulfilled),
                // Made on a call from one of the lists above, the way call time records it: call:<list>:<person>.
                ("source", &format!("call:{}:{}", cx.call_sheets[if 3 + 5 * k < 28 { 0 } else { 1 }], d.id)),
                ("created_by", &cx.people.candidate.id),
                ("created_at", &ts(pledged_at)),
            ],
        )?;
    }
    Ok(())
}

fn cost(tx: &Transaction, rng: &mut Rng, code: &str, date: NaiveDate, cents: i64, note: &str, cx: &Ctx) -> Result<()> {
    ins(
        tx,
        "fr_refcode_costs",
        &[
            ("id", &sid(rng, "rcc", at_local(date, 12, 0, cx.tz))),
            ("code", &code),
            ("date", &ds(date)),
            ("amount_cents", &cents.max(500)),
            ("note", &note),
            ("created_by", &cx.people.digital.id),
            ("created_at", &ts(at_local(date, 12, 0, cx.tz))),
        ],
    )
}

fn describe_code(code: &str, cx: &Ctx) -> (String, &'static str, Option<String>) {
    let tail = |p: &str| code.trim_start_matches(p).replace('_', " ");
    if let Some(e) = cx.fundraisers.iter().find(|e| e.refcode == code) {
        return (e.title.clone(), "event", Some("Events".into()));
    }
    match code {
        "ig_bio" => ("Instagram bio link".into(), "instagram", Some("Always on".into())),
        "ig_dm_donate" => ("Instagram and Messenger donate flow".into(), "instagram", Some("Automations".into())),
        "ig_dm_monthly" => ("Monthly ask in DMs".into(), "instagram", Some("Automations".into())),
        "ig_dm_deadline" => ("Deadline reminder in DMs".into(), "instagram", Some("Deadlines".into())),
        "ig_dm_yearend" => ("Year-end match broadcast".into(), "instagram", Some("Year-end push".into())),
        "website_donate" => ("Website donate button".into(), "web", Some("Always on".into())),
        "door_qr" => ("QR code on door hangers".into(), "door", Some("Field".into())),
        "sms_checkin" => ("Text check-in".into(), "sms", None),
        "email_monthly_ask" => ("Monthly supporter email".into(), "email", Some("Monthly program".into())),
        "fb_post_deadline" => ("Facebook deadline post".into(), "facebook", Some("Deadlines".into())),
        c if c.starts_with("fb_post_") => (format!("Facebook post: {}", tail("fb_post_")), "facebook", Some("Paid social".into())),
        c if c.starts_with("email_deadline_") => (format!("Deadline email, {}", tail("email_deadline_")), "email", Some("Deadlines".into())),
        c if c.starts_with("sms_deadline_") => (format!("Deadline text, {}", tail("sms_deadline_")), "sms", Some("Deadlines".into())),
        c if c.starts_with("email_newsletter_") => (format!("Newsletter, {}", tail("email_newsletter_")), "email", Some("Newsletter".into())),
        c if c.starts_with("event_") => (format!("Event: {}", tail("event_")), "event", Some("Events".into())),
        _ => (code.replace('_', " "), "other", None),
    }
}

fn make_donor(rng: &mut Rng, i: usize, _at: DateTime<Utc>, emails: &mut HashSet<String>) -> Donor {
    let first = rng.pick(FIRST).to_string();
    let last = rng.pick(LAST).to_string();
    let dom = rng.pick(EMAIL_DOMAINS);
    let mut email = crate::names::email(&first, &last, 0, dom).replace("0@", "@");
    let mut n = 2;
    while emails.contains(&email) {
        email = crate::names::email(&first, &last, n, dom);
        n += 1;
    }
    emails.insert(email.clone());
    let roll = rng.f();
    let (city, state, zip, area) = if roll < 0.72 {
        let (c, z) = rng.pick(DISTRICT_TOWNS);
        (c.to_string(), "CT".to_string(), z.to_string(), "203")
    } else if roll < 0.86 {
        let (c, z) = rng.pick(CT_TOWNS);
        (c.to_string(), "CT".to_string(), z.to_string(), "860")
    } else {
        let (c, s, z) = rng.pick(OTHER_PLACES);
        (c.to_string(), s.to_string(), z.to_string(), "212")
    };
    let phone = if rng.chance(0.85) { phone(area, i) } else { String::new() };
    Donor {
        id: sid(rng, "don", _at),
        first,
        last,
        email,
        phone,
        city,
        state,
        zip,
        total_cents: 0,
        gift_count: 0,
        largest_cents: 0,
        recurring_active: false,
        refcodes: Vec::new(),
        contact_id: None,
    }
}

fn street(i: usize) -> String {
    format!("{} {}", 10 + (i * 37) % 890, STREETS[(i * 13) % STREETS.len()])
}

fn next_weekday(d: NaiveDate, w: Weekday) -> NaiveDate {
    let mut x = d;
    while x.weekday() != w {
        x = x.succ_opt().unwrap_or(x);
    }
    x
}

pub(crate) fn add_months_date(d: NaiveDate, n: i32) -> NaiveDate {
    let total = d.year() * 12 + d.month0() as i32 + n;
    let (y, m) = (total.div_euclid(12), total.rem_euclid(12) as u32 + 1);
    let mut day = d.day();
    loop {
        if let Some(x) = NaiveDate::from_ymd_opt(y, m, day) {
            return x;
        }
        day -= 1;
    }
}

fn add_months(dt: DateTime<Utc>, n: i64) -> DateTime<Utc> {
    let d = dt.date_naive();
    let nd = add_months_date(d, n as i32);
    dt + days((nd - d).num_days())
}
