// Automations, People: everyone we can message, as a searchable table (tags, follower, source, last message, what
// they gave), with bulk tagging, export, CSV import with column matching, and the lists behind it all: tags and their
// colours, custom fields, saved segments with a live count, and saved replies for the inbox.

import { html, useEffect, useMemo, useRef, useState } from '/js/lib/html.js';
import { api, useApi, queryString } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useSession } from '/js/lib/store.js';
import { navigate, useRoute, setQuery } from '/js/lib/router.js';
import { money, num, relTime, plural, date } from '/js/lib/format.js';
import {
  Page, Avatar, Button, Callout, EmptyState, Field, FileDrop, IconButton, Input, LoadMore, Menu, SearchInput, Segmented,
  Select, Sheet, Table, Tag, Textarea, TonePicker, Badge, Card, toast, prompt, confirm, usePhone, cx,
} from '/js/ui/index.js';
import { sourceName } from './person.js';

const TABS = [
  { value: 'people', label: 'People' },
  { value: 'tags', label: 'Tags' },
  { value: 'fields', label: 'Fields' },
  { value: 'segments', label: 'Segments' },
  { value: 'replies', label: 'Saved replies' },
];
const follower = (v) => (v === true || v === 1 ? 'Yes' : v === false || v === 0 ? 'No' : 'Not known');

// ---- import ----

const TARGETS = [
  { value: 'skip', label: 'Leave out' },
  { value: 'name', label: 'Full name' },
  { value: 'first_name', label: 'First name' },
  { value: 'last_name', label: 'Last name' },
  { value: 'username', label: 'Instagram handle' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'zip', label: 'ZIP code' },
  { value: 'tags', label: 'Tags (split by ; or ,)' },
];

function ImportSheet({ open, onClose, fields, channels, onDone }) {
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState(null);
  const [mapping, setMapping] = useState({});
  const [tag, setTag] = useState('');
  const [channel, setChannel] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  useEffect(() => { if (open) { setCsv(''); setFileName(''); setPreview(null); setMapping({}); setTag(''); setResult(null); setChannel(''); } }, [open]);

  const read = async (files) => {
    const f = files && files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { toast('That file is too big. Lists can be up to 5 MB.', { tone: 'warn' }); return; }
    const text = await f.text();
    setFileName(f.name); setCsv(text); setBusy(true);
    try {
      const p = await api.post('/api/inbox/contacts/import/preview', { csv: text });
      setPreview(p); setMapping({ ...p.suggested });
    } catch (_) { setCsv(''); } finally { setBusy(false); }
  };
  const targets = [...TARGETS, ...fields.map((f) => ({ value: `field.${f.key}`, label: `Field: ${f.label}` }))];
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.post('/api/inbox/contacts/import', { csv, mapping, tag: tag.trim() || null, channel_id: channel || null });
      setResult(r); onDone && onDone();
    } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  const mapped = Object.values(mapping).some((v) => ['email', 'username', 'phone'].includes(v));

  return html`<${Sheet} open=${open} onClose=${onClose} title="Import people from a spreadsheet" size="lg"
    subtitle="Save your spreadsheet as CSV. We match people by email, then Instagram handle, then phone, and only fill in what is empty."
    footer=${result ? html`<${Button} variant="primary" onClick=${onClose}>Done<//>`
      : html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" icon="upload" disabled=${!preview || !mapped} loading=${busy} onClick=${go}>
        ${preview ? `Import ${plural(preview.total, 'row')}` : 'Import'}<//>`}>
    ${result ? html`<div class="inb-form">
      <${Callout} tone="good" icon="circle-check" title="Import finished">
        ${plural(result.created, 'new person', 'new people')}, ${plural(result.updated, 'person', 'people')} updated, ${plural(result.skipped, 'row')} left out.
      <//>
      ${(result.problems || []).length > 0 && html`<ul class="inb-problems">${result.problems.slice(0, 20).map((pr, i) => html`<li key=${i}>${typeof pr === 'string' ? pr : `Row ${pr.row}: ${pr.problem || pr.message}`}</li>`)}</ul>`}
    </div>` : !preview ? html`<${FileDrop} accept=".csv,text/csv" onFiles=${read} busy=${busy} title="Drop a CSV file here" hint="Or click to pick one. Up to 5 MB and 20,000 rows." />`
      : html`<div class="inb-form">
        <p class="inb-muted">${fileName}: ${plural(preview.total, 'row')}. Match each column to what it holds.</p>
        <div class="inb-map">
          ${preview.headers.map((h, i) => html`<div key=${h} class="inb-map__row">
            <div class="inb-map__col"><strong>${h || `Column ${i + 1}`}</strong>
              <span class="inb-muted">${(preview.rows || []).map((r) => (Array.isArray(r) ? r[i] : r[h])).filter(Boolean).slice(0, 2).join(', ') || 'Empty'}</span></div>
            <${Select} value=${mapping[h] || 'skip'} onChange=${(v) => setMapping({ ...mapping, [h]: v })} options=${targets} aria-label=${`What ${h} holds`} />
          </div>`)}
        </div>
        ${!mapped && html`<${Callout} tone="warn" icon="alert-triangle">Match at least one column to Email, Instagram handle or Phone so we can tell people apart.<//>`}
        <${Field} label="Tag everyone in this list" optional hint="Handy for finding them later, like Signup sheet December."><${Input} value=${tag} onInput=${setTag} maxLength=${40} /><//>
        ${channels.length > 1 && html`<${Field} label="Channel for new people"><${Select} value=${channel || channels[0].id} onChange=${setChannel}
          options=${channels.map((c) => ({ value: c.id, label: `${({ instagram: 'Instagram', messenger: 'Messenger', facebook: 'Facebook' })[c.kind] || 'Test channel'}${c.name ? `, ${c.name}` : ''}` }))} /><//>`}
        <p class="inb-muted">New people from a list cannot be messaged until they write to us first.</p>
      </div>`}
  <//>`;
}

// ---- the people table ----

function PeopleTab() {
  const session = useSession();
  const route = useRoute();
  const phone = usePhone();
  const donors = session.can('view_donors');
  const canExport = session.can('export_data');
  const canEdit = session.can('edit_automations');
  const qy = route.query;
  const [q, setQ] = useState(qy.q || '');
  const [qLive, setQLive] = useState(q);
  useEffect(() => { const t = setTimeout(() => setQLive(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const sort = { key: qy.sort || 'last', dir: qy.dir || 'desc' };
  const filters = { tag: qy.tag || undefined, follower: qy.follower || undefined, source: qy.source || undefined, segment: qy.segment || undefined, gave: donors ? qy.gave || undefined : undefined };
  const params = { q: qLive || undefined, ...filters, sort: sort.key, dir: sort.dir, limit: 50 };
  const list = useApi('/api/inbox/contacts', { params, live: ['inbox.conversation.changed'] });
  const tags = useApi('/api/inbox/tags', { quiet: true, live: ['inbox.conversation.changed'] });
  const segs = useApi('/api/inbox/segments', { quiet: true });
  const fields = useApi('/api/inbox/fields', { quiet: true });
  const channels = useApi('/api/inbox/channels', { quiet: true });
  const [more, setMore] = useState({ items: [], next: undefined, busy: false });
  const [selected, setSelected] = useState([]);
  const [importing, setImporting] = useState(false);
  const key = JSON.stringify(params);
  useEffect(() => { setMore({ items: [], next: undefined, busy: false }); setSelected([]); }, [key]);
  const items = [...((list.data && list.data.items) || []), ...more.items];
  const next = more.next !== undefined ? more.next : list.data && list.data.next;
  const total = list.data ? list.data.total : null;
  const tagList = (tags.data && tags.data.items) || [];
  const set = (patch) => setQuery(patch, { replace: true });

  const loadMore = async () => {
    if (!next || more.busy) return;
    setMore({ ...more, busy: true });
    try { const r = await api.get('/api/inbox/contacts', { ...params, cursor: next }); setMore({ items: [...more.items, ...(r.items || [])], next: r.next || null, busy: false }); } catch (_) { setMore({ ...more, busy: false }); }
  };
  const bulk = async (tagName, remove) => {
    try {
      const r = await api.post('/api/inbox/contacts/bulk-tag', { ids: selected, tag: tagName, remove: !!remove });
      toast(`${remove ? 'Removed' : 'Added'} ${tagName} ${remove ? 'from' : 'to'} ${plural(r.changed, 'person', 'people')}`, { tone: 'good' });
      setSelected([]); list.reload(); tags.reload();
    } catch (_) { /* toast */ }
  };
  const newBulkTag = async () => { const v = await prompt({ title: `Tag ${plural(selected.length, 'person', 'people')}`, label: 'Tag name', placeholder: 'Like Volunteer', confirmLabel: 'Add tag' }); if (v && v.trim()) bulk(v.trim().slice(0, 40)); };
  const exportUrl = (ids) => `/api/inbox/contacts/export?${queryString(ids ? { ids: ids.join(',') } : { q: qLive || undefined, ...filters, sort: sort.key, dir: sort.dir })}`;
  const download = (ids) => { const a = document.createElement('a'); a.href = exportUrl(ids); a.download = ''; document.body.appendChild(a); a.click(); a.remove(); };

  const columns = [
    { key: 'name', label: 'Person', sortable: true, render: (r) => html`<span class="inb-cell-person"><${Avatar} name=${r.display_name} size=${32} />
      <span><span class="inb-cell-name">${r.display_name}</span><span class="inb-cell-sub">${r.username ? `@${r.username}` : r.email || ''}</span></span></span>` },
    { key: 'tags', label: 'Tags', render: (r) => html`<span class="inb-cell-tags">${(r.tags || []).slice(0, 3).map((t) => html`<${Tag} key=${t.id} tone=${t.tone}>${t.name}<//>`)}${(r.tags || []).length > 3 ? html`<span class="inb-muted">+${r.tags.length - 3}</span>` : ''}</span>` },
    { key: 'follower', label: 'Follower', render: (r) => html`<span class="inb-nowrap">${follower(r.is_follower)}</span>` },
    { key: 'source', label: 'Came from', render: (r) => sourceName(r.source) },
    { key: 'last', label: 'Last message', sortable: true, render: (r) => (r.last_message_at ? relTime(r.last_message_at) : html`<span class="inb-muted">Never</span>`) },
    ...(donors ? [{ key: 'gave', label: 'Gave', num: true, sortable: true, render: (r) => (r.donated_cents ? money(r.donated_cents) : html`<span class="inb-muted">\u2013</span>`) }] : []),
  ];
  const phoneCols = [columns[0], columns[4]];
  const filtersOn = !!(qLive || Object.values(filters).some(Boolean));

  return html`<div class="inb-people">
    <div class="inb-people__bar">
      <${SearchInput} value=${q} onInput=${setQ} placeholder="Search names, handles, email and phone" />
      <div class="inb-people__filters">
        <${Select} value=${qy.tag || ''} onChange=${(v) => set({ tag: v || null })} aria-label="Tag"
          options=${[{ value: '', label: 'Any tag' }, ...tagList.map((t) => ({ value: t.id, label: `${t.name} (${num(t.count)})` }))]} />
        <${Select} value=${qy.follower || ''} onChange=${(v) => set({ follower: v || null })} aria-label="Follower"
          options=${[{ value: '', label: 'Follows us?' }, { value: 'yes', label: 'Follows us' }, { value: 'no', label: 'Does not follow' }, { value: 'unknown', label: 'Not known' }]} />
        <${Select} value=${qy.source || ''} onChange=${(v) => set({ source: v || null })} aria-label="Came from"
          options=${[{ value: '', label: 'Any source' }, ...['dm', 'comment', 'keyword', 'ref', 'story', 'import'].map((s) => ({ value: s, label: sourceName(s) }))]} />
        <${Select} value=${qy.segment || ''} onChange=${(v) => set({ segment: v || null })} aria-label="Segment"
          options=${[{ value: '', label: 'Any segment' }, ...((segs.data && segs.data.items) || []).map((s) => ({ value: s.id, label: s.name }))]} />
        ${donors && html`<${Select} value=${qy.gave || ''} onChange=${(v) => set({ gave: v || null })} aria-label="Gave"
          options=${[{ value: '', label: 'Gave or not' }, { value: 'gave', label: 'Gave' }, { value: 'not_gave', label: 'Has not given' }]} />`}
      </div>
      <div class="inb-people__actions">
        ${canEdit && html`<${Button} size="sm" icon="upload" onClick=${() => setImporting(true)}>Import<//>`}
        ${canExport && html`<${Button} size="sm" icon="download" onClick=${() => download(null)} disabled=${!total}>Export${filtersOn ? ' these' : ''}<//>`}
      </div>
    </div>
    <p class="inb-people__count" aria-live="polite">${total === null ? '' : filtersOn ? `${plural(total, 'person', 'people')} match` : `${plural(total, 'person', 'people')} in all`}</p>
    ${selected.length > 0 && html`<div class="inb-bulk" role="region" aria-label="With the ticked people">
      <strong>${plural(selected.length, 'person', 'people')} ticked</strong>
      <${Menu} label="Add a tag" width=${240} trigger=${html`<${Button} size="sm" icon="tag">Add tag<//>`}
        items=${[...tagList.map((t) => ({ label: t.name, onClick: () => bulk(t.name) })), { label: 'New tag', icon: 'plus', onClick: newBulkTag }]} />
      <${Menu} label="Remove a tag" width=${240} trigger=${html`<${Button} size="sm" icon="tag" variant="ghost">Remove tag<//>`}
        items=${tagList.length ? tagList.map((t) => ({ label: t.name, onClick: () => bulk(t.name, true) })) : [{ label: 'No tags yet', disabled: true }]} />
      ${canExport && html`<${Button} size="sm" variant="ghost" icon="download" onClick=${() => download(selected)}>Export<//>`}
      <${Button} size="sm" variant="ghost" onClick=${() => setSelected([])}>Clear<//>
    </div>`}
    <${Table} columns=${phone ? phoneCols : columns} rows=${items} loading=${list.loading && !list.data} sort=${sort}
      onSort=${(s) => set({ sort: s.key === 'last' ? null : s.key, dir: s.dir })} selectable selected=${selected} onSelect=${setSelected}
      onRowClick=${(r) => navigate(`/automations/people/${r.id}`)} caption="People"
      empty=${filtersOn ? html`<${EmptyState} icon="search" title="Nobody matches">Try other words or clear the filters.<//>`
        : html`<${EmptyState} icon="users" title="No people yet" action=${canEdit && html`<${Button} icon="upload" onClick=${() => setImporting(true)}>Import a list<//>`}>
            People show up here when they message the campaign, comment or tap a link. You can also import a list.<//>`} />
    ${next && html`<${LoadMore} onClick=${loadMore} loading=${more.busy} />`}
    <${ImportSheet} open=${importing} onClose=${() => setImporting(false)} fields=${(fields.data && fields.data.items) || []}
      channels=${(channels.data && channels.data.items) || []} onDone=${() => { list.reload(); tags.reload(); fields.reload(); }} />
  </div>`;
}

// ---- tags ----

function TagsTab() {
  const session = useSession();
  const canAdd = session.can('reply_inbox');
  const canEdit = session.can('edit_automations');
  const tags = useApi('/api/inbox/tags', { live: ['inbox.conversation.changed'] });
  const [name, setName] = useState('');
  const add = async () => { const n = name.trim(); if (!n) return; try { await api.post('/api/inbox/tags', { name: n.slice(0, 40) }); setName(''); tags.reload(); } catch (_) { /* toast */ } };
  const rename = async (t) => { const v = await prompt({ title: 'Rename the tag', label: 'Tag name', value: t.name }); if (v && v.trim() && v.trim() !== t.name) { try { await api.patch(`/api/inbox/tags/${t.id}`, { name: v.trim() }); tags.reload(); } catch (_) { /* toast */ } } };
  const tone = async (t, v) => { try { await api.patch(`/api/inbox/tags/${t.id}`, { tone: v }); tags.reload(); } catch (_) { /* toast */ } };
  const remove = async (t) => { if (await confirm({ title: `Delete the tag ${t.name}?`, body: `It comes off ${plural(t.count, 'person', 'people')}. Nobody is removed.`, confirmLabel: 'Delete', danger: true })) { try { await api.del(`/api/inbox/tags/${t.id}`); tags.reload(); } catch (_) { /* toast */ } } };
  const items = (tags.data && tags.data.items) || [];
  return html`<div class="inb-lib">
    ${canAdd && html`<div class="inb-lib__add"><${Input} value=${name} onInput=${setName} placeholder="New tag, like Volunteer" maxLength=${40} onEnter=${add} aria-label="New tag name" />
      <${Button} variant="primary" icon="plus" onClick=${add} disabled=${!name.trim()}>Add tag<//></div>`}
    <${Table} columns=${[
      { key: 'name', label: 'Tag', render: (t) => html`<${Tag} tone=${t.tone}>${t.name}<//>` },
      { key: 'count', label: 'People', num: true, render: (t) => html`<a class="inb-link" href=${`/automations/people?tag=${encodeURIComponent(t.id)}`}>${num(t.count)}</a>` },
      ...(canEdit ? [{ key: 'tone', label: 'Colour', render: (t) => html`<${TonePicker} value=${t.tone} onChange=${(v) => tone(t, v)} label=${`Colour for ${t.name}`} />` },
        { key: 'x', label: '', align: 'right', render: (t) => html`<span class="inb-rowbtns"><${IconButton} icon="pencil" label=${`Rename ${t.name}`} onClick=${() => rename(t)} /><${IconButton} icon="trash-2" label=${`Delete ${t.name}`} onClick=${() => remove(t)} /></span>` }] : []),
    ]} rows=${items} loading=${tags.loading && !tags.data} empty=${html`<${EmptyState} icon="tag" title="No tags yet">Tags sort people into groups, like Volunteer or Hartford.<//>`} />
  </div>`;
}

// ---- custom fields ----

const FTYPES = [{ value: 'text', label: 'Text' }, { value: 'number', label: 'Number' }, { value: 'date', label: 'Date' }, { value: 'yes_no', label: 'Yes or no' }, { value: 'choice', label: 'Pick from a list' }];

function FieldsTab() {
  const session = useSession();
  const canEdit = session.can('edit_automations');
  const fields = useApi('/api/inbox/fields');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ label: '', type: 'text', options: '' });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.post('/api/inbox/fields', { label: form.label.trim(), type: form.type, options: form.type === 'choice' ? form.options.split(/\n|,/).map((s) => s.trim()).filter(Boolean) : [] });
      setOpen(false); setForm({ label: '', type: 'text', options: '' }); fields.reload();
    } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  const remove = async (f) => { if (await confirm({ title: `Delete the field ${f.label}?`, body: `It is cleared on ${plural(f.used || 0, 'person', 'people')}.`, confirmLabel: 'Delete', danger: true })) { try { await api.del(`/api/inbox/fields/${f.key}`); fields.reload(); } catch (_) { /* toast */ } } };
  const rename = async (f) => { const v = await prompt({ title: 'Rename the field', label: 'Name', value: f.label }); if (v && v.trim()) { try { await api.patch(`/api/inbox/fields/${f.key}`, { label: v.trim() }); fields.reload(); } catch (_) { /* toast */ } } };
  const items = (fields.data && fields.data.items) || [];
  return html`<div class="inb-lib">
    ${canEdit && html`<div class="inb-lib__add"><${Button} variant="primary" icon="plus" onClick=${() => setOpen(true)}>New field<//>
      <span class="inb-muted">Fields hold answers people give in flows, like their volunteer shift.</span></div>`}
    <${Table} columns=${[
      { key: 'label', label: 'Field' },
      { key: 'type', label: 'Kind', render: (f) => (FTYPES.find((t) => t.value === f.type) || {}).label || f.type },
      { key: 'options', label: 'Choices', render: (f) => (f.options || []).join(', ') || html`<span class="inb-muted">\u2013</span>` },
      { key: 'used', label: 'Filled in', num: true, render: (f) => num(f.used || 0) },
      ...(canEdit ? [{ key: 'x', label: '', align: 'right', render: (f) => html`<span class="inb-rowbtns"><${IconButton} icon="pencil" label=${`Rename ${f.label}`} onClick=${() => rename(f)} /><${IconButton} icon="trash-2" label=${`Delete ${f.label}`} onClick=${() => remove(f)} /></span>` }] : []),
    ]} rows=${items} rowKey="key" loading=${fields.loading && !fields.data} empty=${html`<${EmptyState} icon="list" title="No custom fields yet">Add one to keep answers like a T-shirt size or a volunteer shift.<//>`} />
    <${Sheet} open=${open} onClose=${() => setOpen(false)} title="New field"
      footer=${html`<${Button} onClick=${() => setOpen(false)}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save} disabled=${!form.label.trim()}>Add field<//>`}>
      <div class="inb-form">
        <${Field} label="Name"><${Input} value=${form.label} onInput=${(v) => setForm({ ...form, label: v })} placeholder="Like Volunteer shift" maxLength=${60} autofocus /><//>
        <${Field} label="Kind"><${Select} value=${form.type} onChange=${(v) => setForm({ ...form, type: v })} options=${FTYPES} /><//>
        ${form.type === 'choice' && html`<${Field} label="Choices" hint="One per line, at least two."><${Textarea} value=${form.options} onInput=${(v) => setForm({ ...form, options: v })} rows=${4} /><//>`}
      </div>
    <//>
  </div>`;
}

// ---- segments ----

const RFIELDS = [
  { value: 'tag', label: 'Tag', ops: [['has', 'has'], ['has_not', 'does not have']], kind: 'tag' },
  { value: 'can_message_now', label: 'Can be messaged now', ops: [['is', 'is']], kind: 'bool' },
  { value: 'is_follower', label: 'Follows us', ops: [['is', 'is']], kind: 'bool' },
  { value: 'is_donor', label: 'Has given', ops: [['is', 'is']], kind: 'bool', donors: true },
  { value: 'has_email', label: 'Has an email', ops: [['is', 'is']], kind: 'bool' },
  { value: 'opted_out', label: 'Opted out', ops: [['is', 'is']], kind: 'bool' },
  { value: 'source', label: 'Came from', ops: [['is', 'is'], ['is_not', 'is not']], kind: 'source' },
  { value: 'zip', label: 'ZIP code', ops: [['is', 'is'], ['contains', 'starts with or contains']], kind: 'text' },
  { value: 'last_inbound_days', label: 'Days since they last wrote', ops: [['lt', 'is under'], ['gt', 'is over']], kind: 'num' },
  { value: 'first_seen_days', label: 'Days since we met them', ops: [['lt', 'is under'], ['gt', 'is over']], kind: 'num' },
  { value: 'donated_cents', label: 'Total given (dollars)', ops: [['gte', 'is at least'], ['lt', 'is under']], kind: 'money', donors: true },
];

function RuleRow({ rule, onChange, onRemove, tags, fieldDefs, donors }) {
  const defs = [...RFIELDS.filter((f) => donors || !f.donors), ...fieldDefs.map((f) => ({ value: `field.${f.key}`, label: `Field: ${f.label}`, ops: [['is', 'is'], ['is_set', 'is filled in'], ['is_not_set', 'is empty']], kind: 'text' }))];
  const def = defs.find((f) => f.value === rule.field) || defs[0];
  const val = rule.value;
  let input;
  if (def.kind === 'bool') input = html`<${Select} value=${val === false ? 'no' : 'yes'} onChange=${(v) => onChange({ ...rule, value: v === 'yes' })} options=${[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} aria-label="Value" />`;
  else if (def.kind === 'tag') input = html`<${Select} value=${val || ''} placeholder="Pick a tag" onChange=${(v) => onChange({ ...rule, value: v })} options=${tags.map((t) => ({ value: t.name, label: t.name }))} aria-label="Tag" />`;
  else if (def.kind === 'source') input = html`<${Select} value=${val || 'dm'} onChange=${(v) => onChange({ ...rule, value: v })} options=${['dm', 'comment', 'keyword', 'ref', 'story', 'import'].map((s) => ({ value: s, label: sourceName(s) }))} aria-label="Source" />`;
  else if (rule.op === 'is_set' || rule.op === 'is_not_set') input = html`<span></span>`;
  else if (def.kind === 'money') input = html`<${Input} type="number" value=${val ? val / 100 : ''} onInput=${(v) => onChange({ ...rule, value: Math.round(Number(v || 0) * 100) })} prefix="$" aria-label="Dollars" />`;
  else input = html`<${Input} type=${def.kind === 'num' ? 'number' : 'text'} value=${val ?? ''} onInput=${(v) => onChange({ ...rule, value: def.kind === 'num' ? Number(v) : v })} aria-label="Value" />`;
  return html`<div class="inb-rule">
    <${Select} value=${def.value} onChange=${(v) => { const d = defs.find((f) => f.value === v); onChange({ field: v, op: d.ops[0][0], value: d.kind === 'bool' ? true : '' }); }} options=${defs.map((f) => ({ value: f.value, label: f.label }))} aria-label="What to check" />
    <${Select} value=${rule.op} onChange=${(v) => onChange({ ...rule, op: v })} options=${def.ops.map(([v, l]) => ({ value: v, label: l }))} aria-label="How" />
    ${input}
    <${IconButton} icon="x" label="Remove this rule" onClick=${onRemove} />
  </div>`;
}

/** The live count for a set of rules: { total, can_message_now, opted_out }. */
function useAudience(rules, on) {
  const [count, setCount] = useState(null);
  const key = JSON.stringify(rules);
  useEffect(() => {
    if (!on) return undefined;
    const t = setTimeout(() => {
      api.post('/api/inbox/audience/count', { rules }, { quiet: true }).then(setCount, () => setCount({ error: true }));
    }, 300);
    return () => clearTimeout(t);
  }, [key, on]);
  return count;
}

function SegmentSheet({ open, onClose, seg, onSaved }) {
  const session = useSession();
  const tags = useApi('/api/inbox/tags', { quiet: true, skip: !open });
  const fields = useApi('/api/inbox/fields', { quiet: true, skip: !open });
  const [name, setName] = useState('');
  const [rules, setRules] = useState({ mode: 'all', rules: [] });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(seg ? seg.name : '');
    setRules(seg ? (seg.rules || seg.filter || { mode: 'all', rules: [] }) : { mode: 'all', rules: [{ field: 'tag', op: 'has', value: '' }] });
  }, [open, seg && seg.id]);
  const ready = rules.rules.filter((r) => !(r.field === 'tag' && !r.value));
  const count = useAudience({ ...rules, rules: ready }, open);
  const save = async () => {
    setBusy(true);
    try {
      if (seg) await api.patch(`/api/inbox/segments/${seg.id}`, { name: name.trim(), rules: { ...rules, rules: ready } });
      else await api.post('/api/inbox/segments', { name: name.trim(), rules: { ...rules, rules: ready } });
      onSaved(); onClose();
    } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  const upd = (i, r) => setRules({ ...rules, rules: rules.rules.map((x, j) => (j === i ? r : x)) });
  return html`<${Sheet} open=${open} onClose=${onClose} title=${seg ? 'Edit segment' : 'New segment'} size="lg"
    footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save} disabled=${!name.trim() || ready.length === 0}>Save segment<//>`}>
    <div class="inb-form">
      <${Field} label="Name"><${Input} value=${name} onInput=${setName} placeholder="Like Volunteers in Hartford" maxLength=${60} /><//>
      <div class="inb-rules__mode"><span>People who match</span>
        <${Segmented} size="sm" value=${rules.mode} onChange=${(v) => setRules({ ...rules, mode: v })} options=${[{ value: 'all', label: 'all of these' }, { value: 'any', label: 'any of these' }]} label="Match" /></div>
      <div class="inb-rules">
        ${rules.rules.map((r, i) => html`<${RuleRow} key=${i} rule=${r} onChange=${(x) => upd(i, x)} onRemove=${() => setRules({ ...rules, rules: rules.rules.filter((_, j) => j !== i) })}
          tags=${(tags.data && tags.data.items) || []} fieldDefs=${(fields.data && fields.data.items) || []} donors=${session.can('view_donors')} />`)}
        <${Button} size="sm" variant="ghost" icon="plus" onClick=${() => setRules({ ...rules, rules: [...rules.rules, { field: 'tag', op: 'has', value: '' }] })} disabled=${rules.rules.length >= 30}>Add a rule<//>
      </div>
      <div class="inb-count" aria-live="polite">
        ${!count ? html`<span class="inb-muted">Counting…</span>` : count.error ? html`<span class="inb-bad">These rules could not be counted. Check each one.</span>`
          : html`<strong>${plural(count.total, 'person', 'people')}</strong><span>${num(count.can_message_now)} can be messaged now${count.opted_out ? `, ${num(count.opted_out)} opted out` : ''}</span>`}
      </div>
    </div>
  <//>`;
}

function SegmentsTab() {
  const session = useSession();
  const canEdit = session.can('edit_automations');
  const segs = useApi('/api/inbox/segments', { live: ['inbox.conversation.changed'] });
  const [open, setOpen] = useState(false);
  const [seg, setSeg] = useState(null);
  const remove = async (s) => { if (await confirm({ title: `Delete the segment ${s.name}?`, body: 'Nobody is removed; only the saved rules go.', confirmLabel: 'Delete', danger: true })) { try { await api.del(`/api/inbox/segments/${s.id}`); segs.reload(); } catch (_) { /* toast */ } } };
  const items = (segs.data && segs.data.items) || [];
  return html`<div class="inb-lib">
    ${canEdit && html`<div class="inb-lib__add"><${Button} variant="primary" icon="plus" onClick=${() => { setSeg(null); setOpen(true); }}>New segment<//>
      <span class="inb-muted">A segment is a saved set of rules. Broadcasts and flows can use it, and the count stays up to date.</span></div>`}
    ${segs.loading && !segs.data ? null : items.length === 0
      ? html`<${EmptyState} icon="filter" title="No segments yet">Make one to find people again quickly, like everyone tagged Volunteer who can be messaged now.<//>`
      : html`<div class="inb-cards">${items.map((s) => html`<${Card} key=${s.id} title=${s.name} subtitle=${s.description}
          action=${canEdit && html`<span class="inb-rowbtns"><${IconButton} icon="pencil" label=${`Edit ${s.name}`} onClick=${() => { setSeg(s); setOpen(true); }} /><${IconButton} icon="trash-2" label=${`Delete ${s.name}`} onClick=${() => remove(s)} /></span>`}>
          <p class="inb-segcount"><strong>${num(s.total)}</strong> people, ${num(s.can_message_now)} can be messaged now</p>
          <${Button} size="sm" variant="ghost" iconRight="arrow-right" href=${`/automations/people?segment=${encodeURIComponent(s.id)}`}>See them<//>
        <//>`)}</div>`}
    <${SegmentSheet} open=${open} onClose=${() => setOpen(false)} seg=${seg} onSaved=${() => segs.reload()} />
  </div>`;
}

// ---- saved replies ----

function RepliesTab() {
  const session = useSession();
  const canEdit = session.can('reply_inbox');
  const replies = useApi('/api/inbox/replies');
  const [open, setOpen] = useState(false);
  const [cur, setCur] = useState(null);
  const [form, setForm] = useState({ title: '', body: '', shortcut: '' });
  const [busy, setBusy] = useState(false);
  const start = (r) => { setCur(r); setForm(r ? { title: r.title, body: r.body, shortcut: r.shortcut || '' } : { title: '', body: '', shortcut: '' }); setOpen(true); };
  const save = async () => {
    setBusy(true);
    try {
      const body = { title: form.title.trim(), body: form.body, shortcut: form.shortcut.trim() || null };
      if (cur) await api.patch(`/api/inbox/replies/${cur.id}`, body); else await api.post('/api/inbox/replies', body);
      setOpen(false); replies.reload();
    } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  const remove = async (r) => { if (await confirm({ title: `Delete ${r.title}?`, confirmLabel: 'Delete', danger: true })) { try { await api.del(`/api/inbox/replies/${r.id}`); replies.reload(); } catch (_) { /* toast */ } } };
  const items = (replies.data && replies.data.items) || [];
  return html`<div class="inb-lib">
    ${canEdit && html`<div class="inb-lib__add"><${Button} variant="primary" icon="plus" onClick=${() => start(null)}>New saved reply<//>
      <span class="inb-muted">In the inbox, type / and the shortcut to drop one in. {{first_name}} becomes their first name.</span></div>`}
    <${Table} columns=${[
      { key: 'title', label: 'Name' },
      { key: 'shortcut', label: 'Shortcut', render: (r) => (r.shortcut ? html`<code class="inb-code">/${r.shortcut}</code>` : html`<span class="inb-muted">\u2013</span>`) },
      { key: 'body', label: 'Text', render: (r) => html`<span class="inb-clip">${r.body}</span>` },
      ...(canEdit ? [{ key: 'x', label: '', align: 'right', render: (r) => html`<span class="inb-rowbtns"><${IconButton} icon="pencil" label=${`Edit ${r.title}`} onClick=${() => start(r)} /><${IconButton} icon="trash-2" label=${`Delete ${r.title}`} onClick=${() => remove(r)} /></span>` }] : []),
    ]} rows=${items} loading=${replies.loading && !replies.data} empty=${html`<${EmptyState} icon="bookmark" title="No saved replies yet">Save answers you send often, like where to vote or how to volunteer.<//>`} />
    <${Sheet} open=${open} onClose=${() => setOpen(false)} title=${cur ? 'Edit saved reply' : 'New saved reply'}
      footer=${html`<${Button} onClick=${() => setOpen(false)}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save} disabled=${!form.title.trim() || !form.body.trim()}>Save<//>`}>
      <div class="inb-form">
        <${Field} label="Name"><${Input} value=${form.title} onInput=${(v) => setForm({ ...form, title: v })} placeholder="Like Where to vote" maxLength=${60} /><//>
        <${Field} label="Shortcut" optional hint="Letters and numbers, like vote. Type /vote in the inbox."><${Input} value=${form.shortcut} prefix="/" onInput=${(v) => setForm({ ...form, shortcut: v.replace(/^\//, '') })} maxLength=${24} /><//>
        <${Field} label="Text"><${Textarea} value=${form.body} onInput=${(v) => setForm({ ...form, body: v })} rows=${5} maxLength=${1000} placeholder="Hi {{first_name}}, ..." /><//>
      </div>
    <//>
  </div>`;
}

export default function PeoplePage() {
  useCss('/css/pages/inbox.css');
  const route = useRoute();
  const tab = TABS.some((t) => t.value === route.query.tab) ? route.query.tab : 'people';
  return html`<${Page} title="People" subtitle="Everyone who has talked to the campaign on Instagram or Facebook" wide>
    <div class="inb-subtabs"><${Segmented} value=${tab} onChange=${(v) => setQuery({ tab: v === 'people' ? null : v }, { replace: true })} options=${TABS} label="Show" /></div>
    ${tab === 'people' ? html`<${PeopleTab} />` : tab === 'tags' ? html`<${TagsTab} />` : tab === 'fields' ? html`<${FieldsTab} />` : tab === 'segments' ? html`<${SegmentsTab} />` : html`<${RepliesTab} />`}
  <//>`;
}
