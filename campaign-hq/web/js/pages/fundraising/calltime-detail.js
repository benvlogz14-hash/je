// Fundraising, one call list (/fundraising/calltime/:id): the calling screen. One person at a time: who they are, why
// they are on the list, what to ask for, a big button to dial, and one tap for what happened (talked, left a message,
// no answer, promised with an amount, said no, skip), with notes and a follow-up date. The clock counts time on the
// phone for "raised per hour". Data from /api/fundraising/calltime/* (crates/fundraising). Needs use_call_time.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import {
  Page, Card, Stat, Grid, Button, Badge, EmptyState, Skeleton, Table, List, ListRow, KeyValue, Field, Textarea, MoneyInput,
  DateInput, Segmented, Menu, IconButton, Sheet, SearchInput, Input, Callout, toast, confirm, prompt, usePhone,
} from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, navigate, setQuery } from '/js/lib/router.js';
import { openFollowups } from '/js/pages/followups/shared.js';
import { money, num, date, plural, phone as fmtPhone } from '/js/lib/format.js';
import { LIVE, LoadError, Ago, STATUS, headBits } from './shared.js';
import { AddToSchedule } from '../schedule/repeat.js';

const OUTCOMES = [
  { status: 'reached', label: 'Talked', icon: 'message-circle' },
  { status: 'left_message', label: 'Left a message', icon: 'mail' },
  { status: 'no_answer', label: 'No answer', icon: 'phone-missed' },
  { status: 'pledged', label: 'Promised…', icon: 'handshake' },
  { status: 'declined', label: 'Said no', icon: 'thumbs-down' },
  { status: 'skip', label: 'Skip for now', icon: 'forward' },
];

// Someone who has given all the law allows: they can be thanked, not asked.
const atLimit = (i) => i.status === 'todo' && i.ask_cents === 0 && i.can_still_give_cents === 0;

function useTick(on) {
  const [, set] = useState(0);
  useEffect(() => { if (!on) return undefined; const t = setInterval(() => set((n) => n + 1), 1000); return () => clearInterval(t); }, [on]);
}

function elapsed(since) {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 1000));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const sec = s % 60;
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(sec).padStart(2, '0')}`;
}

export default function CallSheetPage() {
  useCss('/css/pages/fundraising.css');
  const route = useRoute();
  const id = route.params.id;
  const phone = usePhone();
  const [gone, setGone] = useState(false); // being deleted: stop reloading it
  const q = useApi(`/api/fundraising/calltime/sheets/${encodeURIComponent(id)}`, { live: LIVE, skip: gone });
  const [mode, setMode] = useState('one');
  const [cur, setCur] = useState(null);
  const [adding, setAdding] = useState(false);
  const d = q.data;
  const items = d ? d.items : [];
  // Start on the person named in the address, else the first person not called yet.
  useEffect(() => {
    if (!d || cur) return;
    const want = route.query && route.query.item;
    const pick = (want && items.find((i) => i.id === want)) || items.find((i) => i.status === 'todo') || items[0];
    if (pick) setCur(pick.id);
  }, [d]);
  const clock = d ? d.clock : { running: false };
  useTick(clock.running);
  const back = { href: '/fundraising/calltime', label: 'Call time' };
  if (q.error && !d) return html`<${Page} title="Call list" back=${back}><${LoadError} error=${q.error} reload=${q.error.status === 404 ? null : q.reload} what="this call list" /><//>`;
  if (!d) return html`<${Page} title="Call list" back=${back}><div class="fr-call"><${Skeleton} h=${420} /><${Skeleton} h=${420} /></div><//>`;
  const idx = Math.max(0, items.findIndex((i) => i.id === cur));
  const person = items[idx];
  const done = items.filter((i) => i.status !== 'todo').length;
  const go = (i) => { if (items[i]) { setCur(items[i].id); setQuery({ item: items[i].id }); window.scrollTo({ top: 0, behavior: 'smooth' }); } };
  const nextTodo = () => {
    for (let k = 1; k <= items.length; k++) { const j = (idx + k) % items.length; if (items[j].status === 'todo') return j; }
    return -1;
  };
  const setClock = async (action) => { await api.post(`/api/fundraising/calltime/sheets/${id}/clock`, { action }); q.reload(); };
  const sheetMenu = [
    { label: 'Rename the list', icon: 'pencil', onClick: async () => { const n = await prompt({ title: 'Rename the list', label: 'Name', value: d.sheet.name, confirmLabel: 'Rename' }); if (n && n.trim()) { await api.patch(`/api/fundraising/calltime/sheets/${id}`, { name: n.trim() }); q.reload(); } } },
    { label: 'Add someone', icon: 'user-plus', onClick: () => setAdding(true) },
    { label: d.sheet.archived ? 'Bring the list back' : 'Put the list away', icon: 'archive', onClick: async () => { await api.patch(`/api/fundraising/calltime/sheets/${id}`, { archived: !d.sheet.archived }); toast(d.sheet.archived ? 'List brought back.' : 'List put away.'); q.reload(); } },
    { label: 'Delete the list', icon: 'trash-2', danger: true, onClick: async () => { if (await confirm({ title: `Delete "${d.sheet.name}"?`, body: 'Promises stay on the promises list.', confirmLabel: 'Delete list', danger: true })) { setGone(true); try { await api.del(`/api/fundraising/calltime/sheets/${id}`); } catch (e) { setGone(false); throw e; } navigate('/fundraising/calltime'); } } },
  ];
  return html`<${Page} title=${d.sheet.name} back=${back} subtitle=${`${done} of ${plural(items.length, 'person', 'people')} called`}
    ...${headBits(phone, html`
      ${clock.running
        ? html`<${Button} icon="circle-pause" onClick=${() => setClock('stop')}>Stop the clock <span class="fr-clock">${elapsed(clock.started_at)}</span><//>`
        : html`<${Button} variant="primary" icon="timer" onClick=${() => setClock('start')}>Start calling<//>`}
      ${items.some((i) => ['pledged', 'left_message', 'reached', 'gave'].includes(i.status)) && html`<${Button} icon="send" onClick=${() => openFollowups('/fundraising/followups', true)}>Write follow-ups<//>`}
      <${Menu} label="List options" align="end" trigger=${html`<${IconButton} icon="ellipsis" label="List options" />`} items=${sheetMenu} />`)}>
    <div class="fr-page">
      <${Segmented} label="View" value=${mode} onChange=${setMode} options=${[{ value: 'one', label: 'One at a time', icon: 'user' }, { value: 'list', label: 'Whole list', icon: 'list' }]} />
      ${items.length === 0 ? html`<${EmptyState} icon="users" title="Nobody on this list" action=${html`<${Button} variant="primary" icon="user-plus" onClick=${() => setAdding(true)}>Add someone<//>`} />`
        : mode === 'list' ? html`<${WholeList} items=${items} phone=${phone} onPick=${(i) => { setCur(i.id); setMode('one'); }} />`
        : html`<div class="fr-call">
          <${Person} key=${person.id} p=${person} pos=${idx} total=${items.length} reload=${q.reload}
            onPrev=${() => go(idx - 1)} onNext=${() => go(idx + 1)}
            onDone=${(label) => { const j = nextTodo(); if (j >= 0) { toast(`${label}. Next: ${items[j].name}.`, { tone: 'good' }); go(j); } else toast(`${label}. That was the last one on the list.`, { tone: 'good' }); }} />
          <div class="fr-page">
            <${Card} title="This list">
              <${Grid} cols=${2} min=${120} gap=${3}>
                <${Stat} label="Calls" value=${num(d.stats.calls)} />
                <${Stat} label="Talked" value=${num(d.stats.reached)} />
                <${Stat} label="Promised" value=${money(d.stats.pledged_cents)} />
                <${Stat} label="Arrived" value=${money(d.stats.raised_cents)} />
              <//>
              <p class="fr-small">${d.stats.raised_per_hour_cents !== null ? `${money(d.stats.raised_per_hour_cents)} raised per hour on the phone. ` : ''}${d.stats.hours ? `${d.stats.hours.toFixed(1)} hours so far.` : clock.running ? 'The clock is running.' : 'Start the clock to count your time.'}</p>
            <//>
            <${Card} title="Up next" flush>
              <div class="fr-queue"><${List} inset=${false}>${items.map((i, j) => html`<${ListRow} key=${i.id} title=${i.name} selected=${j === idx}
                subtitle=${i.status === 'todo' ? (atLimit(i) ? 'At the limit' : `Ask ${money(i.ask_cents)}`) : (STATUS[i.status] || {}).label}
                trailing=${i.status !== 'todo' && html`<${Badge} tone=${(STATUS[i.status] || {}).tone}>${(STATUS[i.status] || {}).label}<//>`}
                onClick=${() => go(j)} />`)}<//></div>
            <//>
          </div>
        </div>`}
    </div>
    ${adding && html`<${AddPerson} sheetId=${id} onClose=${() => setAdding(false)} onAdded=${() => { setAdding(false); q.reload(); }} />`}
  <//>`;
}

function Person({ p, pos, total, onPrev, onNext, onDone, reload }) {
  const [notes, setNotes] = useState(p.notes || '');
  const [follow, setFollow] = useState(p.follow_up_date || '');
  const [pledging, setPledging] = useState(false);
  const [amount, setAmount] = useState(p.pledged_cents || p.ask_cents || null);
  const [due, setDue] = useState(p.pledge_due || '');
  const [busy, setBusy] = useState(null);
  const tel = p.phone ? p.phone.replace(/[^0-9+]/g, '') : '';
  const record = async (status) => {
    if (status === 'pledged' && !pledging) { setPledging(true); return; }
    setBusy(status);
    try {
      await api.post(`/api/fundraising/calltime/items/${p.id}/outcome`, {
        status, notes, follow_up_date: follow || '', pledged_cents: status === 'pledged' ? amount : undefined, due_date: status === 'pledged' ? due || undefined : undefined,
      });
      await reload();
      setPledging(false);
      onDone(status === 'pledged' ? `Promise of ${money(amount)} saved` : `Saved: ${STATUS[status].label.toLowerCase()}`);
    } finally { setBusy(null); }
  };
  const saveNotes = async () => {
    await api.patch(`/api/fundraising/calltime/items/${p.id}`, { notes, follow_up_date: follow || '' });
    toast('Notes saved.', { tone: 'good' }); reload();
  };
  const remove = async () => {
    if (!(await confirm({ title: `Take ${p.name} off this list?`, confirmLabel: 'Take off', danger: true }))) return;
    await api.del(`/api/fundraising/calltime/items/${p.id}`); toast('Taken off the list.'); onNext(); reload();
  };
  const st = STATUS[p.status] || STATUS.todo;
  return html`<${Card} class="fr-person-card">
    <div class="fr-person">
      <div class="fr-spread">
        <span class="fr-pos">Person ${pos + 1} of ${total}</span>
        <span class="fr-row">
          ${p.status !== 'todo' && html`<${Badge} tone=${st.tone}>${st.label}${p.status === 'pledged' && p.pledged_cents ? `: ${money(p.pledged_cents)}` : ''}<//>`}
          <${IconButton} icon="chevron-left" label="Previous person" disabled=${pos === 0} onClick=${onPrev} />
          <${IconButton} icon="chevron-right" label="Next person" disabled=${pos >= total - 1} onClick=${onNext} />
          <${Menu} label=${`Options for ${p.name}`} align="end" trigger=${html`<${IconButton} icon="ellipsis" label="More" />`}
            items=${[...(p.donor_id ? [{ label: 'Open their donor page', icon: 'user', href: `/fundraising/donors/${p.donor_id}` }] : []), { label: 'Take off this list', icon: 'user-minus', danger: true, onClick: remove }]} />
        </span>
      </div>
      <h2 class="fr-person__name">${p.name}</h2>
      ${p.why && html`<p class="fr-person__why">${p.why}</p>`}
      ${p.do_not_contact && html`<${Callout} tone="warn">They asked not to be contacted since this list was made.<//>`}
      ${p.ask_cents > 0 && html`<span class="fr-ask"><small>Ask for</small>${money(p.ask_cents)}</span>`}
      ${atLimit(p) && html`<span class="fr-ask"><small>At the limit</small>Do not ask</span>`}
      <div class="fr-row">
        ${tel ? html`<${Button} variant="primary" size="lg" icon="phone" href=${`tel:${tel}`} class="fr-dial">Call ${fmtPhone(p.phone) || p.phone}<//>` : html`<${Callout} tone="info">No phone number on file.<//>`}
        ${p.email && html`<${Button} variant="ghost" icon="mail" href=${`mailto:${p.email}`}>Email<//>`}
      </div>
      <${KeyValue} cols=${2} items=${[
        { label: 'Where', value: [p.city, p.state].filter(Boolean).join(', ') || 'None' },
        { label: 'Job', value: [p.occupation, p.employer].filter(Boolean).join(' at ') || 'None' },
        { label: 'Given in all', value: p.total_cents ? `${money(p.total_cents)} in ${plural(p.gift_count, 'gift')}` : 'None' },
        { label: 'Last gift', value: p.last_gift_at ? date(p.last_gift_at) : 'None' },
        { label: 'Can still give', value: p.can_still_give_cents !== undefined && p.can_still_give_cents !== null ? money(p.can_still_give_cents) : 'None' },
        { label: 'Monthly', value: p.recurring_active ? `${money(p.recurring_cents)} a month` : 'No' },
      ]} />
      ${p.recent_gifts && p.recent_gifts.length > 0 && html`<div><h3 class="hq-section__title">Recent gifts</h3>
        <ul class="fr-gifts-mini">${p.recent_gifts.map((g, i) => html`<li key=${i}><span>${date(g.paid_at)}${g.recurring ? ' (monthly)' : ''}</span><strong>${money(g.amount_cents)}</strong></li>`)}</ul></div>`}
      ${p.donor_notes && html`<${Callout} tone="info" title="Team notes">${p.donor_notes}<//>`}
      <h3 class="hq-section__title">What happened?</h3>
      <div class="fr-outcomes">${OUTCOMES.map((o) => html`<${Button} key=${o.status} icon=${o.icon} loading=${busy === o.status}
        variant=${o.status === 'pledged' ? 'primary' : 'secondary'} tone=${o.status === 'pledged' ? 'mint' : undefined} onClick=${() => record(o.status)}>${o.label}<//>`)}</div>
      ${pledging && html`<div class="fr-pledge">
        <${Field} label="How much did they promise?"><${MoneyInput} cents=${amount} onChange=${setAmount} autofocus /><//>
        <${Field} label="When will they give?" optional><${DateInput} value=${due} onChange=${(v) => setDue(v || '')} /><//>
        <${Button} variant="primary" icon="check" loading=${busy === 'pledged'} disabled=${!amount || amount < 100} onClick=${() => record('pledged')}>Save the promise<//>
        <${Button} variant="ghost" onClick=${() => setPledging(false)}>Cancel<//>
      </div>`}
      <div class="fr-form__row fr-notes-row">
        <${Field} label="Notes"><${Textarea} value=${notes} rows=${3} onInput=${setNotes} placeholder="What did they say?" /><//>
        <${Field} label="Call back on" optional><${DateInput} value=${follow} onChange=${(v) => setFollow(v || '')} /><//>
      </div>
      <div class="fr-spread">
        <span class="fr-small">${p.called_at ? html`Last logged <${Ago} at=${p.called_at} />` : 'Not called yet.'}</span>
        <span class="fr-row">
          ${p.status !== 'todo' && html`<${Button} size="sm" variant="ghost" icon="undo-2" onClick=${() => record('todo')}>Mark not called<//>`}
          <${Button} size="sm" disabled=${notes === (p.notes || '') && follow === (p.follow_up_date || '')} onClick=${saveNotes}>Save notes<//>
          ${follow ? html`<${AddToSchedule} kind="call_item" id=${p.id} label="Put the call back on the schedule" defaultDate=${follow} />` : null}
        </span>
      </div>
    </div>
  <//>`;
}

function WholeList({ items, phone, onPick }) {
  if (phone) {
    return html`<${Card} flush><${List} inset=${false}>${items.map((i) => html`<${ListRow} key=${i.id} title=${i.name}
      subtitle=${`${(STATUS[i.status] || {}).label}, ${atLimit(i) ? 'at the limit' : `ask ${money(i.ask_cents)}`}`} chevron onClick=${() => onPick(i)} />`)}<//><//>`;
  }
  return html`<${Card} flush><${Table} caption="Everyone on this list" rows=${items} onRowClick=${onPick} columns=${[
    { key: 'name', label: 'Name', render: (i) => html`<span class="fr-cell2"><strong>${i.name}</strong><span>${i.why || ''}</span></span>` },
    { key: 'phone', label: 'Phone', render: (i) => (i.phone ? fmtPhone(i.phone) || i.phone : html`<span class="fr-muted">None</span>`) },
    { key: 'ask_cents', label: 'Ask', num: true, render: (i) => (atLimit(i) ? 'At the limit' : money(i.ask_cents)) },
    { key: 'status', label: 'What happened', render: (i) => html`<${Badge} tone=${(STATUS[i.status] || {}).tone}>${(STATUS[i.status] || {}).label}<//>` },
    { key: 'pledged_cents', label: 'Promised', num: true, render: (i) => (i.pledged_cents ? money(i.pledged_cents) : 'None') },
    { key: 'follow_up_date', label: 'Call back', render: (i) => (i.follow_up_date ? date(i.follow_up_date) : 'None') },
  ]} /><//>`;
}

function AddPerson({ sheetId, onClose, onAdded }) {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [manual, setManual] = useState({ name: '', phone: '' });
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 250); return () => clearTimeout(t); }, [text]);
  const found = useApi('/api/fundraising/donors', { params: { q, limit: 8 }, skip: q.length < 2 });
  const add = async (body) => { await api.post(`/api/fundraising/calltime/sheets/${sheetId}/items`, body); toast('Added.', { tone: 'good' }); onAdded(); };
  return html`<${Sheet} open onClose=${onClose} title="Add someone" footer=${html`<${Button} onClick=${onClose}>Done<//>`}>
    <div class="fr-form">
      <${SearchInput} value=${text} onInput=${setText} placeholder="Search donors by name, email or phone" autofocus />
      ${q.length >= 2 && (found.loading && !found.data ? html`<${Skeleton} lines=${3} />` : found.data && found.data.items.length === 0 ? html`<p class="fr-muted">No donor matches.</p>`
        : found.data && html`<${List}>${found.data.items.map((d) => html`<${ListRow} key=${d.id} title=${d.name} subtitle=${`${money(d.total_cents)} given${d.do_not_contact ? ', do not contact' : ''}`}
            trailing=${!d.do_not_contact && html`<${Button} size="sm" icon="plus" onClick=${() => add({ donor_id: d.id })}>Add<//>`} />`)}<//>`)}
      <h3 class="hq-section__title">Someone who has not given yet</h3>
      <div class="fr-form__row">
        <${Field} label="Name"><${Input} value=${manual.name} onInput=${(v) => setManual({ ...manual, name: v })} /><//>
        <${Field} label="Phone" optional><${Input} type="tel" value=${manual.phone} onInput=${(v) => setManual({ ...manual, phone: v })} /><//>
      </div>
      <div><${Button} icon="user-plus" disabled=${!manual.name.trim()} onClick=${() => add({ name: manual.name, phone: manual.phone })}>Add to the list<//></div>
    </div>
  <//>`;
}
