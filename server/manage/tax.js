'use strict';
/**
 * Taxes worked out properly instead of a flat 30%: Euclidean is a pass-through (an LLC taxed as a partnership by
 * default), so each founder pays on the share of the profit they take (their payout %, editable on the taxes panel):
 *   self-employment tax (15.3% on 92.35% of their share: 12.4% Social Security up to the wage base, 2.9% Medicare,
 *   +0.9% over $200K), then income tax after the breaks: half the SE tax, their health insurance, retirement
 *   (SEP-IRA / Solo 401(k)), the standard deduction and the 20% qualified business income (QBI) deduction; plus state
 *   tax (NY, NYC, CT, NJ brackets, none, or a flat %). The year is the actual profit for months gone by and the
 *   projected profit (retainers and plans minus the usual costs) for months ahead.
 * It also lists ways to pay less with what each would save (SEP-IRA, S-corp election, health insurance, home office,
 * business expenses, quarterly payments) and compares an S-corp. An estimate to plan with, not tax advice.
 * Numbers are the IRS's 2026 figures (Rev. Proc. 2025-32, SSA wage base); later years use them until updated.
 */
const ctx = require('../core/ctx');
const finance = require('../automation/finance');

const OWNER = ['owner'];
const Y = {
  year: 2026, ssBase: 184500, sepMax: 72000, k401: 24500, phaseIn: { single: 75000, joint: 150000, head: 75000 },
  std: { single: 16100, joint: 32200, head: 24150 },
  addMed: { single: 200000, joint: 250000, head: 200000 },
  qbi: { single: 201775, joint: 403550, head: 201775 },
  fed: {
    single: [[12400, 0.10], [50400, 0.12], [105700, 0.22], [201775, 0.24], [256225, 0.32], [640600, 0.35], [Infinity, 0.37]],
    joint: [[24800, 0.10], [100800, 0.12], [211400, 0.22], [403550, 0.24], [512450, 0.32], [768700, 0.35], [Infinity, 0.37]],
    head: [[17700, 0.10], [67450, 0.12], [105700, 0.22], [201750, 0.24], [256200, 0.32], [640600, 0.35], [Infinity, 0.37]],
  },
};
// State brackets (single filer; joint doubles the brackets, close enough for planning) and their standard deduction.
const STATES = {
  NY: { name: 'New York', std: 8000, b: [[8500, 0.04], [11700, 0.045], [13900, 0.0525], [80650, 0.055], [215400, 0.06], [1077550, 0.0685], [5000000, 0.0965], [25000000, 0.103], [Infinity, 0.109]] },
  CT: { name: 'Connecticut', std: 0, b: [[10000, 0.02], [50000, 0.045], [100000, 0.055], [200000, 0.06], [250000, 0.065], [500000, 0.069], [Infinity, 0.0699]] },
  NJ: { name: 'New Jersey', std: 1000, b: [[20000, 0.014], [35000, 0.0175], [40000, 0.035], [75000, 0.05525], [500000, 0.0637], [1000000, 0.0897], [Infinity, 0.1075]] },
  none: { name: 'No state income tax', std: 0, b: [[Infinity, 0]] },
};
const NYC = [[12000, 0.03078], [25000, 0.03762], [50000, 0.03819], [Infinity, 0.03876]];
const DUE = (y) => [[`${y}-04-15`, 'Q1'], [`${y}-06-15`, 'Q2'], [`${y}-09-15`, 'Q3'], [`${y + 1}-01-15`, 'Q4']];

const r0 = (v) => Math.round(v);
function brackets(income, table, mult = 1) {
  let tax = 0, prev = 0, rate = 0;
  for (const [top, r] of table) { const t = top * mult; if (income > prev) { tax += (Math.min(income, t) - prev) * r; rate = r; } prev = t; if (income <= t) break; }
  return { tax, rate };
}

const DEFAULT_PERSON = { filing: 'single', state: 'NY', nyc: false, otherIncome: 0, health: 0, retirement: 0, homeOffice: 0, expenses: 0, paid: 0, salary: null };
function settings() {
  const t = ctx.setting('tax', {}) || {};
  const founders = ctx.setting('agency.founders', []) || [];
  const people = founders.map((f) => ({ id: f.id, name: f.name, pct: Number(f.distributionPct ?? f.ownershipPct ?? 0), owns: Number(f.ownershipPct || 0), ...DEFAULT_PERSON, ...((t.people || {})[f.id] || {}) }));
  return { mode: t.mode || 'estimate', entity: t.entity || 'llc', scorpCost: t.scorpCost ?? 2000, statePct: t.statePct ?? 5, people };
}

/** One person's taxes on `share` (their part of the business profit for the year). */
function personTax(p, share, { statePct = 5, scorp = null } = {}) {
  const f = ['single', 'joint', 'head'].includes(p.filing) ? p.filing : 'single';
  const mult = f === 'joint' ? 2 : 1;
  const own = Math.max(0, share - Number(p.homeOffice || 0) - Number(p.expenses || 0)); // their own business costs come off first
  const other = Number(p.otherIncome || 0);
  let se = 0, ss = 0, med = 0, addMed = 0, halfSE = 0, wages = 0, payroll = 0, k1 = own;
  if (scorp) {
    // S-corp: they're paid a salary (payroll tax on that only, half paid by the company and deducted), the rest is a distribution.
    wages = Math.min(own, Math.max(0, scorp.salary));
    const empHalf = (Math.min(wages, Y.ssBase) * 0.062 + wages * 0.0145);
    payroll = empHalf * 2; k1 = Math.max(0, own - wages - empHalf);
    addMed = Math.max(0, wages + other - Y.addMed[f]) * 0.009;
  } else {
    const net = own * 0.9235;
    ss = Math.min(net, Math.max(0, Y.ssBase - other)) * 0.124; med = net * 0.029;
    addMed = Math.max(0, net + other - Y.addMed[f]) * 0.009;
    se = ss + med; halfSE = se / 2;
  }
  const health = Math.min(Number(p.health || 0), scorp ? wages : Math.max(0, own - halfSE));
  const retireCap = scorp ? Math.min(Y.sepMax, wages * 0.25) : Math.min(Y.sepMax, Math.max(0, own - halfSE) * 0.2);
  const retirement = Math.min(Number(p.retirement || 0), retireCap);
  const agi = Math.max(0, wages + k1 + other - halfSE - health - retirement);
  const std = Y.std[f];
  const beforeQbi = Math.max(0, agi - std);
  const qbiBase = Math.max(0, k1 - halfSE - health - (scorp ? 0 : retirement));
  let qbi = Math.min(0.2 * qbiBase, 0.2 * beforeQbi);
  const th = Y.qbi[f], pi = Y.phaseIn[f];
  if (beforeQbi > th) { // over the threshold the deduction is limited to 50% of W-2 wages paid (none in a plain LLC)
    const wageLimit = 0.5 * wages; const frac = Math.min(1, (beforeQbi - th) / pi);
    if (qbi > wageLimit) qbi -= (qbi - wageLimit) * frac;
  }
  const taxable = Math.max(0, beforeQbi - qbi);
  const fed = brackets(taxable, Y.fed[f]);
  const st = STATES[p.state];
  let state = 0, stateRate = 0;
  if (p.state === 'flat') { state = Math.max(0, agi) * (statePct / 100); stateRate = statePct / 100; } else if (st) { const x = brackets(Math.max(0, agi - st.std * mult), st.b, mult); state = x.tax; stateRate = x.rate; }
  if (p.nyc) { const x = brackets(Math.max(0, agi - 8000 * mult), NYC, mult); state += x.tax; stateRate += x.rate; }
  const total = se + addMed + payroll + fed.tax + state;
  return {
    share: r0(share), businessIncome: r0(own), se: r0(se), ss: r0(ss), medicare: r0(med), addMedicare: r0(addMed), payroll: r0(payroll), wages: r0(wages), distribution: r0(scorp ? k1 : 0),
    halfSE: r0(halfSE), health: r0(health), retirement: r0(retirement), retireCap: r0(retireCap), agi: r0(agi), std, qbi: r0(qbi), taxable: r0(taxable),
    federal: r0(fed.tax), bracket: fed.rate, state: r0(state), stateRate, total: r0(total), effective: share > 0 ? total / share : 0,
  };
}
const marginal = (p, share, o) => (personTax(p, share + 1000, o).total - personTax(p, share, o).total) / 1000;

/** The year's profit by month: actual for months gone by, projected (recurring revenue minus the usual costs) ahead. */
function yearProfit(year) {
  const cur = finance.curMonth();
  const months = []; for (let m = 1; m <= 12; m++) months.push(`${year}-${String(m).padStart(2, '0')}`);
  const past = months.filter((m) => m <= cur);
  const actual = Object.fromEntries(past.map((m) => { const s = finance.summary(m, { noTax: true }); return [m, { revenue: s.revenue, costs: s.aiCost + s.expenses, profit: s.profit }]; }));
  // usual monthly costs: the average of the last three months with any
  const recent = []; for (let i = 0; i < 3; i++) { const d = new Date(); const x0 = new Date(d.getFullYear(), d.getMonth() - i, 1); const m = `${x0.getFullYear()}-${String(x0.getMonth() + 1).padStart(2, '0')}`; const s = actual[m] || (() => { const x = finance.summary(m, { noTax: true }); return { costs: x.aiCost + x.expenses }; })(); recent.push(s.costs); }
  const avgCost = recent.reduce((t, v) => t + v, 0) / recent.length;
  const clients = ctx.store.all('clients');
  return months.map((m) => {
    if (actual[m]) return { month: m, ...actual[m], projected: false };
    const revenue = clients.reduce((t, c) => t + finance.clientRevenue(c, m, null, cur).rev, 0);
    return { month: m, revenue: r0(revenue), costs: r0(avgCost), profit: r0(revenue - avgCost), projected: true };
  });
}

let memo = { at: 0, key: '', v: null };
// A payment, invoice, expense or client change makes the estimate stale at once (it used to wait up to 20 s).
let watching = false;
const MONEY = new Set(['invoices', 'expenses', 'clients', 'usage', 'settings', '*']);
function watch() { if (watching || !ctx.store?.onChange) return; watching = true; ctx.store.onChange((col) => { if (MONEY.has(col)) memo = { at: 0, key: '', v: null }; }); }
function estimate(year = new Date().getFullYear()) {
  watch();
  const cfg = settings();
  const key = `${year}|${JSON.stringify(cfg)}`;
  if (memo.v && memo.key === key && Date.now() - memo.at < 20000) return memo.v;
  const months = yearProfit(year);
  const profit = months.reduce((t, m) => t + m.profit, 0);
  const today = new Date().toISOString().slice(0, 10);
  const people = cfg.people.map((p) => {
    const share = Math.max(0, profit) * p.pct / 100;
    const o = { statePct: cfg.statePct };
    const t = personTax(p, share, o);
    const mr = marginal(p, share, o);
    // S-corp: a salary of 40% of their share (at least $40K, the usual "reasonable salary" ballpark), the rest as distributions.
    const salary = p.salary != null ? Number(p.salary) : Math.min(share, Math.max(40000, share * 0.4));
    const sc = personTax(p, share, { ...o, scorp: { salary } });
    const scorpCost = cfg.scorpCost * (p.pct / 100);
    const scorpSaves = r0(t.total - sc.total - scorpCost);
    const ways = [];
    const sepRoom = Math.max(0, t.retireCap - t.retirement);
    if (sepRoom > 500) { const withSep = personTax({ ...p, retirement: t.retireCap }, share, o); ways.push({ id: 'sep', title: 'Put money in a SEP-IRA or Solo 401(k)', saves: r0(t.total - withSep.total), detail: `You can put up to ${money(t.retireCap)} of this year's business income in a SEP-IRA (20% of what you earn after half the SE tax; a Solo 401(k) allows ${money(Y.k401)} more). It's still your money, taxed when you take it out in retirement.`, field: 'retirement', value: t.retireCap }); }
    if (scorpSaves > 1000) ways.push({ id: 'scorp', title: 'Elect S-corp taxes for the LLC', saves: scorpSaves, detail: `Paid a ${money(salary)} salary with the rest as distributions, payroll tax is only on the salary. After about ${money(scorpCost)} a year for payroll and the extra return. Needs Form 2553 and a real payroll; NYC doesn't recognise S-corps (it charges its own corporate tax), so ask your accountant first.` });
    // Health insurance comes off income tax only (not the self-employment tax), so work it out instead of using the combined rate.
    if (!Number(p.health)) ways.push({ id: 'health', title: 'Deduct your health insurance', saves: r0(t.total - personTax({ ...p, health: 6000 }, share, o).total), detail: 'If you pay for your own health, dental or vision insurance (and aren\'t covered by a job or spouse\'s plan), the premiums come off your income. Type what you pay a year in your settings. The saving shown is for about $6,000 a year.', field: 'health' });
    if (!Number(p.homeOffice)) ways.push({ id: 'office', title: 'Claim a home office', saves: r0(mr * 1500), detail: 'A room used only for the business: $5 a square foot up to 300 sq ft ($1,500), or a share of rent and utilities. The saving shown is for the $1,500 simple way.', field: 'homeOffice', value: 1500 });
    ways.push({ id: 'expenses', title: 'Log every business cost', saves: r0(mr * 1000), detail: `Cameras, computers, software, phone, mileage (72.5¢ a mile in 2026), travel to shoots: each $1,000 of real business costs saves about ${money(mr * 1000)} (${Math.round(mr * 100)}% combined rate). Equipment can be written off the year you buy it (Section 179).` });
    const owed = Math.max(0, t.total - Number(p.paid || 0));
    const quarters = DUE(year).map(([d, q]) => ({ q, due: d, amount: r0(t.total / 4), past: d < today }));
    return { ...p, ...t, marginal: mr, scorp: { salary: r0(salary), total: sc.total, payroll: sc.payroll, cost: r0(scorpCost), saves: scorpSaves }, ways: ways.filter((w) => w.saves > 0).sort((a, b) => b.saves - a.saves), owed: r0(owed), quarters, flatWould: r0(share * (ctx.setting('agency.taxReservePct', 30) / 100)) };
  });
  const total = people.reduce((t, p) => t + p.total, 0);
  const v = {
    year, numbersYear: Y.year, months, profit: r0(profit), actual: r0(months.filter((m) => !m.projected).reduce((t, m) => t + m.profit, 0)), projected: months.some((m) => m.projected),
    people, total: r0(total), rate: profit > 0 ? total / profit : 0, monthly: r0(total / 12), mode: cfg.mode, entity: cfg.entity, statePct: cfg.statePct,
    states: Object.entries(STATES).map(([id, s]) => ({ id, name: s.name })).concat([{ id: 'flat', name: 'Another state (flat %)' }]),
    flatPct: ctx.setting('agency.taxReservePct', 30),
  };
  memo = { at: Date.now(), key, v };
  return v;
}
const money = (v) => `$${Math.round(v).toLocaleString('en-US')}`;

/** The share of a month's profit to set aside, from the estimate (Finance uses this instead of the flat %). */
function reserveRate() {
  const cfg = settings();
  if (cfg.mode === 'flat') return null;
  try { const e = estimate(); return e.profit > 0 ? e.rate : null; } catch { return null; }
}

function routes(r) {
  // Taxes worked out per founder: self-employment tax, the breaks (half SE tax, QBI, health, retirement, standard deduction), state, quarterly payments, ways to pay less.
  r.get('/api/finance/taxes', (req) => estimate(Number(req.query.year) || new Date().getFullYear()), { roles: OWNER });
  // Each founder's tax details (filing status, state, NYC, other income, health insurance, retirement, home office, paid so far) and the mode (estimate | flat).
  r.post('/api/finance/taxes', (req, b) => {
    const cur = ctx.setting('tax', {}) || {}; const people = { ...(cur.people || {}) };
    if (b.person && typeof b.person === 'object' && b.id) {
      const o = { ...(people[b.id] || {}) };
      for (const k of ['otherIncome', 'health', 'retirement', 'homeOffice', 'expenses', 'paid']) if (k in b.person) o[k] = Math.max(0, Number(b.person[k]) || 0);
      if ('salary' in b.person) o.salary = b.person.salary === '' || b.person.salary == null ? null : Math.max(0, Number(b.person.salary) || 0);
      if (['single', 'joint', 'head'].includes(b.person.filing)) o.filing = b.person.filing;
      if (b.person.state && (STATES[b.person.state] || b.person.state === 'flat')) o.state = b.person.state;
      if ('nyc' in b.person) o.nyc = !!b.person.nyc;
      people[String(b.id)] = o;
    }
    // The profit split ({ <founder id>: % }): who takes how much of the profit, which is what each pays tax on. Kept
    // as the founders' payout % (Finance's distributions use the same number); ownership stays as it is.
    if (b.split && typeof b.split === 'object') {
      const fs = (ctx.setting('agency.founders', []) || []).map((f) => ({ ...f }));
      const tot = fs.reduce((t, f) => t + Math.max(0, Number(b.split[f.id] ?? f.distributionPct) || 0), 0);
      if (!tot) throw new (require('../core/util').HttpError)(400, 'The split needs to add up to more than 0%.');
      for (const f of fs) f.distributionPct = Math.round((Math.max(0, Number(b.split[f.id] ?? f.distributionPct) || 0) / tot) * 1000) / 10;
      ctx.store.setSettings({ agency: { founders: fs } });
    }
    const next = { ...cur, people };
    if (['estimate', 'flat'].includes(b.mode)) next.mode = b.mode;
    if (b.statePct != null) next.statePct = Math.min(15, Math.max(0, Number(b.statePct) || 0));
    if (b.scorpCost != null) next.scorpCost = Math.max(0, Number(b.scorpCost) || 0);
    ctx.store.setSettings({ tax: next }); memo = { at: 0, key: '', v: null };
    require('../core/events').publish('finance', { taxes: true });
    return estimate();
  }, { roles: OWNER });
}

module.exports = { routes, estimate, reserveRate, personTax, Y };
