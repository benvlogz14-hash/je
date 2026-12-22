//! Made-up notes, tags, lists, boards, texts and emails over the sample campaign. Ids carry the sample marker, so
//! `hq_demo::clear` takes them away with the rest. Names of firms are invented; numbers are 555-01xx.

use hq_core::prelude::*;

const MARK: &str = "5amp1e";

/// A sample id at a time: prefix, ten time letters, the marker, ten counting letters.
fn sid(prefix: &str, n: usize) -> String {
    format!("{prefix}_01kd0hq000{MARK}{n:010}")
}

struct At(chrono::DateTime<chrono::Utc>);
impl At {
    fn ago(&self, minutes: i64) -> String {
        time::fmt(self.0 - chrono::Duration::minutes(minutes))
    }
}

const NOTES: &[&str] = &[
    "Met at the farmers market. Wants to talk about water rates.",
    "Can host a house party in March. Call after 6 PM.",
    "Used to run the PTA, knows everyone on the east side.",
    "Asked for a yard sign and two for the neighbors.",
    "Prefers email. Works nights.",
    "Said yes to a Saturday canvass once finals are over.",
    "Interested in monthly giving, ask again after the holidays.",
    "Spanish speaker, offered to translate flyers.",
    "Left a voicemail. Try again on Thursday.",
    "Wants a call from the candidate about schools.",
];

const TAGS: &[&str] = &["Volunteer", "House party host", "Yard sign", "Teacher", "Small business", "Union", "Student", "Spanish speaker", "Weekend canvasser"];

/// `(name, city, people (name, last four), note)`, all invented.
const ORGS: &[(&str, &str, &[(&str, &str)], &str)] = &[
    ("Bluebird Print Shop", "Denver", &[("Tess Marlowe", "0111"), ("Omar Finch", "0112")], "Quoted 500 yard signs. Union shop."),
    ("Front Range Compliance", "Aurora", &[("Priya Lund", "0113")], "Does state filings. Sent an intro on Monday."),
    ("Cottonwood Digital", "Boulder", &[("Eli Navarro", "0114"), ("June Abbott", "0115"), ("Kai Osei", "0116")], "Email and ads. Waiting on a proposal."),
    ("Mesa Research Group", "Pueblo", &[("Dana Whitlock", "0117")], "Donor research, by the hour."),
    ("Juniper Field Partners", "Fort Collins", &[("Sol Ramires", "0118")], "Field staffing for spring."),
    ("Pine Street Teachers Club", "Lakewood", &[("Ruth Calloway", "0119")], "Endorsement interview is on the calendar."),
];

const TALKS: &[(&[(&str, &str)], i64)] = &[
    (&[("out", "Hi {first_name}, this is the campaign. Can you join our phone bank Thursday at 6?"), ("in", "Yes! Can I bring my sister?"), ("out", "Please do. See you both there."), ("in", "What's the address again?")], 14),
    (&[("in", "Do you still need drivers on Saturday?"), ("out", "We do! 9 AM works?"), ("in", "Perfect, count me in 🚗")], 95),
    (&[("out", "Hi {first_name}, thank you for chipping in this week."), ("in", "Happy to help. When is the next town hall?")], 210),
    (&[("in", "Can I get a yard sign?")], 330),
    (&[("out", "Hi {first_name}, are you free to knock doors this weekend?"), ("in", "Not this one, maybe next")], 1500),
    (&[("in", "wrong number, please take me off your list")], 2900),
];

pub async fn seed(state: &AppState) -> Result<()> {
    crate::sync::run(state).await?;
    let camp = Campaign::load(state).await?;
    let now = At(time::now_utc());
    state
        .db
        .tx(move |c| {
            for t in ["ppl_people", "ppl_notes", "ppl_lists", "ppl_paths", "ppl_stages", "ppl_cards", "ppl_moves", "out_blasts", "out_messages"] {
                // The people copied from sample donors and DMs stay: only what this file makes is made again.
                let only = if t == "ppl_people" { " AND source = 'manual'" } else { "" };
                c.execute(&format!("DELETE FROM {t} WHERE id LIKE '%{MARK}%'{only}"), [])?;
            }
            for (t, col) in [("ppl_list_people", "list_id"), ("ppl_org_people", "org_id"), ("ppl_fed", "path_id")] {
                c.execute(&format!("DELETE FROM {t} WHERE {col} LIKE '%{MARK}%'"), [])?;
            }
            c.execute("DELETE FROM ppl_tags WHERE person_id LIKE '%5amp1e%'", [])?;
            c.execute("DELETE FROM out_stops WHERE why LIKE '%(sample)'", [])?;
            c.execute("UPDATE ppl_people SET no_sms_at = NULL, no_sms_why = NULL, no_email_at = NULL, no_email_why = NULL WHERE id LIKE '%5amp1e%'", [])?;
            let team: Vec<(String, String)> = {
                let mut st = c.prepare("SELECT id, name FROM users WHERE disabled_at IS NULL AND role IN ('owner', 'staff', 'admin') ORDER BY CASE role WHEN 'staff' THEN 0 WHEN 'owner' THEN 1 ELSE 2 END, name LIMIT 4")?;
                let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<hq_core::rusqlite::Result<_>>()?;
                v
            };
            let who = |i: usize| team.get(i % team.len().max(1)).cloned().unwrap_or_default();
            // Most sample donors gave a number; two in three of them ticked the texts box.
            c.execute("UPDATE ppl_people SET sms_ok = 1, sms_ok_how = 'Agreed on ActBlue' WHERE id LIKE '%5amp1e%' AND phone IS NOT NULL AND rowid % 3 != 0", [])?;
            // Phone types, as Twilio's check would have filled them in. A few are left to check.
            c.execute(
                "UPDATE ppl_people SET line_type = CASE WHEN rowid % 11 = 0 THEN 'landline' WHEN rowid % 23 = 0 THEN 'voip' ELSE 'mobile' END, line_from = 'Practice', line_at = ?1
                 WHERE id LIKE '%5amp1e%' AND phone IS NOT NULL AND rowid % 9 != 0",
                [now.ago(4000)],
            )?;
            let folks: Vec<(String, String, Option<String>)> = {
                let mut st = c.prepare("SELECT p.id, p.name, p.first_name FROM ppl_people p LEFT JOIN ab_donors d ON d.id = p.donor_id WHERE p.id LIKE '%5amp1e%' AND p.phone IS NOT NULL AND p.sms_ok = 1 AND COALESCE(p.line_type, '') != 'landline' AND p.first_name IS NOT NULL ORDER BY COALESCE(d.last_gift_at, '') DESC, p.id LIMIT 90")?;
                let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<hq_core::rusqlite::Result<_>>()?;
                v
            };
            for (i, f) in folks.iter().enumerate().take(80) {
                for k in 0..(1 + i % 2) {
                    c.execute("INSERT OR IGNORE INTO ppl_tags (person_id, tag) VALUES (?1, ?2)", [&f.0, TAGS[(i * 5 + k * 3) % TAGS.len()]])?;
                }
                if i < 36 && i % 2 == 0 {
                    let w = who(i);
                    c.execute(
                        "INSERT INTO ppl_notes (id, person_id, body, by_id, by_name, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![sid("pnt", i), f.0, NOTES[(i / 2) % NOTES.len()], w.0, w.1, now.ago(240 + i as i64 * 700)],
                    )?;
                }
            }
            // Organizations and their people.
            let mut orgs = Vec::new();
            for (i, (name, city, people, note)) in ORGS.iter().enumerate() {
                let id = sid("ppl", 9000 + i);
                let slug: String = name.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
                c.execute(
                    "INSERT INTO ppl_people (id, kind, name, email, website, city, state, source, created_at, updated_at) VALUES (?1, 'org', ?2, ?3, ?4, ?5, 'CO', 'manual', ?6, ?6)",
                    params![id, name, format!("hello@{slug}.example"), format!("https://{slug}.example"), city, now.ago(20_000)],
                )?;
                for (k, (pn, last)) in people.iter().enumerate() {
                    let pid = sid("ppl", 9100 + i * 10 + k);
                    let first = pn.split(' ').next().unwrap_or("");
                    c.execute(
                        "INSERT INTO ppl_people (id, kind, name, first_name, email, phone, city, state, source, created_at, updated_at) VALUES (?1, 'person', ?2, ?3, ?4, ?5, ?6, 'CO', 'manual', ?7, ?7)",
                        params![pid, pn, first, format!("{}@{slug}.example", first.to_lowercase()), format!("+1303555{last}"), city, now.ago(20_000)],
                    )?;
                    c.execute("INSERT INTO ppl_org_people (org_id, person_id) VALUES (?1, ?2)", [&id, &pid])?;
                }
                let w = who(i);
                c.execute("INSERT INTO ppl_notes (id, person_id, body, by_id, by_name, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)", params![sid("pnt", 900 + i), id, note, w.0, w.1, now.ago(2000 + 900 * i as i64)])?;
                orgs.push(id);
            }
            // Lists.
            let lists: &[(&str, &str, Value, &str)] = &[
                ("Can get texts", "smart", json!({ "can": "text" }), "peach"),
                ("Monthly givers", "smart", json!({ "gave": "recurring" }), "mint"),
                ("Gave before, not lately", "smart", json!({ "gave": "lapsed" }), "butter"),
                ("Gave $250 or more", "smart", json!({ "min_cents": 25000 }), "lavender"),
                ("House party hosts", "smart", json!({ "tag": "House party host" }), "rose"),
                ("Saturday canvass team", "picked", json!({}), "sky"),
            ];
            for (i, (n, k, f, t)) in lists.iter().enumerate() {
                c.execute("INSERT INTO ppl_lists (id, name, kind, filter_json, tone, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)", params![sid("lst", i), n, k, f.to_string(), t, now.ago(9000)])?;
            }
            for f in folks.iter().skip(3).step_by(4).take(14) {
                c.execute("INSERT INTO ppl_list_people (list_id, person_id, at) VALUES (?1, ?2, ?3)", params![sid("lst", 5), f.0, now.ago(5000)])?;
            }
            // Boards.
            let mut stage_n = 0;
            let mut card_n = 0;
            for (p, (_, name, tone, stages)) in crate::pathways::TEMPLATES.iter().enumerate().filter(|(i, _)| *i != 2) {
                let pid = sid("pth", p);
                c.execute("INSERT INTO ppl_paths (id, name, tone, sort, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)", params![pid, name, tone, p as i64, now.ago(30_000)])?;
                let spread: &[usize] = match p {
                    0 => &[6, 4, 5, 3, 2],
                    1 => &[5, 4, 6, 3, 2],
                    _ => &[2, 2, 2, 1],
                };
                let mut take = if p == 3 { 0 } else { p * 24 };
                for (s, (sn, st)) in stages.iter().enumerate() {
                    let sidx = sid("stg", stage_n);
                    stage_n += 1;
                    c.execute("INSERT INTO ppl_stages (id, path_id, name, tone, sort) VALUES (?1, ?2, ?3, ?4, ?5)", params![sidx, pid, sn, st, s as i64])?;
                    for k in 0..spread.get(s).copied().unwrap_or(1) {
                        let who_id = if p == 3 { orgs.get(take % orgs.len()).cloned() } else { folks.get(take % folks.len().max(1)).map(|f| f.0.clone()) };
                        take += 1;
                        let Some(w) = who_id else { continue };
                        c.execute(
                            "INSERT OR IGNORE INTO ppl_cards (id, path_id, stage_id, person_id, assigned_to, sort, created_at, moved_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                            params![sid("crd", card_n), pid, sidx, w, (card_n % 3 == 0).then(|| who(card_n).0), k as f64, now.ago(300 + card_n as i64 * 420)],
                        )?;
                        c.execute("INSERT OR IGNORE INTO ppl_fed (path_id, person_id) VALUES (?1, ?2)", [&pid, &w])?;
                        card_n += 1;
                    }
                }
            }
            // Texts and emails that "went out" (practice), with believable results.
            let mut m = 0;
            let blasts: &[(&str, &str, &str, &str, Value, i64, Option<(&str, &str)>)] = &[
                ("sms", "Phone bank Thursday", "", "Hi {first_name}! Phone bank Thursday at 6 PM, pizza included. Can we count you in?", json!({ "can": "text" }), 2 * 1440, None),
                ("email", "December newsletter", "What we did this month", "Hi {first_name},\n\nThank you for a big month. Volunteers knocked doors on four weekends and made calls three nights a week.\n\nHere is what comes next, and how to join us.", json!({ "can": "email" }), 5 * 1440, Some(("Chip in", "newsletter"))),
                ("sms", "Saturday canvass", "", "{first_name}, we are knocking doors Saturday at 10 AM. Meet at the office. Coming?", json!({ "tag": "Weekend canvasser" }), 9 * 1440, None),
            ];
            // The newsletter's link is the one the sample gifts came through, so its results show money raised.
            let giving: Option<String> = c
                .query_row("SELECT refcode FROM ab_contributions WHERE refcode LIKE 'email_newsletter_%' ORDER BY paid_at DESC LIMIT 1", [], |r| r.get::<_, String>(0))
                .optional()
                .unwrap_or(None)
                .map(|r| format!("https://secure.actblue.com/donate/sample?refcode={r}"));
            let everyone: Vec<(String, Option<String>, Option<String>, Option<String>)> = {
                let mut st = c.prepare("SELECT id, first_name, phone, email FROM ppl_people WHERE id LIKE '%5amp1e%' AND source != 'manual' ORDER BY id LIMIT 260")?;
                let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<hq_core::rusqlite::Result<_>>()?;
                v
            };
            for (i, (ch, name, subject, body, f, ago, link)) in blasts.iter().enumerate() {
                let id = sid("bls", i);
                let mut sent = 0;
                for (k, p) in everyone.iter().enumerate().filter(|(k, _)| i != 2 || k % 6 == 0) {
                    let Some(addr) = (if *ch == "sms" { p.2.clone() } else { p.3.clone() }) else { continue };
                    let st = match (k * 7 + i) % 50 {
                        0 => "failed",
                        x if *ch == "email" && x < 6 => "clicked",
                        x if *ch == "email" && x < 24 => "opened",
                        _ => "delivered",
                    };
                    let err = (st == "failed").then_some(if *ch == "sms" { "This is a landline, so it can't get texts." } else { "The address does not work." });
                    c.execute(
                        "INSERT OR IGNORE INTO out_messages (id, blast_id, person_id, channel, direction, address, body, status, error, practice, at) VALUES (?1, ?2, ?3, ?4, 'out', ?5, ?6, ?7, ?8, 1, ?9)",
                        params![sid("txt", m), id, p.0, ch, addr, crate::blasts::fill(body, p.1.as_deref(), ""), st, err, now.ago(ago - (k / 20) as i64)],
                    )?;
                    m += 1;
                    sent += 1;
                }
                c.execute(
                    "INSERT INTO out_blasts (id, channel, name, subject, body, link_label, link_url, filter_json, status, practice, total, created_by, created_at, updated_at, started_at, finished_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'sent', 1, ?9, ?10, ?11, ?11, ?12, ?13)",
                    params![id, ch, name, (!subject.is_empty()).then_some(*subject), body, link.map(|l| l.0), link.and(giving.as_deref()), f.to_string(), sent, who(i).0, now.ago(ago + 300), now.ago(*ago), now.ago(ago - 15)],
                )?;
            }
            let first = camp.candidate_first_name.trim().to_string();
            c.execute(
                "INSERT INTO out_blasts (id, channel, name, body, filter_json, status, created_by, created_at, updated_at) VALUES (?1, 'sms', 'Town hall reminder', ?2, ?3, 'draft', ?4, ?5, ?5)",
                params![sid("bls", 9), format!("Hi {{first_name}}, {} is holding a town hall next week. Want us to save you a seat?", if first.is_empty() { "the campaign".into() } else { first }), json!({ "can": "text" }).to_string(), who(0).0, now.ago(120)],
            )?;
            // Talks.
            for (i, (lines, ago)) in TALKS.iter().enumerate() {
                let Some(f) = folks.get(4 + i * 3) else { continue };
                let phone: String = c.query_row("SELECT phone FROM ppl_people WHERE id = ?1", [&f.0], |r| r.get(0))?;
                for (k, (way, t)) in lines.iter().enumerate() {
                    let at = now.ago(ago + (lines.len() - 1 - k) as i64 * 6);
                    let old = !(i < 4 && k == lines.len() - 1 && *way == "in" && i != 2);
                    c.execute(
                        "INSERT INTO out_messages (id, person_id, channel, direction, address, body, status, practice, by_id, at, read_at) VALUES (?1, ?2, 'sms', ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9)",
                        params![sid("txt", 90_000 + i * 20 + k), f.0, way, phone, crate::blasts::fill(t, f.2.as_deref(), &f.1), if *way == "in" { "received" } else { "delivered" }, (*way == "out").then(|| who(0).0), at, (*way == "in" && old).then_some(&at)],
                    )?;
                    if crate::hooks::wants_stop(t) && *way == "in" {
                        c.execute("UPDATE ppl_people SET no_sms_at = ?2, no_sms_why = 'Replied STOP' WHERE id = ?1", [&f.0, &at])?;
                    }
                }
            }
            Ok(())
        })
        .await?;
    state.bus.publish("people.person.changed", json!({}));
    Ok(())
}
