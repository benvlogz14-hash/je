//! The morning brief: written by a stand-in Claude when its numbers check out, by the template otherwise; private
//! to each person (email only in their own); written once a day at the right time in the campaign's time zone.

use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use hq_core::chrono::{TimeZone, Utc};
use hq_core::prelude::*;
use hq_core::services::{Ai, AiReply, AiRequest};
use hq_devkit::test::TestApp;

struct StandInAi {
    reply: Mutex<String>,
    seen: Mutex<Vec<String>>,
}

#[async_trait]
impl Ai for StandInAi {
    async fn ask(&self, _state: &AppState, req: AiRequest) -> Result<AiReply> {
        self.seen.lock().unwrap().push(req.messages[0].text.clone());
        let r = self.reply.lock().unwrap().clone();
        if r == "OFF" {
            return Err(invalid("Claude is not connected yet."));
        }
        Ok(AiReply { text: r, json: None, model: "stand-in".into(), cost_micros: 0 })
    }
}

async fn app() -> TestApp {
    let t = hq_devkit::test::app(vec![hq_mail::module(), hq_brief::module(), hq_schedule::module()]).await;
    t.state.settings.set("campaign.timezone", &"America/Denver", None).await.unwrap();
    t
}

fn add_event(t: &TestApp, title: &str, date: &str, start: &str, end: &str, private: bool) {
    t.conn()
        .execute(
            "INSERT INTO sch_events (id, title, start_at, end_at, start_date, end_date, location, private, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5, 'Maple Street Community Center', ?6, ?7, ?7)",
            params![ids::new_id("evt"), title, start, end, date, private as i64, time::now()],
        )
        .unwrap();
}

#[tokio::test]
async fn claude_writes_it_only_with_the_facts_and_the_template_otherwise() {
    let t = app().await;
    hq_mail::sample::seed(&t.state).await.unwrap();
    let today = hq_brief::today(&t.state);
    let d = today.to_string();
    // 9:00 to 10:00 in Denver (16:00 to 17:00 UTC in winter, 15:00 to 16:00 in summer).
    let start = time::local_to_utc(today, hq_core::chrono::NaiveTime::from_hms_opt(9, 0, 0).unwrap(), time::tz(&t.state));
    add_event(&t, "Coffee with volunteers", &d, &time::fmt(start), &time::fmt(start + hq_core::chrono::Duration::hours(1)), false);
    add_event(&t, "Doctor", &d, &time::fmt(start + hq_core::chrono::Duration::hours(3)), &time::fmt(start + hq_core::chrono::Duration::hours(4)), true);
    let cand_id = t.user(Role::Candidate).id.clone();
    hq_core::tasks::create(
        &t.state,
        hq_core::tasks::NewTask { title: "Sign the thank-you cards".into(), notes: None, assignee_id: Some(cand_id.clone()), due_date: Some(d.clone()), ref_type: None, ref_id: None, created_by: None },
    )
    .await
    .unwrap();

    // No AI at all: the template, from the same facts.
    let cand = t.as_role(Role::Candidate);
    let (st, v) = cand.post("/api/brief/refresh", json!({})).await;
    assert_eq!(st, 200, "{v}");
    let b = &v["brief"];
    assert_eq!(b["by"], "template");
    let text = b["text"].as_str().unwrap();
    assert!(text.starts_with("Good morning, "), "{text}");
    assert!(text.contains("9 AM to 10 AM: Coffee with volunteers at Maple Street Community Center"), "{text}");
    assert!(text.contains("Doctor"), "the candidate sees her own private time: {text}");
    assert!(text.contains("Priya Natarajan: Interview request: transit story (needs a reply)"), "{text}");
    assert!(text.contains("Sign the thank-you cards (due today)"), "{text}");
    let sections: Vec<&str> = b["facts"]["sections"].as_array().unwrap().iter().map(|s| s["title"].as_str().unwrap()).collect();
    assert_eq!(sections[0], "Schedule");
    assert!(sections.contains(&"People to get back to") && sections.contains(&"Money") && sections.contains(&"To-dos"));
    // Refresh is rate-limited.
    let (st, _) = cand.post("/api/brief/refresh", json!({})).await;
    assert_eq!(st, 429);

    // A stand-in Claude that keeps to the facts is used.
    let ai = Arc::new(StandInAi { reply: Mutex::new(String::new()), seen: Mutex::new(Vec::new()) });
    t.state.services.set_ai(ai.clone());
    let first = t.user(Role::Candidate).first_name().to_string();
    *ai.reply.lock().unwrap() = format!(
        "Good morning, {first}. Here is your day.\n\n**Schedule**\n- Coffee with volunteers from 9 AM to 10 AM.\n\nPeople to get back to:\n* Priya Natarajan wants an interview.\n\nTo-dos\n- Sign the thank-you cards today."
    );
    t.conn().execute("UPDATE briefs SET written_at = '2000-01-01T00:00:00Z'", []).unwrap();
    let (st, v) = cand.post("/api/brief/refresh", json!({})).await;
    assert_eq!(st, 200);
    assert_eq!(v["brief"]["by"], "claude", "{v}");
    let text = v["brief"]["text"].as_str().unwrap();
    assert!(text.contains("Schedule\n- Coffee") && text.contains("- Priya Natarajan wants an interview."), "{text}");
    // Claude was given the facts, including her email.
    assert!(ai.seen.lock().unwrap()[0].contains("Priya Natarajan"));

    // A reply with a made-up number is not used.
    *ai.reply.lock().unwrap() = format!("Good morning, {first}. Here is your day.\n\nMoney\n- You raised $48,000 overnight.");
    t.conn().execute("UPDATE briefs SET written_at = '2000-01-01T00:00:00Z'", []).unwrap();
    let (_, v) = cand.post("/api/brief/refresh", json!({})).await;
    assert_eq!(v["brief"]["by"], "template");
    // Claude off or over budget: the template.
    *ai.reply.lock().unwrap() = "OFF".into();
    t.conn().execute("UPDATE briefs SET written_at = '2000-01-01T00:00:00Z'", []).unwrap();
    let (_, v) = cand.post("/api/brief/refresh", json!({})).await;
    assert_eq!(v["brief"]["by"], "template");
    let (_, v) = cand.get("/api/brief").await;
    assert_eq!(v["history"].as_array().unwrap().len(), 4);
    assert_eq!(v["is_today"], true);

    // Only 14 are kept.
    let f: hq_brief::facts::Facts = serde_json::from_value(v["brief"]["facts"].clone()).unwrap();
    for _ in 0..20 {
        hq_brief::save(&t.state, &cand_id, &f, "x", "template", "refresh", None, false).await.unwrap();
    }
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM briefs WHERE user_id = ?1", [&cand_id], |r| r.get(0)).unwrap();
    assert_eq!(n, 14);
}

#[tokio::test]
async fn nobody_else_sees_her_brief_or_her_email_in_theirs() {
    let t = app().await;
    hq_mail::sample::seed(&t.state).await.unwrap();
    let today = hq_brief::today(&t.state);
    let d = today.to_string();
    let start = time::local_to_utc(today, hq_core::chrono::NaiveTime::from_hms_opt(13, 0, 0).unwrap(), time::tz(&t.state));
    add_event(&t, "Doctor", &d, &time::fmt(start), &time::fmt(start + hq_core::chrono::Duration::hours(1)), true);
    let cand = t.as_role(Role::Candidate);
    let (_, v) = cand.post("/api/brief/refresh", json!({})).await;
    let id = v["brief"]["id"].as_str().unwrap().to_string();
    // Nobody can open hers.
    for role in [Role::Owner, Role::Admin, Role::Staff] {
        let (st, _) = t.as_role(role).get(&format!("/api/brief/{id}")).await;
        assert_eq!(st, 404, "{role:?}");
        let (_, v) = t.as_role(role).get("/api/brief").await;
        assert!(v["brief"].is_null(), "{role:?}");
    }
    let (st, _) = t.as_role(Role::Viewer).get("/api/brief").await;
    assert_eq!(st, 403);
    // Staff's own brief has no email section (staff has no mailbox here) and never her mail, and private time is hidden.
    let staff = t.as_role(Role::Staff);
    let (st, v) = staff.post("/api/brief/refresh", json!({})).await;
    assert_eq!(st, 200);
    let s = v["brief"].to_string();
    assert!(!s.contains("Priya") && !s.contains("People to get back to"), "{s}");
    assert!(!s.contains("Doctor") && s.contains("Private time"), "{s}");
    let (_, v) = t.as_role(Role::Owner).post("/api/brief/refresh", json!({})).await;
    assert!(!v["brief"].to_string().contains("Priya"));
    // Sealed: nothing readable in the table.
    let leaks: i64 = t.conn().query_row("SELECT COUNT(*) FROM briefs WHERE CAST(sealed AS TEXT) LIKE '%Priya%'", [], |r| r.get(0)).unwrap();
    assert_eq!(leaks, 0);
}

#[tokio::test]
async fn it_is_written_once_a_day_at_her_time_in_the_campaign_time_zone() {
    let t = app().await;
    // Denver in December is UTC-7: 6:59 local is 13:59 UTC.
    // Years away from any real day, so the real clock's own tick never writes one of these.
    let at = |h, m| Utc.with_ymd_and_hms(2035, 12, 22, h, m, 0).unwrap();
    assert_eq!(hq_brief::tick(&t.state, at(13, 59)).await.unwrap(), 0);
    assert_eq!(hq_brief::tick(&t.state, at(14, 0)).await.unwrap(), 1, "only the candidate is on by default");
    // Queued twice, written once.
    hq_brief::tick(&t.state, at(14, 1)).await.unwrap();
    let queued: i64 = t.conn().query_row("SELECT COUNT(*) FROM jobs WHERE kind = 'brief.write' AND status = 'queued'", [], |r| r.get(0)).unwrap();
    assert_eq!(queued, 1);
    t.run_jobs().await;
    let cand_id = t.user(Role::Candidate).id.clone();
    let rows: Vec<(String, String)> = {
        let c = t.conn();
        let mut st = c.prepare("SELECT local_date, trigger_ FROM briefs WHERE user_id = ?1").unwrap();
        st.query_map([&cand_id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().collect::<rusqlite::Result<Vec<_>>>().unwrap()
    };
    // (The real clock's own tick may also write today's real brief while the jobs run.)
    let ours: Vec<_> = rows.iter().filter(|r| r.0 == "2035-12-22").collect();
    assert_eq!(ours, vec![&("2035-12-22".to_string(), "morning".to_string())]);
    assert_eq!(hq_brief::tick(&t.state, at(18, 0)).await.unwrap(), 0, "once a day");
    // The next morning again; a teammate who turned it on at 6:30 gets theirs too.
    let staff = t.as_role(Role::Staff);
    let (st, _) = staff.patch("/api/brief/prefs", json!({ "on": true, "at": "6:30" })).await;
    assert_eq!(st, 200);
    let (st, _) = staff.patch("/api/brief/prefs", json!({ "at": "half past" })).await;
    assert_eq!(st, 422);
    assert_eq!(hq_brief::tick(&t.state, at(13, 29) + hq_core::chrono::Duration::days(1)).await.unwrap(), 0);
    assert_eq!(hq_brief::tick(&t.state, at(13, 30) + hq_core::chrono::Duration::days(1)).await.unwrap(), 1);
    assert_eq!(hq_brief::tick(&t.state, at(14, 0) + hq_core::chrono::Duration::days(1)).await.unwrap(), 2);
    // Switched off: none.
    t.as_role(Role::Candidate).patch("/api/brief/prefs", json!({ "on": false })).await;
    assert_eq!(hq_brief::tick(&t.state, at(14, 0) + hq_core::chrono::Duration::days(2)).await.unwrap(), 1);
}

#[tokio::test]
async fn checks_count_as_money_raised_in_the_brief() {
    let t = app().await;
    let today = hq_core::chrono::NaiveDate::from_ymd_opt(2035, 12, 22).unwrap();
    // 7 AM in Denver; the check was typed in an hour before.
    let now = Utc.with_ymd_and_hms(2035, 12, 22, 14, 0, 0).unwrap();
    t.conn()
        .execute(
            "INSERT INTO fin_transactions (id, date, direction, amount_cents, payee, contributor_type, created_at, updated_at)
             VALUES ('chk1', '2035-12-22', 'in', 25000, 'Sample Giver', 'individual', '2035-12-22T13:00:00Z', '2035-12-22T13:00:00Z')",
            [],
        )
        .unwrap();
    let cand = t.user(Role::Candidate).clone();
    let text = hq_brief::facts::gather(&t.state, &cand, today, now).await.unwrap().text();
    assert!(text.contains("Since 5 PM yesterday: $250 from 1 gift."), "{text}");
    assert!(text.contains("$250") && !text.contains("Sample Giver"), "{text}");
}
