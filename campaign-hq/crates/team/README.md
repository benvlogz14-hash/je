# hq-team: people, sign-in screens, chat, tasks, approvals, activity, settings

The Team module is how the campaign's people work together inside Campaign HQ: who is on the team and what each person
may do, team chat (with discussions on any one thing), tasks, the candidate's Approvals screen, the activity feed, and
the Settings pages for the campaign, people, appearance and data.

Sign-in itself (passwords, sessions, invites, one-time links, `/api/settings/campaign` and `/api/settings/appearance`)
is in `hq-core`; this module owns the screens for those and everything under `/api/team`.

## Run it

```bash
cd campaign-hq
export CARGO_TARGET_DIR=$PWD/target/overnight
HQ_PORT=4310 HQ_DEMO=1 cargo run -p hq-team --example team-dev     # then open http://localhost:4310/dev/login?as=owner
cargo test -p hq-team
node tests/e2e/team.mjs                                            # HQ_E2E_URL changes the address
```

The example is `examples/team-dev.rs` (named after the module, as ARCHITECTURE.md asks, so it never collides with
another module's dev example in the shared build folder). The browser check expects a freshly started dev server: it
approves and declines the sample approvals, so a second run against the same data folder fails on purpose. Start the
server again (without `HQ_DATA`, or with an empty folder) before each run.

## Endpoints (all under `/api/team`, signed in only; non-GET requests need `X-HQ-Request: 1`)

| Endpoint | Who | What |
| --- | --- | --- |
| `GET /people` | anyone signed in | `{ items: [{ id, name, role, title, tone, online, last_seen_at }] }`, active people, never emails (the contract in ARCHITECTURE.md) |
| `GET /people/manage` | ManagePeople | everyone incl. turned-off people, with emails, plus the invites still waiting |
| `POST /people/invite` `{ name, email, role }` | ManagePeople | `{ invite, url }`: a one-time link (7 days) to copy and send yourself. The app sends no email. |
| `DELETE /people/invites/{id}` | ManagePeople | the invite link stops working |
| `PATCH /people/{id}` `{ role, title, name }` | ManagePeople | only owners change owners; one owner always stays; nobody changes their own role |
| `POST /people/{id}/disable`, `/enable` | ManagePeople | turned off = signed out everywhere and cannot sign in |
| `DELETE /people/{id}` | ManagePeople | removes the account; their chat messages stay, their tasks become unassigned |
| `POST /people/{id}/link` | ManagePeople | a one-time sign-in link (24 hours) to copy and send |
| `GET /me`, `PATCH /me` `{ name, title, tone, simple_view }` | anyone | my profile (the password is `POST /api/auth/password`) |
| `GET /chat/rooms` | UseTeam | Everyone, direct messages with each teammate, and discussions, with unread counts and the last line |
| `GET /chat/unread` | UseTeam | `{ total, rooms: { room: n } }` |
| `GET /chat/rooms/{room}/messages?before&limit` | UseTeam | oldest first, `next` = cursor for older |
| `POST /chat/rooms/{room}/messages` `{ body, reply_to, attachments, title, href }` | UseTeam | @mentions (by name) send a bell notice; attachments are file ids from `POST /api/files`; `title`/`href` name a discussion the first time |
| `PATCH /chat/messages/{id}` `{ body }`, `DELETE /chat/messages/{id}` | UseTeam | your own (owners and admins may remove anyone's; the words are wiped, "This message was deleted" stays) |
| `POST /chat/rooms/{room}/read` | UseTeam | marks the room read |
| `GET /tasks?status&assignee&q&ref_type&ref_id&due&sort&dir&limit` | UseTeam | `{ items, counts: { todo, doing, done, mine, overdue } }`; sort is due, priority, created, updated, title or board |
| `POST /tasks`, `GET/PATCH/DELETE /tasks/{id}` | UseTeam | title, notes, status (todo, doing, done), assignee, due date, priority, a link to a thing, board order |
| `GET /approvals?status=pending\|approved\|declined\|cancelled\|decided` | UseTeam | the contract shape plus `can_decide`, `waiting_for`, `decided_by_name`, `note` |
| `GET /approvals/count` | UseTeam | `{ pending, for_me }` |
| `GET /approvals/{id}` | UseTeam | one approval |
| `POST /approvals/{id}/decide` `{ decision, note }` | Approve, and the approval's `for_role` | queues the approval's named job through `hq_core::approvals::decide` and tells the person who asked |
| `POST /approvals` `{ title, summary, text, for_role }` | UseTeam | a teammate asks for a yes on anything (nothing runs when it is decided; they get a notice) |
| `POST /approvals/{id}/cancel` | the person who asked, owners, admins | takes it back |
| `GET /activity?area&actor&q&target_type&target_id&from&to&cursor&limit` | UseTeam | the feed, newest first, filtered |
| `GET /activity/areas` | UseTeam | the area chips with counts |
| `GET /data/summary` | ManageSettings | what is stored (counts per kind), the database size, sample data on or off |
| `GET /data/export` | ExportData | a zip: one CSV per table and a read-me. Passwords, sessions, invites and secrets are left out; cells that start with `=`, `+`, `-` or `@` are defused for spreadsheets |
| `GET /data/backup` | ExportData | a copy of the database made with SQLite's backup API (safe while the app runs) |
| `GET /data/jobs?status`, `POST /data/jobs/{id}/retry`, `/cancel` | ManageSettings | background work with plain labels and reasons; payloads are never sent |
| `GET /data/sample`, `POST /data/sample` `{ on }` | ManageSettings | sample data on or off (and Clear) through `hq_demo` |

Rooms: `general`, `dm:<userA>:<userB>` (ids sorted; only those two can read it), `thread:<type>:<id>`. Discussions on a
donor or contact also need ViewDonors. Viewers have no team chat, tasks, approvals or activity at all.

Live events (ids only): `team.chat.new`, `team.chat.changed`, `team.task.changed`, `team.approval.changed`,
`team.people.changed`, `team.activity.new` (through `audit::log`), `notify.new`, `settings.changed`.

## Jobs

- `team.task_reminders`, every 30 minutes: a bell notice to whoever has a task due today or overdue, once a day per task
  (`team_task_reminders`).

## Tables

Core tables from `001_core.sql` (users, invites, activity, notifications, jobs) and `007_team_ai.sql` (chat_messages,
chat_reads, tasks, approvals). The module's own migration `team_001_threads` adds `team_threads` (the title and link of
each discussion), `team_task_reminders` and three indexes.

## Pages

| Route | File |
| --- | --- |
| `/login`, `/setup` (first run, three steps), `/invite/:token` | `web/js/pages/auth/login.js`, `setup.js`, `invite.js` |
| Team: Chat, Tasks, Approvals, Activity | `web/js/pages/team/chat.js`, `tasks.js`, `approvals.js`, `activity.js` (shared bits in `conversation.js`, `shared.js`) |
| Settings: Campaign, People, Appearance, Data | `web/js/pages/settings/campaign.js`, `people.js`, `appearance.js`, `data.js` |

CSS: `web/css/pages/team.css` (`team-`) and `web/css/pages/settings.css` (`set-`).

### Thread panel (for other pages)

```js
import { ThreadButton, ThreadDrawer, ThreadPanel } from '/js/pages/team/thread-panel.js';

html`<${ThreadButton} type="flow" id=${flow.id} title=${flow.name} href=${`/automations/flows/${flow.id}`} />`
html`<${ThreadDrawer} open=${open} onClose=${close} type="event" id=${ev.id} title=${ev.title} href=${href} />`
html`<${ThreadPanel} type="broadcast" id=${b.id} title=${b.name} href=${href} inline />`
```

`type` is lower-case letters and underscores, `id` the thing's id; `title` and `href` (a page inside the app) are saved
with the first message so Team chat lists the discussion and links back. They draw nothing for people without team chat.

## Settings and secrets

No secrets of its own. Campaign fields are the kernel's `campaign.*` settings; appearance is stored per person by the
kernel.

## Sample data

`examples/team-dev.rs` (only with `HQ_DEMO=1`, never in the real app) adds, for the made-up "Jane Doe for State Senate":
a morning of team chat in Everyone with an @mention, two direct messages, a discussion on the year-end match flow; seven
tasks spread over today, this week, later and no date, in all three columns, one linked to a flow; four approvals (a
supporter message for the candidate with the text to approve, a speaking request with when and where, a $1,850 payment
for an owner or admin, one already decided with a note); a few activity lines; and one invite waiting. Convincing sample
data for this area has real-sounding campaign chores with due dates around today, approvals that show exactly what
would go out, and a mix of people (founders, a staffer, the candidate, a treasurer who is a viewer).

## Not done

- The invite and sign-in links are copied by hand; the app sends no email (on purpose).
- Chat has no reactions, search inside messages, or typing indicators.
- The browser check needs a fresh dev server each run (see above).
