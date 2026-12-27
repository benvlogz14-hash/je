'use strict';
/**
 * Client communication, automated but never unsupervised (Dec 20, Ryan: "automate communication with our clients").
 *
 * Templates (editable on the Automations page → Client messages) with {{placeholders}} filled from the client, the
 * invoice or the week's numbers. Each has a trigger and a channel:
 *   welcome          a client becomes active                      email
 *   footage_request  an active client has had no new footage for N days (default 7)   text, else email
 *   review_ready     clips are waiting for the client's review (their approval mode)  text, else email
 *   invoice_sent     an invoice is marked sent                   email
 *   invoice_due      an invoice is due in 3 days                 email
 *   invoice_overdue  an invoice is N days past due (default 3, again every 7)  email
 *   renewal          the contract renews in 14 days              email
 *   check_in         every N weeks with no message either way (default 3)     text, else email
 * Every message goes through messaging.createOutbound as an automatic draft, so it waits in Approvals (Drafts only is
 * on by default); a template switched to "send by itself" sends after the usual checks (opt-outs, quiet hours, caps,
 * Test mode) when Drafts only is off. Nothing is ever sent to a client who has no contact. Each send or draft is
 * logged on the client and remembered (`client._comms[template]`) so nothing repeats.
 */
const ctx = require('../core/ctx');
const audit = require('../core/audit');
const events = require('../core/events');
const { HttpError, now } = require('../core/util');
const OWNER = ['owner'];
const STAFF = ['owner', 'contractor'];

const TEMPLATES = {
  welcome: { name: 'Welcome', when: 'When a client becomes active', channel: 'email', on: true, auto: false, subject: 'Welcome aboard, {{first}}', body: "Hi {{first}},\n\nWe're set up and ready to go. Here's how it works from here: you keep filming, drop new footage in your shared folder (or we'll pull your newest upload from the channel), and your shorts come back the same day on one review page. Nothing posts without your yes.\n\nIf anything's unclear, just reply to this email or text {{ourPhone}}.\n\n{{signature}}" },
  footage_request: { name: 'Footage request', when: 'No new footage for {{days}} days', days: 7, channel: 'sms', on: true, auto: false, subject: 'New footage?', body: "Hey {{first}}, we're running low on footage for {{client}}. Anything new you can drop in the folder this week? Even raw phone clips work. Thanks!" },
  review_ready: { name: 'Clips ready for review', when: 'Clips are waiting for their review', channel: 'sms', on: true, auto: false, subject: 'Your clips are ready', body: 'Hey {{first}}, {{count}} new clips are ready for you to review: {{reviewLink}}. Reply "approve all" or tell us what to change.' },
  invoice_sent: { name: 'Invoice sent', when: 'An invoice is marked sent', channel: 'email', on: true, auto: false, subject: 'Invoice {{number}} for {{period}}', body: 'Hi {{first}},\n\nInvoice {{number}} for {{period}} is attached below: {{amount}}, due {{due}}.\n\nThanks as always,\n{{signature}}' },
  invoice_due: { name: 'Invoice due soon', when: '3 days before an invoice is due', channel: 'email', on: false, auto: false, subject: 'Quick reminder: invoice {{number}} is due {{due}}', body: 'Hi {{first}},\n\nA quick reminder that invoice {{number}} ({{amount}}) is due on {{due}}. If it\'s already on its way, ignore this.\n\n{{signature}}' },
  invoice_overdue: { name: 'Invoice overdue', when: '{{days}} days past due, then every 7 days', days: 3, channel: 'email', on: true, auto: false, subject: 'Invoice {{number}} is past due', body: 'Hi {{first}},\n\nInvoice {{number}} for {{period}} ({{amount}}) was due on {{due}} and we haven\'t seen it come in yet. Could you take a look when you get a minute? If there\'s a problem with it, just reply and we\'ll sort it out.\n\nThanks,\n{{signature}}' },
  renewal: { name: 'Renewal coming up', when: '14 days before the contract renews', channel: 'email', on: true, auto: false, subject: 'Your plan renews on {{renewal}}', body: "Hi {{first}},\n\nYour plan with us renews on {{renewal}}. Here's what the last stretch looked like: {{posts30}} videos posted in the last 30 days.\n\nWant to keep going as is, change anything, or talk it through? Reply here or grab 20 minutes with us.\n\n{{signature}}" },
  check_in: { name: 'Check-in', when: 'Every {{weeks}} weeks with no message either way', weeks: 3, channel: 'sms', on: false, auto: false, subject: 'Checking in', body: "Hey {{first}}, quick check-in from Euclidean. Anything you'd like more of, less of, or different in the videos? Always happy to adjust." },
};

function settings() { const saved = ctx.setting('comms.templates', {}) || {}; const out = {}; for (const [k, t] of Object.entries(TEMPLATES)) { const x = { ...t, ...(saved[k] || {}), id: k }; out[k] = { ...x, custom: x.subject !== t.subject || x.body !== t.body }; } return out; }
function first(name) { return String(name || '').trim().split(/\s+/)[0] || 'there'; }
const money = (v) => `$${Number(v || 0).toLocaleString('en-US')}`;

function fill(text, vars) {
  let out = String(text || '').replace(/\{\{(\w+)\}\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
  // A fill-in with nothing behind it (no phone number set yet) mustn't leave "or text ." in a client's message.
  if (!vars.ourPhone) out = out.replace(/\s+or\s+(?:text|call)(?:\s+us)?(?:\s+at)?\s*([.!?])/gi, '$1');
  return out.replace(/[ \t]+\n/g, '\n').replace(/\s+$/, '');
}
function contactFor(client) {
  const s = ctx.store; const c = (client.primaryContactId && s.get('contacts', client.primaryContactId)) || s.all('contacts', (x) => x.clientId === client.id)[0];
  return c || null;
}
function vars(client, extra = {}) {
  const contact = contactFor(client); const ag = ctx.setting('agency', {}) || {};
  const d30 = new Date(Date.now() - 30 * 864e5).toISOString();
  // Emails get the mailbox signature added when they're sent (messaging.signature), so the template's {{signature}} is only a name when none is set.
  const sig = ctx.setting('messaging.signature', '') ? '' : (ag.name || 'Euclidean Media');
  return { client: client.name, first: first(contact?.name || client.name), contact: contact?.name || '', ourPhone: ag.phone || ctx.setting('twilio.number', '') || '', signature: sig, renewal: client.retainer?.renewalDate || '', retainer: money(require('../automation/finance').monthly(client.retainer)),
    posts30: ctx.store.all('posts', (p) => p.clientId === client.id && p.status === 'published' && String(p.publishedAt || '') >= d30).length, reviewLink: (() => { try { return require('../automation/pipeline').portalUrl(client); } catch { return ''; } })(), ...extra };
}

/** Text or email for this template and contact: the template's choice when they have it, else the other; never one they opted out of. */
function channelFor(t, contact) {
  const can = (ch) => (ch === 'sms' ? contact?.phones?.length : contact?.emails?.length) && !contact?.optedOut?.[ch];
  const order = t.channel === 'sms' ? ['sms', 'email'] : ['email', 'sms'];
  return order.find(can) || null;
}
/** Skips are logged once a day per client and template (the tick looks every 10 minutes). */
function noteSkip(client, key, reason) {
  const day = now().slice(0, 10); if ((client._commsSkip || {})[key] === day) return;
  ctx.store.update('clients', client.id, (c) => ({ _commsSkip: { ...(c._commsSkip || {}), [key]: day } }));
  audit.log('system', 'comms.skipped', { clientId: client.id, template: key, reason });
}

/** Draft (or send, when the template says so and Drafts only is off) one template to a client. */
function send(client, key, extra = {}, { actor = 'system', force = false } = {}) {
  const t = settings()[key]; if (!t) throw new HttpError(400, 'No such template');
  if (!t.on && !force) return { skipped: 'off' };
  const contact = contactFor(client); if (!contact) { noteSkip(client, key, 'no contact'); return { skipped: 'no contact' }; }
  const v = vars(client, extra);
  const channel = channelFor(t, contact);
  if (!channel) { noteSkip(client, key, 'no phone or email they can be reached on'); return { skipped: `${contact.name} has no phone number or email address they can be reached on` }; }
  const messaging = require('../automation/messaging');
  // Written by the app, so it's a draft in Approvals unless the template is switched to send by itself (and Drafts only is off).
  const msg = messaging.createOutbound({ contactId: contact.id, channel, subject: fill(t.subject, v), body: fill(t.body, v), aiGenerated: !t.auto, agent: null, category: `comms:${key}`, actor: t.auto ? 'autopilot' : 'system', skipApproval: !!t.auto, approvalNote: `${t.name}: ${t.when.replace('{{days}}', t.days || '').replace('{{weeks}}', t.weeks || '')}. Approve to send, or change it first.` });
  const draft = msg.status === 'pending_approval';
  // Per invoice too (`refs`), so two overdue invoices don't keep replacing each other's "last sent" and drafting again every tick.
  const ref = extra.invoiceId || null;
  ctx.store.update('clients', client.id, (c) => { const prev = (c._comms || {})[key] || {}; return { _comms: { ...(c._comms || {}), [key]: { at: now(), messageId: msg.id, ref, refs: ref ? { ...(prev.ref && !prev.refs ? { [prev.ref]: prev.at } : {}), ...(prev.refs || {}), [ref]: now() } : (prev.refs || undefined) } } }; }); // an older record kept only one ref: carried over so it isn't drafted again
  audit.log(t.auto && !draft ? 'autopilot' : actor, draft ? 'comms.drafted' : 'comms.sent', { clientId: client.id, template: t.name, messageId: msg.id, channel });
  return { ok: true, draft, messageId: msg.id, channel };
}

const lastFor = (c, key, ref = null) => { const x = (c._comms || {})[key]; if (!x) return null; if (ref == null) return x.at; return x.refs?.[ref] || (x.ref === ref ? x.at : null); };
const daysSince = (iso) => (iso ? (Date.now() - new Date(iso)) / 864e5 : Infinity);

/** The scheduler's minute: look for things to say (at most once a day per client and template). */
function tick() {
  if (!ctx.store || ctx.setting('automation.paused', false) === true || ctx.setting('comms.on', true) === false) return;
  const t = settings(); const today = new Date().toISOString().slice(0, 10);
  for (const c of ctx.store.all('clients', (x) => x.status === 'active')) {
    try {
      if (t.invoice_overdue.on || t.invoice_due.on) for (const i of ctx.store.all('invoices', (x) => x.clientId === c.id && x.status === 'sent' && x.dueDate)) {
        const late = Math.floor((Date.now() - new Date(`${i.dueDate}T12:00`)) / 864e5);
        const ev = { invoiceId: i.id, number: i.number, period: i.period, amount: money(i.amount), due: i.dueDate, days: late };
        if (t.invoice_overdue.on && late >= Number(t.invoice_overdue.days || 3) && daysSince(lastFor(c, 'invoice_overdue', i.id)) >= 7) send(c, 'invoice_overdue', ev);
        else if (t.invoice_due.on && late >= -3 && late < 0 && !lastFor(c, 'invoice_due', i.id)) send(c, 'invoice_due', ev);
      }
      if (t.footage_request.on && daysSince(lastFor(c, 'footage_request')) >= Number(t.footage_request.days || 7)) {
        const newest = ctx.store.all('assets', (a) => a.clientId === c.id).map((a) => a.createdAt || '').sort().pop();
        if (newest && daysSince(newest) >= Number(t.footage_request.days || 7) && !ctx.store.find('assets', (a) => a.clientId === c.id && ['waiting', 'ready', 'importing', 'transcribing', 'analyzing'].includes(a.status))) send(c, 'footage_request');
      }
      if (t.renewal.on && c.retainer?.renewalDate) { const d = Math.round((new Date(`${c.retainer.renewalDate}T12:00`) - Date.now()) / 864e5); if (d >= 0 && d <= 14 && daysSince(lastFor(c, 'renewal')) > 30) send(c, 'renewal'); }
      // Welcome: a client added as active (the New client form) or switched to active in the last 3 days, once they have a contact.
      if (t.welcome.on && !lastFor(c, 'welcome') && daysSince(c._activeAt || c.createdAt) <= 3 && contactFor(c)) send(c, 'welcome');
      if (t.check_in.on) {
        const lastMsg = ctx.store.all('messages', (m) => m.clientId === c.id && m.direction !== 'internal').map((m) => m.sentAt || m.createdAt || '').sort().pop();
        if (daysSince(lastMsg || c.createdAt) >= Number(t.check_in.weeks || 3) * 7 && daysSince(lastFor(c, 'check_in')) >= Number(t.check_in.weeks || 3) * 7) send(c, 'check_in');
      }
      if (t.review_ready.on && c.approval?.mode === 'founder+client') {
        const n = ctx.store.all('clips', (x) => x.clientId === c.id && x.status === 'review' && x.clientReview).length;
        if (n && daysSince(lastFor(c, 'review_ready')) >= 1) send(c, 'review_ready', { count: n });
      }
      void today;
    } catch (e) { audit.log('system', 'comms.error', { clientId: c.id, error: e.message }, 'warn'); }
  }
}

/** Called from the audit stream for one-off triggers: invoice marked sent, client made active. */
function fromAudit(e) {
  try {
    const d = e.detail || {};
    // When they became active, so the tick can still welcome them once a contact is added (within 3 days).
    if (e.action === 'client.updated' && (d.keys || []).includes('status')) { const c = ctx.store.get('clients', d.clientId); if (c && c.status === 'active' && !c._activeAt) ctx.store.update('clients', c.id, { _activeAt: now() }); }
    // The master switch (Automations → Client messages) and Pause all stop these too, like the timed ones.
    if (ctx.setting('comms.on', true) === false || ctx.setting('automation.paused', false) === true) return;
    const t = settings();
    if (e.action === 'invoice.updated' && d.status === 'sent' && t.invoice_sent.on) { const i = ctx.store.get('invoices', d.invoiceId); const c = i && ctx.store.get('clients', i.clientId); if (c && !lastFor(c, 'invoice_sent', i.id)) send(c, 'invoice_sent', { invoiceId: i.id, number: i.number, period: i.period, amount: money(i.amount), due: i.dueDate || 'on receipt' }); }
    if (e.action === 'client.updated' && (d.keys || []).includes('status') && t.welcome.on) { const c = ctx.store.get('clients', d.clientId); if (c && c.status === 'active' && !lastFor(c, 'welcome')) send(c, 'welcome'); }
  } catch { /* never breaks anything */ }
}
let listening = false;
function start() { if (listening) return; listening = true; events.bus.on('audit', (x) => setImmediate(() => fromAudit(x))); }

function routes(r) {
  start();
  r.get('/api/comms/templates', () => ({ on: ctx.setting('comms.on', true) !== false, draftsOnly: (() => { try { return require('../automation/messaging').draftsOnly(); } catch { return true; } })(), templates: Object.values(settings()), placeholders: ['client', 'first', 'contact', 'ourPhone', 'signature', 'renewal', 'retainer', 'posts30', 'reviewLink', 'number', 'period', 'amount', 'due', 'count'] }), { roles: OWNER });
  r.patch('/api/comms/templates/:id', (req, b, p) => { if (!TEMPLATES[p.id]) throw new HttpError(404, 'No such template');
    // "Put back the original words": the saved subject and message go, so the built-in ones show again (switches stay).
    if (b.reset) { const saved = ctx.store.settings.comms?.templates?.[p.id]; if (saved) { delete saved.subject; delete saved.body; ctx.store.touch(); } audit.log(req.user.id, 'comms.template', { template: p.id, reset: true }); events.publish('settings', {}); return settings()[p.id]; }
    const patch = {}; for (const k of ['on', 'auto', 'channel', 'subject', 'body', 'days', 'weeks']) if (b[k] !== undefined) patch[k] = k === 'on' || k === 'auto' ? !!b[k] : k === 'days' || k === 'weeks' ? Math.max(1, Number(b[k]) || 1) : String(b[k]).slice(0, 4000); ctx.store.setSettings({ comms: { templates: { [p.id]: patch } } }); audit.log(req.user.id, 'comms.template', { template: p.id, keys: Object.keys(patch) }); events.publish('settings', {}); return settings()[p.id]; }, { roles: OWNER });
  r.post('/api/comms/on', (req, b) => { ctx.store.setSettings({ comms: { on: b.on !== false } }); events.publish('settings', {}); return { on: b.on !== false }; }, { roles: OWNER });
  // Preview a template for a client, or send it now (drafts first, by the template's own switch).
  r.post('/api/clients/:id/comms/:template', (req, b, p) => { const c = ctx.store.get('clients', p.id); if (!c) throw new HttpError(404, 'No such client'); const t = settings()[p.template]; if (!t) throw new HttpError(404, 'No such template'); const invVars = () => { if (!p.template.startsWith('invoice') || (b.vars && b.vars.number)) return b.vars || {}; const i = ctx.store.all('invoices', (x) => x.clientId === c.id && x.status !== 'void').sort((a, z) => String(z.period || '').localeCompare(String(a.period || '')))[0]; return i ? { invoiceId: i.id, number: i.number, period: i.period, amount: money(i.amount), due: i.dueDate || 'on receipt', ...(b.vars || {}) } : (b.vars || {}); };
    if (b.preview) { const v = vars(c, invVars()); const who = contactFor(c); const ch = who ? channelFor(t, who) : null; return { subject: fill(t.subject, v), body: fill(t.body, v), to: who?.name || null, channel: ch, address: ch === 'sms' ? who.phones[0] : ch === 'email' ? who.emails[0] : null, note: !who ? `${c.name} has no contact yet. Add one on their client page before this can be written for them.` : !ch ? `${who.name} has no phone number or email address they can be reached on.` : ch !== t.channel ? `${who.name} has no ${t.channel === 'sms' ? 'mobile number' : 'email address'}, so this would go by ${ch === 'sms' ? 'text' : 'email'}.` : /\{\{ourPhone\}\}/.test(`${t.subject} ${t.body}`) && !v.ourPhone ? 'Your own phone number isn\'t set yet, so {{ourPhone}} comes out empty. It fills in once Twilio is connected (Settings → Connections), or take it out of the message.' : null }; } const r0 = send(c, p.template, invVars(), { actor: req.user.id, force: true }); if (r0.skipped) throw new HttpError(400, r0.skipped === 'no contact' ? `${c.name} has no contact to write to. Add one on their page.` : `Can't send: ${r0.skipped}`); return { ...r0, message: r0.draft ? 'Drafted. It waits in Approvals.' : 'Sent.' }; }, { roles: OWNER });
  // Draft a polite overdue reminder for one invoice.
  r.post('/api/invoices/:id/remind', (req, b, p) => { const i = ctx.store.get('invoices', p.id); if (!i) throw new HttpError(404, 'No such invoice'); const c = ctx.store.get('clients', i.clientId); const late = i.dueDate ? Math.max(0, Math.floor((Date.now() - new Date(`${i.dueDate}T12:00`)) / 864e5)) : 0; const r0 = send(c, late > 0 ? 'invoice_overdue' : 'invoice_due', { invoiceId: i.id, number: i.number, period: i.period, amount: money(i.amount), due: i.dueDate || 'on receipt', days: late }, { actor: req.user.id, force: true }); if (r0.skipped) throw new HttpError(400, r0.skipped === 'no contact' ? `${c?.name || 'This client'} has no contact to write to.` : `Can't send: ${r0.skipped}`); return { ...r0, message: r0.draft ? 'Reminder drafted. It waits in Approvals.' : 'Reminder sent.' }; }, { roles: OWNER });
  r.post('/api/contacts/:id/conversation', (req, b, p) => { const c = ctx.store.get('contacts', p.id); if (!c) throw new HttpError(404, 'No such contact'); return require('../automation/messaging').ensureConversation(c); }, { roles: STAFF });
}

module.exports = { routes, tick, send, settings, TEMPLATES, fill, vars, start };
