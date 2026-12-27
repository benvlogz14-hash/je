// Finance, Reports (/finance/reports): reporting deadlines with bell reminders, a tie-out that fills in the report's
// lines from the books (FEC Form 3 first, or your state's layout), donors listed by name over the line, and payments
// listed for the report, each with a spreadsheet download. Data from /api/finance/periods and /reports/* (crates/finance).
// Donors by name need view_donors; viewers never ask for them.

import { html, useState, useEffect } from '/js/lib/html.js';
import {
  Page, Card, Stat, Button, Badge, EmptyState, Skeleton, Segmented, Sheet, Field, Input, Select, DateInput, Textarea, Callout, Table,
  List, ListRow, Icon, toast, confirm, usePhone,
} from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useRoute, setQuery, navigate } from '/js/lib/router.js';
import { useCss } from '/js/lib/css.js';
import { money, moneyExact, plural, todayKey } from '/js/lib/format.js';
import { LIVE, LoadError, shortDay, daysWords, csvHref, monthBounds, monthKey } from './shared.js';

const STATUS = { open: ['Open', 'sky'], due: ['Due soon', 'butter'], late: ['Late', 'rose'], filed: ['Filed', 'mint'] };

export default function Reports() {
  useCss('/css/pages/finance.css');
  const s = useSession();
  const route = useRoute();
  const view = (route.query && route.query.view) || 'deadlines';
  const canDonors = s.can('view_donors');
  const small = usePhone();
  const views = [
    { value: 'deadlines', label: small ? 'Dates' : 'Deadlines' }, { value: 'tieout', label: small ? 'Numbers' : 'Report numbers' },
    ...(canDonors ? [{ value: 'donors', label: small ? 'Donors' : 'Donors by name' }] : []), { value: 'payments', label: 'Payments' },
  ];
  const periods = useApi('/api/finance/periods', { live: ['finance.period.*'] });
  const [range, setRange] = useState(null); // { period_id } | { from, to }
  useEffect(() => {
    if (!range && periods.data) {
      const up = periods.data.upcoming;
      setRange(up ? { period_id: up.id, from: up.start_date, to: up.end_date } : monthBounds(monthKey()));
    }
  }, [periods.data]);

  return html`<${Page} title="Reports" wide subtitle="Deadlines, the numbers for each report and the lists that go with them.">
    <div class="fin-page">
      <div class="fin-toolbar">
        <${Segmented} label="Show" value=${views.some((v) => v.value === view) ? view : 'deadlines'} onChange=${(v) => setQuery({ view: v === 'deadlines' ? null : v })} options=${views} />
        ${view !== 'deadlines' && range && html`<${RangePick} periods=${(periods.data && periods.data.items) || []} range=${range} onChange=${setRange} />`}
      </div>
      ${view === 'deadlines' && html`<${Deadlines} q=${periods} canEdit=${s.can('edit_finance')} />`}
      ${view === 'tieout' && range && html`<${Tieout} range=${range} canEdit=${s.can('edit_finance')} />`}
      ${view === 'donors' && canDonors && range && html`<${Itemized} range=${range} canExport=${s.can('export_data')} />`}
      ${view === 'payments' && range && html`<${Payments} range=${range} canExport=${s.can('export_data')} />`}
    </div>
  <//>`;
}

function RangePick({ periods, range, onChange }) {
  const opts = [...periods.map((p) => ({ value: p.id, label: `${p.name} (${shortDay(p.start_date)} to ${shortDay(p.end_date)})` })), { value: 'custom', label: 'Pick dates' }];
  const cur = range.period_id || 'custom';
  return html`<div class="fin-rangepick">
    <${Select} value=${cur} aria-label="Report dates" options=${opts} onChange=${(v) => {
      if (v === 'custom') onChange({ from: range.from, to: range.to });
      else { const p = periods.find((x) => x.id === v); onChange({ period_id: p.id, from: p.start_date, to: p.end_date }); }
    }} />
    ${cur === 'custom' && html`<div class="fin-dates">
      <${DateInput} value=${range.from} onChange=${(v) => v && onChange({ ...range, from: v })} aria-label="From" />
      <span class="fin-muted">to</span>
      <${DateInput} value=${range.to} onChange=${(v) => v && onChange({ ...range, to: v })} aria-label="To" />
    </div>`}
  </div>`;
}

const rangeParams = (r) => (r.period_id ? { period_id: r.period_id } : { from: r.from, to: r.to });
const datesOnly = (r) => ({ from: r.from, to: r.to });

// ---- deadlines ----

function Deadlines({ q, canEdit }) {
  const [edit, setEdit] = useState(null);
  const [presets, setPresets] = useState(false);
  const phone = usePhone();
  const d = q.data;
  // Open ones first, soonest due on top; then filed ones, the most recent first.
  const items = d ? [...d.items].sort((a, b) => (a.status === 'filed') - (b.status === 'filed')
    || (a.status === 'filed' ? b.due_date.localeCompare(a.due_date) : a.due_date.localeCompare(b.due_date))) : [];
  const up = d && d.upcoming;
  const file = async (p, filed) => {
    await api.post(`/api/finance/periods/${p.id}/file`, { filed });
    toast(filed ? `${p.name} marked filed. A copy of its numbers was kept.` : `${p.name} is open again.`, { tone: 'success' });
  };
  return html`
    ${up && html`<div class="fin-stats fin-stats--3">
      <${Stat} filled size="lg" tone="sage" class="fin-stats__key" label="Next report due" value=${shortDay(up.due_date)}
        sub=${`${up.name}, ${daysWords(up.days_left)}. Covers ${shortDay(up.start_date)} to ${shortDay(up.end_date)}.`} />
      <${Stat} label="Reports still open" icon="calendar-clock" tone="butter" value=${String(items.filter((p) => p.status !== 'filed').length)} />
      <${Stat} label="Filed" icon="file-check" tone="mint" value=${String(items.filter((p) => p.status === 'filed').length)} />
    </div>`}
    <${Card} title="Reporting deadlines" subtitle="The bell reminds everyone 7, 3 and 1 days before each one" flush
      action=${canEdit && html`<div class="fin-row"><${Button} size="sm" icon="calendar-plus" onClick=${() => setPresets(true)}>Add a year of dates<//>
        <${Button} size="sm" icon="plus" onClick=${() => setEdit({})}>Add one<//></div>`}>
      <${Table} caption="Reporting deadlines" rows=${items} loading=${q.loading && !d} onRowClick=${canEdit ? setEdit : undefined}
        empty=${html`<${EmptyState} icon="calendar-clock" title="No report dates yet"
          action=${canEdit && html`<${Button} icon="calendar-plus" onClick=${() => setPresets(true)}>Add a year of dates<//>`}>Add your state's or the FEC's calendar to get reminders.<//>`}
        columns=${[
          { key: 'name', label: 'Report', render: (p) => html`<div class="fin-cell2"><strong>${p.name}</strong><span>${shortDay(p.start_date)} to ${shortDay(p.end_date)}</span></div>` },
          { key: 'due', label: 'Due', render: (p) => html`<div class="fin-cell2"><strong class="fin-num">${shortDay(p.due_date)}</strong><span>${p.status === 'filed' ? `Filed ${p.filed_at ? shortDay(p.filed_at.slice(0, 10)) : ''}` : daysWords(p.days_left)}</span></div>` },
          { key: 'status', label: 'Status', render: (p) => html`<${Badge} tone=${STATUS[p.status][1]}>${STATUS[p.status][0]}<//>` },
          ...(canEdit ? [{ key: 'act', label: html`<span class="hq-sr">Actions</span>`, align: 'right', render: (p) => html`<${Button} size="sm" variant="ghost"
            icon=${p.status === 'filed' ? 'rotate-ccw' : 'check'} onClick=${() => file(p, p.status !== 'filed')}>${p.status === 'filed' ? (phone ? 'Reopen' : 'Mark as not filed') : (phone ? 'Filed' : 'Mark as filed')}<//>` }] : []),
        ]} />
    <//>
    ${edit && html`<${PeriodSheet} p=${edit} onClose=${() => { setEdit(null); q.reload(); }} />`}
    <${PresetSheet} open=${presets} onClose=${() => { setPresets(false); q.reload(); }} />`;
}

function PeriodSheet({ p, onClose }) {
  const [f, setF] = useState({ name: p.name || '', start_date: p.start_date || '', end_date: p.end_date || '', due_date: p.due_date || '', report_code: p.report_code || '', notes: p.notes || '' });
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v || '' }));
  const save = async () => {
    if (!f.name.trim() || !f.start_date || !f.end_date || !f.due_date) { toast('Please fill in the name and all three dates.', { tone: 'warning' }); return; }
    setBusy(true);
    const body = { ...f, report_code: f.report_code || null, notes: f.notes || null };
    try { if (p.id) await api.patch(`/api/finance/periods/${p.id}`, body); else await api.post('/api/finance/periods', body); toast('Saved.', { tone: 'success' }); onClose(); } finally { setBusy(false); }
  };
  const del = async () => {
    if (!(await confirm({ title: `Delete "${p.name}"?`, body: 'Only the deadline goes. No money changes.', confirmLabel: 'Delete', danger: true }))) return;
    await api.del(`/api/finance/periods/${p.id}`); toast('Deleted.'); onClose();
  };
  return html`<${Sheet} open onClose=${onClose} title=${p.id ? 'Report deadline' : 'Add a report deadline'}
    footer=${html`<div class="fin-sheet-foot">${p.id && html`<${Button} variant="ghost" tone="rose" onClick=${del}>Delete<//>`}<span class="fin-grow"></span>
      <${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//></div>`}>
    <div class="fin-form">
      <${Field} label="Name"><${Input} value=${f.name} onInput=${set('name')} maxLength=${80} placeholder="Q1 2027 report" /><//>
      <div class="fin-form__row">
        <${Field} label="Covers from"><${DateInput} value=${f.start_date} onChange=${set('start_date')} /><//>
        <${Field} label="Covers to"><${DateInput} value=${f.end_date} onChange=${set('end_date')} /><//>
        <${Field} label="Due"><${DateInput} value=${f.due_date} onChange=${set('due_date')} /><//>
      </div>
      <${Field} label="Report code" optional hint="Such as Q1 or 12G, if your filing system asks."><${Input} value=${f.report_code} onInput=${set('report_code')} maxLength=${12} /><//>
      <${Field} label="Notes" optional><${Textarea} value=${f.notes} onInput=${set('notes')} rows=${3} maxLength=${500} /><//>
    </div>
  <//>`;
}

function PresetSheet({ open, onClose }) {
  const s = useSession();
  const [profile, setProfile] = useState(String((s.campaign && s.campaign.state) || '').toUpperCase() === 'CO' ? 'co' : 'fec');
  const [year, setYear] = useState(Number(todayKey().slice(0, 4)) + 1);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { const r = await api.post('/api/finance/periods/presets', { profile, year: Number(year) }); toast(r.added ? `Added ${plural(r.added, 'report date')} for ${r.year}.` : 'Those dates were already there.', { tone: 'success' }); onClose(); } finally { setBusy(false); }
  };
  const ys = []; const thisYear = Number(todayKey().slice(0, 4)); for (let y = thisYear - 1; y <= thisYear + 3; y++) ys.push({ value: y, label: String(y) });
  return html`<${Sheet} open=${open} onClose=${onClose} title="Add a year of report dates"
    footer=${html`<div class="fin-sheet-foot"><span class="fin-grow"></span><${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${go}>Add the dates<//></div>`}>
    <div class="fin-form">
      <${Field} label="Which calendar"><${Select} value=${profile} onChange=${setProfile} options=${[
        { value: 'fec', label: 'Federal (FEC), House and Senate' }, { value: 'co', label: 'Colorado (Secretary of State)' }, { value: 'ct', label: 'Connecticut (SEEC)' }, { value: 'ny', label: 'New York (Board of Elections)' }]} /><//>
      <${Field} label="Year"><${Select} value=${year} onChange=${setYear} options=${ys} /><//>
      <${Callout} tone="warn" title="Check these dates with your treasurer">The calendar follows the usual pattern for each office. Special elections and primaries can add reports. Dates already on the list are skipped.<//>
    </div>
  <//>`;
}

// ---- tie-out ----

function Tieout({ range, canEdit }) {
  const [profile, setProfile] = useState('fec');
  const q = useApi('/api/finance/reports/tieout', { params: { ...rangeParams(range), ...(profile === 'state' ? { profile: 'state' } : {}) }, live: LIVE });
  const [layout, setLayout] = useState(false);
  const d = q.data;
  const sections = d ? [...new Set(d.lines.map((l) => l.section))] : [];
  const bad = d ? d.checks.filter((c) => !c.ok).length : 0;
  return html`
    <div class="fin-toolbar">
      <${Segmented} label="Layout" value=${profile} onChange=${setProfile} options=${[{ value: 'fec', label: 'FEC Form 3' }, { value: 'state', label: 'State layout' }]} />
      ${profile === 'state' && canEdit && html`<${Button} size="sm" icon="pencil" onClick=${() => setLayout(true)}>Change the state layout<//>`}
    </div>
    ${q.error && !d ? html`<${LoadError} error=${q.error} reload=${q.reload} what="the report numbers" />` : !d ? html`<${Skeleton} h=${320} />` : html`
    <div class="fin-stats fin-stats--3">
      <${Stat} filled size="lg" tone=${bad ? 'rose' : 'sage'} class="fin-stats__key" label=${bad ? `${plural(bad, 'thing')} to fix before filing` : 'Ready to copy into the report'}
        value=${bad ? `${d.checks.length - bad} of ${d.checks.length} checks pass` : 'Every check passes'} sub=${`${shortDay(d.from)} to ${shortDay(d.to)}`} />
      <${Stat} label="Cash at the end" icon="landmark" tone="sky" value=${money(d.period.cash_end)} sub=${`Started at ${money(d.period.cash_start)}`} />
      <${Stat} label="Money in, money out" icon="arrow-left-right" tone="butter" value=${money(d.period.total_receipts)} sub=${`${money(d.period.total_disbursements)} out`} />
    </div>
    <${Card} title="Checks">
      <ul class="fin-checks">${d.checks.map((c, i) => html`<li key=${i} class=${c.ok ? 'is-ok' : 'is-bad'}>
        <${Icon} name=${c.ok ? 'circle-check' : 'circle-alert'} size=${20} /><div><strong>${c.title}</strong><span>${c.detail}</span></div></li>`)}</ul>
    <//>
    <${Card} title=${profile === 'state' ? (d.profile && d.profile.name) || 'State layout' : 'FEC Form 3, summary page'} subtitle="This period and the cycle so far" flush>
      <div class="fin-scroll"><table class="fin-lines">
        <thead><tr><th scope="col">Line</th><th scope="col">What</th><th scope="col" class="is-num">This period</th><th scope="col" class="is-num">Cycle so far</th></tr></thead>
        ${sections.map((sec) => html`<tbody key=${sec}><tr class="fin-lines__sec"><th colspan="4" scope="rowgroup">${sec}</th></tr>
          ${d.lines.filter((l) => l.section === sec).map((l) => html`<tr key=${l.line}><td class="fin-num">${l.line}</td><td>${l.label}</td>
            <td class="is-num fin-num">${moneyExact(l.period_cents)}</td><td class="is-num fin-num">${moneyExact(l.cycle_cents)}</td></tr>`)}</tbody>`)}
      </table></div>
    <//>
    <${Card} title="How these were counted"><ul class="fin-list">${d.notes.map((n, i) => html`<li key=${i}>${n}</li>`)}
      <li>"Cycle so far" counts from ${shortDay(d.cycle_from)} (the cycle start, or the start of this period if that is earlier). Change the cycle start under Limits and rules.</li></ul><//>`}
    ${layout && html`<${LayoutSheet} onClose=${() => { setLayout(false); q.reload(); }} />`}`;
}

function LayoutSheet({ onClose }) {
  const q = useApi('/api/finance/reports/profiles/state');
  const [p, setP] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (q.data && !p) setP(JSON.parse(JSON.stringify(q.data.profile))); }, [q.data]);
  const sources = (q.data && q.data.sources) || [];
  const setLine = (i, patch) => setP((x) => ({ ...x, lines: x.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));
  const save = async () => {
    setBusy(true);
    try { await api.put('/api/finance/reports/profiles/state', p); toast('Layout saved.', { tone: 'success' }); onClose(); } finally { setBusy(false); }
  };
  return html`<${Sheet} open onClose=${onClose} title="State report layout" size="lg" subtitle="Name each line the way your state's form does, and pick what adds up into it."
    footer=${html`<div class="fin-sheet-foot"><${Button} variant="ghost" icon="plus" onClick=${() => setP((x) => ({ ...x, lines: [...x.lines, { code: String(x.lines.length + 1), label: '', sources: [] }] }))}>Add a line<//>
      <span class="fin-grow"></span><${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//></div>`}>
    ${!p ? html`<${Skeleton} lines=${8} />` : html`<div class="fin-form">
      <div class="fin-form__row"><${Field} label="Form name"><${Input} value=${p.name || ''} onInput=${(v) => setP((x) => ({ ...x, name: v }))} maxLength=${80} /><//></div>
      ${p.lines.map((l, i) => html`<fieldset class="fin-fieldset" key=${i}><legend>Line ${l.code || i + 1}</legend>
        <div class="fin-form__row fin-form__row--line">
          <${Field} label="Line"><${Input} value=${l.code} onInput=${(v) => setLine(i, { code: v })} maxLength=${10} /><//>
          <${Field} label="What it is called"><${Input} value=${l.label} onInput=${(v) => setLine(i, { label: v })} maxLength=${120} /><//>
        </div>
        <div class="fin-chips" role="group" aria-label=${`What adds up into line ${l.code}`}>${sources.map((s) => {
          const on = l.sources.includes(s.key);
          return html`<button type="button" key=${s.key} class=${`fin-pick${on ? ' is-on' : ''}`} aria-pressed=${on}
            onClick=${() => setLine(i, { sources: on ? l.sources.filter((k) => k !== s.key) : [...l.sources, s.key] })}>${s.label}</button>`;
        })}</div>
        <${Button} size="sm" variant="ghost" tone="rose" onClick=${() => setP((x) => ({ ...x, lines: x.lines.filter((_, j) => j !== i) }))}>Remove this line<//>
      </fieldset>`)}
    </div>`}
  <//>`;
}

// ---- lists ----

function Itemized({ range, canExport }) {
  const q = useApi('/api/finance/reports/itemized', { params: datesOnly(range), live: LIVE });
  const d = q.data;
  const items = (d && d.items) || [];
  const missing = items.filter((r) => r.missing_details).length;
  return html`<${Card} title="Donors listed by name" flush
    subtitle=${d ? `Everyone whose gifts this cycle add up to more than ${money(d.itemize_cents)}. ${plural(items.length, 'gift')} in these dates.` : ''}
    action=${canExport && html`<${Button} size="sm" icon="download" href=${csvHref('/api/finance/reports/itemized/export', datesOnly(range))} download>Spreadsheet<//>`}>
    ${missing > 0 && html`<div class="fin-pad"><${Callout} tone="warn" title=${`${plural(missing, 'gift is', 'gifts are')} missing an employer or job`}>Ask those donors. See Limits and rules for the 30-day timer.<//></div>`}
    ${q.error && !d ? html`<${LoadError} error=${q.error} reload=${q.reload} what="the list" />` : html`<${Table} caption="Donors listed by name" rows=${items} rowKey=${(r, i) => `${r.name}-${r.date}-${i}`} loading=${q.loading && !d}
      empty=${html`<${EmptyState} icon="users" title="Nobody over the line in these dates" />`}
      columns=${[
        { key: 'name', label: 'Donor', render: (r) => html`<div class="fin-cell2"><strong>${r.name}</strong><span>${[r.addr1, r.city, r.state, r.zip].filter(Boolean).join(', ')}</span></div>` },
        { key: 'job', label: 'Employer and job', render: (r) => (r.missing_details ? html`<${Badge} tone="rose">Missing<//>` : html`<div class="fin-cell2"><span>${r.employer}</span><span>${r.occupation}</span></div>`) },
        { key: 'date', label: 'Date', render: (r) => html`<span class="fin-num">${shortDay(r.date)}</span>` },
        { key: 'amt', label: 'Gift', num: true, render: (r) => moneyExact(r.amount_cents) },
        { key: 'agg', label: 'Cycle total', num: true, render: (r) => moneyExact(r.aggregate_cents) },
      ]} />`}
  <//>`;
}

function Payments({ range, canExport }) {
  const q = useApi('/api/finance/reports/disbursements', { params: datesOnly(range), live: LIVE });
  const d = q.data;
  return html`
    ${d && d.weak > 0 && html`<${Callout} tone="warn" title=${`${plural(d.weak, 'payment needs', 'payments need')} a clearer purpose`}>
      Words like "misc" or "supplies" are not enough for a report. Say what it was, such as "Printing yard signs".<//>`}
    <${Card} title="Spending by category" subtitle=${d ? `${money(d.total_cents)} in these dates` : ''} flush>
      <${Table} caption="Spending by category" rows=${(d && d.by_category) || []} rowKey="name" loading=${q.loading && !d}
        empty=${html`<${EmptyState} icon="receipt" title="No payments in these dates" />`}
        columns=${[
          { key: 'name', label: 'Category', render: (r) => html`<span class="fin-cat"><span class="fin-dot" data-tone=${r.tone || 'slate'}></span><span>${r.name}</span></span>` },
          { key: 'line', label: 'Report line', render: (r) => (r.report_line ? r.report_line : html`<${Badge} tone="butter">Not set<//>`) },
          { key: 'n', label: 'Payments', num: true, render: (r) => (r.payments === null ? '' : String(r.payments)) },
          { key: 'cents', label: 'Amount', num: true, render: (r) => moneyExact(r.cents) },
        ]} />
    <//>
    <${Card} title="Payments listed on the report" flush
      subtitle=${d ? `Each payee who got more than ${money(d.itemize_cents)} this cycle` : ''}
      action=${canExport && html`<${Button} size="sm" icon="download" href=${csvHref('/api/finance/reports/disbursements/export', datesOnly(range))} download>Spreadsheet<//>`}>
      <${Table} caption="Payments listed on the report" rows=${(d && d.itemized) || []} loading=${q.loading && !d}
        onRowClick=${(r) => r.id && navigate(`/finance/ledger?open=${encodeURIComponent(r.id)}`)}
        empty=${html`<${EmptyState} icon="list" title="No payee over the line in these dates" />`}
        columns=${[
          { key: 'payee', label: 'Paid to', render: (r) => html`<div class="fin-cell2"><strong>${r.payee || 'Not named'}</strong><span>${[r.addr1, r.city, r.state].filter(Boolean).join(', ') || 'No address yet'}</span></div>` },
          { key: 'memo', label: 'Purpose', render: (r) => html`<div class="fin-cell2"><span>${r.memo || 'Not given'}</span>${r.weak_purpose ? html`<${Badge} tone="butter">Too vague<//>` : null}</div>` },
          { key: 'date', label: 'Date', render: (r) => html`<span class="fin-num">${shortDay(r.date)}</span>` },
          { key: 'amt', label: 'Amount', num: true, render: (r) => moneyExact(r.amount_cents) },
        ]} />
    <//>`;
}
