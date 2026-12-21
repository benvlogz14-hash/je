// Schedule, Calendar (/schedule): Today, Day, Week, Month and Agenda. Click or drag on empty time to add, drag an
// event to move it, drag its bottom edge to change its length, click it for its briefing. Quick add by typing.
// The candidate's simple view opens on Today: big and plain, with when to leave and what to know.
// Query: ?view=today|day|week|month|agenda&date=YYYY-MM-DD&event=<id>

import { html, useState, useEffect, useMemo, useRef } from '../../lib/html.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { useRoute, setQuery } from '../../lib/router.js';
import { useSession } from '../../lib/store.js';
import { todayKey, relTime, getTimeZone } from '../../lib/format.js';
import {
  Page, Button, IconButton, Segmented, Select, SearchInput, Banner, EmptyState, Skeleton, Icon, Badge, Callout, usePhone, cx, toast,
} from '../../ui/index.js';
import {
  LIVE, addDays, weekStart, monthStart, addMonths, dayName, monthName, dayNum, niceDay, hm, hmOf, minutesOf, whenText, leaveText,
  toneStyle, mins, useTypes, EventSheet, EventForm, QuickAdd, EventChip, StatusBadge, Warnings, BRIEF_FIELDS, Meta,
} from './shared.js';

const HOUR = 48;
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

export default function CalendarPage() {
  useCss('/css/pages/schedule.css');
  const session = useSession();
  const phone = usePhone();
  const route = useRoute();
  const q = route.query || {};
  const isCandidate = session.user?.role === 'candidate';
  const view = q.view || (isCandidate && session.simple ? 'today' : phone ? 'day' : 'week');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(q.date || '') ? q.date : todayKey();
  const [from, to] = rangeFor(view, date);
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(null);
  const [editing, setEditing] = useState(null);
  const canEdit = session.can('edit_schedule');
  const types = useTypes();
  const g = useApi('/api/schedule/google', { live: LIVE, quiet: true });

  const params = view === 'today' ? null : { from, to, type: type || undefined, q: search.trim() || undefined };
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

  const items = list.data?.items || [];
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

  return html`<${Page} title="Schedule" subtitle=${syncLine} actions=${actions} wide>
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
          <${SearchInput} value=${search} onInput=${setSearch} placeholder="Search events" aria-label="Search events" />
          ${conflictIds.size ? html`<${Badge} tone="bad" dot>${conflictIds.size} events overlap<//>` : null}
        </div>` : null}
      ${view !== 'today' && (list.data?.day_warnings || []).length ? html`<div class="sch-warns">${list.data.day_warnings.map((w) => html`<div class="sch-warn" role="status"><${Icon} name="clock-alert" size=${16} /><span>${w}</span></div>`)}</div>` : null}
      ${view === 'today' ? html`<${TodayView} onOpen=${open} canEdit=${canEdit} onAdd=${() => setAdding({ date: todayKey() })} />`
      : !list.data ? html`<div class="sch-skel"><${Skeleton} h=${48} /><${Skeleton} h=${360} /></div>`
      : view === 'month' ? html`<${MonthView} date=${date} from=${from} items=${items} onOpen=${open} canEdit=${canEdit}
          onAdd=${(d) => setAdding({ date: d })} onDay=${(d) => go({ view: 'day', date: d })} conflicts=${conflictIds} />`
      : view === 'agenda' ? html`<${AgendaView} from=${from} to=${to} items=${items} onOpen=${open} warnings=${warnings} canEdit=${canEdit} onAdd=${() => setAdding({ date })} />`
      : html`<${TimeGrid} days=${view === 'day' ? [date] : Array.from({ length: 7 }, (_, i) => addDays(from, i))} items=${items}
          onOpen=${open} canEdit=${canEdit} onAdd=${setAdding} conflicts=${conflictIds} onDay=${(d) => go({ view: 'day', date: d })} />`}
    </div>
    <${EventSheet} id=${openId} onClose=${() => setQuery({ event: undefined })} onEdit=${(e) => { setEditing(e); }} />
    <${EventForm} open=${!!adding} initial=${adding || undefined} onClose=${() => setAdding(null)} onSaved=${(e) => open(e)} />
    <${EventForm} open=${!!editing} event=${editing || undefined} onClose=${() => setEditing(null)} />
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Today: the candidate's simple view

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
          <span class="sch-trow__time">${hm(e.start_time)}</span>
          <span class="sch-trow__body"><b>${e.status === 'tentative' ? 'Hold: ' : ''}${e.title}</b>
            <${Meta} parts=${[e.location, e.leave_by ? `Leave by ${leaveText(e)}` : null]} /></span>
          <${Icon} name="chevron-right" size=${18} />
        </button></li>`)}
    </ol>
    <div class="sch-today__foot"><${Button} icon="printer" href=${`/schedule/day?date=${d.date}`}>Today's day sheet<//></div>
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Day and week: the time grid

function layout(events) {
  // Side by side when they overlap: greedy columns inside each cluster.
  const evs = events.map((e) => ({ e, s: minutesOf(e.start_time), en: e.end_date !== e.start_date ? 24 * 60 : Math.max(minutesOf(e.end_time), minutesOf(e.start_time) + 15) }))
    .sort((a, b) => a.s - b.s || b.en - a.en);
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

function TimeGrid({ days, items, onOpen, canEdit, onAdd, conflicts, onDay }) {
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
  function downEvent(ev, e, kind) {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    if (!e.can_edit) { if (kind === 'move') setDrag({ kind: 'click', e }); return; }
    ev.preventDefault();
    ev.currentTarget.setPointerCapture(ev.pointerId);
    setDrag({ kind, e, x0: ev.clientX, y0: ev.clientY, dm: 0, dd: 0, moved: false, startM: minutesOf(e.start_time), endM: minutesOf(e.end_time) || 24 * 60 });
  }
  function move(ev) {
    if (!drag) return;
    const moved = drag.moved || Math.abs(ev.clientX - (drag.x0 || 0)) > 4 || Math.abs(ev.clientY - (drag.y0 || 0)) > 4;
    if (drag.kind === 'new') {
      const m = minuteAt(ev.clientY);
      setDrag({ ...drag, b: Math.max(m, drag.a + SNAP), moved });
    } else if (drag.kind === 'move' || drag.kind === 'resize') {
      const dm = Math.round((((ev.clientY - drag.y0) / HOUR) * 60) / SNAP) * SNAP;
      const dd = drag.kind === 'move' ? dayAt(ev.clientX) - days.indexOf(drag.e.start_date) : 0;
      setDrag({ ...drag, dm, dd: days.includes(drag.e.start_date) ? dd : 0, moved });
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
    let s = d.startM, en = d.endM;
    if (d.kind === 'move') { s += d.dm; en += d.dm; } else { en = Math.max(s + SNAP, en + d.dm); }
    if (s < 0) { en -= s; s = 0; }
    if (en > 24 * 60 - 1) { s -= en - (24 * 60 - 1); en = 24 * 60 - 1; }
    const nd = addDays(e.start_date, d.dd || 0);
    try {
      await api.patch(`/api/schedule/events/${e.id}`, { date: nd, start_time: hmOf(s), end_time: hmOf(en), end_date: nd, all_day: false });
      toast(d.kind === 'move' ? `Moved to ${niceDay(nd)}, ${hm(hmOf(s))}` : `Now ends at ${hm(hmOf(en))}`, { tone: 'good' });
    } catch { /* the request already told the person why */ }
  }

  const hours = Array.from({ length: 24 }, (_, h) => h);
  const nCols = days.length;
  return html`<div class=${cx('sch-grid', nCols === 1 && 'sch-grid--day')} style=${`--days:${nCols}`}>
    <div class="sch-grid__head">
      <div class="sch-grid__corner"></div>
      ${days.map((d) => html`<button type="button" class=${cx('sch-grid__day', d === today && 'is-today')} onClick=${() => onDay(d)}>
        <span>${dayName(d, true)}</span><b>${dayNum(d)}</b></button>`)}
    </div>
    ${allDay.length ? html`<div class="sch-grid__allday">
        <div class="sch-grid__corner sch-muted">All day</div>
        ${days.map((d) => html`<div class="sch-grid__allcell">${allDay.filter((e) => e.start_date <= d && e.end_date >= d).map((e) => html`<${EventChip} e=${e} onOpen=${onOpen} />`)}</div>`)}
      </div>` : null}
    <div class="sch-grid__scroll" ref=${scroller}>
      <div class="sch-grid__body" style=${`height:${24 * HOUR}px`}>
        <div class="sch-grid__hours">${hours.map((h) => html`<div class="sch-grid__hour" style=${`top:${h * HOUR}px`}>${h ? hm(hmOf(h * 60)) : ''}</div>`)}</div>
        <div class="sch-grid__cols" ref=${cols} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${() => setDrag(null)}>
          ${days.map((d, di) => {
            const evs = layout(timed.filter((e) => e.start_date === d));
            return html`<div class=${cx('sch-grid__col', d === today && 'is-today', canEdit && 'can-add')} onPointerDown=${(ev) => downEmpty(ev, di)}
                aria-label=${`${dayName(d)} ${dayNum(d)}`}>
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
                const w = 100 / x.n;
                const style = `${toneStyle(e.tone)}top:${(s * HOUR) / 60}px;height:${Math.max(18, ((en - s) * HOUR) / 60 - 2)}px;left:calc(${x.col * w}% + ${shift * 100}%);width:calc(${w}% - 3px)`;
                const travel = e.travel_before_min ? (e.travel_before_min * HOUR) / 60 : 0;
                return html`
                  ${travel && !active ? html`<div class="sch-travel" style=${`top:${((s - e.travel_before_min) * HOUR) / 60}px;height:${travel}px;left:calc(${x.col * w}%);width:calc(${w}% - 3px)`} title=${`${mins(e.travel_before_min)} drive`}></div>` : null}
                  <div role="button" tabindex="0" class=${cx('sch-ev', e.status === 'tentative' && 'sch-ev--hold', e.hidden && 'sch-ev--busy', conflicts.has(e.id) && 'sch-ev--conflict', en - s < 45 && 'sch-ev--short', active && 'is-dragging', e.can_edit && 'can-drag')}
                    style=${style} onPointerDown=${(ev) => downEvent(ev, e, 'move')} onKeyDown=${(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onOpen(e); } }}
                    aria-label=${`${e.title}, ${hm(e.start_time)} to ${hm(e.end_time)}`}>
                    <span class="sch-ev__title">${e.status === 'tentative' ? 'Hold: ' : ''}${e.title}</span>
                    <span class="sch-ev__time">${active ? `${hm(hmOf(s))} to ${hm(hmOf(en))}` : `${hm(e.start_time)} to ${hm(e.end_time)}`}</span>
                    ${e.location && en - s >= 60 ? html`<span class="sch-ev__place">${e.location}</span>` : null}
                    ${conflicts.has(e.id) ? html`<span class="sch-ev__flag" title="Overlaps another confirmed event"><${Icon} name="circle-alert" size=${12} /></span>` : null}
                    ${e.can_edit ? html`<span class="sch-ev__resize" aria-hidden="true" onPointerDown=${(ev) => downEvent(ev, e, 'resize')}></span>` : null}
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

function MonthView({ date, from, items, onOpen, canEdit, onAdd, onDay, conflicts }) {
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
    try { await api.patch(`/api/schedule/events/${e.id}`, body); toast(`Moved to ${niceDay(d)}`, { tone: 'good' }); } catch { /* told already */ }
  }
  return html`<div class="sch-month">
    ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => html`<div class="sch-month__dow">${d}</div>`)}
    ${days.map((d) => {
      const evs = items.filter((e) => e.start_date <= d && e.end_date >= d);
      return html`<div class=${cx('sch-month__cell', d.slice(0, 7) !== month && 'is-other', d === today && 'is-today', over === d && 'is-over')}
          onClick=${() => (canEdit ? onAdd(d) : onDay(d))}
          onDragOver=${(ev) => { if (canEdit) { ev.preventDefault(); setOver(d); } }} onDragLeave=${() => setOver(null)} onDrop=${(ev) => drop(ev, d)}>
        <button type="button" class="sch-month__num" onClick=${(ev) => { ev.stopPropagation(); onDay(d); }} aria-label=${`Open ${niceDay(d)}`}>${dayNum(d)}</button>
        <div class="sch-month__evs">
          ${evs.slice(0, 3).map((e) => html`<div draggable=${e.can_edit ? 'true' : 'false'} class=${cx(conflicts.has(e.id) && 'sch-conflict')}
              onDragStart=${(ev) => { ev.dataTransfer.setData('text/x-hq-event', e.id); ev.dataTransfer.effectAllowed = 'move'; }}>
              <${EventChip} e=${e} onOpen=${onOpen} /></div>`)}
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
