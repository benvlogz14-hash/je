//! Sample data for Home's dev runs and tests: "Jane Doe for State Senate" (made up). Every name here is invented.
//! It fills the tables Home reads (gifts, donors, recurring, ref codes, a goal, the ledger, the inbox, the schedule,
//! approvals, tasks, the bell and the activity feed) relative to `now`, so the numbers always look current.
//! Only used by `examples/home-dev.rs` and the tests; the real sample data belongs to `hq-demo`.

#![allow(dead_code)]

use hq_core::chrono::{DateTime, Datelike, Duration as CDuration, NaiveDate, NaiveTime, TimeZone, Utc};
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;
use std::collections::HashMap;

const FIRST: &[&str] = &[
    "Priya", "Marcus", "Elena", "James", "Hannah", "Andre", "Sofia", "Noah", "Grace", "Omar", "Lucy", "Mateo",
    "Ava", "Darius", "Mei", "Caleb", "Rosa", "Theo", "Nadia", "Ethan", "Ivy", "Felix", "Leah", "Samir", "Chloe",
    "Owen", "Tessa", "Jonah", "Maya", "Victor", "Zoe", "Isaac", "Lena", "Rafael", "Nora", "Elijah", "Ruby", "Kai",
];
const LAST: &[&str] = &[
    "Nolan", "Torres", "Reyes", "Okafor", "Whitley", "Brennan", "Castillo", "Haddad", "Lindqvist", "Moreau",
    "Pratt", "Quintero", "Sorensen", "Tanaka", "Vance", "Yilmaz", "Abernathy", "Delacroix", "Fairbanks", "Galloway",
    "Holloway", "Ingram", "Kowalski", "Marchetti", "Ostrowski", "Pemberton", "Rasmussen", "Sutherland",
];
const TOWNS: &[(&str, &str, &str)] = &[
    ("Hartford", "CT", "06103"), ("New Haven", "CT", "06510"), ("Stamford", "CT", "06901"), ("Norwalk", "CT", "06850"),
    ("Danbury", "CT", "06810"), ("Middletown", "CT", "06457"), ("Albany", "NY", "12207"), ("Providence", "RI", "02903"),
];
const REFS: &[(&str, &str, &str, u32)] = &[
    ("ig_bio", "Instagram bio link", "instagram", 26),
    ("email_dec12", "December 12 email", "email", 20),
    ("dm_donate", "Donate button in DMs", "instagram", 15),
    ("sms_launch", "Launch text", "sms", 10),
    ("door_qr", "QR code on door hangers", "door", 6),
    ("fb_ads", "Facebook ads", "facebook", 5),
    ("event_gala", "Winter reception", "event", 3),
    ("", "", "", 15),
];
const AMOUNTS: &[(i64, u32)] = &[(500, 14), (1000, 16), (1500, 8), (2500, 22), (2700, 8), (5000, 14), (10000, 9), (25000, 5), (50000, 2), (100000, 1)];

/// A tiny deterministic random number source, so sample data is the same every run.
pub struct Rng(u64);
impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed ^ 0x9e37_79b9_7f4a_7c15)
    }
    pub fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    pub fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
    fn pick_weighted<T: Copy>(&mut self, items: &[(T, u32)]) -> T {
        let total: u32 = items.iter().map(|x| x.1).sum();
        let mut r = self.below(total as u64) as u32;
        for (v, w) in items {
            if r < *w {
                return *v;
            }
            r -= w;
        }
        items[0].0
    }
}

fn user_by_role(c: &Connection, role: &str) -> Option<String> {
    c.query_row("SELECT id FROM users WHERE role = ?1 ORDER BY created_at LIMIT 1", [role], |r| r.get(0))
        .optional()
        .ok()
        .flatten()
}

fn at_local(date: NaiveDate, h: u32, m: u32, tz: Tz) -> DateTime<Utc> {
    time::local_to_utc(date, NaiveTime::from_hms_opt(h, m, 0).unwrap(), tz)
}

/// Fills the tables. Safe to call once on a fresh database; does nothing when gifts are already there.
pub fn seed(c: &Connection, now: DateTime<Utc>, tz: Tz) -> Result<()> {
    let have: i64 = c.query_row("SELECT COUNT(*) FROM ab_contributions", [], |r| r.get(0))?;
    if have > 0 {
        return Ok(());
    }
    let today = now.with_timezone(&tz).date_naive();
    let ts = time::fmt(now);
    let owner = user_by_role(c, "owner");
    let admin = user_by_role(c, "admin");
    let staff = user_by_role(c, "staff");
    let cand = user_by_role(c, "candidate");
    let mut rng = Rng::new(20261220);

    // Ref codes.
    for (code, label, ch, _) in REFS.iter().filter(|r| !r.0.is_empty()) {
        c.execute(
            "INSERT OR IGNORE INTO fr_refcodes (code, label, channel, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![code, label, ch, ts],
        )?;
    }

    // A pool of donors, then gifts over 120 days.
    struct D { id: String, first: String, last: String, email: String, town: usize, gifts: i64, total: i64, largest: i64,
               first_at: Option<String>, last_at: Option<String>, first_ref: Option<String>, last_ref: Option<String>, rec: Option<(i64, String)> }
    let mut donors: Vec<D> = Vec::new();
    for i in 0..360usize {
        let first = FIRST[i % FIRST.len()].to_string();
        let last = LAST[(i * 7 + i / FIRST.len()) % LAST.len()].to_string();
        donors.push(D {
            id: ids::new_id("don"),
            email: format!("{}.{}{}@example.com", first.to_lowercase(), last.to_lowercase(), i),
            first, last, town: (i * 3) % TOWNS.len(), gifts: 0, total: 0, largest: 0, first_at: None, last_at: None,
            first_ref: None, last_ref: None, rec: None,
        });
    }
    let days = 120i64;
    let mut count = 0usize;
    for back in (0..days).rev() {
        let date = today - CDuration::days(back);
        // Busier lately, busier on email days and weekends.
        let mut n = 14 + rng.below(16) as i64 + (days - back) / 12;
        if date.weekday().number_from_monday() >= 6 { n += 4; }
        if date.day() == 12 || date.day() == 1 { n += 18; }
        if back == 0 {
            // Only the hours so far today.
            let hour = now.with_timezone(&tz).time().format("%H").to_string().parse::<i64>().unwrap_or(12);
            n = n * hour.max(1) / 24;
        }
        for _ in 0..n {
            let di = (rng.below(donors.len() as u64)) as usize;
            let (code, _, _, _) = REFS[{
                let w: Vec<(usize, u32)> = REFS.iter().enumerate().map(|(i, r)| (i, r.3)).collect();
                rng.pick_weighted(&w)
            }];
            let amount = rng.pick_weighted(AMOUNTS);
            let max_hour = if back == 0 { now.with_timezone(&tz).time().format("%H").to_string().parse::<u32>().unwrap_or(12).max(1) } else { 23 };
            let h = (7 + rng.below(17) as u32).min(max_hour.max(1) - 0).min(23);
            let paid = at_local(date, h.min(max_hour), rng.below(60) as u32, tz).min(now - CDuration::minutes(3));
            let paid_s = time::fmt(paid);
            let recurring = donors[di].rec.is_some() || rng.below(100) < 9;
            let d = &mut donors[di];
            let amount = if let Some((a, _)) = &d.rec { *a } else { amount };
            if recurring && d.rec.is_none() {
                d.rec = Some((amount, paid_s.clone()));
            }
            d.gifts += 1;
            d.total += amount;
            d.largest = d.largest.max(amount);
            if d.first_at.is_none() { d.first_at = Some(paid_s.clone()); d.first_ref = Some(code.to_string()); }
            d.last_at = Some(paid_s.clone());
            d.last_ref = Some(code.to_string());
            let (city, st, zip) = TOWNS[d.town];
            let disbursed = if back > 7 { Some(time::fmt(paid + CDuration::days(7))) } else { None };
            let refunded = rng.below(400) == 0;
            c.execute(
                "INSERT INTO ab_contributions (lineitem_id, receipt_id, paid_at, local_date, amount_cents, fee_cents, recurring,
                   recurring_period, donor_id, first_name, last_name, email, city, state, zip, country, refcode, form_name,
                   payment_method, disbursed_at, refunded_at, refund_cents, status, source, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 'US', ?16, 'jane-doe-main', 'card', ?17,
                   ?18, ?19, ?20, 'demo', ?21, ?21)",
                params![
                    format!("li_{}", ids::new_id("x").trim_start_matches("x_")),
                    format!("AB{}", 100000000 + count),
                    paid_s, date.format("%Y-%m-%d").to_string(), amount, amount * 395 / 10000, recurring as i64,
                    if recurring { "monthly" } else { "once" }, d.id, d.first, d.last, d.email, city, st, zip,
                    if code.is_empty() { None } else { Some(code) }, disbursed,
                    if refunded { Some(paid_s.clone()) } else { None }, if refunded { Some(amount) } else { None },
                    if refunded { "refunded" } else { "paid" }, ts
                ],
            )?;
            count += 1;
        }
    }
    for d in &donors {
        if d.gifts == 0 { continue; }
        let (city, st, zip) = TOWNS[d.town];
        c.execute(
            "INSERT INTO ab_donors (id, match_key, email, first_name, last_name, city, state, zip, country, occupation, employer,
               first_gift_at, last_gift_at, gift_count, total_cents, largest_cents, recurring_active, recurring_cents,
               first_refcode, last_refcode, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'US', 'Teacher', 'Riverside Schools', ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18)",
            params![d.id, d.email.to_lowercase(), d.email, d.first, d.last, city, st, zip, d.first_at, d.last_at, d.gifts, d.total,
                    d.largest, d.rec.is_some() as i64, d.rec.as_ref().map(|r| r.0).unwrap_or(0), d.first_ref, d.last_ref, ts],
        )?;
        if let Some((amount, started)) = &d.rec {
            c.execute(
                "INSERT INTO ab_recurring (id, donor_id, started_at, amount_cents, period, charges, last_charge_at, status, form_name)
                 VALUES (?1, ?2, ?3, ?4, 'monthly', ?5, ?6, 'active', 'jane-doe-main')",
                params![format!("AB-R-{}", d.id), d.id, started, amount, d.gifts, d.last_at],
            )?;
        }
    }

    // The quarter's goal.
    let q_start_month = ((today.month() - 1) / 3) * 3 + 1;
    let q_start = NaiveDate::from_ymd_opt(today.year(), q_start_month, 1).unwrap();
    let q_end = if q_start_month == 10 {
        NaiveDate::from_ymd_opt(today.year(), 12, 31).unwrap()
    } else {
        NaiveDate::from_ymd_opt(today.year(), q_start_month + 3, 1).unwrap() - CDuration::days(1)
    };
    c.execute(
        "INSERT INTO fr_goals (id, name, kind, target, start_date, end_date, pinned, created_by, created_at)
         VALUES (?1, 'End of quarter goal', 'amount', 20000000, ?2, ?3, 1, ?4, ?5)",
        params![ids::new_id("gol"), q_start.format("%Y-%m-%d").to_string(), q_end.format("%Y-%m-%d").to_string(), owner, ts],
    )?;

    // The ledger.
    let acct = ids::new_id("acc");
    let opened = (today - CDuration::days(days)).format("%Y-%m-%d").to_string();
    c.execute(
        "INSERT INTO fin_accounts (id, name, kind, opening_cents, opening_date) VALUES (?1, 'Campaign checking', 'bank', 2000000, ?2)",
        params![acct, opened],
    )?;
    let spend: &[(&str, i64, i64)] = &[
        ("Field organizer pay", 250000, 14), ("Digital ads", 180000, 10), ("Yard signs and door hangers", 92000, 30),
        ("Office rent", 120000, 30), ("Compliance help", 60000, 30), ("Event space", 45000, 21),
    ];
    for (memo, amount, every) in spend {
        let mut back = days - 3;
        while back > 0 {
            let date = (today - CDuration::days(back)).format("%Y-%m-%d").to_string();
            c.execute(
                "INSERT INTO fin_transactions (id, date, direction, amount_cents, account_id, payee, memo, method, source,
                   created_by, created_at, updated_at) VALUES (?1, ?2, 'out', ?3, ?4, ?5, ?5, 'card', 'demo', ?6, ?7, ?7)",
                params![ids::new_id("txn"), date, amount, acct, memo, staff, ts],
            )?;
            back -= every;
        }
    }
    c.execute(
        "INSERT INTO fin_transactions (id, date, direction, amount_cents, account_id, payee, memo, method, contributor_type, source,
           created_by, created_at, updated_at) VALUES (?1, ?2, 'in', 500000, ?3, 'County Democratic Committee', 'Party support',
           'check', 'party', 'demo', ?4, ?5, ?5)",
        params![ids::new_id("txn"), (today - CDuration::days(20)).format("%Y-%m-%d").to_string(), acct, staff, ts],
    )?;

    // The inbox.
    let ig = ids::new_id("chn");
    c.execute(
        "INSERT INTO msg_channels (id, kind, name, external_id, username, status, connected_at, created_at)
         VALUES (?1, 'instagram', '@janedoeforsenate', 'ig_sample', 'janedoeforsenate', 'connected', ?2, ?2)",
        params![ig, ts],
    )?;
    let fb = ids::new_id("chn");
    c.execute(
        "INSERT INTO msg_channels (id, kind, name, external_id, status, connected_at, created_at)
         VALUES (?1, 'messenger', 'Jane Doe for State Senate', 'fb_sample', 'connected', ?2, ?2)",
        params![fb, ts],
    )?;
    let convo: &[(&str, &str, &str, i64, bool, Option<&Option<String>>, &str)] = &[
        ("Lena Marchetti", "lena.marchetti", "Where do I pick up a yard sign?", 6, true, None, "open"),
        ("Omar Haddad", "omarh", "Is Jane coming to the library forum tonight?", 14, true, None, "open"),
        ("Tessa Galloway", "tessag", "Can I volunteer this weekend?", 35, true, Some(&staff), "open"),
        ("Rafael Quintero", "rafaq", "Thank you for answering so fast!", 90, false, Some(&staff), "open"),
        ("Ruby Fairbanks", "rubyfair", "What does Jane think about the bus routes?", 140, true, None, "open"),
        ("Isaac Pratt", "isaacp", "Donated! Good luck", 300, false, None, "open"),
        ("Nadia Okafor", "nadia.ok", "Where is the office?", 600, false, Some(&admin), "open"),
        ("Felix Brennan", "felixb", "Thanks!", 1500, false, None, "closed"),
        ("Mei Tanaka", "meitanaka", "Got it, see you there", 2900, false, None, "closed"),
    ];
    for (i, (name, user, text, mins, unread, assigned, status)) in convo.iter().enumerate() {
        let id = ids::new_id("con");
        let at = time::fmt(now - CDuration::minutes(*mins));
        let chan = if i % 3 == 2 { &fb } else { &ig };
        c.execute(
            "INSERT INTO msg_contacts (id, channel_id, external_id, name, username, source, first_seen_at, last_inbound_at,
               last_message_at, last_message_text, last_message_dir, unread, status, assigned_to, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'dm', ?6, ?6, ?6, ?7, 'in', ?8, ?9, ?10, ?6, ?6)",
            params![id, chan, format!("ext_{i}"), name, user, at, text, *unread as i64, status, assigned.and_then(|a| a.clone())],
        )?;
        c.execute(
            "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, origin, status, at)
             VALUES (?1, ?2, ?3, 'in', 'text', ?4, 'contact', 'received', ?5)",
            params![ids::new_id("msg"), id, chan, text, at],
        )?;
    }
    // A week of sent messages, mostly automated.
    let some_contact: String = c.query_row("SELECT id FROM msg_contacts LIMIT 1", [], |r| r.get(0))?;
    for i in 0..140 {
        let origin = match i % 14 { 0 | 1 => "agent", 2 => "broadcast", 3 => "ai", _ => "flow" };
        c.execute(
            "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, origin, status, at)
             VALUES (?1, ?2, ?3, 'out', 'text', 'Thanks for writing in!', ?4, 'sent', ?5)",
            params![ids::new_id("msg"), some_contact, ig, origin, time::fmt(now - CDuration::minutes(60 * (i as i64) + 30))],
        )?;
    }

    // Flows.
    for (name, status, desc) in [
        ("Yard sign requests", "live", "Asks for an address and lets the team know."),
        ("Comment DONATE for the link", "live", "Sends the donate link to anyone who comments DONATE."),
        ("Volunteer sign-up", "draft", "Collects a name, ZIP code and the days someone can help."),
    ] {
        c.execute(
            "INSERT INTO flow_flows (id, name, description, status, graph_json, created_by, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, '{\"version\":1,\"start\":null,\"nodes\":[]}', ?5, ?6, ?6)",
            params![ids::new_id("flw"), name, desc, status, staff, ts],
        )?;
    }

    // The schedule.
    for (key, label, tone, mins, sort) in [
        ("call_time", "Call time", "mint", 90, 1), ("fundraiser", "Fundraiser", "mint", 120, 2), ("meet_greet", "Meet and greet", "sky", 60, 3),
        ("forum", "Forum or debate", "lavender", 90, 4), ("community", "Community event", "peach", 60, 5), ("staff", "Staff meeting", "butter", 30, 6),
        ("personal", "Personal", "slate", 60, 7),
    ] {
        c.execute(
            "INSERT OR IGNORE INTO sch_event_types (key, label, tone, default_minutes, sort) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![key, label, tone, mins, sort],
        )?;
    }
    let ev = |date: NaiveDate, h: u32, m: u32, mins: i64, title: &str, ty: &str, loc: &str, private: bool, status: &str| -> Result<()> {
        let start = at_local(date, h, m, tz);
        let end = start + CDuration::minutes(mins);
        let ds = date.format("%Y-%m-%d").to_string();
        c.execute(
            "INSERT INTO sch_events (id, title, type_key, start_at, end_at, start_date, end_date, location, private, status,
               requested_by, created_by, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8, ?9, ?10, ?10, ?11, ?11)",
            params![ids::new_id("evt"), title, ty, time::fmt(start), time::fmt(end), ds, loc, private as i64, status, staff, ts],
        )?;
        Ok(())
    };
    ev(today, 9, 0, 90, "Call time", "call_time", "Campaign office", false, "confirmed")?;
    ev(today, 12, 30, 60, "Lunch with the teachers' union", "meet_greet", "Union hall, 55 Orange Street", false, "confirmed")?;
    ev(today, 15, 0, 30, "Doctor's appointment", "personal", "Main Street clinic", true, "confirmed")?;
    ev(today, 18, 0, 90, "Candidate forum at the library", "forum", "Main branch, doors at 5:30", false, "confirmed")?;
    ev(today + CDuration::days(1), 8, 30, 30, "Staff check-in", "staff", "Campaign office", false, "confirmed")?;
    ev(today + CDuration::days(1), 19, 0, 120, "Winter reception", "fundraiser", "Harbor Room, 12 Water Street", false, "confirmed")?;
    ev(today + CDuration::days(3), 14, 0, 90, "Meet and greet at Maple Street Cafe", "meet_greet", "Maple Street Cafe", false, "requested")?;

    // Approvals waiting.
    let ap = |kind: &str, title: &str, summary: &str, preview: Value, for_role: Option<&str>, mins: i64| -> Result<()> {
        c.execute(
            "INSERT INTO approvals (id, kind, title, summary, preview_json, requested_by, requested_at, for_role, status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending')",
            params![ids::new_id("apr"), kind, title, summary, preview.to_string(), staff, time::fmt(now - CDuration::minutes(mins)), for_role],
        )?;
        Ok(())
    };
    ap("broadcast", "Thursday's broadcast", "A reminder about the winter reception to 2,140 followers",
       json!({ "text": "Hi {{first_name}}! Jane's winter reception is Thursday at 7. Want a spot? Tap below and we will save you one." }), None, 40)?;
    ap("schedule_request", "Saturday's meet and greet", "Maple Street Cafe, 2:00 to 3:30 PM, 40 people said yes",
       json!({ "text": "The cafe owner offered the back room for free. Casey would staff it." }), Some("candidate"), 95)?;
    ap("answer", "The new auto-reply about parking", "Answers \"where do I park\" for every event",
       json!({ "text": "There is free parking behind the building, and the 4 bus stops right outside." }), None, 180)?;

    // Tasks.
    let task = |title: &str, who: &Option<String>, due: NaiveDate| -> Result<()> {
        c.execute(
            "INSERT INTO tasks (id, title, status, assignee_id, due_date, created_by, created_at, updated_at)
             VALUES (?1, ?2, 'todo', ?3, ?4, ?5, ?6, ?6)",
            params![ids::new_id("tsk"), title, who, due.format("%Y-%m-%d").to_string(), owner, ts],
        )?;
        Ok(())
    };
    for who in [&owner, &admin, &staff, &cand] {
        task("Call back the three biggest donors from last week", who, today - CDuration::days(1))?;
        task("Send thank-you notes for the reception", who, today)?;
        task("Check the forum talking points", who, today + CDuration::days(1))?;
    }

    // The bell and the feed.
    for (kind, title, body, route, mins) in [
        ("money", "A $500 gift came in", "From the December 12 email", "/fundraising", 25),
        ("approval", "Thursday's broadcast needs a yes", "Casey asked 40 minutes ago", "/team/approvals", 40),
        ("inbox", "3 new messages", "Instagram and Facebook", "/inbox", 70),
        ("schedule", "The forum moved to 6:00 PM", "Doors open at 5:30", "/schedule", 200),
        ("team", "Riley assigned you a task", "Call back the three biggest donors", "/team/tasks", 600),
    ] {
        c.execute(
            "INSERT INTO notifications (id, at, user_id, kind, title, body, route) VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6)",
            params![ids::new_id("ntf"), time::fmt(now - CDuration::minutes(mins)), kind, title, body, route],
        )?;
    }
    for (who, summary, mins) in [
        ("Casey Brooks", "Casey asked for a yes on Thursday's broadcast", 40),
        ("Riley Chen", "Riley turned on the yard sign flow", 120),
        ("Morgan Lee", "Morgan added a $920 expense for yard signs", 300),
        ("Casey Brooks", "Casey added the candidate forum to the schedule", 900),
    ] {
        c.execute(
            "INSERT INTO activity (id, at, actor_name, kind, summary) VALUES (?1, ?2, ?3, 'sample', ?4)",
            params![ids::new_id("act"), time::fmt(now - CDuration::minutes(mins)), who, summary],
        )?;
    }
    let _ = (Utc.timestamp_opt(0, 0), HashMap::<u8, u8>::new());
    Ok(())
}

/// One new gift right now (for trying live updates). Returns its line item id.
pub fn add_gift(c: &Connection, now: DateTime<Utc>, tz: Tz, amount_cents: i64) -> Result<String> {
    let id = format!("li_{}", ids::new_id("x").trim_start_matches("x_"));
    let date = now.with_timezone(&tz).date_naive().format("%Y-%m-%d").to_string();
    c.execute(
        "INSERT INTO ab_contributions (lineitem_id, paid_at, local_date, amount_cents, first_name, last_name, refcode,
           status, source, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'Nora', 'Sutherland', 'ig_bio', 'paid', 'demo', ?2, ?2)",
        params![id, time::fmt(now), date, amount_cents],
    )?;
    Ok(id)
}
