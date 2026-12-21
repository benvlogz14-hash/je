// Fundraising, Call time (/fundraising/calltime): call lists made from donors by simple rules (gave before but not lately,
// biggest givers, monthly donors who stopped, open promises, can still give), the money raised per hour on the phone,
// promises waiting for their gift, and follow-ups due. Data from /api/fundraising/calltime/* (crates/fundraising).
// Needs use_call_time; the candidate gets this in the simple view.

import { html, useState, useEffect } from '../../lib/html.js';
import {
  Page, Section, Grid, Card, Stat, Button, Badge, EmptyState, Skeleton, List, ListRow, Progress, Sheet, Field, Input, Radio,
  Segmented, Menu, IconButton, Callout, Chip, toast, confirm, usePhone } from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { navigate, useRoute, setQuery } from '../../lib/router.js';
import { money, num, date, plural, relTime } from '../../lib/format.js';
import { LIVE, LoadError, Ago, headBits } from './shared.js';

const HINT = {
  lapsed: 'People who gave before but not in the last few months.',
  top: 'Your biggest givers who can still give more.',
  lapsed_monthly: 'Monthly donors who stopped. Ask them to start again.',
  open_pledges: 'People who promised money that has not arrived.',
  can_give_more: 'Givers well under the limit.',
};

export default function CallTimePage() {
  const phone = usePhone();
  useCss('/css/pages/fundraising.css');
  const s = useSession();
  const q = useApi('/api/fundraising/calltime', { live: LIVE });
  const route = useRoute();
  // /fundraising/calltime?new=lapsed_monthly opens "New call list" with that rule picked (from Monthly donors).
  const asked = route.query && route.query.new;
  const [making, setMaking] = useState(!!asked);
  const [showOld, setShowOld] = useState(false);
  const d = q.data;
  const st = d && d.stats;
  const name = s.user ? s.user.name && s.user.name.split(' ')[0] : '';
  return html`<${Page} title="Call time" subtitle=${s.simple ? `Hi ${name}. Pick a list and start calling.` : 'Lists of people to call, what they promised and what arrived'}
    ...${headBits(phone, html`<${Button} variant="primary" icon="plus" onClick=${() => setMaking(true)}>New call list<//>`)}>
    <div class="fr-page">
      ${q.error && !d ? html`<${LoadError} error=${q.error} reload=${q.reload} what="call time" />` : html`
      <div class="fr-stats4">
        <${Stat} filled size="lg" tone="mint" class="fr-fit" label="Raised per hour on the phone" loading=${!d}
          value=${st ? (st.raised_per_hour_cents === null ? 'No time yet' : !st.raised_cents ? 'No money yet' : money(st.raised_per_hour_cents)) : null}
          sub=${st ? (st.hours ? (st.raised_cents ? `${money(st.raised_cents)} arrived from calls in ${hours(st.hours)}` : `A promise counts here once its gift arrives (${hours(st.hours)} on the phone so far)`) : 'Start the clock on a list to see this') : ''} />
        <${Stat} label="Promised per hour" value=${st ? (st.pledged_per_hour_cents === null ? 'No time yet' : money(st.pledged_per_hour_cents)) : null} loading=${!d} icon="handshake" tone="sky"
          sub=${st ? `${money(st.pledged_cents)} promised in all` : ''} />
        <${Stat} label="Promises waiting" value=${d ? money(d.open_pledges.cents) : null} loading=${!d} icon="hourglass" tone="butter"
          sub=${d ? plural(d.open_pledges.count, 'promise') : ''} />
        <${Stat} label="Calls made" value=${st ? num(st.calls) : null} loading=${!d} icon="phone-call" tone="lavender"
          sub=${st && st.connect_rate !== null ? `Talked with ${Math.round(st.connect_rate * 100)}%` : ''} />
      </div>
      ${d && d.follow_ups.length > 0 && html`<${Section} title="Follow-ups due" subtitle="People you said you would call back">
        <${Card} flush><${List} inset=${false}>${d.follow_ups.map((f) => html`<${ListRow} key=${f.id} title=${f.name} href=${`/fundraising/calltime/${f.sheet_id}?item=${f.id}`}
          subtitle=${`${f.sheet_name}, due ${date(f.follow_up_date)}${f.notes ? `, ${f.notes}` : ''}`} chevron />`)}<//><//>
      <//>`}
      <${Section} title="Call lists" action=${html`<${Chip} selected=${showOld} onClick=${() => setShowOld(!showOld)} icon="archive">${showOld ? 'Back to current lists' : 'Show put-away lists'}<//>`}>
        ${showOld ? html`<${OldSheets} />` : !d ? html`<div class="fr-sheets"><${Skeleton} h=${150} /><${Skeleton} h=${150} /></div>`
          : d.sheets.length === 0 ? html`<${EmptyState} icon="phone" title="No call lists yet"
              action=${html`<${Button} variant="primary" icon="plus" onClick=${() => setMaking(true)}>Make your first list<//>`}>
              We pick people from your donors: who gave before, who gave most, who stopped giving monthly.<//>`
          : html`<div class="fr-sheets">${d.sheets.map((x) => html`<${SheetCard} key=${x.id} x=${x} reload=${q.reload} />`)}</div>`}
      <//>
      <${Pledges} />`}
    </div>
    ${making && d && html`<${NewList} rules=${d.rules || []} first=${asked && (d.rules || []).some((r) => r.id === asked) ? asked : 'lapsed'}
      onClose=${() => { setMaking(false); if (asked) setQuery({ new: null }); }} />`}
  <//>`;
}

function hours(h) {
  if (!h) return 'no time yet';
  if (h < 1) return `${Math.round(h * 60)} minutes`;
  return `${h.toFixed(1)} hours`;
}

function SheetCard({ x, reload }) {
  const done = x.people - x.left;
  const act = async (kind) => {
    if (kind === 'archive') { await api.patch(`/api/fundraising/calltime/sheets/${x.id}`, { archived: true }); toast('List put away.'); reload(); }
    if (kind === 'delete') {
      if (!(await confirm({ title: `Delete "${x.name}"?`, body: 'The list and its notes go. Promises stay on the promises list.', confirmLabel: 'Delete list', danger: true }))) return;
      await api.del(`/api/fundraising/calltime/sheets/${x.id}`); toast('List deleted.'); reload();
    }
  };
  return html`<${Card} title=${x.name} subtitle=${`${plural(x.people, 'person', 'people')}, made ${date(x.created_at)}`} href=${`/fundraising/calltime/${x.id}`}
    action=${html`<${Menu} label=${`Options for ${x.name}`} align="end" trigger=${html`<${IconButton} icon="ellipsis" label="List options" size="sm" />`}
      items=${[{ label: 'Put away', icon: 'archive', onClick: () => act('archive') }, { label: 'Delete list', icon: 'trash-2', danger: true, onClick: () => act('delete') }]} />`}>
    <${Progress} value=${done} max=${Math.max(1, x.people)} tone="mint" label=${`${done} of ${x.people} called`} />
    <p class="fr-small">${x.pledged_cents ? `${money(x.pledged_cents)} promised so far. ` : ''}${x.left ? `Asking for about ${money(x.asking_cents)} from the rest.` : 'Everyone has been called.'}
      ${x.last_call_at ? ` Last call ${relTime(x.last_call_at)}.` : ''}</p>
  <//>`;
}

function OldSheets() {
  const q = useApi('/api/fundraising/calltime/sheets', { params: { archived: 1 }, live: LIVE });
  if (!q.data) return html`<${Skeleton} h=${120} />`;
  if (!q.data.items.length) return html`<${EmptyState} icon="archive" title="Nothing put away" />`;
  return html`<${Card} flush><${List} inset=${false}>${q.data.items.map((x) => html`<${ListRow} key=${x.id} title=${x.name}
    subtitle=${`${plural(x.people, 'person', 'people')}, ${money(x.pledged_cents)} promised`}
    trailing=${html`<${Button} size="sm" onClick=${async () => { await api.patch(`/api/fundraising/calltime/sheets/${x.id}`, { archived: false }); toast('List brought back.'); q.reload(); }}>Bring back<//>`} />`)}<//><//>`;
}

function NewList({ rules, first = 'lapsed', onClose }) {
  const [rule, setRule] = useState(first);
  const [limit, setLimit] = useState(15);
  const [days, setDays] = useState(120);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const sug = useApi('/api/fundraising/calltime/suggest', { params: { rule, limit, days } });
  const items = (sug.data && sug.data.items) || [];
  const make = async () => {
    setBusy(true);
    try {
      const r = await api.post('/api/fundraising/calltime/sheets', { rule, limit, days, name: name || undefined });
      toast(`List made with ${plural(r.people, 'person', 'people')}.`, { tone: 'good' });
      navigate(`/fundraising/calltime/${r.id}`);
    } finally { setBusy(false); }
  };
  return html`<${Sheet} open onClose=${onClose} title="New call list" subtitle="Pick who to call. You can add or remove people after."
    footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} disabled=${!items.length} onClick=${make}>
      ${items.length ? `Make the list (${plural(items.length, 'person', 'people')})` : 'Nobody to call'}<//>`}>
    <div class="fr-form">
      <${Radio} label="Who to call" value=${rule} onChange=${setRule} options=${rules.map((r) => ({ value: r.id, label: r.label, hint: HINT[r.id] }))} />
      <div class="fr-form__row">
        <${Field} label="How many people"><${Segmented} value=${limit} onChange=${setLimit} options=${[10, 15, 25, 50].map((n) => ({ value: n, label: String(n) }))} /><//>
        ${rule === 'lapsed' && html`<${Field} label="No gift in the last"><${Segmented} value=${days} onChange=${setDays}
          options=${[{ value: 60, label: '2 months' }, { value: 120, label: '4 months' }, { value: 365, label: 'a year' }]} /><//>`}
      </div>
      <${Field} label="Name" optional><${Input} value=${name} onInput=${setName} placeholder="Tuesday call time" /><//>
      <h3 class="hq-section__title">Who is on it</h3>
      ${sug.loading && !sug.data ? html`<${Skeleton} lines=${5} />` : items.length === 0 ? html`<${Callout} tone="info">Nobody fits right now. Try another choice.<//>`
        : html`<ul class="fr-preview">${items.map((p) => html`<li key=${p.donor_id}><strong>${p.name}${!p.phone ? ' (no phone number)' : ''}</strong>
            <span>${p.why} Ask for ${money(p.ask_cents)}.</span></li>`)}</ul>`}
    </div>
  <//>`;
}

function Pledges() {
  const [status, setStatus] = useState('open');
  const q = useApi('/api/fundraising/calltime/pledges', { params: { status }, live: LIVE });
  const items = (q.data && q.data.items) || [];
  const change = async (p, st, msg) => { await api.patch(`/api/fundraising/calltime/pledges/${p.id}`, { status: st }); toast(msg); q.reload(); };
  return html`<${Section} class="fr-wrap-head" title="Promises" subtitle="Each promise is marked kept when a gift from that person arrives"
    action=${html`<${Segmented} size="sm" value=${status} onChange=${setStatus} label="Show" options=${[
      { value: 'open', label: 'Waiting' }, { value: 'fulfilled', label: 'Kept' }, { value: 'lapsed', label: 'Written off' }, { value: 'all', label: 'All' },
    ]} />`}>
    <${Card} flush>
      ${q.loading && !q.data ? html`<div class="fr-pad"><${Skeleton} lines=${4} /></div>` : items.length === 0
        ? html`<${EmptyState} icon="handshake" title=${status === 'open' ? 'No promises waiting' : 'Nothing here'}>${status === 'open' ? 'When someone promises on a call, it shows here until the gift arrives.' : ''}<//>`
        : html`<${List} inset=${false}>${items.map((p) => html`<${ListRow} key=${p.id} title=${p.name}
            href=${p.donor_id ? `/fundraising/donors/${p.donor_id}` : undefined}
            subtitle=${p.status === 'fulfilled' ? `${money(p.amount_cents)} promised ${date(p.pledged_at)}. ${money(p.received_cents)} arrived ${date(p.received_at)}.`
              : `${money(p.amount_cents)} promised ${date(p.pledged_at)}${p.due_date ? `, due ${date(p.due_date)}` : ''}${p.notes ? `. ${p.notes}` : ''}`}
            trailing=${p.status === 'open' ? html`<${Menu} label=${`Options for ${p.name}'s promise`} align="end" trigger=${html`<${Button} size="sm" iconRight="chevron-down">Change<//>`}
                items=${[{ label: 'Write it off', icon: 'circle-x', onClick: () => change(p, 'lapsed', 'Promise written off.') }, { label: 'Cancel it', icon: 'x', onClick: () => change(p, 'cancelled', 'Promise cancelled.') }]} />`
              : p.status === 'fulfilled' ? html`<${Badge} tone="good">Kept<//>`
              : html`<${Button} size="sm" variant="ghost" onClick=${() => change(p, 'open', 'Promise reopened.')}>Reopen<//>`} />`)}<//>`}
    <//>
  <//>`;
}
