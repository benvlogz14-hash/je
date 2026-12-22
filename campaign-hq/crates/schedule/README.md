# hq-schedule: the campaign calendar, synced both ways with Google Calendar

Where the candidate has to be and what they need to know when they get there. Staff plan it, anyone can ask for time,
the candidate reads it in the car. Home, the Inbox and Call time read `GET /api/schedule/today` and
`GET /api/schedule/events`; nobody else writes `sch_*` tables.

## What it does

- **Events** (`sch_events`): title, type, date and time (or all day, across days), confirmed or hold, place, address with
  a map link, video link, notes, staff lead, travel before and after (the sheet shows **Leave by**), private (only the
  candidate, owner and admins see what it is; everyone else, the feed and other screens see **Busy**), a **briefing**
  (why we go, step by step, her part, what to say, the ask, who is with her, who to find, press, attire, what to bring,
  after), a **fundraising goal** with an ActBlue ref code or form (money raised is counted from `ab_contributions`
  between the start and a day after the end), and a **call sheet** for call time (progress and a Start calls button).
  Deleting is soft: the reply carries an undo address and the page offers Undo.
- **Event types** (`sch_types`): 16 seeded once on start (call time, fundraiser, donor meeting, canvass, meet and greet,
  community event, phone bank, forum or debate, endorsement meeting, press, recording, staff meeting, prep, personal,
  travel, deadline) with a colour and default length; owners and admins add, rename, recolour or archive them.
- **Warnings**, worked out on every read (never stored): two confirmed events overlap (red), not enough time to drive
  between two stops at different places (it uses the later event's travel time, else the default of 15 minutes), a
  stop with an address but no drive time, a day over 12 hours counting drive time.
- **Quick add by typing**: "Lunch with the teachers union Friday 1pm for 30 min at Luigi's". `quick.rs` reads the day
  (today, tomorrow, weekdays, "next Tuesday", "Jan 5", "1/5", ISO), the time and length ("1pm", "1:30-3", "noon",
  "for 45 min", "for 2 hours", "all day"), the place ("at ...") and guesses the type from the words. The page shows what
  it understood as you type.
- **Requests** (`requests.rs`): anyone signed in can ask for the candidate's time with the group, contact, what it is,
  her part, crowd, press, flexibility and an answer-by date. It is an `sch_events` row with status `requested` (never on
  the calendar or the feed) and an approval through `hq_core::approvals` (kind `schedule_request`), so it also shows on
  the Team page. Yes / Hold / No (with a note) from either place lands the same way (`apply_decision`, idempotent) and
  sends the asker a bell notice. Viewers never see a requester's email or phone.
- **Reminders** (job `schedule.reminders`, every minute, each sent once via `sch_reminders`): a bell notice to the
  candidate and staff lead before each event (default 60 minutes, per event `reminder_minutes`), at leave time, key
  dates 14, 7, 3 and 1 days ahead, admins when an event within a day has no briefing, approvers when a request has
  waited over 3 days.
- **Day sheet** (`GET /api/schedule/daysheet?date`): every stop in order with leave times, warnings, money, call sheet
  and briefing; printable.
- **Key dates**: `GET /api/schedule/presets` lists the kinds (filing deadline, finance report, registration, early
  voting, mail ballot, election day, books close, other) with a hint each, **and no dates**. The team adds a date with
  `POST /api/schedule/key-dates`, which needs the official source address; it is shown on the event. Nothing here
  invents or ships a date.
- **The schedule on any phone**: `POST /api/schedule/feed {action: create|reset|off}` makes a secret address
  `/ical/<token>.ics`. Only a SHA-256 of the token is stored; the address is shown once. The feed (`ical::write_feed`)
  covers 30 days back to a year ahead; private and busy events are `Busy` with no place or notes; holds are TENTATIVE.
- **Other calendars by link**: an iCal secret address (`POST /api/schedule/calendars/ical`), checked as a public
  address (`http::check_public_url`), kept in `state.secrets` (`schedule.ical.<id>`; the database keeps a masked copy),
  read every 15 minutes with `http::fetch_public` (job `schedule.ical.sync`). `ical.rs` reads folded lines, escapes,
  all-day, UTC / floating / TZID times including Windows zone names, RRULE (daily, weekly by day, monthly by day or
  "2nd Tuesday", yearly; interval, count, until), EXDATE and moved or cancelled single days. Events are read only.

## Google Calendar, both ways (`google.rs`)

- The admin makes the campaign's own Google sign-in once (the card walks through it: project, Calendar API, consent
  screen, the two scopes, a Web client with the shown redirect address) and pastes the client ID (setting
  `schedule.google.client_id`) and secret (`state.secrets`, never shown again).
- **Connect** (`POST /api/schedule/google/connect`) returns Google's sign-in address with PKCE (S256), a single-use
  `state` (15 minutes, tied to the user who started it), `access_type=offline` and `prompt=consent`. Scopes are the
  narrowest that work: `calendar.events.owned` (change events on calendars the account owns) and
  `calendar.calendarlist.readonly`. The callback `/oauth/schedule/google/callback` checks the state and user, trades the
  code, keeps the refresh token in `state.secrets` and returns to the card with `?connected=1` or a plain `?error=`.
- The calendar list is read; the primary calendar is shown and becomes where new events go. Others start hidden; the
  admin chooses which show and which one is written to. Calendars the account can only read are marked read only.
- **Reading** (job `schedule.google.sync`): incremental with sync tokens; `410 Gone` means a full read (events no longer
  there are removed); `singleEvents=true`, so repeats come as their days; cancelled items delete; our own writes coming
  back (same etag) are skipped; if both sides changed, Google wins and the change is noted in the event's history.
- **Writing** (job `schedule.google.push`, queued after every change to an event on a Google calendar): inserted with an
  id made from ours (first 32 hex of SHA-256 of our id, so a retry can't make a copy; 409 means it is there, so it is
  patched) and our id in `extendedProperties.private.hqId`; changes are PATCHed with `If-Match` (a 412 means Google
  changed it, so Google's copy is taken); deletes are DELETEd with `If-Match`; 404/410 means already gone.
  **Every write has `sendUpdates=none` and no attendees are ever written**, so nobody is invited or emailed.
- **Live updates**: on an https address, `events.watch` channels (renewed before they expire); the hook
  `POST /hooks/schedule/google` checks the channel id and its random token in constant time before reading anything
  (403 on a mismatch). Otherwise, and as a safety net, every shown calendar is read every 5 minutes (`schedule.google.tick`).
- A refresh token that Google refuses (`invalid_grant`) marks the connection `needs_reconnect`: admins get a notice, the
  Schedule and the card say so in plain words with **Reconnect**, and changes wait (marked dirty) until it is back.
- **Disconnect** stops channels, revokes the token at Google, removes events that only came from Google and unlinks ours
  (they stay in Campaign HQ). Nothing is deleted in Google.

## Endpoints

Mounted at `/api/schedule` (signed in; every non-GET needs `X-HQ-Request: 1`).

| Route | Who | What |
| --- | --- | --- |
| `GET /events?from&to[&type&q&calendar&status&include=requests]` | everyone | `{ items, warnings, day_warnings, from, to }`; up to 400 days |
| `POST /events`, `PATCH /events/{id}`, `DELETE /events/{id}`, `POST /events/{id}/restore` | `edit_schedule` | private events only by owner, admin, candidate; read-only, busy and requested rows are 409 |
| `GET /events/{id}` | everyone | the event with `extras` (money raised, call sheet) and its warnings |
| `GET /events/{id}/history`, `POST /events/{id}/seen` | everyone / the candidate | who changed what; "read by the candidate" |
| `GET /today` | everyone | `{ date, items, next: event \| null }` |
| `GET /types`, `POST /types`, `PATCH /types/{key}` | everyone / `manage_settings` | event types |
| `POST /quick {text, preview}` | `edit_schedule` (preview: everyone) | quick add |
| `GET /requests?status=waiting\|decided\|mine`, `POST /requests`, `POST /requests/{id}/decide {decision, note}` | everyone (non-staff see their own) / `approve` | requests |
| `GET /daysheet?date` | everyone | the day sheet |
| `GET /presets`, `GET /key-dates`, `POST /key-dates` | everyone / `edit_schedule` | key dates (source address required) |
| `GET /feed`, `POST /feed` | `manage_settings` | the phone feed |
| `GET /calendars`, `POST /calendars/ical`, `PATCH /calendars/{id}`, `DELETE /calendars/{id}` | everyone / `manage_connections` | calendars |
| `GET /settings`, `PATCH /settings` | everyone / `manage_settings` | arrive early, default drive time, reminder lead, weekly call-time hours |
| `GET /people`, `GET /call-sheets` | everyone / `edit_schedule` | pickers |
| `GET /google`, `POST /google/client\|connect\|disconnect\|calendars` | `manage_connections` | the connection |
| `POST /google/sync` | `edit_schedule` | read now |
| `GET /series/{id}`, `POST /series/{id}/skip\|unskip {date}`, `POST /series/{id}/restore` | everyone / `edit_schedule` | a repeating event or routine; `PATCH/DELETE /events/{id}` take `scope: one\|following\|all` (`?scope=` on DELETE) and `POST /events` takes `repeat` (RRULE or the picker's form) |
| `GET /routines`, `POST /routines {template_key \| ...}`, `PATCH /routines/{id}`, `DELETE /routines/{id}`, `POST /routines/{id}/skip-next` | everyone / `edit_schedule` | routines and the ready-made ones |
| `POST /push {kind, id, date?, start_time?, minutes?, title?, for_user_id?}`, `GET /todos` | `edit_schedule` | put a to-do, pledge, call-time person or conversation on the schedule (see `src/push.rs`) |
| `GET /automations`, `POST /automations`, `PATCH /automations/{id}`, `DELETE /automations/{id}`, `POST /automations/{id}/try`, `GET /automations/{id}/runs` | `edit_schedule` | schedule automations; `try` is a dry run |

Public: `GET /ical/{token}.ics`, `GET /oauth/schedule/google/callback`, `POST /hooks/schedule/google`.

Live events carry ids only: `schedule.event.changed { id }`. Audit lines: `schedule.event.added|changed|deleted|restored`,
`schedule.request.added|decided`, `schedule.feed.reset|off`, `schedule.calendar.added|changed|removed`,
`schedule.type.added|changed`, `schedule.settings.changed`, `schedule.google.client|connected|disconnected`. Secrets (client secret, tokens, iCal addresses, channel tokens, the feed
token) never appear in replies, logs, events or the activity log (tested).

Addresses can be pointed at stand-ins for tests: `HQ_URL_GOOGLE_API` (calendar API), `HQ_URL_GOOGLE_OAUTH` (token and
revoke), `HQ_URL_GOOGLE_ACCOUNTS` (the sign-in page; a name this module added).

## Screens

`web/js/pages/schedule/`: `calendar.js` (Today, Day, Week, Month, Agenda; click or drag on empty time to add, drag an
event to move it, drag its bottom edge to change its length, drag a month chip to another day; quick add; type filter
and search; conflicts outlined in red; drive time shown as a striped block before the event), `requests.js`, `day.js`
(prints cleanly), `shared.js` (the event sheet with its briefing, the add and edit form, quick add). The candidate opens
on **Today**: the next stop large with Leave by, place and why we go, then the rest of the day. The Google card is
`web/js/pages/settings/connections/google.js` (also the calendar links and the phone feed). Styles:
`web/css/pages/schedule.css` (`sch-`).

Repeats, routines, pushed items and automations: `src/repeat.rs` (RRULE in and out, plain words), `src/series.rs`
(days made as rows, this one / following / all, Google as one recurring event), `src/routines.rs`, `src/push.rs`,
`src/rules.rs`; screens `routines.js`, `automations.js`, `repeat.js` (the repeat picker, the this-one-or-all question,
the Add to schedule button other pages use). More in `docs/INTEGRATION.md`.

## Sample data and tests

- `examples/schedule-dev.rs` runs the dev server (`HQ_PORT=4319 HQ_DEMO=1 cargo run -p hq-schedule --example
  schedule-dev`) and, unless `HQ_URL_GOOGLE_API` is set, a **stand-in Google** (`src/standin.rs`) on a free local port:
  sign-in answers straight away, and the made-up account `jane.doe.campaign@example.org` has a primary calendar with four
  made-up events (School pickup and Family dinner, both private; Call with the field director; Podcast taping: Shoreline
  Voices) and a read-only holidays calendar. Connect it from Settings, Connections, Google Calendar with any client ID
  ending `.apps.googleusercontent.com` and any secret. The campaign's own schedule comes from the shared sample data.
- `tests/api.rs` (13 tests): signed out, types, events, ranges, privacy and warnings, filters, today's shape, quick add,
  requests through approvals (both answer paths), the day sheet and money raised, key dates, the feed, calendar links,
  reminders sent once. `tests/google.rs`: the whole Google flow against the stand-in (connect with PKCE and state,
  calendars, reading with sync tokens and a 410, pushing with If-Match and a 412, deleting both ways, a dead token, the
  hook's token check, no secret anywhere). Unit tests in `quick.rs`, `ical.rs`, `google.rs`.
- `tests/routines.rs` (6 tests): this one / following / all, a weekly series across the clock change, routines from
  templates making that day's to-dos once, to-dos pushed once, automations' dry run, caps and no repeats, typed repeats
  and reminders. `tests/e2e/schedule-routines.mjs`: a routine from a ready-made one on the week, one day changed, a
  to-do dragged onto the grid, typed repeats and reminders, an automation built and tried, 1440 and 390 px.
- `tests/e2e/schedule.mjs`: every page at 1440 and 390 px, adding by typing, clicking and dragging, moving and
  stretching by drag, editing, delete and Undo, filters, live updates between two browsers, a request asked and
  answered, what a viewer and a signed-out visitor can't see, connecting the stand-in Google, the phone feed, the
  candidate's view and the printed day sheet.

## Not done yet

- Repeating events made in Google come in read only (change them in Google); ones made here are fully editable.
- Things pushed from other pages (to-dos, pledges, conversations) and automation blocks stay in Campaign HQ; they are
  not written to Google Calendar.
- A routine's checklist to-dos are made the morning of each day; ticking them does not tick anything on the calendar.
- Schedule automations look at fundraising, inbox and team data only when those modules are installed; they cannot
  send anything outside the app (on purpose).
- Drive times are typed in; nothing estimates them from the addresses.
- The real Google sign-in and Calendar API were only tested against the stand-in.
