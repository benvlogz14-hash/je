// Every end-to-end check in one run, against the release build.
//
//   cd campaign-hq
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   cargo build --workspace --release --bins --examples      # the server and each module's dev example
//   node tests/e2e/all.mjs                            # starts what it needs, stops it afterwards
//
// What it does:
//   1. Starts the real server (campaign-hq --dev --demo) on a fresh data folder with the made-up sample campaign.
//   2. The crawl: every route in web/js/pages/registry.js, signed in as the owner, staff, the candidate and a viewer, at
//      1440 and 390 px. Fails on console errors, page errors, failed requests, any 4xx or 5xx from /api, sideways
//      scrolling, blank pages, pages still marked "being built", and on a page a role should not see that it can see
//      (or the other way round). Screenshots go to tests/e2e/shots/all/<role>/.
//   3. demo.mjs, story.mjs and notes.mjs against that server (story uses the owner's one-time sign-in link the server
//      printed; notes checks Home's to-dos and announcements, Notes and Stickies).
//   4. Each module's own script against that module's dev example (which brings its stand-ins: ActBlue's CSV API,
//      Google, Claude, the Meta sender), each on a fresh data folder, one at a time.
//   5. kit.mjs (serves web/ itself on port 4724).
//
// Options:
//   --only crawl,finance,...   run only these parts (crawl, demo, story, notes, kit, or a script name without .mjs)
//   --skip name,...            leave these out
//   --quick                    the crawl at 1440 px only
// Environment:
//   HQ_BIN_DIR        where the release build is (default $CARGO_TARGET_DIR/release, else campaign-hq/target/release)
//   HQ_E2E_PORT_BASE  first port to use (default 4800; the server takes it, the modules the ones after)
//   HQ_E2E_URL        use a server that is already running (it must have been started with --dev --demo) instead of
//                     starting one; story.mjs then needs HQ_E2E_LINK
//
// meta-screencast.mjs is not run: it records the video for Meta's App Review, it is not a check.
// Exit code 0 only when every part passed.

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import net from 'node:net';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const SHOTS = join(HERE, 'shots', 'all');
const BIN = process.env.HQ_BIN_DIR
  || (process.env.CARGO_TARGET_DIR ? join(process.env.CARGO_TARGET_DIR, 'release') : join(ROOT, 'target', 'release'));
const PORT_BASE = Number(process.env.HQ_E2E_PORT_BASE || 4800);

const args = process.argv.slice(2);
const listArg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1].split(',').map((s) => s.trim()).filter(Boolean) : null;
};
const ONLY = listArg('--only');
const SKIP_PARTS = new Set(listArg('--skip') || []);
const QUICK = args.includes('--quick');
const wanted = (name) => (!ONLY || ONLY.includes(name)) && !SKIP_PARTS.has(name);

// Each module script and the dev example it was written against (with that example's stand-ins).
const MODULE_SCRIPTS = [
  { script: 'team', example: 'team-dev' },
  { script: 'actblue', example: 'actblue-dev' },
  { script: 'fundraising', example: 'fundraising-dev', env: { HQ_FUNDRAISING_SAMPLE: 'own' } }, // its checks use that module's own made-up donors
  { script: 'finance', example: 'finance-dev' },
  { script: 'channels', example: 'channels-dev' },
  { script: 'inbox', example: 'inbox-dev' },
  { script: 'flows', example: 'flows-dev', demo: false }, // its checks expect no sample flows (the sample Volunteer sign-up takes the VOLUNTEER comment)
  { script: 'flow-builder', example: 'flows-dev' },
  { script: 'broadcasts', example: 'broadcasts-dev' },
  { script: 'schedule', example: 'schedule-dev' },
  { script: 'schedule-routines', example: 'schedule-dev' }, // repeats, routines, pushed to-dos, automations
  { script: 'ai', example: 'ai-dev' },
  { script: 'home', example: 'home-dev' },
  // The Connections hub's imports run on the full server (they need the sample campaign's donors); the sign-in
  // connector may read a page this script serves on 127.0.0.1, with Playwright's Chromium, headless.
  { script: 'imports', bin: 'campaign-hq', args: ['--dev', '--demo'],
    env: { HQ_SIGNIN_ALLOW_LOCAL: '1', HQ_SIGNIN_HEADLESS: '1', HQ_BROWSER_PATH: process.env.HQ_BROWSER_PATH || chromium.executablePath() } },
  // Field (voter file, walk lists, door knocking) on the full server with the sample campaign.
  { script: 'field', bin: 'campaign-hq', args: ['--dev', '--demo'] },
  // People, Lists, Pathways, Texts and Mass messages.
  { script: 'outreach', bin: 'campaign-hq', args: ['--dev', '--demo'] },
  // Each person's own email (with the practice mailbox) and the morning brief, on the full server with the sample campaign.
  { script: 'mail-brief', bin: 'campaign-hq', args: ['--dev', '--demo'], env: { HQ_MAIL_STANDIN: '1' } },
  // Finance, Compliance (rule sets, checks, letters, the report drafts) on the full server with the sample campaign.
  { script: 'followups', bin: 'campaign-hq', args: ['--dev', '--demo'] },
  { script: 'calls', bin: 'campaign-hq', args: ['--dev', '--demo'] },
  { script: 'compliance', bin: 'campaign-hq', args: ['--dev', '--demo'] },
  // Settings, Connections (the hub, the key-only connectors against the local stand-in, the Home health banner).
  { script: 'connections', bin: 'campaign-hq', args: ['--dev', '--demo'], env: { HQ_CONNECTIONS_STANDIN: '1' } },
  { script: 'slack', bin: 'campaign-hq', args: ['--dev', '--demo'], env: { HQ_CONNECTIONS_STANDIN: '1', HQ_SLACK_STANDIN_PORT: '4899' } },
];

const ROLES = ['owner', 'staff', 'candidate', 'viewer'];
const WIDTHS = QUICK ? [1440] : [1440, 390];
// Signed-out pages are checked by team.mjs; the crawl is about signed-in people.
const SKIP_ROUTES = new Set(['/login', '/setup', '/invite/:token', '/walk/:token']);
const NOT_OPEN = /This page is not open to you/;

const results = []; // { part, ok, note }
const record = (part, ok, note = '') => { results.push({ part, ok, note }); console.log(`${ok ? 'PASS' : 'FAIL'} ${part}${note ? `: ${note}` : ''}`); };

const children = new Set();
function stopAll() { for (const c of children) { try { c.kill('SIGTERM'); } catch { /* gone */ } } }
process.on('SIGINT', () => { stopAll(); process.exit(130); });

function portFree(port) {
  return new Promise((res) => {
    const s = net.createServer();
    s.once('error', () => res(false));
    s.once('listening', () => s.close(() => res(true)));
    s.listen(port, '0.0.0.0');
  });
}

async function nextFreePort(from) {
  for (let p = from; p < from + 200; p++) if (await portFree(p)) return p;
  throw new Error(`no free port from ${from}`);
}

async function waitHealthy(base, child, timeoutMs = 60000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child && child.exitCode !== null) throw new Error(`it stopped (exit ${child.exitCode})`);
    try { const r = await fetch(`${base}/healthz`); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${base} did not answer /healthz within ${timeoutMs / 1000} s`);
}

/** The sample campaign has call time most mornings: without this its full screen would cover the candidate's pages. */
async function quietCalls(base) {
  const r = await fetch(`${base}/dev/login?as=owner`, { redirect: 'manual' });
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const p = await fetch(`${base}/api/schedule/calls/settings`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json', 'x-hq-request': '1' }, body: '{"on":false}' });
  if (!p.ok) throw new Error(`could not switch off the call time screen (${p.status})`);
}

/** Starts a program with HQ_PORT/HQ_DATA, waits for /healthz, returns { base, child, log, data }. */
async function startServer(file, port, extraArgs = [], extraEnv = {}) {
  if (!existsSync(file)) throw new Error(`${file} is missing (run: cargo build --workspace --release --bins --examples)`);
  const data = await mkdtemp(join(tmpdir(), 'hq-e2e-'));
  const env = { ...process.env, HQ_PORT: String(port), HQ_DATA: data, HQ_DEMO: '1', HQ_DEV: '1', RUST_LOG: process.env.RUST_LOG || 'warn', ...extraEnv };
  const child = spawn(file, extraArgs, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  child.on('exit', () => children.delete(child));
  const base = `http://localhost:${port}`;
  try { await waitHealthy(base, child); } catch (e) { child.kill('SIGTERM'); throw new Error(`${file}: ${e.message}\n${log.slice(-2000)}`); }
  // Sample data is added just after the server answers; wait until its output has been quiet for 2 s (at most 30 s).
  const settleUntil = Date.now() + 30000;
  let seen = log.length, quietSince = Date.now();
  while (Date.now() < settleUntil && Date.now() - quietSince < 2000) {
    await new Promise((r) => setTimeout(r, 200));
    if (log.length !== seen) { seen = log.length; quietSince = Date.now(); }
  }
  return { base, child, data, log: () => log };
}

async function stopServer(s) {
  if (!s) return;
  if (s.child.exitCode === null) {
    s.child.kill('SIGTERM');
    await new Promise((r) => { const t = setTimeout(() => { s.child.kill('SIGKILL'); r(); }, 15000); s.child.once('exit', () => { clearTimeout(t); r(); }); });
  }
  await rm(s.data, { recursive: true, force: true }).catch(() => {});
}

function runScript(name, env, timeoutMs = 20 * 60 * 1000) {
  return new Promise((res) => {
    const started = Date.now();
    const child = spawn(process.execPath, [join(HERE, `${name}.mjs`)], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    let out = '';
    const keep = (d) => { out += d; if (process.env.E2E_VERBOSE) process.stdout.write(d); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const t = setTimeout(() => { out += '\n(timed out)'; child.kill('SIGKILL'); }, timeoutMs);
    child.on('exit', (code) => {
      clearTimeout(t);
      children.delete(child);
      const fails = out.split('\n').filter((l) => /^\s*FAIL\b/.test(l) || /Error/.test(l)).slice(0, 12);
      res({ code, seconds: Math.round((Date.now() - started) / 1000), fails, tail: out.split('\n').slice(-6).join('\n') });
    });
  });
}

// ------------------------------------------------------------------ the crawl

async function idsFor(page) {
  const get = (p) => page.evaluate(async (u) => { const r = await fetch(u); return r.ok ? r.json().catch(() => null) : null; }, p);
  const first = (body, ...keys) => {
    const items = body && (body.items || body.conversations || body.contacts || body.sheets || (Array.isArray(body) ? body : null));
    const it = items && items[0];
    if (!it) return null;
    for (const k of keys) if (it[k]) return it[k];
    return null;
  };
  const donors = await get('/api/fundraising/donors?limit=5');
  const sheets = await get('/api/fundraising/calltime/sheets');
  const convs = await get('/api/inbox/conversations?limit=5');
  const contacts = await get('/api/inbox/contacts?limit=5');
  const flows = await get('/api/flows');
  const bcs = await get('/api/broadcasts');
  const contact = first(convs, 'contact_id', 'id') || first(contacts, 'id');
  const walk = await get('/api/field/lists');
  const voters = await get('/api/field/voters');
  const people = await get('/api/people?limit=1');
  const paths = await get('/api/people/paths');
  const blasts = await get('/api/outreach/blasts');
  const walkId = walk && walk.lists && walk.lists[0] && walk.lists[0].id;
  return {
    '/fundraising/donors/:id': first(donors, 'id'),
    '/fundraising/calltime/:id': first(sheets, 'id'),
    '/inbox/:contactId': contact,
    '/automations/people/:id': first(contacts, 'id') || contact,
    '/automations/flows/:id': first(flows, 'id'),
    '/automations/broadcasts/:id': first(bcs, 'id'),
    '/settings/connections/:id': 'actblue',
    '/people/:id': first(people, 'id'),
    '/pathways/:id': first(paths, 'id'),
    '/outreach/:id': first(blasts, 'id'),
    '/field/lists/:id': walkId,
    '/field/canvass/:id': walkId,
    '/field/voters/:id': voters && voters.voters && voters.voters[0] && voters.voters[0].id,
  };
}

async function crawl(base) {
  await mkdir(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  const problems = [];
  let pages = 0;
  try {
    // Routes and ids, read as the owner.
    const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
    const op = await ownerCtx.newPage();
    await op.goto(`${base}/dev/login?as=owner`, { waitUntil: 'networkidle' });
    const routes = await op.evaluate(async () => (await import('/js/pages/registry.js')).ROUTES.map((r) => ({ path: r.path, perm: r.perm || null })));
    const ids = await idsFor(op);
    await ownerCtx.close();
    const list = [];
    const seen = new Set();
    for (const r of routes) {
      if (SKIP_ROUTES.has(r.path) || seen.has(r.path)) continue;
      seen.add(r.path);
      let path = r.path;
      if (path.includes(':')) {
        const id = ids[path];
        if (!id) { problems.push(`${path}: no sample id to open it with`); continue; }
        path = path.replace(/:[A-Za-z]+/, encodeURIComponent(id));
      }
      list.push({ route: r.path, path, perm: r.perm });
    }
    console.log(`  crawl: ${list.length} routes x ${ROLES.length} roles x ${WIDTHS.length} widths`);

    for (const role of ROLES) {
      await mkdir(join(SHOTS, role), { recursive: true });
      for (const width of WIDTHS) {
        const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1 });
        const page = await ctx.newPage();
        let where = '';
        const bad = (msg) => problems.push(`${role} ${width}px ${where}: ${msg}`);
        page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) bad(`console error: ${m.text().slice(0, 200)}`); });
        page.on('pageerror', (e) => bad(`page error: ${e.message.slice(0, 200)}`));
        page.on('requestfailed', (r) => {
          const err = (r.failure() && r.failure().errorText) || '';
          if (/ERR_ABORTED/.test(err) || r.url().includes('/api/events')) return; // navigations cancel open requests
          bad(`request failed: ${r.url()} ${err}`);
        });
        page.on('response', (r) => {
          const u = new URL(r.url());
          if (r.status() >= 400 && (u.pathname.startsWith('/api/') || /\.(js|css|woff2|svg|png|json|webmanifest)$/.test(u.pathname))) bad(`${r.status()} from ${r.request().method()} ${u.pathname}`);
        });
        where = '/dev/login';
        await page.goto(`${base}/dev/login?as=${role}`, { waitUntil: 'networkidle' });
        const perms = await page.evaluate(async (r) => (await import('/js/lib/store.js')).permsForRole(r), role);
        for (const item of list) {
          where = item.path;
          pages++;
          await page.goto(`${base}${item.path}`, { waitUntil: 'networkidle', timeout: 30000 }).catch((e) => bad(`did not load: ${e.message.slice(0, 120)}`));
          await page.waitForTimeout(250);
          const st = await page.evaluate(() => {
            const main = document.querySelector('main') || document.body;
            return {
              text: main.innerText.trim(),
              building: !!document.querySelector('.hq-building'),
              wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            };
          });
          const allowed = !item.perm || perms.includes(item.perm);
          const name = `${item.route === '/' ? 'home' : item.route.slice(1).replace(/[/:]/g, '_')}-${width}.jpg`;
          await page.screenshot({ path: join(SHOTS, role, name), type: 'jpeg', quality: 60 });
          if (allowed) {
            if (NOT_OPEN.test(st.text)) bad('says "not open to you" to someone who may see it');
            if (st.building) bad('still shows "This part is being built"');
            if (st.text.length < 30) bad('looks blank');
          } else if (!NOT_OPEN.test(st.text)) {
            bad(`opened for a ${role}, who should not see it (needs ${item.perm})`);
          }
          if (st.wide > 1) bad(`scrolls sideways by ${st.wide}px`);
        }
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
  }
  return { pages, problems };
}

// ------------------------------------------------------------------ main

async function main() {
  console.log(`Release build: ${BIN}`);
  let server = null;
  let base = process.env.HQ_E2E_URL ? process.env.HQ_E2E_URL.replace(/\/$/, '') : null;
  let ownerLink = process.env.HQ_E2E_LINK || null;
  let port = PORT_BASE;
  const needServer = ['crawl', 'demo', 'story', 'notes'].some(wanted);
  if (needServer && !base) {
    port = await nextFreePort(PORT_BASE);
    server = await startServer(join(BIN, 'campaign-hq'), port, ['--dev', '--demo']);
    base = server.base;
    await quietCalls(base);
    const m = server.log().match(/^\s*owner\s+.*?(https?:\/\/\S+\/auth\/link\/\S+)/m);
    if (m) ownerLink = m[1];
    console.log(`Server: ${base} (sample campaign, dev sign-in on)`);
  }

  try {
    if (wanted('crawl')) {
      console.log('\n== crawl');
      const { pages, problems } = await crawl(base);
      for (const p of problems.slice(0, 60)) console.log(`  FAIL ${p}`);
      if (problems.length > 60) console.log(`  ... and ${problems.length - 60} more`);
      record('crawl', problems.length === 0, `${pages} page loads, ${problems.length} problem(s)`);
    }
    if (wanted('demo')) {
      console.log('\n== demo.mjs (real server)');
      const r = await runScript('demo', { HQ_E2E_URL: base, HQ_E2E_ALL_PHONE: '1' });
      r.fails.forEach((l) => console.log(`  ${l.trim()}`));
      record('demo', r.code === 0, `${r.seconds} s`);
    }
    if (wanted('story')) {
      console.log('\n== story.mjs (real server)');
      if (!ownerLink) record('story', false, 'no owner sign-in link (set HQ_E2E_LINK)');
      else {
        const r = await runScript('story', { HQ_E2E_URL: base, HQ_E2E_LINK: ownerLink });
        r.fails.forEach((l) => console.log(`  ${l.trim()}`));
        record('story', r.code === 0, `${r.seconds} s`);
      }
    }
    if (wanted('notes')) {
      console.log('\n== notes.mjs (real server)');
      const r = await runScript('notes', { HQ_E2E_URL: base });
      r.fails.forEach((l) => console.log(`  ${l.trim()}`));
      if (r.code !== 0 && !r.fails.length) console.log(r.tail.replace(/^/gm, '  '));
      record('notes', r.code === 0, `${r.seconds} s`);
    }
  } finally {
    await stopServer(server);
  }

  for (const m of MODULE_SCRIPTS) {
    if (!wanted(m.script)) continue;
    console.log(`\n== ${m.script}.mjs (${m.example || m.bin})`);
    let s = null;
    try {
      const p = await nextFreePort(port + 1);
      s = await startServer(m.bin ? join(BIN, m.bin) : join(BIN, 'examples', m.example), p, m.args || [], { ...(m.demo === false ? { HQ_DEMO: '0' } : {}), ...(m.env || {}) });
      if (m.bin && m.script !== 'calls') await quietCalls(s.base);
      const r = await runScript(m.script, { HQ_E2E_URL: s.base });
      r.fails.forEach((l) => console.log(`  ${l.trim()}`));
      if (r.code !== 0 && !r.fails.length) console.log(r.tail.replace(/^/gm, '  '));
      record(m.script, r.code === 0, `${r.seconds} s`);
    } catch (e) {
      record(m.script, false, e.message.split('\n')[0]);
    } finally {
      await stopServer(s);
    }
  }

  if (wanted('kit')) {
    console.log('\n== kit.mjs');
    if (!(await portFree(4724))) record('kit', false, 'port 4724 is busy');
    else {
      const r = await runScript('kit', {});
      r.fails.forEach((l) => console.log(`  ${l.trim()}`));
      record('kit', r.code === 0, `${r.seconds} s`);
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} of ${results.length} parts passed${failed.length ? `; failed: ${failed.map((f) => f.part).join(', ')}` : ''}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); stopAll(); process.exit(2); });
