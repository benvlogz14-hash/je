// Clients: CRM and each client's isolated workspace (profile, memory, style, schedule, footage, billing, portal).
import { html, useRoute, useState, useEffect, useStore, useApi, navigate, Button, Toggle, Seg, Tabs, Field, Empty, Loading, Avatar, StatusBadge, Modal, act, toast, confirmDialog, promptDialog } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { money, dateTime, ago, dur, PLATFORM_LABEL } from '../lib/format.js';
import { QuotaBar } from './cards.js';
import { ClientOverview, ClientMoney, ClientMessages, ClientNotes, ClientLog } from './clientpage.js';
import { QuickClient } from './quickclient.js';
import { ClientEdit, AddContact } from './clientedit.js';
import { Editable } from '../lib/editable.js';

export function Clients() {
  const route = useRoute();
  const id = route.path.split('/')[2];
  return id ? html`<${ClientWorkspace} key=${id} id=${id} />` : html`<${ClientList} />`;
}

const TYPE_LABEL = { political: 'Political', business: 'Business', creator: 'Creator' };
const typeLabel = (t) => TYPE_LABEL[t] || 'Creator';

function ClientList() {
  const { data, loading, error, reload } = useApi('/api/clients', ['clients', 'clips', 'posts']);
  const { data: hl } = useApi('/api/home/clients', ['clients', 'posts', 'invoices', 'message', 'assets']);
  const health = Object.fromEntries((hl || []).map((x) => [x.id, x]));
  const [creating, setCreating] = useState(false); const [removing, setRemoving] = useState(null); const [editing, setEditing] = useState(null);
  const [filter, setFilter] = useState('active'); const [q, setQ] = useState('');
  const all = data || [];
  const inFilter = (c) => filter === 'all' || (filter === 'active' ? c.status === 'active' : c.status !== 'active');
  const words = q.trim().toLowerCase();
  const matches = (c) => !words || [c.name, c.package, typeLabel(c.type), c.status, c.notes].filter(Boolean).join(' ').toLowerCase().includes(words);
  const list = all.filter((c) => inFilter(c) && matches(c)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const active = all.filter((c) => c.status === 'active');
  const mrr = active.reduce((t, c) => t + (c.monthly || 0), 0);
  const isOwner = useStore((s) => s.boot?.user?.role === 'owner');
  const overdue = (hl || []).reduce((t, x) => t + (x.overdue ? x.outstanding : 0), 0);
  const emptyText = words ? `No client matches "${q.trim()}".` : filter === 'active' ? 'No active clients yet.' : filter === 'other' ? 'No leads, paused or past clients. Clients you archive show up here.' : 'No clients yet.';
  return html`<div class="page">
    <div class="page-head cl-head"><div class="grow cl-head-text"><h1>Clients</h1><div class="sub">${active.length} active · ${money(mrr)} a month${overdue ? ` · ${money(overdue)} overdue` : ''}</div><div class="faint cl-hint">Click a client to change their details, their name to open their page, or any value to change it right there.</div></div>
      <${Seg} value=${filter} onChange=${setFilter} options=${[{ value: 'active', label: `Active (${active.length})` }, { value: 'other', label: `Leads & past (${all.length - active.length})` }, { value: 'all', label: 'All' }]} />
      ${isOwner ? html`<${Button} kind="primary" icon="plus" onClick=${() => setCreating(true)}>New client</${Button}>` : null}</div>
    ${all.length > 5 || words ? html`<div class="row cl-search"><input class="input" type="search" placeholder="Find a client by name, package or kind" aria-label="Find a client" value=${q} onInput=${(e) => setQ(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Escape') setQ(''); if (e.key === 'Enter' && list.length === 1) navigate(`/clients/${list[0].id}`); }} /></div>` : null}
    ${loading && !data ? html`<${Loading} />` : error && !data ? html`<div class="panel"><${Empty} icon="clients" title="Couldn't load your clients" action=${html`<${Button} kind="soft" onClick=${reload}>Try again</${Button}>`}>${error.message || 'The engine did not answer.'}</${Empty}></div>` : !list.length ? html`<div class="panel"><${Empty} icon="clients" title=${emptyText} action=${words ? html`<${Button} kind="soft" onClick=${() => setQ('')}>Show all</${Button}>` : isOwner && filter !== 'other' ? html`<${Button} kind="soft" icon="plus" onClick=${() => setCreating(true)}>Add ${all.length ? 'a' : 'your first'} client</${Button}>` : null}>${words ? 'Try part of their name.' : 'Each client gets their own page: money, messages, notes, a log of everything, contacts, posting and video.'}</${Empty}></div>` : html`
      <div class="panel"><div class="table-wrap"><table class="table cl-table"><thead><tr><th>Client</th><th>Needs</th><th class="num">Pays</th><th class="num">Owes</th><th class="num">Posts 7d</th><th class="num">Views 7d</th><th>Last post</th><th>Last heard from</th><th>Status</th>${isOwner ? html`<th></th>` : null}</tr></thead><tbody>
        ${list.map((c) => { const h = health[c.id]; const save = (body, ok = 'Saved') => act(() => api.patch(`/api/clients/${c.id}`, body), { ok }); return html`<tr class="click" key=${c.id} title=${isOwner ? `Click to change ${c.name}'s details` : `Open ${c.name}'s page`} onClick=${(e) => { if (e.target.closest('.editv, .editv-box, input, select, button')) return; isOwner ? setEditing(c.id) : navigate(`/clients/${c.id}`); }}>
          <td><div class="row"><${Avatar} name=${c.name} size="sm" /><div class="col" style="gap:1px;min-width:0"><button type="button" class="linkish" style="text-align:left;align-self:flex-start;text-decoration:none" title=${`Open ${c.name}'s page`} onClick=${(e) => { e.stopPropagation(); navigate(`/clients/${c.id}`); }}><b>${c.name}</b></button><span class="faint" style="font-size:var(--fs-xs)">${typeLabel(c.type)}${c.package ? ` · ${c.package}` : ''}</span></div></div></td>
          <td>${h ? (h.flags.length ? h.flags.slice(0, 3).map((f) => html`<span class=${'badge ' + f.tone} style="margin:0 4px 2px 0">${f.text}</span>`) : html`<span class="badge moss">All good</span>`) : c.status === 'active' ? html`<span class="faint">—</span>` : html`<span class="faint">Not active</span>`}</td>
          <td class="num tnum">${isOwner ? html`<${Editable} type="money" value=${c.retainer?.amount ?? 0} display=${money(c.monthly)} title="Click to change what they pay" onSave=${(v) => save({ retainer: { ...(c.retainer || {}), amount: v || 0, interval: c.retainer?.interval || 'monthly' } }, `${c.name} now pays ${money(v || 0)}`)} />` : money(c.monthly)}${c.plan?.endsAt ? html`<div class="faint" style="font-size:var(--fs-xs)">→ ${money(c.plan.endsAt.amount)} by ${c.plan.endsAt.label}</div>` : null}</td>
          <td class=${'num tnum' + (h?.overdue ? ' hm-bad' : '')}>${h?.outstanding ? money(h.outstanding) : '—'}</td>
          <td class="num tnum">${h ? h.publishedWeek : '—'}</td>
          <td class="num tnum">${h?.weekViews ? h.weekViews.toLocaleString() : '—'}</td>
          <td class="faint">${h?.lastPost ? ago(h.lastPost) : '—'}</td>
          <td class="faint">${h?.lastReply ? ago(h.lastReply) : h?.lastMessage ? `wrote ${ago(h.lastMessage)}` : '—'}</td>
          <td>${isOwner ? html`<${Editable} type="select" value=${c.status} display=${html`<${StatusBadge} status=${c.status} />`} options=${STATUS_OPTIONS} title="Click to change their status" onSave=${(v) => save({ status: v }, `${c.name}: ${STATUS_WORD[v] || v}`)} />` : html`<${StatusBadge} status=${c.status} />`}</td>
          ${isOwner ? html`<td class="num" style="white-space:nowrap" onClick=${(e) => e.stopPropagation()}><${Button} size="sm" kind="ghost" icon="edit" title=${`Change ${c.name}'s details`} onClick=${() => setEditing(c.id)} /><${Button} size="sm" kind="ghost" icon="chevronRight" title=${`Open ${c.name}'s page`} onClick=${() => navigate(`/clients/${c.id}`)} /><${Button} size="sm" kind="ghost" icon="trash" title=${`Remove ${c.name}`} onClick=${() => setRemoving(c)} /></td>` : null}</tr>`; })}
      </tbody></table></div></div>`}
    ${creating ? html`<${QuickClient} onClose=${(c) => { setCreating(false); if (c?.id) navigate(`/clients/${c.id}`); }} />` : null}
    ${removing ? html`<${RemoveClient} c=${removing} onClose=${() => setRemoving(null)} />` : null}
    ${editing ? html`<${ClientEdit} id=${editing} onClose=${() => setEditing(null)} />` : null}
  </div>`;
}

const STATUS_WORD = { active: 'Active', lead: 'Lead', proposal: 'Proposal', paused: 'Paused', churned: 'Churned', archived: 'Archived' };
const STATUS_OPTIONS = Object.entries(STATUS_WORD).map(([value, label]) => ({ value, label }));

/** Remove a client: archive (hidden from Active, everything kept, can be brought back) or delete for good. */
function RemoveClient({ c, onClose, after }) {
  const archived = c.status === 'archived';
  const archive = () => act(() => api.del(`/api/clients/${c.id}?mode=archive`), { ok: `${c.name} archived. Find them under "Leads & past".` }).then(() => { onClose(); after?.(); }).catch(() => {});
  const restore = () => act(() => api.patch(`/api/clients/${c.id}`, { status: 'active' }), { ok: `${c.name} is active again` }).then(() => { onClose(); after?.(); }).catch(() => {});
  const del = async () => {
    if (!(await confirmDialog({ title: `Delete ${c.name} for good?`, text: 'The client, their footage list, clips, posts, approvals, contacts and log are removed from Euclidean. Their message threads are kept (archived) and video files stay on your PC. This cannot be undone.', confirm: 'Delete for good' }))) return;
    try { await act(() => api.del(`/api/clients/${c.id}?mode=delete`), { ok: `${c.name} deleted` }); onClose(); navigate('/clients'); } catch { /* the toast says why */ }
  };
  return html`<${Modal} title=${`Remove ${c.name}`} icon="clients" onClose=${onClose} footer=${html`<${Button} kind="ghost" onClick=${onClose}>Cancel</${Button}>${archived ? html`<${Button} kind="soft" onClick=${restore}>Make active again</${Button}>` : html`<${Button} kind="soft" onClick=${archive}>Archive</${Button}>`}<${Button} kind="coral" icon="trash" onClick=${del}>Delete for good</${Button}>`}>
    <div class="col" style="gap:8px">${archived ? html`<div>${c.name} is archived already. <b>Make active again</b> brings them back to your active clients.</div>` : html`<div><b>Archive</b> hides them from your active clients and stops their production and posting. Everything is kept, and you can make them active again any time.</div>`}
    <div><b>Delete for good</b> removes the client and all of their records from Euclidean.</div></div></${Modal}>`;
}

function ClientWorkspace({ id }) {
  const qtab = useRoute()?.query?.tab;
  const { data: c, error, reload } = useApi(`/api/clients/${id}`, ['clients', 'assets', 'clips', 'posts', 'contacts']);
  const [tab, setTab] = useState(() => qtab || 'overview'); const [removing, setRemoving] = useState(false); const [editing, setEditing] = useState(false);
  const isOwner = useStore((s) => s.boot?.user?.role === 'owner');
  useEffect(() => { if (qtab) setTab(qtab); }, [qtab]);
  if (error?.status === 404) return html`<div class="page"><div class="panel"><${Empty} icon="clients" title="This client isn't in Euclidean any more" action=${html`<${Button} kind="soft" icon="chevronLeft" onClick=${() => navigate('/clients')}>All clients</${Button}>`}>They may have been deleted, or the link is old. Archived clients are under Clients → Leads & past.</${Empty}></div></div>`;
  if (!c && error) return html`<div class="page"><div class="panel"><${Empty} icon="clients" title="Couldn't open this client" action=${html`<${Button} kind="soft" onClick=${reload}>Try again</${Button}>`}>${error.message || 'The engine did not answer.'}</${Empty}></div></div>`;
  if (!c) return html`<div class="page"><${Loading} /></div>`;
  const patch = (body, ok = 'Saved') => act(() => api.patch(`/api/clients/${id}`, body), { ok }).then(reload);
  return html`<div class="page">
    <div class="page-head"><${Button} kind="ghost" size="sm" icon="chevronLeft" title="All clients" onClick=${() => navigate('/clients')} /><${Avatar} name=${c.name} size="lg" />
      <div class="grow" style="min-width:min(100%,260px)"><h1>${isOwner ? html`<${Editable} value=${c.name} class="editv-h1" title="Click to rename" onSave=${(v) => (v ? patch({ name: v }, 'Renamed') : Promise.reject(new Error('A client needs a name.')))} />` : c.name}</h1><div class="row wrap" style="margin-top:4px;gap:6px"><span class=${'badge ' + (c.type === 'political' ? 'slate' : c.type === 'business' ? 'gold' : 'teal')}>${typeLabel(c.type)}</span>${c.package ? html`<span class="faint" style="font-size:var(--fs-sm)">${c.package}</span>` : null}${isOwner ? html`<select class="select sm" style="width:auto;height:26px" value=${c.status} title="Change status" aria-label="Client status" onChange=${(e) => patch({ status: e.target.value }, `Status: ${STATUS_WORD[e.target.value] || e.target.value}`).catch(() => {})}>${STATUS_OPTIONS.map((o) => html`<option value=${o.value}>${o.label}</option>`)}</select>` : html`<${StatusBadge} status=${c.status} />`}${c.schedule?.autopilot ? html`<span class="badge moss"><${Icon} name="bolt" size=${11} />Autopilot · ${c.schedule.shortsPerDay}/day</span>` : null}</div></div>
      ${isOwner ? html`<${Button} kind="soft" icon="finance" title="How much this client pays you" onClick=${async () => { const v = await promptDialog({ title: `How much does ${c.name} pay you?`, label: `US dollars per ${c.retainer?.interval === 'weekly' ? 'week' : 'month'}`, value: String(c.retainer?.amount || ''), confirm: 'Save' }); if (v != null && v !== '') patch({ retainer: { ...(c.retainer || {}), amount: Number(String(v).replace(/[^\d.]/g, '')) || 0, interval: c.retainer?.interval || 'monthly' } }, 'Saved').catch(() => {}); }}>${c.retainer?.amount ? `${money(c.retainer.amount)} / ${c.retainer.interval === 'weekly' ? 'week' : 'month'}` : 'Add monthly revenue'}</${Button}>` : null}
      ${isOwner ? html`<${Button} kind="primary" icon="edit" title="Change their name, status, pay, billing, renewal, contact and notes" onClick=${() => setEditing(true)}>Edit details</${Button}>` : null}
      <${Button} kind="ghost" icon="production" onClick=${() => { try { localStorage.setItem('eu.prodClient', c.id); } catch { /* ignore */ } navigate('/production'); }}>Production</${Button}>
      ${isOwner ? html`<${Button} kind="ghost" icon="trash" title="Archive or delete this client" onClick=${() => setRemoving(true)}>Remove</${Button}>` : null}
      <${Button} kind="soft" icon="link" onClick=${() => { navigator.clipboard?.writeText(c.portalUrl).then(() => toast('Portal link copied', { kind: 'ok' })).catch(() => promptDialog({ title: 'Client portal link', value: c.portalUrl, confirm: 'Done' })); }}>Copy portal link</${Button}>
    </div>
    <${Tabs} value=${tab} onChange=${setTab} tabs=${[{ value: 'overview', label: 'Overview' }, ...(isOwner ? [{ value: 'money', label: 'Money' }] : []), { value: 'messages', label: 'Messages' }, { value: 'notes', label: 'Notes' }, { value: 'log', label: 'Log' }, { value: 'contacts', label: 'Contacts' }, { value: 'schedule', label: 'Posting & platforms' }, { value: 'video', label: 'Video' }, ...(isOwner ? [{ value: 'contract', label: 'Contract & accounts' }] : [])]} />
    ${archivedNote(c, isOwner, patch)}
    ${tab === 'overview' ? html`<${ClientOverview} c=${c} reload=${reload} go=${setTab} />` : tab === 'money' ? html`<${ClientMoney} c=${c} reload=${reload} />` : tab === 'messages' ? html`<${ClientMessages} c=${c} reload=${reload} />` : tab === 'notes' ? html`<${ClientNotes} c=${c} />` : tab === 'log' ? html`<${ClientLog} c=${c} />` : tab === 'schedule' ? html`<${Schedule} c=${c} patch=${patch} />` : tab === 'video' ? html`<${VideoTab} c=${c} patch=${patch} reload=${reload} />` : tab === 'contacts' ? html`<${Contacts} c=${c} reload=${reload} isOwner=${isOwner} />` : isOwner ? html`<${Billing} key=${c.updatedAt} c=${c} patch=${patch} reload=${reload} />` : null}
    ${removing ? html`<${RemoveClient} c=${c} onClose=${() => setRemoving(false)} after=${reload} />` : null}
    ${editing ? html`<${ClientEdit} id=${c.id} onClose=${(saved) => { setEditing(false); if (saved) reload(); }} />` : null}
  </div>`;
}

/** A strip on an archived or paused client's page saying so, with the way back. */
function archivedNote(c, isOwner, patch) {
  if (!['archived', 'paused', 'churned'].includes(c.status)) return null;
  const text = c.status === 'archived' ? `${c.name} is archived: hidden from your active clients, nothing is made or posted for them.` : c.status === 'paused' ? `${c.name} is paused: no clips are made or posted until they're active again.` : `${c.name} has left (churned). Their history stays here.`;
  return html`<div class="notice gold row" style="gap:10px;margin-bottom:12px"><span class="grow">${text}</span>${isOwner ? html`<${Button} size="sm" kind="soft" onClick=${() => patch({ status: 'active' }, `${c.name} is active again`).catch(() => {})}>Make active again</${Button}>` : null}</div>`;
}

/** The video side of a client, folded under one tab: look, profile and memory, footage and sources. */
function VideoTab({ c, patch, reload }) {
  const [sub, setSub] = useState('style');
  return html`<div class="col" style="gap:12px"><${Seg} value=${sub} onChange=${setSub} options=${[{ value: 'style', label: 'Captions & graphics' }, { value: 'memory', label: 'Profile & memory' }, { value: 'footage', label: 'Footage & sources' }]} />
    ${sub === 'style' ? html`<${StyleEditor} c=${c} patch=${patch} />` : sub === 'memory' ? html`<${Memory} c=${c} patch=${patch} reload=${reload} />` : html`<${Footage} c=${c} patch=${patch} />`}</div>`;
}

const ALL_PLATFORMS = ['tiktok', 'instagram', 'youtube', 'facebook', 'twitter', 'threads', 'linkedin'];
function Schedule({ c, patch }) {
  // Older or hand-made clients can be missing parts: fill them so the page never breaks.
  const s0 = { autopilot: false, shortsPerDay: 0, slots: [], platforms: [], bufferDays: 2, timezone: '', ...(c.schedule || {}) };
  s0.slots = Array.isArray(s0.slots) ? s0.slots : []; s0.platforms = Array.isArray(s0.platforms) ? s0.platforms : [];
  const ap0 = { mode: 'founder', clientChannel: 'sms', ...(c.approval || {}) }; const prod0 = { reframe: 'face', clipsPerFootage: 6, ...(c.production || {}) };
  const [s, setS] = useState(s0);
  const [ap, setAp] = useState(ap0);
  const [prod, setProd] = useState(prod0);
  const dirty = JSON.stringify([s, ap, prod]) !== JSON.stringify([s0, ap0, prod0]);
  const setSlot = (i, v) => { const slots = s.slots.slice(); slots[i] = v; setS({ ...s, slots }); };
  return html`<div class="col" style="gap:14px;max-width:920px">
    <div class="panel pad col" style="gap:14px">
      <div class="row"><div class="grow"><h3>Autopilot</h3><div class="muted" style="font-size:var(--fs-sm)">Keeps the next ${s.bufferDays || 2} days of slots filled: finds clips in unused footage, renders them and queues them for approval.</div></div><${Toggle} on=${s.autopilot} label="Autopilot" onChange=${(v) => setS({ ...s, autopilot: v })} /></div>
      <div class="form-grid">
        <${Field} label="Shorts per day" id="sc-n"><input id="sc-n" class="input tnum" type="number" min="0" max="24" value=${s.shortsPerDay} onInput=${(e) => { const n = Math.max(0, Math.min(24, Number(e.target.value))); const slots = s.slots.slice(0, n); while (slots.length < n) slots.push('12:00'); setS({ ...s, shortsPerDay: n, slots }); }} /></${Field}>
        <${Field} label="Days to keep filled" id="sc-buf"><input id="sc-buf" class="input tnum" type="number" min="1" max="7" value=${s.bufferDays || 2} onInput=${(e) => setS({ ...s, bufferDays: Number(e.target.value) })} /></${Field}>
        <${Field} label="Timezone" id="sc-tz"><input id="sc-tz" class="input" value=${s.timezone} onInput=${(e) => setS({ ...s, timezone: e.target.value })} /></${Field}>
      </div>
      <div class="field"><span class="label">Posting times</span><div class="row wrap">${s.slots.map((t, i) => html`<input type="time" class="input tnum" style="width:120px" value=${t} onInput=${(e) => setSlot(i, e.target.value)} aria-label=${`Slot ${i + 1}`} />`)}</div></div>
      <div class="field"><span class="label">Crosspost to</span><div class="chips">${ALL_PLATFORMS.map((p) => html`<button class=${'chip' + (s.platforms.includes(p) ? ' on' : '')} onClick=${() => setS({ ...s, platforms: s.platforms.includes(p) ? s.platforms.filter((x) => x !== p) : [...s.platforms, p] })}>${s.platforms.includes(p) ? html`<${Icon} name="check" size=${13} />` : null}${PLATFORM_LABEL[p]}</button>`)}</div></div>
    </div>
    <div class="panel pad col" style="gap:12px">
      <h3>Approval</h3>
      <${Seg} value=${ap.mode} onChange=${(v) => setAp({ ...ap, mode: v })} options=${[{ value: 'founder', label: 'Founder approves' }, { value: 'founder+client', label: 'Founder, then client' }, ...(c.type === 'political' ? [] : [{ value: 'auto', label: 'Auto after QC' }])]} />
      <div class="muted" style="font-size:var(--fs-sm)">${ap.mode === 'auto' ? 'Clips that pass technical QC are approved and scheduled without a person. Spot-check from Production.' : ap.mode === 'founder+client' ? 'After a founder approves, the client gets one batched message with a review link. Replies like "approve all" or "change #2" are handled automatically.' : 'A founder approves each clip before it is scheduled.'}${c.type === 'political' ? ' Political clients cannot use auto-approval.' : ''}</div>
      ${ap.mode === 'founder+client' ? html`<div class="row"><span class="label">Notify the client by</span><${Seg} value=${ap.clientChannel} onChange=${(v) => setAp({ ...ap, clientChannel: v })} options=${[{ value: 'sms', label: 'Text' }, { value: 'email', label: 'Email' }]} /></div>` : null}
    </div>
    <div class="panel pad col" style="gap:12px">
      <h3>Editing defaults</h3>
      <div class="row wrap" style="gap:20px">
        <div class="col" style="gap:5px"><span class="label">Reframe to 9:16</span><${Seg} value=${prod.reframe} onChange=${(v) => setProd({ ...prod, reframe: v })} options=${[{ value: 'face', label: 'Track the speaker' }, { value: 'smart-blur', label: 'Blurred fill' }, { value: 'crop', label: 'Crop' }, { value: 'fit', label: 'Fit' }]} /></div>
        <div class="col" style="gap:5px"><span class="label">Clips per footage file</span><input class="input tnum" style="width:90px" type="number" min="1" max="12" value=${prod.clipsPerFootage} onInput=${(e) => setProd({ ...prod, clipsPerFootage: Number(e.target.value) })} aria-label="Clips per footage" /></div>
        <div class="row"><${Toggle} on=${prod.silenceCut !== false} label="Jump cuts" onChange=${(v) => setProd({ ...prod, silenceCut: v })} /><span>Remove pauses</span></div>
        <div class="row"><${Toggle} on=${prod.retakeCut !== false} label="Cut retakes" onChange=${(v) => setProd({ ...prod, retakeCut: v })} /><span>Cut repeated takes and false starts (keeps the last take)</span></div>
        <div class="row"><${Toggle} on=${prod.punchIns !== false} label="Punch-ins" onChange=${(v) => setProd({ ...prod, punchIns: v })} /><span>AI punch-in zooms</span></div>
      </div>
    </div>
    <div class="row"><${Button} kind="primary" disabled=${!dirty} onClick=${() => patch({ schedule: s, approval: ap, production: prod }, 'Posting settings saved').catch(() => {})}>Save changes</${Button}>${dirty ? html`<${Button} kind="ghost" onClick=${() => { setS(s0); setAp(ap0); setProd(prod0); }}>Discard</${Button}>` : null}</div>
  </div>`;
}

// Caption preview mirrors the ASS style the renderer burns in (font, case, colours, outline, position, highlight).
export function CaptionPreview({ style, graphics, hook = 'THE HOOK GOES HERE', words = ['This', 'is', 'how', 'captions', 'look'] }) {
  const gr = graphics || {};
  const st = style; const k = 0.24; // preview scale vs 1080×1920
  const shown = words.slice(0, st.wordsPerLine || 3);
  const pos = st.position === 'upper' ? { top: '16%' } : st.position === 'center' ? { top: '50%', transform: 'translateY(-50%)' } : { bottom: '20%' };
  const txt = (w) => (st.uppercase ? w.toUpperCase() : w);
  const outline = `${Math.max(1, st.outlineWidth * k * 0.7)}px`;
  return html`<div class="phone" style="height:420px;background:linear-gradient(160deg,#5d6f7f,#2a3440 60%,#1d242c)">
    ${st.hook ? html`<div style=${{ position: 'absolute', top: '11%', left: '8%', right: '8%', textAlign: 'center' }}><span style=${{ background: st.hookBg, color: st.hookColor, font: `800 ${Math.round(st.size * 0.72 * k)}px Montserrat, "Segoe UI", sans-serif`, padding: '3px 7px', borderRadius: '3px', boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone', lineHeight: 1.5 }}>${txt(hook)}</span></div>` : null}
    <div style=${{ position: 'absolute', left: '6%', right: '6%', textAlign: 'center', ...pos }}>
      <span style=${{ font: `${st.bold === false ? 600 : 800} ${Math.round(st.size * k)}px Montserrat, "Segoe UI", sans-serif`, color: st.primary, WebkitTextStroke: st.box ? '0' : `${outline} ${st.outline}`, paintOrder: 'stroke fill', background: st.box ? st.outline : 'transparent', padding: st.box ? '2px 6px' : 0, borderRadius: '4px', lineHeight: 1.25 }}>
        ${shown.map((w, i) => html`<span style=${{ color: st.highlightMode === 'word' && i === 1 ? st.highlight : st.primary, display: 'inline-block', transform: st.animation === 'pop' && i === 1 ? 'scale(1.1)' : 'none', margin: '0 0.12em' }}>${txt(w)}</span>`)}</span></div>
    ${gr.lowerThird?.enabled && gr.lowerThird.name ? html`<div style="position:absolute;left:7%;top:58%;display:flex;flex-direction:column;align-items:flex-start;gap:3px"><span style="background:rgba(21,24,27,0.88);color:#fff;font:800 13px Montserrat,sans-serif;padding:3px 6px;border-radius:2px">${gr.lowerThird.name}</span>${gr.lowerThird.title ? html`<span style=${{ background: st.highlight, color: '#15181b', font: '800 9.5px Montserrat,sans-serif', padding: '2px 5px', borderRadius: '2px' }}>${gr.lowerThird.title}</span>` : null}</div>` : null}
    ${gr.endCard?.enabled && gr.endCard.text ? html`<div style="position:absolute;left:0;right:0;top:40%;text-align:center"><span style=${{ background: st.hookBg, color: st.hookColor, font: '800 17px Montserrat,sans-serif', padding: '6px 10px', borderRadius: '3px' }}>${gr.endCard.text}</span><div style="color:rgba(255,255,255,0.7);font-size:9px;margin-top:8px">End card (last ${gr.endCard.seconds}s)</div></div>` : null}
    ${gr.progressBar?.enabled ? html`<div style=${{ position: 'absolute', left: 0, bottom: 0, height: '4px', width: '62%', background: gr.progressBar.color }} />` : null}
    ${gr.logo ? html`<div style=${{ position: 'absolute', [String(gr.logo.position || 'top-right').includes('top') ? 'top' : 'bottom']: String(gr.logo.position || '').includes('top') || !gr.logo.position ? '5%' : '8%', [String(gr.logo.position || 'top-right').includes('left') ? 'left' : 'right']: '5%', width: '30px', height: '30px', borderRadius: '8px', border: '1.5px dashed rgba(255,255,255,0.6)', display: 'grid', placeItems: 'center', color: 'rgba(255,255,255,0.75)', fontSize: '8px', opacity: gr.logo.opacity ?? 0.9 }}>LOGO</div>` : null}
  </div>`;
}

function StyleEditor({ c, patch }) {
  const boot = useStore((s) => s.boot);
  const [st, setSt] = useState({ ...boot.captionDefaults, ...c.style });
  const set = (k, v) => setSt({ ...st, [k]: v });
  const G0 = { lowerThird: { enabled: false, name: '', title: '', seconds: 4 }, endCard: { enabled: false, text: 'Follow for more', seconds: 2.5 }, progressBar: { enabled: false, color: '#6CC3B8' }, logo: { position: 'top-right', size: 150, opacity: 0.9 } };
  const g0 = { ...G0, ...(c.graphics || {}) };
  const [gr, setGr] = useState(g0);
  const setG = (sec, k, v) => setGr({ ...gr, [sec]: { ...gr[sec], [k]: v } });
  const dirty = JSON.stringify(st) !== JSON.stringify({ ...boot.captionDefaults, ...c.style }) || JSON.stringify(gr) !== JSON.stringify(g0);
  const PRESET_VALUES = { 'clean-pop': {}, boxed: { box: true, primary: '#111111', highlight: '#2E7D74', outline: '#FFFFFF', outlineWidth: 14, uppercase: false, size: 70 }, minimal: { uppercase: false, highlightMode: 'none', animation: 'none', size: 66, outlineWidth: 4, wordsPerLine: 5 }, news: { uppercase: true, highlight: '#E07A5F', wordsPerLine: 4, size: 72 }, 'karaoke-teal': { highlight: '#6CC3B8', wordsPerLine: 2, size: 96 } };
  return html`<div style="display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:22px;max-width:960px">
    <div class="col" style="gap:14px">
      <div class="panel pad col" style="gap:12px"><h3>Preset</h3><div class="chips">${Object.keys(PRESET_VALUES).map((p) => html`<button class=${'chip' + (st.preset === p ? ' on' : '')} onClick=${() => setSt({ ...boot.captionDefaults, ...PRESET_VALUES[p], preset: p })}>${p.replace('-', ' ')}</button>`)}</div></div>
      <div class="panel pad col" style="gap:14px">
        <div class="form-grid">
          <${Field} label="Font" id="st-font"><select id="st-font" class="select" value=${st.font} onChange=${(e) => set('font', e.target.value)}><option>Montserrat</option><option>Anton</option><option>Arial</option></select></${Field}>
          <${Field} label=${`Size · ${st.size}px`} id="st-size"><input id="st-size" class="range" type="range" min="40" max="140" value=${st.size} onInput=${(e) => set('size', Number(e.target.value))} /></${Field}>
          <${Field} label=${`Words per line · ${st.wordsPerLine}`} id="st-wpl"><input id="st-wpl" class="range" type="range" min="1" max="6" value=${st.wordsPerLine} onInput=${(e) => set('wordsPerLine', Number(e.target.value))} /></${Field}>
          <${Field} label=${`Outline · ${st.outlineWidth}`} id="st-ow"><input id="st-ow" class="range" type="range" min="0" max="16" value=${st.outlineWidth} onInput=${(e) => set('outlineWidth', Number(e.target.value))} /></${Field}>
        </div>
        <div class="row wrap" style="gap:18px">${[['primary', 'Text'], ['highlight', 'Active word'], ['outline', 'Outline / box'], ['hookBg', 'Hook background'], ['hookColor', 'Hook text']].map(([k, l]) => html`<label class="row" style="gap:6px;font-size:var(--fs-sm)"><input type="color" value=${st[k]} onInput=${(e) => set(k, e.target.value.toUpperCase())} />${l}</label>`)}</div>
        <div class="row wrap" style="gap:18px">
          <div class="col" style="gap:5px"><span class="label">Position</span><${Seg} value=${st.position} onChange=${(v) => set('position', v)} options=${[{ value: 'upper', label: 'Top' }, { value: 'center', label: 'Middle' }, { value: 'lower', label: 'Lower third' }]} /></div>
          <div class="col" style="gap:5px"><span class="label">Highlight</span><${Seg} value=${st.highlightMode} onChange=${(v) => set('highlightMode', v)} options=${[{ value: 'word', label: 'Active word' }, { value: 'none', label: 'None' }]} /></div>
        </div>
        <div class="row wrap" style="gap:18px">${[['uppercase', 'All caps'], ['animation', 'Pop animation'], ['box', 'Boxed'], ['hook', 'Show hook'], ['punctuation', 'Keep punctuation']].map(([k, l]) => html`<div class="row"><${Toggle} on=${k === 'animation' ? st.animation === 'pop' : !!st[k]} label=${l} onChange=${(v) => set(k, k === 'animation' ? (v ? 'pop' : 'none') : v)} /><span style="font-size:var(--fs-sm)">${l}</span></div>`)}</div>
      </div>
      <div class="panel pad col" style="gap:14px"><h3>Graphics template</h3><div class="muted" style="font-size:var(--fs-sm);margin-top:-8px">Applied to every short for ${c.name}.</div>
        <div class="col" style="gap:8px"><div class="row"><${Toggle} on=${gr.lowerThird.enabled} label="Lower third" onChange=${(v) => setG('lowerThird', 'enabled', v)} /><b>Lower third</b><span class="faint" style="font-size:var(--fs-sm)">Name and title after the hook</span></div>
          ${gr.lowerThird.enabled ? html`<div class="form-grid"><${Field} label="Name" id="g-ln"><input id="g-ln" class="input" value=${gr.lowerThird.name} onInput=${(e) => setG('lowerThird', 'name', e.target.value)} placeholder="Jordan Reyes" /></${Field}><${Field} label="Title" id="g-lt"><input id="g-lt" class="input" value=${gr.lowerThird.title} onInput=${(e) => setG('lowerThird', 'title', e.target.value)} placeholder="Stringer Media" /></${Field}><${Field} label=${`On screen · ${gr.lowerThird.seconds}s`} id="g-ls"><input id="g-ls" class="range" type="range" min="2" max="8" step="0.5" value=${gr.lowerThird.seconds} onInput=${(e) => setG('lowerThird', 'seconds', Number(e.target.value))} /></${Field}></div>` : null}</div>
        <div class="col" style="gap:8px"><div class="row"><${Toggle} on=${gr.endCard.enabled} label="End card" onChange=${(v) => setG('endCard', 'enabled', v)} /><b>End card</b><span class="faint" style="font-size:var(--fs-sm)">Call to action over the last seconds</span></div>
          ${gr.endCard.enabled ? html`<div class="form-grid"><${Field} label="Text" id="g-et"><input id="g-et" class="input" value=${gr.endCard.text} onInput=${(e) => setG('endCard', 'text', e.target.value)} /></${Field}><${Field} label=${`Length · ${gr.endCard.seconds}s`} id="g-es"><input id="g-es" class="range" type="range" min="1.5" max="5" step="0.5" value=${gr.endCard.seconds} onInput=${(e) => setG('endCard', 'seconds', Number(e.target.value))} /></${Field}></div>` : null}</div>
        <div class="row wrap" style="gap:16px"><div class="row"><${Toggle} on=${gr.progressBar.enabled} label="Progress bar" onChange=${(v) => setG('progressBar', 'enabled', v)} /><b>Progress bar</b></div>${gr.progressBar.enabled ? html`<label class="row" style="gap:6px;font-size:var(--fs-sm)"><input type="color" value=${gr.progressBar.color} onInput=${(e) => setG('progressBar', 'color', e.target.value.toUpperCase())} />Color</label>` : null}</div>
        <div class="row wrap" style="gap:16px"><b>Logo</b><${Seg} value=${gr.logo.position} onChange=${(v) => setG('logo', 'position', v)} options=${[{ value: 'top-left', label: 'Top left' }, { value: 'top-right', label: 'Top right' }, { value: 'bottom-left', label: 'Bottom left' }, { value: 'bottom-right', label: 'Bottom right' }]} />
          <label class="row" style="gap:6px;font-size:var(--fs-sm)">Opacity<input class="range" style="width:110px" type="range" min="0.3" max="1" step="0.05" value=${gr.logo.opacity} onInput=${(e) => setG('logo', 'opacity', Number(e.target.value))} /></label>
          <span class="faint" style="font-size:var(--fs-sm)">${c.production?.logoPath ? 'Logo uploaded' : 'Upload a PNG logo below'}</span>
          <label class="btn sm" style="cursor:pointer"><input type="file" accept="image/png" hidden onChange=${(e) => { const f = e.target.files[0]; if (f) act(() => api.upload(`/api/clients/${c.id}/upload`, [f], { kind: 'logo' }), { ok: 'Logo saved' }); }} />Upload logo</label></div>
      </div>
      <div class="row"><${Button} kind="primary" disabled=${!dirty} onClick=${() => patch({ style: st, graphics: gr }, 'Saved. Applies to the next render.')}>Save style and graphics</${Button}><span class="faint" style="font-size:var(--fs-sm)">Applies to every future render for ${c.name}. Re-render a clip to update it.</span></div>
    </div>
    <div class="col" style="gap:8px;align-items:center;position:sticky;top:0"><span class="eyebrow">Preview</span><${CaptionPreview} style=${st} graphics=${gr} /></div>
  </div>`;
}

function Memory({ c, patch, reload }) {
  const [p, setP] = useState(c.profile);
  const dirty = JSON.stringify(p) !== JSON.stringify(c.profile);
  const add = async () => { const t = await promptDialog({ title: `Remember for ${c.name}`, label: 'Every agent and render uses this from now on.', placeholder: 'Never use the word "slay". Keep hooks under six words.', confirm: 'Remember' }); if (t) act(() => api.post(`/api/clients/${c.id}/memory`, { text: t }), { ok: 'Saved to client memory' }).then(reload); };
  return html`<div class="grid c2" style="align-items:start">
    <div class="panel pad col" style="gap:12px"><h3>Profile</h3><div class="muted" style="font-size:var(--fs-sm)">Given to every agent working on ${c.name}. Never shared with other clients.</div>
      ${[['about', 'About', 'What they do, what the channel is about'], ['audience', 'Audience', 'Who watches'], ['voice', 'Voice and tone', 'Dry, fast, never corny'], ['topics', 'Core topics', 'Local politics, zoning, school boards'], ['avoid', 'Never do', 'No clickbait claims. No profanity in captions.'], ['hashtags', 'Standard hashtags', '#localnews #ct']].map(([k, l, ph]) => html`<${Field} label=${l} id=${'pf-' + k}><textarea id=${'pf-' + k} class="textarea" rows="2" placeholder=${ph} value=${p[k] || ''} onInput=${(e) => setP({ ...p, [k]: e.target.value })} /></${Field}>`)}
      <div><${Button} kind="primary" disabled=${!dirty} onClick=${() => patch({ profile: p })}>Save profile</${Button}></div></div>
    <div class="panel"><div class="panel-head"><div class="grow"><h3>Client memory</h3><div class="muted" style="font-size:var(--fs-sm)">Preferences learned from feedback. Style changes apply automatically.</div></div><${Button} kind="gold" size="sm" icon="plus" onClick=${add}>Add</${Button}></div>
      <div class="list">${(c.memory || []).slice().reverse().map((m) => html`<div class="list-row" style="align-items:flex-start">
        <${Icon} name="pin" size=${15} style=${{ color: m.active === false ? 'var(--ink-3)' : 'var(--gold)', marginTop: '2px', flex: 'none' }} />
        <div class="grow" style=${{ opacity: m.active === false ? 0.5 : 1 }}><div class="selectable">${m.text}</div><div class="faint" style="font-size:var(--fs-xs);margin-top:2px">${m.source} · ${ago(m.at)}${m.style ? ` · style: ${Object.entries(m.style).map(([k, v]) => `${k}=${v}`).join(', ')}` : ''}</div></div>
        <${Toggle} on=${m.active !== false} label="Active" onChange=${(v) => act(() => api.patch(`/api/clients/${c.id}/memory/${m.id}`, { active: v }), { sound: null }).then(reload)} />
        <${Button} size="sm" kind="ghost" icon="trash" title="Forget" onClick=${() => act(() => api.del(`/api/clients/${c.id}/memory/${m.id}`), { ok: 'Forgotten', sound: 'tap' }).then(reload)} /></div>`)}
        ${!(c.memory || []).length ? html`<div class="list-row faint">Nothing remembered yet. When ${c.name} says something like "I hate all-caps subtitles", it's stored here and applied to every future video.</div>` : null}</div></div>
  </div>`;
}

function Footage({ c, patch }) {
  const [sources, setSources] = useState(c.sources || []);
  const dirty = JSON.stringify(sources) !== JSON.stringify(c.sources || []);
  return html`<div class="col" style="gap:14px">
    <div class="panel pad col" style="gap:12px"><div class="row"><div class="grow"><h3>Automatic footage sources</h3><div class="muted" style="font-size:var(--fs-sm)">New uploads on a source channel are downloaded and processed automatically (checked every 30 minutes; needs yt-dlp).</div></div>
      <${Button} kind="soft" size="sm" icon="plus" onClick=${() => setSources([...sources, { type: 'youtube_channel', value: '', label: '', auto: true }])}>Add YouTube channel</${Button}></div>
      ${sources.map((s, i) => html`<div class="row"><input class="input" style="flex:2" placeholder="Channel ID (starts with UC…)" value=${s.value} onInput=${(e) => { const x = sources.slice(); x[i] = { ...s, value: e.target.value.trim() }; setSources(x); }} aria-label="Channel ID" />
        <input class="input" style="flex:1" placeholder="Label" value=${s.label} onInput=${(e) => { const x = sources.slice(); x[i] = { ...s, label: e.target.value }; setSources(x); }} aria-label="Label" />
        <${Toggle} on=${s.auto} label="Auto import" onChange=${(v) => { const x = sources.slice(); x[i] = { ...s, auto: v }; setSources(x); }} /><${Button} size="sm" kind="ghost" icon="trash" title="Remove" onClick=${() => setSources(sources.filter((_, j) => j !== i))} /></div>`)}
      ${!sources.length ? html`<div class="faint" style="font-size:var(--fs-sm)">No sources. Footage can also arrive by upload, email attachment, the client portal, or a link pasted into their thread.</div>` : null}
      ${dirty ? html`<div><${Button} kind="primary" onClick=${() => patch({ sources })}>Save sources</${Button}></div>` : null}</div>
    <div class="panel"><div class="panel-head"><h4 class="grow">Footage library</h4><span class="faint" style="font-size:var(--fs-sm)">${(c.assets || []).length} files</span></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>File</th><th>Length</th><th>Source</th><th>Transcript</th><th>Status</th><th>Added</th></tr></thead><tbody>
        ${(c.assets || []).map((a) => html`<tr><td class="ellipsis" style="max-width:300px">${a.name}</td><td class="tnum">${a.info ? dur(a.info.duration) : '—'}</td><td class="muted ellipsis" style="max-width:180px">${a.source}</td><td class="muted">${a.transcript ? `${a.transcript.words} words` : '—'}</td><td>${a.exhausted ? html`<span class="badge">Used up</span>` : html`<${StatusBadge} status=${a.status} />`}</td><td class="faint">${ago(a.createdAt)}</td></tr>`)}
        ${!(c.assets || []).length ? html`<tr><td colspan="6" class="faint">No footage yet</td></tr>` : null}</tbody></table></div></div>
  </div>`;
}

function Contacts({ c, reload, isOwner }) {
  const [adding, setAdding] = useState(false);
  const message = async (p) => {
    if (!(p.phones || []).length && !(p.emails || []).length) return toast(`Add a mobile or an email for ${p.name} first.`, { kind: 'warn' });
    try { const cv = await api.post(`/api/contacts/${p.id}/conversation`, {}); navigate(`/messages/${cv.id}`); } catch (e) { toast(e.message || 'Could not open their messages', { kind: 'error' }); }
  };
  const remove = async (p) => { if (await confirmDialog({ title: `Remove ${p.name}?`, text: `${p.name} is taken off ${c.name}'s contacts. Messages you've already exchanged are kept in Messages (archived).`, confirm: 'Remove' })) act(() => api.del(`/api/contacts/${p.id}`), { ok: `${p.name} removed`, sound: 'tap' }).then(reload).catch(() => {}); };
  return html`<div class="panel"><div class="panel-head"><h4 class="grow">Contacts</h4><${Button} kind="soft" size="sm" icon="plus" onClick=${() => setAdding(true)}>Add contact</${Button}></div>
    <div class="list">${(c.contacts || []).map((p) => html`<div class="list-row wrap" key=${p.id} style="row-gap:6px"><${Avatar} name=${p.name} size="sm" /><div class="grow" style="min-width:180px"><b><${Editable} value=${p.name} title="Click to rename" onSave=${(v) => (v ? api.patch(`/api/contacts/${p.id}`, { name: v }).then(reload) : Promise.reject(new Error('A contact needs a name.')))} /></b>${c.primaryContactId === p.id ? html` <span class="badge teal">Main contact</span>` : null}${p.title ? html` <span class="faint" style="font-size:var(--fs-xs)">· ${p.title}</span>` : null}
        <div class="muted row wrap" style="font-size:var(--fs-sm);gap:10px"><span>📱 <${Editable} value=${(p.phones || [])[0] || ''} placeholder="Add a mobile" title="Click to change the number" onSave=${(v) => api.patch(`/api/contacts/${p.id}`, { phones: v ? [v, ...(p.phones || []).slice(1)] : (p.phones || []).slice(1) }).then(reload)} /></span><span>✉ <${Editable} value=${(p.emails || [])[0] || ''} placeholder="Add an email" title="Click to change the email" onSave=${(v) => api.patch(`/api/contacts/${p.id}`, { emails: v ? [v, ...(p.emails || []).slice(1)] : (p.emails || []).slice(1) }).then(reload)} /></span></div></div>
      <div class="row" style="gap:2px">${c.primaryContactId !== p.id && isOwner ? html`<${Button} size="sm" kind="ghost" onClick=${() => act(() => api.patch(`/api/clients/${c.id}`, { primaryContactId: p.id }), { ok: `${p.name} is the main contact now` }).then(reload).catch(() => {})}>Make main contact</${Button}>` : null}
      <${Button} size="sm" kind="ghost" icon="messages" onClick=${() => message(p)}>Message</${Button}>
      ${isOwner ? html`<${Button} size="sm" kind="ghost" icon="trash" title=${`Remove ${p.name}`} onClick=${() => remove(p)} />` : null}</div></div>`)}
      ${!(c.contacts || []).length ? html`<div class="list-row faint">No contacts yet. Add one so review links, reports and updates have somewhere to go.</div>` : null}</div>
    ${adding ? html`<${AddContact} c=${c} onClose=${(x) => { setAdding(false); if (x) reload(); }} />` : null}</div>`;
}

function Billing({ c, patch, reload }) {
  const r0 = c.retainer || { amount: 0, interval: 'monthly', billingDay: 1 };
  const [r, setR] = useState(r0);
  const [status, setStatus] = useState(c.status);
  const [pkg, setPkg] = useState(c.package || '');
  const [ayr, setAyr] = useState('');
  const dirty = JSON.stringify([r, status, pkg]) !== JSON.stringify([r0, c.status, c.package || '']);
  return html`<div class="grid c2" style="align-items:start">
    <div class="panel pad col" style="gap:12px"><h3>Contract</h3>
      <div class="form-grid">
        <${Field} label="Status" id="b-status"><select id="b-status" class="select" value=${status} onChange=${(e) => setStatus(e.target.value)}>${STATUS_OPTIONS.map((o) => html`<option value=${o.value}>${o.label}</option>`)}</select></${Field}>
        <${Field} label="Package" id="b-pkg"><input id="b-pkg" class="input" value=${pkg} onInput=${(e) => setPkg(e.target.value)} placeholder="Shorts · 6/day" /></${Field}>
        <${Field} label="Pays (USD)" id="b-amt"><input id="b-amt" class="input tnum" type="number" min="0" value=${r.amount} onInput=${(e) => setR({ ...r, amount: Number(e.target.value) || 0 })} /></${Field}>
        <${Field} label="Billed" id="b-int"><select id="b-int" class="select" value=${r.interval} onChange=${(e) => setR({ ...r, interval: e.target.value })}><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="annual">Annually</option></select></${Field}>
        <${Field} label="Billing day" id="b-day"><input id="b-day" class="input tnum" type="number" min="1" max="28" value=${r.billingDay} onInput=${(e) => setR({ ...r, billingDay: Math.min(28, Math.max(1, Number(e.target.value) || 1)) })} /></${Field}>
        <${Field} label="Renewal date" id="b-ren"><input id="b-ren" class="input" type="date" value=${r.renewalDate || ''} onInput=${(e) => setR({ ...r, renewalDate: e.target.value })} /></${Field}>
      </div>
      <div class="row"><${Button} kind="primary" disabled=${!dirty} onClick=${() => patch({ retainer: r, status, package: pkg }, 'Contract saved').catch(() => {})}>Save contract</${Button}>${dirty ? html`<${Button} kind="ghost" onClick=${() => { setR(r0); setStatus(c.status); setPkg(c.package || ''); }}>Discard</${Button}>` : null}</div></div>
    <div class="panel pad col" style="gap:14px"><h3>Publishing accounts</h3>
      <div class="col" style="gap:6px"><div class="row"><b class="grow">Ayrshare profile</b>${c.hasAyrshareProfile ? html`<span class="badge moss">Linked</span>` : html`<span class="badge">Not linked</span>`}</div>
        <div class="muted" style="font-size:var(--fs-sm)">The client links their TikTok, Instagram, YouTube, Facebook and X to an Ayrshare profile; paste the profile key here so posts go to their accounts.</div>
        <div class="row"><input class="input" type="password" placeholder="Profile key" value=${ayr} onInput=${(e) => setAyr(e.target.value)} aria-label="Ayrshare profile key" /><${Button} kind="soft" disabled=${!ayr} onClick=${() => act(() => api.post(`/api/clients/${c.id}/credentials`, { ayrshareProfileKey: ayr }), { ok: 'Profile key saved (encrypted)' }).then(() => { setAyr(''); reload(); })}>Save</${Button}></div></div>
      <div class="divider" style="margin:0" />
      <div class="col" style="gap:6px"><div class="row"><b class="grow">YouTube (direct upload)</b>${c.youtubeConnected ? html`<span class="badge moss">${c.accounts?.youtube?.name || 'Connected'}</span>` : html`<span class="badge">Not connected</span>`}</div>
        <div class="muted" style="font-size:var(--fs-sm)">Signs in with Google in your browser and uploads Shorts straight to the client's channel. Needs a Google OAuth client in Settings.</div>
        <div><${Button} kind="soft" icon="external" onClick=${() => act(() => api.post(`/api/clients/${c.id}/youtube/connect`), { ok: 'Finish signing in in your browser' })}>${c.youtubeConnected ? 'Reconnect' : 'Connect YouTube'}</${Button}></div></div>
      <div class="divider" style="margin:0" />
      <div class="col" style="gap:6px"><b>Client portal</b><div class="selectable mono" style="font-size:12px;overflow-wrap:anywhere">${c.portalUrl}</div><div class="faint" style="font-size:var(--fs-xs)">Reachable from other devices only when LAN access or a public URL is set in Settings → General.</div></div>
    </div>
  </div>`;
}
