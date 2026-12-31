//! The team: chat history (the general room, direct messages and threads on things), tasks, approvals waiting for a
//! yes plus decided ones, the activity feed and notifications.

use hq_core::chrono::{DateTime, Duration as CDuration, Timelike, Utc};
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;

use crate::util::*;
use crate::Ctx;

const GENERAL: &[(usize, &str)] = &[
    // (who: 0 owner, 1 admin, 2 staff, 3 candidate, 4 field, 5 digital)
    (0, "Morning all. Big week: deadline push starts Wednesday."),
    (1, "Call time is booked Monday, Wednesday and Thursday. Jane, sheets are in Fundraising."),
    (3, "Thank you Riley. I'll be at the office by 9:45."),
    (4, "Saturday canvass: 22 signed up so far. Could use two more drivers."),
    (5, "The PLAN reel is at 41K views. Comment-to-DM sent the plan to everyone who asked."),
    (2, "I can drive Saturday."),
    (0, "Great work on the reel, Jordan."),
    (1, "Reminder: receipts for anything you bought this week go to me by Friday."),
    (4, "Door hanger QR scans are up again, 9 this week."),
    (5, "Drafted the year-end match broadcast. It's waiting for Jane's yes in Approvals."),
    (3, "I'll look tonight. Can we mention the matching group by name?"),
    (5, "Only if they say yes. I'll ask."),
    (2, "Garden club wants Jane to talk about the marshes. Put it in as a request."),
    (1, "We're $4,200 from the month's goal with 10 days to go."),
    (0, "Let's do a texting push Thursday and a DM nudge Friday."),
    (4, "Phone bank tonight has 8 callers. Pizza ordered."),
    (5, "Inbox is clear except two questions about the bridge project. Flagged for Jane."),
    (3, "I'll answer those myself tomorrow."),
    (2, "Forum prep notes are in the briefing for Sunday."),
    (1, "Printer bill is due in two weeks. I've added it to Finance."),
    (0, "Anyone seen the extra yard signs? We have 14 requests waiting."),
    (4, "Twenty in the back room. Avery will run them out Saturday afternoon."),
    (5, "New volunteer sign-ups from Instagram this week: 11."),
    (3, "Thank you, everyone. Proud of this team."),
];

const DMS: &[(usize, usize, &[(bool, &str)])] = &[
    (0, 1, &[(true, "Can you send me the month's numbers before Monday?"), (false, "Yes, by Sunday night."), (true, "Thanks!")]),
    (3, 1, &[(true, "Who should I call first today?"), (false, "Start with the three past hosts at the top of the sheet."), (true, "Got it.")]),
    (5, 3, &[(true, "Two DMs asking about the bridge. Want to answer them?"), (false, "Yes, I'll do it after call time."), (true, "They're assigned to you in the inbox.")]),
    (4, 2, &[(true, "Can you bring the clipboards Saturday?"), (false, "Sure, I'll grab them Friday.")]),
];

const TASKS: &[(&str, usize, i64, &str, i64)] = &[
    // (title, assignee, due in days, status, priority)
    ("Send thank-you notes to last week's hosts", 3, 2, "todo", 1),
    ("Finish the Q4 filing draft", 1, 12, "doing", 2),
    ("Book a venue for the session kickoff reception", 1, 9, "todo", 1),
    ("Order 200 more door hangers", 4, 5, "todo", 1),
    ("Write the year-end email series", 5, 3, "doing", 2),
    ("Update the approved answer about the bridge project", 5, 4, "todo", 0),
    ("Recruit two drivers for Saturday", 4, 3, "todo", 1),
    ("Call back the garden club about dates", 2, 1, "todo", 0),
    ("Prep forum debate notes", 2, 6, "doing", 2),
    ("Upload receipts from the Durham event", 1, -2, "todo", 1),
    ("Reconcile the debit card for November", 1, -1, "todo", 2),
    ("Schedule a photo shoot for the mailer", 5, 15, "todo", 0),
    ("Plan the winter brunch run of show", 1, 20, "todo", 1),
    ("Confirm the radio interview time", 2, 7, "todo", 0),
    ("Train new phone bank volunteers", 4, 4, "todo", 1),
    ("Proof the end-of-year mailer", 3, 8, "todo", 1),
    ("Set up the January canvass turf", 4, 25, "todo", 0),
    ("Refresh the ice breaker questions", 5, -6, "done", 0),
    ("Finish the volunteer welcome sequence", 5, -20, "done", 1),
    ("File the October report", 1, -60, "done", 2),
    ("Print yard signs, second batch", 4, -30, "done", 1),
    ("Thank-you calls to monthly donors", 3, -12, "done", 1),
    ("Move the office internet to the cheaper plan", 0, -40, "done", 0),
];

const ACTIVITY: &[(&str, &str, usize)] = &[
    ("fundraising.call_sheet.created", "made a call sheet for the week", 1),
    ("finance.expense.added", "added an expense: Shoreline Print Co., door hangers", 1),
    ("automation.flow.published", "published the flow \"Comment PLAN for the plan\"", 5),
    ("automation.broadcast.sent", "sent the broadcast \"Town hall invite for PLAN commenters\"", 5),
    ("inbox.contact.assigned", "assigned a conversation to Casey", 5),
    ("schedule.event.added", "added Saturday's canvass to the schedule", 4),
    ("schedule.request.made", "asked to add the Shoreline Rotary lunch", 2),
    ("team.task.done", "finished \"Refresh the ice breaker questions\"", 5),
    ("finance.budget.changed", "changed December's digital ads budget", 1),
    ("fundraising.goal.changed", "updated the year-end goal", 0),
    ("inbox.answer.added", "added an approved answer about property taxes", 5),
    ("schedule.briefing.updated", "wrote the briefing for Sunday's forum", 2),
    ("fundraising.import.done", "ActBlue gifts came in", 0),
    ("team.invite.sent", "invited a new teammate", 0),
];

/// The moment `by` before `now`, counted in waking hours only (9 in the morning to 7 at night, campaign time), so sample
/// chat is never stamped in the middle of the night. Keeps the order of the lines and never lands after `now`.
fn earlier(now: DateTime<Utc>, tz: Tz, by: CDuration) -> DateTime<Utc> {
    const DAY: i64 = 10 * 3600;
    let local = now.with_timezone(&tz);
    let since_nine = (i64::from(local.time().num_seconds_from_midnight()) - 9 * 3600).clamp(0, DAY - 60);
    // Before nine nothing has happened yet today: count from the end of yesterday.
    let today = if local.hour() < 9 { -DAY } else { 0 };
    let start = if local.hour() < 9 { DAY - 60 } else { since_nine };
    let at = today + start - by.num_seconds() * 10 / 24;
    let day = local.date_naive() + days(at.div_euclid(DAY));
    let s = at.rem_euclid(DAY) as u32;
    at_local(day, 9 + s / 3600, s % 3600 / 60, tz).min(now)
}

/// A talk that would run into the evening goes on the next morning.
fn goes_on(at: DateTime<Utc>, tz: Tz) -> DateTime<Utc> {
    let local = at.with_timezone(&tz);
    if local.hour() < 20 {
        return at;
    }
    at_local(local.date_naive() + days(1), 9, local.minute(), tz)
}

pub(crate) fn seed(tx: &Transaction, cx: &mut Ctx) -> Result<()> {
    let mut rng = Rng::new(0x7EA4);
    let p = &cx.people;
    let who = [&p.owner, &p.admin, &p.staff, &p.candidate, &p.field, &p.digital];
    let mut chats = 0usize;
    let mut tasks = 0usize;
    let mut approvals = 0usize;

    // The general room: the lines above, repeated over four weeks with small changes, newest last.
    let rounds = 5;
    let total = GENERAL.len() * rounds;
    for i in 0..total {
        let (w, line) = GENERAL[i % GENERAL.len()];
        let back = (total - i) as i64;
        let at = earlier(cx.now, cx.tz, hours(back * 6)) + mins(rng.range(0, 50));
        let at = at.min(earlier(cx.now, cx.tz, mins(0)));
        let mentions: Vec<String> = if line.contains("Jane") && w != 3 { vec![p.candidate.id.clone()] } else { vec![] };
        let round = i / GENERAL.len();
        let body = if round + 1 == rounds { line.to_string() } else { vary(line, round) };
        ins(
            tx,
            "chat_messages",
            &[
                ("id", &sid(&mut rng, "cht", at)),
                ("room", &"general"),
                ("user_id", &who[w].id),
                ("body", &body),
                ("mentions_json", &js(&json!(mentions))),
                ("at", &ts(at)),
            ],
        )?;
        chats += 1;
    }
    // A system line now and then.
    for k in 0..4 {
        let at = earlier(cx.now, cx.tz, days(k * 7 + 2));
        ins(
            tx,
            "chat_messages",
            &[
                ("id", &sid(&mut rng, "cht", at)),
                ("room", &"general"),
                ("body", &"Weekly summary is ready in Home."),
                ("at", &ts(at)),
            ],
        )?;
        chats += 1;
    }
    // Direct messages.
    for (a, b, lines) in DMS {
        let (ia, ib) = (&who[*a].id, &who[*b].id);
        let room = if ia < ib { format!("dm:{ia}:{ib}") } else { format!("dm:{ib}:{ia}") };
        let mut at = earlier(cx.now, cx.tz, hours(rng.range(3, 60)));
        for (from_a, line) in lines.iter() {
            at = goes_on(at + mins(rng.range(2, 40)), cx.tz);
            let at2 = at.min(earlier(cx.now, cx.tz, mins(0)));
            ins(
                tx,
                "chat_messages",
                &[
                    ("id", &sid(&mut rng, "cht", at2)),
                    ("room", &room),
                    ("user_id", if *from_a { ia } else { ib }),
                    ("body", line),
                    ("at", &ts(at2)),
                ],
            )?;
            chats += 1;
        }
        tx.execute(
            "INSERT OR REPLACE INTO chat_reads (room, user_id, last_read_at) VALUES (?1, ?2, ?3)",
            params![room, ia, ts(at.min(cx.now))],
        )?;
    }
    // Threads on things: the year-end broadcast and the next fundraiser.
    let has_threads = has_table(tx, "team_threads")?;
    let mut threads: Vec<(String, String, String, Vec<(usize, &str)>)> = Vec::new();
    if let Some((bid, bname)) = cx.broadcasts.get(1) {
        threads.push((
            format!("thread:broadcast:{bid}"),
            bname.clone(),
            format!("/automations/broadcasts/{bid}"),
            vec![(5, "Draft is in. Card with a Double my gift button."), (0, "Can we send it at 7 pm instead of noon?"), (5, "Done, moved to 7."), (3, "Looks good. I'll approve it tonight.")],
        ));
    }
    if let Some((eid, etitle)) = cx.upcoming.first() {
        threads.push((
            format!("thread:event:{eid}"),
            etitle.clone(),
            format!("/schedule?event={eid}"),
            vec![(1, "Hosts confirmed 30 guests."), (4, "I'll bring the sign-in sheets."), (3, "Who's introducing me?"), (1, "The host. Notes are in the briefing.")],
        ));
    }
    for (room, title, href, lines) in &threads {
        let mut at = earlier(cx.now, cx.tz, hours(rng.range(10, 40)));
        if has_threads {
            ins(
                tx,
                "team_threads",
                &[("room", room), ("title", title), ("href", href), ("created_by", &who[lines[0].0].id), ("created_at", &ts(at))],
            )?;
        }
        for (w, line) in lines {
            at = goes_on(at + mins(rng.range(5, 90)), cx.tz);
            let at2 = at.min(earlier(cx.now, cx.tz, mins(0)));
            ins(
                tx,
                "chat_messages",
                &[("id", &sid(&mut rng, "cht", at2)), ("room", room), ("user_id", &who[*w].id), ("body", line), ("at", &ts(at2))],
            )?;
            chats += 1;
        }
    }
    // Who has read the general room: most people are caught up; the owner has a few unread.
    for (k, person) in who.iter().enumerate() {
        let read = if k == 0 { earlier(cx.now, cx.tz, hours(14)) } else { cx.now - mins(5 + k as i64 * 7) };
        tx.execute(
            "INSERT OR REPLACE INTO chat_reads (room, user_id, last_read_at) VALUES ('general', ?1, ?2)",
            params![person.id, ts(read)],
        )?;
    }

    // Tasks.
    for (i, (title, a, due, status, prio)) in TASKS.iter().enumerate() {
        let created = cx.now - days((due.abs() + 7).min(80));
        let done = (*status == "done").then(|| ts(cx.now + days(*due)));
        ins(
            tx,
            "tasks",
            &[
                ("id", &sid(&mut rng, "tsk", created)),
                ("title", title),
                ("status", status),
                ("assignee_id", &who[*a].id),
                ("due_date", &ds(cx.today + days(*due))),
                ("priority", prio),
                ("sort", &(i as f64)),
                ("created_by", &p.owner.id),
                ("created_at", &ts(created)),
                ("updated_at", &ts(created + days(1))),
                ("done_at", &done),
            ],
        )?;
        tasks += 1;
    }

    // Approvals waiting for a yes.
    let mut approval = |tx: &Transaction,
                        rng: &mut Rng,
                        kind: &str,
                        title: String,
                        summary: String,
                        preview: Value,
                        rf: Option<(&str, String)>,
                        by: &str,
                        at: hq_core::chrono::DateTime<hq_core::chrono::Utc>,
                        for_role: Option<&str>,
                        decided: Option<(&str, &str, &str)>,
                        jobs: Option<(&str, &str, Value)>|
     -> Result<String> {
        let id = sid(rng, "apr", at);
        let (status, dby, note) = decided.map(|(s, b, n)| (s, Some(b.to_string()), Some(n.to_string()))).unwrap_or(("pending", None, None));
        ins(
            tx,
            "approvals",
            &[
                ("id", &id),
                ("kind", &kind),
                ("title", &title),
                ("summary", &summary),
                ("preview_json", &js(&preview)),
                ("ref_type", &rf.as_ref().map(|r| r.0)),
                ("ref_id", &rf.as_ref().map(|r| r.1.clone())),
                ("requested_by", &by),
                ("requested_at", &ts(at)),
                ("for_role", &for_role),
                ("status", &status),
                ("decided_by", &dby),
                ("decided_at", &dby.as_ref().map(|_| ts(at + hours(5)))),
                ("note", &note),
                ("on_approve_job", &jobs.as_ref().map(|j| j.0)),
                ("on_decline_job", &jobs.as_ref().map(|j| j.1)),
                ("job_payload", &jobs.as_ref().map(|j| js(&j.2))),
            ],
        )?;
        approvals += 1;
        Ok(id)
    };
    if let Some((bid, bname)) = cx.broadcasts.get(1).cloned() {
        let id = approval(
            tx,
            &mut rng,
            "broadcast",
            format!("Send the broadcast: {bname}"),
            "Jordan wants to send a DM to past donors who can be messaged now, tomorrow at noon.".into(),
            json!({ "broadcast_id": bid, "name": bname, "route": format!("/automations/broadcasts/{bid}"), "text": "Every gift doubled until December 31" }),
            Some(("broadcast", bid.clone())),
            &p.digital.id,
            cx.now - hours(20),
            Some("candidate"),
            None,
            Some(("broadcasts.approved", "broadcasts.declined", json!({ "id": bid }))),
        )?;
        tx.execute("UPDATE bc_broadcasts SET approval_id = ?1 WHERE id = ?2", params![id, bid])?;
    }
    let has_apr = has_col(tx, "sch_events", "approval_id")?;
    for (k, (eid, title, when)) in cx.requests.clone().iter().enumerate() {
        // The teammate who asked on the Requests page is the one the approval names.
        let asked: Option<String> = tx.query_row("SELECT requested_by FROM sch_events WHERE id = ?1", [eid], |r| r.get(0)).optional()?.flatten();
        let by = asked.unwrap_or_else(|| [&p.staff.id, &p.field.id, &p.digital.id][k % 3].clone());
        let id = approval(
            tx,
            &mut rng,
            "schedule_request",
            format!("Add to the schedule: {title}"),
            format!("{title} on {when}"),
            json!({ "event_id": eid, "title": title, "when": when, "route": "/schedule/requests" }),
            Some(("event", eid.clone())),
            &by,
            cx.now - hours(6 + 9 * k as i64),
            None,
            None,
            Some(("schedule.request.approve", "schedule.request.decline", json!({ "event_id": eid }))),
        )?;
        if has_apr {
            tx.execute("UPDATE sch_events SET approval_id = ?1 WHERE id = ?2", params![id, eid])?;
        }
    }
    approval(
        tx,
        &mut rng,
        "expense",
        "Approve an expense: lawn signs, $1,840".into(),
        "Avery wants to order 400 more lawn signs from Shoreline Print Co.".into(),
        json!({ "amount_cents": 184_000, "vendor": "Shoreline Print Co.", "route": "/finance/ledger" }),
        None,
        &p.field.id,
        cx.now - hours(30),
        Some("admin"),
        None,
        None,
    )?;
    approval(
        tx,
        &mut rng,
        "answer",
        "New approved answer: the bridge project".into(),
        "Jordan wrote an answer the assistant could give about the new bridge project.".into(),
        json!({ "question": "What does Jane think about the new bridge project?", "answer": "Jane wants to hear from neighbors first and will hold a listening session in January.", "route": "/automations/answers" }),
        None,
        &p.digital.id,
        cx.now - hours(9),
        Some("candidate"),
        None,
        None,
    )?;
    // Decided ones, for the history.
    let history = [
        ("broadcast", "Send the broadcast: Town hall invite for PLAN commenters", "approved", "Looks great."),
        ("expense", "Approve an expense: poll, $8,500", "approved", "Yes, go ahead."),
        ("schedule_request", "Add to the schedule: Chamber of commerce breakfast", "approved", ""),
        ("schedule_request", "Add to the schedule: Bowling league fundraiser", "declined", "That night is family time."),
        ("flow_publish", "Publish the flow: Donate keyword", "approved", ""),
        ("answer", "New approved answer: property taxes", "approved", "Fine as written."),
    ];
    for (k, (kind, title, status, note)) in history.iter().enumerate() {
        let at = cx.now - days(4 + k as i64 * 5);
        approval(
            tx,
            &mut rng,
            kind,
            title.to_string(),
            String::new(),
            json!({}),
            None,
            &p.digital.id,
            at,
            None,
            Some((status, &p.candidate.id, note)),
            None,
        )?;
    }

    // Activity over the last two months.
    for k in 0..130i64 {
        let (kind, summary, w) = ACTIVITY[(k as usize * 7 + 3) % ACTIVITY.len()];
        let at = cx.now - hours(k * 11 + rng.range(0, 9));
        let person = who[w];
        ins(
            tx,
            "activity",
            &[
                ("id", &sid(&mut rng, "act", at)),
                ("at", &ts(at)),
                ("actor_id", &person.id),
                ("actor_name", &person.name),
                ("kind", &kind),
                ("summary", &format!("{} {summary}", person.first())),
            ],
        )?;
    }

    // Notifications: everyone's and a few for the owner; older ones read.
    let notes: &[(&str, &str, &str, &str, &str)] = &[
        ("money", "New gift: $250 from a past host", "Through the end-of-year toast page.", "/fundraising/donors", "mint"),
        ("approval", "Waiting for Jane: Year-end match broadcast", "Jordan asked for a yes.", "/team/approvals", "butter"),
        ("inbox", "3 conversations need a person", "Questions the assistant could not answer.", "/inbox", "peach"),
        ("schedule", "New request: Shoreline Rotary lunch", "Casey asked to add it.", "/schedule/requests", "lavender"),
        ("automation", "Comment PLAN for the plan: 40 new people", "From the cost-of-living reel.", "/automations/growth", "sky"),
        ("money", "Monthly gifts charged: 92 donors", "Recurring pledges for this month.", "/fundraising/recurring", "mint"),
        ("team", "Riley mentioned you in Team chat", "\"We're $4,200 from the month's goal\"", "/team", "sky"),
        ("problem", "A bill is due in two weeks", "Shoreline Print Co., $2,350.", "/finance/ledger", "rose"),
        ("schedule", "Briefing ready: Sunday forum", "Casey finished the notes.", "/schedule", "lavender"),
        ("system", "ActBlue gifts imported", "41 new gifts today.", "/fundraising/data", "sky"),
    ];
    for round in 0..3i64 {
        for (k, (kind, title, body, route, tone)) in notes.iter().enumerate() {
            let at = cx.now - hours(round * 70 + k as i64 * 5 + 1);
            let id = sid(&mut rng, "ntf", at);
            let user = (k % 3 == 1).then(|| p.owner.id.clone());
            ins(
                tx,
                "notifications",
                &[
                    ("id", &id),
                    ("at", &ts(at)),
                    ("user_id", &user),
                    ("kind", kind),
                    ("title", title),
                    ("body", body),
                    ("route", route),
                    ("tone", tone),
                ],
            )?;
            if round > 0 {
                for person in [&p.owner, &p.admin] {
                    tx.execute(
                        "INSERT OR IGNORE INTO notification_reads (notification_id, user_id, read_at) VALUES (?1, ?2, ?3)",
                        params![id, person.id, ts(at + hours(2))],
                    )?;
                }
            }
        }
    }

    cx.report.chat_messages = chats;
    cx.report.tasks += tasks;
    cx.report.approvals = approvals;
    cx.report.people = 7;
    Ok(())
}

/// Older copies of the general room's lines, so a month of chat does not read word for word the same.
fn vary(line: &str, round: usize) -> String {
    match round % 4 {
        0 => line.replace("this week", "last week").replace("Saturday", "Sunday"),
        1 => line.replace("22", "18").replace("Wednesday", "Tuesday"),
        2 => line.replace("41K", "12K").replace("$4,200", "$6,900"),
        _ => line.replace("8 callers", "11 callers").replace("11", "7"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn talk_stays_in_the_daytime_at_any_hour() {
        let tz = hq_core::chrono_tz::America::Denver;
        for h in 0..48 {
            let mut at = earlier(DateTime::from_timestamp(1_798_700_000 + h * 1800, 0).unwrap(), tz, hours(30));
            for _ in 0..12 {
                let next = goes_on(at + mins(37), tz);
                assert!(next > at && (9..20).contains(&next.with_timezone(&tz).hour()), "{next}");
                at = next;
            }
        }
    }
}
