//! One timeline per person, and the field numbers.
//!
//! The timeline merges, newest first: ActBlue gifts, promises and call-time calls (Fundraising), every imported
//! line (door knocks, calls, texts, emails, NGP gifts and pledges), inbox messages and team notes, each with where it
//! came from ("From VAN export, Dec 21"). It needs `view_donors`.
//!
//! The field numbers (doors knocked this week, contacts by result, people knocked who then gave) are counts only,
//! so everyone signed in may see them; the names of the people who gave after a knock need `view_donors`.

use chrono::NaiveDate;
use hq_core::prelude::*;

use crate::detect;
use crate::routes::source_label;

pub fn routes() -> Router<AppState> {
    Router::new().route("/timeline", get(timeline)).route("/field", get(field))
}

#[derive(Deserialize)]
struct TimelineQ {
    donor_id: Option<String>,
    contact_id: Option<String>,
    person_id: Option<String>,
    limit: Option<usize>,
}

fn short_date(at: &str) -> String {
    NaiveDate::parse_from_str(at.get(..10).unwrap_or(""), "%Y-%m-%d").map(|d| d.format("%b %-d").to_string()).unwrap_or_default()
}

fn kind_line(kind: &str) -> (&'static str, &'static str, &'static str) {
    // (icon, tone, title start)
    match kind {
        "door" => ("house", "sky", "Door knock"),
        "call" => ("phone", "butter", "Phone call"),
        "text" => ("message-circle", "lavender", "Text"),
        "email" => ("mail", "peach", "Email"),
        "donation" => ("hand-coins", "mint", "Gift recorded in NGP"),
        "pledge" => ("hand-coins", "butter", "Pledge"),
        "list" => ("list-checks", "slate", "On a list"),
        _ => ("flag", "slate", "Contact"),
    }
}

async fn timeline(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<TimelineQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let limit = q.limit.unwrap_or(300).clamp(10, 1000);
    let items = state.db.call(move |c| build(c, q.donor_id, q.contact_id, q.person_id, limit)).await?;
    Ok(Json(json!({ "items": items })))
}

/// The merged lines for one person (any of the three ids; the others are worked out from it).
pub fn build(c: &Connection, donor: Option<String>, contact: Option<String>, person: Option<String>, limit: usize) -> Result<Vec<Value>> {
    let mut donor = donor.filter(|s| !s.is_empty());
    let mut contact = contact.filter(|s| !s.is_empty());
    let person = person.filter(|s| !s.is_empty());
    if let Some(p) = &person {
        let r: Option<(Option<String>, Option<String>)> =
            c.query_row("SELECT donor_id, contact_id FROM imp_people WHERE id = ?1", [p], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        let (d, k) = r.ok_or_else(|| not_found("person"))?;
        donor = donor.or(d);
        contact = contact.or(k);
    }
    if donor.is_none() && contact.is_none() && person.is_none() {
        return Err(bad("Say whose timeline to show."));
    }
    if let (Some(d), None) = (&donor, &contact) {
        contact = c.query_row("SELECT contact_id FROM ab_donors WHERE id = ?1", [d], |r| r.get(0)).optional()?.flatten();
    }
    if let (None, Some(k)) = (&donor, &contact) {
        donor = c.query_row("SELECT donor_id FROM msg_contacts WHERE id = ?1", [k], |r| r.get(0)).optional()?.flatten();
    }
    let mut out: Vec<Value> = Vec::new();
    let d = donor.clone().unwrap_or_default();
    let k = contact.clone().unwrap_or_default();
    let p = person.clone().unwrap_or_default();

    if !d.is_empty() {
        for g in db::rows(
            c,
            "SELECT lineitem_id, paid_at, amount_cents, recurring, refcode, form_name, status FROM ab_contributions WHERE donor_id = ?1 ORDER BY paid_at DESC LIMIT 300",
            [&d],
        )? {
            let amount = g["amount_cents"].as_i64().unwrap_or(0);
            let refunded = g["status"].as_str() == Some("refunded");
            out.push(json!({
                "at": g["paid_at"], "kind": "gift", "icon": "hand-coins", "tone": "mint",
                "title": format!("Gave {}{}{}", money::fmt_whole(amount), if g["recurring"].as_i64() == Some(1) { " (monthly)" } else { "" }, if refunded { ", refunded" } else { "" }),
                "body": g["refcode"].as_str().map(|r| format!("Link tag {r}")),
                "source": format!("From ActBlue, {}", short_date(g["paid_at"].as_str().unwrap_or(""))),
            }));
        }
        for pl in db::rows(c, "SELECT amount_cents, pledged_at, due_date, status, notes FROM fr_pledges WHERE donor_id = ?1", [&d])? {
            let st = match pl["status"].as_str() {
                Some("fulfilled") => "kept",
                Some("lapsed") => "written off",
                Some("cancelled") => "cancelled",
                _ => "waiting for the gift",
            };
            out.push(json!({
                "at": pl["pledged_at"], "kind": "promise", "icon": "hand-coins", "tone": "butter",
                "title": format!("Promised {}, {st}", money::fmt_whole(pl["amount_cents"].as_i64().unwrap_or(0))),
                "body": pl["notes"], "source": "From call time",
            }));
        }
        for call in db::rows(
            c,
            "SELECT i.status, i.called_at, i.notes, s.name AS sheet FROM fr_call_items i JOIN fr_call_sheets s ON s.id = i.sheet_id
             WHERE i.donor_id = ?1 AND i.called_at IS NOT NULL",
            [&d],
        )? {
            let st = call["status"].as_str().unwrap_or("").replace('_', " ");
            out.push(json!({
                "at": call["called_at"], "kind": "call", "icon": "phone", "tone": "butter",
                "title": format!("Call time: {st}"), "body": call["notes"],
                "source": format!("From call time, {}", call["sheet"].as_str().unwrap_or("a call list")),
            }));
        }
        if let Some(n) = db::row(c, "SELECT notes, updated_at FROM ab_donors WHERE id = ?1 AND COALESCE(notes, '') != ''", [&d])? {
            out.push(json!({
                "at": n["updated_at"], "kind": "note", "icon": "pencil", "tone": "slate",
                "title": "Team note", "body": n["notes"], "source": "Written by the team on the donor's page",
            }));
        }
    }

    // Imported lines for every imported person tied to this donor or contact (or the person asked for).
    let events = db::rows(
        c,
        "SELECT e.id, e.kind, e.at, e.result, e.direction, e.amount_cents, e.by_name, e.detail, b.tool, b.source, b.filename, b.created_at AS batch_at,
                e.batch_id
         FROM imp_events e JOIN imp_people pp ON pp.id = e.person_id LEFT JOIN imp_batches b ON b.id = e.batch_id
         WHERE (?1 != '' AND pp.donor_id = ?1) OR (?2 != '' AND pp.contact_id = ?2) OR (?3 != '' AND pp.id = ?3)
         ORDER BY e.at DESC LIMIT 500",
        params![d, k, p],
    )?;
    for e in events {
        let kind = e["kind"].as_str().unwrap_or("other");
        let (icon, tone, start) = kind_line(kind);
        let mut title = start.to_string();
        if kind == "text" || kind == "email" {
            title = if e["direction"].as_str() == Some("reply") { format!("{start} reply") } else { format!("{start} sent") };
        }
        if let Some(a) = e["amount_cents"].as_i64() {
            title = format!("{title}: {}", money::fmt_whole(a));
        }
        if let Some(r) = e["result"].as_str().filter(|r| !r.is_empty()) {
            title = format!("{title}: {r}");
        }
        let mut body = Vec::new();
        if let Some(by) = e["by_name"].as_str() {
            body.push(format!("By {by}"));
        }
        if let Some(dt) = e["detail"].as_str() {
            body.push(dt.to_string());
        }
        let tool = e["tool"].as_str().unwrap_or("other");
        let src = e["source"].as_str().unwrap_or("upload");
        out.push(json!({
            "at": e["at"], "kind": kind, "icon": icon, "tone": tone, "title": title,
            "body": (!body.is_empty()).then(|| body.join(". ")),
            // Field results knocked in Campaign HQ itself (the Field module) carry the batch id "field".
            "source": if e["batch_id"].as_str() == Some("field") {
                format!("From door knocking in Campaign HQ, {}", short_date(e["at"].as_str().unwrap_or("")))
            } else {
                format!("From {}, {}", source_label(tool, src), short_date(e["batch_at"].as_str().unwrap_or("")))
            },
        }));
    }

    if !k.is_empty() {
        for m in db::rows(
            c,
            "SELECT m.direction, m.kind, m.text, m.at, m.origin, ch.kind AS channel FROM msg_messages m LEFT JOIN msg_channels ch ON ch.id = m.channel_id
             WHERE m.contact_id = ?1 ORDER BY m.at DESC LIMIT 200",
            [&k],
        )? {
            let dir = m["direction"].as_str().unwrap_or("in");
            let channel = match m["channel"].as_str() {
                Some("instagram") => "Instagram",
                Some("messenger") | Some("facebook") => "Facebook",
                _ => "the inbox",
            };
            let text: Option<String> = m["text"].as_str().map(|t| t.chars().take(280).collect());
            let (title, icon, tone) = match dir {
                "note" => ("Team note in the inbox".to_string(), "pencil", "slate"),
                "out" => (format!("Message sent on {channel}"), "send", "peach"),
                _ => (format!("Message from them on {channel}"), "messages-square", "peach"),
            };
            out.push(json!({ "at": m["at"], "kind": if dir == "note" { "note" } else { "dm" }, "icon": icon, "tone": tone, "title": title, "body": text, "source": "From the inbox" }));
        }
    }
    out.sort_by(|a, b| b["at"].as_str().unwrap_or("").cmp(a["at"].as_str().unwrap_or("")));
    out.truncate(limit);
    Ok(out)
}

#[derive(Deserialize)]
struct FieldQ {
    /// Today in the campaign's zone (tests pass it; the page leaves it out).
    today: Option<String>,
}

async fn field(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<FieldQ>) -> Result<Json<Value>> {
    let tz = time::tz(&state);
    let today = match q.today {
        Some(t) => time::parse_date(&t)?,
        None => NaiveDate::parse_from_str(&time::today(tz), "%Y-%m-%d").map_err(|_| internal("bad date"))?,
    };
    let names = user.can(Perm::ViewDonors);
    let v = state.db.call(move |c| field_numbers(c, today, names)).await?;
    Ok(Json(v))
}

/// The Field card: doors this week (Monday to today) and last week, contacts by result over 30 days, and the people
/// who were knocked and then gave on ActBlue.
pub fn field_numbers(c: &Connection, today: NaiveDate, names: bool) -> Result<Value> {
    use chrono::Datelike;
    let week_start = today - chrono::Duration::days(today.weekday().num_days_from_monday() as i64);
    let last_start = week_start - chrono::Duration::days(7);
    let d = |x: NaiveDate| x.format("%Y-%m-%d").to_string();
    let month_start = d(today - chrono::Duration::days(29));
    let doors_week: i64 = db::one(c, "SELECT COUNT(*) FROM imp_events WHERE kind = 'door' AND local_date BETWEEN ?1 AND ?2", params![d(week_start), d(today)])?;
    let doors_last: i64 =
        db::one(c, "SELECT COUNT(*) FROM imp_events WHERE kind = 'door' AND local_date BETWEEN ?1 AND ?2", params![d(last_start), d(week_start - chrono::Duration::days(1))])?;
    let by_kind = db::rows(
        c,
        "SELECT kind, COUNT(*) AS n FROM imp_events WHERE local_date BETWEEN ?1 AND ?2 AND kind IN ('door','call','text','email','other') GROUP BY kind ORDER BY n DESC",
        params![month_start, d(today)],
    )?;
    let by_result = db::rows(
        c,
        "SELECT COALESCE(NULLIF(TRIM(result), ''), 'No result recorded') AS result, COUNT(*) AS n FROM imp_events
         WHERE local_date BETWEEN ?1 AND ?2 AND kind IN ('door','call','text','other') GROUP BY 1 ORDER BY n DESC LIMIT 8",
        params![month_start, d(today)],
    )?;
    // Each person's first knock, and the ActBlue gifts after it.
    let gave = db::rows(
        c,
        "WITH knocked AS (
           SELECT p.donor_id, MIN(e.at) AS first_knock FROM imp_events e JOIN imp_people p ON p.id = e.person_id
           WHERE e.kind = 'door' AND p.donor_id IS NOT NULL GROUP BY p.donor_id)
         SELECT k.donor_id, k.first_knock, COUNT(g.lineitem_id) AS gifts, SUM(g.amount_cents) AS cents, MIN(g.paid_at) AS first_gift,
                d.first_name, d.last_name
         FROM knocked k JOIN ab_contributions g ON g.donor_id = k.donor_id AND g.paid_at > k.first_knock AND g.status != 'refunded'
         JOIN ab_donors d ON d.id = k.donor_id
         GROUP BY k.donor_id ORDER BY first_gift DESC",
        [],
    )?;
    let knocked_people: i64 = db::one(c, "SELECT COUNT(DISTINCT person_id) FROM imp_events WHERE kind = 'door'", [])?;
    let gave_cents: i64 = gave.iter().map(|g| g["cents"].as_i64().unwrap_or(0)).sum();
    let people: Vec<Value> = if names {
        gave.iter()
            .take(8)
            .map(|g| {
                json!({
                    "donor_id": g["donor_id"],
                    "name": format!("{} {}", g["first_name"].as_str().unwrap_or(""), g["last_name"].as_str().unwrap_or("")).trim().to_string(),
                    "first_knock": g["first_knock"], "first_gift": g["first_gift"], "cents": g["cents"],
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    let last_import: Option<String> = c
        .query_row("SELECT MAX(imported_at) FROM imp_batches WHERE status = 'done' AND kind = 'contact_history'", [], |r| r.get(0))
        .optional()?
        .flatten();
    let total_lines: i64 = db::one(c, "SELECT COUNT(*) FROM imp_events", [])?;
    Ok(json!({
        "week_start": d(week_start), "doors_week": doors_week, "doors_last_week": doors_last,
        "by_kind": by_kind.iter().map(|r| json!({ "kind": r["kind"], "label": kind_line(r["kind"].as_str().unwrap_or("")).2, "n": r["n"] })).collect::<Vec<_>>(),
        "by_result": by_result, "knocked_people": knocked_people,
        "knocked_then_gave": gave.len(), "knocked_then_gave_cents": gave_cents, "people": people, "names_hidden": !names,
        "last_import_at": last_import, "has_data": total_lines > 0,
        "tools": detect::TOOLS.len(),
    }))
}
