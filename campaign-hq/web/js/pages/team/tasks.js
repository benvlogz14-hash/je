// Team, Tasks: a list grouped by when things are due, and a board (to do, doing, done) you can drag between.
// ?task=<id> opens one task (bell notices link here).

import { html, useState, useEffect, useMemo, useRef } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { date as fmtDate, dateLong, plural, relTime } from '/js/lib/format.js';
import {
  Page, Grid, Stat, Button, IconButton, Segmented, Chip, SearchInput, Select, Sheet, Field, Input, Textarea, DateInput, TimeInput,
  Avatar, Badge, Icon, Menu, EmptyState, Skeleton, Spacer, toast, confirm, usePhone, cx,
} from '/js/ui/index.js';
import { usePeople, refHref, refLabel, refIcon } from './shared.js';
import { ThreadDrawer } from './thread-panel.js';

const PRIORITY = [
  { value: 0, label: 'Normal' },
  { value: 1, label: 'High' },
  { value: 2, label: 'Urgent' },
];
const STATUS = [
  { value: 'todo', label: 'To do' },
  { value: 'doing', label: 'Doing' },
  { value: 'done', label: 'Done' },
];
const FILTERS = [
  { id: 'open', label: 'Open', params: { status: 'open' } },
  { id: 'mine', label: 'Mine', params: { status: 'open', assignee: 'me' } },
  { id: 'overdue', label: 'Overdue', params: { status: 'open', due: 'overdue' } },
  { id: 'done', label: 'Done', params: { status: 'done', sort: 'updated' } },
  { id: 'all', label: 'Everything', params: { status: 'all' } },
];

function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

function dueText(t, today) {
  if (!t.due_date) return null;
  if (t.status !== 'done' && t.due_date < today) {
    const days = Math.round((Date.parse(today) - Date.parse(t.due_date)) / 86400000);
    return { text: days === 1 ? 'Due yesterday' : `${days} days late`, tone: 'bad' };
  }
  const at = t.due_time ? ` at ${clock(t.due_time)}` : '';
  if (t.due_date === today) return { text: `Due today${at}`, tone: t.status === 'done' ? null : 'warn' };
  if (t.due_date === addDays(today, 1)) return { text: `Due tomorrow${at}`, tone: null };
  return { text: `Due ${fmtDate(t.due_date)}${at}`, tone: null };
}

/** "14:30" as "2:30 PM". */
function clock(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  if (!Number.isFinite(h)) return hhmm;
  return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

function TaskMeta({ t, today, showWho = true }) {
  const due = dueText(t, today);
  const href = refHref(t.ref_type, t.ref_id);
  return html`<span class="team-task__meta">
    ${showWho && html`<span>${t.assignee_name ? html`<${Avatar} name=${t.assignee_name} tone=${t.assignee_tone} size=${20} />${t.assignee_name}` : 'Nobody yet'}</span>`}
    ${due && html`<span class=${due.tone ? `is-${due.tone}` : ''}><${Icon} name="calendar-days" size=${15} />${due.text}</span>`}
    ${t.priority > 0 && html`<${Badge} tone=${t.priority === 2 ? 'bad' : 'warn'}>${t.priority === 2 ? 'Urgent' : 'High'}<//>`}
    ${href && html`<span><${Icon} name=${refIcon(t.ref_type)} size=${15} />${refLabel(t.ref_type)}</span>`}
  </span>`;
}

function CheckButton({ t, onToggle }) {
  const done = t.status === 'done';
  return html`<button type="button" class=${cx('team-check', done && 'is-done')} aria-pressed=${done}
    aria-label=${done ? `Mark "${t.title}" as not done` : `Mark "${t.title}" as done`} onClick=${() => onToggle(t)}>
    ${done && html`<${Icon} name="check" size=${16} stroke=${3} />`}
  </button>`;
}

export default function TasksPage() {
  useCss('/css/pages/team.css');
  const route = useRoute();
  const phone = usePhone();
  const session = useSession();
  const [view, setView] = useState(() => localStorage.getItem('hq.tasks.view') || 'list');
  const [filter, setFilter] = useState('open');
  const [q, setQ] = useState('');
  const [who, setWho] = useState('');
  const [editing, setEditing] = useState(null); // a task, or {} for a new one
  const people = usePeople();
  const team = (people.data && people.data.items) || [];

  const f = FILTERS.find((x) => x.id === filter) || FILTERS[0];
  const params = { ...f.params, q: q.trim() || undefined, sort: view === 'board' ? 'board' : f.params.sort };
  if (who && filter !== 'mine') params.assignee = who;
  if (view === 'board') params.status = filter === 'done' ? 'done' : 'all';
  const tasks = useApi('/api/team/tasks', { params, live: ['team.task.*'] });
  const items = (tasks.data && tasks.data.items) || [];
  const counts = (tasks.data && tasks.data.counts) || {};
  const today = (tasks.data && tasks.data.today) || new Date().toISOString().slice(0, 10);

  useEffect(() => { localStorage.setItem('hq.tasks.view', view); }, [view]);

  // ?task=<id> opens that task.
  useEffect(() => {
    const id = route.query.task;
    if (!id) return;
    api.get(`/api/team/tasks/${encodeURIComponent(id)}`, null, { quiet: true })
      .then((t) => setEditing(t), () => toast('That task was deleted or could not be found.', { tone: 'bad' }));
  }, [route.query.task]);
  const closeSheet = () => { setEditing(null); if (route.query.task) setQuery({ task: null }); };

  const update = async (t, patch, quiet) => {
    const next = await api.patch(`/api/team/tasks/${encodeURIComponent(t.id)}`, patch);
    tasks.reload();
    if (!quiet && patch.status === 'done') toast(`Done: ${t.title}`, { tone: 'good', action: { label: 'Undo', onClick: () => update(t, { status: t.status === 'done' ? 'todo' : t.status }, true) } });
    return next;
  };
  const toggle = (t) => update(t, { status: t.status === 'done' ? 'todo' : 'done' });

  const groups = useMemo(() => {
    if (filter === 'done') return [{ id: 'done', label: 'Done', rows: items }];
    const week = addDays(today, 7);
    const g = [
      { id: 'late', label: 'Overdue', bad: true, rows: [] },
      { id: 'today', label: 'Today', rows: [] },
      { id: 'week', label: 'In the next 7 days', rows: [] },
      { id: 'later', label: 'Later', rows: [] },
      { id: 'none', label: 'No due date', rows: [] },
      { id: 'done', label: 'Done', rows: [] },
    ];
    for (const t of items) {
      if (t.status === 'done') g[5].rows.push(t);
      else if (!t.due_date) g[4].rows.push(t);
      else if (t.due_date < today) g[0].rows.push(t);
      else if (t.due_date === today) g[1].rows.push(t);
      else if (t.due_date <= week) g[2].rows.push(t);
      else g[3].rows.push(t);
    }
    return g.filter((x) => x.rows.length);
  }, [items, today, filter]);

  const newTask = html`<${Button} variant="primary" icon="plus" onClick=${() => setEditing({})}>New task<//>`;
  const loading = tasks.loading && !tasks.data;

  return html`<${Page} title="Tasks" subtitle="Who is doing what, and by when" actions=${newTask} wide>
    <${Grid} min=${phone ? 140 : 200} cols=${3} class="team-tasks__stats">
      <${Stat} filled tone="butter" icon="list-checks" label="Yours to do" value=${loading ? null : counts.mine ?? 0} loading=${loading}
        onClick=${() => setFilter('mine')} sub=${counts.mine ? 'Tap to see them' : 'Nothing waiting on you'} />
      <${Stat} icon="clock" label="Overdue" value=${loading ? null : counts.overdue ?? 0} loading=${loading} onClick=${() => setFilter('overdue')}
        sub=${counts.overdue ? 'Past their due date' : 'All on time'} />
      <${Stat} icon="activity" label="In progress" value=${loading ? null : counts.doing ?? 0} loading=${loading}
        sub=${`${plural(counts.todo || 0, 'task')} waiting to start`} />
    <//>
    <div class="team-tasks__top">
      <div class="team-tasks__filters" role="group" aria-label="Show">
        ${FILTERS.map((x) => html`<${Chip} key=${x.id} selected=${filter === x.id} onClick=${() => setFilter(x.id)}
          count=${x.id === 'mine' ? counts.mine : x.id === 'overdue' ? counts.overdue : undefined}>${x.label}<//>`)}
      </div>
      <div class="team-tasks__tools">
        <${SearchInput} value=${q} onInput=${setQ} placeholder="Search tasks" />
        <${Select} value=${who} onChange=${setWho} aria-label="Whose tasks"
          options=${[{ value: '', label: 'Everyone' }, { value: 'none', label: 'Nobody yet' }, ...team.map((p) => ({ value: p.id, label: p.name }))]} />
        <${Segmented} value=${view} onChange=${setView} label="View"
          options=${[{ value: 'list', label: 'List', icon: 'list' }, { value: 'board', label: 'Board', icon: 'kanban' }]} />
      </div>
    </div>
    ${loading ? html`<div class="team-tasklist" style=${{ padding: 16, display: 'grid', gap: 12 }}>${[0, 1, 2, 3].map((i) => html`<${Skeleton} key=${i} h=${48} />`)}</div>`
      : view === 'board' ? html`<${Board} items=${items} today=${today} onOpen=${setEditing} onMove=${update} onToggle=${toggle} />`
        : groups.length === 0 ? html`<${EmptyState} icon="list-checks" title=${filter === 'mine' ? 'Nothing on your list' : q ? 'No tasks match' : 'No tasks here'}
            action=${html`<${Button} variant="primary" icon="plus" onClick=${() => setEditing({})}>New task<//>`}>
            ${filter === 'overdue' ? 'Everything is on time.' : 'Add a task and give it to someone. They get a notice under the bell.'}<//>`
          : groups.map((g) => html`<section key=${g.id} class="team-group" aria-label=${g.label}>
              <h2 class=${cx('team-group__title', g.bad && 'is-bad')}>${g.label}<span class="team-group__count">${g.rows.length}</span></h2>
              <ul class="team-tasklist" role="list">
                ${g.rows.map((t) => html`<li key=${t.id} class=${cx('team-task', t.status === 'done' && 'is-done')}>
                  <${CheckButton} t=${t} onToggle=${toggle} />
                  <button type="button" class="team-task__open" onClick=${() => setEditing(t)}>
                    <span class="team-task__title">${t.title}</span>
                    <${TaskMeta} t=${t} today=${today} />
                  </button>
                  ${!phone && t.status !== 'done' && html`<${Menu} label="Move" align="end" trigger=${html`<${IconButton} icon="ellipsis" label=${`Options for ${t.title}`} />`}
                    items=${[
                      t.status !== 'doing' && { label: 'Start it (doing)', icon: 'play', onClick: () => update(t, { status: 'doing' }) },
                      { label: 'Give it to me', icon: 'user', onClick: () => update(t, { assignee_id: session.user.id }) },
                      { label: 'Open', icon: 'pencil', onClick: () => setEditing(t) },
                    ].filter(Boolean)} />`}
                </li>`)}
              </ul>
            </section>`)}
    <${TaskSheet} key=${editing ? editing.id || 'new' : 'none'} task=${editing} team=${team.filter((p) => p.role !== 'viewer')} onClose=${closeSheet} onSaved=${() => tasks.reload()} today=${today} />
  <//>`;
}

function Board({ items, today, onOpen, onMove, onToggle }) {
  const [over, setOver] = useState(null);
  const [dragging, setDragging] = useState(null);
  const cols = STATUS.map((s) => ({ ...s, rows: items.filter((t) => t.status === s.value) }));
  const drop = (status, e) => {
    e.preventDefault();
    setOver(null);
    const id = e.dataTransfer.getData('text/plain');
    const t = items.find((x) => x.id === id);
    if (!t) return;
    const col = cols.find((c) => c.value === status);
    const top = col.rows.length ? Math.min(...col.rows.map((r) => r.sort)) - 1 : 0;
    if (t.status !== status) onMove(t, { status, sort: top });
  };
  return html`<div class="team-board">
    ${cols.map((c) => html`<section key=${c.value} class=${cx('team-col', over === c.value && 'is-over')} aria-label=${c.label}
      onDragOver=${(e) => { e.preventDefault(); setOver(c.value); }} onDragLeave=${() => setOver((o) => (o === c.value ? null : o))}
      onDrop=${(e) => drop(c.value, e)}>
      <div class="team-col__head"><h2 class="team-col__title">${c.label}</h2><${Badge}>${c.rows.length}<//></div>
      ${c.rows.length === 0 ? html`<p class="team-col__empty">${c.value === 'done' ? 'Finished tasks land here.' : 'Drag a task here.'}</p>`
        : html`<ul class="team-col__list" role="list">${c.rows.map((t) => html`<li key=${t.id} class=${cx('team-card', dragging === t.id && 'is-dragging')} draggable="true"
            onDragStart=${(e) => { e.dataTransfer.setData('text/plain', t.id); e.dataTransfer.effectAllowed = 'move'; setDragging(t.id); }}
            onDragEnd=${() => setDragging(null)}>
            <div class="team-card__row">
              <${CheckButton} t=${t} onToggle=${onToggle} />
              <button type="button" class="team-card__title" onClick=${() => onOpen(t)}>${t.title}</button>
              <${Menu} label="Move" align="end" trigger=${html`<${IconButton} icon="ellipsis" size="sm" label=${`Move ${t.title}`} />`}
                items=${STATUS.filter((s) => s.value !== t.status).map((s) => ({ label: `Move to ${s.label.toLowerCase()}`, onClick: () => onMove(t, { status: s.value }) }))} />
            </div>
            <div class="team-card__foot"><${TaskMeta} t=${t} today=${today} showWho=${false} />
              ${t.assignee_name && html`<${Avatar} name=${t.assignee_name} tone=${t.assignee_tone} size=${26} />`}</div>
          </li>`)}</ul>`}
    </section>`)}
  </div>`;
}

function TaskSheet({ task, team, onClose, onSaved, today }) {
  const open = !!task;
  const isNew = open && !task.id;
  const formOf = (t) => (t ? {
    title: t.title || '', notes: t.notes || '', assignee_id: t.assignee_id || '', due_date: t.due_date || '', due_time: t.due_time || '',
    priority: t.priority || 0, status: t.status || 'todo',
  } : {});
  const [form, setForm] = useState(() => formOf(task));
  const [busy, setBusy] = useState(false);
  const [discuss, setDiscuss] = useState(false);
  // The sheet is keyed by the task (see the parent), so the form starts filled in on the first draw and typing right
  // away is never wiped. A live change to the same task refreshes it.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (task) setForm(formOf(task));
  }, [task && task.updated_at]);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const save = async () => {
    if (!form.title.trim()) { toast('Please give the task a name.', { tone: 'bad' }); return; }
    setBusy(true);
    const body = { ...form, assignee_id: form.assignee_id || null, due_date: form.due_date || null,
      due_time: (form.due_date && form.due_time) || null, notes: form.notes || null };
    try {
      if (isNew) await api.post('/api/team/tasks', body);
      else await api.patch(`/api/team/tasks/${encodeURIComponent(task.id)}`, body);
      toast(isNew ? 'Task added' : 'Saved', { tone: 'good' });
      onSaved(); onClose();
    } catch { /* the toast explained */ } finally { setBusy(false); }
  };
  const remove = async () => {
    const ok = await confirm({ title: 'Delete this task?', body: `"${task.title}" will be gone for everyone.`, confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    await api.del(`/api/team/tasks/${encodeURIComponent(task.id)}`);
    toast('Task deleted');
    onSaved(); onClose();
  };
  const href = task && refHref(task.ref_type, task.ref_id);
  const footer = html`<div class="team-sheet-foot">
    ${!isNew && html`<${Button} variant="ghost" icon="trash-2" onClick=${remove}>Delete<//>`}
    ${!isNew && html`<${Button} variant="ghost" icon="message-circle" onClick=${() => setDiscuss(true)}>Discuss<//>`}
    <${Spacer} />
    <${Button} onClick=${onClose}>Cancel<//>
    <${Button} variant="primary" loading=${busy} onClick=${save}>${isNew ? 'Add task' : 'Save'}<//>
  </div>`;
  return html`<${Sheet} open=${open} onClose=${onClose} title=${isNew ? 'New task' : 'Task'}
      subtitle=${!isNew && task ? `Added by ${task.created_by_name || 'someone'} ${relTime(task.created_at)}${task.done_at ? `, done ${relTime(task.done_at)}` : ''}` : null}
      footer=${footer} size="md">
    ${open && html`<form class="team-sheet-grid" onSubmit=${(e) => { e.preventDefault(); save(); }}>
      <${Field} label="What needs doing" class="is-wide"><${Input} value=${form.title} onInput=${set('title')} autofocus=${isNew} maxLength="200" placeholder="Order yard signs" /><//>
      <${Field} label="Who is doing it"><${Select} value=${form.assignee_id} onChange=${set('assignee_id')}
        options=${[{ value: '', label: 'Nobody yet' }, ...team.map((p) => ({ value: p.id, label: p.name }))]} /><//>
      <${Field} label="Due" optional hint=${form.due_date ? dateLong(form.due_date) : null}>
        <${DateInput} value=${form.due_date} onChange=${set('due_date')} /><//>
      ${form.due_date && html`<${Field} label="By what time" optional><${TimeInput} value=${form.due_time} onChange=${set('due_time')} /><//>`}
      <${Field} label="How important" class="is-wide"><${Segmented} full value=${form.priority} onChange=${set('priority')} options=${PRIORITY} /><//>
      <${Field} label="Where it stands" class="is-wide"><${Segmented} full value=${form.status} onChange=${set('status')} options=${STATUS} /><//>
      <${Field} label="Notes" optional class="is-wide"><${Textarea} value=${form.notes} onInput=${set('notes')} rows=${4} maxLength=${4000} placeholder="Anything that helps" /><//>
      ${href && html`<div class="team-ref is-wide">
        <${Icon} name=${refIcon(task.ref_type)} size=${20} />
        <div class="team-ref__text"><div class="team-ref__label">This task is about a ${refLabel(task.ref_type).toLowerCase()}</div></div>
        <${Button} size="sm" href=${href} icon="external-link">Open it<//>
      </div>`}
      <button type="submit" class="team-sr" tabindex="-1" aria-hidden="true">Save</button>
    </form>`}
    ${task && task.id && html`<${ThreadDrawer} open=${discuss} onClose=${() => setDiscuss(false)} type="task" id=${task.id} title=${task.title} href=${`/team/tasks?task=${task.id}`} />`}
  <//>`;
}
