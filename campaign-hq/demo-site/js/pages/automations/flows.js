// Automations, Flows: every flow with its triggers and numbers, search, folders, a status filter, and the template
// gallery (each template as a card with a phone preview of its first message). Make a blank flow, use a template,
// import a file, duplicate, move to a folder, pause, archive, restore and delete.

import { html, useMemo, useRef, useState } from '../../lib/html.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { useSession } from '../../lib/store.js';
import { navigate, Link } from '../../lib/router.js';
import { money, num, pct, relTime, plural } from '../../lib/format.js';
import {
  Page, Button, IconButton, Badge, Chip, Card, EmptyState, Skeleton, SearchInput, Segmented, Menu, Sheet, Field, Input, Select, Tile, Icon,
  PhoneFrame, ChatBubble, Callout, toast, confirm, prompt, usePhone, cx,
} from '../../ui/index.js';
import { TRIGGER, previewText } from './fb-model.js';

const STATUS = { live: { label: 'Live', tone: 'good' }, draft: { label: 'Draft', tone: 'slate' }, paused: { label: 'Paused', tone: 'warn' }, archived: { label: 'Archived', tone: 'slate' } };
const FILTERS = [
  { value: '', label: 'All' },
  { value: 'live', label: 'Live' },
  { value: 'draft', label: 'Drafts' },
  { value: 'paused', label: 'Paused' },
  { value: 'archived', label: 'Archived' },
];
const CATEGORY_NAMES = { fundraising: 'Fundraising', volunteers: 'Volunteers', events: 'Events', organizing: 'Organizing', list: 'Growing the list', basics: 'The basics', voting: 'Voting', support: 'Answers and help' };

export default function FlowsPage() {
  useCss('/css/pages/flow-builder.css');
  const session = useSession();
  const canEdit = session.can('edit_automations');
  const phone = usePhone();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [folder, setFolder] = useState(null);
  const [gallery, setGallery] = useState(false);
  const [blank, setBlank] = useState(false);
  const fileRef = useRef(null);
  const all = useApi('/api/flows', { params: { status: status || undefined }, live: ['flows.*'] });
  const templates = useApi('/api/flows/templates');
  const items = (all.data && all.data.items) || [];
  const folders = useMemo(() => [...new Set(items.map((f) => f.folder).filter(Boolean))].sort(), [items]);
  const shown = items.filter((f) => (!folder || f.folder === folder) && (!q.trim() || `${f.name} ${f.description || ''} ${(f.triggers || []).map((t) => t.summary).join(' ')}`.toLowerCase().includes(q.trim().toLowerCase())));
  const live = items.filter((f) => f.status === 'live');
  const totals = live.reduce((s, f) => ({ runs: s.runs + (f.runs_7d || 0), raised: s.raised + (f.raised_cents || 0) }), { runs: 0, raised: 0 });

  const useTemplate = async (t, name) => {
    try {
      const f = await api.post('/api/flows/from-template', { key: t.key, name: name || t.name });
      toast(`Made "${f.name}" from the template`);
      navigate(`/automations/flows/${f.id}`);
    } catch (_) { /* toast */ }
  };
  const importFile = async (file) => {
    if (!file) return;
    if (file.size > 1024 * 1024) { toast('That file is too big for a flow.', { tone: 'warn' }); return; }
    let data;
    try { data = JSON.parse(await file.text()); } catch (_) { toast('That file is not a Campaign HQ flow.', { tone: 'warn' }); return; }
    try {
      const f = await api.post('/api/flows/import', data);
      toast('Imported. Its triggers start switched off.');
      navigate(`/automations/flows/${f.id}`);
    } catch (_) { /* toast */ }
  };

  const actions = canEdit && html`<${Menu} label="New flow" align="end" width=${260}
    trigger=${html`<${Button} variant="primary" icon="plus">New flow<//>`}
    items=${[
      { label: 'Start from a template', icon: 'sparkles', onClick: () => setGallery(true) },
      { label: 'Start blank', icon: 'file-text', onClick: () => setBlank(true) },
      { label: 'Import a flow file', icon: 'upload', onClick: () => fileRef.current && fileRef.current.click() },
    ]} />`;

  return html`<${Page} title="Flows" subtitle="Automatic replies in Instagram and Facebook messages: comment a word, get the link, sign up, give."
      actions=${actions}
      toolbar=${html`<div class="fl-toolbar">
        <${SearchInput} value=${q} onInput=${setQ} placeholder="Search flows" />
        <${Segmented} size="sm" value=${status} options=${FILTERS} onChange=${(v) => { setStatus(v); setFolder(null); }} label="Show" />
      </div>`}>
    <input ref=${fileRef} type="file" accept="application/json,.json" hidden onChange=${(e) => { importFile(e.currentTarget.files[0]); e.currentTarget.value = ''; }} />

    ${!status && live.length > 0 && html`<div class="fl-summary" data-tone="lavender">
      <div><b>${live.length}</b><span>${live.length === 1 ? 'flow is live' : 'flows are live'}</span></div>
      <div><b>${num(totals.runs)}</b><span>people started one in the last 7 days</span></div>
      <div><b>${money(totals.raised)}</b><span>raised through flows</span></div>
    </div>`}

    ${folders.length > 0 && html`<div class="fl-folders" role="group" aria-label="Folders">
      <${Chip} selected=${!folder} onClick=${() => setFolder(null)}>All folders<//>
      ${folders.map((f) => html`<${Chip} key=${f} icon="folder" selected=${folder === f} count=${items.filter((x) => x.folder === f).length} onClick=${() => setFolder(folder === f ? null : f)}>${f}<//>`)}
    </div>`}

    ${all.loading && !all.data ? html`<div class="fl-grid">${[1, 2, 3].map((i) => html`<div key=${i} class="fl-card"><${Skeleton} h=${20} w="60%" /><${Skeleton} lines=${3} /></div>`)}</div>`
      : shown.length ? html`<div class="fl-grid">${shown.map((f) => html`<${FlowCard} key=${f.id} f=${f} canEdit=${canEdit} folders=${folders} reload=${all.reload} />`)}</div>`
        : html`<${EmptyState} icon="workflow" title=${q || folder || status ? 'No flows match' : 'No flows yet'}
            action=${!q && !folder && !status && canEdit ? html`<${Button} variant="primary" icon="sparkles" onClick=${() => setGallery(true)}>Pick a template<//>` : (q || folder) ? html`<${Button} onClick=${() => { setQ(''); setFolder(null); }}>Clear the search<//>` : null}>
            ${q || folder || status ? 'Try other words or another filter.' : 'Start with a ready-made campaign flow, like "Comment VOLUNTEER to sign up". You can change every word.'}
          <//>`}

    ${!status && html`<section class="fl-templates" aria-labelledby="fl-tpl-h">
      <div class="fl-templates__head">
        <h2 id="fl-tpl-h">Ready-made flows</h2>
        ${templates.data && templates.data.items.length > 6 && html`<${Button} variant="ghost" onClick=${() => setGallery(true)}>See all ${templates.data.items.length}<//>`}
      </div>
      ${templates.loading && !templates.data ? html`<div class="fl-tgrid">${[1, 2, 3].map((i) => html`<div key=${i} class="fl-tcard"><${Skeleton} h=${200} /></div>`)}</div>`
        : html`<div class="fl-tgrid">${((templates.data && templates.data.items) || []).slice(0, phone ? 3 : 6).map((t) => html`<${TemplateCard} key=${t.key} t=${t} canEdit=${canEdit} onUse=${useTemplate} />`)}</div>`}
    </section>`}

    <${Sheet} open=${gallery} onClose=${() => setGallery(false)} title="Ready-made flows" subtitle="Each one is a draft you can change before it goes live." size="lg">
      <${Gallery} items=${(templates.data && templates.data.items) || []} canEdit=${canEdit} onUse=${(t) => { setGallery(false); useTemplate(t); }} />
    <//>
    <${BlankSheet} open=${blank} onClose=${() => setBlank(false)} folders=${folders} />
  <//>`;
}

function FlowCard({ f, canEdit, folders, reload }) {
  const s = STATUS[f.status] || STATUS.draft;
  const go = () => navigate(`/automations/flows/${f.id}`);
  const run = async (path, body, ok) => { try { await api.post(`/api/flows/${f.id}/${path}`, body || {}); toast(ok); reload(); } catch (_) { /* toast */ } };
  const move = async () => {
    const name = await prompt({ title: 'Move to a folder', label: 'Folder name', value: f.folder || '', placeholder: folders[0] || 'Volunteers', confirmLabel: 'Move', body: 'Type a new name to make a folder, or leave it empty to take it out of its folder.' });
    if (name === null) return;
    try { await api.patch(`/api/flows/${f.id}`, { folder: name.trim() }); toast(name.trim() ? `Moved to ${name.trim()}` : 'Taken out of its folder'); reload(); } catch (_) { /* toast */ }
  };
  const rename = async () => {
    const name = await prompt({ title: 'Rename', label: 'Name', value: f.name, confirmLabel: 'Rename' });
    if (!name || !name.trim()) return;
    try { await api.patch(`/api/flows/${f.id}`, { name: name.trim() }); toast('Renamed'); reload(); } catch (_) { /* toast */ }
  };
  const items = [{ label: 'Open', icon: 'pencil', onClick: go }];
  if (canEdit) {
    items.push({ label: 'Rename', icon: 'text-cursor-input', onClick: rename }, { label: 'Move to a folder', icon: 'folder', onClick: move });
    items.push({ label: 'Duplicate', icon: 'copy', onClick: async () => { try { const c = await api.post(`/api/flows/${f.id}/duplicate`, {}); toast(`Made "${c.name}"`); reload(); } catch (_) { /* toast */ } } });
    if (f.status === 'live') items.push({ label: 'Pause', icon: 'pause', onClick: () => run('pause', {}, 'Paused. Nobody new starts it.') });
    if (f.status === 'paused') items.push({ label: 'Turn back on', icon: 'play', onClick: () => run('resume', {}, 'It is live again') });
    items.push('divider');
    if (f.status === 'archived') items.push({ label: 'Restore', icon: 'refresh-cw', onClick: () => run('restore', {}, 'Restored') });
    else items.push({ label: 'Archive', icon: 'trash-2', danger: true, onClick: async () => { if (await confirm({ title: `Archive "${f.name}"?`, body: 'It stops at once and anyone in it is taken out. You can restore it later.', confirmLabel: 'Archive', danger: true })) run('archive', {}, 'Archived'); } });
    if (f.status === 'draft' || f.status === 'archived') items.push({ label: 'Delete for good', icon: 'trash-2', danger: true, onClick: async () => {
      if (await confirm({ title: `Delete "${f.name}" for good?`, body: 'This cannot be undone.', confirmLabel: 'Delete', danger: true })) { try { await api.del(`/api/flows/${f.id}`); toast('Deleted'); reload(); } catch (_) { /* toast */ } }
    } });
  }
  const trig = f.triggers || [];
  return html`<article class=${cx('fl-card', `is-${f.status}`)}>
    <button type="button" class="fl-card__hit" onClick=${go} aria-label=${`Open ${f.name}`}></button>
    <div class="fl-card__head">
      <div class="fl-card__titles"><h3>${f.name}</h3>
        <div class="fl-card__meta"><${Badge} tone=${s.tone} dot>${s.label}<//>${f.folder && html`<span><${Icon} name="folder" size=${13} />${f.folder}</span>`}<span>Changed ${relTime(f.updated_at)}</span></div>
      </div>
      <${Menu} label=${`Options for ${f.name}`} align="end" trigger=${html`<${IconButton} icon="ellipsis" label=${`Options for ${f.name}`} />`} items=${items} />
    </div>
    ${f.description && html`<p class="fl-card__desc">${f.description}</p>`}
    <ul class="fl-card__trig">
      ${trig.length ? trig.slice(0, 3).map((t) => html`<li key=${t.id} class=${cx(!t.enabled && 'is-off')}><${Icon} name=${(TRIGGER[t.kind] || {}).icon || 'zap'} size=${14} /><span>${t.summary}${t.enabled ? '' : ' (off)'}</span></li>`)
        : html`<li class="is-off"><${Icon} name="zap" size=${14} /><span>No trigger yet</span></li>`}
      ${trig.length > 3 && html`<li class="is-off"><span>and ${trig.length - 3} more</span></li>`}
    </ul>
    <dl class="fl-card__nums">
      <div><dt>Started in the last week</dt><dd>${num(f.runs_7d || 0)}</dd></div>
      <div><dt>Finished</dt><dd>${f.completion_rate == null ? 'None yet' : pct(f.completion_rate)}</dd></div>
      <div><dt>Raised</dt><dd>${money(f.raised_cents || 0)}</dd></div>
    </dl>
  </article>`;
}

function firstMessage(t) {
  const g = t.graph || {};
  const nodes = g.nodes || [];
  const start = nodes.find((n) => n.id === g.start) || nodes[0];
  let n = start;
  for (let i = 0; i < 4 && n && n.type !== 'message' && n.type !== 'ask'; i++) {
    const nx = n.data && (n.data.next || n.data.then);
    n = nodes.find((x) => x.id === nx);
  }
  return n;
}

function TemplatePhone({ t }) {
  const n = firstMessage(t);
  const c = useSession().campaign || {};
  const name = c.name || 'Your campaign';
  const lookups = { campaign: { name, candidate: c.candidate_name || 'the candidate' } };
  const d = (n && n.data) || {};
  const text = n && n.type === 'ask' ? d.prompt : ((d.parts || []).find((p) => p.kind === 'text') || {}).text;
  const trig = (t.triggers || [])[0];
  const word = trig && trig.config && (trig.config.keywords || [])[0];
  return html`<div class="fl-tphone" aria-hidden="true">
    <${PhoneFrame} app="instagram" title=${name} avatar=${false}>
      ${word && html`<${ChatBubble} side="in" text=${String(word).toUpperCase()} />`}
      ${text && html`<${ChatBubble} side="out" by="flow" text=${previewText(text, lookups)}
        buttons=${(d.buttons || []).slice(0, 3).map((b) => ({ title: b.title }))} quickReplies=${(d.quick_replies || []).map((q) => ({ title: q.title }))} />`}
    <//>
  </div>`;
}

function TemplateCard({ t, canEdit, onUse }) {
  return html`<article class="fl-tcard">
    <${TemplatePhone} t=${t} />
    <div class="fl-tcard__text">
      <h3>${t.name}</h3>
      <p>${t.description}</p>
      <div class="fl-tcard__meta">
        <span>${plural(t.steps, 'step')}</span>
        ${(t.triggers || [])[0] && html`<span>${t.triggers[0].summary}</span>`}
      </div>
      ${(t.needs || []).length > 0 && html`<p class="fl-tcard__needs"><${Icon} name="info" size=${13} />Needs: ${t.needs.join(', ')}</p>`}
      ${canEdit && html`<${Button} size="sm" variant="primary" onClick=${() => onUse(t)}>Use this<//>`}
    </div>
  </article>`;
}

function Gallery({ items, canEdit, onUse }) {
  const [cat, setCat] = useState('');
  const cats = [...new Set(items.map((t) => t.category).filter(Boolean))];
  const shown = items.filter((t) => !cat || t.category === cat);
  return html`<div class="fl-gallery">
    ${cats.length > 1 && html`<div class="fl-folders">
      <${Chip} selected=${!cat} onClick=${() => setCat('')}>All<//>
      ${cats.map((c) => html`<${Chip} key=${c} selected=${cat === c} onClick=${() => setCat(c)}>${CATEGORY_NAMES[c] || c.replace(/_/g, ' ')}<//>`)}
    </div>`}
    <div class="fl-tgrid">${shown.map((t) => html`<${TemplateCard} key=${t.key} t=${t} canEdit=${canEdit} onUse=${onUse} />`)}</div>
  </div>`;
}

function BlankSheet({ open, onClose, folders }) {
  const [name, setName] = useState('');
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const make = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const f = await api.post('/api/flows', { name: name.trim(), folder: folder.trim() || undefined });
      onClose(); setName(''); setFolder('');
      navigate(`/automations/flows/${f.id}`);
    } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="New flow" size="sm"
    footer=${html`<div class="fb-sheetfoot"><span style="flex:1"></span><${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} disabled=${!name.trim()} onClick=${make}>Make the flow<//></div>`}>
    <div class="fb-stack">
      <${Field} label="Name"><${Input} value=${name} autofocus placeholder="Rally sign-up" onInput=${setName} onEnter=${make} /><//>
      <${Field} label="Folder" optional><${Input} value=${folder} placeholder=${folders[0] || 'Events'} list="fl-folder-list" onInput=${setFolder} /><//>
      <datalist id="fl-folder-list">${folders.map((f) => html`<option key=${f} value=${f} />`)}</datalist>
      <p class="fb-hint">It starts with one message. You can add triggers and steps in the builder.</p>
    </div>
  <//>`;
}
