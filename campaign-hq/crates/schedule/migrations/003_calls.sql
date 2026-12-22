-- Call time sessions: the candidate pressed "Start my calls" (ActBlue's Call Time opens beside us), then said how many
-- calls were made. The calls themselves are logged in ActBlue, never here.
CREATE TABLE sch_call_sessions (
  id TEXT PRIMARY KEY,
  event_id TEXT UNIQUE,            -- the call time block; NULL = calls made outside any block
  user_id TEXT NOT NULL,
  started_at TEXT,
  snoozed_until TEXT,              -- "In 10 minutes"
  finished_at TEXT,
  calls INTEGER,
  skipped_at TEXT, skip_reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX sch_cs_open ON sch_call_sessions(user_id, created_at);
