-- Schedule: the campaign calendar and its links to Google Calendar and iCal feeds.

CREATE TABLE sch_event_types (
  key TEXT PRIMARY KEY,                        -- call_time | fundraiser | meet_greet | canvass | phone_bank | forum | press | community | staff | travel | personal | deadline | other
  label TEXT NOT NULL,
  tone TEXT NOT NULL,
  default_minutes INTEGER NOT NULL DEFAULT 60,
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sch_calendars (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('google','ical')),
  account TEXT,                                -- the Google account it belongs to
  external_id TEXT,                            -- Google calendar id
  url TEXT,                                    -- iCal address (kept in secrets when it is a private address; this holds a masked copy)
  name TEXT NOT NULL,
  tone TEXT,
  access TEXT NOT NULL DEFAULT 'reader',       -- owner | writer | reader
  shown INTEGER NOT NULL DEFAULT 1,
  write_target INTEGER NOT NULL DEFAULT 0,     -- new events made here are written to this calendar
  sync_token TEXT,
  last_sync_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE sch_events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  type_key TEXT NOT NULL DEFAULT 'other',
  start_at TEXT NOT NULL,                      -- UTC; for all-day events the local midnight in UTC
  end_at TEXT NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL, end_date TEXT NOT NULL,   -- campaign time zone (end_date inclusive)
  location TEXT, address TEXT, link TEXT,
  notes TEXT,
  briefing_json TEXT NOT NULL DEFAULT '{}',    -- purpose, run_of_show, attendees, talking_points, ask, attire, press, contacts
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','tentative','requested','declined','cancelled')),
  requested_by TEXT, decided_by TEXT, decided_at TEXT, decision_note TEXT,
  staff_lead_id TEXT,
  travel_before_min INTEGER NOT NULL DEFAULT 0,
  travel_after_min INTEGER NOT NULL DEFAULT 0,
  goal_cents INTEGER,                          -- fundraising goal for the event
  refcode TEXT, form_name TEXT,                -- what money raised by it is tagged with
  call_sheet_id TEXT,
  private INTEGER NOT NULL DEFAULT 0,          -- only the candidate and admins see the details
  calendar_id TEXT,                            -- sch_calendars.id it lives in (NULL = only in Campaign HQ)
  source TEXT NOT NULL DEFAULT 'hq' CHECK (source IN ('hq','google','ical','system')),
  external_id TEXT, etag TEXT, external_updated TEXT, html_link TEXT,
  sync_state TEXT NOT NULL DEFAULT 'local' CHECK (sync_state IN ('local','synced','dirty','error')),
  sync_error TEXT,
  recurring_id TEXT,                           -- Google's recurringEventId, for instances of a repeat
  read_only INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX sch_e_start ON sch_events(start_at);
CREATE INDEX sch_e_dates ON sch_events(start_date, end_date);
CREATE UNIQUE INDEX sch_e_ext ON sch_events(calendar_id, external_id) WHERE external_id IS NOT NULL;
