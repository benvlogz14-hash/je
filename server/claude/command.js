'use strict';
/**
 * Command center: one main agent the founders give orders to, with the rest of the team under it.
 *
 * The main agent is Claude (a Claude tab chat flagged `command`, running Claude Code with Euclidean's connector) or one
 * of Euclidean's bots (Corbin by default when Claude Code isn't installed). Its team: the other bots, HAL, the free
 * Llama and the outside AIs (Grok, ChatGPT) through Agent conversations. Each can be switched off for the main agent.
 * The main agent is told who is on its team, what each is good at and how to hand them work (ask_bot, talk_to_hal,
 * agent_start); it splits the job, hands parts out, then reports who did what. The page shows the org chart, the
 * chat with the main agent and a live feed of every hand-off and what each team member is doing now.
 *
 * Settings: command.main ('claude' | 'bot:<id>'), command.off { <member id>: true }, command.chatId.
 */
const ctx = require('../core/ctx');
const events = require('../core/events');
const audit = require('../core/audit');

const term = () => require('./terminal');
const bots = () => require('../bots');
const registry = () => require('../agents/registry');

const OUTSIDE = ['llama', 'grok', 'codex']; // through Agent conversations
const TOOL_KIND = { ask_bot: 'bot', talk_to_hal: 'hal', agent_start: 'agents', agent_reply: 'agents', web_research: 'web', google_search: 'web', make_videos: 'work', make_ads_hands_off: 'work', build_call_list: 'work', email_draft: 'work', make_document: 'work' };

const firstLine = (t, n) => { const f = String(t || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0]; return f.length <= n ? f : `${f.slice(0, n).replace(/[\s,;:(]+\S*$/, '')}…`; };
const cfg = () => ctx.setting('command', {}) || {};
function save(patch) { ctx.store.setSettings({ command: { ...cfg(), ...patch } }); events.publish('command', { kind: 'config' }); }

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

/** Everyone who can be on the team, with what they're doing right now. */
async function members() {
  const m = main(); const off = cfg().off || {};
  const out = [];
  for (const b of bots().list()) {
    if (m.kind === 'bot' && m.botId === b.id) continue;
    const s = bots().summary(b);
    out.push({ id: `bot:${b.id}`, name: b.name, emoji: b.emoji || '🤖', color: b.color || null, kind: 'bot', job: firstLine(b.role, 120), on: !off[`bot:${b.id}`], ready: true,
      busy: s.busy ? (s.busy.status === 'waiting' ? 'Waiting for your OK' : s.busy.note || 'Working') : null, queued: s.queued || 0, last: s.last, page: `/bots?bot=${b.id}` });
  }
  out.push({ id: 'hal', name: 'HAL', emoji: '🔴', kind: 'hal', job: 'Runs the app: leads, the calendar, his news watch, app commands, the notebook.', on: !off.hal, ready: true, busy: null, page: '/home' });
  let list = [];
  try { list = await registry().list(); } catch { /* shown as not ready */ }
  for (const id of OUTSIDE) {
    const a = list.find((x) => x.id === id); if (!a) continue;
    const ok = a.health?.state === 'connected';
    out.push({ id, name: a.name, emoji: { llama: '🦙', grok: '⚡', codex: '◎' }[id], kind: 'agent', job: registry().aboutOf(id) || a.blurb || '', on: !off[id] && ok, ready: ok, why: ok ? null : a.health?.reason || 'Not set up yet', busy: null, page: '/system' });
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
  for (const r of ctx.store.all('botRuns', (x) => new Date(x.createdAt || x.at || 0).getTime() > since).slice(-30)) {
    if (m.kind === 'bot' && r.botId === m.botId && !r.from) continue;
    out.push({ id: r.id, at: r.createdAt || r.at, kind: 'run', who: name(r.botId), what: String(r.question || r.note || '').slice(0, 220), status: r.status, result: r.answer ? String(r.answer).slice(0, 400) : r.note ? String(r.note).slice(0, 200) : '' });
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-50);
}

async function state() {
  const m = main(); const T = term();
  const status = T.status();
  let mainInfo;
  if (m.kind === 'claude') {
    const id = chatId(); const ch = T.chats().find((c) => c.id === id);
    mainInfo = { ...m, name: 'Claude', emoji: '✳', job: 'Runs Euclidean through its connector and hands work to the team.', chat: ch, ready: !!status.installed, why: status.installed ? (status.login === 'needed' ? 'Needs you to sign in' : null) : 'Claude Code isn\'t installed on this PC' };
  } else {
    const b = bots().get(m.botId); const s = bots().summary(b);
    mainInfo = { ...m, name: b.name, emoji: b.emoji || '🤖', color: b.color || null, job: firstLine(b.role, 140), busy: s.busy, ready: true };
  }
  const choices = [{ id: 'claude', name: 'Claude', note: status.installed ? 'Claude Code on this PC' : 'needs Claude Code' }, ...bots().list().map((b) => ({ id: `bot:${b.id}`, name: `${b.emoji || '🤖'} ${b.name}`, note: 'Euclidean bot' }))];
  const team = await members(); cached.note = await teamNote();
  return { main: mainInfo, choices, team, activity: activity(), claude: status };
}

async function send(text, actor = 'user') {
  const t = String(text || '').trim(); if (!t) throw Object.assign(new Error('Write an order first.'), { status: 400 });
  const m = main(); await refreshNote();
  audit.log(actor, 'command.order', { main: m.id, text: t.slice(0, 200) });
  if (m.kind === 'claude') return term().send(chatId(), { text: t, by: 'you' });
  return bots().send(m.botId, `${cached.note}\n\nORDER FROM THE FOUNDERS: ${t}`, actor, { shown: t });
}

function setMain(id) {
  const ok = id === 'claude' || (String(id).startsWith('bot:') && bots().get(String(id).slice(4)));
  if (!ok) throw Object.assign(new Error('Pick Claude or one of the bots.'), { status: 400 });
  save({ main: id }); refreshNote();
  return { ok: true };
}
function setMember(id, on) { const off = { ...(cfg().off || {}) }; if (on) delete off[id]; else off[id] = true; save({ off }); refreshNote(); return { ok: true }; }

function routes(r) {
  // Command center: the main agent, its team and what they're doing.
  r.get('/api/command', () => state());
  // Command center: give the main agent an order (it hands parts to the team).
  r.post('/api/command/send', (req, b) => { if (req.headers?.['x-euclidean-via']) throw Object.assign(new Error('The main agent takes orders from the founders only.'), { status: 403 }); return send(b.text, req.user?.id ? `human:${req.user.id}` : 'user'); });
  // Command center: choose the main agent (claude or bot:<id>).
  r.post('/api/command/main', (req, b) => setMain(b.id));
  // Command center: put a team member on or off the main agent's team.
  r.post('/api/command/member', (req, b) => setMember(String(b.id || ''), b.on !== false));
  // Command center: stop the main agent.
  r.post('/api/command/stop', () => { const m = main(); return m.kind === 'claude' ? term().stop(chatId()) : bots().stop(ctx.store.find('botRuns', (x) => x.botId === m.botId && ['working', 'waiting'].includes(x.status))?.id); });
}

module.exports = { routes, state, send, setMain, setMember, teamNote, teamNoteSync, refreshNote, main, chatId };
