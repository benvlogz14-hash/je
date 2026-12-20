-- Automation: flows, triggers, runs, broadcasts, sequences, growth tools.

CREATE TABLE flow_flows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  folder TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','live','paused','archived')),
  graph_json TEXT NOT NULL,                    -- the draft being edited (see ARCHITECTURE.md, "Flow graph")
  published_json TEXT,                         -- what is live
  version INTEGER NOT NULL DEFAULT 0,
  published_at TEXT, published_by TEXT,
  template_key TEXT,
  refcode TEXT,                                -- default ref code for donate buttons in this flow
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE flow_triggers (
  id TEXT PRIMARY KEY,
  flow_id TEXT NOT NULL REFERENCES flow_flows(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('keyword','comment','story_reply','story_mention','welcome','default_reply','ref_link','ice_breaker','menu','live_comment')),
  channel_id TEXT,                             -- NULL = every connected channel
  config_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  hits INTEGER NOT NULL DEFAULT 0,
  last_hit_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX flow_tr_flow ON flow_triggers(flow_id);
CREATE INDEX flow_tr_kind ON flow_triggers(kind, enabled);

CREATE TABLE flow_runs (
  id TEXT PRIMARY KEY,
  flow_id TEXT NOT NULL,
  flow_version INTEGER NOT NULL,
  contact_id TEXT NOT NULL,
  trigger_id TEXT,
  trigger_kind TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','waiting','done','stopped','failed')),
  node_id TEXT,                                -- where the run is
  waiting_for TEXT,                            -- reply | choice | delay | follow
  wait_until TEXT,
  vars_json TEXT NOT NULL DEFAULT '{}',
  comment_id TEXT,                             -- the comment that started it, if any
  started_at TEXT NOT NULL, updated_at TEXT NOT NULL, ended_at TEXT,
  end_reason TEXT
);
CREATE INDEX flow_r_contact ON flow_runs(contact_id, status);
CREATE INDEX flow_r_flow ON flow_runs(flow_id, started_at);

-- One row per thing that happened in a run: the funnel is counted from these.
CREATE TABLE flow_events (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL, flow_id TEXT NOT NULL, flow_version INTEGER,
  node_id TEXT, contact_id TEXT,
  kind TEXT NOT NULL,                          -- start | enter | sent | reply | click | input_ok | input_bad | branch | goal | handoff | error | end
  detail_json TEXT,
  at TEXT NOT NULL
);
CREATE INDEX flow_e_flow ON flow_events(flow_id, node_id, kind);
CREATE INDEX flow_e_run ON flow_events(run_id);
CREATE INDEX flow_e_at ON flow_events(at);

CREATE TABLE bc_broadcasts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  channel_id TEXT,
  audience_json TEXT NOT NULL DEFAULT '{}',    -- hq_core::audience::RuleSet
  content_json TEXT,                           -- an hq_core::messaging::Content, or NULL when flow_id is set
  flow_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','needs_approval','scheduled','sending','sent','cancelled','failed')),
  scheduled_at TEXT, started_at TEXT, finished_at TEXT,
  approval_id TEXT,
  refcode TEXT,
  stats_json TEXT NOT NULL DEFAULT '{}',       -- audience, eligible, sent, blocked, failed, delivered, read, clicked, replied, raised_cents
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE bc_recipients (
  broadcast_id TEXT NOT NULL REFERENCES bc_broadcasts(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',      -- pending | sent | blocked | failed | skipped
  reason TEXT,
  message_id TEXT,
  at TEXT,
  PRIMARY KEY (broadcast_id, contact_id)
);

CREATE TABLE seq_sequences (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','live','paused','archived')),
  steps_json TEXT NOT NULL DEFAULT '[]',       -- [{ id, wait_hours, send_at?, content | flow_id }]
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE seq_subscriptions (
  id TEXT PRIMARY KEY,
  sequence_id TEXT NOT NULL REFERENCES seq_sequences(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL,
  step INTEGER NOT NULL DEFAULT 0,
  next_at TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','done','stopped')),
  started_at TEXT NOT NULL,
  UNIQUE (sequence_id, contact_id)
);
CREATE INDEX seq_sub_due ON seq_subscriptions(status, next_at);

-- Growth tools: friendly wrappers that own a trigger or a link (comment-to-DM on a post, a QR code, a bio link page).
CREATE TABLE gr_tools (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('comment_to_dm','story_reply','ref_link','qr_code','bio_page','keyword','ice_breakers','menu','welcome')),
  name TEXT NOT NULL,
  channel_id TEXT,
  flow_id TEXT, trigger_id TEXT, link_id TEXT,
  config_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
