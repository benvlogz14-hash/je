// Home's board: your to-dos, announcements, and (for owners, admins and staff) sending a to-do or an announcement
// to the candidate. To-dos are Team's tasks assigned to you, so there is one task list in the app. Everything here
// stays inside Campaign HQ: nothing is emailed or texted.
//
// Only /api/home/* is used, so Home works wherever the home module is mounted.

import { html, useState, useEffect, useMemo } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { date as fmtDate, relTime, time as fmtTime, plural } from '/js/lib/format.js';
import {
  Card, Button, IconButton, Segmented, Chip, Sheet, Field, Input, Textarea, DateInput, TimeInput, Badge, Avatar, Icon,
  EmptyState, Skeleton, toast, confirm, cx,
} from '/js/ui/index.js';

const SENDERS = ['owner', 'admin', 'staff'];
export const canSendFor = (session) => !!(session.user && SENDERS.includes(session.user.role));

const PRIORITY = [{ value: 0, label: 'Normal' }, { value: 1, label: 'High' }, { value: 2, label: 'Urgent' }];

/** The board's data, shared by the banners, the cards and the send button. */
export function useBoard(session) {
  const todos = useApi('/api/home/todos', { live: ['team.task.*'] });
  const anns = useApi('/api/home/announcements', { live: ['home.announcement.*'] });
  const can = canSendFor(session);
  const opts = useApi('/api/home/send/options', { skip: !can, live: ['settings.changed'] });
  return { todos, anns, can, options: can ? opts.data : null };
}

// ------------------------------------------------------------------------------------------------ dates in words

function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** "14:30" as "2:30 PM". */
export function clock(hhmm) {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  if (!Number.isFinite(h)) return '';
  return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export function dueWords(t, today) {
  if (!t.due_date) return null;
  const at = t.due_time ? ` at ${clock(t.due_time)}` : '';
  if (t.overdue) {
    if (t.due_date === today) return { text: `Was due at ${clock(t.due_time)}`, tone: 'bad' };
    const days = Math.round((Date.parse(today) - Date.parse(t.due_date)) / 86400000);
    return { text: days === 1 ? 'Due yesterday' : `${days} days late`, tone: 'bad' };
  }
  if (t.due_date === today) return { text: `Due today${at}`, tone: t.done ? null : 'warn' };
  if (t.due_date === addDays(today, 1)) return { text: `Due tomorrow${at}`, tone: null };
  const days = Math.round((Date.parse(t.due_date) - Date.parse(today)) / 86400000);
  if (days > 0 && days < 7) return { text: `Due ${new Date(t.due_date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })}${at}`, tone: null };
  return { text: `Due ${fmtDate(t.due_date)}${at}`, tone: null };
}

// ------------------------------------------------------------------------------------------------ to-dos

export function TodoCard({ board, big }) {
  const { data, reload } = board.todos;
  const [busy, setBusy] = useState({});
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const items = data ? data.items : null;

  const tick = async (t) => {
    const done = !t.done;
    if (done) setTicked((x) => [...x, t.id]);
    setBusy((b) => ({ ...b, [t.id]: done ? 'done' : 'todo' }));
    try {
      await api.patch(`/api/home/todos/${t.id}`, { done });
      await reload();
    } catch (e) { /* the error toast is shown by api */ }
    setBusy((b) => { const n = { ...b }; delete n[t.id]; return n; });
  };

  const open = data ? data.counts.open : 0;
  const late = data ? data.counts.overdue : 0;
  // The simple view starts with the first few, and keeps the ones ticked just now in place.
  const [ticked, setTicked] = useState([]);
  const few = items ? items.filter((t, i, l) => !t.done && (t.priority >= 2 || l.filter((x) => !x.done).indexOf(t) < 4)).map((t) => t.id) : [];
  const shown = !items || !big || all || items.length <= 5 ? items : items.filter((t) => few.includes(t.id) || ticked.includes(t.id));
  const sub = !data ? 'Loading your list' : open === 0 ? (big ? 'Nothing to do right now' : 'Nothing open. Nice work.')
    : `${plural(open, 'thing')} to do${late ? `, ${late} late` : ''}`;

  return html`<${Card} title="Your to-dos" subtitle=${sub} icon="list-todo" iconTone="butter" class=${cx('home-todo', big && 'is-big')}
      action=${html`<${Button} size="sm" icon="plus" onClick=${() => setAdding(true)}>Add a to-do<//>`}>
    ${!items ? html`<${Skeleton} lines=${3} h=${22} />`
      : items.length === 0 && big ? null
      : items.length === 0 ? html`<${EmptyState} icon="list-todo" title="Your list is clear">
          Add a to-do for yourself, or wait for one from the team.<//>`
      : html`<ul class="home-todos" role="list">
          ${shown.map((t) => {
            const state = busy[t.id];
            const done = state ? state === 'done' : t.done;
            const due = dueWords({ ...t, done, overdue: t.overdue && !done }, data.today);
            return html`<li key=${t.id} class=${cx('home-todo__row', done && 'is-done', t.overdue && !done && 'is-late')}>
              <button type="button" class=${cx('home-tick', done && 'is-done')} aria-pressed=${done}
                aria-label=${done ? `Mark "${t.title}" as not done` : `Mark "${t.title}" as done`} onClick=${() => tick(t)} disabled=${!!state}>
                <${Icon} name="check" size=${16} stroke=${3} />
              </button>
              <div class="home-todo__text">
                <span class="home-todo__title">${t.title}</span>
                <span class="home-todo__meta">
                  ${due && html`<span class=${due.tone ? `is-${due.tone}` : ''}><${Icon} name=${due.tone === 'bad' ? 'circle-alert' : 'calendar'} size=${14} />${due.text}</span>`}
                  ${t.priority > 0 && !done && html`<${Badge} tone=${t.priority === 2 ? 'bad' : 'warn'}>${t.priority === 2 ? 'Urgent' : 'High'}<//>`}
                  ${t.sent_by_other && t.created_by_name && html`<span>From ${t.created_by_name.split(' ')[0]}</span>`}
                </span>
                ${t.notes && !done && html`<span class="home-todo__note">${t.notes}</span>`}
              </div>
            </li>`;
          })}
        </ul>
        ${shown.length < items.length && html`<${Button} full variant="ghost" onClick=${() => setAll(true)}>Show all ${items.length}<//>`}`}
    <${TodoSheet} simple=${big} open=${adding} onClose=${() => setAdding(false)} onSaved=${() => { setAdding(false); setAll(true); reload(); }} />
  <//>`;
}

function emptyEvent() { return { title: '', date: '', start_time: '', end_time: '', location: '' }; }
function emptyTodo() { return { title: '', notes: '', due_date: '', due_time: '', priority: 0 }; }

function TodoFields({ form, set, autofocus, simple }) {
  if (simple) {
    return html`<${Field} label="What needs doing"><${Input} value=${form.title} onInput=${set('title')} maxlength="200" autofocus=${autofocus} /><//>
      <${Field} label="By what day" optional><${DateInput} value=${form.due_date} onChange=${set('due_date')} /><//>`;
  }
  return html`
    <${Field} label="What needs doing"><${Input} value=${form.title} onInput=${set('title')} maxlength="200" autofocus=${autofocus}
      placeholder="Call back the volunteer coordinator" /><//>
    <${Field} label="A note" optional><${Textarea} value=${form.notes} onInput=${set('notes')} rows=${3} autosize maxLength=${4000} /><//>
    <div class="home-form-row">
      <${Field} label="Due" optional><${DateInput} value=${form.due_date} onChange=${set('due_date')} /><//>
      <${Field} label="By what time" optional>
        <${TimeInput} value=${form.due_time} onChange=${set('due_time')} disabled=${!form.due_date} /><//>
    </div>
    <${Field} label="How important">
      <${Segmented} full options=${PRIORITY} value=${form.priority} onChange=${set('priority')} label="How important" /><//>`;
}

function todoBody(form) {
  return {
    title: form.title, notes: form.notes || null, due_date: form.due_date || null,
    due_time: (form.due_date && form.due_time) || null, priority: form.priority,
  };
}

function TodoSheet({ open, onClose, onSaved, simple }) {
  const [form, setForm] = useState(emptyTodo);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) setForm(emptyTodo()); }, [open]);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v ?? '' }));
  const save = async () => {
    if (saving) return;
    if (!form.title.trim()) { toast('Please say what needs doing.', { tone: 'warn' }); return; }
    setSaving(true);
    try {
      await api.post('/api/home/todos', todoBody(form));
      toast('Added to your to-dos', { tone: 'good', icon: 'list-todo' });
      onSaved();
    } catch (e) { /* toast shown */ }
    setSaving(false);
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Add a to-do" subtitle="Only on your own list." size="sm"
      footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${saving} onClick=${save}>Add it<//>`}>
    <form class="home-form" onSubmit=${(e) => { e.preventDefault(); save(); }}><${TodoFields} form=${form} set=${set} autofocus simple=${simple} /></form>
  <//>`;
}

// ------------------------------------------------------------------------------------------------ announcements

function Receipt({ a }) {
  const read = a.recipients.filter((r) => r.read_at);
  if (a.total === 1) {
    const r = a.recipients[0];
    return r.read_at
      ? html`<span class="home-ann__receipt is-read"><${Icon} name="check-check" size=${15} />Read by ${r.name.split(' ')[0]} ${relTime(r.read_at)}</span>`
      : html`<span class="home-ann__receipt"><${Icon} name="check" size=${15} />Not read yet</span>`;
  }
  return html`<span class=${cx('home-ann__receipt', read.length === a.total && 'is-read')}
      title=${a.recipients.map((r) => `${r.name}: ${r.read_at ? 'read' : 'not yet'}`).join('\n')}>
    <${Icon} name=${read.length === a.total ? 'check-check' : 'check'} size=${15} />Read by ${read.length} of ${a.total}
  </span>`;
}

export function AnnouncementsCard({ board, big }) {
  const { data, reload } = board.anns;
  const [view, setView] = useState('inbox');
  const can = data && data.can_send;
  let items = data ? (view === 'sent' ? data.sent : data.items) : null;

  const markRead = async (a) => {
    if (a.read_at) return;
    try { await api.post(`/api/home/announcements/${a.id}/read`); reload(); } catch (e) { /* toast shown */ }
  };
  const withdraw = async (a) => {
    const ok = await confirm({ title: 'Take this announcement back?', body: 'It leaves everyone\'s Home. Lines already under their bell stay.', confirmLabel: 'Take it back', danger: true });
    if (!ok) return;
    try { await api.del(`/api/home/announcements/${a.id}`); toast('Taken back', { tone: 'good' }); reload(); } catch (e) { /* toast */ }
  };

  if (big) {
    // The simple view: only news that is new or from the last two days, and no card without any. Big ones have a banner.
    items = (items || []).filter((a) => (a.read_at ? Date.now() - Date.parse(a.sent_at) < 2 * 86400000 : a.importance !== 'big')).slice(0, 3);
    if (!items.length) return null;
  }

  const sub = !data ? 'Loading' : data.unread ? `${plural(data.unread, 'new one', 'new ones')}` : 'You are all caught up';
  return html`<${Card} title=${big ? 'News from the team' : 'Announcements'} subtitle=${sub} icon="megaphone" iconTone="sky" class=${cx('home-anns', big && 'is-big')}
      action=${can && html`<${Segmented} size="sm" value=${view} onChange=${setView} label="Which announcements"
        options=${[{ value: 'inbox', label: 'To me' }, { value: 'sent', label: 'Sent', count: data.sent.length || undefined }]} />`}>
    ${!items ? html`<${Skeleton} lines=${3} h=${22} />`
      : items.length === 0 ? html`<${EmptyState} icon="megaphone" title=${view === 'sent' ? 'Nothing sent lately' : 'No announcements'}>
          ${view === 'sent' ? 'Use Send to share news with the candidate or the team.' : 'News from the team will show here.'}<//>`
      : html`<ul class="home-anns__list" role="list">
          ${items.map((a) => html`<li key=${a.id} class=${cx('home-ann', view === 'inbox' && !a.read_at && 'is-unread', a.importance === 'big' && 'is-big')}>
            <${Avatar} name=${a.sent_by_name || 'Campaign HQ'} tone=${a.sent_by_tone} size=${32} />
            <div class="home-ann__text">
              <span class="home-ann__head">
                ${view === 'inbox' && !a.read_at && html`<span class="home-ann__dot" aria-label="New"></span>`}
                <strong>${a.headline}</strong>
                ${a.importance === 'big' && html`<${Badge} tone="rose">Big<//>`}
              </span>
              ${a.body && html`<p class="home-ann__body">${a.body}</p>`}
              <span class="home-ann__meta">
                ${view === 'sent' ? html`<span>${a.audience === 'team' ? 'To the team' : a.total === 1 ? `To ${a.recipients[0].name.split(' ')[0]}` : `To ${a.total} people`} · ${relTime(a.sent_at)}</span><${Receipt} a=${a} />`
                  : html`<span>${(a.sent_by_name || 'Someone').split(' ')[0]} · ${relTime(a.sent_at)}</span>`}
              </span>
            </div>
            ${view === 'inbox' && !a.read_at && a.importance !== 'big' && html`<${Button} size="sm" variant=${big ? 'secondary' : 'ghost'} onClick=${() => markRead(a)}>${big ? 'Got it' : 'Mark read'}<//>`}
            ${view === 'sent' && html`<${IconButton} icon="trash" size="sm" label="Take it back" onClick=${() => withdraw(a)} />`}
          </li>`)}
        </ul>`}
  <//>`;
}

/** Big announcements stay at the top of Home until Got it, and the first time one is seen it opens as a sheet. */
export function BigBanners({ board }) {
  const { data, reload } = board.anns;
  const big = (data && data.big) || [];
  const [sheet, setSheet] = useState(null);
  const [busy, setBusy] = useState(null);
  useEffect(() => {
    if (sheet || !big.length) return;
    const fresh = big.find((a) => { try { return !localStorage.getItem(`hq.ann.shown.${a.id}`); } catch { return true; } });
    if (fresh) {
      try { localStorage.setItem(`hq.ann.shown.${fresh.id}`, '1'); } catch { /* private mode */ }
      setSheet(fresh);
    }
  }, [big.map((a) => a.id).join(',')]);

  const gotIt = async (a) => {
    setBusy(a.id);
    try {
      await api.post(`/api/home/announcements/${a.id}/read`);
      if (sheet && sheet.id === a.id) setSheet(null);
      await reload();
    } catch (e) { /* toast */ }
    setBusy(null);
  };

  return html`
    ${big.map((a) => html`<section key=${a.id} class="home-big" data-tone="rose" role="status" aria-label="Big announcement">
      <span class="home-big__icon"><${Icon} name="megaphone" size=${26} /></span>
      <div class="home-big__text">
        <span class="home-big__from">Big announcement from ${(a.sent_by_name || 'the campaign').split(' ')[0]} · ${relTime(a.sent_at)}</span>
        <h2 class="home-big__headline">${a.headline}</h2>
        ${a.body && html`<p class="home-big__body">${a.body}</p>`}
      </div>
      <${Button} variant="primary" size="lg" icon="check" loading=${busy === a.id} onClick=${() => gotIt(a)} class="home-big__ok">Got it<//>
    </section>`)}
    <${Sheet} open=${!!sheet} onClose=${() => setSheet(null)} title="Big announcement" size="md" class="home-bigsheet"
        footer=${sheet && html`<${Button} onClick=${() => setSheet(null)}>Later<//><${Button} variant="primary" icon="check" loading=${busy === sheet.id} onClick=${() => gotIt(sheet)}>Got it<//>`}>
      ${sheet && html`<div class="home-bigsheet__body" data-tone="rose">
        <span class="home-big__icon"><${Icon} name="megaphone" size=${30} /></span>
        <p class="home-big__from">From ${sheet.sent_by_name || 'the campaign'} · ${relTime(sheet.sent_at)}</p>
        <h2 class="home-bigsheet__headline">${sheet.headline}</h2>
        ${sheet.body && html`<p class="home-bigsheet__text">${sheet.body}</p>`}
        <p class="home-muted">It stays at the top of Home until you press Got it.</p>
      </div>`}
    <//>`;
}

// ------------------------------------------------------------------------------------------------ sending

/** "Send to Jacque": a to-do or an announcement. Owners, admins and staff only. */
export function SendButton({ board, size }) {
  const [open, setOpen] = useState(false);
  const o = board.options;
  if (!board.can || !o) return null;
  const who = o.candidate ? o.candidate.first_name : 'the team';
  return html`<${Button} variant="primary" icon="send" size=${size} onClick=${() => setOpen(true)} class="home-send-btn">Send to ${who}<//>
    <${SendSheet} open=${open} onClose=${() => setOpen(false)} board=${board} />`;
}

function SendSheet({ open, onClose, board }) {
  const o = board.options || { people: [] };
  const cand = o.candidate;
  const first = cand ? cand.first_name : 'the candidate';
  const [kind, setKind] = useState('todo');
  const [form, setForm] = useState(emptyTodo);
  const [ev, setEv] = useState(emptyEvent);
  const [ann, setAnn] = useState({ headline: '', body: '', importance: 'normal', audience: 'candidate', people: [] });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setKind('todo');
    setForm(emptyTodo());
    setEv(emptyEvent());
    setAnn({ headline: '', body: '', importance: 'normal', audience: cand ? 'candidate' : 'team', people: [] });
  }, [open]);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v ?? '' }));
  const setE = (k) => (v) => setEv((f) => ({ ...f, [k]: v ?? '' }));
  const setA = (k) => (v) => setAnn((f) => ({ ...f, [k]: v ?? '' }));
  const togglePerson = (id) => setAnn((f) => ({ ...f, people: f.people.includes(id) ? f.people.filter((p) => p !== id) : [...f.people, id] }));

  const send = async () => {
    setSaving(true);
    try {
      if (kind === 'todo') {
        if (!form.title.trim()) { toast('Please say what needs doing.', { tone: 'warn' }); setSaving(false); return; }
        await api.post('/api/home/send/todo', todoBody(form));
        toast(`Sent to ${first}'s to-dos`, { tone: 'good', icon: 'send' });
        board.todos.reload();
      } else if (kind === 'event') {
        if (!ev.title.trim() || !ev.date || !ev.start_time || !ev.end_time) { toast('Please give it a name, a day, a start and an end.', { tone: 'warn' }); setSaving(false); return; }
        await api.post('/api/schedule/events', { ...ev, location: ev.location || null, type_key: 'other', for_user_id: cand.id });
        toast(`Put on ${first}'s calendar`, { tone: 'good', icon: 'calendar-plus' });
      } else {
        if (!ann.headline.trim()) { toast('Please write a headline.', { tone: 'warn' }); setSaving(false); return; }
        if (ann.audience === 'people' && !ann.people.length) { toast('Please pick at least one person.', { tone: 'warn' }); setSaving(false); return; }
        await api.post('/api/home/announcements', { ...ann, body: ann.body || null });
        toast(ann.importance === 'big' ? 'Big announcement sent' : 'Announcement sent', { tone: 'good', icon: 'megaphone' });
        board.anns.reload();
      }
      onClose();
    } catch (e) { /* toast shown */ }
    setSaving(false);
  };

  const audience = [
    ...(cand ? [{ value: 'candidate', label: first }] : []),
    { value: 'team', label: 'Whole team' },
    { value: 'people', label: 'Choose people' },
  ];
  return html`<${Sheet} open=${open} onClose=${onClose} title=${`Send to ${cand ? first : 'the team'}`}
      subtitle="It shows up inside Campaign HQ only. Nothing is emailed or texted." size="md"
      footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" icon="send" loading=${saving} onClick=${send}>
        ${kind === 'todo' ? `Send the to-do` : kind === 'event' ? 'Add to the calendar' : ann.importance === 'big' ? 'Send big announcement' : 'Send announcement'}<//>`}>
    <div class="home-form">
      <${Segmented} full value=${kind} onChange=${setKind} label="What to send"
        options=${[{ value: 'todo', label: 'A to-do', icon: 'list-todo' }, { value: 'ann', label: 'An announcement', icon: 'megaphone' }, ...(cand ? [{ value: 'event', label: 'A calendar event', icon: 'calendar-plus' }] : [])]} />
      ${kind === 'event' ? html`
          <p class="home-muted">It goes on ${first}'s calendar.</p>
          <${Field} label="What is it"><${Input} value=${ev.title} onInput=${setE('title')} maxlength="200" placeholder="Coffee with the teachers" /><//>
          <${Field} label="Day"><${Input} type="date" value=${ev.date} onInput=${setE('date')} /><//>
          <${Field} label="From"><${Input} type="time" value=${ev.start_time} onInput=${setE('start_time')} /><//>
          <${Field} label="To"><${Input} type="time" value=${ev.end_time} onInput=${setE('end_time')} /><//>
          <${Field} label="Where" optional><${Input} value=${ev.location} onInput=${setE('location')} maxlength="200" /><//>`
        : kind === 'todo'
        ? (cand ? html`<p class="home-muted">It goes on ${first}'s to-do list on Home, and under their bell.</p><${TodoFields} form=${form} set=${set} />`
          : html`<p class="home-muted">There is no candidate on the team yet. Invite them on Settings, Team members first.</p>`)
        : html`
          <${Field} label="Headline"><${Input} value=${ann.headline} onInput=${setA('headline')} maxlength="120" placeholder="Debate prep moved to 4 PM" /><//>
          <${Field} label="Message" optional><${Textarea} value=${ann.body} onInput=${setA('body')} rows=${4} autosize maxLength=${2000} /><//>
          <${Field} label="How big" hint=${ann.importance === 'big' ? 'Big ones sit at the top of Home and open on their own until they press Got it.' : 'Normal ones go under the bell and in Announcements.'}>
            <${Segmented} full value=${ann.importance} onChange=${setA('importance')} label="How big"
              options=${[{ value: 'normal', label: 'Normal' }, { value: 'big', label: 'Big', icon: 'megaphone' }]} /><//>
          <${Field} label="Who it is for">
            <${Segmented} full value=${ann.audience} onChange=${setA('audience')} label="Who it is for" options=${audience} /><//>
          ${ann.audience === 'people' && html`<div class="home-people" role="group" aria-label="People">
            ${o.people.map((p) => html`<${Chip} key=${p.id} selected=${ann.people.includes(p.id)} onClick=${() => togglePerson(p.id)}>${p.name}<//>`)}
          </div>`}`}
    </div>
  <//>`;
}
