//! Ref codes (link tags): what each one raised, what it cost and what came back per dollar; editing labels and
//! costs; the ActBlue link builder with tracked short links and QR codes.

use std::collections::HashMap;

use axum::http::{header, HeaderValue};
use axum::response::{IntoResponse, Response};
use hq_core::chrono::NaiveDate;
use hq_core::prelude::*;

use crate::stats::{bucket_of, buckets};
use crate::{today, ymd, Range, Q, DK};

pub const CHANNELS: [&str; 11] = ["instagram", "facebook", "email", "sms", "mail", "event", "door", "ads", "web", "dm", "other"];

/// `GET /api/fundraising/refcodes?from&to`
pub async fn list(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let q = Q(q);
    let r = Range::from_query(&q, today(&state))?;
    let tz = time::tz(&state);
    let show_archived = q.flag("archived").unwrap_or(false);
    let items = state.db.call(move |c| list_for(c, &r, tz, show_archived)).await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

pub fn list_for(c: &Connection, r: &Range, tz: hq_core::chrono_tz::Tz, show_archived: bool) -> Result<Vec<Value>> {
    let (start, end) = time::range_bounds_utc(&r.f(), &r.t(), tz)?;
    let gifts = db::rows(
        c,
        &format!(
            "SELECT COALESCE(NULLIF(refcode,''),'') AS code, SUM(amount_cents) AS raised_cents, COUNT(*) AS gifts,
                    COUNT(DISTINCT {DK}) AS donors, SUM(CASE WHEN recurring = 1 THEN 1 ELSE 0 END) AS recurring_gifts
             FROM ab_contributions WHERE local_date BETWEEN ?1 AND ?2 GROUP BY 1"
        ),
        params![r.f(), r.t()],
    )?;
    let mut by: HashMap<String, Value> = gifts.into_iter().map(|g| (g["code"].as_str().unwrap_or("").to_string(), g)).collect();
    let meta = db::rows(c, "SELECT code, label, channel, campaign, notes, archived FROM fr_refcodes", [])?;
    let mut meta_by: HashMap<String, Value> = HashMap::new();
    for m in meta {
        let code = m["code"].as_str().unwrap_or("").to_string();
        if !by.contains_key(&code) && (show_archived || m["archived"].as_i64() == Some(0)) {
            by.insert(code.clone(), json!({ "code": code, "raised_cents": 0, "gifts": 0, "donors": 0, "recurring_gifts": 0 }));
        }
        meta_by.insert(code, m);
    }
    // Codes that only exist on links so far still show, so a new link has a row before its first gift.
    let link_codes = db::rows(c, "SELECT DISTINCT refcode AS code FROM links WHERE refcode IS NOT NULL AND refcode <> ''", [])?;
    for l in link_codes {
        let code = l["code"].as_str().unwrap_or("").to_string();
        let archived = meta_by.get(&code).map(|m| m["archived"].as_i64() == Some(1)).unwrap_or(false);
        if !by.contains_key(&code) && (!archived || show_archived) {
            by.insert(code.clone(), json!({ "code": code, "raised_cents": 0, "gifts": 0, "donors": 0, "recurring_gifts": 0 }));
        }
    }
    let clicks: HashMap<String, i64> = {
        let mut st = c.prepare(
            "SELECT l.refcode, COUNT(*) FROM link_clicks k JOIN links l ON l.id = k.link_id
             WHERE l.refcode IS NOT NULL AND k.at >= ?1 AND k.at < ?2 GROUP BY l.refcode",
        )?;
        let v = st
            .query_map(params![start, end], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        v
    };
    let costs: HashMap<String, i64> = {
        let mut st = c.prepare("SELECT code, SUM(amount_cents) FROM fr_refcode_costs WHERE date BETWEEN ?1 AND ?2 GROUP BY code")?;
        let v = st
            .query_map(params![r.f(), r.t()], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        v
    };
    let last: HashMap<String, String> = {
        let mut st = c.prepare("SELECT COALESCE(NULLIF(refcode,''),''), MAX(paid_at) FROM ab_contributions GROUP BY 1")?;
        let v = st
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        v
    };
    let new_donors: HashMap<String, i64> = {
        let mut st = c.prepare(&format!(
            "WITH firsts AS (SELECT {DK} AS dk, MIN(paid_at) AS first_at FROM ab_contributions GROUP BY dk)
             SELECT COALESCE(NULLIF(c.refcode,''),''), COUNT(DISTINCT x.dk) FROM firsts x
             JOIN ab_contributions c ON COALESCE(c.donor_id, LOWER(c.email), c.lineitem_id) = x.dk AND c.paid_at = x.first_at
             WHERE c.local_date BETWEEN ?1 AND ?2 GROUP BY 1"
        ))?;
        let v = st
            .query_map(params![r.f(), r.t()], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        v
    };
    // A small trend per code: up to 12 buckets over the range.
    let by_kind = if r.days() <= 14 { "day" } else if r.days() <= 120 { "week" } else { "month" };
    let bks = buckets(r, by_kind);
    let idx: HashMap<NaiveDate, usize> = bks.iter().enumerate().map(|(i, d)| (*d, i)).collect();
    let mut trends: HashMap<String, Vec<i64>> = HashMap::new();
    {
        let mut st = c.prepare(
            "SELECT COALESCE(NULLIF(refcode,''),''), local_date, SUM(amount_cents) FROM ab_contributions
             WHERE local_date BETWEEN ?1 AND ?2 GROUP BY 1, 2",
        )?;
        let rows = st.query_map(params![r.f(), r.t()], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?))
        })?;
        for x in rows {
            let (code, d, cents) = x?;
            let Ok(day) = NaiveDate::parse_from_str(&d, "%Y-%m-%d") else { continue };
            if let Some(&i) = idx.get(&bucket_of(day, by_kind)) {
                trends.entry(code).or_insert_with(|| vec![0; bks.len()])[i] += cents;
            }
        }
    }
    let mut items: Vec<Value> = by
        .into_iter()
        .filter(|(code, _)| show_archived || meta_by.get(code).map(|m| m["archived"].as_i64() != Some(1)).unwrap_or(true))
        .map(|(code, g)| {
            let m = meta_by.get(&code);
            let raised = g["raised_cents"].as_i64().unwrap_or(0);
            let n = g["gifts"].as_i64().unwrap_or(0);
            let cost = costs.get(&code).copied().unwrap_or(0);
            let label = m.and_then(|m| m["label"].as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string());
            json!({
                "code": code,
                "label": label.unwrap_or_else(|| if code.is_empty() { "No link tag".into() } else { code.clone() }),
                "has_label": m.and_then(|m| m["label"].as_str()).map(|s| !s.is_empty()).unwrap_or(false),
                "channel": m.and_then(|m| m["channel"].as_str()),
                "campaign": m.and_then(|m| m["campaign"].as_str()),
                "notes": m.and_then(|m| m["notes"].as_str()),
                "archived": m.map(|m| m["archived"].as_i64() == Some(1)).unwrap_or(false),
                "raised_cents": raised,
                "gifts": n,
                "donors": g["donors"],
                "new_donors": new_donors.get(&code).copied().unwrap_or(0),
                "avg_cents": if n > 0 { raised / n } else { 0 },
                "recurring_share": if n > 0 { g["recurring_gifts"].as_i64().unwrap_or(0) as f64 / n as f64 } else { 0.0 },
                "cost_cents": cost,
                "return_ratio": if cost > 0 { json!(raised as f64 / cost as f64) } else { Value::Null },
                "clicks": clicks.get(&code).copied().unwrap_or(0),
                "last_gift_at": last.get(&code),
                "trend": trends.remove(&code).unwrap_or_else(|| vec![0; bks.len()]),
            })
        })
        .collect();
    items.sort_by(|a, b| {
        b["raised_cents"].as_i64().cmp(&a["raised_cents"].as_i64()).then(a["code"].as_str().cmp(&b["code"].as_str()))
    });
    Ok(items)
}

fn code_param(code: &str) -> Result<String> {
    // The empty ref code is written "none" in addresses.
    if code == "none" {
        return Ok(String::new());
    }
    links::clean_refcode(code)
}

/// `GET /api/fundraising/refcodes/{code}?from&to`: one code with its daily series, forms, costs and links.
pub async fn detail(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(code): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let code = code_param(&code)?;
    let q = Q(q);
    let r = Range::from_query(&q, today(&state))?;
    let tz = time::tz(&state);
    let cfg = state.cfg.clone();
    let out = state
        .db
        .call(move |c| {
            let all = list_for(c, &r, tz, true)?;
            let row = all.into_iter().find(|x| x["code"].as_str() == Some(code.as_str())).unwrap_or_else(|| {
                json!({ "code": code, "label": if code.is_empty() { "No link tag".to_string() } else { code.clone() }, "raised_cents": 0,
                        "gifts": 0, "donors": 0, "avg_cents": 0, "cost_cents": 0, "clicks": 0, "return_ratio": null })
            });
            let by = if r.days() <= 92 { "day" } else if r.days() <= 400 { "week" } else { "month" };
            let bks = buckets(&r, by);
            let idx: HashMap<NaiveDate, usize> = bks.iter().enumerate().map(|(i, d)| (*d, i)).collect();
            let mut cents = vec![0i64; bks.len()];
            let mut gifts = vec![0i64; bks.len()];
            {
                let mut st = c.prepare(
                    "SELECT local_date, SUM(amount_cents), COUNT(*) FROM ab_contributions
                     WHERE COALESCE(NULLIF(refcode,''),'') = ?1 AND local_date BETWEEN ?2 AND ?3 GROUP BY 1",
                )?;
                let rows = st.query_map(params![code, r.f(), r.t()], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?))
                })?;
                for x in rows {
                    let (d, cts, n) = x?;
                    if let Ok(day) = NaiveDate::parse_from_str(&d, "%Y-%m-%d") {
                        if let Some(&i) = idx.get(&bucket_of(day, by)) {
                            cents[i] += cts;
                            gifts[i] += n;
                        }
                    }
                }
            }
            let forms = db::rows(
                c,
                "SELECT COALESCE(NULLIF(form_name,''),'') AS form_name, SUM(amount_cents) AS raised_cents, COUNT(*) AS gifts
                 FROM ab_contributions WHERE COALESCE(NULLIF(refcode,''),'') = ?1 AND local_date BETWEEN ?2 AND ?3
                 GROUP BY 1 ORDER BY 2 DESC LIMIT 10",
                params![code, r.f(), r.t()],
            )?;
            let refcode2 = db::rows(
                c,
                "SELECT refcode2, SUM(amount_cents) AS raised_cents, COUNT(*) AS gifts
                 FROM ab_contributions WHERE COALESCE(NULLIF(refcode,''),'') = ?1 AND local_date BETWEEN ?2 AND ?3
                   AND refcode2 IS NOT NULL AND refcode2 <> '' AND refcode2 NOT LIKE 'hq\\_%' ESCAPE '\\'
                 GROUP BY 1 ORDER BY 2 DESC LIMIT 10",
                params![code, r.f(), r.t()],
            )?;
            let costs = db::rows(
                c,
                "SELECT id, date, amount_cents, note, created_at FROM fr_refcode_costs WHERE code = ?1 ORDER BY date DESC, created_at DESC",
                params![code],
            )?;
            let links_rows = db::rows(
                c,
                "SELECT id, code, url, label, clicks, created_at, source_type FROM links WHERE refcode = ?1 ORDER BY created_at DESC LIMIT 50",
                params![code],
            )?;
            let links_out: Vec<Value> = links_rows
                .into_iter()
                .map(|mut l| {
                    let short = cfg.url(&format!("/l/{}", l["code"].as_str().unwrap_or("")));
                    l["short_url"] = json!(short);
                    l
                })
                .collect();
            Ok(json!({
                "refcode": row, "from": r.f(), "to": r.t(),
                "series": { "by": by, "buckets": bks.iter().map(|d| ymd(*d)).collect::<Vec<_>>(), "cents": cents, "gifts": gifts },
                "forms": forms, "refcode2": refcode2, "costs": costs, "links": links_out,
            }))
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize, Default)]
pub struct EditRefcode {
    pub label: Option<String>,
    pub channel: Option<String>,
    pub campaign: Option<String>,
    pub notes: Option<String>,
    pub archived: Option<bool>,
}

fn clean_text(s: Option<String>, max: usize, what: &str) -> Result<Option<String>> {
    match s {
        None => Ok(None),
        Some(s) => {
            let t = s.trim().to_string();
            if t.chars().count() > max {
                return Err(invalid(format!("Please keep the {what} under {max} characters.")));
            }
            Ok(Some(t))
        }
    }
}

/// Saves what a ref code means. Used by `PATCH /refcodes/{code}` and the link builder.
pub fn upsert_meta(c: &Connection, code: &str, e: &EditRefcode, by: &str) -> Result<()> {
    if let Some(ch) = &e.channel {
        if !ch.is_empty() && !CHANNELS.contains(&ch.as_str()) {
            return Err(invalid("Please pick where this link is used from the list."));
        }
    }
    c.execute(
        "INSERT INTO fr_refcodes (code, created_at, created_by) VALUES (?1, ?2, ?3) ON CONFLICT(code) DO NOTHING",
        params![code, time::now(), by],
    )?;
    if let Some(v) = &e.label {
        c.execute("UPDATE fr_refcodes SET label = ?2 WHERE code = ?1", params![code, v])?;
    }
    if let Some(v) = &e.channel {
        c.execute("UPDATE fr_refcodes SET channel = NULLIF(?2,'') WHERE code = ?1", params![code, v])?;
    }
    if let Some(v) = &e.campaign {
        c.execute("UPDATE fr_refcodes SET campaign = NULLIF(?2,'') WHERE code = ?1", params![code, v])?;
    }
    if let Some(v) = &e.notes {
        c.execute("UPDATE fr_refcodes SET notes = NULLIF(?2,'') WHERE code = ?1", params![code, v])?;
    }
    if let Some(v) = e.archived {
        c.execute("UPDATE fr_refcodes SET archived = ?2 WHERE code = ?1", params![code, v as i64])?;
    }
    Ok(())
}

/// `PATCH /api/fundraising/refcodes/{code}` with `{ label, channel, campaign, notes, archived }`
pub async fn edit(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(code): Path<String>,
    Json(b): Json<EditRefcode>,
) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let code = links::clean_refcode(&code)?;
    let e = EditRefcode {
        label: clean_text(b.label, 80, "name")?,
        channel: b.channel.map(|s| s.trim().to_lowercase()),
        campaign: clean_text(b.campaign, 60, "group name")?,
        notes: clean_text(b.notes, 1000, "notes")?,
        archived: b.archived,
    };
    let (cc, by) = (code.clone(), user.id.clone());
    let archived = e.archived;
    state.db.tx(move |tx| upsert_meta(tx, &cc, &e, &by)).await?;
    let summary = match archived {
        Some(true) => format!("{} hid the link tag {}", user.first_name(), code),
        Some(false) => format!("{} brought back the link tag {}", user.first_name(), code),
        None => format!("{} updated the link tag {}", user.first_name(), code),
    };
    audit::log(&state, Some(&user), "fundraising.refcode.changed", &summary, Some(("refcode", &code)), json!({})).await?;
    state.bus.publish("fundraising.refcode.changed", json!({ "code": code }));
    Ok(Json(json!({ "code": code, "ok": true })))
}

/// `GET /api/fundraising/refcodes/{code}/costs`
pub async fn costs(State(state): State<AppState>, AuthUser(user): AuthUser, Path(code): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let code = links::clean_refcode(&code)?;
    let items = state
        .db
        .call(move |c| db::rows(c, "SELECT id, code, date, amount_cents, note, created_at FROM fr_refcode_costs WHERE code = ?1 ORDER BY date DESC", params![code]))
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

#[derive(Deserialize)]
pub struct NewCost {
    pub date: Option<String>,
    pub amount_cents: i64,
    pub note: Option<String>,
}

/// `POST /api/fundraising/refcodes/{code}/costs` with `{ date, amount_cents, note }`
pub async fn add_cost(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(code): Path<String>,
    Json(b): Json<NewCost>,
) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let code = links::clean_refcode(&code)?;
    if b.amount_cents <= 0 || b.amount_cents > 100_000_000_00 {
        return Err(invalid("Please enter what it cost, more than $0."));
    }
    let date = match b.date.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(d) => ymd(time::parse_date(d)?),
        None => ymd(today(&state)),
    };
    let note = clean_text(b.note, 200, "note")?.filter(|s| !s.is_empty());
    let id = ids::new_id("rcc");
    let (i, cc, by, amt) = (id.clone(), code.clone(), user.id.clone(), b.amount_cents);
    state
        .db
        .tx(move |tx| {
            upsert_meta(tx, &cc, &EditRefcode::default(), &by)?;
            tx.execute(
                "INSERT INTO fr_refcode_costs (id, code, date, amount_cents, note, created_by, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
                params![i, cc, date, amt, note, by, time::now()],
            )?;
            Ok(())
        })
        .await?;
    let summary = format!("{} added a {} cost to the link tag {}", user.first_name(), money::fmt(b.amount_cents), code);
    audit::log(&state, Some(&user), "fundraising.refcode.cost_added", &summary, Some(("refcode", &code)), json!({ "cost_id": id })).await?;
    state.bus.publish("fundraising.refcode.changed", json!({ "code": code }));
    Ok(Json(json!({ "id": id })))
}

/// `DELETE /api/fundraising/refcodes/costs/{id}`
pub async fn delete_cost(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let i = id.clone();
    let found: Option<(String, i64)> = state
        .db
        .tx(move |tx| {
            let row: Option<(String, i64)> = tx
                .query_row("SELECT code, amount_cents FROM fr_refcode_costs WHERE id = ?1", params![i], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            tx.execute("DELETE FROM fr_refcode_costs WHERE id = ?1", params![i])?;
            Ok(row)
        })
        .await?;
    let Some((code, amount)) = found else { return Err(not_found("cost")) };
    let summary = format!("{} removed a {} cost from the link tag {}", user.first_name(), money::fmt(amount), code);
    audit::log(&state, Some(&user), "fundraising.refcode.cost_removed", &summary, Some(("refcode", &code)), json!({})).await?;
    state.bus.publish("fundraising.refcode.changed", json!({ "code": code }));
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------------------------------------------
// The link builder.

/// `GET /api/fundraising/link-forms`: the donate pages the builder offers (the default first).
pub async fn link_forms(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let camp = Campaign::load(&state).await?;
    let default_url = camp.donate_url.clone();
    let items = state
        .db
        .call(move |c| {
            let rows = db::rows(
                c,
                "SELECT f.name, f.url, f.is_default, (SELECT COUNT(*) FROM ab_contributions x WHERE x.form_name = f.name) AS gifts
                 FROM ab_forms f WHERE f.archived = 0 ORDER BY f.is_default DESC, gifts DESC, f.name",
                [],
            )?;
            let mut out: Vec<Value> = Vec::new();
            if !default_url.trim().is_empty() {
                out.push(json!({ "name": "Campaign's main donate page", "url": default_url, "is_default": true }));
            }
            for r in rows {
                let name = r["name"].as_str().unwrap_or("").to_string();
                let url = r["url"].as_str().map(|s| s.to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| form_url(&name));
                if out.iter().any(|o| o["url"].as_str() == Some(url.as_str())) {
                    continue;
                }
                out.push(json!({ "name": name, "url": url, "is_default": r["is_default"].as_i64() == Some(1) && default_url.is_empty() }));
            }
            Ok(out)
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

/// The usual address of an ActBlue page from its name.
pub fn form_url(name: &str) -> String {
    let mut u = url::Url::parse("https://secure.actblue.com/donate/").expect("static url");
    u.path_segments_mut().expect("base").pop_if_empty().push(name.trim());
    u.to_string()
}

#[derive(Deserialize, Default, Clone)]
pub struct LinkSpec {
    /// The donate page address, or a page name.
    pub form: Option<String>,
    pub refcode: Option<String>,
    pub amount_cents: Option<i64>,
    /// Replaces the amount buttons (seen as `amounts=5,10,25` in real campaign links).
    #[serde(default)]
    pub amounts: Vec<i64>,
    /// Pre-ticks the monthly option (`recurring=1`).
    #[serde(default)]
    pub recurring: bool,
    /// Express Lane: a donor signed in to ActBlue Express gives on one tap (`express_lane=true`, needs an amount).
    #[serde(default)]
    pub express: bool,
    pub label: Option<String>,
    pub channel: Option<String>,
    pub campaign: Option<String>,
}

/// The page address with `express_lane` and `amounts` added (refcode, amount and recurring are added by the kernel).
pub fn base_with_extras(form: &str, spec: &LinkSpec) -> Result<String> {
    let mut u = url::Url::parse(form.trim()).map_err(|_| invalid("Please pick an ActBlue page, or paste its full address."))?;
    if u.scheme() != "https" || u.host_str() != Some("secure.actblue.com") {
        return Err(invalid("Donate links must go to an ActBlue page (an address starting with https://secure.actblue.com/)."));
    }
    let drop = ["express_lane", "amounts"];
    let kept: Vec<(String, String)> = u.query_pairs().filter(|(k, _)| !drop.contains(&k.as_ref())).map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    {
        let mut q = u.query_pairs_mut();
        q.clear();
        for (k, v) in &kept {
            q.append_pair(k, v);
        }
        if !spec.amounts.is_empty() {
            let list: Vec<String> = spec.amounts.iter().map(|c| money::dollars_param(*c)).collect();
            q.append_pair("amounts", &list.join(","));
        }
        if spec.express {
            q.append_pair("express_lane", "true");
        }
    }
    if u.query() == Some("") {
        u.set_query(None);
    }
    Ok(u.to_string())
}

fn check_spec(spec: &LinkSpec) -> Result<(String, Option<String>)> {
    let form = spec.form.as_deref().map(str::trim).filter(|s| !s.is_empty()).ok_or_else(|| invalid("Please pick which ActBlue page the link opens."))?;
    let form = if form.starts_with("http") { form.to_string() } else { form_url(form) };
    let refcode = match spec.refcode.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(r) => Some(links::clean_refcode(r)?),
        None => None,
    };
    if let Some(a) = spec.amount_cents {
        if a < 100 || a > 1_000_000_00 {
            return Err(invalid("Please pick an amount of at least $1."));
        }
    }
    if spec.amounts.len() > 8 || spec.amounts.iter().any(|a| *a < 100 || *a > 1_000_000_00) {
        return Err(invalid("Amount buttons need to be between $1 and $1,000,000, at most eight of them."));
    }
    if spec.express && spec.amount_cents.is_none() {
        return Err(invalid("Express Lane links need an amount, because the gift happens on one tap."));
    }
    Ok((form, refcode))
}

/// The plain address (no tracking) for a spec.
pub fn plain_address(spec: &LinkSpec) -> Result<String> {
    let (form, refcode) = check_spec(spec)?;
    let base = base_with_extras(&form, spec)?;
    links::donate_url(&base, refcode.as_deref(), None, spec.amount_cents, spec.recurring)
}

/// `POST /api/fundraising/links/build` with a link spec: the address, without saving anything.
pub async fn build_preview(AuthUser(user): AuthUser, Json(spec): Json<LinkSpec>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let url = plain_address(&spec)?;
    Ok(Json(json!({ "url": url })))
}

fn link_json(l: &links::Link, gifts: i64, raised: i64) -> Value {
    json!({
        "id": l.id, "code": l.code, "short_url": l.short_url, "url": l.url, "label": l.label, "refcode": l.refcode,
        "clicks": l.clicks, "created_at": l.created_at, "gifts": gifts, "raised_cents": raised,
        "qr_svg": format!("/api/fundraising/links/{}/qr.svg", l.id),
        "qr_png": format!("/api/fundraising/links/{}/qr.png", l.id),
    })
}

/// `POST /api/fundraising/links` with a link spec: saves what the code means and makes a tracked short link.
pub async fn create_link(State(state): State<AppState>, AuthUser(user): AuthUser, Json(spec): Json<LinkSpec>) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let (form, refcode) = check_spec(&spec)?;
    let Some(refcode) = refcode else {
        return Err(invalid("Please give the link a tag (a short word such as ig_bio), so you can see what it raised."));
    };
    let label = clean_text(spec.label.clone(), 80, "name")?.filter(|s| !s.is_empty());
    let base = base_with_extras(&form, &spec)?;
    let plain = links::donate_url(&base, Some(&refcode), None, spec.amount_cents, spec.recurring)?;
    let meta = EditRefcode {
        label: label.clone(),
        channel: spec.channel.clone().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()),
        campaign: clean_text(spec.campaign.clone(), 60, "group name")?.filter(|s| !s.is_empty()),
        notes: None,
        archived: None,
    };
    let (rc, by) = (refcode.clone(), user.id.clone());
    // Only fill in a name, channel or group the code does not have yet.
    state
        .db
        .tx(move |tx| {
            let existing: Option<(Option<String>, Option<String>, Option<String>)> = tx
                .query_row("SELECT label, channel, campaign FROM fr_refcodes WHERE code = ?1", params![rc], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()?;
            let keep = |cur: Option<String>, new: Option<String>| match cur.filter(|s| !s.is_empty()) {
                Some(_) => None,
                None => new,
            };
            let e = match existing {
                Some((l, ch, ca)) => EditRefcode { label: keep(l, meta.label), channel: keep(ch, meta.channel), campaign: keep(ca, meta.campaign), notes: None, archived: Some(false) },
                None => meta,
            };
            upsert_meta(tx, &rc, &e, &by)
        })
        .await?;
    let link = links::create(
        &state,
        links::NewLink {
            url: base,
            kind: "donate".into(),
            label: label.clone().or_else(|| Some(refcode.clone())),
            refcode: Some(refcode.clone()),
            source_type: Some("fundraising".into()),
            created_by: Some(user.id.clone()),
            amount_cents: spec.amount_cents,
            recurring: spec.recurring,
            ..Default::default()
        },
    )
    .await?;
    let summary = format!("{} made a donate link tagged {}", user.first_name(), refcode);
    audit::log(&state, Some(&user), "fundraising.link.created", &summary, Some(("link", &link.id)), json!({ "refcode": refcode })).await?;
    state.bus.publish("fundraising.link.created", json!({ "id": link.id, "code": refcode }));
    let mut out = link_json(&link, 0, 0);
    out["plain_url"] = json!(plain);
    Ok(Json(out))
}

/// `GET /api/fundraising/links`: donate links made here (and by flows and broadcasts), with clicks and gifts.
pub async fn links(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let q = Q(q);
    let limit = q.int("limit", "the number of links")?.unwrap_or(50).clamp(1, 200);
    let refcode = q.get("refcode").map(links::clean_refcode).transpose()?;
    let cfg = state.cfg.clone();
    let items = state
        .db
        .call(move |c| {
            let mut st = c.prepare(
                "SELECT l.id, (SELECT COUNT(*) FROM attributions a WHERE a.link_id = l.id),
                        (SELECT COALESCE(SUM(a.amount_cents),0) FROM attributions a WHERE a.link_id = l.id)
                 FROM links l WHERE l.kind = 'donate' AND l.contact_id IS NULL AND (?1 IS NULL OR l.refcode = ?1)
                 ORDER BY l.created_at DESC LIMIT ?2",
            )?;
            let ids = st
                .query_map(params![refcode, limit], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut out = Vec::new();
            for (id, n, cents) in ids {
                let code: String = c.query_row("SELECT code FROM links WHERE id = ?1", params![id], |r| r.get(0))?;
                if let Some(l) = links::get_by_code(c, &cfg, &code)? {
                    out.push(link_json(&l, n, cents));
                }
            }
            Ok(out)
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

async fn link_short_url(state: &AppState, id: String) -> Result<String> {
    let cfg = state.cfg.clone();
    state
        .db
        .call(move |c| {
            let code: Option<String> = c.query_row("SELECT code FROM links WHERE id = ?1", params![id], |r| r.get(0)).optional()?;
            let Some(code) = code else { return Err(not_found("link")) };
            Ok(cfg.url(&format!("/l/{code}")))
        })
        .await
}

fn svg_reply(svg: String, name: &str) -> Response {
    let mut r = svg.into_response();
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/svg+xml"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=300"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    if let Ok(v) = HeaderValue::from_str(&format!("inline; filename=\"{name}.svg\"")) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    r
}

fn png_reply(png: Vec<u8>, name: &str) -> Response {
    let mut r = png.into_response();
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=300"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    if let Ok(v) = HeaderValue::from_str(&format!("inline; filename=\"{name}.png\"")) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    r
}

/// `GET /api/fundraising/links/{id}/qr.svg`
pub async fn link_qr_svg(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Response> {
    user.need(Perm::ViewMoney)?;
    let short = link_short_url(&state, id).await?;
    Ok(svg_reply(crate::qr::svg(&short, 320)?, "donate-qr"))
}

/// `GET /api/fundraising/links/{id}/qr.png`
pub async fn link_qr_png(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Response> {
    user.need(Perm::ViewMoney)?;
    let short = link_short_url(&state, id).await?;
    Ok(png_reply(crate::qr::png(&short, 12)?, "donate-qr"))
}

fn qr_text(q: &Q) -> Result<String> {
    let t = q.get("text").ok_or_else(|| invalid("Please give the address for the QR code."))?;
    let u = url::Url::parse(t).map_err(|_| invalid("QR codes here are for web addresses."))?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err(invalid("QR codes here are for web addresses."));
    }
    Ok(t.to_string())
}

/// `GET /api/fundraising/qr.svg?text=<address>`
pub async fn qr_svg(AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Response> {
    user.need(Perm::ViewMoney)?;
    let t = qr_text(&Q(q))?;
    Ok(svg_reply(crate::qr::svg(&t, 320)?, "qr"))
}

/// `GET /api/fundraising/qr.png?text=<address>`
pub async fn qr_png(AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Response> {
    user.need(Perm::ViewMoney)?;
    let t = qr_text(&Q(q))?;
    Ok(png_reply(crate::qr::png(&t, 12)?, "qr"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_addresses() {
        let spec = LinkSpec {
            form: Some("https://secure.actblue.com/donate/jane-doe".into()),
            refcode: Some("IG_Bio".into()),
            amount_cents: Some(2500),
            amounts: vec![1000, 2500, 5000],
            recurring: true,
            express: true,
            ..Default::default()
        };
        let u = plain_address(&spec).unwrap();
        assert!(u.starts_with("https://secure.actblue.com/donate/jane-doe?"));
        assert!(u.contains("amounts=10%2C25%2C50") || u.contains("amounts=10,25,50"), "{u}");
        assert!(u.contains("express_lane=true"));
        assert!(u.contains("refcode=ig_bio"));
        assert!(u.contains("amount=25"));
        assert!(u.contains("recurring=1"));
        let by_name = LinkSpec { form: Some("jane doe".into()), ..Default::default() };
        assert_eq!(plain_address(&by_name).unwrap(), "https://secure.actblue.com/donate/jane%20doe");
        let elsewhere = LinkSpec { form: Some("https://evil.example/donate".into()), ..Default::default() };
        assert!(plain_address(&elsewhere).is_err());
        let express_no_amount = LinkSpec { form: Some("x".into()), express: true, ..Default::default() };
        assert!(plain_address(&express_no_amount).is_err());
    }
}
