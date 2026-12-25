//! Donors: the searchable list, CSV export, one person's full record (every gift, monthly gifts, promises, calls,
//! tags and notes) and the compliance checks (the $200 itemisation line, per-election limits, missing job details).

use std::collections::HashMap;

use axum::http::{header, HeaderValue};
use axum::response::{IntoResponse, Response};
use hq_core::prelude::*;
use rusqlite::types::Value as Sql;

use crate::{full_name, like_escape, Limits, Q};

/// The columns a donor row has in lists and exports.
const DONOR_COLS: &str = "d.id, d.first_name, d.last_name, d.email, d.phone, d.addr1, d.city, d.state, d.zip, d.occupation,
    d.employer, d.first_gift_at, d.last_gift_at, d.gift_count, d.total_cents, d.largest_cents, d.refund_cents,
    d.recurring_active, d.recurring_cents, d.first_refcode, d.last_refcode, d.tags_json, d.notes, d.do_not_contact";

/// Builds the WHERE clause for the donor filters. Every value is a bound parameter.
pub fn donor_filter(q: &Q) -> Result<(String, Vec<Sql>)> {
    let mut w: Vec<String> = vec!["1 = 1".into()];
    let mut p: Vec<Sql> = Vec::new();
    if let Some(s) = q.get("q") {
        if s.chars().count() > 100 {
            return Err(invalid("Please search with fewer words."));
        }
        let pat = format!("%{}%", like_escape(&s.to_lowercase()));
        w.push(
            "(LOWER(COALESCE(d.first_name,'') || ' ' || COALESCE(d.last_name,'')) LIKE ? ESCAPE '\\'
              OR LOWER(COALESCE(d.email,'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(d.city,'')) LIKE ? ESCAPE '\\'
              OR LOWER(COALESCE(d.employer,'')) LIKE ? ESCAPE '\\' OR COALESCE(d.phone,'') LIKE ? ESCAPE '\\')"
                .into(),
        );
        for _ in 0..5 {
            p.push(Sql::Text(pat.clone()));
        }
    }
    if let Some(s) = q.get("state") {
        w.push("UPPER(TRIM(d.state)) = ?".into());
        p.push(Sql::Text(s.to_uppercase()));
    }
    if let Some(z) = q.get("zip") {
        if !z.chars().all(|c| c.is_ascii_digit()) || z.len() > 10 {
            return Err(invalid("Please type a ZIP code with numbers only."));
        }
        w.push("d.zip LIKE ? ESCAPE '\\'".into());
        p.push(Sql::Text(format!("{}%", like_escape(z))));
    }
    if let Some(v) = q.int("min_cents", "the smallest total")? {
        w.push("d.total_cents >= ?".into());
        p.push(Sql::Integer(v));
    }
    if let Some(v) = q.int("max_cents", "the largest total")? {
        w.push("d.total_cents <= ?".into());
        p.push(Sql::Integer(v));
    }
    if let Some(v) = q.date("first_from")? {
        w.push("SUBSTR(d.first_gift_at,1,10) >= ?".into());
        p.push(Sql::Text(v));
    }
    if let Some(v) = q.date("first_to")? {
        w.push("SUBSTR(d.first_gift_at,1,10) <= ?".into());
        p.push(Sql::Text(v));
    }
    if let Some(v) = q.date("last_before")? {
        w.push("SUBSTR(d.last_gift_at,1,10) < ?".into());
        p.push(Sql::Text(v));
    }
    if let Some(r) = q.flag("recurring") {
        w.push("d.recurring_active = ?".into());
        p.push(Sql::Integer(r as i64));
    }
    if let Some(code) = q.get("refcode") {
        if code == "none" {
            w.push("EXISTS (SELECT 1 FROM ab_contributions c WHERE c.donor_id = d.id AND (c.refcode IS NULL OR c.refcode = ''))".into());
        } else {
            w.push("EXISTS (SELECT 1 FROM ab_contributions c WHERE c.donor_id = d.id AND c.refcode = ?)".into());
            p.push(Sql::Text(code.to_lowercase()));
        }
    }
    if let Some(tag) = q.get("tag") {
        w.push("EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(d.tags_json) THEN d.tags_json ELSE '[]' END) j WHERE LOWER(j.value) = ?)".into());
        p.push(Sql::Text(tag.to_lowercase()));
    }
    if let Some(dnc) = q.flag("do_not_contact") {
        w.push("d.do_not_contact = ?".into());
        p.push(Sql::Integer(dnc as i64));
    }
    Ok((w.join(" AND "), p))
}

/// `?sort=` names mapped to columns (only these are ever put into SQL).
pub fn donor_sort(q: &Q) -> Result<String> {
    let col = match q.get("sort").unwrap_or("total") {
        "total" => "d.total_cents",
        "name" => "LOWER(COALESCE(d.last_name,'') || ' ' || COALESCE(d.first_name,''))",
        "last_gift" => "d.last_gift_at",
        "first_gift" => "d.first_gift_at",
        "gifts" => "d.gift_count",
        "largest" => "d.largest_cents",
        "state" => "d.state",
        "monthly" => "d.recurring_cents",
        _ => return Err(invalid("That is not a column we can sort by.")),
    };
    let dir = match q.get("dir") {
        Some("asc") => "ASC",
        Some("desc") | None => "DESC",
        Some(_) => return Err(invalid("Sort direction is asc or desc.")),
    };
    Ok(format!("{col} {dir}, d.id ASC"))
}

fn donor_json(r: Value) -> Value {
    let mut r = r;
    let name = full_name(r["first_name"].as_str(), r["last_name"].as_str());
    r["name"] = json!(name);
    r["recurring_active"] = json!(r["recurring_active"].as_i64() == Some(1));
    r["do_not_contact"] = json!(r["do_not_contact"].as_i64() == Some(1));
    if !r["tags"].is_array() {
        r["tags"] = json!([]);
    }
    r
}

/// `GET /api/fundraising/donors?q&state&zip&min_cents&max_cents&first_from&first_to&recurring&refcode&tag&sort&dir&limit&cursor`
pub async fn list(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let q = Q(q);
    let (w, p) = donor_filter(&q)?;
    let order = donor_sort(&q)?;
    let limit = q.int("limit", "the number of donors")?.unwrap_or(50).clamp(1, 200);
    let offset = match q.get("cursor") {
        Some(c) => c.parse::<i64>().map_err(|_| bad("That page link is not valid any more. Reload the list."))?.max(0),
        None => 0,
    };
    let out = state
        .db
        .call(move |c| {
            let total: i64 = db::one(c, &format!("SELECT COUNT(*) FROM ab_donors d WHERE {w}"), rusqlite::params_from_iter(p.iter()))?;
            let sums: (i64, i64) = c.query_row(
                &format!("SELECT COALESCE(SUM(d.total_cents),0), COALESCE(SUM(d.recurring_active),0) FROM ab_donors d WHERE {w}"),
                rusqlite::params_from_iter(p.iter()),
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            // Someone whose every gift was given back is still listed, but did not give.
            let gave: i64 = db::one(c, &format!("SELECT COUNT(*) FROM ab_donors d WHERE ({w}) AND d.total_cents > 0"), rusqlite::params_from_iter(p.iter()))?;
            let mut pp = p.clone();
            pp.push(Sql::Integer(limit));
            pp.push(Sql::Integer(offset));
            let rows = db::rows(
                c,
                &format!("SELECT {DONOR_COLS} FROM ab_donors d WHERE {w} ORDER BY {order} LIMIT ? OFFSET ?"),
                rusqlite::params_from_iter(pp.iter()),
            )?;
            let items: Vec<Value> = rows.into_iter().map(donor_json).collect();
            let next = if offset + (items.len() as i64) < total { Some((offset + limit).to_string()) } else { None };
            Ok(json!({ "items": items, "total": total, "gave": gave, "next": next, "total_cents": sums.0, "monthly_donors": sums.1 }))
        })
        .await?;
    Ok(Json(out))
}

/// A CSV cell, protected against spreadsheet formulas (a leading `=`, `+`, `-`, `@`, tab or return gets a `'`).
pub fn csv_cell(s: &str) -> String {
    let mut v = s.to_string();
    if v.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        v.insert(0, '\'');
    }
    if v.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", v.replace('"', "\"\""))
    } else {
        v
    }
}

/// `GET /api/fundraising/donors.csv` with the same filters as the list. Owners and admins only.
pub async fn export_csv(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Response> {
    user.need(Perm::ExportData)?;
    user.need(Perm::ViewDonors)?;
    let q = Q(q);
    let (w, p) = donor_filter(&q)?;
    let order = donor_sort(&q)?;
    let rows = state
        .db
        .call(move |c| db::rows(c, &format!("SELECT {DONOR_COLS} FROM ab_donors d WHERE {w} ORDER BY {order} LIMIT 200000"), rusqlite::params_from_iter(p.iter())))
        .await?;
    let n = rows.len();
    let mut out = String::from(
        "First name,Last name,Email,Phone,Address,City,State,ZIP,Occupation,Employer,Total given,Gifts,Largest gift,First gift,Last gift,Monthly gift,Tags,Do not contact\n",
    );
    for r in rows {
        let s = |k: &str| r[k].as_str().unwrap_or("").to_string();
        let cents = |k: &str| money::dollars_param(r[k].as_i64().unwrap_or(0));
        let tags = r["tags"].as_array().map(|a| a.iter().filter_map(|t| t.as_str()).collect::<Vec<_>>().join("; ")).unwrap_or_default();
        let cells = [
            s("first_name"), s("last_name"), s("email"), s("phone"), s("addr1"), s("city"), s("state"), s("zip"),
            s("occupation"), s("employer"), cents("total_cents"), r["gift_count"].as_i64().unwrap_or(0).to_string(),
            cents("largest_cents"), s("first_gift_at").chars().take(10).collect(), s("last_gift_at").chars().take(10).collect(),
            if r["recurring_active"].as_i64() == Some(1) { cents("recurring_cents") } else { String::new() },
            tags, if r["do_not_contact"].as_i64() == Some(1) { "Yes".into() } else { String::new() },
        ];
        out.push_str(&cells.iter().map(|c| csv_cell(c)).collect::<Vec<_>>().join(","));
        out.push('\n');
    }
    let summary = format!("{} downloaded a list of {} donors", user.first_name(), n);
    audit::log(&state, Some(&user), "fundraising.donors.exported", &summary, None, json!({ "rows": n })).await?;
    let mut resp = out.into_response();
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/csv; charset=utf-8"));
    h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment; filename=\"donors.csv\""));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(resp)
}

/// `GET /api/fundraising/donors/tags`: every tag in use, with how many donors carry it.
pub async fn tags(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let items = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT j.value AS tag, COUNT(*) AS donors FROM ab_donors d,
                   json_each(CASE WHEN json_valid(d.tags_json) THEN d.tags_json ELSE '[]' END) j
                 GROUP BY LOWER(j.value) ORDER BY donors DESC, tag LIMIT 200",
                [],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

fn load_donor(c: &Connection, id: &str) -> Result<Value> {
    let row = db::row(c, &format!("SELECT {DONOR_COLS}, d.country, d.contact_id, d.created_at FROM ab_donors d WHERE d.id = ?1"), params![id])?;
    row.map(donor_json).ok_or_else(|| not_found("donor"))
}

fn gifts_of(c: &Connection, id: &str) -> Result<Vec<Value>> {
    let rows = db::rows(
        c,
        "SELECT c.lineitem_id, c.receipt_id, c.paid_at, c.local_date, c.amount_cents, c.fee_cents, c.kind, c.recurring,
                c.recurrence_number, c.refcode, c.refcode2, c.form_name, c.status, c.refund_cents, c.refunded_at,
                c.payment_method, c.recipient_election, c.employer, c.occupation, c.is_express, c.is_mobile,
                f.label AS refcode_label, a.source_type AS attributed_type, a.source_id AS attributed_id
         FROM ab_contributions c LEFT JOIN fr_refcodes f ON f.code = c.refcode
         LEFT JOIN attributions a ON a.lineitem_id = c.lineitem_id
         WHERE c.donor_id = ?1 ORDER BY c.paid_at DESC LIMIT 2000",
        params![id],
    )?;
    Ok(rows
        .into_iter()
        .map(|mut r| {
            r["recurring"] = json!(r["recurring"].as_i64() == Some(1));
            r
        })
        .collect())
}

fn recurring_of(c: &Connection, id: &str) -> Result<Vec<Value>> {
    db::rows(
        c,
        "SELECT id, started_at, amount_cents, period, duration, charges, last_charge_at, status, cancelled_at, form_name, refcode
         FROM ab_recurring WHERE donor_id = ?1 ORDER BY started_at DESC",
        params![id],
    )
}

/// Totals per election for one donor, against the limit.
pub fn donor_limits(c: &Connection, id: &str, l: &Limits) -> Result<Value> {
    let rows = db::rows(
        c,
        "SELECT COALESCE(NULLIF(recipient_election,''),'') AS election,
                SUM(amount_cents - CASE WHEN status = 'refunded' THEN COALESCE(refund_cents, amount_cents)
                                        WHEN status = 'partially_refunded' THEN COALESCE(refund_cents, 0) ELSE 0 END) AS net_cents
         FROM ab_contributions WHERE donor_id = ?1 AND (?2 IS NULL OR local_date >= ?2) GROUP BY 1 ORDER BY 1",
        params![id, l.cycle_start],
    )?;
    let elections: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let net = r["net_cents"].as_i64().unwrap_or(0);
            let e = r["election"].as_str().unwrap_or("");
            json!({
                "election": e, "label": election_label(e), "given_cents": net,
                "remaining_cents": (l.per_election_cents - net).max(0), "over_cents": (net - l.per_election_cents).max(0),
            })
        })
        .collect();
    let cycle: i64 = elections.iter().filter_map(|e| e["given_cents"].as_i64()).sum();
    let remaining = if elections.is_empty() { l.per_election_cents } else { elections.iter().filter_map(|e| e["remaining_cents"].as_i64()).max().unwrap_or(0) };
    Ok(json!({ "limits": l, "elections": elections, "cycle_cents": cycle, "itemized": cycle > l.itemize_cents, "can_still_give_cents": remaining }))
}

pub fn election_label(e: &str) -> String {
    let t = e.trim().to_lowercase();
    if t.is_empty() {
        return "This election".into();
    }
    if t.starts_with('p') {
        return format!("Primary{}", year_suffix(&t));
    }
    if t.starts_with('g') {
        return format!("General{}", year_suffix(&t));
    }
    e.trim().to_string()
}

fn year_suffix(t: &str) -> String {
    let digits: String = t.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() == 4 { format!(" {digits}") } else { String::new() }
}

/// `GET /api/fundraising/donors/{id}/summary`: `{ donor, gifts, recurring }` (the contract other screens use).
pub async fn summary(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let out = state
        .db
        .call(move |c| {
            let donor = load_donor(c, &id)?;
            Ok(json!({ "donor": donor, "gifts": gifts_of(c, &id)?, "recurring": recurring_of(c, &id)? }))
        })
        .await?;
    Ok(Json(out))
}

/// `GET /api/fundraising/donors/{id}`: everything about one person.
pub async fn detail(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let limits = Limits::load(&state).await?;
    let out = state
        .db
        .call(move |c| {
            let donor = load_donor(c, &id)?;
            let gifts = gifts_of(c, &id)?;
            let missing_job = gifts.iter().any(|g| {
                g["status"].as_str() == Some("paid")
                    && (g["employer"].as_str().unwrap_or("").trim().is_empty() || g["occupation"].as_str().unwrap_or("").trim().is_empty())
            }) && (donor["employer"].as_str().unwrap_or("").trim().is_empty() || donor["occupation"].as_str().unwrap_or("").trim().is_empty());
            let pledges = db::rows(
                c,
                "SELECT id, amount_cents, pledged_at, due_date, status, fulfilled_lineitem_id, source, notes FROM fr_pledges
                 WHERE donor_id = ?1 ORDER BY pledged_at DESC",
                params![id],
            )?;
            let calls = db::rows(
                c,
                "SELECT i.id, i.sheet_id, s.name AS sheet_name, i.status, i.pledged_cents, i.notes, i.follow_up_date, i.called_at, i.why
                 FROM fr_call_items i JOIN fr_call_sheets s ON s.id = i.sheet_id
                 WHERE i.donor_id = ?1 ORDER BY COALESCE(i.called_at, s.created_at) DESC LIMIT 50",
                params![id],
            )?;
            let compliance = donor_limits(c, &id, &limits)?;
            let refcodes = db::rows(
                c,
                "SELECT COALESCE(NULLIF(c.refcode,''),'') AS code, COALESCE(f.label,'') AS label, SUM(c.amount_cents - CASE WHEN c.status = 'refunded' THEN COALESCE(c.refund_cents, c.amount_cents) ELSE COALESCE(c.refund_cents, 0) END) AS raised_cents, COUNT(*) AS gifts
                 FROM ab_contributions c LEFT JOIN fr_refcodes f ON f.code = c.refcode WHERE c.donor_id = ?1 GROUP BY 1 ORDER BY 3 DESC",
                params![id],
            )?;
            let recurring = recurring_of(c, &id)?;
            Ok(json!({
                "donor": donor, "gifts": gifts, "recurring": recurring, "pledges": pledges, "calls": calls,
                "compliance": compliance, "missing_job": missing_job, "refcodes": refcodes,
            }))
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct EditDonor {
    pub tags: Option<Vec<String>>,
    pub notes: Option<String>,
    pub do_not_contact: Option<bool>,
}

/// `PATCH /api/fundraising/donors/{id}` with `{ tags, notes, do_not_contact }`
pub async fn edit(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<EditDonor>) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let tags = match b.tags {
        None => None,
        Some(list) => {
            let mut out: Vec<String> = Vec::new();
            for t in list {
                let t = t.trim().to_string();
                if t.is_empty() {
                    continue;
                }
                if t.chars().count() > 30 {
                    return Err(invalid("Tags can be up to 30 characters."));
                }
                if !out.iter().any(|o| o.eq_ignore_ascii_case(&t)) {
                    out.push(t);
                }
            }
            if out.len() > 20 {
                return Err(invalid("A donor can have up to 20 tags."));
            }
            Some(out)
        }
    };
    if let Some(n) = &b.notes {
        if n.chars().count() > 5000 {
            return Err(invalid("Please keep notes under 5,000 characters."));
        }
    }
    let tags_text = tags.as_ref().map(db::json_text).transpose()?;
    let (i, notes, dnc) = (id.clone(), b.notes.clone(), b.do_not_contact);
    let name: String = state
        .db
        .tx(move |tx| {
            let row: Option<(Option<String>, Option<String>)> = tx
                .query_row("SELECT first_name, last_name FROM ab_donors WHERE id = ?1", params![i], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            let Some((f, l)) = row else { return Err(not_found("donor")) };
            let now = time::now();
            if let Some(t) = &tags_text {
                tx.execute("UPDATE ab_donors SET tags_json = ?2, updated_at = ?3 WHERE id = ?1", params![i, t, now])?;
            }
            if let Some(n) = &notes {
                tx.execute("UPDATE ab_donors SET notes = NULLIF(?2,''), updated_at = ?3 WHERE id = ?1", params![i, n.trim(), now])?;
            }
            if let Some(d) = dnc {
                tx.execute("UPDATE ab_donors SET do_not_contact = ?2, updated_at = ?3 WHERE id = ?1", params![i, d as i64, now])?;
            }
            Ok(full_name(f.as_deref(), l.as_deref()))
        })
        .await?;
    let what = match (tags.is_some(), b.notes.is_some(), b.do_not_contact) {
        (_, _, Some(true)) => "marked as do not contact".to_string(),
        (_, _, Some(false)) => "cleared the do not contact mark for".to_string(),
        (true, false, None) => "updated the tags for".to_string(),
        (false, true, None) => "updated the notes for".to_string(),
        _ => "updated".to_string(),
    };
    let summary = if what.starts_with("marked") {
        format!("{} {} {}", user.first_name(), "marked a donor as do not contact:", name)
    } else {
        format!("{} {} {}", user.first_name(), what, name)
    };
    audit::log(&state, Some(&user), "fundraising.donor.changed", &summary, Some(("donor", &id)), json!({})).await?;
    state.bus.publish("fundraising.donor.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------------------------------------------
// Compliance.

/// `GET /api/fundraising/compliance`: donors over the itemisation line, near or over a per-election limit, and gifts
/// missing a job or employer. A viewer gets the counts only.
pub async fn compliance(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let names = user.can(Perm::ViewDonors);
    let limits = Limits::load(&state).await?;
    let today = crate::today(&state);
    let out = state.db.call(move |c| compliance_for(c, &limits, today, names)).await?;
    Ok(Json(out))
}

pub fn compliance_for(c: &Connection, l: &Limits, today: hq_core::chrono::NaiveDate, names: bool) -> Result<Value> {
    // Per donor and election: net given, and the date of the gift that crossed the limit (for the 60-day countdown).
    let mut st = c.prepare(
        "SELECT c.donor_id, COALESCE(NULLIF(c.recipient_election,''),'') AS e, c.local_date,
                c.amount_cents - CASE WHEN c.status = 'refunded' THEN COALESCE(c.refund_cents, c.amount_cents)
                                      WHEN c.status = 'partially_refunded' THEN COALESCE(c.refund_cents, 0) ELSE 0 END AS net
         FROM ab_contributions c WHERE c.donor_id IS NOT NULL AND (?1 IS NULL OR c.local_date >= ?1)
         ORDER BY c.donor_id, e, c.paid_at",
    )?;
    let rows = st
        .query_map(params![l.cycle_start], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut per: HashMap<(String, String), (i64, Option<String>)> = HashMap::new();
    let mut cycle: HashMap<String, i64> = HashMap::new();
    for (d, e, date, net) in rows {
        let ent = per.entry((d.clone(), e)).or_insert((0, None));
        ent.0 += net;
        if ent.0 > l.per_election_cents && ent.1.is_none() {
            ent.1 = Some(date);
        }
        *cycle.entry(d).or_default() += net;
    }
    let near_line = l.per_election_cents * 8 / 10;
    let mut over: Vec<(String, String, i64, Option<String>)> = Vec::new();
    let mut near: Vec<(String, String, i64)> = Vec::new();
    for ((d, e), (net, crossed)) in &per {
        if *net > l.per_election_cents {
            over.push((d.clone(), e.clone(), *net, crossed.clone()));
        } else if *net >= near_line {
            near.push((d.clone(), e.clone(), *net));
        }
    }
    let itemized: Vec<(String, i64)> = cycle.iter().filter(|(_, v)| **v > l.itemize_cents).map(|(k, v)| (k.clone(), *v)).collect();
    // Itemized donors with no job or employer on their record.
    let mut missing: Vec<(String, i64)> = Vec::new();
    for (d, v) in &itemized {
        let (emp, occ): (Option<String>, Option<String>) =
            c.query_row("SELECT employer, occupation FROM ab_donors WHERE id = ?1", params![d], |r| Ok((r.get(0)?, r.get(1)?))).optional()?.unwrap_or((None, None));
        if emp.unwrap_or_default().trim().is_empty() || occ.unwrap_or_default().trim().is_empty() {
            missing.push((d.clone(), *v));
        }
    }
    let gifts_missing: i64 = db::one(
        c,
        "SELECT COUNT(*) FROM ab_contributions WHERE status = 'paid' AND (employer IS NULL OR TRIM(employer) = '' OR occupation IS NULL OR TRIM(occupation) = '')",
        [],
    )?;
    let person = |d: &str| -> Result<Value> {
        if !names {
            return Ok(json!({ "donor_id": null, "name": "A donor" }));
        }
        let r: Option<(Option<String>, Option<String>, Option<String>)> = c
            .query_row("SELECT first_name, last_name, email FROM ab_donors WHERE id = ?1", params![d], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()?;
        let (f, la, em) = r.unwrap_or((None, None, None));
        Ok(json!({ "donor_id": d, "name": full_name(f.as_deref(), la.as_deref()), "email": em }))
    };
    let mut over_items = Vec::new();
    over.sort_by(|a, b| b.2.cmp(&a.2));
    for (d, e, net, crossed) in &over {
        let mut p = person(d)?;
        let deadline = crossed
            .as_deref()
            .and_then(|s| hq_core::chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").ok())
            .map(|dt| dt + hq_core::chrono::Duration::days(60));
        p["election"] = json!(election_label(e));
        p["given_cents"] = json!(net);
        p["over_cents"] = json!(net - l.per_election_cents);
        p["fix_by"] = json!(deadline.map(crate::ymd));
        p["days_left"] = json!(deadline.map(|dl| (dl - today).num_days()));
        over_items.push(p);
    }
    let mut near_items = Vec::new();
    near.sort_by(|a, b| b.2.cmp(&a.2));
    for (d, e, net) in near.iter().take(100) {
        let mut p = person(d)?;
        p["election"] = json!(election_label(e));
        p["given_cents"] = json!(net);
        p["can_still_give_cents"] = json!(l.per_election_cents - net);
        near_items.push(p);
    }
    let mut missing_items = Vec::new();
    missing.sort_by(|a, b| b.1.cmp(&a.1));
    for (d, v) in missing.iter().take(200) {
        let mut p = person(d)?;
        p["cycle_cents"] = json!(v);
        missing_items.push(p);
    }
    Ok(json!({
        "limits": l,
        "itemized_count": itemized.len(),
        "itemized_cents": itemized.iter().map(|(_, v)| v).sum::<i64>(),
        "over_limit_count": over_items.len(),
        "near_limit_count": near.len(),
        "missing_job_count": missing.len(),
        "gifts_missing_job": gifts_missing,
        "over_limit": if names { json!(over_items) } else { json!([]) },
        "near_limit": if names { json!(near_items) } else { json!([]) },
        "missing_job": if names { json!(missing_items) } else { json!([]) },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_cells_are_safe() {
        assert_eq!(csv_cell("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
        assert_eq!(csv_cell("plain"), "plain");
        assert_eq!(csv_cell("a,b"), "\"a,b\"");
        assert_eq!(csv_cell("-5"), "'-5");
    }

    #[test]
    fn sort_is_whitelisted() {
        let mut m = HashMap::new();
        m.insert("sort".to_string(), "total; DROP TABLE ab_donors".to_string());
        assert!(donor_sort(&Q(m)).is_err());
        let mut m = HashMap::new();
        m.insert("dir".to_string(), "asc".to_string());
        assert_eq!(donor_sort(&Q(m)).unwrap(), "d.total_cents ASC, d.id ASC");
    }

    #[test]
    fn election_labels() {
        assert_eq!(election_label("P2026"), "Primary 2026");
        assert_eq!(election_label("general"), "General");
        assert_eq!(election_label(""), "This election");
    }
}
