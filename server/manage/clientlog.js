'use strict';
/**
 * The client log: one timeline per client of everything that happened with them, in plain words, so the founders
 * can open a client and read the whole history (Dec 20, Ryan: "click a client, we go through their info, we go
 * through their financials ... log everything").
 *
 * Fed from the audit stream (events.bus 'audit'): invoices, payments, messages sent and received, posts published,
 * clips approved or rejected, footage in, contract changes, reports, reminders, notes; plus entries people write
 * themselves ("Called Stringer, happy with the mall series"). Kept in `clientLog`, last 1,500 per client.
 */
const ctx = require('../core/ctx');
const events = require('../core/events');
const { HttpError, now } = require('../core/util');
const STAFF = ['owner', 'contractor'];
const COL = 'clientLog';

const money = (v) => `$${Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const nameOf = (id) => ctx.store.get('clients', id)?.name || null;
/** A person's first name for a user id ("ryan" → "Ryan"), so the log reads like people wrote it. */
function personName(id) {
  if (!id || id === 'system' || id === 'Euclidean') return 'Euclidean';
  const u = ctx.store.get('users', id); if (u?.name) return String(u.name).split(/\s+/)[0];
  if (/^claude/i.test(id)) return 'Claude'; if (/^hal$/i.test(id)) return 'HAL';
  if (/^bot:/i.test(id)) return String(id).slice(4);
  return /^[a-z][a-z0-9_-]*$/.test(id) && !/^u_/.test(id) ? id[0].toUpperCase() + id.slice(1) : id;
}
const STATUS_WORD = { active: 'Active', lead: 'Lead', proposal: 'Proposal', paused: 'Paused', churned: 'Churned', archived: 'Archived' };
/** "Ryan changed what they pay to $3,000 a month", "Ryan set the status to Paused": plain words for a client edit. */
function changeText(who, cid, keys) {
  const c = ctx.store.get('clients', cid) || {}; const out = [];
  if (keys.includes('retainer')) { const r = c.retainer || {}; out.push(`what they pay (${money(r.amount)} ${({ weekly: 'a week', quarterly: 'a quarter', annual: 'a year' })[r.interval] || 'a month'}, billed on day ${r.billingDay || 1}${r.renewalDate ? `, renews ${r.renewalDate}` : ''})`); }
  if (keys.includes('status')) out.push(`the status to ${STATUS_WORD[c.status] || c.status}`);
  if (keys.includes('package')) out.push(c.package ? `the package to "${c.package}"` : 'the package');
  if (keys.includes('name')) out.push(`the name to ${c.name}`);
  if (keys.includes('type')) out.push(`the kind to ${({ political: 'Political', business: 'Business' })[c.type] || 'Creator'}`);
  return out.length ? `${who} changed ${out.join(', ')}` : null;
}

/** Write an entry. kind: money | message | post | clip | footage | contract | note | report | reminder | system */
function add(clientId, { kind = 'system', text, by = 'system', ref = null, at = null, meta = null } = {}) {
  if (!clientId || !text || !ctx.store.get('clients', clientId)) return null;
  const row = ctx.store.insert(COL, { clientId, kind, text: String(text).slice(0, 600), by, ref, meta, at: at || now() });
  const all = ctx.store.all(COL, (x) => x.clientId === clientId);
  if (all.length > 1500) for (const o of all.slice(0, all.length - 1500)) ctx.store.remove(COL, o.id);
  events.publish('clientlog', { clientId, id: row.id }, { coalesceKey: `clientlog:${clientId}` });
  return row;
}

function list(clientId, { limit = 200, kind = null } = {}) {
  return ctx.store.all(COL, (x) => x.clientId === clientId && (!kind || x.kind === kind)).slice(-limit).reverse().map((x) => ({ ...x, byName: personName(x.by) }));
}

/** Audit entries that are about a client become log lines. */
function fromAudit(e) {
  try {
    const d = e.detail || {}; const a = e.action; const who = e.actor && !/^(system|agent|autopilot|scheduler)/.test(e.actor) ? personName(e.actor) : 'Euclidean';
    const cid = d.clientId || (d.invoiceId && ctx.store.get('invoices', d.invoiceId)?.clientId) || null;
    if (!cid) return;
    const line = {
      'invoice.updated': () => { const i = ctx.store.get('invoices', d.invoiceId); return i ? { kind: 'money', text: `Invoice ${i.number} ${i.status === 'paid' ? `paid, ${money(i.amount)}` : i.status === 'sent' ? `sent, ${money(i.amount)} due ${i.dueDate || 'soon'}` : `changed (${i.status}, ${money(i.amount)})`}` } : null; },
      'invoice.deleted': () => ({ kind: 'money', text: 'An invoice was deleted' }),
      'message.sent': () => ({ kind: 'message', text: `Sent a ${d.channel || 'message'} to ${d.to || 'them'}${d.subject ? `: "${d.subject}"` : ''}` }),
      'message.received': () => ({ kind: 'message', text: `${d.from || 'They'} wrote in (${d.channel || 'message'})` }),
      'message.awaiting_approval': () => ({ kind: 'message', text: `A ${d.channel || 'message'} to them is waiting in Approvals` }),
      'post.published': () => ({ kind: 'post', text: `Posted "${d.title || 'a clip'}" on ${[].concat(d.platforms || []).join(', ') || 'social'}` }),
      'post.scheduled': () => ({ kind: 'post', text: `Scheduled "${d.title || 'a clip'}" for ${d.at || d.scheduledAt || 'later'}` }),
      'post.held': () => ({ kind: 'post', text: `"${d.title || 'A post'}" held by the publishing hold` }),
      'clip.approved': () => ({ kind: 'clip', text: `${cap(who)} approved a clip${d.note ? `: "${d.note}"` : ''}` }),
      'clip.rejected': () => ({ kind: 'clip', text: `${cap(who)} rejected a clip${d.note ? `: "${d.note}"` : ''}` }),
      'clip.changes_requested': () => ({ kind: 'clip', text: `${cap(who)} asked for changes on a clip${d.note ? `: "${d.note}"` : ''}` }),
      'clips.discovered': () => ({ kind: 'clip', text: `${d.count || 'New'} clips found in their footage` }),
      'footage.inbox': () => ({ kind: 'footage', text: `New footage from the Drive inbox: ${d.file || ''}` }),
      'footage.uploaded': () => ({ kind: 'footage', text: `Footage uploaded: ${d.name || d.file || ''}` }),
      'footage.removed': () => ({ kind: 'footage', text: 'A footage file was removed' }),
      'client.updated': () => { const t = changeText(cap(who), cid, d.keys || []); return t ? { kind: 'contract', text: t } : null; },
      'client.created': () => ({ kind: 'contract', text: `Client created by ${who}` }),
      'client.archived': () => ({ kind: 'contract', text: `Archived by ${who}` }),
      'client.videoStyle': () => ({ kind: 'system', text: `Video style set to ${d.style}` }),
      'report.drafted': () => ({ kind: 'report', text: 'Weekly report drafted (waiting in Approvals)' }),
      'comms.drafted': () => ({ kind: 'message', text: `${d.template || 'A message'} drafted for them (waiting in Approvals)` }),
      'comms.sent': () => ({ kind: 'message', text: `${d.template || 'A message'} sent automatically` }),
      'reminder.rang': () => null,
    }[a];
    const out = line && line(); if (out) add(cid, { ...out, by: who, ref: d.invoiceId || d.messageId || d.clipId || d.postId || null, at: e.at });
  } catch { /* a log line is never worth breaking anything */ }
}
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

let listening = false;
function start() { if (listening) return; listening = true; events.bus.on('audit', (e) => setImmediate(() => fromAudit(e))); }

function routes(r) {
  start();
  r.get('/api/clients/:id/log', (req, b, p) => { if (!ctx.store.get('clients', p.id)) throw new HttpError(404, 'No such client'); return list(p.id, { limit: Math.min(1000, Number(req.query.limit) || 200), kind: req.query.kind || null }); }, { roles: STAFF });
  // A line the founders write themselves ("Called them, happy with the mall series").
  r.post('/api/clients/:id/log', (req, b, p) => {
    if (!ctx.store.get('clients', p.id)) throw new HttpError(404, 'That client is no longer in Euclidean.');
    if (!String(b.text || '').trim()) throw new HttpError(400, 'Write something.');
    const kind = ['note', 'money', 'message', 'post', 'clip', 'footage', 'contract', 'report', 'reminder'].includes(b.kind) ? b.kind : 'note';
    const row = add(p.id, { kind, text: String(b.text).trim(), by: req.user.id }); return { ...row, byName: personName(row.by) };
  }, { roles: STAFF });
  r.del('/api/clients/:id/log/:lid', (req, b, p) => { const x = ctx.store.get(COL, p.lid); if (x && x.clientId === p.id) ctx.store.remove(COL, x.id); events.publish('clientlog', { clientId: p.id }); return { ok: true }; }, { roles: STAFF });
}

module.exports = { routes, add, list, start, personName };
