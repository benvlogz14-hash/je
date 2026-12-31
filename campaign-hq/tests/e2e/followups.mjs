// Follow-ups after call time: tap what happened beside ActBlue (a stand-in page), finish, look the messages over, change
// one, skip one, Send all, and what the team sets. Run: node tests/e2e/followups.mjs http://localhost:<port> [shots dir]
// (a --dev --demo server: the people are made up, so nothing leaves the computer).
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = (process.env.HQ_E2E_URL || process.argv[2] || 'http://localhost:4800').replace(/\/$/, ''); const SHOTS = process.argv[3];
const bad = []; const ok = (c, m) => { console.log(c ? '  ok  ' : '  FAIL', m); if (!c) bad.push(m); };
const b = await chromium.launch();
async function as(role, opts = {}, desktop = false) {
  const ctx = await b.newContext({ viewport: { width: 1366, height: 768 }, timezoneId: 'America/Denver', ...opts });
  // The floating window with a stand-in page, as in the clickable demo.
  if (desktop) await ctx.addInitScript(() => { window.hqCallPreview = true; });
  const p = await ctx.newPage(); p.setDefaultTimeout(9000);
  p.on('pageerror', (e) => bad.push(`${role}: ${e.message}`));
  p.on('response', (r) => { if (r.status() >= 500) bad.push(`${role}: ${r.status()} ${r.url()}`); });
  await p.goto(`${BASE}/dev/login?as=${role}`); await p.waitForSelector('.home-desk, .home-bento, .hq-page');
  await p.waitForTimeout(600);
  const big = p.locator('.home-bigsheet');
  if (await big.count()) { await p.keyboard.press('Escape'); await big.waitFor({ state: 'detached' }); }
  return p;
}
const shot = (p, n, o) => (SHOTS ? p.screenshot({ path: `${SHOTS}/followups-${n}.png`, ...o }) : null);
const noSide = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const call = (p, method, path, body) => p.evaluate(async ([m, u, x]) => {
  const r = await fetch(u, { method: m, headers: { 'content-type': 'application/json', 'x-hq-request': '1' }, body: x && JSON.stringify(x) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, path, body]);

const p = await as('candidate', {}, true);
ok(await p.locator('.fu-home').count() === 1, 'Home says messages are ready (the sample call time)');
await shot(p, 'home');

// Beside ActBlue.
await p.evaluate(() => window.dispatchEvent(new CustomEvent('hq:calls-start')));
const panel = p.locator('.callpanel');
await panel.waitFor();
await p.waitForTimeout(500);
await shot(p, 'panel');
const fits = await panel.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth; });
ok(fits, 'the panel is all on a 1366 x 768 screen');
await panel.getByRole('button', { name: 'Promised money' }).click();
ok(await p.getByText('Type who you called first.').count() > 0, 'a name is asked for first');
const people = (await call(p, 'GET', '/api/followups/find?q=a')).body.items.length;
ok(people === 0, 'one letter finds nobody');
const known = (await call(p, 'GET', '/api/people?limit=40&sort=name&source=donor&can=email')).body.items.filter((x) => x.can_email && /^[A-Za-z]+ [A-Za-z]+$/.test(x.name));
const [one, two] = [known[7], known[8]];
await p.locator('#fu-who').fill(one.name);
await p.locator('.fu-found li', { hasText: one.name }).first().click();
await shot(p, 'picked');
await panel.getByRole('button', { name: 'Promised money' }).click();
await panel.getByRole('button', { name: 'Save' }).click();
ok(await panel.getByText('How much did they promise?').count() === 1, 'a promise needs an amount');
await panel.getByRole('button', { name: '$100', exact: true }).click();
await shot(p, 'promise');
await panel.getByRole('button', { name: 'Save' }).click();
await panel.getByText('1 call written down').waitFor();
ok((await panel.locator('output').innerText()).startsWith('1'), 'it counts as a call');
// One tap for a voicemail to someone we know how to write to.
await p.locator('#fu-who').fill(two.name);
await p.locator('.fu-found li').first().waitFor();
await p.keyboard.press('Enter');
await panel.getByRole('button', { name: 'Left a voicemail' }).click();
await panel.getByText('2 calls written down').waitFor();
// Someone new, by hand, then a mistake taken back.
await p.locator('#fu-who').fill('Testy McCall');
await panel.getByRole('button', { name: 'We talked' }).click();
await panel.locator('input[type=email]').fill('testy@example.com');
await panel.locator('textarea').fill('Asked about the library hours');
await shot(p, 'new');
await panel.getByRole('button', { name: 'Save' }).click();
await panel.getByText('3 calls written down').waitFor();
await p.locator('#fu-who').fill('Oops Person');
await panel.getByRole('button', { name: 'Said no' }).click();
await panel.getByRole('button', { name: 'Save' }).click();
await panel.getByText('4 calls written down').waitFor();
await panel.locator('.fu-done summary').click();
await panel.getByRole('button', { name: 'Take back Oops Person' }).click();
await panel.getByText('3 calls written down').waitFor();
ok((await panel.locator('output').innerText()).startsWith('3'), 'taking one back takes the call off too');
// Hiding ActBlue keeps a half-written call.
await p.locator('#fu-who').fill('Half Written');
await panel.getByRole('button', { name: 'Promised money' }).click();
await panel.getByRole('button', { name: '$250', exact: true }).click();
await p.locator('.callwin').getByRole('button', { name: 'Hide' }).click();
ok(!(await panel.isVisible()), 'Hide puts the panel away too');
await p.getByRole('button', { name: 'Back to my calls' }).click();
ok(await panel.locator('.fu-more input').first().inputValue() === '250', 'and a half-written call is still there');
await panel.getByRole('button', { name: 'Go back' }).click();
await p.locator('#fu-who').fill('');
await panel.getByRole('button', { name: 'Shrink the panel' }).click();
ok(!(await panel.locator('.callpanel__body').isVisible()), 'the panel shrinks');
await panel.getByRole('button', { name: 'Open the panel' }).click();
await panel.getByRole('button', { name: 'Finish calls' }).click();

// Looking them over.
await p.waitForURL('**/followups');
const card = (n) => p.locator('.fu-card', { hasText: n });
await card('Testy McCall').waitFor();
await p.waitForTimeout(500);
await shot(p, 'review', { fullPage: true });
ok(await card(one.name).getByText('$100').count() > 0, 'the promise is in the message');
ok(await card('Testy McCall').getByText('Your note, not sent:').count() === 1, 'the note is shown, and marked as not sent');
ok(await noSide(p), 'nothing runs off the side');
await card('Testy McCall').getByRole('button', { name: 'Change' }).click();
await card('Testy McCall').locator('textarea').fill('Hi Testy, thank you for asking about the library hours.');
await shot(p, 'edit');
await card('Testy McCall').getByRole('button', { name: 'Save' }).click();
await card('Testy McCall').getByText('thank you for asking about the library').waitFor();
const before = await p.locator('.fu-card').count();
await card(two.name).getByRole('button', { name: "Don't send" }).click();
await card(two.name).waitFor({ state: 'detached' });
await p.locator('.fu-bar').getByRole('button', { name: `Send all ${before - 1}` }).click();
await p.locator('.fu-going').waitFor();
await shot(p, 'sending');
await p.locator('.fu-going').getByRole('button', { name: 'Stop' }).click();
await p.locator('.fu-bar').getByRole('button', { name: `Send all ${before - 1}` }).waitFor();
ok(true, 'Stop takes them back');
await p.locator('.fu-bar').getByRole('button').click();
await p.getByText('All done').waitFor({ timeout: 45000 });
const v = (await call(p, 'GET', '/api/followups')).body;
ok(v.items.length === 0 && v.sent.filter((x) => x.status === 'sent').length === before - 1, `${before - 1} went, once each`);
ok(v.sent.every((x) => x.practice), 'all of it practice: nothing left the computer');
await p.locator('.fu-sent summary').click();
await shot(p, 'done');

// In a plain browser, on the "How many calls" screen.
const q = await as('candidate', { viewport: { width: 390, height: 844 } });
await call(q, 'POST', '/api/schedule/calls/start', {});
await q.reload();
await q.getByRole('heading', { name: 'How many calls did you make?' }).waitFor();
await q.getByRole('button', { name: 'Write down who you called' }).click();
await q.locator('#fu-who').fill('Phoney Person');
await shot(q, 'phone-tap');
await q.locator('.calls-screen').getByRole('button', { name: 'We talked' }).click();
await q.locator('.calls-screen').getByRole('button', { name: 'Save' }).click();
await q.getByText('1 call written down').waitFor();
// Hidden, reloaded, and back: the call is still counted, and finishing opens her messages by itself.
await q.getByRole('button', { name: 'Hide this for now' }).click();
await q.reload();
await q.getByText('1 call written down').waitFor();
ok(await q.getByLabel('How many calls', { exact: true }).inputValue() === '1', 'a reload keeps the count');
await q.getByRole('button', { name: "I'm done" }).click();
await q.waitForURL('**/followups');
await q.getByText('There is no email or phone number for them.').waitFor();
await q.getByLabel('Email for Phoney Person').fill('phoney@example.com');
await q.getByRole('button', { name: 'Write', exact: true }).click();
await q.locator('.fu-card', { hasText: 'Phoney Person' }).waitFor();
await shot(q, 'phone-review');
ok(await noSide(q), 'it fits a phone');

// One that would go by itself is held while its words are changed.
const own = await as('owner');
await call(own, 'PATCH', '/api/followups/settings', { kind: 'voicemail', auto: true });
const someone = (await call(own, 'GET', '/api/people?limit=40&sort=name&source=donor&can=email')).body.items.filter((x) => x.can_email && /^[A-Za-z]+ [A-Za-z]+$/.test(x.name))[20];
await call(own, 'POST', '/api/followups/results', { person_id: someone.id, outcome: 'voicemail' });
await call(own, 'POST', '/api/followups/write', {});
await own.goto(`${BASE}/followups`);
await own.getByText('Going by themselves').waitFor();
await shot(own, 'by-itself');
await own.locator('.fu-card', { hasText: someone.name }).getByRole('button', { name: 'Change' }).click();
await own.locator('.fu-card textarea').waitFor();
const held = (await call(own, 'GET', '/api/followups')).body.items.find((i) => i.name === someone.name);
ok(held.status === 'waiting', 'it does not go while it is being changed');
ok((await own.locator('.fu-card textarea').inputValue()).includes('Hi '), 'and its words are in the box');
await own.getByRole('button', { name: 'Cancel' }).click();
await own.locator('.fu-bar').waitFor();
await call(own, 'PATCH', '/api/followups/settings', { kind: 'voicemail', auto: false });

// What the team sets.
const o = await as('owner');
await o.goto(`${BASE}/fundraising/followups`);
await o.getByText('The last 7 days').waitFor();
await shot(o, 'team', { fullPage: true });
await o.getByRole('button', { name: 'Words and settings' }).click();
const kind = o.locator('.fu-kind', { hasText: 'Promised money' });
await kind.waitFor();
await kind.getByRole('switch', { name: 'Send by itself' }).click();
await kind.getByText('Ten minutes after your calls.').waitFor();
await shot(o, 'settings');
await kind.getByRole('switch', { name: 'Send by itself' }).click();
await kind.getByText('Off: you look first').waitFor();
await kind.getByRole('button', { name: 'Change the words' }).click();
await o.getByText('Hi Alex,').first().waitFor();
await shot(o, 'words');
await o.getByLabel('Email', { exact: true }).fill('Hi {nmae}');
await o.locator('.hq-sheet').getByRole('button', { name: 'Save' }).click();
await o.getByText('We do not know the blank').waitFor();
ok(true, 'a mistyped blank is caught');
const w = await as('viewer');
ok((await call(w, 'GET', '/api/followups')).status === 403, 'a viewer sees none of it');
await b.close();
if (bad.length) { console.error(`\n${bad.length} problem(s):\n${bad.join('\n')}`); process.exit(1); }
console.log('\nFollow-ups: all good');
