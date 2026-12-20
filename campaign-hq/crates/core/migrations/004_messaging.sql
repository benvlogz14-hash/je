-- Messaging: channels, people we talk to, conversations, messages, comments.

CREATE TABLE msg_channels (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('instagram','messenger','simulator','telegram','webchat')),
  name        TEXT NOT NULL,                   -- '@janedoe' or the Page name
  external_id TEXT,                            -- Instagram user id or Page id
  username    TEXT,
  avatar_url  TEXT,
  status      TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected','needs_attention','disconnected')),
  config_json TEXT NOT NULL DEFAULT '{}',      -- non-secret settings; tokens live in secrets as 'channel.<id>.token'
  last_error  TEXT,
  connected_at TEXT, connected_by TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE msg_contacts (
  id            TEXT PRIMARY KEY,
  channel_id    TEXT NOT NULL REFERENCES msg_channels(id) ON DELETE CASCADE,
  external_id   TEXT NOT NULL,                 -- Instagram-scoped or Page-scoped user id
  name TEXT, username TEXT, avatar_url TEXT,
  email TEXT COLLATE NOCASE, phone TEXT, zip TEXT,
  is_follower   INTEGER,                       -- NULL = unknown
  follower_count INTEGER,
  fields_json   TEXT NOT NULL DEFAULT '{}',    -- custom fields by key
  source        TEXT,                          -- how they first arrived: 'comment:<post>' | 'keyword:<word>' | 'ref:<ref>' | 'story' | 'dm' | 'import'
  first_seen_at TEXT NOT NULL,
  last_inbound_at TEXT, last_outbound_at TEXT,
  last_message_at TEXT, last_message_text TEXT, last_message_dir TEXT,
  unread        INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'closed' CHECK (status IN ('open','closed','snoozed')),
  snoozed_until TEXT,
  assigned_to   TEXT,                          -- users.id
  automation_paused_until TEXT,                -- a person took over; flows stay quiet until then
  opted_out_at  TEXT,
  blocked_at    TEXT,
  disclosed_at  TEXT,                          -- when they were first told the replies are automated
  donor_id      TEXT,                          -- ab_donors.id once a gift is tied to them
  donated_cents INTEGER NOT NULL DEFAULT 0,
  notes         TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (channel_id, external_id)
);
CREATE INDEX msg_c_last ON msg_contacts(last_message_at DESC);
CREATE INDEX msg_c_status ON msg_contacts(status, last_message_at DESC);
CREATE INDEX msg_c_email ON msg_contacts(email);
CREATE INDEX msg_c_assigned ON msg_contacts(assigned_to);

CREATE TABLE msg_tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  tone TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE msg_contact_tags (
  contact_id TEXT NOT NULL REFERENCES msg_contacts(id) ON DELETE CASCADE,
  tag_id     TEXT NOT NULL REFERENCES msg_tags(id) ON DELETE CASCADE,
  at TEXT NOT NULL, by TEXT,                   -- by: user id, 'flow:<id>' or 'import'
  PRIMARY KEY (contact_id, tag_id)
);
CREATE INDEX msg_ct_tag ON msg_contact_tags(tag_id);

-- Custom field definitions (values live in msg_contacts.fields_json).
CREATE TABLE msg_fields (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'text' CHECK (type IN ('text','number','date','yes_no','choice')),
  options_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE msg_messages (
  id           TEXT PRIMARY KEY,
  contact_id   TEXT NOT NULL REFERENCES msg_contacts(id) ON DELETE CASCADE,
  channel_id   TEXT NOT NULL,
  direction    TEXT NOT NULL CHECK (direction IN ('in','out','note')),   -- note = internal team note
  kind         TEXT NOT NULL DEFAULT 'text',   -- text | image | card | cards | quick_reply | postback | comment | story_reply | story_mention | reaction | system
  text         TEXT,
  content_json TEXT,                           -- the full hq_core::messaging::Content for outbound, attachments for inbound
  payload      TEXT,                           -- quick reply or button payload on inbound
  external_id  TEXT,                           -- platform message id
  origin       TEXT NOT NULL DEFAULT 'contact',-- contact | flow | broadcast | sequence | agent | ai | system
  user_id      TEXT,                           -- teammate who sent it or wrote the note
  flow_id TEXT, node_id TEXT, run_id TEXT, broadcast_id TEXT,
  comment_id   TEXT,                           -- the comment this message answers (private reply) or came from
  status       TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('queued','sent','delivered','read','failed','blocked','received')),
  error        TEXT,                           -- plain English reason when failed or blocked
  at           TEXT NOT NULL,
  delivered_at TEXT, read_at TEXT
);
CREATE INDEX msg_m_contact ON msg_messages(contact_id, at);
CREATE UNIQUE INDEX msg_m_external ON msg_messages(channel_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX msg_m_flow ON msg_messages(flow_id);
CREATE INDEX msg_m_at ON msg_messages(at);

-- Posts and reels we know about (for "comment on this post" triggers).
CREATE TABLE msg_posts (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  kind TEXT,                                   -- post | reel | story | live
  caption TEXT, permalink TEXT, thumb_url TEXT,
  posted_at TEXT,
  UNIQUE (channel_id, external_id)
);

CREATE TABLE msg_comments (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  post_external_id TEXT,
  external_id TEXT NOT NULL,
  contact_id TEXT,
  from_external_id TEXT, username TEXT,
  text TEXT,
  at TEXT NOT NULL,
  trigger_id TEXT,                             -- the trigger it matched, if any
  public_reply TEXT,                           -- what we answered under the comment
  private_reply_at TEXT,                       -- when the DM went out
  hidden INTEGER NOT NULL DEFAULT 0,
  UNIQUE (channel_id, external_id)
);
CREATE INDEX msg_cm_post ON msg_comments(post_external_id, at);

-- Saved audiences. filter_json is an hq_core::audience::RuleSet.
CREATE TABLE msg_segments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  filter_json TEXT NOT NULL,
  created_by TEXT, created_at TEXT NOT NULL
);

CREATE TABLE msg_canned (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  shortcut TEXT,
  created_by TEXT, created_at TEXT NOT NULL
);

-- Raw webhook deliveries, for de-duplication and for looking at what a platform really sent.
CREATE TABLE msg_webhook_events (
  id TEXT PRIMARY KEY,
  received_at TEXT NOT NULL,
  source TEXT NOT NULL,                        -- instagram | messenger | telegram
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',          -- new | done | failed | ignored
  error TEXT
);
CREATE INDEX msg_we_at ON msg_webhook_events(received_at);
