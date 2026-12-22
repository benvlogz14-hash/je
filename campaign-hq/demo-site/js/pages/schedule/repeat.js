// Schedule: repeating things. The Repeats picker (used by the event form and routines), the "this one, this and
// following, or all" question, and the small "Add to schedule" button other pages use to put something on the week.

import { html, render, useState } from '../../lib/html.js';
import { api } from '../../lib/api.js';
import { Sheet, Button, Field, Select, Input, DateInput, Segmented, Stack, Icon, Popover, TimeInput, toast, cx } from '../../ui/index.js';
import { todayKey } from '../../lib/format.js';
import { useSession } from '../../lib/store.js';

export const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_SHORT = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const DAY_LONG = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

/** The day key ("mon") a YYYY-MM-DD date falls on. */
export function dayKeyOf(date) {
  const [y, m, d] = date.split('-').map(Number);
  return DAY_KEYS[(new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7];
}

const ORD = ['first', 'second', 'third', 'fourth', 'last'];
function nthOf(date) {
  const d = Number(date.slice(8, 10));
  const k = Math.ceil(d / 7);
  return k >= 5 ? 'last' : ORD[k - 1];
}

/** A plain sentence for the picker's value, worked out here so it shows while typing. */
export function repeatWords(r, date) {
  if (!r) return 'Does not repeat';
  const n = Number(r.interval) || 1;
  const days = (r.days?.length ? r.days : [dayKeyOf(date)]).slice().sort((a, b) => DAY_KEYS.indexOf(a) - DAY_KEYS.indexOf(b)).map((d) => DAY_LONG[d]);
  const list = days.length > 1 ? `${days.slice(0, -1).join(', ')} and ${days[days.length - 1]}` : days[0];
  let s;
  if (r.every === 'day') s = n === 1 ? 'Every day' : `Every ${n} days`;
  else if (r.every === 'weekday') s = 'Every weekday';
  else if (r.every === 'week') s = n === 1 ? `Every ${list}` : n === 2 ? `Every other week on ${list}` : `Every ${n} weeks on ${list}`;
  else if (r.every === 'month') {
    const what = r.monthly === 'nth' ? `the ${nthOf(date)} ${DAY_LONG[dayKeyOf(date)]}` : r.monthly === 'last' ? 'the last day' : `day ${Number(date.slice(8, 10))}`;
    s = `${n === 1 ? 'Every month' : `Every ${n} months`} on ${what}`;
  } else s = n === 1 ? 'Every year' : `Every ${n} years`;
  if (r.count) s += `, ${r.count} times`;
  else if (r.until) s += `, until ${r.until}`;
  return s;
}

/** value: null (does not repeat) or { every, interval, days, monthly, until, count }. `date` is the first day. */
export function RepeatPicker({ value, onChange, date, allowNone = true }) {
  const r = value;
  const every = r ? r.every : '';
  const set = (patch) => onChange({ ...(r || { every: 'week', interval: 1, days: [dayKeyOf(date)], monthly: 'date' }), ...patch });
  const pick = (v) => {
    if (!v) return onChange(null);
    if (v === 'weekday') return onChange({ every: 'weekday', interval: 1, days: ['mon', 'tue', 'wed', 'thu', 'fri'], monthly: 'date', until: r?.until || null, count: r?.count || null });
    set({ every: v, interval: 1, days: v === 'week' ? (r?.days?.length && r.every === 'week' ? r.days : [dayKeyOf(date)]) : [] });
  };
  const ends = !r ? 'never' : r.count ? 'count' : r.until ? 'until' : 'never';
  const toggleDay = (d) => {
    const days = new Set(r.days || []);
    if (days.has(d)) days.delete(d); else days.add(d);
    if (!days.size) days.add(dayKeyOf(date));
    set({ days: DAY_KEYS.filter((k) => days.has(k)) });
  };
  return html`<div class="sch-repeat">
    <${Field} label="Repeats">
      <${Select} value=${every} onChange=${pick} options=${[
        ...(allowNone ? [{ value: '', label: 'Does not repeat' }] : []),
        { value: 'day', label: 'Every day' },
        { value: 'weekday', label: 'Every weekday (Monday to Friday)' },
        { value: 'week', label: 'Every week, on chosen days' },
        { value: 'month', label: 'Every month' },
        { value: 'year', label: 'Every year' },
      ]} />
    <//>
    ${r && (r.every === 'day' || r.every === 'week' || r.every === 'month') ? html`<${Field} label=${r.every === 'day' ? 'How many days apart' : r.every === 'week' ? 'How many weeks apart' : 'How many months apart'}>
        <${Select} value=${String(r.interval || 1)} onChange=${(v) => set({ interval: Number(v) })}
          options=${[1, 2, 3, 4, 6].map((n) => ({ value: String(n), label: n === 1 ? (r.every === 'day' ? 'Every day' : r.every === 'week' ? 'Every week' : 'Every month') : r.every === 'week' && n === 2 ? 'Every other week' : `Every ${n} ${r.every}s` }))} />
      <//>` : null}
    ${r && r.every === 'week' ? html`<div class="sch-days" role="group" aria-label="On these days">
        ${DAY_KEYS.map((d) => html`<button type="button" class=${cx('sch-daybtn', r.days?.includes(d) && 'is-on')} aria-pressed=${!!r.days?.includes(d)}
          onClick=${() => toggleDay(d)} aria-label=${DAY_LONG[d]}>${DAY_SHORT[d]}</button>`)}
      </div>` : null}
    ${r && r.every === 'month' ? html`<${Segmented} label="Which day of the month" size="sm" value=${r.monthly || 'date'} onChange=${(v) => set({ monthly: v })}
        options=${[{ value: 'date', label: `Day ${Number(date.slice(8, 10))}` }, { value: 'nth', label: `The ${nthOf(date)} ${DAY_SHORT[dayKeyOf(date)]}` }, { value: 'last', label: 'Last day' }]} />` : null}
    ${r ? html`<div class="sch-grid2">
        <${Field} label="Ends">
          <${Select} value=${ends} onChange=${(v) => set({ until: v === 'until' ? (r.until || addWeeks(date, 8)) : null, count: v === 'count' ? (r.count || 10) : null })}
            options=${[{ value: 'never', label: 'Keeps going' }, { value: 'until', label: 'On a date' }, { value: 'count', label: 'After a number of times' }]} />
        <//>
        ${ends === 'until' ? html`<${Field} label="Last day"><${DateInput} value=${r.until} min=${date} onChange=${(v) => set({ until: v })} /><//>`
        : ends === 'count' ? html`<${Field} label="How many times"><${Input} type="number" min="1" max="500" value=${String(r.count)} onInput=${(v) => set({ count: Math.max(1, Math.min(500, Number(v) || 1)) })} /><//>` : html`<span></span>`}
      </div>` : null}
    ${r ? html`<p class="sch-muted sch-repeat__words"><${Icon} name="repeat" size=${14} /> ${repeatWords(r, date)}</p>` : null}
  </div>`;
}

function addWeeks(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 7 * n)).toISOString().slice(0, 10);
}

/**
 * For a day of something that repeats: "Just this day", "This and the days after" or "Every day of it".
 * Resolves 'one' | 'following' | 'all', or null when cancelled.
 */
export function askScope({ verb = 'change', title } = {}) {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const done = (v) => { resolve(v); setTimeout(() => { render(null, host); host.remove(); }, 250); };
    function Ask() {
      const [open, setOpen] = useState(true);
      const pick = (v) => { setOpen(false); done(v); };
      const verbIng = verb === 'delete' ? 'Delete' : verb === 'move' ? 'Move' : 'Change';
      return html`<${Sheet} open=${open} onClose=${() => pick(null)} size="sm" title=${title || `${verbIng} a repeating event`} class="sch-scope">
        <p class="sch-muted">This happens more than once. Which days should this ${verb === 'delete' ? 'delete' : verb === 'move' ? 'move' : 'change'}?</p>
        <div class="sch-scope__opts">
          <${Button} variant="primary" onClick=${() => pick('one')} data-autofocus="">Just this day<//>
          <${Button} onClick=${() => pick('following')}>This and the days after<//>
          <${Button} onClick=${() => pick('all')}>Every day of it<//>
          <${Button} variant="ghost" onClick=${() => pick(null)}>Cancel<//>
        </div>
      <//>`;
    }
    render(html`<${Ask} />`, host);
  });
}

/**
 * "Add to schedule" for other pages: a small button with a day and a time. `kind` is task | pledge | call_item |
 * conversation, `id` the thing. It goes on Campaign HQ's schedule (never Google), once: pushed again it moves.
 */
export function AddToSchedule({ kind, id, label = 'Add to schedule', size = 'sm', variant, defaultDate, defaultTime = '10:00', onDone }) {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(defaultDate || '');
  const [time, setTime] = useState(defaultTime);
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try {
      const r = await api.post('/api/schedule/push', { kind, id, date: date || undefined, start_time: time || undefined });
      setOpen(false);
      toast(r.new ? `On the schedule for ${r.event.start_date}` : `Moved on the schedule to ${r.event.start_date}`, {
        tone: 'good', action: { label: 'Open', onClick: () => { location.hash = `#/schedule?view=day&date=${r.event.start_date}&event=${r.event.id}`; } },
      });
      onDone?.(r.event);
    } finally { setBusy(false); }
  }
  if (!session.can('edit_schedule')) return null;
  return html`<${Popover} open=${open} onOpenChange=${setOpen} label=${label} class="sch-push"
      trigger=${html`<${Button} size=${size} variant=${variant} icon="calendar-plus">${label}<//>`}>
    <div class="sch-push__body" style="display:flex;flex-direction:column;gap:8px;padding:8px;min-width:240px">
      <${Field} label="Day" hint="Left empty: its due day, else the next weekday."><${DateInput} value=${date} min=${todayKey()} onChange=${setDate} /><//>
      <${Field} label="Time"><${TimeInput} value=${time} step=${900} onChange=${setTime} /><//>
      <${Stack} row gap=${2}><${Button} variant="primary" size="sm" onClick=${go} disabled=${busy}>Put it on the schedule<//><${Button} size="sm" variant="ghost" onClick=${() => setOpen(false)}>Cancel<//><//>
    </div>
  <//>`;
}
