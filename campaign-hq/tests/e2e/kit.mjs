// The UI kit's end-to-end check. Serves campaign-hq/web on port 4724 (no Rust needed), then opens the kit gallery and
// the app shell at 1440, 834 and 390 px wide, in pastel and grayscale. Fails on any console error, on any export named in
// docs/UI-KIT.md that the kit does not have, and on a few basic looks (touch targets, glass top bar, being-built panel).
// Screenshots go to tests/e2e/shots/kit/.
//
//   node campaign-hq/tests/e2e/kit.mjs
//
// The API is stubbed: /api/bootstrap answers with a made-up signed-in person on the sample campaign
// "Jane Doe for State Senate", so the shell draws without a server.

import { createServer } from 'node:http';
import { readFile, mkdir, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, extname, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const WEB = join(ROOT, 'web');
const SHOTS = join(HERE, 'shots', 'kit');
const PORT = 4724;
const BASE = `http://127.0.0.1:${PORT}`;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain' };

// ---- a tiny static server with the app's fallback: paths without a file extension get index.html ----
const server = createServer(async (req, res) => {
  const url = new URL(req.url, BASE);
  let path = decodeURIComponent(url.pathname);
  if (path.startsWith('/api/')) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"code":"not_found","message":"Not here"}}'); return; }
  const file = normalize(join(WEB, path));
  if (!file.startsWith(WEB)) { res.writeHead(403); res.end(); return; }
  try {
    let f = file;
    const s = await stat(f).catch(() => null);
    if (s && s.isDirectory()) f = join(f, 'index.html');
    else if (!s) {
      if (extname(path)) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return; }
      f = join(WEB, 'index.html');
    }
    const body = await readFile(f);
    res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (e) { res.writeHead(500); res.end(String(e)); }
});

const BOOT = {
  user: { id: 'u_1', name: 'Sam Rivera', email: 'sam@example.com', role: 'owner', title: 'Campaign manager', tone: 'sky', simple_view: false },
  campaign: { name: 'Jane Doe for State Senate', candidate_name: 'Jane Doe', timezone: 'America/New_York', sample_data: true },
  sample_data: true, version: '0.1.0',
  appearance: { theme: 'light', text_size: 0 },
  people_online: [{ id: 'u_1', name: 'Sam Rivera', tone: 'sky' }, { id: 'u_2', name: 'Alex Kim', tone: 'mint' }, { id: 'u_3', name: 'Jane Doe', tone: 'peach' }],
};

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);

async function stub(page, boot = BOOT) {
  // A live connection that stays open (the real one is a server-sent event stream the static server cannot give).
  await page.addInitScript(() => {
    window.EventSource = class {
      constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; if (this.onopen) this.onopen({}); }, 10); }
      addEventListener() {} removeEventListener() {} close() { this.readyState = 2; }
    };
  });
  await page.route('**/api/bootstrap', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(boot) }));
  await page.route('**/api/events', (r) => r.fulfill({ status: 200, contentType: 'text/event-stream', body: 'retry: 600000\n\n' }));
  await page.route('**/api/settings/appearance', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
}

function watch(page, label) {
  const errors = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // A page file that is not written yet is a 404 by design: the shell shows "This part is being built" for it.
    if (/\/js\/pages\/.+\.js/.test((m.location() || {}).url || '') && /404/.test(m.text())) return;
    // This static server has no API, so the real pages' own data calls are 404 here; the full crawl (all.mjs) checks them on a real server.
    if (/\/api\//.test((m.location() || {}).url || '') && /404/.test(m.text())) return;
    errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return () => { for (const e of errors) fail(`${label}: console error: ${e}`); if (!errors.length) ok(`${label}: no console errors`); };
}

// Every component and chart named in docs/UI-KIT.md.
function contractNames() {
  const md = readFileSync(join(ROOT, 'docs', 'UI-KIT.md'), 'utf8');
  const comp = md.slice(md.indexOf('## Components'), md.indexOf('## Icons'));
  const charts = md.slice(md.indexOf('## Charts'), md.indexOf('## Formatting'));
  const names = (s) => [...new Set([...s.matchAll(/`([A-Za-z][A-Za-z0-9]*)(?:\(|`)/g)].map((m) => m[1]).filter((n) => /^[A-Z]/.test(n) || ['toast', 'confirm', 'prompt'].includes(n)))];
  return { ui: names(comp), charts: names(charts) };
}

async function main() {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  await mkdir(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  const sizes = [[1440, 900, 'desktop'], [834, 1112, 'tablet'], [390, 844, 'phone']];
  try {
    // ---- exports ----
    {
      console.log('Exports named in docs/UI-KIT.md');
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const done = watch(page, 'exports');
      await page.goto(`${BASE}/dev/kit.html`);
      const want = contractNames();
      const have = await page.evaluate(async () => {
        const ui = await import('/js/ui/index.js'); const ch = await import('/js/lib/charts.js');
        return { ui: Object.keys(ui), charts: Object.keys(ch) };
      });
      const missUi = want.ui.filter((n) => !have.ui.includes(n));
      const missCh = want.charts.filter((n) => !have.charts.includes(n));
      if (missUi.length) fail(`UI kit is missing: ${missUi.join(', ')}`); else ok(`all ${want.ui.length} UI kit names exist`);
      if (missCh.length) fail(`charts are missing: ${missCh.join(', ')}`); else ok(`all ${want.charts.length} chart names exist`);
      done();
      await ctx.close();
    }

    // ---- the gallery ----
    for (const [w, h, tag] of sizes) {
      for (const theme of ['light', 'gray']) {
        console.log(`Gallery at ${w} px, ${theme}`);
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, colorScheme: theme === 'gray' ? 'dark' : 'light', serviceWorkers: 'block', hasTouch: tag === 'phone' });
        const page = await ctx.newPage();
        const done = watch(page, `gallery ${tag} ${theme}`);
        await page.goto(`${BASE}/dev/kit.html`);
        await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
        await page.waitForSelector('.kg-sections');
        await page.waitForTimeout(400);
        await page.screenshot({ path: join(SHOTS, `gallery-${tag}-${theme}.png`), fullPage: true });
        if (theme === 'light') {
          // Press things: a menu, a sheet, a toast, a chart point by keyboard.
          await page.getByRole('button', { name: 'Open a menu' }).click();
          await page.waitForSelector('[role="menu"]');
          await page.keyboard.press('ArrowDown');
          await page.keyboard.press('Escape');
          await page.getByRole('button', { name: 'Open a sheet' }).click();
          await page.waitForSelector('.hq-sheet-wrap.is-open');
          await page.waitForTimeout(450);
          await page.screenshot({ path: join(SHOTS, `gallery-${tag}-sheet.png`) });
          await page.keyboard.press('Escape');
          await page.waitForTimeout(450);
          if (await page.locator('.hq-sheet-wrap').count()) fail(`gallery ${tag}: the sheet did not close with Escape`); else ok(`gallery ${tag}: sheet opens and closes`);
          await page.getByRole('button', { name: 'Toast with undo' }).click();
          await page.waitForSelector('.hq-toast');
          const hit = page.locator('.hq-chart__hit').first();
          await hit.focus();
          await page.keyboard.press('End');
          await page.waitForSelector('.hq-chart__tip');
          ok(`gallery ${tag}: chart reads by keyboard`);
          const confirmBtn = page.getByRole('button', { name: 'Confirm' });
          await confirmBtn.click();
          await page.waitForSelector('[role="alertdialog"]');
          await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
          await page.waitForTimeout(400);
          if (tag === 'phone') {
            // Touch targets: every visible button and link in the gallery's controls is at least 44 px one way and 32 px the other,
            // except the documented small icon buttons (size sm) and inline links in text.
            const small = await page.evaluate(() => [...document.querySelectorAll('.kg-sections button, .kg-sections a[href], .kg-sections [role="switch"], .kg-sections input')]
              .filter((el) => {
                const r = el.getBoundingClientRect();
                if (r.width < 2 || el.closest('.hq-chart, .hq-heat, .hq-states, .hq-phone, .kg-states, .hq-legend, .kg-icons')) return false;
                // A drawn-small control may carry a bigger invisible hit area (::after with negative insets).
                let w = r.width; let h = r.height;
                for (const pseudo of ['::before', '::after']) {
                  const a = getComputedStyle(el, pseudo);
                  if (a.content === 'none' || a.position !== 'absolute' || (pseudo === '::after' && el.dataset.tip !== undefined)) continue;
                  const px = (v) => (v.endsWith('px') ? -parseFloat(v) : 0);
                  w = Math.max(w, r.width + Math.max(0, px(a.left)) + Math.max(0, px(a.right))); h = Math.max(h, r.height + Math.max(0, px(a.top)) + Math.max(0, px(a.bottom)));
                }
                if (el.matches('input[type=checkbox], input[type=radio]')) return w < 44;
                return h < 36 || (h < 44 && w < 44);
              })
              .map((el) => `${el.tagName.toLowerCase()}.${el.className.baseVal ?? el.className} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)}" ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`));
            if (small.length) fail(`gallery phone: small touch targets: ${small.slice(0, 12).join('; ')}`); else ok('gallery phone: touch targets');
          }
        }
        done();
        await ctx.close();
      }
    }

    // ---- the shell ----
    for (const [w, h, tag] of sizes) {
      for (const theme of ['light', 'gray']) {
        console.log(`Shell at ${w} px, ${theme}`);
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, colorScheme: theme === 'gray' ? 'dark' : 'light', serviceWorkers: 'block', hasTouch: tag === 'phone' });
        const page = await ctx.newPage();
        await stub(page, { ...BOOT, appearance: { theme, text_size: 0 } });
        const done = watch(page, `shell ${tag} ${theme}`);
        for (const path of ['/', '/fundraising', '/finance/budget', '/inbox', '/automations/growth', '/schedule', '/team/approvals', '/settings/connections']) {
          await page.goto(`${BASE}${path}`);
          await page.waitForSelector('.hq-shell');
          await page.waitForSelector('.hq-building, .hq-page__body > *', { timeout: 8000 }).catch(() => fail(`shell ${tag}: ${path} drew nothing`));
          await page.waitForTimeout(250);
          const room = await page.evaluate(() => document.documentElement.dataset.room);
          const name = path === '/' ? 'home' : path.slice(1).replace(/\//g, '-');
          if (theme === 'light' || ['/', '/fundraising', '/inbox'].includes(path)) await page.screenshot({ path: join(SHOTS, `shell-${tag}-${theme}-${name}.png`) });
          if (path === '/fundraising' && room !== 'mint') fail(`shell ${tag}: Fundraising room is ${room}, not mint`);
        }
        if (theme === 'light') {
          // The large title slides under the glass top bar as the page scrolls.
          await page.goto(`${BASE}/fundraising`);
          await page.waitForSelector('.hq-building, .hq-page__body > *'); // Fundraising is a real page now, not "being built"
          await page.evaluate(() => { const s = document.createElement('div'); s.style.height = '1600px'; document.querySelector('.hq-page__body').appendChild(s); });
          await page.mouse.wheel(0, 400);
          await page.waitForTimeout(400);
          const glass = await page.evaluate(() => Number(getComputedStyle(document.querySelector('.hq-topbar__glass')).opacity));
          if (glass < 0.9) fail(`shell ${tag}: the top bar did not turn to glass on scroll (${glass})`); else ok(`shell ${tag}: top bar turns to glass`);
          await page.screenshot({ path: join(SHOTS, `shell-${tag}-scrolled.png`) });
          await page.mouse.wheel(0, -2000);
          // Search
          await page.getByRole('button', { name: 'Search' }).click();
          await page.waitForSelector('.hq-search');
          await page.keyboard.type('budget');
          await page.waitForTimeout(300);
          await page.screenshot({ path: join(SHOTS, `shell-${tag}-search.png`) });
          await page.keyboard.press('Enter');
          await page.waitForURL('**/finance/budget');
          ok(`shell ${tag}: search finds a page and opens it`);
          // Bell and sample data
          await page.getByRole('button', { name: /^Alerts/ }).click();
          await page.waitForSelector('.hq-bell__panel');
          await page.keyboard.press('Escape');
          await page.getByRole('button', { name: 'Sample data' }).click();
          await page.waitForSelector('.hq-pop-note');
          await page.keyboard.press('Escape');
          ok(`shell ${tag}: bell and sample data pill open`);
          if (tag === 'phone') {
            await page.getByRole('button', { name: 'More', exact: true }).click();
            await page.waitForSelector('.hq-sheet-wrap.is-open');
            await page.waitForTimeout(450);
            await page.screenshot({ path: join(SHOTS, 'shell-phone-more.png') });
            await page.getByRole('link', { name: 'Team' }).click();
            await page.waitForURL('**/team');
            const tabH = await page.evaluate(() => Math.min(...[...document.querySelectorAll('.hq-tabbar__item')].map((e) => e.getBoundingClientRect().height)));
            if (tabH < 44) fail(`shell phone: tab bar items are ${tabH} px tall`); else ok('shell phone: tab bar items are big enough');
          } else {
            // The person menu: simple view.
            await page.getByRole('button', { name: /^You:/ }).click();
            await page.waitForSelector('[role="menu"]');
            await page.waitForTimeout(600);
            await page.screenshot({ path: join(SHOTS, `shell-${tag}-person.png`) });
            await page.keyboard.press('Escape');
          }
          // The candidate's simple view.
          await page.unroute('**/api/bootstrap');
          await page.route('**/api/bootstrap', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOOT, user: { ...BOOT.user, name: 'Jane Doe', role: 'candidate', title: 'Candidate', tone: 'peach', simple_view: true } }) }));
          await page.goto(`${BASE}/`);
          await page.waitForSelector('.hq-shell.is-simple');
          await page.waitForTimeout(250);
          await page.screenshot({ path: join(SHOTS, `shell-${tag}-simple.png`) });
          const navCount = await page.evaluate(() => document.querySelectorAll(innerWidth < 640 ? '.hq-tabbar__item' : '.hq-nav__item').length);
          if (navCount > 7) fail(`shell ${tag}: simple view shows ${navCount} places`); else ok(`shell ${tag}: simple view shows ${navCount} places`);
        }
        done();
        await ctx.close();
      }
    }

    // ---- reduced motion and transparency ----
    {
      console.log('Reduced motion and transparency');
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await stub(page);
      const done = watch(page, 'reduced');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`${BASE}/`);
      await page.waitForSelector('.hq-building, .hq-page__body > *');
      const dur = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--dur-3').trim());
      if (dur !== '1ms') fail(`reduced motion: --dur-3 is ${dur}`); else ok('reduced motion: motion is off');
      done();
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  if (failures.length) { console.log(`\n${failures.length} problem(s).`); process.exit(1); }
  console.log('\nAll kit checks passed.');
}

main().catch((e) => { console.error(e); server.close(); process.exit(1); });
