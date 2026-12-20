// Taxes on Finance (and a small card on Home): what each founder will really owe on their share of the profit:
// self-employment tax, the breaks it comes with (half the SE tax, QBI 20%, health insurance, retirement, the standard
// deduction), federal and state income tax, the quarterly payments, and ways to pay less with what each saves.
import { html, useState, useEffect, useApi, Button, Seg, act, navigate } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { money } from '../lib/format.js';

const pct = (v) => `${Math.round(v * 1000) / 10}%`;
const FIELDS = [['otherIncome', 'Other income (a job, etc.)'], ['health', 'Health insurance you pay, a year'], ['retirement', 'Put in a SEP-IRA / Solo 401(k)'], ['homeOffice', 'Home office deduction'], ['expenses', 'Your own business costs (phone, gear, mileage)'], ['paid', 'Tax paid so far this year']];

export function TaxPanel({ compact = false }) {
  const yr = new Date().getFullYear();
  const [year, setYear] = useState(yr);
  const [per, setPerS] = useState(() => { try { return localStorage.getItem('eu.taxPer') || 'year'; } catch { return 'year'; } });
  const setPer = (v) => { setPerS(v); try { localStorage.setItem('eu.taxPer', v); } catch {} };
  const d = per === 'month' ? 12 : 1, M = (v) => money(v / d), unit = per === 'month' ? 'a month' : 'a year';
  const { data: t, reload } = useApi(`/api/finance/taxes?year=${year}`, ['finance', 'invoices', 'clients', 'settings']);
  useEffect(() => { if (!compact && t && /taxes=1/.test(location.hash)) document.getElementById('taxes')?.scrollIntoView({ behavior: 'smooth' }); }, [!!t]);
  if (!t) return html`<div class="panel pad faint">Working out the taxes…</div>`;
  const save = (body) => act(() => api.post('/api/finance/taxes', body), { ok: 'Saved' }).then(reload);
  if (compact) return html`<div class="panel tx-mini click" onClick=${() => navigate('/finance?taxes=1')}>
    <div class="panel-head"><h4 class="grow">Taxes this year</h4><span class="faint" style="font-size:var(--fs-xs)">self-employment + income + state</span></div>
    <div class="pad col" style="gap:8px">
      <div class="row" style="align-items:baseline;gap:8px"><b class="tx-big">${money(t.total)}</b><span class="muted">${pct(t.rate)} of ${money(t.profit)} profit</span></div>
      ${t.people.map((p) => html`<div class="tx-line"><span class="grow">${p.name.split(' ')[0]}</span><${TaxBar} p=${p} /><b class="tnum">${money(p.total)}</b></div>`)}
      <div class="faint" style="font-size:var(--fs-xs)">Set aside ${money(t.monthly)} a month${t.people[0]?.ways?.[0] ? ` · could save ${money(t.people.reduce((s, p) => s + (p.ways[0]?.saves || 0), 0))} (${t.people[0].ways[0].title.toLowerCase()})` : ''}</div>
    </div></div>`;
  const yearRev = t.months.reduce((a, m) => a + m.revenue, 0), avgRev = yearRev / 12;
  const thisMonth = t.months.find((m) => m.month === new Date().toISOString().slice(0, 7));
  return html`<div class="panel tx" id="taxes">
    <div class="panel-head"><h4 class="grow">Taxes for ${year}</h4>
      <${Seg} value=${per} onChange=${setPer} options=${[{ value: 'month', label: 'Monthly' }, { value: 'year', label: 'Yearly' }]} />
      <${Seg} value=${year} onChange=${setYear} options=${[{ value: yr, label: String(yr) }, { value: yr + 1, label: String(yr + 1) }]} />
      <${Seg} value=${t.mode} onChange=${(m) => save({ mode: m })} options=${[{ value: 'estimate', label: 'Real estimate' }, { value: 'flat', label: `Flat ${t.flatPct}%` }]} /></div>
    <div class="pad col" style="gap:14px">
      <div class="mb-kpis">
        <div class="mb-kpi"><div class="l">Revenue ${unit}</div><div class="v">${per === 'month' ? money(thisMonth ? thisMonth.revenue : avgRev) : money(yearRev)}</div><div class="d">${per === 'month' ? `${thisMonth ? `${monthName(thisMonth.month)} · ` : ''}${money(avgRev)} on average in ${year}` : `${money(avgRev)} a month on average`}</div></div>
        <div class="mb-kpi"><div class="l">Business profit ${unit}</div><div class="v">${M(t.profit)}</div><div class="d">${t.projected ? `${M(t.actual)} so far + ${M(t.profit - t.actual)} projected${per === 'month' ? ' (a 12th of the year)' : ''}` : 'the whole year'}</div></div>
        <div class="mb-kpi"><div class="l">Taxes ${unit}, both founders</div><div class="v">${M(t.total)}</div><div class="d">${pct(t.rate)} of the profit, not a flat ${t.flatPct}%</div></div>
        <div class="mb-kpi"><div class="l">The breaks save ${unit}</div><div class="v">${M(t.people.reduce((s, p) => s + p.flatWould - p.total, 0))}</div><div class="d">less than setting aside a flat ${t.flatPct}% · ${t.mode === 'estimate' ? 'Finance uses this rate' : 'Finance uses the flat %'}</div></div>
      </div>
      <${Split} t=${t} save=${save} />
      <${Months} t=${t} />
      <div class="tx-people">${t.people.map((p) => html`<${Person} key=${p.id} p=${p} t=${t} save=${save} d=${d} unit=${unit} />`)}</div>
      <div class="faint" style="font-size:var(--fs-xs)">An estimate to plan with, not tax advice: the IRS's ${t.numbersYear} numbers (Social Security wage base, brackets, standard deduction, the 20% QBI deduction), Euclidean taxed as a partnership (each founder pays on the share they take), state brackets as published. Months gone by use the real profit, months ahead the retainers and plans minus the usual costs. Check the final numbers with your accountant.</div>
    </div></div>`;
}

const monthName = (m) => new Date(`${m}-15`).toLocaleString('en-US', { month: 'short' });

/** Each month of the year: revenue, costs, profit, and what each founder takes before and after their tax rate. */
function Months({ t }) {
  const [open, setOpen] = useState(true);
  const max = Math.max(1, ...t.months.map((m) => m.revenue));
  const cur = new Date().toISOString().slice(0, 7);
  const first = (p) => p.name.split(' ')[0];
  return html`<div class="tx-months">
    <div class="row" style="gap:8px;align-items:baseline"><b class="grow click" onClick=${() => setOpen(!open)}>${open ? '▾' : '▸'} Month by month</b><span class="faint" style="font-size:var(--fs-xs)">take-home = their share minus ${t.people.map((p) => `${first(p)}'s ${pct(p.effective)}`).join(', ')} tax</span></div>
    ${open ? html`<div class="tx-mtable" style=${{ "--n": 2 + 2 * t.people.length }}>
      <div class="tx-mrow head"><span>Month</span><span>Revenue</span><span class="r">Costs</span><span class="r">Profit</span>${t.people.map((p) => html`<span class="r">${first(p)} takes (${p.pct}%)</span><span class="r">after tax</span>`)}</div>
      ${t.months.map((m) => html`<div class=${'tx-mrow' + (m.projected ? ' plan' : '') + (m.month === cur ? ' now' : '')}>
        <span>${monthName(m.month)}${m.projected ? html`<i class="faint"> planned</i>` : ''}</span>
        <span class="tx-mrev"><i style=${{ width: `${(m.revenue / max) * 100}%` }}></i><b class="tnum">${money(m.revenue)}</b></span>
        <span class="r tnum muted">${money(m.costs)}</span>
        <span class="r tnum">${money(m.profit)}</span>
        ${t.people.map((p) => { const take = Math.max(0, m.profit) * p.pct / 100; return html`<span class="r tnum">${money(take)}</span><span class="r tnum moss">${money(take * (1 - p.effective))}</span>`; })}
      </div>`)}
      <div class="tx-mrow total"><span>${t.year}</span><span class="tnum"><b>${money(t.months.reduce((a, m) => a + m.revenue, 0))}</b></span><span class="r tnum muted">${money(t.months.reduce((a, m) => a + m.costs, 0))}</span><span class="r tnum">${money(t.profit)}</span>${t.people.map((p) => html`<span class="r tnum">${money(p.share)}</span><span class="r tnum moss">${money(p.share - p.total)}</span>`)}</div>
    </div>` : null}
  </div>`;
}

/** Who takes how much of the profit: what each founder pays tax on (and Finance's payouts). Drag, or type a %. */
function Split({ t, save }) {
  const ps = t.people;
  const [v, setV] = useState(ps.map((p) => p.pct));
  useEffect(() => setV(ps.map((p) => p.pct)), [ps.map((p) => p.pct).join(',')]);
  const commit = (vals) => save({ split: Object.fromEntries(ps.map((p, i) => [p.id, vals[i]])) });
  const two = ps.length === 2;
  const set2 = (a) => { const x = Math.max(0, Math.min(100, Math.round(Number(a) || 0))); setV([x, 100 - x]); return [x, 100 - x]; };
  const owns = ps.some((p) => p.owns && p.owns !== p.pct);
  return html`<div class="tx-split">
    <div class="row wrap" style="gap:8px;align-items:baseline"><b class="grow">How the profit is split</b><span class="faint" style="font-size:var(--fs-xs)">each founder pays tax on the share they take</span></div>
    ${two ? html`<div class="tx-split-row">
      <label class="tx-pct">${ps[0].name.split(' ')[0]}<input class="input tnum" type="number" min="0" max="100" value=${v[0]} onInput=${(e) => set2(e.target.value)} onChange=${(e) => commit(set2(e.target.value))} />%</label>
      <input class="tx-range" type="range" min="0" max="100" step="5" value=${v[0]} style=${{ '--p': `${v[0]}%` }} onInput=${(e) => set2(e.target.value)} onChange=${(e) => commit(set2(e.target.value))} aria-label="Split" />
      <label class="tx-pct">${ps[1].name.split(' ')[0]}<input class="input tnum" type="number" min="0" max="100" value=${v[1]} onInput=${(e) => { const x = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))); setV([100 - x, x]); }} onChange=${(e) => { const x = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))); commit([100 - x, x]); }} />%</label>
    </div>
    <div class="row wrap" style="gap:6px">${[[50, 50], [60, 40], [70, 30], [80, 20]].map(([a, b2]) => html`<button class=${'h2-chip' + (v[0] === a ? ' teal' : '')} onClick=${() => { setV([a, b2]); commit([a, b2]); }}><b>${a}/${b2}</b>${ps[0].name.split(' ')[0]} / ${ps[1].name.split(' ')[0]}</button>`)}</div>`
    : html`<div class="row wrap" style="gap:10px">${ps.map((p, i) => html`<label class="tx-pct">${p.name.split(' ')[0]}<input class="input tnum" type="number" min="0" max="100" value=${v[i]} onInput=${(e) => { const n = v.slice(); n[i] = Number(e.target.value) || 0; setV(n); }} onChange=${() => commit(v)} />%</label>`)}</div>`}
    <div class="faint" style="font-size:var(--fs-xs)">Saved as each founder's payout %, so Finance's distributions follow it too.${owns ? ` Ownership stays ${ps.map((p) => `${p.name.split(' ')[0]} ${p.owns}%`).join(' / ')}; a split that differs from ownership should be written into the LLC's operating agreement, so check it with your accountant.` : ''}</div>
  </div>`;
}

function TaxBar({ p }) {
  const parts = [['SE tax', p.se + p.addMedicare + p.payroll, 'var(--coral)'], ['Federal', p.federal, 'var(--gold)'], ['State', p.state, 'var(--lav)'], ['Take-home', Math.max(0, p.share - p.total), 'var(--moss)']];
  const tot = parts.reduce((s, x) => s + x[1], 0) || 1;
  return html`<div class="tx-bar">${parts.map(([l, v, c]) => (v > 0 ? html`<i style=${{ flex: v, background: c }} title=${`${l}: ${money(v)} (${Math.round((v / tot) * 100)}%)`} />` : null))}</div>`;
}

function Person({ p, t, save, d = 1, unit = 'a year' }) {
  const M = (v) => money(v / d);
  const [edit, setEdit] = useState(false);
  const set = (k, v) => save({ id: p.id, person: { [k]: v } });
  const rows = [
    [`${p.name.split(' ')[0]} takes ${p.pct}% of the profit`, p.share, 'b'],
    p.businessIncome !== p.share ? ['After your own business costs', p.businessIncome] : null,
    p.payroll ? [`Payroll tax on a ${money(p.wages)} salary (S-corp)`, -p.payroll, 'bad'] : [`Self-employment tax (15.3% on 92.35%)`, -p.se, 'bad'],
    p.addMedicare ? ['Extra Medicare (0.9% over $200K)', -p.addMedicare, 'bad'] : null,
    ['Breaks before income tax:', null, 'h'],
    p.halfSE ? ['  Half the SE tax', p.halfSE, 'good'] : null,
    p.health ? ['  Health insurance', p.health, 'good'] : null,
    p.retirement ? ['  Retirement (SEP / Solo 401(k))', p.retirement, 'good'] : null,
    [`  Standard deduction (${p.filing})`, p.std, 'good'],
    [`  Qualified business income (20%)`, p.qbi, 'good'],
    ['Taxed income', p.taxable],
    [`Federal income tax (top bracket ${Math.round(p.bracket * 100)}%)`, -p.federal, 'bad'],
    [`State${p.nyc ? ' + NYC' : ''} income tax`, -p.state, 'bad'],
    ['Total tax', -p.total, 'b'],
    ['Take-home', p.share - p.total, 'b good'],
  ].filter(Boolean);
  return html`<div class="tx-card">
    <div class="row" style="align-items:baseline;gap:8px"><b class="grow" style="font-size:var(--fs-lg)">${p.name}</b><b class="tx-big">${M(p.total)}</b><span class="muted">tax ${unit} · ${pct(p.effective)}</span></div>
    <${TaxBar} p=${p} />
    <div class="tx-legend"><span><i style="background:var(--coral)" />SE tax</span><span><i style="background:var(--gold)" />Federal</span><span><i style="background:var(--lav)" />State</span><span><i style="background:var(--moss)" />Take-home</span></div>
    <div class="tx-rows">${rows.map(([l, v, k]) => html`<div class=${'tx-row ' + (k || '')}><span>${l}</span>${v != null ? html`<b class="tnum">${v < 0 ? '−' : ''}${M(Math.abs(v))}</b>` : null}</div>`)}</div>
    <div class="tx-q">${p.quarters.map((q) => html`<div class=${q.past ? 'past' : ''} title=${`Estimated payment due ${q.due}`}><span>${q.q} · ${new Date(q.due + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span><b class="tnum">${money(q.amount)}</b></div>`)}</div>
    <div class="faint" style="font-size:var(--fs-xs)">${p.paid ? `Paid ${money(p.paid)} so far · ${money(p.owed)} left` : 'Quarterly estimated payments (IRS Form 1040-ES and the state\'s). Paying them on time avoids the underpayment penalty.'}</div>
    ${p.ways.length ? html`<div class="tx-ways"><b style="font-size:var(--fs-sm)">Ways to pay less</b>${p.ways.map((w) => html`<div class="tx-way"><div class="grow"><b>${w.title}</b><div class="faint" style="font-size:var(--fs-xs)">${w.detail}</div></div><div class="col" style="align-items:flex-end;gap:4px;flex:none"><span class="badge moss">saves ~${M(w.saves)} ${unit}</span>${w.field && w.value ? html`<${Button} size="sm" kind="ghost" onClick=${() => set(w.field, w.value)}>Count it</${Button}>` : w.field ? html`<${Button} size="sm" kind="ghost" onClick=${() => setEdit(true)}>Enter it</${Button}>` : null}</div></div>`)}</div>` : null}
    <div class="tx-scorp faint">As an S-corp (salary ${money(p.scorp.salary)}): ${money(p.scorp.total)} in tax + ${money(p.scorp.cost)} running costs → ${p.scorp.saves > 0 ? html`<b style="color:var(--moss-ink)">saves ${money(p.scorp.saves)}</b>` : `no saving at this profit`}.</div>
    <button class="tx-more" onClick=${() => setEdit(!edit)}>${edit ? 'Hide' : 'Change'} ${p.name.split(' ')[0]}'s details (filing, state, insurance, retirement…)</button>
    ${edit ? html`<div class="tx-edit">
      <label>Filing as<select class="input" value=${p.filing} onChange=${(e) => set('filing', e.target.value)}><option value="single">Single</option><option value="joint">Married, filing jointly</option><option value="head">Head of household</option></select></label>
      <label>State<select class="input" value=${p.state} onChange=${(e) => set('state', e.target.value)}>${t.states.map((s) => html`<option value=${s.id}>${s.name}</option>`)}</select></label>
      ${p.state === 'flat' ? html`<label>State rate %<input class="input tnum" type="number" value=${t.statePct} onChange=${(e) => save({ statePct: e.target.value })} /></label>` : null}
      <label class="tx-chk"><input type="checkbox" checked=${p.nyc} onChange=${(e) => set('nyc', e.target.checked)} /> Lives in New York City (city tax)</label>
      ${FIELDS.map(([k, l]) => html`<label>${l}<input class="input tnum" type="number" min="0" value=${p[k] || ''} placeholder="0" onChange=${(e) => set(k, e.target.value)} /></label>`)}
      <label>S-corp salary to compare<input class="input tnum" type="number" min="0" value=${p.salary ?? ''} placeholder=${String(p.scorp.salary)} onChange=${(e) => set('salary', e.target.value)} /></label>
    </div>` : null}
  </div>`;
}
