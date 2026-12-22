// Schedule, Routines (/schedule/routines): named blocks that happen again and again, like call time every weekday
// 10 to 12 or the Friday finance check. One tap adds a ready-made one; each can be changed, paused, skipped for a day
// or deleted. A routine's checklist becomes that day's to-dos on the Team page.

import { html, useState, useLayoutEffect } from '../../lib/html.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { useSession } from '../../lib/store.js';
import { todayKey } from '../../lib/format.js';
import {
  Page, Button, Sheet, Field, Input, Textarea, Select, DateInput, TimeInput, TonePicker, Toggle, Callout, EmptyState, Skeleton,
  Badge, Stack, Icon, toast, confirm, cx,
} from '../../ui/index.js';
import { LIVE, niceDay, hm, toneStyle, usePeople, useTypes, Meta, minutesOf, hmOf } from './shared.js';
import { RepeatPicker } from './repeat.js';

export default function RoutinesPage() {
  useCss('/css/pages/schedule.css');
  const session = useSession();
  const canEdit = session.can('edit_schedule');
  const r = useApi('/api/schedule/routines', { live: LIVE });
  const [editing, setEditing] = useState(null);
  const items = r.data?.items || [];
  const templates = r.data?.templates || [];
  const have = new Set(items.map((x) => x.template_key).filter(Boolean));

  async function addTemplate(t) {
    const v = await api.post('/api/schedule/routines', { template_key: t.key });
    toast(`Added: ${v.title}. ${v.repeat_text}.`, { tone: 'good', action: { label: 'See it', onClick: () => { location.hash = `#/schedule?view=week&date=${v.next_date || todayKey()}`; } } });
  }

  return html`<${Page} title="Routines" subtitle="Things that happen again and again. They show on the calendar with a repeat mark, and their checklists become that day's to-dos."
      actions=${canEdit ? html`<${Button} variant="primary" icon="plus" onClick=${() => setEditing({})}>Make your own<//>` : null}>
    <div class="sch-routines">
      ${canEdit && templates.length ? html`<section class="sch-tpls" aria-label="Ready-made routines">
          <h2 class="sch-h">Add a ready-made one</h2>
          <div class="sch-tpls__grid">
            ${templates.map((t) => html`<button type="button" class=${cx('sch-tpl', have.has(t.key) && 'is-added')} style=${toneStyle(t.tone)}
                onClick=${() => addTemplate(t)} aria-label=${`Add ${t.title}`}>
              <span class="sch-tpl__title"><span class="sch-dot"></span>${t.title}</span>
              <span class="sch-tpl__when">${t.repeat_text}</span>
              <span class="sch-tpl__add">${have.has(t.key) ? html`<${Icon} name="check" size=${14} /> Added, add another` : html`<${Icon} name="plus" size=${14} /> Add`}</span>
            </button>`)}
          </div>
        </section>` : null}
      <section aria-label="Your routines">
        <h2 class="sch-h">Your routines</h2>
        ${!r.data ? html`<div class="sch-stack"><${Skeleton} h=${90} /><${Skeleton} h=${90} /></div>`
        : !items.length ? html`<${EmptyState} icon="repeat" title="No routines yet">Add a ready-made one above, or make your own.<//>`
        : html`<ul class="sch-rlist">${items.map((x) => html`<li><${RoutineCard} x=${x} onEdit=${() => setEditing(x)} /></li>`)}</ul>`}
      </section>
    </div>
    <${RoutineForm} open=${!!editing} routine=${editing && editing.id ? editing : null} onClose=${() => setEditing(null)} />
  <//>`;
}

function RoutineCard({ x, onEdit }) {
  const [busy, setBusy] = useState(false);
  async function run(fn) { setBusy(true); try { await fn(); } finally { setBusy(false); } }
  const pause = () => run(async () => { await api.patch(`/api/schedule/routines/${x.id}`, { paused: !x.paused }); toast(x.paused ? 'Back on the schedule' : 'Paused. It is off the calendar until you resume it.', { tone: 'good' }); });
  const skip = () => run(async () => {
    const v = await api.post(`/api/schedule/routines/${x.id}/skip-next`, {});
    toast(`Skipped ${niceDay(v.skipped_date)}`, { action: { label: 'Undo', onClick: () => api.post(`/api/schedule/series/${x.id}/unskip?date=${v.skipped_date}`, {}).then(() => toast('Brought back', { tone: 'good' })) } });
  });
  const del = () => run(async () => {
    if (!(await confirm({ title: `Delete “${x.title}”?`, body: 'It comes off the calendar. You can undo this right after.', confirmLabel: 'Delete', danger: true }))) return;
    const v = await api.del(`/api/schedule/routines/${x.id}`);
    toast('Routine deleted', { action: { label: 'Undo', onClick: () => api.post(v.undo, {}).then(() => toast('Routine restored', { tone: 'good' })) } });
  });
  return html`<article class=${cx('sch-rcard', x.paused && 'is-paused')} style=${toneStyle(x.tone)}>
    <div class="sch-rcard__main">
      <h3 class="sch-rcard__title"><span class="sch-dot"></span>${x.title}${x.paused ? html` <${Badge}>Paused<//>` : null}</h3>
      <p class="sch-rcard__when"><${Icon} name="repeat" size=${14} /> ${x.repeat_text}</p>
      <${Meta} class="sch-muted" parts=${[`For ${x.for_name.toLowerCase() === 'everyone' ? 'everyone' : x.for_name}`, !x.paused && x.next_date ? `Next: ${niceDay(x.next_date)}` : null, x.checklist?.length ? `${x.checklist.length} to-dos each time` : null, x.calendar_id ? 'Also in Google Calendar' : null]} />
    </div>
    ${x.can_edit ? html`<div class="sch-rcard__actions">
        <${Button} size="sm" icon="pencil" onClick=${onEdit} disabled=${busy}>Change<//>
        ${!x.paused ? html`<${Button} size="sm" variant="ghost" icon="calendar-x" onClick=${skip} disabled=${busy || !x.next_date}>Skip next<//>` : null}
        <${Button} size="sm" variant="ghost" icon=${x.paused ? 'play' : 'pause'} onClick=${pause} disabled=${busy}>${x.paused ? 'Resume' : 'Pause'}<//>
        <${Button} size="sm" variant="ghost" icon="trash-2" onClick=${del} disabled=${busy} aria-label=${`Delete ${x.title}`}>Delete<//>
      </div>` : null}
  </article>`;
}

function blank() {
  return { title: '', start_date: todayKey(), start_time: '10:00', end_time: '11:00', all_day: false, repeat: { every: 'weekday', interval: 1, days: ['mon', 'tue', 'wed', 'thu', 'fri'], monthly: 'date' },
    type_key: 'other', tone: '', for_kind: 'candidate', for_user_id: '', checklist: '', link_route: '', link_label: '', notes: '', calendar_id: 'hq' };
}
function fromRoutine(x) {
  const st = x.start_time || '10:00';
  return { title: x.title, start_date: x.start_date, start_time: st, end_time: hmOf(minutesOf(st) + (x.minutes || 60)), all_day: x.all_day, repeat: x.repeat,
    type_key: x.type_key, tone: x.tone || '', for_kind: x.for_kind, for_user_id: x.for_user_id || '', checklist: (x.checklist || []).join('\n'),
    link_route: x.link_route || '', link_label: x.link_label || '', notes: x.notes || '', calendar_id: x.calendar_id || 'hq' };
}

const LINKS = [
  { value: '', label: 'No page' },
  { value: '/fundraising/calltime', label: 'Call time' },
  { value: '/team/tasks', label: 'To-dos' },
  { value: '/inbox', label: 'Inbox' },
  { value: '/money', label: 'Money' },
  { value: '/automations/broadcasts', label: 'Broadcasts' },
  { value: '/schedule/day', label: 'Day sheet' },
];

function RoutineForm({ open, routine, onClose }) {
  const types = useTypes();
  const people = usePeople();
  const cals = useApi(open ? '/api/schedule/calendars' : null, { skip: !open, quiet: true });
  const [f, setF] = useState(blank);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => { if (open) { setF(routine ? fromRoutine(routine) : blank()); setErr(null); } }, [open, routine?.id]);
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }));
  const writable = (cals.data?.items || []).filter((c) => c.provider === 'google' && ['owner', 'writer'].includes(c.access));
  async function save() {
    setBusy(true); setErr(null);
    const body = {
      title: f.title, date: f.start_date, all_day: f.all_day, start_time: f.all_day ? null : f.start_time, end_time: f.all_day ? null : f.end_time,
      repeat: f.repeat, type_key: f.type_key, tone: f.tone || null, for_kind: f.for_kind, for_user_id: f.for_kind === 'person' ? f.for_user_id : null,
      checklist: f.checklist.split('\n').map((l) => l.trim()).filter(Boolean), link_route: f.link_route || null,
      link_label: f.link_route ? (LINKS.find((l) => l.value === f.link_route)?.label ? `Open ${LINKS.find((l) => l.value === f.link_route).label.toLowerCase()}` : 'Open') : null,
      notes: f.notes,
    };
    if (!routine) body.calendar_id = f.calendar_id;
    try {
      if (routine) await api.patch(`/api/schedule/routines/${routine.id}`, body, { quiet: true });
      else await api.post('/api/schedule/routines', body, { quiet: true });
      toast(routine ? 'Routine saved' : 'Routine added', { tone: 'good' });
      onClose();
    } catch (e) { setErr(e.message || 'That could not be saved.'); } finally { setBusy(false); }
  }
  const footer = html`<${Stack} row gap=${2}><${Button} variant="primary" onClick=${save} disabled=${busy || !f.title.trim()}>${routine ? 'Save' : 'Add routine'}<//><${Button} variant="ghost" onClick=${onClose}>Cancel<//><//>`;
  return html`<${Sheet} open=${open} onClose=${onClose} size="lg" title=${routine ? 'Change routine' : 'New routine'} footer=${footer}>
    <div class="sch-form">
      ${err ? html`<${Callout} tone="bad" icon="circle-alert">${err}<//>` : null}
      <${Field} label="Name"><${Input} value=${f.title} onInput=${set('title')} placeholder="Call time" maxLength=${200} autofocus /><//>
      <${RepeatPicker} value=${f.repeat} onChange=${set('repeat')} date=${f.start_date} allowNone=${false} />
      <div class="sch-grid3">
        <${Field} label="Starting"><${DateInput} value=${f.start_date} onChange=${set('start_date')} /><//>
        ${f.all_day ? null : html`<${Field} label="From"><${TimeInput} value=${f.start_time} step=${900} onChange=${(v) => setF((s) => ({ ...s, start_time: v, end_time: minutesOf(s.end_time) > minutesOf(v) ? s.end_time : hmOf(minutesOf(v) + 60) }))} /><//>
        <${Field} label="To"><${TimeInput} value=${f.end_time} step=${900} onChange=${set('end_time')} /><//>`}
      </div>
      <${Toggle} checked=${f.all_day} onChange=${set('all_day')} label="All day" />
      <div class="sch-grid2">
        <${Field} label="Who it is for"><${Select} value=${f.for_kind} onChange=${set('for_kind')} options=${[{ value: 'candidate', label: 'The candidate' }, { value: 'everyone', label: 'Everyone' }, { value: 'person', label: 'One person' }]} /><//>
        ${f.for_kind === 'person' ? html`<${Field} label="Which person"><${Select} value=${f.for_user_id} onChange=${set('for_user_id')} placeholder="Pick someone" options=${people.map((p) => ({ value: p.id, label: p.name }))} /><//>`
        : html`<${Field} label="Type"><${Select} value=${f.type_key} onChange=${set('type_key')} options=${types.items.map((x) => ({ value: x.key, label: x.label }))} /><//>`}
      </div>
      <${Field} label="Colour"><${TonePicker} value=${f.tone || types.byKey[f.type_key]?.tone} onChange=${set('tone')} /><//>
      <${Field} label="Checklist" optional hint="One line each. On the day, each line becomes a to-do."><${Textarea} value=${f.checklist} onInput=${set('checklist')} rows=${4} placeholder=${'Open the call sheet\nLog every pledge'} /><//>
      <${Field} label="Page it opens" optional hint="A button on the calendar takes you straight there."><${Select} value=${f.link_route} onChange=${set('link_route')} options=${LINKS} /><//>
      ${!routine && writable.length ? html`<${Field} label="Where it goes"><${Select} value=${f.calendar_id} onChange=${set('calendar_id')}
          options=${[{ value: 'hq', label: 'Only in Campaign HQ' }, ...writable.map((c) => ({ value: c.id, label: `Also in ${c.name}` }))]} /><//>` : null}
      <${Field} label="Notes" optional><${Textarea} value=${f.notes} onInput=${set('notes')} rows=${2} maxLength=${5000} /><//>
    </div>
  <//>`;
}
