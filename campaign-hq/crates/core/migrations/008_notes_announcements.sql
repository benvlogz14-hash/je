-- Home's to-dos, announcements and shared notes (added 2026-12-21).
-- To-dos are the same rows as Team's tasks; a to-do may now have a time of day as well as a date.

ALTER TABLE tasks ADD COLUMN due_time TEXT;          -- 'HH:MM' in the campaign zone, only with a due_date

-- Announcements sent inside the app (never by email or text). 'big' ones stay at the top of Home until read.
CREATE TABLE announcements (
  id          TEXT PRIMARY KEY,
  headline    TEXT NOT NULL,
  body        TEXT,
  importance  TEXT NOT NULL DEFAULT 'normal' CHECK (importance IN ('normal','big')),
  audience    TEXT NOT NULL DEFAULT 'people' CHECK (audience IN ('candidate','team','people')),
  sent_by     TEXT,
  sent_at     TEXT NOT NULL,
  withdrawn_at TEXT
);
CREATE INDEX announcements_at ON announcements(sent_at);
CREATE TABLE announcement_recipients (
  announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at         TEXT,                              -- when they pressed Got it (the sender sees it)
  PRIMARY KEY (announcement_id, user_id)
);
CREATE INDEX announcement_recipients_user ON announcement_recipients(user_id, read_at);

-- Notes: private, shared with chosen people (view or edit) or with the whole team.
CREATE TABLE notes (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL,
  title         TEXT NOT NULL DEFAULT '',
  body          TEXT NOT NULL DEFAULT '',
  color         TEXT NOT NULL DEFAULT 'butter',
  tags_json     TEXT NOT NULL DEFAULT '[]',
  share         TEXT NOT NULL DEFAULT 'private' CHECK (share IN ('private','people','team')),
  team_can_edit INTEGER NOT NULL DEFAULT 0,          -- with share = 'team': may teammates change it
  version       INTEGER NOT NULL DEFAULT 1,          -- goes up by one on every change (edit conflicts)
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  updated_by    TEXT,
  deleted_at    TEXT                               -- deleted notes can be put back (Undo)
);
CREATE INDEX notes_owner ON notes(owner_id, updated_at);
CREATE TABLE note_shares (
  note_id  TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  can_edit INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (note_id, user_id)
);
CREATE INDEX note_shares_user ON note_shares(user_id);
-- Each person's own way of keeping a note: pinned, and as a sticky note on their board (where it sits).
CREATE TABLE note_prefs (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pinned  INTEGER NOT NULL DEFAULT 0,
  sticky  INTEGER NOT NULL DEFAULT 0,
  x       REAL NOT NULL DEFAULT 0,                   -- left edge as a share of the board's width (0 to 1)
  y       REAL NOT NULL DEFAULT 0,                   -- top edge in pixels
  z       INTEGER NOT NULL DEFAULT 0,                -- stacking order
  PRIMARY KEY (note_id, user_id)
);
