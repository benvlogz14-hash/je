// Finance, Forecast (/finance/forecast): money in the bank week by week to election day, if raising and spending keep
// their recent pace and the budget holds. Sliders try what-ifs right on the page (nothing is saved). Below it, the
// debts and loans, including money the candidate lent. Data from /api/finance/forecast and /debts (crates/finance).

import { html, useState, useMemo } from '/js/lib/html.js';
import {
  Page, Card, Stat, Button, Badge, EmptyState, Skeleton, Slider, Field, Input, Select, MoneyInput, DateInput, Textarea, Sheet, Callout,
  Table, Toggle, toast, confirm, usePhone,
} from '/js/ui/index.js';
import { LineChart } from '/js/lib/charts.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { money, moneyExact, plural, todayKey } from '/js/lib/format.js';
import { LIVE, LoadError, axisMoney, shortDay, useLists } from './shared.js';

const NO_CHANGE = { raise: 100, spend: 100, events: 100, extra: 0 };

/** The forecast again with the sliders applied. Pure, so the chart and table agree. */
export function whatIf(f, w) {
  let bal = f.start_cash_cents + (w.extra || 0);
  return f.weeks.map((x) => {
    const inn = Math.round((x.online_cents + x.monthly_donors_cents + x.checks_cents) * (w.raise / 100) + x.events_cents * (w.events / 100));
    const out = Math.round((x.budget_out_cents + x.bills_out_cents) * (w.spend / 100) + x.debts_due_cents);
    bal += inn - out;
    return { ...x, in_cents: inn, out_cents: out, balance_cents: bal };
  });
}

export default function Forecast() {
  useCss('/css/pages/finance.css');
  const s = useSession();
  const phone = usePhone();
  const canEdit = s.can('edit_finance');
  const q = useApi('/api/finance/forecast', { live: LIVE });
  const f = q.data;
  const [w, setW] = useState(NO_CHANGE);
  const [allWeeks, setAllWeeks] = useState(false);
  const set = (k) => (v) => setW((x) => ({ ...x, [k]: v }));
  const changed = w.raise !== 100 || w.spend !== 100 || w.events !== 100 || w.extra;
  const base = useMemo(() => (f ? whatIf(f, NO_CHANGE) : []), [f]);
  const weeks = useMemo(() => (f ? whatIf(f, w) : []), [f, w]);
  const end = weeks.length ? weeks[weeks.length - 1].balance_cents : 0;
  const low = weeks.reduce((m, x) => (!m || x.balance_cents < m.balance_cents ? x : m), null);
  const below = f ? weeks.find((x) => x.balance_cents < (f.reserve_cents || 0)) : null;
  const el = weeks.find((x) => x.election);

  return html`<${Page} title="Forecast" wide subtitle=${f && f.election_date ? `Money in the bank each week until election day, ${shortDay(f.election_date)}` : 'Money in the bank each week for the next six months'}>
    <div class="fin-page">
      ${q.error && !f ? html`<${LoadError} error=${q.error} reload=${q.reload} what="the forecast" />` : html`
      <div class="fin-stats">
        <${Stat} filled size="lg" tone="sage" class="fin-stats__key" label=${el ? 'Money on election day' : 'Money at the end'} loading=${!f}
          value=${f ? money(el ? el.balance_cents : end) : null} sub=${f ? (changed ? `${money((el ? el.balance_cents : end) - (base.find((x) => x.election) || base[base.length - 1] || {}).balance_cents)} from the what-ifs` : 'At the recent pace') : ''} />
        <${Stat} label="Lowest point" icon="trending-down" tone=${low && low.balance_cents < 0 ? 'rose' : 'butter'} loading=${!f}
          value=${low ? money(low.balance_cents) : null} sub=${low ? `Week of ${shortDay(low.week)}` : ''} />
        <${Stat} label="Raising a week" icon="hand-coins" tone="mint" loading=${!f}
          value=${f ? money(Math.round((f.pace.online_week_cents + f.pace.monthly_donors_week_cents + f.pace.checks_week_cents) * (w.raise / 100))) : null}
          sub=${f ? `${money(f.pace.online_week_cents)} online, ${money(f.pace.monthly_donors_week_cents)} monthly donors, ${money(f.pace.checks_week_cents)} checks` : ''} />
        <${Stat} label="Spending a week" icon="receipt" tone="peach" loading=${!f}
          value=${f ? money(Math.round((f.pace.burn_30d_cents / 30) * 7 * (w.spend / 100))) : null} sub="Over the last 30 days" />
      </div>`}
      ${below && html`<${Callout} tone=${below.balance_cents < 0 ? 'bad' : 'warning'} title=${below.balance_cents < 0 ? `Money runs out the week of ${shortDay(below.week)}` : `Below the safety cushion the week of ${shortDay(below.week)}`}>
        Raise more before then, move spending later, or lower the budget for those months.<//>`}
      <div class="fin-forecast">
        <${Card} title="Cash by week" subtitle=${changed ? 'The dashed line is the plan without the what-ifs' : 'If nothing changes'}>
          ${!f ? html`<${Skeleton} h=${300} />` : weeks.length === 0 ? html`<${EmptyState} icon="chart-line" title="Nothing to forecast yet" />` : html`<${LineChart} height=${300}
            label="Cash forecast by week" yFormat=${axisMoney}
            annotations=${el ? [{ x: shortDay(el.week), label: 'Election day' }] : []}
            goal=${f.reserve_cents ? { value: f.reserve_cents, label: `Safety cushion ${money(f.reserve_cents)}` } : null}
            series=${[{ name: changed ? 'With the what-ifs' : 'Money in the bank', tone: 'sage', points: weeks.map((x) => ({ x: shortDay(x.week), y: x.balance_cents })) },
              ...(changed ? [{ name: 'Plan', tone: 'slate', points: base.map((x) => ({ x: shortDay(x.week), y: x.balance_cents })) }] : [])]} />`}
        <//>
        <${Card} title="What if" subtitle="Nothing here is saved">
          <div class="fin-form">
            <${Field} label="Raising" hint="Share of the recent pace"><${Slider} value=${w.raise} min=${0} max=${200} step=${5} onChange=${set('raise')} format=${(v) => `${v}%`} /><//>
            <${Field} label="Spending" hint="Share of the budget"><${Slider} value=${w.spend} min=${0} max=${200} step=${5} onChange=${set('spend')} format=${(v) => `${v}%`} /><//>
            <${Field} label="Events reach their goal"><${Slider} value=${w.events} min=${0} max=${150} step=${5} onChange=${set('events')} format=${(v) => `${v}%`} /><//>
            <${Field} label="Extra money now" hint="A big check or a loan you expect."><${MoneyInput} cents=${w.extra || null} onChange=${(c) => set('extra')(c || 0)} /><//>
            ${changed ? html`<${Button} variant="ghost" icon="rotate-ccw" onClick=${() => setW(NO_CHANGE)}>Back to the plan<//>` : null}
          </div>
        <//>
      </div>
      ${f && html`<${Card} title="Week by week" flush subtitle=${allWeeks || weeks.length <= 12 ? `${weeks.length} weeks` : `The next 12 of ${weeks.length} weeks`}>
        <${Table} dense caption="Forecast week by week" rows=${allWeeks ? weeks : weeks.slice(0, 12)} rowKey="week" columns=${[
          { key: 'week', label: 'Week of', render: (x) => html`<span class="fin-num">${shortDay(x.week)}</span>${x.election ? html` <${Badge} tone="sky">Election<//>` : null}` },
          { key: 'in', label: 'Money in', num: true, render: (x) => moneyExact(x.in_cents) },
          { key: 'out', label: 'Money out', num: true, render: (x) => moneyExact(x.out_cents) },
          { key: 'bal', label: 'In the bank', num: true, render: (x) => html`<strong class=${x.balance_cents < 0 ? 'fin-bad' : ''}>${moneyExact(x.balance_cents)}</strong>` },
          ...(phone ? [] : [{ key: 'notes', label: 'What happens', render: (x) => weekNotes(x) }]),
        ]} />
        ${weeks.length > 12 && html`<div class="fin-pad"><${Button} size="sm" variant="ghost" icon=${allWeeks ? 'chevron-up' : 'chevron-down'} onClick=${() => setAllWeeks(!allWeeks)}>
          ${allWeeks ? 'Show the next 12 weeks only' : `Show all ${weeks.length} weeks`}<//></div>`}
      <//>`}
      ${f && html`<${Card} title="How this is worked out"><ul class="fin-list">${f.notes.map((n, i) => html`<li key=${i}>${n}</li>`)}</ul><//>`}
      <${Debts} canEdit=${canEdit} />
    </div>
  <//>`;
}

function weekNotes(x) {
  const parts = [];
  for (const e of x.events || []) parts.push(e.title ? `${e.title}${e.goal_cents ? `, goal ${money(e.goal_cents)}` : ''}` : 'A private event');
  if (x.debts_due_cents) parts.push(`${money(x.debts_due_cents)} in debts due`);
  if (x.bills_out_cents) parts.push(`${money(x.bills_out_cents)} in repeating bills`);
  return parts.length ? html`<span class="fin-muted">${parts.join('. ')}</span>` : null;
}

// ---- debts and loans ----

const KINDS = [{ value: 'candidate_loan', label: 'Loan from the candidate' }, { value: 'loan', label: 'Other loan' }, { value: 'unpaid_bill', label: 'Unpaid bill' }];

function Debts({ canEdit }) {
  const q = useApi('/api/finance/debts', { live: ['finance.debt.*'] });
  const [edit, setEdit] = useState(null);
  const d = q.data;
  const items = (d && d.items) || [];
  return html`<${Card} id="fin-debts" title="Debts and loans" subtitle=${d ? `${money(d.open_cents)} owed, ${money(d.candidate_loans_cents)} of it to the candidate` : 'What the campaign owes'}
    action=${canEdit && html`<${Button} size="sm" icon="plus" onClick=${() => setEdit({})}>Add<//>`} flush>
    <${Table} caption="Debts and loans" rows=${items} loading=${q.loading && !d} onRowClick=${canEdit ? setEdit : undefined}
      empty=${html`<${EmptyState} icon="circle-check" title="The campaign owes nothing">Add loans and unpaid bills here so the forecast counts them.<//>`}
      columns=${[
        { key: 'name', label: 'What', render: (x) => html`<div class="fin-cell2"><strong>${x.name}</strong><span>${(KINDS.find((k) => k.value === x.kind) || {}).label}${x.lender ? `, from ${x.lender}` : ''}</span></div>` },
        { key: 'due', label: 'Due', render: (x) => (x.closed_at ? html`<${Badge} tone="mint">Paid off<//>` : x.due_date ? shortDay(x.due_date) : html`<span class="fin-muted">No date</span>`) },
        { key: 'bal', label: 'Still owed', num: true, render: (x) => html`<span>${moneyExact(x.balance_cents)}</span>` },
      ]} />
    ${edit && html`<${DebtSheet} x=${edit} onClose=${() => { setEdit(null); q.reload(); }} />`}
  <//>`;
}

function DebtSheet({ x, onClose }) {
  const [f, setF] = useState({ name: x.name || '', kind: x.kind || 'unpaid_bill', lender: x.lender || '', original_cents: x.original_cents || null,
    balance_cents: x.id ? x.balance_cents : null, incurred_date: x.incurred_date || todayKey(), due_date: x.due_date || '', notes: x.notes || '' });
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF((y) => ({ ...y, [k]: v }));
  const body = () => ({ ...f, lender: f.lender || null, due_date: f.due_date || null, notes: f.notes || null,
    balance_cents: f.balance_cents === null ? f.original_cents : f.balance_cents });
  const save = async () => {
    if (!f.name.trim() || !f.original_cents) { toast('Please give it a name and an amount.', { tone: 'warning' }); return; }
    setBusy(true);
    try { if (x.id) await api.patch(`/api/finance/debts/${x.id}`, body()); else await api.post('/api/finance/debts', body()); toast('Saved.', { tone: 'success' }); onClose(); } finally { setBusy(false); }
  };
  const [pay, setPay] = useState(null); // { amount_cents, date, category_id } while recording a payment
  const [err, setErr] = useState('');
  const lists = useLists();
  const recordPayment = async () => {
    setBusy(true); setErr('');
    try {
      await api.patch(`/api/finance/debts/${x.id}`, { pay_cents: pay.amount_cents || 0, paid_on: pay.date || null, category_id: pay.category_id || null }, { quiet: true });
      toast(`Recorded ${moneyExact(pay.amount_cents)} paid. It is in Money in and out too.`, { tone: 'success' });
      onClose();
    } catch (ex) { setErr((ex && ex.message) || 'We could not record that payment.'); } finally { setBusy(false); }
  };
  const close = async () => {
    if (!(await confirm({ title: 'Mark it as paid without a payment?', body: 'Use this only if the payment is already in Money in and out, or the debt was forgiven.', confirmLabel: 'Mark as paid' }))) return;
    await api.patch(`/api/finance/debts/${x.id}`, { closed: true }); toast('Marked as paid off.', { tone: 'success' }); onClose();
  };
  const del = async () => {
    if (!(await confirm({ title: `Delete "${x.name}"?`, body: 'If it was paid back, record the payment instead, so the record stays.', confirmLabel: 'Delete', danger: true }))) return;
    await api.del(`/api/finance/debts/${x.id}`); toast('Deleted.'); onClose();
  };
  if (pay) {
    return html`<${Sheet} open onClose=${onClose} title="Record a payment" subtitle=${`${x.name}. ${moneyExact(x.balance_cents)} still owed.`}
      footer=${html`<div class="fin-sheet-foot"><${Button} variant="ghost" onClick=${() => { setPay(null); setErr(''); }}>Back<//><${Button} variant="ghost" onClick=${close}>Already recorded<//><span class="fin-grow"></span>
        <${Button} variant="primary" loading=${busy} onClick=${recordPayment}>Record the payment<//></div>`}>
      <div class="fin-form">
        ${err && html`<${Callout} tone="bad">${err}<//>`}
        <div class="fin-form__row">
          <${Field} label="Amount paid"><${MoneyInput} cents=${pay.amount_cents} onChange=${(v) => setPay({ ...pay, amount_cents: v })} /><//>
          <${Field} label="Paid on"><${DateInput} value=${pay.date} onChange=${(v) => setPay({ ...pay, date: v })} /><//>
        </div>
        ${x.kind === 'unpaid_bill' && html`<${Field} label="Category"><${Select} value=${pay.category_id} onChange=${(v) => setPay({ ...pay, category_id: v })}
          options=${[{ value: '', label: 'Pick later' }, ...lists.catOut.map((c) => ({ value: c.id, label: c.name }))]} /><//>`}
        <p class="fin-note">This adds the payment to Money in and out, and takes it off what is owed.</p>
      </div>
    <//>`;
  }
  return html`<${Sheet} open onClose=${onClose} title=${x.id ? 'Debt or loan' : 'Add a debt or loan'}
    footer=${html`<div class="fin-sheet-foot">${x.id && html`<${Button} variant="ghost" tone="rose" onClick=${del}>Delete<//>`}
      ${x.id && !x.closed_at && html`<${Button} icon="check" onClick=${() => setPay({ amount_cents: x.balance_cents, date: todayKey(), category_id: '' })}>Record a payment<//>`}<span class="fin-grow"></span>
      <${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//></div>`}>
    <div class="fin-form">
      <${Field} label="What it is"><${Input} value=${f.name} onInput=${set('name')} maxLength=${120} placeholder="Printer's invoice for the mailer" /><//>
      <div class="fin-form__row">
        <${Field} label="Kind"><${Select} value=${f.kind} onChange=${set('kind')} options=${KINDS} /><//>
        <${Field} label="Owed to" optional><${Input} value=${f.lender} onInput=${set('lender')} maxLength=${120} /><//>
      </div>
      ${f.kind === 'candidate_loan' && html`<${Callout} tone="info">Record the money itself under Money in and out as a candidate loan too. Paying it back is a payment with the "Paying back the candidate" category.<//>`}
      <div class="fin-form__row">
        <${Field} label="Amount at the start"><${MoneyInput} cents=${f.original_cents} onChange=${set('original_cents')} /><//>
        <${Field} label="Still owed" hint=${x.id ? undefined : 'Leave empty if none is paid yet.'}><${MoneyInput} cents=${f.balance_cents} onChange=${set('balance_cents')} /><//>
      </div>
      <div class="fin-form__row">
        <${Field} label="Started on"><${DateInput} value=${f.incurred_date} onChange=${set('incurred_date')} /><//>
        <${Field} label="Due" optional hint="The forecast takes it out that week."><${DateInput} value=${f.due_date} onChange=${(v) => set('due_date')(v || '')} /><//>
      </div>
      <${Field} label="Notes" optional><${Textarea} value=${f.notes} onInput=${set('notes')} rows=${3} maxLength=${500} /><//>
    </div>
  <//>`;
}
