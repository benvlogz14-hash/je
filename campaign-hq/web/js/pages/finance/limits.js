// Finance, Limits and rules (/finance/limits): the legal timers that need someone to act (deposits, missing donor
// details, gifts over the limit, 48-hour notices, reports due), the contribution limits as settings with labelled
// presets, and the numbers the rules use. Data from /api/finance/alerts, /limits and /settings (crates/finance).
// Donor names in alerts come only to people who can see donors.

import { html, useState, useEffect } from '/js/lib/html.js';
import {
  Page, Card, Stat, Button, Badge, EmptyState, Skeleton, Sheet, Field, Input, Select, MoneyInput, DateInput, Toggle, Callout, Table,
  Icon, toast, usePhone,
} from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { money, moneyExact, plural } from '/js/lib/format.js';
import { LIVE, LoadError, shortDay, dayWithYear, daysWords, overWords } from './shared.js';

const KIND = {
  deposit: ['Deposit', 'banknote'], details: ['Donor details', 'id-card'], limit: ['Over the limit', 'scale'],
  notice48: ['48-hour notice', 'timer'], report: ['Report', 'calendar-clock'],
};
const WHO = [
  { value: 'individual', label: 'A person' }, { value: 'pac', label: 'A PAC' }, { value: 'party', label: 'A party' },
  { value: 'candidate_committee', label: "Another candidate's committee" }, { value: 'other', label: 'Other' },
];
const PER = [
  { value: 'election', label: 'Per election' }, { value: 'primary', label: 'Per primary' }, { value: 'general', label: 'Per general election' },
  { value: 'year', label: 'Per year' }, { value: 'cycle', label: 'Per cycle' },
];
const PRESETS = [{ value: 'federal', label: 'Federal (FEC)' }, { value: 'ct', label: 'Connecticut' }, { value: 'ny', label: 'New York' }];

export default function Limits() {
  useCss('/css/pages/finance.css');
  const s = useSession();
  const canEdit = s.can('edit_finance');
  const al = useApi('/api/finance/alerts', { live: LIVE });
  const lim = useApi('/api/finance/limits', { live: ['finance.settings.*', 'finance.limits.*', 'finance.compliance.*'] });
  const st = useApi('/api/finance/settings', { live: ['finance.settings.*'] });
  const items = (al.data && al.data.items) || [];
  const [editLimits, setEditLimits] = useState(false);
  const [preset, setPreset] = useState(false);

  const fromRules = !!(lim.data && lim.data.compliance);
  const done = async (a) => {
    await api.post('/api/finance/alerts/done', { key: a.key, done: true });
    al.reload();
    toast('Marked as handled.', { action: { label: 'Undo', onClick: async () => { await api.post('/api/finance/alerts/done', { key: a.key, done: false }); al.reload(); } } });
  };

  return html`<${Page} title="Limits and rules" wide subtitle="Legal timers to act on, the giving limits, and the numbers the rules use.">
    <div class="fin-page">
      <div class="fin-stats fin-stats--3">
        <${Stat} filled size="lg" tone=${al.data && al.data.urgent ? 'rose' : 'sage'} class="fin-stats__key" loading=${!al.data}
          label="Needs action" value=${al.data ? (items.length ? plural(items.length, 'item') : 'Nothing') : null}
          sub=${al.data ? (al.data.urgent ? `${al.data.urgent} due within 3 days or overdue` : 'You are up to date') : ''} />
        <${Stat} label="Listing donors by name" icon="list" tone="sky" loading=${!st.data} value=${st.data ? overWords(st.data.settings.itemize_cents, true) : null} sub="A donor's total for the cycle" />
        <${Stat} label="Giving limit" icon="scale" tone="butter" loading=${!lim.data}
          value=${lim.data ? personLimit(lim.data.active) : null} sub=${lim.data ? presetName(lim.data.limits) : ''} />
      </div>

      <${Card} title="Timers to act on" subtitle="Each one says what to do and by when" flush>
        ${al.error && !al.data ? html`<${LoadError} error=${al.error} reload=${al.reload} what="the timers" />`
          : !al.data ? html`<div class="fin-pad"><${Skeleton} lines=${4} /></div>`
          : items.length === 0 ? html`<${EmptyState} icon="circle-check" title="Nothing needs action">Deposits, donor details, limits and notices all look fine.<//>`
          : html`<ul class="fin-alerts">${items.map((a) => html`<li key=${a.key} class="fin-alert" data-tone=${a.tone}>
              <span class="fin-alert__icon"><${Icon} name=${(KIND[a.kind] || [])[1] || 'bell'} size=${20} /></span>
              <div class="fin-alert__body">
                <div class="fin-row"><strong>${a.title}</strong><${Badge} tone=${a.days_left < 0 ? 'rose' : a.days_left <= 3 ? 'butter' : 'sky'}>${a.days_left < 0 ? `${-a.days_left} days late` : `Due ${daysWords(a.days_left)}`}<//></div>
                ${a.who && html`<span class="fin-alert__who">${a.who}${a.amount_cents ? `, ${moneyExact(a.amount_cents)}` : ''}</span>`}
                <p>${a.detail}</p>
                <span class="fin-muted">${(KIND[a.kind] || [a.kind])[0]}. ${a.date ? `From ${shortDay(a.date)}. ` : ''}${a.due_date ? `Due ${shortDay(a.due_date)}.` : ''}</span>
              </div>
              <div class="fin-alert__act">
                ${a.route && a.route !== '/finance/limits' && html`<${Button} size="sm" variant="ghost" href=${a.route}>${fromRules && a.route === '/finance/compliance' ? 'Fix in Compliance' : 'Open'}<//>`}
                ${canEdit && !(fromRules && a.route === '/finance/compliance') && html`<${Button} size="sm" icon="check" onClick=${() => done(a)}>Handled<//>`}
              </div>
            </li>`)}</ul>`}
      <//>

      <${Card} title="Giving limits" subtitle=${lim.data ? lim.data.limits.note : ''} flush
        action=${canEdit && html`<div class="fin-row"><${Button} size="sm" onClick=${() => setPreset(true)}>Use a preset<//><${Button} size="sm" icon="pencil" onClick=${() => setEditLimits(true)}>Edit<//></div>`}>
        ${lim.data && lim.data.limits.rows.some((r) => r.unsure) && html`<div class="fin-pad"><${Callout} tone="warn" title="Check the marked limits with your treasurer">
          They come from background research or are placeholders until the new figures are published. Edit them once you have confirmed them.<//></div>`}
        ${fromRules && lim.data.limits.preset !== 'compliance' && html`<div class="fin-pad"><${Callout} tone="warn" title="The timers follow Compliance, not this list">
          This list was picked or typed here. Use a preset, Same as Compliance, to make them match.<//></div>`}
        <${Table} caption="Giving limits" rows=${lim.data ? lim.data.limits.rows : []} rowKey=${(r, i) => `${r.who}-${i}`} loading=${!lim.data}
          empty=${html`<${EmptyState} icon="scale" title="No limits set">Pick your rules on Compliance, or use a preset here.<//>`}
          columns=${[
            { key: 'label', label: 'Limit', render: (r) => html`<div class="fin-cell2"><strong>${r.label}</strong><span>${r.source}</span></div>` },
            { key: 'when', label: 'In force', render: (r) => html`<span class="fin-muted">${r.from || r.to ? (r.from && r.to ? `${dayWithYear(r.from)} to ${dayWithYear(r.to)}` : r.from ? `From ${dayWithYear(r.from)}` : `Until ${dayWithYear(r.to)}`) : 'Always'}</span>` },
            { key: 'unsure', label: 'Checked', render: (r) => (r.unsure ? html`<${Badge} tone="butter">Check this<//>` : html`<${Badge} tone="mint">Confirmed<//>`) },
            { key: 'amt', label: 'Amount', num: true, render: (r) => moneyExact(r.amount_cents) },
          ]} />
      <//>

      ${st.data && html`<${RulesCard} st=${st.data} canEdit=${canEdit} reload=${st.reload} rules=${lim.data && lim.data.compliance} />`}
    </div>
    ${editLimits && lim.data && html`<${LimitsSheet} l=${lim.data.limits} onClose=${() => { setEditLimits(false); lim.reload(); al.reload(); }} />`}
    ${preset && lim.data && html`<${PresetSheet} cur=${lim.data.limits} offices=${lim.data.offices} rules=${lim.data.compliance} onClose=${() => { setPreset(false); lim.reload(); al.reload(); }} />`}
  <//>`;
}

function personLimit(active) {
  const r = (active || []).find((x) => x.who === 'individual');
  return r ? money(r.amount_cents) : 'Not set';
}
function presetName(l) {
  const p = PRESETS.find((x) => x.value === l.preset);
  if (l.preset === 'compliance') return `${l.note.split(':')[0]}, from a person`;
  return p ? `${p.label}, from a person` : 'Your own limits';
}

function RulesCard({ st, canEdit, reload, rules }) {
  const [f, setF] = useState(st.settings);
  const [busy, setBusy] = useState(false);
  useEffect(() => setF(st.settings), [st.settings]);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const dirty = JSON.stringify(f) !== JSON.stringify(st.settings);
  const save = async () => {
    setBusy(true);
    try {
      await api.patch('/api/finance/settings', { ...f, reserve_cents: f.reserve_cents || 0, itemize_cents: f.itemize_cents || 0, late_gift_cents: f.late_gift_cents || 0, cash_cap_cents: f.cash_cap_cents || 0, late_window_days: Number(f.late_window_days) || 1 });
      toast('Rules saved.', { tone: 'success' }); reload();
    } finally { setBusy(false); }
  };
  const ro = !canEdit;
  return html`<${Card} title="The numbers the rules use" subtitle=${rules ? `Your Compliance rules (${rules}) decide the timers and the draft report. These are for the tie-out under Reports.` : canEdit ? 'Ask your treasurer if you are not sure.' : 'Someone who can edit finance can change these.'}
    footer=${canEdit && html`<div class="fin-sheet-foot"><span class="fin-grow"></span><${Button} disabled=${!dirty} onClick=${() => setF(st.settings)}>Undo changes<//>
      <${Button} variant="primary" loading=${busy} disabled=${!dirty} onClick=${save}>Save<//></div>`}>
    <div class="fin-form">
      <div class="fin-form__row">
        <${Field} label="List donors by name over" hint="FEC: $200 for the cycle"><${MoneyInput} cents=${f.itemize_cents} onChange=${set('itemize_cents')} disabled=${ro} /><//>
        <${Field} label="Cash gifts allowed up to" hint="FEC: $100 per person"><${MoneyInput} cents=${f.cash_cap_cents} onChange=${set('cash_cap_cents')} disabled=${ro} /><//>
        <${Field} label="Safety cushion" hint="Kept aside in the forecast"><${MoneyInput} cents=${f.reserve_cents} onChange=${set('reserve_cents')} disabled=${ro} /><//>
      </div>
      <div class="fin-form__row">
        <${Field} label="48-hour notice for gifts of" hint="FEC: $1,000 or more"><${MoneyInput} cents=${f.late_gift_cents} onChange=${set('late_gift_cents')} disabled=${ro} /><//>
        <${Field} label="In the last days before the election" hint="FEC: 20 days"><${Input} type="number" min="1" max="60" value=${f.late_window_days} onInput=${(v) => set('late_window_days')(v)} disabled=${ro} /><//>
        <${Field} label="The cycle started on" hint="The day after the last election"><${DateInput} value=${f.cycle_start} onChange=${(v) => v && set('cycle_start')(v)} disabled=${ro} /><//>
      </div>
      <${Toggle} checked=${f.fees_as_spending} onChange=${set('fees_as_spending')} disabled=${ro} label="Report ActBlue's fees as spending"
        hint="On: gifts at full amount and fees on the spending line. Off: gifts after fees." />
    </div>
  <//>`;
}

function PresetSheet({ cur, offices, rules, onClose }) {
  const options = [...(rules ? [{ value: 'compliance', label: `Same as Compliance (${rules})` }] : []), ...PRESETS];
  const [p, setP] = useState(options.some((o) => o.value === cur.preset) ? cur.preset : options[0].value);
  const [office, setOffice] = useState(cur.office || 'state_senate');
  const [busy, setBusy] = useState(false);
  const list = (offices && offices[p]) || [];
  useEffect(() => { if (list.length && !list.some((o) => o.id === office)) setOffice(list[0].id); }, [p]);
  const go = async () => {
    setBusy(true);
    try { await api.post('/api/finance/limits/preset', { preset: p, office: list.length ? office : null }); toast('Limits set from the preset.', { tone: 'success' }); onClose(); } finally { setBusy(false); }
  };
  return html`<${Sheet} open onClose=${onClose} title="Use a preset"
    footer=${html`<div class="fin-sheet-foot"><span class="fin-grow"></span><${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${go}>Use these limits<//></div>`}>
    <div class="fin-form">
      <${Field} label="Rules"><${Select} value=${p} onChange=${setP} options=${options} /><//>
      ${list.length > 0 && html`<${Field} label="Office"><${Select} value=${office} onChange=${setOffice} options=${list.map((o) => ({ value: o.id, label: `${o.label}, ${money(o.amount_cents)} from a person` }))} /><//>`}
      ${!rules && html`<${Callout} tone="info">Running for state or local office? Pick your rules, Colorado included, on <a href="/finance/compliance">Compliance</a> and the limits here follow them.<//>`}
      <${Callout} tone="warn">This replaces the limits on the list. State figures come from background research; confirm them with your treasurer or the state's election office.<//>
    </div>
  <//>`;
}

function LimitsSheet({ l, onClose }) {
  const phone = usePhone();
  const [rows, setRows] = useState(l.rows.map((r) => ({ ...r })));
  const [note, setNote] = useState(l.note || '');
  const [busy, setBusy] = useState(false);
  const setRow = (i, patch) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = async () => {
    setBusy(true);
    try {
      await api.put('/api/finance/limits', { preset: 'custom', office: l.office || null, note, rows: rows.map((r) => ({ ...r, from: r.from || null, to: r.to || null })) });
      toast('Limits saved.', { tone: 'success' }); onClose();
    } finally { setBusy(false); }
  };
  return html`<${Sheet} open onClose=${onClose} title="Edit the giving limits" size="lg"
    footer=${html`<div class="fin-sheet-foot"><${Button} variant="ghost" icon="plus" onClick=${() => setRows((rs) => [...rs, { who: 'individual', label: '', per: 'election', amount_cents: 0, from: null, to: null, source: '', unsure: false }])}>Add a limit<//>
      <span class="fin-grow"></span><${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//></div>`}>
    <div class="fin-form">
      ${rows.map((r, i) => html`<fieldset class="fin-fieldset" key=${i}><legend>${r.label || 'New limit'}</legend>
        <${Field} label="Label"><${Input} value=${r.label} onInput=${(v) => setRow(i, { label: v })} maxLength=${120} /><//>
        <div class="fin-form__row">
          <${Field} label="From"><${Select} value=${r.who} onChange=${(v) => setRow(i, { who: v })} options=${WHO} /><//>
          <${Field} label="Covers"><${Select} value=${r.per} onChange=${(v) => setRow(i, { per: v })} options=${PER} /><//>
          <${Field} label="Amount"><${MoneyInput} cents=${r.amount_cents} onChange=${(v) => setRow(i, { amount_cents: v || 0 })} /><//>
        </div>
        <div class="fin-form__row">
          <${Field} label="In force from" optional><${DateInput} value=${r.from} onChange=${(v) => setRow(i, { from: v })} /><//>
          <${Field} label="Until" optional><${DateInput} value=${r.to} onChange=${(v) => setRow(i, { to: v })} /><//>
        </div>
        <${Field} label="Where it comes from" optional><${Input} value=${r.source} onInput=${(v) => setRow(i, { source: v })} maxLength=${200} /><//>
        <div class="fin-row">
          <${Toggle} checked=${!r.unsure} onChange=${(v) => setRow(i, { unsure: !v })} label="Confirmed with the treasurer or the law" />
          <span class="fin-grow"></span>
          <${Button} size="sm" variant="ghost" tone="rose" onClick=${() => setRows((rs) => rs.filter((_, j) => j !== i))}>Remove${phone ? '' : ' this limit'}<//>
        </div>
      </fieldset>`)}
      <${Field} label="Note" optional><${Input} value=${note} onInput=${setNote} maxLength=${400} /><//>
    </div>
  <//>`;
}
