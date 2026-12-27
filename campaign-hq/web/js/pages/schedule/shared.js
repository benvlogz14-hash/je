// Schedule pages, shared parts: date helpers (campaign time zone, as YYYY-MM-DD keys), the event sheet with its
// briefing, the add and edit form, and quick add by typing.

import { html, useState, useEffect, useLayoutEffect, useMemo, useRef } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { Link, navigate } from '/js/lib/router.js';
import { money, relTime, dateTime, todayKey, plural, getTimeZone } from '/js/lib/format.js';
import {
  Sheet, Button, IconButton, Badge, Callout, Field, Input, Textarea, Select, DateInput, TimeInput, MoneyInput, Toggle,
  Segmented, Icon, Skeleton, GoalBar, KeyValue, Timeline, Stack, TonePicker, toast, confirm, cx, usePhone,
} from '/js/ui/index.js';
import { RepeatPicker, askScope } from './repeat.js';

export const LIVE = ['schedule.event.changed'];

// ---- dates as keys ----

export function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export function weekday(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
/** Monday of the week the key falls in. */
export function weekStart(key) {
  return addDays(key, -((weekday(key) + 6) % 7));
}
export function monthStart(key) { return key.slice(0, 8) + '01'; }
export function addMonths(key, n) {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function dayName(key, short) { const n = DAY_NAMES[weekday(key)]; return short ? n.slice(0, 3) : n; }
export function monthName(key, short) { const n = MONTHS[Number(key.slice(5, 7)) - 1]; return short ? n.slice(0, 3) : n; }
export function dayNum(key) { return Number(key.slice(8, 10)); }
export function niceDay(key, { year } = {}) {
  const t = todayKey();
  if (key === t) return 'Today';
  if (key === addDays(t, 1)) return 'Tomorrow';
  if (key === addDays(t, -1)) return 'Yesterday';
  return `${dayName(key)}, ${monthName(key, true)} ${dayNum(key)}${year ? ', ' + key.slice(0, 4) : ''}`;
}
/** "13:30" to "1:30 PM". */
export function hm(s) {
  if (!s) return '';
  const [h, m] = s.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  const hh = h % 12 || 12;
  return m ? `${hh}:${String(m).padStart(2, '0')} ${ap}` : `${hh} ${ap}`;
}
export function minutesOf(s) { if (!s) return 0; const [h, m] = s.split(':').map(Number); return h * 60 + m; }
export function hmOf(mins) {
  const m = Math.max(0, Math.min(24 * 60 - 1, Math.round(mins)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
export function whenText(e) {
  if (!e) return '';
  if (e.all_day) return e.end_date && e.end_date !== e.start_date ? `${niceDay(e.start_date)} to ${niceDay(e.end_date)}` : `${niceDay(e.start_date)}, all day`;
  return `${niceDay(e.start_date)}, ${hm(e.start_time)} to ${hm(e.end_time)}`;
}
export function leaveText(e) {
  if (!e?.leave_by) return '';
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: getTimeZone() || undefined }).format(new Date(e.leave_by)).replace(':00', '');
}
export function toneStyle(tone) {
  const t = tone || 'sage';
  return `--ev-soft: var(--${t}-soft); --ev-ink: var(--${t}-ink); --ev-solid: var(--${t}-solid);`;
}
export function mins(n) {
  if (!n) return '0 min';
  const h = Math.floor(n / 60), m = n % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : plural(h, 'hour');
}

// ---- types and people ----

export function useTypes() {
  const r = useApi('/api/schedule/types', { live: LIVE });
  const items = r.data?.items || [];
  const byKey = useMemo(() => Object.fromEntries(items.map((t) => [t.key, t])), [items]);
  return { items, byKey, tones: r.data?.tones || [], reload: r.reload };
}

export function usePeople() {
  const r = useApi('/api/schedule/people');
  return r.data?.items || [];
}

// ---- the event sheet ----

const BRIEF = [
  ['purpose', 'What it is and why we go', 'target'],
  ['run_of_show', 'Step by step', 'list-ordered'],
  ['your_part', 'Your part', 'mic'],
  ['talking_points', 'What to say', 'message-square-quote'],
  ['ask', 'What you are asking for', 'hand-coins'],
  ['attendees', 'Who is with you', 'users'],
  ['contacts', 'Who to find when you arrive', 'phone'],
  ['press', 'Press', 'newspaper'],
  ['attire', 'What to wear', 'shirt'],
  ['bring', 'What to bring', 'briefcase'],
  ['after', 'After', 'check-check'],
];
export const BRIEF_FIELDS = BRIEF;

function Lines({ text }) {
  return html`<div class="sch-lines">${String(text).split('\n').map((l) => html`<p>${l}</p>`)}</div>`;
}

export function Warnings({ items }) {
  if (!items?.length) return null;
  return html`<div class="sch-warns">${items.map((w) => html`
    <div class=${cx('sch-warn', w.level === 'bad' && 'sch-warn--bad')} role="status">
      <${Icon} name=${w.level === 'bad' ? 'circle-alert' : 'triangle-alert'} size=${16} /><span>${w.message}</span>
    </div>`)}</div>`;
}

export function StatusBadge({ e }) {
  if (e.status === 'tentative') return html`<${Badge} tone="warn">Hold<//>`;
  if (e.status === 'requested') return html`<${Badge} tone="info">Requested<//>`;
  if (e.status === 'cancelled') return html`<${Badge}>Cancelled<//>`;
  if (e.status === 'declined') return html`<${Badge}>Declined<//>`;
  return null;
}

export function SyncNote({ e }) {
  if (e.source === 'ical') return html`<span class="sch-muted"><${Icon} name="link" size=${14} /> From ${e.calendar_name || 'a calendar link'} (read only)</span>`;
  if (e.source === 'google' && e.read_only) return html`<span class="sch-muted"><${Icon} name="calendar" size=${14} /> From Google Calendar (change it there)</span>`;
  if (!e.calendar_id) return html`<span class="sch-muted"><${Icon} name="house" size=${14} /> Only in Campaign HQ</span>`;
  if (e.sync_state === 'error') return html`<span class="sch-bad"><${Icon} name="cloud-alert" size=${14} /> Not in Google Calendar yet: ${e.sync_error || 'it will try again'}</span>`;
  if (e.sync_state === 'dirty') return html`<span class="sch-muted"><${Icon} name="cloud-upload" size=${14} /> Sending to Google Calendar</span>`;
  return html`<span class="sch-muted"><${Icon} name="cloud-check" size=${14} /> In ${e.calendar_name || 'Google Calendar'}</span>`;
}

/** The event with its briefing. `id` null closes it. */
export function EventSheet({ id, onClose, onEdit }) {
  const session = useSession();
  const r = useApi(id ? `/api/schedule/events/${id}` : null, { live: LIVE, skip: !id });
  const hist = useApi(id ? `/api/schedule/events/${id}/history` : null, { live: LIVE, skip: !id });
  const e = r.data && r.data.id === id ? r.data : null;
  const isCandidate = session.user?.role === 'candidate';
  useEffect(() => {
    if (e && isCandidate && !e.seen_at && !e.hidden) api.post(`/api/schedule/events/${e.id}/seen`, {}, { quiet: true }).catch(() => {});
  }, [e?.id]);

  const inSeries = e?.series && !e.series.detached && !e.series.read_only;
  async function del() {
    if (inSeries) {
      const scope = await askScope({ verb: 'delete' });
      if (!scope) return;
      const r = await api.del(`/api/schedule/events/${e.id}?scope=${scope}`);
      onClose();
      toast(scope === 'one' ? 'That day is skipped' : scope === 'all' ? 'Deleted every day of it' : 'Deleted from this day on', {
        action: r?.undo ? { label: 'Undo', onClick: () => api.post(r.undo).then(() => toast('Brought back', { tone: 'good' })) } : undefined,
      });
      return;
    }
    const ok = await confirm({ title: 'Delete this event?', body: e.calendar_id ? 'It is also deleted from Google Calendar.' : 'You can undo this right after.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    await api.del(`/api/schedule/events/${e.id}`);
    onClose();
    toast('Event deleted', { action: { label: 'Undo', onClick: () => api.post(`/api/schedule/events/${e.id}/restore`).then(() => toast('Event restored', { tone: 'good' })) } });
  }
  async function skipDay() {
    const r = await api.post(`/api/schedule/series/${e.series.id}/skip`, { date: e.series.occurrence_date });
    onClose();
    toast('Skipped that day', { action: { label: 'Undo', onClick: () => api.post(r.undo).then(() => toast('Brought back', { tone: 'good' })) } });
  }
  async function restore() {
    await api.post(`/api/schedule/events/${e.id}/restore`);
    toast('Event restored', { tone: 'good' });
  }

  const brief = e?.briefing || {};
  const hasBrief = BRIEF.some(([k]) => brief[k]);
  const x = e?.extras || {};
  const footer = e && !e.hidden ? html`<${Stack} row gap=${2} wrap>
      ${e.can_edit && !e.deleted_at ? html`<${Button} variant="primary" icon="pencil" onClick=${() => onEdit(e)}>Edit<//>` : null}
      ${e.deleted_at && e.source === 'hq' && session.can('edit_schedule') ? html`<${Button} variant="primary" icon="rotate-ccw" onClick=${restore}>Restore<//>` : null}
      <${Button} icon="printer" href=${`/schedule/day?date=${e.start_date}`}>Day sheet<//>
      ${e.html_link ? html`<${Button} variant="ghost" icon="external-link" href=${e.html_link} target="_blank" rel="noopener">Open in Google<//>` : null}
      ${e.pushed?.route ? html`<${Button} variant="ghost" icon="arrow-up-right" href=${e.pushed.route}>${e.pushed.label || 'Open where it came from'}<//>` : null}
      ${e.series?.link_route ? html`<${Button} variant="ghost" icon="arrow-up-right" href=${e.series.link_route}>${e.series.link_label || 'Open'}<//>` : null}
      ${e.series?.kind === 'routine' ? html`<${Button} variant="ghost" icon="repeat" href="/schedule/routines">Routines<//>` : null}
      ${inSeries && session.can('edit_schedule') ? html`<${Button} variant="ghost" icon="calendar-x" onClick=${skipDay}>Skip this day<//>` : null}
      ${e.can_edit && !e.deleted_at ? html`<${Button} variant="danger" icon="trash-2" onClick=${del}>Delete<//>` : null}
    <//>` : null;

  return html`<${Sheet} open=${!!id} onClose=${onClose} size="lg" title=${e ? e.title : 'Event'}
      subtitle=${e ? whenText(e) : ''} footer=${footer}>
    ${!e ? html`<div class="sch-stack"><${Skeleton} h=${24} /><${Skeleton} h=${120} /><${Skeleton} h=${80} /></div>`
    : e.hidden ? html`<${Callout} icon="lock" title="Private">Only the candidate and admins see the details of this time.<//>`
    : html`<div class="sch-sheet" style=${toneStyle(e.tone)}>
        <div class="sch-sheet__top">
          <span class="sch-typechip"><span class="sch-dot"></span>${e.type_label}</span>
          <${StatusBadge} e=${e} />
          ${e.private ? html`<${Badge} tone="info"><${Icon} name="lock" size=${12} /> Private<//>` : null}
          ${e.deleted_at ? html`<${Badge} tone="bad">Deleted<//>` : null}
          ${e.kind === 'routine' ? html`<${Badge} tone="accent"><${Icon} name="repeat" size=${12} /> Routine<//>` : null}
          ${e.kind === 'pushed' ? html`<${Badge} tone="info"><${Icon} name="calendar-plus" size=${12} /> Put on the schedule<//>` : null}
          ${isCandidate || !e.seen_at ? null : html`<span class="sch-muted">Read by the candidate ${relTime(e.seen_at)}</span>`}
        </div>
        <${Warnings} items=${e.warnings} />
        ${e.series?.repeat_text ? html`<p class="sch-repeatline"><${Icon} name="repeat" size=${16} /> ${e.series.repeat_text}${e.series.detached ? '. This day was changed on its own.' : ''}${e.series.read_only ? '. Change it in Google Calendar.' : ''}</p>` : null}
        ${e.series?.checklist?.length ? html`<div class="sch-brief"><h3 class="sch-h">Checklist</h3>
            <ul class="sch-checklist">${e.series.checklist.map((l) => html`<li><${Icon} name="square-check" size=${16} /> ${l}</li>`)}</ul>
            <p class="sch-muted">On the day, each line is a to-do on the Team page.</p></div>` : null}
        <div class="sch-facts">
          ${e.leave_by ? html`<div class="sch-fact sch-fact--leave"><${Icon} name="car" size=${18} /><div><b>Leave by ${leaveText(e)}</b><span>${mins(e.travel_before_min)} drive</span></div></div>` : null}
          ${e.location || e.address ? html`<div class="sch-fact"><${Icon} name="map-pin" size=${18} /><div><b>${e.location || e.address}</b>
              ${e.address && e.location ? html`<span>${e.address}</span>` : null}
              ${e.map_url ? html`<a href=${e.map_url} target="_blank" rel="noopener" class="sch-link">Directions</a>` : null}</div></div>` : null}
          ${e.link ? html`<div class="sch-fact"><${Icon} name="video" size=${18} /><div><a class="sch-link" href=${e.link} target="_blank" rel="noopener">Join the meeting</a></div></div>` : null}
          ${e.staff_lead_name ? html`<div class="sch-fact"><${Icon} name="user-round-check" size=${18} /><div><b>${e.staff_lead_name}</b><span>Staff lead</span></div></div>` : null}
          ${e.source_url ? html`<div class="sch-fact"><${Icon} name="landmark" size=${18} /><div><a class="sch-link" href=${e.source_url} target="_blank" rel="noopener">Official source</a></div></div>` : null}
        </div>
        ${x.raised || e.goal_cents ? html`<div class="sch-money">
            <${GoalBar} value=${x.raised?.cents || 0} goal=${e.goal_cents || 0} tone="mint"
              label=${e.goal_cents ? 'Raised for this event' : 'Raised through its link tag'} />
            <p class="sch-muted">${x.raised ? `${plural(x.raised.gifts, 'gift')} tagged ${[e.refcode, e.form_name].filter(Boolean).join(' or ')}, from the start to a day after.` : 'Add a link tag or form to count gifts made through it.'}</p>
          </div>` : null}
        ${x.call_sheet ? html`<div class="sch-callsheet">
            <div><b>${x.call_sheet.name}</b><span class="sch-muted">${x.call_sheet.called} of ${plural(x.call_sheet.people, 'person', 'people')} called, ${x.call_sheet.said_yes} said yes${x.call_sheet.pledged_cents ? `, ${money(x.call_sheet.pledged_cents)} pledged` : ''}</span></div>
            <${Button} size="sm" variant="primary" icon="phone" href=${x.call_sheet.route}>Start calls<//>
          </div>` : null}
        ${hasBrief ? html`<div class="sch-brief">
            <h3 class="sch-h">What you need to know</h3>
            ${BRIEF.filter(([k]) => brief[k]).map(([k, label, icon]) => html`<section class="sch-brief__part">
              <h4><${Icon} name=${icon} size=${16} /> ${label}</h4><${Lines} text=${brief[k]} /></section>`)}
          </div>` : e.can_edit ? html`<${Callout} icon="notebook-pen" title="No briefing yet">Add what the candidate needs to know: why we go, who will be there and what to say.<//>` : null}
        ${e.notes ? html`<div class="sch-brief"><h3 class="sch-h">Notes</h3><${Lines} text=${e.notes} /></div>` : null}
        ${e.request ? html`<div class="sch-brief"><h3 class="sch-h">The request</h3><${RequestFacts} r=${e.request} by=${e.requested_by_name} /></div>` : null}
        <div class="sch-foot"><${SyncNote} e=${e} /></div>
        ${hist.data?.items?.length ? html`<details class="sch-history"><summary>History</summary>
          <ul>${hist.data.items.map((h) => html`<li><span>${h.summary}</span> <span class="sch-muted">${h.by_name || (h.source === 'google' ? 'Google Calendar' : 'Campaign HQ')}, <time title=${dateTime(h.at)}>${relTime(h.at)}</time></span></li>`)}</ul>
        </details>` : null}
      </div>`}
  <//>`;
}

export function RequestFacts({ r, by }) {
  const rows = [
    ['Asked by', by],
    ['Group', r.organization],
    ['Contact', [r.contact_name, r.contact_email, r.contact_phone].filter(Boolean).join(', ')],
    ['What it is', r.what],
    ['Her part', r.her_role],
    ['Crowd', r.crowd],
    ['Others there', r.others],
    ['Press', r.press],
    ['Flexible on time', r.flexible],
    ['Answer by', r.answer_by],
    ['Notes', r.notes],
  ].filter(([, v]) => v);
  return html`<${KeyValue} items=${rows.map(([label, value]) => ({ label, value }))} />`;
}

// ---- add and edit ----

/** "10pm to 1am" runs past midnight; "2pm to 1pm" is a mistake. */
export const overnight = (start, end) => !!start && !!end && start >= '12:00' && end <= '06:00';
/** The end time once the start moves to `start`: it lasts as long as it did. */
export function movedEnd(f, start, fallback = 60) {
  const length = f.start_time && f.end_time ? (minutesOf(f.end_time) - minutesOf(f.start_time) + 24 * 60) % (24 * 60) || fallback : fallback;
  const at = minutesOf(start) + length;
  if (at < 24 * 60) return hmOf(at);
  return overnight(start, hmOf(at - 24 * 60)) ? hmOf(at - 24 * 60) : '23:59';
}
const daysApart = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
/** It runs into the next morning and no further. */
export const isOvernight = (e) => !e.all_day && daysApart(e.start_date, e.end_date) === 1 && e.end_time <= e.start_time;
/** The day something with a time ends on, once it starts on `date`. One that lasts longer than a night (`event`, as it
 *  was) keeps how many days it lasts. */
export function endDay(date, start, end, event) {
  if (event && !isOvernight(event) && event.end_date !== event.start_date) return addDays(date, daysApart(event.start_date, event.end_date));
  return overnight(start, end) ? addDays(date, 1) : date;
}

function blankForm(init = {}) {
  return {
    title: '', type_key: 'other', date: init.date || todayKey(), all_day: false, start_time: init.start_time || '09:00',
    end_time: init.end_time || '', end_date: '', status: 'confirmed', location: '', address: '', link: '', notes: '',
    travel_before_min: 0, travel_after_min: 0, goal_cents: null, refcode: '', form_name: '', call_sheet_id: '', staff_lead_id: '',
    private: false, briefing: {}, calendar_id: '', repeat: null, tone: '', for_user_id: '', ...init,
  };
}

function fromEvent(e) {
  return blankForm({
    title: e.title, type_key: e.type_key, date: e.start_date, all_day: e.all_day, start_time: e.start_time || '09:00',
    end_time: e.end_time || '', end_date: e.end_date !== e.start_date ? e.end_date : '', status: e.status === 'tentative' ? 'tentative' : 'confirmed',
    location: e.location || '', address: e.address || '', link: e.link || '', notes: e.notes || '',
    travel_before_min: e.travel_before_min || 0, travel_after_min: e.travel_after_min || 0, goal_cents: e.goal_cents,
    refcode: e.refcode || '', form_name: e.form_name || '', call_sheet_id: e.call_sheet_id || '', staff_lead_id: e.staff_lead_id || '',
    private: e.private, briefing: { ...(e.briefing || {}) },
    repeat: e.series && !e.series.detached ? e.series.repeat : null, tone: e.own_tone || '', for_user_id: e.for_user_id || '',
  });
}

const TIME_KEYS = ['date', 'all_day', 'start_time', 'end_time', 'end_date'];

/** The form as the server wants it. */
function toBody(f, event) {
  const body = { ...f };
  if (!body.end_time) delete body.end_time;
  if (!body.end_date) body.end_date = '';
  // A time's last day moves with the day it starts on (the box for it is only there for all day).
  if (!body.all_day) body.end_date = endDay(f.date, f.start_time, body.end_time, event && !event.all_day ? event : null);
  if (!body.all_day && !body.end_time) body.end_date = '';
  if (body.all_day) { delete body.start_time; delete body.end_time; }
  if (!body.calendar_id) delete body.calendar_id;
  body.goal_cents = f.goal_cents ?? null;
  return body;
}

/** `event` edits it; otherwise adds one starting from `initial` ({ date, start_time, end_time, all_day }). */
export function EventForm({ open, event, initial, onClose, onSaved }) {
  const session = useSession();
  const types = useTypes();
  const people = usePeople();
  const sheets = useApi(open && session.can('edit_schedule') ? '/api/schedule/call-sheets' : null, { skip: !open, quiet: true });
  const cals = useApi(open ? '/api/schedule/calendars' : null, { skip: !open });
  const [f, setF] = useState(() => (event ? fromEvent(event) : blankForm(initial)));
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState('basics');
  // Filled in before the sheet can be typed in (a later reset would wipe what was just typed).
  useLayoutEffect(() => { if (open) { setF(event ? fromEvent(event) : blankForm(initial)); setErr(null); setTab('basics'); } }, [open, event?.id, initial?.date, initial?.start_time]);
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }));
  const setB = (k) => (v) => setF((s) => ({ ...s, briefing: { ...s.briefing, [k]: v } }));
  const canPrivate = ['owner', 'admin', 'candidate'].includes(session.user?.role);
  const writable = (cals.data?.items || []).filter((c) => c.provider === 'google' && ['owner', 'writer'].includes(c.access));
  const t = types.byKey[f.type_key];

  function pickType(k) {
    setF((s) => {
      const n = { ...s, type_key: k };
      const tt = types.byKey[k];
      if (tt && !event) {
        if (tt.default_minutes === 0) n.all_day = true;
        else if (s.start_time) n.end_time = hmOf(minutesOf(s.start_time) + tt.default_minutes);
      }
      return n;
    });
  }

  async function save() {
    if (!f.title.trim() || !f.date) { setTab('basics'); return setErr(f.title.trim() ? 'Please pick a date.' : 'Please type what it is.'); }
    const body = toBody(f, event);
    if (event) {
      // Send only what was changed here, so a change someone else saved while this was open is not undone.
      const was = toBody(fromEvent(event), event);
      const same = (k) => JSON.stringify(body[k] ?? null) === JSON.stringify(was[k] ?? null);
      const timed = TIME_KEYS.some((k) => !same(k));
      for (const k of Object.keys(body)) if (TIME_KEYS.includes(k) ? !timed : same(k)) delete body[k];
      if (!Object.keys(body).length) return onClose();
    }
    const inSeries = event?.series && !event.series.detached;
    if (inSeries) {
      const scope = await askScope({ verb: 'change' });
      if (!scope) return;
      body.scope = scope;
      if (scope === 'one') delete body.repeat;
    } else if (event) delete body.repeat;
    if (!body.repeat) delete body.repeat;
    setBusy(true); setErr(null);
    try {
      const saved = event ? await api.patch(`/api/schedule/events/${event.id}`, body, { quiet: true }) : await api.post('/api/schedule/events', body, { quiet: true });
      toast(event ? 'Saved' : 'Added to the schedule', { tone: 'good' });
      onSaved?.(saved);
      onClose();
    } catch (e2) {
      setErr(e2.message || 'That could not be saved.');
    } finally { setBusy(false); }
  }

  const footer = html`<${Stack} row gap=${2}><${Button} variant="primary" onClick=${save} disabled=${busy}>${event ? 'Save' : 'Add to schedule'}<//><${Button} variant="ghost" onClick=${onClose}>Cancel<//><//>`;
  return html`<${Sheet} open=${open} onClose=${onClose} size="lg" title=${event ? 'Edit event' : 'New event'} footer=${footer}>
    <div class="sch-form">
      ${err ? html`<${Callout} tone="bad" icon="circle-alert">${err}<//>` : null}
      <${Segmented} full label="Part of the form" value=${tab} onChange=${setTab}
        options=${[{ value: 'basics', label: 'Basics' }, { value: 'briefing', label: 'Briefing' }, { value: 'money', label: 'Money and calls' }]} />
      ${tab === 'basics' ? html`
        <${Field} label="What is it?"><${Input} value=${f.title} onInput=${set('title')} placeholder="Coffee with the Main Street merchants" maxLength=${200} autofocus onEnter=${() => { if (!busy) save(); }} /><//>
        <div class="sch-grid2">
          <${Field} label="Type"><${Select} value=${f.type_key} onChange=${pickType} options=${types.items.filter((x) => !x.archived || x.key === f.type_key).map((x) => ({ value: x.key, label: x.label }))} /><//>
          <${Field} label="Status"><${Segmented} value=${f.status} onChange=${set('status')} options=${[{ value: 'confirmed', label: 'Confirmed' }, { value: 'tentative', label: 'Hold' }]} /><//>
        </div>
        <div class="sch-grid3">
          <${Field} label="Date"><${DateInput} value=${f.date} onChange=${set('date')} /><//>
          ${f.all_day ? html`<${Field} label="Last day" optional><${DateInput} value=${f.end_date} onChange=${set('end_date')} min=${f.date} /><//>` : html`
            <${Field} label="Starts"><${TimeInput} value=${f.start_time} onChange=${(v) => setF((s) => ({ ...s, start_time: v, end_time: movedEnd(s, v, t?.default_minutes || 60) }))} step=${900} /><//>`}
          ${f.all_day ? null : html`<${Field} label="Ends"><${TimeInput} value=${f.end_time} onChange=${set('end_time')} step=${900} /><//>`}
        </div>
        <${Toggle} checked=${f.all_day} onChange=${set('all_day')} label="All day" />
        ${!event || event.series?.read_only === false ? html`<${RepeatPicker} value=${f.repeat} onChange=${set('repeat')} date=${f.date} />` : null}
        <div class="sch-grid2">
          <${Field} label="On whose schedule" optional><${Select} value=${f.for_user_id} onChange=${set('for_user_id')} options=${[{ value: '', label: 'The campaign' }, ...people.map((p) => ({ value: p.id, label: p.name }))]} /><//>
          <${Field} label="Colour" optional hint=${f.tone ? '' : "Using the type's colour."}><${TonePicker} value=${f.tone || t?.tone} onChange=${set('tone')} /><//>
        </div>
        <div class="sch-grid2">
          <${Field} label="Place" optional><${Input} value=${f.location} onInput=${set('location')} placeholder="Corner Cafe" maxLength=${200} onEnter=${() => { if (f.title.trim() && !busy) save(); }} /><//>
          <${Field} label="Address" optional hint="For directions and drive time warnings."><${Input} value=${f.address} onInput=${set('address')} placeholder="12 Main St" maxLength=${300} /><//>
        </div>
        <${Field} label="Video or phone link" optional><${Input} value=${f.link} onInput=${set('link')} placeholder="https://" inputMode="url" /><//>
        <div class="sch-grid2">
          <${Field} label="Drive there (minutes)" hint="Sets the Leave by time."><${Input} type="number" min="0" max="600" value=${String(f.travel_before_min || 0)} onInput=${(v) => set('travel_before_min')(Number(v) || 0)} /><//>
          <${Field} label="Drive after (minutes)" optional><${Input} type="number" min="0" max="600" value=${String(f.travel_after_min || 0)} onInput=${(v) => set('travel_after_min')(Number(v) || 0)} /><//>
        </div>
        <${Field} label="Staff lead" optional><${Select} value=${f.staff_lead_id} onChange=${set('staff_lead_id')} options=${[{ value: '', label: 'Nobody yet' }, ...people.map((p) => ({ value: p.id, label: p.name }))]} /><//>
        ${!event && writable.length ? html`<${Field} label="Where it goes"><${Select} value=${f.calendar_id} onChange=${set('calendar_id')}
            options=${[{ value: '', label: 'The usual Google calendar' }, ...writable.map((c) => ({ value: c.id, label: c.name })), { value: 'hq', label: 'Only in Campaign HQ' }]} /><//>` : null}
        ${canPrivate ? html`<${Toggle} checked=${f.private} onChange=${set('private')} label="Private" hint="Only the candidate and admins see what it is. Everyone else sees Busy." />` : null}
        <${Field} label="Notes" optional><${Textarea} value=${f.notes} onInput=${set('notes')} rows=${3} maxLength=${5000} /><//>
      ` : tab === 'briefing' ? html`
        <p class="sch-muted">Write it for the candidate reading it in the car. Plain sentences; one thing per line.</p>
        ${BRIEF.map(([k, label]) => html`<${Field} label=${label} optional><${Textarea} value=${f.briefing[k] || ''} onInput=${setB(k)} rows=${k === 'run_of_show' || k === 'talking_points' ? 4 : 2} maxLength=${5000} autosize /><//>`)}
      ` : html`
        <${Field} label="Fundraising goal" optional><${MoneyInput} cents=${f.goal_cents} onChange=${set('goal_cents')} /><//>
        <div class="sch-grid2">
          <${Field} label="Link tag (ref code)" optional hint="Gifts with this ActBlue link tag count toward the goal."><${Input} value=${f.refcode} onInput=${set('refcode')} placeholder="houseparty-jan5" maxLength=${100} /><//>
          <${Field} label="Or the ActBlue form" optional><${Input} value=${f.form_name} onInput=${set('form_name')} maxLength=${200} /><//>
        </div>
        <${Field} label="Call sheet for this call time" optional hint="Shows progress and a Start calls button on the event.">
          <${Select} value=${f.call_sheet_id} onChange=${set('call_sheet_id')} options=${[{ value: '', label: 'None' }, ...((sheets.data?.items) || []).map((s) => ({ value: s.id, label: s.name }))]} /><//>
      `}
    </div>
  <//>`;
}

// ---- quick add ----

export function QuickAdd({ onAdded, compact }) {
  const phone = usePhone();
  const [text, setText] = useState('');
  const [prev, setPrev] = useState(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);
  useEffect(() => {
    clearTimeout(timer.current);
    if (text.trim().length < 3) { setPrev(null); return undefined; }
    timer.current = setTimeout(() => {
      api.post('/api/schedule/quick', { text, preview: true }, { quiet: true }).then(setPrev, () => setPrev(null));
    }, 300);
    return () => clearTimeout(timer.current);
  }, [text]);
  async function add(ev) {
    ev?.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    try {
      const r = await api.post('/api/schedule/quick', { text });
      setText(''); setPrev(null);
      toast(`Added: ${r.event.title}`, { tone: 'good', action: { label: 'Open', onClick: () => onAdded?.(r.event) } });
      onAdded?.(r.event, true);
    } finally { setBusy(false); }
  }
  const p = prev?.preview;
  return html`<form class=${cx('sch-quick', compact && 'sch-quick--compact')} onSubmit=${add}>
    <div class="sch-quick__row">
      <${Icon} name="square-pen" size=${18} />
      <input class="sch-quick__input" value=${text} onInput=${(e) => setText(e.currentTarget.value)} maxLength="300"
        aria-label="Add by typing" placeholder=${phone ? 'Type to add: Lunch Friday 1pm' : "Type to add: Lunch with the teachers union Friday 1pm for 30 min at Luigi's"} />
      <${Button} type="submit" size="sm" variant="primary" disabled=${busy || !text.trim()}>Add<//>
    </div>
    ${p ? html`<p class="sch-quick__preview" aria-live="polite"><${Meta} parts=${[html`<b>${p.title}</b>`, p.repeat_text || null, p.repeat_text ? `Starting ${whenText(p)}` : whenText(p), p.for_name ? `For ${p.for_name}` : null, p.location, p.type_label]} /></p>` : null}
  </form>`;
}

/** Short facts side by side with a gap between them (no dots), wrapping on small screens. */
export function Meta({ parts, class: c }) {
  const p = (parts || []).filter(Boolean);
  if (!p.length) return null;
  return html`<span class=${cx('sch-meta', c)}>${p.map((x, i) => html`<span key=${i}>${x}</span>`)}</span>`;
}

export function EventChip({ e, onOpen, showTime = true, day }) {
  // On a later day of something that ran past midnight, say when it ends, not when it began the night before.
  const later = day && !e.all_day && day > e.start_date;
  return html`<button type="button" class=${cx('sch-chip', e.status === 'tentative' && 'sch-chip--hold', e.hidden && 'sch-chip--busy')}
      style=${toneStyle(e.tone)} onClick=${(ev) => { ev.stopPropagation(); onOpen(e); }} title=${e.title}>
    ${showTime && !e.all_day ? html`<span class="sch-chip__time">${later ? (day === e.end_date ? `Until ${hm(e.end_time)}` : 'All day') : hm(e.start_time)}</span>` : null}
    <span class="sch-chip__title">${e.status === 'tentative' ? 'Hold: ' : ''}${e.title}</span>
  </button>`;
}

export { Link, navigate };
