// The candidate's calendar: one list to read from the top down. Today, then the days after it, each thing with its time,
// its name and where it is. No views, filters or arrows, so there is nowhere to get lost. Staff have the full calendar.

import { html, useState, useEffect } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { todayKey } from '/js/lib/format.js';
import { Page, Button, Sheet, Field, Input, TimeInput, Skeleton, Icon, confirm, cx, toast } from '/js/ui/index.js';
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
  const open = (e) => setQuery({ event: e.id });
  useEffect(() => { if (q.new) { setAdding(true); setQuery({ new: null }, { replace: true }); } }, [q.new]);

  const items = (r.data?.items || []).filter((e) => !e.deleted_at);
  const on = (d) => items.filter((e) => (e.start_date <= d && (e.end_date || e.start_date) >= d && (e.all_day || e.start_date === d)))
    .sort((a, b) => (b.all_day ? 1 : 0) - (a.all_day ? 1 : 0) || (a.start_time || '').localeCompare(b.start_time || ''));
  const list = Array.from({ length: days }, (_, i) => addDays(today, i)).map((d) => ({ d, items: on(d) }));

  return html`<${Page} title="Calendar"
      actions=${session.can('edit_schedule') && html`<${Button} variant="primary" icon="plus" onClick=${() => setAdding(true)}>Add<//>`}>
    ${!r.data ? html`<${Skeleton} h=${320} />` : html`<div class="scal">
      ${list.filter((x) => x.d === today || x.items.length).map((x) => html`<section key=${x.d} class=${cx('scal-day', x.d === today && 'is-today')}>
        <h2>${niceDay(x.d)}${x.d <= addDays(today, 1) && html` <span>${dayName(x.d)}, ${monthName(x.d)} ${dayNum(x.d)}</span>`}</h2>
        ${x.items.length ? html`<ul>${x.items.map((e) => html`<${Row} key=${e.id} e=${e} onOpen=${open} />`)}</ul>`
          : html`<p class="scal-none">Nothing today.</p>`}
      </section>`)}
      <${Button} size="lg" class="scal-more" onClick=${() => setDays(days + WEEK)}>Show more days<//>
    </div>`}
    <${What} id=${q.event || null} onClose=${() => setQuery({ event: undefined })} />
    ${adding && html`<${Add} onClose=${() => setAdding(false)} onAdded=${(e) => { const n = (Date.parse(e.start_date) - Date.parse(today)) / 864e5; if (n >= days) setDays(n + 1); }} />`}
  <//>`;
}

function Row({ e, onOpen }) {
  const past = !e.all_day && e.end_at && new Date(e.end_at) < new Date();
  return html`<li><button type="button" class=${cx('scal-row', past && 'is-past')} style=${toneStyle(e.tone)} onClick=${() => onOpen(e)}>
    <span class="scal-row__time">${e.all_day ? 'All day' : hm(e.start_time)}</span>
    <span class="scal-row__text"><b>${e.status === 'tentative' ? 'Maybe: ' : ''}${e.title}</b>
      ${e.location && html`<span>${e.location}</span>`}
      ${e.leave_by && !past && html`<span class="scal-row__leave"><${Icon} name="car" size=${20} /> Leave by ${leaveText(e)}</span>`}</span>
  </button></li>`;
}

/** One thing on the calendar, opened: when, where, and what to know. */
function What({ id, onClose }) {
  const session = useSession();
  const r = useApi(id ? `/api/schedule/events/${id}` : null, { live: LIVE, skip: !id });
  const e = r.data && r.data.id === id ? r.data : null;
  // The team sees that it has been read.
  useEffect(() => {
    if (e && !e.seen_at && !e.hidden && session.user?.role === 'candidate') api.post(`/api/schedule/events/${e.id}/seen`, {}, { quiet: true }).catch(() => {});
  }, [e?.id]);
  const brief = e?.briefing || {};
  const mine = e && e.can_edit && !e.series && e.created_by === session.user?.id;
  const remove = async () => {
    if (!await confirm({ title: `Take "${e.title}" off the calendar?`, confirmLabel: 'Take it off', cancelLabel: 'Keep it', danger: true })) return;
    await api.del(`/api/schedule/events/${e.id}`);
    onClose();
    toast('Taken off the calendar', { action: { label: 'Undo', onClick: () => api.post(`/api/schedule/events/${e.id}/restore`) } });
  };
  return html`<${Sheet} open=${!!id} onClose=${onClose} title=${e ? e.title : 'One moment'}
      footer=${html`<${Button} size="lg" variant="primary" onClick=${onClose}>Close<//>${mine && html`<${Button} size="lg" variant="ghost" onClick=${remove}>Take it off<//>`}`}>
    ${!e ? html`<${Skeleton} h=${140} />` : html`<div class="scal-what" style=${toneStyle(e.tone)}>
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
  const [f, setF] = useState({ title: '', date: todayKey(), start_time: '09:00' });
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
      <${Field} label="What is it?"><${Input} value=${f.title} onInput=${set('title')} onEnter=${save} maxLength=${120} placeholder="Coffee with a neighbor" /><//>
      <${Field} label="What day?"><${Input} type="date" min=${todayKey()} value=${f.date} onInput=${set('date')} /><//>
      <${Field} label="What time?"><${TimeInput} value=${f.start_time} onChange=${set('start_time')} /><//>
    </div>
  <//>`;
}
