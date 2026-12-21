# Inbox module (`hq-inbox`)

The team inbox and the people we message. Everyone who writes to the campaign on Instagram or Facebook shows up here;
teammates read, reply, leave notes for each other, hand conversations around, and keep each person's tags, fields and
history in one place. Nothing is sent without a person pressing Send.

Pages (Preact, no build step):

| Route | File |
| --- | --- |
| `/inbox` | `web/js/pages/inbox/inbox.js` (the list; three columns on wide screens) |
| `/inbox/:contactId` | `web/js/pages/inbox/conversation.js` (the thread and composer) |
| `/automations/people` | `web/js/pages/automations/people.js` (People, Tags, Fields, Segments, Saved replies) |
| `/automations/people/:id` | `web/js/pages/automations/person.js` (one person; the inbox panel uses `PersonDetails` from here) |

Styles: `web/css/pages/inbox.css` (prefix `inb-`).

## What it does

- **Conversation list**: views open, mine, unassigned, snoozed, closed and all, with counts; filters for channel, tag
  and unread; search by name, handle, email and message text; newest first; paging by cursor; live updates.
- **One conversation**: messages and team notes in order, older pages on request, who sent each automated message
  (flow, broadcast, teammate), the reply window with a countdown, and a clear "Automation is paused for this person"
  strip with Resume.
- **Reply** through `state.services.sender()` with `human_agent: true` and `Origin::Agent`. The 7 day human window is
  checked first and a closed window is refused with the reason. Replying pauses automation for
  `messaging.pause_hours` (default 12), gives an unassigned conversation to whoever replied, and reopens it.
- **Composer**: "/" for saved replies (`{{first_name}}`, `{{name}}`, `{{my_name}}` filled in), emoji, a picture
  (uploaded to `/api/files` with purpose `flow_image`), up to 13 quick reply buttons, Ctrl or Cmd + Enter sends.
- **Team notes** with @mentions (typed "@First" or "@Full Name", or picked from the list): each person mentioned gets a
  bell notice linking to the conversation.
- **Assign, close, reopen, snooze** (1 hour, 3 hours, tomorrow morning, next Monday, or any number of hours; a job wakes
  snoozed conversations and tells whoever has them), **pause or resume automation**, **mark read**.
- **The person**: name, handle, channel, follower, email, phone, ZIP, custom fields, tags, source, first seen, the flows,
  broadcasts and sequences they went through, and, only with ViewDonors, their gifts from `ab_donors` /
  `ab_contributions` and the attributions to our messages. Edit fields and tags; merge two people.
- **People table**: search, tag, follower, source, segment and gave filters; sort by name, last message, first seen or
  (with ViewDonors) gave; tick rows to add or remove a tag in bulk or export them.
- **Tags** with colours and counts, **custom fields** (text, number, date, yes/no, pick from a list), **segments** with
  a live count, **saved replies** with shortcuts.
- **CSV import** with column matching (match by email, then handle, then phone; only empty values are filled; new
  fields are made for `field.<key>` columns) and **CSV export** (ExportData; cells starting with = + - @ are
  prefixed so spreadsheets do not run them).
- An inbound handler (priority 1000) reopens a closed or snoozed conversation when the person writes again.

## Endpoints (all under `/api/inbox`, all need a signed-in person)

| Method and path | Permission | What |
| --- | --- | --- |
| `GET /summary` | any signed-in person | `{ open, unread, mine, unassigned, automation_share_7d, median_first_reply_minutes }` (counts only) |
| `GET /conversations` | ViewInbox | `?view&channel&tag&q&unread&limit&cursor` → `{ items, next, counts }` |
| `GET /conversations/{id}` | ViewInbox | `?before&limit` → `{ conversation, window, human_window, items, next }` |
| `POST /conversations/{id}/reply` | ReplyInbox | `{ text, image_url?, quick_replies? }` |
| `POST /conversations/{id}/notes` | ReplyInbox | `{ text, mentions? }` |
| `POST /conversations/{id}/assign` | ReplyInbox | `{ user_id \| null }` |
| `POST /conversations/{id}/status` | ReplyInbox | `{ status: open \| closed }` |
| `POST /conversations/{id}/snooze` | ReplyInbox | `{ until }` (UTC) or `{ hours }`, up to 90 days |
| `POST /conversations/{id}/automation` | ReplyInbox | `{ paused, hours? }` (no hours: until resumed) |
| `POST /conversations/{id}/read` | ViewInbox | marks it read |
| `GET /teammates`, `GET /channels` | ViewInbox | for the assign menu, mentions and filters |
| `GET /contacts` | ViewInbox | `?q&tag&follower&channel&source&segment&gave&sort&dir&limit&cursor&ids` |
| `GET /contacts/{id}` | ViewInbox | the profile; `giving` is null without ViewDonors |
| `PATCH /contacts/{id}` | ReplyInbox | `{ name, email, phone, zip, notes, fields }` |
| `POST /contacts/{id}/tags`, `DELETE /contacts/{id}/tags?name=` | ReplyInbox | add or remove one tag |
| `POST /contacts/bulk-tag` | ReplyInbox | `{ ids (≤ 5,000), tag, remove? }` |
| `POST /contacts/merge` | EditAutomations | `{ keep_id, merge_id }` |
| `GET /contacts/export` | ExportData | CSV with the table's filters (or `ids`); Gave only with ViewDonors |
| `POST /contacts/import/preview`, `POST /contacts/import` | EditAutomations | `{ csv }` / `{ csv, mapping, tag?, channel_id? }`, 5 MB, 20,000 rows |
| `GET/POST /tags`, `PATCH/DELETE /tags/{id}` | ViewInbox / ReplyInbox / EditAutomations | tags with tone and count |
| `GET/POST /fields`, `PATCH/DELETE /fields/{key}` | ViewInbox / EditAutomations | custom fields |
| `GET/POST /segments`, `PATCH/DELETE /segments/{id}` | ViewInbox / EditAutomations | saved rules with live counts |
| `POST /audience/count` | ViewInbox | `{ rules }` → `{ total, can_message_now, opted_out }` through `hq_core::audience` |
| `GET/POST /replies`, `PATCH/DELETE /replies/{id}` | ViewInbox / ReplyInbox | saved replies |

Live events (ids only, never names or text): `inbox.message.new { id, contact_id }`, `inbox.conversation.changed { id }`.
Audit lines: assignment, close/open, snooze, automation pause/resume, tag and field changes, bulk tagging, merges,
imports and exports.

## Jobs and settings

- `inbox.unsnooze` every 60 seconds: reopens snoozed conversations whose time has come and notifies the assignee.
- `messaging.pause_hours` (default 12): how long automation stays quiet after a teammate replies.
- No secrets of its own.

## Sample data and the dev server

```
export CARGO_TARGET_DIR=$PWD/target/overnight
HQ_PORT=4315 HQ_DEMO=1 cargo run -p hq-inbox --example inbox-dev
node tests/e2e/inbox.mjs
```

The example (`examples/inbox-dev.rs`, not `--example dev`) adds a stand-in Sender that records messages and applies
the windows but never sends anything, `POST /api/inboxdev/inbound { contact_id, text }` to fake an incoming message,
and, when the database has no people yet, the made-up "Jane Doe for State Senate" sample people, tags, fields, saved
replies, segments, flows, a broadcast and gifts (`HQ_INBOX_SAMPLE=0` skips it). With `HQ_DEMO=1` the shared demo data
usually fills the database first, and then that is used instead.

## Tests

- `cargo test -p hq-inbox`: unit tests (cursors, LIKE escaping, CSV reading and formula safety, field values, the median
  first reply, safe image addresses) and API tests (sign-in and viewer checks on every route, filters and SQL injection
  attempts, replies through a test Sender and the closed window, notes and mentions, assign/close/snooze/pause/read,
  giving hidden from viewers, fields and tags, segments and audience counts, saved replies, import, export and merge,
  the summary, events with ids only).
- `node tests/e2e/inbox.mjs`: every page at 1440, 834 and 390 px, the main actions, a second teammate seeing replies and
  notes live, and a viewer seeing nothing. Screenshots in `tests/e2e/shots/inbox/`.

## Not done yet

- The real Sender (hq-channels) decides whether its own sends update `unread` and publish `inbox.message.new`; the inbox
  reads whatever it records.
- Pausing automation stops new flows and broadcasts only where those modules check `automation_paused_until`.
- No typing indicators or "who is viewing" presence on a conversation.
- Pictures are sent as a separate message before the text (Instagram does not take both in one message).
