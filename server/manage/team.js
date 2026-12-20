'use strict';
/**
 * The founders' Team chat (sidebar "Team"): Ryan and Ben talk to each other inside Euclidean, bounce ideas, hand
 * work to each other and record decisions. A message from the other founder rings the window until it's clicked
 * (notify kind 'team', forUser = everyone but the author). Messages that start "idea:", "handoff:" / "todo:" /
 * "@ben do ...", "decided:" get that kind; "/remind <when> <what>" also puts it on the calendar.
 * Collection `teamMessages` (last 2,000). Other modules post system lines with post({ from: 'system', text }).
 */
const ctx = require('../core/ctx');
const events = require('../core/events');
const audit = require('../core/audit');
const { HttpError, now } = require('../core/util');

const COL = 'teamMessages';
const STAFF = ['owner', 'contractor'];
const KINDS = ['message', 'idea', 'handoff', 'decision', 'system'];
const REACTS = ['👍', '❤️', '✅'];
const actorOf = (req) => req.user?.id || 'unknown';

function people() { return ctx.store.all('users').filter((u) => u.role === 'owner' || u.role === 'contractor').map((u) => ({ id: u.id, name: u.name || u.id, role: u.role })); }
const nameOf = (id) => (id === 'system' ? 'Euclidean' : people().find((u) => u.id === id)?.name || id);
const firstName = (id) => String(nameOf(id)).split(' ')[0];
function others(id) { return people().filter((u) => u.id !== id).map((u) => u.id); }

/** @ryan, @ben, @all in a text → user ids. */
function mentionsIn(text) {
  const out = new Set(); const low = String(text || '').toLowerCase();
  if (/@all\b|@everyone\b/.test(low)) for (const u of people()) out.add(u.id);
  for (const u of people()) { const n = String(u.name || '').toLowerCase(); const first = n.split(' ')[0]; if (new RegExp(`@${u.id}\\b`).test(low) || (first && new RegExp(`@${first}\\b`).test(low))) out.add(u.id); }
  return [...out];
}

/** The typed shortcuts: a kind prefix, "@ben do ..." or "/remind ...". Returns { kind, text, assignee, remind }. */
function readShortcuts(raw, from) {
  let text = String(raw || '').trim(); let kind = null; let assignee = null; let remind = false;
  const m = /^(idea|handoff|hand-off|todo|to-do|decided|decision|note)\s*:\s*/i.exec(text);
  if (m) { const k = m[1].toLowerCase(); kind = k === 'idea' ? 'idea' : k.startsWith('dec') ? 'decision' : k === 'note' ? 'message' : 'handoff'; text = text.slice(m[0].length).trim(); }
  if (/^\/?remind(\s+me)?\b/i.test(text)) { remind = true; text = text.replace(/^\/?remind(\s+me)?\s*/i, '').trim(); }
  if (!kind && /^@\w+\s+(do|can you|could you|please|handle|take)\b/i.test(text)) kind = 'handoff';
  if (kind === 'handoff') { const ms = mentionsIn(text).filter((x) => x !== from); assignee = ms[0] || others(from)[0] || null; }
  return { kind: kind || 'message', text, assignee, remind };
}

const view = (m) => ({ ...m, fromName: m.fromName || nameOf(m.from), text: m.deletedAt ? '' : m.text });
function all() { return ctx.store.all(COL).filter((m) => !m.deletedAt); }
function get(id) { const m = ctx.store.get(COL, id); if (!m || m.deletedAt) throw new HttpError(404, 'That message is gone.'); return m; }

function unreadFor(userId) { if (!userId) return 0; return all().filter((m) => m.from !== userId && m.from !== 'system' && !(m.readBy || []).includes(userId)).length; }

function prune() { const list = ctx.store.all(COL); if (list.length > 2000) for (const m of list.slice(0, list.length - 2000)) ctx.store.remove(COL, m.id); }

/** Post a message. Rings everyone but the author. */
async function post({ from, text, kind, assignee, due, replyTo, eventId, quiet } = {}) {
  const body = String(text || '').trim().slice(0, 4000);
  if (!body) throw new HttpError(400, 'Write something first.');
  const k = KINDS.includes(kind) ? kind : 'message';
  const mentions = mentionsIn(body);
  const m = ctx.store.insert(COL, {
    from: from || 'system', fromName: nameOf(from || 'system'), text: body, kind: k, mentions, readBy: [from].filter(Boolean), reactions: {},
    pinned: k === 'idea', done: false, assignee: k === 'handoff' ? (assignee || others(from)[0] || null) : null, due: due || null, eventId: eventId || null, replyTo: replyTo || null, at: now(),
  });
  prune();
  events.publish('team', { message: view(m) });
  if (!quiet) {
    const who = from === 'system' ? 'Euclidean' : nameOf(from);
    for (const uid of people().map((u) => u.id)) {
      if (uid === from) continue;
      const mentioned = mentions.includes(uid) || (k === 'handoff' && m.assignee === uid);
      const title = k === 'handoff' && m.assignee === uid ? `${who} handed you something` : mentioned ? `${who} mentioned you in Team` : k === 'idea' ? `${who} has an idea` : k === 'decision' ? `${who} recorded a decision` : `${who} in Team`;
      events.publish('notify', { title, body: body.slice(0, 120), kind: 'team', route: '/team', forUser: uid, ring: true });
    }
  }
  return view(m);
}

/** The board: pinned ideas, open hand-offs and recent decisions. */
function board() {
  const list = all();
  return {
    ideas: list.filter((m) => m.pinned && m.kind !== 'handoff').slice(-40).reverse().map(view),
    handoffs: list.filter((m) => m.kind === 'handoff' && !m.done).slice(-60).reverse().map(view),
    done: list.filter((m) => m.kind === 'handoff' && m.done).slice(-10).reverse().map(view),
    decisions: list.filter((m) => m.kind === 'decision').slice(-20).reverse().map(view),
  };
}

function routes(r) {
  r.get('/api/team/people', (req) => ({ me: actorOf(req), people: people() }), { roles: STAFF });
  // Messages, oldest first. since = an ISO time: only newer ones.
  r.get('/api/team/messages', (req) => {
    const since = String(req.query.since || ''); const limit = Math.min(1000, Number(req.query.limit) || 200);
    let list = all(); if (since) list = list.filter((m) => m.at > since);
    return list.slice(-limit).map(view);
  }, { roles: STAFF });
  // A new message. Typed shortcuts are read here; "/remind ..." also makes a calendar event.
  r.post('/api/team/messages', async (req, b) => {
    const from = actorOf(req);
    const s = readShortcuts(b.text, from);
    const kind = KINDS.includes(b.kind) && b.kind !== 'system' ? b.kind : s.kind;
    let eventId = null; let text = s.text;
    if (s.remind) {
      const cal = require('../automation/calendar');
      const made = await cal.quick(text, from);
      const ev = made?.event || made; eventId = ev?.id || null;
      const when = ev ? `${ev.date}${ev.time ? ` ${ev.time}` : ''}` : '';
      text = `Reminder: ${ev?.title || text}${when ? ` (${when})` : ''}`;
    }
    const m = await post({ from, text, kind, assignee: b.assignee || s.assignee, due: b.due || null, replyTo: b.replyTo || null, eventId });
    audit.log(from, 'team.posted', { kind: m.kind, id: m.id });
    return m;
  }, { roles: STAFF });
  // Change a message: your own text, pin, done (hand-offs), a reaction (toggles for you).
  r.patch('/api/team/messages/:id', (req, b, p) => {
    const me = actorOf(req); const m = get(p.id); const patch = {};
    if (b.text !== undefined) { if (m.from !== me) throw new HttpError(403, 'You can only edit your own messages.'); patch.text = String(b.text || '').trim().slice(0, 4000) || m.text; patch.editedAt = now(); patch.mentions = mentionsIn(patch.text); }
    if (b.pinned !== undefined) patch.pinned = !!b.pinned;
    if (b.done !== undefined) { patch.done = !!b.done; patch.doneBy = b.done ? me : null; patch.doneAt = b.done ? now() : null; }
    if (b.due !== undefined) patch.due = b.due || null;
    if (b.assignee !== undefined) patch.assignee = b.assignee || null;
    if (b.react) {
      const e = String(b.react); if (!REACTS.includes(e)) throw new HttpError(400, 'Use 👍, ❤️ or ✅.');
      const reactions = { ...(m.reactions || {}) }; const who = new Set(reactions[e] || []);
      if (who.has(me)) who.delete(me); else who.add(me); reactions[e] = [...who]; if (!reactions[e].length) delete reactions[e]; patch.reactions = reactions;
    }
    const u = ctx.store.update(COL, m.id, patch);
    events.publish('team', { message: view(u), changed: true });
    return view(u);
  }, { roles: STAFF });
  r.del('/api/team/messages/:id', (req, b, p) => {
    const me = actorOf(req); const m = get(p.id);
    if (m.from !== me && req.user?.role !== 'owner') throw new HttpError(403, 'You can only delete your own messages.');
    const u = ctx.store.update(COL, m.id, { deletedAt: now(), pinned: false });
    events.publish('team', { message: { ...view(u), deleted: true }, changed: true });
    return { ok: true };
  }, { roles: STAFF });
  // Everything read, for the person calling.
  r.post('/api/team/read', (req) => {
    const me = actorOf(req); let n = 0;
    for (const m of all()) if (!(m.readBy || []).includes(me)) { ctx.store.update(COL, m.id, { readBy: [...(m.readBy || []), me] }); n++; }
    if (n) events.publish('team', { read: me });
    return { ok: true, read: n };
  }, { roles: STAFF });
  r.get('/api/team/board', () => board(), { roles: STAFF });
  // Put a message on the calendar (date + time), or read it as "/remind ..." when it's typed that way.
  r.post('/api/team/messages/:id/calendar', async (req, b, p) => {
    const me = actorOf(req); const m = get(p.id); const cal = require('../automation/calendar');
    let ev;
    if (/^\/?remind\b/i.test(m.text)) { const made = await cal.quick(m.text.replace(/^\/?remind(\s+me)?\s*/i, ''), me); ev = made?.event || made; }
    else {
      if (!b.date) throw new HttpError(400, 'Pick a date.');
      ev = await cal.create({ title: String(b.title || m.text).split('\n')[0].slice(0, 120), date: b.date, time: b.time || '', notes: `From the Team chat (${m.fromName || nameOf(m.from)}):\n${m.text}` }, me);
    }
    const u = ctx.store.update(COL, m.id, { eventId: ev?.id || null, due: ev?.date || m.due || null });
    events.publish('team', { message: view(u), changed: true });
    return { ok: true, event: ev, message: view(u) };
  }, { roles: STAFF });
}

module.exports = { routes, unreadFor, post, board, people, mentionsIn, readShortcuts, KINDS, REACTS };
