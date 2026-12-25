//! The ledger: categories, accounts, vendors, money in and out, recurring bills, bank CSV import and CSV export.

use chrono::NaiveDate;
use hq_core::prelude::*;
use rusqlite::types::Value as Sql;
use serde_json::Map;

use crate::calc;
use crate::common::{self, clean, csv_cell, csv_money, ds, FinSettings, Now};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/categories", get(list_categories).post(add_category))
        .route("/categories/{id}", patch(edit_category).delete(remove_category))
        .route("/accounts", get(list_accounts).post(add_account))
        .route("/accounts/{id}", patch(edit_account).delete(remove_account))
        .route("/vendors", get(list_vendors).post(add_vendor))
        .route("/vendors/{id}", patch(edit_vendor))
        .route("/transactions", get(list_transactions).post(add_transaction))
        .route("/transactions/export", get(export_transactions))
        .route("/transactions/{id}", get(get_transaction).patch(edit_transaction).delete(remove_transaction))
        .route("/transactions/{id}/restore", post(restore_transaction))
        .route("/recurring", get(list_recurring).post(add_recurring))
        .route("/recurring/run", post(run_recurring))
        .route("/recurring/{id}", patch(edit_recurring).delete(remove_recurring))
        .route("/import", post(import_preview))
        .route("/import/{id}", get(import_get))
        .route("/import/{id}/check", post(import_check))
        .route("/import/{id}/commit", post(import_commit))
}

const METHODS: &[&str] = &["card", "check", "ach", "cash", "in_kind", "other"];
const CONTRIBUTOR_TYPES: &[&str] = &["individual", "pac", "party", "candidate", "other"];
const TONES: &[&str] = &["mint", "sky", "peach", "lavender", "butter", "rose", "sage", "sand", "slate"];
const MAX_CENTS: i64 = 10_000_000_000; // $100 million

fn audit_money(cents: i64) -> String {
    if cents % 100 == 0 { money::fmt_whole(cents) } else { money::fmt(cents) }
}

// ---------------------------------------------------------------- categories

async fn list_categories(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let items = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT k.id, k.name, k.direction, k.group_name, k.tone, k.system_key, k.sort, k.archived, k.report_line, k.fec_code,
                        k.voter_contact, k.fundraising, k.share_bp, k.help,
                        (SELECT COUNT(*) FROM fin_transactions t WHERE t.category_id = k.id AND t.deleted_at IS NULL) AS used
                 FROM fin_categories k ORDER BY k.archived, k.direction, k.sort, k.name",
                [],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

#[derive(Deserialize, Default)]
struct CategoryIn {
    name: Option<String>,
    direction: Option<String>,
    group_name: Option<String>,
    tone: Option<String>,
    report_line: Option<String>,
    fec_code: Option<String>,
    voter_contact: Option<bool>,
    fundraising: Option<bool>,
    archived: Option<bool>,
    help: Option<String>,
}

fn check_tone(t: &Option<String>) -> Result<()> {
    if let Some(t) = t {
        if !TONES.contains(&t.as_str()) {
            return Err(invalid("Please pick one of the colours shown."));
        }
    }
    Ok(())
}

async fn add_category(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<CategoryIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let name = clean(b.name, 80).ok_or_else(|| invalid("Please give the category a name."))?;
    let dir = b.direction.unwrap_or_else(|| "out".into());
    if dir != "in" && dir != "out" {
        return Err(invalid("Please choose money in or money out."));
    }
    let tone = clean(b.tone, 20);
    check_tone(&tone)?;
    let id = ids::new_id("fcat");
    let (nid, n2) = (id.clone(), name.clone());
    let (group, line, fec, help) = (clean(b.group_name, 60), clean(b.report_line, 10), clean(b.fec_code, 6), clean(b.help, 200));
    let (vc, fr) = (b.voter_contact.unwrap_or(false) as i64, b.fundraising.unwrap_or(false) as i64);
    state
        .db
        .tx(move |tx| {
            let dup: i64 = db::one(tx, "SELECT COUNT(*) FROM fin_categories WHERE lower(name) = lower(?1) AND direction = ?2 AND archived = 0", params![n2, dir])?;
            if dup > 0 {
                return Err(conflict("There is already a category with that name."));
            }
            let sort: i64 = db::one(tx, "SELECT COALESCE(MAX(sort),0) + 1 FROM fin_categories", [])?;
            tx.execute(
                "INSERT INTO fin_categories (id, name, direction, group_name, tone, sort, report_line, fec_code, voter_contact, fundraising, help)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![nid, n2, dir, group, tone, sort, line, fec, vc, fr, help],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "finance.category.added", &format!("{} added the category {}", user.first_name(), name), Some(("category", &id)), json!({})).await?;
    state.bus.publish("finance.category.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

async fn edit_category(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<CategoryIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    check_tone(&b.tone)?;
    let name = match b.name {
        Some(n) => Some(clean(Some(n), 80).ok_or_else(|| invalid("Please give the category a name."))?),
        None => None,
    };
    let cid = id.clone();
    let label = state
        .db
        .tx(move |tx| {
            let cur: Option<String> = tx.query_row("SELECT name FROM fin_categories WHERE id = ?1", [&cid], |r| r.get(0)).optional()?;
            let cur = cur.ok_or_else(|| not_found("category"))?;
            if let Some(n) = &name {
                tx.execute("UPDATE fin_categories SET name = ?2 WHERE id = ?1", params![cid, n])?;
            }
            if let Some(v) = b.group_name {
                tx.execute("UPDATE fin_categories SET group_name = ?2 WHERE id = ?1", params![cid, clean(Some(v), 60)])?;
            }
            if let Some(v) = b.tone {
                tx.execute("UPDATE fin_categories SET tone = ?2 WHERE id = ?1", params![cid, v])?;
            }
            if let Some(v) = b.report_line {
                tx.execute("UPDATE fin_categories SET report_line = ?2 WHERE id = ?1", params![cid, clean(Some(v), 10)])?;
            }
            if let Some(v) = b.fec_code {
                tx.execute("UPDATE fin_categories SET fec_code = ?2 WHERE id = ?1", params![cid, clean(Some(v), 6)])?;
            }
            if let Some(v) = b.voter_contact {
                tx.execute("UPDATE fin_categories SET voter_contact = ?2 WHERE id = ?1", params![cid, v as i64])?;
            }
            if let Some(v) = b.fundraising {
                tx.execute("UPDATE fin_categories SET fundraising = ?2 WHERE id = ?1", params![cid, v as i64])?;
            }
            if let Some(v) = b.archived {
                tx.execute("UPDATE fin_categories SET archived = ?2 WHERE id = ?1", params![cid, v as i64])?;
            }
            if let Some(v) = b.help {
                tx.execute("UPDATE fin_categories SET help = ?2 WHERE id = ?1", params![cid, clean(Some(v), 200)])?;
            }
            Ok(name.unwrap_or(cur))
        })
        .await?;
    audit::log(&state, Some(&user), "finance.category.changed", &format!("{} changed the category {}", user.first_name(), label), Some(("category", &id)), json!({})).await?;
    state.bus.publish("finance.category.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

/// Removes an unused category; one already used is hidden instead (its history stays).
async fn remove_category(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let cid = id.clone();
    let (name, archived) = state
        .db
        .tx(move |tx| {
            let name: Option<String> = tx.query_row("SELECT name FROM fin_categories WHERE id = ?1", [&cid], |r| r.get(0)).optional()?;
            let name = name.ok_or_else(|| not_found("category"))?;
            let used: i64 = db::one(tx, "SELECT (SELECT COUNT(*) FROM fin_transactions WHERE category_id = ?1) + (SELECT COUNT(*) FROM fin_budgets WHERE category_id = ?1) + (SELECT COUNT(*) FROM fin_recurring WHERE category_id = ?1)", [&cid])?;
            if used > 0 {
                tx.execute("UPDATE fin_categories SET archived = 1 WHERE id = ?1", [&cid])?;
                Ok((name, true))
            } else {
                tx.execute("DELETE FROM fin_categories WHERE id = ?1", [&cid])?;
                Ok((name, false))
            }
        })
        .await?;
    let what = if archived { "hid" } else { "removed" };
    audit::log(&state, Some(&user), "finance.category.removed", &format!("{} {} the category {}", user.first_name(), what, name), Some(("category", &id)), json!({})).await?;
    state.bus.publish("finance.category.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id, "archived": archived })))
}

// ---------------------------------------------------------------- accounts

async fn list_accounts(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let now = Now::load(&state).await?;
    let paid_out = FinSettings::load(&state).await?.paid_out();
    let items = state.db.call(move |c| common::account_balances(c, now.today, now.tz, paid_out)).await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

#[derive(Deserialize, Default)]
struct AccountIn {
    name: Option<String>,
    kind: Option<String>,
    opening_cents: Option<i64>,
    opening_date: Option<String>,
    archived: Option<bool>,
}

fn check_account(kind: &Option<String>, opening: Option<i64>, date: &Option<String>) -> Result<()> {
    if let Some(k) = kind {
        if !["bank", "cash", "card", "other"].contains(&k.as_str()) {
            return Err(invalid("Please choose bank, cash, card or other."));
        }
    }
    if let Some(o) = opening {
        if o.abs() > MAX_CENTS {
            return Err(invalid("That opening balance is too large."));
        }
    }
    if let Some(d) = date.as_deref().filter(|d| !d.is_empty()) {
        time::parse_date(d)?;
    }
    Ok(())
}

async fn add_account(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<AccountIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let name = clean(b.name, 80).ok_or_else(|| invalid("Please give the account a name."))?;
    check_account(&b.kind, b.opening_cents, &b.opening_date)?;
    let id = ids::new_id("facc");
    let (nid, n2) = (id.clone(), name.clone());
    let kind = b.kind.unwrap_or_else(|| "bank".into());
    let opening = b.opening_cents.unwrap_or(0);
    // A starting balance always has a date: without one, older lines would be added on top of it.
    let today = Now::load(&state).await?.today;
    let date = b.opening_date.filter(|d| !d.trim().is_empty()).or_else(|| (opening != 0).then(|| ds(today)));
    state
        .db
        .tx(move |tx| {
            let sort: i64 = db::one(tx, "SELECT COALESCE(MAX(sort),0) + 1 FROM fin_accounts", [])?;
            tx.execute(
                "INSERT INTO fin_accounts (id, name, kind, opening_cents, opening_date, sort) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![nid, n2, kind, opening, date, sort],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "finance.account.added", &format!("{} added the account {}", user.first_name(), name), Some(("account", &id)), json!({})).await?;
    state.bus.publish("finance.account.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

async fn edit_account(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<AccountIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    check_account(&b.kind, b.opening_cents, &b.opening_date)?;
    let name = match b.name {
        Some(n) => Some(clean(Some(n), 80).ok_or_else(|| invalid("Please give the account a name."))?),
        None => None,
    };
    let aid = id.clone();
    let today = Now::load(&state).await?.today;
    let label = state
        .db
        .tx(move |tx| {
            let cur: Option<String> = tx.query_row("SELECT name FROM fin_accounts WHERE id = ?1", [&aid], |r| r.get(0)).optional()?;
            let cur = cur.ok_or_else(|| not_found("account"))?;
            if let Some(n) = &name {
                tx.execute("UPDATE fin_accounts SET name = ?2 WHERE id = ?1", params![aid, n])?;
            }
            if let Some(k) = b.kind {
                tx.execute("UPDATE fin_accounts SET kind = ?2 WHERE id = ?1", params![aid, k])?;
            }
            if let Some(o) = b.opening_cents {
                tx.execute("UPDATE fin_accounts SET opening_cents = ?2 WHERE id = ?1", params![aid, o])?;
            }
            if let Some(d) = b.opening_date {
                let d = Some(d).filter(|d| !d.trim().is_empty());
                tx.execute("UPDATE fin_accounts SET opening_date = ?2 WHERE id = ?1", params![aid, d])?;
            }
            tx.execute("UPDATE fin_accounts SET opening_date = ?2 WHERE id = ?1 AND opening_cents != 0 AND opening_date IS NULL", params![aid, ds(today)])?;
            if let Some(a) = b.archived {
                tx.execute("UPDATE fin_accounts SET archived = ?2 WHERE id = ?1", params![aid, a as i64])?;
            }
            Ok(name.unwrap_or(cur))
        })
        .await?;
    audit::log(&state, Some(&user), "finance.account.changed", &format!("{} changed the account {}", user.first_name(), label), Some(("account", &id)), json!({})).await?;
    state.bus.publish("finance.account.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

async fn remove_account(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let aid = id.clone();
    let (name, archived) = state
        .db
        .tx(move |tx| {
            let name: Option<String> = tx.query_row("SELECT name FROM fin_accounts WHERE id = ?1", [&aid], |r| r.get(0)).optional()?;
            let name = name.ok_or_else(|| not_found("account"))?;
            let used: i64 = db::one(tx, "SELECT (SELECT COUNT(*) FROM fin_transactions WHERE account_id = ?1) + (SELECT COUNT(*) FROM fin_recurring WHERE account_id = ?1)", [&aid])?;
            if used > 0 {
                tx.execute("UPDATE fin_accounts SET archived = 1 WHERE id = ?1", [&aid])?;
                Ok((name, true))
            } else {
                tx.execute("DELETE FROM fin_accounts WHERE id = ?1", [&aid])?;
                Ok((name, false))
            }
        })
        .await?;
    audit::log(&state, Some(&user), "finance.account.removed", &format!("{} removed the account {}", user.first_name(), name), Some(("account", &id)), json!({})).await?;
    state.bus.publish("finance.account.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id, "archived": archived })))
}

// ---------------------------------------------------------------- vendors

#[derive(Deserialize, Default)]
struct VendorQ {
    q: Option<String>,
}

async fn list_vendors(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<VendorQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let term = q.q.unwrap_or_default().trim().to_lowercase();
    let see = user.can(Perm::ViewDonors);
    let items = state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT v.id, v.name, v.city, v.state, v.default_category_id, v.notes,
                        (SELECT COUNT(*) FROM fin_transactions t WHERE t.vendor_id = v.id AND t.deleted_at IS NULL) AS payments,
                        (SELECT COALESCE(SUM(amount_cents),0) FROM fin_transactions t WHERE t.vendor_id = v.id AND t.deleted_at IS NULL AND t.direction='out') AS paid_cents
                 FROM fin_vendors v
                 WHERE (?1 = '' OR instr(lower(v.name), ?1) > 0)
                   -- Someone who got a donation back is a donor: hidden from people who may not see donors.
                   AND (?2 = 1 OR NOT EXISTS (SELECT 1 FROM fin_transactions t JOIN fin_categories k ON k.id = t.category_id
                                              WHERE t.vendor_id = v.id AND k.report_line LIKE '20%'))
                 ORDER BY CASE WHEN ?1 != '' AND lower(v.name) LIKE ?1 || '%' ESCAPE '\\' THEN 0 ELSE 1 END, payments DESC, v.name
                 LIMIT 50",
                params![term, see as i64],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

#[derive(Deserialize, Default)]
struct VendorIn {
    name: Option<String>,
    addr1: Option<String>,
    city: Option<String>,
    state: Option<String>,
    zip: Option<String>,
    default_category_id: Option<String>,
    notes: Option<String>,
}

async fn add_vendor(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<VendorIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let name = clean(b.name, 120).ok_or_else(|| invalid("Please give the vendor a name."))?;
    let n2 = name.clone();
    let id = state
        .db
        .tx(move |tx| {
            let id = vendor_for(tx, &n2)?;
            tx.execute(
                "UPDATE fin_vendors SET addr1 = COALESCE(?2, addr1), city = COALESCE(?3, city), state = COALESCE(?4, state), zip = COALESCE(?5, zip),
                   default_category_id = COALESCE(?6, default_category_id), notes = COALESCE(?7, notes) WHERE id = ?1",
                params![id, clean(b.addr1, 120), clean(b.city, 80), clean(b.state, 2), clean(b.zip, 10), clean(b.default_category_id, 40), clean(b.notes, 500)],
            )?;
            Ok(id)
        })
        .await?;
    state.bus.publish("finance.vendor.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

async fn edit_vendor(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<VendorIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let vid = id.clone();
    state
        .db
        .tx(move |tx| {
            let n: i64 = db::one(tx, "SELECT COUNT(*) FROM fin_vendors WHERE id = ?1", [&vid])?;
            if n == 0 {
                return Err(not_found("vendor"));
            }
            if let Some(name) = clean(b.name, 120) {
                tx.execute("UPDATE fin_vendors SET name = ?2 WHERE id = ?1", params![vid, name])?;
            }
            tx.execute(
                "UPDATE fin_vendors SET addr1 = COALESCE(?2, addr1), city = COALESCE(?3, city), state = COALESCE(?4, state), zip = COALESCE(?5, zip),
                   default_category_id = COALESCE(?6, default_category_id), notes = COALESCE(?7, notes) WHERE id = ?1",
                params![vid, clean(b.addr1, 120), clean(b.city, 80), clean(b.state, 2), clean(b.zip, 10), clean(b.default_category_id, 40), clean(b.notes, 500)],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "finance.vendor.changed", &format!("{} changed a vendor's details", user.first_name()), Some(("vendor", &id)), json!({})).await?;
    state.bus.publish("finance.vendor.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

/// The vendor with this name (any case), made if new.
fn vendor_for(c: &Connection, name: &str) -> Result<String> {
    if let Some(id) = c
        .query_row("SELECT id FROM fin_vendors WHERE lower(name) = lower(?1) LIMIT 1", [name], |r| r.get::<_, String>(0))
        .optional()?
    {
        return Ok(id);
    }
    let id = ids::new_id("fven");
    c.execute("INSERT INTO fin_vendors (id, name, created_at) VALUES (?1, ?2, ?3)", params![id, name, time::now()])?;
    Ok(id)
}

// ---------------------------------------------------------------- transactions

/// One ledger line as a form sends it. Every field is optional so the same shape serves edits.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Txn {
    pub date: Option<String>,
    pub direction: Option<String>,
    pub amount_cents: Option<i64>,
    pub category_id: Option<String>,
    pub account_id: Option<String>,
    pub vendor_id: Option<String>,
    pub payee: Option<String>,
    pub memo: Option<String>,
    pub method: Option<String>,
    pub reference: Option<String>,
    pub contributor_type: Option<String>,
    pub in_kind: Option<bool>,
    pub event_id: Option<String>,
    pub refcode: Option<String>,
    pub receipt_file_id: Option<String>,
    pub deposited_on: Option<String>,
    pub reconciled: Option<bool>,
    pub contributor_addr: Option<String>,
    pub contributor_city: Option<String>,
    pub contributor_state: Option<String>,
    pub contributor_zip: Option<String>,
    pub contributor_employer: Option<String>,
    pub contributor_occupation: Option<String>,
}

const TXN_FIELDS: &[&str] = &[
    "date", "direction", "amount_cents", "category_id", "account_id", "vendor_id", "payee", "memo", "method", "reference",
    "contributor_type", "in_kind", "event_id", "refcode", "receipt_file_id", "deposited_on", "reconciled", "contributor_addr",
    "contributor_city", "contributor_state", "contributor_zip", "contributor_employer", "contributor_occupation",
];

impl Txn {
    fn tidy(mut self) -> Txn {
        let f = |s: Option<String>, n: usize| clean(s, n);
        self.date = f(self.date, 10);
        self.direction = f(self.direction, 3);
        self.category_id = f(self.category_id, 40);
        self.account_id = f(self.account_id, 40);
        self.vendor_id = f(self.vendor_id, 40);
        self.payee = f(self.payee, 120);
        self.memo = f(self.memo, 300);
        self.method = f(self.method, 10);
        self.reference = f(self.reference, 60);
        self.contributor_type = f(self.contributor_type, 12);
        self.event_id = f(self.event_id, 40);
        self.refcode = f(self.refcode, 80);
        self.receipt_file_id = f(self.receipt_file_id, 40);
        self.deposited_on = f(self.deposited_on, 10);
        self.contributor_addr = f(self.contributor_addr, 120);
        self.contributor_city = f(self.contributor_city, 80);
        self.contributor_state = f(self.contributor_state, 2).map(|s| s.to_uppercase());
        self.contributor_zip = f(self.contributor_zip, 10);
        self.contributor_employer = f(self.contributor_employer, 120);
        self.contributor_occupation = f(self.contributor_occupation, 120);
        self
    }
}

/// "2026-12-01" as "Dec 1, 2026".
fn day_words(d: &str) -> String {
    NaiveDate::parse_from_str(d, "%Y-%m-%d").map(|d| d.format("%b %-d, %Y").to_string()).unwrap_or_else(|_| d.to_string())
}

fn is_actblue(text: &str) -> bool {
    text.to_lowercase().replace([' ', '-', '*'], "").contains("actblue")
}

/// Checks a line and fills defaults. Returns plain warnings that do not stop saving.
fn validate(c: &Connection, t: &mut Txn, s: &FinSettings) -> Result<Vec<String>> {
    let date = t.date.as_deref().ok_or_else(|| invalid("Please pick the date."))?;
    time::parse_date(date)?;
    let dir = t.direction.clone().unwrap_or_default();
    if dir != "in" && dir != "out" {
        return Err(invalid("Please choose money in or money out."));
    }
    let amount = t.amount_cents.unwrap_or(0);
    if amount <= 0 {
        return Err(invalid("Please enter an amount more than zero."));
    }
    if amount > MAX_CENTS {
        return Err(invalid("That amount is too large. Please check it."));
    }
    if let Some(cat) = &t.category_id {
        let d: Option<String> = c.query_row("SELECT direction FROM fin_categories WHERE id = ?1", [cat], |r| r.get(0)).optional()?;
        match d {
            None => return Err(invalid("Please pick a category from the list.")),
            Some(d) if d != dir => {
                return Err(invalid(if dir == "in" { "That category is for money out. Please pick a money-in category." } else { "That category is for money in. Please pick a money-out category." }))
            }
            _ => {}
        }
    }
    match &t.account_id {
        Some(a) => {
            let n: i64 = db::one(c, "SELECT COUNT(*) FROM fin_accounts WHERE id = ?1", [a])?;
            if n == 0 {
                return Err(invalid("Please pick an account from the list."));
            }
        }
        None => {
            t.account_id = common::main_account(c)?;
        }
    }
    if let Some(m) = &t.method {
        if !METHODS.contains(&m.as_str()) {
            return Err(invalid("Please pick how it was paid from the list."));
        }
    }
    if let Some(ct) = &t.contributor_type {
        if !CONTRIBUTOR_TYPES.contains(&ct.as_str()) {
            return Err(invalid("Please pick who gave it from the list."));
        }
    }
    if let Some(d) = &t.deposited_on {
        time::parse_date(d)?;
    }
    if let Some(f) = &t.receipt_file_id {
        let n: i64 = db::one(c, "SELECT COUNT(*) FROM files WHERE id = ?1", [f])?;
        if n == 0 {
            return Err(invalid("We could not find that receipt. Please attach it again."));
        }
    }
    if let Some(v) = &t.vendor_id {
        let n: i64 = db::one(c, "SELECT COUNT(*) FROM fin_vendors WHERE id = ?1", [v])?;
        if n == 0 {
            t.vendor_id = None;
        }
    }
    if t.method.as_deref() == Some("in_kind") {
        t.in_kind = Some(true);
    }
    if dir == "in" {
        // The "Gifts of goods or services" category means no cash moved, however the form was filled in.
        let key: Option<String> = match &t.category_id {
            Some(k) => c.query_row("SELECT COALESCE(system_key, '') FROM fin_categories WHERE id = ?1", [k], |r| r.get(0)).optional()?,
            None => None,
        };
        if key.as_deref() == Some("in_kind") {
            t.in_kind = Some(true);
        }
        if t.in_kind == Some(true) {
            t.deposited_on = None;
        }
    }
    if dir == "out" {
        t.contributor_type = None;
        t.in_kind = Some(false);
        t.deposited_on = None;
        if t.vendor_id.is_none() {
            if let Some(p) = &t.payee {
                t.vendor_id = Some(vendor_for(c, p)?);
            }
        }
    }
    let mut warn = Vec::new();
    if dir == "in" && t.in_kind != Some(true) && is_actblue(&format!("{} {}", t.payee.as_deref().unwrap_or(""), t.memo.as_deref().unwrap_or(""))) {
        warn.push("ActBlue gifts are counted from ActBlue by themselves. If this is a payout from ActBlue, delete it here so it isn't counted twice.".to_string());
    }
    if dir == "out" && calc::weak_purpose(t.memo.as_deref().unwrap_or("")) {
        warn.push("Add a clearer description, like \"yard signs\" or \"catering costs\". Reports need one for anyone paid more than $200.".to_string());
    }
    if dir == "in" && t.method.as_deref() == Some("cash") && amount > s.cash_cap_cents {
        warn.push(format!("Cash over {} from one person is usually not allowed. Check with your treasurer.", money::fmt_whole(s.cash_cap_cents)));
    }
    if dir == "out" && t.method.as_deref() == Some("cash") && amount > 10_000 {
        warn.push("Cash payments over $100 usually have to come from the campaign account by check or transfer instead.".to_string());
    }
    Ok(warn)
}

fn insert_txn(c: &Connection, id: &str, t: &Txn, source: &str, source_ref: Option<&str>, by: Option<&str>) -> Result<()> {
    let now = time::now();
    c.execute(
        "INSERT INTO fin_transactions (id, date, direction, amount_cents, category_id, account_id, vendor_id, payee, memo, method, reference,
            contributor_type, in_kind, event_id, refcode, receipt_file_id, deposited_on, reconciled, contributor_addr, contributor_city,
            contributor_state, contributor_zip, contributor_employer, contributor_occupation, source, source_ref, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?28)",
        params![
            id, t.date, t.direction, t.amount_cents, t.category_id, t.account_id, t.vendor_id, t.payee, t.memo, t.method, t.reference,
            t.contributor_type, t.in_kind.unwrap_or(false) as i64, t.event_id, t.refcode, t.receipt_file_id, t.deposited_on,
            t.reconciled.unwrap_or(false) as i64, t.contributor_addr, t.contributor_city, t.contributor_state, t.contributor_zip,
            t.contributor_employer, t.contributor_occupation, source, source_ref, by, now
        ],
    )?;
    Ok(())
}

/// Money cannot have been given on a day that has not happened yet.
fn check_not_future(t: &Txn, today: &str) -> Result<()> {
    if t.direction.as_deref() == Some("in") && t.date.as_deref().is_some_and(|d| d > today) {
        return Err(invalid("That date is in the future. Enter the day the gift was given, today or earlier."));
    }
    Ok(())
}

/// Stops the same check being typed twice (same number, name and amount). Returns a warning for a gift that only looks
/// like one already there.
fn check_twice(c: &Connection, t: &Txn) -> Result<Option<String>> {
    if t.direction.as_deref() != Some("in") {
        return Ok(None);
    }
    let Some(who) = t.payee.as_deref() else { return Ok(None) };
    let found: Option<(String, Option<String>)> = c
        .query_row(
            "SELECT date, reference FROM fin_transactions WHERE deleted_at IS NULL AND direction = 'in' AND amount_cents = ?1
               AND LOWER(COALESCE(payee, '')) = LOWER(?2) AND COALESCE(method, '') = COALESCE(?3, '')
               AND (COALESCE(reference, '') = COALESCE(?4, '') AND (?4 IS NOT NULL OR date = ?5)) LIMIT 1",
            params![t.amount_cents, who, t.method, t.reference, t.date],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((date, reference)) = found else { return Ok(None) };
    let amount = audit_money(t.amount_cents.unwrap_or(0));
    match reference {
        Some(n) if t.method.as_deref() == Some("check") => Err(invalid(format!(
            "Check {n} from {who} for {amount} is already recorded on {}. If this is a different check, change the check number.",
            day_words(&date)
        ))),
        _ => Ok(Some(format!("{who} already has {amount} recorded on {}. If you typed it twice, delete one.", day_words(&date)))),
    }
}

/// Checks and writes one line, as if typed on the ledger. Returns its id.
pub(crate) fn write_line(c: &Connection, t: Txn, by: &str) -> Result<String> {
    let mut t = t.tidy();
    validate(c, &mut t, &FinSettings::default())?;
    let id = ids::new_id("txn");
    insert_txn(c, &id, &t, "manual", None, Some(by))?;
    Ok(id)
}

fn describe(t: &Txn, cat: Option<&str>) -> String {
    let amount = audit_money(t.amount_cents.unwrap_or(0));
    let what = t.memo.clone().or_else(|| cat.map(|c| c.to_lowercase())).unwrap_or_default();
    match (t.direction.as_deref(), what.is_empty()) {
        (Some("in"), true) => format!("{amount} of money in"),
        (Some("in"), false) => format!("{amount} of money in ({what})"),
        (_, true) => format!("a {amount} payment"),
        (_, false) => format!("a {amount} payment for {what}"),
    }
}

async fn add_transaction(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<Txn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let s = FinSettings::load(&state).await?;
    let today = time::today(time::tz(&state));
    let mut t = b.tidy();
    let id = ids::new_id("txn");
    let (tid, by) = (id.clone(), user.id.clone());
    let (warnings, t, cat) = state
        .db
        .tx(move |tx| {
            let mut w = validate(tx, &mut t, &s)?;
            check_not_future(&t, &today)?;
            w.extend(check_twice(tx, &t)?);
            insert_txn(tx, &tid, &t, "manual", None, Some(&by))?;
            let cat: Option<String> = match &t.category_id {
                Some(c) => tx.query_row("SELECT name FROM fin_categories WHERE id = ?1", [c], |r| r.get(0)).optional()?,
                None => None,
            };
            Ok((w, t, cat))
        })
        .await?;
    let summary = format!("{} added {}", user.first_name(), describe(&t, cat.as_deref()));
    audit::log(&state, Some(&user), "finance.transaction.added", &summary, Some(("transaction", &id)), json!({})).await?;
    state.bus.publish("finance.transaction.added", json!({ "id": id }));
    Ok(Json(json!({ "id": id, "warnings": warnings })))
}

fn load_txn(c: &Connection, id: &str) -> Result<Txn> {
    let v = db::row(
        c,
        &format!("SELECT {} FROM fin_transactions WHERE id = ?1 AND deleted_at IS NULL", TXN_FIELDS.join(", ")),
        [id],
    )?
    .ok_or_else(|| not_found("payment"))?;
    let mut obj = v.as_object().cloned().unwrap_or_default();
    for k in ["in_kind", "reconciled"] {
        if let Some(n) = obj.get(k).and_then(|x| x.as_i64()) {
            obj.insert(k.into(), Value::Bool(n != 0));
        }
    }
    Ok(serde_json::from_value(Value::Object(obj))?)
}

/// Donor details are blanked for people who may not see them: money from a person who is not a committee, and a donation
/// given back to someone.
fn blank_donor(v: &mut Value) {
    let individual = v["direction"] == "in" && matches!(v["contributor_type"].as_str(), Some("individual") | Some("candidate") | None);
    let refund = v["report_line"].as_str().is_some_and(|l| l.starts_with("20"));
    if individual || refund {
        for k in [
            "payee", "vendor_id", "vendor_name", "memo", "contributor_addr", "contributor_city", "contributor_state", "contributor_zip",
            "contributor_employer", "contributor_occupation", "reference", "receipt_file_id", "receipt_name", "bank_key",
        ] {
            if v.get(k).map(|x| !x.is_null()).unwrap_or(false) {
                v[k] = Value::Null;
            }
        }
        v["hidden"] = json!(true);
    }
}

/// The same rule as `blank_donor`, for a WHERE clause.
const DONOR_ROW: &str = "((t.direction = 'in' AND COALESCE(t.contributor_type, 'individual') IN ('individual', 'candidate')) OR COALESCE(k.report_line, '') LIKE '20%')";

async fn get_transaction(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let mut v = state
        .db
        .call(move |c| {
            db::row(
                c,
                "SELECT t.*, k.name AS category_name, k.tone AS category_tone, k.report_line, a.name AS account_name, v.name AS vendor_name,
                        f.name AS receipt_name
                 FROM fin_transactions t
                 LEFT JOIN fin_categories k ON k.id = t.category_id
                 LEFT JOIN fin_accounts a ON a.id = t.account_id
                 LEFT JOIN fin_vendors v ON v.id = t.vendor_id
                 LEFT JOIN files f ON f.id = t.receipt_file_id
                 WHERE t.id = ?1 AND t.deleted_at IS NULL",
                [&id],
            )?
            .ok_or_else(|| not_found("payment"))
        })
        .await?;
    if !user.can(Perm::ViewDonors) {
        blank_donor(&mut v);
    }
    Ok(Json(v))
}

async fn edit_transaction(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(patch): Json<Value>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let patch = patch.as_object().cloned().ok_or_else(|| bad("Please send the changes as a form."))?;
    let s = FinSettings::load(&state).await?;
    let today = time::today(time::tz(&state));
    let tid = id.clone();
    let (warnings, t) = state
        .db
        .tx(move |tx| {
            let cur = load_txn(tx, &tid)?;
            let mut base = serde_json::to_value(&cur)?.as_object().cloned().unwrap_or_default();
            for (k, v) in patch {
                if TXN_FIELDS.contains(&k.as_str()) {
                    base.insert(k, v);
                }
            }
            let mut t: Txn = serde_json::from_value::<Txn>(Value::Object(base)).map_err(|_| invalid("Some of those details are not in the right form."))?.tidy();
            if t.payee != cur.payee && t.direction.as_deref() == Some("out") {
                t.vendor_id = None;
            }
            let w = validate(tx, &mut t, &s)?;
            if t.date != cur.date || t.direction != cur.direction {
                check_not_future(&t, &today)?;
            }
            tx.execute(
                "UPDATE fin_transactions SET date=?2, direction=?3, amount_cents=?4, category_id=?5, account_id=?6, vendor_id=?7, payee=?8, memo=?9,
                   method=?10, reference=?11, contributor_type=?12, in_kind=?13, event_id=?14, refcode=?15, receipt_file_id=?16, deposited_on=?17,
                   reconciled=?18, contributor_addr=?19, contributor_city=?20, contributor_state=?21, contributor_zip=?22, contributor_employer=?23,
                   contributor_occupation=?24, updated_at=?25 WHERE id = ?1",
                params![
                    tid, t.date, t.direction, t.amount_cents, t.category_id, t.account_id, t.vendor_id, t.payee, t.memo, t.method, t.reference,
                    t.contributor_type, t.in_kind.unwrap_or(false) as i64, t.event_id, t.refcode, t.receipt_file_id, t.deposited_on,
                    t.reconciled.unwrap_or(false) as i64, t.contributor_addr, t.contributor_city, t.contributor_state, t.contributor_zip,
                    t.contributor_employer, t.contributor_occupation, time::now()
                ],
            )?;
            Ok((w, t))
        })
        .await?;
    let summary = format!("{} changed {}", user.first_name(), describe(&t, None));
    audit::log(&state, Some(&user), "finance.transaction.changed", &summary, Some(("transaction", &id)), json!({})).await?;
    state.bus.publish("finance.transaction.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id, "warnings": warnings })))
}

async fn remove_transaction(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let tid = id.clone();
    let t = state
        .db
        .tx(move |tx| {
            let t = load_txn(tx, &tid)?;
            tx.execute("UPDATE fin_transactions SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1", params![tid, time::now()])?;
            Ok(t)
        })
        .await?;
    let summary = format!("{} deleted {}", user.first_name(), describe(&t, None));
    audit::log(&state, Some(&user), "finance.transaction.removed", &summary, Some(("transaction", &id)), json!({})).await?;
    state.bus.publish("finance.transaction.removed", json!({ "id": id }));
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn restore_transaction(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let tid = id.clone();
    let n = state
        .db
        .tx(move |tx| Ok(tx.execute("UPDATE fin_transactions SET deleted_at = NULL, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NOT NULL", params![tid, time::now()])?))
        .await?;
    if n == 0 {
        return Err(not_found("deleted payment"));
    }
    audit::log(&state, Some(&user), "finance.transaction.restored", &format!("{} brought back a deleted payment", user.first_name()), Some(("transaction", &id)), json!({})).await?;
    state.bus.publish("finance.transaction.added", json!({ "id": id }));
    Ok(Json(json!({ "id": id, "restored": true })))
}

#[derive(Deserialize, Default, Clone)]
pub struct TxnQ {
    pub from: Option<String>,
    pub to: Option<String>,
    pub direction: Option<String>,
    pub category_id: Option<String>,
    pub account_id: Option<String>,
    pub vendor_id: Option<String>,
    pub q: Option<String>,
    pub source: Option<String>,
    pub sort: Option<String>,
    pub dir: Option<String>,
    pub limit: Option<i64>,
    pub cursor: Option<String>,
}

/// The WHERE clause and its parameters for a ledger filter. Every value is a parameter; sort names are a fixed list.
fn txn_filter(q: &TxnQ, see_donors: bool) -> Result<(String, Vec<Sql>)> {
    let mut w = vec!["t.deleted_at IS NULL".to_string()];
    let mut p: Vec<Sql> = Vec::new();
    if let Some(f) = q.from.as_deref().filter(|s| !s.is_empty()) {
        time::parse_date(f)?;
        p.push(Sql::Text(f.to_string()));
        w.push(format!("t.date >= ?{}", p.len()));
    }
    if let Some(f) = q.to.as_deref().filter(|s| !s.is_empty()) {
        time::parse_date(f)?;
        p.push(Sql::Text(f.to_string()));
        w.push(format!("t.date <= ?{}", p.len()));
    }
    if let Some(d) = q.direction.as_deref().filter(|s| *s == "in" || *s == "out") {
        p.push(Sql::Text(d.to_string()));
        w.push(format!("t.direction = ?{}", p.len()));
    }
    for (col, val) in [("t.category_id", &q.category_id), ("t.account_id", &q.account_id), ("t.vendor_id", &q.vendor_id), ("t.source", &q.source)] {
        if let Some(v) = val.as_deref().filter(|s| !s.is_empty()) {
            if v == "none" && col == "t.category_id" {
                w.push("t.category_id IS NULL".into());
                continue;
            }
            p.push(Sql::Text(v.to_string()));
            w.push(format!("{col} = ?{}", p.len()));
        }
    }
    if let Some(term) = q.q.as_deref().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()) {
        p.push(Sql::Text(term.chars().take(80).collect()));
        let n = p.len();
        // Searching must not tell someone who may not see donors which lines a name is on.
        let open = if see_donors { "1" } else { &format!("NOT {DONOR_ROW}") };
        w.push(format!(
            "(({open} AND (instr(lower(COALESCE(t.payee,'')), ?{n}) > 0 OR instr(lower(COALESCE(t.memo,'')), ?{n}) > 0 OR instr(lower(COALESCE(t.reference,'')), ?{n}) > 0 OR instr(lower(COALESCE(v.name,'')), ?{n}) > 0)) OR instr(lower(COALESCE(k.name,'')), ?{n}) > 0)"
        ));
    }
    Ok((w.join(" AND "), p))
}

fn txn_order(q: &TxnQ, see_donors: bool) -> String {
    let col = match q.sort.as_deref() {
        Some("amount") | Some("amount_cents") => "t.amount_cents",
        Some("payee") if see_donors => "lower(COALESCE(t.payee, v.name, ''))",
        Some("category") => "lower(COALESCE(k.name,''))",
        _ => "t.date",
    };
    let dir = if q.dir.as_deref() == Some("asc") { "ASC" } else { "DESC" };
    format!("{col} {dir}, t.created_at {dir}, t.id {dir}")
}

async fn list_transactions(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<TxnQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let see = user.can(Perm::ViewDonors);
    let (wh, p) = txn_filter(&q, see)?;
    let order = txn_order(&q, see);
    let limit = q.limit.unwrap_or(50).clamp(1, 500);
    let offset: i64 = q.cursor.as_deref().and_then(|c| c.parse().ok()).unwrap_or(0).max(0);
    let (mut items, totals) = state
        .db
        .call(move |c| {
            let base = "FROM fin_transactions t
                 LEFT JOIN fin_categories k ON k.id = t.category_id
                 LEFT JOIN fin_accounts a ON a.id = t.account_id
                 LEFT JOIN fin_vendors v ON v.id = t.vendor_id";
            let items = db::rows(
                c,
                &format!(
                    "SELECT t.id, t.date, t.direction, t.amount_cents, t.category_id, k.name AS category_name, k.tone AS category_tone, k.report_line,
                            t.account_id, a.name AS account_name, t.vendor_id, v.name AS vendor_name, t.payee, t.memo, t.method, t.reference,
                            t.contributor_type, t.in_kind, t.receipt_file_id, t.deposited_on, t.reconciled, t.source, t.recurring_id, t.refcode,
                            t.event_id, t.contributor_addr, t.contributor_city, t.contributor_state, t.contributor_zip,
                            t.contributor_employer, t.contributor_occupation, t.created_at
                     {base} WHERE {wh} ORDER BY {order} LIMIT {} OFFSET {}",
                    limit + 1,
                    offset
                ),
                rusqlite::params_from_iter(p.iter()),
            )?;
            let totals = db::row(
                c,
                &format!(
                    "SELECT COUNT(*) AS count,
                            COALESCE(SUM(CASE WHEN t.direction='in' AND t.in_kind = 0 THEN t.amount_cents END),0) AS in_cents,
                            COALESCE(SUM(CASE WHEN t.in_kind = 1 THEN t.amount_cents END),0) AS in_kind_cents,
                            COALESCE(SUM(CASE WHEN t.direction='out' THEN t.amount_cents END),0) AS out_cents
                     {base} WHERE {wh}"
                ),
                rusqlite::params_from_iter(p.iter()),
            )?;
            Ok((items, totals.unwrap_or(json!({}))))
        })
        .await?;
    let next = if items.len() as i64 > limit {
        items.truncate(limit as usize);
        Some((offset + limit).to_string())
    } else {
        None
    };
    if !user.can(Perm::ViewDonors) {
        for v in items.iter_mut() {
            blank_donor(v);
        }
    }
    Ok(Json(json!({ "items": items, "next": next, "total": totals["count"], "totals": totals })))
}

async fn export_transactions(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<TxnQ>) -> Result<axum::response::Response> {
    user.need(Perm::ExportData)?;
    let see = user.can(Perm::ViewDonors);
    let (wh, p) = txn_filter(&q, see)?;
    let order = txn_order(&q, see);
    let rows = state
        .db
        .call(move |c| {
            db::rows(
                c,
                &format!(
                    "SELECT t.date, t.direction, t.amount_cents, k.name AS category, k.report_line, k.fec_code, COALESCE(t.payee, v.name) AS payee,
                            t.memo, t.method, t.reference, a.name AS account, t.in_kind, t.receipt_file_id, t.contributor_type, t.contributor_addr,
                            t.contributor_city, t.contributor_state, t.contributor_zip, t.contributor_employer, t.contributor_occupation, t.source
                     FROM fin_transactions t
                     LEFT JOIN fin_categories k ON k.id = t.category_id
                     LEFT JOIN fin_accounts a ON a.id = t.account_id
                     LEFT JOIN fin_vendors v ON v.id = t.vendor_id
                     WHERE {wh} ORDER BY {order} LIMIT 50000"
                ),
                rusqlite::params_from_iter(p.iter()),
            )
        })
        .await?;
    let mut out = String::from("Date,Money in or out,Amount,Category,Report line,FEC code,Paid to or given by,Description,How paid,Check or invoice number,Account,Gift of goods or services,Receipt attached,Who gave,Address,City,State,ZIP,Employer,Occupation,Where it came from\n");
    // Only owners and admins can export today, and both may see donors; this keeps it so if that ever changes.
    let see_donors = user.can(Perm::ViewDonors);
    for r in &rows {
        let person = (r["direction"] == "in" && matches!(r["contributor_type"].as_str(), Some("individual") | Some("candidate") | None))
            || r["report_line"].as_str().is_some_and(|l| l.starts_with("20"));
        let s = |k: &str| {
            if !see_donors && person && (k == "payee" || k == "reference" || k == "memo" || (k.starts_with("contributor_") && k != "contributor_type")) {
                return if k == "payee" { "A donor".to_string() } else { String::new() };
            }
            r[k].as_str().unwrap_or("").to_string()
        };
        let line = [
            s("date"),
            if r["direction"] == "in" { "Money in".into() } else { "Money out".into() },
            csv_money(r["amount_cents"].as_i64().unwrap_or(0)),
            s("category"),
            s("report_line"),
            s("fec_code"),
            s("payee"),
            s("memo"),
            s("method"),
            s("reference"),
            s("account"),
            if r["in_kind"].as_i64() == Some(1) { "Yes".into() } else { "No".into() },
            if r["receipt_file_id"].is_null() { "No".into() } else { "Yes".into() },
            s("contributor_type"),
            s("contributor_addr"),
            s("contributor_city"),
            s("contributor_state"),
            s("contributor_zip"),
            s("contributor_employer"),
            s("contributor_occupation"),
            s("source"),
        ];
        out.push_str(&line.iter().map(|x| csv_cell(x)).collect::<Vec<_>>().join(","));
        out.push('\n');
    }
    audit::log(&state, Some(&user), "finance.export", &format!("{} downloaded {} ledger lines", user.first_name(), rows.len()), None, json!({})).await?;
    Ok(common::csv_reply("money-in-and-out.csv", out))
}

// ---------------------------------------------------------------- recurring bills

async fn list_recurring(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let items = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT r.*, k.name AS category_name, k.tone AS category_tone, v.name AS vendor_name, a.name AS account_name,
                        (SELECT MAX(date) FROM fin_transactions t WHERE t.recurring_id = r.id AND t.deleted_at IS NULL) AS last_posted
                 FROM fin_recurring r
                 LEFT JOIN fin_categories k ON k.id = r.category_id
                 LEFT JOIN fin_vendors v ON v.id = r.vendor_id
                 LEFT JOIN fin_accounts a ON a.id = r.account_id
                 ORDER BY r.active DESC, r.next_date, r.name",
                [],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

#[derive(Deserialize, Default)]
struct RecurringIn {
    name: Option<String>,
    direction: Option<String>,
    amount_cents: Option<i64>,
    category_id: Option<String>,
    vendor: Option<String>,
    account_id: Option<String>,
    cadence: Option<String>,
    next_date: Option<String>,
    end_date: Option<String>,
    active: Option<bool>,
}

fn check_recurring(c: &Connection, b: &RecurringIn) -> Result<()> {
    if let Some(d) = &b.direction {
        if d != "in" && d != "out" {
            return Err(invalid("Please choose money in or money out."));
        }
    }
    if let Some(a) = b.amount_cents {
        if a <= 0 || a > MAX_CENTS {
            return Err(invalid("Please enter an amount more than zero."));
        }
    }
    if let Some(cd) = &b.cadence {
        if !["weekly", "monthly", "quarterly", "yearly"].contains(&cd.as_str()) {
            return Err(invalid("Please pick how often it repeats."));
        }
    }
    if let Some(d) = b.next_date.as_deref() {
        time::parse_date(d)?;
    }
    if let Some(d) = b.end_date.as_deref().filter(|s| !s.is_empty()) {
        time::parse_date(d)?;
    }
    if let Some(cat) = b.category_id.as_deref().filter(|s| !s.is_empty()) {
        let n: i64 = db::one(c, "SELECT COUNT(*) FROM fin_categories WHERE id = ?1", [cat])?;
        if n == 0 {
            return Err(invalid("Please pick a category from the list."));
        }
    }
    Ok(())
}

async fn add_recurring(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<RecurringIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let name = clean(b.name.clone(), 80).ok_or_else(|| invalid("Please name the bill, like \"Office rent\"."))?;
    if b.amount_cents.is_none() {
        return Err(invalid("Please enter an amount more than zero."));
    }
    if b.next_date.is_none() {
        return Err(invalid("Please pick the next date it is due."));
    }
    let id = ids::new_id("frec");
    let (rid, n2) = (id.clone(), name.clone());
    state
        .db
        .tx(move |tx| {
            check_recurring(tx, &b)?;
            let vendor = match clean(b.vendor.clone(), 120) {
                Some(v) => Some(vendor_for(tx, &v)?),
                None => None,
            };
            tx.execute(
                "INSERT INTO fin_recurring (id, name, direction, amount_cents, category_id, vendor_id, account_id, cadence, next_date, end_date, active)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1)",
                params![
                    rid, n2, b.direction.unwrap_or_else(|| "out".into()), b.amount_cents, clean(b.category_id, 40), vendor,
                    clean(b.account_id, 40), b.cadence.unwrap_or_else(|| "monthly".into()), b.next_date, clean(b.end_date, 10)
                ],
            )?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "finance.recurring.added", &format!("{} added the repeating bill {}", user.first_name(), name), Some(("recurring", &id)), json!({})).await?;
    state.bus.publish("finance.recurring.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

async fn edit_recurring(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<RecurringIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let rid = id.clone();
    let today = Now::load(&state).await?.today;
    let name = state
        .db
        .tx(move |tx| {
            let cur: Option<String> = tx.query_row("SELECT name FROM fin_recurring WHERE id = ?1", [&rid], |r| r.get(0)).optional()?;
            let cur = cur.ok_or_else(|| not_found("repeating bill"))?;
            check_recurring(tx, &b)?;
            if let Some(n) = clean(b.name.clone(), 80) {
                tx.execute("UPDATE fin_recurring SET name = ?2 WHERE id = ?1", params![rid, n])?;
            }
            if let Some(v) = &b.direction {
                tx.execute("UPDATE fin_recurring SET direction = ?2 WHERE id = ?1", params![rid, v])?;
            }
            if let Some(v) = b.amount_cents {
                tx.execute("UPDATE fin_recurring SET amount_cents = ?2 WHERE id = ?1", params![rid, v])?;
            }
            if let Some(v) = &b.category_id {
                tx.execute("UPDATE fin_recurring SET category_id = ?2 WHERE id = ?1", params![rid, clean(Some(v.clone()), 40)])?;
            }
            if let Some(v) = clean(b.vendor.clone(), 120) {
                let vid = vendor_for(tx, &v)?;
                tx.execute("UPDATE fin_recurring SET vendor_id = ?2 WHERE id = ?1", params![rid, vid])?;
            }
            if let Some(v) = &b.account_id {
                tx.execute("UPDATE fin_recurring SET account_id = ?2 WHERE id = ?1", params![rid, clean(Some(v.clone()), 40)])?;
            }
            if let Some(v) = &b.cadence {
                tx.execute("UPDATE fin_recurring SET cadence = ?2 WHERE id = ?1", params![rid, v])?;
            }
            if let Some(v) = &b.next_date {
                tx.execute("UPDATE fin_recurring SET next_date = ?2 WHERE id = ?1", params![rid, v])?;
            }
            if let Some(v) = &b.end_date {
                tx.execute("UPDATE fin_recurring SET end_date = ?2 WHERE id = ?1", params![rid, clean(Some(v.clone()), 10)])?;
            }
            if let Some(v) = b.active {
                let (was, next, cadence): (i64, String, String) =
                    tx.query_row("SELECT active, next_date, cadence FROM fin_recurring WHERE id = ?1", [&rid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
                tx.execute("UPDATE fin_recurring SET active = ?2 WHERE id = ?1", params![rid, v as i64])?;
                if v && was == 0 && b.next_date.is_none() {
                    // Switched back on: carry on from the next date, without posting what was skipped while it was off.
                    if let Ok(mut n) = NaiveDate::parse_from_str(&next, "%Y-%m-%d") {
                        while n < today {
                            n = calc::add_cadence(n, &cadence);
                        }
                        tx.execute("UPDATE fin_recurring SET next_date = ?2 WHERE id = ?1", params![rid, ds(n)])?;
                    }
                }
            }
            Ok(cur)
        })
        .await?;
    audit::log(&state, Some(&user), "finance.recurring.changed", &format!("{} changed the repeating bill {}", user.first_name(), name), Some(("recurring", &id)), json!({})).await?;
    state.bus.publish("finance.recurring.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

async fn remove_recurring(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let rid = id.clone();
    let name = state
        .db
        .tx(move |tx| {
            let cur: Option<String> = tx.query_row("SELECT name FROM fin_recurring WHERE id = ?1", [&rid], |r| r.get(0)).optional()?;
            let cur = cur.ok_or_else(|| not_found("repeating bill"))?;
            tx.execute("DELETE FROM fin_recurring WHERE id = ?1", [&rid])?;
            Ok(cur)
        })
        .await?;
    audit::log(&state, Some(&user), "finance.recurring.removed", &format!("{} removed the repeating bill {} (payments already made stay in the ledger)", user.first_name(), name), Some(("recurring", &id)), json!({})).await?;
    state.bus.publish("finance.recurring.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

async fn run_recurring(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let n = post_due_recurring(&state, Some(&user)).await?;
    Ok(Json(json!({ "posted": n })))
}

/// Posts every repeating bill whose date has come (up to today, campaign zone) and moves its next date on.
/// Safe to run twice: each posting carries `source_ref = <recurring id>:<date>` and is only written once.
pub async fn post_due_recurring(state: &AppState, by: Option<&User>) -> Result<usize> {
    let now = Now::load(state).await?;
    let today = now.today;
    let by_id = by.map(|u| u.id.clone());
    let posted: Vec<(String, String, i64)> = state
        .db
        .tx(move |tx| {
            let due = db::rows(tx, "SELECT * FROM fin_recurring WHERE active = 1 AND next_date <= ?1", [ds(today)])?;
            let mut out = Vec::new();
            for r in due {
                let rid = r["id"].as_str().unwrap_or_default().to_string();
                let cadence = r["cadence"].as_str().unwrap_or("monthly").to_string();
                let end = r["end_date"].as_str().and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok());
                let mut next = match r["next_date"].as_str().and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()) {
                    Some(d) => d,
                    None => continue,
                };
                let mut guard = 0;
                while next <= today && guard < 120 {
                    guard += 1;
                    if let Some(e) = end {
                        if next > e {
                            break;
                        }
                    }
                    let sref = format!("{rid}:{}", ds(next));
                    let exists: i64 = db::one(tx, "SELECT COUNT(*) FROM fin_transactions WHERE source = 'recurring' AND source_ref = ?1", [&sref])?;
                    if exists == 0 {
                        let t = Txn {
                            date: Some(ds(next)),
                            direction: r["direction"].as_str().map(str::to_string),
                            amount_cents: r["amount_cents"].as_i64(),
                            category_id: r["category_id"].as_str().map(str::to_string),
                            account_id: r["account_id"].as_str().map(str::to_string),
                            vendor_id: r["vendor_id"].as_str().map(str::to_string),
                            payee: r["vendor_id"].as_str().and_then(|v| tx.query_row("SELECT name FROM fin_vendors WHERE id = ?1", [v], |x| x.get::<_, String>(0)).ok()),
                            memo: r["name"].as_str().map(str::to_string),
                            method: Some("ach".into()),
                            ..Default::default()
                        };
                        let id = ids::new_id("txn");
                        insert_txn(tx, &id, &t, "recurring", Some(&sref), by_id.as_deref())?;
                        tx.execute("UPDATE fin_transactions SET recurring_id = ?2 WHERE id = ?1", params![id, rid])?;
                        out.push((id, r["name"].as_str().unwrap_or("").to_string(), r["amount_cents"].as_i64().unwrap_or(0)));
                    }
                    next = calc::add_cadence(next, &cadence);
                }
                let still = end.map(|e| next <= e).unwrap_or(true);
                tx.execute("UPDATE fin_recurring SET next_date = ?2, active = ?3 WHERE id = ?1", params![rid, ds(next), still as i64])?;
            }
            Ok(out)
        })
        .await?;
    for (id, name, cents) in &posted {
        let summary = match by {
            Some(u) => format!("{} posted the repeating bill {} ({})", u.first_name(), name, audit_money(*cents)),
            None => format!("The repeating bill {} ({}) was added to the ledger", name, audit_money(*cents)),
        };
        audit::log(state, by, "finance.recurring.posted", &summary, Some(("transaction", id)), json!({})).await?;
        state.bus.publish("finance.transaction.added", json!({ "id": id }));
    }
    Ok(posted.len())
}

// ---------------------------------------------------------------- bank CSV import

#[derive(Deserialize)]
struct ImportIn {
    filename: Option<String>,
    csv: String,
}

const MAX_IMPORT_ROWS: usize = 5000;

/// `POST /api/finance/import` with `{ filename, csv }` keeps the rows for the mapping step and guesses the columns.
async fn import_preview(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ImportIn>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    if b.csv.len() > 5_000_000 {
        return Err(invalid("That file is too big. Please export a shorter stretch of dates (5 MB at most)."));
    }
    let text = b.csv.trim_start_matches('\u{feff}');
    let mut rdr = csv::ReaderBuilder::new().has_headers(false).flexible(true).from_reader(text.as_bytes());
    let mut all: Vec<Vec<String>> = Vec::new();
    for rec in rdr.records() {
        let rec = rec.map_err(|_| invalid("We could not read that file as a spreadsheet (CSV). Please export it from your bank as CSV."))?;
        let row: Vec<String> = rec.iter().map(|s| s.trim().chars().take(300).collect()).collect();
        if row.iter().all(|c| c.is_empty()) {
            continue;
        }
        all.push(row);
        if all.len() > MAX_IMPORT_ROWS + 1 {
            return Err(invalid("That file has more than 5,000 rows. Please export a shorter stretch of dates."));
        }
    }
    if all.len() < 2 {
        return Err(invalid("That file has no rows to bring in. It needs a header row and at least one payment."));
    }
    // Some banks put a summary above the real header row, and some have no header row at all.
    let (headers, first_row) = match header_row(&all) {
        Some(i) => {
            let h = all[i].clone();
            all.drain(..=i);
            (h, i + 2)
        }
        None => ((1..=all[0].len()).map(|i| format!("Column {i}")).collect(), 1),
    };
    if all.is_empty() {
        return Err(invalid("That file has no rows to bring in. It needs a header row and at least one payment."));
    }
    let guess = guess_mapping(&headers, &all);
    let id = ids::new_id("fimp");
    let (iid, by) = (id.clone(), user.id.clone());
    let fname = clean(b.filename, 120);
    let (h, r) = (db::json_text(&headers)?, db::json_text(&all)?);
    let g = db::json_text(&guess)?;
    let count = all.len();
    state
        .db
        .tx(move |tx| {
            tx.execute(
                "INSERT INTO finance_imports (id, filename, headers_json, rows_json, mapping_json, created_by, created_at, first_row) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![iid, fname, h, r, g, by, time::now(), first_row as i64],
            )?;
            Ok(())
        })
        .await?;
    Ok(Json(json!({ "id": id, "headers": headers, "sample": all.iter().take(8).collect::<Vec<_>>(), "rows": count, "mapping": guess })))
}

/// The row with the column names: the first one that names a date and an amount. None when the rows start right away.
fn header_row(rows: &[Vec<String>]) -> Option<usize> {
    let has = |r: &[String], words: &[&str]| r.iter().any(|c| words.iter().any(|w| c.to_lowercase().contains(w)));
    let found = rows.iter().take(20).position(|r| {
        !r.iter().any(|c| calc::parse_bank_date(c).is_some())
            && has(r, &["date", "posted"])
            && has(r, &["amount", "debit", "credit", "withdrawal", "deposit", "value", "paid", "money", "sum"])
    });
    if found.is_some() {
        return found;
    }
    let data = |r: &[String]| r.iter().any(|c| calc::parse_bank_date(c).is_some()) && r.iter().any(|c| calc::parse_bank_amount(c).is_some());
    if data(&rows[0]) { None } else { Some(0) }
}

const OUT_WORDS: &[&str] = &["debit", "dr", "withdrawal", "out", "payment", "-", "check"];
const IN_WORDS: &[&str] = &["credit", "cr", "deposit", "in", "+"];

/// Money out (true), money in (false), or not a word we know.
fn type_word(s: &str) -> Option<bool> {
    let t = s.trim().to_lowercase();
    if OUT_WORDS.contains(&t.as_str()) {
        Some(true)
    } else if IN_WORDS.contains(&t.as_str()) {
        Some(false)
    } else {
        None
    }
}

/// Which column holds what, by header words (the first word that fits any column wins), else by what the cells look like.
fn guess_mapping(headers: &[String], rows: &[Vec<String>]) -> Value {
    let low: Vec<String> = headers.iter().map(|h| h.trim().to_lowercase()).collect();
    let find = |words: &[&str], not: &[&str]| -> Option<usize> {
        words.iter().find_map(|w| {
            let fits = |h: &String| !not.iter().any(|n| h.contains(n));
            low.iter().position(|h| h == w).or_else(|| low.iter().position(|h| h.contains(w) && fits(h)))
        })
    };
    let sample = &rows[..rows.len().min(50)];
    let cell = |r: &Vec<String>, i: usize| r.get(i).cloned().unwrap_or_default();
    let mostly = |i: usize, f: &dyn Fn(&str) -> bool| {
        let v: Vec<String> = sample.iter().map(|r| cell(r, i)).filter(|c| !c.is_empty()).collect();
        !v.is_empty() && v.iter().filter(|c| f(c)).count() * 10 >= v.len() * 8
    };
    // A column whose cells say "Debit" or "Credit" is not an amount.
    let types: Vec<usize> = (0..headers.len()).filter(|i| mostly(*i, &|c| type_word(c).is_some())).collect();
    let money_col = |i: Option<usize>| i.filter(|i| !types.contains(i));
    let mut debit = money_col(find(&["debit", "withdrawal", "money out", "paid out"], &["card", "date"]));
    let mut credit = money_col(find(&["credit", "deposit", "money in", "paid in"], &["card", "date"]));
    let mut amount = find(&["amount", "value", "sum"], &["date"]);
    if debit.is_some() && debit == credit {
        // One "Debit/Credit" column with signed amounts.
        amount = debit;
        debit = None;
        credit = None;
    }
    let mut date = find(&["posted date", "posting date", "post date", "transaction date", "date", "posted"], &[]);
    let mut description = find(&["description", "payee", "narrative", "memo", "name", "details"], &["date"]).filter(|i| !types.contains(i));
    if debit.is_some() || credit.is_some() {
        amount = None;
    } else if amount.is_none() || date.is_none() {
        date = date.or_else(|| (0..headers.len()).find(|i| mostly(*i, &|c| calc::parse_bank_date(c).is_some())));
        amount = amount.or_else(|| (0..headers.len()).find(|i| Some(*i) != date && mostly(*i, &|c| calc::parse_bank_amount(c).is_some())));
    }
    if description.is_none() {
        let len = |i: usize| sample.iter().map(|r| cell(r, i).chars().filter(|c| c.is_alphabetic()).count()).sum::<usize>();
        description = (0..headers.len()).filter(|i| Some(*i) != date && Some(*i) != amount && !types.contains(i)).max_by_key(|i| len(*i)).filter(|i| len(*i) > 0);
    }
    // The "Debit"/"Credit" word only decides when the amounts themselves have no minus signs.
    let signed = amount.is_some_and(|a| sample.iter().any(|r| calc::parse_bank_amount(&cell(r, a)).is_some_and(|c| c < 0)));
    let kind = if amount.is_some() && !signed { types.first().copied() } else { None };
    json!({
        "date": date,
        "description": description,
        "amount": amount,
        "debit": debit,
        "credit": credit,
        "kind": kind,
        "reference": find(&["check or slip", "check number", "check", "cheque", "reference", "ref"], &["date", "amount"]).filter(|i| !types.contains(i)),
        "negative_is_out": true,
    })
}

#[derive(Deserialize, Clone, Debug, Serialize)]
struct Mapping {
    date: Option<usize>,
    description: Option<usize>,
    amount: Option<usize>,
    debit: Option<usize>,
    credit: Option<usize>,
    reference: Option<usize>,
    /// A column that says "Debit" or "Credit", for files whose amounts have no minus signs.
    #[serde(default)]
    kind: Option<usize>,
    #[serde(default = "yes")]
    negative_is_out: bool,
    account_id: Option<String>,
    category_in: Option<String>,
    category_out: Option<String>,
    #[serde(default)]
    include_duplicates: bool,
}

fn yes() -> bool {
    true
}

struct Parsed {
    row: usize,
    date: Option<NaiveDate>,
    direction: &'static str,
    cents: i64,
    description: String,
    reference: Option<String>,
    problem: Option<String>,
    /// Why it is already in the books, in plain words.
    duplicate: Option<String>,
    /// The line as the bank wrote it.
    bank_key: String,
    /// Ledger lines typed by hand (or by a repeating bill) that this bank line is.
    typed: Vec<String>,
}

fn bank_key(date: NaiveDate, direction: &str, cents: i64, description: &str, reference: Option<&str>) -> String {
    format!("{}|{direction}|{cents}|{}|{}", ds(date), common::norm_name(description), common::norm_name(reference.unwrap_or("")))
}

fn check_no(s: &str) -> String {
    let d: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
    d.trim_start_matches('0').to_string()
}

/// A real word the bank's text and ours share ("SQ *HILLTOP PRINT 0412" and "Hilltop Printing").
fn shares_word(a: &str, b: &str) -> bool {
    const PLAIN: &[&str] = &["check", "deposit", "payment", "online", "transfer", "purchase", "debit", "credit", "card", "bank", "from", "with", "ach", "the", "and", "for", "inc", "llc"];
    let words = |s: &str| -> Vec<String> {
        s.to_lowercase().split(|c: char| !c.is_alphabetic()).filter(|w| w.len() >= 4 && !PLAIN.contains(w)).map(str::to_string).collect()
    };
    let b = words(b);
    words(a).iter().any(|x| b.iter().any(|y| x.starts_with(y.as_str()) || y.starts_with(x.as_str())))
}

/// Ledger lines a bank row may already be, each used at most once.
struct Books {
    rows: Vec<Value>,
    used: Vec<bool>,
}

impl Books {
    fn load(c: &Connection) -> Result<Books> {
        let rows = db::rows(
            c,
            "SELECT id, date, direction, amount_cents, payee, memo, reference, source, bank_key, deposited_on, deleted_at IS NOT NULL AS gone
             FROM fin_transactions WHERE in_kind = 0 AND (deleted_at IS NULL OR bank_key IS NOT NULL) ORDER BY gone, date, created_at, id",
            [],
        )?;
        let used = vec![false; rows.len()];
        Ok(Books { rows, used })
    }
    fn take(&mut self, f: impl Fn(&Value) -> bool) -> Option<Value> {
        let i = (0..self.rows.len()).find(|i| !self.used[*i] && f(&self.rows[*i]))?;
        self.used[i] = true;
        Some(self.rows[i].clone())
    }

    /// The same line from this file (or an overlapping one) brought in before.
    fn before(&mut self, key: &str, date: &str, dir: &str, cents: i64, desc: &str) -> Option<String> {
        if let Some(r) = self.take(|r| r["bank_key"] == key) {
            return Some(if r["gone"] == 1 { "You brought this line in before and deleted it.".into() } else { "Already brought in from the bank.".to_string() });
        }
        // One deposit slip that was matched to several typed checks.
        let slip = format!("{key}#slip");
        if self.take(|r| r["bank_key"] == slip.as_str()).is_some() {
            while self.take(|r| r["bank_key"] == slip.as_str()).is_some() {}
            return Some("Already matched to the checks you typed.".into());
        }
        // Lines brought in before the bank's own text was kept.
        let d = common::norm_name(desc);
        self.take(|r| {
            r["source"] == "csv" && r["bank_key"].is_null() && r["date"] == date && r["direction"] == dir && r["amount_cents"] == cents
                && (d.is_empty() || common::norm_name(r["payee"].as_str().unwrap_or("")) == d || common::norm_name(r["memo"].as_str().unwrap_or("")) == d)
        })
        .map(|_| "Already brought in from the bank.".to_string())
    }

    /// The same payment typed by hand or posted by a repeating bill: by check number, on the same day, or within a few
    /// days with a name in common. Then a deposit that is the sum of checks typed with that deposit day.
    fn typed(&mut self, date: NaiveDate, dir: &str, cents: i64, desc: &str, reference: Option<&str>) -> Option<(String, Vec<String>)> {
        let open = |r: &Value| r["source"] != "csv" && r["bank_key"].is_null() && r["gone"] == 0 && r["direction"] == dir;
        let gap = |r: &Value, k: &str| r[k].as_str().and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()).map(|d| (date - d).num_days());
        let same = |r: &Value| open(r) && r["amount_cents"] == cents;
        let no = check_no(reference.unwrap_or(""));
        let no = if no.is_empty() && desc.to_lowercase().contains("check") { check_no(desc) } else { no };
        let near = |r: &Value| gap(r, "date").is_some_and(|g| (-1..=10).contains(&g)) || gap(r, "deposited_on").is_some_and(|g| (-1..=5).contains(&g));
        let text = |r: &Value| format!("{} {}", r["payee"].as_str().unwrap_or(""), r["memo"].as_str().unwrap_or(""));
        let hit = self
            .take(|r| same(r) && !no.is_empty() && check_no(r["reference"].as_str().unwrap_or("")) == no && gap(r, "date").is_some_and(|g| (-3..=200).contains(&g)))
            .or_else(|| self.take(|r| same(r) && near(r) && shares_word(desc, &text(r))))
            .or_else(|| self.take(|r| same(r) && (gap(r, "date") == Some(0) || gap(r, "deposited_on") == Some(0))));
        if let Some(r) = hit {
            let who = r["payee"].as_str().or(r["memo"].as_str()).map(|p| format!(" ({p})")).unwrap_or_default();
            return Some((format!("Already in the ledger on {}{who}.", day_words(r["date"].as_str().unwrap_or(""))), vec![r["id"].as_str().unwrap_or("").to_string()]));
        }
        if dir == "in" {
            for back in 0..=4 {
                let day = ds(date - chrono::Duration::days(back));
                let set: Vec<usize> = (0..self.rows.len()).filter(|i| !self.used[*i] && open(&self.rows[*i]) && self.rows[*i]["deposited_on"] == day.as_str()).collect();
                if set.len() > 1 && set.iter().map(|i| self.rows[*i]["amount_cents"].as_i64().unwrap_or(0)).sum::<i64>() == cents {
                    let ids = set.iter().map(|i| self.rows[*i]["id"].as_str().unwrap_or("").to_string()).collect();
                    for i in &set {
                        self.used[*i] = true;
                    }
                    return Some((format!("Adds up to the {} gifts you marked as deposited on {}.", set.len(), day_words(&day)), ids));
                }
            }
        }
        None
    }
}

fn parse_rows(c: &Connection, rows: &[Vec<String>], m: &Mapping, first_row: usize) -> Result<Vec<Parsed>> {
    let date_col = m.date.ok_or_else(|| invalid("Please tell us which column has the date."))?;
    if m.amount.is_none() && m.debit.is_none() && m.credit.is_none() {
        return Err(invalid("Please tell us which column has the amount (or the money out and money in columns)."));
    }
    let gifts_here: i64 = db::one(c, "SELECT COUNT(*) FROM ab_contributions", [])?;
    let mut books = Books::load(c)?;
    let cell = |r: &Vec<String>, i: Option<usize>| i.and_then(|i| r.get(i)).cloned().unwrap_or_default();
    let mut out = Vec::new();
    for (i, r) in rows.iter().enumerate() {
        let date = calc::parse_bank_date(&cell(r, Some(date_col)));
        let cents: Option<i64>;
        if let Some(a) = m.amount {
            let word = m.kind.and_then(|k| type_word(&cell(r, Some(k))));
            cents = calc::parse_bank_amount(&cell(r, Some(a))).map(|c| match word {
                Some(true) => -c.abs(),
                Some(false) => c.abs(),
                None if m.negative_is_out => c,
                None => -c,
            });
        } else {
            let d = calc::parse_bank_amount(&cell(r, m.debit)).map(|c| c.abs());
            let cr = calc::parse_bank_amount(&cell(r, m.credit)).map(|c| c.abs());
            cents = match (d, cr) {
                (Some(d), _) if d > 0 => Some(-d),
                (_, Some(cr)) if cr > 0 => Some(cr),
                _ => None,
            };
        }
        let description: String = cell(r, m.description).chars().take(300).collect();
        let reference = Some(cell(r, m.reference)).filter(|s| !s.is_empty() && m.reference.is_some());
        let problem = if date.is_none() {
            Some("We could not read the date.".to_string())
        } else if cents.map(|c| c == 0).unwrap_or(true) {
            Some("We could not read the amount.".to_string())
        } else if cents.unwrap_or(0) > 0 && is_actblue(&description) {
            // Money in the bank already counts ActBlue gifts straight from ActBlue, so a payout line would count twice.
            Some(if gifts_here > 0 {
                "This is an ActBlue payout. Those gifts are already counted from ActBlue, so it is left out.".to_string()
            } else {
                "This is an ActBlue payout, so it is left out. Bring in the gifts themselves from ActBlue (Fundraising) and they will count here.".to_string()
            })
        } else {
            None
        };
        let c_ = cents.unwrap_or(0);
        let direction = if c_ < 0 { "out" } else { "in" };
        let key = date.map(|d| bank_key(d, direction, c_.abs(), &description, reference.as_deref())).unwrap_or_default();
        let duplicate = match date {
            Some(d) if problem.is_none() => books.before(&key, &ds(d), direction, c_.abs(), &description),
            _ => None,
        };
        out.push(Parsed { row: i + first_row, date, direction, cents: c_.abs(), description, reference, problem, duplicate, bank_key: key, typed: vec![] });
    }
    // Then what was typed by hand, so a line already brought in never uses up a typed one.
    for p in out.iter_mut().filter(|p| p.problem.is_none() && p.duplicate.is_none()) {
        if let Some((why, ids)) = books.typed(p.date.expect("checked"), p.direction, p.cents, &p.description, p.reference.as_deref()) {
            p.duplicate = Some(why);
            p.typed = ids;
        }
    }
    Ok(out)
}

fn load_import(c: &Connection, id: &str) -> Result<(usize, Vec<Vec<String>>, String, Option<String>)> {
    let r = db::row(c, "SELECT first_row, rows_json, status, filename FROM finance_imports WHERE id = ?1", [id])?.ok_or_else(|| not_found("import"))?;
    let rows: Vec<Vec<String>> = serde_json::from_value(r["rows"].clone()).unwrap_or_default();
    Ok((r["first_row"].as_i64().unwrap_or(2) as usize, rows, r["status"].as_str().unwrap_or("").to_string(), r["filename"].as_str().map(str::to_string)))
}

async fn import_get(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let v = state
        .db
        .call(move |c| {
            db::row(c, "SELECT id, filename, headers_json, mapping_json, status, result_json, created_at, committed_at FROM finance_imports WHERE id = ?1", [&id])?
                .ok_or_else(|| not_found("import"))
        })
        .await?;
    Ok(Json(v))
}

/// Dry run: what each row would become, which look like duplicates, which could not be read.
async fn import_check(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(m): Json<Mapping>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let v = state
        .db
        .call(move |c| {
            let (first, rows, status, _) = load_import(c, &id)?;
            if status == "done" {
                return Err(conflict("This file was already brought in."));
            }
            let parsed = parse_rows(c, &rows, &m, first)?;
            let total = parsed.len();
            let problems = parsed.iter().filter(|p| p.problem.is_some()).count();
            let dups = parsed.iter().filter(|p| p.duplicate.is_some()).count();
            let preview: Vec<Value> = parsed
                .iter()
                .take(200)
                .map(|p| {
                    json!({ "row": p.row, "date": p.date.map(ds), "direction": p.direction, "amount_cents": p.cents,
                            "description": p.description, "reference": p.reference, "problem": p.problem, "duplicate": p.duplicate.is_some(), "why": p.duplicate })
                })
                .collect();
            let good: Vec<&Parsed> = parsed.iter().filter(|p| p.problem.is_none()).collect();
            let sum = |dir: &str| good.iter().filter(|p| p.direction == dir && p.duplicate.is_none()).map(|p| p.cents).sum::<i64>();
            // A whole file going one way usually means the minus signs are the other way round, or there are none.
            let one_way = good.len() >= 4 && good.iter().all(|p| p.direction == good[0].direction);
            Ok(json!({ "rows": total, "new": total - problems - dups, "duplicates": dups, "problems": problems, "preview": preview,
                       "in_cents": sum("in"), "out_cents": sum("out"), "one_way": if one_way { Some(good[0].direction) } else { None } }))
        })
        .await?;
    Ok(Json(v))
}

async fn import_commit(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(m): Json<Mapping>) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?;
    let (iid, by) = (id.clone(), user.id.clone());
    let (added, dups, problems, fname) = state
        .db
        .tx(move |tx| {
            let (first, rows, status, fname) = load_import(tx, &iid)?;
            if status == "done" {
                return Err(conflict("This file was already brought in."));
            }
            for (cat, dir) in [(&m.category_in, "in"), (&m.category_out, "out")] {
                if let Some(cat) = cat.as_deref().filter(|s| !s.is_empty()) {
                    let d: Option<String> = tx.query_row("SELECT direction FROM fin_categories WHERE id = ?1", [cat], |r| r.get(0)).optional()?;
                    if d.as_deref() != Some(dir) {
                        return Err(invalid("Please pick categories from the list."));
                    }
                }
            }
            let account = match m.account_id.as_deref().filter(|s| !s.is_empty()) {
                Some(a) => {
                    let n: i64 = db::one(tx, "SELECT COUNT(*) FROM fin_accounts WHERE id = ?1", [a])?;
                    if n == 0 {
                        return Err(invalid("Please pick an account from the list."));
                    }
                    Some(a.to_string())
                }
                None => common::main_account(tx)?,
            };
            let parsed = parse_rows(tx, &rows, &m, first)?;
            let (mut added, mut dups, mut problems) = (0usize, 0usize, 0usize);
            for p in parsed {
                if p.problem.is_some() {
                    problems += 1;
                    continue;
                }
                if p.duplicate.is_some() && !m.include_duplicates {
                    dups += 1;
                    // The bank has now seen what was typed: tick it off, and remember which bank line it is.
                    let key = if p.typed.len() > 1 { format!("{}#slip", p.bank_key) } else { p.bank_key.clone() };
                    for t in &p.typed {
                        tx.execute("UPDATE fin_transactions SET bank_key = ?2, reconciled = 1, updated_at = ?3 WHERE id = ?1", params![t, key, time::now()])?;
                    }
                    continue;
                }
                let sref = format!("{iid}:{}", p.row);
                let t = Txn {
                    date: p.date.map(ds),
                    direction: Some(p.direction.to_string()),
                    amount_cents: Some(p.cents),
                    category_id: if p.direction == "in" { clean(m.category_in.clone(), 40) } else { clean(m.category_out.clone(), 40) },
                    account_id: account.clone(),
                    payee: Some(p.description.clone()).filter(|s| !s.is_empty()).map(|s| s.chars().take(120).collect()),
                    memo: None,
                    reference: p.reference.clone(),
                    method: Some(if p.description.to_lowercase().starts_with("check") { "check" } else { "ach" }.into()),
                    reconciled: Some(true),
                    deposited_on: if p.direction == "in" { p.date.map(ds) } else { None },
                    ..Default::default()
                };
                let mut t = t;
                if t.direction.as_deref() == Some("out") {
                    if let Some(name) = &t.payee {
                        t.vendor_id = Some(vendor_for(tx, name)?);
                    }
                }
                let tid = ids::new_id("txn");
                insert_txn(tx, &tid, &t, "csv", Some(&sref), Some(&by))?;
                tx.execute("UPDATE fin_transactions SET import_id = ?2, bank_key = ?3 WHERE id = ?1", params![tid, iid, p.bank_key])?;
                added += 1;
            }
            let result = json!({ "added": added, "duplicates": dups, "problems": problems });
            tx.execute(
                "UPDATE finance_imports SET status = 'done', committed_at = ?2, result_json = ?3, mapping_json = ?4, account_id = ?5, rows_json = '[]' WHERE id = ?1",
                params![iid, time::now(), result.to_string(), serde_json::to_string(&m)?, account],
            )?;
            Ok((added, dups, problems, fname))
        })
        .await?;
    let file = fname.map(|f| format!(" from {f}")).unwrap_or_default();
    audit::log(&state, Some(&user), "finance.import.done", &format!("{} brought in {} bank lines{}", user.first_name(), added, file), Some(("import", &id)), json!({ "added": added, "duplicates": dups, "problems": problems })).await?;
    state.bus.publish("finance.transaction.added", json!({ "import_id": id }));
    Ok(Json(json!({ "id": id, "added": added, "duplicates": dups, "problems": problems })))
}

/// For the tests and other files: a quick insert of one line.
#[allow(dead_code)]
pub(crate) fn insert_for_tests(c: &Connection, t: &Txn) -> Result<String> {
    let id = ids::new_id("txn");
    insert_txn(c, &id, t, "manual", None, None)?;
    Ok(id)
}

#[allow(dead_code)]
fn _unused(_: Map<String, Value>) {}
