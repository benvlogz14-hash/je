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
