-- The ActBlue mirror (ab_*) and our own fundraising objects (fr_*).

-- One row per ActBlue line item (one recipient's share of one payment).
CREATE TABLE ab_contributions (
  lineitem_id        TEXT PRIMARY KEY,
  receipt_id         TEXT,                     -- ActBlue order number, e.g. AB123456789
  paid_at            TEXT NOT NULL,            -- UTC
  local_date         TEXT NOT NULL,            -- campaign time zone, for daily charts
  amount_cents       INTEGER NOT NULL,
  fee_cents          INTEGER,
  kind               TEXT NOT NULL DEFAULT 'contribution',  -- contribution | merchandise | event
  recurring          INTEGER NOT NULL DEFAULT 0,
  recurring_period   TEXT,                     -- once | monthly | weekly
  recurring_duration INTEGER,                  -- months pledged; NULL or 0 = until cancelled
  recurrence_number  INTEGER,                  -- 1 = first charge of a recurring pledge
  donor_id           TEXT,                     -- ab_donors.id
  first_name TEXT, last_name TEXT,
  email      TEXT COLLATE NOCASE, phone TEXT,
  addr1 TEXT, addr2 TEXT, city TEXT, state TEXT, zip TEXT, country TEXT,
  occupation TEXT, employer TEXT,
  refcode    TEXT, refcode2 TEXT,
  refcodes_json TEXT,                          -- any other custom ref codes
  form_name  TEXT,                             -- fundraising page
  form_kind  TEXT,
  form_owner TEXT,                             -- managing entity
  partner    TEXT,
  recipient  TEXT, entity_id TEXT, recipient_election TEXT,
  ab_test_name TEXT, ab_test_variation TEXT,
  is_express INTEGER, express_signup INTEGER, is_mobile INTEGER,
  payment_method TEXT,                         -- card | paypal | apple_pay | venmo | check | other
  card_type  TEXT,
  text_opt_in INTEGER,
  gift_declined INTEGER, gift_identifier TEXT,
  custom_fields_json TEXT,
  disbursement_id TEXT, disbursed_at TEXT,
  refunded_at TEXT, refund_cents INTEGER,
  disputed_at TEXT,
  status     TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid','refunded','partially_refunded','disputed')),
  source     TEXT NOT NULL,                    -- csv | api | webhook | demo | manual
  import_id  TEXT,
  raw_json   TEXT,                             -- the source row or payload, untouched
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ab_c_date   ON ab_contributions(local_date);
CREATE INDEX ab_c_paid   ON ab_contributions(paid_at);
CREATE INDEX ab_c_donor  ON ab_contributions(donor_id);
CREATE INDEX ab_c_ref    ON ab_contributions(refcode);
CREATE INDEX ab_c_ref2   ON ab_contributions(refcode2);
CREATE INDEX ab_c_form   ON ab_contributions(form_name);
CREATE INDEX ab_c_state  ON ab_contributions(state);
CREATE INDEX ab_c_email  ON ab_contributions(email);
CREATE INDEX ab_c_receipt ON ab_contributions(receipt_id);

-- One row per person who gave, kept up to date by the ingest.
CREATE TABLE ab_donors (
  id            TEXT PRIMARY KEY,
  match_key     TEXT NOT NULL UNIQUE,          -- lower-cased email, else 'first|last|zip'
  email TEXT COLLATE NOCASE, first_name TEXT, last_name TEXT, phone TEXT,
  addr1 TEXT, city TEXT, state TEXT, zip TEXT, country TEXT,
  occupation TEXT, employer TEXT,
  first_gift_at TEXT, last_gift_at TEXT,
  gift_count    INTEGER NOT NULL DEFAULT 0,
  total_cents   INTEGER NOT NULL DEFAULT 0,    -- net of refunds
  largest_cents INTEGER NOT NULL DEFAULT 0,
  refund_cents  INTEGER NOT NULL DEFAULT 0,
  recurring_active INTEGER NOT NULL DEFAULT 0,
  recurring_cents  INTEGER NOT NULL DEFAULT 0, -- current monthly equivalent
  first_refcode TEXT, last_refcode TEXT,
  contact_id    TEXT,                          -- msg_contacts.id when we know who they are in the inbox
  tags_json     TEXT NOT NULL DEFAULT '[]',
  notes         TEXT,
  do_not_contact INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX ab_d_email ON ab_donors(email);
CREATE INDEX ab_d_total ON ab_donors(total_cents DESC);
CREATE INDEX ab_d_last  ON ab_donors(last_gift_at);
CREATE INDEX ab_d_state ON ab_donors(state);

-- One row per recurring pledge.
CREATE TABLE ab_recurring (
  id             TEXT PRIMARY KEY,             -- the receipt id of the first charge
  donor_id       TEXT,
  started_at     TEXT NOT NULL,
  amount_cents   INTEGER NOT NULL,
  period         TEXT NOT NULL DEFAULT 'monthly',
  duration       INTEGER,
  charges        INTEGER NOT NULL DEFAULT 1,
  last_charge_at TEXT,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','completed','lapsed')),
  cancelled_at   TEXT,
  form_name TEXT, refcode TEXT
);
CREATE INDEX ab_r_status ON ab_recurring(status);
CREATE INDEX ab_r_donor ON ab_recurring(donor_id);

CREATE TABLE ab_imports (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                          -- csv_upload | csv_api | webhook_backfill | demo
  filename TEXT,
  csv_type TEXT,
  date_from TEXT, date_to TEXT,
  started_at TEXT NOT NULL, finished_at TEXT,
  rows_total INTEGER NOT NULL DEFAULT 0, rows_new INTEGER NOT NULL DEFAULT 0,
  rows_updated INTEGER NOT NULL DEFAULT 0, rows_skipped INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',      -- running | done | failed
  error TEXT,
  by_user TEXT
);

CREATE TABLE ab_webhook_events (
  id TEXT PRIMARY KEY,
  received_at TEXT NOT NULL,
  kind TEXT,                                   -- contribution | refund | cancellation | unknown
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',          -- new | done | failed
  error TEXT
);

-- Fundraising pages seen in the data, plus the campaign's default donate form.
CREATE TABLE ab_forms (
  name       TEXT PRIMARY KEY,
  url        TEXT,
  kind       TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  first_seen TEXT,
  archived   INTEGER NOT NULL DEFAULT 0
);

-- What we know about each ref code (ActBlue only stores the code itself).
CREATE TABLE fr_refcodes (
  code       TEXT PRIMARY KEY,
  label      TEXT,
  channel    TEXT,                             -- instagram | facebook | email | sms | mail | event | door | ads | web | other
  campaign   TEXT,                             -- free grouping, e.g. 'December push'
  tone       TEXT,
  notes      TEXT,
  archived   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT
);
-- Money spent on a ref code (an ad buy, a mailer), for return on spend.
CREATE TABLE fr_refcode_costs (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  note TEXT,
  created_by TEXT, created_at TEXT NOT NULL
);
CREATE INDEX fr_rc_code ON fr_refcode_costs(code);

CREATE TABLE fr_goals (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'amount' CHECK (kind IN ('amount','donors','recurring','new_donors')),
  target INTEGER NOT NULL,                     -- cents for amount and recurring, a count otherwise
  start_date TEXT NOT NULL, end_date TEXT NOT NULL,
  refcode TEXT, form_name TEXT,                -- optional scope
  tone TEXT, pinned INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL
);

-- Call time: a sheet is a list of people to call.
CREATE TABLE fr_call_sheets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  note TEXT,
  event_id TEXT,                               -- schedule block it belongs to
  created_by TEXT, created_at TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE fr_call_items (
  id TEXT PRIMARY KEY,
  sheet_id TEXT NOT NULL REFERENCES fr_call_sheets(id) ON DELETE CASCADE,
  donor_id TEXT,
  name TEXT NOT NULL, phone TEXT, email TEXT,
  why TEXT,                                    -- why this person is on the list, in plain words
  ask_cents INTEGER,
  sort INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','reached','left_message','no_answer','pledged','gave','declined','skip')),
  pledged_cents INTEGER,
  notes TEXT,
  follow_up_date TEXT,
  called_at TEXT, called_by TEXT
);
CREATE INDEX fr_ci_sheet ON fr_call_items(sheet_id, sort);

CREATE TABLE fr_pledges (
  id TEXT PRIMARY KEY,
  donor_id TEXT, name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  pledged_at TEXT NOT NULL, due_date TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','fulfilled','lapsed','cancelled')),
  fulfilled_lineitem_id TEXT,
  source TEXT, notes TEXT,
  created_by TEXT, created_at TEXT NOT NULL
);
