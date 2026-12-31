-- What happened on one call, as the caller tapped it.
CREATE TABLE fu_results (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,                    -- who made the call; the messages go from their own email
  item_id TEXT,                             -- fr_call_items.id when it came from a call list
  person_id TEXT,                           -- ppl_people.id
  name TEXT NOT NULL, first_name TEXT,
  email TEXT, phone TEXT,
  typed INTEGER NOT NULL DEFAULT 0,         -- the address was typed by hand on this call
  outcome TEXT NOT NULL CHECK (outcome IN ('promised','voicemail','callback','talked','declined','gave')),
  amount_cents INTEGER,
  callback_date TEXT,
  note TEXT,                                -- the caller's own words, never sent as they are
  personal TEXT,                            -- the line Claude wrote from the note
  leave_alone INTEGER NOT NULL DEFAULT 0,   -- they asked not to be contacted
  pledge_id TEXT, task_id TEXT, note_id TEXT,
  before TEXT,                              -- what this call changed on the contact, so taking it back puts that right too
  why_none TEXT,                            -- why there is no message for them
  written_at TEXT,                          -- NULL until the messages are written
  sample INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL
);
CREATE UNIQUE INDEX fu_r_item ON fu_results(item_id, user_id) WHERE item_id IS NOT NULL;
CREATE INDEX fu_r_user ON fu_results(user_id, at);

CREATE TABLE fu_drafts (
  id TEXT PRIMARY KEY,
  result_id TEXT NOT NULL REFERENCES fu_results(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email','sms')),
  address TEXT NOT NULL,
  subject TEXT, body TEXT NOT NULL,
  -- writing (Claude is adding a line) | waiting (for a person) | queued | sending | sent | failed | check (may have gone) | skipped
  status TEXT NOT NULL,
  hold TEXT,                                -- why it never goes by itself
  auto INTEGER NOT NULL DEFAULT 0,          -- it goes without a person pressing Send
  edited INTEGER NOT NULL DEFAULT 0,
  practice INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  rev INTEGER NOT NULL DEFAULT 1,           -- goes up with every change to the words, so nobody sends words they did not see
  send_at TEXT, started_at TEXT, sent_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX fu_d_user ON fu_drafts(user_id, status);
CREATE INDEX fu_d_due ON fu_drafts(status, send_at);
CREATE INDEX fu_d_result ON fu_drafts(result_id);
CREATE INDEX fu_d_address ON fu_drafts(address, sent_at);
CREATE TRIGGER fu_d_rev AFTER UPDATE OF subject, body, address ON fu_drafts WHEN NEW.body IS NOT OLD.body OR NEW.subject IS NOT OLD.subject OR NEW.address IS NOT OLD.address
BEGIN UPDATE fu_drafts SET rev = OLD.rev + 1 WHERE id = NEW.id; END;
