CREATE TABLE ppl_people (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'person',      -- person | org
  name TEXT NOT NULL,
  first_name TEXT,
  email TEXT COLLATE NOCASE, phone TEXT,    -- phone is +13035550142
  website TEXT, address TEXT, city TEXT, state TEXT, zip TEXT,
  donor_id TEXT, contact_id TEXT,           -- ab_donors.id, msg_contacts.id
  source TEXT NOT NULL,                     -- donor | dm | import | manual | text
  sms_ok INTEGER NOT NULL DEFAULT 0,        -- agreed to campaign texts
  sms_ok_how TEXT,
  no_sms_at TEXT, no_sms_why TEXT,          -- opted out of texts
  no_email_at TEXT, no_email_why TEXT,
  line_type TEXT,                           -- mobile | landline | voip | tollfree | unknown (NULL = never checked)
  line_carrier TEXT, line_from TEXT, line_at TEXT, -- where the answer came from: 'Twilio', 'the file', 'a failed text'
  merged_into TEXT,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX ppl_p_donor ON ppl_people(donor_id) WHERE donor_id IS NOT NULL;
CREATE UNIQUE INDEX ppl_p_contact ON ppl_people(contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX ppl_p_email ON ppl_people(email);
CREATE INDEX ppl_p_phone ON ppl_people(phone);
CREATE INDEX ppl_p_name ON ppl_people(name COLLATE NOCASE);
CREATE TABLE ppl_org_people (org_id TEXT NOT NULL, person_id TEXT NOT NULL, PRIMARY KEY (org_id, person_id));
CREATE INDEX ppl_op_person ON ppl_org_people(person_id);
CREATE TABLE ppl_notes (
  id TEXT PRIMARY KEY, person_id TEXT NOT NULL, body TEXT NOT NULL,
  by_id TEXT, by_name TEXT, at TEXT NOT NULL, edited_at TEXT
);
CREATE INDEX ppl_n_person ON ppl_notes(person_id, at);
CREATE TABLE ppl_tags (person_id TEXT NOT NULL, tag TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY (person_id, tag));
CREATE INDEX ppl_t_tag ON ppl_tags(tag);
CREATE TABLE ppl_lists (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  kind TEXT NOT NULL,                       -- picked | smart
  filter_json TEXT NOT NULL DEFAULT '{}', tone TEXT NOT NULL DEFAULT 'sky',
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE ppl_list_people (list_id TEXT NOT NULL, person_id TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (list_id, person_id));
CREATE INDEX ppl_lp_person ON ppl_list_people(person_id);
CREATE TABLE ppl_paths (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, tone TEXT NOT NULL DEFAULT 'lavender',
  feed_list_id TEXT,                        -- everyone on this list joins the first stage by themselves
  sort INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE ppl_stages (id TEXT PRIMARY KEY, path_id TEXT NOT NULL, name TEXT NOT NULL, tone TEXT NOT NULL DEFAULT 'sky', add_tag TEXT, sort INTEGER NOT NULL);
CREATE INDEX ppl_s_path ON ppl_stages(path_id, sort);
CREATE TABLE ppl_cards (
  id TEXT PRIMARY KEY, path_id TEXT NOT NULL, stage_id TEXT NOT NULL, person_id TEXT NOT NULL,
  assigned_to TEXT, sort REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, moved_at TEXT NOT NULL,
  UNIQUE (stage_id, person_id)
);
CREATE INDEX ppl_c_path ON ppl_cards(path_id, stage_id, sort);
CREATE INDEX ppl_c_person ON ppl_cards(person_id);
-- Who the feed already added, so a card a person removed does not come back.
CREATE TABLE ppl_fed (path_id TEXT NOT NULL, person_id TEXT NOT NULL, PRIMARY KEY (path_id, person_id));
CREATE TABLE ppl_moves (id TEXT PRIMARY KEY, person_id TEXT NOT NULL, path_id TEXT NOT NULL, what TEXT NOT NULL, by_name TEXT, at TEXT NOT NULL);
CREATE INDEX ppl_m_person ON ppl_moves(person_id, at);
