export const meta = {
  name: 'hq-foundation',
  description: 'Campaign HQ foundation: the Rust kernel, dev kit and server skeleton, and the browser-side plumbing; then a security review and a correctness review of the kernel, then fixes',
  phases: [
    { title: 'Build', detail: 'kernel + devkit + server skeleton, and the web library, side by side' },
    { title: 'Review', detail: 'security reviewer and contract reviewer read the kernel independently' },
    { title: 'Fix', detail: 'apply the confirmed findings, keep tests green' },
  ],
}

const CONTEXT = `You are building "Campaign HQ", a NEW standalone app in this repository under \`campaign-hq/\` (a campaign command center: ActBlue mirror, ManyChat-style DM automation, finance dashboard, schedule synced with Google Calendar, team tools). It is separate from the Euclidean desktop app that the repository's CLAUDE.md describes: never touch anything outside \`campaign-hq/\`, and never run a git command that changes state (no add, commit, stash, checkout, reset).

Read \`campaign-hq/ARCHITECTURE.md\` first, all of it: it is the contract you implement and that about twenty other builders will code against right after you. Also skim \`campaign-hq/docs/UI-KIT.md\`. The database tables already exist as SQL in \`campaign-hq/crates/core/migrations/*.sql\` (do not change their meaning; fix an outright SQL mistake if you find one and report it). The workspace \`campaign-hq/Cargo.toml\` lists the allowed outside packages with versions that are known to resolve together here (crates download fine in this machine). The machine has 4 cores: other agents are working at the same time, so builds may be slow and cargo may wait on a file lock; that is normal.`

const KERNEL = `${CONTEXT}

# Your job: the Rust kernel, the dev kit, the module stubs and the server skeleton

Deliver, all compiling with no warnings left that matter, formatted with rustfmt:

1. \`crates/core\` (package \`hq-core\`), exactly as ARCHITECTURE.md describes: prelude, errors, Db with \`call\`/\`tx\`/\`conn\` and the \`db::{rows,row,one,exec}\` helpers (including the \`_json\` suffix rule), the migration runner (a \`_migrations\` table; core's seven files first, in order, then each module's own), AppState/Config, users/roles/permissions with the exact table of who can do what, sessions (cookie flags as written, sliding expiry), Argon2id passwords, invites and one-time sign-in links, a sign-in rate limit (per address and per email, with a plain message), the \`X-HQ-Request\` check on non-GET \`/api\` requests, the event bus and the SSE endpoint (with a keep-alive, and \`presence.changed\` plus \`users.last_seen_at\` as people connect and leave), the job queue and worker (retries with growing delay, unique keys, \`every\`, recovery of jobs left running by a restart, a limit on how many run at once, clean shutdown), Settings and Secrets (XChaCha20-Poly1305 with a random nonce per value; the key from \`HQ_SECRET_KEY\` or \`<data>/secret.key\` created with owner-only permissions), the typed \`Campaign\` settings with sensible defaults, \`ids\`, \`time\`, \`money\`, \`audit\`, \`notify\`, \`approvals\`, \`tasks\`, \`contacts\`, \`audience\`, \`links\`, \`http\`, the \`messaging\` types, \`Services\`, and \`ModuleDef\`.
   Core routes: everything listed under "Who is asking" in ARCHITECTURE.md. \`GET /api/bootstrap\` returns \`{ user, perms: ["view_money", ...], campaign: { ...public campaign settings }, appearance, sample_data, setup_needed, version, people_online }\` (and \`{ setup_needed: true }\` with 200 when nobody has an account yet, \`401\` when accounts exist but the browser is not signed in). \`POST /api/auth/setup\` works only while the users table is empty and creates the owner plus the campaign basics. Files: \`POST /api/files\` (multipart, 25 MB cap, stored under \`<data>/files/\` by id, never by the uploaded name), \`GET /files/:id\` for signed-in people, and \`GET /files/public/:id/:name\` only for files uploaded with purpose \`flow_image\` (Meta has to be able to fetch those). \`GET /l/:code\` records the click and redirects to the stored address.
   The default disclosure line is: "Hi! You are chatting with the campaign's automated assistant. Reply HUMAN anytime to reach a person." No em dashes anywhere a person reads.

2. \`crates/devkit\` (package \`hq-devkit\`): \`serve(modules)\` and the \`test\` helpers exactly as in "Running a module by itself", including the five sample people, the printed sign-in links, \`GET /dev/login?as=<role>\` (present ONLY when running through devkit or with \`HQ_DEV=1\`; it must be impossible to reach in a normal server), serving \`campaign-hq/web/\` from disk with the single-page fallback (any GET that is not \`/api\`, \`/hooks\`, \`/oauth\`, \`/l\`, \`/files\`, \`/legal\`, \`/dev\` or an existing file returns \`web/index.html\`), and \`HQ_DEMO=1\` calling \`hq_demo::seed\`.

3. \`crates/demo\` (package \`hq-demo\`): only the stub for now: \`pub async fn seed(state: &AppState) -> Result<SeedReport>\` that sets the setting \`campaign.sample_data\` to true and returns counts of zero, plus \`pub async fn clear(state)\`. Another builder fills it in later.

4. A stub crate for every module named in ARCHITECTURE.md (\`team\`, \`actblue\`, \`fundraising\`, \`finance\`, \`channels\`, \`inbox\`, \`flows\`, \`broadcasts\`, \`growth\`, \`schedule\`, \`ai\`, \`home\`): \`Cargo.toml\` using workspace dependencies, \`src/lib.rs\` with \`pub fn module() -> ModuleDef\` and a \`routes()\` that answers \`GET /ping\` with \`{ "module": "<name>", "ok": true }\`, \`examples/dev.rs\` calling \`hq_devkit::serve(vec![hq_<name>::module()])\`, and one API test using \`hq_devkit::test\` that checks ping needs sign-in. Each stub's lib.rs starts with a short comment saying what the module will own (copy from ARCHITECTURE.md).

5. \`crates/server\` (package \`hq-server\`, binary \`campaign-hq\`): every module mounted (\`/api/<name>\` behind sign-in, public routes at the root), the web files built into the binary with rust-embed and served from disk when \`HQ_WEB_DIR\` is set, the single-page fallback, gzip, request logging with tracing, security headers (a Content-Security-Policy that allows only our own scripts and styles plus https images, \`X-Content-Type-Options\`, \`Referrer-Policy\`, \`frame-ancestors 'none'\`, HSTS when the public address is https), \`GET /healthz\`, command-line flags \`--data\`, \`--port\`, \`--public-url\`, \`--dev\` and the environment variables in ARCHITECTURE.md, graceful shutdown on Ctrl+C, and a first-run message in the log that says where to open the app.

6. Tests (\`cargo test -p hq-core -p hq-devkit -p hq-server\`): the sign-in flow end to end (setup, login, me, logout, a wrong password, the rate limit), the request-header check, every permission row of the table, invites and one-time links (single use, expiry), \`rows\` type mapping and the \`_json\` rule, migrations run once, jobs (run, retry then fail, unique key, \`every\`, restart recovery), secrets round trip and that the stored bytes are not the plain text, settings, the campaign defaults, \`audience\`: for a set of sample people every rule gives the same answer from \`where_sql\` and from \`matches\`, \`contacts::window\` at the 24 hour edge, \`links\` (create, click, donate address building, attribute), the event bus and the SSE stream, files (upload, fetch, the public path refusing other purposes, a traversal attempt), the dev sign-in route being absent without dev mode.

7. \`campaign-hq/crates/core/README.md\`: a short guide for module builders with one complete worked example of a small module (routes with a permission check, a query with \`db::rows\`, a change with \`audit::log\` and an event, a job, an API test). Make sure the example really compiles (keep it as a doc test or as \`crates/core/examples\`).

How to work: get \`hq-core\` compiling early with the hard parts stubbed, then fill in, running \`cargo build -p hq-core\` and the tests often. Finish with \`cargo build --workspace\` and \`cargo test --workspace\` both green, then start the full server (\`cargo run -p hq-server -- --data <temp folder> --port 4300 --dev\`), walk the sign-in flow with curl, open the event stream, and stop the server you started. If something in ARCHITECTURE.md cannot work as written, implement the closest thing that can, and list every such difference in your report: other builders will be told.

Return the summary.`

const WEBLIB = `${CONTEXT}

# Your job: the browser-side plumbing (no look and feel)

The UI kit (\`web/js/ui/\`, \`web/css/tokens.css\`, \`web/css/kit.css\`) and the chart library (\`web/js/lib/charts.js\`) are being made by other builders. You write everything else under \`campaign-hq/web/\` that pages depend on, so it must be exact and well tested. Vendor files are already in \`web/js/vendor/\` (preact.mjs, hooks.mjs, htm.mjs) and the Inter font in \`web/fonts/\`.

Deliver:

1. \`web/js/lib/html.js\`: exports \`h, render, Fragment, createContext, cloneElement, toChildArray, createRef, html\` (htm bound to h) and every hook the vendored hooks file offers (useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useContext, useReducer, useId if present, useErrorBoundary if present).

2. \`web/js/lib/api.js\`: \`api.get(path, params)\`, \`post\`, \`patch\`, \`put\`, \`del\`, \`upload(path, fileOrFormData, { onProgress, fields })\`; same-origin cookies; the \`X-HQ-Request: 1\` header on everything; JSON in and out; \`ApiError { status, code, message }\`; errors are shown through a pluggable notifier (\`setErrorNotifier(fn)\`, which the kit will point at its toast) unless \`{ quiet: true }\`; a 401 calls a pluggable handler (default: go to \`/login?next=<path>\`); a network failure gives the plain message "We could not reach Campaign HQ. Check your connection and try again."; \`useApi(path, { params, live, skip })\` returning \`{ data, loading, error, reload, set }\`, which refetches when path or params change, ignores answers that arrive out of order, reloads on matching live events at most every 250 ms (a throttle with a trailing call, not a debounce) and keeps showing the old data while reloading.

3. \`web/js/lib/live.js\`: one shared EventSource on \`/api/events\` opened on first use, reconnect with growing delay, \`onLive(patterns, fn)\` returning an unsubscribe function, \`useLive(patterns, fn)\`, patterns like \`finance.*\`, \`actblue.contribution.new\` and \`*\`; a \`connection\` signal (\`online\` or \`reconnecting\`) the shell can show; closes when the tab is hidden for more than a few minutes and reopens when it is shown again.

4. \`web/js/lib/router.js\`: History API routing: \`navigate(path, { replace })\`, \`useRoute()\` giving \`{ path, params, query, hash }\`, \`Link({ href, replace, children, ...rest })\` (a real anchor that only intercepts plain left clicks on same-origin addresses), \`matchPath(pattern, path)\` with \`:param\` and a trailing \`*\`, scroll position restored on back and reset on a new page, \`useLeaveGuard(when, message)\` that asks before leaving a page with unsaved work (in-app links, back button and closing the tab).

5. \`web/js/lib/store.js\`: the session: \`loadSession()\` calls \`/api/bootstrap\` and handles the three cases (signed in; nobody has an account yet so go to \`/setup\`; not signed in so go to \`/login\`), \`useSession()\` giving \`{ user, campaign, perms, can(perm), simple, sampleData, version, peopleOnline, setSimple(bool) }\`, kept fresh on \`settings.changed\` and \`presence.changed\`; appearance applied to \`<html>\` (\`data-theme\` light, dark or auto following the system; \`data-simple\` for the candidate's simple view; a text-size step); a tiny \`createStore(initial)\` with \`get\`, \`set\`, \`subscribe\` and \`useStore(store, selector)\` for pages that share state.

6. \`web/js/lib/format.js\`: exactly the functions listed in UI-KIT.md under Formatting (money is integer cents; negative amounts read as "-$12.50"; \`relTime\` gives "just now", "3 min ago", "2 hr ago", "yesterday", then the date; dates are shown in the campaign's time zone, which the session provides, with a \`setTimeZone(tz)\` function), plus \`duration(minutes)\` ("1 hr 30 min"), \`timeRange(startIso, endIso)\` ("9:00 to 10:30 AM"), \`list(['a','b','c'])\` ("a, b and c"), \`phone(str)\`, \`bytes(n)\`. Build formatters once and reuse them.

7. \`web/js/lib/css.js\`: \`useCss(href)\` and \`loadCss(href)\` that add a stylesheet once and resolve when it has loaded.

8. \`web/js/pages/registry.js\`: the single list of areas, tabs and routes, as data, plus \`resolve(path)\` returning \`{ area, tab, params, load }\` where \`load\` is a function that imports the page module. Areas, in order, with their tones and Lucide icon names: Home (\`/\`, sky, house); Fundraising (\`/fundraising\`, mint, hand-coins; short label "Money"; tabs Overview \`/fundraising\`, Ref codes \`/fundraising/refcodes\`, Donors \`/fundraising/donors\` with detail \`/fundraising/donors/:id\`, Recurring \`/fundraising/recurring\`, Forms and tests \`/fundraising/forms\`, Map \`/fundraising/map\`, Call time \`/fundraising/calltime\` with detail \`/fundraising/calltime/:id\`, ActBlue data \`/fundraising/data\`); Finance (\`/finance\`, sage, landmark; tabs Overview \`/finance\`, Money in and out \`/finance/ledger\`, Budget \`/finance/budget\`, Reports \`/finance/reports\`, Limits and rules \`/finance/limits\`, Forecast \`/finance/forecast\`); Inbox (\`/inbox\`, peach, messages-square; detail \`/inbox/:contactId\`); Automations (\`/automations\`, lavender, workflow; tabs Flows \`/automations\` with the builder at \`/automations/flows/:id\` (full screen, no tabs), Growth tools \`/automations/growth\`, Broadcasts \`/automations/broadcasts\` with detail \`/automations/broadcasts/:id\`, Sequences \`/automations/sequences\`, People \`/automations/people\` with detail \`/automations/people/:id\`, Insights \`/automations/insights\`, AI and answers \`/automations/answers\`); Schedule (\`/schedule\`, rose, calendar-days; tabs Calendar \`/schedule\`, Requests \`/schedule/requests\`, Day sheet \`/schedule/day\`); Team (\`/team\`, butter, users; tabs Chat \`/team\`, Tasks \`/team/tasks\`, Approvals \`/team/approvals\`, Activity \`/team/activity\`); Settings (\`/settings\`, slate, settings; tabs Campaign \`/settings\`, People \`/settings/people\`, Connections \`/settings/connections\` with detail \`/settings/connections/:id\`, Appearance \`/settings/appearance\`, Data \`/settings/data\`). Standalone routes outside the shell: \`/login\`, \`/setup\`, \`/invite/:token\`, \`/welcome\` (a guided tour), \`/simulator\` (the phone simulator). Each entry names its page file under \`web/js/pages/<area>/<name>.js\` (for example \`/js/pages/fundraising/refcodes.js\`), the permission needed to see it (the snake_case names of the Perm list in ARCHITECTURE.md, or none), and whether it appears in the candidate's simple view (Home, Schedule calendar, Schedule day sheet, Team approvals, Team chat, Fundraising call time). Also export \`CONNECTIONS\`: the list of connection cards for Settings, Connections: actblue, meta (Instagram and Facebook), google (Google Calendar), ai (Claude), each with id, label, tone, icon and the module file \`/js/pages/settings/connections/<id>.js\`. Also the phone tab bar order: Home, Money, Inbox, Schedule, More.

9. \`web/index.html\` (the shell document: meta viewport with \`viewport-fit=cover\`, theme colour, the manifest and Apple touch icon links, \`/css/tokens.css\`, \`/css/kit.css\`, an empty \`<div id="app">\`, a \`<noscript>\` line, and \`<script type="module" src="/js/main.js">\`) and \`web/js/main.js\`: load the session, resolve the route, and render. \`main.js\` imports \`AppShell\`, \`Toaster\` and \`toast\` from \`/js/ui/index.js\` (the kit builder is writing those; code against the contract in UI-KIT.md: \`AppShell({ areas, area, tab, route, session, children })\`), wires \`setErrorNotifier\` to \`toast\`, lazy-loads the page with a skeleton while it loads, wraps each page in an error boundary that shows "This page hit a problem" with Try again (one broken page must never blank the app), renders standalone routes without the shell, and hides areas and tabs the person may not see.

10. Installing as an app: \`web/manifest.webmanifest\` (name "Campaign HQ", standalone display, start at \`/\`, icons at \`/icons/icon-192.png\`, \`/icons/icon-512.png\`, \`/icons/maskable-512.png\`; the kit builder draws the icons) and \`web/sw.js\`: a careful service worker that never caches \`/api\`, \`/hooks\`, \`/oauth\`, \`/l\`, \`/files\` or \`/dev\`, uses network-first for pages, scripts and styles (so an update shows on the next load) with a cache fallback when offline, cache-first for fonts and icons, deletes old caches on activate, and shows a small offline page. Register it from main.js only on https or localhost.

11. Tests you can actually run here. Put a small test runner page at \`web/dev/lib-tests.html\` plus \`web/dev/lib-tests.js\` that exercises every lib function in a real browser with a fake \`fetch\` and a fake \`EventSource\` (format edge cases including negative and huge amounts, time zones and the day boundary; \`matchPath\`; router navigation, back and the leave guard; \`useApi\` ordering, throttle and stale data; live patterns and reconnect; the registry resolving every route listed above and refusing unknown ones; store cases). Run it with Playwright from your scratchpad (serve \`campaign-hq/web\` with \`python3 -m http.server <port> --directory campaign-hq/web\`, a port between 4400 and 4409) and make every test pass. The page prints a pass and fail count and sets \`window.__results\`.

Do not create \`web/js/ui/*\`, \`web/css/tokens.css\`, \`web/css/kit.css\`, \`web/js/lib/charts.js\`, \`web/js/lib/icons.js\` or any page file under \`web/js/pages/<area>/\`: other builders own those. Write small, readable modules with a short comment at the top of each saying what it is for.

Return the summary.`

const DONE = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    files: { type: 'array', items: { type: 'string' } },
    tests: { type: 'string', description: 'what you ran and the exact results (counts)' },
    differences_from_contract: { type: 'array', items: { type: 'string' }, description: 'anything implemented differently from ARCHITECTURE.md or UI-KIT.md, with the reason' },
    unfinished: { type: 'array', items: { type: 'string' } },
  },
  required: ['summary', 'tests', 'differences_from_contract', 'unfinished'],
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
          file: { type: 'string' }, line: { type: 'integer' },
          problem: { type: 'string' },
          how_it_fails: { type: 'string', description: 'concrete input or sequence and the wrong result' },
          fix: { type: 'string' },
          proven: { type: 'boolean', description: 'true if you reproduced it with a test or a request' },
        },
        required: ['severity', 'file', 'problem', 'how_it_fails', 'fix'],
      },
    },
    looked_at: { type: 'array', items: { type: 'string' } },
    verdict: { type: 'string' },
  },
  required: ['findings', 'verdict'],
}

phase('Build')
const [kernel, weblib] = await parallel([
  () => agent(KERNEL, { label: 'kernel', phase: 'Build', schema: DONE, model: 'opus', effort: 'high' }),
  () => agent(WEBLIB, { label: 'web-lib', phase: 'Build', schema: DONE, model: 'opus', effort: 'high' }),
])
if (!kernel) return { error: 'the kernel builder did not finish', weblib }
log(`kernel: ${kernel.tests}`)

phase('Review')
const REVIEW_INTRO = `${CONTEXT}

A builder has just finished the kernel (\`crates/core\`), the dev kit (\`crates/devkit\`) and the server (\`crates/server\`). About twenty other builders will build every feature on top of it within the hour, and it will hold donors' personal details and Meta, ActBlue and Google tokens on the public internet. You are an independent reviewer. Do NOT edit any source file. You may add throwaway tests or scripts in your scratchpad, run \`cargo test\`, and start the server on port 4301 or 4302 with a temp data folder to try things (stop what you started).

The builder reported these differences from the contract: ${JSON.stringify(kernel.differences_from_contract)}
and left these unfinished: ${JSON.stringify(kernel.unfinished)}

Report only real problems, each with the concrete way it fails. Prove the important ones with a request or a test. Do not pad with style remarks.`

const reviews = (await parallel([
  () => agent(`${REVIEW_INTRO}

# Your lens: security
Read every line of the kernel's auth, session, cookie, invite and link code, the request-header check, the rate limit, Secrets (key handling, nonce, what happens with a wrong or missing key), the file upload and download routes, static file serving and the single-page fallback, the \`/l/:code\` redirect, \`/dev/login\` (prove it cannot be reached without dev mode), the SSE endpoint, the security headers and the Content-Security-Policy, \`http::check_public_url\` (try the ways around it: decimal and IPv6 forms of local addresses, redirects, DNS names that resolve to private addresses), \`audience::where_sql\` and every place SQL is assembled from strings (try to inject through a field name, an op, a custom field key), error messages that leak internals, panics reachable from a request (unwrap or indexing on outside input), permission checks on every core route (a viewer, a staff member and a signed-out browser against each), whether events could carry private data, and denial of service that one signed-out request could cause.`, { label: 'review:security', phase: 'Review', schema: FINDINGS, model: 'opus', effort: 'xhigh' }),
  () => agent(`${REVIEW_INTRO}

# Your lens: does it do exactly what the contract says, and will module builders be able to use it?
Go through ARCHITECTURE.md section by section and check the code against every signature, behaviour and table: names, argument order, return types, the \`_json\` rule in \`rows\`, the permission table, the event and job semantics (retry, unique keys, \`every\`, restart recovery, running a handler twice), \`Db::call\` and \`tx\` (blocking, deadlocks, a connection held across an await, pool exhaustion under 50 concurrent requests), time helpers across daylight-saving changes and at midnight in the campaign zone, \`money::parse\` on odd input, \`contacts::window\`, \`links::donate_url\` with an address that already has a query string, \`links::attribute\` being safe to run twice, \`audience\` rules giving the same answer in SQL and in \`matches\`, approvals queueing the right job, the migration runner refusing a changed migration, devkit's test helpers, and the stubs. Then write a small throwaway module in your scratchpad that uses the kernel the way the README example says (a route with a permission check, a query, a change with an audit line and an event, a job, an API test) and note every place the API was awkward, surprising or undocumented. Run the whole test suite twice and report any test that fails or flakes.`, { label: 'review:contract', phase: 'Review', schema: FINDINGS, model: 'opus', effort: 'xhigh' }),
])).filter(Boolean)

const findings = reviews.flatMap((r) => r.findings)
log(`reviews: ${findings.length} findings (${findings.filter((f) => f.severity === 'critical' || f.severity === 'high').length} critical or high)`)

phase('Fix')
const fixed = findings.length ? await agent(`${CONTEXT}

# Your job: fix the kernel after two independent reviews

The kernel (\`crates/core\`), dev kit (\`crates/devkit\`) and server (\`crates/server\`) were just built, then reviewed by a security reviewer and a contract reviewer. Their findings:

${JSON.stringify(findings, null, 1)}

For each finding: check it is real (read the code, reproduce it), then fix it properly and add a test that would have caught it. If a finding is wrong, say why and leave the code alone. Critical and high first, then the rest; do not skip the low ones that are cheap. Where a fix changes something builders will rely on, update \`ARCHITECTURE.md\` and \`crates/core/README.md\` so the documents stay true (you may edit those two documents; keep the rest of ARCHITECTURE.md intact). Do not change the meaning of the migrations.

Finish with \`cargo build --workspace\` and \`cargo test --workspace\` green (run the tests twice), and rustfmt. Return what you fixed, what you rejected and why, and the final test counts.`, { label: 'fix-kernel', phase: 'Fix', model: 'opus', effort: 'high', schema: {
  type: 'object',
  properties: {
    fixed: { type: 'array', items: { type: 'string' } },
    rejected: { type: 'array', items: { type: 'string' } },
    contract_changes: { type: 'array', items: { type: 'string' }, description: 'changes builders must know about' },
    tests: { type: 'string' },
  },
  required: ['fixed', 'tests'],
} }) : null

return { kernel, weblib, review_verdicts: reviews.map((r) => r.verdict), findings_count: findings.length, high: findings.filter((f) => f.severity === 'critical' || f.severity === 'high'), fixed }
