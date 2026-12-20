-- Team work: chat, tasks, approvals. AI: usage and the approved answers the assistant may use.

CREATE TABLE chat_messages (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL,                          -- 'general' | 'dm:<userA>:<userB>' (ids sorted) | 'thread:<type>:<id>' (a discussion on a thing)
  user_id TEXT,                                -- NULL = a system line
  body TEXT NOT NULL,
  mentions_json TEXT NOT NULL DEFAULT '[]',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  reply_to TEXT,
  at TEXT NOT NULL, edited_at TEXT, deleted_at TEXT
);
CREATE INDEX chat_room ON chat_messages(room, at);
CREATE TABLE chat_reads (
  room TEXT NOT NULL, user_id TEXT NOT NULL, last_read_at TEXT NOT NULL,
  PRIMARY KEY (room, user_id)
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')),
  assignee_id TEXT,
  due_date TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  ref_type TEXT, ref_id TEXT,                  -- the thing it is about
  sort REAL NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, done_at TEXT
);
CREATE INDEX tasks_status ON tasks(status, due_date);

-- Anything that waits for a yes from a person. When decided, the job named in on_approve / on_decline is queued.
CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                          -- broadcast | flow_publish | schedule_request | expense | answer | custom
  title TEXT NOT NULL,
  summary TEXT,
  preview_json TEXT,                           -- what to show the person deciding
  ref_type TEXT, ref_id TEXT,
  requested_by TEXT, requested_at TEXT NOT NULL,
  for_role TEXT,                               -- who may decide: 'candidate' | 'admin' | NULL (any admin or the candidate)
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','cancelled')),
  decided_by TEXT, decided_at TEXT, note TEXT,
  on_approve_job TEXT, on_decline_job TEXT, job_payload TEXT
);
CREATE INDEX approvals_status ON approvals(status, requested_at);

CREATE TABLE ai_usage (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  feature TEXT NOT NULL,                       -- dm_reply | summary | draft | flow_draft | ask | classify
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_micros INTEGER NOT NULL DEFAULT 0,      -- millionths of a dollar
  user_id TEXT, contact_id TEXT,
  ok INTEGER NOT NULL DEFAULT 1, error TEXT
);
CREATE INDEX ai_usage_at ON ai_usage(at);

-- Approved answers: the only facts the assistant may state to the public.
CREATE TABLE kb_articles (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,                         -- usually the question
  body TEXT NOT NULL,                          -- the approved answer
  tags_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT, updated_at TEXT NOT NULL, created_at TEXT NOT NULL
);

-- Questions the assistant could not answer from the approved answers (so the team can add one).
CREATE TABLE kb_gaps (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  contact_id TEXT,
  at TEXT NOT NULL,
  resolved_at TEXT, article_id TEXT
);
