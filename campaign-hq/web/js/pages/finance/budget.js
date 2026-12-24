// Finance, Budget (/finance/budget): a plan per spending category and month, what was spent against it and what is
// left. Type a number into any month to change it. A starter budget spreads one total over the months by the usual
// shares (mail, digital, field...), and a month can be copied to another. Data from /api/finance/budget (crates/finance).

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import {
  Page, Card, Stat, Button, IconButton, Badge, EmptyState, Skeleton, Segmented, Sheet, Field, MoneyInput, Select, Progress, Callout, Menu, toast,
} from '/js/ui/index.js';
import { BarChart } from '/js/lib/charts.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { money, moneyExact } from '/js/lib/format.js';
import { LIVE, LoadError, axisMoney, monthName, monthKey, addMonths, CatName } from './shared.js';

const KEY = 'hq.finance.budget';

export default function Budget() {
  useCss('/css/pages/finance.css');
  const s = useSession();
  const canEdit = s.can('edit_finance');
  const saved = (() => { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { return null; } })();
  const [start, setStart] = useState((saved && saved.start) || monthKey());
  const [len, setLen] = useState((saved && saved.len) || 3);
  useEffect(() => { try { sessionStorage.setItem(KEY, JSON.stringify({ start, len })); } catch { /* ignore */ } }, [start, len]);
  const to = addMonths(start, len - 1);
  const q = useApi('/api/finance/budget', { params: { from: start, to }, live: LIVE });
  const d = q.data;
  const [starter, setStarter] = useState(false);
  const [copy, setCopy] = useState(false);
  const cur = d && (d.totals.find((t) => t.month === d.current_month) || d.totals[0]);

  return html`<${Page} title="Budget" wide subtitle="Plan each month, then see what was spent and what is left."
    actions=${canEdit && html`<${Button} icon="calculator" onClick=${() => setStarter(true)}>Starter budget<//>
      <${Menu} label="More budget tools" align="end" trigger=${html`<${IconButton} icon="ellipsis" label="More budget tools" />`}
        items=${[{ label: 'Copy a month', icon: 'copy', onClick: () => setCopy(true) }]} />`}>
    <div class="fin-page">
      <div class="fin-toolbar">
        <div class="fin-monthpick" role="group" aria-label="Months shown">
          <${IconButton} icon="chevron-left" label="Earlier months" onClick=${() => setStart(addMonths(start, -1))} />
          <strong>${len === 1 ? monthName(start) : `${monthName(start, true)} to ${monthName(to, true)}`}</strong>
          <${IconButton} icon="chevron-right" label="Later months" onClick=${() => setStart(addMonths(start, 1))} />
        </div>
        <${Segmented} label="How many months" value=${len} onChange=${setLen}
          options=${[{ value: 1, label: '1 month' }, { value: 3, label: '3 months' }, { value: 6, label: '6 months' }, { value: 12, label: '12 months' }]} />
        ${start !== monthKey() && html`<${Button} variant="ghost" size="sm" onClick=${() => setStart(monthKey())}>This month<//>`}
      </div>
      ${q.error && !d ? html`<${LoadError} error=${q.error} reload=${q.reload} what="the budget" />` : html`
      <div class="fin-stats fin-stats--3">
        <${Stat} filled size="lg" tone="sage" class="fin-stats__key" label="Left to spend" loading=${!d} value=${d ? (d.budget_cents ? money(d.left_cents) : 'No plan yet') : null}
          sub=${d && d.budget_cents ? `Of ${money(d.budget_cents)} planned for these months` : ''} />
        <${Stat} label="Planned" icon="calculator" tone="sky" loading=${!d} value=${d ? money(d.budget_cents) : null}
          sub=${cur ? `${money(cur.budget_cents)} in ${monthName(cur.month)}` : ''} />
        <${Stat} label="Spent" icon="receipt" tone="peach" loading=${!d} value=${d ? money(d.spent_cents) : null}
          sub=${d && d.budget_cents ? `${Math.round((d.spent_cents / d.budget_cents) * 100)}% of the plan` : ''} />
      </div>`}
      ${d && d.uncategorized_cents > 0 && html`<${Callout} tone="warn" title=${`${money(d.uncategorized_cents)} spent with no category`}>
        It is not counted against any budget line. <a href="/finance/ledger">Give those payments a category</a>.<//>`}
      ${d && d.budget_cents === 0 && html`<${Callout} tone="info" title="No budget for these months yet">
        ${canEdit ? 'Type an amount into any month below, or use Starter budget to spread one total over the months.' : 'Someone who can edit finance can add one.'}<//>`}
      <${Card} title="Plan and spending by category" subtitle=${canEdit ? 'Type into a month to change its plan. It saves by itself.' : 'Spent against the plan'} flush>
        ${!d ? html`<div class="fin-pad"><${Skeleton} h=${280} /></div>` : html`<${BudgetGrid} d=${d} canEdit=${canEdit} />`}
      <//>
      ${d && d.rows.some((r) => r.budget_cents || r.spent_cents) && html`<${Card} title="Planned and spent" subtitle="For the months shown">
        <${BarChart} horizontal label="Planned and spent by category" yFormat=${axisMoney}
          categories=${d.rows.filter((r) => r.budget_cents || r.spent_cents).map((r) => r.name)}
          series=${[{ name: 'Planned', tone: 'sky', values: d.rows.filter((r) => r.budget_cents || r.spent_cents).map((r) => r.budget_cents) },
            { name: 'Spent', tone: 'peach', values: d.rows.filter((r) => r.budget_cents || r.spent_cents).map((r) => r.spent_cents) }]} />
      <//>`}
    </div>
    <${StarterSheet} open=${starter} onClose=${() => setStarter(false)} start=${start} />
    <${CopySheet} open=${copy} onClose=${() => setCopy(false)} months=${d ? d.months : [start]} />
  <//>`;
}

function BudgetGrid({ d, canEdit }) {
  const [all, setAll] = useState(false);
  const used = d.rows.filter((r) => r.budget_cents || r.spent_cents);
  const rows = all || used.length === 0 ? d.rows : used;
  const hidden = d.rows.length - rows.length;
  if (!d.rows.length) return html`<${EmptyState} icon="tags" title="No spending categories">Add them under Money in and out, Categories.<//>`;
  return html`<div class="fin-scroll"><table class="fin-grid">
    <thead><tr><th scope="col" class="fin-grid__cat">Category</th>
      ${d.months.map((m) => html`<th scope="col" key=${m} class=${m === d.current_month ? 'is-now' : ''}>${monthName(m, true)}</th>`)}
      ${d.months.length > 1 && html`<th scope="col">In all</th>`}</tr></thead>
    <tbody>${rows.map((r) => html`<tr key=${r.id} class=${r.over ? 'is-over' : ''}>
      <th scope="row" class="fin-grid__cat"><${CatName} name=${r.name} tone=${r.tone} /></th>
      ${r.cells.map((c) => html`<td key=${c.month} class=${c.month === d.current_month ? 'is-now' : ''}>
        <${Cell} cat=${r} cell=${c} canEdit=${canEdit} /></td>`)}
      ${d.months.length > 1 && html`<td><div class="fin-cellsum"><strong class="fin-num">${money(r.budget_cents)}</strong>
        <span class=${r.left_cents < 0 ? 'fin-bad' : 'fin-muted'}>${r.left_cents < 0 ? `${money(-r.left_cents)} over` : `${money(r.left_cents)} left`}</span></div></td>`}
    </tr>`)}
    ${d.uncategorized_cents > 0 && html`<tr><th scope="row" class="fin-grid__cat"><${CatName} /></th>
      ${d.uncategorized_cells.map((c) => html`<td key=${c.month} class=${c.month === d.current_month ? 'is-now' : ''}><div class="fin-cell"><span class="fin-muted">${c.spent_cents ? `${money(c.spent_cents)} spent` : 'Nothing spent'}</span></div></td>`)}
      ${d.months.length > 1 && html`<td><div class="fin-cellsum"><span class="fin-muted">${money(d.uncategorized_cents)} spent</span></div></td>`}</tr>`}</tbody>
    <tfoot><tr><th scope="row" class="fin-grid__cat">In all</th>
      ${d.totals.map((t) => html`<td key=${t.month}><div class="fin-cellsum"><strong class="fin-num">${money(t.budget_cents)}</strong>
        <span class="fin-muted">${money(t.spent_cents)} spent</span></div></td>`)}
      ${d.months.length > 1 && html`<td><div class="fin-cellsum"><strong class="fin-num">${money(d.budget_cents)}</strong><span class="fin-muted">${money(d.spent_cents)} spent</span></div></td>`}
    </tr></tfoot>
  </table></div>
  ${(hidden > 0 || all) && used.length > 0 && html`<div class="fin-pad"><${Button} size="sm" variant="ghost" icon=${all ? 'chevron-up' : 'chevron-down'} onClick=${() => setAll(!all)}>
    ${all ? 'Show only categories in use' : `Show ${hidden} more ${hidden === 1 ? 'category' : 'categories'} with no plan`}<//></div>`}`;
}

function Cell({ cat, cell, canEdit }) {
  const [v, setV] = useState(cell.budget_cents || null);
  const [state, setState] = useState('');
  const timer = useRef(null);
  const last = useRef(cell.budget_cents || 0);
  useEffect(() => { if (!timer.current) { setV(cell.budget_cents || null); last.current = cell.budget_cents || 0; } }, [cell.budget_cents]);
  const change = (c) => {
    setV(c);
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      timer.current = null;
      const cents = c || 0;
      if (cents === last.current) return;
      setState('saving');
      try {
        await api.put('/api/finance/budget', { category_id: cat.id, month: cell.month, amount_cents: cents }, { quiet: false });
        last.current = cents; setState('saved'); setTimeout(() => setState(''), 1200);
      } catch { setState('error'); }
    }, 700);
  };
  const over = cell.spent_cents > cell.budget_cents && cell.budget_cents > 0;
  const label = `${cat.name}, ${monthName(cell.month)}`;
  return html`<div class="fin-cell">
    ${canEdit ? html`<${MoneyInput} cents=${v} onChange=${change} aria-label=${`Plan for ${label}`} placeholder="0" class="fin-cell__input" />`
      : html`<strong class="fin-num">${money(cell.budget_cents)}</strong>`}
    <span class=${over ? 'fin-bad' : 'fin-muted'}>${cell.spent_cents ? `${money(cell.spent_cents)} spent` : 'Nothing spent'}${state === 'saving' ? ', saving' : state === 'saved' ? ', saved' : state === 'error' ? ', not saved' : ''}</span>
    ${cell.budget_cents > 0 && html`<${Progress} value=${cell.spent_cents} max=${cell.budget_cents} tone=${over ? 'rose' : 'sage'} showValue=${false} />`}
  </div>`;
}

function StarterSheet({ open, onClose, start }) {
  const st = useApi(open ? '/api/finance/settings' : null);
  const elMonth = st.data && st.data.election_date ? st.data.election_date.slice(0, 7) : addMonths(start, 11);
  const [total, setTotal] = useState(null);
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setFrom(start); setTo(''); } }, [open]);
  const end = to || elMonth;
  const months = []; for (let m = from; m <= end && months.length < 60; m = addMonths(m, 1)) months.push(m);
  const opts = []; for (let i = -6; i < 36; i++) { const m = addMonths(monthKey(), i); opts.push({ value: m, label: monthName(m) }); }
  const go = async () => {
    if (!total) { toast('Please enter the total you expect to spend.', { tone: 'warning' }); return; }
    setBusy(true);
    try {
      const r = await api.post('/api/finance/budget/starter', { total_cents: total, from, to: end });
      toast(`Spread ${money(total)} over ${r.months ? r.months.length : months.length} months.`, { tone: 'success' }); onClose();
    } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Starter budget" subtitle="One total, spread over the months by the usual shares."
    footer=${html`<div class="fin-sheet-foot"><span class="fin-grow"></span><${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${go}>Make the budget<//></div>`}>
    <div class="fin-form">
      <${Field} label="Total you expect to spend" hint="Your best guess for these months. You can change any month after."><${MoneyInput} cents=${total} onChange=${setTotal} /><//>
      <div class="fin-form__row">
        <${Field} label="From"><${Select} value=${from} onChange=${setFrom} options=${opts} /><//>
        <${Field} label="To" hint=${st.data && st.data.election_date ? 'Election month by default' : undefined}><${Select} value=${end} onChange=${setTo} options=${opts.some((o) => o.value === end) ? opts : [...opts, { value: end, label: monthName(end) }]} /><//>
      </div>
      ${total ? html`<p class="fin-note">About ${money(Math.round(total / Math.max(1, months.length)))} a month over ${months.length} months. Printing and mail gets a quarter, digital and field 15% each, staff and paid media 10% each, and the rest is shared out smaller. Categories already planned in those months get the new amounts.</p>` : null}
    </div>
  <//>`;
}

function CopySheet({ open, onClose, months }) {
  const [from, setFrom] = useState(months[0]);
  const [to, setTo] = useState(addMonths(months[0], 1));
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setFrom(months[0]); setTo(addMonths(months[0], 1)); } }, [open]);
  const opts = []; for (let i = -6; i < 36; i++) { const m = addMonths(monthKey(), i); opts.push({ value: m, label: monthName(m) }); }
  const go = async () => {
    if (from === to) { toast('Pick two different months.', { tone: 'warning' }); return; }
    setBusy(true);
    try { const r = await api.post('/api/finance/budget/copy', { from_month: from, to_month: to }); toast(`Copied ${r.copied} lines to ${monthName(to)}.`, { tone: 'success' }); onClose(); } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Copy a month" subtitle="Use one month's plan as the start for another."
    footer=${html`<div class="fin-sheet-foot"><span class="fin-grow"></span><${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${go}>Copy<//></div>`}>
    <div class="fin-form"><div class="fin-form__row">
      <${Field} label="Copy from"><${Select} value=${from} onChange=${setFrom} options=${opts} /><//>
      <${Field} label="To"><${Select} value=${to} onChange=${setTo} options=${opts} /><//>
    </div><p class="fin-note">Categories already planned in ${monthName(to)} take the copied amounts; others stay as they are.</p></div>
  <//>`;
}
