// End-to-end check for People, Lists, Pathways, Texts and Mass messages, against the full server with the sample
// campaign (all.mjs starts one for it):
//
//   HQ_PORT=4830 $CARGO_TARGET_DIR/release/campaign-hq --dev --demo          (in campaign-hq/)
//   HQ_E2E_URL=http://localhost:4830 node tests/e2e/outreach.mjs
//
// The owner finds someone, adds a note and a tag, filters by notes, makes a list, moves a card along a pathway, adds a
// person to it, checks which numbers are landlines, answers a text, writes a mass text to a list, sees it on the phone,
// sends it (practice: nothing leaves the computer), then sends one person to person. A viewer sees none of it.
// Checked at 1440 and 390 px for console errors and sideways scrolling.

import { mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = join(dirname(fileURLToPath(import.meta.url)), 'shots', 'outreach');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4830').replace(/\/$/, '');
const failures = [];
let refused = false; // while a refusal is what we are checking for
const check = (cond, msg) => { console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failures.push(msg); };

await mkdir(SHOTS, { recursive: true });
const browser = await chromium.launch();

async function signIn(role, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(6000);
  p.on('pageerror', (e) => check(false, `page error on ${p.url()}: ${e.message}`));
  p.on('response', (r) => { if (refused && r.status() === 403) return; if (r.status() >= 400 && r.url().includes('/api/')) check(false, `${r.status()} ${r.url()}`); });
  await p.goto(`${BASE}/dev/login?as=${role}`, { waitUntil: 'networkidle' });
  return p;
}
const flat = async (p, what) => { const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); check(over <= 1, `${what}: no sideways scrolling`); };
const shot = (p, n) => p.screenshot({ path: join(SHOTS, `${n}.png`) });
const get = (p, u) => p.evaluate(async (x) => (await fetch(x)).json(), u);

async function owner(width) {
  const w = width > 500 ? 'laptop' : 'phone';
  const p = await signIn('owner', width);
  console.log(`-- owner, ${w}`);
  // People: open someone, note, tag.
  // (someone whose name nobody else has: the made-up people change with the date, and two can share one)
  let who; let skip = width > 500 ? 0 : 1;
  for (const x of (await get(p, '/api/people?q=example&can=text&kind=person&limit=30')).items) {
    if ((await get(p, `/api/people?q=${encodeURIComponent(x.name)}`)).items.length === 1 && skip-- === 0) { who = x; break; }
  }
  await p.goto(`${BASE}/people`);
  await p.getByPlaceholder(/Search names/).fill(who.name);
  await p.getByText(who.name, { exact: true }).first().click();
  const drawer = p.getByRole('dialog');
  await drawer.getByPlaceholder('Add a note for your team').fill(`Loves yard signs ${w}`);
  await drawer.getByRole('button', { name: 'Save note' }).click();
  await drawer.getByText(`Loves yard signs ${w}`).first().waitFor();
  check(true, 'a note shows on the contact straight away');
  await shot(p, `${w}-contact`);
  const noted = await get(p, `/api/people?q=${encodeURIComponent(`signs ${w}`)}`);
  check(noted.items.some((x) => x.id === who.id), 'searching the words of a note finds the person');
  await p.goto(`${BASE}/people`);
  await p.getByRole('button', { name: 'Has notes' }).click();
  await p.waitForURL(/noted=yes/);
  await p.waitForTimeout(500);
  await flat(p, 'People');
  await shot(p, `${w}-people`);

  // Lists.
  await p.goto(`${BASE}/lists`);
  await p.getByRole('button', { name: 'New list' }).first().click();
  const sheet = p.getByRole('dialog');
  await sheet.getByLabel('Name').fill(`Test list ${w}`);
  await sheet.getByLabel('Giving').selectOption('recurring');
  await sheet.getByRole('button', { name: /^(Save|Make|Create)/ }).click();
  await p.getByRole('heading', { name: `Test list ${w}` }).waitFor();
  const list = (await get(p, '/api/people/lists')).items.find((l) => l.name === `Test list ${w}`);
  check(list && list.count > 0, `the new list fills itself (${list && list.count})`);
  await flat(p, 'Lists');

  // Pathways: move a card with the arrow in its drawer.
  await p.goto(`${BASE}/pathways`);
  await p.getByRole('link', { name: 'Volunteers' }).click();
  await p.locator('.kc').first().waitFor();
  const before = await p.locator('.kb-col').nth(1).locator('.kc').count();
  await p.locator('.kb-col').first().locator('.kc').first().click();
  await p.getByRole('dialog').getByRole('button', { name: /next|forward/i }).first().click();
  await p.waitForFunction((n) => document.querySelectorAll('.kb-col')[1].querySelectorAll('.kc').length === n + 1, before);
  check(true, 'the arrow moves a card to the next column');
  await p.keyboard.press('Escape');
  await p.locator('.kb-add').first().click();
  await p.getByRole('dialog').getByRole('button', { name: 'Someone new' }).click();
  const fresh = p.getByRole('dialog', { name: 'Add a contact' });
  await fresh.getByLabel('Name', { exact: true }).fill(`Testy Card ${w}`);
  await fresh.getByRole('button', { name: 'Add', exact: true }).click();
  await p.locator('.kc', { hasText: `Testy Card ${w}` }).waitFor();
  check(true, 'someone new gets a card');
  await p.waitForTimeout(400);
  await flat(p, 'Pathway');
  await shot(p, `${w}-pathway`);

  // Someone who never agreed to texts gets a one-line warning before anything is written.
  const met = await p.evaluate(async (n) => { const { api } = await import('/js/lib/api.js'); return (await api.post('/api/people', { name: n, phone: `30355501${Math.floor(10 + Math.random() * 89)}`, kind: 'person' })).id; }, `Met At Fair ${w}`);
  await p.goto(`${BASE}/inbox/texts?person=${met}`);
  await p.getByText('They never agreed to texts.', { exact: false }).waitFor();
  check(true, 'a warning shows before texting someone who never agreed');

  // Texts.
  await p.goto(`${BASE}/inbox/texts`);
  await p.locator('.tx-list li button').nth(1).click();
  await p.getByRole('textbox', { name: 'Text message' }).fill(`On our way ${w}`);
  await p.locator('.tx-box button[type=submit]').click();
  await p.locator('.tx-lines').getByText(`On our way ${w}`).waitFor();
  check(true, 'a text goes into the talk');
  await flat(p, 'Texts');
  await shot(p, `${w}-texts`);

  // A mass text to that list.
  await p.goto(`${BASE}/outreach?new=sms&list=${list.id}`);
  await p.waitForURL(/\/outreach\/[^/?]+$/);
  await p.getByLabel('Message', { exact: true }).fill('Hi {first_name}, see you Saturday at 10?');
  await p.waitForTimeout(1500);
  const said = await p.locator('.wr-see').innerText();
  check(/see you Saturday/.test(said) && /STOP/.test(said) && /Paid for by/i.test(said), 'the phone shows the text with who paid and how to stop');
  check(!/\{first_name\}/.test(said), 'the first name is filled in');
  await flat(p, 'New text');
  await shot(p, `${w}-write`);
  // Practice texts ignore texting hours, and the screen says so.
  check(await p.getByText('Practice sends go at any hour').count() > 0, 'practice says it ignores texting hours');
  // A double click on the button leaves the question open: the second click must not close it or answer it.
  await p.getByRole('button', { name: /^(Send it|Ask for a yes)$/ }).dblclick();
  await p.waitForTimeout(700);
  check(await p.getByRole('alertdialog').count() === 1, 'a double click leaves the question open');
  await p.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await p.getByRole('alertdialog').waitFor({ state: 'detached' });
  await p.getByRole('button', { name: /^(Send it|Ask for a yes)$/ }).click();
  await p.getByRole('alertdialog').or(p.getByRole('dialog')).getByRole('button', { name: /^(Send|Ask)$/ }).click();
  await p.locator('.rs, .hq-badge', { hasText: /Sent|Sending|Waiting for a yes/ }).first().waitFor();
  const id = p.url().split('/').pop();
  let b = await get(p, `/api/outreach/blasts/${id}`);
  if (b.status === 'waiting') {
    const ap = (await get(p, '/api/team/approvals')).items.find((a) => a.ref_id === id || (a.link || '').includes(id));
    check(!!ap, 'it waits under Approvals');
    if (ap) await p.evaluate(async (x) => fetch(`/api/team/approvals/${x}/decide`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-HQ-Request': '1' }, body: '{"decision":"approve"}' }), ap.id);
  }
  for (let i = 0; i < 20 && !(b.stats.sent > 0); i++) { await p.waitForTimeout(1000); b = await get(p, `/api/outreach/blasts/${id}`); }
  check(b.stats.sent > 0 && b.practice, `it goes out in practice mode only (${b.stats.sent} of ${b.stats.total})`);
  await p.waitForTimeout(500);
  await flat(p, 'Results');
  await shot(p, `${w}-results`);

  await p.goto(`${BASE}/outreach`);
  await p.locator('.bl li').first().waitFor();
  await flat(p, 'Mass messages');
  await p.context().close();
}

async function viewer() {
  console.log('-- viewer');
  const p = await signIn('viewer', 1440);
  refused = true;
  const got = await p.evaluate(async () => Promise.all(['/api/people', '/api/people/lists', '/api/people/export.csv'].map(async (u) => (await fetch(u)).status)));
  refused = false;
  check(got.every((s) => s === 403), `a viewer cannot read contacts (${got})`);
  check(!(await p.getByRole('link', { name: 'People', exact: true }).count()), 'and has no People in the menu');
  await p.context().close();
}

const outcomes = await Promise.allSettled([owner(1440), viewer()]);
outcomes.push(...await Promise.allSettled([owner(390)]));
for (const o of outcomes) if (o.status === 'rejected') check(false, String(o.reason && o.reason.message).split('\n').slice(0, 4).join(' | '));
await browser.close();
if (failures.length) { console.log(`\n${failures.length} failed:\n${failures.join('\n')}`); process.exit(1); }
console.log('\nOutreach e2e passed.');
