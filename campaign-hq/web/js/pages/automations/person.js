// Automations, People, one person: who they are, their tags and fields, where they came from, the flows, broadcasts
// and sequences they went through, and (for people who may see donors) what they gave. The inbox shows the same
// details in its right-hand panel through `PersonDetails`.

import { html, useEffect, useState } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useSession } from '/js/lib/store.js';
import { money, num, date, relTime, plural } from '/js/lib/format.js';
import {
  Page, Avatar, Badge, Button, Callout, EmptyState, Field, Icon, Input, KeyValue, List, ListRow, Menu, Section,
  Select, Sheet, Skeleton, Tag, Textarea, Timeline, DateInput, toast, prompt, confirm, cx,
} from '/js/ui/index.js';

const safeUrl = (u) => (typeof u === 'string' && /^(https?:\/\/|\/files\/)/i.test(u) ? u : null);
const CHANNEL = { instagram: 'Instagram', messenger: 'Messenger', facebook: 'Facebook', simulator: 'Phone simulator' };
const SOURCE = { dm: 'Messaged us', comment: 'Commented on a post', keyword: 'Used a keyword', ref: 'Followed a link', story: 'Replied to a story', import: 'Imported from a list', ad: 'Came from an ad' };
export const sourceName = (s) => {
  if (!s) return 'Not known';
  const [kind, ...more] = String(s).split(':');
  const rest = more.join(':');
  if (!SOURCE[kind]) return s;
  // Keywords and link words mean something to a staffer; post and ad ids do not, so they are left out.
  if (rest && kind === 'keyword') return `${SOURCE[kind]} (${rest.toUpperCase()})`;
  if (rest && kind === 'ref') return `${SOURCE[kind]} (link word: ${rest})`;
  return SOURCE[kind];
};
const FLOW_STATUS = { active: 'In progress', waiting: 'Waiting', done: 'Finished', completed: 'Finished', stopped: 'Stopped', failed: 'Did not finish' };
const BC_STATUS = { sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Not sent', skipped: 'Skipped', blocked: 'Not sent', queued: 'Waiting to send' };

function fieldText(def, v) {
  if (v === undefined || v === null || v === '') return null;
  if (def && def.type === 'yes_no') return v === true || v === 'yes' ? 'Yes' : 'No';
  if (def && def.type === 'date') return date(`${v}T12:00:00`);
  return String(v);
}

// ---- editing ----

function EditSheet({ open, onClose, p, defs, onSaved }) {
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open && p) setForm({ name: p.name || '', email: p.email || '', phone: p.phone || '', zip: p.zip || '', notes: p.notes || '', fields: { ...(p.fields || {}) } });
  }, [open, p && p.id]);
  if (!form) return null;
  const set = (k, v) => setForm({ ...form, [k]: v });
  const setF = (k, v) => setForm({ ...form, fields: { ...form.fields, [k]: v } });
  const save = async () => {
    setBusy(true);
    try {
      const fields = {};
      for (const d of defs) {
        const v = form.fields[d.key];
        fields[d.key] = v === '' || v === undefined ? null : d.type === 'number' ? Number(v) : v;
      }
      await api.patch(`/api/inbox/contacts/${p.id}`, { name: form.name, email: form.email, phone: form.phone, zip: form.zip, notes: form.notes, fields });
      toast('Saved', { tone: 'good' });
      onSaved && onSaved();
      onClose();
    } catch (_) { /* the toast says why */ } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title=${`Edit ${p.display_name}`} size="md"
    footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//>`}>
    <div class="inb-form">
      <${Field} label="Name" optional><${Input} value=${form.name} onInput=${(v) => set('name', v)} maxLength=${120} /><//>
      <${Field} label="Email" optional><${Input} type="email" value=${form.email} onInput=${(v) => set('email', v)} placeholder="name@example.com" /><//>
      <${Field} label="Phone" optional><${Input} type="tel" value=${form.phone} onInput=${(v) => set('phone', v)} /><//>
      <${Field} label="ZIP code" optional><${Input} value=${form.zip} onInput=${(v) => set('zip', v)} maxLength=${10} /><//>
      ${defs.map((d) => html`<${Field} key=${d.key} label=${d.label} optional>
        ${d.type === 'choice' ? html`<${Select} value=${form.fields[d.key] || ''} onChange=${(v) => setF(d.key, v)} options=${[{ value: '', label: 'Not set' }, ...(d.options || []).map((o) => ({ value: o, label: o }))]} />`
          : d.type === 'yes_no' ? html`<${Select} value=${form.fields[d.key] === true ? 'yes' : form.fields[d.key] === false ? 'no' : (form.fields[d.key] || '')}
              onChange=${(v) => setF(d.key, v === '' ? '' : v === 'yes')} options=${[{ value: '', label: 'Not set' }, { value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} />`
            : d.type === 'date' ? html`<${DateInput} value=${form.fields[d.key] || ''} onChange=${(v) => setF(d.key, v)} />`
              : html`<${Input} type=${d.type === 'number' ? 'number' : 'text'} value=${form.fields[d.key] ?? ''} onInput=${(v) => setF(d.key, v)} maxLength=${500} />`}
      <//>`)}
      <${Field} label="Notes about them" optional hint="Only the team sees these."><${Textarea} value=${form.notes} onInput=${(v) => set('notes', v)} rows=${3} maxLength=${2000} /><//>
    </div>
  <//>`;
}

function MergeSheet({ open, onClose, p }) {
  const [q, setQ] = useState('');
  const [other, setOther] = useState(null);
  const [busy, setBusy] = useState(false);
  const found = useApi('/api/inbox/contacts', { params: { q: q.trim(), limit: 8 }, skip: !open || q.trim().length < 2, quiet: true });
  useEffect(() => { if (open) { setQ(''); setOther(null); } }, [open]);
  const go = async () => {
    if (!other) return;
    const ok = await confirm({ title: `Merge ${other.display_name} into ${p.display_name}?`, body: `Their messages, tags, flows and gifts move to ${p.display_name}, and ${other.display_name} is removed. This cannot be undone.`, confirmLabel: 'Merge', danger: true });
    if (!ok) return;
    setBusy(true);
    try { await api.post('/api/inbox/contacts/merge', { keep_id: p.id, merge_id: other.id }); toast(`Merged into ${p.display_name}`, { tone: 'good' }); onClose(); } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  const list = ((found.data && found.data.items) || []).filter((x) => x.id !== p.id);
  return html`<${Sheet} open=${open} onClose=${onClose} title="Merge with another person" subtitle=${`Keep ${p.display_name} and bring in someone who is really the same person.`}
    footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" tone="bad" disabled=${!other} loading=${busy} onClick=${go}>Merge<//>`}>
    <div class="inb-form">
      <${Field} label="Find the other person"><${Input} icon="search" value=${q} onInput=${setQ} placeholder="Name, handle, email or phone" autofocus /><//>
      ${q.trim().length >= 2 && (list.length === 0 && !found.loading ? html`<p class="inb-muted">Nobody else matches.</p>`
        : html`<${List}>${list.map((x) => html`<${ListRow} key=${x.id} title=${x.display_name} subtitle=${[x.username && `@${x.username}`, x.email, CHANNEL[x.channel_kind]].filter(Boolean).join(', ')}
            leading=${html`<${Avatar} name=${x.display_name} size=${32} />`} selected=${other && other.id === x.id} onClick=${() => setOther(x)}
            trailing=${other && other.id === x.id ? html`<${Icon} name="check" />` : null} />`)}<//>`)}
      <${Callout} tone="info" icon="info">Where both have a value, ${p.display_name}'s is kept.<//>
    </div>
  <//>`;
}

function TagEditor({ p, onChange }) {
  const session = useSession();
  const all = useApi('/api/inbox/tags', { quiet: true });
  const mine = new Set((p.tags || []).map((t) => t.id));
  const canEdit = session.can('reply_inbox');
  const add = async (name) => { try { await api.post(`/api/inbox/contacts/${p.id}/tags`, { name }); onChange(); all.reload(); } catch (_) { /* toast */ } };
  const remove = async (name) => { try { await api.del(`/api/inbox/contacts/${p.id}/tags`, { name }); onChange(); } catch (_) { /* toast */ } };
  const newTag = async () => { const v = await prompt({ title: 'New tag', label: 'Tag name', placeholder: 'Like Volunteer', confirmLabel: 'Add tag' }); if (v && v.trim()) add(v.trim().slice(0, 40)); };
  const options = ((all.data && all.data.items) || []).filter((t) => !mine.has(t.id));
  return html`<div class="inb-tags">
    ${(p.tags || []).map((t) => html`<${Tag} key=${t.id} tone=${t.tone} onRemove=${canEdit ? () => remove(t.name) : undefined}>${t.name}<//>`)}
    ${(p.tags || []).length === 0 && html`<span class="inb-muted">No tags yet.</span>`}
    ${canEdit && html`<${Menu} label="Add a tag" width=${240} trigger=${html`<${Button} size="sm" variant="ghost" icon="plus">Tag<//>`}
      items=${[...options.map((t) => ({ label: t.name, hint: num(t.count), onClick: () => add(t.name) })), { label: 'New tag', icon: 'plus', onClick: newTag }]} />`}
  </div>`;
}

/** The person's details. `compact` is the inbox's narrow panel. */
export function PersonDetails({ id, compact }) {
  useCss('/css/pages/inbox.css');
  const session = useSession();
  const r = useApi(`/api/inbox/contacts/${id}`, { live: ['inbox.conversation.changed', 'flows.run.changed', 'broadcasts.broadcast.changed'] });
  const [edit, setEdit] = useState(false);
  const [merge, setMerge] = useState(false);
  if (r.error && !r.data) return html`<${EmptyState} icon="user-x" title="This person could not be found">${r.error.status === 404 ? 'They may have been merged into someone else.' : r.error.message}<//>`;
  if (!r.data) return html`<div class="inb-pd" aria-busy="true"><${Skeleton} h=${56} round /><${Skeleton} lines=${4} /><${Skeleton} h=${120} /></div>`;
  const d = r.data;
  const p = d.person;
  const defs = d.field_defs || [];
  const g = d.giving;
  const followerText = p.is_follower === true || p.is_follower === 1 ? 'Follows us' : p.is_follower === false || p.is_follower === 0 ? 'Does not follow us' : 'Not known';
  const facts = [
    { label: 'Channel', value: `${CHANNEL[p.channel_kind] || 'Messages'}${p.channel_name && p.channel_name !== CHANNEL[p.channel_kind] ? `, ${p.channel_name}` : ''}` },
    { label: 'Follower', value: followerText },
    { label: 'Email', value: p.email || null },
    { label: 'Phone', value: p.phone || null },
    { label: 'ZIP code', value: p.zip || null },
    { label: 'Came from', value: sourceName(p.source) },
    { label: 'First seen', value: p.first_seen_at ? date(p.first_seen_at) : null },
    { label: 'Last message', value: p.last_message_at ? relTime(p.last_message_at) : 'Never' },
  ];
  if (p.follower_count) facts.splice(2, 0, { label: 'Their followers', value: num(p.follower_count) });
  const custom = defs.map((f) => ({ label: f.label, value: fieldText(f, (p.fields || {})[f.key]) }));
  const runs = d.flows || [];
  const bcs = d.broadcasts || [];
  const seqs = d.sequences || [];
  const journey = [
    ...runs.map((x) => ({ id: `f${x.id}`, at: x.started_at, icon: 'workflow', tone: 'lavender', title: `Flow: ${x.flow_name || 'a flow that was removed'}`, body: FLOW_STATUS[x.status] || x.status })),
    ...bcs.map((x) => ({ id: `b${x.id}${x.at}`, at: x.at, icon: 'megaphone', tone: 'sky', title: `Broadcast: ${x.name}`, body: [BC_STATUS[x.status] || x.status, x.reason].filter(Boolean).join('. ') })),
    ...seqs.map((x) => ({ id: `s${x.id}`, at: x.started_at, icon: 'list-ordered', tone: 'mint', title: `Sequence: ${x.name}`, body: x.status === 'active' ? `On step ${(x.step || 0) + 1}` : x.status })),
  ].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const canEditPeople = session.can('edit_automations');

  return html`<div class=${cx('inb-pd', compact && 'is-compact')}>
    <div class="inb-pd__head">
      <${Avatar} name=${p.display_name} src=${safeUrl(p.avatar_url)} size=${compact ? 48 : 64} />
      <div class="inb-pd__names">
        <h2 class="inb-pd__name">${p.display_name}</h2>
        <p class="inb-pd__sub">${p.username ? `@${p.username}` : CHANNEL[p.channel_kind] || ''}</p>
        <div class="inb-pd__badges">
          ${p.automation_paused && html`<${Badge} tone="warn">Automation paused<//>`}
          ${p.opted_out && html`<${Badge} tone="bad">Opted out<//>`}
          ${g && g.donor && html`<${Badge} tone="good">Gave ${money(g.donor.total_cents)}<//>`}
          ${p.window_open && html`<${Badge} tone="info">Can message now<//>`}
        </div>
      </div>
    </div>
    <div class="inb-pd__actions">
      ${session.can('reply_inbox') && html`<${Button} size="sm" icon="pencil" onClick=${() => setEdit(true)}>Edit<//>`}
      ${compact ? html`<${Button} size="sm" variant="ghost" icon="external-link" href=${`/automations/people/${p.id}`}>Full profile<//>`
        : html`<${Button} size="sm" icon="message-square" href=${`/inbox/${p.id}`} disabled=${!p.last_message_at}>Open conversation<//>`}
      ${canEditPeople && !compact && html`<${Button} size="sm" variant="ghost" icon="users" onClick=${() => setMerge(true)}>Merge<//>`}
    </div>

    <${Section} title="Tags"><${TagEditor} p=${p} onChange=${() => r.reload()} /><//>
    <${Section} title="Details"><${KeyValue} items=${facts} cols=${compact ? 1 : 2} /><//>
    ${custom.length > 0 && html`<${Section} title="Custom fields"><${KeyValue} items=${custom} cols=${compact ? 1 : 2} /><//>`}
    ${p.notes && html`<${Section} title="Notes"><p class="inb-pd__notes">${p.notes}</p><//>`}

    ${g ? html`<${Section} title="Giving">
      ${g.donor ? html`
        <${KeyValue} cols=${compact ? 2 : 3} items=${[
          { label: 'Total given', value: money(g.donor.total_cents) },
          { label: 'Gifts', value: num(g.donor.gift_count) },
          { label: 'Largest', value: g.donor.largest_cents ? money(g.donor.largest_cents) : null },
          { label: 'First gift', value: g.donor.first_gift_at ? date(g.donor.first_gift_at) : null },
          { label: 'Last gift', value: g.donor.last_gift_at ? date(g.donor.last_gift_at) : null },
          { label: 'Monthly', value: g.donor.recurring_active ? money(g.donor.recurring_cents) : 'No' },
        ]} />
        ${(g.gifts || []).length > 0 && html`<ul class="inb-gifts">${g.gifts.slice(0, compact ? 5 : 25).map((x) => html`<li key=${x.lineitem_id}>
          <span>${date(x.paid_at)}${x.recurring ? ', monthly' : ''}${x.form_name ? `, ${x.form_name}` : ''}</span><strong>${money(x.amount_cents)}</strong></li>`)}</ul>`}
        ${(g.attributions || []).length > 0 && html`<p class="inb-pd__label">Gifts after our messages</p>
          <ul class="inb-gifts">${g.attributions.map((a, i) => html`<li key=${i}><span>${a.source_name || a.source_type}, ${date(a.at)}</span><strong>${money(a.amount_cents)}</strong></li>`)}</ul>`}`
        : html`<p class="inb-muted">No gifts matched to this person yet.</p>`}
    <//>` : null}

    <${Section} title="What they went through">
      ${journey.length ? html`<${Timeline} items=${journey.slice(0, compact ? 8 : 50)} />` : html`<p class="inb-muted">No flows, broadcasts or sequences yet.</p>`}
    <//>
    <p class="inb-pd__foot">${plural(d.counts.in, 'message')} from them, ${plural(d.counts.out, 'message')} to them, ${plural(d.counts.notes, 'team note')}.</p>
    <${EditSheet} open=${edit} onClose=${() => setEdit(false)} p=${p} defs=${defs} onSaved=${() => r.reload()} />
    ${!compact && html`<${MergeSheet} open=${merge} onClose=${() => { setMerge(false); r.reload(); }} p=${p} />`}
  </div>`;
}

export default function PersonPage({ route }) {
  useCss('/css/pages/inbox.css');
  const id = route.params.id;
  const r = useApi(`/api/inbox/contacts/${id}`, { quiet: true });
  const name = r.data ? r.data.person.display_name : 'Person';
  return html`<${Page} title=${name} back=${{ href: '/automations/people', label: 'People' }} wide>
    <div class="inb-personpage"><${PersonDetails} id=${id} /></div>
  <//>`;
}

