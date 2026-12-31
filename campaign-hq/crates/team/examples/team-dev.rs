//! `HQ_PORT=4310 HQ_DEMO=1 cargo run -p hq-team --example team-dev` serves the kernel, this module and web/.
//!
//! With `HQ_DEMO=1` it also fills the team screens with made-up records for "Jane Doe for State Senate" (chat,
//! tasks, approvals, activity, an invite), once, a moment after the five sample people exist. This sample data lives
//! here, not in `crates/demo`, so the real app never gets it.

use hq_core::approvals::NewApproval;
use hq_core::prelude::*;

fn main() {
    let demo = std::env::var("HQ_DEMO").map(|v| v.trim() == "1").unwrap_or(false);
    let module = hq_team::module().start(move |state| {
        Box::pin(async move {
            if demo {
                tokio::spawn(async move {
                    for _ in 0..100 {
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        let n: i64 = state
                            .db
                            .call(|c| db::one(c, "SELECT COUNT(*) FROM users", []))
                            .await
                            .unwrap_or(0);
                        if n >= 5 {
                            if let Err(e) = seed(&state).await {
                                eprintln!("team sample data: {}", e.reason());
                            }
                            break;
                        }
                    }
                });
            }
            Ok(())
        })
    });
    // Finance (and the Schedule it writes to) too: Settings, Campaign reads and saves the compliance rules there.
    // Slack too: the chat lists its channels.
    hq_devkit::serve(vec![module, hq_finance::module(), hq_schedule::module(), hq_slack::module()]);
}

fn ago(minutes: i64) -> String {
    time::fmt(time::now_utc() - chrono::Duration::minutes(minutes))
}

fn day(offset: i64) -> String {
    (chrono::Utc::now().date_naive() + chrono::Duration::days(offset))
        .format("%Y-%m-%d")
        .to_string()
}

async fn seed(state: &AppState) -> Result<()> {
    let already: i64 = state
        .db
        // Its own marker, not "any chat": the shared sample data is added at about the same moment and may come first.
        .call(|c| db::one(c, "SELECT COUNT(*) FROM tasks WHERE title = 'Book the hall for the January kickoff'", []))
        .await?;
    if already > 0 {
        return Ok(());
    }
    let people: Vec<(String, String)> = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT role, id FROM users")?;
            let v = st
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(v)
        })
        .await?;
    let id = |role: &str| {
        people
            .iter()
            .find(|(r, _)| r == role)
            .map(|(_, i)| i.clone())
            .unwrap_or_default()
    };
    let (owner, admin, staff, cand) = (id("owner"), id("admin"), id("staff"), id("candidate"));
    let dm = hq_team::chat::dm_room(&staff, &cand);
    let chat: Vec<(String, String, &str, i64)> = vec![
        ("general".to_string(), owner.clone(), "Good morning team. Big week: the year-end match runs through Thursday.", 300),
        ("general".to_string(), admin.clone(), "Call time list for today is up. 22 names, top 8 are past givers over $250.", 240),
        ("general".to_string(), cand.clone(), "Thank you all. I can do call time from 2 to 4. Who is with me?", 200),
        ("general".to_string(), staff.clone(), "I am! I will bring the sheet and the coffee.", 190),
        ("general".to_string(), owner.clone(), "@Jane the mailer proof is in. Can you look tonight? It is in Approvals.", 60),
        ("general".to_string(), admin.clone(), "Instagram story replies are up a lot since the town hall clip.", 25),
        (dm.clone(), staff.clone(), "Jane, the Rotary club asked if you can speak on the 9th. I put it in Requests.", 120),
        (dm.clone(), cand.clone(), "Yes if it is in the evening. Thank you Casey!", 110),
        ("thread:flow:flw_sample_match".to_string(), staff.clone(), "Should the match flow mention the deadline in the first message?", 90),
        ("thread:flow:flw_sample_match".to_string(), owner.clone(), "Yes, and say midnight Eastern so nobody is confused.", 80),
    ];
    let tasks: Vec<(&str, &str, Option<String>, Option<String>, i64, Option<(&str, &str)>)> = vec![
        ("Proof the year-end mailer", "todo", Some(cand.clone()), Some(day(1)), 2, None),
        ("Order 500 yard signs", "doing", Some(staff.clone()), Some(day(3)), 1, None),
        ("Write thank-you notes to the top 20 donors", "todo", Some(staff.clone()), Some(day(-1)), 1, None),
        ("Book the hall for the January kickoff", "todo", Some(admin.clone()), Some(day(9)), 0, None),
        ("Check the match flow copy", "doing", Some(owner.clone()), Some(day(0)), 1, Some(("flow", "flw_sample_match"))),
        ("Draft the debate prep memo", "todo", None, None, 0, None),
        ("Send the volunteer schedule", "done", Some(staff.clone()), Some(day(-2)), 0, None),
    ];
    let (o, a, s, c) = (owner.clone(), admin.clone(), staff.clone(), cand.clone());
    state
        .db
        .tx(move |tx| {
            for (i, (room, user, body, mins)) in chat.iter().enumerate() {
                let mentions = if body.contains("@Jane") { format!("[\"{c}\"]") } else { "[]".into() };
                tx.execute(
                    "INSERT INTO chat_messages (id, room, user_id, body, mentions_json, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![ids::new_id("msg"), room, user, body, mentions, ago(*mins - i as i64 % 2)],
                )?;
            }
            tx.execute(
                "INSERT INTO team_threads (room, title, href, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params!["thread:flow:flw_sample_match", "Year-end match flow", "/automations/flows/flw_sample_match", s, ago(90)],
            )?;
            for (i, (title, status, who, due, prio, r)) in tasks.iter().enumerate() {
                tx.execute(
                    "INSERT INTO tasks (id, title, status, assignee_id, due_date, priority, ref_type, ref_id, sort, created_by,
                       created_at, updated_at, done_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?12)",
                    params![
                        ids::new_id("tsk"), title, status, who, due, prio, r.map(|x| x.0), r.map(|x| x.1), i as f64, o,
                        ago(600 - i as i64 * 30), (*status == "done").then(|| ago(100))
                    ],
                )?;
            }
            let _ = (&a, &c);
            Ok(())
        })
        .await?;
    hq_core::approvals::request(
        state,
        NewApproval {
            kind: "broadcast".into(),
            title: "Year-end match message to 1,240 supporters".into(),
            summary: Some("Goes out Thursday at 10 am to everyone who messaged us this month.".into()),
            preview: json!({
                "text": "Hi {{first_name}}! Every gift to Jane's campaign is matched until midnight Thursday. Can you chip in $25?",
                "fields": [{ "label": "Who gets it", "value": "1,240 people" }, { "label": "When", "value": "Thursday at 10 am" }]
            }),
            requested_by: Some(staff.clone()),
            for_role: Some(Role::Candidate),
            ..Default::default()
        },
    )
    .await?;
    hq_core::approvals::request(
        state,
        NewApproval {
            kind: "schedule_request".into(),
            title: "Speak at the Rotary club dinner".into(),
            summary: Some("Tuesday the 9th, 7 pm, Riverside Inn. About 60 local business owners.".into()),
            preview: json!({ "fields": [
                { "label": "When", "value": "Tuesday, 7:00 to 8:30 pm" },
                { "label": "Where", "value": "Riverside Inn, Main Street" },
                { "label": "Asked by", "value": "Rotary club president" }
            ] }),
            requested_by: Some(staff.clone()),
            for_role: Some(Role::Candidate),
            ..Default::default()
        },
    )
    .await?;
    hq_core::approvals::request(
        state,
        NewApproval {
            kind: "expense".into(),
            title: "Pay $1,850 for the January mailer printing".into(),
            summary: Some("Printer quote for 6,000 postcards.".into()),
            preview: json!({ "amount_cents": 185000, "fields": [{ "label": "Vendor", "value": "Main Street Print" }] }),
            requested_by: Some(admin.clone()),
            for_role: Some(Role::Admin),
            ..Default::default()
        },
    )
    .await?;
    let (o2, cfg) = (owner.clone(), state.cfg.clone());
    state
        .db
        .call(move |c| {
            hq_core::auth::create_invite(c, &cfg, "sam.volunteer@example.org", Some("Sam Park"), Role::Staff, Some(&o2))?;
            Ok(())
        })
        .await?;
    for (who, kind, text) in [
        ("", "actblue.sync.done", "ActBlue sent 14 new gifts"),
        ("admin", "finance.expense.added", "Riley added a $240 expense for yard signs"),
        ("staff", "schedule.event.added", "Casey added Call time to the schedule"),
        ("owner", "flows.flow.published", "Morgan published the Year-end match flow"),
    ] {
        let uid = id(who);
        let actor = state
            .db
            .call(move |c| hq_core::auth::get_user(c, &uid))
            .await?;
        audit::log(state, actor.as_ref(), kind, text, None, json!({})).await?;
    }
    Ok(())
}
