# Campaign HQ: where it stands

Checked on Tuesday 22 December 2026, on the branch `claude/exciting-goldberg-qihxrm`. Everything below was run in a
cloud build session with the made-up sample campaign "Jane Doe for State Senate". No real ActBlue, Meta, Google or
Anthropic account was available there, so every outside service was tested against a stand-in that answers the way
the research says the real one does.

Screenshots of the finished screens are in `docs/design/final/` (1440 px and 390 px wide).

## In one paragraph

All of Campaign HQ is built and runs as one program: Home, Fundraising (the ActBlue mirror), Finance, the Inbox,
People, Lists, Pathways, texting and mass email, Analytics, Automations (visual flows, growth tools, broadcasts, sequences, people, insights, approved answers for Claude),
Calendar (with Google Calendar), Team (chat, tasks, approvals, activity) and Settings. Every page opens without errors
for every role, the money and message stories join up end to end on the sample campaign, and there are 437 Rust tests,
22 browser scripts and a crawl of every page for every role, all passing on the last full run. What is left is mostly
connecting the founders' real accounts and checking the parts that only a real account can prove.

## What you can do today

Start it with the sample campaign (`campaign-hq --demo`, or `HQ_DEMO=1`; see the README) and you can:

- **Home:** see the money raised this month, the active goal and pace, donors, average gift, monthly recurring, money
  in the bank and weeks of spending left, raised per day (7, 30 or 90 days), what needs a yes (approve from the card),
  today's schedule, the newest gifts arriving live, and the inbox at a glance. Search with `/` or Ctrl+K, the bell, and
  a welcome tour. The team chat is open on Home beside the numbers, and a chat button in the top bar opens it on
  every page. Shortcuts start the everyday jobs. The candidate gets a simple view with fewer, larger things.
- **Fundraising:** every gift, the donor list and each donor's page with notes, monthly donors, link tags (ref codes)
  with cost and return, a link builder, forms and tests, a state map, goals, and call time with call lists, scripts
  and promises. Bring in ActBlue history by CSV upload, by ActBlue's CSV API, and live by webhook.
- **Finance:** money in the bank, money in and out (add, edit, delete with undo, bring in a bank CSV with duplicates
  caught), the budget by category, burn and runway to election day, reports with a tie-out to FEC Form 3 lines, giving
  limits and legal deadlines, debts, a forecast with sliders, and Compliance (checks, letters, report drafts; below).
- **Inbox:** one team inbox for Instagram and Facebook, filters, assign, close, notes that mention a teammate, saved
  replies with `/`, the 24 hour window shown on every conversation, pause and resume automation for a person, tags
  and details beside the chat, CSV import and export, segments.
- **Automations:** the visual flow builder (drag steps, connect dots, a problem checker, undo and redo, play a test run,
  per-step numbers, templates), comment-to-DM, keywords, welcome and default replies, story replies and mentions, ref
  links and QR codes, starter questions and the menu, a bio page; broadcasts that wait for an approval and only send
  inside Meta's rules; sequences; Insights with money traced from a message to a gift; and the approved answers Claude
  replies from.
- **Analytics:** money, donors, channels, link tags, gift sizes, reach, doors, calls, DMs, texts and emails on one page, for
  a week, month, quarter or year, each compared with the same stretch before. Home has the same switch.
- **People, Lists, Pathways** (`crates/outreach`): every contact in one place (donors, Instagram and Facebook, imports,
  typed in), notes and tags that can be searched and sorted, organizations with their people; lists that keep themselves
  up to date or are picked by hand; pathway boards with stages, drag and drop, an assignee, notes, and a list that fills
  the first stage by itself.
- **After your calls** (`crates/followups`, `web/js/pages/followups`): beside ActBlue's page the caller types a name and taps
  Promised money, Left a voicemail, Call them back, We talked or Said no. Finishing opens one page with a message written
  for each person (a promise gets a thank-you with the donate link and amount). Change or skip any, then Send all; Stop
  takes them back for a few seconds. Texts only go to people who said yes to texts, STOP and unsubscribe always win, and
  nobody gets the same message twice. Each kind can later go by itself, ten minutes after the calls: notes, big promises,
  typed-in addresses and unclear names still wait for a person. Claude, when connected, adds at most one short line from the
  caller's note. ActBlue's page itself is never read.
- **Texts and mass messages:** one-to-one texting, mass texts and picture texts (all at once, or person to person with a
  press each), mass email with opened and clicked counts, a phone preview, tests to yourself, scheduling, an approval
  when that is switched on, texting hours, STOP and unsubscribe, and a mobile or landline check. Twilio sends the texts
  and SendGrid the mass email. With the sample data on it is practice only: nothing leaves the computer.
  An ActBlue link in a message gets its own tag, so its results show the money it raised, and the bell says when it
  starts raising (then at $250, $1,000, $5,000). Pathway stages can pull a card in when someone gives or texts back.
- **Emails:** each person's own addresses (up to 10) in one list, answered from the address they were written to.
- **Calendar** (was Schedule): today, day, week, month and agenda views, add by typing ("Lunch Friday 1pm") or by clicking or dragging,
  move and stretch by dragging, requests that the candidate approves, a day sheet with briefings, and Google Calendar
  kept the same both ways (plus read-only calendar links). Repeating events (weekdays, chosen days, every N weeks,
  "2nd Tuesday", until a date or N times; change just one day, the days after, or all), routines whose checklists
  become that day's to-dos, to-dos dragged onto the week, pledges, call-backs and inbox follow-ups put on the
  schedule from their pages, scheduled broadcasts shown read only, and schedule automations ("when a pledge is due,
  block 15 minutes to call") with Try it now.
- **Call time that opens ActBlue** (`crates/schedule/src/calls.rs`, `web/js/pages/schedule/calls.js`): five minutes
  before a call time block, the candidate's whole screen becomes "It's time to make your calls" with one big button.
  It opens ActBlue's own Call Time in a window that fills the screen (a tab on a phone); calls are logged there. Back
  in Campaign HQ it asks only how many calls were made. "In 10 minutes" and "I can't today" (tells the team why) are
  there too. The team's Home shows each block: number of calls, calling now, not started, missed or couldn't, and
  owners and admins get a bell notice after 15 minutes without a start. The gear on that card turns the full screen
  off, keeps the exact ActBlue address (only actblue.com is accepted) and shows what the candidate sees. Nothing is
  read from or written to ActBlue by this. Campaign HQ must be open for the screen to come up. Not tried with a real
  ActBlue account. Checked by `tests/e2e/calls.mjs` and `crates/schedule/tests/calls.rs`.
  **ActBlue inside the app** (2026-12-22, `desktop/`, `web/js/pages/schedule/callwindow.js`): the Windows program is now a
  desktop app (Electron) that shows Campaign HQ in its own window. Call time opens the real ActBlue website in a floating
  window with a thick pastel frame: drag the bar, pull any edge, Bigger, Hide (a "Back to my calls" button stays on every
  page), I'm done (then "How many calls"). It keeps its place and what was typed while hidden, and ActBlue stays signed
  in on that computer. Only ActBlue can start in it, it is kept apart from Campaign HQ (own cookies, no access either
  way), and Campaign HQ never reads the page. In a normal browser ActBlue opens in a separate window over the app, and in
  a tab on a phone, because ActBlue cannot be shown inside another website. Menu (press Alt), "Your campaign's
  address": points the app at the online Campaign HQ instead of the copy on this
  computer. Test: `tests/desktop.mjs`.
- The program starts real and empty (`hq_demo::start_real`): only the campaign's name, the team's account and the
  candidate's. A copy an older version filled with the sample campaign has the sample taken out once, on the first
  start; what people added or connected stays. The sample can be added again in Settings, Data. Test:
  `crates/server/tests/clear_sample.rs`.
- The candidate's screen: the calendar is one plain list (`schedule/simple.js`), Emails has a larger red tile, and while
  the call window is open nothing behind it can be pressed (Hide or I'm done frees it).
  Not tried with a real ActBlue account.
  **The Call time button** (2026-12-22): right under Home in the candidate's menu, and next to Home on a phone. One press
  opens ActBlue (best: the link to one call list, saved under the gear) and starts the count. It replaced our own Call
  time page in the simple view, so calls are logged in one place (the page stays in Fundraising for the team). Calls made
  more than 30 minutes before a block count on their own and leave that block's reminder alone.
- **To-dos and announcements on Home:** your own to-dos (tick in place, due dates in words, late ones marked), and
  for owners, admins and staff a "Send to <candidate>" button for a to-do or an announcement. Big announcements sit at
  the top of Home until "Got it", and the sender sees who has read them. Everything stays inside Campaign HQ.
- **Notes and Stickies** (Team): shared notes with tick boxes, bold and safe links, colours, pins, tags and search,
  shared with chosen people (view or edit) or the whole team; any note can be a sticky on your own board, or popped out
  on top of your other windows (Chrome and Edge; a small window elsewhere).
- **Team:** chat rooms, tasks (list and board), approvals, the activity feed; Settings for the campaign, people
  (invites, roles, sign-in links), connections, appearance and data (spreadsheet export, backup download, failed jobs).
- **The phone simulator** (`/simulator`): comment, message and tap as a made-up supporter and watch the flows answer,
  with nothing leaving the computer.

## Imports from NGP, VAN and texting tools (2026-12-21)

Campaign HQ shows and matches what the other tools hold; NGP stays where compliance reports are filed and mass email
is sent, and nothing here writes to VAN, NGP or any other tool. Code: `crates/imports`, `web/js/pages/imports/`.

- **Import files** (Settings, Connections, and a drop zone on Fundraising, Field and imports): CSV, TSV and Excel
  exports of contact history (door knocks, calls), NGP contributions and pledges, email and text sends and replies
  (Switchboard, Scale to Win), or any list. Columns are guessed from their names, shown with examples on a mapping
  screen (fix one and it is remembered for files with the same columns), previewed, then imported. People are matched
  by VAN ID, then email, phone, name and ZIP; those who match no one are listed; importing the same file again adds
  nothing; any import can be taken back. Viewers see counts, never names.
- **Each donor's timeline** (newest first, with the source, like "From VAN export, Dec 21") and a **Field card**
  (doors this week, contacts by result, people knocked who then gave on ActBlue) on Fundraising.
- **Picking up exports by themselves** (off by default; desktop or home-PC version): new files in Downloads whose
  columns match a layout already imported once are imported once each, after their size holds and they are 30 s old;
  files are never moved or deleted; others wait under "Found, not imported". A notice says "12 door knocks came in from
  VAN". The VAN export recipe on the page and a weekday reminder (under the bell, and optionally as a Schedule routine).
- **VAN (official connection):** optional app name and key, My Voters or My Campaign, Test connection in plain words,
  look up a VAN ID, export a saved list. Not tested with a real VAN account.
- **Sign-in and sync:** for a tool with no export: a browser window with its own profile, "Use this page", pick the
  table, then read it again every day (headless). Signed out or a changed table stops it with a notice. VAN, NGP and
  EveryAction addresses are refused (party data rules), as are private-network addresses. Needs Chrome or Edge on the
  computer Campaign HQ runs on.
- Sample campaign: made-up VAN contact history and NGP gifts for the sample donors, a dozen unmatched people, sample
  texts, and a sign-in source waiting for sign-in.
- Tests: 16 in `crates/imports` (a real headless Chromium for sign-in, a stand-in VAN), one in `crates/server`
  (the sample campaign), and `tests/e2e/imports.mjs` (run by `all.mjs`).

## Field: door knocking from your own voter file (2026-12-22)

For campaigns that can't pay for VAN. Colorado sells its statewide voter list (EX-003) and Master Voter History
(EX-002) for about $50 each; import them here and run door knocking from Campaign HQ. Code: `crates/field`,
`web/js/pages/field/`, sidebar **Field**.

- **Voter file** (`/field/voters`): drop the state's file (streamed to disk, any size); a Colorado layout and a generic
  layout for any state are guessed from the column names and shown on a mapping screen with examples. The Colorado
  column names are **guesses** from the state's public descriptions (`voterfile.rs`); a wrong one is one column to
  pick by hand, and the choice is remembered. A plain note on how a voter file may be used (election purposes only,
  never commercial) is ticked once. A newer copy updates each voter by voter ID, keeps what changed, and marks voters
  no longer on it (only in the counties or ZIP codes the file covers; never deleted). Vote history joins by voter ID.
  Voters are matched to donors and inbox contacts by the imports matching, so a voter's page shows their gifts and a
  donor's timeline shows their door knocks ("From door knocking in Campaign HQ").
- **Target lists** (`/field/universe`): party, voted in N of the last M elections, age, town, ZIP, precinct, district,
  streets, never knocked / not home last time / talked before, with a live count of voters and doors and the choice
  in plain words. **Cut into walk lists** of about N doors (50 by default): streets kept together, odd numbers up one
  side and even back down, everyone at one address is one door. No map service is used.
- **Walk lists** (`/field/lists`): give one to someone on the team with a due date (they get a note); a staff-editable
  door script; share links for volunteers without an account (signed, expiring, only that list, first names with a
  last initial, can be turned off).
- **On the phone** (`/field/canvass/:id`, `/field/mine`, `/walk/:token`): the list in walking order, tap a door, its
  voters, what happened (Not home, Talked, Refused, Moved, Inaccessible, Come back later), support 1 to 5, issues,
  notes, follow-ups (volunteer, yard sign, donate become to-dos), Next door. Works with no signal: results wait on
  the phone ("3 waiting to sync") and send when back online; the server saves each one once.
- **Dashboard** (`/field`): doors knocked, contact rate, people talked to, support, doors by day, progress per list
  and per volunteer, a CSV of results (formula-safe, owner and admin). Viewers see the numbers only, never names.
- Sample campaign: about 2,000 made-up voters in four made-up Colorado-style towns, four elections, three walk lists
  and about 150 doors knocked over two weeks by three sample volunteers; some knocked voters are sample donors.
- Tests: 6 in `crates/field/tests` (a 200,000-row import: about 10 s, a target count over it about 0.1 s; re-import
  updates and removals; walking order; offline results sent twice saved once; who sees what; share links), unit tests,
  one in `crates/server` (the sample, nothing about a real candidate), and `tests/e2e/field.mjs` (run by `all.mjs`).

## How it was tested

| Part | How |
| --- | --- |
| Rust | `cargo build --workspace --release` and `cargo test --workspace`: 437 tests pass, 0 fail (5 doc examples are marked not to run). Each module has unit tests and API tests through `hq_devkit::test`, including who may call what. |
| Every page, every role | `tests/e2e/all.mjs`, the crawl: all 59 signed-in routes as the owner, staff, the candidate and a viewer, at 1440 and 390 px (472 page loads) on the release server with sample data. Fails on console errors, failed requests, any error reply from `/api`, sideways scrolling, blank pages and a page shown to someone who should not see it (or hidden from someone who should). |
| The sample campaign | `demo.mjs`: every page at both widths, no empty states with sample data. |
| The joined-up story | `story.mjs` on the real server: signs in with a printed one-time link, a sample supporter comments VOLUNTEER in the phone simulator, the flow replies publicly and by DM through the real sender, the conversation opens in the Inbox with the email saved. |
| Each module | Its own script against its own dev server and stand-ins: `team`, `actblue` (CSV upload with ActBlue's real header, Sync now, webhook arriving live), `fundraising`, `finance`, `channels`, `inbox`, `flows`, `flow-builder`, `broadcasts` (approval then send), `schedule` (drags, Google through the stand-in), `ai` (Claude stand-in), `home`. Each opens its pages at 1440, 834 and 390 px, clicks the main actions, checks live updates between two browsers and checks what a viewer may not see. |
| The look | `kit.mjs`: every component and chart in the kit gallery, every export the UI kit promises, touch targets. |
| Security | A whole-app audit (every route signed out and as each role, webhooks, OAuth state and PKCE, secrets, headers, XSS, SSRF, uploads, rate limits, sessions, downloads) and its fixes are recorded in `docs/INTEGRATION.md`. |

The results of the last full run are at the end of this file.

## What could not be tested here, and why

These need the founders' own accounts; nothing in the build session could reach them.

- **ActBlue:** the CSV API, the webhook and the dashboard steps were built from ActBlue's documentation and tested
  against a stand-in. Still to confirm with a real login: who in the campaign can create API credentials, which time
  zone ActBlue cuts date ranges in, and whether one request can cover more than six months
  (`docs/research/actblue-data.md` lists them).
- **Instagram and Facebook (Meta):** no Meta app or public address was available, so sending, private replies to
  comments, public replies, the follow check, story replies and webhook signatures were tested with the simulator and a
  stand-in Graph API. Meta's App Review has not been started (the kit for it is in `docs/meta-app-review/`).
- **Google Calendar:** sign-in and both-way sync were tested against a stand-in Google. A repeating event changed in
  Campaign HQ changes only that day in Google.
- **Claude (Anthropic):** replies from approved answers, drafts and summaries were tested against a stand-in; no real
  Anthropic call was made, so real costs per month are estimates from the price table.
- **Hosting:** the Docker image, Fly.io, a small server and a home PC with Cloudflare Tunnel are written up in
  `deploy/` but were not deployed from here. The GitHub Actions build for Windows, macOS and Linux failed on the last
  pushes for two reasons fixed in this check (an out-of-date `Cargo.lock` and the chat paging test that failed now and
  then); the next push will show whether it is green.
- **VAN, NGP and the texting tools:** no account was available. The column names in their exports are guesses from
  public help pages (`crates/imports/src/detect.rs`), and the VAN API was tried only against a stand-in. Check one
  real export from each tool on the mapping screen before relying on it.
- **Browsers:** Chromium only, at 1440, 834 and 390 px. Safari on an iPhone, Edge on the candidate's PC and installing
  as an app were not tried.

## Known gaps

- Starter questions and the menu from Growth tools send `ice_breaker:N` and `menu:N` taps; the Flows engine matches a
  tap by its trigger or by the question's words. That works when Meta's tap carries the question as its title, which
  needs checking on a real account.
- A flow question that had to wait for Meta's window is sent when the person writes back, and that first reply is not
  taken as the answer.
- Broadcast and sequence messages are text with buttons; pictures and cards in the composer are not built. Flow cards
  go one at a time (no carousels).
- Repeating events cannot be made in Campaign HQ (they come in from Google or calendar links). Drive times are typed in.
- The giving limits in Finance are a starting point marked "Check this" until the treasurer confirms them; the
  2027 to 2028 federal figure is a placeholder. Nothing files reports with the FEC or the state.
- No bank connection: bank activity comes in as CSV. Receipts are matched by hand.
- If Finance records an ActBlue payout by hand as money in, it counts twice (bank lines that mention ActBlue are left
  out of an import).
- The app sends no email: invites and sign-in links are copied and sent by a person, on purpose.
- Team chat has no reactions, search or typing indicators; the Inbox has no "who is viewing".
- There are two looks: Pastel (the default) and Grayscale (off-black, grays and off-white), picked under your name or in
  Settings, Appearance, and saved per person. Prints always use the light colors.
- The legal pages (privacy, terms, data deletion) are a plain-English starting point and need a lawyer's review.
- The research files mark a number of points [UNSURE] (mostly Meta, ActBlue and Google details that change often);
  each needs checking against the real account before the campaign relies on it.

## Next steps, in order

1. **Push and check the GitHub build** goes green (Actions, Campaign HQ). Download the Windows program and try
   `Start Campaign HQ.bat` once on a founder's PC with `--demo`.
2. **Host it** on Render (`deploy/RENDER.md`, web page only) or Fly.io (`deploy/FLY.md`, needs a terminal). Create the owner
   account straight away with the setup code from the log, fill in the campaign basics, and download a first backup.
3. **ActBlue:** make an API credential in the ActBlue dashboard and paste it in Settings, Connections, ActBlue; add the
   webhook with the address and password the card shows; load the history. Compare a week of totals with ActBlue's own
   dashboard, and settle the three open ActBlue questions above.
4. **Google Calendar:** make the Google client (the card walks through it), connect the candidate's calendar, and check
   an event made on each side shows on the other.
5. **Claude:** add the Anthropic key and a monthly budget; write or approve the first answers; try "Suggest a reply"
   and the assistant on the simulator before switching on DM replies.
6. **Meta:** follow `docs/meta-app-review/README.md`: create the app, connect the Page and Instagram account, check the
   webhook, test with the team's own accounts (development mode), have a lawyer read the legal pages, record the
   screencast (`tests/e2e/meta-screencast.mjs` films the in-app part) and submit for review. Until it is approved, only
   people with a role on the app can be answered.
7. **Bring the team in:** invite the staffer and the candidate (README, "Setting it up on the candidate's computer"),
   turn on their notifications, and check the candidate's simple view on their PC and iPhone.
8. **Before real money and messages:** the treasurer confirms the giving limits and deadlines; the team reviews every
   flow's wording; check the real copy shows no "Sample data" pill (it only appears when started with `--demo` or
   when sample data was added on Settings, Data).
9. Then, by what the campaign misses most: pictures in broadcasts, repeating events, a bank connection, reactions in
   chat.

## Last full run

Tuesday 22 December 2026, on the release build, after the final integration pass below. One full run,
all green.

- `cargo build --workspace --release --bins --examples`: built with no errors.
- `cargo test --workspace --no-fail-fast`: 437 passed, 0 failed, 5 ignored (doc examples marked not to run).
- `node tests/e2e/all.mjs`: 23 of 23 parts passed (about 32 minutes). A second run was stopped early: its first 7 parts passed, the rest did not run.

| Part | Result |
| --- | --- |
| crawl | Passed, 472 page loads, 0 problem(s) |
| demo | Passed, 161 s |
| story | Passed, 14 s |
| notes | Passed, 67 s |
| team | Passed, 123 s |
| actblue | Passed, 31 s |
| fundraising | Passed, 101 s |
| finance | Passed, 134 s |
| channels | Passed, 18 s |
| inbox | Passed, 51 s |
| flows | Passed, 3 s |
| flow-builder | Passed, 45 s |
| broadcasts | Passed, 61 s |
| schedule | Passed, 85 s |
| schedule-routines | Passed, 30 s |
| ai | Passed, 27 s |
| home | Passed, 27 s |
| imports | Passed, 45 s |
| field | Passed, 45 s |
| mail-brief | Passed, 46 s |
| compliance | Passed, 28 s |
| connections | Passed, 27 s |
| kit | Passed, 56 s |

Not part of `all.mjs`, run once by hand: the whole app with `--demo-candidate "Jacque Howard"` as the owner, an admin,
staff, the candidate and a viewer at 1440 and 390 px (59 routes each, 590 page loads): no console errors, no sideways
scroll, no error replies from `/api` (no 403 either: pages only ask for what the person may see), no "Jane", "Doe" or
"State Senate" on any page (the only place "State Senate" shows is Colorado's office list in Settings, Campaign,
Compliance rules, a list to pick from), viewers shown none of 75 sample donor and voter names and emails, and no one
but the candidate shown the subjects of the candidate's 21 private emails. `meta-screencast.mjs` was not run (it makes a
video, not a check).

### Fixed in the final integration pass

- **The sample for a real candidate named an office**: the default ActBlue form became `jacque-howard-for-state-senate`.
  It is now `jacque-howard-campaign` (`Candidate::rewrite` in `crates/demo/src/util.rs`; clearing removes it too,
  `crates/demo/src/lib.rs`). Settings, Campaign's hints use the candidate's own name ("Like Jacque Howard Campaign",
  "Paid for by Friends of Jacque Howard"); the set-up page, Growth tools and the Meta review page use neutral examples;
  a voter's page says "House district" and "Senate district". New test `crates/server/tests/custom_candidate_sample.rs`:
  every table after every sample seeder, 29 API answers as the owner and the candidate, and every file under `web/js`,
  with no Jane, Doe, State Senate or "for-state-senate". The contribution-limits office row: the sample sets Colorado's
  "Another office" in Compliance and Finance's Limits default to federal, so no office is claimed; the only remaining
  "State Senate" text is in office pick lists.
- **Viewers saw donors' names on the Schedule**: a pledge, call-back or inbox follow-up put on the schedule is titled
  "Call Larry Cunningham about their $350 pledge". For anyone who may not see donors (or the inbox) the title is now
  "Call a donor about a pledge" (or "Call back a donor", "Follow up with a supporter") in the event list, its warnings,
  today, the day sheet, request conflicts, Home's today card, Home search and the morning brief
  (`mask_rows` / `redact_pushed` in `crates/schedule/src/routes.rs`, `masked_title` in `crates/home/src/overview.rs`,
  `crates/brief/src/facts.rs`). Tested in `custom_candidate_sample.rs`.
- **Module dev servers missing modules their pages now read**: `fundraising-dev` mounts imports (the Field card and
  donor timelines), `home-dev` mounts imports, mail, brief and connections, `team-dev` mounts finance and schedule
  (Settings, Campaign reads the compliance rules). Before, those e2e parts failed on 404s.
- **The candidate's simple view had 9 places** (the kit allows 7): Field's dashboard and the Day sheet are no longer
  places of their own there (the brief has the door counts; Schedule's Today has "Today's day sheet").
- **Sign-in and sync on a busy computer** (`crates/imports/src/signin`): the browser gets up to 60 s to start (was 15),
  the DevTools connection 15 s (was 5), and "Use this page" waits up to 15 s for a page still loading; the test asks
  again until the table is there instead of reading once.
- Two sample tests matched "Jane" inside the made-up first name "Janet"; they now skip it, as the demo test already did.
- Compliance does not call OpenFEC yet, so there was nothing to wire to the OpenFEC key; it stays as noted under
  Connections.

## Your own email and the morning brief (2026-12-22)

- **Email, private to each person** (`crates/mail`, Inbox, **Email** at `/inbox/email`; also Settings, Connections,
  Email for owners and admins). Each person connects their own mailbox, read only: an **app password** over IMAP
  (Gmail with the link to myaccount.google.com/apppasswords and the note that 2-Step Verification must be on;
  Outlook, iCloud, Yahoo or any other provider), or **Google sign-in** with Gmail's read-only permission through the
  campaign's own Google project (the page says it needs a campaign-owned project: Workspace "Internal", or "Testing"
  with sign-ins ending every 7 days; a public one needs Google's review). The last 30 days are copied, then new mail
  every 5 minutes, each email sealed with that person's own key. **Nobody else can read it, the owner included**: the
  candidate can share one conversation with the whole team or chosen people (Shared with me), and stop sharing.
  Search; All / Unread / Needs a reply / Shared by me; mark "needs a reply"; make a to-do from an email; add it to the
  schedule. Bodies are plain text (HTML is turned into text in Rust; scripts, styles and pictures dropped; only
  http, https and mailto links are clickable). Nothing is ever sent, deleted or marked read in the mailbox.
  **Disconnect** deletes the copy here (and the shares). Not built: replying from the app (by design in this build).
- **Morning brief** (`crates/brief`, a big card at the top of Home): "Good morning, <name>. Here is your day." in
  Schedule / People to get back to / Money / To-dos / Heads-up, from facts the app counts (today's events, the
  person's own email, money since 5 PM yesterday, the goal, pledges due, the call-time sheet, their to-dos, unread
  announcements, door knocks, days to election). Claude writes it when connected and may only use those facts
  (every number is checked; otherwise the plain version is used); without Claude a template from the same facts,
  marked "written without Claude". Ready at the person's chosen time (default 7:00 in the campaign's time zone; on by
  default for the candidate, anyone can turn theirs on), once a day; Refresh / Brief me now (at most every 10
  minutes), "What this is based on", the last 14 kept. Only the person can read their own brief.
- Home for owners, admins and staff also shows the compact **Field** card.
- Sample: about 25 made-up emails in the candidate's mailbox (two conversations shared with the team) and today's
  brief written by the template. Nothing in them is about the real candidate (`crates/server/tests/mail_brief_sample.rs`).
- Not tested here: a real Gmail / Outlook / iCloud / Yahoo mailbox and Google's real sign-in (tested against a local
  IMAP stand-in and a Gmail stand-in), and a real Claude reply (a stand-in AI).

## Finance, Compliance (2026-12-22)

Finance has a **Compliance** tab: pick Federal (FEC), a Colorado state office, or another state's own figures (on the
tab or in Settings, Campaign), and every gift is checked: over the limit (with the deadline and the ways to fix it),
missing occupation and employer, gifts that may be from a company, a foreign address, a federal contractor, cash or
anonymous gifts over the cap, LLC gifts (Colorado's member rule) and gifts that need a 48-hour or 24-hour notice. Each
item says why and by when, links the rule's source and can be marked handled with a note (kept in Activity). Letters
(best efforts, over the limit, refund, LLC statement) are drafted to copy or download, never sent. A compliance
calendar shows reports due, notice windows and fix deadlines and puts them on the schedule. The report preview totals
a period (itemized and not, spending by category, loans, cash on hand that adds up) with the itemized lists; federal
campaigns download a draft .fec checked against the FEC's own format rules for FECFile, Colorado campaigns two
spreadsheets with TRACER's fields. The Paid for by helper builds the line (with Colorado's registered agent) and warns
when a draft is missing it. "Not legal advice. Your treasurer files and is responsible." is on every view.

Still to do: the Colorado TRACER import layout (the page has the card to ask cpfhelp@coloradosos.gov for it); figures
marked "Check this" (the 2027 to 2028 federal limits, Colorado's figures after 2027 and the State Senate party limit,
where the SOS's two documents disagree); amendments and the other FEC forms; an LLC's members can't be entered yet, so
an LLC gift is flagged but not split among them.

## Settings, Connections: link everything on one page (2026-12-22)

Settings, Connections now lists every outside service in groups (Money, Messaging, Calendar and email, Voters and
field, Data in, AI, Team, Compliance). Each card says what it unlocks, shows a status light (Connected, Needs
attention, Not connected, Coming soon), when it last synced or was checked, what went wrong in plain words, any saved
key only as "saved, ends in 4f2a", the steps to get the key with the official link, and Connect / Change / Test /
Disconnect. ActBlue, Instagram and Facebook, Google Calendar, Claude, VAN, imports and email open their own screens.
New, connected right on the page with a key and Test (all read only): **OpenFEC** (for Compliance), **Mobilize**
(upcoming events listed; new sign-ups read every 30 minutes), **Action Network** (new and changed people hourly, unsubscribes honoured), **Slack** (posts only the alerts you switch
on; its Test asks before posting "Campaign HQ is connected") and **Twilio** (account check, nothing sent). Daisychain,
Switchboard, Scale to Win, Zoom and Pingdex show as Coming soon, with what they would do and Import files for
today. Once a day Campaign HQ checks each connected service (reading only) and, when one starts failing, rings the
bell for owners and admins; a banner on Home lists what needs attention and links to the card. The sample campaign
shows ActBlue connected and Google Calendar needing its sign-in (marked Sample, no real keys).

Still to do: none of the five new connectors has been tried with a real account (they were built from the services'
public documentation and tested against a local stand-in); Twilio texting needs 10DLC registration and is not built.
Later the same day: **Start here** at the top lists the six that matter in order, with live ticks; OpenFEC looks up what
any federal candidate raised, spent and has left; one press copies a Mobilize event to the Schedule; hosting from the
web page only on Render (`render.yaml`, `deploy/RENDER.md`, not tried with a real Render account). The key-by-key guide
was sent to the founders as a PDF.

## Slack in Team chat (2026-12-31)

- New module `crates/slack` (`/api/slack`). Picked Slack channels are rooms in Team chat and the chat box, both ways,
  with threads, edits, deletions, reactions, unread counts and the bell. It needs no public address (Socket Mode), with
  polling to catch up.
- Settings, Connections, Slack: three steps (a prefilled "Make the Slack app" button, the two keys), channels and who
  sees each, and what Campaign HQ posts (all off to start). The older alerts-only webhook is folded at the bottom.
- From Slack: `/hq today | raised | calls | task ... | help`, only for people whose Slack email matches an active
  account. Counts and amounts only; nothing can be approved or sent from Slack.
- Sample data: two made-up channels, practice only, nothing leaves the computer.
- Tests: `cargo test -p hq-slack` (against a stand-in Slack) and `tests/e2e/slack.mjs`.
- **Not tried with a real Slack workspace** (slack.com was not reachable where this was built). Check first: that the
  "Make the Slack app" link accepts the manifest, connecting, a message each way, `/hq today`, and a picture.
- Not built: sending files from Campaign HQ to Slack, direct messages, Slack channels in the app's global search.
