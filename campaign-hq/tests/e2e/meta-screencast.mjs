// Records the in-app part of the screencast for Meta's App Review as one video, with captions on screen (Meta's
// reviewers watch without sound) and a large cursor so every click can be followed.
//
//   HQ_PORT=4300 HQ_DEMO=1 cargo run -p hq-server                (in campaign-hq/, prints one-time sign-in links)
//   HQ_E2E_URL=http://localhost:4300 HQ_E2E_LINK=<owner or admin link> node tests/e2e/meta-screencast.mjs
//
// On your real Campaign HQ (with your own Page connected), add --live: the script then uses your first connected
// Instagram or Facebook account instead of the phone simulator for the automation, and leaves out the simulator
// scenes (film those on a phone instead; see docs/meta-app-review/screencast.md). With --login it also opens a
// visible browser window and waits up to 5 minutes for you to finish Facebook Login, so the permission dialog is in
// the recording.
//
// What it shows, in order: the Meta card and Facebook Login, building a comment-to-message automation on one post,
// a supporter commenting the word (the public reply and the private message), the team inbox and a teammate's reply,
// HUMAN and STOP, the broadcast rule, deleting the supporter's data with a confirmation code, and the public privacy
// and deletion pages. The video is saved as tests/e2e/shots/meta-screencast/meta-app-review.mp4 (and .webm).
// Fails on console errors and failed requests, like the other end-to-end tests.

import { mkdir, rename, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.HQ_SCREENCAST_OUT || join(HERE, 'shots', 'meta-screencast');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4300').replace(/\/$/, '');
const LINK = process.env.HQ_E2E_LINK;
const LIVE = process.argv.includes('--live');
const LOGIN = process.argv.includes('--login');
const WORD = process.env.HQ_SCREENCAST_WORD || 'SIGN';
const problems = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) problems.push(msg); };

// Captions, a title card and a big cursor, drawn into every page the recording opens.
const OVERLAY = () => {
  const ready = () => {
    if (document.getElementById('mr-cap')) return;
    const cap = document.createElement('div');
    cap.id = 'mr-cap';
    cap.setAttribute('aria-hidden', 'true');
    cap.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);max-width:1100px;width:calc(100% - 80px);z-index:2147483646;'
      + 'background:rgba(20,22,30,.86);color:#fff;font:600 24px/1.35 -apple-system,system-ui,Inter,sans-serif;padding:16px 24px;border-radius:18px;'
      + 'text-align:center;pointer-events:none;transition:opacity .25s;opacity:0;box-shadow:0 8px 30px rgba(0,0,0,.25)';
    const card = document.createElement('div');
    card.id = 'mr-card';
    card.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:none;align-items:center;justify-content:center;flex-direction:column;gap:18px;'
      + 'background:#dceaff;color:#0b3a8c;font:700 44px/1.25 -apple-system,system-ui,Inter,sans-serif;text-align:center;padding:60px;pointer-events:none';
    const dot = document.createElement('div');
    dot.id = 'mr-dot';
    dot.style.cssText = 'position:fixed;left:-100px;top:-100px;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;z-index:2147483647;'
      + 'background:rgba(255,196,0,.45);border:3px solid rgba(20,22,30,.85);pointer-events:none;transition:transform .12s';
    document.documentElement.append(cap, card, dot);
    addEventListener('mousemove', (e) => { dot.style.left = `${e.clientX}px`; dot.style.top = `${e.clientY}px`; }, true);
    addEventListener('mousedown', () => { dot.style.transform = 'scale(.7)'; }, true);
    addEventListener('mouseup', () => { dot.style.transform = 'scale(1)'; }, true);
    const saved = sessionStorage.getItem('mr-cap');
    if (saved) { cap.textContent = saved; cap.style.opacity = '1'; }
  };
  window.__mrCap = (text) => {
    ready();
    const cap = document.getElementById('mr-cap');
    cap.textContent = text || '';
    cap.style.opacity = text ? '1' : '0';
    sessionStorage.setItem('mr-cap', text || '');
  };
  window.__mrCard = (title, sub) => {
    ready();
    const card = document.getElementById('mr-card');
    card.innerHTML = '';
    if (!title) { card.style.display = 'none'; return; }
    const h = document.createElement('div'); h.textContent = title;
    const p = document.createElement('div'); p.textContent = sub || ''; p.style.cssText = 'font-size:28px;font-weight:500;color:#1d1d1f;max-width:1000px';
    card.append(h, p); card.style.display = 'flex';
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', ready); else ready();
};

async function main() {
  if (!LINK) throw new Error('Set HQ_E2E_LINK to one of the sign-in links the server printed (owner or admin).');
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: !LOGIN });

  // Sign in outside the recording, then hand the session to the recorded window.
  const signin = await browser.newContext();
  const sp = await signin.newPage();
  const link = LINK.replace(/^https?:\/\/[^/]+/, BASE);
  await sp.goto(link);
  await sp.click('button[type=submit]');
  await sp.waitForURL((u) => !u.pathname.startsWith('/auth/link/'), { timeout: 5000 }).catch(() => {});
  if (new URL(sp.url()).pathname.startsWith('/auth/link/')) {
    // Some browsers send "Origin: null" from the sign-in page; use the link with this server's own origin instead.
    const res = await signin.request.post(link, { headers: { origin: BASE }, maxRedirects: 0 });
    if (res.status() >= 400) throw new Error(`The sign-in link did not work (${res.status()}). Use a fresh link from the server log.`);
  }
  const state = await signin.storageState();
  await signin.close();
  check(true, 'signed in');

  const rawDir = join(OUT, 'raw');
  await rm(rawDir, { recursive: true, force: true });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 810 },
    deviceScaleFactor: 4 / 3,
    recordVideo: { dir: rawDir, size: { width: 1920, height: 1080 } },
    bypassCSP: true,
    storageState: state,
  });
  await ctx.addInitScript(OVERLAY);
  const page = await ctx.newPage();
  // Known and reported to the Automations module: its post picker draws a Tile with size="sm" (a number is expected),
  // which logs "<svg> attribute width: Expected length". It is listed once instead of failing the recording.
  const known = /<svg> attribute (width|height): Expected length, "NaN"/;
  let knownSeen = false;
  page.on('console', (m) => {
    if (m.type() !== 'error' || /Failed to load resource/.test(m.text())) return;
    if (known.test(m.text())) { if (!knownSeen) console.log(`  note known issue in growth.js: ${m.text()}`); knownSeen = true; return; }
    check(false, `console error: ${m.text()}`);
  });
  page.on('pageerror', (e) => check(false, `page error: ${e.message}`));
  page.on('response', (r) => { const u = new URL(r.url()); if (u.origin === BASE && u.pathname.startsWith('/api/') && r.status() >= 400) check(false, `${r.status()} from ${u.pathname}`); });

  const wait = (ms) => page.waitForTimeout(ms);
  const cap = async (text, ms = 2600) => { await page.evaluate((t) => window.__mrCap(t), text); await wait(ms); };
  const card = async (title, sub, ms = 3200) => { await page.evaluate(([t, s]) => window.__mrCard(t, s), [title, sub]); await wait(ms); await page.evaluate(() => window.__mrCard(null)); };
  const go = async (path) => { await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' }); await wait(500); };
  const point = async (loc) => {
    await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox();
    if (b) { await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 24 }); await wait(250); }
    return b;
  };
  const click = async (loc) => { const b = await point(loc); if (b) await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); else await loc.click(); await wait(500); };
  const type = async (loc, text) => { await click(loc); await loc.fill(''); await loc.pressSequentially(text, { delay: 35 }); await wait(300); };
  const api = (path, opts) => page.evaluate(async ([p, o]) => {
    const r = await fetch(p, o ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-hq-request': '1' }, body: JSON.stringify(o) } : undefined);
    return r.json();
  }, [path, opts]);

  try {
    await go('/');
    const boot = await api('/api/channels/meta/review');
    const who = (boot.texts.flatMap((s) => s.items).find((t) => t.id === 'settings.display_name') || {}).text || 'Campaign HQ';
    await card(who, 'How this app uses Instagram and Facebook messaging. Every step below is in our app; the phone part is filmed separately.');

    // 1. Connecting (pages_show_list, instagram_basic, business_management, pages_manage_metadata).
    await go('/settings/connections/meta');
    await cap('Settings, Connections: an admin connects the campaign\'s Facebook Page and Instagram account.');
    const connect = page.getByRole('button', { name: /Connect a Facebook Page/ });
    await connect.scrollIntoViewIfNeeded().catch(() => {});
    await point(connect);
    if (LOGIN && await connect.isEnabled()) {
      await cap('Facebook Login: the admin chooses the Page and Instagram account and grants each permission.', 1200);
      await connect.click();
      await page.waitForURL((u) => u.pathname === '/settings/connections/meta' && u.searchParams.has('connected'), { timeout: 5 * 60 * 1000 });
      await wait(1500);
      await cap('Back in our app, the Page and Instagram account show as connected.');
    } else {
      await cap('Pressing this opens Facebook Login, where the admin picks the Page and its Instagram account (pages_show_list, instagram_basic).', 3400);
    }
    const accounts = page.getByText('Accounts', { exact: false }).first();
    if (await accounts.count()) await point(accounts);
    await cap('Each connected account is subscribed to webhooks so new messages and comments arrive in seconds (pages_manage_metadata).', 3200);

    // 2. A comment-to-message automation on one post.
    const sim = await api('/api/channels/simulator');
    const channels = (await api('/api/channels')).items || [];
    const live = channels.find((c) => c.kind !== 'simulator' && c.status === 'connected');
    const account = LIVE && live ? live : sim.channel;
    check(!!account, `an account to build the automation on (${account && account.name})`);
    await go('/automations/growth');
    await cap('Automations: staff build an automatic reply for people who comment a word on a post.');
    await click(page.getByRole('button', { name: 'New growth tool' }));
    await click(page.getByRole('menuitem', { name: 'Comment to message' }));
    const sheet = page.locator('.bc-sheet');
    await sheet.getByLabel('Name').fill('');
    await type(sheet.getByLabel('Name'), `Comment ${WORD} for a yard sign`);
    // Point at the account list, then choose without opening the native list (it can't be filmed).
    const pick = sheet.getByLabel('Account');
    await point(pick);
    const opts = await pick.locator('option').evaluateAll((os) => os.map((o) => ({ value: o.value, text: o.textContent || '' })));
    const want = opts.find((o) => o.value && o.text.includes(account.name)) || opts.find((o) => o.value);
    if (want) await pick.selectOption(want.value);
    await wait(400);
    await click(sheet.getByRole('radio', { name: 'One post' }));
    await wait(900);
    await cap('Our app shows the account\'s recent posts so staff can choose one (pages_read_engagement, instagram_basic).', 2000);
    const firstPost = sheet.getByRole('radiogroup', { name: 'Pick the post' }).getByRole('radio').first();
    const postCaption = ((await firstPost.innerText()) || '').trim();
    await click(firstPost);
    await click(sheet.getByRole('button', { name: 'Next' }));
    await type(sheet.getByPlaceholder('PLAN, SCHOOLS'), WORD);
    await cap(`Only comments with the word ${WORD} get a reply, once per person.`, 1800);
    await click(sheet.getByRole('button', { name: 'Next' }));
    const reply = sheet.getByRole('textbox', { name: /Check your messages! 1/ });
    await type(reply, 'Thanks! We just sent you a message.');
    await cap('A short public reply under the comment, so others can see it was answered (pages_manage_engagement).', 2200);
    await click(sheet.getByRole('button', { name: 'Next' }));
    const msg = sheet.getByLabel('The message they get');
    if (await msg.count()) await type(msg, 'Thanks for asking, {{first_name}}! Here is the form for a free yard sign.');
    await cap('And one private message with what they asked for. Meta allows one per comment.', 2200);
    await click(sheet.getByRole('button', { name: 'Next' }));
    await cap('Automatic messages only go out within 24 hours of the person\'s last message to us.', 2400);
    await click(sheet.getByRole('button', { name: /Save and turn on|Save/ }));
    await wait(1200);

    let contactId = null;
    if (!LIVE) {
      // 3. A supporter comments (the simulator stands in for the Instagram app; the phone recording shows the real one).
      await go('/simulator');
      await cap('To show it working here we use our built-in phone simulator. The same steps on a real phone are in the phone recording.', 3200);
      await click(page.getByRole('radio', { name: /Marcus Lee/ }));
      const post = postCaption
        ? page.locator('article.chn-post', { hasText: postCaption.split('\n')[0].slice(0, 30) }).first()
        : page.locator('article.chn-post').first();
      await type(post.locator('input'), WORD);
      await click(post.getByRole('button', { name: 'Post' }));
      await wait(2500);
      await cap(`A supporter comments ${WORD}. Our reply appears under the comment and the private message arrives (instagram_manage_comments, instagram_manage_messages).`, 3600);
      const thread = await api('/api/channels/simulator/thread?supporter=sim_u3');
      contactId = thread.contact_id;
      check(thread.comments.some((c) => c.public_reply), 'the public reply went under the comment');
      check(thread.messages.some((m) => m.direction === 'out' && m.status === 'sent'), 'the private message was sent');
      await click(page.getByRole('radio', { name: 'Messages' }));
      await wait(800);
      const box = page.getByRole('textbox', { name: /Message as Marcus/ });
      await type(box, 'Thanks! Can I get two signs, one for my neighbour?');
      await box.press('Enter');
      await wait(2200);

      // 4. The team inbox and a person's reply (pages_messaging, instagram_manage_messages).
      await go(`/inbox/${encodeURIComponent(contactId)}`);
      await cap('The team inbox: the comment, our automatic replies and his question, in one conversation.', 3000);
      const replyBox = page.getByRole('textbox', { name: 'Reply' });
      await type(replyBox, 'Of course, Marcus! Two signs are on their way this week.');
      await click(page.getByRole('button', { name: 'Send', exact: true }));
      await wait(1500);
      await cap('A teammate answers by hand. The reply goes to his Instagram inbox.', 2600);

      // 5. HUMAN and STOP.
      await go('/simulator');
      await click(page.getByRole('radio', { name: /Marcus Lee/ }));
      await click(page.getByRole('radio', { name: 'Messages' }));
      await wait(800);
      await cap('Anyone can write HUMAN: the automatic replies pause and a person takes over.', 1200);
      await type(box, 'HUMAN');
      await box.press('Enter');
      await wait(2200);
      await cap('Anyone can write STOP: they get one confirmation and nothing after that, until they write START.', 1200);
      await type(box, 'STOP');
      await box.press('Enter');
      await wait(2600);
      const after = await api('/api/channels/simulator/thread?supporter=sim_u3');
      check(after.messages.some((m) => m.direction === 'out' && /not get any more messages/i.test(m.text || '')), 'STOP got its one confirmation');
      await cap('Done: the confirmation is the last message he gets.', 2200);
    }

    // 6. Broadcasts stay inside the window.
    await go('/automations/broadcasts');
    await cap('Broadcasts only reach people Meta lets us message: those who wrote in the last 24 hours and did not write STOP. Everyone else is skipped, with the reason shown.', 4200);

    // 7. Deleting a person's data, with a confirmation code.
    await go('/settings/connections/meta');
    const search = page.getByRole('searchbox', { name: 'Find a person' }).or(page.getByLabel('Find a person'));
    await point(search.first());
    await cap('If someone asks us to delete their data, staff find them here.', 1600);
    await type(search.first(), LIVE ? '' : 'Marcus');
    await wait(1200);
    if (!LIVE) {
      const del = page.getByRole('button', { name: 'Delete their data' }).first();
      await click(del);
      await wait(500);
      await cap('Their messages, comments, contact details and notes are deleted for good.', 1600);
      await click(page.getByRole('alertdialog').getByRole('button', { name: 'Delete their data' }));
      await wait(1500);
      const code = (await page.locator('.chn-code').filter({ hasText: /^[A-Z0-9]{10}$/ }).first().innerText().catch(() => '')).trim();
      check(!!code, `a confirmation code was shown (${code})`);
      await cap('They get a confirmation code to check it was done.', 2600);
      if (code) {
        await go(`/legal/deletion-status?code=${code}`);
        await cap('The page where they check the code. Meta\'s data deletion callback gives the same kind of code.', 3200);
      }
    }

    // 8. The public privacy policy.
    await go('/legal/privacy');
    await cap('Our privacy policy says what we keep, why, who sees it, how long and how to delete it.', 2600);
    await page.mouse.wheel(0, 700);
    await wait(1600);
    await go('/legal/data-deletion');
    await cap('And how to ask for deletion: by message, by email, or from Facebook\'s settings.', 2600);
    await page.evaluate(() => window.__mrCap(''));
    await card('Thank you', 'The phone recording shows the same messages arriving in the Instagram and Messenger apps.', 2600);
  } finally {
    const video = page.video();
    await ctx.close();
    await browser.close();
    if (video) {
      const webm = join(OUT, 'meta-app-review.webm');
      await rename(await video.path(), webm);
      await rm(rawDir, { recursive: true, force: true });
      const mp4 = join(OUT, 'meta-app-review.mp4');
      const ff = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', '-an', mp4], { stdio: 'inherit' });
      console.log(ff.status === 0 ? `  saved ${mp4}` : `  saved ${webm} (FFmpeg was not found, so there is no .mp4: convert it before uploading)`);
    }
  }
  if (problems.length) { console.error(`\n${problems.length} problem(s)`); process.exit(1); }
  console.log('\nThe in-app screencast is recorded.');
}

main().catch((e) => { console.error(e); process.exit(1); });
