'use strict';
/**
 * Business intelligence. Ownership and distributions are configured
 * separately: ownership % is equity; distribution % is how this period's
 * distributable profit is split. Tax reserve and retained earnings come off
 * the top before distributions.
 */
const ctx = require('../core/ctx');
const { monthKey } = require('../core/util');

/**
 * What a retainer comes to per month. A retainer can carry a plan of changes (`retainer.plan`: [{ from: 'YYYY-MM',
 * amount, note }], e.g. Oliver $2,500 now, $3,150 → $3,850 → $4,500 over three months): with a month given, the
 * amount in effect that month is used; without one, today's (`retainer.amount`, which plans.apply keeps in step).
 */
function amountAt(r, month) {
  if (!r) return 0; let a = Number(r.amount || 0);
  if (month && Array.isArray(r.plan)) for (const st of r.plan.slice().sort((x, y) => String(x.from).localeCompare(String(y.from)))) if (String(st.from) <= month) a = Number(st.amount || 0);
  return a;
}
const monthly = (r, month = null) => { const a = amountAt(r, month); return { weekly: a * 52 / 12, monthly: a, quarterly: a / 3, annual: a / 12 }[r?.interval || 'monthly'] ?? a; };

/**
 * One rule for "what came in that month", used by Finance, the 12-month chart, the money board, the forecast and the
 * taxes so they all agree. Per client, per month (the month an invoice is FOR, `period`, not the day it was paid):
 *   - months gone by and this month: their paid invoices for that month; a client with no invoice for that month
 *     counts what they paid then (their retainer, plan included) if they were a paying client that month;
 *   - months ahead: what the retainer and plan say (or more, if they already paid ahead).
 * "Paying client that month": active from their start (retainer.startDate, else when they were added); churned ones
 * until the month they left; paused, leads and archived ones count only what they actually paid.
 */
const pad2 = (n) => String(n).padStart(2, '0');
const curMonth = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`; };
const startMonth = (c) => String(c?.retainer?.startDate || c?.createdAt || '').slice(0, 7);
function onRetainer(c, m) {
  if (!c) return false;
  const st = startMonth(c); if (st && m < st) return false;
  if (c.status === 'active') return true;
  if (c.status === 'churned') { const end = String(c.churnedAt || '').slice(0, 7); return !!end && m < end; }
  return false;
}
/** What the client was (or will be) paying a month on their retainer, or 0 when they weren't a paying client then. */
const expected = (c, m) => (onRetainer(c, m) ? monthly(c.retainer, m) : 0);
const invMonth = (i) => String(i.period || i.issuedAt || '').slice(0, 7);
/** One client's revenue for a month (invoices: all of theirs, or leave it out to read the store). */
function clientRevenue(c, m, invoices = null, cur = curMonth()) {
  const inv = (invoices || ctx.store.all('invoices', (i) => i.clientId === c.id)).filter((i) => i.clientId === c.id && i.status !== 'void' && invMonth(i) === m);
  const paid = inv.filter((i) => i.status === 'paid').reduce((t, i) => t + Number(i.amount || 0), 0);
  const exp = expected(c, m);
  if (m > cur) return { rev: Math.max(paid, exp), paid, expected: exp, source: paid ? 'invoices' : exp ? 'plan' : 'none', invoiced: inv.length > 0 };
  if (inv.length) return { rev: paid, paid, expected: exp, source: 'invoices', invoiced: true };
  return { rev: exp, paid: 0, expected: exp, source: exp ? 'retainer' : 'none', invoiced: false };
}
/** The whole agency's revenue for a month by that rule, with where it came from (and paid invoices of clients since deleted). */
function revenueMonth(m, { clientId = null } = {}) {
  const s = ctx.store; const cur = curMonth();
  const invoices = s.all('invoices', (i) => !clientId || i.clientId === clientId);
  const clients = s.all('clients', (c) => !clientId || c.id === clientId);
  const known = new Set(clients.map((c) => c.id));
  let revenue = 0, fromInvoices = 0, fromRetainers = 0; const per = {};
  for (const c of clients) {
    const r = clientRevenue(c, m, invoices, cur);
    if (!r.rev && !r.invoiced) continue;
    per[c.id] = r; revenue += r.rev;
    if (r.source === 'invoices') fromInvoices += r.rev; else fromRetainers += r.rev;
  }
  if (!clientId) for (const i of invoices) if (!known.has(i.clientId) && i.status === 'paid' && invMonth(i) === m) { revenue += Number(i.amount || 0); fromInvoices += Number(i.amount || 0); }
  const invoicedAny = invoices.some((i) => i.status !== 'void' && invMonth(i) === m);
  const invoiced = invoices.filter((i) => i.status !== 'void' && invMonth(i) === m).reduce((t, i) => t + Number(i.amount || 0), 0);
  const source = !revenue && !invoicedAny ? 'none' : m > cur ? 'plan' : fromRetainers && (fromInvoices || invoicedAny) ? 'mixed' : fromRetainers ? 'retainers' : 'invoices';
  return { revenue: round(revenue), fromInvoices: round(fromInvoices), fromRetainers: round(fromRetainers), invoiced: round(invoiced), source, perClient: per };
}
const SOURCE_TEXT = { invoices: 'paid invoices', retainers: 'retainers (no invoices for this month)', mixed: 'paid invoices, plus the retainer of clients with no invoice for this month', plan: 'the retainers and plans (a month ahead)', none: 'nothing yet' };

function summary(month = monthKey(), opts = {}) {
  const s = ctx.store; const agency = ctx.setting('agency', {});
  const clients = s.all('clients');
  const active = clients.filter((c) => c.status === 'active');
  const mrr = active.reduce((t, c) => t + monthly(c.retainer), 0);
  const invoices = s.all('invoices');
  // Numbers typed in on the Finance page for a month win over the calculated ones (empty = calculated again).
  const ov = (ctx.setting('financeOverrides', {}) || {})[month] || {};
  const rm = revenueMonth(month);
  const autoRevenue = rm.revenue;
  const revenue = ov.revenue != null ? Number(ov.revenue) : autoRevenue;
  const usage = s.all('usage', (u) => u.month === month);
  const autoAi = usage.reduce((t, u) => t + (u.costUsd || 0), 0);
  const aiCost = ov.aiCost != null ? Number(ov.aiCost) : autoAi;
  const expenses = s.all('expenses', (e) => (e.date || '').startsWith(month) || (e.recurring && (e.date || '') <= `${month}-31`));
  const expenseTotal = expenses.reduce((t, e) => t + Number(e.amount || 0), 0);
  const profit = revenue - aiCost - expenseTotal;
  // Tax set aside: the rate from the real estimate (self-employment tax, QBI and the other breaks, state; manage/tax.js),
  // unless the founders chose a flat % (or there's nothing to estimate yet).
  const est = opts.noTax ? null : require('../manage/tax').reserveRate();
  const taxRate = est != null ? est : (agency.taxReservePct || 0) / 100;
  const tax = Math.max(0, profit) * taxRate;
  const retained = Math.max(0, profit - tax) * (agency.retainedEarningsPct || 0) / 100;
  const distributable = Math.max(0, profit - tax - retained);
  const founders = (agency.founders || []).map((f) => ({ ...f, distribution: Math.round(distributable * (f.distributionPct || 0)) / 100 }));
  const minutes = s.all('timelogs', (t) => (t.date || t.createdAt || '').startsWith(month));
  const perClient = clients.filter((c) => c.status !== 'lead').map((c) => {
    const rev = c.status === 'active' ? monthly(c.retainer, month) : 0;
    const ai = usage.filter((u) => u.clientId === c.id).reduce((t, u) => t + (u.costUsd || 0), 0);
    const exp = expenses.filter((e) => e.clientId === c.id).reduce((t, e) => t + Number(e.amount || 0), 0);
    const hours = minutes.filter((t) => t.clientId === c.id).reduce((t, m) => t + (m.minutes || 0), 0) / 60;
    const published = s.all('posts', (p) => p.clientId === c.id && p.status === 'published' && (p.publishedAt || '').startsWith(month)).length;
    const p = rev - ai - exp;
    return { id: c.id, name: c.name, type: c.type, status: c.status, revenue: rev, aiCost: round(ai), expenses: exp, profit: round(p), margin: rev ? Math.round((p / rev) * 100) : null, hours: Math.round(hours * 10) / 10, published, costPerShort: published ? round((ai + exp) / published) : null };
  });
  const today = new Date().toISOString().slice(0, 10);
  const outstanding = invoices.filter((i) => i.status === 'sent').map((i) => ({ ...i, overdue: (i.dueDate || '9999') < today, clientName: s.get('clients', i.clientId)?.name }));
  const in30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const renewals = active.filter((c) => c.retainer?.renewalDate && c.retainer.renewalDate >= today && c.retainer.renewalDate <= in30).map((c) => ({ id: c.id, name: c.name, date: c.retainer.renewalDate, amount: monthly(c.retainer) }));
  const d90 = new Date(Date.now() - 90 * 864e5).toISOString();
  const churned90 = clients.filter((c) => c.status === 'churned' && (c.churnedAt || c.updatedAt) > d90).length;
  const prospects = s.all('prospects');
  const contacted = prospects.filter((p) => ['contacted', 'replied', 'meeting', 'proposal', 'won', 'lost'].includes(p.stage)).length;
  const won = prospects.filter((p) => p.stage === 'won').length;
  const byService = {};
  for (const c of active) { const k = c.package || (c.type === 'political' ? 'Political retainer' : 'Creator retainer'); byService[k] = (byService[k] || 0) + monthly(c.retainer); }
  const aiByProvider = {};
  for (const u of usage) aiByProvider[u.provider] = round((aiByProvider[u.provider] || 0) + (u.costUsd || 0));
  const totalHours = perClient.reduce((t, c) => t + c.hours, 0);
  return {
    month, mrr: round(mrr), arr: round(mrr * 12), revenue: round(revenue), revenueSource: ov.revenue != null ? 'the number you entered' : SOURCE_TEXT[rm.source] || 'paid invoices', revenueFrom: rm.source, revenueParts: { invoices: rm.fromInvoices, retainers: rm.fromRetainers },
    overrides: { revenue: ov.revenue != null, aiCost: ov.aiCost != null }, autoRevenue: round(autoRevenue), autoAiCost: round(autoAi),
    aiCost: round(aiCost), aiByProvider, expenses: round(expenseTotal), expenseItems: expenses, profit: round(profit), margin: revenue ? Math.round((profit / revenue) * 100) : null,
    taxReserve: round(tax), taxRate: Math.round(taxRate * 1000) / 10, taxEstimated: est != null, retained: round(retained), distributable: round(distributable), founders,
    perClient, byService, outstanding, outstandingTotal: round(outstanding.reduce((t, i) => t + Number(i.amount || 0), 0)), renewals,
    activeClients: active.length, churn90: active.length + churned90 ? Math.round((churned90 / (active.length + churned90)) * 100) : 0,
    prospects: { total: prospects.length, contacted, won, conversion: contacted ? Math.round((won / contacted) * 100) : null },
    hoursPerClient: active.length ? Math.round((totalHours / active.length) * 10) / 10 : 0, totalHours: Math.round(totalHours * 10) / 10,
  };
}
const round = (v) => Math.round(v * 100) / 100;

/** Draft this month's invoices for active retainers (nothing is sent automatically). */
function draftInvoices(actor = 'user') {
  const month = monthKey(); const out = [];
  let seq = ctx.store.settings._invoiceSeq || 1000;
  for (const c of ctx.store.all('clients', (x) => x.status === 'active' && Number(x.retainer?.amount) > 0)) {
    if (ctx.store.find('invoices', (i) => i.clientId === c.id && i.period === month)) continue;
    const day = String(Math.min(28, c.retainer.billingDay || 1)).padStart(2, '0');
    const due = new Date(`${month}-${day}T12:00:00Z`); due.setUTCDate(due.getUTCDate() + 14);
    out.push(ctx.store.insert('invoices', { clientId: c.id, number: `EM-${++seq}`, amount: Math.round(monthly(c.retainer, month) * 100) / 100, period: month, issuedAt: `${month}-${day}`, dueDate: due.toISOString().slice(0, 10), status: 'draft', createdBy: actor }));
  }
  ctx.store.settings._invoiceSeq = seq; ctx.store.touch();
  return out;
}

module.exports = { summary, draftInvoices, monthly, amountAt, revenueMonth, clientRevenue, expected, onRetainer, startMonth, curMonth };
