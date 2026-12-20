-- Finance: everything that is not an ActBlue gift. ActBlue money is read from ab_contributions, never copied here.

CREATE TABLE fin_accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'bank' CHECK (kind IN ('bank','cash','card','other')),
  opening_cents INTEGER NOT NULL DEFAULT 0,
  opening_date TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE fin_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  group_name TEXT,
  tone TEXT,
  system_key TEXT UNIQUE,                      -- stable key for built-in categories, e.g. 'fees'
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE fin_vendors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  addr1 TEXT, city TEXT, state TEXT, zip TEXT,
  default_category_id TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE fin_transactions (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  category_id TEXT, account_id TEXT, vendor_id TEXT,
  payee TEXT,                                  -- who was paid, or who gave (non-ActBlue money in)
  memo TEXT,
  method TEXT,                                 -- card | check | ach | cash | in_kind | other
  reference TEXT,                              -- check number, invoice number
  contributor_type TEXT,                       -- individual | pac | party | candidate | other (money in only)
  in_kind INTEGER NOT NULL DEFAULT 0,
  event_id TEXT,                               -- schedule event it belongs to
  refcode TEXT,                                -- spend to attribute to a ref code
  recurring_id TEXT,
  receipt_file_id TEXT,
  source TEXT NOT NULL DEFAULT 'manual',       -- manual | csv | recurring | demo
  source_ref TEXT,
  reconciled INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX fin_t_date ON fin_transactions(date);
CREATE INDEX fin_t_cat ON fin_transactions(category_id);
CREATE INDEX fin_t_vendor ON fin_transactions(vendor_id);

CREATE TABLE fin_budgets (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL,
  month TEXT NOT NULL,                         -- 'YYYY-MM'
  amount_cents INTEGER NOT NULL,
  UNIQUE (category_id, month)
);

CREATE TABLE fin_recurring (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'out',
  amount_cents INTEGER NOT NULL,
  category_id TEXT, vendor_id TEXT, account_id TEXT,
  cadence TEXT NOT NULL DEFAULT 'monthly' CHECK (cadence IN ('weekly','monthly','quarterly','yearly')),
  next_date TEXT NOT NULL,
  end_date TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE fin_debts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'loan' CHECK (kind IN ('candidate_loan','loan','unpaid_bill')),
  original_cents INTEGER NOT NULL,
  balance_cents INTEGER NOT NULL,
  incurred_date TEXT, due_date TEXT,
  notes TEXT, closed_at TEXT
);

-- Reporting periods and filing deadlines.
CREATE TABLE fin_periods (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  start_date TEXT NOT NULL, end_date TEXT NOT NULL,
  due_date TEXT,
  filed_at TEXT,
  notes TEXT
);
