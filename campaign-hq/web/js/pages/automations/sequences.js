// Automations, Sequences: a few messages sent one after another, after waits (or at a set time of day). People join
// from a flow, their page or here; a step that falls outside Meta's 24 hour window is skipped and counted, never sent.

import { html, useEffect, useState } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useSession } from '/js/lib/store.js';
import { num, plural, relTime, dateTime } from '/js/lib/format.js';
import {
  Page, Grid, Stat, Card, Button, Badge, Segmented, Sheet, Drawer, Field, Input, Select, Table, EmptyState, Toggle, TimeInput,
  Callout, IconButton, Avatar, SearchInput, Skeleton, toast, confirm, usePhone,
} from '/js/ui/index.js';
import { MessageEditor, MessagePreview, contentProblem, fromEditor, statusOf, toEditor } from './bc-parts.js';

const UNITS = [{ value: 'hours', label: 'hours' }, { value: 'days', label: 'days' }];
const newStepId = () => `s${Math.random().toString(36).slice(2, 8)}`;

function toForm(step) {
  const h = Number(step.wait_hours || 0);
  const days = h >= 24 && h % 24 === 0;
  return {
    id: step.id || newStepId(),
    wait: days ? h / 24 : h,
    unit: days ? 'days' : 'hours',
    sendAt: step.send_at || '',
    kind: step.flow_id && !step.content ? 'flow' : 'content',
    msg: step.content ? toEditor(step.content) : { text: '', buttons: [] },
    flowId: step.flow_id || '',
  };
}
function fromForm(f) {
  const hours = Number(f.wait || 0) * (f.unit === 'days' ? 24 : 1);
  return {
    id: f.id, wait_hours: hours, send_at: f.sendAt || null,
    content: f.kind === 'content' ? fromEditor(f.msg) : null, flow_id: f.kind === 'flow' ? f.flowId : null,
  };
}
function waitText(step, i) {
  const h = Number(step.wait_hours || 0);
  const w = h === 0 ? (i === 0 ? 'Right away' : 'Straight after') : h % 24 === 0 ? `${plural(h / 24, 'day')} later` : `${plural(h, 'hour')} later`;
  return step.send_at ? `${w}, at ${step.send_at}` : w;
}

function StepEditor({ step, index, onChange, onRemove, onMove, count, flows }) {
  const set = (p) => onChange({ ...step, ...p });
  return html`<div class="bc-seqstep">
    <div class="bc-seqstep__head">
      <span class="bc-seqstep__num">${index + 1}</span>
      <strong>Step ${index + 1}</strong>
      <span class="bc-spacer"></span>
      <${IconButton} icon="chevron-up" label="Move up" disabled=${index === 0} onClick=${() => onMove(-1)} />
      <${IconButton} icon="chevron-down" label="Move down" disabled=${index === count - 1} onClick=${() => onMove(1)} />
      <${IconButton} icon="trash-2" label=${`Remove step ${index + 1}`} onClick=${onRemove} />
    </div>
    <div class="bc-wait">
      <span>${index === 0 ? 'Send it' : 'Then wait'}</span>
      <${Input} type="number" value=${step.wait} onInput=${(v) => set({ wait: Math.max(0, Number(v || 0)) })} aria-label="How long to wait" />
      <${Select} value=${step.unit} onChange=${(v) => set({ unit: v })} options=${UNITS} aria-label="Hours or days" />
      <span>${index === 0 ? 'after they join' : 'after the last step'}</span>
    </div>
    <div class="bc-wait">
      <${Toggle} checked=${!!step.sendAt} onChange=${(v) => set({ sendAt: v ? '10:00' : '' })} label="At a set time of day" />
      ${step.sendAt && html`<${TimeInput} value=${step.sendAt} onChange=${(v) => set({ sendAt: v })} />`}
    </div>
    <${Segmented} size="sm" value=${step.kind} onChange=${(v) => set({ kind: v })} label="What to send"
      options=${[{ value: 'content', label: 'A message' }, { value: 'flow', label: 'Start a flow' }]} />
    ${step.kind === 'content' ? html`<${MessageEditor} value=${step.msg} onChange=${(v) => set({ msg: v })} label="Message" />`
      : html`<${Field} label="Flow"><${Select} value=${step.flowId} onChange=${(v) => set({ flowId: v })} placeholder="Pick a flow" options=${flows.map((f) => ({ value: f.id, label: f.name }))} /><//>`}
  </div>`;
}

function SequenceEditor({ open, onClose, seq, onSaved }) {
  const flows = useApi('/api/flows', { params: { status: 'live' }, quiet: true, skip: !open });
  const phone = usePhone();
  const [name, setName] = useState('');
  const [steps, setSteps] = useState([]);
  const [busy, setBusy] = useState(false);
  const [look, setLook] = useState(0);
  useEffect(() => {
    if (!open) return;
    setName(seq ? seq.name : '');
    setSteps(seq && seq.steps && seq.steps.length ? seq.steps.map(toForm)
      : [toForm({ wait_hours: 0, content: { type: 'text', text: 'Thanks for signing up, {{first_name}}! Here is what happens next.', buttons: [] } })]);
    setLook(0);
  }, [open, seq && seq.id]);
  const flowList = (flows.data && flows.data.items) || [];
  const problem = !name.trim() ? 'Give the sequence a name.'
    : steps.length === 0 ? 'Add at least one step.'
      : steps.map((s, i) => (s.kind === 'content' ? (contentProblem(s.msg) ? `Step ${i + 1}: ${contentProblem(s.msg)}` : null) : !s.flowId ? `Step ${i + 1}: pick a flow.` : null)).find(Boolean);
  const save = async () => {
    setBusy(true);
    try {
      const body = { name: name.trim(), steps: steps.map(fromForm) };
      const out = seq ? await api.patch(`/api/broadcasts/sequences/${seq.id}`, body) : await api.post('/api/broadcasts/sequences', body);
      toast(seq ? 'Saved.' : 'Sequence made. Turn it on when it is ready.');
      onSaved(out); onClose();
    } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  const move = (i, d) => { const a = [...steps]; const [x] = a.splice(i, 1); a.splice(i + d, 0, x); setSteps(a); };
  const cur = steps[Math.min(look, steps.length - 1)];
  return html`<${Sheet} open=${open} onClose=${onClose} size="full" class="bc-sheet" title=${seq ? 'Edit sequence' : 'New sequence'}
    subtitle="Messages that follow one another. A step outside Meta's 24 hour window is skipped, never sent."
    footer=${html`<span class="bc-foot-note">${problem || ''}</span><${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} disabled=${!!problem} onClick=${save}>Save<//>`}>
    <div class="bc-compose">
      <div class="bc-form">
        <${Field} label="Name"><${Input} value=${name} onInput=${setName} placeholder="Like New volunteer welcome" maxLength=${120} autofocus /><//>
        ${steps.map((s, i) => html`<div key=${s.id} onFocusIn=${() => setLook(i)}>
          <${StepEditor} step=${s} index=${i} count=${steps.length} flows=${flowList}
            onChange=${(x) => setSteps(steps.map((y, j) => (j === i ? x : y)))} onMove=${(d) => move(i, d)}
            onRemove=${() => setSteps(steps.filter((_, j) => j !== i))} /></div>`)}
        <${Button} icon="plus" disabled=${steps.length >= 30} onClick=${() => { setSteps([...steps, toForm({ wait_hours: 24, content: { type: 'text', text: '', buttons: [] } })]); setLook(steps.length); }}>Add a step<//>
      </div>
      ${!phone && html`<aside class="bc-side">
        ${cur && cur.kind === 'content' ? html`<${MessagePreview} value=${cur.msg} by="flow" />` : html`<${Callout} icon="workflow" title="A flow">This step starts a flow.<//>`}
        <p class="bc-muted bc-center">Showing step ${Math.min(look, steps.length - 1) + 1}. Click into a step to see it here.</p>
      </aside>`}
    </div>
  <//>`;
}

function People({ seq, open, onClose }) {
  const session = useSession();
  const canEdit = session.can('edit_automations');
  const subs = useApi(`/api/broadcasts/sequences/${seq && seq.id}/subscribers`, { skip: !open || !seq, live: ['broadcasts.sequence.changed'] });
  const [q, setQ] = useState('');
  const found = useApi('/api/inbox/contacts', { params: { q, limit: 6 }, skip: !open || q.trim().length < 2, quiet: true });
  const add = async (p) => {
    try { await api.post(`/api/broadcasts/sequences/${seq.id}/subscribe`, { contact_id: p.id }); toast(`${p.name || 'They'} joined.`); setQ(''); subs.reload(); } catch (_) { /* toast */ }
  };
  const remove = async (p) => {
    try { await api.post(`/api/broadcasts/sequences/${seq.id}/unsubscribe`, { contact_id: p.id }); toast('Taken out.'); subs.reload(); } catch (_) { /* toast */ }
  };
  const items = (subs.data && subs.data.items) || [];
  const steps = (seq && seq.steps) || [];
  return html`<${Drawer} open=${open} onClose=${onClose} title=${seq ? `People in ${seq.name}` : 'People'} width=${520}>
    ${canEdit && html`<div class="bc-addperson">
      <${SearchInput} value=${q} onInput=${setQ} placeholder="Add someone: type a name" />
      ${q.trim().length >= 2 && html`<ul class="bc-found">${((found.data && found.data.items) || []).map((p) => html`<li key=${p.id}>
        <button type="button" class="bc-foundbtn" onClick=${() => add(p)}><${Avatar} name=${p.name || p.username} src=${p.avatar_url} size=${28} /><span>${p.name || p.username || 'Someone'}</span><span class="bc-muted">Add</span></button></li>`)}
        ${found.data && found.data.items.length === 0 && html`<li class="bc-muted">Nobody by that name.</li>`}</ul>`}
    </div>`}
    <${Table} rows=${items} rowKey="id" dense loading=${subs.loading && !subs.data}
      columns=${[
        { key: 'name', label: 'Person', render: (p) => html`<span class="bc-person"><${Avatar} name=${p.name} src=${p.avatar_url} size=${28} />${p.name}</span>` },
        { key: 'status', label: 'Where', render: (p) => (p.status === 'active' ? `Next: step ${Math.min(p.step + 1, steps.length)}${p.next_at ? `, ${relTime(p.next_at)}` : ''}` : p.status === 'done' ? 'Finished' : 'Stopped') },
        ...(canEdit ? [{ key: 'x', label: '', align: 'right', render: (p) => (p.status === 'active' ? html`<${Button} size="sm" variant="ghost" onClick=${() => remove(p)}>Take out<//>` : '') }] : []),
      ]}
      empty=${html`<${EmptyState} icon="users" title="Nobody in it yet">People join from a flow's "Add to sequence" step, from their page, or here.<//>`} />
  <//>`;
}

function SequenceCard({ s, onEdit, onPeople, onChanged }) {
  const session = useSession();
  const canEdit = session.can('edit_automations');
  const st = statusOf(s.status);
  const [busy, setBusy] = useState(false);
  const flip = async (on) => {
    setBusy(true);
    try { await api.patch(`/api/broadcasts/sequences/${s.id}`, { status: on ? 'live' : 'paused' }); toast(on ? 'On. Due steps go out inside the 24 hour window.' : 'Paused. Nobody gets the next step until you turn it back on.'); onChanged(); } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!(await confirm({ title: `Remove ${s.name}?`, body: s.active + s.done + s.stopped > 0 ? 'People have been in it, so it is archived to keep its history.' : 'It is deleted.', confirmLabel: 'Remove', danger: true }))) return;
    try { await api.del(`/api/broadcasts/sequences/${s.id}`); toast('Removed.'); onChanged(); } catch (_) { /* toast */ }
  };
  return html`<${Card} title=${s.name} subtitle=${plural(s.step_count, 'step')}
    action=${(!canEdit || !['live', 'paused'].includes(s.status)) && html`<${Badge} tone=${st.tone} dot>${st.label}<//>`}>
    <ol class="bc-seqlist">${(s.steps || []).slice(0, 4).map((x, i) => html`<li key=${x.id || i}><span class="bc-muted">${waitText(x, i)}</span>
      <span class="bc-clip">${x.content ? ((x.content.text || '').replace(/\{\{first_name\}\}/g, '[first name]').replace(/\{\{candidate\}\}/g, '[candidate]') || 'A picture or card') : 'Starts a flow'}</span></li>`)}
      ${s.steps && s.steps.length > 4 && html`<li class="bc-muted">and ${plural(s.steps.length - 4, 'more step')}</li>`}</ol>
    <div class="bc-seqnums">
      <span><strong>${num(s.active || 0)}</strong> in it now</span>
      <span><strong>${num(s.done || 0)}</strong> finished</span>
      <span><strong>${num(s.sent_7d || 0)}</strong> sent this week</span>
      ${s.skipped_7d > 0 && html`<span><strong>${num(s.skipped_7d)}</strong> skipped this week</span>`}
    </div>
    <div class="bc-actions">
      ${canEdit && html`<${Toggle} checked=${s.status === 'live'} disabled=${busy} onChange=${flip} label=${s.status === 'live' ? 'On' : 'Off'} />`}
      <span class="bc-spacer"></span>
      <${Button} size="sm" icon="users" onClick=${onPeople}>People<//>
      ${canEdit && html`<${Button} size="sm" icon="pencil" onClick=${onEdit}>Edit<//>`}
      ${canEdit && html`<${IconButton} icon="trash-2" label=${`Remove ${s.name}`} onClick=${remove} />`}
    </div>
  <//>`;
}

export default function SequencesPage() {
  useCss('/css/pages/broadcasts.css');
  const session = useSession();
  const canEdit = session.can('edit_automations');
  const phone = usePhone();
  const list = useApi('/api/broadcasts/sequences', { live: ['broadcasts.sequence.changed'] });
  const [edit, setEdit] = useState(null);
  const [open, setOpen] = useState(false);
  const [people, setPeople] = useState(null);
  const items = (list.data && list.data.items) || [];
  const loading = list.loading && !list.data;
  const total = (k) => items.reduce((t, s) => t + (s[k] || 0), 0);
  return html`<${Page} title="Sequences" subtitle="A few messages that follow one another, like a welcome series for new volunteers."
      actions=${canEdit && !phone && html`<${Button} variant="primary" icon="plus" onClick=${() => { setEdit(null); setOpen(true); }}>New sequence<//>`}>
    ${canEdit && phone && html`<${Button} variant="primary" icon="plus" full onClick=${() => { setEdit(null); setOpen(true); }}>New sequence<//>`}
    <${Grid} min=${150} cols=${3}>
      <${Stat} filled size="lg" tone="lavender" icon="repeat" label="People in a sequence right now" value=${num(total('active'))} loading=${loading}
        sub=${`${plural(items.filter((s) => s.status === 'live').length, 'sequence')} on`} style=${{ gridColumn: '1 / -1' }} />
      <${Stat} icon="send" label="Steps sent this week" value=${num(total('sent_7d'))} loading=${loading} />
      <${Stat} icon="clock" label="Skipped this week" value=${num(total('skipped_7d'))} sub="Outside the 24 hour window" loading=${loading} />
      <${Stat} icon="circle-check" label="Finished" value=${num(total('done'))} loading=${loading} />
    <//>
    ${loading ? html`<${Grid} min=${300}><${Skeleton} h=${220} /><${Skeleton} h=${220} /><//>`
      : items.length === 0 ? html`<${EmptyState} icon="repeat" title="No sequences yet"
          action=${canEdit && html`<${Button} variant="primary" icon="plus" onClick=${() => { setEdit(null); setOpen(true); }}>New sequence<//>`}>
          A sequence sends a few messages over days, like a thank you, then a volunteer ask, then an event invite.<//>`
        : html`<${Grid} min=${320} cols=${2}>${items.map((s) => html`<${SequenceCard} key=${s.id} s=${s} onChanged=${() => list.reload()}
            onEdit=${() => { setEdit(s); setOpen(true); }} onPeople=${() => setPeople(s)} />`)}<//>`}
    <${Callout} icon="info" title="How sending works">Every minute, steps that are due go out, but only to people who wrote to the campaign in the last 24 hours (Meta's rule). Anyone outside that window has the step skipped, with the reason kept. Someone who opts out leaves every sequence at once.<//>
    <${SequenceEditor} open=${open} onClose=${() => setOpen(false)} seq=${edit} onSaved=${() => list.reload()} />
    <${People} seq=${people} open=${!!people} onClose=${() => setPeople(null)} />
  <//>`;
}
