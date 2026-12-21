export const meta = {
  name: 'hq-conductor',
  description: 'Campaign HQ build conductor (Opus): waits for what its part depends on, then builds, reviews, fixes, tests and saves its part of the app',
  whenToUse: 'args.role = kit | lane (args.lane = a, b or c) | finisher',
  phases: [
    { title: 'Wait', detail: 'until the parts this depends on are finished' },
    { title: 'Build', detail: 'one builder per module' },
    { title: 'Review', detail: 'an independent reviewer per module' },
    { title: 'Fix', detail: 'apply the findings, test, save to the branch' },
    { title: 'Finish', detail: 'markers, whole-app checks, hand-off' },
  ],
}

const ROOT = '/home/user/je/campaign-hq'
const BRANCH = 'claude/exciting-goldberg-qihxrm'
const WF = '/root/.claude/projects/-home-user-je/c63facb3-0eb4-5dd3-bbee-2fa2b8d09544/subagents/workflows'
const FOUNDATION_JOURNAL = WF + '/wf_f530a2fa-a6b/journal.jsonl'
const DESIGN_JOURNALS = [
  WF + '/wf_89f7a010-664/journal.jsonl (take "cupertino": the agent labelled fix:cupertino)',
  WF + '/wf_6a169cf3-185/journal.jsonl (take "rooms": the agent labelled fix:rooms)',
  WF + '/wf_111895b7-178/journal.jsonl (take "homescreen": the agent labelled fix:homescreen)',
]
const READER = 'node /tmp/claude-0/s/259802279181/scratchpad/probe/read-page.js'
const role = args && args.role
const lane = args && args.lane
const TARGET = ROOT + '/target/' + (role === 'lane' ? 'lane-' + lane : (role === 'swarm' || role === 'polish' || role.startsWith('rest-')) ? 'overnight' : role)

const CONTEXT = `You are part of the team building "Campaign HQ", a NEW standalone app in this repository under campaign-hq/: a private command center for one political campaign (the candidate, two agency founders, a staffer and teammates they invite) with a mirror of the campaign's ActBlue fundraising, a ManyChat-style Instagram and Facebook DM automation suite, a full financial dashboard, a schedule synced with the candidate's Google Calendar, and team chat, tasks and approvals. Rust (axum + SQLite) does the work; the screens are plain ES modules (Preact + htm) styled like an iOS 26 app (pastel, rounded, Liquid Glass on the navigation layer only, no decorative gradients). It is separate from the Euclidean desktop app that the repository's CLAUDE.md describes: never touch files outside campaign-hq/ unless your task says so. The CLAUDE.md working rules still apply to everything a person reads: plain English for beginners, sentence case, no em dashes, nothing sent or posted without a person.

Before anything else read campaign-hq/ARCHITECTURE.md (the contract every builder codes against; the "Rules for every builder" are binding) and campaign-hq/docs/UI-KIT.md (the look). When you write Rust, read campaign-hq/crates/core/README.md (how to write a module, with a worked example). Research with sources is in campaign-hq/docs/research/ (a "Fact-check" section at the end of a file means it was checked independently; anything tagged [UNSURE] must be verified before code depends on it).

Practicalities:
- The machine has 4 cores shared with other builders working at the same time. Build Rust in your own target folder: put "export CARGO_TARGET_DIR=${TARGET};" in front of every shell command that runs cargo, so you never wait on another builder's lock. Builds are slow; be patient.
- Never run git commands that change state (add, commit, stash, checkout, reset, merge) unless your task tells you to save your work, and then exactly as it says.
- Use your scratchpad for throwaway scripts. Stop only processes you started. Use only the ports your task names.
- Chromium and Playwright are pre-installed: require('playwright') works from any folder; chromium.launch() needs no options. Screenshots you look at yourself: deviceScaleFactor 1.
- A real browser page reader works for a few documentation sites (developers.facebook.com, secure.actblue.com, developers.google.com, support.google.com, www.fec.gov, developer.apple.com, github.com): ${READER} "<url>" [maxChars] [--links]. Other sites are blocked: do not probe which ones work.
- The sample campaign is "Jane Doe for State Senate" (made up). Never put a real person's name or details into the app, tests or sample data.`

const JOURNAL_HOW = 'A workflow journal is a JSON-lines file: a line like {"type":"started","key":...,"agentId":...,"label":...} says an agent began. Read the file once to learn which line type marks an agent as finished (it carries the same key or agentId). An agent is finished when such a line exists for it.'

function saveSteps(paths, what) {
  return `Save the work to the branch, exactly like this:
1. cd /home/user/je and run: git add -- ${paths}
   Only these paths: never "git add -A" or the whole campaign-hq folder, because other builders are mid-work and their half-written files must not be committed. If git says another git process is running (index.lock), wait 20 seconds and retry, up to 15 times.
2. If "git diff --cached --quiet" reports nothing staged, stop here. Otherwise commit with a message whose first line is "Campaign HQ: ${what}", then a blank line, then two or three plain sentences on what now works and what is not done, ending with the attribution lines your own instructions give you for commits, if any.
3. Push with "git push origin ${BRANCH}", retrying up to 4 times after 5, 10, 20 and 40 seconds on network errors. If the push is rejected because the remote has commits you lack, run "git fetch origin ${BRANCH} && git merge --no-edit FETCH_HEAD" and push again. Never force-push.`
}

const GATE_SCHEMA = { type: 'object', properties: { ready: { type: 'boolean' }, note: { type: 'string' } }, required: ['ready', 'note'] }
const BUILT = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    files: { type: 'array', items: { type: 'string' } },
    endpoints: { type: 'array', items: { type: 'string' } },
    tests: { type: 'string', description: 'what you ran and the exact results' },
    needs_from_others: { type: 'array', items: { type: 'string' } },
    not_done: { type: 'array', items: { type: 'string' } },
  },
  required: ['summary', 'tests', 'not_done'],
}
const FINDINGS = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
          where: { type: 'string' },
          problem: { type: 'string' },
          how_it_fails: { type: 'string' },
          fix: { type: 'string' },
          proven: { type: 'boolean' },
        },
        required: ['severity', 'where', 'problem', 'how_it_fails', 'fix'],
      },
    },
    dead_controls: { type: 'array', items: { type: 'string' } },
    verdict: { type: 'string' },
  },
  required: ['findings', 'verdict'],
}
const FIXED = {
  type: 'object',
  properties: {
    fixed: { type: 'array', items: { type: 'string' } },
    rejected: { type: 'array', items: { type: 'string' } },
    tests: { type: 'string' },
    saved: { type: 'string', description: 'the commit id, or why nothing was committed' },
  },
  required: ['fixed', 'tests', 'saved'],
}

async function waitFor(what, onReady, maxHours, label) {
  for (let i = 0; i < maxHours; i++) {
    const g = await agent(`You are a waiting step in the Campaign HQ build (folder campaign-hq/ in this repository). Do not modify any file and do not run git commands that change state, except exactly as the "When it is true" part below says.

Wait until this is true:
${what}

Check once now. If it is not true yet, check again every 5 minutes: run "sleep 285" in the shell between checks (one sleep per command so each stays under the 10 minute limit). While waiting do nothing else: do not read code, start builds or open pages. Give up after about 55 minutes and return ready=false with what you saw.

When it is true: ${onReady || 'return ready=true.'}`, { label: label + ':' + (i + 1), phase: 'Wait', schema: GATE_SCHEMA, model: 'opus', effort: 'low' })
    if (g && g.ready) return g
    log(label + ': still waiting after ' + (i + 1) + ' h (' + (g ? g.note : 'no answer') + ')')
  }
  return null
}

// ---------------------------------------------------------------- modules
const M = {
  actblue: {
    key: 'actblue', crate: 'actblue', title: 'the ActBlue data module: every gift into Campaign HQ, kept current', prefix: 'ab', port: 4311,
    routes: '/fundraising/data and the ActBlue card under Settings, Connections (/settings/connections/actblue, the module file named in CONNECTIONS in registry.js)',
    read: 'docs/research/actblue-data.md (all of it), crates/core/migrations/002_fundraising.sql, the links section of ARCHITECTURE.md',
    brief: `Three ways in, one ingest. (1) Upload a CSV downloaded from the ActBlue dashboard: drag and drop on the ActBlue data page; recognise the export's real column headers from the research, map them to ab_contributions, show a preview of the first rows and what each column became, then import as a job with progress over live events. (2) The ActBlue CSV API: an admin pastes the API client id and secret on the ActBlue card (stored with state.secrets; a Test button checks them); a job every 15 minutes requests the newest paid and refunded contributions for a window overlapping the last sync, waits for the file, downloads and ingests it; plus a backfill from a chosen start date in month-sized windows. (3) ActBlue webhooks at POST /hooks/actblue: the card shows the address and generates the username and password to paste into ActBlue (HTTP basic auth as the research describes); each delivery is stored in ab_webhook_events, then processed (contribution, refund, cancelled recurring pledge). Every path goes through ONE ingest function that is idempotent by line item id (upsert; a refund updates status and refund fields), keeps ab_donors (match by lower-cased email, else first name, last name and ZIP; totals net of refunds, first and last gift, largest, recurring) and ab_recurring current, records ab_forms, computes local_date in the campaign zone, calls hq_core::links::attribute for every new gift, publishes actblue.contribution.new (ids only) and sends a bell notice for gifts at or above a threshold setting (default $500). The ActBlue data page shows: the status of each path, last sync, import history with counts (new, updated, skipped, with the reason for each skipped row, downloadable), Sync now, Backfill, Upload, and a data check (gifts without a ref code, possible duplicate donors, refunds this month). Never invent a column or field name: use the research; where it says a field is unverified, accept it when present and never depend on it. Test with CSV fixtures written from the documented headers, a stand-in CSV API server (http::endpoint("ACTBLUE_API")) and webhook payloads from the documented schema; prove that the same gifts arriving through all three paths give the same rows.`,
  },
  fundraising: {
    key: 'fundraising', crate: 'fundraising', title: 'the Fundraising module: everything about the ActBlue money', prefix: 'fr', port: 4312,
    routes: 'every Fundraising route in registry.js except /fundraising/data (Overview, Ref codes, Donors and donor detail, Recurring, Forms and tests, Map, Call time and a call sheet)',
    read: 'docs/research/actblue-data.md (sections on ref codes, dashboard widgets, money mechanics), docs/research/campaign-finance-dashboard.md (KPI formulas, call time, plain labels), crates/core/migrations/002_fundraising.sql',
    brief: `Read only from the ab_* tables (the actblue module writes them; in your tests insert rows directly). Endpoints: the fundraising ones in ARCHITECTURE.md's table with exactly those shapes, plus: donors list with search, filters (state, ZIP, total range, first gift date, recurring, ref code, tag) and sorting, CSV export (needs ExportData), donor detail with every gift, recurring pledges, tags and notes; ref codes with label, channel, campaign grouping, raised, gifts, donors, average, clicks (from links), cost and return per dollar, a trend per code, editing labels and costs; an ActBlue link builder (form, ref code, amount, recurring and express parameters exactly as the research documents) giving the address, a tracked short link through hq_core::links and a QR code (SVG and PNG); goals with pace; recurring (active pledges, monthly recurring over time, new and cancelled per month, churn, average pledge); forms and A/B tests (raised per form, variants side by side); map (raised and donors by state with StateTiles, top ZIPs); time patterns (hour by weekday heatmap, gift size brackets, new versus returning donors per month, where first-time donors came from); compliance flags using the setting finance.limits when present (else the federal defaults from the research, labelled with their cycle): donors over the $200 itemization line, near or over a per-election limit, gifts missing employer or occupation; call time (sheets built from donors by simple rules such as gave before but not lately, biggest past givers, lapsed monthly donors; one-tap outcomes: reached, left message, no answer, pledged with amount, declined; notes and follow-up dates; pledges tracked until a matching gift arrives; dollars raised per hour of call time). Pages: Overview (the big plain numbers, raised per day with the goal pace line, ref code leaderboard, latest gifts, goals), Ref codes with the link builder, Donors and donor detail, Recurring, Forms and tests, Map, Call time with a focused one-person-at-a-time calling screen the candidate can use comfortably. Plain labels ("Money raised", "People who gave"). A viewer sees totals and charts but never a name.`,
  },
  finance: {
    key: 'finance', crate: 'finance', title: 'the Finance module: the full financial picture', prefix: 'fin', port: 4313,
    routes: 'every Finance route in registry.js (Overview, Money in and out, Budget, Reports, Limits and rules, Forecast)',
    read: 'docs/research/campaign-finance-dashboard.md (all of it; use its formulas, report lines and plain labels), docs/research/compliance.md if present, crates/core/migrations/003_finance.sql',
    brief: `ActBlue money is read from ab_contributions (gross, fees, refunds, disbursements); never copy it into fin_transactions. Build: default categories (seeded once, editable) and accounts; the ledger of money in and out (add, edit, delete with undo, receipts through /api/files, vendors with autocomplete, recurring bills that post on their date through a daily job, CSV import of a bank export with a column-mapping step and duplicate detection, CSV export); budget by category and month with budget versus actual and what is left; cash on hand (opening balances plus ActBlue money plus other money in minus money out, with the choice of counting ActBlue money when given or when paid out explained in plain words); burn rate over 30 and 90 days; runway to election day; a week-by-week cash forecast to election day from the budget, recurring bills, event goals and the recent raising pace, with what-if sliders; debts and candidate loans; reporting periods and deadlines (presets from the research, editable; a bell notice before each due date); Reports: a tie-out page laying the numbers out like the report's summary lines for any period (the FEC Form 3 lines as the first report profile, plus a simple editor for a state profile) and exports (itemized receipts over the $200 line with employer and occupation, disbursements by category); Limits and rules: contribution limits as settings (federal defaults labelled with cycle and source; Connecticut and New York presets from the research labelled "check with your treasurer"), and alerts for the legal timers the research lists (deposit within 10 days, missing donor details within 30 days, over-limit refunds within 60 days, 48-hour notices near an election). GET /api/finance/summary must match ARCHITECTURE.md exactly. Overview leads with five plain numbers for the candidate (Money in the bank, Raised this month, Spent this month, Weeks of money left, Days to the election), then money in versus out by week, spending by category, budget bars and the cash forecast with the election day marker.`,
  },
  channels: {
    key: 'channels', crate: 'channels', title: 'the Channels module: Meta (Instagram, Messenger) and the built-in phone simulator', prefix: 'chn', port: 4314,
    routes: '/simulator (standalone) and the Meta card under Settings, Connections (the module file named in CONNECTIONS in registry.js)',
    read: 'docs/research/meta-messaging-api.md and docs/research/meta-app-review.md (all of both; check anything [UNSURE] on developers.facebook.com with the page reader and note in your README what you checked), docs/research/manychat-community.md (comment-to-DM mechanics, silent failures, account restrictions), crates/core/migrations/004_messaging.sql, the "Sending rules" and messaging types in ARCHITECTURE.md',
    brief: `(1) Connection setup for an admin on the Meta card: enter the Meta app id and app secret (secrets), see the webhook address (public address + /hooks/meta) and a generated verify token to paste into the Meta dashboard, then Connect Instagram (and connect a Facebook Page) through OAuth at /oauth/meta/start and /oauth/meta/callback (state checked; long-lived tokens stored with state.secrets as channel.<id>.token and refreshed by a job before they expire), subscribe the account to the webhook fields, a Test button, and plain-English status and fixes for every failure. Without a public address, say so plainly and point to the simulator. (2) Webhooks at /hooks/meta: the GET verification handshake; X-Hub-Signature-256 checked against the app secret before anything is parsed; every delivery stored in msg_webhook_events and de-duplicated; turned into InboundEvent values (messages, quick reply payloads, postbacks, comments, live comments, story replies, story mentions, referrals, reads, echoes of messages the page sent from elsewhere, deleted messages) with contacts upserted (contacts::upsert_external; profile details fetched once through the User Profile API where allowed), then state.services.dispatch_inbound; when nothing handled it the conversation opens for the team. (3) The Sender (state.services.set_sender), the only way anything is sent: every rule under "Sending rules" (opt-out and STOP words, the 24 hour window with plain reasons, human-agent sends, the private reply to a comment, the disclosure line on a person's first automated message, pacing per channel with backoff on rate limits, a governor for busy posts: public comment replies rotate several wordings and pause under heavy volume, automation paused when a teammate replies), Content mapped to Instagram and Messenger formats within their limits (degrade gracefully where Instagram lacks something), every message recorded in msg_messages with status and a plain error, inbox.message.new published; reply_publicly; is_follower through the profile field the research names; a per-comment delivery log (which comments got the DM, which did not and exactly why), because silent failures are ManyChat's biggest complaint. GET /api/channels and GET /api/channels/:id/posts exactly as ARCHITECTURE.md says; POST /api/channels/:id/ice-breakers and POST /api/channels/:id/menu write them to Meta. (4) Meta's data deletion callback (POST /hooks/meta/data-deletion: verify the signed_request, delete that person's messages and contact, reply with url and confirmation_code), the deauthorize callback, and GET /legal/deletion-status?code=. (5) The simulator channel (kind simulator): behaves like Instagram through the same Sender and InboundEvent path, so every automation can be built, tested, demoed and recorded for Meta's review before approval. The /simulator page: a realistic phone (PhoneFrame) with a campaign post you can comment on as a made-up supporter, a DM thread with quick replies and buttons you can tap, a story you can reply to, a switch between a few supporters, and a side panel showing what the automation did (trigger matched, messages sent, tags added, skipped and why). Tests use a stand-in Graph API through http::endpoint("META_GRAPH") and http::endpoint("IG_GRAPH") with payloads from the research; prove a tampered body is rejected, a send at 24 hours and 1 second is blocked with the plain reason, and after STOP nothing is sent.`,
  },
  inbox: {
    key: 'inbox', crate: 'inbox', title: 'the Inbox module: the team inbox and the people we message', prefix: 'inb', port: 4315,
    routes: '/inbox and /inbox/:contactId, /automations/people and the person detail route',
    read: 'docs/research/manychat-features.md (inbox, contacts, tags, fields, segments), docs/research/manychat-reviews.md (what users love and hate), crates/core/migrations/004_messaging.sql, the audience and contacts helpers in ARCHITECTURE.md',
    brief: `Endpoints: conversation list (filters open, mine, unassigned, all, snoozed, channel, tag; search by name, handle and message text; newest first; unread counts); a conversation (messages and team notes in order, paging back); reply as a teammate (through state.services.sender() with human_agent true; shows the window countdown and refuses with a plain reason when closed); notes with @mentions (a bell notice to that person); assign, open, close, snooze until, pause or resume automation, mark read; the contact profile (name, handle, channel, follower, email, phone, ZIP, custom fields, tags, source, first seen, the flows and broadcasts they went through, and with ViewDonors their gifts through ab_donors and attributions); editing fields and tags; tags with colours and counts; custom field definitions; segments with a live count (POST /api/inbox/audience/count exactly as ARCHITECTURE.md says, through hq_core::audience); saved replies with shortcuts (type / in the composer); contacts CSV import with column mapping and export (ExportData); merge two contacts; GET /api/inbox/summary exactly as ARCHITECTURE.md says (median first reply from the messages). New messages appear live; two teammates see each other's replies at once. Pages: Inbox (three columns on wide screens: list, thread, person panel; on a phone the list first, then the thread, the person panel as a sheet; a composer with quick replies, saved replies, emoji and image attach uploaded with purpose flow_image; a clear "Automation is paused for this person" strip with Resume; the 24 hour note) and Automations, People (a searchable table with tags, follower, source, last message, gave; bulk tag and export) plus the person page.`,
  },
  flows: {
    key: 'flows', crate: 'flows', title: 'the Flows engine: triggers, runs and templates behind every DM automation', prefix: 'flw', port: 4316,
    routes: '',
    read: 'the "Flow graph" section of ARCHITECTURE.md (implement it exactly), docs/research/manychat-features.md (triggers, blocks, the proposed flow vocabulary), docs/research/political-chat-automation.md (campaign flows and templates), docs/research/meta-messaging-api.md (limits), crates/core/migrations/005_automation.sql',
    brief: `Triggers (keyword with is, contains, starts with and excludes; comment on any or chosen posts with keywords, once per person, public reply variants rotated and never the same twice in a row, sent through Sender::reply_publicly, with the first DM sent as the private reply; story reply; story mention; welcome; default reply with cooldown; ref link; ice breaker; menu; live comment) and the exact order of handling an inbound event given in ARCHITECTURE.md (register an InboundHandler at priority 10 and the FlowStarter). Runs: one active run per person per flow; a new trigger for someone mid-run replaces it by default. Every node type with its data; waits and delays as jobs (resumed at the right time in the campaign zone, across restarts); ask with validation and retries, saving to contact fields; condition through hq_core::audience with flow variables; split by weights; every action kind; the ai node through state.services.ai() with handoff when it is missing or unsure; follow gate through Sender::is_follower; comment_reply; handoff; start_flow; end; merge tags; donate buttons as tracked links per person (hq_core::links, kind donate, the flow's ref code); tap payloads (the same payload twice is handled once); flow_events for every step so the builder can show numbers per node (entered, sent, clicked, replied, completed, raised through attributions). validate() returning plain problems (no start, a dead end that is not an end, a button without a destination, over 3 buttons or 13 quick replies, text over Meta's limits, an ask saving to an unknown field, a loop with no wait). Publish with versions (runs keep the version they started on), duplicate, archive, import and export as JSON, a test run in the simulator for a chosen supporter, per-flow and per-node stats endpoints, and GET /api/flows and POST /api/flows/:id/start exactly as ARCHITECTURE.md says. The draft graph is saved through PUT /api/flows/:id/graph with optimistic version checks so two editors do not overwrite each other. Templates: GET /api/flows/templates and POST /api/flows/from-template with at least 16 ready campaign flows written from the research (comment VOLUNTEER to sign up; comment DONATE for amount buttons; event RSVP with a reminder; yard sign request collecting address and ZIP; issue questions answered from approved answers; voter registration help with official links; petition sign-up collecting email; story reply thank-you; welcome for first-time messagers; default reply with human handoff; endorsement thank-you; press inquiry routed to a person; polling place help; get-out-the-vote reminder opt-in; event check-in; a "get updates" list builder), each with triggers, short friendly copy with no em dashes, and a goal; the Sender adds the disclosure. Tests: every node type and trigger, waits across a restart, a person who opted out never entering a run, comment-to-DM end to end through a stand-in Sender. No screens: the next builder makes the visual builder on your API, so document every endpoint in your README with example requests and replies.`,
  },
  broadcasts: {
    key: 'broadcasts', crate: 'broadcasts', title: 'Broadcasts, sequences, growth tools and automation insights', prefix: 'bc', port: 4317,
    extraOwn: 'crates/growth/ (package hq-growth; its own README) and web/css/pages/growth.css',
    extraPaths: 'campaign-hq/crates/growth campaign-hq/web/css/pages/growth.css',
    routes: '/automations/broadcasts and its detail, /automations/sequences, /automations/growth, /automations/insights',
    read: 'docs/research/manychat-features.md (broadcasts, sequences, growth tools, analytics), docs/research/meta-messaging-api.md (the messaging window, message tags, ig.me and m.me links), docs/research/political-chat-automation.md, crates/core/migrations/005_automation.sql',
    brief: `Broadcasts (crate broadcasts): compose a message (Content) or pick a flow; choose the audience with a RuleSet editor (tags, follower, donor, ZIP, days since last message, can message now) and see live who will get it and who cannot and why (outside Meta's window, opted out); send now or schedule; approval by the candidate or an admin required by default (setting automations.broadcast_approval, through hq_core::approvals with a preview); a sending job paced per channel recording each recipient's status and reason in bc_recipients; stats (sent, blocked with reasons, delivered, read, clicked through links, replied, raised through attributions); duplicate; cancel a scheduled one. Sequences: steps with waits or a set send time, content or a flow per step, subscribe and unsubscribe from flows and the person page, stop on opt-out, a job that sends due steps only inside the window and records a reason otherwise. Growth tools (crate growth; gr_tools, each owning its trigger, flow and link): a comment-to-DM wizard (pick a post or reel from GET /api/channels/:id/posts or any post, keywords, public reply variants, the DM with a button or donate link, a PhoneFrame preview, turn on), ref links (ig.me and m.me with a ref, as the research documents) with QR codes (SVG and PNG, a printable sheet for yard signs and door hangers), story reply tool, keyword tool, ice breakers and the persistent menu (written through the channels endpoints), welcome message, and a public bio link page at /p/<slug> (your public routes: campaign photo and name, buttons for donate, volunteer, events and message us, each a tracked link). Insights page: messages in and out per day, share handled by automation, median first reply, new contacts by source, flows table with runs, completion and raised, a funnel for a chosen flow, growth tool and broadcast performance, money raised through DMs by flow and ref code, opt-outs over time. Run "cargo test -p hq-broadcasts -p hq-growth".`,
  },
  builder: {
    key: 'flow-builder', crate: 'flows', title: 'the visual flow builder and the Flows screens', prefix: 'fb', port: 4323,
    own: 'the Flows screens: the page files registry.js names for /automations (the flows list) and /automations/flows/:id (the builder, full screen), web/css/pages/flow-builder.css (class prefix fb-), tests/e2e/flow-builder.mjs, and docs/FLOW-BUILDER.md. The engine in crates/flows was built by the previous builder and is finished: read its README; you may make small additive changes to crates/flows when the builder truly needs them (keep "cargo test -p hq-flows" green and note each change in its README).',
    extraPaths: 'campaign-hq/crates/flows campaign-hq/docs/FLOW-BUILDER.md',
    routes: '/automations (the flows list) and /automations/flows/:id (the builder)',
    read: 'crates/flows/README.md, the "Flow graph" section of ARCHITECTURE.md, docs/research/manychat-features.md (the flow builder), docs/research/manychat-reviews.md and manychat-community.md (what users love and hate about the builder)',
    brief: `The screen where the team makes and edits automations: as easy as ManyChat's and clearer. Flows list: search, folders, status filter, the template gallery as cards with a phone preview of each, create blank, duplicate, archive, per-flow numbers. Builder (full screen): a canvas with pan and zoom (trackpad, wheel, pinch, buttons, fit to screen); nodes as cards showing their content (message text and buttons, the question asked, the condition in plain words, split percentages, the delay); connections as smooth curves from each outlet (each button, quick reply, then and else, branch, next); drag from an outlet to empty space to create the next node from a menu; drag nodes; select several to move or delete; copy and paste; undo and redo; autosave of the draft with a "Saved" state and version-conflict handling; triggers as the first card (add, edit, enable per trigger, with the post picker for comment triggers); an inspector sheet with a form per node type (text with a merge-tag picker and character counts, button and quick reply editors with limits enforced, image upload, card editor, ask with validation and a save-to field picker or new field, condition with a RuleSet editor, split weights, delay with a time-of-day option, action list, AI instructions, follow gate texts, comment reply variants, handoff note and assignee); a live phone preview (PhoneFrame with ChatBubble) of the selected node and a Play mode that walks the flow like a supporter would; problems from validation shown on the nodes and in a list; Publish with a confirmation of what goes live; per-node numbers overlay (entered, sent, clicked, replied, raised) with a date range; version history (restore a version as the draft); on phones a simple list editor (steps as a list with the same inspector) instead of the canvas. Keys: Delete, Ctrl+Z, Ctrl+Shift+Z, Ctrl+C, Ctrl+V, Ctrl+S, space-drag to pan. The canvas is yours (SVG for connections, HTML cards for nodes, CSS transforms for pan and zoom); keep it smooth with 150 nodes and measure it.`,
  },
  team: {
    key: 'team', crate: 'team', title: 'the Team module: people, sign-in screens, chat, tasks, approvals, activity, settings', prefix: 'team', port: 4310,
    extraOwn: 'web/css/pages/settings.css (class prefix set-) for the Settings pages',
    extraPaths: 'campaign-hq/web/css/pages/settings.css',
    routes: '/login, /setup, /invite/:token, the Team tabs (Chat, Tasks, Approvals, Activity) and the Settings tabs Campaign, People, Appearance and Data (not Connections)',
    read: 'ARCHITECTURE.md ("Who is asking", approvals, tasks, notify, the endpoint table), crates/core/migrations/001_core.sql and 007_team_ai.sql, crates/core/README.md',
    brief: `Endpoints: people (GET /api/team/people exactly as ARCHITECTURE.md says, online from presence), invite a person (name, email, role; gives a one-time link to copy and send yourself; the app sends no email), change role, disable, remove, new link; my profile (name, title, colour, password, simple view); chat (rooms: general, direct messages, and a thread on any thing such as a flow, broadcast, event or donor, room thread:<type>:<id>; @mentions send a bell notice; edit and delete your own; replies; unread counts per room; live through team.chat.new; attachments through /api/files; a reusable thread panel other pages can open, exported from your page folder and documented); tasks (list and board, assign, due dates, priority, link to a thing, done); approvals (GET and decide exactly as ARCHITECTURE.md says; deciding queues the job named on the approval through hq_core::approvals); activity feed with filters; campaign settings (name, candidate name, office, state, district, election date, time zone, committee name, default donate form address, paid for by line, the disclosure line with its default, fundraising goal); appearance (light, dark or automatic, text size, simple view); data (export everything as CSV files in a zip with ExportData, download a backup copy of the database made with SQLite's backup API, the job list with failed jobs and Retry, sample data on or off and Clear through hq_demo). Pages: /login, /setup (first run: the owner account and the campaign basics in three friendly steps), /invite/:token (choose your name and password), Chat (rooms on the left, the thread on the right), Tasks, Approvals (the candidate's main screen: big cards with the preview, Approve and Decline with an optional note, nothing technical), Activity, and Settings Campaign, People, Appearance and Data.`,
  },
  schedule: {
    key: 'schedule', crate: 'schedule', title: "the Schedule module: the campaign calendar, synced both ways with the candidate's Google Calendar", prefix: 'sch', port: 4319,
    routes: 'the Schedule tabs (Calendar, Requests, Day sheet) and the Google Calendar card under Settings, Connections (the module file named in CONNECTIONS in registry.js)',
    read: "docs/research/google-calendar.md and docs/research/campaign-scheduling.md (all of both), crates/core/migrations/006_schedule.sql; for ideas only, how the Euclidean app does it in this repository (server/automation/calendar.js, server/automation/ical.js, server/integrations/google.js, renderer/js/modules/calendar.js): read only, rewrite in Rust and in our kit",
    brief: `Event types with colours and default lengths (seeded once from the research, editable); events with briefing fields (purpose, run of show, who will be there, talking points, the ask, attire, press, contacts on site, staff lead), travel time before and after, location with a map link, a fundraising goal tied to a ref code or form so the event shows money raised through that code during the event window, a call-time block tied to a call sheet, private events (details only for the candidate and admins); conflict and missing-travel-time warnings; scheduling requests (anyone can ask for time; the candidate or an admin approves or declines through hq_core::approvals; the requester gets a bell notice); quick add by typing ("Lunch with the teachers union Friday 1pm for 30 min at Luigi's"); reminders as bell notices; a printable day sheet with the day's events, briefings, drive times and contacts; an iCal feed of the campaign schedule at a secret address (/ical/<token>.ics; private events shown as Busy) and reading other calendars through their secret iCal address (the address itself in secrets, masked in the database); election-date presets the team adds in one click (filing and reporting deadlines, registration deadline, early voting, election day), entered by the team with a link to the official source, never invented. Google Calendar: an admin enters the Google OAuth client id and secret (the card shows the plain steps to create them and the redirect address), then Connect Google Calendar (offline access, PKCE, state, the narrowest scopes the research recommends); choose which calendars to show and which one new events go to; two-way sync per the research's recommended design (incremental sync with sync tokens and a full resync on 410; push notifications through events.watch when the public address is https, with channel renewal, else polling every 5 minutes; etags; our id in extendedProperties.private; sendUpdates=none and no attendees so nobody is ever emailed; deletions on either side removed on the other; read-only calendars marked; a token that stops working shows a plain message and Reconnect). GET /api/schedule/events and /api/schedule/today exactly as ARCHITECTURE.md says. Pages: Calendar (Day, Week, Month and Agenda; click or drag on empty time to add; drag to move; drag the bottom edge to resize; click to open the event sheet with its briefing; a large, simple Today view for the candidate), Requests, Day sheet, and the Google Calendar card. Tests use stand-in Google servers through http::endpoint("GOOGLE_API") and http::endpoint("GOOGLE_OAUTH").`,
  },
  ai: {
    key: 'ai', crate: 'ai', title: 'the AI module: Claude inside Campaign HQ, careful and on a budget', prefix: 'ai', port: 4320,
    routes: '/automations/answers and the Claude card under Settings, Connections (the module file named in CONNECTIONS in registry.js)',
    read: 'docs/research/stack-and-hosting.md (the AI and cost sections) if present, docs/research/compliance.md (bot disclosure) if present, crates/core/migrations/007_team_ai.sql, the Ai service in ARCHITECTURE.md',
    brief: `Load the claude-api skill (Skill tool) before writing the Anthropic client. An admin enters an Anthropic API key (secrets) with a Test button; model choices for the Fast and Smart tiers (defaults Fast = claude-haiku-5-5, Smart = claude-sonnet-5-5, editable in case names change); a monthly budget (setting ai.monthly_budget_cents, default $40) checked before every call, with usage and cost per feature recorded in ai_usage from the API's own token counts and a price table kept in one place in code (say where the prices came from), a bell notice at 80% and a stop at 100%; prompt caching for the long approved-answers prompt; the Ai service (state.services.set_ai) used by the flow ai node and others; an InboundHandler at priority 50 that, only when switched on (setting ai.dm_replies, default off), answers a supporter's DM using only the approved answers (kb_articles), says plainly when it does not know and hands the conversation to the team, never states a fact that is not in an approved answer, never asks for money unless an approved answer does, and records unanswered questions in kb_gaps; drafts through POST /api/ai/draft (broadcast text, a "Suggest a reply" for the inbox that a teammate edits before sending, an approved answer from a gap, a flow from a plain description returned as flow graph JSON); a weekly summary for the candidate in plain words written from numbers the app computes, never invented; GET /api/ai/status exactly as ARCHITECTURE.md says. Pages: AI and answers (approved answers list and editor with tags and on or off; questions the assistant could not answer with "Write an answer"; an "Ask as a supporter" test box showing the reply and which answers it used; the DM replies switch with a clear explanation) and the Claude card (key, models, budget, a usage chart by day and feature). Tests use a stand-in Anthropic server through http::endpoint("ANTHROPIC_API"); prove the budget stop works and that a question outside the approved answers is handed off.`,
  },
  home: {
    key: 'home', crate: 'home', title: 'Home, search, the bell and the welcome tour', prefix: 'home', port: 4321,
    routes: '/ (Home) and /welcome (the guided tour)',
    read: 'docs/UI-KIT.md, the Home demo screen of the chosen design take (campaign-hq/design-lab/DECISION.md says which), every module README in crates/*/README.md (what each area exposes), docs/research/design-liquid-glass.md (scroll-driven animation) if present',
    brief: `Endpoints: GET /api/home/overview (one reply with everything Home shows, computed with direct SQL over the tables: raised today and this month versus last month, donors, average gift, monthly recurring, money in the bank from the finance tables, the active goal with pace, raised per day for 7, 30 and 90 days, top ref codes, latest gifts (names only with ViewDonors), what needs this person (approvals for them, unassigned conversations, tasks due), today's schedule and the next event, inbox numbers, automation share, recent activity); GET /api/home/search?q= (people, donors with ViewDonors, events, flows, tasks and the app's own pages, grouped); the bell (list, unread count, mark read, mark all read over the core notifications tables). Pages: Home (a large title greeting by time of day, the plain numbers with sparklines, raised per day with the goal pace line and a range switch, the goal, where the money came from, latest gifts, "Needs you" with working Approve buttons, Today, the inbox summary; the candidate's simple view shows fewer, larger things; updates live as gifts and messages arrive), a search sheet opened from the top bar and with Ctrl+K, the bell panel (wire it into the shell's bell through the kit's documented hook; if the kit has no hook, add one minimal export and note it), and /welcome: a guided tour built like Apple's product pages: as you scroll, a phone and a laptop frame stay in place while the content inside them changes and slides beneath their glass (the money, the inbox, an automation, the schedule), one plain sentence per step, made with CSS scroll-driven animations (animation-timeline view() and scroll()) with an IntersectionObserver fallback, respecting reduced motion, ending with buttons into the app. Make it beautiful and fast.`,
  },
  demo: {
    key: 'demo', crate: 'demo', title: 'the shared sample data (hq-demo)', prefix: 'demo', port: 4322,
    routes: '',
    read: 'every crates/*/README.md (what good sample data looks like for each area), crates/core/migrations/*.sql and every module migration',
    brief: `Fill crates/demo so every screen looks like a real, busy state senate campaign on first run, and clear() removes all of it. Deterministic (a fixed random seed), dates relative to today, the campaign "Jane Doe for State Senate" in Connecticut's 12th district, election day on the next first Tuesday after the first Monday of November. ActBlue: about 18 months of history, about 4,000 gifts from about 1,300 donors with a realistic size spread and spikes after events and deadlines, recurring pledges with some cancelled, a few refunds, ref codes across channels (ig_bio, ig_dm_donate, fb_post_*, email_*, sms_*, door_qr, event_*), several forms and an A/B test, obviously made-up names and addresses from a small built-in list of common first and last names and street names (never real people). Finance: accounts, categories, a year of spending with vendors, budgets, a candidate loan, reporting periods. Messaging: a simulator Instagram channel and a simulator Messenger channel, about 400 contacts with tags and fields, about 1,500 messages across conversations (some open, some assigned), 8 live flows from the templates with runs and flow_events consistent with the messages, 3 broadcasts with recipient records, 2 sequences, growth tools including a comment-to-DM and a QR code, approved answers. Schedule: past events and the next six weeks of every type with briefings. Team: chat history, tasks, pending approvals (a broadcast, a schedule request), activity. Turn campaign.sample_data on. Seeding takes under 10 seconds. An API test seeds, then calls every list endpoint of every module and checks nothing is empty, and checks clear() leaves the tables empty. The e2e script opens every route in registry.js with sample data at 1440 px and fails on console errors or empty states that should have data.`,
  },
}

const LANES = {
  a: [[M.actblue, M.fundraising], [M.finance]],
  b: [[M.channels, M.inbox], [M.flows, M.broadcasts], [M.builder]],
  c: [[M.team, M.schedule], [M.ai]],
}

function buildPrompt(m) {
  const own = m.own || `crates/${m.crate}/ (package hq-${m.crate}; a stub is there)` + (m.routes ? `, the page files that web/js/pages/registry.js names for these routes: ${m.routes}, and web/css/pages/${m.key}.css (class prefix ${m.prefix}-; load it from your pages with useCss)` : '') + (m.extraOwn ? ', ' + m.extraOwn : '') + `, tests/e2e/${m.key}.mjs and crates/${m.crate}/README.md`
  return `${CONTEXT}

# Your job: ${m.title}

You own: ${own}. Everything else belongs to someone else: if you need something from core or another module, build it inside your own crate or page folder and list it under needs_from_others.

Read first: ${m.read}

What it must do:
${m.brief}

Order of work:
1. The Rust side (skip if your job has no crate of its own): tables are already in crates/core/migrations (read the ones for your area; add a module migration only for something genuinely missing). Routes with permission checks, jobs, services, plain-English errors, audit lines and live events. Unit tests and API tests through hq_devkit::test. Keep cargo test for your package green as you go.${m.routes ? `
2. Before writing any page, wait for the UI kit: until the file ${ROOT}/.build/kit-ready exists (check every 5 minutes with "sleep 285", up to 5 hours; meanwhile keep strengthening the Rust side and its tests). Then read web/js/ui/index.js, web/js/main.js, web/js/pages/registry.js and the kit gallery under web/dev/ to see how pages are meant to be built.
3. The screens: every route above, real data from your API, empty states that say what to do next, skeletons while loading, live updates through useApi's live option, 1440, 834 and 390 px wide with nothing clipped or overflowing, the candidate's simple view where ARCHITECTURE.md says so, every control doing something, plain words a candidate who is not tech-savvy understands.` : ''}
4. Sample data: whatever your dev runs need goes in examples/dev.rs or your tests, NOT in crates/demo (unless your job is crates/demo). In your README, describe what convincing sample data for your area looks like.
5. Test it for real: run "export CARGO_TARGET_DIR=${TARGET}; HQ_PORT=${m.port} HQ_DEMO=1 cargo run -p hq-${m.crate} --example dev" in the background and sign in through http://localhost:${m.port}/dev/login?as=owner. Write tests/e2e/${m.key}.mjs (Playwright; base address from the HQ_E2E_URL environment variable, default http://localhost:${m.port}; it signs in through /dev/login)${m.routes ? `: open every page you built at 1440 and 390 px wide, fail on any console error or failed request, exercise the main actions (create, edit, delete, filters, sheets, live updates), check that a viewer cannot see donor details where that applies, and save screenshots to tests/e2e/shots/${m.key}/. Look at every screenshot with the Read tool and fix what looks wrong, cramped or unfinished; iterate until you would show it to the founders` : ': call your endpoints through the running server the way other modules and screens will'}. Stop the server when you are done.
6. Write or update the README: what it does, endpoints, jobs, settings and secrets, sample data, and what is not done.

Return the summary.`
}

function reviewPrompt(m, built) {
  return `${CONTEXT}

# Your job: an independent review of ${m.title} (you did not build it)

The builder's report: ${JSON.stringify(built)}
Its files: crates/${m.crate}/${m.extraPaths ? ', ' + m.extraPaths.replace(/campaign-hq\//g, '') : ''}${m.routes ? ', the page files registry.js names for ' + m.routes + ', web/css/pages/' + m.key + '.css' : ''}, tests/e2e/${m.key}.mjs.
Do not edit them. You may write throwaway tests and scripts in your scratchpad, run cargo test, and run the dev server on port ${m.port + 100} (stop it when you are done).

Check, with evidence:
1. Security: every route checks sign-in and the right permission (try each as signed out, viewer and staff); a viewer never receives donor names, emails, addresses, phones or employers; SQL is parameterised (try to inject through every filter, sort and search parameter); outside text is never rendered as HTML; webhooks verify signatures before parsing; secrets never appear in replies, logs or events; uploads are limited in size and type.
2. Correctness against ARCHITECTURE.md and the research it was built from: the exact endpoint shapes others rely on, money in integer cents, time zones and day boundaries, jobs and webhooks safe to run twice, plain-English errors, edge cases (no data, huge numbers, odd characters, a deleted thing referenced elsewhere). Anything the code claims about ActBlue, Meta or Google that the research marks [UNSURE] and the code depends on.${m.routes ? `
3. The screens: open every page at 1440, 834 and 390 px; click every control and list any that does nothing; look for overflow, clipped text, contrast under WCAG AA, console errors, words that would confuse a non-technical candidate, anything that does not match the UI kit or looks unfinished.` : ''}
4. Run its tests and its e2e script twice; report failures and flakes.

Report real problems only, each with a concrete failing input and a fix. No style nitpicks.`
}

function fixPrompt(m, review) {
  const findings = review ? { findings: review.findings, dead_controls: review.dead_controls || [] } : { findings: [], note: 'the reviewer did not finish: review the riskiest parts yourself' }
  const paths = `campaign-hq/crates/${m.crate} campaign-hq/tests/e2e/${m.key}.mjs campaign-hq/Cargo.lock` + (m.routes ? ` campaign-hq/web/css/pages/${m.key}.css campaign-hq/web/js/pages` : '') + (m.extraPaths ? ' ' + m.extraPaths : '')
  return `${CONTEXT}

# Your job: fix ${m.title} after an independent review, then save it

Its files: crates/${m.crate}/${m.routes ? ', the page files registry.js names for ' + m.routes + ', web/css/pages/' + m.key + '.css' : ''}${m.extraPaths ? ', ' + m.extraPaths.replace(/campaign-hq\//g, '') : ''}, tests/e2e/${m.key}.mjs.
The review: ${JSON.stringify(findings)}

For each finding: confirm it is real, then fix it with a test that would have caught it; or say why it is wrong and leave the code alone. Then: its cargo tests green twice, its e2e script green, screenshots looked at, README updated.

${saveSteps(paths, m.title)}
When adding campaign-hq/web/js/pages, add only the page files of this module: list them explicitly instead of the folder if other builders' page files are there.

Return what you fixed, what you rejected and why, the test results and the commit id.`
}

const reviewedStages = [
  (m) => agent(buildPrompt(m), { label: 'build:' + m.key, phase: 'Build', schema: BUILT, model: 'opus', effort: 'high' }),
  (b, m) => (b ? agent(reviewPrompt(m, b), { label: 'review:' + m.key, phase: 'Review', schema: FINDINGS, model: 'opus', effort: 'high' }).then((rv) => ({ b, rv }), () => ({ b, rv: null })) : null),
  (x, m) => (x ? agent(fixPrompt(m, x.rv), { label: 'fix:' + m.key, phase: 'Fix', schema: FIXED, model: 'opus', effort: 'high' })
    .then((fx) => ({ key: m.key, built: x.b && x.b.summary, not_done: x.b && x.b.not_done, needs: x.b && x.b.needs_from_others, findings: x.rv ? x.rv.findings.length : null, fixed: fx })) : { key: m.key, error: 'the build step failed' }),
]
function saveTail(m) {
  const paths = `campaign-hq/crates/${m.crate} campaign-hq/tests/e2e/${m.key}.mjs campaign-hq/Cargo.lock` + (m.routes ? ` campaign-hq/web/css/pages/${m.key}.css` : '') + (m.extraPaths ? ' ' + m.extraPaths : '')
  return `

Before you return the summary:
7. Review your own work the way a demanding outside reviewer would, because nobody else will review it: every route checked for sign-in and the right permission (try each signed out and as a viewer), donor details never sent to a viewer, SQL parameterised (try to inject through filters, sorting and search), outside text never rendered as HTML, webhooks verified before parsing, secrets never in replies, logs or events, every control on your pages working at 1440 and 390 px, no console errors. Fix what you find and add a test for it.
8. ${saveSteps(paths, m.title)}
   Also add the page files you created under campaign-hq/web/js/pages, listed one by one (never the whole folder).`
}
const stages = role === 'overnight'
  ? [(m) => agent(buildPrompt(m) + saveTail(m), { label: 'build:' + m.key, phase: 'Build', schema: BUILT, model: 'opus', effort: 'high' })
      .then((b) => ({ key: m.key, built: b && b.summary, tests: b && b.tests, not_done: b && b.not_done, needs: b && b.needs_from_others }), () => ({ key: m.key, error: 'the build step failed' }))]
  : reviewedStages

// ---------------------------------------------------------------- the UI kit
if (role === 'kit') {
  const f = await waitFor(
    `the foundation run is finished: in ${FOUNDATION_JOURNAL}, the agent labelled "fix-kernel" is finished. If no agent labelled "fix-kernel" has started, the run is finished once the agents labelled "review:security" and "review:contract" are both finished and 15 minutes have passed with nothing new starting. ${JOURNAL_HOW}`,
    `(1) In ${ROOT} run "export CARGO_TARGET_DIR=${TARGET}; cargo build --workspace && cargo test -p hq-core" and note the one-line result. (2) Create the folder ${ROOT}/.build and the file ${ROOT}/.build/foundation-ready containing that result. (3) ${saveSteps('campaign-hq/Cargo.toml campaign-hq/Cargo.lock campaign-hq/crates campaign-hq/web campaign-hq/ARCHITECTURE.md campaign-hq/.gitignore campaign-hq/docs', 'engine kernel, dev kit, server and web plumbing')} Then return ready=true.`,
    9, 'foundation')
  if (!f) return { role, error: 'the foundation never finished' }
  await waitFor(`all three design takes are finished: in each of these journals the named agent is finished: ${DESIGN_JOURNALS.join('; ')}. ${JOURNAL_HOW} A take whose build agent failed or stopped counts as finished.`, null, 6, 'design')

  const judge = (lens, file) => agent(`${CONTEXT}

# Your job: judge three competing design takes for the app's UI kit

Three designers built takes in campaign-hq/design-lab/<name>/ (cupertino, rooms, homescreen), each with NOTES.md (the plan and what changed), CRITIQUE.md (an independent review), screenshots in shots/ and a runnable demo (serve one with "python3 -m http.server <port> --directory campaign-hq/design-lab/<name>", using ports 4721 to 4723). Your lens: ${lens}
Look at every screenshot, run each demo at 390, 834 and 1440 px and click around. Score each take from 1 to 10 on: looks like a real, finished Apple app; clarity for a candidate who is not tech-savvy; polish; follows the founders' brief in docs/UI-KIT.md (pastel, rounded, glass on the navigation layer only, no decorative gradients, every control works); distinctiveness; how well it will scale to about 40 screens (tables, forms, charts, a flow builder canvas, a calendar). Pick a winner and list the specific things from the other takes worth grafting onto it. Write your verdict to campaign-hq/design-lab/${file}. Return the scores, the winner and the grafts.`, { label: 'judge:' + file, phase: 'Build', model: 'opus', effort: 'high', schema: { type: 'object', properties: { winner: { type: 'string' }, scores: { type: 'object' }, grafts: { type: 'array', items: { type: 'string' } }, reasons: { type: 'string' } }, required: ['winner', 'grafts', 'reasons'] } })
  const verdicts = (await parallel([
    () => judge("an Apple design director who has shipped iOS 26: craft, Liquid Glass used correctly, typography, spacing, motion, how native it feels", 'JUDGE-apple.md'),
    () => judge("the candidate (not tech-savvy, on a laptop set up over TeamViewer and on an iPhone) and the two founders who asked for it: can she find the money, her schedule and what needs her in five seconds, is anything confusing, would the founders be proud to show it", 'JUDGE-people.md'),
  ])).filter(Boolean)

  const kit = await agent(`${CONTEXT}

# Your job: turn the winning design take into the real UI kit of the app

The judges' verdicts: ${JSON.stringify(verdicts)}
If they disagree, decide (the candidate's clarity breaks ties) and write the decision, the reasons and the grafts you took to campaign-hq/design-lab/DECISION.md.

Load the design skill first (Skill tool, frontend-design:frontend-design) and keep one coherent visual language. Then build, in campaign-hq/web/, owning: css/tokens.css (every token named in docs/UI-KIT.md, light and dark), css/kit.css, js/ui/index.js and the files it re-exports, js/lib/icons.js, js/lib/charts.js, icons/, dev/kit.html and dev/kit.js, tests/e2e/kit.mjs, docs/design/:
- EVERY component and chart in docs/UI-KIT.md with exactly those names and props (not only the demo subset), with rest, hover, pressed, focus, disabled and loading states, keyboard support and ARIA. Charts are SVG, coloured from the tokens, with tooltips and keyboard focus, and handle empty data, one point, negatives and huge numbers.
- js/lib/icons.js: Lucide path data (ISC licence; fetch SVGs from raw.githubusercontent.com/lucide-icons/lucide/main/icons/<name>.svg with curl) for every icon named in UI-KIT.md plus about 60 more that a campaign app will need; a licence note in the file.
- AppShell, Toaster, toast, confirm and prompt wired to web/js/main.js and web/js/pages/registry.js as they are (read both first; if main.js uses something differently from UI-KIT.md, follow main.js and note it in UI-KIT.md; you may adjust main.js where the shell needs it). The shell shows every area and tab the person may see, the phone tab bar, the simple view, the "Sample data" pill, the live connection state from live.js, the bell and search buttons (with a documented hook that the Home builder will connect), who is online; a route whose page file does not exist yet shows a calm "This part is being built" panel, not an error.
- The large title that collapses into the glass top bar on scroll, with content passing beneath the glass; reduced motion and reduced transparency; the candidate's larger text size.
- App icons drawn by you as SVG and rendered to PNG with Playwright: icons/icon-192.png, icon-512.png, maskable-512.png, apple-touch-icon.png (180) and favicon.svg.
- dev/kit.html: a gallery of every component with its states and every chart with sample data, in light and dark.
- tests/e2e/kit.mjs: opens the gallery and the shell (with the dev server of any module, or a static server on port 4724 if pages need no API) at 1440, 834 and 390 px, fails on console errors, checks every export named in UI-KIT.md exists, and saves screenshots to tests/e2e/shots/kit/. Look at the screenshots and iterate until it looks like a finished Apple app.
- Update docs/UI-KIT.md wherever the real kit differs, so page builders can trust it, and add a short "How to build a page" section with one complete example page.
- Up to 6 screenshots of the result as JPEG under 250 KB each in campaign-hq/docs/design/, plus 2 of each runner-up take.
- If the claude-artifacts tools are available (ToolSearch "claude-artifacts"), read its guide topic "pages" and publish a private page comparing the three takes with their screenshots and the decision; put the link in DECISION.md.

Return the summary.`, { label: 'kit:build', phase: 'Build', schema: BUILT, model: 'opus', effort: 'high' })

  const kitReview = kit ? await agent(`${CONTEXT}

# Your job: an independent review of the UI kit (you did not build it)

The builder's report: ${JSON.stringify(kit)}
Files: campaign-hq/web/css/tokens.css, web/css/kit.css, web/js/ui/, web/js/lib/icons.js, web/js/lib/charts.js, web/js/main.js, web/dev/kit.html, docs/UI-KIT.md. Do not edit them; use your scratchpad and a static server on port 4725.
Check with evidence: every component and chart named in docs/UI-KIT.md exists with those props and renders without errors (script it in the browser); every state; keyboard and focus; WCAG AA contrast in light and dark for every text style on its real background; 390, 834 and 1440 px with no overflow and 44 px touch targets on phones; reduced motion and reduced transparency; scrolling stays smooth with the glass layers (measure frames); the shell with every area and tab of registry.js, the simple view and the phone tab bar; charts with empty, single, negative and huge data; anything that is not in the founders' brief (decorative gradients, glow, all-caps labels, monospace numbers, glass on content); console errors. Report real problems with fixes.`, { label: 'kit:review', phase: 'Review', schema: FINDINGS, model: 'opus', effort: 'high' }) : null

  const kitFix = kit ? await agent(`${CONTEXT}

# Your job: fix the UI kit after an independent review, then mark it ready

Files: campaign-hq/web/css/tokens.css, web/css/kit.css, web/js/ui/, web/js/lib/icons.js, web/js/lib/charts.js, web/js/main.js, web/dev/, web/icons/, tests/e2e/kit.mjs, docs/UI-KIT.md, docs/design/, design-lab/DECISION.md.
The review: ${JSON.stringify(kitReview ? { findings: kitReview.findings, dead_controls: kitReview.dead_controls || [] } : { findings: [], note: 'the reviewer did not finish: check the riskiest parts yourself' })}
Fix every real finding (or say why it is wrong). Run tests/e2e/kit.mjs green and look at the screenshots.

${saveSteps('campaign-hq/web/css campaign-hq/web/js/ui campaign-hq/web/js/lib campaign-hq/web/js/main.js campaign-hq/web/dev campaign-hq/web/icons campaign-hq/web/index.html campaign-hq/web/manifest.webmanifest campaign-hq/tests/e2e/kit.mjs campaign-hq/docs/UI-KIT.md campaign-hq/docs/design campaign-hq/design-lab', 'the UI kit (the chosen design take, every component and chart)')}

Only after saving, create the file ${ROOT}/.build/kit-ready containing one line: the winning take and the commit id. Page builders are waiting for that file.

Return what you fixed, the test results and the commit id.`, { label: 'kit:fix', phase: 'Fix', schema: FIXED, model: 'opus', effort: 'high' }) : null

  if (!kitFix) {
    await agent(`The UI kit step of the Campaign HQ build did not finish cleanly. Look at campaign-hq/web/js/ui/index.js and campaign-hq/web/css/kit.css. If they exist and the kit gallery campaign-hq/web/dev/kit.html loads without console errors, save them (${saveSteps('campaign-hq/web campaign-hq/docs campaign-hq/design-lab campaign-hq/tests', 'the UI kit')}) and create ${ROOT}/.build/kit-ready with a note saying it was not reviewed. Otherwise write what is missing to ${ROOT}/.build/kit-problem.md and do not create kit-ready.`, { label: 'kit:fallback', phase: 'Finish', model: 'opus', effort: 'medium' })
  }
  return { role, verdicts, kit: kit && kit.summary, review: kitReview && kitReview.verdict, fix: kitFix }
}

// ---------------------------------------------------------------- feature lanes
if (role === 'lane') {
  const ok = await waitFor(`the file ${ROOT}/.build/foundation-ready exists.`, null, 12, 'foundation')
  if (!ok) return { role, lane, error: 'gave up waiting for the foundation' }
  const results = []
  for (const wave of LANES[lane]) {
    const r = await pipeline(wave, ...stages)
    results.push(...r.filter(Boolean))
    log('lane ' + lane + ': ' + wave.map((m) => m.key).join(' and ') + ' done')
  }
  const done = await agent(`${CONTEXT}

# Your job: close lane ${lane.toUpperCase()} of the build

These modules were built, reviewed and fixed: ${JSON.stringify(results)}
1. Run cargo test for each of their packages (${LANES[lane].flat().map((m) => 'hq-' + m.crate).join(', ')}) and note the counts.
2. ${saveSteps(LANES[lane].flat().map((m) => `campaign-hq/crates/${m.crate} campaign-hq/tests/e2e/${m.key}.mjs` + (m.routes ? ` campaign-hq/web/css/pages/${m.key}.css` : '') + (m.extraPaths ? ' ' + m.extraPaths : '')).join(' '), 'lane ' + lane.toUpperCase() + ' modules, final pass')}
   Also add the page files of these modules under campaign-hq/web/js/pages (list them explicitly).
3. Create the file ${ROOT}/.build/lane-${lane}-done with one line per module: its test counts and anything not done. The final integration step is waiting for that file.
Return the per-module status.`, { label: 'lane-' + lane + ':close', phase: 'Finish', model: 'opus', effort: 'medium', schema: { type: 'object', properties: { status: { type: 'array', items: { type: 'string' } } }, required: ['status'] } })
  return { role, lane, results, done }
}

// ---------------------------------------------------------------- integration and hand-off
async function finishSteps() {
  const w1 = (await pipeline([M.home, M.demo], ...stages)).filter(Boolean)

  const integ = await agent(`${CONTEXT}

# Your job: make every module one working program and prove the whole thing works

Every module is built (read each crates/*/README.md and the .build/lane-*-done notes). From now on you may edit any file under campaign-hq/, carefully and minimally, keeping each module's tests green; record every cross-module change in campaign-hq/docs/INTEGRATION.md.
1. crates/server mounts every module (fix anything missing); "export CARGO_TARGET_DIR=${TARGET}; cargo build --workspace && cargo test --workspace" green.
2. Run the full server with sample data on port 4300 (find how the server seeds sample data in crates/server; add a --demo flag if there is none) and run every tests/e2e/*.mjs against it with HQ_E2E_URL=http://localhost:4300.
3. Write tests/e2e/all.mjs: runs every script, plus a crawl that visits every route in registry.js signed in as owner, staff, candidate and viewer at 1440 and 390 px and fails on console errors, failed requests, horizontal overflow and pages the role should not see.
4. Prove the connected stories across two browser sessions: a gift through the ActBlue webhook shows on Home and Fundraising live; a simulator comment of VOLUNTEER on the sample post gets the private-reply DM, the quick reply is tapped, an email is captured, a tag is added, the donate button gives a tracked link, and a matching ActBlue webhook gift is attributed to that person, the flow and the ref code and shows in the flow's numbers and on Insights; a schedule request is approved by the candidate in one browser and disappears in the other; a broadcast waits for approval and sends only inside the window.
5. Fix every break you find. ${saveSteps('campaign-hq', 'every module working together')}
Return what you fixed and the full test results.`, { label: 'integrate', phase: 'Finish', schema: FIXED, model: 'opus', effort: 'high' })

  const audits = (await parallel([
    () => agent(`${CONTEXT}

# Your job: a security audit of the whole app before it holds real donor data on the internet

Do not edit source files; use your scratchpad, run the server with sample data on port 4401. Inventory every route (read the code; script it) and call each one signed out, as a viewer, as staff and as the candidate; check webhooks (Meta signature, ActBlue basic auth), OAuth flows (state, PKCE, redirect handling), secrets at rest and in every reply, log line and event, the Content-Security-Policy and other headers, XSS through message text, names, CSV cells, flow text and calendar entries, SSRF through webhook action addresses, iCal addresses and anything else a person types, uploads, the data deletion callback, rate limits on sign-in and webhooks, session handling, the backup and export downloads, and anything one signed-out request could do to slow the server down. Report real problems with proof and fixes.`, { label: 'audit:security', phase: 'Review', schema: FINDINGS, model: 'opus', effort: 'xhigh' }),
    () => agent(`${CONTEXT}

# Your job: a product and design audit of the whole app, as the founders and the candidate will see it

Do not edit source files; run the server with sample data on port 4402. Open every page (registry.js) at 1440, 834 and 390 px in light and dark and in the candidate's simple view; take screenshots and look at them. Report: dead controls; anything unfinished, inconsistent with the UI kit, cramped, clipped or slow; words a non-technical candidate would not understand; contrast under WCAG AA; what the founders asked for that is missing or weak (the founders' brief is in docs/UI-KIT.md: an iPhone-like app, pastel, rounded, Liquid Glass, Apple-style scroll motion, everything clickable; a full ActBlue mirror with charts and ref-code tracking; a ManyChat alternative with what its users love (docs/research/manychat-reviews.md and manychat-community.md); a full financial dashboard; a schedule linked with the candidate's Google Calendar; fully interactive between everyone on the team); performance (time to show Home with sample data, the inbox with 400 contacts, the flow builder with 150 nodes); and anything Meta's reviewers would object to (docs/research/meta-app-review.md). Rank by what matters most to the people using it, with concrete fixes.`, { label: 'audit:product', phase: 'Review', schema: FINDINGS, model: 'opus', effort: 'high' }),
  ])).filter(Boolean)

  const fixAll = await agent(`${CONTEXT}

# Your job: fix everything the two whole-app audits found

You may edit any file under campaign-hq/ (keep each module's tests and tests/e2e/all.mjs green; note cross-module changes in docs/INTEGRATION.md).
The audits: ${JSON.stringify(audits.map((a) => ({ verdict: a.verdict, findings: a.findings, dead_controls: a.dead_controls || [] })))}
Fix every critical, high and medium finding and the cheap low ones; say why for any you reject. Then run cargo test --workspace and tests/e2e/all.mjs against a fresh server with sample data and look at the screenshots of the pages you changed.
${saveSteps('campaign-hq', 'fixes from the security and product audits')}
Return what you fixed, what you rejected and the test results.`, { label: 'fix:audits', phase: 'Fix', schema: FIXED, model: 'opus', effort: 'high' })

  const [metaKit, deploy] = await parallel([
    () => agent(`${CONTEXT}

# Your job: get the founder's Meta app review ready so submitting is copy and paste

The founder has a verified Meta business account and will sign in and do the clicks himself; nothing is submitted for him. Read docs/research/meta-app-review.md and docs/research/meta-messaging-api.md and check anything uncertain on developers.facebook.com with the page reader. You may edit crates/channels, crates/server and the Meta card page, plus docs/meta-app-review/.
Produce:
1. docs/meta-app-review/README.md: the complete step-by-step path with today's screen names (create the app and pick the use cases, add Instagram and Messenger, webhooks, roles and test accounts, the app settings to fill, Standard versus Advanced Access and what works with each while waiting (what the founders can test with their own accounts before approval), business verification, the review submission, timelines, what to do after a rejection).
2. docs/meta-app-review/submission.md: for each permission requested, the use-case description, the reviewer's step-by-step instructions and the screencast notes, truthful to exactly what the app does (keyword and comment flows, the team inbox, broadcasts only inside the messaging window, opt-out, human handoff, data deletion).
3. docs/meta-app-review/screencast.md: the shot list and narration, and tests/e2e/meta-screencast.mjs, which records the in-app part as a video with Playwright's recordVideo (connecting, building a comment-to-DM flow, the inbox, opt-out, data deletion) so the founder only adds the part filmed on a phone.
4. Legal pages served by the app at /legal/privacy, /legal/terms and /legal/data-deletion, filled from the campaign settings (committee name, contact email, mailing address), in plain English, truthful about exactly what the app stores and why, how long, who sees it and how to delete it; admins see a "Have your lawyer review this" note in Settings.
5. In the app, on the Meta card: a "Getting approved" checklist with copy buttons for every text and the exact addresses to paste (privacy policy, terms, data deletion callback, deauthorize callback, webhook, OAuth redirect), each marked done when the app can tell.
6. A 1024 x 1024 app icon PNG for Meta in docs/meta-app-review/assets/.
Run the screencast script once and check the video. ${saveSteps('campaign-hq/docs/meta-app-review campaign-hq/crates/channels campaign-hq/crates/server campaign-hq/web campaign-hq/tests/e2e/meta-screencast.mjs', 'Meta app review kit, legal pages and the Getting approved checklist')}
Return the summary.`, { label: 'meta-review-kit', phase: 'Finish', schema: BUILT, model: 'opus', effort: 'high' }),
    () => agent(`${CONTEXT}

# Your job: make it easy for the founders to run Campaign HQ for real

Read docs/research/stack-and-hosting.md. You own campaign-hq/deploy/, campaign-hq/README.md, campaign-hq/Start Campaign HQ.bat, campaign-hq/.gitattributes and, as the one file outside campaign-hq/, .github/workflows/campaign-hq.yml.
1. deploy/Dockerfile (multi-stage, small, runs as a non-root user, the data folder as a volume), deploy/fly.toml.example with deploy/FLY.md, deploy/VPS.md (a systemd unit, Caddy for HTTPS, Litestream backups to object storage), deploy/HOME-PC.md (Cloudflare Tunnel), each a short numbered list in plain English following the research's recommendation and prices.
2. .github/workflows/campaign-hq.yml: on pushes that touch campaign-hq/, build and test on Linux and build release binaries for Windows, macOS and Linux as downloadable artifacts.
3. "Start Campaign HQ.bat" in campaign-hq/ (Windows line endings: add a .gitattributes rule "*.bat -text" and write the file with CRLF) that starts the server from the downloaded binary and opens the browser.
4. campaign-hq/README.md for the founders, in plain English: what it is and the four pillars; how to get it running (hosted recommended, with the monthly cost); how to set it up on the candidate's computer over TeamViewer (open the address in Edge or Chrome, Install as an app, sign in with the one-time link, turn on the simple view); how to connect ActBlue, Meta (pointing to docs/meta-app-review/), Google Calendar and Claude, each a short numbered list pointing to the in-app cards; what it costs each month; where the research lives.
5. Build the Docker image if docker is available, else check the Dockerfile carefully and say so; try a Windows build here if mingw-w64 installs with apt (target x86_64-pc-windows-gnu), else leave it to the workflow and say so.
${saveSteps('campaign-hq/deploy campaign-hq/README.md "campaign-hq/Start Campaign HQ.bat" campaign-hq/.gitattributes .github/workflows/campaign-hq.yml', 'deployment recipes, Windows launcher and the founders\' guide')}
Return the summary.`, { label: 'deploy-docs', phase: 'Finish', schema: BUILT, model: 'opus', effort: 'high' }),
  ])

  const final = await agent(`${CONTEXT}

# Your job: the final check and the hand-off to the founders

1. "export CARGO_TARGET_DIR=${TARGET}; cargo build --workspace --release && cargo test --workspace". Run tests/e2e/all.mjs against the release server with sample data.
2. Screenshots of Home, Fundraising, Finance, Inbox, the flow builder, Schedule and the welcome tour at 1440 and 390 px as JPEG under 250 KB each in campaign-hq/docs/design/final/.
3. Make ARCHITECTURE.md and docs/UI-KIT.md true to the code. Write campaign-hq/docs/STATUS.md: what works, how each part was tested, what could not be tested here and why (real Meta, ActBlue, Google and Claude calls need the founders' accounts), known gaps, and the next steps in order.
4. ${saveSteps('campaign-hq', 'final check and status')}
Return a short summary for the founders: what they can do today, what needs their accounts, and the next steps.`, { label: 'final', phase: 'Finish', model: 'opus', effort: 'high', schema: { type: 'object', properties: { summary: { type: 'string' }, tests: { type: 'string' }, next_steps: { type: 'array', items: { type: 'string' } } }, required: ['summary', 'tests', 'next_steps'] } })

  return { role, modules: w1, integrate: integ, audits: audits.map((a) => ({ verdict: a.verdict, count: a.findings.length })), fixes: fixAll, metaKit: metaKit && metaKit.summary, deploy: deploy && deploy.summary, final }
}


const POLISH = {
  money: 'actblue, fundraising, finance, home, demo',
  people: 'team, schedule, ai, settings pages',
  messaging: 'channels, inbox, flows (and the flow builder), broadcasts, growth, the phone simulator',
}

async function restAudit() {
  const audits = (await parallel([
    () => agent(`${CONTEXT}

# Your job: a security audit of the whole app before it holds real donor data on the internet

Do not edit source files; use your scratchpad, run the server with sample data on port 4401. Inventory every route (read the code; script it) and call each one signed out, as a viewer, as staff and as the candidate; check webhooks (Meta signature, ActBlue basic auth), OAuth flows (state, PKCE, redirect handling), secrets at rest and in every reply, log line and event, the Content-Security-Policy and other headers, XSS through message text, names, CSV cells, flow text and calendar entries, SSRF through webhook action addresses, iCal addresses and anything else a person types, uploads, the data deletion callback, rate limits on sign-in and webhooks, session handling, the backup and export downloads, and anything one signed-out request could do to slow the server down. Report real problems with proof and fixes.`, { label: 'audit:security', phase: 'Review', schema: FINDINGS, model: 'opus', effort: 'xhigh' }),
    () => agent(`${CONTEXT}

# Your job: a product and design audit of the whole app, as the founders and the candidate will see it

Do not edit source files; run the server with sample data on port 4402. Open every page (registry.js) at 1440, 834 and 390 px in light and dark and in the candidate's simple view; take screenshots and look at them. Report: dead controls; anything unfinished, inconsistent with the UI kit, cramped, clipped or slow; words a non-technical candidate would not understand; contrast under WCAG AA; what the founders asked for that is missing or weak (the founders' brief is in docs/UI-KIT.md: an iPhone-like app, pastel, rounded, Liquid Glass, Apple-style scroll motion, everything clickable; a full ActBlue mirror with charts and ref-code tracking; a ManyChat alternative with what its users love (docs/research/manychat-reviews.md and manychat-community.md); a full financial dashboard; a schedule linked with the candidate's Google Calendar; fully interactive between everyone on the team); performance (time to show Home with sample data, the inbox with 400 contacts, the flow builder with 150 nodes); and anything Meta's reviewers would object to (docs/research/meta-app-review.md). Rank by what matters most to the people using it, with concrete fixes.`, { label: 'audit:product', phase: 'Review', schema: FINDINGS, model: 'opus', effort: 'high' }),
  ])).filter(Boolean)

  const fixAll = await agent(`${CONTEXT}

# Your job: fix everything the two whole-app audits found

You may edit any file under campaign-hq/ (keep each module's tests and tests/e2e/all.mjs green; note cross-module changes in docs/INTEGRATION.md).
The audits: ${JSON.stringify(audits.map((a) => ({ verdict: a.verdict, findings: a.findings, dead_controls: a.dead_controls || [] })))}
Fix every critical, high and medium finding and the cheap low ones; say why for any you reject. Then run cargo test --workspace and tests/e2e/all.mjs against a fresh server with sample data and look at the screenshots of the pages you changed.
${saveSteps('campaign-hq', 'fixes from the security and product audits')}
Return what you fixed, what you rejected and the test results.`, { label: 'fix:audits', phase: 'Fix', schema: FIXED, model: 'opus', effort: 'high' })

  const final = await agent(`${CONTEXT}

# Your job: the final check and the hand-off to the founders

1. "export CARGO_TARGET_DIR=${TARGET}; cargo build --workspace --release && cargo test --workspace". Run tests/e2e/all.mjs against the release server with sample data.
2. Screenshots of Home, Fundraising, Finance, Inbox, the flow builder, Schedule and the welcome tour at 1440 and 390 px as JPEG under 250 KB each in campaign-hq/docs/design/final/.
3. Make ARCHITECTURE.md and docs/UI-KIT.md true to the code. Write campaign-hq/docs/STATUS.md: what works, how each part was tested, what could not be tested here and why (real Meta, ActBlue, Google and Claude calls need the founders' accounts), known gaps, and the next steps in order.
4. ${saveSteps('campaign-hq', 'final check and status')}
Return a short summary for the founders: what they can do today, what needs their accounts, and the next steps.`, { label: 'final', phase: 'Finish', model: 'opus', effort: 'high', schema: { type: 'object', properties: { summary: { type: 'string' }, tests: { type: 'string' }, next_steps: { type: 'array', items: { type: 'string' } } }, required: ['summary', 'tests', 'next_steps'] } })

  return { role, audits: audits.map((a) => ({ verdict: a.verdict, count: a.findings.length })), fixes: fixAll, final }
}
async function restDocs() {
  const [metaKit, deploy] = await parallel([
    () => agent(`${CONTEXT}

# Your job: get the founder's Meta app review ready so submitting is copy and paste

The founder has a verified Meta business account and will sign in and do the clicks himself; nothing is submitted for him. Read docs/research/meta-app-review.md and docs/research/meta-messaging-api.md and check anything uncertain on developers.facebook.com with the page reader. You may edit crates/channels, crates/server and the Meta card page, plus docs/meta-app-review/.
Produce:
1. docs/meta-app-review/README.md: the complete step-by-step path with today's screen names (create the app and pick the use cases, add Instagram and Messenger, webhooks, roles and test accounts, the app settings to fill, Standard versus Advanced Access and what works with each while waiting (what the founders can test with their own accounts before approval), business verification, the review submission, timelines, what to do after a rejection).
2. docs/meta-app-review/submission.md: for each permission requested, the use-case description, the reviewer's step-by-step instructions and the screencast notes, truthful to exactly what the app does (keyword and comment flows, the team inbox, broadcasts only inside the messaging window, opt-out, human handoff, data deletion).
3. docs/meta-app-review/screencast.md: the shot list and narration, and tests/e2e/meta-screencast.mjs, which records the in-app part as a video with Playwright's recordVideo (connecting, building a comment-to-DM flow, the inbox, opt-out, data deletion) so the founder only adds the part filmed on a phone.
4. Legal pages served by the app at /legal/privacy, /legal/terms and /legal/data-deletion, filled from the campaign settings (committee name, contact email, mailing address), in plain English, truthful about exactly what the app stores and why, how long, who sees it and how to delete it; admins see a "Have your lawyer review this" note in Settings.
5. In the app, on the Meta card: a "Getting approved" checklist with copy buttons for every text and the exact addresses to paste (privacy policy, terms, data deletion callback, deauthorize callback, webhook, OAuth redirect), each marked done when the app can tell.
6. A 1024 x 1024 app icon PNG for Meta in docs/meta-app-review/assets/.
Run the screencast script once and check the video. ${saveSteps('campaign-hq/docs/meta-app-review campaign-hq/crates/channels campaign-hq/crates/server campaign-hq/web campaign-hq/tests/e2e/meta-screencast.mjs', 'Meta app review kit, legal pages and the Getting approved checklist')}
Return the summary.`, { label: 'meta-review-kit', phase: 'Finish', schema: BUILT, model: 'opus', effort: 'high' }),
    () => agent(`${CONTEXT}

# Your job: make it easy for the founders to run Campaign HQ for real

Read docs/research/stack-and-hosting.md. You own campaign-hq/deploy/, campaign-hq/README.md, campaign-hq/Start Campaign HQ.bat, campaign-hq/.gitattributes and, as the one file outside campaign-hq/, .github/workflows/campaign-hq.yml.
1. deploy/Dockerfile (multi-stage, small, runs as a non-root user, the data folder as a volume), deploy/fly.toml.example with deploy/FLY.md, deploy/VPS.md (a systemd unit, Caddy for HTTPS, Litestream backups to object storage), deploy/HOME-PC.md (Cloudflare Tunnel), each a short numbered list in plain English following the research's recommendation and prices.
2. .github/workflows/campaign-hq.yml: on pushes that touch campaign-hq/, build and test on Linux and build release binaries for Windows, macOS and Linux as downloadable artifacts.
3. "Start Campaign HQ.bat" in campaign-hq/ (Windows line endings: add a .gitattributes rule "*.bat -text" and write the file with CRLF) that starts the server from the downloaded binary and opens the browser.
4. campaign-hq/README.md for the founders, in plain English: what it is and the four pillars; how to get it running (hosted recommended, with the monthly cost); how to set it up on the candidate's computer over TeamViewer (open the address in Edge or Chrome, Install as an app, sign in with the one-time link, turn on the simple view); how to connect ActBlue, Meta (pointing to docs/meta-app-review/), Google Calendar and Claude, each a short numbered list pointing to the in-app cards; what it costs each month; where the research lives.
5. Build the Docker image if docker is available, else check the Dockerfile carefully and say so; try a Windows build here if mingw-w64 installs with apt (target x86_64-pc-windows-gnu), else leave it to the workflow and say so.
${saveSteps('campaign-hq/deploy campaign-hq/README.md "campaign-hq/Start Campaign HQ.bat" campaign-hq/.gitattributes .github/workflows/campaign-hq.yml', 'deployment recipes, Windows launcher and the founders\' guide')}
Return the summary.`, { label: 'deploy-docs', phase: 'Finish', schema: BUILT, model: 'opus', effort: 'high' }),
  ])

  return { role, metaKit: metaKit && metaKit.summary, deploy: deploy && deploy.summary }
}
if (role === 'rest-audit') return await restAudit()
if (role === 'rest-docs') return await restDocs()
if (role === 'polish') {
  const area = POLISH[lane]
  return await agent(`${CONTEXT}

# Your job: finish and polish one area of the app (${area})
Every module is built and joined into one program (read docs/INTEGRATION.md, RESUME.md and the README of each crate in your area, especially their "not done" and "needs" notes). Other builders are working at the same time: a security audit and its fixes, the Meta review kit and deployment, and two other polish builders on the other areas. Touch only the crates and pages of your area (plus shared kit files only for a one-line fix you note in your summary).
1. Start the real server with sample data (HQ_PORT=${lane === 'money' ? 4411 : lane === 'people' ? 4412 : 4413} HQ_DEMO=1 cargo run -p hq-server; use the one-time owner link it prints) and use every screen in your area like a campaign staffer would, at 1440 and 390 px, in a real browser.
2. Fix everything that is broken, confusing, unfinished or ugly: dead buttons, empty states with no next step, missing "not done" features that a campaign would expect, slow pages, layout glitches, unclear words. The app is light mode only now (dark mode was removed on purpose; do not add it back). Keep the Pastel rooms look; no decorative gradients, glow or sparkle icons; selections should move smoothly.
3. Keep every module's cargo tests and tests/e2e scripts green; add tests for what you add.
4. ${saveSteps('campaign-hq/crates campaign-hq/web campaign-hq/tests', 'polish: ' + lane)} Only add files of your own area (list them explicitly, never whole folders that other builders also change).
Return what you fixed and added, and what is still missing.`, { label: 'polish:' + lane, phase: 'Build', model: 'opus', effort: 'high', schema: BUILT })
}

if (role === 'finisher') {
  const ok = await waitFor(`all of these files exist: ${ROOT}/.build/kit-ready, ${ROOT}/.build/lane-a-done, ${ROOT}/.build/lane-b-done, ${ROOT}/.build/lane-c-done.`, null, 24, 'lanes')
  if (!ok) return { role, error: 'the lanes never finished' }
  return await finishSteps()
}

// ---------------------------------------------------------------- overnight: every step in order, at most two agents at a time
if (role === 'overnight') {
  const BRIEFS = '/root/.claude/projects/-home-user-je/c63facb3-0eb4-5dd3-bbee-2fa2b8d09544/workflows/scripts/hq-foundation-wf_ce7d4fd3-bea.js'
  const run = (label, prompt) => agent(prompt, { label, phase: 'Build', schema: BUILT, model: 'opus', effort: 'high' }).then((r) => r, () => null)

  const kernelPrompt = `${CONTEXT}

# Your job: finish the engine kernel so every feature can be built on it

A previous builder wrote most of the kernel in crates/core/src (27 files, about 6,400 lines) but was stopped before finishing: crates/core/src/lib.rs was a stub ("pub fn x(){}") and a second builder began wiring the files in before being stopped, so look at the current state first, and crates/devkit, crates/demo, crates/server and the module stub crates do not exist. The full brief for this job is the KERNEL constant in ${BRIEFS} (read that file: it lists every part: hq-core, the dev kit, the demo stub, a stub crate for every module, the server, the tests and the README with a worked example). Wire the existing files into lib.rs, make everything compile, then build and test the rest of that brief. Keep what is good in the existing code and fix what is wrong.

The browser plumbing (web/js/lib/*, web/js/pages/registry.js, web/index.html, web/sw.js, web/manifest.webmanifest, web/dev/lib-tests.*) was written by another builder from the WEBLIB brief in the same file: run its test page with Playwright and fix what fails, but do NOT edit web/js/main.js, web/css or web/js/ui (the UI kit builder works on those at the same time).

Nobody else will review this, so before you finish review your own kernel the way the "review:security" and "review:contract" prompts in that file describe, fix what you find and add tests. Finish with "cargo build --workspace" and "cargo test --workspace" green (run the tests twice), the server started once and the sign-in flow walked with curl. Say in your summary which parts of ARCHITECTURE.md you changed.

${saveSteps('campaign-hq/Cargo.toml campaign-hq/Cargo.lock campaign-hq/crates campaign-hq/ARCHITECTURE.md campaign-hq/web/js/lib campaign-hq/web/js/pages/registry.js campaign-hq/web/index.html campaign-hq/web/sw.js campaign-hq/web/manifest.webmanifest campaign-hq/web/dev/lib-tests.html campaign-hq/web/dev/lib-tests.js campaign-hq/web/dev/lib-tests.css', 'engine kernel, dev kit, server and module stubs')}
After saving, create the file ${ROOT}/.build/foundation-ready (make the folder) containing the commit id.

Return the summary.`

  const kitPrompt = `${CONTEXT}

# Your job: pick the app's look and turn it into the real UI kit

The founders looked at screenshots of the three first-draft design takes in campaign-hq/design-lab/ (cupertino, rooms, homescreen) and picked **rooms** ("Pastel rooms"). Their words: "it's so good, flesh it out." Read campaign-hq/design-lab/DECISION.md. Do not pick another take. Build the real kit from design-lab/rooms, keeping its look exactly as it is (colours, the tinted room per area, type, spacing, card and sidebar style, the big tinted key card, the charts' style), and flesh it out to the whole app. Run it first (python3 -m http.server 4712 --directory campaign-hq/design-lab/rooms), screenshot it at 1440 and 390 px and study it so the real kit matches it. Borrow from the other two takes only where it makes rooms clearer. The rooms demo shows real founder names (for example in the sidebar's signed-in person): in the kit, names come from the signed-in person and the people list, never written into the code.

Then load the design skill (Skill tool: frontend-design:frontend-design) and build the real kit in campaign-hq/web/: css/tokens.css (every token in UI-KIT.md, light and dark), css/kit.css, js/ui/index.js and the files it re-exports (EVERY component in UI-KIT.md with exactly those names and props, with hover, pressed, focus, disabled and loading states, keyboard support and ARIA), js/lib/icons.js (Lucide path data, ISC licence, fetched with curl from raw.githubusercontent.com/lucide-icons/lucide/main/icons/<name>.svg: every icon named in UI-KIT.md plus about 60 more a campaign app needs), js/lib/charts.js (every chart in UI-KIT.md, SVG, coloured from the tokens, tooltips, keyboard focus, handling empty, single, negative and huge data), AppShell, Toaster, toast, confirm and prompt wired to web/js/main.js and web/js/pages/registry.js as they are (read both first; adjust main.js only where the shell needs it; a route whose page file does not exist yet shows a calm "This part is being built" panel), the large title that collapses into the glass top bar with content passing beneath it, the phone tab bar, the candidate's simple view, the "Sample data" pill, bell and search buttons with a documented hook for the Home builder, reduced motion and reduced transparency, app icons drawn as SVG and rendered to PNG with Playwright (icons/icon-192.png, icon-512.png, maskable-512.png, apple-touch-icon.png, favicon.svg), a gallery of every component and chart at web/dev/kit.html, and tests/e2e/kit.mjs (static server on port 4724: opens the gallery and the shell at 1440, 834 and 390 px, fails on console errors, checks every export named in UI-KIT.md exists, screenshots to tests/e2e/shots/kit/). Look at the screenshots and iterate until it looks like a finished Apple app. Update docs/UI-KIT.md wherever the real kit differs and add a short "How to build a page" example. Put up to 6 JPEG screenshots under 250 KB each in docs/design/. Nobody else will review this: check contrast (WCAG AA, light and dark), 44 px touch targets on phones, and that no decorative gradients, glow, all-caps labels or monospace numbers crept in.

${saveSteps('campaign-hq/web/css campaign-hq/web/js/ui campaign-hq/web/js/lib/icons.js campaign-hq/web/js/lib/charts.js campaign-hq/web/js/main.js campaign-hq/web/dev/kit.html campaign-hq/web/dev/kit.js campaign-hq/web/icons campaign-hq/tests/e2e/kit.mjs campaign-hq/docs/UI-KIT.md campaign-hq/docs/design campaign-hq/design-lab', 'the UI kit (the chosen design, every component and chart)')}
Only after saving, create the file ${ROOT}/.build/kit-ready (make the folder) containing the chosen take and the commit id: the page builders wait for it.

Return the summary.`

  const results = []
  let [kernel, kit] = await parallel([() => run('kernel', kernelPrompt), () => run('kit', kitPrompt)])
  if (!kernel) kernel = await run('kernel:again', kernelPrompt)
  if (!kit) kit = await run('kit:again', kitPrompt)
  results.push({ key: 'kernel', built: kernel && kernel.summary, not_done: kernel && kernel.not_done }, { key: 'kit', built: kit && kit.summary, not_done: kit && kit.not_done })
  if (!kernel) return { role, results, error: 'the kernel could not be finished' }
  for (const wave of [[M.actblue, M.team], [M.fundraising, M.channels], [M.finance, M.inbox], [M.flows, M.schedule], [M.builder, M.broadcasts], [M.ai]]) {
    const r = await pipeline(wave, ...stages)
    results.push(...r.filter(Boolean))
    log('built: ' + wave.map((m) => m.key).join(' and '))
  }
  const finish = await finishSteps()
  return { role, results, finish }
}


// ---------------------------------------------------------------- swarm: five lanes run side by side (two agents each)
if (role === 'swarm') {
  const SWARM = {
    a: [[M.actblue, M.fundraising]],
    b: [[M.team, M.schedule]],
    c: [[M.channels, M.inbox], [M.flows], [M.builder]],
    d: [[M.finance, M.ai], [M.broadcasts]],
    e: [[M.demo, M.home]],
  }
  const NOTE = {
    actblue: 'A previous builder started this module and was stopped part way: continue from the files already in crates/actblue (and any actblue page files), keeping what is good.',
    team: 'A previous builder started this module and was stopped part way: continue from the files already in crates/team and its page files, keeping what is good.',
    demo: 'PRIORITY: the founders need a working demo tonight. Every table already exists in crates/core/migrations, so seed believable sample data for ALL of them (Jane Doe for State Senate) and make "the server started with --demo" (or HQ_DEMO=1) come up signed in-able with that data, with a one-time sign-in link printed in the log. Do this first and save it before anything else.',
    home: 'PRIORITY: Home is the first screen of tonight\'s demo. Build it against the endpoint table in ARCHITECTURE.md; where another module\'s endpoint is not there yet, read the tables directly through a small summary in your own crate or show the calm empty state, and keep going.',
  }
  const swarmStage = (m) => agent(`${CONTEXT}

# Working alongside nine other builders tonight
Nine other builders are building other modules at the same time in this same checkout. Code against the contracts in ARCHITECTURE.md; never edit another module's crate or pages; if something you need from another module is not there yet, code against its documented endpoint or table, note it in needs_from_others and keep going. Cargo shares one warm target folder, so a build may wait on a lock: wait and retry, never delete the target folder. Save early (after the first working slice) and again at the end.
${NOTE[m.key] || ''}

` + buildPrompt(m).replace(CONTEXT, '') + saveTail(m), { label: 'build:' + m.key, phase: 'Build', schema: BUILT, model: 'opus', effort: 'high' })
    .then((b) => ({ key: m.key, built: b && b.summary, tests: b && b.tests, not_done: b && b.not_done, needs: b && b.needs_from_others }), () => ({ key: m.key, error: 'the build step failed' }))
  const results = []
  for (const wave of SWARM[lane]) {
    const r = await pipeline(wave, swarmStage)
    results.push(...r.filter(Boolean))
    log('lane ' + lane + ': ' + wave.map((m) => m.key).join(' and ') + ' done')
  }
  return { role, lane, results }
}

return { error: 'unknown role ' + role }
