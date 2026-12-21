-- What the Schedule module needs beyond core migration 006 (which is never edited).

-- Events: requests, briefing state, key dates, reminders and busy blocks.
ALTER TABLE sch_events ADD COLUMN request_json TEXT;          -- who asked and what for (requests only)
ALTER TABLE sch_events ADD COLUMN approval_id TEXT;           -- approvals.id for a request
ALTER TABLE sch_events ADD COLUMN briefing_ready INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sch_events ADD COLUMN seen_at TEXT;               -- when the candidate opened the briefing
ALTER TABLE sch_events ADD COLUMN source_url TEXT;            -- key dates: the official page the date came from
ALTER TABLE sch_events ADD COLUMN key_kind TEXT;              -- key dates: filing | report | registration | early_voting | election_day | books_close | other
ALTER TABLE sch_events ADD COLUMN owner_id TEXT;              -- key dates: who is responsible
ALTER TABLE sch_events ADD COLUMN reminder_minutes INTEGER;   -- NULL = the campaign default
ALTER TABLE sch_events ADD COLUMN busy INTEGER NOT NULL DEFAULT 0;   -- only "busy" is known (busy-only calendars)
ALTER TABLE sch_events ADD COLUMN updated_by TEXT;
CREATE INDEX sch_e_status ON sch_events(status);
CREATE INDEX sch_e_cal ON sch_events(calendar_id);

-- Calendars: two-way or busy only, and the Google push channel.
ALTER TABLE sch_calendars ADD COLUMN mode TEXT NOT NULL DEFAULT 'two_way';   -- two_way | busy_only
ALTER TABLE sch_calendars ADD COLUMN time_zone TEXT;
ALTER TABLE sch_calendars ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sch_calendars ADD COLUMN channel_id TEXT;
ALTER TABLE sch_calendars ADD COLUMN channel_resource_id TEXT;
ALTER TABLE sch_calendars ADD COLUMN channel_expires_at TEXT;
ALTER TABLE sch_calendars ADD COLUMN full_sync_at TEXT;
ALTER TABLE sch_calendars ADD COLUMN event_count INTEGER NOT NULL DEFAULT 0;
CREATE INDEX sch_c_channel ON sch_calendars(channel_id);

-- What changed on each event, in plain words (the candidate's "what changed" banner reads this).
CREATE TABLE sch_changes (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  at TEXT NOT NULL,
  by_id TEXT,
  by_name TEXT,
  source TEXT NOT NULL DEFAULT 'hq',          -- hq | google | ical | system
  summary TEXT NOT NULL
);
CREATE INDEX sch_ch_event ON sch_changes(event_id, at);
CREATE INDEX sch_ch_at ON sch_changes(at);

-- Reminders already sent, so each goes out once.
CREATE TABLE sch_reminders (
  event_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (event_id, kind)
);
