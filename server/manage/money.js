'use strict';
/**
 * Money, the way the founders want to read it (Dec 20, Ryan: "a financial monitor ... track overall financials ...
 * click a client, go through their financials"): month by month for the whole agency and per client, what's
 * outstanding and overdue, lifetime value, and the next invoice. Built on the existing invoices, expenses, usage and
 * timelogs; nothing here sends anything.
 */
const ctx = require('../core/ctx');
const finance = require('../automation/finance');
const { HttpError } = require('../core/util');
const OWNER = ['owner'];

const pad = (n) => String(n).padStart(2, '0');
const round = (v) => Math.round(v * 100) / 100;
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const monthsBack = (n) => { const out = []; const d = new Date(); d.setDate(1); for (let i = n - 1; i >= 0; i--) { const m = new Date(d.getFullYear(), d.getMonth() - i, 1); out.push(`${m.getFullYear()}-${pad(m.getMonth() + 1)}`); } return out; };
const label = (m) => new Date(`${m}-01T12:00`).toLocaleDateString('en-US', { month: 'short' });

/** Revenue for one month: paid invoices for that period; a month with no invoices counts the retainers of clients active then. */
function revenueFor(month, clientId = null) {
  const s = ctx.store; const cur = thisMonth();
  const inv = s.all('invoices', (i) => i.period === month && (!clientId || i.clientId === clientId));
  const paid = inv.filter((i) => i.status === 'paid').reduce((t, i) => t + Number(i.amount || 0), 0);
  if (inv.length || month > cur) return { revenue: round(paid), invoiced: round(inv.filter((i) => i.status !== 'void').reduce((t, i) => t + Number(i.amount || 0), 0)), source: inv.length ? 'invoices' : 'none' };
  const ret = s.all('clients', (c) => (!clientId || c.id === clientId) && ['active', 'paused'].includes(c.status) && String(c.createdAt || '').slice(0, 7) <= month && c.status === 'active').reduce((t, c) => t + finance.monthly(c.retainer), 0);
  return { revenue: round(ret), invoiced: 0, source: ret ? 'retainers' : 'none' };
}

function month(m, clientId = null) {
  const s = ctx.store;
  const ov = clientId ? {} : ((ctx.setting('financeOverrides', {}) || {})[m] || {});
  const r = revenueFor(m, clientId);
  const usage = s.all('usage', (u) => u.month === m && (!clientId || u.clientId === clientId));
  const ai = usage.reduce((t, u) => t + (u.costUsd || 0), 0);
  const exp = s.all('expenses', (e) => (!clientId || e.clientId === clientId) && ((e.date || '').startsWith(m) || (e.recurring && (e.date || '').slice(0, 7) <= m && m <= thisMonth()))).reduce((t, e) => t + Number(e.amount || 0), 0);
  const hours = s.all('timelogs', (t) => (t.date || t.createdAt || '').startsWith(m) && (!clientId || t.clientId === clientId)).reduce((t, x) => t + (x.minutes || 0), 0) / 60;
  const revenue = ov.revenue != null ? Number(ov.revenue) : r.revenue; const aiCost = ov.aiCost != null ? Number(ov.aiCost) : ai;
  const posts = s.all('posts', (p) => p.status === 'published' && String(p.publishedAt || '').startsWith(m) && (!clientId || p.clientId === clientId)).length;
  return { month: m, label: label(m), revenue: round(revenue), invoiced: r.invoiced, source: ov.revenue != null ? 'entered' : r.source, aiCost: round(aiCost), expenses: round(exp), costs: round(aiCost + exp), profit: round(revenue - aiCost - exp), hours: round(hours), posts };
}

/** The agency, month by month (last n), with totals. */
function months(n = 12) {
  const list = monthsBack(n).map((m) => month(m));
  const tot = (k) => round(list.reduce((t, x) => t + x[k], 0));
  const past = list.filter((x) => x.month < thisMonth());
  return { months: list, totals: { revenue: tot('revenue'), costs: tot('costs'), profit: tot('profit'), posts: tot('posts') }, averageMonth: past.length ? round(past.reduce((t, x) => t + x.revenue, 0) / past.length) : 0, best: list.reduce((b, x) => (x.revenue > (b?.revenue || 0) ? x : b), null) };
}

/** Everything about one client's money. */
function client(id) {
  const s = ctx.store; const c = s.get('clients', id); if (!c) throw new HttpError(404, 'No such client');
  const today = new Date().toISOString().slice(0, 10);
  const invoices = s.all('invoices', (i) => i.clientId === id).sort((a, b) => String(b.period || b.issuedAt || '').localeCompare(String(a.period || a.issuedAt || '')));
  const paid = invoices.filter((i) => i.status === 'paid');
  const open = invoices.filter((i) => i.status === 'sent').map((i) => ({ ...i, overdue: (i.dueDate || '9999') < today, daysLate: (i.dueDate || '9999') < today ? Math.round((Date.now() - new Date(`${i.dueDate}T12:00`)) / 864e5) : 0 }));
  const list = monthsBack(12).map((m) => month(m, id));
  const since = String(c.createdAt || '').slice(0, 10);
  const monthsActive = Math.max(1, Math.round((Date.now() - new Date(c.createdAt || Date.now())) / (30.4 * 864e5)));
  const lifetime = round(paid.reduce((t, i) => t + Number(i.amount || 0), 0));
  const monthly = finance.monthly(c.retainer);
  // Next invoice: the first of next period on the billing day, unless one exists for the current month already.
  const cur = thisMonth(); const has = invoices.some((i) => i.period === cur && i.status !== 'void');
  const d = new Date(); const nm = has ? new Date(d.getFullYear(), d.getMonth() + 1, 1) : new Date(d.getFullYear(), d.getMonth(), 1);
  const nextInvoice = c.status === 'active' && monthly ? { period: `${nm.getFullYear()}-${pad(nm.getMonth() + 1)}`, date: `${nm.getFullYear()}-${pad(nm.getMonth() + 1)}-${pad(Math.min(28, c.retainer?.billingDay || 1))}`, amount: monthly } : null;
  const costs12 = round(list.reduce((t, x) => t + x.costs, 0)); const rev12 = round(list.reduce((t, x) => t + x.revenue, 0));
  return {
    id, name: c.name, status: c.status, retainer: c.retainer || {}, monthly, since, monthsActive, lifetime, paidCount: paid.length,
    outstanding: round(open.reduce((t, i) => t + Number(i.amount || 0), 0)), overdue: open.filter((i) => i.overdue), open,
    invoices: invoices.slice(0, 36), months: list, last12: { revenue: rev12, costs: costs12, profit: round(rev12 - costs12), margin: rev12 ? Math.round(((rev12 - costs12) / rev12) * 100) : null, hours: round(list.reduce((t, x) => t + x.hours, 0)), posts: list.reduce((t, x) => t + x.posts, 0) },
    costPerPost: (() => { const p = list.reduce((t, x) => t + x.posts, 0); return p ? round(costs12 / p) : null; })(),
    nextInvoice, renewalDate: c.retainer?.renewalDate || null, package: c.package || null,
    expenses: s.all('expenses', (e) => e.clientId === id).slice(-20).reverse(), hours: s.all('timelogs', (t) => t.clientId === id).slice(-20).reverse(),
  };
}

/**
 * Everything the money charts need, per client, so the page can switch clients on and off without asking again:
 * for each month (back … ahead): per client revenue (paid invoices for that period; with none, the retainer for past
 * and current months), recurring (the plan's amount that month), costs charged to them; agency overhead costs; and
 * each client's details (type, package, status, lifetime, owed, plan).
 */
function board({ back = 12, ahead = 12 } = {}) {
  const s = ctx.store; const cur = thisMonth();
  const list = []; const d = new Date(); d.setDate(1); for (let i = -back; i <= ahead; i++) { const m = new Date(d.getFullYear(), d.getMonth() + i, 1); list.push(`${m.getFullYear()}-${pad(m.getMonth() + 1)}`); }
  const clients = s.all('clients', (c) => c.status !== 'lead' && c.status !== 'archived' || s.find('invoices', (i) => i.clientId === c.id));
  const today = new Date().toISOString().slice(0, 10);
  const startOf = (c) => String(c.retainer?.startDate || c.createdAt || '').slice(0, 7);
  const months = list.map((m) => {
    const row = { month: m, label: label(m), past: m < cur, current: m === cur, clients: {}, overhead: 0 };
    for (const c of clients) {
      const inv = s.all('invoices', (i) => i.clientId === c.id && i.period === m && i.status !== 'void');
      const paid = inv.filter((i) => i.status === 'paid').reduce((t, i) => t + Number(i.amount || 0), 0);
      const live = ['active', 'paused'].includes(c.status) && m >= startOf(c);
      const mrr = live || (m > cur && c.status === 'active') ? finance.monthly(c.retainer, m) : 0;
      const rev = m > cur ? mrr : inv.length ? paid : (c.status === 'active' && m >= startOf(c) ? mrr : 0);
      const cost = s.all('usage', (u) => u.month === m && u.clientId === c.id).reduce((t, u) => t + (u.costUsd || 0), 0) + s.all('expenses', (e) => e.clientId === c.id && ((e.date || '').startsWith(m) || (e.recurring && (e.date || '').slice(0, 7) <= m && m <= cur))).reduce((t, e) => t + Number(e.amount || 0), 0);
      if (rev || mrr || cost) row.clients[c.id] = { rev: round(rev), mrr: round(mrr), cost: round(cost), forecast: m > cur };
    }
    row.overhead = round(s.all('usage', (u) => u.month === m && !u.clientId).reduce((t, u) => t + (u.costUsd || 0), 0) + s.all('expenses', (e) => !e.clientId && ((e.date || '').startsWith(m) || (e.recurring && (e.date || '').slice(0, 7) <= m && m <= cur))).reduce((t, e) => t + Number(e.amount || 0), 0));
    return row;
  });
  const info = clients.map((c) => {
    const inv = s.all('invoices', (i) => i.clientId === c.id);
    const plan = (() => { try { return require('./plans').view(c); } catch { return null; } })();
    return { id: c.id, name: c.name, status: c.status, type: c.type || 'creator', package: c.package || (c.type === 'political' ? 'Political' : 'Creator retainer'), since: startOf(c), mrr: round(finance.monthly(c.retainer, cur)), lifetime: round(inv.filter((i) => i.status === 'paid').reduce((t, i) => t + Number(i.amount || 0), 0)), owed: round(inv.filter((i) => i.status === 'sent').reduce((t, i) => t + Number(i.amount || 0), 0)), overdue: inv.filter((i) => i.status === 'sent' && (i.dueDate || '9999') < today).length, plan };
  });
  return { months, clients: info, current: cur, goal: ctx.setting('goals.arr', null), hidden: ctx.setting('finance.hiddenClients', []) || [] };
}

function routes(r) {
  r.get('/api/finance/board', (req) => board({ back: Math.min(36, Number(req.query.back) || 12), ahead: Math.min(36, Number(req.query.ahead) || 12) }), { roles: OWNER });
  // Which clients the money charts leave out (the toggles), shared by both founders.
  r.post('/api/finance/hidden', (req, b) => { const ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 200) : []; ctx.store.setSettings({ finance: { hiddenClients: ids } }); require('../core/events').publish('finance', { hidden: ids }); return { hidden: ids }; }, { roles: OWNER });
  r.get('/api/finance/months', (req) => months(Math.min(36, Number(req.query.n) || 12)), { roles: OWNER });
  r.get('/api/clients/:id/money', (req, b, p) => client(p.id), { roles: OWNER });
}
module.exports = { routes, months, month, client, revenueFor, board };
