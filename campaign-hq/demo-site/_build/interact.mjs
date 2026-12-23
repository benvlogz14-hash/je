import { createRequire } from 'node:module';
const require = createRequire('/opt/node22/lib/node_modules/');
const { chromium } = require('playwright');
const BASE = process.argv[2]; const SH = process.argv[3];
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } }); const p = await ctx.newPage();
const probs = []; p.on('console', (m) => { if (m.type() === 'error') probs.push(m.text()); }); p.on('pageerror', (e) => probs.push(e.message));
p.on('response', (r) => { if (r.status() >= 400) probs.push(r.status() + ' ' + r.url()); });
const go = async (h) => { await p.goto(BASE + 'index.html#' + h); await p.waitForTimeout(1200); };
const toast = async () => p.evaluate(() => [...document.querySelectorAll('[class*=toast]')].map((t) => t.innerText).join(' | '));
// Inbox: open the first conversation.
await go('/inbox');
await p.getByText('Noah Green').first().click().catch((e) => probs.push('inbox click ' + e.message));
await p.waitForTimeout(1200);
console.log('inbox at', await p.evaluate(() => location.hash));
await p.screenshot({ path: SH + '/i-inbox-open.png' });
// Reply (a write).
const box = p.locator('main textarea').first();
if (await box.count()) { await box.fill('Thanks, see you Saturday!'); await p.locator('main button:has-text("Send")').last().click().catch((e) => probs.push('send click ' + e.message)); await p.waitForTimeout(700); console.log('after reply toast:', await toast()); await p.screenshot({ path: SH + '/i-inbox-reply.png' }); }
// Donor detail from the list.
await go('/fundraising/donors');
await p.locator('main a[href^="#/fundraising/donors/"], main tbody tr').first().click().catch((e) => probs.push('donor click ' + e.message));
await p.waitForTimeout(1200);
console.log('donor at', await p.evaluate(() => location.hash));
await p.screenshot({ path: SH + '/i-donor.png' });
// Schedule: click an event.
await go('/schedule?view=agenda');
const ev = p.locator('main [class*=event], main button:has-text("Call time")').first();
await ev.click().catch((e) => probs.push('event click ' + e.message));
await p.waitForTimeout(1000);
await p.screenshot({ path: SH + '/i-event.png' });
// Quick add on the schedule.
await go('/schedule');
await p.locator('input[aria-label="Add by typing"]').fill('Coffee with the union Friday 9am');
await p.waitForTimeout(800);
console.log('preview:', await p.locator('.sch-quick__preview').innerText().catch(() => 'none'));
await p.locator('form.sch-quick button[type=submit]').click(); await p.waitForTimeout(800);
console.log('after add toast:', await toast());
// Team chat: send a message.
await go('/team');
const comp = p.locator('main textarea, main [contenteditable=true]').first();
if (await comp.count()) { await comp.fill('Demo message to the team'); await comp.press('Enter'); await p.waitForTimeout(900); console.log('chat shows it:', await p.getByText('Demo message to the team').count()); await p.screenshot({ path: SH + '/i-chat.png' }); }
// Flows list then a flow.
await go('/automations');
await p.locator('button[aria-label="Open Welcome new people"]').first().click().catch((e) => probs.push('flow click ' + e.message));
await p.waitForTimeout(1500);
console.log('flow at', await p.evaluate(() => location.hash));
// Simulator: pick Marcus, type a comment.
await go('/simulator');
await p.screenshot({ path: SH + '/i-sim.png' });
// Search and bell.
await go('/');
await p.locator('button[aria-label="Search"]').first().click();
await p.keyboard.type('marcus'); await p.waitForTimeout(1200);
await p.screenshot({ path: SH + '/i-search.png' });
await p.keyboard.press('Escape');
await p.locator('button[aria-label^="Alerts"]').first().click(); await p.waitForTimeout(900);
await p.screenshot({ path: SH + '/i-bell.png' });
await p.keyboard.press('Escape');
// The pill's note.
await p.locator('.hq-pill--sample').first().click(); await p.waitForTimeout(500);
await p.screenshot({ path: SH + '/i-pill.png' });
// The candidate's own screen and back, from the button in the top bar.
await go('/');
await p.locator('.demo-switch').first().click(); await p.waitForTimeout(2000);
console.log('candidate home:', (await p.locator('h1').first().innerText().catch(() => '')), '| brief:', await p.locator('text=/Good (morning|afternoon|evening)/').count());
await p.screenshot({ path: SH + '/i-candidate.png' });
await go('/inbox/email'); await p.screenshot({ path: SH + '/i-candidate-email.png' });
// Call time: ActBlue's place in the floating window, hidden and brought back.
await p.locator('.hq-nav__item--go').click(); await p.locator('.callwin').waitFor({ timeout: 5000 }).catch((e) => probs.push('call window ' + e.message));
await p.waitForTimeout(500); await p.screenshot({ path: SH + '/i-callwindow.png' });
await p.locator('.callwin').getByRole('button', { name: 'Hide' }).click(); await p.locator('.callwin-open').click(); await p.waitForTimeout(300);
if (!(await p.locator('.callwin').isVisible())) probs.push('the call window did not come back');
await p.locator('.callwin').getByRole('button', { name: "I'm done" }).click(); await p.locator('.calls-screen').getByRole('button', { name: "I'm done" }).click(); await p.waitForTimeout(500);
await p.locator('.demo-switch').first().click(); await p.waitForTimeout(2000);
console.log('team home:', (await p.locator('h1').first().innerText().catch(() => '')));
// Back button.
await go('/finance'); await go('/team'); await p.goBack(); await p.waitForTimeout(800);
console.log('back to', await p.evaluate(() => location.hash), (await p.locator('h1').first().innerText().catch(() => '')));
console.log('problems', probs);
await b.close();
