'use strict';
/**
 * Reminders that ring (Dec 20, Ryan: "an interactive calendar ... with notifications that actually ring out loud").
 *
 * A reminder is a calendar event (opsEvents) with `remind` = minutes before its start to ring (0 = at the time;
 * null = never) and, for a to-do with a time rather than a meeting, `kind: 'reminder'`. Every minute `tick()` finds
 * the ones whose ring time has come and sends a ringing notification (kind 'reminders': the window keeps chiming
 * until it's clicked, the desktop app shows a system notification too); `for` says whose windows ring ('all' or user
 * ids). Snooze puts it back for N minutes; Done ticks it off. Overdue reminders (past, not done) are listed until
 * they're done or removed. Also "remind me ..." typed anywhere the calendar's quick box is (calendar.quick), the Team
 * chat's /remind, and HAL.
 */
const ctx = require('../core/ctx');
const events = require('../core/events');
const audit = require('../core/audit');
const { HttpError } = require('../core/util');
const STAFF = ['owner', 'contractor'];

const pad = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const cal = () => require('../automation/calendar');

/** When this event rings, as a Date (null = never). All-day reminders ring at `reminders.dayAt` (9:00). */
function ringAt(e) {
  if (e.remind === null || e.remind === undefined || e.done || e.deletedAt || e.readOnly) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(e.date || ''))) return null;
  if (e.snoozedUntil) return new Date(e.snoozedUntil);
  const time = cal().normTime(e.time) || (e.kind === 'reminder' ? ctx.setting('reminders.dayAt', '09:00') : null);
  if (!time) return null;
  const d = new Date(`${e.date}T${time}:00`); if (isNaN(d)) return null;
  return new Date(d.getTime() - Number(e.remind || 0) * 60000);
}
const startOf = (e) => { const t = cal().normTime(e.time) || (e.kind === 'reminder' ? ctx.setting('reminders.dayAt', '09:00') : '00:00'); return new Date(`${e.date}T${t}:00`); };

/** Ring everything whose time has come (called every minute, paused or not: a reminder is not automation). */
function tick() {
  if (!ctx.store) return;
  const now = Date.now();
  for (const e of ctx.store.all('opsEvents')) {
    const at = ringAt(e); if (!at) continue;
    if (e.remindedAt && !e.snoozedUntil) continue;
    if (e.snoozedUntil && e.remindedAt && new Date(e.remindedAt) > new Date(e.snoozedUntil)) continue;
    // Up to 20 minutes late (the app was closed): still ring. Older than that: just listed as overdue.
    if (at.getTime() > now || now - at.getTime() > 20 * 60000) continue;
    ring(e);
  }
}

function ring(e) {
  const s = cal().shape(e);
  const when = s.allDay ? 'today' : `at ${hm12(s.time)}`;
  const who = e.for === 'all' || !e.for ? [null] : [].concat(e.for);
  for (const u of who) {
    events.publish('notify', { title: e.kind === 'reminder' ? `Reminder: ${s.title}` : `${s.title} ${s.remind ? `in ${s.remind} min` : 'now'}`, body: `${when}${s.location ? ` · ${s.location}` : ''}${s.notes ? ` · ${String(s.notes).slice(0, 100)}` : ''}`, kind: 'reminders', ring: true, route: `/calendar?day=${s.date}&event=${e.id}`, forUser: u || undefined, eventId: e.id });
  }
  ctx.store.update('opsEvents', e.id, { remindedAt: new Date().toISOString(), snoozedUntil: null });
  events.publish('calendar', { id: e.id });
  audit.log('system', 'reminder.rang', { title: s.title, date: s.date, time: s.time });
}
function hm12(t) { const [h, m] = String(t).split(':').map(Number); const ap = h >= 12 ? 'pm' : 'am'; return `${h % 12 || 12}:${pad(m)} ${ap}`; }

/** Upcoming (next N days) and overdue reminders, the way Home and the Calendar's list show them. */
function list({ days = 7, userId = null } = {}) {
  const t0 = today(); const d = new Date(); d.setDate(d.getDate() + days); const t1 = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const now = Date.now(); const out = [];
  for (const e of ctx.store.all('opsEvents')) {
    if (e.deletedAt || e.remind === null || e.remind === undefined) continue;
    if (e.for && e.for !== 'all' && userId && ![].concat(e.for).includes(userId)) continue;
    const s = cal().shape(e); if (!s.date) continue;
    // Only a to-do (kind reminder) stays "overdue" until it's ticked off; a meeting that rang and went by is just over
    // (every timed event rings 15 minutes before by default, so counting those made Home's "due" number grow forever).
    const overdue = !s.done && e.kind === 'reminder' && startOf(e).getTime() < now;
    if (s.done && s.date < t0) continue;
    if (!overdue && (s.date < t0 || s.date > t1)) continue;
    out.push({ ...s, overdue, ringAt: ringAt(e)?.toISOString() || null });
  }
  return out.sort((a, b) => (a.overdue === b.overdue ? `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`) : a.overdue ? -1 : 1));
}
function dueCount(userId = null) { const t0 = today(); return list({ days: 0, userId }).filter((x) => !x.done && (x.overdue || x.date === t0)).length; }

async function snooze(id, minutes, actor) {
  const e = ctx.store.get('opsEvents', id); if (!e) throw new HttpError(404, 'That reminder is gone.');
  const until = new Date(Date.now() + Math.max(1, Math.min(7 * 24 * 60, Number(minutes) || 10)) * 60000).toISOString();
  ctx.store.update('opsEvents', id, { snoozedUntil: until, remindedAt: null, done: false });
  events.publish('calendar', { id }); audit.log(actor, 'reminder.snoozed', { title: e.title, minutes });
  return cal().shape(ctx.store.get('opsEvents', id));
}
async function done(id, on, actor) {
  const e = ctx.store.get('opsEvents', id); if (!e) throw new HttpError(404, 'That reminder is gone.');
  ctx.store.update('opsEvents', id, { done: !!on, snoozedUntil: null });
  events.publish('calendar', { id }); audit.log(actor, on ? 'reminder.done' : 'reminder.reopened', { title: e.title });
  return cal().shape(ctx.store.get('opsEvents', id));
}
/** A reminder from plain words ("tomorrow 9am call Stringer") or fields; for = who it rings for. */
async function create(b, actor) {
  if (b.text && !b.date) return cal().quick(`remind me ${String(b.text).replace(/^\s*remind(?:er)?\s*(?:me)?\s*:?\s*(?:to\s+)?/i, '')}`, actor, { for: b.for || 'all', clientId: b.clientId || null });
  return cal().create({ ...b, kind: 'reminder', remind: b.remind ?? 0, for: b.for || 'all' }, actor);
}

function routes(r) {
  r.get('/api/reminders', (req) => ({ items: list({ days: Number(req.query.days) || 7, userId: req.query.mine === '1' ? req.user.id : null }), due: dueCount(), dayAt: ctx.setting('reminders.dayAt', '09:00') }), { roles: STAFF });
  // Make a reminder: { text } in plain words, or { title, date, time, remind, for, notes, clientId }.
  r.post('/api/reminders', (req, b) => create(b, req.user.id), { roles: STAFF });
  r.post('/api/reminders/:id/snooze', (req, b, p) => snooze(p.id, b.minutes, req.user.id), { roles: STAFF });
  r.post('/api/reminders/:id/done', (req, b, p) => done(p.id, b.done !== false, req.user.id), { roles: STAFF });
  // Test a ring on this window right now.
  r.post('/api/reminders/test', (req) => { events.publish('notify', { title: 'This is what a reminder sounds like', body: 'Click this to stop it. Choose which kinds ring on the Notifications page.', kind: 'reminders', ring: true, forUser: req.user.id }); return { ok: true }; }, { roles: STAFF });
}

module.exports = { routes, tick, list, dueCount, snooze, done, create, ringAt };
