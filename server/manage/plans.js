'use strict';
/**
 * Plans that change over time, and where the money is heading (Dec 20, Ryan: "Oliver's gonna be 2,500, he's gonna
 * expand to 4,500 over 3 months, we want that noted"; "we want ARR in the finances and everything").
 *
 * A client's plan is `retainer.plan`: [{ id, from: 'YYYY-MM', amount, note, applied }], each the monthly amount from
 * that month on. "Plan an expansion" writes the steps (even steps rounded to $50, or one jump). On the 1st of each
 * month (checked every minute, once a day) a step whose month has come is applied: `retainer.amount` takes its amount,
 * the client's log says so and a notification goes out, so invoices and the rest of Finance follow by themselves.
 * The forecast is recurring revenue month by month from now, with every plan in it: MRR, ARR (MRR × 12) and how much
 * of the growth is already agreed.
 */
const ctx = require('../core/ctx');
const events = require('../core/events');
const audit = require('../core/audit');
const finance = require('../automation/finance');
const { HttpError, id: makeId } = require('../core/util');
const OWNER = ['owner'];

const pad = (n) => String(n).padStart(2, '0');
const ym = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const thisMonth = () => ym(new Date());
const addMonths = (m, n) => { const [y, mo] = m.split('-').map(Number); return ym(new Date(y, mo - 1 + n, 1)); };
// "Mar 2027", never "Mar 27" (that reads as the 27th of March).
const label = (m) => new Date(`${m}-01T12:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
const okMonth = (m) => /^\d{4}-\d{2}$/.test(String(m || ''));
const round = (v) => Math.round(v * 100) / 100;
const money = (v) => `$${Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

function steps(c) { return (c.retainer?.plan || []).slice().sort((a, b) => String(a.from).localeCompare(String(b.from))); }
function save(c, plan, actor, what) {
  ctx.store.update('clients', c.id, (x) => ({ retainer: { ...(x.retainer || {}), plan } }));
  audit.log(actor, 'client.plan', { clientId: c.id, what });
  try { require('./clientlog').add(c.id, { kind: 'contract', text: what, by: actor }); } catch { /* fine */ }
  events.publish('clients', { id: c.id });
}

/** A client's plan as the page shows it: now, each step, where it ends, the ARR now and at the end. */
function view(c) {
  const st = steps(c); const now = thisMonth(); const cur = finance.monthly(c.retainer, now);
  const future = st.filter((x) => x.from > now); const end = future.length ? future[future.length - 1] : null;
  return { clientId: c.id, name: c.name, now: round(cur), arr: round(cur * 12), steps: st.map((x) => ({ ...x, label: label(x.from), past: x.from <= now })), endsAt: end ? { month: end.from, label: label(end.from), amount: end.amount, arr: round(Number(end.amount) * 12) } : null, growth: end ? round(Number(end.amount) - cur) : 0 };
}

function addStep(c, { from, amount, note }, actor) {
  if (!okMonth(from)) throw new HttpError(400, 'Pick the month it starts.');
  if (amount === undefined || amount === null || String(amount).replace(/[^\d.]/g, '') === '') throw new HttpError(400, 'Type what they pay a month from then.');
  const a = Number(String(amount).replace(/[^\d.]/g, '')); if (!(a >= 0)) throw new HttpError(400, 'Type the monthly amount.');
  const plan = steps(c).filter((x) => x.from !== from); plan.push({ id: makeId('ps_'), from, amount: round(a), note: String(note || '').slice(0, 200), applied: false });
  save(c, plan, actor, `Plan: ${money(a)} a month from ${label(from)}${note ? ` (${note})` : ''}`);
  if (from <= thisMonth()) applyClient(ctx.store.get('clients', c.id), actor);
  return view(ctx.store.get('clients', c.id));
}
function removeStep(c, stepId, actor) {
  const st = steps(c).find((x) => x.id === stepId); if (!st) return view(c);
  const rest = steps(c).filter((x) => x.id !== stepId);
  save(c, rest, actor, `Plan step removed: ${money(st.amount)} from ${label(st.from)}`);
  // A step that had already started: what they pay now goes back to the step before it.
  const now = thisMonth();
  if (st.from <= now && rest.some((x) => x.from <= now)) ctx.store.update('clients', c.id, (x) => ({ retainer: { ...(x.retainer || {}), amount: finance.amountAt({ ...(x.retainer || {}), plan: rest }, now) } }));
  else if (st.from <= now && st.was !== undefined && st.was !== null) ctx.store.update('clients', c.id, (x) => ({ retainer: { ...(x.retainer || {}), amount: Number(st.was) || 0 } }));
  return view(ctx.store.get('clients', c.id));
}
/** "From what they pay now to $X over N months": even steps (rounded to $50, the last exactly $X) or one jump. */
function expand(c, { to, months = 3, start = null, mode = 'even', note = '', by, times, every = 1 }, actor) {
  if (mode === 'add') {
    // A raise of the same size each time: +$500, +$500, +$500 (every N months, M times).
    const step = Number(String(by).replace(/[^\d.-]/g, '')); if (!step) throw new HttpError(400, 'Type how much to add each time.');
    const n = Math.max(1, Math.min(24, Number(times) || 3)); const gap = Math.max(1, Math.min(12, Number(every) || 1));
    const first = okMonth(start) ? start : addMonths(thisMonth(), 1);
    const base = finance.monthly(c.retainer, addMonths(first, -1));
    const plan = steps(c).filter((x) => x.from < first);
    for (let i = 1; i <= n; i++) plan.push({ id: makeId('ps_'), from: addMonths(first, (i - 1) * gap), amount: round(base + step * i), note: i === n ? note : '', applied: false });
    save(c, plan, actor, `Plan a raise: ${step > 0 ? '+' : ''}${money(step)} ${gap > 1 ? `every ${gap} months` : 'a month'}, ${n} time${n > 1 ? 's' : ''}, from ${label(first)} (${money(base)} → ${money(base + step * n)})${note ? ` (${note})` : ''}`);
    return view(ctx.store.get('clients', c.id));
  }
  const target = Number(String(to).replace(/[^\d.]/g, '')); if (!(target > 0)) throw new HttpError(400, 'Type what they will pay at the end.');
  const n = Math.max(1, Math.min(24, Number(months) || 3)); const first = okMonth(start) ? start : addMonths(thisMonth(), 1);
  const base = finance.monthly(c.retainer, addMonths(first, -1));
  const plan = steps(c).filter((x) => x.from < first);
  if (mode === 'jump') plan.push({ id: makeId('ps_'), from: addMonths(first, n - 1), amount: round(target), note, applied: false });
  else for (let i = 1; i <= n; i++) { const raw = base + ((target - base) * i) / n; plan.push({ id: makeId('ps_'), from: addMonths(first, i - 1), amount: i === n ? round(target) : Math.round(raw / 50) * 50, note: i === n ? note : '', applied: false }); }
  save(c, plan, actor, `Plan an expansion: ${money(base)} → ${money(target)} a month over ${n} month${n > 1 ? 's' : ''}, from ${label(first)}${note ? ` (${note})` : ''}`);
  return view(ctx.store.get('clients', c.id));
}

/**
 * What they pay was changed by hand (the Clients list, Edit details, Money tab). A plan step that already started
 * would otherwise keep winning in the forecast and the money board (they read the plan month by month), so the new
 * amount becomes this month's step. Future steps stay as planned.
 */
function followPay(clientId, amount) {
  const c = ctx.store.get('clients', clientId); if (!c) return false;
  const now = thisMonth(); const plan = steps(c); const a = round(Number(amount) || 0);
  if (!plan.some((x) => x.from <= now)) return false;
  if (finance.amountAt({ ...(c.retainer || {}), plan }, now) === a) return false;
  const next = plan.filter((x) => x.from !== now); next.push({ id: makeId('ps_'), from: now, amount: a, note: 'Changed by hand', applied: true, was: plan.find((x) => x.from === now)?.was ?? finance.amountAt({ ...(c.retainer || {}), plan }, now) });
  ctx.store.update('clients', c.id, (x) => ({ retainer: { ...(x.retainer || {}), plan: next.sort((p, q) => String(p.from).localeCompare(String(q.from))) } }));
  return true;
}

/** Apply the steps whose month has come (keeps retainer.amount = this month's amount). */
function applyClient(c, actor = 'system') {
  const now = thisMonth(); let changed = false; const plan = steps(c);
  const before = Number(c.retainer?.amount || 0);
  // `was`: what they paid before the step, so removing the only started step can put that back.
  for (const st of plan) if (st.from <= now && !st.applied) { st.applied = true; if (st.was === undefined) st.was = before; changed = true; }
  if (!changed) return false;
  const amount = finance.amountAt({ ...c.retainer, plan }, now);
  ctx.store.update('clients', c.id, (x) => ({ retainer: { ...(x.retainer || {}), plan, amount } }));
  if (amount !== before) {
    try { require('./clientlog').add(c.id, { kind: 'money', text: `Plan step reached: now ${money(amount)} a month (was ${money(before)})`, by: actor }); } catch { /* fine */ }
    events.publish('notify', { title: `${c.name}'s plan goes to ${money(amount)} a month`, body: `From this month (was ${money(before)}). Invoices from now on use the new amount.`, kind: 'money', route: `/clients/${c.id}` });
    audit.log(actor, 'client.plan_applied', { clientId: c.id, amount, before });
  }
  events.publish('clients', { id: c.id });
  return true;
}
let lastDay = '';
function tick() { const d = new Date().toISOString().slice(0, 10); if (d === lastDay) return; lastDay = d; for (const c of ctx.store.all('clients', (x) => (x.retainer?.plan || []).length)) { try { applyClient(c); } catch { /* next */ } } }

/**
 * Recurring revenue month by month: n months back (what retainers were) and n ahead (with every plan step), MRR and
 * ARR, per client too. "Agreed" growth = from plan steps.
 */
function forecast({ back = 6, ahead = 12 } = {}) {
  const now = thisMonth(); const all = ctx.store.all('clients'); const clients = all.filter((c) => c.status === 'active');
  const months = []; for (let i = -back; i <= ahead; i++) months.push(addMonths(now, i));
  const rows = months.map((m) => {
    // Months gone by: who was paying then (churned clients until they left); now and ahead: active clients from their start.
    const per = all.filter((c) => finance.onRetainer(c, m)).map((c) => ({ id: c.id, name: c.name, mrr: round(finance.expected(c, m)) })).filter((x) => x.mrr);
    const mrr = round(per.reduce((t, x) => t + x.mrr, 0));
    return { month: m, label: label(m), past: m < now, current: m === now, mrr, arr: round(mrr * 12), clients: per };
  });
  const cur = rows.find((r) => r.current) || { mrr: 0, arr: 0 }; const last = rows[rows.length - 1];
  const changes = clients.flatMap((c) => steps(c).filter((x) => x.from > now).map((x) => ({ clientId: c.id, name: c.name, month: x.from, label: label(x.from), amount: x.amount, note: x.note, from: round(finance.monthly(c.retainer, addMonths(x.from, -1))) }))).sort((a, b) => a.month.localeCompare(b.month));
  return { months: rows, now: { mrr: cur.mrr, arr: cur.arr }, end: { month: last.month, label: last.label, mrr: last.mrr, arr: last.arr }, growth: { mrr: round(last.mrr - cur.mrr), arr: round(last.arr - cur.arr), pct: cur.mrr ? Math.round(((last.mrr - cur.mrr) / cur.mrr) * 100) : null }, changes, goal: ctx.setting('goals.arr', null) };
}

function routes(r) {
  const must = (id) => { const c = ctx.store.get('clients', id); if (!c) throw new HttpError(404, 'No such client'); return c; };
  r.get('/api/clients/:id/plan', (req, b, p) => view(must(p.id)), { roles: OWNER });
  // Add or replace one step: { from: 'YYYY-MM', amount, note }.
  r.post('/api/clients/:id/plan', (req, b, p) => addStep(must(p.id), b, req.user.id), { roles: OWNER });
  r.del('/api/clients/:id/plan/:sid', (req, b, p) => removeStep(must(p.id), p.sid, req.user.id), { roles: OWNER });
  // Plan an expansion: { to, months, start: 'YYYY-MM', mode: 'even' | 'jump', note }.
  r.post('/api/clients/:id/plan/expand', (req, b, p) => expand(must(p.id), b, req.user.id), { roles: OWNER });
  r.get('/api/finance/forecast', (req) => forecast({ back: Math.min(24, Number(req.query.back) || 6), ahead: Math.min(36, Number(req.query.ahead) || 12) }), { roles: OWNER });
  // A yearly recurring revenue goal (ARR) for the progress ring on Home and Finance.
  r.post('/api/finance/goal', (req, b) => { const raw = String(b.arr ?? '').trim().toLowerCase().replace(/[$,\s]/g, ''); const mult = /k$/.test(raw) ? 1e3 : /m$/.test(raw) ? 1e6 : 1; const n = Number(raw.replace(/[^\d.]/g, '')) * mult; const v = b.arr === null || raw === '' || !(n > 0) ? null : Math.round(n); ctx.store.setSettings({ goals: { arr: v } }); events.publish('settings', {}); return { arr: v }; }, { roles: OWNER });
}

module.exports = { routes, tick, view, forecast, expand, addStep, removeStep, applyClient, steps, followPay };
