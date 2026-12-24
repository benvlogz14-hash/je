// Finance, Compliance (/finance/compliance): the rules the campaign follows (Federal, Colorado or its own figures),
// the checks on every gift with what to do and by when, the compliance calendar, a report preview with draft
// exports for the treasurer, letters to copy, and the "Paid for by" helper. Data from /api/finance/compliance
// (crates/finance/src/compliance). Campaign HQ checks, warns and drafts; the treasurer reviews and files.
// Who sees what is decided by the server: editors see everything, the candidate a summary, viewers counts only.

import { html, useState, useEffect } from '/js/lib/html.js';
import {
  Page, Card, Stat, Button, Badge, EmptyState, Skeleton, Sheet, Field, Input, Select, MoneyInput, DateInput, Callout, Table,
  Icon, Segmented, Textarea, CopyButton, KeyValue, toast, prompt,
} from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { money, moneyExact, plural } from '/js/lib/format.js';
import { LoadError, shortDay, dayWithYear, daysWords, csvHref } from './shared.js';

const LIVE_C = ['finance.*', 'actblue.*'];
const NOTE = 'Not legal advice. Your treasurer files and is responsible.';
const RULE_SETS = [
  { value: 'federal', label: 'Federal (FEC)' },
  { value: 'colorado', label: 'Colorado state office' },
  { value: 'custom', label: 'Other state' },
];
const KIND = {
  over_limit: ['Over the limit', 'scale'], details: ['Donor details', 'id-card'], prohibited: ['Check the source', 'shield-alert'],
  llc: ['LLC gift', 'building-2'], notice: ['Late gift notice', 'timer'], duplicate: ['Maybe entered twice', 'copy'],
};
const SEV = { high: ['rose', 'High risk'], medium: ['butter', 'Check soon'], low: ['sky', 'Worth a look'] };
const CODES = [
  { value: 'Q1', label: 'April quarterly (Q1)' }, { value: 'Q2', label: 'July quarterly (Q2)' }, { value: 'Q3', label: 'October quarterly (Q3)' },
  { value: 'YE', label: 'Year-end' }, { value: '12P', label: 'Pre-primary' }, { value: '12G', label: 'Pre-general' }, { value: '30G', label: 'Post-general' },
];

const thr = (t) => (t ? (t.inclusive ? `${money(t.cents)} or more` : `Over ${money(t.cents)}`) : '');
const dueBadge = (n) => (n === null || n === undefined ? null
  : html`<${Badge} tone=${n < 0 ? 'rose' : n <= 3 ? 'rose' : n <= 7 ? 'butter' : 'sky'}>${n < 0 ? `${-n} days late` : `Due ${daysWords(n)}`}<//>`);

export default function Compliance() {
  useCss('/css/pages/finance.css');
  const s = useSession();
  const canEdit = s.can('edit_finance');
  const ov = useApi('/api/finance/compliance', { live: LIVE_C });
  const [rulesOpen, setRulesOpen] = useState(false);
  const d = ov.data;

  return html`<${Page} title="Compliance" wide subtitle="Checks on every gift, what to fix and by when, and drafts for your treasurer.">
    <div class="fin-page comp-page">
      <p class="comp-note" role="note"><${Icon} name="info" size=${16} /> ${NOTE}</p>
      ${ov.error && !d ? html`<${LoadError} error=${ov.error} reload=${ov.reload} what="compliance" />`
        : !d ? html`<${Card}><${Skeleton} lines=${6} /><//>`
        : html`
          ${!d.chosen && html`<${Callout} tone="warn" title="Pick the rules your campaign follows">
            ${canEdit ? 'Federal, Colorado or your own state\'s figures. The checks below use the defaults until you pick.' : 'Someone who can edit finance picks them.'}
            ${canEdit && html`<div class="comp-gap"><${Button} size="sm" variant="primary" onClick=${() => setRulesOpen(true)}>Pick the rules<//></div>`}<//>`}
          <${Stats} d=${d} />
          ${d.access === 'full' ? html`<${Issues} d=${d} canEdit=${canEdit} reload=${ov.reload} />`
            : html`<${Card} title="Gifts to check"><p class="fin-muted comp-m0">${d.access === 'summary'
              ? `${plural(d.counts.open, 'item')} open, ${d.counts.high} high risk. Your finance team sees the details and fixes them.`
              : `${plural(d.counts.open, 'item')} open. Details are for the finance team.`}</p><//>`}
          <${Deadlines} d=${d} canEdit=${canEdit} />
          ${d.access !== 'counts' && html`<${Report} d=${d} />`}
          ${d.access !== 'counts' && html`<${Disclaimer} d=${d} />`}
          ${d.access !== 'counts' && html`<${Rules} d=${d} canEdit=${canEdit} onEdit=${() => setRulesOpen(true)} />`}
        `}
    </div>
    ${rulesOpen && d && html`<${RulesSheet} d=${d} onClose=${() => { setRulesOpen(false); ov.reload(); }} />`}
  <//>`;
}

function Stats({ d }) {
  const next = (d.deadlines || []).find((x) => x.days_left !== null && x.days_left >= 0 && x.kind === 'report');
  return html`<div class="fin-stats">
    <${Stat} filled size="lg" tone=${d.counts.high ? 'rose' : 'sage'} class="fin-stats__key" label="Open items"
      value=${d.counts.open ? String(d.counts.open) : 'None'} sub=${d.counts.high ? `${d.counts.high} high risk` : 'Nothing high risk'} />
    <${Stat} label="Due within a week" icon="alarm-clock" tone="butter" value=${String(d.counts.urgent)} sub="Fixes with a deadline" />
    <${Stat} label="Next report" icon="calendar-clock" tone="sky" value=${next ? shortDay(next.due_date) : 'None set'} sub=${next ? next.title : 'Add periods on Reports'} />
    <${Stat} label="Rules" icon="scale" tone="lavender" value=${d.rules.name} sub=${d.rules.office_label} />
  </div>`;
}

function Issues({ d, canEdit, reload }) {
  const [show, setShow] = useState('open');
  const [letter, setLetter] = useState(null);
  const all = d.issues || [];
  const list = all.filter((i) => (show === 'all' ? true : show === 'open' ? !i.handled : !!i.handled));
  const mark = async (i) => {
    const note = await prompt({ title: 'Mark as handled', label: 'What was done? (kept in Activity with your name)', placeholder: 'Refunded by check 1042 on May 3', confirmLabel: 'Mark handled' });
    if (note === null || note === undefined) return;
    await api.post('/api/finance/compliance/handled', { key: i.key, note: note || null, handled: true });
    reload();
    toast('Marked as handled.', { action: { label: 'Undo', onClick: async () => { await api.post('/api/finance/compliance/handled', { key: i.key, handled: false }); reload(); } } });
  };
  const reopen = async (i) => { await api.post('/api/finance/compliance/handled', { key: i.key, handled: false }); reload(); toast('Opened again.'); };
  return html`<${Card} title="Gifts to check" subtitle="Each one says what the rule is, what to do and by when" flush class="fin-wrap-card"
    action=${html`<${Segmented} size="sm" label="Show" value=${show} onChange=${setShow} options=${[
      { value: 'open', label: `Open (${d.counts.open})` }, { value: 'handled', label: `Handled (${d.counts.handled})` }, { value: 'all', label: 'All' }]} />`}>
    ${list.length === 0 ? html`<${EmptyState} icon="circle-check" title=${show === 'handled' ? 'Nothing handled yet' : 'Nothing to check'}>
        ${show === 'handled' ? 'Items you mark as handled show here with the note.' : 'Every gift passes the checks for these rules.'}<//>`
      : html`<ul class="fin-alerts">${list.map((i) => html`<li key=${i.key} class="fin-alert comp-issue" data-tone=${i.severity === 'high' ? 'bad' : i.severity === 'low' ? 'info' : 'warn'}>
          <span class="fin-alert__icon"><${Icon} name=${(KIND[i.kind] || [])[1] || 'bell'} size=${20} /></span>
          <div class="fin-alert__body">
            <div class="fin-row"><strong>${i.title}</strong>
              <${Badge} tone=${(SEV[i.severity] || SEV.low)[0]}>${(SEV[i.severity] || SEV.low)[1]}<//>
              ${i.handled ? html`<${Badge} tone="mint">Handled<//>` : dueBadge(i.days_left)}</div>
            ${i.who && html`<span class="fin-alert__who">${i.kind === 'over_limit' ? `${i.who}, from ${shortDay(i.date)}` : `${i.who}, ${moneyExact(i.cents)} on ${shortDay(i.date)}`}</span>`}
            <p>${i.detail}</p>
            ${!i.handled && i.fixes && i.fixes.length > 0 && html`<span class="fin-muted">Ways to fix it: ${i.fixes.map((f) => f.label).join('; ')}.</span>`}
            ${i.handled && html`<span class="fin-muted">Handled by ${i.handled.by_name || 'someone'}${i.handled.note ? `: ${i.handled.note}` : ''}</span>`}
            <span class="fin-muted">${(KIND[i.kind] || [i.kind])[0]}.${i.due_date ? ` Deadline ${dayWithYear(i.due_date)}.` : ''}
              ${i.source_link && html` <a href=${i.source_link.url} target="_blank" rel="noopener noreferrer">${i.source_link.label}</a>`}</span>
          </div>
          <div class="fin-alert__act">
            ${i.letter && canEdit && html`<${Button} size="sm" variant="ghost" icon="file-text" onClick=${() => setLetter(i)}>Draft letter<//>`}
            ${i.route && i.route !== '/finance/compliance' && html`<${Button} size="sm" variant="ghost" href=${i.route}>Open<//>`}
            ${canEdit && (i.handled ? html`<${Button} size="sm" onClick=${() => reopen(i)}>Open again<//>`
              : html`<${Button} size="sm" icon="check" onClick=${() => mark(i)}>Mark handled<//>`)}
          </div>
        </li>`)}</ul>`}
    <p class="fin-note comp-pad">Gifts from ActBlue and money in on the ledger are checked. Gifts that only show on a person's NGP VAN timeline are not money here and are not checked.</p>
    ${letter && html`<${LetterSheet} issue=${letter} onClose=${() => setLetter(null)} />`}
  <//>`;
}

function LetterSheet({ issue, onClose }) {
  const l = useApi(`/api/finance/compliance/letter?key=${encodeURIComponent(issue.key)}`);
  const text = l.data ? `Subject: ${l.data.subject}\n\n${l.data.body}` : '';
  return html`<${Sheet} open onClose=${onClose} title="Draft letter" subtitle="Campaign HQ never sends it. Copy it into your email or print it." size="lg"
    footer=${html`<div class="fin-sheet-foot">
      <${Button} variant="ghost" icon="download" href=${csvHref('/api/finance/compliance/letter.txt', { key: issue.key })} download>Download<//>
      <span class="fin-grow"></span><${Button} onClick=${onClose}>Close<//>${l.data && html`<${CopyButton} text=${text} label="Copy the letter" variant="primary" size="md" />`}</div>`}>
    ${l.error ? html`<${LoadError} error=${l.error} reload=${l.reload} what="the letter" />` : !l.data ? html`<${Skeleton} lines=${8} />` : html`<div class="fin-form">
      <${Callout} tone="info" title="Before you send it">
        <ul class="fin-list comp-m0">${l.data.how.map((h, k) => html`<li key=${k}>${h}</li>`)}</ul><//>
      <${Field} label="Subject"><${Input} value=${l.data.subject} readOnly /><//>
      <pre class="comp-letter" aria-label="The letter">${l.data.body}</pre>
      <p class="fin-muted comp-m0">${NOTE}</p>
    </div>`}
  <//>`;
}

function Deadlines({ d, canEdit }) {
  const [busy, setBusy] = useState(false);
  const rows = (d.deadlines || []).slice(0, 14);
  const push = async () => {
    setBusy(true);
    try { const r = await api.post('/api/finance/compliance/schedule', {}); toast(r.added ? `Put ${plural(r.added, 'deadline')} on the schedule.` : 'The next two weeks are already on the schedule.', { tone: 'good' }); } finally { setBusy(false); }
  };
  const label = { report: 'Report due', window: 'Notice window', fix: 'Fix by' };
  return html`<${Card} title="Compliance calendar" subtitle="Reports due, late-gift notice windows and fixes with a deadline" flush class="fin-wrap-card"
    action=${canEdit && html`<${Button} size="sm" icon="calendar-plus" loading=${busy} onClick=${push}>Put on the schedule<//>`}>
    <${Table} caption="Compliance calendar" rows=${rows} rowKey="key"
      empty=${html`<${EmptyState} icon="calendar-check" title="No deadlines coming up">Report periods you add on Reports show here too.<//>`}
      columns=${[
        { key: 'title', label: 'What', render: (r) => html`<div class="fin-cell2"><strong>${r.title}</strong><span>${label[r.kind] || ''}${r.from ? `. Covers ${shortDay(r.from)} to ${shortDay(r.through)}` : ''}${r.unsure ? '. Check this date' : ''}</span></div>` },
        { key: 'due', label: 'Date', render: (r) => html`<span class="comp-nowrap">${r.open_now ? 'Open now, closes ' : ''}${dayWithYear(r.due_date)}</span>` },
        { key: 'left', label: 'When', render: (r) => dueBadge(r.days_left) },
      ]} />
    <p class="fin-note comp-pad">Owners get a to-do on Home three days before each one. Dates come from the published calendars; check unusual ones with your treasurer.</p>
  <//>`;
}

function Report({ d }) {
  const fed = d.rules.filing === 'fecfile';
  const cal = (d.rules.calendar || []).filter((c) => c.from && c.through);
  const today = d.today;
  const past = cal.filter((c) => c.through <= today);
  const pick = past.length ? past[past.length - 1] : cal[0];
  const [from, setFrom] = useState(pick ? pick.from : today.slice(0, 4) + '-01-01');
  const [to, setTo] = useState(pick ? pick.through : today);
  const [code, setCode] = useState('Q1');
  const [q, setQ] = useState(null);
  const rep = useApi(q ? `/api/finance/compliance/report?${new URLSearchParams(q)}` : null);
  const r = rep.data;
  const sm = r && r.summary;
  const params = { from, to, code };
  return html`<${Card} title="Report preview" subtitle=${fed ? 'Totals and itemized lists, and a draft .fec file for FECFile' : 'Totals and itemized lists, and spreadsheets with TRACER\'s fields'}>
    <div class="fin-form">
      <div class="fin-form__row">
        <${Field} label="From"><${DateInput} value=${from} onChange=${(v) => v && setFrom(v)} /><//>
        <${Field} label="To"><${DateInput} value=${to} onChange=${(v) => v && setTo(v)} /><//>
        ${fed && html`<${Field} label="Report"><${Select} value=${code} onChange=${setCode} options=${CODES} /><//>`}
      </div>
      ${cal.length > 0 && html`<div class="fin-chips">${cal.slice(0, 6).map((c) => html`<button key=${c.key} type="button" class=${`fin-pick${from === c.from && to === c.through ? ' is-on' : ''}`}
        onClick=${() => { setFrom(c.from); setTo(c.through); }}>${c.name}</button>`)}</div>`}
      <div class="fin-row"><${Button} variant="primary" icon="eye" loading=${rep.loading} onClick=${() => setQ({ ...params })}>Preview the report<//></div>
    </div>
    ${rep.error && html`<${LoadError} error=${rep.error} reload=${rep.reload} what="the report" />`}
    ${sm && html`<div class="comp-report">
      <div class="comp-cols">
        <div><h3 class="comp-h">Money in</h3><${KeyValue} cols=${1} items=${[
          { label: 'People, itemized', value: moneyExact(sm.receipts.itemized_people_cents) },
          { label: 'People, not itemized', value: moneyExact(sm.receipts.unitemized_people_cents) },
          { label: 'PACs and parties', value: moneyExact(sm.receipts.pac_cents + sm.receipts.party_cents) },
          { label: 'The candidate', value: moneyExact(sm.receipts.candidate_cents) },
          { label: 'Loans', value: moneyExact(sm.receipts.loans_cents) },
          { label: 'Other', value: moneyExact(sm.receipts.other_cents) },
          { label: 'Total in', value: html`<strong>${moneyExact(sm.receipts.total_cents)}</strong>` },
        ]} /></div>
        <div><h3 class="comp-h">Money out</h3><${KeyValue} cols=${1} items=${[
          ...sm.disbursements.by_category.slice(0, 5).map((c) => ({ label: c.category, value: moneyExact(c.cents) })),
          ...(otherOut(sm) ? [{ label: 'Everything else', value: moneyExact(otherOut(sm)) }] : []),
          { label: 'Refunds', value: moneyExact(sm.disbursements.refunds_cents) },
          { label: 'Loan repayments', value: moneyExact(sm.disbursements.loan_repayments_cents) },
          { label: 'Total out', value: html`<strong>${moneyExact(sm.disbursements.total_cents)}</strong>` },
        ]} /></div>
        <div><h3 class="comp-h">Cash on hand</h3><${KeyValue} cols=${1} items=${[
          { label: `At the start (${shortDay(sm.from)})`, value: moneyExact(sm.cash.start_cents) },
          { label: 'Plus money in', value: moneyExact(sm.cash.receipts_cents) },
          { label: 'Less money out', value: moneyExact(sm.cash.disbursements_cents) },
          { label: `At the end (${shortDay(sm.to)})`, value: html`<strong>${moneyExact(sm.cash.end_cents)}</strong>` },
          { label: 'Debts owed', value: moneyExact(sm.debts_cents) },
        ]} />
        ${sm.cash.adds_up ? html`<span class="comp-ok"><${Icon} name="circle-check" size=${16} /> It adds up</span>` : html`<span class="fin-bad">The numbers don't add up: check the ledger.</span>`}</div>
      </div>
      ${r.schedule_a && html`<h3 class="comp-h">Itemized money in (${r.schedule_a.length})</h3>
        <div class="fin-scroll"><${Table} caption="Itemized receipts" dense rows=${r.schedule_a.slice(0, 50)} rowKey="id" empty=${html`<p class="fin-muted">No itemized gifts in this period.</p>`}
          columns=${[
            { key: 'date', label: 'Date', render: (x) => shortDay(x.date) },
            { key: 'name', label: 'From', render: (x) => html`<div class="fin-cell2"><strong>${x.name || 'Hidden'}</strong><span>${[x.occupation, x.employer].filter(Boolean).join(', ') || 'No occupation or employer'}</span></div>` },
            { key: 'line', label: 'Line' },
            { key: 'agg', label: 'Total so far', num: true, render: (x) => moneyExact(x.aggregate_cents) },
            { key: 'amt', label: 'Amount', num: true, render: (x) => moneyExact(x.cents) },
          ]} /></div>`}
      ${r.schedule_b && html`<h3 class="comp-h">Itemized money out (${r.schedule_b.length})</h3>
        <div class="fin-scroll"><${Table} caption="Itemized payments" dense rows=${r.schedule_b.slice(0, 50)} rowKey="id" empty=${html`<p class="fin-muted">No itemized payments in this period.</p>`}
          columns=${[
            { key: 'date', label: 'Date', render: (x) => shortDay(x.date) },
            { key: 'payee', label: 'Paid to', render: (x) => html`<div class="fin-cell2"><strong>${x.payee || (String(x.line).startsWith('20') ? 'Hidden' : 'Not named')}</strong><span>${x.purpose || ''}</span></div>` },
            { key: 'amt', label: 'Amount', num: true, render: (x) => moneyExact(x.cents) },
          ]} /></div>`}
      ${r.fec && html`<${Callout} tone=${r.fec.problems.length ? 'warn' : 'good'} title=${r.fec.problems.length ? `${plural(r.fec.problems.length, 'line')} to fix before filing` : 'Every line passes the FEC\'s format checks'}>
        ${r.fec.problems.length ? html`<ul class="fin-list comp-m0">${r.fec.problems.slice(0, 8).map((p, k) => html`<li key=${k}>Line ${p.record} (${p.type}): ${p.problems.join('; ')}</li>`)}</ul>`
          : `${plural(r.fec.records, 'line')} checked against the FEC's version ${r.fec.version} file rules.`}
        ${!r.fec.committee_id && html`<p class="comp-m0">Add your FEC committee ID in the rules below.</p>`}<//>`}
      ${r.can_export && html`<div class="comp-downloads">
        ${fed ? html`<${Button} icon="download" href=${csvHref('/api/finance/compliance/report.fec', q)} download>Draft .fec file<//>
          <span class="fin-muted">Draft for your treasurer to validate and file in FECFile.</span>`
        : html`<${Button} icon="download" href=${csvHref('/api/finance/compliance/report.csv', { ...q, kind: 'contributions' })} download>Contributions spreadsheet<//>
          <${Button} icon="download" href=${csvHref('/api/finance/compliance/report.csv', { ...q, kind: 'expenditures' })} download>Expenditures spreadsheet<//>
          <span class="fin-muted">Spreadsheets with TRACER's fields, for your registered agent to check and enter.</span>`}
      </div>`}
      ${!fed && d.rules.key === 'colorado' && html`<${Callout} tone="info" title="Want to upload to TRACER instead of typing it in?">
        TRACER takes Excel or XML uploads in its own format. Ask the Secretary of State for the import file layout:
        <a href="mailto:cpfhelp@coloradosos.gov?subject=TRACER%20import%20file%20specification">cpfhelp@coloradosos.gov</a>.<//>`}
    </div>`}
  <//>`;
}

function Disclaimer({ d }) {
  const [text, setText] = useState('');
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const dl = d.disclaimer;
  const check = async () => { setBusy(true); try { setRes(await api.post('/api/finance/compliance/disclaimer/check', { text })); } finally { setBusy(false); } };
  return html`<${Card} title="Paid for by" subtitle="The line your ads, mail and website need">
    <div class="fin-form">
      <div class="comp-line"><span>${dl.line}</span><${CopyButton} text=${dl.line} /></div>
      ${dl.missing.includes('registered_agent') && html`<span class="fin-muted">Add your registered agent's name in the rules below to fill in the gap.</span>`}
      <ul class="fin-list comp-m0">${dl.notes.map((n, k) => html`<li key=${k}>${n}</li>`)}</ul>
      ${dl.best_efforts && html`<div class="comp-line"><span>${dl.best_efforts}</span><${CopyButton} text=${dl.best_efforts} /></div>`}
      <${Field} label="Check an ad, email or post" hint="Paste the words. It only warns; it never stops you."><${Textarea} value=${text} onInput=${setText} rows=${3} maxLength=${20000} /><//>
      <div class="fin-row"><${Button} size="sm" loading=${busy} disabled=${!text.trim()} onClick=${check}>Check it<//>
        ${res && (res.ok ? html`<span class="comp-ok"><${Icon} name="circle-check" size=${16} /> Looks right</span>`
          : html`<ul class="fin-list comp-m0 comp-warns">${res.warnings.map((w, k) => html`<li key=${k}>${w}</li>`)}</ul>`)}</div>
    </div>
  <//>`;
}

function Rules({ d, canEdit, onEdit }) {
  const r = d.rules;
  return html`<${Card} title="The rules being used" subtitle=${`${r.name}. ${r.office_label}`} flush class="fin-wrap-card"
    action=${canEdit && html`<${Button} size="sm" icon="pencil" onClick=${onEdit}>Change<//>`}>
    <div class="fin-pad"><${KeyValue} cols=${2} items=${[
      { label: 'Cycle', value: `${dayWithYear(r.cycle_start)} to ${dayWithYear(r.cycle_end)}` },
      { label: 'Elections', value: [r.primary && `Primary ${dayWithYear(r.primary)}`, r.general && `General ${dayWithYear(r.general)}`].filter(Boolean).join(', ') || 'Not set' },
      { label: 'List givers by name', value: `${thr(r.itemize)}${r.itemize.basis === 'cycle' ? ' for the cycle' : r.itemize.basis === 'period' ? ' in the period' : ''}` },
      { label: 'Occupation and employer', value: `${thr(r.occupation)}${r.occupation.basis === 'one_time' ? ' in one gift' : ' for the cycle'}` },
      { label: 'Cash', value: `${thr(r.cash)} is not allowed` },
      { label: 'Anonymous', value: `${thr(r.anonymous)} is not allowed` },
      { label: 'Late gift notices', value: r.notice ? `${r.notice.name}: ${money(r.notice.cents)} or more` : 'None' },
      { label: 'Gifts over the limit', value: `Fix within ${r.excess_days} days` },
    ]} /></div>
    <${Table} caption="Giving limits" rows=${r.limits} rowKey=${(x, k) => `${x.who}-${k}`}
      empty=${html`<${EmptyState} icon="scale" title="No limits set">Enter your state's limit in the rules.<//>`}
      columns=${[
        { key: 'label', label: 'From', render: (x) => html`<strong>${x.label}</strong>` },
        { key: 'per', label: 'Covers', render: (x) => (x.per === 'cycle' ? 'The whole cycle' : 'Each election (primary and general apart)') },
        { key: 'chk', label: 'Checked', render: (x) => (x.unsure ? html`<${Badge} tone="butter">Check this<//>` : html`<${Badge} tone="mint">Confirmed<//>`) },
        { key: 'amt', label: 'Limit', num: true, render: (x) => moneyExact(x.cents) },
      ]} />
    <div class="fin-pad">
      ${r.notes.length > 0 && html`<ul class="fin-list">${r.notes.map((n, k) => html`<li key=${k}>${n}</li>`)}</ul>`}
      <h3 class="comp-h">Where these come from</h3>
      <ul class="comp-sources">${(d.sources || []).map((x) => html`<li key=${x.id}>
        <a href=${x.url} target="_blank" rel="noopener noreferrer">${x.label}</a>
        ${x.verified ? html`<${Badge} tone="mint">Checked against the source<//>` : html`<${Badge} tone="butter">Check this<//>`}</li>`)}</ul>
    </div>
  <//>`;
}

function RulesSheet({ d, onClose }) {
  const [f, setF] = useState(() => ({ ...d.settings, rule_set: d.settings.rule_set || 'colorado', custom: { ...d.settings.custom } }));
  const [contractors, setContractors] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const setC = (k) => (v) => setF((x) => ({ ...x, custom: { ...x.custom, [k]: v || 0 } }));
  const offices = f.rule_set === 'federal' ? d.offices.federal : f.rule_set === 'colorado' ? d.offices.colorado : [];
  useEffect(() => { if (offices.length && !offices.some((o) => o.value === f.office)) set('office')(offices[0].value); }, [f.rule_set]);
  const custom = f.rule_set === 'custom' || (f.rule_set === 'colorado' && f.office === 'other');
  const save = async () => {
    setBusy(true);
    try {
      await api.put('/api/finance/compliance/settings', f);
      if (contractors.trim()) await api.post('/api/finance/compliance/contractors', { text: contractors });
      toast('Rules saved. The checks have run again.', { tone: 'good' });
      onClose();
    } finally { setBusy(false); }
  };
  return html`<${Sheet} open onClose=${onClose} title="The rules your campaign follows" subtitle="Your treasurer can tell you which apply." size="lg"
    footer=${html`<div class="fin-sheet-foot"><span class="fin-grow"></span><${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//></div>`}>
    <div class="fin-form">
      <${Field} label="Rules"><${Segmented} value=${f.rule_set} onChange=${set('rule_set')} options=${RULE_SETS} full /><//>
      ${offices.length > 0 && html`<${Field} label="Office" hint="Sets how long the cycle is"><${Select} value=${f.office} onChange=${set('office')} options=${offices} /><//>`}
      <div class="fin-form__row">
        <${Field} label="Primary date" optional hint="Empty: worked out from the calendar"><${DateInput} value=${f.primary_date || ''} onChange=${(v) => set('primary_date')(v || '')} /><//>
        <${Field} label="General election date" optional hint="Empty: the one in Settings, Campaign"><${DateInput} value=${f.general_date || ''} onChange=${(v) => set('general_date')(v || '')} /><//>
      </div>
      ${f.rule_set === 'federal' && html`<div class="fin-form__row">
        <${Field} label="FEC committee ID" optional hint="C and 8 digits"><${Input} value=${f.fec_committee_id} onInput=${set('fec_committee_id')} maxLength=${9} placeholder="C00000000" /><//>
        <${Field} label="Treasurer's name" optional><${Input} value=${f.treasurer_name} onInput=${set('treasurer_name')} maxLength=${80} /><//>
      </div>`}
      ${f.rule_set !== 'federal' && html`<div class="fin-form__row">
        <${Field} label="Registered agent" optional hint="Goes on the Paid for by line in Colorado"><${Input} value=${f.registered_agent} onInput=${set('registered_agent')} maxLength=${120} /><//>
        <${Field} label="Treasurer's name" optional><${Input} value=${f.treasurer_name} onInput=${set('treasurer_name')} maxLength=${80} /><//>
      </div>`}
      ${custom && html`<fieldset class="fin-fieldset"><legend>Your figures</legend>
        <div class="fin-form__row">
          <${Field} label="Limit from a person"><${MoneyInput} cents=${f.custom.limit_cents} onChange=${setC('limit_cents')} /><//>
          <${Field} label="Limit covers"><${Select} value=${f.custom.per || 'election'} onChange=${(v) => setF((x) => ({ ...x, custom: { ...x.custom, per: v } }))}
            options=${[{ value: 'election', label: 'Each election' }, { value: 'cycle', label: 'The whole cycle' }]} /><//>
        </div>
        ${f.rule_set === 'custom' && html`<div class="fin-form__row">
          <${Field} label="List givers by name from"><${MoneyInput} cents=${f.custom.itemize_cents} onChange=${setC('itemize_cents')} /><//>
          <${Field} label="Occupation needed from"><${MoneyInput} cents=${f.custom.occupation_cents} onChange=${setC('occupation_cents')} /><//>
          <${Field} label="Cash allowed up to"><${MoneyInput} cents=${f.custom.cash_cap_cents} onChange=${setC('cash_cap_cents')} /><//>
        </div>
        <div class="fin-form__row">
          <${Field} label="Anonymous allowed up to"><${MoneyInput} cents=${f.custom.anon_cap_cents} onChange=${setC('anon_cap_cents')} /><//>
          <${Field} label="Late gift notice from" optional><${MoneyInput} cents=${f.custom.notice_cents} onChange=${setC('notice_cents')} /><//>
          <${Field} label="Notice window (days before)" optional><${Input} type="number" min="0" max="60" value=${f.custom.notice_days} onInput=${(v) => setC('notice_days')(Number(v))} /><//>
        </div>`}
      <//>`}
      ${f.rule_set === 'federal' && html`<${Field} label="Federal contractor list" optional hint=${`One name a line, or paste a spreadsheet's first column. ${d.contractors ? `${d.contractors} names loaded now.` : 'None loaded.'}`}>
        <${Textarea} value=${contractors} onInput=${setContractors} rows=${3} /><//>`}
      <${Callout} tone="warn">${NOTE} Figures marked "Check this" are not confirmed yet.<//>
    </div>
  <//>`;
}

/** Money out not in the five biggest categories shown: smaller ones, payments too small to list, goods and services. */
function otherOut(sm) {
  const d = sm.disbursements;
  return d.by_category.slice(5).reduce((a, c) => a + c.cents, 0) + d.small_cents + d.in_kind_cents;
}
