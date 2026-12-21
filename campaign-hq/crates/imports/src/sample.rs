//! Made-up imports for the sample campaign: a VAN contact-history export (door knocks, calls, texts) with some
//! sample donors knocked before they gave, an NGP contributions export, a Switchboard texting export, and one
//! sign-in source waiting for its first sign-in. Every name, number and line here is invented and says nothing about
//! the real candidate. Each file goes through the real importer, so the sample shows exactly what an import does.

use chrono::{Datelike, Duration as Days, NaiveDate};
use hq_core::prelude::*;

use crate::routes::{create_batch, load_batch, remember_layout, run};
use crate::table::Table;

#[derive(Debug, Default, Serialize)]
pub struct SampleReport {
    pub lines: i64,
    pub doors: i64,
    pub people_unmatched: i64,
}

/// Removes the sample's own rows (and their stored files).
pub async fn clear(state: &AppState) -> Result<()> {
    let files: Vec<(String, String)> = state
        .db
        .tx(|tx| {
            let mut st = tx.prepare("SELECT f.id, f.path FROM files f JOIN imp_batches b ON b.file_id = f.id WHERE b.sample = 1")?;
            let files = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<Vec<(String, String)>, _>>()?;
            drop(st);
            tx.execute("DELETE FROM imp_events WHERE sample = 1", [])?;
            tx.execute("DELETE FROM imp_people WHERE sample = 1 AND id NOT IN (SELECT person_id FROM imp_events)", [])?;
            tx.execute("DELETE FROM imp_batches WHERE sample = 1", [])?;
            tx.execute("DELETE FROM imp_sources WHERE sample = 1", [])?;
            for (id, _) in &files {
                tx.execute("DELETE FROM files WHERE id = ?1", [id])?;
            }
            Ok(files)
        })
        .await?;
    for (_, path) in files {
        if ids::is_id(&path, "fil") {
            let _ = tokio::fs::remove_file(state.cfg.files_dir().join(path)).await;
        }
    }
    Ok(())
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 33
    }
    fn pick<'a, T>(&mut self, xs: &'a [T]) -> &'a T {
        &xs[(self.next() as usize) % xs.len()]
    }
    fn below(&mut self, n: i64) -> i64 {
        (self.next() % n.max(1) as u64) as i64
    }
}

const CANVASSERS: &[&str] = &["Rosa M.", "Devin P.", "Tomas K.", "Aisha R.", "Lena B.", "Marco D."];
const UNMATCHED: &[(&str, &str, &str)] = &[
    ("Corinne", "Vale", "06511"), ("Hector", "Imbert", "06513"), ("Priya", "Lund", "06511"), ("Gideon", "Marsh", "06515"),
    ("Opal", "Fenwick", "06519"), ("Rafael", "Quist", "06511"), ("Mabel", "Oduya", "06513"), ("Silas", "Brandt", "06515"),
    ("Yusuf", "Calder", "06519"), ("Nora", "Pellew", "06511"), ("Ivo", "Strand", "06513"), ("Tess", "Okafor", "06515"),
];

fn us(d: NaiveDate) -> String {
    d.format("%m/%d/%Y").to_string()
}

async fn import(state: &AppState, name: &str, t: &Table) -> Result<crate::ingest::Outcome> {
    let id = create_batch(state, "upload", None, name, None, t, None).await?;
    let i2 = id.clone();
    state.db.call(move |c| Ok(c.execute("UPDATE imp_batches SET sample = 1 WHERE id = ?1", [&i2])?)).await?;
    let i2 = id.clone();
    let (b, _) = state.db.call(move |c| load_batch(c, &i2)).await?.ok_or_else(|| not_found("import"))?;
    let out = run(state, &b, t.clone(), false).await?;
    remember_layout(state, &b, None).await?;
    Ok(out)
}

pub async fn seed(state: &AppState) -> Result<SampleReport> {
    clear(state).await?;
    let tz = time::tz(state);
    let today: NaiveDate = time::now_utc().with_timezone(&tz).date_naive();
    let week_start = today - Days::days(today.weekday().num_days_from_monday() as i64);
    // Donors with a gift, newest gift first.
    let donors = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT d.id, d.first_name, d.last_name, d.email, d.phone, d.zip, MAX(g.paid_at) AS last_gift
                 FROM ab_donors d JOIN ab_contributions g ON g.donor_id = d.id
                 WHERE d.email IS NOT NULL AND d.first_name IS NOT NULL AND d.last_name IS NOT NULL
                 GROUP BY d.id ORDER BY d.id LIMIT 60",
                [],
            )
        })
        .await?;
    let mut rng = Rng(20261221);
    let mut van = Table {
        headers: ["VANID", "Last Name", "First Name", "Zip5", "Preferred Phone", "Preferred Email", "Contact Type", "Result", "Date Canvassed", "Canvassed By"]
            .iter()
            .map(|s| s.to_string())
            .collect(),
        rows: Vec::new(),
    };
    let s = |v: &Value, k: &str| v[k].as_str().unwrap_or("").to_string();
    let mut van_ids: Vec<(String, Value)> = Vec::new();
    for (i, d) in donors.iter().enumerate() {
        let vid = format!("{}", 3_100_400 + i as i64 * 37);
        van_ids.push((vid.clone(), d.clone()));
        // About two in three donors were knocked.
        if i % 3 == 2 {
            continue;
        }
        let gift_day = s(d, "last_gift").get(..10).and_then(|x| NaiveDate::parse_from_str(x, "%Y-%m-%d").ok()).map(|g| g.min(today)).unwrap_or(today);
        // Half of them were knocked a few days before their last gift; the rest this week or last.
        let knock = if i % 2 == 0 && gift_day > today - Days::days(60) {
            gift_day - Days::days(2 + rng.below(7))
        } else if i % 4 == 1 {
            week_start + Days::days(rng.below((today - week_start).num_days() + 1))
        } else {
            week_start - Days::days(1 + rng.below(7))
        };
        let result = if knock < gift_day { "Talked to" } else { *rng.pick(&["Talked to", "Not Home", "Left Lit", "Talked to"]) };
        let ph = s(d, "phone");
        van.rows.push(vec![vid.clone(), s(d, "last_name"), s(d, "first_name"), s(d, "zip"), ph.clone(), s(d, "email"), "Walk".into(), result.into(), us(knock), rng.pick(CANVASSERS).to_string()]);
        if i % 5 == 0 {
            let call = (knock + Days::days(3)).min(today);
            van.rows.push(vec![vid.clone(), s(d, "last_name"), s(d, "first_name"), s(d, "zip"), ph, s(d, "email"), "Phone".into(), rng.pick(&["Talked to", "Left Message"]).to_string(), us(call), rng.pick(CANVASSERS).to_string()]);
        }
    }
    for (j, (f, l, z)) in UNMATCHED.iter().enumerate() {
        let vid = format!("{}", 3_200_900 + j as i64 * 41);
        let knock = if j % 2 == 0 { week_start + Days::days(rng.below((today - week_start).num_days() + 1)) } else { today - Days::days(8 + rng.below(14)) };
        van.rows.push(vec![vid, l.to_string(), f.to_string(), z.to_string(), String::new(), String::new(), "Walk".into(), rng.pick(&["Talked to", "Not Home", "Not Home", "Left Lit", "Refused", "Moved"]).to_string(), us(knock), rng.pick(CANVASSERS).to_string()]);
    }
    let a = import(state, "VAN contact history (sample).csv", &van).await?;

    // NGP: a few gifts by check at house parties (not in ActBlue).
    let mut ngp = Table {
        headers: ["Contribution ID", "VANID", "First Name", "Last Name", "Email", "Zip/Postal", "Amount", "Date Received", "Payment Method"].iter().map(|s| s.to_string()).collect(),
        rows: Vec::new(),
    };
    for (k, (vid, d)) in van_ids.iter().enumerate().filter(|(k, _)| k % 6 == 1).take(8) {
        let day = today - Days::days(3 + (k as i64 * 5) % 40);
        let amt = *rng.pick(&["100.00", "250.00", "50.00", "500.00"]);
        ngp.rows.push(vec![format!("NGP-{}", 88_100 + k), vid.clone(), s(d, "first_name"), s(d, "last_name"), s(d, "email"), s(d, "zip"), amt.into(), us(day), "Check".into()]);
    }
    let b = import(state, "NGP contributions (sample).csv", &ngp).await?;

    // Switchboard: a reminder text to a few donors and their replies.
    let mut sw = Table {
        headers: ["phone_number", "first_name", "last_name", "message_body", "direction", "sent_at", "sender"].iter().map(|s| s.to_string()).collect(),
        rows: Vec::new(),
    };
    for (k, (_, d)) in van_ids.iter().enumerate().filter(|(_, (_, d))| !d["phone"].as_str().unwrap_or("").is_empty()).take(6) {
        let day = today - Days::days(1 + k as i64 % 5);
        let who = *rng.pick(CANVASSERS);
        sw.rows.push(vec![s(d, "phone"), s(d, "first_name"), s(d, "last_name"), format!("Hi {}, it's {who} with the campaign. Early voting starts Saturday. Can we count on you?", s(d, "first_name")), "outbound".into(), format!("{} 10:{:02}", day.format("%Y-%m-%d"), 10 + k), who.into()]);
        if k % 2 == 0 {
            sw.rows.push(vec![s(d, "phone"), s(d, "first_name"), s(d, "last_name"), "Yes, I'll be there".into(), "inbound".into(), format!("{} 11:{:02}", day.format("%Y-%m-%d"), 20 + k), String::new()]);
        }
    }
    let c = if sw.rows.is_empty() { crate::ingest::Outcome::default() } else { import(state, "Switchboard messages (sample).csv", &sw).await? };

    // One sign-in source that has not been signed in to yet.
    state
        .db
        .call(|c| {
            let now = time::now();
            c.execute(
                "INSERT INTO imp_sources (id, name, start_url, status, sample, created_at, updated_at)
                 VALUES (?1, 'Texting dashboard (sample)', 'https://app.example.org/reports', 'needs_signin', 1, ?2, ?2)",
                params![ids::new_id("isr"), now],
            )?;
            Ok(())
        })
        .await?;
    state.bus.publish("imports.events.changed", json!({}));
    Ok(SampleReport {
        lines: a.rows_new + b.rows_new + c.rows_new,
        doors: *a.counts.get("door").unwrap_or(&0),
        people_unmatched: a.people_unmatched,
    })
}
