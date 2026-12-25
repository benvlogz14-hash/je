# Campaign HQ as one program

Every module was built on its own, in parallel. This note records what was joined up so they run together as one
server, how to start the demo, and what is still rough.

## Start the demo

```
cd campaign-hq
export CARGO_TARGET_DIR=$PWD/target/overnight
HQ_PORT=4300 HQ_DEMO=1 cargo run -p hq-server
```

(`--demo` does the same as `HQ_DEMO=1`: `cargo run -p hq-server -- --demo --port 4300`.) The server fills the data
folder (`./data` unless `HQ_DATA` or `--data` says otherwise) with the made-up "Jane Doe for State Senate" campaign and
prints a one-time sign-in link for each sample person (owner, admin, staff, candidate, viewer). Each link works once,
for 24 hours; the page asks for one press of Sign in. Starting again with the demo on replaces the sample rows with
fresh ones dated from today; rows people added stay. Nothing sends real messages: the sample channels are the built-in
phone simulator (`/simulator`).

## What changed

Server (`crates/server`)
- `--demo` and `HQ_DEMO=1` (`Options::demo`): after boot and before the job worker starts, `hq_demo::seed` runs, then
  `seed_demo` makes the sign-in links and the log prints them. `hq-demo` is now a dependency of `hq-server`.
- `tests/server.rs`: the mount test used each module's old `/ping` stub, which most modules dropped. It now asks one
  real read-only address per module (refused without sign-in, answered for the owner). Two new tests: the `--demo` flag
  and `HQ_DEMO`, and `seed_demo` giving an owner link with the sample campaign in place.

Gaps the builders reported
- `web/js/pages/settings/connections.js` (new): Settings, Connections lists the cards in the `CONNECTIONS` registry,
  each with a plain description and where it stands now, read from the module that owns it (ActBlue
  `/api/actblue/connection`, Instagram and Facebook `/api/channels`, Google `/api/schedule/google`, Claude
  `/api/ai/status`).
- `web/js/pages/settings/connection.js` (new): `/settings/connections/:id` loads the card file named in the registry and
  shows its page; an unknown id gets a plain "We could not find that connection" with a way back.
- Finance styles: every Finance page already loads `/css/pages/finance.css` itself (`useCss`); no file was missing by the
  time of joining. Nothing to change.
- Home's "Money in the bank" now reads Finance's own figure (`GET /api/finance/summary`, `cash_on_hand_cents`) so Home
  and Finance always agree; Home's own sum is only the fallback for people who may not see money or while Finance has
  not answered.
- The bell and search now work from whichever page someone opens first: `main.js` installs Home's shell hooks once,
  after sign-in (the Home README asked for this).
- Sideways scroll: Automations (Flows, Growth tools, Sequences) scrolled sideways at 1440 and 390 px. The cause was in
  the kit, not the pages: resting hover hints (`.hq-tip::after`, `.hq-iconbtn[data-tip]::after`,
  `.hq-nav__item[data-tip]::after`) were invisible but still positioned past the right edge. They now take no room
  until hovered (`display: none`, shown on hover and still faded in with `@starting-style`). Schedule at 390 px was
  checked in every view (today, day, week, month, agenda, day sheet, requests) and does not scroll sideways.
- Flows answering the phone simulator: the Flows engine's `InboundHandler` was already registered, but sample flows
  never ran. Two causes, both fixed:
  1. `engine::load_graph` only read `flows_versions`, and flows published outside the builder (the sample campaign and
     the growth tools) have no row there, so every run ended with "This version of the flow could not be found." It
     now falls back to the flow's own `published_json` when its version matches. Test:
     `published_graph_stands_in_for_a_missing_version_row`.
  2. No sample flow listened for comments on the simulator's posts. The sample "Volunteer sign-up" flow now also starts
     from a comment containing VOLUNTEER on any post (with a public reply), and "Comment PLAN for the plan" also covers
     the simulator's schools post.
- Broadcast approvals: the sample approval queued `broadcasts.send` / `broadcasts.cancel` with `broadcast_id`, names
  the Broadcasts module never registered. The sample now uses the module's own `broadcasts.approved` /
  `broadcasts.declined` with `id`, and the module also answers the old names (payload mapped), so an approval made
  either way works.
- List endpoints: Flows (`GET /api/flows`), Broadcasts (`GET /api/broadcasts`) and Channels (`GET /api/channels`)
  already had them; the sample data test asked for them with a trailing slash. Growth tools now also answer at
  `GET /api/growth` (same as `/api/growth/tools`). The sample data test now reports no missing endpoints.
- Example names: Cargo examples share one output folder, so the two examples called `dev` collided. They are now
  `cargo run -p hq-demo --example demo-dev` and `cargo run -p hq-channels --example channels-dev` (READMEs and e2e
  comments updated). Every module's example is `<module>-dev`.

Checks
- `tests/e2e/demo.mjs` can sign in with a one-time link (`HQ_E2E_LINK`) against the real server, keeps the session for
  its phone pass, checks every page at 390 px too with `HQ_E2E_ALL_PHONE=1`, and now counts any 4xx or 5xx from `/api`
  as a failure.
- `tests/e2e/story.mjs` (new): the connected story on the real server.

## What was checked

- `cargo build --workspace` and `cargo test --workspace`: green.
- The real server (`HQ_PORT=4300 HQ_DEMO=1`), signed in as the owner, every route in `web/js/pages/registry.js`
  (44 pages, detail pages opened with real sample ids) at 1440 and at 390 px: no console errors, no failed requests, no
  blank pages, no empty states with sample data, no sideways scroll. The candidate passes too. The viewer's only
  failures are the check's own id lookups (the viewer may not list donors or conversations), as expected.
- The story: as Marcus Lee in the phone simulator, comment VOLUNTEER on the canvass post; the flow replies publicly
  ("Thank you! Look in your messages.") and sends the private reply DM through the real Sender. Its next question waits,
  marked "They have not messaged us yet" (Meta allows one message after a private reply until the person writes back).
  Marcus writes back, the waiting question goes out, he sends his email, and the flow asks for his ZIP code. The
  conversation opens in the Inbox with every message, "From the flow Volunteer sign-up", the email saved on his
  details, and he is in the Inbox list under All (Open is for conversations waiting for the team).

## Still rough

- A flow question that waited for Meta's window is sent when the person writes back, and that first reply is not used
  as the answer to it (the person answers the question after it arrives). That is how the engine parks a step today.
- `/dev/login` links are only there with `--dev`; the demo prints one-time links instead. Each restart prints new ones.
- The Settings, Connections status for Google reads `status` or `connected` from `/api/schedule/google`; the sample
  campaign has no Google connection, so it says "Not connected".
- The `channels-dev` example still has its own small stand-in bot (for running Channels alone); the full program uses
  the Flows engine.
- Not checked here: real ActBlue, Meta, Google and Claude accounts (no keys in this session), and the browser at tablet
  widths.

## Changes from the security and product audits

Kernel changes other modules can see:

- `auth::verify_password_async` now returns `Result<bool>`: password hashing runs at most two at a time across the
  program, and a caller that waits over 2 seconds gets `AppError::TooMany` ("Campaign HQ is busy..."). Use `?`.
- The sign-in limiter (`auth::ratelimit`) is now `reserve(ip, email)` before hashing, `release` when hashing never ran,
  and `succeed(ip, email)` after a good sign-in. It counts per email and address pair (5 tries), per address (20) and per
  email from anywhere (a growing wait, so nobody can lock a person out from many addresses).
- `auth::client_ip` trusts `Fly-Client-IP` and the last `X-Forwarded-For` entry only when the connection comes from this
  computer or a private network (the documented Caddy, Fly and Cloudflare setups); otherwise it uses the real peer.
- First owner: outside `--dev`, `POST /api/auth/setup` needs `setup_code`, printed in the log at start
  ("Setup code: ..."), or `HQ_SETUP_CODE` when set. `GET /api/bootstrap` says `setup_code_required`. The setup page
  reads `?code=` from the printed link.
- `notify::To::Perm(perm)` sends a notice to every active user whose role has that permission. Inbox notices from
  Channels and Flows use `Perm::ViewInbox`, so viewers no longer see message text in the bell.
- `http::read_capped(res, max)` reads a reply body with a size cap; `http::public_client` ignores proxy variables.
- Request logs show `<token>` in place of sign-in and invite tokens in paths.
- Link clicks (`/l/:code`) count once per address per link per 5 minutes, at most 30 a minute from one address, and
  answer 429 past 300 a minute.
- The data folder is made private to the account running the program (0700, database files 0600) on Linux and Mac.
- Team: `@` mentions only reach people who can open the room; the backup download is owner only; spreadsheet exports
  leave out `channels_oauth` and any setting whose key mentions a token, secret or password.

## Changes from the final check (2026-12-21)

- One-time sign-in links did not work in a real browser. The link page sent `Referrer-Policy: no-referrer`, so the
  browser posted its own Sign in button with `Origin: null`, which the cross-site check refused (403, "Open the link
  directly"). The API tests passed because they send no Origin. The page now uses `same-origin` (the token still never
  goes to another site), and `auth::routes::cross_site` believes `Sec-Fetch-Site: same-origin` and refuses `same-site`
  as well as `cross-site`. Test: `one_time_sign_in_links` now posts what Chromium sends, and checks that forms from
  other sites are refused. Found by `tests/e2e/story.mjs`, which signs in with a printed link.
- `ids::new_id` uses a monotonic ULID generator, so ids made in the same millisecond still sort in the order they were
  made. Team chat orders by `at, id` with `at` to the second, and `chat_paging` failed now and then when two messages
  were sent within one millisecond. Test: `ids_made_one_after_another_sort_in_order`.
- Automations, AI and answers at 390 px in the candidate's larger simple-view text scrolled sideways (the Reply to DMs
  switch would not wrap its hint). `.ai-switch__toggle` may now shrink.
- `tests/e2e/all.mjs` (new): runs every e2e script against the release build (each module script against its own
  dev example, which brings its stand-ins) plus a crawl of every route as the owner, staff, the candidate and a viewer
  at 1440 and 390 px. It needs `cargo build --workspace --release --bins --examples` first (`--examples` alone does
  not rebuild the server program).
- `deploy/docker-entrypoint.sh` had lost its executable bit in the working copy; put back.
- The Channels, Inbox, Flows and Broadcasts dev examples now mount `hq_home` (their `Cargo.toml` has `hq-home` as a
  dev dependency), like the Fundraising one: the shell asks `/api/home/bell` on every page, and without Home it was a
  404 in every browser check against them.
- `fundraising-dev` with `HQ_FUNDRAISING_SAMPLE=own` skips the shared sample data, so only that module's own made-up
  gifts (the donors `dnr_s000`, `dnr_s001` and "Avery Ashgrove" that `tests/e2e/fundraising.mjs` uses) are added.
  Since the shared demo gained ActBlue rows, the module's own sample was never added and the script failed.
  `all.mjs` sets it, runs `flows.mjs` without sample data (the sample Volunteer sign-up flow already takes the
  VOLUNTEER comment) and waits for a dev server's output to go quiet before testing (sample data is added just after
  it starts answering, so `ai.mjs` used to open an empty page).
- `tests/e2e/kit.mjs`'s shell checks waited for "This part is being built" on pages that are real now; they wait for
  any page content, ignore the 404s from the API its static server does not have, and pick the tab bar's More button
  exactly (Finance has a "More budget tools" button too).
- `team-dev` added its made-up chat, tasks and approvals only when there was no chat yet, and the shared sample data
  (added at about the same moment) sometimes came first, so `team.mjs` found no "Book the hall" task now and then. It
  now checks for its own task instead.

## Imports from NGP, VAN and texting tools (2026-12-21)

Module `hq-imports` (`crates/imports`), wired in `crates/server/src/lib.rs` after Fundraising; its sample data is added
right after the shared sample (`hq_imports::sample::seed`). Pages: Settings, Connections, Import files / VAN (official
connection) / Sign-in and sync, and Fundraising, Field and imports (`web/js/pages/imports/`); the donor page shows the
timeline and the Fundraising overview the Field card.

- **Guesses to check:** the column names of VAN, NGP, Switchboard and Scale to Win exports are guesses from public help
  pages (`detect.rs`, fixtures in `crates/imports/tests/fixtures/`). A wrong guess only means one column to pick by hand.
- **The weekday reminder** is a job of its own (`imports.reminder`, a notice under the bell). Schedule's routines
  arrived in the same session; the page also offers "Also put it on the schedule", which makes a routine through
  `POST /api/schedule/routines`, and says so plainly if that is missing.
- **Environment:** `HQ_IMPORTS_FOLDER` (the folder to watch by default), `HQ_BROWSER_PATH` (Chrome or Edge for
  sign-in and sync), `HQ_SIGNIN_HEADLESS=1` (never show the window, for tests), `HQ_SIGNIN_ALLOW_LOCAL=1` (tests only:
  lets a source point at this computer), `HQ_SIGNIN_ARGS` (extra browser flags), `HQ_URL_VAN_API` (a VAN stand-in).
- NGP gifts are on the timeline only; they are not added to the ActBlue totals, so nothing is counted twice.
- A sign-in window closes itself after 30 minutes; one left open by a stopped server is closed at the next start
  (Linux checks the process's own profile folder first).

## To-dos, announcements, notes and stickies (2026-12-21)

The founders asked for a to-do list and notifications sent straight to the candidate on the front page, shareable
notes, and sticky notes they can keep on their computers. Everything stays inside Campaign HQ: nothing is emailed,
texted or sent by DM.

- **Home:** a To-do card (your own open tasks from Team's task list; tick in place, due dates in words with a time,
  late ones marked, "Add a to-do") and an Announcements card (To me / Sent, with "Read by ..." receipts that update
  live). Owner, admin and staff get a "Send to <candidate's first name>" button: a to-do (title, note, day, time,
  priority) or an announcement (headline, message, normal or big; to the candidate, the whole team or chosen people).
  A big one shows as a banner at the top of Home, and as a sheet the first time Home opens after it arrives (remembered
  per browser), until "Got it". The candidate's simple view leads with these. Code: `crates/home/src/board.rs`,
  `web/js/pages/home/board.js`.
- **Notes** (Team → Notes, also in the candidate's simple menu): plain text where `- [ ]` lines are boxes you can tick,
  `**bold**` works and links open safely in a new tab (nothing is read as HTML). Colour, pin, tags, search; pinned
  first, then newest. Share: only me, chosen people (view or edit) or the whole team (with or without editing).
  Autosaves with "Saved"; if someone else saved first, "Someone else just changed this note" with "Load their
  version". Delete asks first and offers Undo. Code: `crates/team/src/notes.rs`, `web/js/pages/team/notes*.js`.
- **Stickies** (Team → Stickies): any note can be a sticky; a board you arrange by dragging (spots saved per person;
  on a phone they are a list). Pop out opens them in a Document Picture-in-Picture window that stays on top of other
  windows (Chrome and Edge); other browsers get a small window that says it will not stay on top. Changes go both ways
  live. "Open my stickies" pops out all of them. Code: `web/js/pages/team/stickies.js`.
- Sample campaign: six to-dos sent to the candidate (one late, one due today, one done), four announcements (a big
  unread one for the candidate and a big one already read), eight notes, some as stickies (`crates/demo/src/board.rs`).
- Tests: `crates/home/tests/board.rs` (6), `crates/team/tests/notes.rs` (6), `tests/e2e/notes.mjs` (run by `all.mjs`).

## Repeating events, routines, pushed items and schedule automations (2026-12-21)

The founders asked to "push things and automations and routines to our schedule, all super malleable". Everything
stays inside Campaign HQ; the only thing written outside is Google Calendar (when connected), and those writes never
invite or email anyone (`sendUpdates=none`, no attendees).

- **Repeating events** (`crates/schedule/src/repeat.rs`, `series.rs`, migration `002_series.sql`): every day,
  weekdays, weekly on chosen days, every N weeks, monthly by date or "2nd Tuesday", yearly; ending on a date or after N
  times. Stored once in `sch_series` as an RRULE; its days are ordinary `sch_events` rows (`series_id`,
  `occurrence_date`) made about four months ahead, so Today, the day sheet, reminders, conflicts and the feed see them
  with no changes. Changing or deleting a day asks "Just this day / This and the days after / Every day of it" (drags
  and stretches too). Just this day: the day is detached (its own row, an EXDATE on the series). Skip a single day and
  undo it. Google: the series is one real recurring event (RRULE + EXDATE, local times with TZID, so 6 PM stays 6 PM
  across the clock change); a detached day is its own Google event. Repeating events made in Google come back as
  read-only series. Old rows keep working (every new column is optional).
- **Routines** (Schedule → Routines, `routines.rs`, `web/js/pages/schedule/routines.js`): ready-made ones (Call time,
  Morning brief, Social posts review, Weekly finance check, Staff meeting, Door knocking, Plan next week) or your own:
  schedule, length, who it is for, colour, a checklist whose lines become that day's to-dos in Team tasks (made once a
  day by the `schedule.routines` job), a page it opens. Change, Skip next, Pause/Resume, Delete. Dashed edge and a
  repeat mark on the calendar.
- **Push anything onto the schedule** (`push.rs`): the week has a To-dos side list (drag one onto the grid; on a phone a
  Schedule button), a donor's open pledge has "Schedule a call", a call-time person with a call-back date has "Put the
  call back on the schedule", an inbox conversation's More menu has "Follow up on the schedule". Scheduled broadcasts
  show read-only on the calendar (Broadcasts filter). The same thing pushed again moves its block.

  Other modules call it from Rust:

  ```rust
  let (event, new) = hq_schedule::push::push(&state, Some(&user), hq_schedule::push::Push {
      key: format!("task:{id}"),          // the same key again moves the block instead of adding one
      title: "Call the union".into(),
      date: "2027-01-04".into(),          // local date
      start_time: Some("10:00".into()),   // None = all day
      minutes: 30,
      ref_type: "task".into(), ref_id: Some(id.clone()),
      ref_route: Some("/team/tasks".into()), ref_label: Some("Open the to-do".into()),
      ..Default::default()                // type_key, tone, for_user_id (whose schedule), notes
  }).await?;
  ```

  or over HTTP: `POST /api/schedule/push { kind: task|pledge|call_item|conversation, id, date?, start_time?, minutes?,
  title?, for_user_id? }` (needs `edit_schedule`; the thing is looked up as the person may see it). `GET
  /api/schedule/todos` lists open to-dos with where they are on the schedule.
- **Schedule automations** (Schedule → Automations, `rules.rs`, `web/js/pages/schedule/automations.js`): a plain
  "When / Then / Limits" builder. When: a pledge falls due, a gift over an amount, someone asks for the candidate's
  time, a to-do gets a due date, every day (or weekday) at a time, a conversation tagged "Follow up". Then: a block on
  the schedule, a to-do, or a note under the bell (inside the app). On/off, last ran and what it made, Try it now (a
  dry run that makes nothing), a daily cap, never twice on the same thing (`sch_rule_runs`), and what automations make
  never sets off another one. Checked every minute by the `schedule.automations` job; only things after it was switched
  on count. Three examples are added once, all off except "Look at tomorrow at 4 PM" (a bell note).
- **Easier changes:** a quick-edit pencil on each block (or right-click) for name, time and colour; colour and "on
  whose schedule" on every event; filters for whose schedule, routines, broadcasts and the to-do list (remembered per
  browser). Typing understands "call time every weekday 10-12", "standup every monday and thursday 8:30am for 15 min
  until March 1", "every 2nd tuesday of the month", "N times", and "remind Riley Thursday 9am to call the union" (on
  Riley's schedule).
- **Sample campaign** (`crates/demo/src/routines.rs`): Call time on weekdays, a Morning brief, a Friday finance check,
  a weekly volunteer check-in call, two automations switched on, and a pledge and a to-do already on the week.
  Campaign logistics only; nothing about the candidate's positions, office or record.
- Tests: `crates/schedule/tests/routines.rs` (6), the recurring part of `crates/schedule/tests/google.rs`, new unit
  tests in `repeat.rs` and `quick.rs`, and `tests/e2e/schedule-routines.mjs` (run by `all.mjs`).

## Email and the morning brief (2026-12-22)

Modules `hq-mail` (`crates/mail`) and `hq-brief` (`crates/brief`), wired after `hq_schedule` in `modules()`; their
samples run at the end of `seed_demo`. Pages: `web/js/pages/mail/` (tab **Email** under Inbox, connection card
`email`), `web/js/pages/brief/card.js` on Home (`BriefCard`), plus `FieldCard compact` on the full Home.

- Tables `mail_accounts`, `mail_messages` (each email sealed with XChaCha20-Poly1305 under the secret
  `mail.<user>.key`, bound to the user and message), `mail_threads`, `mail_shares`, `mail_share_people`; `briefs`
  (sealed with `brief.<user>.key`), `brief_prefs`. Every query is by the signed-in user's id; shared threads are read
  through `store::shared_with` (team audience needs `use_team`; never the mailbox owner). Disconnect deletes the rows and
  every `mail.<user>.*` secret.
- IMAP: async-imap over tokio-rustls (webpki roots, no OpenSSL), `EXAMINE` only and `BODY.PEEK`, so nothing changes in
  the mailbox. Private addresses and plain connections are refused except the dev practice mailbox (`HQ_MAIL_STANDIN=1`
  with `--dev` starts it). Gmail: the Schedule module's Google client (`schedule.google.client_id` /
  `client_secret`), scope `gmail.readonly`, redirect `/oauth/mail/google/callback`; endpoints overridable with
  `HQ_URL_GOOGLE_ACCOUNTS`, `HQ_URL_GOOGLE_OAUTH`, `HQ_URL_GOOGLE_API`.
- Jobs: `mail.tick` (every minute; queues `mail.sync:<user>` when due, every 5 minutes, 15 after an error), `brief.tick`
  (every minute; queues `brief:<user>:<date>` once the person's time has passed in the campaign's zone), `brief.write`.
- `hq_mail::facts_for(state, user, n)` gives a person's own unread / needs-reply email for their brief; the brief's
  AI feature is `morning_brief` (Fast tier). Live topics: `mail.inbox.changed`, `mail.shared.changed`, `brief.changed`.
- To-dos from email carry `ref_type email`; schedule items are pushed with key `email:<thread>`.

## Field: voter file, walk lists and door knocking (2026-12-22)

Module `hq-field` (`crates/field`), wired in `crates/server/src/lib.rs` after imports; its sample is added at the end
of `seed_demo` (after the sample people, so lists can be given to them; after the imports sample, which clears sample
`imp_events`). Pages in `web/js/pages/field/`, area **Field** in `registry.js`, the public `/walk/:token` page.

- Tables `fld_*` (migration `field_001_voters`). Uploads go to `<data>/field/uploads` through `POST /api/field/files`
  (raw body with `X-File-Name`, up to 4 GB, not the 25 MB files store). The import is the `field.import` job (batches
  of 5,000 rows per transaction, progress on `jobs.progress`).
- Knocks are written to `fld_knocks` and to `imp_events` (batch `field`, kind `door`, `row_key field|<client id>|<voter>`),
  so the imports timeline and Field card count them; `timeline.rs` labels them "From door knocking in Campaign HQ".
- Follow-ups make to-dos (`ref_type 'field_voter'`). Events: `field.knock.new`, `field.voters.changed`,
  `field.lists.changed`, plus `imports.events.changed`.
- Permissions: owner, admin and staff manage everything; anyone else who isn't a viewer walks only lists given to them;
  viewers get dashboard totals with names left out; the CSV needs `export_data`. Share links store only a hash of the
  token (`fld_shares`), expire in 1 to 30 days and can be turned off.
- Guesses to check: the Colorado EX-003 / EX-002 column names (`CO_VOTER_HEADERS`, `CO_HISTORY_HEADERS`).

## Finance, Compliance (2026-12-22)

Inside `hq-finance` (`crates/finance/src/compliance/`), mounted at `/api/finance/compliance`; page
`web/js/pages/finance/compliance.js`, tab **Compliance** under Finance; a small **Compliance rules** card on Settings,
Campaign. Campaign HQ checks, warns, drafts and prepares; the treasurer files. It holds no filing passwords and files
nothing.

- `rulesets.rs`: the rule sets as data, every figure with its source link and a checked / "Check this" flag:
  Federal (FEC, office House or Senate), Colorado (office sets the cycle: statewide, State Senate, State House, Board
  of Education or Regent, DA, other) and Other state (the campaign's own figures). Saved as `compliance.settings`;
  saving also sets `finance.settings.cycle_start` to that office's cycle start. Colorado figures are in
  `docs/research/compliance-colorado.md` (verification table at the top).
- `checks.rs`: over the limit (per donor per election, primary and general apart, or per cycle), missing occupation and
  employer (federal: over $200 for the cycle; Colorado: $100 or more in one gift), possible prohibited sources (company
  words, foreign address, the uploaded federal contractor list `compliance.contractors`, cash over the cap, anonymous
  over the cap), LLCs (Colorado member attribution), 48-hour (federal, the 19th through the 3rd day before) and 24-hour
  (Colorado, 30 days before through election day) notices including loans and in-kind gifts, and gifts that look
  entered twice (ActBlue and the ledger). Reads `ab_contributions` and money in on `fin_transactions`; NGP timeline
  gifts are not money and are not checked. "Mark handled" is `fin_compliance_marks` (migration
  `finance_002_compliance`) plus an Activity line `finance.compliance.handled`.
- `letters.rs`: best-efforts follow-up (the FEC's statement word for word, no new ask), over-the-limit (refund,
  redesignate, reattribute), refund and LLC letters, all drafts to copy or download; the Paid for by line (with
  Colorado's "Registered Agent:") and a checker that only warns. `report.rs` + `fec.rs`: the report preview and the
  draft `.fec` (HDR, F3N, SA, SB, SC, SD, TEXT; 0x1C separators, CRLF) written and checked against the FEC's own
  schemas vendored in `compliance/fec_schema/` (see its README), and the Colorado CSVs with TRACER's fields (cells
  starting with = + - @ are neutralised).
- Job `finance.compliance` (hourly): one bell notice per new high-risk item (to people who can edit finance, never with
  a name), deadlines in the next 14 days pushed to Schedule with `hq_schedule::push::push` (key
  `compliance:<key>`, skipped when the schedule tables are missing) and a to-do for the owner three days before.
- Who sees what: `edit_finance` sees everything (names need `view_donors`); the candidate gets counts, deadlines and
  rules with no names; viewers get counts and report deadlines only. Downloads need `export_data`. Live topic:
  `finance.compliance.changed`.
- The Limits page's 48-hour window was off by a day at the end; it now closes on the 3rd day before the election.
- Sample campaign (`crates/demo/src/finance.rs`): six made-up ledger gifts that trip the checks, and Colorado rules with
  the office left as "Another office" and a typed $225 limit, so no office is claimed for the candidate.

## Settings, Connections: one hub for every outside service (2026-12-22)

Module `hq-connections` (`crates/connections`), last in `modules()`; its sample statuses run at the end of
`seed_demo` (`hq_connections::sample::seed`). Page `web/js/pages/settings/connections.js` (replaces the old grid; the
detail pages under `/settings/connections/:id` are unchanged), the Home banner `connections-health.js` on the full
Home, styles `web/css/pages/connections.css`.

- **Registering a connector** (any module): implement `hq_core::connectors::Connector` (`info()` with id, group,
  name, one line, icon, tone, the page that connects it, the steps and the official link; `status(state, user)` where
  it stands right now, from your own tables, with `connectors::mask(secret)` for any saved key; optionally
  `can_check()` + `check(state)`: a read-only call to the outside service, run by Test and once a day) and call
  `state.services.add_connector(Arc::new(MyConnector))` in your start hook. Groups: money, messaging, calendar,
  voters, data, ai, team, compliance. ActBlue, channels (Instagram and Facebook), schedule (Google Calendar), ai
  (Claude), mail (each person's own, `per_person`) and imports (files, watched folder, sign-in and sync, VAN) do this
  in their own `connector.rs`. The voter-file card lives in `hq-connections` (`builtin.rs`) and only reads
  `fld_voters` / `fld_imports`, so Field's crate was not touched.
- **Key-only connectors** (`keyed.rs`): OpenFEC, Mobilize, Action Network, Slack (incoming webhook) and Twilio.
  Mobilize and Action Network also bring people in (`pull.rs`, table `con_pulled`; `hq_outreach::sync` copies them to People);
  they reach People when someone presses Add to People (People's import). `POST /api/connections/{id}/pull`,
  `GET/POST /api/connections/{id}/pulled`. Not tested with real accounts.
  Keys in secrets as `connections.<id>.<field>`; setting `connections.<id>` keeps when, by whom, non-secret values
  (Mobilize's organization ID) and the last test. Connect tests the key first and saves nothing on failure. Endpoints
  overridable with `HQ_URL_OPENFEC`, `HQ_URL_MOBILIZE_API`, `HQ_URL_ACTION_NETWORK`, `HQ_URL_SLACK_HOOKS`,
  `HQ_URL_TWILIO_API`; `HQ_CONNECTIONS_TIMEOUT_MS` (default 15 s). Compliance can read the OpenFEC key with
  `state.secrets.get("connections.openfec.api_key")` when it starts using FEC data. None tested with real accounts.
- **Slack** only posts what a person switched on (`connections.slack.alerts`: big gifts at or above
  `actblue.big_gift_cents`, approvals waiting, connection problems; amounts and links only, never names), through the
  `connections.slack.post` job. Its Test posts "Campaign HQ is connected" only with `{confirm: true}`.
- **API** (`manage_connections`): `GET /api/connections` (groups with cards and coming-soon cards), `GET/PUT/DELETE
  /api/connections/{id}` (PUT `{values}` for key-only ones), `POST /api/connections/{id}/test`, `POST
  /api/connections/check`, `GET/PUT /api/connections/slack/alerts`, `GET /api/connections/mobilize/events`.
  `GET /api/connections/health` answers everyone (empty for anyone who can't manage connections) so Home can ask.
- **Daily check**: job `connections.check` every hour runs each connected service's `check` once a day, keeps the
  result in `connections.checks` (a failure in the last 36 hours turns a card to Needs attention) and rings the bell
  (`/settings/connections#conn-<id>`) the first time one starts failing. Live topic `connections.changed` (id only).
- **Stand-in** (`standin.rs`): all five services on 127.0.0.1, started by the tests and by `--dev` with
  `HQ_CONNECTIONS_STANDIN=1` (all.mjs's `connections` entry). Keys with `bad` are refused, `slow` never answer,
  `flaky` work once.
