'use strict';
/**
 * Command center autonomy: rooms where the main agent and its team talk to each other on their own, and routines
 * (Daily brief, Daily tasks, anything the founders add) that start a room on a schedule.
 *
 * A ROOM is an Agent conversation (agentThreads, run by agents/broker.js) with `command` set:
 *   command = { kind: 'talk'|'brief'|'task', routineId, lead, members, status: 'running'|'done'|'stopped'|'failed',
 *               startedAt, endedAt, turns, turnStart, nudges, asked, lastLeadAt, leadToHuman, finish, reason,
 *               context (the app's own data, given to every agent in the room), facts, result, startedBy }
 * The lead is the Command center's main agent (Claude through Claude Code, or a bot). The opening message goes to the
 * lead; the lead hands parts out with "@Name task" (broker.mentions turns those into questions), each member answers
 * (and may @mention another member), and when everyone it asked has answered the lead gets another turn. It ends when
 * the lead writes a final answer starting "DONE:" (or answers the founders' message without handing anything out),
 * or a guard stops it. Guards (broker.hooks.guard, before a reply is posted): turns per room (command.maxTurns, 12),
 * no more than 3 questions back and forth between the same two agents, the same message twice stops the room, the
 * same question twice is dropped, only the room's members can be asked (an agent switched off in the Command center
 * is never pulled in), at most command.maxRooms (2) rooms at once, a room with nothing new for command.idleMin (10)
 * minutes closes, and Automations → Pause all or the Command center's own pause (command.paused) stops every room.
 * Each room ends with a written result (summary, decided, done, made, needsYou) kept on the thread and in the notebook.
 *
 * A ROUTINE = { id, name, kind: 'brief'|'task'|'order', instructions, members: 'all'|[member ids or names],
 *   every: 'day'|'weekday'|'week'|'hours'|'minutes'|'times', at 'HH:MM', day 0-6, hours, minutes, times, on,
 *   builtIn, lastRun, lastResult, lastRoomId, lastError }. 'order' is the old standing order (sent to the main agent's
 *   chat like a typed order, governed by command.standingOn as before); 'brief' and 'task' start a room and only run on
 *   their schedule while the Command center's automation is on (command.autoOn, false until a founder turns it on).
 *   Two are built in: Daily brief (weekdays 08:30) and Daily tasks (weekdays 09:00).
 *
 * Nobody in a room sends, posts, publishes or approves anything: drafts wait in Approvals for the founders.
 */
const ctx = require('../core/ctx');
const events = require('../core/events');
const audit = require('../core/audit');

const cmd = () => require('./command');
const bots = () => require('../bots');
const broker = () => require('../agents/broker');
const registry = () => require('../agents/registry');

const KINDS = ['brief', 'task', 'order'];
const PAIR_MAX = 3; // questions back and forth between the same two agents
const MAX_NUDGES = 4; // extra turns the lead gets to finish
const LIVE = ['queued', 'running', 'next', 'held', 'waiting'];

const cfg = () => ctx.setting('command', {}) || {};
function save(patch, kind = 'config') { ctx.store.setSettings({ command: patch }); publish(kind); }
function publish(kind, extra = {}) { events.publish('command', { kind, ...extra }, { coalesceKey: `command:${kind}:${extra.id || ''}` }); }
const err = (msg, status = 400) => Object.assign(new Error(msg), { status });
const ms = (t) => new Date(t || 0).getTime() || 0;
const nowIso = () => new Date().toISOString();
const cut = (t, n) => { const s = String(t || '').trim(); return s.length > n ? `${s.slice(0, n).trimEnd()}…` : s; };
const firstLine = (t, n) => cut(String(t || '').split('\n').map((x) => x.trim()).filter(Boolean)[0] || '', n);
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const noDash = (s) => String(s || '').replace(/[\u2014\u2013]/g, ',');
const maxTurns = () => Math.max(3, Math.min(40, Number(cfg().maxTurns) || 12));
const maxRooms = () => Math.max(1, Math.min(5, Number(cfg().maxRooms) || 2));
const idleMin = () => Math.max(2, Math.min(120, Number(cfg().idleMin) || 10));
const nameOf = (id) => registry().name(id);
const isPerson = (from) => String(from || '').startsWith('human:') || from === 'system';

/** Why nothing may run right now (null = it may). */
function pausedWhy() {
  if (ctx.setting('automation.paused', false) === true) return 'Automations are paused (Automations → Pause all).';
  if (cfg().paused === true) return 'The Command center is paused.';
  if (ctx.setting('agentNet.paused', false) === true) return 'Agent conversations are paused (System → Agent conversations).';
  return null;
}

// ------------------------------------------------------------------ who is in a room
/** The main agent as an agent id in Agent conversations ('claude' or 'bot-<id>'). */
function leadOf() {
  const m = cmd().main();
  if (m.kind === 'claude') return { id: 'claude', name: 'Claude', main: m };
  const b = bots().get(m.botId);
  return { id: `bot-${String(m.botId).toLowerCase()}`, name: b?.name || 'The main bot', main: m };
}
/** Command center member id ('bot:<id>', 'hal', 'llama', ...) ↔ agent id ('bot-<id>', 'hal', 'llama', ...). */
const agentIdOf = (memberId) => (String(memberId).startsWith('bot:') ? `bot-${String(memberId).slice(4).toLowerCase()}` : String(memberId));
function memberIdOf(agentId) { const d = registry().def(agentId); return d?.bot ? `bot:${d.botId}` : agentId; }

/** The team members a room gets: everyone switched on and ready (or the ones asked for), never the lead itself. */
async function teamFor(want = 'all') {
  const lead = leadOf();
  const all = (await cmd().members()).filter((x) => agentIdOf(x.id) !== lead.id);
  const late = (x) => registry().def(agentIdOf(x.id)) && registry().connectionOf(agentIdOf(x.id)) === 'grokbot'; // answers by email, hours later
  const usable = (x) => x.on && x.ready !== false && registry().def(agentIdOf(x.id)) && registry().setUp(agentIdOf(x.id)) !== false && !late(x);
  if (!Array.isArray(want) || !want.length || want.includes('all')) return { team: all.filter(usable).slice(0, 8), left: [] };
  const keys = want.map((w) => String(w || '').toLowerCase().replace(/^@/, '').trim()).filter(Boolean);
  const hit = (x) => keys.some((k) => k === x.id.toLowerCase() || k === agentIdOf(x.id) || k === x.name.toLowerCase() || k === x.name.toLowerCase().split(/\s+/)[0]);
  const asked = all.filter(hit);
  const left = asked.filter((x) => !usable(x)).map((x) => ({ id: x.id, name: x.name, why: x.ready === false ? x.why || 'not set up yet' : !x.on ? 'switched off in the Command center' : late(x) ? 'it only answers by email, too slow for a conversation' : 'not set up yet' }));
  const matches = (x, k) => k === x.id.toLowerCase() || k === agentIdOf(x.id) || k === x.name.toLowerCase() || k === x.name.toLowerCase().split(/\s+/)[0];
  for (const k of keys) if (!all.some((x) => matches(x, k))) left.push({ id: k, name: k, why: registry().findId(k) === lead.id ? 'it leads the room' : 'not on the team' });
  return { team: asked.filter(usable).slice(0, 8), left };
}

// ------------------------------------------------------------------ the app's own data (so even a weak model is grounded)
const money = (v) => `$${Math.round(Number(v || 0)).toLocaleString('en-US')}`;
const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayLabel = (d = new Date()) => d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

/** Today, money, calendar, drafts, client health and the team, read straight from the app (manage/home.js). */
async function gatherFacts() {
  const H = require('../manage/home');
  let h = {}; try { h = H.home(null); } catch (e) { h = { error: e.message }; }
  const s = ctx.store;
  const drafts = s.all('approvals', (a) => a.status === 'pending' && a.kind === 'message').map((a) => {
    const m = s.get('messages', a.refId); const who = s.get('contacts', m?.contactId)?.name || a.contact || s.get('clients', m?.clientId)?.name || 'a contact';
    return { id: a.id, text: `${m?.channel === 'sms' ? 'Text' : 'Email'} to ${who}${m?.subject ? `: ${m.subject}` : ''}` };
  }).slice(0, 10);
  let team = []; try { team = (await cmd().members()).filter((x) => x.on).map((x) => ({ id: x.id, name: x.name, doing: x.busy || 'idle', waiting: !!x.waiting, page: x.page })); } catch { /* team unknown */ }
  const waitingRuns = s.all('botRuns', (r) => r.status === 'waiting').slice(-8).map((r) => { const st = (r.steps || []).find((x) => x.waiting && x.allowed === undefined); return { id: r.id, botId: r.botId, bot: bots().get(r.botId)?.name || 'A bot', ask: cut(st?.say || st?.label || st?.tool || 'a step', 120) }; });
  return {
    date: localDate(), day: dayLabel(),
    reminders: (h.reminders || []).map((r) => ({ id: r.id, title: r.title, date: r.date, time: r.time || '', overdue: !!r.overdue })),
    events: (h.events || []).map((e) => ({ id: e.id, title: e.title, date: e.date, time: e.time || '', end: e.end || '' })),
    week: (h.week || []).slice(1, 4).map((d) => ({ date: d.date, dow: d.dow, items: (d.items || []).slice(0, 6).map((i) => `${i.time ? `${i.time} ` : ''}${i.title}${i.kind === 'post' ? ' (post)' : ''}`) })),
    money: h.money ? { mrr: h.money.mrr, arr: h.money.arr, paidMonth: h.money.paidMonth, outstanding: h.money.outstanding, overdue: (h.money.overdue || []).map((i) => ({ id: i.id, clientId: i.clientId, client: i.client || s.get('clients', i.clientId)?.name || '', amount: i.amount, number: i.number, dueDate: i.dueDate })), renewals: (h.money.renewals || []).slice(0, 5).map((r) => ({ client: r.name || r.client, date: r.renewalDate || r.date })) } : null,
    clients: (h.clients || []).slice(0, 15).map((c) => ({ id: c.id, name: c.name, status: c.status, monthly: c.monthly, flags: (c.flags || []).map((f) => f.text), outstanding: c.outstanding, scheduled: c.scheduled, inReview: c.inReview, postsWeek: c.publishedWeek, viewsWeek: c.weekViews })),
    waiting: h.waiting || {},
    todo: (h.todo || []).map((t) => ({ id: t.id, kind: t.kind, title: t.title, sub: t.sub || '', link: (t.actions || []).find((a) => a.route)?.route || null })),
    drafts, botCards: waitingRuns, team,
    agentApprovals: s.all('agentApprovals', (a) => a.status === 'pending').slice(-5).map((a) => ({ id: a.id, text: cut(a.summary, 140) })),
  };
}

/** The facts as plain lines for the agents. */
function factsText(f) {
  const L = [`FACTS FROM THE APP (${f.day}). Use only these numbers and names; never invent any.`];
  L.push(`Today: ${f.events.length ? f.events.map((e) => `${e.time || 'all day'} ${e.title}`).join('; ') : 'no calendar events'}.`);
  L.push(`Reminders due: ${f.reminders.length ? f.reminders.map((r) => `${r.title}${r.overdue ? ' (overdue)' : r.time ? ` at ${r.time}` : ''}`).join('; ') : 'none'}.`);
  if (f.week.length) L.push(`Next days: ${f.week.map((d) => `${d.dow} ${d.items.length ? d.items.join(', ') : 'nothing yet'}`).join(' | ')}.`);
  if (f.money) L.push(`Money: ${money(f.money.mrr)} a month recurring (${money(f.money.arr)} a year), ${money(f.money.paidMonth)} paid in this month, ${money(f.money.outstanding)} outstanding${f.money.overdue.length ? `, overdue: ${f.money.overdue.map((i) => `${i.client} ${money(i.amount)} (${i.number || 'invoice'}, due ${i.dueDate})`).join('; ')}` : ', nothing overdue'}.${f.money.renewals.length ? ` Renewals: ${f.money.renewals.map((r) => `${r.client} ${r.date}`).join('; ')}.` : ''}`);
  L.push(`Clients: ${f.clients.length ? f.clients.map((c) => `${c.name} (${c.status}, ${money(c.monthly)} a month${c.flags.length ? `; ${c.flags.join(', ')}` : '; all fine'}${c.postsWeek ? `; ${c.postsWeek} posts this week, ${c.viewsWeek} views` : ''})`).join('; ') : 'none active'}.`);
  L.push(`Drafts waiting for the founders' OK: ${f.drafts.length ? f.drafts.map((d) => d.text).join('; ') : 'none'}. Unread client messages: ${f.waiting.unread || 0}. Items in Approvals: ${f.waiting.approvals || 0}.`);
  if (f.botCards.length) L.push(`Bots waiting for an OK: ${f.botCards.map((b) => `${b.bot}: ${b.ask}`).join('; ')}.`);
  if (f.agentApprovals.length) L.push(`Agent actions waiting for approval: ${f.agentApprovals.map((a) => a.text).join('; ')}.`);
  L.push(`To do (from Home): ${f.todo.length ? f.todo.slice(0, 10).map((t) => `${t.title}${t.sub ? ` (${t.sub})` : ''}`).join('; ') : 'nothing'}.`);
  if (f.team.length) L.push(`Team right now: ${f.team.map((t) => `${t.name} ${t.waiting ? 'waiting for an OK' : t.doing}`).join('; ')}.`);
  return noDash(L.join('\n')).slice(0, 6000);
}

/** A brief written in code from the facts, used when the lead can't finish one (no AI, stopped, capped). */
function codeBrief(f, said = []) {
  const L = [`Today's brief for ${f.day}.`];
  L.push(`Today: ${f.events.length ? f.events.map((e) => `${e.time || 'all day'} ${e.title}`).join('; ') : 'nothing on the calendar'}${f.reminders.length ? `. Reminders: ${f.reminders.map((r) => r.title + (r.overdue ? ' (overdue)' : '')).join('; ')}` : ''}.`);
  const flagged = f.clients.filter((c) => c.flags.length);
  L.push(`Clients: ${flagged.length ? flagged.map((c) => `${c.name}: ${c.flags.join(', ')}`).join('; ') : f.clients.length ? 'all fine' : 'no active clients'}.`);
  if (f.money) L.push(`Money: ${money(f.money.mrr)} a month recurring, ${money(f.money.paidMonth)} in this month, ${money(f.money.outstanding)} outstanding${f.money.overdue.length ? ` (${f.money.overdue.length} overdue)` : ''}.`);
  L.push(`Drafts and approvals: ${f.drafts.length} draft${f.drafts.length === 1 ? '' : 's'} waiting, ${f.waiting.approvals || 0} item${(f.waiting.approvals || 0) === 1 ? '' : 's'} in Approvals.`);
  if (f.team.length) L.push(`Team: ${f.team.map((t) => `${t.name} ${t.waiting ? 'is waiting for your OK' : t.doing === 'idle' ? 'is free' : `is ${String(t.doing).toLowerCase()}`}`).join('; ')}.`);
  for (const s of said.slice(0, 4)) L.push(`${s.name} said: ${cut(s.text, 240)}`);
  const first = f.todo.slice(0, 3);
  if (first.length) L.push(`First things: ${first.map((t, i) => `${i + 1}. ${t.title}${t.sub ? ` (${t.sub})` : ''}`).join(' ')}`);
  return noDash(L.join('\n'));
}

/** What in the facts needs a founder, each with where to do it. */
function factsNeeds(f) {
  const out = [];
  for (const t of f.todo.slice(0, 10)) out.push({ id: /^ap:/.test(t.id) ? t.id : `todo:${t.id}`, kind: t.kind || 'todo', text: `${t.title}${t.sub ? ` (${t.sub})` : ''}`, link: t.link || '/home' });
  for (const b of f.botCards) out.push({ id: `run:${b.id}`, kind: 'bot', text: `${b.bot} is waiting for your OK: ${b.ask}`, link: `/bots?bot=${b.botId}` });
  for (const r of f.reminders) out.push({ id: `rem:${r.id}`, kind: 'reminder', text: `Reminder${r.overdue ? ' (overdue)' : ''}: ${r.title}`, link: `/calendar?day=${r.date}&event=${r.id}` });
  for (const a of f.agentApprovals) out.push({ id: `aa:${a.id}`, kind: 'approval', text: `An agent needs your approval: ${a.text}`, link: '/system?tab=conversations' });
  return out;
}

// ------------------------------------------------------------------ rooms
const rooms = () => ctx.store.all('agentThreads', (t) => t.command);
const runningRooms = () => rooms().filter((t) => t.command.status === 'running');
function roomOf(id) { const t = ctx.store.get('agentThreads', id); if (!t || !t.command) throw err('That room is gone.', 404); return t; }
function setRoom(id, patch) { const t = ctx.store.update('agentThreads', id, (x) => ({ command: { ...(x.command || {}), ...patch } })); publish('room', { id }); return t; }
function recordSystem(t, body, extra = {}) {
  const m = ctx.store.insert('agentMessages', { threadId: t.id, workspaceId: t.workspaceId, from: 'system', to: ['*'], type: 'system', body, context: [], deliveries: {}, inReplyTo: null, action: null, ...extra });
  ctx.store.update('agentThreads', t.id, { lastAt: m.createdAt, preview: String(body).slice(0, 140) });
  events.publish('agentnet', { kind: 'message', threadId: t.id, id: m.id }, { coalesceKey: `agentnet:message:${t.id}` });
  publish('room', { id: t.id });
  return m;
}

const LEAD_NOTE = (team, c) => [
  `You LEAD this Command center room (${c.kind === 'brief' ? 'the daily brief' : c.kind === 'task' ? 'the daily tasks' : 'a job from the founders'}). The founders are not watching: you and your team work it out on your own.`,
  team.length ? `Your team in this room:\n${team.map((x) => `- ${x.name}: ${x.about}`).join('\n')}` : 'Nobody else is in this room: do it yourself.',
  'How it works: hand a part of the job to a member with a line that starts with @ and their name, then the task (one line each; several at once is fine when they don\'t depend on each other). They answer here and then you get another turn. Only ask members listed above. Do quick things yourself.',
  'When you have what you need, write the final result. Start it with "DONE:" and a one-line summary, then these lines: "Decided: ...", "Done: ..." (what the team did), "Needs you: ..." (only what a founder must do: approve a draft, decide, call someone; "nothing" if none).',
  'Nobody sends, posts, publishes or approves anything: drafts wait for the founders in Approvals. Use only facts from the app data below or from what the team said; never invent numbers, names or emails.',
].join('\n\n');
const MEMBER_NOTE = (lead) => `This is a Command center room led by ${lead}. Do the part you were asked, inside the app (research, drafts, notes, reminders), then report back in a few short lines: what you did, what you found, and anything a founder must do. Ask another member with @Name only if you truly need them. Never send, post or approve anything: drafts wait for the founders.`;

/** broker hook: the room's instructions and data on top of each agent's usual prompt. */
function prompt(t, agentId) {
  const c = t.command || {};
  if (agentId === c.lead) {
    const team = t.participants.filter((a) => a !== agentId).map((a) => ({ name: nameOf(a), about: registry().aboutOf(a) }));
    return [LEAD_NOTE(team, c), c.context || ''].filter(Boolean).join('\n\n');
  }
  return [MEMBER_NOTE(nameOf(c.lead)), c.context ? c.context.slice(0, 3500) : ''].filter(Boolean).join('\n\n');
}

/** Questions (hand-offs) between two agents so far, either way round. */
function pairCount(msgs, a, b) { return msgs.filter((m) => ['question', 'task_request', 'message', 'critique_request'].includes(m.type) && ((m.from === a && (m.to || []).includes(b)) || (m.from === b && (m.to || []).includes(a)))).length; }

/** broker hook: before a reply in a room is posted. */
function guard(t, agentId, msg, { text, outgoing }) {
  const c = t.command; if (!c) return { text, outgoing };
  if (c.status !== 'running') return { text: '', outgoing: [] }; // a late answer after the room ended: its result is already written
  const upd = {}; const notes = []; let finish = null;
  const since = ms(c.openedAt || c.startedAt);
  const msgs = ctx.store.all('agentMessages', (x) => x.threadId === t.id && ms(x.createdAt) >= since);
  const why = pausedWhy(); if (why) { finish = { status: 'stopped', reason: why }; outgoing = []; }
  const turns = (c.turns || 0) + 1; upd.turns = turns;
  const isLead = agentId === c.lead;
  // The same message twice (a loop): drop it and stop the room.
  const n = norm(text);
  if (n.length > 12 && msgs.some((x) => !isPerson(x.from) && !x.summary && norm(x.body) === n)) {
    finish = finish || { status: 'stopped', reason: `${nameOf(agentId)} said the same thing twice, so the room stopped.` }; text = ''; outgoing = [];
  }
  const done = isLead && /^\s*(\*\*)?\s*DONE\b\s*:?/im.test(text || '');
  if (done) { outgoing = []; finish = finish || { status: 'done' }; upd.finalText = text; }
  const tried = (outgoing || []).length > 0;
  const kept = [];
  for (const o of outgoing || []) {
    if (o.type === 'action_request') { kept.push(o); continue; } // becomes an approval a founder decides
    const to = [...new Set((o.to || []).map((x) => registry().findId(x) || String(x)))].filter((a) => a !== agentId && a !== '*');
    for (const a of to.filter((x) => !t.participants.includes(x))) notes.push(`${nameOf(a)} isn't in this room, so ${nameOf(agentId)}'s message to them wasn't passed on.`);
    let ok = to.filter((a) => t.participants.includes(a));
    const loop = ok.filter((a) => pairCount(msgs, agentId, a) >= PAIR_MAX);
    for (const a of loop) notes.push(`Stopped a back-and-forth between ${nameOf(agentId)} and ${nameOf(a)} (${PAIR_MAX} questions already).`);
    ok = ok.filter((a) => !loop.includes(a));
    if (!ok.length) continue;
    if (msgs.some((x) => ['question', 'task_request'].includes(x.type) && norm(x.body) === norm(o.body) && ok.every((a) => (x.to || []).includes(a)))) { notes.push(`${nameOf(agentId)} asked the same thing twice; the second time wasn't passed on.`); continue; }
    kept.push({ ...o, to: ok, type: ['question', 'task_request', 'critique_request'].includes(o.type) ? o.type : 'question' });
  }
  outgoing = kept;
  if (!finish && turns - (c.turnStart || 0) >= maxTurns()) {
    const natural = isLead && String(msg.from || '').startsWith('human:') && msg.type !== 'context' && !outgoing.length;
    if (!natural) { if (outgoing.length) notes.push(`${nameOf(agentId)}'s hand-off wasn't passed on: the room reached its limit of ${maxTurns()} turns.`); outgoing = []; finish = { status: 'stopped', reason: `The room reached its limit of ${maxTurns()} turns.`, capped: true }; }
  }
  if (isLead) Object.assign(upd, { lastLeadAt: nowIso(), asked: outgoing.flatMap((o) => o.to || []), leadToHuman: String(msg.from || '').startsWith('human:') && msg.type !== 'context' && !(tried && !outgoing.length && !done), ...(text ? { lastLeadText: text } : {}) });
  if (finish) upd.finish = finish;
  ctx.store.update('agentThreads', t.id, (x) => ({ command: { ...(x.command || {}), ...upd } }));
  for (const b of notes) recordSystem(t, b);
  return { text, outgoing };
}

/** broker hook: a delivery in a room ended. Decide what happens next. */
function settle(id) {
  const t = ctx.store.get('agentThreads', id); const c = t?.command;
  if (!c || c.status !== 'running') return;
  if (c.finish) return finalize(id, c.finish);
  const msgs = ctx.store.all('agentMessages', (m) => m.threadId === id && ms(m.createdAt) >= ms(c.openedAt || c.startedAt));
  if (msgs.some((m) => Object.values(m.deliveries || {}).some((d) => LIVE.includes(d.status)))) return; // still working
  const lastLead = ms(c.lastLeadAt);
  const toLead = msgs.filter((m) => m.deliveries?.[c.lead] && ms(m.createdAt) >= lastLead).pop();
  if (toLead && toLead.deliveries[c.lead].status === 'failed' && ms(toLead.createdAt) >= lastLead) {
    const e = String(toLead.deliveries[c.lead].error || '');
    const plainErr = /No agent could complete|not connected ·/i.test(e) ? 'it has no AI to think with right now (the free Llama on this PC didn\'t answer and no other AI is connected). Check Settings → AI, then try again.' : cut(e, 300);
    return finalize(id, { status: 'failed', reason: `${nameOf(c.lead)} couldn't answer: ${plainErr}` });
  }
  if (toLead && ['skipped', 'stopped', 'left'].includes(toLead.deliveries[c.lead].status) && !lastLead) return finalize(id, { status: 'failed', reason: `${nameOf(c.lead)} didn't answer.` });
  const agentMsgs = msgs.filter((m) => !isPerson(m.from) && m.body);
  if (!lastLead && !agentMsgs.length) return finalize(id, { status: 'failed', reason: `${nameOf(c.lead)} didn't answer.` });
  const memberAfter = agentMsgs.some((m) => m.from !== c.lead && ms(m.createdAt) > lastLead);
  if (lastLead && !memberAfter && !(c.asked || []).length && c.leadToHuman) return finalize(id, { status: 'done' });
  if ((c.nudges || 0) >= MAX_NUDGES) return finalize(id, { status: 'stopped', reason: `${nameOf(c.lead)} kept going without writing the final result.` });
  // Everyone it asked has answered (or couldn't): the lead's turn again.
  const failed = msgs.filter((m) => ms(m.createdAt) >= lastLead).flatMap((m) => Object.entries(m.deliveries || {}).filter(([a, d]) => a !== c.lead && d.status === 'failed').map(([a, d]) => `${nameOf(a)} couldn't answer (${cut(d.error, 120)})`));
  const body = [
    !memberAfter && !failed.length ? `Nothing new was handed on (only the members of this room can be asked, and the same two can't go back and forth more than ${PAIR_MAX} times): ${t.participants.filter((a) => a !== c.lead).map(nameOf).join(', ') || 'nobody else is in it'}.` : failed.length ? `Your team has answered what it could. ${failed.join('; ')}.` : 'Your team has answered (above).',
    'If you still need something, ask a member with @Name. Otherwise write the final result now: start with "DONE:" and a one-line summary, then "Decided: ...", "Done: ...", "Needs you: ...".',
  ].join(' ');
  setRoom(id, { nudges: (c.nudges || 0) + 1 });
  try {
    // Type 'context' marks the Command center's nudge (a founder's own message is type 'message').
    broker().send({ threadId: id, from: 'human:command', to: [c.lead], type: 'context', body });
  } catch (e) { finalize(id, { status: 'failed', reason: e.message }); }
}

// ------------------------------------------------------------------ results
const HEAD = /^\s*(?:[-*•]\s*)?(?:\*\*)?\s*(decided|done|needs you|needs a founder|made)\s*(?:\*\*)?\s*:\s*(.*)$/i;
/** "DONE: summary / Decided: ... / Done: ... / Needs you: ..." → parts. */
function parseResult(raw) {
  const text = String(raw || '').replace(/^\s*(\*\*)?\s*DONE\b\s*:?\s*(\*\*)?\s*/i, '').trim();
  const out = { text, summary: '', decided: [], done: [], needsYou: [] };
  let cur = null;
  const add = (k, v) => { for (const p of String(v || '').split(/\s*;\s+|\s+\u2022\s+/)) { const s = p.replace(/^[-*•\d.)\s]+/, '').trim(); if (s && !/^(nothing|none|n\/a|no)\.?$/i.test(s)) out[k].push(cut(s, 400)); } };
  for (const line of text.split('\n')) {
    const h = HEAD.exec(line);
    if (h) { const k = h[1].toLowerCase(); cur = k === 'decided' ? 'decided' : k.startsWith('needs') ? 'needsYou' : 'done'; add(cur, h[2]); continue; }
    if (cur && /^\s*([-*•]|\d+[.)])\s+/.test(line)) { add(cur, line); continue; }
    if (line.trim() && !out.summary) out.summary = cut(line.trim(), 240);
    if (!line.trim()) cur = null;
  }
  if (!out.summary) out.summary = cut(out.done[0] || out.decided[0] || text, 240);
  return out;
}

/** Where a "Needs you" line is done in the app (best guess from its words). */
function linkFor(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(draft|approve|approval|email|text message|reply)\b/.test(t)) return '/approvals';
  const words = (n) => { const w = String(n || '').toLowerCase().split(/\s+/).filter(Boolean); return [w.join(' '), ...(w[0] && w[0].length >= 4 ? [w[0]] : [])]; };
  const client = ctx.store.all('clients', (c) => c.status !== 'archived').find((c) => c.name && words(c.name).some((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t)));
  if (/\b(invoice|paid|pay|owes?|payment|money|renewal)\b/.test(t)) return client ? `/clients/${client.id}?tab=money` : '/finance';
  if (client) return `/clients/${client.id}`;
  if (/\b(remind|reminder|calendar|meeting|call)\b/.test(t)) return '/calendar';
  const bot = bots().list().find((b) => t.includes(String(b.name).toLowerCase()));
  if (bot) return `/bots?bot=${bot.id}`;
  if (/\bnote\b/.test(t)) return '/notes';
  if (/\b(video|clip|review)\b/.test(t)) return '/approvals';
  return null;
}

/** What the room made or left waiting in the app since it started (drafts, bot cards, HAL buttons, reminders, notes). */
function madeSince(since, t) {
  const s = ctx.store; const needs = []; const made = [];
  const after = (x) => ms(x.createdAt || x.at || x.startedAt) >= since;
  for (const a of s.all('approvals', (x) => x.status === 'pending' && after(x))) {
    const m = a.kind === 'message' ? s.get('messages', a.refId) : null;
    const who = m ? s.get('contacts', m.contactId)?.name || a.contact || 'a contact' : null;
    needs.push({ id: `ap:${a.id}`, kind: a.kind === 'clip' ? 'review' : 'draft', text: a.kind === 'clip' ? `Video to review: ${a.title || 'a clip'}` : `Draft ${m?.channel === 'sms' ? 'text' : 'email'} to ${who}${m?.subject ? ` ("${cut(m.subject, 60)}")` : ''} waiting for your OK`, link: '/approvals' });
  }
  for (const r of s.all('botRuns', (x) => x.status === 'waiting' && after(x))) { const st = (r.steps || []).find((x) => x.waiting && x.allowed === undefined); needs.push({ id: `run:${r.id}`, kind: 'bot', text: `${bots().get(r.botId)?.name || 'A bot'} is waiting for your OK: ${cut(st?.say || st?.tool || 'a step', 140)}`, link: `/bots?bot=${r.botId}` }); }
  for (const m of s.all('halMessages', (x) => x.confirm && !x.confirm.done && after(x))) needs.push({ id: `hal:${m.id}`, kind: 'hal', text: `HAL needs your OK: ${cut(m.confirm.label || m.text, 140)}`, link: null, open: 'hal' });
  for (const a of s.all('agentApprovals', (x) => x.status === 'pending' && x.threadId === t.id)) needs.push({ id: `aa:${a.id}`, kind: 'approval', text: `${nameOf(a.from)} needs your approval: ${cut(a.summary, 140)}`, link: '/system?tab=conversations' });
  for (const e of s.all('opsEvents', (x) => x.kind === 'reminder' && !x.done && after(x))) made.push({ id: `rem:${e.id}`, kind: 'reminder', text: `Reminder: ${e.title} (${e.date}${e.time ? ` ${e.time}` : ''})`, link: `/calendar?day=${e.date}&event=${e.id}` });
  for (const n of s.all('notes', (x) => !x.deletedAt && after(x))) made.push({ id: `note:${n.id}`, kind: 'note', text: `Note: ${cut(n.title || n.body, 100)}`, link: `/notes?note=${n.id}` });
  for (const d of s.all('documents', (x) => after(x))) made.push({ id: `doc:${d.id}`, kind: 'document', text: `Document: ${cut(d.title, 100)}`, link: '/data?tab=documents' });
  return { needs, made };
}

function resultText(r) {
  return noDash([r.summary, r.decided.length ? `Decided: ${r.decided.join('; ')}` : '', r.done.length ? `Done: ${r.done.join('; ')}` : '', r.made.length ? `Made: ${r.made.map((x) => x.text).join('; ')}` : '', `Needs you: ${r.needsYou.length ? r.needsYou.map((x) => x.text).join('; ') : 'nothing'}`].filter(Boolean).join('\n'));
}

/** End a room: stop what's left, write the result, keep it in the notebook, deliver it (brief, notification). */
function finalize(id, f = {}) {
  const t = ctx.store.get('agentThreads', id); const c = t?.command;
  if (!c || c.status !== 'running') return null;
  setRoom(id, { status: 'closing' }); // nothing else finalizes it meanwhile
  try { broker().halt(id); } catch { /* nothing running */ }
  for (const r of ctx.store.all('botRuns', (x) => x.by === `agentnet:${id}` && x.status === 'working')) { try { bots().stop(r.id, 'system'); } catch { /* gone */ } }
  // Questions still waiting in a busy bot's line would otherwise run after the room ended.
  for (const q of ctx.store.all('botMessages', (x) => x.queued && x.by === `agentnet:${id}`)) { try { bots().unqueue(q.id); } catch { /* it just started */ } }
  const msgs = ctx.store.all('agentMessages', (m) => m.threadId === id && ms(m.createdAt) >= ms(c.openedAt || c.startedAt));
  const leadMsgs = msgs.filter((m) => m.from === c.lead && m.body);
  const finalRaw = c.finalText || (f.status === 'done' ? leadMsgs[leadMsgs.length - 1]?.body : '') || '';
  const parsed = parseResult(finalRaw);
  const said = msgs.filter((m) => !isPerson(m.from) && m.from !== c.lead && m.body && m.type === 'reply').slice(-4).map((m) => ({ name: nameOf(m.from), text: m.body }));
  let fallback = false;
  if (!finalRaw.trim()) {
    fallback = true;
    if (c.kind === 'brief' && c.facts) { parsed.text = codeBrief(c.facts, said); parsed.summary = `Today's brief for ${c.facts.day}, written from the app's data because ${nameOf(c.lead)} didn't finish one.`; }
    else {
      // The last thing anyone actually said (a lead line that only hands work on with @Name isn't a result).
      const words = (b) => String(b || '').split('\n').filter((l) => !/^\s*@[A-Za-z]/.test(l)).join('\n').trim();
      const lastSaid = msgs.filter((m) => !isPerson(m.from) && m.type === 'reply' && words(m.body)).pop();
      const last = words(lastSaid?.body).replace(/^\s*DONE\b\s*:?\s*/i, ''); parsed.text = last; parsed.summary = cut(f.reason || firstLine(last, 200) || 'The room ended without a result.', 240); if (last) parsed.done.push(cut(`${nameOf(lastSaid.from)} said: ${firstLine(last, 280)}`, 300)); }
  }
  const app = madeSince(ms(c.openedAt || c.startedAt), t);
  const fromWords = parsed.needsYou.map((x, i) => ({ id: `say:${id}:${i}`, kind: 'note', text: x, link: linkFor(x) }));
  const fromFacts = c.kind === 'brief' && c.facts ? factsNeeds(c.facts) : [];
  const seen = new Set(); const needsYou = [...fromWords, ...app.needs, ...fromFacts].filter((x) => { const k = norm(x.text); if (seen.has(x.id) || seen.has(k)) return false; seen.add(x.id); seen.add(k); return true; }).slice(0, 25).map((x) => ({ ...x, roomId: id, at: nowIso() }));
  const result = { summary: noDash(parsed.summary), text: noDash(parsed.text), decided: parsed.decided.map(noDash), done: parsed.done.map(noDash), made: app.made, needsYou, fallback };
  const status = f.status === 'done' ? 'done' : f.status === 'failed' ? 'failed' : 'stopped';
  setRoom(id, { status, reason: f.reason || null, endedAt: nowIso(), result, finish: null });
  recordSystem(t, resultText(result), { summary: true, result: true });
  try { result.noteId = require('../hal/memory').add({ text: noDash(`Command center ${c.kind === 'brief' ? 'daily brief' : c.kind === 'task' ? 'daily tasks' : 'room'} "${t.title}" (${localDate()}): ${resultText(result)}`).slice(0, 3000), kind: 'note', source: 'Command center', by: 'command', key: `commandroom:${id}`, about: t.participants.map(nameOf) })?.id || null; setRoom(id, { result }); } catch { /* notebook off */ }
  audit.log('system', 'command.room_ended', { threadId: id, kind: c.kind, status, reason: f.reason || null, turns: c.turns || 0, needsYou: needsYou.length });
  if (c.routineId) setRoutine(c.routineId, { lastResult: { status, text: result.summary, roomId: id, at: nowIso(), needsYou: needsYou.length } });
  if (c.kind === 'brief') {
    // digest: the same day written in code from the app's numbers, always there whatever the lead wrote.
    save({ brief: { roomId: id, routineId: c.routineId || null, at: nowIso(), date: localDate(), title: "Today's brief", summary: result.summary, text: result.text, digest: c.facts ? codeBrief(c.facts) : null, decided: result.decided, done: result.done, needsYou, fallback, status, facts: c.facts || null } }, 'brief');
    events.publish('notify', { kind: 'agents', title: "Today's brief is ready", body: cut(`${result.summary}${needsYou.length ? ` ${needsYou.length} thing${needsYou.length === 1 ? '' : 's'} need you.` : ''}`, 300), route: '/command' });
  } else if (!/^Stopped by /.test(f.reason || '')) {
    const title = c.kind === 'task' ? (status === 'done' ? 'Daily tasks: the team is done' : 'Daily tasks stopped') : status === 'done' ? `The team finished: ${cut(t.title, 60)}` : `A Command center room stopped: ${cut(t.title, 50)}`;
    events.publish('notify', { kind: 'agents', title, body: cut(`${status === 'done' ? result.summary : f.reason || result.summary}${needsYou.length ? ` ${needsYou.length} need${needsYou.length === 1 ? 's' : ''} you.` : ''}`, 300), route: `/command?room=${id}` });
  }
  publish('room', { id });
  return result;
}

/**
 * Start a room. kind talk|brief|task; members 'all' or a list (member ids like 'bot:abc', 'hal', 'llama', or names).
 * The opening message goes to the lead from the founder (talk) or from the Command center (routines).
 */
async function startRoom({ kind = 'talk', text, members = 'all', routineId = null, actor = 'user', title = null, context = '', facts = null } = {}) {
  const body = String(text || '').trim(); if (!body) throw err('Write what the team should do.');
  const why = pausedWhy(); if (why) throw err(`${why} Resume it to start a room.`, 409);
  const live = runningRooms(); if (live.length >= maxRooms()) throw err(`${live.length} rooms are already working (the most at once is ${maxRooms()}). Wait for one to finish or stop one.`, 409);
  const lead = leadOf();
  if (lead.main.kind === 'claude') { const s = cmd().setupNeeded(lead.main); if (s?.need === 'install') throw err('Claude Code isn\'t installed on this PC yet, so Claude can\'t lead a room. Install it at the top of the Command center, or make a bot the main agent.'); }
  if (!registry().def(lead.id)) throw err('The main agent can\'t take part in rooms yet. Pick it again at the top of the Command center.');
  const { team, left } = await teamFor(members);
  if (runningRooms().length >= maxRooms()) throw err(`${maxRooms()} rooms are already working. Wait for one to finish or stop one.`, 409); // checked again after the wait
  const from = String(actor).startsWith('human:') ? actor : actor === 'user' ? 'human:command' : `human:${actor}`;
  const t = broker().createThread({ title: title || cut(firstLine(body, 80), 80), workspaceId: 'internal', participants: [lead.id, ...team.map((x) => agentIdOf(x.id))], createdBy: from.slice(6), mode: 'all' });
  ctx.store.update('agentThreads', t.id, { command: { kind: ['brief', 'task'].includes(kind) ? kind : 'talk', routineId, lead: lead.id, members: team.map((x) => x.id), status: 'running', startedAt: nowIso(), endedAt: null, turns: 0, turnStart: 0, nudges: 0, asked: [], lastLeadAt: null, leadToHuman: false, finish: null, reason: null, result: null, context: context || '', facts: facts || null, startedBy: from } });
  if (left.length) recordSystem(t, `Left out of this room: ${left.map((x) => `${x.name} (${x.why})`).join(', ')}.`);
  audit.log(from.slice(6), 'command.room_started', { threadId: t.id, kind, routineId, lead: lead.id, members: team.map((x) => x.id) });
  try { broker().send({ threadId: t.id, from, to: [lead.id], type: kind === 'talk' ? 'message' : 'task_request', body: body.slice(0, 8000) }); }
  catch (e) { finalize(t.id, { status: 'failed', reason: e.message }); throw err(e.message); }
  publish('room', { id: t.id });
  return roomView(ctx.store.get('agentThreads', t.id));
}

/** A founder joins in: the message goes to the lead (or to the members it @mentions). A finished room opens again. */
function say(id, text, actor) {
  const t = roomOf(id); const c = t.command; const body = String(text || '').trim(); if (!body) throw err('Write a message first.');
  const why = pausedWhy(); if (why) throw err(`${why} Resume it to carry on.`, 409);
  if (c.status !== 'running') {
    if (runningRooms().length >= maxRooms()) throw err(`${maxRooms()} rooms are already working. Wait for one to finish first.`, 409);
    ctx.store.update('agentThreads', id, { paused: false });
    setRoom(id, { status: 'running', openedAt: nowIso(), endedAt: null, finish: null, reason: null, finalText: null, nudges: 0, turnStart: c.turns || 0, asked: [], lastLeadAt: null, leadToHuman: false });
  } else setRoom(id, { turnStart: c.turns || 0, nudges: 0 });
  const mentioned = [...body.matchAll(/(?:^|[\s(])@([A-Za-z][\w.-]{0,30})/g)].map((m) => registry().findId(m[1])).filter((a) => a && t.participants.includes(a));
  const from = String(actor).startsWith('human:') ? actor : `human:${actor}`;
  const m = broker().send({ threadId: id, from, to: mentioned.length ? [...new Set(mentioned)] : [c.lead], type: 'message', body: body.slice(0, 8000) });
  audit.log(from.slice(6), 'command.room_said', { threadId: id });
  publish('room', { id });
  return { ok: true, id: m.id, room: roomView(ctx.store.get('agentThreads', id)) };
}

function stopRoom(id, actor) {
  const t = roomOf(id);
  if (t.command.status !== 'running') return roomView(t);
  finalize(id, { status: 'stopped', reason: `Stopped by ${nameOf(String(actor).startsWith('human:') ? actor : `human:${actor}`)}.` });
  return roomView(ctx.store.get('agentThreads', id));
}

const ROOM_ST = { running: 'Working', closing: 'Finishing', done: 'Done', stopped: 'Stopped', failed: 'Didn\'t finish' };
function roomView(t) {
  const c = t.command;
  const msgs = ctx.store.all('agentMessages', (m) => m.threadId === t.id);
  const live = (st) => [...new Set(msgs.flatMap((m) => Object.entries(m.deliveries || {}).filter(([, d]) => d.status === st).map(([a]) => nameOf(a))))];
  const r = c.routineId ? routinesRaw().find((x) => x.id === c.routineId) : null;
  return {
    id: t.id, title: t.title, kind: c.kind, status: c.status, statusLabel: ROOM_ST[c.status] || c.status,
    lead: { id: memberIdOf(c.lead), agentId: c.lead, name: nameOf(c.lead) },
    members: t.participants.filter((a) => a !== c.lead).map((a) => ({ id: memberIdOf(a), agentId: a, name: nameOf(a) })),
    routineId: c.routineId || null, routineName: r?.name || null, startedBy: c.startedBy ? nameOf(c.startedBy) : null,
    startedAt: c.startedAt, endedAt: c.endedAt || null, lastAt: t.lastAt, turns: Math.max(0, (c.turns || 0) - (c.turnStart || 0)), maxTurns: maxTurns(),
    reason: c.reason || null, result: c.result || null, working: c.status === 'running' ? live('running') : [], waitingOn: c.status === 'running' ? live('waiting') : [],
    messages: msgs.filter((m) => m.type !== 'join').length, preview: t.preview || '', link: `/command?room=${t.id}`,
  };
}
function roomMessages(id) {
  const t = roomOf(id); const c = t.command;
  const parts = t.participants;
  return ctx.store.all('agentMessages', (m) => m.threadId === id && m.type !== 'join').map((m) => {
    const role = m.summary ? 'result' : m.from === 'system' ? 'system' : m.from === c.lead ? 'lead' : m.from === 'human:command' ? (m.type === 'context' ? 'nudge' : 'command') : String(m.from).startsWith('human:') ? 'founder' : 'member';
    const mentions = [...new Set([...String(m.body || '').matchAll(/(?:^|[\s(])@([A-Za-z][\w.\/-]{0,30})/g)].map((x) => registry().findId(x[1])).filter((a) => a && parts.includes(a)))].map((a) => ({ id: memberIdOf(a), name: nameOf(a) }));
    const ds = Object.entries(m.deliveries || {}).map(([a, d]) => ({ id: memberIdOf(a), name: nameOf(a), status: d.status, ...(d.error ? { error: d.error } : {}) }));
    return { id: m.id, who: { id: role === 'founder' ? m.from.slice(6) : role === 'command' || role === 'nudge' ? 'command' : m.from === 'system' ? 'system' : memberIdOf(m.from), name: m.from === 'system' ? 'Command center' : nameOf(m.from), role }, role, type: m.type, handoff: ['question', 'task_request'].includes(m.type) && !isPerson(m.from),
      text: m.body, time: m.createdAt, to: (m.to || []).map((x) => (x === '*' ? 'Everyone' : nameOf(x))), mentions, replyTo: m.inReplyTo || null, deliveries: ds };
  });
}
function listRooms({ limit = 30 } = {}) { return rooms().sort((a, b) => String(b.command.startedAt).localeCompare(String(a.command.startedAt))).slice(0, limit).map(roomView); }

// ------------------------------------------------------------------ routines
const BUILT_INS = [
  { id: 'brief', builtIn: 'brief', name: 'Daily brief', kind: 'brief', members: 'all', every: 'weekday', at: '08:30', on: true,
    instructions: "Write today's brief for Ryan and Ben from the app data you were given. Ask the team for their part where it helps (a bot for what it is working on or what is waiting, HAL for the calendar and reminders). Then write the brief in short lines: Today, Clients, Money, Drafts and approvals, Team, and the 3 things to do first." },
  { id: 'tasks', builtIn: 'tasks', name: 'Daily tasks', kind: 'task', members: 'all', every: 'weekday', at: '09:00', on: true,
    instructions: "Turn today's to-dos into hand-offs. For each one the team can do inside the app (research, a draft, a note, a reminder, a list), hand it to the member who fits with @Name and a clear task. Things only a founder can do (approve, pay, call, decide) go under Needs you. When the team reports back, write the final result." },
];
function routinesRaw() {
  const c = cfg();
  if (Array.isArray(c.routines)) return c.routines;
  // First time: the two built in, plus every standing order saved before (kept working as kind 'order').
  const seeded = [...BUILT_INS.map((b) => ({ ...b, task: b.instructions, createdAt: nowIso(), lastRun: null, lastResult: null })),
    ...(Array.isArray(c.standing) ? c.standing : []).filter((s) => s && s.task).map((s) => ({ ...s, kind: 'order', instructions: s.task, members: 'all', name: s.name || firstLine(s.task, 50) }))];
  ctx.store.setSettings({ command: { routines: seeded } });
  return seeded;
}
const DAYNAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const EVERY_ALIAS = { daily: 'day', day: 'day', weekdays: 'weekday', weekday: 'weekday', weekly: 'week', week: 'week', hours: 'hours', hourly: 'hours', minutes: 'minutes', times: 'times' };
/** "daily 08:30" | "weekdays 8:30" | "weekly mon 09:00" | "every 3 hours [from 08:00]" | { every, at, day, hours, ... }. */
function parseSchedule(s, prev = {}) {
  const pad = (x) => String(x || '').trim().replace(/^(\d):/, '0$1:');
  if (typeof s === 'string') {
    const t = s.toLowerCase().trim(); let m;
    if ((m = /^(?:daily|every ?day)\s+(?:at\s+)?(\d{1,2}:\d\d)/.exec(t))) return { every: 'day', at: pad(m[1]) };
    if ((m = /^(?:weekdays?|every weekday)\s+(?:at\s+)?(\d{1,2}:\d\d)/.exec(t))) return { every: 'weekday', at: pad(m[1]) };
    if ((m = /^(?:weekly|every)\s+([a-z]{3})[a-z]*\s+(?:at\s+)?(\d{1,2}:\d\d)/.exec(t)) && DAYNAMES.includes(m[1])) return { every: 'week', day: DAYNAMES.indexOf(m[1]), at: pad(m[2]) };
    if ((m = /^every\s+(\d{1,2})\s+hours?(?:\s+from\s+(\d{1,2}:\d\d))?/.exec(t))) return { every: 'hours', hours: Number(m[1]), at: pad(m[2] || '08:00') };
    throw err('Write the schedule like "weekdays 08:30", "daily 09:00", "weekly mon 09:00" or "every 3 hours".');
  }
  const o = s && typeof s === 'object' ? s : {};
  const every = EVERY_ALIAS[o.every] || (o.every ? null : prev.every) || 'weekday';
  if (!every) throw err('The schedule must be daily, weekdays, weekly or every N hours.');
  const day = o.day !== undefined ? (DAYNAMES.includes(String(o.day).slice(0, 3).toLowerCase()) ? DAYNAMES.indexOf(String(o.day).slice(0, 3).toLowerCase()) : Number(o.day)) : prev.day;
  return { every, at: pad(o.at || prev.at || '09:00'), day, hours: o.hours ?? prev.hours, minutes: o.minutes ?? prev.minutes, times: o.times ?? prev.times, days: o.days ?? prev.days };
}
function cleanRoutine(b, prev = {}) {
  const kind = KINDS.includes(b.kind) ? b.kind : prev.kind || 'task';
  const instructions = String(b.instructions ?? b.task ?? prev.instructions ?? prev.task ?? '').trim().slice(0, 4000);
  if (!instructions) throw err('Write what the team should do each time.');
  const hasSched = b.schedule !== undefined || ['every', 'at', 'day', 'hours', 'minutes', 'times', 'days'].some((k) => b[k] !== undefined);
  const sched = hasSched ? parseSchedule(b.schedule !== undefined ? b.schedule : b, prev) : { every: prev.every || 'weekday', at: prev.at || '09:00', day: prev.day, hours: prev.hours, minutes: prev.minutes, times: prev.times, days: prev.days };
  if (kind !== 'order' && sched.every === 'minutes' && Number(sched.minutes || 60) < 60) throw err('A routine that starts a team conversation can run at most once an hour.');
  const [r] = bots().cleanRoutines([{ id: prev.id || b.id || `rt${Date.now().toString(36)}`, task: instructions, ...sched, on: b.on !== undefined ? b.on !== false : prev.on !== false, lastRun: prev.lastRun || null }]);
  let members = b.members !== undefined ? b.members : prev.members ?? 'all';
  if (typeof members === 'string' && members !== 'all') members = members.split(/[,\s]+/).filter(Boolean);
  if (Array.isArray(members)) members = members.map((x) => String(x).slice(0, 60)).filter(Boolean).slice(0, 12);
  if (Array.isArray(members) && !members.length) members = 'all';
  const out = { ...r, name: String(b.name ?? prev.name ?? firstLine(instructions, 50)).trim().slice(0, 60) || 'Routine', kind, instructions, task: instructions, members,
    builtIn: prev.builtIn || null, lastResult: prev.lastResult || null, lastRoomId: prev.lastRoomId || null, lastRef: prev.lastRef || null, lastError: prev.lastError || null, createdAt: prev.createdAt || nowIso() };
  delete out.by;
  return out;
}
function setRoutine(id, patch) {
  const list = routinesRaw(); if (!list.some((r) => r.id === id)) return null;
  save({ routines: list.map((r) => (r.id === id ? { ...r, ...patch } : r)) }, 'routine');
  return routinesRaw().find((r) => r.id === id);
}
function describe(r) { try { return cmd().describe(r); } catch { return bots().describe(r); } }
function gateWhy(r) {
  if (!r.on) return 'Switched off.';
  const p = pausedWhy(); if (p) return p;
  if (r.kind === 'order') return cfg().standingOn === false ? 'Standing orders are switched off.' : null;
  return cfg().autoOn === true ? null : 'Command center automation is off. Turn it on to run this on its schedule (Run now works any time).';
}
function routineView(r) {
  const running = runningRooms().find((x) => x.command.routineId === r.id);
  const why = gateWhy(r);
  return { id: r.id, name: r.name, kind: r.kind, instructions: r.instructions || r.task, members: r.members || 'all',
    schedule: { every: r.every, at: r.at, ...(r.every === 'week' ? { day: r.day } : {}), ...(r.hours ? { hours: r.hours } : {}), ...(r.minutes ? { minutes: r.minutes } : {}), ...(r.times ? { times: r.times } : {}), ...(r.days ? { days: r.days } : {}) },
    when: describe(r), on: r.on !== false, builtIn: r.builtIn || null, willRun: !why, why, nextRun: why ? null : bots().nextRun(r),
    lastRun: r.lastRun || null, lastResult: r.lastResult || null, lastRoomId: r.lastRoomId || null, lastError: r.lastError || null, running: running ? running.id : null };
}
const listRoutines = () => routinesRaw().map(routineView);
function addRoutine(b, actor = 'user') {
  const list = routinesRaw(); if (list.length >= 30) throw err('You already have 30 routines. Remove one first.');
  const r = cleanRoutine(b);
  if (list.some((x) => x.id === r.id)) r.id = `rt${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  save({ routines: [...list, r] }, 'routine');
  audit.log(actor, 'command.routine_added', { id: r.id, kind: r.kind, name: r.name });
  return routineView(r);
}
function updateRoutine(id, b, actor = 'user') {
  const list = routinesRaw(); const prev = list.find((r) => r.id === id); if (!prev) throw err('That routine is gone.', 404);
  if (prev.builtIn && b.kind && b.kind !== prev.kind) throw err('A built-in routine keeps its kind. Make a new routine instead.');
  const r = cleanRoutine(b || {}, prev);
  save({ routines: list.map((x) => (x.id === id ? r : x)) }, 'routine');
  audit.log(actor, 'command.routine_changed', { id, keys: Object.keys(b || {}) });
  return routineView(r);
}
function removeRoutine(id, actor = 'user') {
  const list = routinesRaw(); const r = list.find((x) => x.id === id); if (!r) throw err('That routine is gone.', 404);
  if (r.builtIn) throw err('The Daily brief and Daily tasks are built in. Switch them off instead of removing them.');
  save({ routines: list.filter((x) => x.id !== id) }, 'routine');
  audit.log(actor, 'command.routine_removed', { id });
  return { ok: true };
}

/** Today's brief (or the last one) as the context for the Daily tasks room. */
function tasksContext(f) {
  const b = cfg().brief;
  const today = b && b.date === localDate();
  return [today ? `TODAY'S BRIEF (written ${new Date(b.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}):\n${cut(b.text, 2500)}\nNeeds the founders: ${(b.needsYou || []).map((x) => x.text).join('; ') || 'nothing'}` : 'There is no brief yet today, so work from the app data below.', factsText(f)].join('\n\n');
}

/** Run one routine now (schedule or Run now). Returns the room it started (or, for an order, where it went). */
async function runRoutine(r, { at = new Date(), by = 'schedule', actor = 'human:command' } = {}) {
  setRoutine(r.id, { lastRun: at.toISOString(), lastError: null });
  try {
    if (r.kind === 'order') {
      await cmd().refreshNote();
      const p = cmd().fire({ ...r, task: r.instructions || r.task }, at, { quiet: by !== 'schedule' });
      setRoutine(r.id, { ...p, lastResult: { status: p.lastError ? 'failed' : 'sent', text: p.lastError || 'Sent to the main agent.', at: nowIso() } });
      if (p.lastError) throw err(p.lastError);
      return { ok: true, order: true, ref: p.lastRef };
    }
    const facts = await gatherFacts();
    const context = r.kind === 'brief' ? factsText(facts) : tasksContext(facts);
    const room = await startRoom({ kind: r.kind, text: `${r.name}: ${r.instructions}`, members: r.members, routineId: r.id, actor: 'human:command', title: `${r.name}, ${dayLabel(at)}`, context, facts });
    setRoutine(r.id, { lastRoomId: room.id });
    audit.log(String(actor).replace(/^human:/, ''), 'command.routine_ran', { id: r.id, by, roomId: room.id });
    return room;
  } catch (e) {
    setRoutine(r.id, { lastError: e.message, lastResult: { status: 'failed', text: e.message, at: nowIso() } });
    if (by === 'schedule' && r.kind !== 'order') events.publish('notify', { kind: 'agents', title: `"${r.name}" couldn't run`, body: cut(e.message, 200), route: '/command' });
    throw e;
  }
}
async function runNow(id, actor) {
  const r = routinesRaw().find((x) => x.id === id); if (!r) throw err('That routine is gone.', 404);
  if (r.kind !== 'order' && runningRooms().some((x) => x.command.routineId === id)) throw err(`"${r.name}" is already running.`, 409);
  return runRoutine(r, { by: 'hand', actor });
}

/** Is a routine due at `at`? Once per due time; a time missed by a lot (app closed) waits for the next one. */
function isDue(r, at) {
  if (!r.on || !(r.instructions || r.task)) return false;
  const due = bots().dueAt(r, at); if (!due) return false;
  if (r.lastRun && new Date(r.lastRun) >= due) return false;
  const slack = r.every === 'minutes' ? Math.min(r.minutes || 60, 30) : r.every === 'hours' || r.every === 'hour' ? 50 : r.every === 'times' ? 60 : 180;
  return at - due <= slack * 60000;
}

/** From the scheduler every minute (also under Pause all, to stop rooms). `at` can be set for tests. */
let ticking = false;
async function tick(at = new Date()) {
  if (ticking) return { busy: true };
  ticking = true;
  try {
    const why = pausedWhy();
    for (const t of runningRooms()) {
      if (why) { finalize(t.id, { status: 'stopped', reason: why }); continue; }
      if (Date.now() - ms(t.lastAt) > idleMin() * 60000) { finalize(t.id, { status: 'stopped', reason: `Nothing happened for ${idleMin()} minutes, so the room closed.` }); continue; }
      try { settle(t.id); } catch { /* next minute */ }
    }
    if (why) return { paused: why, ran: [] };
    const ran = [];
    for (const r of routinesRaw()) {
      if (!isDue(r, at) || gateWhy(r)) continue;
      const live = runningRooms();
      if (r.kind === 'order') { if (cmd().mainBusy()) continue; }
      else {
        if (live.some((x) => x.command.routineId === r.id)) continue; // still running from before
        if (r.kind === 'task' && live.some((x) => x.command.kind === 'brief')) continue; // the brief comes first
        if (live.length >= maxRooms()) continue; // no room free: try again next minute
      }
      try { const res = await runRoutine(r, { at, by: 'schedule' }); ran.push({ id: r.id, name: r.name, roomId: res?.id || null }); }
      catch (e) { ran.push({ id: r.id, name: r.name, error: e.message }); }
    }
    return { ran };
  } finally { ticking = false; }
}

// ------------------------------------------------------------------ switches, brief, needs-you
function setAuto(on, actor = 'user') { save({ autoOn: !!on }); audit.log(actor, on ? 'command.auto_on' : 'command.auto_off', {}); return autoState(); }
function setPause(paused, actor = 'user') {
  save({ paused: !!paused });
  audit.log(actor, paused ? 'command.paused' : 'command.resumed', {}, paused ? 'warn' : 'info');
  if (paused) for (const t of runningRooms()) finalize(t.id, { status: 'stopped', reason: 'The Command center was paused.' });
  return autoState();
}
function autoState() {
  const c = cfg();
  return { on: c.autoOn === true, paused: c.paused === true, automationPaused: ctx.setting('automation.paused', false) === true, why: pausedWhy(), maxTurns: maxTurns(), maxRooms: maxRooms(), idleMin: idleMin(), running: runningRooms().length };
}
function brief() {
  const b = cfg().brief; if (!b || !b.at) return null;
  const { facts, ...rest } = b;
  return { ...rest, isToday: b.date === localDate(), needsYou: (b.needsYou || []).filter(stillNeeded).filter((x) => !dismissed().has(x.id)) };
}
const dismissed = () => new Set(cfg().dismissed || []);
/** Is a needs-you item still open (a draft not yet decided, a bot card not answered, a HAL button not pressed)? */
function stillNeeded(x) {
  const [k, id] = String(x.id).split(':');
  if (k === 'ap') return ctx.store.get('approvals', id)?.status === 'pending';
  if (k === 'run') return ctx.store.get('botRuns', id)?.status === 'waiting';
  if (k === 'hal') { const m = ctx.store.get('halMessages', id); return !!(m?.confirm && !m.confirm.done); }
  if (k === 'aa') return ctx.store.get('agentApprovals', id)?.status === 'pending';
  if (k === 'rem') { const e = ctx.store.get('opsEvents', id); return !!(e && !e.done); }
  return true;
}
/** Everything rooms in the last day (and today's brief) left for the founders, newest first, without dismissed ones. */
function needsYou() {
  const day = Date.now() - 24 * 3600e3; const gone = dismissed(); const seen = new Set(); const out = [];
  const b = cfg().brief;
  // Today's brief first, then the other rooms of the last day (older briefs are replaced by the newest one).
  const others = rooms().filter((t) => ms(t.command.endedAt) > day && t.command.result && t.command.kind !== 'brief').sort((a, b2) => ms(b2.command.endedAt) - ms(a.command.endedAt));
  const lists = [b && ms(b.at) > day ? b.needsYou || [] : [], ...others.map((t) => t.command.result.needsYou || [])];
  for (const list of lists) for (const x of list) { const k = norm(x.text); if (seen.has(x.id) || seen.has(k) || gone.has(x.id) || !stillNeeded(x)) continue; seen.add(x.id); seen.add(k); out.push(x); }
  return out.slice(0, 40);
}
function dismissNeed(id) { save({ dismissed: [...new Set([...(cfg().dismissed || []), String(id)])].slice(-300) }); return { ok: true }; }

// The broker calls these for rooms.
function install() {
  const h = broker().hooks;
  h.prompt = prompt; h.guard = guard;
  h.after = (id) => settle(id);
  h.recorded = (m) => { if (ctx.store.get('agentThreads', m.threadId)?.command) publish('room', { id: m.threadId }); };
  // After a restart: rooms that were working when Euclidean closed are closed with a note (never picked back up).
  h.recover = () => { for (const t of rooms().filter((x) => ['running', 'closing'].includes(x.command.status))) { if (t.command.status === 'closing') setRoom(t.id, { status: 'running' }); finalize(t.id, { status: 'stopped', reason: 'Euclidean was closed while this room was working.' }); } };
}

module.exports = { install, tick, startRoom, say, stopRoom, finalize, settle, guard, listRooms, roomView, roomMessages, roomOf, listRoutines, routinesRaw, routineView, addRoutine, updateRoutine, removeRoutine, runNow, runRoutine, setAuto, setPause, autoState, brief, needsYou, dismissNeed, gatherFacts, factsText, codeBrief, parseResult, pausedWhy, BUILT_INS, agentIdOf, memberIdOf };
