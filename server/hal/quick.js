'use strict';
/**
 * HAL's instant commands (Dec 21, Ryan: "click record, say something and it brings me instantly there, no latency, or
 * instantly adds that to the board"). Plain word matching, no AI, so they answer in milliseconds, typed or spoken:
 *
 *   go to finance / open the calendar / finance          → that page
 *   open Stringer / Stringer's money / show me Oliver    → that client's page (tab)
 *   note: call the printer back / write down ...         → a note in the Inbox notebook
 *   sticky: buy SD cards                                 → a yellow sticky note on the screen
 *   remind me tomorrow at 9 to invoice Stringer          → a reminder that rings
 *   tell Ben the edit is done / hand off to Ben: ...     → Team chat (a hand-off has a done box)
 *   set Oliver's pay to 3000 / Oliver pays 3000          → what they pay a month
 *   pause Stringer / mark Oliver active                  → client status
 *   Stringer bills on the 15th                           → billing day
 *   Stringer paid 1000                                   → a paid invoice for this month
 *   undo / put it back                                   → takes back the last change made here
 *   yes / do it / no / cancel                            → presses or drops HAL's newest Confirm button
 *   what's today / what's on today                       → today's reminders and events
 *
 * Changes are what the founder said, so they're made straight away and read back with "say undo to put it back".
 * Nothing here sends, posts or emails anyone. The money math itself is never touched: only the values that feed it.
 */
const ctx = require('../core/ctx');
const audit = require('../core/audit');
const events = require('../core/events');

const PAGES = [
  ['/home', /^(?:home|home ?page|start|dashboard|the main page|good morning page)$/],
  ['/claude', /^(?:claude|the claude tab|claude tab)$/],
  ['/team', /^(?:team|team chat|the team|chat with ben|ben chat|board|the board|team board)$/],
  ['/calendar', /^(?:calendar|my calendar|schedule|the schedule|calender)$/],
  ['/clients', /^(?:clients|client list|all clients|the clients|customers)$/],
  ['/finance', /^(?:finance|finances|money|the money|financials|revenue|invoices|payments|the books)$/],
  ['/finance#taxes', /^(?:taxes|tax|tax estimate|the tax estimate|tax page)$/],
  ['/stickies', /^(?:sticky notes?|stickies|my sticky notes|the sticky notes|stickys|sticky board|sticky note board)$/],
  ['/notes', /^(?:notes|my notes|notebook|notebooks|the notes|notepad)$/],
  ['/messages', /^(?:messages|texts|inbox|emails|the inbox)$/],
  ['/automations', /^(?:automations|automation|autopilot)$/],
  ['/notifications', /^(?:notifications|alerts|notices)$/],
  ['/analytics', /^(?:analytics|stats|numbers|views)$/],
  ['/approvals', /^(?:review|approvals|reviews|the review board|drafts)$/],
  ['/production', /^(?:production|footage|clips|the clip machine)$/],
  ['/studio', /^(?:studio|the editor|editor|video editor)$/],
  ['/clipper', /^(?:quick cut|quickcut|clipper|the clipper)$/],
  ['/politics', /^(?:politics|political|the ad machine|ad machine|politicians|candidates)$/],
  ['/growth', /^(?:outreach|growth|leads|pipeline)$/],
  ['/seo', /^(?:seo|seo lab|titles)$/],
  ['/bots', /^(?:bots|the bots|corbin|juno|scout)$/],
  ['/data', /^(?:data|the data tab|data tab)$/],
  ['/bridge', /^(?:connections|ai apps)$/],
  ['/system', /^(?:system|jobs|the queue|queue)$/],
  ['/settings', /^(?:settings|preferences|setup)$/],
];
const TABS = { money: 'money', finances: 'money', payments: 'money', invoices: 'money', messages: 'messages', texts: 'messages', notes: 'notes', log: 'log', history: 'log', contacts: 'contacts', posting: 'schedule', schedule: 'schedule', video: 'video', contract: 'contract' };
const NAV = /^(?:(?:can you |could you |please )?(?:go to|open(?: up)?|show(?: me)?|take me to|bring me to|bring up|pull up|switch to|jump to|navigate to|let'?s see|let me see)\s+)?(?:the\s+|my\s+)?/;

// The last few changes made here, newest last, so "undo" can put them back.
const undos = [];
const remember = (label, undo) => { undos.push({ label, undo, at: Date.now() }); while (undos.length > 20) undos.shift(); };

const money = (n) => `$${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const num = (s) => Number(String(s || '').replace(/[^\d.]/g, '')) || 0;
const ym = () => new Date().toISOString().slice(0, 7);
const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, thirty: 30, fifty: 50, hundred: 100, thousand: 1000 };
/** "$1,500", "1500 dollars", "1.5k", "fifteen hundred", "two thousand five hundred" → a number. */
function amountIn(text) {
  const t = String(text || '').toLowerCase();
  const k = /\$?\s*(\d+(?:\.\d+)?)\s*k\b/.exec(t); if (k) return Math.round(Number(k[1]) * 1000);
  const d = /\$\s*([\d,]+(?:\.\d+)?)|\b([\d,]{2,}(?:\.\d+)?)\b/.exec(t); if (d) return num(d[1] || d[2]);
  const words = t.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|fifty|hundred|thousand)\b/g);
  if (words) { let total = 0, cur = 0; for (const w of words) { const v = WORDNUM[w]; if (v === 100) cur = (cur || 1) * 100; else if (v === 1000) { total += (cur || 1) * 1000; cur = 0; } else cur += v; } return total + cur || null; }
  return null;
}

/** The client this sentence names: full name, or a distinctive word of it ("stringer", "oliver"). */
function clientIn(text) {
  const low = ` ${String(text || '').toLowerCase().replace(/[’']s\b/g, '').replace(/[^a-z0-9 ]/g, ' ')} `;
  let best = null, score = 0;
  for (const c of ctx.store.all('clients')) {
    if (c.status === 'archived') continue;
    const name = String(c.name || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim(); if (!name) continue;
    let s = 0;
    if (low.includes(` ${name} `)) s = 100 + name.length;
    else for (const w of name.split(/\s+/)) if (w.length >= 4 && !/^(media|group|the|llc|inc|studio|studios|channel|official)$/.test(w) && low.includes(` ${w} `)) s = Math.max(s, w.length);
    if (s > score) { score = s; best = c; }
  }
  return best;
}
const strip = (low) => low.replace(/^\s*(?:hey\s+)?hal[,\s]+/, '').replace(/[.!?]+$/, '').trim();

function patchClient(c, patch, label) {
  const before = {}; for (const k of Object.keys(patch)) before[k] = c[k] === undefined ? null : JSON.parse(JSON.stringify(c[k]));
  ctx.store.update('clients', c.id, patch); events.publish('clients', { id: c.id });
  audit.log('hal', 'client.updated', { clientId: c.id, keys: Object.keys(patch), via: 'HAL' });
  remember(label, () => { ctx.store.update('clients', c.id, before); events.publish('clients', { id: c.id }); });
}

async function run(text, context = {}, actor = 'user') {
  const orig = String(text || '').trim(); const low = strip(orig.toLowerCase());
  if (!low || low.startsWith('/')) return null;

  // ---- yes / no to HAL's newest Confirm button (a person's spoken or typed yes is the same as the click)
  if (/^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|do it|go ahead|confirm(?: it)?|yes please|send it|approve it|correct)$/.test(low)) {
    const m = [...ctx.store.all('halMessages')].reverse().slice(0, 6).find((x) => x.confirm && !x.confirm.done);
    if (!m) return null;
    const r = await require('./index').confirm(m.confirm.id, actor);
    ctx.store.update('halMessages', m.id, { confirm: { ...m.confirm, done: true } });
    return { text: r.text || `Done: ${m.confirm.label}.`, navigate: r.navigate || null, quick: true };
  }
  if (/^(?:no|nope|cancel(?: it| that)?|never ?mind|don'?t|stop that|drop it)$/.test(low)) {
    const m = [...ctx.store.all('halMessages')].reverse().slice(0, 6).find((x) => x.confirm && !x.confirm.done);
    if (!m) return null;
    ctx.store.update('halMessages', m.id, { confirm: { ...m.confirm, done: true } });
    return { text: `Dropped: ${m.confirm.label}.`, quick: true };
  }
  // ---- undo
  if (/^(?:undo(?: that| it)?|put it back|take (?:that|it) back|revert(?: that| it)?|change it back)$/.test(low)) {
    const u = undos.pop(); if (!u) return { text: "Nothing I changed to take back.", quick: true };
    await u.undo(); return { text: `Put back: ${u.label}.`, quick: true };
  }

  // ---- a page
  const target = low.replace(NAV, '').replace(/\s+(?:page|tab|screen|section)$/, '').trim();
  for (const [route, re] of PAGES) if (re.test(target)) return { text: `${route === '/finance#taxes' ? 'Taxes' : route.slice(1).replace(/^./, (x) => x.toUpperCase())}.`, navigate: route.replace('#taxes', ''), quick: true };

  const c = clientIn(low);
  // ---- money and details for a client
  // A question about a client ("has Stringer paid?", "what does Oliver pay?") is never taken as a change.
  const asking = /\?\s*$/.test(orig) || /^(?:has|have|did|does|do|is|are|was|were|when|how|what|why|who|which|can|could|should|will|would)\b/.test(low);
  if (c && !asking) {
    // "set Oliver's pay to 3000", "Oliver pays 3k", "change Stringer's retainer to fifteen hundred"
    if (/\b(?:pay|pays|paying|retainer|rate|price|monthly|a month|per month)\b/.test(low) && /\b(?:set|change|make|update|raise|lower|bump|now|to|pays|is)\b/.test(low) && !/\bpaid\b/.test(low)) {
      const amt = amountIn(low.replace(/\b(?:the\s+)?\d{1,2}(?:st|nd|rd|th)\b/g, ''));
      if (amt) {
        const old = c.retainer?.amount || 0;
        patchClient(c, { retainer: { ...(c.retainer || {}), amount: amt, interval: c.retainer?.interval || 'monthly' } }, `${c.name} back to ${money(old)} a month`);
        return { text: `${c.name} now pays ${money(amt)} a month (was ${money(old)}). Say undo to put it back.`, navigate: context.route === '/finance' ? null : `/clients/${c.id}?tab=money`, quick: true };
      }
    }
    // "Stringer paid 1000", "record a 1000 payment from Stringer", "Stringer paid us"
    if (/\b(?:paid|payment|sent us|got paid|we got)\b/.test(low) && !/\b(?:hasn'?t|didn'?t|not|unpaid|owe|owes)\b/.test(low)) {
      const amt = amountIn(low) || num(c.retainer?.amount);
      if (amt) {
        const seq = (ctx.store.settings._invoiceSeq || 1000) + 1; ctx.store.settings._invoiceSeq = seq;
        const inv = ctx.store.insert('invoices', { clientId: c.id, number: `EM-${seq}`, amount: amt, period: ym(), issuedAt: new Date().toISOString().slice(0, 10), dueDate: null, status: 'paid', paidAt: new Date().toISOString().slice(0, 10), notes: 'Payment told to HAL', createdBy: actor });
        audit.log(actor, 'invoice.updated', { invoiceId: inv.id, clientId: c.id, status: 'paid', via: 'HAL' }); events.publish('invoices', { id: inv.id });
        remember(`the ${money(amt)} payment from ${c.name}`, () => { ctx.store.remove('invoices', inv.id); events.publish('invoices', { id: inv.id }); });
        return { text: `Recorded ${money(amt)} from ${c.name}, paid today, for ${new Date().toLocaleDateString('en-US', { month: 'long' })}. Say undo to take it back.`, navigate: '/finance', quick: true };
      }
    }
    // status
    const st = /\b(pause|unpause|resume|reactivate|activate|archive|churn)\b/.exec(low) || /\b(?:mark|set|move|make|put)\b.*\b(active|paused|lead|churned|archived|on hold)\b/.exec(low);
    if (st && !/\b(?:post|posts|posting|video|clip|autopilot|automation)\b/.test(low)) {
      const w = st[1]; const to = { pause: 'paused', 'on hold': 'paused', unpause: 'active', resume: 'active', reactivate: 'active', activate: 'active', archive: 'archived', churn: 'churned' }[w] || w;
      if (to !== c.status) { const was = c.status; patchClient(c, { status: to }, `${c.name} back to ${was}`); return { text: `${c.name} is now ${to}. Say undo to put it back.`, quick: true }; }
      return { text: `${c.name} is already ${to}.`, quick: true };
    }
    // billing day
    const bd = /\bbill(?:s|ed|ing)?\b.*?\b(\d{1,2})(?:st|nd|rd|th)?\b/.exec(low);
    if (bd) { const day = Math.min(28, Math.max(1, Number(bd[1]))); const was = c.retainer?.billingDay || 1; patchClient(c, { retainer: { ...(c.retainer || {}), billingDay: day } }, `${c.name}'s billing day back to the ${was}`); return { text: `${c.name} is billed on the ${day} of each month now.`, quick: true }; }
    // open their page: "open stringer", "stringer's money", "show me oliver's notes", or just "stringer"
    const rest = low.replace(NAV, '');
    const tab = Object.keys(TABS).find((k) => new RegExp(`\\b${k}\\b`).test(rest));
    const short = rest.split(/\s+/).length <= 5;
    if (short && (NAV.exec(low)?.[0]?.trim() || tab || rest.split(/\s+/).length <= 3)) return { text: `${c.name}${tab ? `: ${tab}` : ''}.`, navigate: `/clients/${c.id}${tab ? `?tab=${TABS[tab]}` : ''}`, quick: true };
  }

  // ---- a sticky note on the screen ("sticky: buy SD cards", "put a sticky note up that says ...")
  const sm = /^(?:(?:make|add|put(?: up)?|new|leave)(?: me)?(?: a)? sticky(?: note)?(?: up)?(?: that says| saying| for)?|sticky(?: note)?)\s*[:,-]?\s+(.{2,})$/i.exec(orig.replace(/^\s*(?:hey\s+)?hal[,\s]+/i, ''));
  if (sm) {
    const body = sm[1].trim(); const notes = require('../manage/notes');
    const n = notes.create({ title: '', body, sticky: true, paper: 'yellow', clientId: c?.id || null }, actor);
    remember('that sticky note', () => notes.trash(n.id, actor, true));
    return { text: `Stuck it on your screen: "${body.slice(0, 80)}".`, quick: true };
  }

  // ---- a note
  const nm = /^(?:(?:take|make|add|write|jot|leave)(?: down)?(?: a| me a)? note(?: down)?(?: that)?|new note|note(?: to self)?|write (?:this |that )?down(?: that)?|jot (?:this |that )?down(?: that)?)\s*[:,-]?\s+(.{2,})$/i.exec(orig.replace(/^\s*(?:hey\s+)?hal[,\s]+/i, ''));
  if (nm) {
    const body = nm[1].trim(); const notes = require('../manage/notes');
    const n = notes.create({ title: body.slice(0, 60).replace(/\s+\S*$/, body.length > 60 ? '…' : ''), body, clientId: c?.id || null }, actor);
    remember('that note', () => notes.trash(n.id));
    return { text: `Noted${c ? ` (on ${c.name})` : ''}: "${body.slice(0, 80)}". It's in Notes → Inbox.`, quick: true };
  }
  // ---- a reminder (rings)
  if (/^(?:remind me|reminder[:,]|set a reminder|set reminder)\b/.test(low)) {
    const e = await require('../manage/reminders').create({ text: orig.replace(/^\s*(?:hey\s+)?hal[,\s]+/i, '').replace(/^\s*set (?:a )?reminder\s*(?:to\s+)?/i, 'remind me '), clientId: c?.id || null }, actor);
    if (e?.id) remember(`the reminder "${e.title}"`, () => require('../automation/calendar').remove(e.id, actor));
    return { text: e ? `I'll ring ${e.time ? `at ${e.time}` : `at ${ctx.setting('reminders.dayAt', '09:00')}`} ${e.date === new Date().toISOString().slice(0, 10) ? 'today' : `on ${e.date}`}: ${e.title}.` : 'Reminder set.', quick: true };
  }
  // ---- Team chat: "tell Ben ...", "hand off to Ben: ...", "Ben needs to ..."
  const team = require('../manage/team');
  const people = team.people();
  const first = (u) => String(u.name || u.id).split(/\s+/)[0].toLowerCase();
  const tm = /^(?:tell|message|text|ping|let)\s+(\w+)(?:\s+know)?\s*(?:that\s+)?[:,]?\s*(.{2,})$/i.exec(low) || /^(?:send|post)\s+(?:a message\s+)?to\s+(\w+)\s*[:,]?\s*(.{2,})$/i.exec(low);
  const hm = /^(?:hand(?: this)? off to|handoff to|todo for|to-?do for|task for|assign to)\s+(\w+)\s*[:,]?\s*(.{2,})$/i.exec(low) || /^(\w+)\s+(?:needs to|has to|should)\s+(.{3,})$/i.exec(low);
  for (const [m, kind] of [[hm, 'handoff'], [tm, 'message']]) {
    if (!m) continue; const u = people.find((p) => first(p) === m[1].toLowerCase()); if (!u) continue;
    const said = orig.slice(orig.toLowerCase().indexOf(m[2].slice(0, 12))).trim() || m[2];
    const posted = await team.post({ from: actor, text: kind === 'handoff' ? said : `@${first(u)} ${said}`, kind, assignee: kind === 'handoff' ? u.id : null });
    remember(`the message to ${u.name}`, () => { ctx.store.remove('teamMessages', posted.id); events.publish('team', { removed: posted.id }); });
    return { text: kind === 'handoff' ? `Handed to ${u.name}: "${said.slice(0, 80)}". It's on the Team board with a done box.` : `Told ${u.name}: "${said.slice(0, 80)}".`, quick: true };
  }
  // ---- what's today
  if (/^(?:what'?s|what is|whats)\s+(?:on\s+)?(?:for\s+)?(?:today|my day|up today|happening today|next|on my plate)$|^what do (?:i|we) have(?: on)? today$|^(?:today|my day)$/.test(low)) {
    const items = require('../manage/reminders').list({ days: 0 }).filter((x) => !x.done);
    if (!items.length) return { text: 'Nothing on the calendar for today. A clear day.', navigate: '/home', quick: true };
    return { text: `Today: ${items.slice(0, 6).map((x) => `${x.time ? `${x.time} ` : ''}${x.title}${x.overdue ? ' (late)' : ''}`).join('; ')}.`, navigate: '/home', quick: true };
  }
  return null;
}

module.exports = { run, clientIn, amountIn, undos };
