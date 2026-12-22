CREATE TABLE out_blasts (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,                    -- sms | email
  mode TEXT NOT NULL DEFAULT 'all',         -- all (paced by the app) | one (a person presses Send for each)
  name TEXT NOT NULL, subject TEXT, body TEXT NOT NULL DEFAULT '',
  image_id TEXT, image_url TEXT, link_label TEXT, link_url TEXT,
  filter_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft',     -- draft | waiting | scheduled | sending | paused | sent | cancelled
  send_at TEXT, practice INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0, approval_id TEXT, note TEXT,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT, finished_at TEXT
);
CREATE INDEX out_b_created ON out_blasts(created_at);
CREATE TABLE out_messages (
  id TEXT PRIMARY KEY,
  blast_id TEXT, person_id TEXT,
  channel TEXT NOT NULL, direction TEXT NOT NULL,   -- sms | email; in | out
  address TEXT NOT NULL,                            -- the other side's number or email
  body TEXT NOT NULL DEFAULT '', image_url TEXT,
  status TEXT NOT NULL,                             -- queued | sending | sent | delivered | opened | clicked | failed | blocked | received
  error TEXT, provider_id TEXT, token TEXT,
  practice INTEGER NOT NULL DEFAULT 0,
  by_id TEXT, at TEXT NOT NULL, read_at TEXT
);
CREATE UNIQUE INDEX out_m_once ON out_messages(blast_id, address) WHERE blast_id IS NOT NULL;
CREATE UNIQUE INDEX out_m_provider ON out_messages(provider_id) WHERE provider_id IS NOT NULL;
CREATE UNIQUE INDEX out_m_token ON out_messages(token) WHERE token IS NOT NULL;
CREATE INDEX out_m_blast ON out_messages(blast_id, status);
CREATE INDEX out_m_address ON out_messages(channel, address, at);
CREATE INDEX out_m_person ON out_messages(person_id, at);
CREATE INDEX out_m_at ON out_messages(channel, direction, at);
-- Every number and address that said stop. Checked right before each send, whoever the person is.
CREATE TABLE out_stops (channel TEXT NOT NULL, address TEXT NOT NULL COLLATE NOCASE, why TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (channel, address));
