// Fundraising, one donor (/fundraising/donors/:id): what they gave, their monthly gift, promises and calls, the link
// tags they came through, how close they are to the limit, plus tags, notes and "do not contact" for the team.
// Data from /api/fundraising/donors/:id (crates/fundraising). Needs view_donors; editing needs edit_fundraising.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import {
  Page, Section, Grid, Card, Stat, Button, Badge, Tag, EmptyState, Skeleton, Table, List, ListRow, KeyValue, Callout, Input,
  Textarea, Toggle, Avatar, Sheet, Select, Field, toast, usePhone,
} from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, navigate } from '/js/lib/router.js';
import { money, moneyExact, num, date, dateLong, plural, phone as fmtPhone } from '/js/lib/format.js';
import { LIVE, Ago, LoadError, STATUS, headBits } from './shared.js';
import { AddToSchedule } from '../schedule/repeat.js';
import { ThankYouSheet, overWords } from '/js/pages/finance/shared.js';
import { PersonTimeline } from '/js/pages/imports/timeline.js';

export default function DonorPage() {
  const phone = usePhone();
  useCss('/css/pages/fundraising.css');
  const s = useSession();
  const [thank, setThank] = useState(false);
  const { params } = useRoute();
  const id = params.id;
  const q = useApi(`/api/fundraising/donors/${encodeURIComponent(id)}`, { live: LIVE });
  const back = { href: '/fundraising/donors', label: 'Donors' };
  if (q.error && !q.data) {
    return html`<${Page} title="Donor" back=${back}><${LoadError} error=${q.error} reload=${q.error.status === 404 ? null : q.reload} what="this donor" /><//>`;
  }
  if (!q.data) return html`<${Page} title="Donor" back=${back}><div class="fr-page"><${Skeleton} h=${120} /><${Skeleton} lines=${8} /></div><//>`;
  const { donor: d, gifts, recurring, pledges, calls, compliance: c, refcodes } = q.data;
  const canEdit = s.can('edit_fundraising');
  const lastGift = gifts.find((g) => g.status !== 'refunded');
  const actions = [
    lastGift && !d.do_not_contact && html`<${Button} key="thank" icon="heart" onClick=${() => setThank(true)}>Thank-you note<//>`,
    s.can('use_call_time') && !d.do_not_contact && html`<${AddToCall} key="call" donor=${d} />`,
  ].filter(Boolean);
  return html`<${Page} title=${d.name} back=${back} subtitle=${[d.city, d.state].filter(Boolean).join(', ')}
    ...${headBits(phone, actions.length ? actions : null)}>
    ${thank && html`<${ThankYouSheet} name=${d.name} cents=${lastGift.amount_cents} date=${lastGift.local_date || String(lastGift.paid_at).slice(0, 10)} onClose=${() => setThank(false)} />`}
    <div class="fr-page">
      ${c.elections.filter((e) => e.over_cents > 0).map((e) => html`<${Callout} key=${e.election} tone="bad" title="Over the limit: fix needed">
        Gave ${money(e.given_cents)} for ${e.election ? `the ${e.label.toLowerCase()}` : 'this election'}, ${money(e.over_cents)} more than the ${money(c.limits.per_election_cents)} limit.
        Finance, Compliance says how to fix it and by when.<//>`)}
      ${q.data.missing_job && html`<${Callout} tone="warn" title="Missing donor details">They gave ${overWords(c.limits.itemize_cents)}, so their employer and job must be reported. Ask them and add it in ActBlue.<//>`}
      ${d.do_not_contact && html`<${Callout} tone="info" title="Do not contact">They asked not to be contacted. They are left off call lists.<//>`}
      <${Grid} cols=${4} min=${170}>
        <${Stat} filled tone="mint" label="Given in all" value=${money(d.total_cents)} sub=${plural(d.gift_count, 'gift')} />
        <${Stat} label="Largest gift" value=${money(d.largest_cents)} icon="trophy" tone="butter" />
        <${Stat} label="Can still give" value=${money(c.can_still_give_cents)} icon="gauge" tone=${c.can_still_give_cents > 0 ? 'sky' : 'rose'} sub="This election" />
        <${Stat} label="Monthly gift" value=${d.recurring_active ? money(d.recurring_cents) : 'None'} icon="repeat" tone="lavender" />
      <//>
      <${Grid} cols=${2} min=${320}>
        <${Card} title="Contact">
          <${KeyValue} items=${[
            { label: 'Email', value: d.email ? html`<a class="fr-code" href=${`mailto:${d.email}`}>${d.email}</a>` : 'None' },
            { label: 'Phone', value: d.phone ? html`<a href=${`tel:${d.phone.replace(/[^0-9+]/g, '')}`}>${fmtPhone(d.phone) || d.phone}</a>` : 'None' },
            { label: 'Address', value: [d.addr1, d.city, d.state, d.zip].filter(Boolean).join(', ') || 'None' },
            { label: 'Job', value: [d.occupation, d.employer].filter(Boolean).join(' at ') || html`<span class="fr-muted">Not given</span>` },
            { label: 'First gift', value: d.first_gift_at ? dateLong(d.first_gift_at) : 'None' },
            { label: 'Last gift', value: html`<${Ago} at=${d.last_gift_at} />` },
          ]} />
        <//>
        <${TeamNotes} donor=${d} canEdit=${canEdit} reload=${q.reload} />
      <//>
      <${Section} title="Gifts" subtitle=${`${plural(gifts.length, 'gift')}, newest first`}>
        <${Card} flush><${Gifts} gifts=${gifts} /><//>
      <//>
      ${recurring.length > 0 && html`<${Section} title="Monthly gifts">
        <${Card} flush><${List} inset=${false}>${recurring.map((r) => html`<${ListRow} key=${r.id} title=${`${money(r.amount_cents)} ${r.period === 'weekly' ? 'a week' : 'a month'}`}
          subtitle=${`Started ${date(r.started_at)}, ${plural(r.charges, 'charge')}${r.cancelled_at ? `, stopped ${date(r.cancelled_at)}` : ''}`}
          trailing=${html`<${Badge} tone=${r.status === 'active' ? 'good' : 'slate'}>${r.status === 'active' ? 'Active' : r.status === 'cancelled' ? 'Stopped' : r.status === 'completed' ? 'Finished' : 'Lapsed'}<//>`} />`)}<//><//>
      <//>`}
      <${Grid} cols=${2} min=${320}>
        <${Card} title="Calls and promises">
          ${calls.length === 0 && pledges.length === 0 ? html`<p class="fr-muted">No calls yet.</p>` : html`<${List} inset=${false}>
            ${pledges.map((p) => html`<${ListRow} key=${p.id} title=${`Promised ${money(p.amount_cents)}`} subtitle=${`${date(p.pledged_at)}${p.due_date ? `, due ${date(p.due_date)}` : ''}${p.notes ? `, ${p.notes}` : ''}`}
              trailing=${html`<span class="fr-row"><${Badge} tone=${p.status === 'fulfilled' ? 'good' : p.status === 'open' ? 'mint' : 'slate'}>${{ open: 'Waiting for the gift', fulfilled: 'Kept', lapsed: 'Written off', cancelled: 'Cancelled' }[p.status]}<//>
                ${p.status === 'open' ? html`<${AddToSchedule} kind="pledge" id=${p.id} label="Schedule a call" defaultDate=${p.due_date || ''} />` : null}</span>`} />`)}
            ${calls.map((k) => html`<${ListRow} key=${k.id} title=${(STATUS[k.status] || {}).label || k.status} href=${`/fundraising/calltime/${k.sheet_id}`}
              subtitle=${`${k.sheet_name}${k.called_at ? `, ${date(k.called_at)}` : ''}${k.notes ? `, ${k.notes}` : ''}`} chevron />`)}
          <//>`}
        <//>
        <${Card} title="Came through" subtitle="Link tags on their gifts">
          ${refcodes.length === 0 ? html`<p class="fr-muted">No link tags.</p>` : html`<${List} inset=${false}>${refcodes.map((r) => html`<${ListRow} key=${r.code || 'none'}
            title=${r.code ? r.label || r.code : 'No link tag'} subtitle=${plural(r.gifts, 'gift')} value=${money(r.raised_cents)} />`)}<//>`}
        <//>
      <//>
      <${Section} title="Timeline" subtitle="Every gift, call, door knock, text and note, newest first, with where each came from">
        <${PersonTimeline} donorId=${d.id} />
      <//>
      <p class="fr-small">${c.limits.label}. Gifts ${overWords(c.limits.itemize_cents)} in a cycle are reported with the donor's name.</p>
    </div>
  <//>`;
}

function Gifts({ gifts }) {
  const phone = usePhone();
  if (!gifts.length) return html`<${EmptyState} icon="gift" title="No gifts" />`;
  if (phone) {
    return html`<${List} inset=${false}>${gifts.map((g) => html`<${ListRow} key=${g.lineitem_id} title=${moneyExact(g.amount_cents)}
      subtitle=${`${date(g.paid_at)}, ${g.refcode_label || g.refcode || 'No link tag'}${g.recurring ? ', monthly' : ''}`}
      trailing=${g.status !== 'paid' && html`<${Badge} tone="rose">Refunded<//>`} />`)}<//>`;
  }
  return html`<${Table} caption="Gifts" rowKey="lineitem_id" rows=${gifts} columns=${[
    { key: 'paid_at', label: 'Date', render: (g) => date(g.paid_at) },
    { key: 'amount_cents', label: 'Amount', num: true, render: (g) => html`<strong>${moneyExact(g.amount_cents)}</strong>` },
    { key: 'refcode', label: 'Link tag', render: (g) => g.refcode_label || g.refcode || html`<span class="fr-muted">None</span>` },
    { key: 'form_name', label: 'Page', render: (g) => g.form_name || 'None' },
    { key: 'kind', label: '', render: (g) => html`<span class="fr-tags">${g.recurring && html`<${Badge} tone="lavender">Monthly<//>`}
      ${g.is_express ? html`<${Badge} tone="sky">Express<//>` : null}
      ${g.status !== 'paid' && html`<${Badge} tone="rose">${g.status === 'disputed' ? 'Disputed' : 'Refunded'}<//>`}</span>` },
    { key: 'receipt_id', label: 'Receipt', render: (g) => html`<span class="fr-code">${g.receipt_id || ''}</span>` },
  ]} />`;
}

function TeamNotes({ donor, canEdit, reload }) {
  const [notes, setNotes] = useState(donor.notes || '');
  const [tag, setTag] = useState('');
  const [busy, setBusy] = useState(false);
  // Take in notes saved elsewhere, but never wipe what is being typed here.
  const serverNotes = useRef(donor.notes || '');
  useEffect(() => {
    const next = donor.notes || '';
    setNotes((cur) => (cur === serverNotes.current ? next : cur));
    serverNotes.current = next;
  }, [donor.notes]);
  const save = async (patch, msg, what = 'other') => {
    setBusy(what);
    try { await api.patch(`/api/fundraising/donors/${donor.id}`, patch); toast(msg, { tone: 'good' }); reload(); }
    finally { setBusy(false); }
  };
  const tags = donor.tags || [];
  const addTag = () => { const t = tag.trim(); if (!t) return; setTag(''); save({ tags: [...tags, t] }, 'Tag added.'); };
  return html`<${Card} title="For the team" subtitle="Only people on the campaign see this">
    <div class="fr-form">
      <div class="fr-tags">
        ${tags.length === 0 && html`<span class="fr-muted">No tags.</span>`}
        ${tags.map((t) => html`<${Tag} key=${t} onRemove=${canEdit ? () => save({ tags: tags.filter((x) => x !== t) }, 'Tag removed.') : undefined}>${t}<//>`)}
      </div>
      ${canEdit && html`<div class="fr-row"><${Input} value=${tag} onInput=${setTag} onEnter=${addTag} placeholder="Add a tag, like Host committee" aria-label="New tag" />
        <${Button} icon="plus" onClick=${addTag} disabled=${!tag.trim()}>Add tag<//></div>`}
      ${canEdit ? html`<div class="fr-notes"><${Textarea} value=${notes} rows=${4} onInput=${setNotes} placeholder="Notes about this donor" aria-label="Notes" /></div>
        <div class="fr-spread">
          <${Toggle} checked=${!!donor.do_not_contact} onChange=${(v) => save({ do_not_contact: v }, v ? 'Marked do not contact.' : 'Contact allowed again.')} label="Do not contact" />
          <${Button} loading=${busy === 'notes'} disabled=${notes === (donor.notes || '')} onClick=${() => save({ notes }, 'Notes saved.', 'notes')}>Save notes<//>
        </div>`
        : html`<p>${donor.notes || html`<span class="fr-muted">No notes.</span>`}</p>`}
    </div>
  <//>`;
}

function AddToCall({ donor }) {
  const [open, setOpen] = useState(false);
  const sheets = useApi('/api/fundraising/calltime/sheets', { skip: !open });
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const items = (sheets.data && sheets.data.items) || [];
  const add = async () => {
    setBusy(true);
    try {
      if (pick === 'new') {
        const r = await api.post('/api/fundraising/calltime/sheets', { name: `Call ${donor.first_name || donor.name}`, donor_ids: [donor.id] });
        navigate(`/fundraising/calltime/${r.id}`);
      } else {
        await api.post(`/api/fundraising/calltime/sheets/${pick}/items`, { donor_id: donor.id });
        toast('Added to the call list.', { tone: 'good', action: { label: 'Open', onClick: () => navigate(`/fundraising/calltime/${pick}`) } });
        setOpen(false);
      }
    } finally { setBusy(false); }
  };
  return html`<${Button} icon="phone" onClick=${() => setOpen(true)}>Add to a call list<//>
    ${open && html`<${Sheet} open onClose=${() => setOpen(false)} title="Add to a call list" size="sm"
      footer=${html`<${Button} onClick=${() => setOpen(false)}>Cancel<//><${Button} variant="primary" loading=${busy} disabled=${!pick} onClick=${add}>Add<//>`}>
      <${Field} label="Which list">${sheets.loading && !sheets.data ? html`<${Skeleton} h=${40} />`
        : html`<${Select} value=${pick} placeholder="Pick a list" onChange=${setPick}
            options=${[...items.map((x) => ({ value: x.id, label: `${x.name} (${plural(x.people, 'person', 'people')})` })), { value: 'new', label: 'A new list with just them' }]} />`}<//>
    <//>`}`;
}
