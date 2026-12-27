// Finance: recurring revenue, client profitability, costs, tax reserve and founder distributions.
import { html, useState, useApi, Button, Loading, Avatar, StatusBadge, Modal, Field, act, BarChart, promptDialog, confirmDialog, store, navigate, toast } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { money } from '../lib/format.js';
import { TaxPanel } from './taxes.js';
import { MoneyBoard } from './moneyboard.js';
import { ClientEdit } from './clientedit.js';
import { Editable } from '../lib/editable.js';

export function Finance() {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [cm, setCm] = useState(null); const [pick, setPick] = useState(false);
  const { data: s, loading, error, reload } = useApi(`/api/finance?month=${month}`, ['clients', 'posts', 'invoices', 'finance', 'settings']);
  const { data: invoices, reload: reloadInv } = useApi('/api/invoices', ['invoices']);
  const [addExp, setAddExp] = useState(false); const [split, setSplit] = useState(false); const [hours, setHours] = useState(false); const [inv, setInv] = useState(null);
  // A number typed in for this month replaces the calculated one; an empty box goes back to calculating it.
  const override = async (key, label, cur, auto) => {
    const v = await promptDialog({ title: label, label: `US dollars for ${month}. Leave empty to use the calculated number (${money(auto, 2)}).`, value: String(cur ?? ''), confirm: 'Save' });
    if (v == null) return; const n = String(v).trim() === '' ? null : Number(String(v).replace(/[^\d.-]/g, '')) || 0;
    act(() => api.patch('/api/settings', { financeOverrides: { [month]: { [key]: n } } }), { ok: n == null ? 'Back to the calculated number' : 'Saved' }).then(reload);
  };
  const editRenewal = async (r) => { const v = await promptDialog({ title: `Renewal date for ${r.name}`, label: 'Date (YYYY-MM-DD), empty for none', value: r.date || '', confirm: 'Save' }); if (v != null) act(() => api.patch(`/api/clients/${r.id}`, { retainer: { renewalDate: v.trim() || null } }), { ok: 'Saved' }).then(reload); };
  const click = { cursor: 'pointer' };
  const editMoney = async (title, cur, save) => { const v = await promptDialog({ title, label: 'US dollars', value: String(cur ?? ''), confirm: 'Save' }); if (v != null && v !== '') act(() => save(Number(String(v).replace(/[^\d.]/g, '')) || 0), { ok: 'Saved' }).then(() => { reload(); reloadInv(); }); };
  if (!s && error) return html`<div class="page"><div class="panel pad col" style="gap:10px"><b>Finance couldn't load</b><span class="faint">${error.message || String(error)}</span><div><${Button} kind="primary" onClick=${reload}>Try again</${Button}></div></div></div>`;
  if (!s) return html`<div class="page"><${Loading} /></div>`;
  return html`<div class="page fin-page">
    <div class="page-head"><div class="grow"><h1>Finance</h1><div class="sub">Revenue from ${s.revenueSource}. AI costs are tracked per call and charged to the client they served.</div></div>
      <input class="input" type="month" style="width:160px" value=${month} onInput=${(e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) setMonth(e.target.value); }} aria-label="Month" />
      <${Button} kind="primary" icon="finance" title="Pick a client and record what they paid" onClick=${() => setPick(true)}>Record a payment</${Button}>
      <${Button} kind="ghost" icon="plus" onClick=${() => setAddExp(true)}>Expense</${Button}>
      <${Button} kind="ghost" icon="clock" onClick=${() => setHours(true)}>Log hours</${Button}>
      <${Button} kind="soft" icon="mail" onClick=${() => act(() => api.post('/api/invoices/draft'), { ok: (r) => `${r.length} draft invoice${r.length === 1 ? '' : 's'} created` }).then(reloadInv)}>Draft invoices</${Button}></div>
    <div class="grid c4">${[['Monthly recurring', money(s.mrr), `${money(s.arr)} a year · ${s.activeClients} clients`, () => document.getElementById('fin-clients')?.scrollIntoView({ behavior: 'smooth' }), 'Click a retainer in Client profitability to change it'], ['Profit', money(s.profit), s.margin != null ? `${s.margin}% margin` : '—', () => override('revenue', 'Revenue this month', s.overrides?.revenue ? s.revenue : '', s.autoRevenue), 'Profit is revenue minus costs: click to set this month\'s revenue'], ['AI and compute', money(s.aiCost, 2), s.overrides?.aiCost ? 'Your number (click to change)' : Object.entries(s.aiByProvider).map(([k, v]) => `${{ anthropic: 'Claude', openai: 'GPT', xai: 'Grok' }[k] || k} ${money(v, 2)}`).join(' · ') || 'No usage yet', () => override('aiCost', 'AI and compute this month', s.overrides?.aiCost ? s.aiCost : '', s.autoAiCost), 'Click to enter your own number'], ['Founder hours / client', s.hoursPerClient, `${s.totalHours} h logged this month · target 2`, () => setHours(true), 'Click to log or edit hours']].map(([l, v, d, fn, tip]) => html`<div class="panel kpi" style=${click} title=${tip} onClick=${fn}><div class="eyebrow">${l} ✎</div><div class="v">${v}</div><div class="d">${d}</div></div>`)}</div>
    <${PaidThisMonth} month=${month} perClient=${s.perClient} invoices=${invoices || []} open=${setCm} after=${() => { reload(); reloadInv(); }} />
    <${MoneyBoard} />
    <${MonthsChart} month=${month} setMonth=${setMonth} />
    <div class="grid c2" style="margin-top:14px;align-items:start">
      <div class="panel"><div class="panel-head"><h4 class="grow">Where the money goes</h4></div><div class="list">
        ${[['Revenue', s.revenue, 'var(--ink)'], ['AI and compute', -s.aiCost, 'var(--coral-ink)'], ['Other expenses', -s.expenses, 'var(--coral-ink)'], ['Profit', s.profit, 'var(--ink)'], [s.taxEstimated ? `Taxes set aside (${s.taxRate}%, worked out below)` : `Tax reserve (${s.taxRate}% flat, click to change)`, -s.taxReserve, 'var(--gold-ink)'], ['Retained in business (click to change %)', -s.retained, 'var(--slate-ink)'], ['Distributable to founders', s.distributable, 'var(--moss-ink)']].map(([l, v, c], i) => html`<div class="list-row" style=${{ ...(i === 3 || i === 6 ? { fontWeight: 600, background: 'var(--surface-2)' } : {}), ...({ cursor: 'pointer' }) }} onClick=${() => [() => override('revenue', 'Revenue this month', s.overrides?.revenue ? s.revenue : '', s.autoRevenue), () => override('aiCost', 'AI and compute this month', s.overrides?.aiCost ? s.aiCost : '', s.autoAiCost), () => setAddExp(true), () => toast('Profit is revenue minus AI and other costs. Click Revenue or a cost to change it.', { kind: 'info' }), () => setSplit(true), () => setSplit(true), () => setSplit(true)][i]()} title="Click to change"><span class="grow">${l}${(i === 0 && s.overrides?.revenue) || (i === 1 && s.overrides?.aiCost) ? html` <span class="badge outline">your number</span>` : ''}</span><span class="tnum" style=${{ color: c }}>${v < 0 ? '−' : ''}${money(Math.abs(v), 2)}</span></div>`)}</div></div>
      <div class="panel"><div class="panel-head"><h4 class="grow">Founder distributions</h4><${Button} size="sm" kind="soft" icon="edit" onClick=${() => setSplit(true)}>Edit split</${Button}></div><div class="list">
        ${s.founders.map((f) => html`<div class="list-row" style=${click} title="Click to change the split" onClick=${() => setSplit(true)}><${Avatar} name=${f.name} size="sm" /><div class="grow"><b>${f.name}</b><div class="faint" style="font-size:var(--fs-xs)">Gets ${f.distributionPct}% of what's left after taxes (${s.taxRate}%) and ${s.retained ? 'money kept in the business' : 'nothing kept'} · owns ${f.ownershipPct}%</div></div><b class="tnum">${money(f.distribution, 2)}</b></div>`)}</div>
        <div class="panel-body" style="border-top:1px solid var(--line)"><${BarChart} height=${140} data=${Object.entries(s.byService).map(([k, v], i) => ({ label: k, value: v, color: ['var(--teal)', 'var(--slate)', 'var(--gold)', 'var(--moss)'][i % 4] }))} format=${(v) => money(v)} /></div></div>
    </div>
    <div style="margin-top:14px"><${TaxPanel} /></div>
    <div class="panel" id="fin-clients" style="margin-top:14px"><div class="panel-head"><h4 class="grow">Client profitability</h4><span class="faint" style="font-size:var(--fs-xs)">click any number to change it</span></div><div class="table-wrap"><table class="table"><thead><tr><th>Client</th><th class="num">Retainer</th><th class="num">AI cost</th><th class="num">Other</th><th class="num">Profit</th><th class="num">Margin</th><th class="num">Shorts</th><th class="num">Cost / short</th><th class="num">Hours</th></tr></thead><tbody>
      ${s.perClient.map((c) => html`<tr><td><button class="chip" style="font-weight:700" title="Change what they pay, record payments" onClick=${() => setCm(c.id)}>${c.name} ✎</button> <span class="faint">${c.status !== 'active' ? c.status : ''}</span></td><td class="num"><button class="chip tnum" title="Change what this client pays" onClick=${() => editMoney(`Monthly retainer for ${c.name}`, c.revenue, (v) => api.patch(`/api/clients/${c.id}`, { retainer: { amount: v } }))}>${money(c.revenue)} ✎</button></td><td class="num">${money(c.aiCost, 2)}</td><td class="num"><button class="chip tnum" title="Add a cost for this client" onClick=${() => setAddExp({ clientId: c.id })}>${money(c.expenses)} +</button></td><td class="num">${money(c.profit, 2)}</td><td class="num">${c.margin != null ? c.margin + '%' : '—'}</td><td class="num">${c.published}</td><td class="num">${c.costPerShort != null ? money(c.costPerShort, 2) : '—'}</td><td class="num"><button class="chip tnum" title="Log or edit hours" onClick=${() => setHours(true)}>${c.hours} ✎</button></td></tr>`)}
      ${!s.perClient.length ? html`<tr><td colspan="9" class="faint">No clients yet</td></tr>` : null}</tbody></table></div></div>
    <div class="grid c2" style="margin-top:14px;align-items:start">
      <div class="panel"><div class="panel-head"><h4 class="grow">Invoices</h4><span class="faint" style="font-size:var(--fs-sm)">${money(s.outstandingTotal)} outstanding</span><${Button} size="sm" kind="ghost" icon="plus" onClick=${() => setInv({})}>Invoice</${Button}></div><div class="list">
        ${(invoices || []).slice(0, 40).map((i) => html`<div class="list-row" style=${click} title="Click to edit" onClick=${(ev) => { if (!ev.target.closest('button')) setInv(i); }}><span class="mono" style="width:76px">${i.number}</span><span class="grow ellipsis">${i.client || 'Removed client'} · ${i.period ? ymLabel(i.period) : 'no month'}${i.status === 'sent' && i.dueDate && i.dueDate < new Date().toISOString().slice(0, 10) ? html` <span class="badge coral">overdue</span>` : ''}</span>${i.status === 'draft' ? html`<button class="chip tnum" title="Change the amount" onClick=${() => editMoney(`Invoice ${i.number} amount`, i.amount, (v) => api.patch(`/api/invoices/${i.id}`, { amount: v }))}>${money(i.amount)} ✎</button>` : html`<span class="tnum" style="width:80px;text-align:right">${money(i.amount)}</span>`}<${StatusBadge} status=${i.status} />
          ${i.status === 'draft' ? html`<${Button} size="sm" kind="ghost" onClick=${() => act(() => api.patch(`/api/invoices/${i.id}`, { status: 'sent' }), { ok: 'Marked sent' }).then(() => { reloadInv(); reload(); })}>Mark sent</${Button}>` : i.status === 'sent' ? html`<${Button} size="sm" kind="moss" onClick=${() => act(() => api.patch(`/api/invoices/${i.id}`, { status: 'paid' }), { ok: 'Marked paid' }).then(() => { reloadInv(); reload(); })}>Paid</${Button}>` : null}</div>`)}
        ${!(invoices || []).length ? html`<div class="list-row faint">No invoices. "Draft invoices" creates one per active retainer for this month; nothing is sent automatically.</div>` : null}</div></div>
      <div class="panel"><div class="panel-head"><h4 class="grow">Expenses this month</h4></div><div class="list">
        ${s.expenseItems.map((e) => html`<div class="list-row" style="cursor:pointer" title="Click to edit" onClick=${(ev) => { if (!ev.target.closest('button')) setAddExp(e); }}><span class="grow">${e.label}${e.recurring ? html` <span class="badge outline">Monthly</span>` : null}</span><span class="faint">${e.category}</span><span class="tnum" style="width:80px;text-align:right">${money(e.amount, 2)}</span><${Button} size="sm" kind="ghost" icon="trash" title="Remove" onClick=${() => act(() => api.del(`/api/expenses/${e.id}`), { sound: 'tap' }).then(reload)} /></div>`)}
        ${!s.expenseItems.length ? html`<div class="list-row faint">Add software, storage, contractors and other costs to see true margins.</div>` : null}
        <div class="list-row"><span class="grow faint">Renewals in 30 days</span>${s.renewals.length ? s.renewals.map((r) => html`<button class="badge gold" style="cursor:pointer;border:0" title="Change the renewal date" onClick=${() => editRenewal(r)}>${r.name} · ${r.date} ✎</button>`) : html`<span class="faint">None</span>`}</div>
        <div class="list-row"><span class="grow faint">Prospect conversion</span><span class="tnum">${s.prospects.conversion != null ? `${s.prospects.conversion}% (${s.prospects.won} of ${s.prospects.contacted})` : '—'}</span></div>
        <div class="list-row"><span class="grow faint">Churn, last 90 days</span><span class="tnum">${s.churn90}%</span></div></div></div>
    </div>
    ${pick ? html`<${PickClient} clients=${s.perClient} onPick=${(id) => { setPick(false); setCm(id); }} onClose=${() => setPick(false)} />` : null}
    ${cm ? html`<${ClientMoney} id=${cm} onClose=${() => { setCm(null); reload(); reloadInv(); }} />` : null}
    ${inv ? html`<${InvoiceModal} inv=${inv} onClose=${() => { setInv(null); reload(); reloadInv(); }} />` : null}
    ${addExp ? html`<${ExpenseModal} exp=${addExp === true ? null : addExp} month=${month} onClose=${() => { setAddExp(false); reload(); }} />` : null}
    ${split ? html`<${SplitModal} onClose=${() => { setSplit(false); reload(); }} />` : null}
    ${hours ? html`<${HoursModal} month=${month} onClose=${() => { setHours(false); reload(); }} />` : null}
  </div>`;
}

/** The last 12 months: revenue and costs side by side, click a month to open it. */
function MonthsChart({ month, setMonth }) {
  const { data: d } = useApi('/api/finance/months?n=12', ['invoices', 'clients', 'settings']);
  if (!d) return null;
  const max = Math.max(1, ...d.months.map((x) => Math.max(x.revenue, x.costs)));
  return html`<div class="panel" style="margin-top:14px"><div class="panel-head"><h4 class="grow">The last 12 months</h4><span class="faint" style="font-size:var(--fs-xs)">${money(d.totals.revenue)} in · ${money(d.totals.costs)} out · ${money(d.totals.profit)} profit · average month ${money(d.averageMonth)}</span></div>
    <div class="fn-months">${d.months.map((x) => html`<div class=${'fn-month' + (x.month === month ? ' on' : '')} title=${`${x.label}: ${money(x.revenue)} revenue (${x.source}), ${money(x.costs, 2)} costs, ${money(x.profit)} profit, ${x.posts} posts`} onClick=${() => setMonth(x.month)}><b>${x.revenue ? money(x.revenue) : ''}</b><div style="display:flex;gap:3px;align-items:flex-end;height:120px;width:100%;justify-content:center"><i class="rev" style=${{ height: `${Math.round((x.revenue / max) * 100)}%`, width: '40%', display: 'block', borderRadius: '4px', minHeight: '2px', background: x.month === month ? 'var(--teal)' : 'var(--moss)' }} /><i class="cost" style=${{ height: `${Math.round((x.costs / max) * 100)}%`, width: '22%', display: 'block', borderRadius: '4px', minHeight: '2px', background: 'var(--coral)' }} /></div><span>${x.label}</span></div>`)}</div>
    <div class="list"><div class="list-row"><span class="grow faint" style="font-size:var(--fs-xs)">Green: paid invoices for the month (a month without invoices counts the retainers). Red: AI and other costs. Click a month to see it below.</span></div></div></div>`;
}

function ExpenseModal({ onClose, exp = null, month = null }) {
  const { data: clients } = useApi('/api/clients', []);
  const isEdit = !!exp?.id;
  // A new expense lands on today, or on the 1st of the month being looked at when that isn't this month.
  const today = new Date().toISOString().slice(0, 10);
  const day0 = month && !today.startsWith(month) ? `${month}-01` : today;
  const [f, setF] = useState(isEdit ? { label: exp.label, amount: String(exp.amount), category: exp.category || 'other', recurring: !!exp.recurring, clientId: exp.clientId || '', date: exp.date || today } : { label: '', amount: '', category: 'software', recurring: false, clientId: exp?.clientId || '', date: day0 });
  const amt = Number(String(f.amount).replace(/[^\d.]/g, '')) || 0;
  const save = () => (isEdit ? api.patch(`/api/expenses/${exp.id}`, { ...f, amount: amt, clientId: f.clientId || null }) : api.post('/api/expenses', { ...f, amount: amt, clientId: f.clientId || null }));
  return html`<${Modal} title=${isEdit ? 'Edit expense' : 'Add expense'} icon="finance" onClose=${onClose} footer=${html`${isEdit ? html`<${Button} kind="ghost" icon="trash" onClick=${() => act(() => api.del(`/api/expenses/${exp.id}`), { ok: 'Removed' }).then(onClose)}>Remove</${Button}><span class="grow" />` : null}<${Button} kind="ghost" onClick=${onClose}>Cancel</${Button}><${Button} kind="primary" disabled=${!f.label.trim() || !amt || !f.date} onClick=${() => act(save, { ok: isEdit ? 'Saved' : 'Expense added' }).then(onClose)}>${isEdit ? 'Save' : 'Add'}</${Button}>`}>
    <div class="form-grid">
      <${Field} label="What" id="ex-l"><input id="ex-l" class="input" value=${f.label} onInput=${(e) => setF({ ...f, label: e.target.value })} placeholder="Ayrshare Premium" autofocus /></${Field}>
      <${Field} label="Amount (USD)" id="ex-a"><input id="ex-a" class="input tnum" type="number" value=${f.amount} onInput=${(e) => setF({ ...f, amount: e.target.value })} /></${Field}>
      <${Field} label="Category" id="ex-c"><select id="ex-c" class="select" value=${f.category} onChange=${(e) => setF({ ...f, category: e.target.value })}>${['software', 'contractor', 'equipment', 'storage', 'travel', 'ads', 'other'].map((c) => html`<option>${c}</option>`)}</select></${Field}>
      <${Field} label=${f.recurring ? 'Starts on' : 'Date'} id="ex-d"><input id="ex-d" class="input" type="date" value=${f.date} onInput=${(e) => setF({ ...f, date: e.target.value })} /></${Field}>
      <${Field} label="Charge to client" id="ex-cl"><select id="ex-cl" class="select" value=${f.clientId} onChange=${(e) => setF({ ...f, clientId: e.target.value })}><option value="">Agency overhead</option>${(clients || []).map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select></${Field}>
    </div>
    <label class="check-row"><input type="checkbox" checked=${f.recurring} onChange=${(e) => setF({ ...f, recurring: e.target.checked })} />Repeats monthly (counts every month from the date above)</label>
  </${Modal}>`;
}

/** Who owns what, who gets what, and how much is set aside before distributions. */
function SplitModal({ onClose }) {
  // Read the settings fresh: the taxes panel's split slider changes the payout % without reloading the app, and an old
  // copy here would put the old split back on Save.
  const { data: st } = useApi('/api/settings', []);
  if (!st) return html`<${Modal} title="Founders and set-asides" icon="finance" onClose=${onClose}><${Loading} /></${Modal}>`;
  return html`<${SplitForm} ag=${st.agency || {}} mode=${st.tax?.mode || 'estimate'} onClose=${onClose} />`;
}
function SplitForm({ ag, mode, onClose }) {
  const [fs, setFs] = useState((ag.founders || []).map((f) => ({ ...f })));
  const [tax, setTax] = useState(ag.taxReservePct ?? 30); const [ret, setRet] = useState(ag.retainedEarningsPct ?? 10);
  const sum = (k) => Math.round(fs.reduce((t, f) => t + (Number(f[k]) || 0), 0) * 10) / 10;
  const set = (i, k, v) => setFs(fs.map((f, j) => (j === i ? { ...f, [k]: k === 'name' ? v : Number(v) } : f)));
  const ok = fs.length > 0 && fs.every((f) => String(f.name || '').trim()) && Math.abs(sum('ownershipPct') - 100) < 0.05 && Math.abs(sum('distributionPct') - 100) < 0.05;
  const save = () => act(() => api.patch('/api/settings', { agency: { founders: fs, taxReservePct: Number(tax), retainedEarningsPct: Number(ret) } }), { ok: 'Saved' }).then((st) => { const b = store.get().boot; if (b && st) store.set({ boot: { ...b, settings: st } }); onClose(); });
  return html`<${Modal} title="Founders and set-asides" icon="finance" onClose=${onClose} footer=${html`<${Button} kind="ghost" onClick=${onClose}>Cancel</${Button}><${Button} kind="primary" disabled=${!ok} onClick=${save}>Save</${Button}>`}>
    <div class="col" style="gap:10px">
      ${fs.map((f, i) => html`<div class="form-grid" style="grid-template-columns:2fr 1fr 1fr 32px;align-items:end">
        <${Field} label="Founder" id=${`fn-${i}`}><input id=${`fn-${i}`} class="input" value=${f.name} onInput=${(e) => set(i, 'name', e.target.value)} /></${Field}>
        <${Field} label="Owns %" id=${`fo-${i}`}><input id=${`fo-${i}`} class="input tnum" type="number" min="0" max="100" value=${f.ownershipPct} onInput=${(e) => set(i, 'ownershipPct', e.target.value)} /></${Field}>
        <${Field} label="Gets % of payouts" id=${`fd-${i}`}><input id=${`fd-${i}`} class="input tnum" type="number" min="0" max="100" value=${f.distributionPct} onInput=${(e) => set(i, 'distributionPct', e.target.value)} /></${Field}>
        <${Button} size="sm" kind="ghost" icon="trash" title="Remove" onClick=${() => setFs(fs.filter((_, j) => j !== i))} /></div>`)}
      <div class="row"><${Button} size="sm" kind="ghost" icon="plus" onClick=${() => setFs([...fs, { id: `f${Date.now()}`, name: '', ownershipPct: 0, distributionPct: 0 }])}>Add founder</${Button}><span class="grow" /><span class=${ok ? 'faint' : ''} style=${ok ? '' : 'color:var(--coral-ink)'}>Ownership ${sum('ownershipPct')}% · payouts ${sum('distributionPct')}% ${ok ? '' : '(both must add up to 100%)'}</span></div>
      <div class="form-grid">
        <${Field} label=${mode === 'flat' ? 'Tax reserve (% of profit set aside)' : 'Flat tax reserve % (used only when Taxes is set to Flat)'} id="f-tax"><input id="f-tax" class="input tnum" type="number" min="0" max="80" value=${tax} onInput=${(e) => setTax(e.target.value)} /></${Field}>
        <${Field} label="Kept in the business (% of profit)" id="f-ret"><input id="f-ret" class="input tnum" type="number" min="0" max="80" value=${ret} onInput=${(e) => setRet(e.target.value)} /></${Field}>
      </div>
      <div class="faint" style="font-size:var(--fs-xs)">Payouts are what's left after the tax reserve and what the business keeps, split by each founder's payout %.${mode === 'flat' ? '' : ' Taxes are set to the real estimate, so the amount set aside comes from the taxes panel, not this %.'}${fs.some((f) => !String(f.name || '').trim()) ? ' Every founder needs a name.' : ''}</div>
    </div></${Modal}>`;
}

/** Log time spent per client (it shows as hours per client and cost per short). */
function HoursModal({ onClose, month }) {
  const { data: clients } = useApi('/api/clients', []);
  const { data: logs, reload } = useApi(`/api/timelogs?month=${month}`, []);
  const [f, setF] = useState({ clientId: '', hours: '', note: '', date: new Date().toISOString().slice(0, 10) });
  const add = () => act(() => api.post('/api/timelogs', { clientId: f.clientId || null, minutes: Math.round(Number(f.hours) * 60), note: f.note, date: f.date }), { ok: 'Logged' }).then(() => { setF({ ...f, hours: '', note: '' }); reload(); });
  const name = (id) => (clients || []).find((c) => c.id === id)?.name || 'Agency';
  return html`<${Modal} title="Log hours" icon="clock" onClose=${onClose} footer=${html`<${Button} kind="ghost" onClick=${onClose}>Done</${Button}><${Button} kind="primary" disabled=${!Number(f.hours)} onClick=${add}>Log it</${Button}>`}>
    <div class="form-grid">
      <${Field} label="Client" id="h-c"><select id="h-c" class="select" value=${f.clientId} onChange=${(e) => setF({ ...f, clientId: e.target.value })}><option value="">Agency (no client)</option>${(clients || []).map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select></${Field}>
      <${Field} label="Hours" id="h-h"><input id="h-h" class="input tnum" type="number" step="0.25" min="0" value=${f.hours} onInput=${(e) => setF({ ...f, hours: e.target.value })} placeholder="1.5" /></${Field}>
      <${Field} label="Date" id="h-d"><input id="h-d" class="input" type="date" value=${f.date} onInput=${(e) => setF({ ...f, date: e.target.value })} /></${Field}>
      <${Field} label="What for (optional)" id="h-n"><input id="h-n" class="input" value=${f.note} onInput=${(e) => setF({ ...f, note: e.target.value })} placeholder="Edited 6 shorts" /></${Field}>
    </div>
    ${(logs || []).length ? html`<div class="list" style="margin-top:10px">${logs.slice(0, 12).map((t) => html`<div class="list-row" style="cursor:pointer" title="Click to change the hours" onClick=${async (ev) => { if (ev.target.closest('button')) return; const v = await promptDialog({ title: 'Hours', label: `${name(t.clientId)} on ${t.date}`, value: String(Math.round((t.minutes / 60) * 100) / 100), confirm: 'Save' }); if (v != null && v !== '') act(() => api.patch(`/api/timelogs/${t.id}`, { minutes: Math.round(Number(v) * 60) }), { ok: 'Saved' }).then(reload); }}><span class="grow">${name(t.clientId)}${t.note ? ` · ${t.note}` : ''}</span><span class="faint">${t.date}</span><span class="tnum">${Math.round((t.minutes / 60) * 100) / 100} h</span><${Button} size="sm" kind="ghost" icon="trash" title="Remove" onClick=${() => act(() => api.del(`/api/timelogs/${t.id}`), { sound: 'tap' }).then(reload)} /></div>`)}</div>` : null}
  </${Modal}>`;
}

/** Add or edit an invoice: client, number, month, amount, status, due date and notes; delete it too. */
const ymAdd = (m, n) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const ymLabel = (m) => new Date(`${m}-15`).toLocaleString('en-US', { month: 'short', year: 'numeric' });

/** Click a client on Finance: what they pay, every payment (add, change, remove), what they still owe, in one window. */
function ClientMoney({ id, onClose }) {
  const { data: m, reload } = useApi(`/api/clients/${id}/money`, ['invoices', 'clients']);
  const cur = new Date().toISOString().slice(0, 7);
  const [pay, setPay] = useState(null);
  const [edit, setEdit] = useState(null); const [details, setDetails] = useState(false);
  if (details) return html`<${ClientEdit} id=${id} onClose=${() => { setDetails(false); reload(); }} />`;
  if (!m) return html`<${Modal} title="Loading…" onClose=${onClose}><${Loading} /></${Modal}>`;
  const f = pay || { amount: String(m.monthly || ''), count: '1', last: cur, date: new Date().toISOString().slice(0, 10), note: '' };
  const setF = (k) => (e) => setPay({ ...f, [k]: e.target.value });
  const n = Math.max(1, Math.min(24, Number(f.count) || 1)), amt = Number(String(f.amount).replace(/[^\d.]/g, '')) || 0;
  const months = Array.from({ length: n }, (_, i) => ymAdd(f.last, i - n + 1));
  const record = () => act(async () => {
    for (const per of months) await api.post('/api/invoices', { clientId: id, amount: amt, period: per, status: 'paid', paidAt: n === 1 ? f.date : `${per}-${String(Math.min(28, m.retainer?.billingDay || 1)).padStart(2, '0')}`, notes: f.note || 'Payment recorded on Finance' });
  }, { ok: n === 1 ? `Recorded ${money(amt)}` : `Recorded ${n} payments of ${money(amt)}` }).then(() => { setPay(null); reload(); });
  const patch = (i, body, ok = 'Saved') => act(() => api.patch(`/api/invoices/${i.id}`, body), { ok }).then(reload);
  const del = async (i) => { if (await confirmDialog({ title: `Remove this ${money(i.amount)} ${i.status === 'paid' ? 'payment' : 'invoice'}?`, text: 'It is taken out of your records and the totals.', confirm: 'Remove' })) act(() => api.del(`/api/invoices/${i.id}`), { ok: 'Removed' }).then(reload); };
  const setRetainer = async () => { const v = await promptDialog({ title: `What ${m.name} pays a month`, label: 'Dollars a month', value: String(m.monthly || ''), confirm: 'Save' }); if (v != null && v !== '') act(() => api.patch(`/api/clients/${id}`, { retainer: { amount: Number(String(v).replace(/[^\d.]/g, '')) || 0 } }), { ok: 'Saved' }).then(reload); };
  const setStatus = (status) => act(() => api.patch(`/api/clients/${id}`, { status }), { ok: 'Saved' }).then(reload);
  const paid = m.invoices.filter((i) => i.status === 'paid');
  const other = m.invoices.filter((i) => i.status !== 'paid' && i.status !== 'void');
  const Row = ({ i }) => edit === i.id
    ? html`<${InvEdit} i=${i} onSave=${(body) => { setEdit(null); patch(i, body); }} onCancel=${() => setEdit(null)} />`
    : html`<div class="list-row"><div class="grow"><b class="tnum">${money(i.amount)}</b> <span class="faint">for ${ymLabel(i.period)}${i.status === 'paid' && i.paidAt ? ` · paid ${new Date(i.paidAt + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''}${i.notes && i.notes !== 'Payment recorded on Finance' ? ` · ${i.notes}` : ''}</span></div>
      ${i.status !== 'paid' ? html`<${StatusBadge} status=${i.status} /><${Button} size="sm" kind="moss" onClick=${() => patch(i, { status: 'paid' }, 'Marked paid')}>Paid</${Button}>` : null}
      <${Button} size="sm" kind="ghost" icon="edit" onClick=${() => setEdit(i.id)} title="Change" /><${Button} size="sm" kind="ghost" icon="trash" onClick=${() => del(i)} title="Remove" /></div>`;
  return html`<${Modal} title=${m.name} icon="finance" wide onClose=${onClose} footer=${html`<${Button} kind="ghost" onClick=${() => { onClose(); navigate(`/clients/${id}?tab=money`); }}>Open their page</${Button}><${Button} kind="ghost" icon="edit" onClick=${() => setDetails(true)}>Edit details</${Button}><span class="grow" /><${Button} kind="primary" onClick=${onClose}>Done</${Button}>`}>
    <div class="cm-tiles">
      <button class="cm-tile" onClick=${setRetainer}><span>Pays a month ✎</span><b>${money(m.monthly)}</b><i>ARR ${money(m.monthly * 12)}</i></button>
      <div class="cm-tile"><span>Paid so far</span><b>${money(m.lifetime)}</b><i>${m.paidCount} payment${m.paidCount === 1 ? '' : 's'}</i></div>
      <div class=${'cm-tile' + (m.outstanding ? ' owe' : '')}><span>Still owes</span><b>${money(m.outstanding)}</b><i>${m.overdue.length ? `${m.overdue.length} overdue` : m.outstanding ? 'not late yet' : 'all paid up'}</i></div>
      <div class="cm-tile"><span>Status</span><select class="select" value=${m.status} onChange=${(e) => setStatus(e.target.value)}>${['active', 'paused', 'lead', 'churned', 'archived'].map((v) => html`<option value=${v}>${v[0].toUpperCase() + v.slice(1)}</option>`)}</select></div>
    </div>
    <div class="cm-pay">
      <b>Record a payment</b>
      <div class="cm-pay-row">
        <label>Amount<input class="input tnum" value=${f.amount} onInput=${setF('amount')} placeholder="1000" /></label>
        <label>How many<input class="input tnum" type="number" min="1" max="24" value=${f.count} onInput=${setF('count')} /></label>
        <label>${n === 1 ? 'For the month' : 'Last one for'}<input class="input" type="month" value=${f.last} onInput=${setF('last')} /></label>
        ${n === 1 ? html`<label>Paid on<input class="input" type="date" value=${f.date} onInput=${setF('date')} /></label>` : null}
        <label class="grow">Note<input class="input" value=${f.note} onInput=${setF('note')} placeholder="Venmo, check, wire…" /></label>
        <${Button} kind="primary" disabled=${!amt} onClick=${record}>Record</${Button}>
      </div>
      <div class="faint" style="font-size:var(--fs-xs)">${amt ? `${n} × ${money(amt)} = ${money(n * amt)}, for ${months.map(ymLabel).join(', ')}. ` : ''}Recorded payments count as paid invoices, so Finance, the money board and the taxes use them.</div>
    </div>
    ${other.length ? html`<div class="eyebrow" style="margin-top:4px">Waiting to be paid</div><div class="list">${other.map((i) => html`<${Row} i=${i} />`)}</div>` : null}
    <div class="eyebrow" style="margin-top:4px">Payments (${paid.length})</div>
    <div class="list">${paid.length ? paid.map((i) => html`<${Row} i=${i} />`) : html`<div class="list-row faint">No payments recorded yet.</div>`}</div>
  </${Modal}>`;
}

function InvEdit({ i, onSave, onCancel }) {
  const [f, setF] = useState({ amount: String(i.amount ?? ''), period: i.period || '', paidAt: i.paidAt || '', notes: i.notes || '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return html`<div class="list-row cm-edit"><input class="input tnum" value=${f.amount} onInput=${set('amount')} title="Amount" /><input class="input" type="month" value=${f.period} onInput=${set('period')} title="For the month" />${i.status === 'paid' ? html`<input class="input" type="date" value=${f.paidAt} onInput=${set('paidAt')} title="Paid on" />` : null}<input class="input grow" value=${f.notes} onInput=${set('notes')} placeholder="Note" /><${Button} size="sm" kind="primary" onClick=${() => onSave({ amount: Number(String(f.amount).replace(/[^\d.]/g, '')) || 0, period: f.period, notes: f.notes, ...(i.status === 'paid' && f.paidAt ? { paidAt: f.paidAt } : {}) })}>Save</${Button}><${Button} size="sm" kind="ghost" onClick=${onCancel}>Cancel</${Button}></div>`;
}

function InvoiceModal({ inv, onClose }) {
  const { data: clients } = useApi('/api/clients', []);
  const isEdit = !!inv.id;
  const [f, setF] = useState({ clientId: inv.clientId || '', number: inv.number || '', period: inv.period || new Date().toISOString().slice(0, 7), amount: String(inv.amount ?? ''), status: inv.status || 'draft', dueDate: inv.dueDate || '', notes: inv.notes || '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = () => act(() => (isEdit ? api.patch(`/api/invoices/${inv.id}`, { ...f, amount: Number(f.amount) || 0 }) : api.post('/api/invoices', { ...f, amount: Number(f.amount) || 0 })), { ok: isEdit ? 'Saved' : 'Invoice added' }).then(onClose);
  const del = async () => { if (await confirmDialog({ title: `Delete invoice ${inv.number}?`, text: 'It is removed from your records.', confirm: 'Delete' })) act(() => api.del(`/api/invoices/${inv.id}`), { ok: 'Deleted' }).then(onClose); };
  return html`<${Modal} title=${isEdit ? `Invoice ${inv.number}` : 'New invoice'} icon="finance" onClose=${onClose} footer=${html`${isEdit ? html`<${Button} kind="ghost" icon="trash" onClick=${del}>Delete</${Button}><span class="grow" />` : null}<${Button} kind="ghost" onClick=${onClose}>Cancel</${Button}><${Button} kind="primary" disabled=${!f.clientId} onClick=${save}>${isEdit ? 'Save' : 'Add'}</${Button}>`}>
    <div class="form-grid">
      <${Field} label="Client" id="iv-c"><select id="iv-c" class="select" value=${f.clientId} onChange=${set('clientId')}><option value="">Pick a client</option>${(clients || []).map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select></${Field}>
      ${isEdit ? html`<${Field} label="Number" id="iv-n"><input id="iv-n" class="input mono" value=${f.number} onInput=${set('number')} /></${Field}>` : null}
      <${Field} label="Month" id="iv-p"><input id="iv-p" class="input" type="month" value=${f.period} onInput=${set('period')} /></${Field}>
      <${Field} label="Amount (USD)" id="iv-a"><input id="iv-a" class="input tnum" type="number" value=${f.amount} onInput=${set('amount')} /></${Field}>
      <${Field} label="Status" id="iv-s"><select id="iv-s" class="select" value=${f.status} onChange=${set('status')}>${[['draft', 'Draft'], ['sent', 'Sent'], ['paid', 'Paid'], ['void', 'Cancelled']].map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select></${Field}>
      <${Field} label="Due" id="iv-d"><input id="iv-d" class="input" type="date" value=${f.dueDate} onInput=${set('dueDate')} /></${Field}>
    </div>
    <${Field} label="Notes" id="iv-no"><textarea id="iv-no" class="textarea" rows="2" value=${f.notes} onInput=${set('notes')} /></${Field}>
  </${Modal}>`;
}

/** Who has paid this month: every active client with what they owe for the month and one click to mark it paid. */
function PaidThisMonth({ month, perClient, invoices, open, after }) {
  const rows = perClient.filter((c) => c.status === 'active' || invoices.some((i) => i.clientId === c.id && i.period === month));
  if (!rows.length) return null;
  const label = new Date(`${month}-15`).toLocaleDateString([], { month: 'long', year: 'numeric' });
  const info = rows.map((c) => { const inv = invoices.filter((i) => i.clientId === c.id && i.period === month && i.status !== 'void'); const paid = inv.filter((i) => i.status === 'paid'); return { c, inv, paid, open: inv.filter((i) => i.status !== 'paid'), paidSum: paid.reduce((t, i) => t + (Number(i.amount) || 0), 0) }; });
  const expected = info.reduce((t, x) => t + (x.c.revenue || 0), 0), got = info.reduce((t, x) => t + x.paidSum, 0);
  const markPaid = (x) => act(async () => {
    if (x.open.length) { for (const i of x.open) await api.patch(`/api/invoices/${i.id}`, { status: 'paid' }); }
    else await api.post('/api/invoices', { clientId: x.c.id, amount: Math.max(0, (x.c.revenue || 0) - x.paidSum), period: month, status: 'paid', notes: 'Marked paid on Finance' });
  }, { ok: `${x.c.name} paid for ${label}` }).then(after);
  // Undo takes back the newest payment only: one this button recorded is removed, a real invoice goes back to sent.
  const undo = (x) => { const i = x.paid[0]; if (!i) return; act(() => (/Marked paid on Finance/.test(i.notes || '') ? api.del(`/api/invoices/${i.id}`) : api.patch(`/api/invoices/${i.id}`, { status: 'sent' })), { ok: `Took back ${money(i.amount)} from ${x.c.name}` }).then(after); };
  return html`<div class="panel" style="margin-top:14px"><div class="panel-head"><h4 class="grow">Who's paid for ${label}</h4><span class="faint tnum" style="font-size:var(--fs-sm)">${money(got)} of ${money(expected)} in · ${info.filter((x) => x.paidSum > 0).length} of ${info.length} clients</span></div>
    <div class="fin-paid">${info.map((x) => { const done = x.paidSum > 0 && x.paidSum >= (x.c.revenue || 0) * 0.999; return html`<div class=${'row-p' + (done ? ' done' : '')}>
      <button type="button" class="linkish" style="text-align:left;font-weight:700" title="Payments, what they owe, edit" onClick=${() => open(x.c.id)}>${x.c.name}</button>
      <span class="tnum hide-s"><${Editable} type="money" value=${x.c.revenue} title="What they pay a month: click to change" onSave=${(v) => api.patch(`/api/clients/${x.c.id}`, { retainer: { amount: v || 0 } }).then(after)} /></span>
      <span class="tnum">${x.paidSum ? html`<span class=${'badge ' + (done ? 'moss' : 'gold')}>Paid ${money(x.paidSum)}${done ? '' : ` of ${money(x.c.revenue || 0)}`}</span>` : x.open.length ? html`<span class="badge gold">Invoice ${x.open[0].status}</span>` : html`<span class="badge">Not yet</span>`}</span>
      <span class="acts">${done || (!x.open.length && !(x.c.revenue > x.paidSum)) ? null : html`<${Button} size="sm" kind="moss" icon="check" onClick=${() => markPaid(x)}>${x.paidSum && !x.open.length ? 'Paid the rest' : 'Paid'} ${money(x.open.length ? x.open.reduce((t, i) => t + (Number(i.amount) || 0), 0) : Math.max(0, (x.c.revenue || 0) - x.paidSum))}</${Button}>`}${x.paidSum ? html`<${Button} size="sm" kind="ghost" title=${`Take back the newest payment (${money(x.paid[0]?.amount || 0)})`} onClick=${() => undo(x)}>Undo</${Button}>` : null}<${Button} size="sm" kind="ghost" onClick=${() => open(x.c.id)}>Other amount…</${Button}></span></div>`; })}</div>
    <div class="faint" style="font-size:var(--fs-xs);padding:8px 16px 12px">Paid marks their invoice for this month paid (or records one at what they pay). "Other amount…" records a different payment or several months at once.</div></div>`;
}

/** Record a payment: pick the client first. */
function PickClient({ clients, onPick, onClose }) {
  const [q, setQ] = useState('');
  const list = clients.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase()));
  return html`<${Modal} title="Who paid?" icon="finance" onClose=${onClose}><div class="col" style="gap:10px">
    <input class="input" ref=${(el) => { if (el && !el.dataset.f) { el.dataset.f = 1; setTimeout(() => el.focus(), 30); } }} placeholder="Type a client's name" value=${q} onInput=${(e) => setQ(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && list[0]) onPick(list[0].id); }} />
    <div class="list">${list.map((c) => html`<button type="button" class="list-row" style="width:100%;text-align:left;border:0;background:none;cursor:pointer" onClick=${() => onPick(c.id)}><${Avatar} name=${c.name} size="sm" /><b class="grow">${c.name}</b><span class="faint tnum">${money(c.revenue)} a month</span></button>`)}
      ${!list.length ? html`<div class="list-row faint">No client by that name.</div>` : null}</div></div></${Modal}>`;
}
