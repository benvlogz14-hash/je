// Call time: the full screen for the candidate, ActBlue in its own window (a stand-in page here), "how many calls",
// and what the team sees. Run: node tests/e2e/calls.mjs http://localhost:<port> [shots dir]   (a --dev --demo server)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = (process.env.HQ_E2E_URL || process.argv[2] || 'http://localhost:4800').replace(/\/$/, ''); const SHOTS = process.argv[3];
const bad = []; const ok = (c, m) => { console.log(c ? '  ok  ' : '  FAIL', m); if (!c) bad.push(m); };
const b = await chromium.launch();
async function as(role, opts = {}) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'America/Denver', ...opts });
  await ctx.route(/actblue\.com/, (r) => r.fulfill({ contentType: 'text/html', body: '<title>ActBlue stand-in</title><h1>Call Time</h1>' }));
  const p = await ctx.newPage(); p.setDefaultTimeout(9000);
  p.on('pageerror', (e) => bad.push(`${role}: ${e.message}`));
  await p.goto(`${BASE}/dev/login?as=${role}`); await p.waitForSelector('.home-desk');
  await p.waitForTimeout(700);
  const big = p.locator('.home-bigsheet');
  if (await big.count()) { await p.keyboard.press('Escape'); await big.waitFor({ state: 'detached' }); }
  return p;
}
const shot = (p, n) => (SHOTS ? p.screenshot({ path: `${SHOTS}/calls-${n}.png` }) : null);
const call = (p, method, path, body) => p.evaluate(async ([m, u, x]) => {
  const r = await fetch(u, { method: m, headers: { 'content-type': 'application/json', 'x-hq-request': '1' }, body: x && JSON.stringify(x) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, path, body]);

const owner = await as('owner');
await call(owner, 'PATCH', '/api/schedule/calls/settings', { on: true, url: '' });
const cand = await as('candidate');
const tz = (await call(owner, 'GET', '/api/schedule/settings')).body.time_zone;
const at = (min) => {
  const f = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(Date.now() + min * 60000)).map((x) => [x.type, x.value]));
  return { date: `${f.year}-${f.month}-${f.day}`, time: `${f.hour}:${f.minute}` };
};
const block = async (from, to) => {
  const [s, e] = [at(from), at(to)];
  const r = await call(owner, 'POST', '/api/schedule/events', { title: 'Call time', type_key: 'call_time', date: s.date, start_time: s.time, end_time: e.time });
  if (r.status !== 201) bad.push(`event: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

// The sample calendar: one call time per time slot, and the same story about Google wherever it is told.
{
  const day = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  const items = (await call(cand, 'GET', `/api/schedule/events?from=${day(0)}&to=${day(14)}`)).body.items.filter((e) => e.title === 'Call time');
  const slots = items.map((e) => `${e.start_date} ${e.start_time}`);
  ok(slots.length > 3 && new Set(slots).size === slots.length, `no two call time blocks at the same hour (${slots.length})`);
  await cand.goto(`${BASE}/schedule`); await cand.getByText('Your calendar link is connected').waitFor();
  ok(true, 'a calendar link is not called Google Calendar being connected');
  await cand.goto(`${BASE}/`); await cand.waitForSelector('.home-desk');
  await owner.goto(`${BASE}/settings/connections/google`);
  await owner.getByText('This address only works on this computer').waitFor();
  ok(true, 'the phone address says it only works on this computer');
  // Send to the candidate: a calendar event.
  await owner.goto(`${BASE}/`); await owner.waitForSelector('.home-desk');
  await owner.getByRole('button', { name: /^Send to / }).first().click();
  const d = owner.getByRole('dialog');
  await d.getByText('A calendar event').click();
  await d.getByLabel('What is it').fill('Coffee with the teachers');
  await d.getByLabel('Day', { exact: true }).fill(day(3));
  await d.getByLabel('From', { exact: true }).fill('16:00');
  await d.getByLabel('To', { exact: true }).fill('17:00');
  await d.getByRole('button', { name: 'Add to the calendar' }).click();
  await d.waitFor({ state: 'detached' });
  const sent = (await call(cand, 'GET', `/api/schedule/events?from=${day(3)}&to=${day(3)}`)).body.items.find((e) => e.title === 'Coffee with the teachers');
  ok(!!sent && !!sent.for_user_id && sent.start_time === '16:00', "it is on the candidate's calendar");
}

ok(await owner.locator('.calls-team').isVisible(), 'the team has a Call time card');
ok(await cand.locator('.calls-mine').isVisible(), 'the candidate has a Call time card');
await shot(cand, 'home');

// The Call time button, right under Home: straight to ActBlue, and it leaves a block later today alone.
const go = cand.locator('.hq-nav .hq-nav__item--go');
ok(await cand.locator('.hq-nav__list').first().locator('li').nth(1).locator('.hq-nav__item--go').count() === 1, 'Call time is right under Home');
ok((await cand.locator('.hq-nav a[href="/fundraising/calltime"]').count()) === 0, 'there is only one Call time in the menu');
ok((await owner.locator('.hq-nav__item--go').count()) === 0, "the team's menu has no such button");
const soon = Number(at(0).time.slice(0, 2)) < 21 ? await block(120, 170) : null;
await cand.waitForTimeout(800);
const [direct] = await Promise.all([cand.waitForEvent('popup'), go.click()]);
await direct.waitForLoadState();
ok(direct.url().startsWith('https://secure.actblue.com/'), 'one press on Call time opens ActBlue');
await direct.close();
await cand.locator('.calls-screen').getByLabel('How many calls').fill('3');
await cand.locator('.calls-screen').getByRole('button', { name: "I'm done" }).click();
await cand.locator('.calls-screen').waitFor({ state: 'detached' });
if (soon) {
  const v = (await call(cand, 'GET', '/api/schedule/calls/now')).body;
  const id = (soon.event || soon).id;
  ok(v.block && v.block.event_id === id, "calling early does not use up today's later block");
  await call(owner, 'DELETE', `/api/schedule/events/${id}`);
} else console.log('  skip the later block check (too late in the day)');

// A block starts: the screen comes up on the candidate's screen alone, without a reload.
await block(1, 40);
const screen = cand.locator('.calls-screen');
await screen.waitFor({ timeout: 8000 });
ok((await owner.locator('.calls-screen').count()) === 0, 'nobody else gets the full screen');
await cand.waitForTimeout(400); await shot(cand, 'ask');
const [pop] = await Promise.all([cand.waitForEvent('popup'), screen.getByRole('button', { name: 'Start my calls' }).click()]);
await pop.waitForLoadState();
ok(pop.url().startsWith('https://secure.actblue.com/'), `ActBlue opened (${pop.url()})`);
ok(await pop.evaluate(() => window.opener === null), 'ActBlue cannot reach back into our page');
await screen.getByText('How many calls did you make?').waitFor();
await owner.locator('.calls-team').getByText('Calling now').waitFor({ timeout: 8000 });
ok(true, 'the team sees Calling now');
await pop.close();
await screen.getByRole('button', { name: 'Hide this for now' }).click();
ok(await cand.locator('.calls-pill').isVisible(), 'hidden, a small reminder stays');
await cand.locator('.calls-pill button').click();
await screen.getByRole('button', { name: 'One more' }).click();
await screen.getByLabel('How many calls').fill('12');
await cand.waitForTimeout(400); await shot(cand, 'done');
await screen.getByRole('button', { name: "I'm done" }).click();
await screen.waitFor({ state: 'detached' });
await owner.locator('.calls-team').getByText('12 calls', { exact: true }).waitFor({ timeout: 8000 });
ok(true, 'the team sees 12 calls');
await owner.locator('.calls-team').scrollIntoViewIfNeeded(); await shot(owner, 'team');

// Later, and can't today.
await block(2, 50);
await screen.waitFor({ timeout: 8000 });
await cand.waitForTimeout(400);
await cand.keyboard.press('Escape');
await screen.waitFor({ state: 'detached' });
ok(true, 'Escape means in 10 minutes');
await cand.waitForTimeout(500);
await cand.reload(); await cand.waitForTimeout(1500);
ok((await screen.count()) === 0, 'still quiet after a reload while waiting 10 minutes');

// Setting it up: only ActBlue addresses, and a look at the screen that saves nothing.
await owner.getByRole('button', { name: 'Set up call time' }).click();
await owner.getByLabel(/ActBlue Call Time address/).fill('https://example.com/');
await owner.getByRole('button', { name: 'Save', exact: true }).click();
await owner.getByText(/Please paste the address of your ActBlue/).waitFor();
await shot(owner, 'setup');
ok(true, 'another address is refused in plain words');
await owner.getByLabel(/ActBlue Call Time address/).fill('https://secure.actblue.com/sample/call-time');
await owner.getByRole('button', { name: 'Save', exact: true }).click();
await owner.locator('.hq-sheet').waitFor({ state: 'detached' });
await owner.getByRole('button', { name: 'Set up call time' }).click();
await owner.getByRole('button', { name: 'See the screen' }).click();
await owner.locator('.calls-screen__sample').waitFor();
ok((await owner.getByText('[object').count()) === 0, 'the Saved message reads as words');
await owner.waitForTimeout(600); await shot(owner, 'sample');
await owner.locator('.calls-screen__sample button').click();
ok((await owner.locator('.calls-screen').count()) === 0, 'the look at the screen closes');

// In the desktop app (its bridge stood in): a small panel beside ActBlue that moves, shrinks and finishes in one press.
const desk = await as('candidate', { viewport: { width: 1366, height: 768 } });
await desk.addInitScript(() => { window.campaignHQ = { desktop: true }; });
await desk.reload(); await desk.waitForSelector('.home-desk'); await desk.waitForTimeout(700);
const ask = desk.locator('.calls-screen');
await ((await ask.count()) ? ask : desk.locator('.calls-mine')).getByRole('button', { name: 'Start my calls' }).click();
const panel = desk.getByRole('dialog', { name: 'Your calls' });
await panel.waitFor();
const before = await panel.boundingBox();
await desk.mouse.move(before.x + 40, before.y + 30); await desk.mouse.down(); await desk.mouse.move(300, 200, { steps: 4 }); await desk.mouse.up();
ok((await panel.boundingBox()).x < before.x - 100, 'the small panel moves');
await panel.getByRole('button', { name: 'Shrink the panel' }).click();
ok((await panel.boundingBox()).height < 100, 'and shrinks');
await panel.getByRole('button', { name: 'Open the panel' }).click();
for (let i = 0; i < 4; i += 1) await panel.getByRole('button', { name: 'One more' }).click();
await shot(desk, 'panel');
await panel.getByRole('button', { name: 'Finish calls' }).click();
await panel.waitFor({ state: 'detached' });
await desk.waitForTimeout(800);
ok((await ask.count()) === 0, 'finished in one press: nothing asks again');
await owner.locator('.calls-team').getByText('4 calls', { exact: true }).first().waitFor({ timeout: 8000 });
ok(true, 'the team sees the number from the panel');
await desk.context().close();

// On a phone.
const ph = await as('candidate', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
await ph.locator('.calls-mine').scrollIntoViewIfNeeded();
const [tab] = await Promise.all([ph.waitForEvent('popup'), ph.locator('.calls-mine').getByRole('button', { name: 'Start my calls' }).click()]);
ok(tab.url().includes('/sample/call-time'), 'the saved address is the one that opens');
await tab.close(); await ph.locator('.calls-screen').waitFor(); await ph.waitForTimeout(500); await shot(ph, 'phone');
ok(await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the phone');
await ph.locator('.calls-screen').getByRole('button', { name: 'Hide this for now' }).click();
ok(await ph.locator('.hq-tabbar__item').nth(1).evaluate((e) => e.classList.contains('hq-tabbar__item--go')), 'Call time is next to Home on the phone'); await shot(ph, 'phone-pill');
await b.close();
console.log(bad.length ? `PROBLEMS\n${bad.join('\n')}` : 'all clean');
process.exit(bad.length ? 1 : 0);
