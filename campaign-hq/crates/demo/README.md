# hq-demo: the sample campaign

Fills Campaign HQ with a made-up, busy state senate campaign so every screen has something real-looking on it, and
takes it all away again. Everything it makes is labelled "Sample data" in the app (`campaign.sample_data`).

The campaign is **Jane Doe for State Senate**, Connecticut's 12th district (Branford, Guilford, Madison, North
Branford, Durham, Killingworth). Election day is the next first Tuesday after the first Monday of November. Every name,
address, email (always `@example.com/.net/.org`) and phone number (`555-01xx`) comes from built-in lists. No real
person is in it.

## Try it

```
export CARGO_TARGET_DIR=$PWD/target/overnight
HQ_PORT=4322 HQ_DEMO=1 cargo run -p hq-demo --example demo-dev        (in campaign-hq/)
```

The log prints `/dev/login?as=owner|admin|staff|candidate|viewer` and a one-time sign-in link for each sample person.
The example serves every module (`hq_server::modules()`); it turns `HQ_DEMO` on unless you set `HQ_DEMO=0`.

In a running app, Settings, Data switches it on and off (`POST /api/team/data/sample { on }`, owned by the Team
module, which calls this crate).

## What it gives other code

| | |
|---|---|
| `hq_demo::seed(&state) -> Result<SeedReport>` | Removes earlier sample rows, then makes them afresh with dates relative to today. Safe to call again. About 0.5 s. |
| `hq_demo::clear(&state) -> Result<()>` | Removes only the sample rows and the label. Rows people added stay. |
| `hq_demo::EVENT_TYPES` | The built-in calendar event types (kept by `clear`: they are setup, not sample records). |
| `SeedReport` | Counts of what was made, and how long it took. |

No endpoints, jobs or settings of its own. It writes `campaign.sample_data` (true / false) and, only when the
campaign had no name or is already the sample campaign, the campaign settings (name, candidate, office, state,
district, election date, donate address, goal), remembering that in `demo.campaign_set` so `clear` can undo them.

## What is in it

Fixed seeds, so the same day gives the same data.

- **People.** The kernel's five sample people (Morgan Lee owner, Riley Chen admin, Casey Brooks staff, Jane Doe
  candidate, Taylor Quinn viewer) plus Avery Patel (field director) and Jordan Rivera (digital director), both staff.
- **ActBlue** (18 months): about 4,700 gifts from exactly 1,300 donors; most gifts small, a few up to the limit;
  spikes after each fundraiser, at quarter and month ends and after newsletters; 190 monthly pledges (some cancelled or
  lapsed) with their charges; 12 refunds and 2 disputes; ref codes `ig_bio`, `ig_dm_donate`, `fb_post_*`, `email_*`,
  `sms_*`, `door_qr`, `event_*`; five forms with two A/B tests; weekly disbursements; imports and webhook deliveries.
- **Fundraising.** Ref code labels and costs, six goals, three call sheets made from top donors (tied to the next call
  time blocks), pledges.
- **Finance** (a year): four accounts, categories (the Finance module's own when it has them), 16 vendors, payroll,
  rent, software, ads (tagged with the `fb_post_*` ref codes), printing, a poll, event costs tied to the fundraisers,
  PAC gifts, a $10,000 candidate loan and an unpaid printer bill, budgets from 11 months back to 6 ahead, recurring
  bills and quarterly reporting periods.
- **Inbox.** Two simulator channels (Instagram and Messenger, `kind = 'simulator'`, so replies never leave the
  computer), 400 people with tags and custom fields, about 2,500 messages: welcome chats, DONATE / VOLUNTEER / RSVP /
  SIGN keyword chats, a "comment PLAN" surge on a reel 11 days ago, story mentions, questions answered by the assistant
  or handed to the team, opt-outs, team notes. 29 conversations are open, some assigned, each ending on the person's
  own message. Comments on 12 posts, segments, saved replies.
- **Automations.** Eight live flows and one draft, built on the flow graph contract (`message`, `ask`, `condition`,
  `action`, `ai`, `handoff`, `comment_reply`, `delay`, `start_flow`), with keyword, comment, welcome, ref link, story
  mention, ice breaker and default reply triggers. Every flow message has its run and its `enter` / `sent` / `reply` /
  `click` / `input_ok` / `input_bad` / `goal` / `handoff` / `end` events, so funnels add up. Donate buttons are
  per-person tracked links; 63 gifts are tied back to the flow that asked (`attributions`, `refcode2 = hq_<code>`).
  Three broadcasts (one sent, with people outside Meta's 24 hour window blocked; one waiting for the candidate's yes;
  one scheduled for Saturday), two sequences with subscribers, seven growth tools (comment-to-DM, a door hanger QR
  code, an event link, a keyword, a bio page, ice breakers, welcome), 14 approved answers, 5 open questions, AI usage.
- **Schedule.** The last 90 days and the next 42: call time, staff meetings, phone banks, canvasses, coffees, forums,
  press, business walks, travel, private family time, filing and fundraising deadlines, every planned fundraiser with
  its goal and ref code, briefings in the Schedule module's plain-text fields, a two-way Google calendar and a town
  calendar link, three requests waiting for a yes and two decided.
- **Team.** About 140 chat messages (the general room, direct messages, threads on the year-end broadcast and the next
  fundraiser), unread markers, 23 team tasks plus tasks the flows made, approvals (the broadcast, the schedule
  requests, an expense and a new answer, with the jobs the Schedule module listens for) and decided ones, 130 activity
  lines and 30 notifications.

## How sample rows are told apart

Every sample id is `<prefix>_<10-character time part>5amp1e<10 characters>`, a valid kernel id that `clear` finds with
`GLOB '*_??????????5amp1e??????????'` across every table with an `id` column. Rows without such an id are found by
`source = 'demo'` (gifts), `created_by = 'demo'` (ref codes, people), by name (forms, custom fields) or through their
parent (tags on people, broadcast recipients, attributions, read markers, thread names, reminders). Nothing else is
touched: a test adds a real task, clears, and checks it is still there.

## Tests

- `cargo test -p hq-demo` (unit tests for ids, determinism and the election date; `tests/api.rs` mounts every module,
  seeds, checks every sample table got rows, asks about 70 list endpoints as the owner and fails on any that come back
  empty, checks the viewer never sees a donor's email and a signed-out request is refused, seeds again without
  doubling, clears back to a fresh app, and checks a person's own task survives `clear`).
- `node tests/e2e/demo.mjs` with the dev example running on port 4322 (`HQ_E2E_URL` changes it): signs in, opens every
  route in `web/js/pages/registry.js` at 1440 px (detail pages with real sample ids) and the main pages at 390 px, fails
  on console errors, page errors, 5xx replies, empty states and sideways scrolling, lists pages that are not built yet,
  and saves screenshots to `tests/e2e/shots/demo/`.

## Not done

- `hq-server` (the real program) has no `--demo` / `HQ_DEMO` switch yet; the dev kit and the example do. The Team
  module's Settings, Data switch works in the real program.
- Flows, broadcasts and growth tools have no API yet, so their pages and the flow / broadcast detail pages could not be
  checked with the data on screen.
- Approvals for the sample broadcast name the job `broadcasts.send` (payload `{ broadcast_id }`); the Broadcasts
  module has to register it or approving that card will fail.
- The sample channels are `kind = 'simulator'`. When the sample data is added before the Channels module's start hook
  has made its own phone simulator account (the dev kit seeds before start hooks run), the simulator page adopts the
  sample Instagram channel.
