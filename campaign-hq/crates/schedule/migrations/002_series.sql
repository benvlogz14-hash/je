-- Repeating events, routines, things pushed onto the schedule from other pages, and schedule automations.
-- Older rows keep working: every new column is optional.

-- A repeating event or a routine. Its days are made as ordinary rows in sch_events (series_id + occurrence_date)
-- a few months ahead, so everything that reads events (today, the day sheet, reminders, conflicts, the feed) sees them.
CREATE TABLE sch_series (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'event' CHECK (kind IN ('event','routine')),
  title TEXT NOT NULL,
  rrule TEXT NOT NULL,                       -- FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=1;UNTIL=20270301 (UNTIL a local date)
  start_date TEXT NOT NULL,                  -- the first day (local)
  start_time TEXT,                           -- HH:MM local; NULL = all day
  minutes INTEGER NOT NULL DEFAULT 60,
  exdates_json TEXT NOT NULL DEFAULT '[]',   -- skipped days (local dates)
  type_key TEXT NOT NULL DEFAULT 'other',
  tone TEXT,                                 -- colour; NULL = the type's
  location TEXT, notes TEXT,
  private INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'confirmed',
  for_kind TEXT NOT NULL DEFAULT 'candidate' CHECK (for_kind IN ('candidate','person','everyone')),
  for_user_id TEXT,
  checklist_json TEXT NOT NULL DEFAULT '[]', -- routine: lines that become that day's to-dos
  link_route TEXT, link_label TEXT,          -- routine: a page it opens
  template_key TEXT,
  paused INTEGER NOT NULL DEFAULT 0,
  calendar_id TEXT, external_id TEXT, etag TEXT,
  sync_state TEXT NOT NULL DEFAULT 'local', sync_error TEXT,
  source TEXT NOT NULL DEFAULT 'hq',         -- hq | google (a repeating event read from Google, read only)
  read_only INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE INDEX sch_s_ext ON sch_series(calendar_id, external_id);

ALTER TABLE sch_events ADD COLUMN series_id TEXT;
ALTER TABLE sch_events ADD COLUMN occurrence_date TEXT;
ALTER TABLE sch_events ADD COLUMN detached INTEGER NOT NULL DEFAULT 0;  -- changed on its own ("this one")
ALTER TABLE sch_events ADD COLUMN tone TEXT;                            -- colour; NULL = the type's
ALTER TABLE sch_events ADD COLUMN ref_type TEXT;                        -- pushed from: task | pledge | call_item | conversation | automation
ALTER TABLE sch_events ADD COLUMN ref_id TEXT;
ALTER TABLE sch_events ADD COLUMN ref_route TEXT;
ALTER TABLE sch_events ADD COLUMN ref_label TEXT;
ALTER TABLE sch_events ADD COLUMN for_user_id TEXT;                     -- whose schedule (NULL = the candidate's)
ALTER TABLE sch_events ADD COLUMN push_key TEXT;                        -- schedule::push dedupe
CREATE UNIQUE INDEX sch_e_push ON sch_events(push_key) WHERE push_key IS NOT NULL;
CREATE INDEX sch_e_series ON sch_events(series_id, occurrence_date);

-- "When this happens, put this on the schedule."
CREATE TABLE sch_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  trigger_kind TEXT NOT NULL,                -- pledge_due | donation_over | event_request | task_due | daily | conversation_followup
  trigger_json TEXT NOT NULL DEFAULT '{}',
  action_kind TEXT NOT NULL,                 -- event | todo | notify
  action_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 0,
  daily_cap INTEGER NOT NULL DEFAULT 10,
  since TEXT,                                -- only things after this count (set when switched on)
  last_run_at TEXT, last_result TEXT,
  made_count INTEGER NOT NULL DEFAULT 0,
  template_key TEXT,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE sch_rule_runs (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  made_type TEXT, made_id TEXT,
  summary TEXT NOT NULL,
  at TEXT NOT NULL,
  UNIQUE (rule_id, dedupe_key)
);
CREATE INDEX sch_rr_rule ON sch_rule_runs(rule_id, at);
