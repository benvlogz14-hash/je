//! `GET /api/home/search?q=`: one search across the app, grouped. Each group is only searched when the person may
//! see it: donors need ViewDonors, people and flows need ViewInbox, tasks need UseTeam. Private events are left out
//! for people who may not see their details.

use hq_core::prelude::*;

#[derive(Deserialize, Default)]
pub struct SearchQuery {
    #[serde(default)]
    pub q: String,
}

/// Per group.
const LIMIT: i64 = 6;

/// `LIKE` pattern for "contains", with `%`, `_` and `\` taken literally (used with `ESCAPE '\'`).
pub fn like(q: &str) -> String {
    let mut s = String::from("%");
    for ch in q.chars() {
        if matches!(ch, '%' | '_' | '\\') {
            s.push('\\');
        }
        s.push(ch);
    }
    s.push('%');
    s
}

struct PageDef {
    title: &'static str,
    href: &'static str,
    icon: &'static str,
    tone: &'static str,
    words: &'static str,
    perm: Option<Perm>,
}

const PAGES: &[PageDef] = &[
    PageDef { title: "Home", href: "/", icon: "house", tone: "sky", words: "today overview start dashboard", perm: None },
    PageDef { title: "Welcome tour", href: "/welcome", icon: "sparkles", tone: "sky", words: "tour help introduction how it works guide", perm: None },
    PageDef { title: "Analytics", href: "/analytics", icon: "chart-line", tone: "sky", words: "numbers charts reports results stats week month quarter year", perm: Some(Perm::ViewMoney) },
    PageDef { title: "People", href: "/people", icon: "users", tone: "sky", words: "supporters voters volunteers contacts everyone", perm: Some(Perm::ViewDonors) },
    PageDef { title: "Lists", href: "/lists", icon: "list", tone: "sky", words: "groups audience segments people", perm: Some(Perm::ViewDonors) },
    PageDef { title: "Pathways", href: "/pathways", icon: "layers", tone: "sky", words: "steps stages volunteers journey pipeline", perm: Some(Perm::ViewDonors) },
    PageDef { title: "Fundraising", href: "/fundraising", icon: "hand-coins", tone: "mint", words: "money raised gifts donations actblue", perm: Some(Perm::ViewMoney) },
    PageDef { title: "Ref codes", href: "/fundraising/refcodes", icon: "link", tone: "mint", words: "refcode links where money came from sources", perm: Some(Perm::ViewMoney) },
    PageDef { title: "Donors", href: "/fundraising/donors", icon: "users", tone: "mint", words: "people who gave givers", perm: Some(Perm::ViewDonors) },
    PageDef { title: "Recurring gifts", href: "/fundraising/recurring", icon: "repeat", tone: "mint", words: "monthly sustainers", perm: Some(Perm::ViewDonors) },
    PageDef { title: "Call time", href: "/fundraising/calltime", icon: "phone", tone: "mint", words: "calls call sheet pledges dial", perm: Some(Perm::UseCallTime) },
    PageDef { title: "Finance", href: "/finance", icon: "landmark", tone: "sage", words: "bank cash on hand spending burn runway", perm: Some(Perm::ViewMoney) },
    PageDef { title: "Money in and out", href: "/finance/ledger", icon: "receipt", tone: "sage", words: "ledger expenses spending receipts bills", perm: Some(Perm::ViewMoney) },
    PageDef { title: "Budget", href: "/finance/budget", icon: "piggy-bank", tone: "sage", words: "plan spending limits", perm: Some(Perm::ViewMoney) },
    PageDef { title: "Inbox", href: "/inbox", icon: "messages-square", tone: "peach", words: "messages dms instagram facebook replies conversations texts sms", perm: Some(Perm::ViewInbox) },
    PageDef { title: "Emails", href: "/inbox/email", icon: "mail", tone: "peach", words: "email mail gmail inbox messages", perm: Some(Perm::UseTeam) },
    PageDef { title: "Texts and email blasts", href: "/outreach", icon: "megaphone", tone: "peach", words: "sms text send to everyone newsletter outreach mass", perm: Some(Perm::ViewInbox) },
    PageDef { title: "Automations", href: "/automations", icon: "workflow", tone: "lavender", words: "flows auto replies bots keywords", perm: Some(Perm::ViewInbox) },
    PageDef { title: "Broadcasts", href: "/automations/broadcasts", icon: "megaphone", tone: "lavender", words: "send to everyone blast announcement", perm: Some(Perm::ViewInbox) },
    PageDef { title: "Calendar", href: "/schedule", icon: "calendar-days", tone: "rose", words: "schedule events meetings google day", perm: None },
    PageDef { title: "Team chat", href: "/team", icon: "message-circle", tone: "butter", words: "chat talk staff", perm: Some(Perm::UseTeam) },
    PageDef { title: "Tasks", href: "/team/tasks", icon: "list-checks", tone: "butter", words: "to do todo jobs", perm: Some(Perm::UseTeam) },
    PageDef { title: "Approvals", href: "/team/approvals", icon: "square-check", tone: "butter", words: "approve yes waiting sign off", perm: Some(Perm::UseTeam) },
    PageDef { title: "Settings", href: "/settings", icon: "settings", tone: "slate", words: "campaign name preferences", perm: Some(Perm::ManageSettings) },
    PageDef { title: "Connections", href: "/settings/connections", icon: "link", tone: "slate", words: "connect actblue instagram facebook google claude accounts", perm: Some(Perm::ManageConnections) },
    PageDef { title: "Appearance", href: "/settings/appearance", icon: "sun", tone: "slate", words: "text size bigger simple view grayscale gray colors black", perm: None },
];

fn pages(user: &User, needle: &str) -> Vec<Value> {
    let n = needle.to_lowercase();
    PAGES
        .iter()
        .filter(|p| p.perm.map(|x| user.can(x)).unwrap_or(true))
        .filter(|p| p.title.to_lowercase().contains(&n) || p.words.contains(n.as_str()))
        .take(LIMIT as usize)
        .map(|p| json!({ "title": p.title, "subtitle": "Page", "href": p.href, "icon": p.icon, "tone": p.tone }))
        .collect()
}

fn money_short(cents: i64) -> String {
    money::fmt_whole(cents)
}

pub fn run(c: &Connection, user: &User, q: &str) -> Result<Vec<Value>> {
    let pat = like(q);
    let mut groups = Vec::new();
    let mut push = |key: &str, label: &str, items: Vec<Value>| {
        if !items.is_empty() {
            groups.push(json!({ "key": key, "label": label, "items": items }));
        }
    };

    let has_people = c.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ppl_people'")?.exists([])?;
    if user.can(Perm::ViewDonors) && has_people {
        // A number is found however it is typed.
        let digits: String = q.chars().filter(|x| x.is_ascii_digit()).collect();
        let by_phone = if digits.len() >= 4 && !q.contains(|x: char| x.is_alphabetic()) { format!("%{digits}%") } else { String::new() };
        let mut st = c.prepare(
            "SELECT id, name, email, phone, city, kind FROM ppl_people
             WHERE merged_into IS NULL AND (name LIKE ?1 ESCAPE '\\' OR email LIKE ?1 ESCAPE '\\' OR (?3 <> '' AND phone LIKE ?3))
             ORDER BY name COLLATE NOCASE LIMIT ?2",
        )?;
        let items = st
            .query_map(params![pat, LIMIT, by_phone], |r| {
                let id: String = r.get(0)?;
                let some = |i: usize| r.get::<_, Option<String>>(i).map(|v| v.filter(|x| !x.is_empty()));
                let sub = some(2)?.or(some(3)?).or(some(4)?).unwrap_or_else(|| "In People".into());
                let icon = if r.get::<_, String>(5)? == "org" { "building" } else { "user" };
                Ok(json!({ "title": r.get::<_, String>(1)?, "subtitle": sub, "href": format!("/people/{id}"), "icon": icon, "tone": "sky" }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        push("people", "People", items);
    }

    if user.can(Perm::ViewInbox) {
        let mut st = c.prepare(
            "SELECT c.id, c.name, c.username, ch.kind, c.donated_cents FROM msg_contacts c
             LEFT JOIN msg_channels ch ON ch.id = c.channel_id
             WHERE c.name LIKE ?1 ESCAPE '\\' OR c.username LIKE ?1 ESCAPE '\\' OR c.email LIKE ?1 ESCAPE '\\'
             ORDER BY c.last_message_at DESC LIMIT ?2",
        )?;
        let items = st
            .query_map(params![pat, LIMIT], |r| {
                let id: String = r.get(0)?;
                let name: Option<String> = r.get(1)?;
                let user_name: Option<String> = r.get(2)?;
                let kind: Option<String> = r.get(3)?;
                let gave: i64 = r.get(4)?;
                let place = match kind.as_deref() {
                    Some("instagram") => "on Instagram",
                    Some("messenger") => "on Facebook",
                    _ => "in the inbox",
                };
                let mut sub = match &user_name {
                    Some(u) if !u.is_empty() => format!("@{u} {place}"),
                    _ => format!("Messages {place}"),
                };
                if gave > 0 {
                    sub.push_str(&format!(", gave {}", money_short(gave)));
                }
                let title = name.filter(|n| !n.trim().is_empty()).or(user_name.map(|u| format!("@{u}"))).unwrap_or_else(|| "Someone".into());
                Ok(json!({ "title": title, "subtitle": sub, "href": format!("/inbox/{id}"), "icon": "message-circle", "tone": "peach" }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        push("messages", "Messages", items);
    }

    if user.can(Perm::ViewDonors) {
        let mut st = c.prepare(
            "SELECT id, first_name, last_name, total_cents, gift_count, city, state FROM ab_donors
             WHERE (COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) LIKE ?1 ESCAPE '\\'
                OR email LIKE ?1 ESCAPE '\\' OR employer LIKE ?1 ESCAPE '\\'
             ORDER BY total_cents DESC LIMIT ?2",
        )?;
        let items = st
            .query_map(params![pat, LIMIT], |r| {
                let id: String = r.get(0)?;
                let f: Option<String> = r.get(1)?;
                let l: Option<String> = r.get(2)?;
                let total: i64 = r.get(3)?;
                let gifts: i64 = r.get(4)?;
                let city: Option<String> = r.get(5)?;
                let state: Option<String> = r.get(6)?;
                let name = format!("{} {}", f.unwrap_or_default(), l.unwrap_or_default()).trim().to_string();
                let mut sub = format!(
                    "Donor, {} in {} gift{}",
                    money_short(total),
                    gifts,
                    if gifts == 1 { "" } else { "s" }
                );
                if let (Some(ci), Some(s)) = (city.filter(|x| !x.is_empty()), state.filter(|x| !x.is_empty())) {
                    sub.push_str(&format!(", {ci}, {s}"));
                }
                Ok(json!({ "title": if name.is_empty() { "A donor".to_string() } else { name }, "subtitle": sub,
                           "href": format!("/fundraising/donors/{id}"), "icon": "hand-coins", "tone": "mint" }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        push("donors", "Donors", items);
    }

    {
        let private_ok = matches!(user.role, Role::Owner | Role::Admin | Role::Candidate);
        let mut st = c.prepare(
            "SELECT id, title, start_date, location, all_day, start_at FROM sch_events
             WHERE deleted_at IS NULL AND status NOT IN ('cancelled', 'declined')
               AND (title LIKE ?1 ESCAPE '\\' OR location LIKE ?1 ESCAPE '\\')
               AND (private = 0 OR ?3 = 1)
             ORDER BY start_at DESC LIMIT ?2",
        )?;
        let items = st
            .query_map(params![pat, LIMIT, private_ok as i64], |r| {
                let id: String = r.get(0)?;
                let title: String = r.get(1)?;
                // A pledge or conversation put on the schedule names the person: not found by that name here.
                if crate::overview::masked_title(c, &id, user).is_some() {
                    return Ok(Value::Null);
                }
                let date: String = r.get(2)?;
                let loc: Option<String> = r.get(3)?;
                let sub = match loc.filter(|l| !l.is_empty()) {
                    Some(l) => format!("Event on {date}, {l}"),
                    None => format!("Event on {date}"),
                };
                Ok(json!({ "title": title, "subtitle": sub, "date": date, "href": format!("/schedule?date={date}&event={id}"),
                           "icon": "calendar-days", "tone": "rose" }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .filter(|v| !v.is_null())
            .collect::<Vec<_>>();
        push("events", "Events", items);
    }

    if user.can(Perm::ViewInbox) {
        let mut st = c.prepare(
            "SELECT id, name, status FROM flow_flows WHERE status != 'archived'
               AND (name LIKE ?1 ESCAPE '\\' OR description LIKE ?1 ESCAPE '\\')
             ORDER BY updated_at DESC LIMIT ?2",
        )?;
        let items = st
            .query_map(params![pat, LIMIT], |r| {
                let id: String = r.get(0)?;
                let name: String = r.get(1)?;
                let status: String = r.get(2)?;
                let sub = match status.as_str() {
                    "live" => "Automation, on",
                    "paused" => "Automation, paused",
                    _ => "Automation, draft",
                };
                Ok(json!({ "title": name, "subtitle": sub, "href": format!("/automations/flows/{id}"), "icon": "workflow", "tone": "lavender" }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        push("flows", "Automations", items);
    }

    if user.can(Perm::UseTeam) {
        let mut st = c.prepare(
            "SELECT t.id, t.title, t.status, t.due_date, u.name FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
             WHERE t.title LIKE ?1 ESCAPE '\\' OR t.notes LIKE ?1 ESCAPE '\\'
             ORDER BY (t.status = 'done'), t.due_date IS NULL, t.due_date LIMIT ?2",
        )?;
        let items = st
            .query_map(params![pat, LIMIT], |r| {
                let id: String = r.get(0)?;
                let title: String = r.get(1)?;
                let status: String = r.get(2)?;
                let due: Option<String> = r.get(3)?;
                let who: Option<String> = r.get(4)?;
                let mut sub = if status == "done" { "Task, done".to_string() } else { "Task".to_string() };
                if let Some(w) = who {
                    sub.push_str(&format!(", for {}", w.split_whitespace().next().unwrap_or(&w)));
                }
                if let Some(dd) = due.filter(|_| status != "done") {
                    sub.push_str(&format!(", due {dd}"));
                }
                Ok(json!({ "title": title, "subtitle": sub, "href": format!("/team/tasks?task={id}"), "icon": "list-checks", "tone": "butter" }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        push("tasks", "Tasks", items);
    }

    push("pages", "Pages", pages(user, q));
    Ok(groups)
}

/// `GET /api/home/search?q=`: `{ q, groups: [{ key, label, items: [{ title, subtitle, href, icon, tone }] }] }`.
pub async fn handler(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(sq): Query<SearchQuery>,
) -> Result<Json<Value>> {
    let q: String = sq.q.trim().chars().take(80).collect();
    if q.chars().count() < 2 {
        return Ok(Json(json!({ "q": q, "groups": [] })));
    }
    let q2 = q.clone();
    let groups = state.db.call(move |c| run(c, &user, &q2)).await?;
    Ok(Json(json!({ "q": q, "groups": groups })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn like_escapes_wildcards() {
        assert_eq!(like("50%"), "%50\\%%");
        assert_eq!(like("a_b"), "%a\\_b%");
        assert_eq!(like("x\\y"), "%x\\\\y%");
    }
}
