-- Campaign HQ: kernel tables. Timestamps are UTC text 'YYYY-MM-DDTHH:MM:SSZ'. Dates are 'YYYY-MM-DD' in the campaign's time zone.
-- Money is integer cents. Ids are text (a short prefix + ULID).

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('owner','admin','staff','candidate','viewer')),
  title         TEXT,
  tone          TEXT NOT NULL DEFAULT 'sky',
  password_hash TEXT,
  simple_view   INTEGER NOT NULL DEFAULT 0,
  disabled_at   TEXT,
  last_seen_at  TEXT,
  created_at    TEXT NOT NULL,
  created_by    TEXT
);

CREATE TABLE sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  last_used_at TEXT,
  user_agent   TEXT,
  ip           TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Invitations for new people, and one-time sign-in links for people who already have an account.
CREATE TABLE invites (
  id         TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL DEFAULT 'invite' CHECK (kind IN ('invite','login_link')),
  email      TEXT COLLATE NOCASE,
  name       TEXT,
  role       TEXT,
  user_id    TEXT REFERENCES users(id) ON DELETE CASCADE,
  created_by TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT
);

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,          -- JSON
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- Tokens and keys, encrypted at rest (see hq_core::settings::Secrets). Never returned by any API.
CREATE TABLE secrets (
  key        TEXT PRIMARY KEY,
  nonce      BLOB NOT NULL,
  value      BLOB NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE activity (
  id          TEXT PRIMARY KEY,
  at          TEXT NOT NULL,
  actor_id    TEXT,
  actor_name  TEXT,
  kind        TEXT NOT NULL,         -- e.g. 'finance.expense.added'
  summary     TEXT NOT NULL,         -- plain English, shown in the activity feed
  target_type TEXT,
  target_id   TEXT,
  detail      TEXT                   -- JSON
);
CREATE INDEX activity_at ON activity(at DESC);
CREATE INDEX activity_target ON activity(target_type, target_id);

CREATE TABLE notifications (
  id      TEXT PRIMARY KEY,
  at      TEXT NOT NULL,
  user_id TEXT,                      -- NULL = everyone
  kind    TEXT NOT NULL,             -- money | inbox | automation | schedule | team | approval | problem | system
  title   TEXT NOT NULL,
  body    TEXT,
  route   TEXT,                      -- where "Open" goes
  tone    TEXT
);
CREATE INDEX notifications_at ON notifications(at DESC);
CREATE TABLE notification_reads (
  notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at         TEXT NOT NULL,
  PRIMARY KEY (notification_id, user_id)
);

CREATE TABLE jobs (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,
  key          TEXT,                 -- optional de-duplication key
  payload      TEXT NOT NULL,        -- JSON
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed','cancelled')),
  run_at       TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  last_error   TEXT,
  progress     REAL,
  note         TEXT,
  created_at   TEXT NOT NULL,
  started_at   TEXT,
  finished_at  TEXT
);
CREATE INDEX jobs_due ON jobs(status, run_at);
CREATE UNIQUE INDEX jobs_live_key ON jobs(key) WHERE key IS NOT NULL AND status IN ('queued','running');

CREATE TABLE files (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  sha256      TEXT NOT NULL,
  path        TEXT NOT NULL,         -- relative to <data>/files
  purpose     TEXT,                  -- receipt | flow_image | avatar | import | export
  uploaded_by TEXT,
  at          TEXT NOT NULL
);

-- Tracked short links: <public_url>/l/<code>. A donate link carries the ref code that ActBlue reports back,
-- and its own code travels as refcode2 ('hq_<code>'), which is how a gift is tied to a person, a flow or a broadcast.
CREATE TABLE links (
  id          TEXT PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  url         TEXT NOT NULL,         -- final destination
  kind        TEXT NOT NULL DEFAULT 'generic' CHECK (kind IN ('generic','donate')),
  label       TEXT,
  refcode     TEXT,
  refcode2    TEXT,
  source_type TEXT,                  -- flow | broadcast | sequence | growth | manual | schedule
  source_id   TEXT,
  node_id     TEXT,
  contact_id  TEXT,                  -- set when the link was made for one person
  clicks      INTEGER NOT NULL DEFAULT 0,
  created_by  TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX links_source ON links(source_type, source_id);
CREATE INDEX links_refcode ON links(refcode);

CREATE TABLE link_clicks (
  id         TEXT PRIMARY KEY,
  link_id    TEXT NOT NULL REFERENCES links(id) ON DELETE CASCADE,
  at         TEXT NOT NULL,
  contact_id TEXT,
  ua         TEXT,
  ip_hash    TEXT
);
CREATE INDEX link_clicks_link ON link_clicks(link_id, at);

-- A gift tied back to what caused it (written by the ActBlue ingest through hq_core::links::attribute).
CREATE TABLE attributions (
  lineitem_id  TEXT PRIMARY KEY,
  link_id      TEXT,
  contact_id   TEXT,
  source_type  TEXT,
  source_id    TEXT,
  node_id      TEXT,
  refcode      TEXT,
  amount_cents INTEGER NOT NULL,
  at           TEXT NOT NULL
);
CREATE INDEX attributions_source ON attributions(source_type, source_id);
CREATE INDEX attributions_contact ON attributions(contact_id);
