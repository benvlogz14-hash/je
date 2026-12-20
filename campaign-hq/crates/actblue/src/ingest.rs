//! The ONE ingest every path goes through (CSV upload, CSV API, webhooks, sample data).
//!
//! - Idempotent by line item id: the same gift twice is an update (or nothing), never a second gift.
//! - CSVs are ActBlue's source of truth: once a CSV has confirmed a gift, a webhook only fills blanks.
//! - A refund marks the gift refunded and is never undone by an older "paid" copy.
//! - Keeps `ab_donors`, `ab_recurring` and `ab_forms` current, computes `local_date` in the campaign zone and calls
//!   `links::attribute` so a gift through one of our tracked links is tied to the person and the flow.
//!
//! Everything here runs inside a transaction the caller holds; events and notices go out after it commits.

use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use hq_core::prelude::*;
use rusqlite::types::Value as Sql;
use std::collections::HashMap;

use crate::model::*;

/// What the ingest did with one record.
#[derive(Clone, Debug, PartialEq)]
pub enum Did {
    New,
    Updated,
    Unchanged,
}

#[derive(Clone, Debug)]
pub struct Outcome {
    pub did: Did,
    /// The line item id (gifts) or receipt id (cancellations).
    pub id: String,
    pub donor_id: Option<String>,
    pub amount_cents: i64,
    pub paid_at: Option<String>,
    pub is_gift: bool,
}

/// The context of one run.
#[derive(Clone, Debug)]
pub struct Ctx {
    pub tz: Tz,
    pub source: Source,
    pub import_id: Option<String>,
    pub webhook_event_id: Option<String>,
    pub now: String,
}

impl Ctx {
    pub fn new(tz: Tz, source: Source) -> Ctx {
        Ctx {
            tz,
            source,
            import_id: None,
            webhook_event_id: None,
            now: time::now(),
        }
    }
}

/// The data columns of `ab_contributions` the ingest writes, in order. (Names are fixed constants: the SQL built from
/// them never contains outside text.)
const COLS: &[&str] = &[
    "receipt_id",
    "paid_at",
    "amount_cents",
    "fee_cents",
    "kind",
    "recurring",
    "recurring_period",
    "recurring_duration",
    "recurrence_number",
    "recurring_amount_cents",
    "first_name",
    "last_name",
    "email",
    "phone",
    "addr1",
    "addr2",
    "city",
    "state",
    "zip",
    "country",
    "occupation",
    "employer",
    "refcode",
    "refcode2",
    "refcodes_json",
    "form_name",
    "form_kind",
    "form_owner",
    "partner",
    "recipient",
    "entity_id",
    "recipient_election",
    "ab_test_name",
    "ab_test_variation",
    "is_express",
    "express_signup",
    "is_mobile",
    "payment_method",
    "card_type",
    "text_opt_in",
    "gift_declined",
    "gift_identifier",
    "custom_fields_json",
    "disbursement_id",
    "disbursed_at",
];

/// Columns handled by their own rules (not the plain merge).
const OWN: &[&str] = &[
    "local_date",
    "status",
    "refunded_at",
    "refund_cents",
    "raw_json",
    "donor_id",
];

fn t(v: &Option<String>) -> Sql {
    v.clone().map(Sql::Text).unwrap_or(Sql::Null)
}
fn i(v: Option<i64>) -> Sql {
    v.map(Sql::Integer).unwrap_or(Sql::Null)
}
fn fl(v: Option<bool>) -> Sql {
    v.map(|b| Sql::Integer(b as i64)).unwrap_or(Sql::Null)
}
fn dt(v: Option<DateTime<Utc>>) -> Sql {
    v.map(|d| Sql::Text(time::fmt(d))).unwrap_or(Sql::Null)
}

fn values(g: &Gift) -> HashMap<&'static str, Sql> {
    let mut m = HashMap::new();
    let custom = if g.custom_fields.is_empty() {
        None
    } else {
        Some(
            serde_json::to_string(
                &g.custom_fields
                    .iter()
                    .map(|(l, a)| json!({ "label": l, "answer": a }))
                    .collect::<Vec<_>>(),
            )
            .unwrap_or_default(),
        )
    };
    let email = g.email.as_ref().map(|e| e.trim().to_string());
    m.insert("receipt_id", t(&g.receipt_id));
    m.insert("paid_at", Sql::Text(time::fmt(g.paid_at)));
    m.insert("amount_cents", Sql::Integer(g.amount_cents));
    m.insert("fee_cents", i(g.fee_cents));
    m.insert("kind", t(&g.kind));
    m.insert("recurring", fl(g.recurring));
    m.insert("recurring_period", t(&g.recurring_period));
    m.insert("recurring_duration", i(g.recurring_duration));
    m.insert("recurrence_number", i(g.recurrence_number));
    m.insert("recurring_amount_cents", i(g.recurring_amount_cents));
    m.insert("first_name", t(&g.first_name));
    m.insert("last_name", t(&g.last_name));
    m.insert("email", t(&email));
    m.insert("phone", t(&g.phone));
    m.insert("addr1", t(&g.addr1));
    m.insert("addr2", t(&g.addr2));
    m.insert("city", t(&g.city));
    m.insert("state", t(&g.state));
    m.insert("zip", t(&g.zip));
    m.insert("country", t(&g.country));
    m.insert("occupation", t(&g.occupation));
    m.insert("employer", t(&g.employer));
    m.insert("refcode", t(&g.refcode));
    m.insert("refcode2", t(&g.refcode2));
    m.insert(
        "refcodes_json",
        g.refcodes_extra
            .as_ref()
            .map(|x| Sql::Text(Value::Object(x.clone()).to_string()))
            .unwrap_or(Sql::Null),
    );
    m.insert("form_name", t(&g.form_name));
    m.insert("form_kind", t(&g.form_kind));
    m.insert("form_owner", t(&g.form_owner));
    m.insert("partner", t(&g.partner));
    m.insert("recipient", t(&g.recipient));
    m.insert("entity_id", t(&g.entity_id));
    m.insert("recipient_election", t(&g.recipient_election));
    m.insert("ab_test_name", t(&g.ab_test_name));
    m.insert("ab_test_variation", t(&g.ab_test_variation));
    m.insert("is_express", fl(g.is_express));
    m.insert("express_signup", fl(g.express_signup));
    m.insert("is_mobile", fl(g.is_mobile));
    m.insert("payment_method", t(&g.payment_method));
    m.insert("card_type", t(&g.card_type));
    m.insert("text_opt_in", fl(g.text_opt_in));
    m.insert("gift_declined", fl(g.gift_declined));
    m.insert("gift_identifier", t(&g.gift_identifier));
    m.insert("custom_fields_json", custom.map(Sql::Text).unwrap_or(Sql::Null));
    m.insert("disbursement_id", t(&g.disbursement_id));
    m.insert("disbursed_at", dt(g.disbursed_at));
    m
}

fn is_null(v: &Sql) -> bool {
    match v {
        Sql::Null => true,
        Sql::Text(s) => s.trim().is_empty(),
        _ => false,
    }
}

fn as_text(v: &Sql) -> Option<String> {
    match v {
        Sql::Text(s) if !s.trim().is_empty() => Some(s.clone()),
        Sql::Integer(n) => Some(n.to_string()),
        _ => None,
    }
}

fn as_int(v: &Sql) -> Option<i64> {
    match v {
        Sql::Integer(n) => Some(*n),
        Sql::Text(s) => s.parse().ok(),
        _ => None,
    }
}

/// The existing row's columns, by name.
fn existing(tx: &Connection, lineitem_id: &str) -> Result<Option<HashMap<String, Sql>>> {
    let mut st = tx.prepare_cached("SELECT * FROM ab_contributions WHERE lineitem_id = ?1")?;
    let names: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
    let row = st
        .query_row([lineitem_id], |r| {
            let mut m = HashMap::new();
            for (k, n) in names.iter().enumerate() {
                m.insert(n.clone(), r.get::<_, Sql>(k)?);
            }
            Ok(m)
        })
        .optional()?;
    Ok(row)
}

/// Ingests one record. Must run inside a transaction.
pub fn ingest(tx: &Connection, ctx: &Ctx, rec: &Record) -> Result<Outcome> {
    match rec {
        Record::Gift(g) => ingest_gift(tx, ctx, g),
        Record::Cancel(c) => ingest_cancel(tx, ctx, c),
    }
}

fn ingest_gift(tx: &Connection, ctx: &Ctx, g: &Gift) -> Result<Outcome> {
    let id = g.lineitem_id.trim().to_string();
    let incoming = values(g);
    let old = existing(tx, &id)?;
    let csv_seen = old
        .as_ref()
        .map(|o| !is_null(o.get("csv_seen_at").unwrap_or(&Sql::Null)))
        .unwrap_or(false);
    // A webhook arriving after a CSV confirmed the gift only fills blanks; anything else overwrites with what it has.
    let webhook_fills_only = ctx.source == Source::Webhook && csv_seen;

    let mut merged: HashMap<&'static str, Sql> = HashMap::new();
    for c in COLS {
        let inc = incoming.get(c).cloned().unwrap_or(Sql::Null);
        let cur = old
            .as_ref()
            .and_then(|o| o.get(*c).cloned())
            .unwrap_or(Sql::Null);
        let v = if webhook_fills_only {
            if is_null(&cur) {
                inc
            } else {
                cur
            }
        } else if is_null(&inc) {
            cur
        } else {
            inc
        };
        merged.insert(c, v);
    }

    // Refunds stick: a refund record sets them; anything else keeps what is there.
    let old_status = old
        .as_ref()
        .and_then(|o| o.get("status"))
        .and_then(as_text)
        .unwrap_or_else(|| "paid".into());
    let amount = as_int(&merged["amount_cents"]).unwrap_or(g.amount_cents);
    let (status, refunded_at, refund_cents) = if g.refunded {
        let at = g
            .refunded_at
            .map(time::fmt)
            .or_else(|| old.as_ref().and_then(|o| o.get("refunded_at")).and_then(as_text))
            .unwrap_or_else(|| ctx.now.clone());
        ("refunded".to_string(), Some(at), Some(amount))
    } else {
        (
            old_status.clone(),
            old.as_ref().and_then(|o| o.get("refunded_at")).and_then(as_text),
            old.as_ref().and_then(|o| o.get("refund_cents")).and_then(as_int),
        )
    };
    let paid_at_txt = as_text(&merged["paid_at"]).unwrap_or_else(|| time::fmt(g.paid_at));
    let paid_at = time::parse(&paid_at_txt).unwrap_or(g.paid_at);
    let local_date = time::local_date(paid_at, ctx.tz);

    // Did anything a person would notice change?
    let changed = match &old {
        None => true,
        Some(o) => {
            COLS.iter().any(|c| {
                let a = o.get(*c).cloned().unwrap_or(Sql::Null);
                let b = merged[c].clone();
                !(is_null(&a) && is_null(&b)) && a != b
            }) || old_status != status
                || o.get("refunded_at").and_then(as_text) != refunded_at
                || o.get("local_date").and_then(as_text).as_deref() != Some(local_date.as_str())
        }
    };

    let raw = if webhook_fills_only {
        old.as_ref()
            .and_then(|o| o.get("raw_json"))
            .and_then(as_text)
            .unwrap_or_else(|| g.raw.to_string())
    } else {
        g.raw.to_string()
    };

    // The donor: matched on the merged row (so a CSV's email joins a webhook's earlier name-only donor).
    let old_donor = old.as_ref().and_then(|o| o.get("donor_id")).and_then(as_text);
    let donor_id = find_or_make_donor(
        tx,
        ctx,
        as_text(&merged["email"]).as_deref(),
        as_text(&merged["first_name"]).as_deref(),
        as_text(&merged["last_name"]).as_deref(),
        as_text(&merged["zip"]).as_deref(),
    )?;

    let csv_seen_at: Option<String> = if ctx.source.is_csv() {
        Some(ctx.now.clone())
    } else {
        old.as_ref().and_then(|o| o.get("csv_seen_at")).and_then(as_text)
    };

    let did = if old.is_none() {
        Did::New
    } else if changed || old_donor != donor_id {
        Did::Updated
    } else {
        Did::Unchanged
    };

    // Write: every column, parameterised. Column names come from the fixed lists above.
    let mut names: Vec<&str> = vec!["lineitem_id"];
    let mut vals: Vec<Sql> = vec![Sql::Text(id.clone())];
    for c in COLS {
        names.push(c);
        vals.push(merged[c].clone());
    }
    let extra: Vec<(&str, Sql)> = vec![
        ("local_date", Sql::Text(local_date.clone())),
        ("status", Sql::Text(status.clone())),
        ("refunded_at", refunded_at.clone().map(Sql::Text).unwrap_or(Sql::Null)),
        ("refund_cents", i(refund_cents)),
        ("raw_json", Sql::Text(raw)),
        ("donor_id", donor_id.clone().map(Sql::Text).unwrap_or(Sql::Null)),
        ("csv_seen_at", csv_seen_at.map(Sql::Text).unwrap_or(Sql::Null)),
        ("updated_at", Sql::Text(ctx.now.clone())),
    ];
    debug_assert!(OWN.iter().all(|o| extra.iter().any(|(n, _)| n == o)));
    for (n, v) in extra {
        names.push(n);
        vals.push(v);
    }
    if old.is_none() {
        names.extend(["source", "import_id", "webhook_event_id", "created_at"]);
        vals.push(Sql::Text(ctx.source.as_str().into()));
        vals.push(t(&ctx.import_id));
        vals.push(t(&ctx.webhook_event_id));
        vals.push(Sql::Text(ctx.now.clone()));
        let marks: Vec<String> = (1..=names.len()).map(|k| format!("?{k}")).collect();
        let sql = format!(
            "INSERT INTO ab_contributions ({}) VALUES ({})",
            names.join(", "),
            marks.join(", ")
        );
        tx.execute(&sql, rusqlite::params_from_iter(vals.iter()))?;
    } else if did != Did::Unchanged || ctx.source.is_csv() {
        // An unchanged row still records that a CSV confirmed it.
        if did != Did::Unchanged && ctx.import_id.is_some() {
            names.push("import_id");
            vals.push(t(&ctx.import_id));
        }
        let sets: Vec<String> = names
            .iter()
            .enumerate()
            .skip(1)
            .map(|(k, n)| format!("{n} = ?{}", k + 1))
            .collect();
        let sql = format!(
            "UPDATE ab_contributions SET {} WHERE lineitem_id = ?1",
            sets.join(", ")
        );
        tx.execute(&sql, rusqlite::params_from_iter(vals.iter()))?;
    }

    // Keep everything that depends on this gift current.
    if let Some(form) = as_text(&merged["form_name"]) {
        tx.execute(
            "INSERT INTO ab_forms (name, kind, first_seen) VALUES (?1, ?2, ?3)
             ON CONFLICT(name) DO UPDATE SET
               kind = COALESCE(excluded.kind, ab_forms.kind),
               first_seen = CASE WHEN ab_forms.first_seen IS NULL OR excluded.first_seen < ab_forms.first_seen
                            THEN excluded.first_seen ELSE ab_forms.first_seen END",
            params![form, as_text(&merged["form_kind"]), paid_at_txt],
        )?;
    }
    if let Some(r) = as_text(&merged["receipt_id"]) {
        if as_int(&merged["recurring"]) == Some(1) {
            recompute_recurring(tx, &r)?;
        }
    }
    if let Some(d) = &donor_id {
        recompute_donor(tx, d)?;
    }
    if old_donor.is_some() && old_donor != donor_id {
        let od = old_donor.clone().unwrap_or_default();
        recompute_donor(tx, &od)?;
        drop_empty_donor(tx, &od)?;
    }
    if did == Did::New || as_text(&merged["refcode2"]).is_some() {
        let _ = links::attribute(
            tx,
            &id,
            as_text(&merged["refcode"]).as_deref(),
            as_text(&merged["refcode2"]).as_deref(),
            amount,
            &paid_at_txt,
        )?;
    }

    Ok(Outcome {
        did,
        id,
        donor_id,
        amount_cents: amount,
        paid_at: Some(paid_at_txt),
        is_gift: true,
    })
}

fn ingest_cancel(tx: &Connection, ctx: &Ctx, c: &Cancel) -> Result<Outcome> {
    let rid = c.receipt_id.trim().to_string();
    let old: Option<(String, Option<String>, Option<String>)> = tx
        .query_row(
            "SELECT status, cancelled_at, cancel_reason FROM ab_recurring WHERE id = ?1",
            [&rid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let status = if c.lapsed { "lapsed" } else { "cancelled" };
    let at = c
        .cancelled_at
        .map(time::fmt)
        .or_else(|| old.as_ref().and_then(|o| o.1.clone()))
        .unwrap_or_else(|| ctx.now.clone());
    // The donor this pledge belongs to: from its gifts, else from the names in the cancellation.
    let mut donor: Option<String> = tx
        .query_row(
            "SELECT donor_id FROM ab_contributions WHERE receipt_id = ?1 AND donor_id IS NOT NULL ORDER BY paid_at DESC LIMIT 1",
            [&rid],
            |r| r.get(0),
        )
        .optional()?;
    if donor.is_none() {
        donor = find_or_make_donor(
            tx,
            ctx,
            c.email.as_deref(),
            c.first_name.as_deref(),
            c.last_name.as_deref(),
            c.zip.as_deref(),
        )?;
    }
    let did = match &old {
        None => {
            let started = c
                .started_at
                .map(time::fmt)
                .unwrap_or_else(|| at.clone());
            tx.execute(
                "INSERT INTO ab_recurring (id, donor_id, started_at, amount_cents, period, duration, charges,
                   status, cancelled_at, form_name, refcode, cancel_reason)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    rid,
                    donor,
                    started,
                    c.amount_cents.unwrap_or(0),
                    c.period.clone().unwrap_or_else(|| "monthly".into()),
                    c.duration,
                    c.charges.unwrap_or(1).max(1),
                    status,
                    at,
                    c.form_name,
                    c.refcode,
                    c.reason
                ],
            )?;
            Did::New
        }
        Some((s, a, r)) => {
            let same = s == status && a.as_deref() == Some(at.as_str()) && (c.reason.is_none() || r == &c.reason);
            tx.execute(
                "UPDATE ab_recurring SET status = ?2, cancelled_at = ?3,
                   cancel_reason = COALESCE(?4, cancel_reason), donor_id = COALESCE(donor_id, ?5),
                   amount_cents = CASE WHEN amount_cents = 0 AND ?6 IS NOT NULL THEN ?6 ELSE amount_cents END,
                   charges = MAX(charges, COALESCE(?7, charges))
                 WHERE id = ?1",
                params![rid, status, at, c.reason, donor, c.amount_cents, c.charges],
            )?;
            if same {
                Did::Unchanged
            } else {
                Did::Updated
            }
        }
    };
    if let Some(d) = &donor {
        recompute_donor(tx, d)?;
    }
    Ok(Outcome {
        did,
        id: rid,
        donor_id: donor,
        amount_cents: c.amount_cents.unwrap_or(0),
        paid_at: None,
        is_gift: false,
    })
}

/// Lower-cased email, else `first|last|zip5` (lower case, single spaces). None when there is nothing to match on.
pub fn match_keys(
    email: Option<&str>,
    first: Option<&str>,
    last: Option<&str>,
    zip: Option<&str>,
) -> (Option<String>, Option<String>) {
    let clean = |s: Option<&str>| {
        s.map(|x| x.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase())
            .filter(|x| !x.is_empty())
    };
    let email = clean(email).filter(|e| e.contains('@'));
    let (f, l) = (clean(first), clean(last));
    let z: Option<String> = zip.map(|z| z.trim().chars().take(5).collect());
    let name = match (f, l) {
        (Some(f), Some(l)) => Some(format!("{f}|{l}|{}", z.unwrap_or_default())),
        _ => None,
    };
    (email, name)
}

fn find_or_make_donor(
    tx: &Connection,
    ctx: &Ctx,
    email: Option<&str>,
    first: Option<&str>,
    last: Option<&str>,
    zip: Option<&str>,
) -> Result<Option<String>> {
    let (ekey, nkey) = match_keys(email, first, last, zip);
    let by_key = |k: &str| -> Result<Option<String>> {
        Ok(tx
            .query_row("SELECT id FROM ab_donors WHERE match_key = ?1", [k], |r| r.get(0))
            .optional()?)
    };
    if let Some(e) = &ekey {
        if let Some(id) = by_key(e)? {
            return Ok(Some(id));
        }
        // A donor first seen without an email (a webhook that withheld it) takes the email key now.
        if let Some(n) = &nkey {
            let found: Option<String> = tx
                .query_row(
                    "SELECT id FROM ab_donors WHERE match_key = ?1 AND (email IS NULL OR email = '')",
                    [n],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(id) = found {
                tx.execute(
                    "UPDATE ab_donors SET match_key = ?2, email = ?3, updated_at = ?4 WHERE id = ?1",
                    params![id, e, e, ctx.now],
                )?;
                return Ok(Some(id));
            }
        }
        return make_donor(tx, ctx, e).map(Some);
    }
    if let Some(n) = &nkey {
        if let Some(id) = by_key(n)? {
            return Ok(Some(id));
        }
        // No email this time: the same name and ZIP as a donor we know by email is that donor.
        let parts: Vec<&str> = n.split('|').collect();
        let found: Option<String> = tx
            .query_row(
                "SELECT id FROM ab_donors WHERE lower(first_name) = ?1 AND lower(last_name) = ?2
                   AND substr(COALESCE(zip, ''), 1, 5) = ?3 ORDER BY created_at LIMIT 1",
                params![parts[0], parts[1], parts.get(2).copied().unwrap_or("")],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = found {
            return Ok(Some(id));
        }
        return make_donor(tx, ctx, n).map(Some);
    }
    Ok(None)
}

fn make_donor(tx: &Connection, ctx: &Ctx, key: &str) -> Result<String> {
    let id = ids::new_id("don");
    tx.execute(
        "INSERT INTO ab_donors (id, match_key, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
        params![id, key, ctx.now],
    )?;
    Ok(id)
}

/// Recomputes a donor's totals and profile from their gifts and pledges.
pub fn recompute_donor(tx: &Connection, donor_id: &str) -> Result<()> {
    tx.execute(
        "UPDATE ab_donors SET
           gift_count    = (SELECT COUNT(*) FROM ab_contributions WHERE donor_id = ?1 AND status != 'refunded'),
           total_cents   = (SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0) FROM ab_contributions WHERE donor_id = ?1),
           refund_cents  = (SELECT COALESCE(SUM(COALESCE(refund_cents, 0)), 0) FROM ab_contributions WHERE donor_id = ?1),
           largest_cents = (SELECT COALESCE(MAX(amount_cents), 0) FROM ab_contributions WHERE donor_id = ?1 AND status != 'refunded'),
           first_gift_at = (SELECT MIN(paid_at) FROM ab_contributions WHERE donor_id = ?1),
           last_gift_at  = (SELECT MAX(paid_at) FROM ab_contributions WHERE donor_id = ?1),
           first_refcode = (SELECT refcode FROM ab_contributions WHERE donor_id = ?1 AND refcode IS NOT NULL ORDER BY paid_at ASC LIMIT 1),
           last_refcode  = (SELECT refcode FROM ab_contributions WHERE donor_id = ?1 AND refcode IS NOT NULL ORDER BY paid_at DESC LIMIT 1),
           recurring_active = (SELECT COUNT(*) > 0 FROM ab_recurring WHERE donor_id = ?1 AND status = 'active'),
           recurring_cents  = (SELECT COALESCE(SUM(CASE WHEN period = 'weekly' THEN amount_cents * 52 / 12 ELSE amount_cents END), 0)
                               FROM ab_recurring WHERE donor_id = ?1 AND status = 'active'),
           updated_at = ?2
         WHERE id = ?1",
        params![donor_id, time::now()],
    )?;
    // Profile: the newest non-empty value of each field.
    for col in [
        "email",
        "first_name",
        "last_name",
        "phone",
        "addr1",
        "city",
        "state",
        "zip",
        "country",
        "occupation",
        "employer",
    ] {
        let sql = format!(
            "UPDATE ab_donors SET {col} = COALESCE((SELECT {col} FROM ab_contributions WHERE donor_id = ?1
               AND {col} IS NOT NULL AND {col} != '' ORDER BY paid_at DESC LIMIT 1), {col}) WHERE id = ?1"
        );
        tx.execute(&sql, [donor_id])?;
    }
    Ok(())
}

fn drop_empty_donor(tx: &Connection, donor_id: &str) -> Result<()> {
    tx.execute(
        "DELETE FROM ab_donors WHERE id = ?1
           AND NOT EXISTS (SELECT 1 FROM ab_contributions WHERE donor_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM ab_recurring WHERE donor_id = ?1)
           AND contact_id IS NULL AND (notes IS NULL OR notes = '') AND tags_json = '[]'",
        [donor_id],
    )?;
    Ok(())
}

/// Recomputes one recurring pledge from its charges (keyed by the receipt id, which stays the same for every charge).
pub fn recompute_recurring(tx: &Connection, receipt_id: &str) -> Result<()> {
    let agg: Option<(i64, String, String)> = tx
        .query_row(
            "SELECT COUNT(*), MIN(paid_at), MAX(paid_at) FROM ab_contributions
             WHERE receipt_id = ?1 AND recurring = 1 AND status != 'refunded'",
            [receipt_id],
            |r| {
                let n: i64 = r.get(0)?;
                Ok((n, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?))
            },
        )
        .optional()?
        .and_then(|(n, a, b)| Some((n, a?, b?)));
    let Some((charges, started, last)) = agg else {
        return Ok(());
    };
    let latest: (i64, Option<i64>, Option<String>, Option<i64>, Option<String>) = tx.query_row(
        "SELECT amount_cents, recurring_amount_cents, recurring_period, recurring_duration, donor_id
         FROM ab_contributions WHERE receipt_id = ?1 AND recurring = 1 ORDER BY paid_at DESC LIMIT 1",
        [receipt_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    let first: (Option<String>, Option<String>) = tx.query_row(
        "SELECT form_name, refcode FROM ab_contributions WHERE receipt_id = ?1 AND recurring = 1 ORDER BY paid_at ASC LIMIT 1",
        [receipt_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let amount = latest.1.unwrap_or(latest.0);
    let period = latest.2.filter(|p| p == "weekly" || p == "monthly").unwrap_or_else(|| "monthly".into());
    let duration = latest.3.filter(|d| *d > 0);
    let done = duration.map(|d| charges >= d).unwrap_or(false);
    tx.execute(
        "INSERT INTO ab_recurring (id, donor_id, started_at, amount_cents, period, duration, charges, last_charge_at,
           status, form_name, refcode)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(id) DO UPDATE SET
           donor_id = COALESCE(excluded.donor_id, ab_recurring.donor_id),
           started_at = MIN(excluded.started_at, ab_recurring.started_at),
           amount_cents = excluded.amount_cents, period = excluded.period,
           duration = COALESCE(excluded.duration, ab_recurring.duration),
           charges = MAX(excluded.charges, ab_recurring.charges), last_charge_at = excluded.last_charge_at,
           status = CASE WHEN ab_recurring.status IN ('cancelled', 'lapsed') THEN ab_recurring.status ELSE excluded.status END,
           form_name = COALESCE(ab_recurring.form_name, excluded.form_name),
           refcode = COALESCE(ab_recurring.refcode, excluded.refcode)",
        params![
            receipt_id,
            latest.4,
            started,
            amount,
            period,
            duration,
            charges,
            last,
            if done { "completed" } else { "active" },
            first.0,
            first.1
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys() {
        assert_eq!(
            match_keys(Some(" Avery@Example.COM "), Some("Avery"), Some("Sample"), Some("06103-1234")),
            (Some("avery@example.com".into()), Some("avery|sample|06103".into()))
        );
        assert_eq!(
            match_keys(None, Some("Mary  Ann"), Some("Sample"), None),
            (None, Some("mary ann|sample|".into()))
        );
        assert_eq!(match_keys(Some("not an email"), None, Some("X"), None), (None, None));
    }
}
