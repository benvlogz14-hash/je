// Automations, Broadcasts: one message (or a flow) to many people at once. The list with what each reached, the
// composer (message or flow, who gets it with a live count of who cannot and why, now or later), and the setting
// that asks the candidate or an admin for a yes first.

import { html, useEffect, useMemo, useState } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useSession } from '/js/lib/store.js';
import { navigate } from '/js/lib/router.js';
import { num, pct, plural, relTime, dateTime, money } from '/js/lib/format.js';
import {
  Page, Grid, Stat, Card, Button, Badge, Segmented, Sheet, Field, Input, Select, Table, EmptyState, Toggle, DateInput, TimeInput,
  Callout, toast, usePhone,
} from '/js/ui/index.js';
import {
  AudienceEditor, AudiencePreview, MessageEditor, MessagePreview, channelOptions, contentProblem, fromEditor, localToIso,
  readyRules, statusOf, toEditor, useAudiencePreview, useChannels,
} from './bc-parts.js';

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'draft', label: 'Drafts' },
  { value: 'needs_approval', label: 'Waiting for a yes' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'sent', label: 'Sent' },
];

function pad(n) { return String(n).padStart(2, '0'); }
function localParts(iso) {
  if (!iso) return { date: '', time: '' };
  const d = new Date(iso);
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}
function tomorrowAt(h) {
  const d = new Date(Date.now() + 86400000);
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(h)}:00` };
}

/** The composer: new broadcast, or editing one that has not gone out. */
export function Composer({ open, onClose, broadcast, onSaved, needsApproval }) {
  const channels = useChannels();
  const canGive = !!(useSession().campaign || {}).donate_url;
  const flows = useApi('/api/flows', { params: { status: 'live' }, quiet: true, skip: !open });
  const phone = usePhone();
  const [name, setName] = useState('');
  const [channel, setChannel] = useState('');
  const [kind, setKind] = useState('content');
  const [msg, setMsg] = useState({ text: '', buttons: [] });
  const [flowId, setFlowId] = useState('');
  const [aud, setAud] = useState({ mode: 'all', rules: [] });
  const [refcode, setRefcode] = useState('');
  const [when, setWhen] = useState('now');
  const [at, setAt] = useState(tomorrowAt(10));
  const [busy, setBusy] = useState('');
  const [tab, setTab] = useState('write');
  useEffect(() => {
    if (!open) return;
    const b = broadcast;
    setName(b ? b.name : '');
    setChannel(b ? b.channel_id || '' : '');
    setKind(b && b.flow_id && !b.content ? 'flow' : 'content');
    setMsg(b && b.content ? toEditor(b.content) : { text: '', buttons: canGive ? [{ kind: 'donate', title: 'Chip in', url: '' }] : [] });
    setFlowId(b ? b.flow_id || '' : '');
    setAud(b && b.audience ? { mode: b.audience.mode || 'all', rules: b.audience.rules || [] } : { mode: 'all', rules: [] });
    setRefcode(b ? b.refcode || '' : '');
    setWhen(b && b.scheduled_at ? 'later' : 'now');
    setAt(b && b.scheduled_at ? localParts(b.scheduled_at) : tomorrowAt(10));
    setTab('write');
  }, [open, broadcast && broadcast.id]);

  const rules = useMemo(() => readyRules(aud), [JSON.stringify(aud)]);
  const preview = useAudiencePreview(rules, channel, open);
  const flowList = (flows.data && flows.data.items) || [];
  const problem = !name.trim() ? 'Give the broadcast a name.'
    : kind === 'content' ? contentProblem(msg)
      : !flowId ? 'Pick the flow to start.' : null;
  const whenIso = when === 'later' ? localToIso(at.date, at.time) : null;
  const timeProblem = when === 'later' && (!whenIso || new Date(whenIso).getTime() < Date.now() + 60000) ? 'Pick a time in the future.' : null;
  const reach = preview && preview.data ? preview.data.can_message_now : null;

  const body = () => ({
    name: name.trim(), channel_id: channel || null, audience: rules, refcode: refcode.trim() || null,
    send_kind: kind, content: kind === 'content' ? fromEditor(msg) : null, flow_id: kind === 'flow' ? flowId : null,
    scheduled_at: whenIso,
  });
  const save = async (andSend) => {
    setBusy(andSend ? 'send' : 'save');
    try {
      const saved = broadcast ? await api.patch(`/api/broadcasts/${broadcast.id}`, body()) : await api.post('/api/broadcasts', body());
      let done = saved;
      if (andSend) {
        done = await api.post(`/api/broadcasts/${saved.id}/send`, { when: whenIso });
        toast(done.status === 'needs_approval' ? 'Sent for a yes. You will hear when it is approved.'
          : done.status === 'scheduled' ? 'Scheduled.' : 'Sending now.', { tone: 'good' });
      } else toast('Draft saved.');
      onSaved && onSaved(done);
      onClose();
    } catch (_) { /* toast */ } finally { setBusy(''); }
  };
  const sendLabel = needsApproval ? 'Ask for a yes' : when === 'later' ? 'Schedule' : 'Send now';
  const app = (channels.find((c) => c.id === channel) || {}).platform === 'messenger' ? 'messenger' : 'instagram';

  const form = html`<div class="bc-form">
    <${Field} label="Name" hint="Only your team sees this."><${Input} value=${name} onInput=${setName} placeholder="Like Saturday canvass reminder" maxLength=${120} autofocus /><//>
    ${channels.length > 1 && html`<${Field} label="Account"><${Select} value=${channel} onChange=${setChannel} options=${channelOptions(channels)} /><//>`}
    <section class="bc-step"><h3>What they get</h3>
      <${Segmented} value=${kind} onChange=${setKind} label="What to send" options=${[{ value: 'content', label: 'A message' }, { value: 'flow', label: 'Start a flow' }]} />
      ${kind === 'content' ? html`<${MessageEditor} value=${msg} onChange=${setMsg} />`
        : html`<${Field} label="Flow" hint="Each person starts the flow from the beginning, as if they had triggered it.">
            <${Select} value=${flowId} onChange=${setFlowId} placeholder=${flowList.length ? 'Pick a flow' : 'No live flows yet'} options=${flowList.map((f) => ({ value: f.id, label: f.name }))} /><//>`}
    </section>
    <section class="bc-step"><h3>Who gets it</h3>
      <${AudienceEditor} value=${aud} onChange=${setAud} />
      ${phone && html`<${AudiencePreview} preview=${preview} />`}
    </section>
    <section class="bc-step"><h3>When</h3>
      <${Segmented} value=${when} onChange=${setWhen} label="When" options=${[{ value: 'now', label: needsApproval ? 'As soon as it is approved' : 'Now' }, { value: 'later', label: 'Later' }]} />
      ${when === 'later' && html`<div class="bc-when"><${DateInput} value=${at.date} onChange=${(v) => setAt({ ...at, date: v })} /><${TimeInput} value=${at.time} onChange=${(v) => setAt({ ...at, time: v })} /></div>`}
      <${Field} label="Ref code for gifts" optional hint="Gifts from this broadcast are counted under this code in ActBlue."><${Input} value=${refcode} onInput=${setRefcode} placeholder="dm_broadcast" maxLength=${40} /><//>
      ${needsApproval && html`<${Callout} tone="info" icon="shield-check" title="A yes is needed first">The candidate or an admin sees exactly who gets it and the message, then approves. Nothing goes out before that.<//>`}
    </section>
  </div>`;

  return html`<${Sheet} open=${open} onClose=${onClose} size="full" class="bc-sheet" title=${broadcast ? 'Edit broadcast' : 'New broadcast'}
    subtitle="Write it once, see exactly who gets it, then send now or later."
    footer=${html`<span class="bc-foot-note">${problem || timeProblem || (reach !== null ? `${plural(reach, 'person', 'people')} will get it` : '')}</span>
      <${Button} onClick=${onClose}>Cancel<//>
      <${Button} loading=${busy === 'save'} disabled=${!name.trim() || !!busy} onClick=${() => save(false)}>Save draft<//>
      <${Button} variant="primary" icon="send" loading=${busy === 'send'} disabled=${!!problem || !!timeProblem || reach === 0 || !!busy} onClick=${() => save(true)}>${sendLabel}<//>`}>
    ${phone ? html`<div class="bc-compose-phone">
        <${Segmented} full value=${tab} onChange=${setTab} label="Show" options=${[{ value: 'write', label: 'Write' }, { value: 'look', label: 'Preview' }]} />
        ${tab === 'write' ? form : html`<div class="bc-side">${kind === 'content' ? html`<${MessagePreview} value=${msg} app=${app} />` : html`<${Callout} icon="workflow" title="A flow">Each person starts the flow you picked.<//>`}</div>`}
      </div>`
      : html`<div class="bc-compose">
        ${form}
        <aside class="bc-side">
          ${kind === 'content' ? html`<${MessagePreview} value=${msg} app=${app} />` : html`<${Callout} icon="workflow" title="A flow">Each person starts the flow you picked, from its first step.<//>`}
          <${AudiencePreview} preview=${preview} />
        </aside>
      </div>`}
  <//>`;
}

function ApprovalSetting() {
  const s = useApi('/api/broadcasts/settings', { live: ['settings.changed'] });
  const [busy, setBusy] = useState(false);
  if (!s.data) return null;
  const flip = async (v) => {
    setBusy(true);
    try { const r = await api.patch('/api/broadcasts/settings', { broadcast_approval: v }); s.set(r); toast(v ? 'A yes is needed before broadcasts go out.' : 'Broadcasts go out without a yes.'); } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  return html`<${Card} title="Before anything goes out" icon="shield-check">
    <${Toggle} checked=${!!s.data.broadcast_approval} disabled=${!s.data.can_change || busy} onChange=${flip}
      label="Ask the candidate or an admin for a yes first" hint=${s.data.can_change ? 'They see who gets it and the message, then approve or say no.' : 'Only an owner or admin can change this.'} />
  <//>`;
}

export default function BroadcastsPage() {
  useCss('/css/pages/broadcasts.css');
  const session = useSession();
  const canSend = session.can('send_broadcasts');
  const phone = usePhone();
  const [filter, setFilter] = useState('all');
  const [open, setOpen] = useState(false);
  const list = useApi('/api/broadcasts', { live: ['broadcasts.*'] });
  const settings = useApi('/api/broadcasts/settings', { quiet: true, live: ['settings.changed'] });
  const items = (list.data && list.data.items) || [];
  const counts = Object.fromEntries(((list.data && list.data.counts) || []).map((c) => [c.status, c.n]));
  const shown = filter === 'all' ? items : items.filter((b) => b.status === filter || (filter === 'sent' && ['sent', 'sending'].includes(b.status)));
  const monthAgo = Date.now() - 30 * 86400000;
  const recent = items.filter((b) => b.status === 'sent' && new Date(b.finished_at || b.updated_at).getTime() > monthAgo);
  const sum = (k) => recent.reduce((t, b) => t + ((b.stats && b.stats[k]) || 0), 0);
  const sent30 = sum('sent');
  const read30 = sum('read');
  const showMoney = session.can('view_money');
  const loading = list.loading && !list.data;

  const columns = phone ? [
    { key: 'name', label: 'Broadcast', render: (b) => { const s = statusOf(b.status); return html`<div class="bc-cell"><strong>${b.name}</strong>
      <span class="bc-rowmeta"><${Badge} tone=${s.tone} dot>${s.label}<//><span>${b.status === 'scheduled' && b.scheduled_at ? dateTime(b.scheduled_at) : relTime(b.finished_at || b.started_at || b.updated_at)}</span></span>
      <span class="bc-clip">${b.audience_text}</span></div>`; } },
    { key: 'sent', label: 'Sent', num: true, render: (b) => (b.stats && b.stats.sent ? `${num(b.stats.sent)} sent` : '') },
  ] : [
    { key: 'name', label: 'Broadcast', render: (b) => html`<div class="bc-cell"><strong>${b.name}</strong><span class="bc-clip">${b.preview}</span></div>` },
    { key: 'status', label: 'Status', render: (b) => { const s = statusOf(b.status); return html`<${Badge} tone=${s.tone} dot>${s.label}<//>`; } },
    { key: 'audience_text', label: 'Who', render: (b) => html`<span class="bc-clip">${b.audience_text}</span>` },
    { key: 'when', label: 'When', render: (b) => (b.status === 'scheduled' && b.scheduled_at ? dateTime(b.scheduled_at) : b.finished_at ? relTime(b.finished_at) : b.started_at ? relTime(b.started_at) : relTime(b.updated_at)) },
    { key: 'sent', label: 'Sent', num: true, render: (b) => (b.stats && b.stats.sent != null ? num(b.stats.sent) : 'None') },
    { key: 'read', label: 'Read', num: true, render: (b) => (b.stats && b.stats.sent ? pct((b.stats.read || 0) / b.stats.sent) : 'None') },
    ...(showMoney ? [{ key: 'raised', label: 'Raised', num: true, render: (b) => (b.stats && b.stats.raised_cents ? money(b.stats.raised_cents) : 'None') }] : []),
  ];

  return html`<${Page} title="Broadcasts" subtitle="One message to many supporters at once, only to people Meta lets you reach."
      actions=${canSend && !phone && html`<${Button} variant="primary" icon="plus" onClick=${() => setOpen(true)}>New broadcast<//>`}>
    ${canSend && phone && html`<${Button} variant="primary" icon="plus" full onClick=${() => setOpen(true)}>New broadcast<//>`}
    <${Grid} min=${150} cols=${4}>
      <${Stat} filled size="lg" tone="lavender" icon="megaphone" label="Messages sent by broadcast, last 30 days" loading=${loading}
        value=${num(sent30)} sub=${recent.length ? `${plural(recent.length, 'broadcast')}, ${sent30 ? pct(read30 / sent30) : '0%'} read` : 'None sent yet'} style=${{ gridColumn: '1 / -1' }} />
      <${Stat} icon="shield-check" label="Waiting for a yes" value=${num(counts.needs_approval || 0)} loading=${loading} onClick=${() => setFilter('needs_approval')} />
      <${Stat} icon="clock" label="Scheduled" value=${num(counts.scheduled || 0)} loading=${loading} onClick=${() => setFilter('scheduled')} />
      <${Stat} icon="pencil" label="Drafts" value=${num(counts.draft || 0)} loading=${loading} onClick=${() => setFilter('draft')} />
      ${showMoney ? html`<${Stat} icon="hand-coins" label="Raised by broadcasts, 30 days" value=${money(sum('raised_cents'))} loading=${loading} />`
        : html`<${Stat} icon="mouse-pointer-click" label="Clicks, 30 days" value=${num(sum('clicked'))} loading=${loading} />`}
    <//>
    <div class="bc-bar">${phone
      ? html`<${Select} value=${filter} onChange=${setFilter} aria-label="Show" options=${FILTERS.map((f) => ({ value: f.value, label: f.value === 'all' || !counts[f.value] ? f.label : `${f.label} (${counts[f.value]})` }))} />`
      : html`<${Segmented} value=${filter} onChange=${setFilter} label="Show" options=${FILTERS.map((f) => ({ ...f, count: f.value === 'all' ? undefined : counts[f.value] || undefined }))} />`}</div>
    <${Card} flush>
      <${Table} columns=${columns} rows=${shown} loading=${loading} onRowClick=${(b) => navigate(`/automations/broadcasts/${b.id}`)}
        empty=${html`<${EmptyState} icon="megaphone" title=${filter === 'all' ? 'No broadcasts yet' : 'Nothing here'}
          action=${canSend && filter === 'all' && html`<${Button} variant="primary" icon="plus" onClick=${() => setOpen(true)}>New broadcast<//>`}>
          ${filter === 'all' ? 'Send a message to many supporters at once, like a canvass reminder or an end-of-quarter ask.' : 'No broadcasts with this status.'}<//>`} />
    <//>
    <${ApprovalSetting} />
    <${Composer} open=${open} onClose=${() => setOpen(false)} needsApproval=${settings.data ? !!settings.data.broadcast_approval : true}
      onSaved=${(b) => { list.reload(); if (b && b.id) navigate(`/automations/broadcasts/${b.id}`); }} />
  <//>`;
}
