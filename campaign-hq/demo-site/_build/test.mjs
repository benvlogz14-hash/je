// Checks the static demo: every route at 1440 and 390 px, from a subfolder, with no server behind it.
//   node test.mjs <base url of demo-site/> <shots dir> <demo-site dir> [candidate]
// With `candidate` it checks the candidate's screens (the pages their simple view shows, and the rest of what they may open).
import { createRequire } from 'node:module';
import { readFile, mkdir } from 'node:fs/promises';
const require = createRequire('/opt/node22/lib/node_modules/');
const { chromium } = require('playwright');

const [BASE, SHOTS, DIR, WHO] = process.argv.slice(2);
await mkdir(SHOTS, { recursive: true });
const idx = JSON.parse(await readFile(DIR + '/demo-data/index.json', 'utf8'))[WHO === 'candidate' ? 'candidate' : 'files'];
const keys = Object.keys(idx);
const firstId = (prefix) => { const k = keys.find((x) => x.startsWith(prefix) && x.slice(prefix.length).split(/[/?]/)[0]); return k ? k.slice(prefix.length).split(/[/?]/)[0] : null; };

const browser = await chromium.launch();
const problems = [];
const say = (m) => { problems.push(m); console.log('  FAIL ' + m); };

const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
if (WHO === 'candidate') await ctx.addInitScript(() => { try { localStorage.setItem('hq.demo.view', 'candidate'); } catch {} });
const page = await ctx.newPage();
let where = '';
page.on('console', (m) => { if (m.type() === 'error') say(`${where} console: ${m.text()}`); });
page.on('pageerror', (e) => say(`${where} page error: ${e.message}`));
page.on('requestfailed', (r) => say(`${where} request failed: ${r.url()} ${r.failure() && r.failure().errorText}`));
page.on('response', (r) => { if (r.status() >= 400) say(`${where} ${r.status()} ${r.url()}`); });
page.on('request', (r) => {
  const u = new URL(r.url());
  if (u.origin !== new URL(BASE).origin && !/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) say(`${where} outside request: ${r.url()}`);
});

await page.goto(BASE + 'index.html');
await page.waitForSelector('.hq-topbar', { timeout: 15000 });
const ROUTES = await page.evaluate(async () => (await import('./js/pages/registry.js')).ROUTES);
const fill = {
  ':id@/fundraising/donors/:id': firstId('/api/fundraising/donors/'),
  ':id@/fundraising/calltime/:id': firstId('/api/fundraising/calltime/sheets/'),
  ':contactId@/inbox/:contactId': firstId('/api/inbox/conversations/'),
  ':id@/automations/people/:id': firstId('/api/inbox/contacts/'),
  ':id@/automations/flows/:id': firstId('/api/flows/'),
  ':id@/automations/broadcasts/:id': firstId('/api/broadcasts/'),
  ':id@/settings/connections/:id': 'actblue',
  ':id@/people/:id': firstId('/api/people/per'),
  ':id@/pathways/:id': firstId('/api/people/paths/'),
  ':id@/outreach/:id': firstId('/api/outreach/blasts/'),
  ':id@/field/lists/:id': firstId('/api/field/lists/'),
  ':id@/field/canvass/:id': firstId('/api/field/lists/'),
  ':id@/field/voters/:id': firstId('/api/field/voters/'),
};
const SKIP = new Set(['/login', '/setup', '/invite/:token', '/walk/:token']);
const visits = ROUTES.map((r) => r.path).filter((p) => !SKIP.has(p)).map((p) => {
  if (!p.includes(':')) return p;
  const m = p.match(/:[a-zA-Z]+/)[0];
  const id = fill[`${m}@${p}`];
  return id ? p.replace(m, id) : null;
}).filter(Boolean);
visits.push('/settings/connections/meta', '/settings/connections/google', '/settings/connections/ai');

const KEY = ['/', '/inbox/email', '/field', '/finance/compliance', '/settings/connections', '/schedule/routines', '/team/notes', '/team/stickies', '/fundraising', '/inbox', '/schedule', '/finance', '/automations/flows/'];
for (const width of [1440, 390]) {
  await page.setViewportSize({ width, height: width > 500 ? 1000 : 844 });
  for (const v of visits) {
    where = `${width} ${v}`;
    await page.goto(BASE + 'index.html#' + v);
    await page.waitForTimeout(150);
    await page.waitForFunction(() => !document.querySelector('.hq-page-loading, .hq-boot, [aria-busy="true"]'), null, { timeout: 8000 }).catch(() => say(`${where} still loading`));
    await page.waitForTimeout(400);
    const info = await page.evaluate(() => ({
      all: document.body.innerText,
      locked: /This page is not open to you/.test(document.body.innerText),
      problem: !!document.querySelector('.hq-problem'),
      built: /being built/i.test(document.body.innerText),
      empties: [...document.querySelectorAll('.hq-empty')].map((e) => e.innerText.trim().split('\n')[0]).slice(0, 3),
      text: (document.querySelector('main') || document.body).innerText.trim().length,
      wide: document.documentElement.scrollWidth > window.innerWidth + 1,
      pill: !!document.querySelector('.hq-pill--sample'),
    }));
    if (/\bjane\b|\bdoe\b/i.test(info.all)) say(`${where} still says Jane or Doe`);
    if (info.locked && WHO === 'candidate') continue;
    if (info.problem) say(`${where} shows a problem panel`);
    if (info.built) say(`${where} says being built`);
    if (info.text < 40) say(`${where} looks blank`);
    if (info.wide) say(`${where} scrolls sideways`);
    if (!info.pill && !['/simulator', '/welcome'].includes(v) && width > 500) say(`${where} no demo pill`);
    if (info.empties.length) console.log(`  note ${where} empty states: ${info.empties.join(' | ')}`);
    const shotName = KEY.find((k) => (k.endsWith('/') && k.length > 1 ? v.startsWith(k) : v === k));
    if (shotName !== undefined) await page.screenshot({ path: `${SHOTS}/${WHO || 'team'}-${width}-${(v.replace(/\//g, '_') || 'home').slice(0, 40)}.png`, fullPage: false });
  }
}

// Clicking around: the sidebar on a laptop, the tab bar on a phone, and in-page tabs.
where = 'nav 1440';
await page.setViewportSize({ width: 1440, height: 1000 });
await page.goto(BASE + 'index.html#/');
await page.waitForSelector('.hq-topbar');
const sideLinks = await page.locator('nav a[href^="#/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
console.log('sidebar links', sideLinks.length);
for (const href of sideLinks.slice(0, 12)) {
  await page.locator(`nav a[href="${href}"]`).first().click();
  await page.waitForTimeout(500);
  const h = await page.evaluate(() => location.hash);
  if (h !== href) say(`${where} clicking ${href} went to ${h}`);
}
// A tab under the title.
await page.goto(BASE + 'index.html#/schedule');
await page.waitForTimeout(800);
const tabLinks = await page.locator('main a[href^="#/schedule/"], .hq-tabs a[href^="#/schedule/"], header a[href^="#/schedule/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
console.log('schedule tab links', tabLinks.slice(0, 8));
if (tabLinks.length) {
  await page.locator(`a[href="${tabLinks[0]}"]`).first().click();
  await page.waitForTimeout(600);
  if (await page.evaluate(() => location.hash) !== tabLinks[0]) say('tab click did not move');
}
// A write: shows the demo note.
await page.goto(BASE + 'index.html#/team/tasks');
await page.waitForTimeout(1000);
// Reload keeps the page.
await page.reload();
await page.waitForTimeout(1000);
if (await page.evaluate(() => location.hash) !== '#/team/tasks') say('reload lost the page');

where = 'nav 390';
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(BASE + 'index.html#/');
await page.waitForTimeout(1000);
const phoneLinks = await page.locator('a[href^="#/"]').evaluateAll((as) => as.filter((a) => a.closest('.hq-tabbar, [class*=tabbar]')).map((a) => a.getAttribute('href')));
console.log('phone tab bar links', phoneLinks);
for (const href of phoneLinks) {
  await page.locator(`.hq-tabbar a[href="${href}"], [class*=tabbar] a[href="${href}"]`).first().click();
  await page.waitForTimeout(500);
  if (await page.evaluate(() => location.hash) !== href) say(`${where} clicking ${href}`);
}
await page.screenshot({ path: `${SHOTS}/390-after-tabbar.png` });

console.log(problems.length ? `${problems.length} problems` : 'all clean');
await browser.close();
