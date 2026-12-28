'use strict';
/**
 * Command center: one main agent the founders give orders to, with the rest of the team under it. Their daily manager.
 *
 * The main agent is Claude (a Claude tab chat flagged `command`, running Claude Code with Euclidean's connector) or one
 * of Euclidean's bots (Corbin by default when Claude Code isn't installed). Its team: the other bots, HAL, the free
 * Llama and the outside AIs (Grok, ChatGPT) through Agent conversations. Each can be switched off for the main agent.
 * The main agent is told who is on its team, what each is good at and how to hand them work (ask_bot, talk_to_hal,
 * agent_start); it splits the job, hands parts out, then reports who did what. The page shows the org chart (click a
 * member for what it did lately), the chat with the main agent, the task board (Needs you / Working / Done, built from
 * the orders, the main agent's hand-offs, the bots' runs and Agent conversations), standing orders and the hand-off feed.
 *
 * Standing orders: recurring orders for the main agent ("every weekday at 8:30, give me the day's plan"). Same schedule
 * shapes as the bots' scheduled tasks (bots.cleanRoutines / dueAt / nextRun). Checked every minute by the scheduler
 * while the app is open, never under Automations → Pause all, each sent to the main agent like a typed order.
 *
 * Nobody on the team sends, posts or approves anything: drafts wait for the founders, outward actions need their yes.
 * Orders can only come from the founders: the connector (Claude desktop app) can read this page but not give orders.
 *
 * Autonomy (claude/autonomy.js): rooms where the main agent and the team talk to each other on their own, and
 * routines (Daily brief, Daily tasks, the founders' own) that start a room on a schedule once command.autoOn is on.
 * Standing orders are now routines of kind 'order' (same behaviour: sent to the main agent's chat, under standingOn).
 *
 * Settings: command.main ('claude' | 'bot:<id>'), command.off { <member id>: true }, command.chatId,
 * command.routines [ routine ] (command.standing is read once to seed them), command.standingOn, command.autoOn,
 * command.paused, command.maxTurns (12), command.maxRooms (2), command.idleMin (10), command.brief (the latest brief),
 * command.dismissed [ board item and needs-you ids ].
 */
const ctx = require('../core/ctx');
const events = require('../core/events');
const audit = require('../core/audit');

const term = () => require('./terminal');
const auto = () => require('./autonomy');
const bots = () => require('../bots');
const registry = () => require('../agents/registry');

const OUTSIDE = ['llama', 'grok', 'codex']; // through Agent conversations
const TOOL_KIND = { ask_bot: 'bot', talk_to_hal: 'hal', agent_start: 'agents', agent_reply: 'agents', web_research: 'web', google_search: 'web', make_videos: 'work', make_ads_hands_off: 'work', build_call_list: 'work', email_draft: 'work', make_document: 'work' };
const BOT_HAND = { ask_bot: 'bot', ask_hal: 'hal', ask_claude: 'claude', ask_grokbot: 'agents', research: 'web', deep_research: 'web', web_search: 'web', google_search: 'web', draft_outreach: 'work', email_draft: 'work', make_document: 'work', build_call_list: 'work', make_ads: 'work', propose_leads: 'work' };

const firstLine = (t, n) => { const f = String(t || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0]; return f.length <= n ? f : `${f.slice(0, n).replace(/[\s,;:(]+\S*$/, '')}…`; };
const cut = (t, n) => { const s = String(t || '').trim(); return s.length > n ? `${s.slice(0, n).trimEnd()}…` : s; };
const cfg = () => ctx.setting('command', {}) || {};
function save(patch) { ctx.store.setSettings({ command: patch }); events.publish('command', { kind: 'config' }); }
const err = (msg, status = 400) => Object.assign(new Error(msg), { status });
const ms = (t) => new Date(t || 0).getTime() || 0;
/** An order shown to the founders, without the team note a bot main agent gets on top. */
const orderText = (t) => { const s = String(t || ''); const i = s.indexOf('ORDER FROM THE FOUNDERS:'); return (i >= 0 ? s.slice(i + 24) : s).replace(/^\(Scheduled task\)\s*/, '').trim(); };

function main() {
  const c = cfg(); const hasCode = !!term().status().installed;
  if (c.main && c.main.startsWith('bot:') && bots().get(c.main.slice(4))) return { kind: 'bot', id: c.main, botId: c.main.slice(4) };
  if (c.main === 'claude' || hasCode) return { kind: 'claude', id: 'claude' };
  const corbin = bots().findBot('master') || bots().list()[0];
  return corbin ? { kind: 'bot', id: `bot:${corbin.id}`, botId: corbin.id } : { kind: 'claude', id: 'claude' };
}

/** The Claude chat the main agent lives in (made once, marked `command`). */
function chatId() {
  const T = term(); const c = cfg();
  if (c.chatId && ctx.store.get(T.CHATS, c.chatId)) return c.chatId;
  let ch = ctx.store.find(T.CHATS, (x) => x.command);
  if (!ch) { const made = T.create({ title: 'Command center' }); ch = ctx.store.update(T.CHATS, made.id, { command: true }); }
  save({ chatId: ch.id });
  return ch.id;
}

/** Can the main agent take an order right now? null = yes, else what to do about it (plain words). */
function setupNeeded(m = main()) {
  if (m.kind !== 'claude') return null;
  const s = term().status();
  if (!s.installed) return { need: 'install', title: 'Claude Code isn\'t on this PC yet', text: 'Claude runs here with your own Claude account (no API key). Install it once, then sign in. Until then, orders and standing orders can\'t run, or you can make one of the bots the main agent.' };
  if (s.login === 'needed') return { need: 'login', title: 'Claude Code needs you to sign in', text: 'Its last answer said it isn\'t signed in. Click Sign in: a window opens, type /login, press Enter and sign in with your Claude account, then close it and send your order again.' };
  return null;
}

/** Is the main agent working on something right now? */
function mainBusy(m = main()) {
  if (m.kind === 'claude') { const id = cfg().chatId; return !!(id && term().chats().find((c) => c.id === id)?.busy); }
  const b = bots().get(m.botId); return !!(b && bots().summary(b).busy);
}

// ------------------------------------------------------------------ team members and what they did lately
function botRecent(botId, n = 4) {
  return ctx.store.all('botRuns', (r) => r.botId === botId).slice(-n).reverse().map((r) => ({
    at: r.endedAt || r.startedAt || r.createdAt, what: cut(orderText(r.question), 160), status: r.status,
    result: cut(r.answer || r.error || r.note || '', 500), by: r.by || null,
  }));
}
function halRecent(n = 4) {
  const msgs = ctx.store.all('halMessages').slice(-80);
  const out = [];
  for (let i = msgs.length - 1; i >= 0 && out.length < n; i--) {
    const m = msgs[i]; if (m.who !== 'hal' || !m.text) continue;
    const q = [...msgs.slice(0, i)].reverse().find((x) => x.who !== 'hal');
    out.push({ at: m.createdAt || m.at, what: q ? cut(q.text, 160) : m.watch ? 'His news watch' : m.by === 'notebook' ? 'What he learned' : 'On his own', status: 'done', result: cut(m.text, 500), by: q?.who || null });
  }
  return out;
}
function agentRecent(id, n = 4) {
  return ctx.store.all('agentMessages', (m) => m.from === id).slice(-n).reverse().map((m) => ({
    at: m.createdAt, what: cut(ctx.store.get('agentThreads', m.threadId)?.title || 'An agent conversation', 120), status: 'done', result: cut(m.body, 500),
  }));
}

/** Everyone who can be on the team, with what they're doing right now and what they did lately. */
async function members() {
  const m = main(); const off = cfg().off || {};
  const out = [];
  for (const b of bots().list()) {
    if (m.kind === 'bot' && m.botId === b.id) continue;
    const s = bots().summary(b);
    out.push({ id: `bot:${b.id}`, name: b.name, emoji: b.emoji || '🤖', color: b.color || null, kind: 'bot', job: firstLine(b.role, 120), on: !off[`bot:${b.id}`], ready: true,
      busy: s.busy ? (s.busy.status === 'waiting' ? 'Waiting for your OK' : s.busy.note || 'Working') : null, waiting: s.busy?.status === 'waiting', queued: s.queued || 0, last: s.last, page: `/bots?bot=${b.id}`, recent: botRecent(b.id) });
  }
  out.push({ id: 'hal', name: 'HAL', emoji: '🔴', kind: 'hal', job: 'Runs the app: leads, the calendar, his news watch, app commands, the notebook.', on: !off.hal, ready: true, busy: null, page: '/home', recent: halRecent() });
  let list = [];
  try { list = await registry().list(); } catch { /* shown as not ready */ }
  for (const id of OUTSIDE) {
    const a = list.find((x) => x.id === id); if (!a) continue;
    const ok = a.health?.state === 'connected';
    out.push({ id, name: a.name, emoji: { llama: '🦙', grok: '⚡', codex: '◎' }[id], kind: 'agent', job: registry().aboutOf(id) || a.blurb || '', on: !off[id] && ok, ready: ok, why: ok ? null : a.health?.reason || 'Not set up yet', busy: null, page: '/system?tab=agents', recent: agentRecent(id) });
  }
  return out;
}

/** What the main agent is told about its team (added to its system note / the top of each order). */
async function teamNote() {
  const team = (await members()).filter((x) => x.on);
  const line = (x) => {
    const how = x.kind === 'bot' ? `ask_bot with bot "${x.name}"` : x.kind === 'hal' ? 'talk_to_hal' : `agent_start with agents ["${x.name}"]`;
    return `- ${x.name}: ${x.job || 'team member'} (hand work over with ${how})`;
  };
  return [
    'You are the MAIN AGENT in Euclidean\'s Command center. The founders give you orders here and you run a team. For anything bigger than a quick answer: split the job, hand the parts to the right team members (several at once when they don\'t depend on each other), check what comes back, then report in plain words who did what and what still needs a person.',
    team.length ? `Your team:\n${team.map(line).join('\n')}` : 'Your whole team is switched off right now, so do the work yourself with Euclidean\'s tools.',
    'Don\'t hand work to anyone not on this list. Do quick lookups yourself. Nobody on the team sends, posts or approves anything: drafts wait for the founders, and anything outward still needs their yes in this chat.',
  ].join('\n\n');
}
function teamNoteSync() { return cached.note || ''; }
const cached = { note: '' };
async function refreshNote() { try { cached.note = await teamNote(); } catch { /* keep the last one */ } return cached.note; }

/** Hand-offs and team activity, newest last. */
function activity() {
  const m = main(); const out = [];
  const name = (id) => bots().get(id)?.name || 'a bot';
  if (m.kind === 'claude') {
    const id = cfg().chatId;
    for (const t of id ? term().messages(id).filter((x) => x.role === 'tool').slice(-60) : []) {
      const tool = String(t.name || '').replace('mcp__euclidean__', ''); const kind = TOOL_KIND[tool]; if (!kind) continue;
      let input = {}; try { input = JSON.parse(t.input); } catch { /* cut off */ }
      const who = kind === 'bot' ? input.bot : kind === 'hal' ? 'HAL' : kind === 'agents' ? (input.agents || []).join(', ') || 'the agents' : kind === 'web' ? 'the web' : 'Euclidean';
      const what = input.message || input.text || input.question || input.query || input.body || t.label;
      out.push({ id: t.id, at: t.at, kind, who: String(who || '').slice(0, 60), what: String(what || '').slice(0, 220), status: t.status, result: t.result ? String(t.result).slice(0, 400) : '' });
    }
  }
  const since = Date.now() - 6 * 3600e3;
  for (const r of ctx.store.all('botRuns', (x) => ms(x.startedAt || x.createdAt) > since).slice(-30)) {
    if (m.kind === 'bot' && r.botId === m.botId && !r.from) continue;
    out.push({ id: r.id, at: r.startedAt || r.createdAt, kind: 'run', who: name(r.botId), what: cut(orderText(r.question || r.note), 220), status: r.status, result: r.answer ? String(r.answer).slice(0, 400) : r.error || r.note ? String(r.error || r.note).slice(0, 200) : '' });
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-50);
}

// ------------------------------------------------------------------ the task board
const ST = { queued: 'Waiting its turn', running: 'Working', needs: 'Waiting for your OK', done: 'Done', failed: 'Didn\'t finish', stopped: 'Stopped' };
const runStatus = (s) => (s === 'working' ? 'running' : s === 'waiting' ? 'needs' : s === 'done' ? 'done' : s === 'stopped' ? 'stopped' : s === 'failed' ? 'failed' : 'running');
const stepStatus = (s) => (s === 'running' ? 'running' : s === 'error' ? 'failed' : 'done');
const BRIEF_TITLE = 'A status report across clients, money, the calendar and drafts';
const sourceOf = (o) => (o === 'standing' ? 'Standing order' : o === 'brief' ? 'Brief me' : o === 'quick' ? 'Quick order' : null);

/** Orders the main agent got (typed, quick, Brief me, standing), each with its hand-offs and how it ended. */
function orders() {
  const out = [];
  const standing = Object.fromEntries((cfg().standing || []).map((r) => [r.id, r]));
  // Claude: every message the founders sent in the Command center chat is an order. A reply belongs to the latest
  // order that had started when it came in (a queued order starts when it leaves the line: its updatedAt).
  const cid = cfg().chatId;
  if (cid && ctx.store.get(term().CHATS, cid)) {
    const msgs = term().messages(cid);
    const busy = !!term().chats().find((c) => c.id === cid)?.busy;
    const ords = msgs.filter((x) => x.role === 'you').map((x) => ({ m: x, start: x.queued || x.dropped ? Infinity : ms(x.queued === false && x.updatedAt ? x.updatedAt : x.createdAt) }));
    const started = ords.filter((o) => o.start < Infinity).sort((a, b) => a.start - b.start);
    const seg = new Map(ords.map((o) => [o.m.id, []]));
    for (const x of msgs) {
      if (x.role === 'you') continue;
      const t = ms(x.createdAt || x.at); let owner = null;
      for (const o of started) if (o.start < t) owner = o; else break; // strictly after: a queued order starts the moment the one before it ends
      if (owner) seg.get(owner.m.id).push(x);
    }
    const lastStarted = started[started.length - 1];
    for (const { m: o } of ords.slice(-40)) {
      const s = seg.get(o.id) || [];
      const errMsg = s.filter((x) => x.role === 'error').pop();
      const stoppedNote = s.some((x) => x.role === 'note' && /^Stopped/.test(x.text || ''));
      const status = o.queued ? 'queued' : o.dropped ? 'stopped' : busy && lastStarted?.m.id === o.id ? 'running' : errMsg ? 'failed' : stoppedNote ? 'stopped' : 'done';
      const answer = s.filter((x) => x.role === 'claude').pop();
      const steps = s.filter((x) => x.role === 'tool').map((t) => {
        const tool = String(t.name || '').replace('mcp__euclidean__', ''); const kind = TOOL_KIND[tool];
        let input = {}; try { input = JSON.parse(t.input); } catch { /* cut off */ }
        const who = kind === 'bot' ? input.bot : kind === 'hal' ? 'HAL' : kind === 'agents' ? (input.agents || []).join(', ') : kind === 'web' ? 'the web' : null;
        const st = stepStatus(t.status);
        return { id: t.id, label: kind && who ? `${kind === 'web' ? 'Searched' : 'Handed to'} ${who}` : t.label || tool, what: cut(input.message || input.question || input.query || input.text || '', 200), status: st === 'running' && status !== 'running' ? 'stopped' : st, result: cut(t.result, 400) || (st === 'running' && status !== 'running' ? 'Didn\'t finish.' : ''), handoff: !!kind };
      });
      out.push({ id: o.id, kind: 'order', main: 'claude', who: 'Claude', title: o.order === 'brief' ? BRIEF_TITLE : cut(o.text, 300), text: o.text, at: o.createdAt || o.at, status, result: cut(answer?.text, 1200), error: errMsg ? cut(errMsg.text, 400) : null, login: !!errMsg?.login,
        source: sourceOf(o.order) || (o.by && /standing/i.test(o.by) ? 'Standing order' : null), standing: o.standingId ? standing[o.standingId]?.task || null : null, steps, link: '/command' });
    }
  }
  // Bot main agent(s): the founders' orders in that bot's thread (marked when sent from here).
  const m = main();
  const botIds = new Set([...(m.kind === 'bot' ? [m.botId] : [])]);
  for (const x of ctx.store.all('botMessages', (y) => y.order && y.role === 'you')) botIds.add(x.botId);
  for (const botId of botIds) {
    const b = bots().get(botId); if (!b) continue;
    const list = ctx.store.all('botMessages', (y) => y.botId === botId && y.role === 'you' && (y.order || (m.kind === 'bot' && m.botId === botId && /^(human:|user$)/.test(y.by || ''))));
    for (const x of list.slice(-30)) {
      const run = x.runId ? ctx.store.get('botRuns', x.runId) : null;
      const status = x.queued ? 'queued' : run ? runStatus(run.status) : 'done';
      const steps = (run?.steps || []).filter((s) => s.tool).map((s, i) => {
        const kind = BOT_HAND[s.tool]; const a = s.args || {};
        const who = kind === 'bot' ? a.bot || a.name : kind === 'hal' ? 'HAL' : kind === 'claude' ? 'Claude' : kind === 'web' ? 'the web' : null;
        return { id: `${run.id}:${i}`, label: kind && who ? `${kind === 'web' ? 'Searched' : 'Handed to'} ${who}` : s.label || s.tool.replace(/_/g, ' '), what: cut(a.message || a.question || a.query || a.task || '', 200), status: s.waiting && s.allowed === undefined ? 'needs' : s.running ? 'running' : s.error ? 'failed' : 'done', result: cut(s.result || s.error || '', 400), handoff: !!kind };
      });
      out.push({ id: x.id, kind: 'order', main: `bot:${botId}`, who: b.name, emoji: b.emoji, title: x.order === 'brief' ? BRIEF_TITLE : cut(orderText(x.text), 300), text: orderText(x.text), at: x.at || x.createdAt, status,
        result: cut(run?.answer, 1200), error: ['failed', 'stopped'].includes(run?.status) ? cut(run.error || run.note, 400) : null, source: sourceOf(x.order) || (x.by === 'routine' ? 'Standing order' : null), standing: x.standingId ? standing[x.standingId]?.task || null : null, steps, link: `/bots?bot=${botId}`, runId: run?.id || null });
    }
  }
  return out;
}

/** Needs you / Working / Done: orders, the team's own runs, Agent conversations waiting on a founder. */
function board() {
  const m = main(); const dismissed = new Set(cfg().dismissed || []);
  const day = Date.now() - 24 * 3600e3; const week = Date.now() - 7 * 864e5;
  const items = orders().filter((o) => ms(o.at) > week);
  // The rest of the team's own work (hand-offs from the main agent, HAL, Claude, scheduled tasks, chats on the Bots page).
  const orderRuns = new Set(items.map((o) => o.runId).filter(Boolean));
  for (const r of ctx.store.all('botRuns', (x) => ms(x.startedAt || x.createdAt) > Date.now() - 48 * 3600e3).slice(-40)) {
    if (orderRuns.has(r.id) || (m.kind === 'bot' && r.botId === m.botId)) continue;
    const b = bots().get(r.botId); if (!b) continue;
    const by = r.by === 'claude' ? 'Claude' : r.by === 'hal' ? 'HAL' : r.by === 'routine' ? 'its scheduled task' : /^bot:/.test(r.by || '') ? String(r.by).slice(4) : /^agent/.test(r.by || '') ? 'an agent conversation' : 'you';
    const waitStep = (r.steps || []).find((s) => s.waiting && s.allowed === undefined);
    items.push({ id: r.id, kind: 'team', who: b.name, emoji: b.emoji, title: cut(orderText(r.question), 300), at: r.startedAt || r.createdAt, status: runStatus(r.status), by,
      result: cut(r.answer, 1000), error: ['failed', 'stopped'].includes(r.status) ? cut(r.error || r.note, 400) : null,
      ask: waitStep ? cut(waitStep.label || `${waitStep.tool}: ${JSON.stringify(waitStep.args || {})}`, 240) : null, link: `/bots?bot=${r.botId}` });
  }
  // Agent conversations: actions waiting for a founder's decision, and conversations still going.
  for (const a of ctx.store.all('agentApprovals', (x) => x.status === 'pending').slice(-20)) {
    items.push({ id: a.id, kind: 'approval', who: (() => { try { return registry().name(a.from); } catch { return a.from; } })(), title: cut(a.summary, 300), at: a.createdAt, status: 'needs', ask: cut(a.command || a.kind, 200), link: '/system?tab=conversations' });
  }
  for (const t of ctx.store.all('agentThreads', (x) => ms(x.lastAt) > Date.now() - 6 * 3600e3)) {
    const busy = ctx.store.all('agentMessages', (x) => x.threadId === t.id).some((x) => Object.values(x.deliveries || {}).some((d) => ['running', 'queued', 'next'].includes(d.status)));
    if (busy) items.push({ id: t.id, kind: 'thread', who: 'Agent conversation', title: cut(t.title, 200), at: t.lastAt, status: 'running', result: cut(t.preview, 300), link: '/system?tab=conversations' });
  }
  for (const i of items) i.statusLabel = ST[i.status] || i.status;
  const newest = (a, b) => ms(b.at) - ms(a.at);
  const needs = items.filter((i) => (i.status === 'needs' || (['failed', 'stopped'].includes(i.status) && ms(i.at) > day && i.kind !== 'thread')) && !dismissed.has(i.id)).sort(newest);
  const working = items.filter((i) => ['running', 'queued'].includes(i.status)).sort(newest);
  const done = items.filter((i) => i.status === 'done').sort(newest).slice(0, 25);
  return { needs, working, done };
}

function dismiss(id) {
  const d = [...new Set([...(cfg().dismissed || []), String(id)])].slice(-200);
  save({ dismissed: d }); return { ok: true };
}

// ------------------------------------------------------------------ standing orders
const PRESETS = [
  { name: 'Plan for the day', task: "Give me today's plan: what's on the calendar, reminders due, money that came in or is late, drafts waiting for us, and what you and the team will work on today. Keep it short.", every: 'weekday', at: '08:30' },
  { name: 'Monday client review', task: 'Review each active client: what they pay and owe, what we posted for them last week and how it did, what is scheduled, and what each one needs from us this week. End with the 3 clients who need us most.', every: 'week', day: 1, at: '09:00' },
  { name: 'Friday wrap-up', task: 'Sum up our week: money in, invoices still open, posts that went out, what the team got done, and what is still open for next week.', every: 'week', day: 5, at: '16:00' },
  { name: 'Evening check', task: 'Quick evening check: anything overdue, any client message we have not answered, any draft waiting for us, and the first thing to do tomorrow.', every: 'weekday', at: '17:30' },
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** "every weekday at 08:30", "Mondays at 09:00", "every 3 hours from 08:00", "each day at 09:00 and 15:00". */
function describe(r) {
  const list = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0] || '');
  if (r.every === 'weekday') return `every weekday at ${r.at}`;
  if (r.every === 'week') return `${DAYS[Number(r.day ?? 1)] || 'Monday'}s at ${r.at}`;
  if (r.every === 'day') return `every day at ${r.at}`;
  if (r.every === 'times') return `each day at ${list(r.times || [])}`;
  if (r.every === 'hours') return `every ${r.hours} hour${r.hours === 1 ? '' : 's'} from ${r.at}`;
  if (r.every === 'minutes') return `every ${r.minutes} minutes`;
  return bots().describe(r);
}
/** Standing orders are routines of kind 'order' now (claude/autonomy.js keeps them; the old routes still work). */
function standingList() { return auto().routinesRaw().filter((r) => r.kind === 'order').map((r) => ({ ...r, task: r.instructions || r.task })); }
function standingView() {
  const B = bots(); const list = standingList();
  const all = orders();
  return list.map((r) => {
    const last = r.lastRef ? all.find((o) => o.id === r.lastRef) : null;
    return { ...r, when: describe(r), next: r.on && cfg().standingOn !== false ? B.nextRun(r) : null,
      last: last ? { status: last.status, statusLabel: ST[last.status], result: cut(last.result || last.error, 300), at: last.at } : null };
  });
}
function addStanding(b) {
  const task = String(b.task || '').trim(); if (!task) throw err('Write what the main agent should do each time.');
  if (standingList().length >= 20) throw err('You already have 20 standing orders. Remove one first.');
  const r = auto().addRoutine({ ...b, kind: 'order', instructions: task, id: `so${Date.now().toString(36)}` });
  audit.log('user', 'command.standing_added', { task: task.slice(0, 120) });
  return standingView().find((x) => x.id === r.id) || { ok: true };
}
function updateStanding(id, b) {
  if (!standingList().some((r) => r.id === id)) throw err('That standing order is gone.', 404);
  if (b.task !== undefined && !String(b.task).trim()) throw err('Write what the main agent should do each time.');
  auto().updateRoutine(id, { ...b, ...(b.task !== undefined ? { instructions: b.task } : {}), kind: 'order' });
  return standingView().find((x) => x.id === id);
}
function removeStanding(id) { if (standingList().some((r) => r.id === id)) auto().removeRoutine(id); return { ok: true }; }

/** Send one standing order to the main agent now; the fields to keep on it (lastRef or lastError). */
function fire(r, at = new Date(), { quiet = false } = {}) {
  try {
    const sent = send(r.task, 'standing', { order: 'standing', standingId: r.id, sync: true });
    return { lastRun: at.toISOString(), lastRef: sent.ref || null, lastError: null };
  } catch (e) {
    if (!quiet) events.publish('notify', { kind: 'agents', title: 'A standing order couldn\'t run', body: `${cut(r.task, 80)}: ${e.message}`, route: '/command' });
    audit.log('system', 'command.standing_failed', { id: r.id, error: e.message }, 'warn');
    return { lastRun: at.toISOString(), lastError: e.message };
  }
}
async function runStanding(id) {
  if (!standingList().some((x) => x.id === id)) throw err('That standing order is gone.', 404);
  const r = await auto().runNow(id, 'user'); // pressed by hand: an error shows right there
  const saved = auto().routinesRaw().find((x) => x.id === id) || {};
  return { ok: true, lastRun: saved.lastRun, lastRef: r?.ref || saved.lastRef || null, lastError: null };
}

/**
 * From the scheduler every minute: routines (standing orders, the Daily brief and tasks, the founders' own) and the
 * rooms' guards (idle rooms close, Pause all stops them). See claude/autonomy.js. `at` can be set for tests.
 */
async function tick(at = new Date()) { return auto().tick(at); }

// ------------------------------------------------------------------ the page
async function state() {
  const m = main(); const T = term();
  const status = T.status();
  let mainInfo;
  if (m.kind === 'claude') {
    const id = chatId(); const ch = T.chats().find((c) => c.id === id);
    const setup = setupNeeded(m);
    mainInfo = { ...m, name: 'Claude', emoji: '✳', job: 'Runs Euclidean through its connector and hands work to the team.', chat: ch, ready: setup?.need !== 'install', setup, why: setup ? setup.title : null, busy: !!ch?.busy };
  } else {
    const b = bots().get(m.botId); const s = bots().summary(b);
    // A bot with no AI to think with answers every order with "No AI is connected": say so once, with the fix.
    const last = ctx.store.all('botRuns', (r) => r.botId === b.id && ['done', 'failed'].includes(r.status)).pop();
    const setup = last?.status === 'failed' && /^No AI is connected/.test(last.error || last.note || '') ? { need: 'brain', title: `${b.name} has no AI to think with yet`, text: `Its last order failed because no AI is connected. Set up the free AI (Llama, one click) in Settings, or give ${b.name} another brain on the Bots page. Claude can be the main agent instead once Claude Code is installed.`, botId: b.id } : null;
    mainInfo = { ...m, name: b.name, emoji: b.emoji || '🤖', color: b.color || null, job: firstLine(b.role, 140), busy: s.busy, ready: true, setup, why: setup ? 'No AI connected yet' : null };
  }
  const choices = [{ id: 'claude', name: 'Claude', note: status.installed ? 'Claude Code on this PC' : 'needs Claude Code installed first' }, ...bots().list().map((b) => ({ id: `bot:${b.id}`, name: b.name, note: firstLine(b.role, 60) || 'Euclidean bot' }))];
  const team = await members(); cached.note = await teamNote();
  const fallback = bots().findBot('master') || bots().list()[0];
  const A = auto();
  return {
    main: mainInfo, choices, team, activity: activity(), claude: status, board: board(), standing: standingView(), presets: PRESETS,
    standingOn: cfg().standingOn !== false, paused: ctx.setting('automation.paused', false) === true,
    fallback: fallback && m.kind === 'claude' ? { id: `bot:${fallback.id}`, name: fallback.name } : null,
    // Autonomy: rooms the team works in on its own, routines that start them, the latest brief and what needs a founder.
    auto: A.autoState(), rooms: A.listRooms({ limit: 20 }), routines: A.listRoutines(), brief: A.brief(), needsYou: A.needsYou(),
  };
}

/** A short read-only picture for the Claude connector (command_center tool). */
async function summary() {
  const s = await state();
  const item = (i) => ({ who: i.who, what: i.title, status: i.statusLabel, ...(i.source ? { from: i.source } : {}), ...(i.result ? { result: cut(i.result, 300) } : {}), ...(i.error ? { problem: i.error } : {}), ...(i.ask ? { asks: i.ask } : {}), at: i.at });
  return {
    main_agent: { name: s.main.name, kind: s.main.kind === 'claude' ? 'Claude (Claude Code on this PC)' : 'Euclidean bot', ready: s.main.ready, ...(s.main.why ? { problem: s.main.why } : {}), working: !!s.main.busy },
    team: s.team.map((t) => ({ name: t.name, on_team: t.on, ready: t.ready, doing: t.busy || (t.on ? 'idle' : 'off the team'), ...(t.why ? { problem: t.why } : {}) })),
    needs_you: s.board.needs.map(item), working: s.board.working.map(item), done: s.board.done.slice(0, 10).map(item),
    standing_orders: s.standing.map((r) => ({ task: r.task, when: r.when, on: r.on, next_run: r.next, last_run: r.lastRun, ...(r.lastError ? { problem: r.lastError } : {}) })),
    standing_orders_on: s.standingOn && !s.paused,
    automation: { on: s.auto.on, paused: s.auto.paused || s.auto.automationPaused, ...(s.auto.why ? { why_not: s.auto.why } : {}), rooms_running: s.auto.running, max_rooms: s.auto.maxRooms, max_turns: s.auto.maxTurns },
    todays_brief: s.brief ? { date: s.brief.date, is_today: s.brief.isToday, summary: s.brief.summary, text: cut(s.brief.text, 2500), needs_you: s.brief.needsYou.map((x) => x.text), ...(s.brief.fallback ? { note: 'Written from the app data (the main agent did not finish one).' } : {}) } : null,
    needs_you_from_rooms: s.needsYou.map((x) => ({ what: x.text, where: x.link || (x.open === 'hal' ? "HAL's panel" : null) })),
    rooms: s.rooms.slice(0, 10).map((r) => ({ id: r.id, title: r.title, kind: r.kind, status: r.statusLabel, lead: r.lead.name, members: r.members.map((x) => x.name), started: r.startedAt, ended: r.endedAt, turns: r.turns, ...(r.reason ? { why_it_ended: r.reason } : {}), ...(r.result ? { result: r.result.summary, needs_you: r.result.needsYou.map((x) => x.text) } : {}), ...(r.working.length ? { working_now: r.working } : {}) })),
    routines: s.routines.map((r) => ({ name: r.name, kind: r.kind, when: r.when, on: r.on, will_run: r.willRun, ...(r.why ? { why_not: r.why } : {}), next_run: r.nextRun, last_run: r.lastRun, ...(r.lastResult ? { last_result: `${r.lastResult.status}: ${cut(r.lastResult.text, 200)}` } : {}) })),
    note: 'Read only. Orders, rooms and routines are given and started by the founders on the Command center page (/command), never through the connector.',
  };
}

const BRIEF = "Brief me. Give me a short status report I can read in a minute, using Euclidean's tools (today, money, list_drafts, client, the calendar):\n1. Today: calendar events and reminders due or overdue.\n2. Clients: anyone who needs something from us, is overdue, owes money or renews soon.\n3. Money: in so far this month, what is owed and overdue.\n4. Drafts and approvals waiting for us.\n5. What the team is working on or waiting on.\nEnd with the 3 things we should do first. Don't send, post or change anything.";

/**
 * Give the main agent an order (typed, a quick order chip, Brief me or a standing order). `order` marks where it came
 * from on the task board. Returns { ok, ref } where ref is the order's id on the board.
 */
function send(text, actor = 'user', { order = null, standingId = null } = {}) {
  const t = String(text || '').trim(); if (!t) throw err('Write an order first.');
  const m = main();
  if (!cached.note) refreshNote(); // the page keeps it fresh; never wait for it here (the scheduler is synchronous)
  audit.log(actor, 'command.order', { main: m.id, text: t.slice(0, 200), order });
  if (m.kind === 'claude') {
    const setup = setupNeeded(m);
    // Not installed: nothing can run. Signed out: it's still tried (signing in happens in another window we can't see).
    if (setup?.need === 'install') throw err('Claude Code isn\'t installed on this PC yet. Install it at the top of the Command center (or make a bot the main agent).');
    const r = term().send(chatId(), { text: t, by: order === 'standing' ? 'a standing order' : 'you' });
    if (order || standingId) ctx.store.update(term().MSGS, r.id, { ...(order ? { order } : {}), ...(standingId ? { standingId } : {}) });
    events.publish('command', { kind: 'order' });
    return { ok: true, ...r, ref: r.id };
  }
  const note = cached.note || '';
  const r = bots().send(m.botId, `${note}\n\nORDER FROM THE FOUNDERS: ${t}`, actor === 'standing' ? 'routine' : actor, { shown: order === 'brief' ? `Brief me: ${BRIEF_TITLE.toLowerCase()}.` : t });
  const msg = r.queued ? ctx.store.get('botMessages', r.messageId) : ctx.store.find('botMessages', (x) => x.runId === r.id && x.role === 'you');
  if (msg) ctx.store.update('botMessages', msg.id, { order: order || 'typed', ...(standingId ? { standingId } : {}) });
  events.publish('command', { kind: 'order' });
  return { ok: true, queued: !!r.queued, id: r.id || r.messageId, ref: msg?.id || null };
}

/** Send a failed or stopped order again, as a new order. */
function retry(id) {
  const o = orders().find((x) => x.id === id); if (!o) throw err('That order is gone.', 404);
  const r = o.source === 'Brief me' ? send(BRIEF, 'user', { order: 'brief' }) : send(o.text, 'user', { order: 'typed' });
  dismiss(id); // the new copy is on the board now; the old one leaves Needs you
  return r;
}

function setMain(id) {
  const ok = id === 'claude' || (String(id).startsWith('bot:') && bots().get(String(id).slice(4)));
  if (!ok) throw err('Pick Claude or one of the bots.');
  save({ main: id }); refreshNote();
  return { ok: true };
}
// `off` is merged into the settings, so switching a member back on writes false (a deleted key would stay true).
function setMember(id, on) {
  const known = id === 'hal' || OUTSIDE.includes(id) || (id.startsWith('bot:') && bots().get(id.slice(4)));
  if (!known) throw err('That isn\'t one of the team.');
  save({ off: { [id]: !on } }); refreshNote(); return { ok: true };
}

function routes(r) {
  const OWNER = { roles: ['owner'] };
  // Orders only come from the founders on this page: the Claude connector can read the Command center, never command it (no loops).
  const founders = (req) => { if (req.headers?.['x-euclidean-via']) throw err('The main agent takes orders from the founders only, on the Command center page.', 403); };
  const actor = (req) => (req.user?.id ? `human:${req.user.id}` : 'user');
  // Command center: the main agent, its team (with what each did lately), the task board, standing orders and the hand-off feed.
  r.get('/api/command', () => state(), OWNER);
  // Command center as a short read-only summary (main agent, team, Needs you / Working / Done, standing orders); the connector's command_center tool.
  r.get('/api/command/summary', () => summary(), OWNER);
  // Command center: give the main agent an order (it hands parts to the team). order = typed | quick.
  r.post('/api/command/send', async (req, b) => { founders(req); await refreshNote(); return send(b.text, actor(req), { order: b.order === 'quick' ? 'quick' : 'typed' }); }, OWNER);
  // Command center: Brief me: the main agent writes a status report across clients, money, the calendar and drafts.
  r.post('/api/command/brief', async (req) => { founders(req); await refreshNote(); return send(BRIEF, actor(req), { order: 'brief' }); }, OWNER);
  // Command center: send a failed or stopped order again.
  r.post('/api/command/orders/:id/retry', async (req, b, p) => { founders(req); await refreshNote(); return retry(p.id); }, OWNER);
  // Command center: take a finished problem off the Needs you list.
  r.post('/api/command/board/:id/dismiss', (req, b, p) => { founders(req); return dismiss(p.id); }, OWNER);
  // Command center: choose the main agent (claude or bot:<id>).
  r.post('/api/command/main', (req, b) => { founders(req); return setMain(b.id); }, OWNER);
  // Command center: put a team member on or off the main agent's team.
  r.post('/api/command/member', (req, b) => { founders(req); return setMember(String(b.id || ''), b.on !== false); }, OWNER);
  // Command center: stop the main agent.
  r.post('/api/command/stop', (req) => { founders(req); const m = main(); return m.kind === 'claude' ? term().stop(chatId()) : bots().stop(ctx.store.find('botRuns', (x) => x.botId === m.botId && ['working', 'waiting'].includes(x.status))?.id); }, OWNER);
  // Command center standing orders: the list with each one's next run and last result.
  r.get('/api/command/standing', () => ({ standing: standingView(), presets: PRESETS, on: cfg().standingOn !== false }), OWNER);
  // Command center: add a standing order { task, every: day|weekday|week|hours|minutes|times, at 'HH:MM', day 0-6, hours, minutes, times, name }.
  r.post('/api/command/standing', (req, b) => { founders(req); return addStanding(b); }, OWNER);
  // Command center: switch all standing orders on or off { on }.
  r.post('/api/command/standing/on', (req, b) => { founders(req); save({ standingOn: b.on !== false }); return { on: b.on !== false }; }, OWNER);
  // Command center: change a standing order (task, schedule, on/off).
  r.patch('/api/command/standing/:id', (req, b, p) => { founders(req); return updateStanding(p.id, b); }, OWNER);
  // Command center: remove a standing order.
  r.del('/api/command/standing/:id', (req, b, p) => { founders(req); return removeStanding(p.id); }, OWNER);
  // Command center: run a standing order now (sends it to the main agent like a typed order).
  r.post('/api/command/standing/:id/run', (req, b, p) => { founders(req); return runStanding(p.id); }, OWNER);

  // ---------------------------------------------------------------- autonomy: rooms and routines (claude/autonomy.js)
  const A = auto(); A.install();
  const who = (req) => (req.user?.id ? `human:${req.user.id}` : 'human:command');
  // Command center rooms: the latest rooms (the main agent and its team talking on their own), newest first, with each one's status and result.
  r.get('/api/command/rooms', (req) => ({ rooms: A.listRooms({ limit: Math.min(100, Number(req.query?.limit) || 30) }), auto: A.autoState() }), OWNER);
  // Command center room: one room with every message (who, role lead|member|founder|command|nudge|system|result, text, time, mentions, deliveries).
  r.get('/api/command/rooms/:id', (req, b, p) => ({ room: A.roomView(A.roomOf(p.id)), messages: A.roomMessages(p.id) }), OWNER);
  // Command center: start a room { text, members: 'all' | [member ids or names], title }: the main agent leads, hands parts to the team with @Name, and writes the result.
  r.post('/api/command/rooms', async (req, b) => { founders(req); await refreshNote(); const room = await A.startRoom({ kind: 'talk', text: b.text, members: b.members ?? 'all', title: b.title || null, actor: who(req) }); return { room, messages: A.roomMessages(room.id) }; }, OWNER);
  // Command center room: a founder joins in { text } (to the lead, or to the members it @mentions); a finished room opens again.
  r.post('/api/command/rooms/:id/say', (req, b, p) => { founders(req); return A.say(p.id, b.text, who(req)); }, OWNER);
  // Command center room: stop it now (what was said is kept and summed up).
  r.post('/api/command/rooms/:id/stop', (req, b, p) => { founders(req); return A.stopRoom(p.id, who(req)); }, OWNER);
  // Command center routines: Daily brief, Daily tasks, standing orders (kind order) and the founders' own, each with its schedule, next run and last result.
  r.get('/api/command/routines', () => ({ routines: A.listRoutines(), auto: A.autoState() }), OWNER);
  // Command center: add a routine { name, kind: brief|task|order, instructions, members, schedule: "weekdays 08:30" | { every: day|weekday|week|hours, at, day, hours }, on }.
  r.post('/api/command/routines', (req, b) => { founders(req); return A.addRoutine(b, who(req)); }, OWNER);
  // Command center: change a routine (name, instructions, members, schedule, on).
  r.patch('/api/command/routines/:id', (req, b, p) => { founders(req); return A.updateRoutine(p.id, b, who(req)); }, OWNER);
  // Command center: remove a routine (the built-in Daily brief and Daily tasks can only be switched off).
  r.del('/api/command/routines/:id', (req, b, p) => { founders(req); return A.removeRoutine(p.id, who(req)); }, OWNER);
  // Command center: run a routine now (works whether or not the automation is on; not while paused).
  r.post('/api/command/routines/:id/run', async (req, b, p) => { founders(req); const res = await A.runNow(p.id, who(req)); return res && res.id ? { ok: true, room: res } : { ok: true, ...res }; }, OWNER);
  // Command center: switch its automation on or off { on } (routines run on their schedule only while it's on).
  r.post('/api/command/auto', (req, b) => { founders(req); return A.setAuto(b.on === true, who(req)); }, OWNER);
  // Command center: pause or resume everything it does { paused } (pausing stops the rooms that are running).
  r.post('/api/command/pause', (req, b) => { founders(req); return A.setPause(b.paused === true, who(req)); }, OWNER);
  // Command center: today's brief (the latest one, isToday says whether it's from today) with what needs a founder.
  r.get('/api/command/brief', () => ({ brief: A.brief() }), OWNER);
  // Command center: what the rooms left for the founders (drafts, bot cards, HAL buttons, decisions), each with where to do it.
  r.get('/api/command/needs', () => ({ needsYou: A.needsYou() }), OWNER);
  // Command center: take an item off the Needs you list.
  r.post('/api/command/needs/:id/dismiss', (req, b, p) => { founders(req); return A.dismissNeed(p.id); }, OWNER);
  // Tests only (EUCLIDEAN_COMMAND_TEST_TICK=1): run the Command center's minute check as if it were { at }.
  if (process.env.EUCLIDEAN_COMMAND_TEST_TICK === '1') r.post('/api/command/test/tick', (req, b) => A.tick(b.at ? new Date(b.at) : new Date()), OWNER);
}

module.exports = { routes, state, summary, send, setMain, setMember, teamNote, teamNoteSync, refreshNote, main, chatId, tick, board, orders, standingView, PRESETS, describe, fire, setupNeeded, members, mainBusy };
