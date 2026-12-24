//! The `finance` module: the full financial picture.
//!
//! Ledger of money in and out (not ActBlue: that is read from `ab_contributions`, never copied), categories,
//! accounts, vendors, recurring bills, CSV import and export, budget against actual, cash on hand, burn, runway,
//! a week-by-week cash forecast, debts and candidate loans, reporting periods and deadlines, the report tie-out,
//! contribution limits and the legal timers. See `README.md` for the endpoints.

use hq_core::prelude::*;

pub mod calc;
pub mod common;
pub mod compliance;
mod ledger;
mod plan;
mod reports;
pub mod rules;
mod seed;
mod summary;

/// Columns and one table the kernel migration does not have.
const MIGRATIONS: &[(&str, &str)] = &[
  (
    "finance_001_extras",
    "ALTER TABLE fin_categories ADD COLUMN report_line TEXT;
     ALTER TABLE fin_categories ADD COLUMN fec_code TEXT;
     ALTER TABLE fin_categories ADD COLUMN voter_contact INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE fin_categories ADD COLUMN fundraising INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE fin_categories ADD COLUMN share_bp INTEGER;
     ALTER TABLE fin_categories ADD COLUMN help TEXT;
     ALTER TABLE fin_transactions ADD COLUMN deposited_on TEXT;
     ALTER TABLE fin_transactions ADD COLUMN contributor_addr TEXT;
     ALTER TABLE fin_transactions ADD COLUMN contributor_city TEXT;
     ALTER TABLE fin_transactions ADD COLUMN contributor_state TEXT;
     ALTER TABLE fin_transactions ADD COLUMN contributor_zip TEXT;
     ALTER TABLE fin_transactions ADD COLUMN contributor_employer TEXT;
     ALTER TABLE fin_transactions ADD COLUMN contributor_occupation TEXT;
     ALTER TABLE fin_transactions ADD COLUMN import_id TEXT;
     ALTER TABLE fin_periods ADD COLUMN report_code TEXT;
     ALTER TABLE fin_periods ADD COLUMN snapshot_json TEXT;
     ALTER TABLE fin_periods ADD COLUMN reminders_json TEXT NOT NULL DEFAULT '[]';
     ALTER TABLE fin_debts ADD COLUMN lender TEXT;
     CREATE INDEX fin_t_source_ref ON fin_transactions(source_ref);
     CREATE TABLE finance_imports (
       id TEXT PRIMARY KEY,
       filename TEXT,
       account_id TEXT,
       headers_json TEXT NOT NULL DEFAULT '[]',
       rows_json TEXT NOT NULL DEFAULT '[]',
       mapping_json TEXT,
       status TEXT NOT NULL DEFAULT 'staged',
       result_json TEXT,
       created_by TEXT,
       created_at TEXT NOT NULL,
       committed_at TEXT
     );",
  ),
  compliance::MIGRATION,
  (
    // bank_key: which line of a bank file this payment is, as the bank wrote it, so the same file brought in again
    // matches even after someone tidied the name, date or category. first_row: where the rows start in the file.
    "finance_003_bank_key",
    "ALTER TABLE fin_transactions ADD COLUMN bank_key TEXT;
     CREATE INDEX fin_t_bank_key ON fin_transactions(bank_key);
     ALTER TABLE finance_imports ADD COLUMN first_row INTEGER NOT NULL DEFAULT 2;",
  ),
];

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("finance", routes)
        .migrations(MIGRATIONS)
        .jobs(jobs)
        .start(|state| Box::pin(async move { seed::ensure_defaults(&state).await }))
}

/// Mounted at `/api/finance`, for signed-in people only. Every handler checks its own permission.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/ping", get(ping))
        .merge(summary::routes())
        .merge(ledger::routes())
        .merge(plan::routes())
        .merge(reports::routes())
        .merge(rules::routes())
        .merge(compliance::routes())
}

async fn ping(AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    Ok(Json(json!({ "module": "finance", "ok": true })))
}

fn jobs(r: &mut JobRegistry) {
    // Posts recurring bills whose date has come. Safe to run twice: each posting has a unique source_ref.
    r.on("finance.recurring", |state: AppState, _job: Job| async move {
        ledger::post_due_recurring(&state, None).await.map(|_| ())
    });
    r.every("finance.recurring", Duration::from_secs(60 * 60));
    // Bell notices before report due dates and legal timers. Safe to run twice: what was sent is remembered.
    r.on("finance.reminders", |state: AppState, _job: Job| async move {
        reports::send_reminders(&state).await?;
        rules::send_timer_notices(&state).await?;
        Ok(())
    });
    r.every("finance.reminders", Duration::from_secs(60 * 60));
    // Compliance: the bell for new high-risk issues and deadlines onto the schedule. Each is sent once.
    r.on("finance.compliance", |state: AppState, _job: Job| async move { compliance::tick(&state).await });
    r.every("finance.compliance", Duration::from_secs(60 * 60));
}
