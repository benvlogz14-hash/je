//! What a morning brief is written from: facts the app counts itself, for one person, cut to what their role may see.
//! Money only with "see money", donor names only with "see donors", and email only from that person's own mailbox.

use hq_core::chrono::{Duration as CDuration, NaiveDate, NaiveTime};
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;

/// The sections of a brief, in order.
pub const SECTIONS: &[&str] = &["Schedule", "People to get back to", "Money", "To-dos", "Heads-up"];

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Section {
    pub title: String,
    pub lines: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Facts {
    pub first_name: String,
    pub date: String,
    pub day_label: String,
    pub sections: Vec<Section>,
}

impl Facts {
    /// Everything as text lines, which is also what Claude is given.
    pub fn text(&self) -> String {
        let mut s = format!("Today is {}.\n", self.day_label);
        for sec in &self.sections {
            s.push_str(&format!("{}:\n", sec.title));
            for l in &sec.lines {
                s.push_str(&format!("- {l}\n"));
            }
        }
        s
    }
}

fn hm(t: NaiveTime) -> String {
    let s = t.format("%-I:%M %p").to_string();
    s.replace(":00 ", " ")
}

fn local_time(utc: &str, tz: Tz) -> Option<NaiveTime> {
    time::parse(utc).map(|d| d.with_timezone(&tz).time())
}

fn may_see_private(user: &User) -> bool {
    matches!(user.role, Role::Owner | Role::Admin | Role::Candidate)
}

fn plural(n: i64, one: &str, many: &str) -> String {
    if n == 1 { format!("1 {one}") } else { format!("{n} {many}") }
}

fn table_exists(c: &Connection, name: &str) -> Result<bool> {
    Ok(c.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1", [name], |r| r.get::<_, i64>(0))? > 0)
}

/// Gathers the facts for `user`'s brief on `today` (a campaign date), as of `now`.
pub async fn gather(state: &AppState, user: &User, today: NaiveDate, now: hq_core::chrono::DateTime<hq_core::chrono::Utc>) -> Result<Facts> {
    let tz = time::tz(state);
    let campaign = Campaign::load(state).await?;
    let first = user.first_name().to_string();
    let money_ok = user.can(Perm::ViewMoney);
    let names_ok = user.can(Perm::ViewDonors);
    let inbox_ok = user.can(Perm::ViewInbox);
    let private_ok = may_see_private(user);
    let t = today.to_string();
    let tomorrow = (today + CDuration::days(1)).to_string();
    let week_end = (today + CDuration::days(6)).to_string();
    let yesterday = (today - CDuration::days(1)).to_string();
    let overnight_from = time::fmt(time::local_to_utc(today - CDuration::days(1), NaiveTime::from_hms_opt(17, 0, 0).unwrap(), tz));
    let now_s = time::fmt(now);
    let uid = user.id.clone();
    let goal_cents = campaign.goal_cents;

    struct Raw {
        today_events: Vec<(String, i64, String, String, Option<String>, i64)>,
        tomorrow_early: Vec<(String, String, i64)>,
        overnight: (i64, i64),
        total: i64,
        goal: Option<(String, i64, i64)>,
        pledges: Vec<(String, i64, String)>,
        todos: Vec<(String, Option<String>)>,
        announcements: Vec<(String, String)>,
        call: Option<(String, i64, Vec<String>)>,
        knocks: Option<(i64, i64)>,
    }
    let (t_out, tomorrow_out) = (t.clone(), tomorrow.clone());
    let raw = state
        .db
        .call(move |c| {
            let ev = |sql: &str, p: &[&dyn rusqlite::ToSql]| -> Result<Vec<(String, i64, String, String, Option<String>, i64)>> {
                let mut st = c.prepare(sql)?;
                let v = st
                    .query_map(p, |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(v)
            };
            // Events put on the schedule from a pledge or a conversation name the person: someone who may not see
            // donors (or the inbox) gets plain words instead.
            let pushed = c
                .query_row("SELECT COUNT(*) FROM pragma_table_info('sch_events') WHERE name = 'ref_type'", [], |r| r.get::<_, i64>(0))
                .unwrap_or(0)
                > 0;
            let title = if pushed {
                format!(
                    "CASE WHEN ref_type IN ('pledge', 'call_item') AND {d} = 0 THEN 'Call a donor'
                          WHEN ref_type = 'conversation' AND {i} = 0 THEN 'Follow up with a supporter' ELSE title END",
                    d = names_ok as i64,
                    i = inbox_ok as i64
                )
            } else {
                "title".to_string()
            };
            let today_events = ev(
                &format!(
                    "SELECT {title}, all_day, start_at, end_at, location, private FROM sch_events
                     WHERE deleted_at IS NULL AND status IN ('confirmed', 'tentative') AND start_date <= ?1 AND end_date >= ?1
                     ORDER BY all_day DESC, start_at ASC LIMIT 12"
                ),
                &[&t],
            )?;
            let tomorrow_early: Vec<(String, String, i64)> = ev(
                &format!(
                    "SELECT {title}, all_day, start_at, end_at, location, private FROM sch_events
                     WHERE deleted_at IS NULL AND status IN ('confirmed', 'tentative') AND start_date = ?1 AND all_day = 0
                     ORDER BY start_at ASC LIMIT 6"
                ),
                &[&tomorrow],
            )?
            .into_iter()
            .map(|e| (e.0, e.2, e.5))
            .collect();
            let overnight: (i64, i64) = c.query_row(
                "SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0), COUNT(*) FROM ab_contributions
                 WHERE paid_at >= ?1 AND paid_at <= ?2 AND status != 'refunded'",
                params![overnight_from, now_s],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let total: i64 = c.query_row(
                "SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0) FROM ab_contributions WHERE status != 'refunded'",
                [],
                |r| r.get(0),
            )?;
            // A money goal running today (without a refcode or form filter), else the campaign's overall goal.
            let g: Option<(String, i64, String)> = c
                .query_row(
                    "SELECT name, target, start_date FROM fr_goals WHERE kind = 'amount' AND start_date <= ?1 AND end_date >= ?1
                       AND COALESCE(refcode, '') = '' AND COALESCE(form_name, '') = ''
                     ORDER BY pinned DESC, end_date ASC LIMIT 1",
                    [&t],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let goal = match g {
                Some((name, target, start)) => {
                    let p: i64 = c.query_row(
                        "SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0) FROM ab_contributions
                         WHERE status != 'refunded' AND local_date >= ?1 AND local_date <= ?2",
                        params![start, t],
                        |r| r.get(0),
                    )?;
                    Some((name, target, p))
                }
                None if goal_cents > 0 => Some(("the campaign goal".to_string(), goal_cents, total)),
                None => None,
            };
            let mut st = c.prepare(
                "SELECT name, amount_cents, due_date FROM fr_pledges WHERE status = 'open' AND due_date IS NOT NULL AND due_date <= ?1
                 ORDER BY due_date ASC, amount_cents DESC LIMIT 6",
            )?;
            let pledges = st.query_map([&week_end], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            drop(st);
            let mut st = c.prepare(
                "SELECT title, due_date FROM tasks WHERE status != 'done' AND assignee_id = ?1
                 ORDER BY (due_date IS NULL), due_date ASC, priority DESC, sort ASC LIMIT 6",
            )?;
            let todos = st.query_map([&uid], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            drop(st);
            let since = time::fmt(now - CDuration::days(3));
            let mut st = c.prepare(
                "SELECT a.headline, COALESCE(u.name, 'Someone') FROM announcements a
                 JOIN announcement_recipients r ON r.announcement_id = a.id AND r.user_id = ?1
                 LEFT JOIN users u ON u.id = a.sent_by
                 WHERE a.withdrawn_at IS NULL AND r.read_at IS NULL AND a.sent_at >= ?2
                 ORDER BY a.sent_at DESC LIMIT 4",
            )?;
            let announcements = st.query_map(params![uid, since], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            drop(st);
            // The call-time list on deck: one tied to a block on today's schedule, else the newest with people left.
            let sheet: Option<(String, String)> = c
                .query_row(
                    "SELECT s.id, s.name FROM fr_call_sheets s
                     LEFT JOIN sch_events e ON e.id = s.event_id AND e.deleted_at IS NULL AND e.start_date = ?1
                     WHERE s.archived = 0 AND EXISTS (SELECT 1 FROM fr_call_items i WHERE i.sheet_id = s.id AND i.status = 'todo')
                     ORDER BY (e.id IS NULL), s.created_at DESC LIMIT 1",
                    [&t],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let call = match sheet {
                Some((id, name)) => {
                    let n: i64 = c.query_row("SELECT COUNT(*) FROM fr_call_items WHERE sheet_id = ?1 AND status = 'todo'", [&id], |r| r.get(0))?;
                    let mut st = c.prepare("SELECT name FROM fr_call_items WHERE sheet_id = ?1 AND status = 'todo' ORDER BY sort, name LIMIT 3")?;
                    let names = st.query_map([&id], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
                    Some((name, n, names))
                }
                None => None,
            };
            let knocks = if table_exists(c, "fld_knocks")? {
                Some(c.query_row(
                    "SELECT COUNT(*), COALESCE(SUM(result = 'talked'), 0) FROM fld_knocks WHERE local_date = ?1",
                    [&yesterday],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            } else {
                None
            };
            Ok(Raw { today_events, tomorrow_early, overnight, total, goal, pledges, todos, announcements, call, knocks })
        })
        .await?;

    let (t, tomorrow) = (t_out, tomorrow_out);
    let mut sections: Vec<Section> = Vec::new();

    // Schedule.
    let mut sched = Vec::new();
    for (title, all_day, start, end, loc, private) in &raw.today_events {
        let hidden = *private != 0 && !private_ok;
        let title = if hidden { "Private time".to_string() } else { title.clone() };
        let at = if *all_day != 0 {
            "All day".to_string()
        } else {
            match (local_time(start, tz), local_time(end, tz)) {
                (Some(a), Some(b)) => format!("{} to {}", hm(a), hm(b)),
                (Some(a), None) => hm(a),
                _ => "Today".into(),
            }
        };
        let place = loc.as_deref().filter(|l| !l.trim().is_empty() && !hidden).map(|l| format!(" at {l}")).unwrap_or_default();
        sched.push(format!("{at}: {title}{place}"));
    }
    if sched.is_empty() {
        sched.push("Nothing on the schedule today.".into());
    }
    let early: Vec<String> = raw
        .tomorrow_early
        .iter()
        .filter_map(|(title, start, private)| {
            let at = local_time(start, tz)?;
            if at >= NaiveTime::from_hms_opt(10, 0, 0).unwrap() {
                return None;
            }
            let title = if *private != 0 && !private_ok { "Private time".to_string() } else { title.clone() };
            Some(format!("Tomorrow, early: {} at {}", title, hm(at)))
        })
        .collect();
    sched.extend(early);
    sections.push(Section { title: "Schedule".into(), lines: sched });

    // Email: the person's own mailbox only.
    let mut people = Vec::new();
    if let Some(m) = hq_mail::facts_for(state, &user.id, 5).await? {
        if m["status"] == "error" {
            people.push("Your email stopped updating. Connect it again on the Email page.".into());
        }
        let un = m["unread"].as_i64().unwrap_or(0);
        let nr = m["needs_reply"].as_i64().unwrap_or(0);
        people.push(format!("Email: {} unread, {} marked as needing a reply.", un, plural(nr, "thread", "threads")));
        for th in m["threads"].as_array().cloned().unwrap_or_default() {
            let tag = if th["needs_reply"] == json!(true) { "needs a reply" } else { "unread" };
            people.push(format!("{}: {} ({tag})", th["from"].as_str().unwrap_or("Someone"), th["subject"].as_str().unwrap_or("")));
        }
    }
    if !people.is_empty() {
        sections.push(Section { title: "People to get back to".into(), lines: people });
    }

    // Money.
    if money_ok {
        let mut money = Vec::new();
        let (cents, gifts) = raw.overnight;
        money.push(if gifts > 0 {
            format!("Since 5 PM yesterday: {} from {}.", money::fmt_whole(cents), plural(gifts, "gift", "gifts"))
        } else {
            "No new gifts since 5 PM yesterday.".to_string()
        });
        if let Some((name, target, progress)) = &raw.goal {
            let pct = if *target > 0 { progress * 100 / target } else { 0 };
            money.push(format!("Toward {}: {} of {} ({}%).", name, money::fmt_whole(*progress), money::fmt_whole(*target), pct));
        } else if raw.total > 0 {
            money.push(format!("Raised so far: {}.", money::fmt_whole(raw.total)));
        }
        if !raw.pledges.is_empty() {
            if names_ok {
                for (name, cents, due) in &raw.pledges {
                    let when = if due < &t {
                        "past due".to_string()
                    } else if due == &t {
                        "due today".to_string()
                    } else {
                        format!("due {}", NaiveDate::parse_from_str(due, "%Y-%m-%d").map(|d| d.format("%A").to_string()).unwrap_or(due.clone()))
                    };
                    money.push(format!("Pledge from {}: {}, {when}.", name, money::fmt_whole(*cents)));
                }
            } else {
                let sum: i64 = raw.pledges.iter().map(|p| p.1).sum();
                money.push(format!("{} due this week, {} in all.", plural(raw.pledges.len() as i64, "pledge", "pledges"), money::fmt_whole(sum)));
            }
        }
        if let Some((sheet, n, names)) = &raw.call {
            if names_ok && !names.is_empty() {
                money.push(format!("Call time: {} left on \"{}\", starting with {}.", plural(*n, "person", "people"), sheet, names.join(", ")));
            } else {
                money.push(format!("Call time: {} left on \"{}\".", plural(*n, "person", "people"), sheet));
            }
        }
        sections.push(Section { title: "Money".into(), lines: money });
    }

    // To-dos.
    let mut todos = Vec::new();
    for (title, due) in &raw.todos {
        match due.as_deref() {
            Some(d) if d < t.as_str() => todos.push(format!("{title} (past due)")),
            Some(d) if d == t => todos.push(format!("{title} (due today)")),
            Some(d) if d == tomorrow => todos.push(format!("{title} (due tomorrow)")),
            _ => todos.push(title.clone()),
        }
    }
    if todos.is_empty() {
        todos.push("No open to-dos.".into());
    }
    sections.push(Section { title: "To-dos".into(), lines: todos });

    // Heads-up.
    let mut heads = Vec::new();
    for (h, by) in &raw.announcements {
        heads.push(format!("Announcement from {by}: {h}"));
    }
    if let Some((k, talked)) = raw.knocks {
        if k > 0 {
            heads.push(format!("Doors knocked yesterday: {k}, with {} talked to.", plural(talked, "person", "people")));
        }
    }
    if let Some(days) = campaign.days_to_election(today).filter(|d| *d >= 0) {
        heads.push(format!("{} until the election.", plural(days, "day", "days")));
    }
    if !heads.is_empty() {
        sections.push(Section { title: "Heads-up".into(), lines: heads });
    }

    Ok(Facts { first_name: first, date: t.clone(), day_label: today.format("%A, %B %-d").to_string(), sections })
}
