// The candidate's calendar: one list to read from the top down. Today, then the days after it, each thing with its time,
// its name and where it is. "Open full calendar" shows days, weeks and months to put things on (BigCalendar in
// calendar.js), with the same way to add, read and change something: Block and What here.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery, back } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { todayKey, getTimeZone } from '/js/lib/format.js';
import { Page, Button, Sheet, Field, Input, TimeInput, Toggle, Select, TonePicker, Callout, Skeleton, Icon, EmptyState, confirm, cx, toast } from '/js/ui/index.js';
import { CalendarLine } from './connect.js';
import { askScope, dayKeyOf } from './repeat.js';
import { LIVE, minutesOf, hmOf, addDays, niceDay, dayName, monthName, dayNum, hm, leaveText, whenText, toneStyle, BRIEF_FIELDS, overnight, endDay, isOvernight } from './shared.js';

const WEEK = 7;

export function SimpleCalendar() {
  useCss('/css/pages/schedule-simple.css');
  const session = useSession();
  const q = useRoute().query || {};
  const [days, setDays] = useState(WEEK);
  const [adding, setAdding] = useState(!!q.new);
  const today = todayKey();
  const r = useApi('/api/schedule/events', { params: { from: today, to: addDays(today, days - 1) }, live: LIVE });
  // Opening one is a step of its own, so the Back button closes it instead of leaving the calendar.
  const stepped = useRef(false);
  const open = (e) => { stepped.current = true; setQuery({ event: e.id }, { replace: false }); };
  const close = () => { if (stepped.current) { stepped.current = false; back('/schedule'); } else setQuery({ event: undefined }); };
  useEffect(() => { if (!q.event) stepped.current = false; }, [q.event]);
  useEffect(() => { if (q.new) { setAdding(true); setQuery({ new: null }, { replace: true }); } }, [q.new]);

  const items = (r.data?.items || []).filter((e) => !e.deleted_at);
  // Something over several days shows on each of them; a late evening that ends after midnight only on its own.
  const on = (d) => items.filter((e) => {
    const end = e.end_date || e.start_date;
    if (e.start_date > d || end < d) return false;
    return e.all_day || e.start_date === d || d < end || (e.end_time || '') > '05:00';
  }).map((e) => (e.all_day || e.start_date === d ? e : { ...e, still: d < e.end_date ? 'All day' : `Until ${hm(e.end_time)}`, start_time: '' }))
    .sort((a, b) => (b.all_day ? 1 : 0) - (a.all_day ? 1 : 0) || (a.start_time || '').localeCompare(b.start_time || ''));
  const last = addDays(today, days - 1);
  const canAdd = session.can('edit_schedule');
  const list = Array.from({ length: days }, (_, i) => addDays(today, i)).map((d) => ({ d, items: on(d) }));

  return html`<${Page} title="Calendar">
    ${!r.data && r.error ? html`<${EmptyState} icon="circle-alert" title="Your calendar did not load" action=${html`<${Button} variant="primary" onClick=${r.reload}>Try again<//>`}>It is still safe. This is usually the internet connection.<//>`
    : !r.data ? html`<${Skeleton} h=${320} />` : html`<div class="scal">
      <${CalendarLine} onAdd=${canAdd && (() => setAdding(true))} />
      ${list.filter((x) => x.d === today || x.items.length).map((x) => html`<section key=${x.d} class=${cx('scal-day', x.d === today && 'is-today')}>
        <h2>${niceDay(x.d)}${x.d <= addDays(today, 1) && html` <span>${dayName(x.d)}, ${monthName(x.d)} ${dayNum(x.d)}</span>`}</h2>
        ${x.items.length ? html`<ul>${x.items.map((e) => html`<${Row} key=${e.id} e=${e} onOpen=${open} />`)}</ul>`
          : html`<p class="scal-none">${items.length ? 'Nothing today.' : `Nothing on your calendar from today to ${niceDay(last)}.`}</p>`}
      </section>`)}
      <div class="scal-foot">
        ${items.length > 0 && html`<p>This is everything up to ${niceDay(last)}.</p>`}
        <${Button} size="lg" class="scal-more" onClick=${() => setDays(days + WEEK)}>Show more days<//>
        ${list[0].items.length > 0 && html`<${Button} size="lg" variant="ghost" icon="printer" href="/schedule/day">Print today<//>`}
      </div>
    </div>`}
    <${What} id=${q.event || null} onClose=${close} />
    ${adding && html`<${Block} onClose=${() => setAdding(false)} onSaved=${(e) => { const n = (Date.parse(e.start_date) - Date.parse(today)) / 864e5; if (n >= days) setDays(n + 1); }} />`}
  <//>`;
}

function Row({ e, onOpen }) {
  const past = !e.all_day && e.end_at && new Date(e.end_at) < new Date();
  return html`<li><button type="button" class=${cx('scal-row', past && 'is-past')} style=${toneStyle(e.tone)} onClick=${() => onOpen(e)}>
    <span class="scal-row__time">${e.still || (e.all_day ? 'All day' : hm(e.start_time))}</span>
    <span class="scal-row__text"><b>${e.status === 'tentative' ? 'Maybe: ' : ''}${e.title}</b>
      ${e.location && html`<span>${e.location}</span>`}
      ${e.leave_by && !past && html`<span class="scal-row__leave"><${Icon} name="car" size=${20} /> Leave by ${leaveText(e)}</span>`}</span>
  </button></li>`;
}

/** One thing on the calendar, opened: when, where, and what to know. */
export function What({ id, onClose }) {
  const session = useSession();
  const r = useApi(id ? `/api/schedule/events/${id}` : null, { live: LIVE, skip: !id, quiet: true });
  const e = r.data && r.data.id === id ? r.data : null;
  // The team sees that it has been read.
  useEffect(() => {
    if (e && !e.seen_at && !e.hidden && session.user?.role === 'candidate') api.post(`/api/schedule/events/${e.id}/seen`, {}, { quiet: true }).catch(() => {});
  }, [e?.id]);
  const brief = e?.briefing || {};
  const mine = e && e.can_edit && session.can('edit_schedule');
  const [changing, setChanging] = useState(null);
  const remove = async () => {
    const many = e.series && !e.series.detached && !e.series.read_only;
    const scope = many ? await askScope({ verb: 'delete' }) : null;
    if (many ? !scope : !await confirm({ title: `Take "${e.title}" off the calendar?`, body: e.source === 'google' ? 'It is taken off Google Calendar too.' : undefined, confirmLabel: 'Take it off', cancelLabel: 'Keep it', danger: true })) return;
    try { await api.del(`/api/schedule/events/${e.id}${scope ? `?scope=${scope}` : ''}`); } catch { return; /* already said why */ }
    onClose();
    toast('Taken off the calendar', !many && e.source === 'hq' ? { action: { label: 'Undo', onClick: () => api.post(`/api/schedule/events/${e.id}/restore`) } } : {});
  };
  if (changing) return html`<${Block} event=${changing} onClose=${() => setChanging(null)} onSaved=${() => { setChanging(null); r.reload(); }} />`;
  return html`<${Sheet} open=${!!id} onClose=${onClose} title=${e ? e.title : r.error ? 'Not on the calendar' : 'One moment'}
      footer=${html`<${Button} size="lg" variant="primary" onClick=${onClose}>Close<//>${mine && html`<${Button} size="lg" icon="pencil" onClick=${() => setChanging(e)}>Change it<//><${Button} size="lg" variant="ghost" onClick=${remove}>Take it off<//>`}`}>
    ${!e && r.error ? html`<p class="scal-none">${r.error.status === 404 ? 'It has been taken off.' : 'It did not load. Please close this and try again.'}</p>`
    : !e ? html`<${Skeleton} h=${140} />` : html`<div class="scal-what" style=${toneStyle(e.tone)}>
      <p class="scal-what__when">${whenText(e)}</p>
      ${e.leave_by && html`<p class="scal-what__leave"><${Icon} name="car" size=${26} /> Leave by ${leaveText(e)}</p>`}
      ${(e.location || e.address) && html`<div><h3>Where</h3><p>${e.location || e.address}</p>${e.location && e.address && html`<p class="scal-what__soft">${e.address}</p>`}
        ${e.map_url && html`<${Button} size="lg" icon="map-pin" href=${e.map_url} target="_blank" rel="noopener">Get directions<//>`}</div>`}
      ${e.link && html`<${Button} size="lg" icon="video" href=${e.link} target="_blank" rel="noopener">Join the meeting<//>`}
      ${BRIEF_FIELDS.filter((f) => brief[f[0]]).map((f) => html`<div><h3>${f[1]}</h3><p>${brief[f[0]]}</p></div>`)}
      ${e.notes && html`<div><h3>Notes</h3><p>${e.notes}</p></div>`}
      ${session.can('edit_schedule') && (e.source === 'ical' || (e.source === 'google' && e.read_only)) && html`<p class="scal-what__soft">This comes from ${e.source === 'ical' ? 'your other calendar' : 'Google Calendar'}. To change it, change it there.</p>`}
    </div>`}
  <//>`;
}

/** The next full hour, or tomorrow at 9 once the evening is here: never a time that has passed. */
function soon() {
  const h = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: getTimeZone() || undefined }).format(new Date())) + 1;
  return h > 20 ? { date: addDays(todayKey(), 1), start_time: '09:00' } : { date: todayKey(), start_time: `${String(Math.max(h, 9)).padStart(2, '0')}:00` };
}

/** `mins` after `start`: into the next morning from an evening start, else no later than the day's last minute. */
function later(start, mins) {
  const t = minutesOf(start) + mins;
  if (t < 1440) return hmOf(t);
  return overnight(start, hmOf(t - 1440)) ? hmOf(t - 1440) : '23:59';
}

const REPEATS = [
  { value: '', label: 'Just once' },
  { value: 'day', label: 'Every day' },
  { value: 'weekday', label: 'Monday to Friday' },
  { value: 'week', label: 'Every week on this day' },
];

/** Something for the calendar: what, which day, from when to when, its color. A new one starts at `at` ({ date,
 *  start_time, end_time }, where the calendar was clicked); `event` changes one that is there. */
export function Block({ at, event, onClose, onSaved }) {
  const [f, setF] = useState(() => {
    if (event) return { title: event.title, date: event.start_date, start_time: event.start_time || '09:00', end_time: event.end_time || '10:00', all_day: !!event.all_day, tone: event.tone || 'sky', location: event.location || '', repeat: '' };
    const w = { ...(at && at.date ? { date: at.date, start_time: at.start_time || '09:00' } : soon()) };
    return { title: '', ...w, end_time: (at && at.end_time) || hmOf(Math.min(minutesOf(w.start_time) + 60, 1439)), all_day: false, tone: 'sky', location: '', repeat: '' };
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // Joined by the calendar's address, Google can only be read: say so, or she looks for this on her phone.
  const g = useApi(event ? null : '/api/schedule/google', { skip: !!event, quiet: true });
  const l = useApi(event ? null : '/api/schedule/calendars', { skip: !!event, quiet: true });
  const onlyHere = !event && g.data && !g.data.connected && (l.data?.items || []).some((c) => c.provider === 'ical');
  const set = (k) => (v) => { setErr(''); setF((s) => ({ ...s, [k]: v })); };
  // Moving the start keeps how long it lasts.
  const start = (v) => { setErr(''); setF((s) => (v ? { ...s, start_time: v, end_time: later(v, Math.max(15, (minutesOf(s.end_time) - minutesOf(s.start_time) + 1440) % 1440)) } : s)); };
  const long = event && event.end_date !== event.start_date && !isOvernight(event); // over several days: its times stay as they are
  const save = async () => {
    if (busy) return;
    if (!f.title.trim()) { setErr('Type what it is first.'); return; }
    if (!f.date) { setErr('Pick a day first.'); return; }
    if (!long && !f.all_day && minutesOf(f.end_time) <= minutesOf(f.start_time) && !overnight(f.start_time, f.end_time)) { setErr('It has to end after it starts.'); return; }
    const body = { title: f.title.trim(), tone: f.tone, location: f.location.trim() };
    if (!long) Object.assign(body, { date: f.date, end_date: f.all_day ? f.date : endDay(f.date, f.start_time, f.end_time), all_day: f.all_day }, f.all_day ? {} : { start_time: f.start_time, end_time: f.end_time });
    if (event && event.series && !event.series.detached && !event.series.read_only) {
      body.scope = await askScope({ verb: 'change' });
      if (!body.scope) return;
    }
    if (!event) {
      body.type_key = 'other';
      if (f.repeat) { body.repeat = { every: f.repeat, interval: 1, days: f.repeat === 'week' ? [dayKeyOf(f.date)] : f.repeat === 'weekday' ? ['mon', 'tue', 'wed', 'thu', 'fri'] : [], monthly: 'date' }; delete body.end_date; }
    }
    setBusy(true);
    try {
      const e = event ? await api.patch(`/api/schedule/events/${event.id}`, body, { quiet: true }) : await api.post('/api/schedule/events', body, { quiet: true });
      toast(event ? 'Changed' : 'Added to your calendar', { tone: 'good' });
      if (onSaved) onSaved(e);
      onClose();
    } catch (e2) { setErr(e2.message || 'That could not be saved. Try again.'); setBusy(false); }
  };
  return html`<${Sheet} open=${true} onClose=${onClose} title=${event ? 'Change it' : 'Add to your calendar'}
      footer=${html`<${Button} size="lg" variant="primary" loading=${busy} onClick=${save}>${event ? 'Save' : 'Add it'}<//><${Button} size="lg" variant="ghost" onClick=${onClose}>Cancel<//>`}>
    <div class="scal-add">
      ${err && html`<${Callout} tone="bad" icon="circle-alert">${err}<//>`}
      <${Field} label="What is it?"><${Input} value=${f.title} onInput=${set('title')} onEnter=${save} maxLength=${120} placeholder="Coffee with a neighbor" autofocus /><//>
      ${!long && html`<${Field} label="What day?"><${Input} type="date" value=${f.date} onInput=${set('date')} /><//>
        ${!f.all_day && html`<div class="scal-add__two">
          <${Field} label="Starts"><${TimeInput} value=${f.start_time} step=${900} onChange=${start} /><//>
          <${Field} label="Ends"><${TimeInput} value=${f.end_time} step=${900} onChange=${set('end_time')} /><//>
        </div>`}
        ${!f.all_day && overnight(f.start_time, f.end_time) && html`<p class="scal-add__note">It ends the next morning.</p>`}
        <${Toggle} checked=${f.all_day} onChange=${set('all_day')} label="It lasts all day" />`}
      <${Field} label="Color"><${TonePicker} value=${f.tone} onChange=${set('tone')} /><//>
      ${!event && html`<${Field} label="How often?"><${Select} value=${f.repeat} onChange=${set('repeat')} options=${REPEATS} /><//>`}
      <${Field} label="Where?" optional><${Input} value=${f.location} onInput=${set('location')} onEnter=${save} maxLength=${200} placeholder="Corner Cafe" /><//>
      ${onlyHere && html`<p class="scal-add__note">This shows here and to your team. It does not go into Google Calendar on your phone.</p>`}
    </div>
  <//>`;
}
