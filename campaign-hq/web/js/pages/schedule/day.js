// Schedule, Day sheet (/schedule/day?date=YYYY-MM-DD): the whole day on paper. Every stop in order with when to leave,
// where to go, who to find and what to say. Print it, or read it on the phone.

import { html } from '/js/lib/html.js';
import { useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { todayKey, money, plural } from '/js/lib/format.js';
import { Page, Button, IconButton, DateInput, EmptyState, Skeleton, Icon, Badge, Stack } from '/js/ui/index.js';
import { LIVE, addDays, niceDay, monthName, dayNum, hm, leaveText, mins, toneStyle, Warnings, BRIEF_FIELDS, StatusBadge, Meta } from './shared.js';

/** "Eastern Standard Time" for "America/New_York"; the place name if the browser has no name for it. */
function zoneName(tz) {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'long' }).formatToParts(new Date()).find((x) => x.type === 'timeZoneName');
    if (part && !/^GMT/.test(part.value)) return part.value;
  } catch { /* an unknown zone name falls through */ }
  return String(tz || '').replace(/_/g, ' ');
}

function clock(iso, tz) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz || undefined }).format(new Date(iso)).replace(':00', '');
}

export default function DaySheetPage() {
  useCss('/css/pages/schedule.css');
  const session = useSession();
  const route = useRoute();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(route.query?.date || '') ? route.query.date : todayKey();
  const r = useApi('/api/schedule/daysheet', { params: { date }, live: LIVE });
  const d = r.data && r.data.date === date ? r.data : null;
  const go = (k) => setQuery({ date: k });

  const actions = html`<${Button} variant="primary" icon="printer" onClick=${() => window.print()}>Print<//>`;
  return html`<${Page} title="Day sheet" subtitle="The day in order, ready to print or read in the car." actions=${actions}
      back=${session.simple ? { href: '/schedule', label: 'Calendar' } : undefined}>
    <div class="sch-day">
      <div class="sch-day__bar sch-noprint">
        <${IconButton} icon="chevron-left" label="Day before" onClick=${() => go(addDays(date, -1))} />
        <${DateInput} value=${date} onChange=${(v) => v && go(v)} aria-label="Day" />
        <${IconButton} icon="chevron-right" label="Day after" onClick=${() => go(addDays(date, 1))} />
        <${Button} size="sm" variant="ghost" onClick=${() => go(todayKey())}>Today<//>
      </div>
      ${!d ? html`<div class="sch-stack"><${Skeleton} h=${90} /><${Skeleton} h=${200} /><${Skeleton} h=${200} /></div>` : html`
        <header class="sch-day__head">
          <p class="sch-day__campaign">${session.campaign?.name || ''}</p>
          <h2 class="sch-day__date">${d.weekday}, ${monthName(date)} ${dayNum(date)}, ${date.slice(0, 4)}</h2>
          ${d.items.length ? html`<dl class="sch-day__sum">
              ${d.first_leave_by ? html`<div><dt>First leave</dt><dd>${clock(d.first_leave_by, d.time_zone)}</dd></div>` : null}
              ${d.first_start ? html`<div><dt>First stop</dt><dd>${clock(d.first_start, d.time_zone)}</dd></div>` : null}
              ${d.last_end ? html`<div><dt>Done by</dt><dd>${clock(d.last_end, d.time_zone)}</dd></div>` : null}
              <div><dt>Stops</dt><dd>${d.items.length}</dd></div>
              ${d.drive_minutes ? html`<div><dt>Driving</dt><dd>${mins(d.drive_minutes)}</dd></div>` : null}
            </dl>` : null}
          ${!session.simple && (d.day_warnings || []).length ? html`<div class="sch-warns">${d.day_warnings.map((w) => html`<div class="sch-warn"><${Icon} name="triangle-alert" size=${16} /><span>${w}</span></div>`)}</div>` : null}
        </header>
        ${!d.items.length ? html`<${EmptyState} icon="sun" title=${`Nothing on the schedule ${niceDay(date) === 'Today' ? 'today' : 'that day'}`}
            action=${html`<${Button} href=${session.simple ? "/schedule" : `/schedule?view=day&date=${date}`}>Open the calendar<//>`}>Pick another day above.<//>`
        : html`<ol class="sch-day__list">${d.items.map((e) => html`<li class="sch-stop" style=${toneStyle(e.tone)}>
            <div class="sch-stop__time">
              ${e.all_day ? html`<b>All day</b>` : e.start_date < date ? html`<b>Until ${hm(e.end_time)}</b><span>Started ${niceDay(e.start_date)}</span>` : html`<b>${hm(e.start_time)}</b><span>to ${hm(e.end_time)}</span>`}
              ${e.leave_by && e.start_date >= date ? html`<span class="sch-stop__leave"><${Icon} name="car" size=${14} /> Leave ${leaveText(e)}</span>` : null}
            </div>
            <div class="sch-stop__body">
              <h3 class="sch-stop__title">${e.title} <${StatusBadge} e=${e} /></h3>
              ${e.hidden ? html`<p class="sch-muted">Private time.</p>` : html`
                <p class="sch-stop__meta"><${Meta} parts=${[e.type_label, e.location, e.address]} /></p>
                ${e.travel_before_min && e.start_date >= date ? html`<p class="sch-muted">${mins(e.travel_before_min)} drive before${e.travel_after_min ? `, ${mins(e.travel_after_min)} after` : ''}.</p>` : null}
                ${e.staff_lead_name ? html`<p><b>Staff lead:</b> ${e.staff_lead_name}</p>` : null}
                ${e.link ? html`<p><b>Join:</b> <span class="sch-url">${e.link}</span></p>` : null}
                ${!session.simple && html`<${Warnings} items=${e.warnings} />`}
                ${e.extras?.raised || e.goal_cents ? html`<p><b>Money:</b> ${money(e.extras?.raised?.cents || 0)} raised${e.goal_cents ? ` of ${money(e.goal_cents)}` : ''}${e.extras?.raised ? ` (${plural(e.extras.raised.gifts, 'gift')})` : ''}.</p>` : null}
                ${e.extras?.call_sheet ? html`<p><b>Call sheet:</b> ${e.extras.call_sheet.name}, ${e.extras.call_sheet.called} of ${e.extras.call_sheet.people} called.</p>` : null}
                ${BRIEF_FIELDS.filter(([k]) => e.briefing?.[k]).map(([k, label]) => html`<section class="sch-stop__part"><h4>${label}</h4>
                  ${String(e.briefing[k]).split('\n').map((l) => html`<p>${l}</p>`)}</section>`)}
                ${e.notes ? html`<section class="sch-stop__part"><h4>Notes</h4>${e.notes.split('\n').map((l) => html`<p>${l}</p>`)}</section>` : null}
              `}
            </div>
          </li>`)}</ol>`}
        <p class="sch-day__foot sch-muted">Times are in ${zoneName(d.time_zone)}. Printed from Campaign HQ.</p>
      `}
    </div>
  <//>`;
}
