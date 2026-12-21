// Automations, one broadcast: what it says, who it reached and who it could not (with each reason), the yes or no,
// and the actions that fit where it is (send, schedule, edit, stop, copy, delete).

import { html, useState } from '../../lib/html.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { useSession } from '../../lib/store.js';
import { navigate, useRoute } from '../../lib/router.js';
import { num, pct, plural, relTime, dateTime, money } from '../../lib/format.js';
import { Funnel, BarList } from '../../lib/charts.js';
import {
  Page, Grid, Stat, Card, Button, Badge, Segmented, Table, EmptyState, Callout, Banner, Progress, Avatar, Skeleton, KeyValue,
  LoadMore, Textarea, Field, Menu, IconButton, toast, confirm, usePhone,
} from '../../ui/index.js';
import { MessagePreview, statusOf, toEditor, fillSample } from './bc-parts.js';
import { Composer } from './broadcasts.js';

const RSTATUS = [
  { value: 'all', label: 'Everyone' },
  { value: 'sent', label: 'Sent' },
  { value: 'blocked', label: 'Could not be sent' },
  { value: 'failed', label: 'Failed' },
  { value: 'skipped', label: 'Skipped' },
  { value: 'pending', label: 'Waiting' },
];
const RLABEL = { sent: 'Sent', blocked: 'Could not be sent', failed: 'Failed', skipped: 'Skipped', pending: 'Waiting' };
const RTONE = { sent: 'mint', blocked: 'butter', failed: 'rose', skipped: 'slate', pending: 'sky' };

function Recipients({ id, live }) {
  const session = useSession();
  const [status, setStatus] = useState('all');
  const [more, setMore] = useState([]);
  const [next, setNext] = useState(null);
  const [busy, setBusy] = useState(false);
  const r = useApi(`/api/broadcasts/${id}/recipients`, { params: { status, limit: 50 }, live });
  const first = (r.data && r.data.items) || [];
  const rows = [...first, ...more];
  const cursor = next === null ? r.data && r.data.next : next;
  const loadMore = async () => {
    setBusy(true);
    try {
      const d = await api.get(`/api/broadcasts/${id}/recipients`, { status, limit: 50, cursor });
      setMore([...more, ...d.items]); setNext(d.next || '');
    } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  const pick = (v) => { setStatus(v); setMore([]); setNext(null); };
  const showMoney = session.can('view_donors');
  return html`<${Card} title="Each person" subtitle=${r.data ? plural(r.data.total, 'person', 'people') : ''} flush>
    <div class="bc-pad"><${Segmented} size="sm" value=${status} onChange=${pick} label="Show" options=${RSTATUS} /></div>
    <${Table} rows=${rows} rowKey="id" loading=${r.loading && !r.data} dense
      onRowClick=${(p) => navigate(`/automations/people/${p.id}`)}
      columns=${[
        { key: 'name', label: 'Person', render: (p) => html`<span class="bc-person"><${Avatar} name=${p.name} src=${p.avatar_url} size=${28} /><span>${p.name}${p.username ? html`<small>@${p.username}</small>` : ''}</span></span>` },
        { key: 'status', label: 'Result', render: (p) => html`<${Badge} tone=${RTONE[p.status] || 'slate'}>${RLABEL[p.status] || p.status}<//>` },
        { key: 'reason', label: 'Why', render: (p) => (p.reason ? html`<span class="bc-clip">${p.reason}</span>` : p.message_status ? html`<span class="bc-muted">${p.message_status === 'read' ? 'Read it' : p.message_status === 'delivered' ? 'Delivered' : 'Sent'}</span>` : '') },
        ...(showMoney ? [{ key: 'donated_cents', label: 'Has given', num: true, render: (p) => (p.donated_cents ? money(p.donated_cents) : '\u2013') }] : []),
        { key: 'at', label: 'When', render: (p) => (p.at ? relTime(p.at) : '\u2013') },
      ]}
      empty=${html`<${EmptyState} icon="users" title="Nobody here">${status === 'all' ? 'People are listed once the broadcast starts.' : 'Nobody with this result.'}<//>`} />
    ${cursor && html`<div class="bc-pad"><${LoadMore} onClick=${loadMore} loading=${busy} /></div>`}
  <//>`;
}

function Decide({ b, onDone }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const go = async (decision) => {
    if (decision === 'decline' && !(await confirm({ title: 'Say no to this broadcast?', body: 'It goes back to a draft and nobody gets it.', confirmLabel: 'Say no', danger: true }))) return;
    setBusy(decision);
    try {
      await api.post(`/api/broadcasts/${b.id}/decide`, { decision, note: note.trim() || null });
      toast(decision === 'approve' ? 'Approved. It goes out at its time.' : 'Declined. It went back to a draft.', { tone: decision === 'approve' ? 'good' : undefined });
      onDone();
    } catch (_) { /* toast */ } finally { setBusy(''); }
  };
  return html`<${Card} tone="butter" icon="shield-check" title="This broadcast needs your yes"
    subtitle=${`${plural((b.stats && b.stats.audience) || (b.approval && b.approval.preview && b.approval.preview.can_message_now) || 0, 'person', 'people')} would get the message on the right.`}>
    <${Field} label="A note back" optional><${Textarea} value=${note} onInput=${setNote} rows=${2} maxLength=${500} placeholder="Like Looks good, or Change the time" /><//>
    <div class="bc-actions">
      <${Button} variant="primary" icon="check" loading=${busy === 'approve'} onClick=${() => go('approve')}>Approve<//>
      <${Button} icon="x" loading=${busy === 'decline'} onClick=${() => go('decline')}>Say no<//>
    </div>
  <//>`;
}

export default function BroadcastPage({ route: r }) {
  useCss('/css/pages/broadcasts.css');
  const route = useRoute();
  const id = (r && r.params && r.params.id) || route.params.id;
  const session = useSession();
  const phone = usePhone();
  const canSend = session.can('send_broadcasts');
  const live = ['broadcasts.*'];
  const b = useApi(`/api/broadcasts/${id}`, { live });
  const settings = useApi('/api/broadcasts/settings', { quiet: true });
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState('');
  const d = b.data;
  const back = { label: 'Broadcasts', href: '/automations/broadcasts' };

  if (b.error && !d) {
    return html`<${Page} title="Broadcast" back=${back}><${EmptyState} icon="megaphone" title="We could not find that broadcast">It may have been deleted.<//><//>`;
  }
  if (!d) return html`<${Page} title="Broadcast" back=${back}><${Skeleton} h=${120} /><${Skeleton} h=${320} /><//>`;

  const s = statusOf(d.status);
  const st = d.stats || {};
  const editable = ['draft', 'needs_approval', 'scheduled', 'cancelled', 'failed'].includes(d.status);
  const act = async (what) => {
    setBusy(what);
    try {
      if (what === 'send') {
        const out = await api.post(`/api/broadcasts/${id}/send`, {});
        toast(out.status === 'needs_approval' ? 'Sent for a yes.' : 'Sending now.', { tone: 'good' });
      } else if (what === 'cancel') {
        if (!(await confirm({ title: 'Stop this broadcast?', body: d.status === 'sending' ? 'People who already got it keep it; nobody else gets it.' : 'It will not go out.', confirmLabel: 'Stop it', danger: true }))) return;
        await api.post(`/api/broadcasts/${id}/cancel`, {});
        toast('Stopped.');
      } else if (what === 'copy') {
        const c = await api.post(`/api/broadcasts/${id}/duplicate`, {});
        toast('Copy made. It is a draft.');
        navigate(`/automations/broadcasts/${c.id}`);
        return;
      } else if (what === 'delete') {
        if (!(await confirm({ title: `Delete ${d.name}?`, confirmLabel: 'Delete', danger: true }))) return;
        await api.del(`/api/broadcasts/${id}`);
        toast('Deleted.');
        navigate('/automations/broadcasts');
        return;
      }
      b.reload();
    } catch (_) { /* toast */ } finally { setBusy(''); }
  };

  const actions = canSend && phone ? html`<${Menu} align="end" label="Broadcast actions" trigger=${html`<${IconButton} icon="ellipsis" label="More actions" variant="secondary" />`}
    items=${[
      d.status === 'draft' && { label: d.needs_approval_setting ? 'Ask for a yes' : 'Send now', icon: 'send', onClick: () => act('send') },
      editable && { label: 'Edit', icon: 'pencil', onClick: () => setEditing(true) },
      ['scheduled', 'needs_approval', 'sending'].includes(d.status) && { label: 'Stop', icon: 'circle-x', onClick: () => act('cancel') },
      { label: 'Make a copy', icon: 'copy', onClick: () => act('copy') },
      !['sent', 'sending'].includes(d.status) && { label: 'Delete', icon: 'trash-2', danger: true, onClick: () => act('delete') },
    ].filter(Boolean)} />` : canSend && html`<span class="bc-actions">
    ${d.status === 'draft' && html`<${Button} variant="primary" icon="send" loading=${busy === 'send'} onClick=${() => act('send')}>${d.needs_approval_setting ? 'Ask for a yes' : 'Send now'}<//>`}
    ${editable && html`<${Button} icon="pencil" onClick=${() => setEditing(true)}>Edit<//>`}
    ${['scheduled', 'needs_approval', 'sending'].includes(d.status) && html`<${Button} icon="circle-x" loading=${busy === 'cancel'} onClick=${() => act('cancel')}>Stop<//>`}
    <${Button} icon="copy" loading=${busy === 'copy'} onClick=${() => act('copy')}>Make a copy<//>
    ${!['sent', 'sending'].includes(d.status) && html`<${Button} variant="ghost" icon="trash-2" loading=${busy === 'delete'} onClick=${() => act('delete')}>Delete<//>`}
  </span>`;

  const showMoney = session.can('view_money');
  const started = ['sending', 'sent', 'cancelled'].includes(d.status) && st.audience > 0;
  const done = (st.sent || 0) + (st.blocked || 0) + (st.failed || 0) + (st.skipped || 0);
  const reasons = (d.blocked_reasons || []).map((x) => ({ label: shortReason(x.reason), value: x.n }));
  const msg = d.content ? toEditor(d.content) : null;

  return html`<${Page} title=${d.name} subtitle=${fillSample(d.preview || '', session.campaign)} back=${back} actions=${actions}>
    <div class="bc-status">
      <${Badge} tone=${s.tone} dot>${s.label}<//>
      <span class="bc-muted">${d.status === 'scheduled' && d.scheduled_at ? `Goes out ${dateTime(d.scheduled_at)}`
        : d.finished_at ? `Finished ${relTime(d.finished_at)}` : d.started_at ? `Started ${relTime(d.started_at)}` : `Last changed ${relTime(d.updated_at)}`}${d.created_by_name ? `, by ${d.created_by_name}` : ''}</span>
    </div>
    ${d.status === 'needs_approval' && (d.can_decide ? html`<${Decide} b=${d} onDone=${() => b.reload()} />`
      : html`<${Banner} tone="butter" icon="shield-check" title="Waiting for a yes">The candidate or an admin has been asked. It goes out once they approve.<//>`)}
    ${d.approval && d.approval.status === 'declined' && d.status === 'draft' && html`<${Callout} tone="warn" icon="circle-alert" title="This was declined">${d.approval.note || 'No note was left.'}<//>`}
    ${d.status === 'sending' && html`<${Card} title="Sending now" subtitle="It goes out a little at a time so Meta does not slow us down.">
      <${Progress} value=${done} max=${Math.max(1, st.audience || 0)} label=${`${num(done)} of ${num(st.audience || 0)} done`} />
    <//>`}
    ${started ? html`<${Grid} min=${150} cols=${4}>
        <${Stat} filled size="lg" tone="lavender" icon="send" label="Got the message" value=${num(st.sent || 0)} sub=${`of ${plural(st.audience || 0, 'person', 'people')} in the audience`} style=${{ gridColumn: '1 / -1' }} />
        <${Stat} icon="circle-alert" label="Could not be sent" value=${num((st.blocked || 0) + (st.failed || 0))} />
        <${Stat} icon="eye" label="Read" value=${st.sent ? pct((st.read || 0) / st.sent) : '\u2013'} sub=${`${num(st.read || 0)} people`} />
        <${Stat} icon="mouse-pointer-click" label="Clicked" value=${num(st.clicked || 0)} />
        <${Stat} icon="reply" label="Replied" value=${num(st.replied || 0)} />
        ${showMoney && html`<${Stat} icon="hand-coins" label="Raised" value=${money(st.raised_cents || 0)} sub=${plural(st.gifts || 0, 'gift')} />`}
      <//>
      <div class="bc-two">
        <${Card} title="From sent to clicked">
          <${Funnel} label="From sent to clicked" steps=${[{ label: 'Sent', value: st.sent || 0 }, { label: 'Delivered', value: st.delivered || 0 }, { label: 'Read', value: st.read || 0 }, { label: 'Clicked', value: st.clicked || 0 }]} />
        <//>
        <${Card} title="Why some could not get it" subtitle="Nobody was sent a message Meta would refuse.">
          ${reasons.length ? html`<${BarList} data=${reasons} format=${num} />` : html`<${EmptyState} icon="circle-check" title="Everyone could get it">Nobody was skipped.<//>`}
        <//>
      </div>` : null}
    <div class="bc-two">
      <${Card} title="The message">
        ${msg ? html`<div class="bc-phone-wrap"><${MessagePreview} value=${msg} app=${d.channel_kind === 'messenger' ? 'messenger' : 'instagram'} /></div>`
          : html`<${Callout} icon="workflow" title=${d.flow_name ? `Starts the flow ${d.flow_name}` : 'Starts a flow'}>Each person starts it from the first step.
              ${d.flow_id && html` <${Button} size="sm" variant="ghost" href=${`/automations/flows/${d.flow_id}`}>Open the flow<//>`}<//>`}
      <//>
      <${Card} title="Details">
        <${KeyValue} cols=${phone ? 1 : 1} items=${[
          { label: 'Who gets it', value: d.audience_text },
          { label: 'Account', value: d.channel_name || 'Every account' },
          { label: 'Ref code', value: d.refcode || 'dm_broadcast' },
          { label: 'Made by', value: d.created_by_name || 'Someone on the team' },
          ...(d.scheduled_at ? [{ label: 'Planned for', value: dateTime(d.scheduled_at) }] : []),
        ]} />
      <//>
    </div>
    ${started && html`<${Recipients} id=${id} live=${live} />`}
    <${Composer} open=${editing} onClose=${() => setEditing(false)} broadcast=${d} needsApproval=${settings.data ? !!settings.data.broadcast_approval : true}
      onSaved=${() => b.reload()} />
  <//>`;
}

/** A short label for a full reason sentence, so the bars stay readable; the full sentence is in each person's row. */
function shortReason(r) {
  const t = String(r || '').toLowerCase();
  if (!t) return 'No reason given';
  if (t.includes('24 hours') || t.includes('window')) return 'Outside the 24 hour window';
  if (t.includes('stop') || t.includes('opted out')) return 'Asked us to stop';
  if (t.includes('blocked')) return 'Blocked the account';
  if (t.includes('paused')) return 'Automation paused for them';
  return r.length > 40 ? `${r.slice(0, 38)}…` : r;
}
