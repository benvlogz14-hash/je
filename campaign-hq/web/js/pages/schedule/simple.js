// The candidate's calendar: one list to read from the top down. Today, then the days after it, each thing with its time,
// its name and where it is. No views, filters or arrows, so there is nowhere to get lost. Staff have the full calendar.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery, back } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { todayKey, getTimeZone } from '/js/lib/format.js';
import { Page, Button, Sheet, Field, Input, TimeInput, Skeleton, Icon, EmptyState, confirm, cx, toast } from '/js/ui/index.js';
import { CalendarLine } from './connect.js';
import { LIVE, addDays, niceDay, dayName, monthName, dayNum, hm, leaveText, whenText, toneStyle, BRIEF_FIELDS } from './shared.js';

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

  return html`<${Page} title="Calendar"
      actions=${canAdd && html`<${Button} variant="primary" icon="plus" onClick=${() => setAdding(true)}>Add<//>`}>
    ${!r.data && r.error ? html`<${EmptyState} icon="circle-alert" title="Your calendar did not load" action=${html`<${Button} variant="primary" onClick=${r.reload}>Try again<//>`}>It is still safe. This is usually the internet connection.<//>`
    : !r.data ? html`<${Skeleton} h=${320} />` : html`<div class="scal">
      <${CalendarLine} />
      ${list.filter((x) => x.d === today || x.items.length).map((x) => html`<section key=${x.d} class=${cx('scal-day', x.d === today && 'is-today')}>
        <h2>${niceDay(x.d)}${x.d <= addDays(today, 1) && html` <span>${dayName(x.d)}, ${monthName(x.d)} ${dayNum(x.d)}</span>`}</h2>
        ${x.items.length ? html`<ul>${x.items.map((e) => html`<${Row} key=${e.id} e=${e} onOpen=${open} />`)}</ul>`
          : html`<p class="scal-none">${items.length ? 'Nothing today.' : `Nothing on your calendar from today to ${niceDay(last)}.`}</p>`}
        ${!items.length && canAdd && html`<${Button} size="lg" icon="plus" class="scal-first" onClick=${() => setAdding(true)}>Add something<//>`}
      </section>`)}
      <div class="scal-foot">
        ${items.length > 0 && html`<p>This is everything up to ${niceDay(last)}.</p>`}
        <${Button} size="lg" class="scal-more" onClick=${() => setDays(days + WEEK)}>Show more days<//>
        ${list[0].items.length > 0 && html`<${Button} size="lg" variant="ghost" icon="printer" href="/schedule/day">Print today<//>`}
      </div>
    </div>`}
    <${What} id=${q.event || null} onClose=${close} />
    ${adding && html`<${Add} onClose=${() => setAdding(false)} onAdded=${(e) => { const n = (Date.parse(e.start_date) - Date.parse(today)) / 864e5; if (n >= days) setDays(n + 1); }} />`}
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
function What({ id, onClose }) {
  const session = useSession();
  const r = useApi(id ? `/api/schedule/events/${id}` : null, { live: LIVE, skip: !id, quiet: true });
  const e = r.data && r.data.id === id ? r.data : null;
  // The team sees that it has been read.
  useEffect(() => {
    if (e && !e.seen_at && !e.hidden && session.user?.role === 'candidate') api.post(`/api/schedule/events/${e.id}/seen`, {}, { quiet: true }).catch(() => {});
  }, [e?.id]);
  const brief = e?.briefing || {};
  const mine = e && e.can_edit && !e.series && e.created_by === session.user?.id;
  const remove = async () => {
    if (!await confirm({ title: `Take "${e.title}" off the calendar?`, confirmLabel: 'Take it off', cancelLabel: 'Keep it', danger: true })) return;
    try { await api.del(`/api/schedule/events/${e.id}`); } catch { return; /* already said why */ }
    onClose();
    toast('Taken off the calendar', { action: { label: 'Undo', onClick: () => api.post(`/api/schedule/events/${e.id}/restore`) } });
  };
  return html`<${Sheet} open=${!!id} onClose=${onClose} title=${e ? e.title : r.error ? 'Not on the calendar' : 'One moment'}
      footer=${html`<${Button} size="lg" variant="primary" onClick=${onClose}>Close<//>${mine && html`<${Button} size="lg" variant="ghost" onClick=${remove}>Take it off<//>`}`}>
    ${!e && r.error ? html`<p class="scal-none">${r.error.status === 404 ? 'It has been taken off.' : 'It did not load. Please close this and try again.'}</p>`
    : !e ? html`<${Skeleton} h=${140} />` : html`<div class="scal-what" style=${toneStyle(e.tone)}>
      <p class="scal-what__when">${whenText(e)}</p>
      ${e.leave_by && html`<p class="scal-what__leave"><${Icon} name="car" size=${26} /> Leave by ${leaveText(e)}</p>`}
      ${(e.location || e.address) && html`<div><h3>Where</h3><p>${e.location || e.address}</p>${e.location && e.address && html`<p class="scal-what__soft">${e.address}</p>`}
        ${e.map_url && html`<${Button} size="lg" icon="map-pin" href=${e.map_url} target="_blank" rel="noopener">Get directions<//>`}</div>`}
      ${e.link && html`<${Button} size="lg" icon="video" href=${e.link} target="_blank" rel="noopener">Join the meeting<//>`}
      ${BRIEF_FIELDS.filter((f) => brief[f[0]]).map((f) => html`<div><h3>${f[1]}</h3><p>${brief[f[0]]}</p></div>`)}
      ${e.notes && html`<div><h3>Notes</h3><p>${e.notes}</p></div>`}
    </div>`}
  <//>`;
}

/** Three questions: what, which day, what time. It lasts an hour; staff can change the rest. */
function Add({ onClose, onAdded }) {
  // Starts at the next full hour, or tomorrow at 9 once the evening is here: never at a time that has passed.
  const [f, setF] = useState(() => {
    const h = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: getTimeZone() || undefined }).format(new Date())) + 1;
    return h > 20 ? { title: '', date: addDays(todayKey(), 1), start_time: '09:00' } : { title: '', date: todayKey(), start_time: `${String(Math.max(h, 9)).padStart(2, '0')}:00` };
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }));
  const save = async () => {
    if (!f.title.trim() || !f.date || !f.start_time || busy) return;
    setBusy(true);
    try {
      const e = await api.post('/api/schedule/events', { title: f.title.trim(), date: f.date, start_time: f.start_time, type_key: 'other' });
      toast('Added to your calendar', { tone: 'good' });
      onAdded(e);
      onClose();
    } catch { setBusy(false); }
  };
  return html`<${Sheet} open=${true} onClose=${onClose} title="Add to your calendar"
      footer=${html`<${Button} size="lg" variant="primary" loading=${busy} disabled=${!f.title.trim()} onClick=${save}>Add it<//><${Button} size="lg" variant="ghost" onClick=${onClose}>Cancel<//>`}>
    <div class="scal-add">
      <${Field} label="What is it?"><${Input} value=${f.title} onInput=${set('title')} onEnter=${save} maxLength=${120} placeholder="Coffee with a neighbor" autofocus /><//>
      <${Field} label="What day?"><${Input} type="date" min=${todayKey()} value=${f.date} onInput=${set('date')} /><//>
      <${Field} label="What time?"><${TimeInput} value=${f.start_time} onChange=${set('start_time')} /><//>
    </div>
  <//>`;
}
