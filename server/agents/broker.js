'use strict';
/**
 * Neutral message broker for peer-to-peer agent messaging.
 *
 * It routes, logs and enforces safety. It never decides anything and no agent
 * is in charge: any agent (or person) can start a thread, message any other
 * agent, ask, critique, hand off work, pass files and join threads.
 *
 *  - Threads belong to one workspace ('internal' or a client id). Messages,
 *    files and participants can never cross into another workspace.
 *  - Every message is stored and written to the audit log.
 *  - Each agent has an inbox (messages to it) and an outbox (messages from it).
 *  - Delivery is queued per agent (one at a time each), retried on request,
 *    held while paused, and a thread pauses itself after maxAutoTurns agent
 *    replies in a row without a person, so agents can't loop forever.
 *  - Replies are delivered to the inbox but don't trigger another automatic
 *    answer unless they carry new requests.
 *  - Anything that would reach the outside world (texts, emails, posts, CRM or
 *    account changes) becomes an approval request a person decides.
 */
const fs = require('fs');
const path = require('path');
const ctx = require('../core/ctx');
const paths = require('../core/paths');
const audit = require('../core/audit');
const events = require('../core/events');
const { HttpError, now } = require('../core/util');
const protocol = require('./protocol');
const registry = require('./registry');

const LATE = new Set(['connector', 'grokbot']);
const CHATTY = new Set(['account', 'connector', 'grokbot', 'ollama', 'hal', 'bot']); // get the short chat prompt // answer later, from outside the app
const RESPOND_TYPES = new Set(['message', 'question', 'critique_request', 'task_request', 'context']);
const queues = new Map();   // agentId -> [messageId]
const running = new Set();  // agentIds currently answering
const aborts = new Map();   // agentId -> AbortController
/**
 * Hooks for conversations another part of the app leads (the Command center's rooms: threads with `command` set).
 * prompt(t, agentId) → extra system text; guard(t, agentId, message, { text, outgoing }) → { text, outgoing } before a
 * reply is posted; after(threadId) once a delivery in that thread ends; recorded(msg) after a message is stored.
 */
const hooks = { prompt: null, guard: null, after: null, recorded: null, recover: null };

function settings() { return ctx.setting('agentNet', {}) || {}; }
function publish(kind, payload) { events.publish('agentnet', { kind, ...payload }, { coalesceKey: `agentnet:${kind}:${payload.threadId || payload.id || ''}` }); }

function workspaceLabel(ws) {
  if (!ws || ws === 'internal') return 'Euclidean (internal, no client data)';
  const c = ctx.store.get('clients', ws);
  return c ? `${c.name} (client workspace)` : ws;
}
function assertWorkspace(ws) {
  if (ws === 'internal') return 'internal';
  if (!ws || !ctx.store.get('clients', ws)) throw new HttpError(400, 'Pick a workspace: Euclidean (internal) or one of your clients.');
  return ws;
}
/** Folder whose files a thread may share. Client threads only see that client's folder. */
function workspaceDir(ws) { return ws === 'internal' ? path.join(paths.root, 'agent-files') : paths.clientDir(ws); }

// ------------------------------------------------------------ threads
function createThread({ title, workspaceId, participants = [], createdBy, mode = 'all' }) {
  const ws = assertWorkspace(workspaceId || 'internal');
  const ids = [...new Set(participants.map((x) => registry.findId(x) || String(x).toLowerCase()))];
  for (const a of ids) {
    if (!registry.def(a)) throw new HttpError(400, `There's no agent called "${a}".`);
    if (!registry.allowedIn(a, ws)) throw new HttpError(403, `${registry.name(a)} isn't allowed in ${workspaceLabel(ws)}. Change that under its "Show advanced" options.`);
  }
  const t = ctx.store.insert('agentThreads', { title: String(title || 'New conversation').slice(0, 120), workspaceId: ws, participants: ids, mode: mode === 'turns' ? 'turns' : 'all', status: 'active', paused: false, autoTurns: 0, createdBy, lastAt: now() });
  audit.log(createdBy, 'agentnet.thread_started', { threadId: t.id, workspaceId: ws, clientId: ws === 'internal' ? null : ws, participants: ids });
  publish('thread', { threadId: t.id });
  return t;
}

function thread(id) { const t = ctx.store.get('agentThreads', id); if (!t) throw new HttpError(404, 'That conversation no longer exists.'); return t; }

function join(threadId, agentId, actor) {
  const t = thread(threadId); const a = registry.findId(agentId) || String(agentId).toLowerCase();
  if (!registry.def(a)) throw new HttpError(400, `There's no agent called "${a}".`);
  if (t.participants.includes(a)) return t;
  if (!registry.allowedIn(a, t.workspaceId)) throw new HttpError(403, `${registry.name(a)} isn't allowed in ${workspaceLabel(t.workspaceId)}.`);
  ctx.store.update('agentThreads', t.id, (x) => ({ participants: [...x.participants, a] }));
  record({ threadId: t.id, workspaceId: t.workspaceId, from: 'system', to: ['*'], type: 'join', body: `${registry.name(a)} joined the conversation${actor && actor !== a ? ` (added by ${registry.name(actor)})` : ''}.` });
  return ctx.store.get('agentThreads', t.id);
}

/** Take an agent out of a conversation (its messages stay). Anything still waiting for it there is dropped. */
function leave(threadId, agentId, actor) {
  const t = thread(threadId); const a = registry.findId(agentId) || String(agentId).toLowerCase();
  if (!t.participants.includes(a)) return t;
  ctx.store.update('agentThreads', t.id, (x) => ({ participants: x.participants.filter((y) => y !== a) }));
  for (const m of ctx.store.all('agentMessages', (x) => x.threadId === t.id && ['queued', 'next', 'held', 'waiting', 'failed'].includes(x.deliveries?.[a]?.status))) setDelivery(m.id, a, { status: 'left' });
  const q = queues.get(a); if (q) queues.set(a, q.filter((id) => ctx.store.get('agentMessages', id)?.threadId !== t.id));
  record({ threadId: t.id, workspaceId: t.workspaceId, from: 'system', to: ['*'], type: 'join', body: `${registry.name(a)} left the conversation${actor ? ` (removed by ${registry.name(actor)})` : ''}.` });
  for (const m of ctx.store.all('agentMessages', (x) => x.threadId === t.id && Object.values(x.deliveries || {}).some((d) => d.status === 'next'))) nextTurn(m.id);
  return ctx.store.get('agentThreads', t.id);
}

function setPaused(threadId, paused, actor) {
  const t = thread(threadId);
  ctx.store.update('agentThreads', t.id, { paused, autoTurns: paused ? t.autoTurns : 0 });
  record({ threadId: t.id, workspaceId: t.workspaceId, from: 'system', to: ['*'], type: 'system', body: paused ? `Paused by ${registry.name(actor)}. Agents won't reply until it's resumed.` : `Resumed by ${registry.name(actor)}.` });
  audit.log(actor, paused ? 'agentnet.thread_paused' : 'agentnet.thread_resumed', { threadId: t.id });
  if (!paused) for (const m of ctx.store.all('agentMessages', (x) => x.threadId === t.id)) for (const [a, d] of Object.entries(m.deliveries || {})) if (d.status === 'held') enqueue(a, m.id);
  if (paused) for (const [a, ac] of aborts) if (ctx.store.all('agentMessages', (x) => x.threadId === t.id && x.deliveries?.[a]?.status === 'running').length) ac.abort();
  return ctx.store.get('agentThreads', t.id);
}

function setGlobalPause(paused, actor) {
  ctx.store.setSettings({ agentNet: { paused: !!paused } });
  audit.log(actor, paused ? 'agentnet.paused_all' : 'agentnet.resumed_all', {}, paused ? 'warn' : 'info');
  if (paused) for (const ac of aborts.values()) ac.abort();
  else for (const m of ctx.store.all('agentMessages')) for (const [a, d] of Object.entries(m.deliveries || {})) if (d.status === 'held') { const t = ctx.store.get('agentThreads', m.threadId); if (t && !t.paused) enqueue(a, m.id); }
  publish('status', {});
  return { paused: !!paused };
}

// ------------------------------------------------------------ messages
/** Store + log a message without routing it (system notes, joins). */
function record(m) {
  const msg = ctx.store.insert('agentMessages', { ...m, context: m.context || [], deliveries: m.deliveries || {}, inReplyTo: m.inReplyTo || null, action: m.action || null });
  ctx.store.update('agentThreads', m.threadId, { lastAt: msg.createdAt, preview: String(m.body || '').slice(0, 140) });
  audit.log(m.from && !m.from.startsWith('human:') && m.from !== 'system' ? `agent:${m.from}` : m.from === 'system' ? 'system' : m.from.slice(6), 'agentnet.message', { threadId: m.threadId, messageId: msg.id, clientId: m.workspaceId === 'internal' ? null : m.workspaceId, type: m.type, from: m.from, to: m.to, chars: (m.body || '').length });
  publish('message', { threadId: m.threadId, id: msg.id });
  if (hooks.recorded) { try { hooks.recorded(msg); } catch { /* the listener's problem */ } }
  return msg;
}

/** Read text out of shared files, but only files inside the thread's workspace folder. */
function resolveContext(items, ws) {
  const base = workspaceDir(ws); fs.mkdirSync(base, { recursive: true });
  return items.map((c) => {
    if (c.kind !== 'file') return c;
    const p = path.resolve(c.path || '');
    if (!c.path || !paths.inside(base, p)) throw new HttpError(403, `"${c.name}" is outside this conversation's workspace, so it can't be shared here. Only files in ${workspaceLabel(ws)} can be attached.`);
    if (!fs.existsSync(p)) throw new HttpError(400, `"${c.name}" wasn't found.`);
    const st = fs.statSync(p);
    const textLike = /\.(txt|md|json|csv|srt|vtt|ass|xml|html?|js|ts|py|yaml|yml|log)$/i.test(p);
    return { ...c, path: p, name: c.name || path.basename(p), size: st.size, text: textLike ? fs.readFileSync(p, 'utf8').slice(0, 40000) : undefined };
  });
}

/**
 * Send a message from a person or an agent. Validates, enforces boundaries,
 * stores, logs, then routes to each recipient's inbox.
 */
function send(raw, { actor } = {}) {
  const m = protocol.normalize(raw);
  const from = m.from || actor;
  if (!from) throw new HttpError(400, 'Who is this message from?');
  const t = thread(m.threadId);
  if (t.status === 'archived') throw new HttpError(400, 'This conversation is archived.');
  if (m.workspaceId && m.workspaceId !== t.workspaceId) {
    audit.log(from.startsWith('human:') ? from.slice(6) : `agent:${from}`, 'agentnet.boundary_blocked', { threadId: t.id, attempted: m.workspaceId, workspace: t.workspaceId }, 'warn');
    throw new HttpError(403, `Blocked: this conversation belongs to ${workspaceLabel(t.workspaceId)} and messages can't cross into another workspace.`);
  }
  const isHuman = from.startsWith('human:');
  if (!isHuman) {
    if (!registry.def(from)) throw new HttpError(400, `Unknown sender "${from}".`);
    if (!t.participants.includes(from)) throw new HttpError(403, `${registry.name(from)} isn't part of this conversation. It needs to join first.`);
  }
  // Recipients: '*' means everyone else in the thread. Named agents not yet in the thread join it (if allowed).
  // A Command center room is closed: only its members take part (an agent switched off there is never pulled in).
  m.to = m.to.map((x) => (x === '*' ? x : registry.findId(x) || x));
  let to = m.to.includes('*') ? t.participants.filter((a) => a !== from) : m.to.filter((a) => a !== from);
  if (t.command) { to = to.filter((a) => t.participants.includes(a)); if (!to.length) throw new HttpError(400, 'Nobody in this room to send that to.'); }
  for (const a of to) if (!t.participants.includes(a)) join(t.id, a, from);
  to = [...new Set(to)];
  const context = resolveContext(m.context, t.workspaceId);

  const msg = record({ threadId: t.id, workspaceId: t.workspaceId, from, to: m.to.includes('*') ? ['*'] : to, type: m.type, subject: m.subject, body: m.body, inReplyTo: m.inReplyTo, context, action: m.action });
  if (isHuman) ctx.store.update('agentThreads', t.id, { autoTurns: 0 });

  if (m.type === 'action_request') { requestApproval(msg, t); return ctx.store.get('agentMessages', msg.id); }

  const deliveries = {};
  const responders = [];
  for (const a of to) {
    const conf = registry.conf(a);
    const willRespond = RESPOND_TYPES.has(m.type) && conf.autoReply !== false && conf.enabled !== false && !(conf.connection === 'local' && conf.mailbox && !conf.url);
    deliveries[a] = { status: willRespond ? 'queued' : 'delivered', at: now() };
    // A programming tool that isn't installed on this PC (opencode, Cursor...) is skipped instead of failing every time.
    if (willRespond && ['cli', 'herdr'].includes(registry.connectionOf(a)) && registry.setUp(a) === false) { deliveries[a] = { status: 'skipped', note: `${registry.name(a)} isn't set up on this computer`, at: now() }; continue; }
    // Claude and GrokBots read their answers later: a reply to them is flagged so it shows in their inbox.
    if (!willRespond && !m.to.includes('*') && !t.command && LATE.has(registry.connectionOf(a))) deliveries[a].unseen = true;
    if (willRespond) responders.push(a);
  }
  // Take turns: one agent at a time, in order, each seeing the answers before it. Quick agents go first,
  // the ones that answer later (the Claude app, a GrokBot by email) last.
  if (t.mode === 'turns' && responders.length > 1) {
    const order = [...responders].sort((x, y) => Number(LATE.has(registry.connectionOf(x))) - Number(LATE.has(registry.connectionOf(y))));
    order.forEach((a, i) => { deliveries[a] = { status: i ? 'next' : 'queued', turn: i + 1, at: now() }; });
  }
  ctx.store.update('agentMessages', msg.id, { deliveries });
  for (const [a, d] of Object.entries(deliveries)) if (d.status === 'queued') enqueue(a, msg.id);
  return ctx.store.get('agentMessages', msg.id);
}

function setDelivery(msgId, agentId, patch) {
  ctx.store.update('agentMessages', msgId, (x) => ({ deliveries: { ...(x.deliveries || {}), [agentId]: { ...(x.deliveries?.[agentId] || {}), ...patch, at: now() } } }));
  const m = ctx.store.get('agentMessages', msgId);
  publish('delivery', { threadId: m.threadId, id: msgId });
}

// ------------------------------------------------------------ delivery
function enqueue(agentId, msgId) {
  const q = queues.get(agentId) || []; if (!q.includes(msgId)) q.push(msgId); queues.set(agentId, q);
  setImmediate(() => pump(agentId));
}

async function pump(agentId) {
  if (running.has(agentId)) return;
  const q = queues.get(agentId) || [];
  while (q.length) {
    const msgId = q.shift();
    const m = ctx.store.get('agentMessages', msgId); if (!m) continue;
    const t = ctx.store.get('agentThreads', m.threadId); if (!t) continue;
    if (settings().paused || t.paused) { setDelivery(msgId, agentId, { status: t.command ? 'stopped' : 'held' }); continue; } // a Command center room never picks old messages back up
    if (!t.command && t.autoTurns >= (settings().maxAutoTurns || 12) && !m.from.startsWith('human:')) {
      setDelivery(msgId, agentId, { status: 'held' });
      if (!t.paused) { ctx.store.update('agentThreads', t.id, { paused: true }); record({ threadId: t.id, workspaceId: t.workspaceId, from: 'system', to: ['*'], type: 'system', body: `Paused automatically after ${t.autoTurns} agent replies in a row. Read through, then resume or reply to steer it.` }); }
      continue;
    }
    running.add(agentId);
    const ac = new AbortController(); aborts.set(agentId, ac);
    setDelivery(msgId, agentId, { status: 'running' });
    try {
      const reply = await answer(agentId, m, t, ac.signal);
      if (reply && reply.waiting) {
        // Answers later (the Claude app through the connector, or a GrokBot by email): not a failure.
        setDelivery(msgId, agentId, { status: 'waiting', note: reply.note || '' });
        if (!t.command) events.publish('notify', { title: `${registry.name(agentId)} has a message waiting`, body: `${t.title}: ${String(m.body || '').slice(0, 100)}` });
      } else setDelivery(msgId, agentId, { status: 'replied', replyId: reply?.id || null });
    } catch (e) {
      const paused = settings().paused || ctx.store.get('agentThreads', t.id)?.paused;
      setDelivery(msgId, agentId, paused && ac.signal.aborted ? { status: t.command ? 'stopped' : 'held' } : { status: 'failed', error: plain(e, agentId) });
      if (!(paused && ac.signal.aborted)) audit.log(`agent:${agentId}`, 'agentnet.delivery_failed', { threadId: t.id, messageId: msgId, clientId: t.workspaceId === 'internal' ? null : t.workspaceId, error: e.message }, 'warn');
    } finally {
      running.delete(agentId); aborts.delete(agentId); nextTurn(msgId);
      if (t.command && hooks.after) setImmediate(() => { try { hooks.after(t.id); } catch { /* the listener's problem */ } });
    }
  }
}

/** Take-turns threads: when one agent is done with a message (answered, failed, or will answer later), the next goes. */
function nextTurn(msgId) {
  const m = ctx.store.get('agentMessages', msgId); if (!m) return;
  const ds = Object.entries(m.deliveries || {});
  if (ds.some(([, d]) => d.status === 'queued' || d.status === 'running' || d.status === 'held')) return;
  const nx = ds.filter(([, d]) => d.status === 'next').sort((x, y) => (x[1].turn || 0) - (y[1].turn || 0))[0];
  if (nx) { setDelivery(msgId, nx[0], { status: 'queued' }); enqueue(nx[0], msgId); }
}

function plain(e, agentId) {
  const s = String(e?.message || e);
  if (/abort/i.test(s)) return 'Stopped.';
  if (/timed? ?out|did not finish/i.test(s)) return `${registry.name(agentId)} took too long to answer. Try again, or raise the time limit under Show advanced.`;
  return s.slice(0, 400);
}

/** Plain "@Name ..." in a reply (easier for small local models than the JSON block) is a question to that agent. */
function mentions(text, self, outgoing) {
  for (const mm of String(text || '').matchAll(/(?:^|[\s(])@([A-Za-z][\w.\/-]{0,30})[,:]?\s+([^@\n]{3,})/g)) {
    const to = registry.findId(mm[1]); if (!to || to === self) continue;
    if (outgoing.some((o) => (o.to || []).includes(to))) continue;
    outgoing.push({ to: [to], type: 'question', body: mm[2].trim() });
  }
  return outgoing;
}

/** Ask one agent to respond to one message, then post its reply (and any messages it sends on). */
async function answer(agentId, m, t, signal) {
  const def = registry.def(agentId);
  if (!registry.allowedIn(agentId, t.workspaceId)) throw new Error(`${def.name} isn't allowed in this workspace.`);
  const adapter = registry.adapter(agentId);
  const peers = t.participants.filter((a) => a !== agentId && registry.setUp(a) !== false).map((a) => ({ id: a, name: registry.name(a) }));
  // The conversation so far, including answers given since this message (in take-turns threads, the earlier turns).
  const history = ctx.store.all('agentMessages', (x) => x.threadId === t.id && x.type !== 'join').slice(-30);
  const turn = m.deliveries?.[agentId]?.turn;
  // Studio projects in this workspace (client threads only ever see that client's projects).
  const editOps = require('../video/edit-ops');
  const wsProjects = ctx.store.all('projects', (pr) => (t.workspaceId === 'internal' ? !pr.clientId : pr.clientId === t.workspaceId)).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).slice(0, 12);
  const said = history.map((x) => x.body).join(' ').toLowerCase();
  const projInfo = wsProjects.map((pr) => ({ id: pr.id, name: pr.name, summary: wsProjects.length === 1 || said.includes(String(pr.name || '').toLowerCase()) || said.includes(pr.id) ? editOps.summarize(pr) : null }));
  // Agents that chat like a person (logins, Llama, HAL, the bots) get the short version: who's here, what each is
  // good at, and @Name to hand work over. API and command-line agents keep the full protocol (JSON blocks, Studio edits).
  const chatty = CHATTY.has(registry.connectionOf(agentId));
  const roomNote = t.command && hooks.prompt ? hooks.prompt(t, agentId) : '';
  const system = chatty
    ? [protocol.chatPrompt({ self: { id: agentId, name: def.name }, peers: peers.map((p) => ({ ...p, about: registry.aboutOf(p.id) })), workspaceLabel: workspaceLabel(t.workspaceId) }), registry.conf(agentId).note || '', roomNote].filter(Boolean).join('\n\n')
    : [protocol.systemPrompt({ self: { id: agentId, name: def.name }, peers, workspaceLabel: workspaceLabel(t.workspaceId) }), registry.conf(agentId).note || '',
      t.workspaceId !== 'internal' ? require('../integrations/ai').clientContext(t.workspaceId) : '', roomNote, t.command ? '' : protocol.studioPrompt(projInfo, editOps.OPS_DOC)].filter(Boolean).join('\n\n');
  const shown = chatty ? history.slice(-10).map((x) => ({ ...x, body: String(x.body || '').slice(0, 1500), context: [] })) : history;
  const prompt = `Conversation "${t.title}" so far:\n\n${protocol.transcript(shown, registry.name)}\n\n---\nRespond to ${m.id === history[history.length - 1]?.id ? 'the latest message' : `this message`} from ${registry.name(m.from)} (${protocol.TYPES[m.type]}): "${String(m.body || '').slice(0, 600)}"${turn > 1 ? `\n\nThe agents are taking turns and ${turn - 1} answered before you (above). Build on what they said: agree, disagree or add what's missing. Don't repeat them.` : ''}`;
  const raw = await adapter.deliver({ system, prompt, history, message: m, thread: { id: t.id, title: t.title, workspaceId: t.workspaceId, room: !!t.command }, clientId: t.workspaceId === 'internal' ? null : t.workspaceId, signal });
  if (raw == null) {
    // Mailbox agents fetch the message themselves; the Claude app and GrokBots answer later.
    const kind = registry.connectionOf(agentId);
    // A Command center room works now or not at all: nobody waits hours for the Claude app or an email.
    if (t.command) {
      if (kind === 'connector') throw new Error(`${def.name} can't answer here right now: Claude Code on this PC isn't signed in (or isn't installed). Sign in at the top of the Command center, or make a bot the main agent.`);
      throw new Error(`${def.name} only answers later (by email or from another app), so it can't take part in a Command center conversation.`);
    }
    if (kind === 'connector') return { waiting: true, note: 'Waiting for the Claude app (it answers through the Euclidean connector)' };
    if (kind === 'grokbot') return { waiting: true, note: 'Emailed to your GrokBot; its reply comes back here' };
    return null;
  }
  let { text, outgoing, edits } = protocol.parseReply(raw);
  mentions(text, agentId, outgoing);
  // A Command center room checks each reply first: turn cap, repeats, back-and-forth, members only, DONE.
  if (t.command && hooks.guard) { const g = hooks.guard(ctx.store.get('agentThreads', t.id) || t, agentId, m, { text, outgoing }) || {}; text = g.text ?? text; outgoing = g.outgoing ?? outgoing; edits = []; }
  ctx.store.update('agentThreads', t.id, (x) => ({ autoTurns: (x.autoTurns || 0) + 1 }));
  let reply = null;
  if (text) reply = send({ threadId: t.id, from: agentId, to: m.from.startsWith('human:') || m.from === 'system' ? ['*'] : [m.from], type: 'reply', body: text, inReplyTo: m.id });
  // Studio edits: applied to projects in this workspace only, logged, undoable from Studio.
  for (const ed of edits) {
    const ref = String(ed.project || '').toLowerCase();
    const pr = wsProjects.find((x) => x.id === ed.project || String(x.name || '').toLowerCase() === ref) || (wsProjects.length === 1 && !ref ? wsProjects[0] : null);
    if (!pr) { record({ threadId: t.id, workspaceId: t.workspaceId, from: 'system', to: [agentId], type: 'system', body: `${def.name} tried to edit "${ed.project}", which isn't a Studio project in this workspace.` }); continue; }
    const r = editOps.commit(ctx.store.get('projects', pr.id), ed.ops || [], { actor: `agent:${agentId}`, via: `agent:${agentId}`, instruction: text.slice(0, 200) });
    record({ threadId: t.id, workspaceId: t.workspaceId, from: 'system', to: ['*'], type: 'system', body: `${def.name} edited Studio project "${pr.name}":\n${r.done.map((x) => `• ${x}`).join('\n') || '• nothing changed'}${r.errors.length ? `\nSkipped:\n${r.errors.map((x) => `• ${x}`).join('\n')}` : ''}\n(Undo from Studio → AI.)` });
  }
  for (const o of outgoing) {
    try { send({ ...o, threadId: t.id, workspaceId: t.workspaceId, from: agentId, inReplyTo: o.inReplyTo || m.id }); }
    catch (e) { record({ threadId: t.id, workspaceId: t.workspaceId, from: 'system', to: [agentId], type: 'system', body: `A message from ${def.name} wasn't sent: ${e.message}` }); }
  }
  return reply;
}

/**
 * An answer that arrives later from an agent that couldn't reply straight away (Claude through the connector,
 * a GrokBot by email): posted in the thread as that agent, and its waiting deliveries there are marked answered.
 */
function lateReply({ threadId, agentId, body, to = null, inReplyTo = null, type = 'reply' }) {
  const t = thread(threadId); const a = String(agentId).toLowerCase();
  if (!registry.def(a)) throw new HttpError(400, `There's no agent called "${agentId}".`);
  if (!t.participants.includes(a)) join(t.id, a, a);
  const waiting = ctx.store.all('agentMessages', (x) => x.threadId === t.id && ['waiting', 'queued', 'delivered'].includes(x.deliveries?.[a]?.status)).sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)));
  // Answer what was actually waiting for this agent; else the newest message it saw.
  const asked = waiting.filter((x) => x.deliveries[a].status === 'waiting');
  const last = (asked.length ? asked : waiting)[(asked.length ? asked : waiting).length - 1];
  const parsed = protocol.parseReply(body);
  mentions(parsed.text || body, a, parsed.outgoing);
  const recips = Array.isArray(to) && to.length ? to : last && !String(last.from).startsWith('human:') && last.from !== 'system' ? [last.from] : ['*'];
  const reply = send({ threadId: t.id, from: a, to: recips, type, body: parsed.text || String(body).slice(0, 20000), inReplyTo: inReplyTo || last?.id || null });
  for (const w of waiting) setDelivery(w.id, a, { status: 'replied', replyId: reply.id });
  for (const o of parsed.outgoing) { try { send({ ...o, threadId: t.id, workspaceId: t.workspaceId, from: a, inReplyTo: reply.id }); } catch { /* skipped */ } }
  ctx.store.update('agentThreads', t.id, { autoTurns: 0 });
  return reply;
}
/**
 * Stop everything still going in one thread (a Command center room that finished or was stopped): queued and later
 * turns are dropped, answers in progress are cancelled, the thread stays paused so nothing new starts in it.
 */
function halt(threadId) {
  const t = ctx.store.get('agentThreads', threadId); if (!t) return;
  ctx.store.update('agentThreads', t.id, { paused: true });
  const live = [];
  for (const m of ctx.store.all('agentMessages', (x) => x.threadId === t.id)) {
    for (const [a, d] of Object.entries(m.deliveries || {})) {
      if (['queued', 'next', 'held', 'waiting'].includes(d.status)) setDelivery(m.id, a, { status: 'stopped' });
      if (d.status === 'running') live.push(a);
    }
  }
  for (const [a, q] of queues) queues.set(a, q.filter((id) => ctx.store.get('agentMessages', id)?.threadId !== t.id));
  for (const a of live) aborts.get(a)?.abort();
}

/** Messages waiting for one agent (for Claude's connector inbox). */
function waitingFor(agentId) {
  const a = String(agentId).toLowerCase();
  return ctx.store.all('agentMessages', (m) => m.deliveries?.[a]?.status === 'waiting').map((m) => {
    const t = ctx.store.get('agentThreads', m.threadId);
    return { ...view(m), threadTitle: t?.title, workspace: t ? workspaceLabel(t.workspaceId) : '', participants: (t?.participants || []).map((x) => ({ id: x, name: registry.name(x) })) };
  }).filter((m) => m.threadTitle);
}

function retry(msgId, agentId, actor) {
  const m = ctx.store.get('agentMessages', msgId); if (!m) throw new HttpError(404, 'Message not found');
  const targets = agentId ? [agentId] : Object.entries(m.deliveries || {}).filter(([, d]) => d.status === 'failed' || d.status === 'held').map(([a]) => a);
  for (const a of targets) { setDelivery(m.id, a, { status: 'queued', error: null }); enqueue(a, m.id); }
  audit.log(actor, 'agentnet.retry', { messageId: m.id, agents: targets });
  return ctx.store.get('agentMessages', m.id);
}

function cancel(agentId, actor) { const ac = aborts.get(agentId); if (ac) ac.abort(); queues.set(agentId, []); audit.log(actor, 'agentnet.agent_stopped', { agentId }); return { ok: true }; }

// ------------------------------------------------------------ approvals (external actions)
function requestApproval(msg, t) {
  const a = ctx.store.insert('agentApprovals', { messageId: msg.id, threadId: t.id, workspaceId: t.workspaceId, from: msg.from, kind: msg.action.kind, summary: msg.action.summary, command: msg.action.command, status: 'pending' });
  audit.log(msg.from.startsWith('human:') ? msg.from.slice(6) : `agent:${msg.from}`, 'agentnet.approval_requested', { approvalId: a.id, threadId: t.id, clientId: t.workspaceId === 'internal' ? null : t.workspaceId, kind: a.kind, summary: a.summary }, 'warn');
  events.publish('notify', { title: `${registry.name(msg.from)} needs your approval`, body: a.summary.slice(0, 140) });
  publish('approval', { threadId: t.id, id: a.id });
  return a;
}

async function decide(approvalId, approve, actor, note) {
  const a = ctx.store.get('agentApprovals', approvalId); if (!a) throw new HttpError(404, 'Approval not found');
  if (a.status !== 'pending') throw new HttpError(400, `Already ${a.status}.`);
  let result = null;
  if (approve && a.command) {
    // The approved command runs as the person who approved it, through the same command system people use
    // (which still applies its own safeguards: quiet hours, opt-outs, test environment, outreach holds).
    const r = await require('../commands').execute(a.command, { actor, clientId: a.workspaceId === 'internal' ? null : a.workspaceId });
    result = String(r?.text || 'Done').slice(0, 2000);
  }
  ctx.store.update('agentApprovals', a.id, { status: approve ? 'approved' : 'declined', decidedBy: actor, decidedAt: now(), note: note || '', result });
  audit.log(actor, approve ? 'agentnet.approval_approved' : 'agentnet.approval_declined', { approvalId: a.id, threadId: a.threadId, clientId: a.workspaceId === 'internal' ? null : a.workspaceId, kind: a.kind, summary: a.summary }, approve ? 'info' : 'warn');
  record({ threadId: a.threadId, workspaceId: a.workspaceId, from: 'system', to: [a.from], type: 'system', body: `${registry.name(`human:${actor}`)} ${approve ? 'approved' : 'declined'}: ${a.summary}${note ? `\nNote: ${note}` : ''}${result ? `\nResult: ${result}` : approve && !a.command ? '\n(No command attached: a person will carry it out.)' : ''}` });
  publish('approval', { threadId: a.threadId, id: a.id });
  return ctx.store.get('agentApprovals', a.id);
}

// ------------------------------------------------------------ views
function view(m) { return { ...m, fromName: registry.name(m.from), toNames: (m.to || []).map((x) => (x === '*' ? 'Everyone' : registry.name(x))) }; }

function threads({ workspaceId, status } = {}) {
  return ctx.store.all('agentThreads', (t) => (!workspaceId || t.workspaceId === workspaceId) && (!status || t.status === status)).sort((a, b) => (b.lastAt || '').localeCompare(a.lastAt || '')).map((t) => {
    const msgs = ctx.store.all('agentMessages', (m) => m.threadId === t.id);
    return { ...t, workspaceLabel: workspaceLabel(t.workspaceId), messages: msgs.length, failed: msgs.filter((m) => Object.values(m.deliveries || {}).some((d) => d.status === 'failed')).length, working: msgs.some((m) => Object.values(m.deliveries || {}).some((d) => d.status === 'running' || d.status === 'queued')), approvals: ctx.store.all('agentApprovals', (a) => a.threadId === t.id && a.status === 'pending').length, participantNames: t.participants.map(registry.name) };
  });
}
function messages(threadId) { thread(threadId); return ctx.store.all('agentMessages', (m) => m.threadId === threadId).map(view); }
function inbox(agentId, { limit = 100 } = {}) {
  return ctx.store.all('agentMessages', (m) => m.from !== agentId && (m.to.includes(agentId) || (m.to.includes('*') && ctx.store.get('agentThreads', m.threadId)?.participants.includes(agentId)))).slice(-limit).reverse().map(view);
}
function outbox(agentId, { limit = 100 } = {}) { return ctx.store.all('agentMessages', (m) => m.from === agentId).slice(-limit).reverse().map(view); }
function failed() { return ctx.store.all('agentMessages', (m) => Object.values(m.deliveries || {}).some((d) => d.status === 'failed')).slice(-100).reverse().map(view); }
function approvals(status = 'pending') { return ctx.store.all('agentApprovals', (a) => !status || a.status === status).reverse().map((a) => ({ ...a, fromName: registry.name(a.from), workspaceLabel: workspaceLabel(a.workspaceId) })); }
function status() {
  const busy = {}; for (const a of running) busy[a] = true;
  const queued = {}; for (const [a, q] of queues) queued[a] = q.length;
  return { paused: !!settings().paused, busy, queued, pendingApprovals: ctx.store.all('agentApprovals', (a) => a.status === 'pending').length, failed: failed().length };
}

/** On startup: anything that was mid-delivery when the app closed goes back in line (or stays held). */
function start() {
  // Command center rooms are never picked back up after a restart (the room is closed with a note instead): replaying
  // them would start paid answers for a job nobody is watching.
  const room = (m) => !!ctx.store.get('agentThreads', m.threadId)?.command;
  for (const m of ctx.store.all('agentMessages')) for (const [a, d] of Object.entries(m.deliveries || {})) {
    if (!['running', 'queued', 'next'].includes(d.status)) continue;
    if (room(m)) { setDelivery(m.id, a, { status: 'stopped' }); continue; }
    if (d.status !== 'next') { setDelivery(m.id, a, { status: 'queued' }); enqueue(a, m.id); }
  }
  for (const m of ctx.store.all('agentMessages', (x) => !room(x) && Object.values(x.deliveries || {}).some((d) => d.status === 'next'))) nextTurn(m.id);
  if (hooks.recover) { try { hooks.recover(); } catch { /* the listener's problem */ } }
}

/** Answers and messages addressed to an agent that reads them later (Claude, a GrokBot); `mark` = they've been read. */
function answersFor(agentId, { mark = false } = {}) {
  const a = String(agentId).toLowerCase();
  const list = ctx.store.all('agentMessages', (m) => m.deliveries?.[a]?.unseen);
  if (mark) for (const m of list) ctx.store.update('agentMessages', m.id, (x) => ({ deliveries: { ...x.deliveries, [a]: { ...x.deliveries[a], unseen: false, status: 'read' } } }));
  return list.map((m) => { const t = ctx.store.get('agentThreads', m.threadId); return { ...view(m), threadTitle: t?.title || '' }; });
}

/** All at once (everyone answers a message side by side) or take turns (one after another, each seeing the others). */
function setMode(threadId, mode, actor) {
  const t = thread(threadId); const md = mode === 'turns' ? 'turns' : 'all';
  if (t.mode === md) return t;
  ctx.store.update('agentThreads', t.id, { mode: md });
  record({ threadId: t.id, workspaceId: t.workspaceId, from: 'system', to: ['*'], type: 'system', body: md === 'turns' ? `${registry.name(actor)} set the agents to take turns: one answers at a time and each sees the answers before it.` : `${registry.name(actor)} set the agents to answer all at once.` });
  return ctx.store.get('agentThreads', t.id);
}

/**
 * Sum up a conversation: what was decided, open questions, next steps (who does what). Written by the AI in the
 * usual cost order (free first), posted in the thread, and (with save) kept in the notebook.
 */
async function summarize(threadId, { save = false, actor = 'system' } = {}) {
  const t = thread(threadId);
  const msgs = ctx.store.all('agentMessages', (m) => m.threadId === t.id && !['join'].includes(m.type) && !m.summary);
  if (msgs.filter((m) => m.from !== 'system').length < 2) throw new HttpError(400, 'There isn\'t enough said yet to sum up.');
  const ai = require('../integrations/ai');
  const r = await ai.ask({ role: 'operations', maxTokens: 900,
    system: 'You sum up a group chat between a company\'s founders and AI agents. Plain English, short. Use only what was said; never add facts. Sections, each a few short lines: "Decided", "Still open", "Next steps" (each step with who does it). No em dashes.',
    prompt: `Conversation "${t.title}":\n\n${protocol.transcript(msgs.slice(-60), registry.name).slice(-24000)}` });
  const text = String(r.text || '').replace(/\u2014/g, ',').trim();
  if (!text) throw new HttpError(502, 'The summary came back empty. Try again.');
  let noteId = null;
  if (save) { try { noteId = require('../hal/memory').add({ text: `Agent conversation "${t.title}" (${new Date().toISOString().slice(0, 10)}): ${text}`.slice(0, 3000), kind: 'note', source: 'Agent conversation', by: actor, key: `agentthread:${t.id}`, about: t.participants.map(registry.name) })?.id || null; } catch { /* notebook off */ } }
  const msg = record({ threadId: t.id, workspaceId: t.workspaceId, from: 'system', to: ['*'], type: 'system', summary: true, body: text, noteId });
  audit.log(actor, 'agentnet.summary', { threadId: t.id, saved: !!noteId });
  return { text, id: msg.id, saved: !!noteId };
}

module.exports = { hooks, halt, mentions, leave, answersFor, setMode, summarize, lateReply, waitingFor, createThread, join, send, setPaused, setGlobalPause, retry, cancel, decide, threads, messages, inbox, outbox, failed, approvals, status, start, workspaceLabel, workspaceDir };
