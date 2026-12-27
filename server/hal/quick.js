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
 *   has Stringer paid? / what does Oliver pay? / owe?    → answered from the books (never a change)
 *   who owes us / what's outstanding                     → every unpaid sent invoice, by client
 *
 * Only a founder's own words press Confirm buttons, take changes back or change a client's money or status (and only
 * an owner changes money); Claude and the bots reaching HAL get the pages, answers and notes. "undo" is per founder.
 * Changes are what the founder said, so they're made straight away and read back with "say undo to put it back".
 * Nothing here sends, posts or emails anyone. The money math itself is never touched: only the values that feed it.
 */
const ctx = require('../core/ctx');
const audit = require('../core/audit');
const events = require('../core/events');

// [route, what HAL says, the words that mean it] (the labels follow the sidebar's names)
const PAGES = [
  ['/home', 'Home', /^(?:home|home ?page|start|dashboard|the main page|good morning page|main page)$/],
  ['/claude', 'The Claude tab', /^(?:claude|the claude tab|claude tab)$/],
  ['/command', 'Command center', /^(?:command center|command centre|the command center|harness|the harness|agents page)$/],
  ['/team', 'Team chat', /^(?:team|team chat|the team|chat with ben|ben chat|board|the board|team board)$/],
  ['/calendar', 'Calendar', /^(?:calendar|my calendar|schedule|the schedule|calender)$/],
  ['/clients', 'Clients', /^(?:clients|client list|all clients|the clients|customers)$/],
  ['/finance', 'Finance', /^(?:finance|finances|money|the money|financials|revenue|invoices|payments|the books)$/],
  ['/finance?taxes=1', 'Taxes', /^(?:taxes|tax|tax estimate|the tax estimate|tax page|the taxes)$/],
  ['/stickies', 'Sticky notes', /^(?:sticky notes?|stickies|my sticky notes|the sticky notes|stickys|sticky board|sticky note board)$/],
  ['/notes', 'Notes', /^(?:notes|my notes|notebook|notebooks|the notes|notepad)$/],
  ['/messages', 'Messages', /^(?:messages|texts|inbox|emails|the inbox)$/],
  ['/automations', 'Automations', /^(?:automations|automation|autopilot)$/],
  ['/notifications', 'Notifications', /^(?:notifications|alerts|notices)$/],
  ['/analytics', 'Analytics', /^(?:analytics|stats|numbers|views)$/],
  ['/approvals', 'Review', /^(?:review|approvals|reviews|the review board|drafts)$/],
  ['/production', 'Production', /^(?:production|footage|clips|the clip machine)$/],
  ['/studio', 'Studio', /^(?:studio|the editor|editor|video editor)$/],
  ['/clipper', 'Quick cut', /^(?:quick cut|quickcut|clipper|the clipper)$/],
  ['/politics', 'Politics', /^(?:politics|political|the ad machine|ad machine|politicians|candidates)$/],
  ['/growth', 'Outreach', /^(?:outreach|growth|leads|pipeline)$/],
  ['/seo', 'SEO lab', /^(?:seo|seo lab|titles)$/],
  ['/bots', 'Bots', /^(?:bots|the bots|corbin|juno|scout)$/],
  ['/data', 'The Data tab', /^(?:data|the data tab|data tab)$/],
  ['/bridge', 'Connections', /^(?:connections|ai apps)$/],
  ['/system', 'System', /^(?:system|jobs|the queue|queue)$/],
  ['/settings', 'Settings', /^(?:settings|preferences|setup)$/],
];
const TABS = { money: 'money', finances: 'money', payments: 'money', invoices: 'money', messages: 'messages', texts: 'messages', notes: 'notes', log: 'log', history: 'log', contacts: 'contacts', posting: 'schedule', schedule: 'schedule', video: 'video', contract: 'contract' };
const TAB_NAMES = { money: 'Money', messages: 'Messages', notes: 'Notes', log: 'Log', contacts: 'Contacts', schedule: 'Posting & platforms', video: 'Video', contract: 'Contract & accounts' };
const NAV = /^(?:(?:can you |could you |please )?(?:go to|open(?: up)?|show(?: me)?|take me to|bring me to|bring up|pull up|switch to|jump to|navigate to|let'?s see|let me see)\s+)?(?:the\s+|my\s+)?/;

// The last few changes made here, newest last, so "undo" can put them back.
const undos = [];
const pressing = new Set(); // Confirm buttons a "yes" is running right now
// Each founder's own: Ben saying "undo" never takes back what Ryan just changed.
const remember = (actor, label, undo) => { undos.push({ actor, label, undo, at: Date.now() }); while (undos.length > 20) undos.shift(); };

const money = (n) => `$${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const num = (s) => Number(String(s || '').replace(/[^\d.]/g, '')) || 0;
const pad = (n) => String(n).padStart(2, '0');
// The PC's own date (the engine runs on the founders' computer), not UTC: in the evening UTC is already tomorrow.
const ymd = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const ym = () => ymd().slice(0, 7);
const ord = (n) => { const v = Number(n); const s = v % 100 >= 11 && v % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[v % 10] || 'th'; return `${v}${s}`; };
const monthName = (m) => new Date(`${m}-01T12:00`).toLocaleDateString('en-US', { month: 'long' });
const when12 = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); if (!m) return t; const h = Number(m[1]); return `${h % 12 || 12}${m[2] === '00' ? '' : `:${m[2]}`} ${h >= 12 ? 'pm' : 'am'}`; };
/** "today", "tomorrow", "Friday", "on Jan 4" for a YYYY-MM-DD date. */
function dayWords(date) {
  const t = new Date(); t.setHours(12, 0, 0, 0); const d = new Date(`${date}T12:00`); if (isNaN(d)) return `on ${date}`;
  const days = Math.round((d - t) / 864e5);
  if (days === 0) return 'today'; if (days === 1) return 'tomorrow';
  if (days > 1 && days < 7) return `on ${d.toLocaleDateString('en-US', { weekday: 'long' })}`;
  return `on ${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`;
}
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

function patchClient(c, patch, label, actor) {
  const before = {}; for (const k of Object.keys(patch)) before[k] = c[k] === undefined ? null : JSON.parse(JSON.stringify(c[k]));
  ctx.store.update('clients', c.id, patch); events.publish('clients', { id: c.id });
  audit.log(actor || 'hal', 'client.updated', { clientId: c.id, keys: Object.keys(patch), via: 'HAL' });
  remember(actor, label, () => { ctx.store.update('clients', c.id, before); events.publish('clients', { id: c.id }); });
}

/** Questions about one client's money, answered from the books ("has Stringer paid?", "what does Oliver pay?",
 *  "what does Stringer owe?", "when does Oliver get billed?"). Null = not a money question. */
function answerAbout(c, low) {
  const inv = ctx.store.all('invoices', (i) => i.clientId === c.id);
  const month = ym(); const today = ymd();
  const pays = Number(c.retainer?.amount || 0);
  const payLine = pays ? `${money(pays)} a ${c.retainer?.interval === 'yearly' ? 'year' : c.retainer?.interval === 'weekly' ? 'week' : 'month'}` : 'nothing set yet';
  const go = `/clients/${c.id}?tab=money`;
  if (/\b(?:owe|owes|owing|outstanding|overdue|late|behind)\b/.test(low)) {
    const open = inv.filter((i) => i.status === 'sent'); const due = open.reduce((t, i) => t + Number(i.amount || 0), 0);
    const late = open.filter((i) => (i.dueDate || '9999') < today);
    if (!open.length) return { text: `${c.name} doesn't owe anything right now.${inv.some((i) => i.status === 'draft') ? ' There is a draft invoice not sent yet.' : ''}`, navigate: go, quick: true, money: true };
    return { text: `${c.name} owes ${money(due)} on ${open.length} invoice${open.length === 1 ? '' : 's'}${late.length ? `, ${late.length} past due` : ''}.`, navigate: go, quick: true, money: true };
  }
  if (/\b(?:paid|pay us|payment|payments)\b/.test(low)) {
    const paid = inv.filter((i) => i.status === 'paid').sort((a, b) => String(b.paidAt || '').localeCompare(String(a.paidAt || '')));
    const thisMonth = paid.filter((i) => i.period === month || String(i.paidAt || '').startsWith(month));
    const total = paid.reduce((t, i) => t + Number(i.amount || 0), 0);
    if (thisMonth.length) return { text: `Yes. ${c.name} paid ${money(thisMonth.reduce((t, i) => t + Number(i.amount || 0), 0))} for ${monthName(month)}. ${money(total)} in all so far.`, navigate: go, quick: true, money: true };
    if (paid[0]) return { text: `Not for ${monthName(month)} yet. The last payment was ${money(paid[0].amount)} on ${paid[0].paidAt || 'an unknown date'}; ${money(total)} in all. They pay ${payLine}.`, navigate: go, quick: true, money: true };
    return { text: `No payment from ${c.name} is recorded yet. They pay ${payLine}. Say "${c.name.split(/\s+/)[0]} paid ${pays || 1000}" when it comes in.`, navigate: go, quick: true, money: true };
  }
  if (/\b(?:bill|billed|billing|invoice day)\b/.test(low) && /\b(?:when|what day|which day)\b/.test(low)) return { text: `${c.name} is billed on the ${ord(c.retainer?.billingDay || 1)} of each month.`, navigate: go, quick: true, money: true };
  if (/\b(?:pay|pays|charge|retainer|rate|worth|make us|bring in)\b/.test(low)) return { text: `${c.name} pays ${payLine}${pays ? ` (${money(pays * (c.retainer?.interval === 'yearly' ? 1 : c.retainer?.interval === 'weekly' ? 52 : 12))} a year)` : ''}.`, navigate: go, quick: true, money: true };
  if (/\b(?:status|active|paused)\b/.test(low)) return { text: `${c.name} is ${c.status || 'active'}.`, quick: true };
  return null;
}

async function run(text, context = {}, actor = 'user') {
  const orig = String(text || '').trim(); const low = strip(orig.toLowerCase());
  if (!low || low.startsWith('/')) return null;
  // Only a founder's own words press buttons, take changes back or change what a client pays. Claude (through the
  // connector or an "@hal" job) and the bots also reach HAL; for them this only opens pages, answers and takes notes.
  const human = !!actor && actor !== 'claude' && !String(actor).startsWith('bot:') && !context.fromClaude;
  const owner = human && (!context.role || context.role === 'owner');
  const noBrain = () => { try { return !require('../integrations/ai').anyConnected(); } catch { return true; } };

  // ---- yes / no to HAL's newest Confirm button (a person's spoken or typed yes is the same as the click)
  if (/^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?)(?:[,\s]+(?:please|do it|go ahead|send it|confirm(?: it)?|go for it))?|do it|go ahead|go for it|confirm(?: it)?|send it|approve it|correct)$/.test(low)) {
    if (!human) return null;
    const m = [...ctx.store.all('halMessages')].reverse().slice(0, 6).find((x) => x.confirm && !x.confirm.done);
    // Nothing waiting: with an AI connected the yes goes on to the chat (it may answer his question); without one, say so.
    if (!m) return noBrain() ? { text: "There's nothing waiting for your OK right now.", quick: true } : null;
    // A second quick "yes" while this one runs can't run it twice. The button is marked used only after it ran:
    // a stored button (HAL's watch leads) is looked up by index.confirm only while it isn't done yet.
    if (pressing.has(m.confirm.id)) return { text: `Already on it: ${m.confirm.label}.`, quick: true };
    pressing.add(m.confirm.id);
    let r;
    try { r = await require('./index').confirm(m.confirm.id, actor); } finally { pressing.delete(m.confirm.id); }
    const now = ctx.store.get('halMessages', m.id);
    if (now?.confirm) ctx.store.update('halMessages', m.id, { confirm: { ...now.confirm, done: true } });
    events.publish('hal', { id: m.id });
    return { text: r.text || `Done: ${m.confirm.label}.`, navigate: r.navigate || null, quick: true };
  }
  if (/^(?:no|nope|no thanks|cancel(?: it| that)?|never ?mind|don'?t|stop that|drop it)$/.test(low)) {
    if (!human) return null;
    const m = [...ctx.store.all('halMessages')].reverse().slice(0, 6).find((x) => x.confirm && !x.confirm.done);
    if (!m) return noBrain() ? { text: 'Okay. Nothing was waiting for your OK anyway.', quick: true } : null;
    ctx.store.update('halMessages', m.id, { confirm: { ...m.confirm, done: true } }); events.publish('hal', { id: m.id });
    return { text: `Dropped: ${m.confirm.label}.`, quick: true };
  }
  // ---- undo
  if (/^(?:undo(?: that| it)?|put it back|take (?:that|it) back|revert(?: that| it)?|change it back)$/.test(low)) {
    if (!human) return null;
    const i = undos.map((x) => x.actor).lastIndexOf(actor); const u = i >= 0 ? undos.splice(i, 1)[0] : null; if (!u) return { text: "There's nothing I changed that I can take back.", quick: true };
    try { await u.undo(); } catch (e) { return { text: `I couldn't take that back: ${e.message}`, quick: true }; }
    return { text: `Undone: ${u.label}.`, quick: true };
  }

  // ---- a page
  const target = low.replace(NAV, '').replace(/\s+(?:page|tab|screen|section)$/, '').trim();
  for (const [route, name, re] of PAGES) if (re.test(target)) return { text: `${name}.`, navigate: route, quick: true };

  const c = clientIn(low);
  // ---- money and details for a client
  // A question about a client ("has Stringer paid?", "what does Oliver pay?") is never taken as a change; the money
  // ones are answered straight from the books.
  const asking = /\?\s*$/.test(orig) || /^(?:has|have|did|does|do|is|are|was|were|when|how|what|why|who|which|can|could|should|will|would)\b/.test(low);
  // ---- a sticky note on the screen ("sticky: buy SD cards", "put a sticky note up that says ...")
  const sm = /^(?:(?:make|add|put(?: up)?|new|leave)(?: me)?(?: a)? sticky(?: note)?(?: up)?(?: that says| saying| for)?|sticky(?: note)?)\s*[:,-]?\s+(.{2,})$/i.exec(orig.replace(/^\s*(?:hey\s+)?hal[,\s]+/i, ''));
  if (sm) {
    const body = sm[1].trim(); const notes = require('../manage/notes');
    const n = notes.create({ title: '', body, sticky: true, paper: 'yellow', clientId: c?.id || null }, actor);
    remember(actor, `threw away the sticky note "${body.slice(0, 40)}"`, () => notes.trash(n.id, actor, true));
    return { text: `Stuck it on your screen: "${body.slice(0, 80)}". Say undo to take it down.`, quick: true };
  }

  // ---- a note
  const nm = /^(?:(?:take|make|add|write|jot|leave)(?: down)?(?: a| me a)? note(?: down)?(?: that)?|new note|note(?: to self)?|write (?:this |that )?down(?: that)?|jot (?:this |that )?down(?: that)?)\s*[:,-]?\s+(.{2,})$/i.exec(orig.replace(/^\s*(?:hey\s+)?hal[,\s]+/i, ''));
  if (nm) {
    const body = nm[1].trim(); const notes = require('../manage/notes');
    const n = notes.create({ title: body.slice(0, 60).replace(/\s+\S*$/, body.length > 60 ? '…' : ''), body, clientId: c?.id || null }, actor);
    remember(actor, `moved the note "${body.slice(0, 40)}" to the trash`, () => notes.trash(n.id, actor));
    return { text: `Noted${c ? ` (on ${c.name})` : ''}: "${body.slice(0, 80)}". It's in Notes → Inbox.`, quick: true };
  }
  // ---- a reminder (rings)
  if (/^(?:remind me|reminder[:,]|set a reminder|set reminder)\b/.test(low)) {
    let e;
    try { e = await require('../manage/reminders').create({ text: orig.replace(/^\s*(?:hey\s+)?hal[,\s]+/i, '').replace(/^\s*set (?:a )?reminder\s*(?:to\s+)?/i, 'remind me '), clientId: c?.id || null }, actor); } catch (err) { return { text: err.message || 'Say what to be reminded about, for example "remind me tomorrow at 9 to invoice Stringer".', quick: true }; }
    if (e?.id) remember(actor, `removed the reminder "${e.title}"`, () => require('../automation/calendar').remove(e.id, actor));
    return { text: e ? `I'll ring ${dayWords(e.date)} at ${when12(e.time || ctx.setting('reminders.dayAt', '09:00'))}: ${e.title}. Say undo to take it off.` : 'Reminder set.', quick: true };
  }
  // ---- Team chat: "tell Ben ...", "hand off to Ben: ...", "Ben needs to ..."
  const team = require('../manage/team');
  const people = team.people();
  const first = (u) => String(u.name || u.id).split(/\s+/)[0].toLowerCase();
  const tm = /^(?:tell|message|text|ping|let)\s+(\w+)(?:\s+know)?\s*(?:that\s+)?[:,]?\s*(.{2,})$/i.exec(low) || /^(?:send|post)\s+(?:a message\s+)?to\s+(\w+)\s*[:,]?\s*(.{2,})$/i.exec(low);
  const hm = /^(?:hand(?: this)? off to|handoff to|todo for|to-?do for|task for|assign to)\s+(\w+)\s*[:,]?\s*(.{2,})$/i.exec(low) || /^(\w+)\s+(?:needs to|has to|should)\s+(.{3,})$/i.exec(low);
  for (const [m, kind] of [[hm, 'handoff'], [tm, 'message']]) {
    if (!m || !human) continue; const u = people.find((p) => first(p) === m[1].toLowerCase()); if (!u) continue;
    const said = orig.slice(orig.toLowerCase().indexOf(m[2].slice(0, 12))).trim() || m[2];
    const posted = await team.post({ from: actor, text: kind === 'handoff' ? said : `@${first(u)} ${said}`, kind, assignee: kind === 'handoff' ? u.id : null });
    remember(actor, `took back the ${kind === 'handoff' ? 'hand-off' : 'message'} to ${u.name}`, () => { ctx.store.remove('teamMessages', posted.id); events.publish('team', { removed: posted.id }); });
    return { text: kind === 'handoff' ? `Handed to ${u.name}: "${said.slice(0, 80)}". It's on the Team board with a done box.` : `Told ${u.name}: "${said.slice(0, 80)}".`, quick: true };
  }
  // ---- a client's money, status or page (after the note / sticky / reminder / Team forms above, so "remind me to pay
  // Oliver 500" or "tell Ben Stringer paid" is a reminder or a message, never a change to their money)
  if (c && asking) { const a = answerAbout(c, low); if (a) return context.role && context.role !== 'owner' && a.money ? { text: 'Client money is for the owners. Ask Ryan or Ben.', quick: true } : a; }
  if (c && !asking) {
    const changing = (/\b(?:pay|pays|paying|retainer|rate|price|monthly|a month|per month)\b/.test(low) && /\b(?:set|change|make|update|raise|lower|bump|now|to|pays|is)\b/.test(low) && !/\bpaid\b/.test(low))
      || (/\b(?:paid|payment|sent us|got paid|we got)\b/.test(low) && !/\b(?:hasn'?t|didn'?t|not|unpaid|owe|owes)\b/.test(low))
      || /\b(pause|unpause|resume|reactivate|activate|archive|churn)\b/.test(low) || /\b(?:mark|set|move|make|put)\b.*\b(active|paused|lead|churned|archived|on hold)\b/.test(low)
      || /\bbill(?:s|ed|ing)?\b.*?\b\d{1,2}(?:st|nd|rd|th)?\b/.test(low);
    if (changing && !owner) return human ? { text: `Only an owner can change ${c.name}'s money or status. Ask Ryan or Ben.`, quick: true } : null;
    // "set Oliver's pay to 3000", "Oliver pays 3k", "change Stringer's retainer to fifteen hundred"
    if (/\b(?:pay|pays|paying|retainer|rate|price|monthly|a month|per month)\b/.test(low) && /\b(?:set|change|make|update|raise|lower|bump|now|to|pays|is)\b/.test(low) && !/\bpaid\b/.test(low)) {
      const amt = amountIn(low.replace(/\b(?:the\s+)?\d{1,2}(?:st|nd|rd|th)\b/g, ''));
      if (amt) {
        const old = c.retainer?.amount || 0;
        if (old === amt) return { text: `${c.name} already pays ${money(amt)} a month.`, quick: true };
        patchClient(c, { retainer: { ...(c.retainer || {}), amount: amt, interval: c.retainer?.interval || 'monthly' } }, `${c.name} back to ${money(old)} a month`, actor);
        return { text: `${c.name} now pays ${money(amt)} a month (was ${money(old)}). Say undo to put it back.`, navigate: context.route === '/finance' ? null : `/clients/${c.id}?tab=money`, quick: true };
      }
    }
    // "Stringer paid 1000", "record a 1000 payment from Stringer", "Stringer paid us"
    if (/\b(?:paid|payment|sent us|got paid|we got)\b/.test(low) && !/\b(?:hasn'?t|didn'?t|not|unpaid|owe|owes)\b/.test(low)) {
      const amt = amountIn(low) || num(c.retainer?.amount);
      if (!amt) return { text: `How much did ${c.name} pay? Say it with the amount, like "${c.name.split(/\s+/)[0]} paid 1000".`, quick: true };
      const today = ymd(); const month = ym();
      // An invoice already waiting for exactly this amount (sent, or a draft) is the one they paid: mark it paid
      // instead of adding a second one, the same as Finance's Paid button. This month's first, else the oldest.
      const open = ctx.store.all('invoices', (i) => i.clientId === c.id && ['sent', 'draft'].includes(i.status) && Math.abs(Number(i.amount || 0) - amt) < 0.01)
        .sort((x, y) => (x.period === month ? -1 : y.period === month ? 1 : String(x.period || '').localeCompare(String(y.period || ''))));
      if (open[0]) {
        const inv = open[0]; const was = { status: inv.status, paidAt: inv.paidAt || null };
        ctx.store.update('invoices', inv.id, { status: 'paid', paidAt: today });
        audit.log(actor, 'invoice.updated', { invoiceId: inv.id, clientId: c.id, status: 'paid', via: 'HAL' }); events.publish('invoices', { id: inv.id });
        remember(actor, `${inv.number} is back to ${was.status === 'sent' ? 'sent (not paid)' : 'a draft'}`, () => { ctx.store.update('invoices', inv.id, was); events.publish('invoices', { id: inv.id }); });
        return { text: `Marked ${inv.number} paid: ${money(amt)} from ${c.name}${inv.period ? ` for ${monthName(inv.period)}` : ''}. Say undo to take it back.`, navigate: context.route === '/finance' ? null : '/finance', quick: true };
      }
      const seq = (ctx.store.settings._invoiceSeq || 1000) + 1; ctx.store.settings._invoiceSeq = seq;
      const inv = ctx.store.insert('invoices', { clientId: c.id, number: `EM-${seq}`, amount: amt, period: month, issuedAt: today, dueDate: null, status: 'paid', paidAt: today, notes: 'Payment told to HAL', createdBy: actor });
      audit.log(actor, 'invoice.updated', { invoiceId: inv.id, clientId: c.id, status: 'paid', via: 'HAL' }); events.publish('invoices', { id: inv.id });
      remember(actor, `removed the ${money(amt)} payment from ${c.name}`, () => { ctx.store.remove('invoices', inv.id); events.publish('invoices', { id: inv.id }); });
      return { text: `Recorded ${money(amt)} from ${c.name}, paid today, for ${monthName(month)}. Say undo to take it back.`, navigate: context.route === '/finance' ? null : '/finance', quick: true };
    }
    // status
    const st = /\b(pause|unpause|resume|reactivate|activate|archive|churn)\b/.exec(low) || /\b(?:mark|set|move|make|put)\b.*\b(active|paused|lead|churned|archived|on hold)\b/.exec(low);
    if (st && !/\b(?:post|posts|posting|video|clip|autopilot|automation)\b/.test(low)) {
      const w = st[1]; const to = { pause: 'paused', 'on hold': 'paused', unpause: 'active', resume: 'active', reactivate: 'active', activate: 'active', archive: 'archived', churn: 'churned' }[w] || w;
      if (to !== c.status) { const was = c.status || 'active'; patchClient(c, { status: to }, `${c.name} back to ${was}`, actor); return { text: `${c.name} is now ${to}. Say undo to put it back.`, quick: true }; }
      return { text: `${c.name} is already ${to}.`, quick: true };
    }
    // billing day
    const bd = /\bbill(?:s|ed|ing)?\b.*?\b(\d{1,2})(?:st|nd|rd|th)?\b/.exec(low);
    if (bd) {
      const day = Math.min(28, Math.max(1, Number(bd[1]))); const was = c.retainer?.billingDay || 1;
      if (day === was) return { text: `${c.name} is already billed on the ${ord(day)}.`, quick: true };
      patchClient(c, { retainer: { ...(c.retainer || {}), billingDay: day } }, `${c.name}'s billing day back to the ${ord(was)}`, actor);
      return { text: `${c.name} is billed on the ${ord(day)} of each month now${Number(bd[1]) > 28 ? ' (the 28th is the latest, so every month has it)' : ''}. Say undo to put it back.`, quick: true };
    }
    // open their page: "open stringer", "stringer's money", "show me oliver's notes", or just "stringer"
    const rest = low.replace(NAV, '');
    const tab = Object.keys(TABS).find((k) => new RegExp(`\\b${k}\\b`).test(rest));
    const short = rest.split(/\s+/).length <= 5;
    if (short && (NAV.exec(low)?.[0]?.trim() || tab || rest.split(/\s+/).length <= 3)) return { text: `${c.name}${tab ? `: ${TAB_NAMES[TABS[tab]] || tab}` : ''}.`, navigate: `/clients/${c.id}${tab ? `?tab=${TABS[tab]}` : ''}`, quick: true };
  }

  // ---- who owes us (every client, from the books)
  if (/^(?:who (?:still )?(?:owes|owes us|hasn'?t paid|has not paid|is late|is overdue|is behind)|who do we need to chase|what(?:'s| is) (?:owed|outstanding|overdue)(?: to us)?|how much (?:are we|is) owed|what do (?:clients|people) owe(?: us)?|who'?s late)\b/.test(low)) {
    if (context.role && context.role !== 'owner') return { text: 'Client money is for the owners. Ask Ryan or Ben.', quick: true };
    const today = ymd(); const by = new Map();
    for (const i of ctx.store.all('invoices', (x) => x.status === 'sent')) { const e = by.get(i.clientId) || { amt: 0, late: 0, n: 0 }; e.amt += Number(i.amount || 0); e.n++; if ((i.dueDate || '9999') < today) e.late++; by.set(i.clientId, e); }
    const rows = [...by.entries()].map(([id, e]) => ({ name: ctx.store.get('clients', id)?.name || 'A removed client', ...e })).sort((x, y) => y.late - x.late || y.amt - x.amt);
    if (!rows.length) return { text: 'Nobody owes us anything right now. Every sent invoice is paid.', navigate: '/finance', quick: true };
    const total = rows.reduce((t, r) => t + r.amt, 0);
    return { text: `${money(total)} is owed: ${rows.slice(0, 6).map((r) => `${r.name} ${money(r.amt)}${r.late ? ` (${r.late} past due)` : ''}`).join('; ')}${rows.length > 6 ? `, and ${rows.length - 6} more` : ''}.`, navigate: '/finance', quick: true };
  }
  // ---- what's today
  if (/^(?:what'?s|what is|whats)\s+(?:on\s+)?(?:for\s+)?(?:today|my day|up today|happening today|next|on my plate)$|^what do (?:i|we) have(?: on)? today$|^(?:today|my day)$/.test(low)) {
    const items = require('../manage/reminders').list({ days: 0 }).filter((x) => !x.done);
    if (!items.length) return { text: 'Nothing on the calendar for today. A clear day.', navigate: '/home', quick: true };
    return { text: `Today: ${items.slice(0, 6).map((x) => `${x.time ? `${when12(x.time)} ` : ''}${x.title}${x.overdue ? ' (late)' : ''}`).join('; ')}${items.length > 6 ? `, and ${items.length - 6} more` : ''}.`, navigate: '/home', quick: true };
  }
  return null;
}

module.exports = { run, clientIn, amountIn, undos };
