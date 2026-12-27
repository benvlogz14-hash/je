// Schedule, Calendar (/schedule): Today, Day, Week, Month and Agenda. Click or drag on empty time to add, drag an
// event to move it, drag its bottom edge to change its length, click it for its briefing. Quick add by typing.
// The candidate's simple view is a plain list instead (simple.js).
// Query: ?view=today|day|week|month|agenda&date=YYYY-MM-DD&event=<id>

import { html, useState, useEffect, useMemo, useRef } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery, navigate } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { todayKey, relTime, getTimeZone } from '/js/lib/format.js';
import {
  Page, Button, IconButton, Segmented, Select, SearchInput, Banner, EmptyState, Skeleton, Icon, Badge, Callout, Chip, Sheet, Field, Input,
  TimeInput, TonePicker, Stack, usePhone, cx, toast,
} from '/js/ui/index.js';
import { SimpleCalendar, Block, What } from './simple.js';
import { CalendarLine } from './connect.js';
import { askScope, AddToSchedule } from './repeat.js';
import {
  LIVE, addDays, weekStart, monthStart, addMonths, dayName, monthName, dayNum, niceDay, hm, hmOf, minutesOf, whenText, leaveText,
  toneStyle, mins, useTypes, usePeople, EventSheet, EventForm, QuickAdd, EventChip, StatusBadge, Warnings, BRIEF_FIELDS, Meta, endDay, isOvernight, movedEnd,
} from './shared.js';

const STAFF_HOUR = 48; // how tall an hour is, in px (the candidate's is taller: her blocks carry larger words)
const BIG_HOUR = 68;
const SNAP = 15;

function rangeFor(view, date) {
  if (view === 'day' || view === 'today') return [date, date];
  if (view === 'week') { const s = weekStart(date); return [s, addDays(s, 6)]; }
  if (view === 'month') { const s = weekStart(monthStart(date)); return [s, addDays(s, 41)]; }
  return [date, addDays(date, 30)];
}

function title(view, date, from, to, phone) {
  if (view === 'today') return niceDay(date);
  if (view === 'day') return phone ? `${dayName(date, true)}, ${monthName(date, true)} ${dayNum(date)}` : `${dayName(date)}, ${monthName(date)} ${dayNum(date)}`;
  if (view === 'month') return `${monthName(date)} ${date.slice(0, 4)}`;
  if (view === 'agenda') return `From ${niceDay(from)}`;
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  return sameMonth ? `${monthName(from)} ${dayNum(from)} to ${dayNum(to)}` : `${monthName(from, true)} ${dayNum(from)} to ${monthName(to, true)} ${dayNum(to)}`;
}

/** The candidate's simple view gets one plain list (simple.js), and from there a large calendar without the filters and
 *  the panels; everyone else the full calendar. */
export default function CalendarPage() {
  const session = useSession();
  const view = (useRoute().query || {}).view;
  if (session.user?.role !== 'candidate' || !session.simple) return html`<${FullCalendar} />`;
  return ['day', 'week', 'month'].includes(view) ? html`<${BigCalendar} view=${view} />` : html`<${SimpleCalendar} />`;
}

/** Days, weeks and months for the candidate: click an empty spot to add, drag to move, click one to read or change it. */
function BigCalendar({ view }) {
  useCss('/css/pages/schedule.css');
  useCss('/css/pages/schedule-simple.css');
  const session = useSession();
  const phone = usePhone();
  const q = useRoute().query || {};
  const date = /^\d{4}-\d{2}-\d{2}$/.test(q.date || '') ? q.date : todayKey();
  const [from, to] = rangeFor(view, date);
  const [adding, setAdding] = useState(null);
  const canEdit = session.can('edit_schedule');
  const r = useApi('/api/schedule/events', { params: { from, to }, live: LIVE });
  const items = (r.data?.items || []).filter((e) => !e.deleted_at);
  const go = (patch) => setQuery({ event: undefined, ...patch });
  const step = (n) => go({ date: view === 'month' ? addMonths(monthStart(date), n) : addDays(date, view === 'week' ? 7 * n : n) });
  const open = (e) => setQuery({ event: e.id });
  const what = { day: 'day', week: 'week', month: 'month' }[view];
  const views = [{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }];
  return html`<${Page} title="Calendar" wide>
    <div class="sch-cal sch-cal--big">
      <${CalendarLine} onAdd=${canEdit && (() => setAdding(view === 'day' ? { date } : {}))} back=${() => setQuery({ view: undefined, date: undefined, event: undefined }, { replace: false })} />
      <div class="sch-toolbar">
        <div class="sch-toolbar__nav">
          <${Button} size="lg" icon="chevron-left" aria-label=${`Earlier ${what}`} onClick=${() => step(-1)}>${phone ? '' : 'Earlier'}<//>
          <${Button} size="lg" onClick=${() => go({ date: todayKey() })}>Today<//>
          <${Button} size="lg" icon="chevron-right" aria-label=${`Later ${what}`} onClick=${() => step(1)}>${phone ? '' : 'Later'}<//>
          <h2 class="sch-toolbar__title">${title(view, date, from, to, phone)}</h2>
        </div>
        <${Segmented} label="What to show" value=${view} onChange=${(v) => go({ view: v })} options=${phone ? views.filter((v) => v.value !== 'week') : views} />
      </div>
      ${canEdit && html`<p class="sch-bighint">Click an empty spot to add something there. Click something to read or change it.</p>`}
      ${!r.data && r.error ? html`<${EmptyState} icon="circle-alert" title="Your calendar did not load" action=${html`<${Button} variant="primary" onClick=${r.reload}>Try again<//>`}>It is still safe. This is usually the internet connection.<//>`
      : !r.data ? html`<${Skeleton} h=${420} />`
      : view === 'month' ? html`<${MonthView} date=${date} from=${from} items=${items} onOpen=${open} canEdit=${canEdit} onAdd=${(d) => setAdding({ date: d })} onDay=${(d) => go({ view: 'day', date: d })} conflicts=${NONE} />`
      : html`<${TimeGrid} days=${view === 'day' ? [date] : Array.from({ length: 7 }, (_, i) => addDays(from, i))} items=${items} onOpen=${open} hour=${BIG_HOUR} canEdit=${canEdit} onAdd=${setAdding} conflicts=${NONE} onDay=${(d) => go({ view: 'day', date: d })} />`}
    </div>
    <${What} id=${q.event || null} onClose=${() => setQuery({ event: undefined })} />
    ${adding && html`<${Block} at=${adding} onClose=${() => setAdding(null)} onSaved=${(e) => { if (e.start_date < from || e.start_date > to) go({ date: e.start_date }); }} />`}
  <//>`;
}
const NONE = new Set();

function FullCalendar() {
  useCss('/css/pages/schedule.css');
  const session = useSession();
  const phone = usePhone();
  const route = useRoute();
  const q = route.query || {};
  const view = q.view || (phone ? 'day' : 'week');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(q.date || '') ? q.date : todayKey();
  const [from, to] = rangeFor(view, date);
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(null);
  const [editing, setEditing] = useState(null);
  const [quick, setQuick] = useState(null);
  const canEdit = session.can('edit_schedule');
  // ?new=1 opens the form for a new event (Home's shortcuts).
  useEffect(() => { if (q.new && canEdit) { setAdding({ date }); setQuery({ new: null }, { replace: true }); } }, [q.new]);
  const types = useTypes();
  const people = usePeople();
  // Filters, remembered on this device.
  const [who, setWho] = useStored('hq.sch.who', '');
  const [showRoutines, setShowRoutines] = useStored('hq.sch.routines', true);
  const [showBroadcasts, setShowBroadcasts] = useStored('hq.sch.broadcasts', true);
  const [cal, setCal] = useState('');
  const [todosOpen, setTodosOpen] = useStored('hq.sch.todos', true);
  const cals = useApi('/api/schedule/calendars', { quiet: true });
  const calOpts = (cals.data?.items || []).filter((c) => c.provider === 'google' || c.provider === 'ical');
  const g = useApi('/api/schedule/google', { live: LIVE, quiet: true });

  const params = view === 'today' ? null : { from, to, type: type || undefined, q: search.trim() || undefined, calendar: cal || undefined };
  const list = useApi(view === 'today' ? null : '/api/schedule/events', { params, live: LIVE, skip: view === 'today' });
  const openId = q.event || null;
  const open = (e) => setQuery({ event: e.id });
  const go = (patch) => setQuery({ event: undefined, ...patch });
  const step = (n) => {
    if (view === 'month') return go({ date: addMonths(monthStart(date), n) });
    if (view === 'week') return go({ date: addDays(date, 7 * n) });
    if (view === 'agenda') return go({ date: addDays(date, 30 * n) });
    return go({ date: addDays(date, n), view: view === 'today' ? 'day' : view });
  };

  const items = (list.data?.items || []).filter((e) => (showRoutines || e.kind !== 'routine') && (!who || e.for_user_id === who || (!e.for_user_id && who === 'campaign')));
  const broadcasts = showBroadcasts ? (list.data?.broadcasts || []).map(bcast) : [];
  const grid = view === 'week' || view === 'day';
  const showTodos = grid && canEdit && !phone && todosOpen;
  const warnings = list.data?.warnings || [];
  const bad = warnings.filter((w) => w.level === 'bad');
  const conflictIds = new Set(bad.map((w) => w.event_id));

  const views = [
    { value: 'today', label: 'Today' },
    { value: 'day', label: 'Day' },
    { value: 'week', label: 'Week' },
    { value: 'month', label: 'Month' },
    { value: 'agenda', label: 'Agenda' },
  ];

  const gs = g.data;
  const syncLine = gs?.connected
    ? html`<span class="sch-sync"><${Icon} name="cloud-check" size=${14} /> In step with Google Calendar${gs.last_sync_at ? html`. Last checked <time>${relTime(gs.last_sync_at)}</time>` : ''}.</span>`
    : null;

  const actions = html`${canEdit ? html`<${Button} variant="primary" icon="plus" onClick=${() => setAdding({ date: view === 'today' ? todayKey() : date })}>Add<//>` : null}`;

  return html`<${Page} title="Calendar" subtitle=${syncLine} actions=${actions} wide>
    <div class="sch-cal">
      ${gs && gs.status === 'needs_reconnect' ? html`<${Banner} tone="bad" icon="calendar-x" title="Google Calendar is disconnected"
          action=${session.can('manage_connections') ? html`<${Button} size="sm" href="/settings/connections/google">Reconnect<//>` : null}>
          ${gs.error || 'Changes here are not reaching Google Calendar.'}<//>` : null}
      ${canEdit ? html`<${QuickAdd} onAdded=${(e, silent) => { if (!silent) open(e); }} />` : null}
      <div class="sch-toolbar">
        <div class="sch-toolbar__nav">
          <${IconButton} icon="chevron-left" label="Earlier" onClick=${() => step(-1)} />
          <${Button} size="sm" onClick=${() => go({ date: todayKey() })}>Today<//>
          <${IconButton} icon="chevron-right" label="Later" onClick=${() => step(1)} />
          <h2 class="sch-toolbar__title">${title(view, date, from, to, phone)}</h2>
        </div>
        <${Segmented} label="View" size="sm" value=${view} onChange=${(v) => go({ view: v })} options=${phone ? views.filter((v) => v.value !== 'week') : views} />
      </div>
      ${view !== 'today' ? html`<div class="sch-filters">
          <${Select} aria-label="Type" value=${type} onChange=${setType} options=${[{ value: '', label: 'Every type' }, ...types.items.map((t) => ({ value: t.key, label: t.label }))]} />
          <${Select} aria-label="Whose schedule" value=${who} onChange=${setWho} options=${[{ value: '', label: 'Everyone' }, { value: 'campaign', label: 'The campaign' }, ...people.map((p) => ({ value: p.id, label: p.name }))]} />
          ${calOpts.length ? html`<${Select} aria-label="Calendar" value=${cal} onChange=${setCal} options=${[{ value: '', label: 'Every calendar' }, { value: 'hq', label: 'Only in Campaign HQ' }, ...calOpts.map((c) => ({ value: c.id, label: c.name }))]} />` : null}
          <${SearchInput} value=${search} onInput=${setSearch} placeholder="Search events" aria-label="Search events" />
          <${Chip} icon="repeat" selected=${showRoutines} onClick=${() => setShowRoutines(!showRoutines)}>Routines<//>
          ${session.can('view_inbox') ? html`<${Chip} icon="megaphone" selected=${showBroadcasts} onClick=${() => setShowBroadcasts(!showBroadcasts)}>Broadcasts<//>` : null}
          ${grid && canEdit && !phone ? html`<${Chip} icon="list-todo" selected=${todosOpen} onClick=${() => setTodosOpen(!todosOpen)}>To-dos<//>` : null}
          ${conflictIds.size ? html`<${Badge} tone="bad" dot>${conflictIds.size} events overlap<//>` : null}
        </div>` : null}
      ${view !== 'today' ? html`<${LongDays} items=${list.data?.day_warnings || []} />` : null}
      ${view === 'today' ? html`<${TodayView} onOpen=${open} canEdit=${canEdit} onAdd=${() => setAdding({ date: todayKey() })} />`
      : !list.data ? html`<div class="sch-skel"><${Skeleton} h=${48} /><${Skeleton} h=${360} /></div>`
      : view === 'month' ? html`<${MonthView} date=${date} from=${from} items=${items} broadcasts=${broadcasts} onOpen=${open} canEdit=${canEdit}
          onAdd=${(d) => setAdding({ date: d })} onDay=${(d) => go({ view: 'day', date: d })} conflicts=${conflictIds} />`
      : view === 'agenda' ? html`<${AgendaView} from=${from} to=${to} items=${items} onOpen=${open} warnings=${warnings} canEdit=${canEdit} onAdd=${() => setAdding({ date })} />`
      : html`<div class=${cx('sch-withside', showTodos && 'has-side')}>
          <${TimeGrid} days=${view === 'day' ? [date] : Array.from({ length: 7 }, (_, i) => addDays(from, i))} items=${items} broadcasts=${broadcasts}
            onOpen=${open} canEdit=${canEdit} onAdd=${setAdding} conflicts=${conflictIds} onDay=${(d) => go({ view: 'day', date: d })} onQuick=${setQuick} />
          ${showTodos ? html`<${TodoSide} />` : null}
        </div>`}
      ${grid && canEdit && phone ? html`<${TodoSide} phone />` : null}
    </div>
    <${QuickEdit} e=${quick} onClose=${() => setQuick(null)} onMore=${(e) => { setQuick(null); open(e); }} />
    <${EventSheet} id=${openId} onClose=${() => setQuery({ event: undefined })} onEdit=${(e) => { setEditing(e); }} />
    <${EventForm} open=${!!adding} initial=${adding || undefined} onClose=${() => setAdding(null)} onSaved=${(e) => open(e)} />
    <${EventForm} open=${!!editing} event=${editing || undefined} onClose=${() => setEditing(null)} />
  <//>`;
}

/** Days over 12 hours. One or two are written out; more are one line, so they never push the calendar off the screen. */
function LongDays({ items }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const many = items.length > 2;
  return html`<div class="sch-warns">
    ${many ? html`<div class="sch-warn" role="status"><${Icon} name="clock-alert" size=${16} />
        <span>${items.length} days here are longer than 12 hours, counting drive time.</span>
        <${Button} size="sm" variant="ghost" aria-expanded=${open} onClick=${() => setOpen(!open)}>${open ? 'Hide' : 'Show them'}<//></div>` : null}
    ${!many || open ? items.map((w) => html`<div class="sch-warn" role="status"><${Icon} name="clock-alert" size=${16} /><span>${w}</span></div>`) : null}
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Today: big and plain, with when to leave and what to know

function TodayView({ onOpen, canEdit, onAdd }) {
  const r = useApi('/api/schedule/today', { live: LIVE });
  const d = r.data;
  if (!d) return html`<div class="sch-skel"><${Skeleton} h=${180} /><${Skeleton} h=${80} /><${Skeleton} h=${80} /></div>`;
  const next = d.next;
  const timed = d.items.filter((e) => !e.all_day);
  const allDay = d.items.filter((e) => e.all_day);
  if (!d.items.length) {
    return html`<${EmptyState} icon="sun" title="Nothing on the schedule today"
      action=${canEdit ? html`<${Button} variant="primary" icon="plus" onClick=${onAdd}>Add something<//>` : null}>Enjoy the time, or use it for call time.<//>`;
  }
  return html`<div class="sch-today">
    ${next ? html`<button type="button" class="sch-next" style=${toneStyle(next.tone)} onClick=${() => onOpen(next)}>
        <span class="sch-next__label">${new Date(next.start_at) <= new Date() ? 'Now' : 'Next'}</span>
        <span class="sch-next__title">${next.title}</span>
        <span class="sch-next__time">${hm(next.start_time)} to ${hm(next.end_time)}</span>
        ${next.leave_by ? html`<span class="sch-next__leave"><${Icon} name="car" size=${22} /> Leave by ${leaveText(next)}</span>` : null}
        ${next.location ? html`<span class="sch-next__place"><${Icon} name="map-pin" size=${18} /> ${next.location}</span>` : null}
        ${next.briefing?.purpose ? html`<span class="sch-next__why">${next.briefing.purpose}</span>` : null}
        <span class="sch-next__more">Read the briefing <${Icon} name="chevron-right" size=${18} /></span>
      </button>` : null}
    ${allDay.length ? html`<div class="sch-today__allday">${allDay.map((e) => html`<${EventChip} e=${e} onOpen=${onOpen} />`)}</div>` : null}
    ${!next && timed.length ? html`<p class="sch-today__done"><${Icon} name="circle-check" size=${18} /> That is everything on the schedule for today.</p>` : null}
    <ol class="sch-today__list">
      ${timed.map((e) => html`<li><button type="button" class=${cx('sch-trow', new Date(e.end_at) < new Date() && 'is-past')} style=${toneStyle(e.tone)} onClick=${() => onOpen(e)}>
          <span class="sch-trow__time">${e.start_date < d.date ? `Until ${hm(e.end_time)}` : hm(e.start_time)}</span>
          <span class="sch-trow__body"><b>${e.status === 'tentative' ? 'Hold: ' : ''}${e.title}</b>
            <${Meta} parts=${[e.location, e.leave_by && e.start_date >= d.date ? `Leave by ${leaveText(e)}` : null]} /></span>
          <${Icon} name="chevron-right" size=${18} />
        </button></li>`)}
    </ol>
    <div class="sch-today__foot"><${Button} icon="printer" href=${`/schedule/day?date=${d.date}`}>Today's day sheet<//></div>
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Day and week: the time grid

/** The part of a timed event that falls on `day`, in minutes: one that runs past midnight is drawn on each of its days.
 *  Null when it has no part there (ending at midnight leaves nothing on the next day). */
function onDate(e, day) {
  if (day < e.start_date || day > e.end_date) return null;
  const first = day === e.start_date;
  const s = first ? minutesOf(e.start_time) : 0;
  const end = day === e.end_date ? minutesOf(e.end_time) || (e.end_date === e.start_date ? 24 * 60 : 0) : 24 * 60;
  if (!first && !end) return null;
  return { e, s, en: Math.max(end, s + SNAP), first, last: day === e.end_date || (day === addDays(e.end_date, -1) && !minutesOf(e.end_time)) };
}

function layout(parts) {
  // Side by side when they overlap: greedy columns inside each cluster.
  const evs = parts.sort((a, b) => a.s - b.s || b.en - a.en);
  const out = [];
  let cluster = [], cols = [], end = -1;
  const flush = () => { for (const c of cluster) c.n = cols.length; out.push(...cluster); cluster = []; cols = []; };
  for (const x of evs) {
    if (x.s >= end && cluster.length) flush();
    let i = cols.findIndex((c) => c <= x.s);
    if (i < 0) { i = cols.length; cols.push(0); }
    cols[i] = x.en; x.col = i; cluster.push(x); end = Math.max(end, x.en);
  }
  if (cluster.length) flush();
  return out;
}

function TimeGrid({ days, items, broadcasts = [], onOpen, canEdit, onAdd, conflicts, onDay, onQuick, hour: HOUR = STAFF_HOUR }) {
  const [dropAt, setDropAt] = useState(null);
  const scroller = useRef(null);
  const cols = useRef(null);
  const [drag, setDrag] = useState(null);
  const today = todayKey();
  const [now, setNow] = useState(() => nowMinutes());
  const placed = useRef({ key: null, top: 0 });
  useEffect(() => { const t = setInterval(() => setNow(nowMinutes()), 60000); return () => clearInterval(t); }, []);
  useEffect(() => {
    // Open on the working day: an hour and a half before now during the day, else 7 AM (or the first event, if earlier),
    // so a page opened at night does not land on empty small hours.
    if (!scroller.current) return;
    const starts = items.filter((e) => e.start_time && !e.all_day).map((e) => minutesOf(e.start_time));
    const first = starts.length ? Math.min(...starts) : 7 * 60;
    const daytime = now >= 7 * 60 && now <= 22 * 60;
    const at = days.includes(today) && daytime ? now - 90 : Math.min(7 * 60, first - 30);
    const el = scroller.current;
    const key = days[0];
    // When events arrive after the first draw, move again only if nobody has scrolled since.
    if (placed.current.key === key && Math.abs(el.scrollTop - placed.current.top) > 2) return;
    el.scrollTop = Math.max(0, (at * HOUR) / 60);
    placed.current = { key, top: el.scrollTop };
  }, [days[0], items.length > 0]);

  const allDay = items.filter((e) => e.all_day || (e.end_date !== e.start_date && !e.start_time));
  const timed = items.filter((e) => !allDay.includes(e));

  function minuteAt(clientY) {
    const rect = cols.current.getBoundingClientRect();
    const m = ((clientY - rect.top) / HOUR) * 60;
    return Math.max(0, Math.min(24 * 60, Math.round(m / SNAP) * SNAP));
  }
  function dayAt(clientX) {
    const rect = cols.current.getBoundingClientRect();
    const i = Math.floor(((clientX - rect.left) / rect.width) * days.length);
    return Math.max(0, Math.min(days.length - 1, i));
  }

  function downEmpty(ev, di) {
    if (!canEdit || ev.button !== 0 || ev.target !== ev.currentTarget) return;
    ev.preventDefault();
    const m = minuteAt(ev.clientY);
    ev.currentTarget.setPointerCapture(ev.pointerId);
    setDrag({ kind: 'new', day: di, a: m, b: m + SNAP * 4, moved: false, x0: ev.clientX, y0: ev.clientY });
  }
  function downEvent(ev, e, kind, di) {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    if (!e.can_edit) { if (kind === 'move') setDrag({ kind: 'click', e }); return; }
    ev.preventDefault();
    ev.currentTarget.setPointerCapture(ev.pointerId);
    setDrag({ kind, e, di, x0: ev.clientX, y0: ev.clientY, dm: 0, dd: 0, moved: false, startM: minutesOf(e.start_time), endM: minutesOf(e.end_time) || 24 * 60 });
  }
  function move(ev) {
    if (!drag) return;
    const moved = drag.moved || Math.abs(ev.clientX - (drag.x0 || 0)) > 4 || Math.abs(ev.clientY - (drag.y0 || 0)) > 4;
    if (drag.kind === 'new') {
      const m = minuteAt(ev.clientY);
      setDrag({ ...drag, b: Math.max(m, drag.a + SNAP), moved });
    } else if (drag.kind === 'move' || drag.kind === 'resize') {
      const dm = Math.round((((ev.clientY - drag.y0) / HOUR) * 60) / SNAP) * SNAP;
      const dd = drag.kind === 'move' ? dayAt(ev.clientX) - drag.di : 0;
      setDrag({ ...drag, dm, dd, moved });
    }
  }
  async function up() {
    const d = drag;
    setDrag(null);
    if (!d) return;
    if (d.kind === 'click') return onOpen(d.e);
    if (d.kind === 'new') {
      const a = d.a, b = d.moved ? d.b : d.a + 60;
      return onAdd({ date: days[d.day], start_time: hmOf(a), end_time: hmOf(Math.min(b, 24 * 60 - 1)) });
    }
    if (!d.moved) return onOpen(d.e);
    const e = d.e;
    // Past midnight: it keeps its length when moved, and its last day's bottom edge changes when it ends.
    const span = Math.round((Date.parse(e.end_date) - Date.parse(e.start_date)) / 864e5);
    let s = d.startM, en = d.endM, later = d.dd || 0;
    if (span) {
      en = minutesOf(e.end_time) + span * 24 * 60;
      if (d.kind === 'resize') en = Math.max(s + SNAP, en + d.dm);
      else {
        const days = Math.floor((s + d.dm) / (24 * 60));
        s += d.dm - days * 24 * 60;
        en += d.dm - days * 24 * 60;
        later += days;
      }
    } else {
      if (d.kind === 'move') { s += d.dm; en += d.dm; } else { en = Math.max(s + SNAP, en + d.dm); }
      if (s < 0) { en -= s; s = 0; }
      if (en > 24 * 60 - 1) { s -= en - (24 * 60 - 1); en = 24 * 60 - 1; }
    }
    const nd = addDays(e.start_date, later);
    let scope;
    if (e.series && !e.series.detached && !e.series.read_only) {
      scope = await askScope({ verb: d.kind === 'move' ? 'move' : 'change' });
      if (!scope) return;
    }
    try {
      await api.patch(`/api/schedule/events/${e.id}`, { date: nd, start_time: hmOf(s), end_time: hmOf(en % (24 * 60)), end_date: addDays(nd, Math.floor(en / (24 * 60))), all_day: false, ...(scope ? { scope } : {}) });
      toast(d.kind === 'move' ? `Moved to ${niceDay(nd)}, ${hm(hmOf(s))}` : `Now ends at ${hm(hmOf(en % (24 * 60)))}`, { tone: 'good' });
    } catch { /* the request already told the person why */ }
  }

  async function dropTask(ev, d) {
    const id = ev.dataTransfer.getData('text/x-hq-task');
    setDropAt(null);
    if (!id) return;
    ev.preventDefault();
    const m = minuteAt(ev.clientY);
    try {
      const r = await api.post('/api/schedule/push', { kind: 'task', id, date: d, start_time: hmOf(m) });
      toast(`${r.event.title}: ${niceDay(d)}, ${hm(hmOf(m))}`, { tone: 'good' });
    } catch { /* told already */ }
  }

  const hours = Array.from({ length: 24 }, (_, h) => h);
  const nCols = days.length;
  const bOn = (d) => broadcasts.filter((b) => b.date === d);
  return html`<div class=${cx('sch-grid', nCols === 1 && 'sch-grid--day')} style=${`--days:${nCols}`}>
    <div class="sch-grid__head">
      <div class="sch-grid__corner"></div>
      ${days.map((d) => html`<button type="button" class=${cx('sch-grid__day', d === today && 'is-today')} onClick=${() => onDay(d)}>
        <span>${dayName(d, true)}</span><b>${dayNum(d)}</b></button>`)}
    </div>
    ${allDay.length || days.some((d) => bOn(d).length) ? html`<div class="sch-grid__allday">
        <div class="sch-grid__corner sch-muted">All day</div>
        ${days.map((d) => html`<div class="sch-grid__allcell">${allDay.filter((e) => e.start_date <= d && e.end_date >= d).map((e) => html`<${EventChip} e=${e} onOpen=${onOpen} />`)}
          ${bOn(d).map((b) => html`<${BroadcastChip} b=${b} />`)}</div>`)}
      </div>` : null}
    <div class="sch-grid__scroll" ref=${scroller}>
      <div class="sch-grid__body" style=${`height:${24 * HOUR}px`}>
        <div class="sch-grid__hours">${hours.map((h) => html`<div class="sch-grid__hour" style=${`top:${h * HOUR}px`}>${h ? hm(hmOf(h * 60)) : ''}</div>`)}</div>
        <div class="sch-grid__cols" ref=${cols} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${() => setDrag(null)}>
          ${days.map((d, di) => {
            const evs = layout(timed.map((e) => onDate(e, d)).filter(Boolean));
            return html`<div class=${cx('sch-grid__col', d === today && 'is-today', canEdit && 'can-add')} onPointerDown=${(ev) => downEmpty(ev, di)}
                aria-label=${`${dayName(d)} ${dayNum(d)}`} data-date=${d}
                onDragOver=${(ev) => { if (canEdit && [...ev.dataTransfer.types].includes('text/x-hq-task')) { ev.preventDefault(); setDropAt({ day: di, m: minuteAt(ev.clientY) }); } }}
                onDragLeave=${() => setDropAt(null)}
                onDrop=${(ev) => dropTask(ev, d)}>
              ${dropAt && dropAt.day === di ? html`<div class="sch-ghost" style=${`top:${(dropAt.m * HOUR) / 60}px;height:${HOUR}px`}>${hm(hmOf(dropAt.m))}</div>` : null}
              ${hours.map((h) => html`<div class="sch-grid__line" style=${`top:${h * HOUR}px`}></div>`)}
              ${d === today ? html`<div class="sch-grid__now" style=${`top:${(now * HOUR) / 60}px`}></div>` : null}
              ${drag?.kind === 'new' && drag.day === di ? html`<div class="sch-ghost" style=${`top:${(drag.a * HOUR) / 60}px;height:${((drag.b - drag.a) * HOUR) / 60}px`}>
                  ${hm(hmOf(drag.a))} to ${hm(hmOf(drag.b))}</div>` : null}
              ${evs.map((x) => {
                const e = x.e;
                const active = drag && drag.e?.id === e.id && drag.moved;
                let s = x.s, en = x.en;
                if (active && drag.kind === 'move') { s += drag.dm; en += drag.dm; }
                if (active && drag.kind === 'resize') { en = Math.max(s + SNAP, en + drag.dm); }
                const shift = active && drag.kind === 'move' ? drag.dd : 0;
                // While it is dragged, say the times it will have.
                const at = (m) => hm(hmOf(((m % (24 * 60)) + 24 * 60) % (24 * 60)));
                const times = !active ? `${hm(e.start_time)} to ${hm(e.end_time)}`
                  : `${at(drag.startM + (drag.kind === 'move' ? drag.dm : 0))} to ${at(minutesOf(e.end_time) + drag.dm)}`;
                const w = 100 / x.n;
                const style = `${toneStyle(e.tone)}top:${(s * HOUR) / 60}px;height:${Math.max(18, ((en - s) * HOUR) / 60 - 2)}px;left:calc(${x.col * w}% + ${shift * 100}%);width:calc(${w}% - 3px)`;
                const travel = x.first && e.travel_before_min ? (e.travel_before_min * HOUR) / 60 : 0;
                return html`
                  ${travel && !active ? html`<div class="sch-travel" style=${`top:${((s - e.travel_before_min) * HOUR) / 60}px;height:${travel}px;left:calc(${x.col * w}%);width:calc(${w}% - 3px)`} title=${`${mins(e.travel_before_min)} drive`}></div>` : null}
                  <div role="button" tabindex="0" onContextMenu=${(ev) => { if (e.can_edit && onQuick) { ev.preventDefault(); onQuick(e); } }} class=${cx('sch-ev', e.kind === 'routine' && 'sch-ev--routine', e.kind === 'pushed' && 'sch-ev--pushed', e.status === 'tentative' && 'sch-ev--hold', e.hidden && 'sch-ev--busy', conflicts.has(e.id) && 'sch-ev--conflict', en - s < 45 && 'sch-ev--short', active && 'is-dragging', e.can_edit && 'can-drag')}
                    style=${style} onPointerDown=${(ev) => downEvent(ev, e, 'move', di)} onKeyDown=${(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onOpen(e); } }}
                    aria-label=${`${e.title}, ${hm(e.start_time)} to ${hm(e.end_time)}`}>
                    <span class="sch-ev__title">${e.recurring ? html`<${Icon} name="repeat" size=${11} class="sch-ev__rep" />` : null}${e.status === 'tentative' ? 'Hold: ' : ''}${e.title}</span>
                    <span class="sch-ev__time">${times}</span>
                    ${e.location && en - s >= 60 ? html`<span class="sch-ev__place">${e.location}</span>` : null}
                    ${conflicts.has(e.id) ? html`<span class="sch-ev__flag" title="Overlaps another confirmed event"><${Icon} name="circle-alert" size=${12} /></span>` : null}
                    ${e.can_edit && onQuick && en - s >= 30 ? html`<button type="button" class="sch-ev__qe" aria-label=${`Quick edit ${e.title}`} onPointerDown=${(ev) => ev.stopPropagation()} onClick=${(ev) => { ev.stopPropagation(); onQuick(e); }}><${Icon} name="pencil" size=${12} /></button>` : null}
                    ${e.can_edit && x.last ? html`<span class="sch-ev__resize" aria-hidden="true" onPointerDown=${(ev) => downEvent(ev, e, 'resize', di)}></span>` : null}
                  </div>`;
              })}
            </div>`;
          })}
        </div>
      </div>
    </div>
  </div>`;
}

function nowMinutes() {
  const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: getTimeZone() || undefined }).format(new Date());
  return minutesOf(parts);
}

// ---------------------------------------------------------------------------------------------------------------
// Month

function MonthView({ date, from, items, broadcasts = [], onOpen, canEdit, onAdd, onDay, conflicts }) {
  const days = Array.from({ length: 42 }, (_, i) => addDays(from, i));
  const month = date.slice(0, 7);
  const today = todayKey();
  const [over, setOver] = useState(null);
  async function drop(ev, d) {
    ev.preventDefault();
    setOver(null);
    const id = ev.dataTransfer.getData('text/x-hq-event');
    const e = items.find((x) => x.id === id);
    if (!e || e.start_date === d) return;
    const span = Math.round((Date.parse(e.end_date) - Date.parse(e.start_date)) / 86400000);
    const body = e.all_day ? { date: d, end_date: addDays(d, span), all_day: true } : { date: d, start_time: e.start_time, end_time: e.end_time, end_date: addDays(d, span), all_day: false };
    if (e.series && !e.series.detached && !e.series.read_only) {
      const scope = await askScope({ verb: 'move' });
      if (!scope) return;
      body.scope = scope;
    }
    try { await api.patch(`/api/schedule/events/${e.id}`, body); toast(`Moved to ${niceDay(d)}`, { tone: 'good' }); } catch { /* told already */ }
  }
  return html`<div class="sch-month">
    ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => html`<div class="sch-month__dow">${d}</div>`)}
    ${days.map((d) => {
      // Something ending at midnight is not on the next day.
      const evs = items.filter((e) => e.start_date <= d && e.end_date >= d && (e.all_day || e.start_date === d || e.end_date > d || minutesOf(e.end_time)));
      return html`<div class=${cx('sch-month__cell', d.slice(0, 7) !== month && 'is-other', d === today && 'is-today', over === d && 'is-over')}
          onClick=${() => (canEdit ? onAdd(d) : onDay(d))}
          onDragOver=${(ev) => { if (canEdit) { ev.preventDefault(); setOver(d); } }} onDragLeave=${() => setOver(null)} onDrop=${(ev) => drop(ev, d)}>
        <button type="button" class="sch-month__num" onClick=${(ev) => { ev.stopPropagation(); onDay(d); }} aria-label=${`Open ${niceDay(d)}`}>${dayNum(d)}</button>
        <div class="sch-month__evs">
          ${evs.slice(0, 3).map((e) => html`<div draggable=${e.can_edit ? 'true' : 'false'} class=${cx(conflicts.has(e.id) && 'sch-conflict')}
              onDragStart=${(ev) => { ev.dataTransfer.setData('text/x-hq-event', e.id); ev.dataTransfer.effectAllowed = 'move'; }}>
              <${EventChip} e=${e} onOpen=${onOpen} day=${d} /></div>`)}
          ${broadcasts.filter((b) => b.date === d).slice(0, 2).map((b) => html`<${BroadcastChip} b=${b} />`)}
          ${evs.length > 3 ? html`<button type="button" class="sch-month__more" onClick=${(ev) => { ev.stopPropagation(); onDay(d); }}>${evs.length - 3} more</button>` : null}
        </div>
      </div>`;
    })}
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Agenda

function AgendaView({ from, to, items, onOpen, warnings, canEdit, onAdd }) {
  const byDay = useMemo(() => {
    const m = new Map();
    for (const e of items) {
      const d = e.start_date < from ? from : e.start_date;
      if (!m.has(d)) m.set(d, []);
      m.get(d).push(e);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [items, from]);
  if (!byDay.length) {
    return html`<${EmptyState} icon="calendar-days" title="Nothing in the next 30 days"
      action=${canEdit ? html`<${Button} variant="primary" icon="plus" onClick=${onAdd}>Add an event<//>` : null}>Add events here, or connect Google Calendar to bring in what is already planned.<//>`;
  }
  return html`<div class="sch-agenda">
    ${byDay.map(([d, evs]) => html`<section class="sch-agenda__day">
      <h3 class="sch-agenda__date"><b>${niceDay(d)}</b><span class="sch-muted">${monthName(d, true)} ${dayNum(d)}</span></h3>
      <ul class="sch-agenda__list">${evs.map((e) => html`<li>
        <button type="button" class="sch-arow" style=${toneStyle(e.tone)} onClick=${() => onOpen(e)}>
          <span class="sch-arow__time">${e.all_day ? 'All day' : `${hm(e.start_time)} to ${hm(e.end_time)}`}</span>
          <span class="sch-arow__body"><b>${e.title}</b>
            <${Meta} class="sch-muted" parts=${[e.type_label, e.location, e.leave_by ? `Leave by ${leaveText(e)}` : null]} />
            <${Warnings} items=${warnings.filter((w) => w.event_id === e.id)} /></span>
          <${StatusBadge} e=${e} />
        </button></li>`)}</ul>
    </section>`)}
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Filters kept on this device, broadcasts, the to-do list beside the week, quick edit

function useStored(key, init) {
  const [v, setV] = useState(() => {
    try { const x = localStorage.getItem(key); return x === null ? init : JSON.parse(x); } catch { return init; }
  });
  const set = (x) => { setV(x); try { localStorage.setItem(key, JSON.stringify(x)); } catch { /* private mode */ } };
  return [v, set];
}

/** A broadcast row with its day and time in the campaign's time zone. */
function bcast(b) {
  const tz = getTimeZone() || undefined;
  const d = new Date(b.scheduled_at);
  const date = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: tz }).format(d);
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(d);
  return { ...b, date, time };
}

function BroadcastChip({ b }) {
  return html`<button type="button" class="sch-chip sch-chip--bcast" onClick=${(ev) => { ev.stopPropagation(); navigate(b.route); }}
      title=${`Broadcast: ${b.name}. Opens the broadcast.`}>
    <${Icon} name="megaphone" size=${12} /><span class="sch-chip__time">${hm(b.time)}</span>
    <span class="sch-chip__title">${b.status === 'needs_approval' ? 'Waiting for approval: ' : ''}${b.name}</span>
  </button>`;
}

/** Open to-dos: drag one onto the week to block time for it (or, on a phone, use its button). */
function TodoSide({ phone }) {
  const r = useApi('/api/schedule/todos', { live: [...LIVE, 'team.task.changed'], quiet: true });
  const items = r.data?.items || [];
  if (!r.data) return null;
  return html`<aside class=${cx('sch-todos', phone && 'sch-todos--phone')} aria-label="To-dos">
    <h3 class="sch-h">To-dos</h3>
    <p class="sch-muted">${phone ? 'Put a to-do on the schedule to block time for it.' : 'Drag a to-do onto the week to block time for it.'}</p>
    ${!items.length ? html`<p class="sch-muted">No open to-dos.</p>` : html`<ul class="sch-todos__list">
      ${items.map((t) => html`<li draggable=${phone ? 'false' : 'true'} class="sch-todo" data-task=${t.id}
          onDragStart=${(ev) => { ev.dataTransfer.setData('text/x-hq-task', t.id); ev.dataTransfer.effectAllowed = 'copy'; }}>
        ${phone ? null : html`<${Icon} name="grip-vertical" size=${14} class="sch-todo__grip" />`}
        <span class="sch-todo__body"><b>${t.title}</b>
          <${Meta} class="sch-muted" parts=${[t.due_date ? `Due ${niceDay(t.due_date)}` : null, t.assignee_name, t.scheduled_on ? `On the schedule ${niceDay(t.scheduled_on)}` : null]} /></span>
        ${phone ? html`<${AddToSchedule} kind="task" id=${t.id} label="Schedule" />` : null}
      </li>`)}
    </ul>`}
  </aside>`;
}

/** A small window to change the name, time and colour without opening the whole form. */
function QuickEdit({ e, onClose, onMore }) {
  const [f, setF] = useState(null);
  useEffect(() => { if (e) setF({ title: e.title, start_time: e.start_time || '09:00', end_time: e.end_time || '10:00', tone: e.own_tone || '' }); }, [e?.id]);
  if (!e || !f) return null;
  async function save() {
    // Only what was changed here: a move someone else saved meanwhile stays.
    const body = {};
    if (f.title !== e.title) body.title = f.title;
    if ((f.tone || null) !== (e.own_tone || null)) body.tone = f.tone || null;
    if (!e.all_day && (f.start_time !== e.start_time || f.end_time !== e.end_time)) {
      Object.assign(body, { date: e.start_date, start_time: f.start_time, end_time: f.end_time, end_date: endDay(e.start_date, f.start_time, f.end_time, e), all_day: false });
    }
    if (!Object.keys(body).length) return onClose();
    if (e.series && !e.series.detached && !e.series.read_only) {
      const scope = await askScope({ verb: 'change' });
      if (!scope) return;
      body.scope = scope;
    }
    try { await api.patch(`/api/schedule/events/${e.id}`, body); toast('Saved', { tone: 'good' }); onClose(); } catch { /* told already */ }
  }
  return html`<${Sheet} open=${!!e} onClose=${onClose} size="sm" title="Quick edit"
      footer=${html`<${Stack} row gap=${2}><${Button} variant="primary" onClick=${save} disabled=${!f.title.trim()}>Save<//><${Button} variant="ghost" onClick=${() => onMore(e)}>Open everything<//><//>`}>
    <div class="sch-form">
      <${Field} label="What is it?"><${Input} value=${f.title} onInput=${(v) => setF({ ...f, title: v })} maxLength=${200} autofocus onEnter=${save} /><//>
      ${e.all_day ? null : html`<div class="sch-grid2">
        <${Field} label="Starts"><${TimeInput} value=${f.start_time} step=${900} onChange=${(v) => setF({ ...f, start_time: v, end_time: movedEnd(f, v) })} /><//>
        <${Field} label="Ends"><${TimeInput} value=${f.end_time} step=${900} onChange=${(v) => setF({ ...f, end_time: v })} /><//>
      </div>`}
      <${Field} label="Colour"><${TonePicker} value=${f.tone || e.tone} onChange=${(v) => setF({ ...f, tone: v })} /><//>
    </div>
  <//>`;
}
