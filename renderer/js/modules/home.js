// Home: the page Euclidean opens on. Today's reminders and events, the Team chat, money at a glance, every client's
// health, and what's waiting. Everything on it is clickable and goes to the page that does the work.
import { html, useState, useStore, useApi, useEvent, Button, act, toast, navigate, promptDialog } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { money, ago, time } from '../lib/format.js';
import * as teamMod from './team.js';

const hello = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const longDate = () => new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const hm12 = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'}`; };

export function Home() {
  const boot = useStore((s) => s.boot);
  const { data: h, reload } = useApi('/api/home', ['calendar', 'team', 'clients', 'invoices', 'posts', 'approval', 'message', 'assets', 'notification']);
  const [text, setText] = useState('');
  const quick = () => { const t = text.trim(); if (!t) return; setText(''); act(() => api.post(/^\s*(\/?remind|reminder)/i.test(t) ? '/api/reminders' : '/api/calendar/quick', { text: t }), { ok: (r) => `${r.kind === 'reminder' ? 'Reminder' : 'On the calendar'}: ${r.title} · ${r.date}${r.time ? ` ${hm12(r.time)}` : ''}` }).then(reload); };
  if (!h) return html`<div class="page"><div class="hm-head"><h1>${hello()}</h1></div></div>`;
  const name = (boot?.user?.name || '').split(' ')[0];
  const w = h.waiting; const m = h.money;
  const Team = teamMod.TeamWidget;
  return html`<div class="page hm">
    <div class="hm-head">
      <div class="grow"><h1>${hello()}${name ? `, ${name}` : ''}</h1><div class="sub">${longDate()} · ${h.reminders.length ? `${h.reminders.length} reminder${h.reminders.length > 1 ? 's' : ''} today` : 'nothing due'} · ${h.events.length} on the calendar · ${w.approvals ? `${w.approvals} waiting for approval` : 'approvals clear'}</div></div>
      <div class="hm-quick"><${Icon} name="plus" size=${15} /><input class="input" placeholder="Remind me tomorrow 9am to invoice Stringer · Lunch with Ben Friday 1pm" value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && quick()} aria-label="Add a reminder or event" /><${Button} size="sm" kind="primary" disabled=${!text.trim()} onClick=${quick}>Add</${Button}></div>
    </div>
    <div class="grid c4 hm-tiles">
      <${Tile} tone="gold" label="Due today" v=${h.reminders.length} d=${h.reminders.filter((x) => x.overdue).length ? `${h.reminders.filter((x) => x.overdue).length} overdue` : h.upcoming.length ? `${h.upcoming.length} coming up` : 'all clear'} to="/calendar" />
      <${Tile} tone="moss" label="Waiting on you" v=${w.approvals + w.unread + w.team} d=${[w.approvals && `${w.approvals} approvals`, w.unread && `${w.unread} unread`, w.team && `${w.team} in Team`].filter(Boolean).join(' · ') || 'nothing'} to=${w.approvals ? '/approvals' : w.unread ? '/messages' : '/team'} />
      <${Tile} tone="rose" label="Monthly recurring" v=${money(m.mrr)} d=${`${money(m.arr)} a year · ${h.clients.filter((c) => c.status === 'active').length} active clients`} to="/finance" />
      <${Tile} tone=${m.overdue.length ? 'coral' : 'teal'} label="Outstanding" v=${money(m.outstanding)} d=${m.overdue.length ? `${m.overdue.length} overdue · ${money(m.overdue.reduce((t, i) => t + Number(i.amount || 0), 0))}` : `${money(m.paidMonth)} paid this month`} to="/finance" />
    </div>
    <div class="hm-cols">
      <div class="col" style="gap:14px;min-width:0">
        <div class="panel"><div class="panel-head"><h4 class="grow">Today</h4><a href="#/calendar">Calendar</a></div>
          <div class="list">
            ${h.reminders.map((x) => html`<${ReminderRow} key=${x.id} x=${x} reload=${reload} />`)}
            ${h.events.map((e) => html`<div class="list-row click" key=${e.id} onClick=${() => navigate(`/calendar?day=${e.date}&event=${e.id}`)}><span class=${`hm-dot ${e.color}`} /><span class="tnum muted" style="width:110px">${e.allDay ? 'All day' : `${hm12(e.time)}`}</span><span class="grow ellipsis">${e.title}</span>${e.location ? html`<span class="faint ellipsis" style="max-width:200px">${e.location}</span>` : null}${e.remind != null ? html`<span class="faint" title="Rings before it starts"><${Icon} name="bell" size=${13} /></span>` : null}</div>`)}
            ${!h.reminders.length && !h.events.length ? html`<div class="list-row faint">Nothing today. Type a reminder above, or add to the calendar.</div>` : null}
          </div></div>
        <div class="panel"><div class="panel-head"><h4 class="grow">Clients</h4><span class="faint" style="font-size:var(--fs-xs)">${h.clients.length} · click one to open it</span><a href="#/clients">All clients</a></div>
          <div class="table-wrap"><table class="table hm-clients"><thead><tr><th>Client</th><th>Needs</th><th class="num">Retainer</th><th class="num">Owed</th><th class="num">Posts 7d</th><th class="num">Views 7d</th><th>Last post</th><th>Last footage</th></tr></thead><tbody>
            ${h.clients.map((c) => html`<tr class="click" key=${c.id} onClick=${() => navigate(`/clients/${c.id}`)}><td><b>${c.name}</b>${c.status !== 'active' ? html` <span class="badge">${c.status}</span>` : ''}</td><td>${c.flags.length ? c.flags.map((f) => html`<span class=${'badge ' + f.tone} style="margin-right:4px">${f.text}</span>`) : html`<span class="badge moss">All good</span>`}</td><td class="num tnum">${money(c.monthly)}</td><td class=${'num tnum' + (c.overdue ? ' hm-bad' : '')}>${c.outstanding ? money(c.outstanding) : '—'}</td><td class="num tnum">${c.publishedWeek}</td><td class="num tnum">${c.weekViews ? c.weekViews.toLocaleString() : '—'}</td><td class="faint">${c.lastPost ? ago(c.lastPost) : 'never'}</td><td class="faint">${c.lastFootage ? ago(c.lastFootage) : 'none'}</td></tr>`)}
            ${!h.clients.length ? html`<tr><td colspan="8" class="faint">No clients yet. <a href="#/clients">Add the first one.</a></td></tr>` : null}
          </tbody></table></div></div>
      </div>
      <div class="col" style="gap:14px;min-width:0">
        ${Team ? html`<${Team} />` : html`<div class="panel"><div class="panel-head"><h4 class="grow">Team</h4><a href="#/team">Open</a></div><div class="list"><div class="list-row faint">The Team chat is on its way.</div></div></div>`}
        <div class="panel"><div class="panel-head"><h4 class="grow">Money</h4><a href="#/finance">Finance</a></div>
          <div class="list">
            ${m.overdue.map((i) => html`<div class="list-row click" key=${i.id} onClick=${() => navigate('/finance')}><span class="badge coral">Overdue</span><span class="grow ellipsis"><b>${i.clientName}</b> · ${i.number} · due ${i.dueDate}</span><b class="tnum">${money(i.amount)}</b></div>`)}
            ${m.open.map((i) => html`<div class="list-row click" key=${i.id} onClick=${() => navigate('/finance')}><span class="badge gold">Sent</span><span class="grow ellipsis"><b>${i.clientName}</b> · ${i.number} · due ${i.dueDate || 'soon'}</span><span class="tnum">${money(i.amount)}</span></div>`)}
            ${!m.overdue.length && !m.open.length ? html`<div class="list-row faint">No invoices outstanding.</div>` : null}
            ${m.renewals.map((r) => html`<div class="list-row click" key=${r.id} onClick=${() => navigate(`/clients/${r.id}`)}><span class="badge lav">Renews</span><span class="grow ellipsis"><b>${r.name}</b> · ${r.date}</span><span class="tnum">${money(r.amount)}</span></div>`)}
            <div class="list-row"><span class="grow faint">Profit so far this month</span><b class="tnum">${money(m.profit)}</b></div>
          </div></div>
        ${h.upcoming.length ? html`<div class="panel"><div class="panel-head"><h4 class="grow">Coming up</h4></div><div class="list">${h.upcoming.map((x) => html`<div class="list-row click" key=${x.id} onClick=${() => navigate(`/calendar?day=${x.date}&event=${x.id}`)}><span class="tnum muted" style="width:150px">${x.date.slice(5).replace('-', '/')} ${x.allDay ? '' : hm12(x.time)}</span><span class="grow ellipsis">${x.title}</span><span class="faint"><${Icon} name="bell" size=${13} /></span></div>`)}</div></div>` : null}
        <div class="panel"><div class="panel-head"><h4 class="grow">Waiting</h4></div><div class="list">
          <div class="list-row click" onClick=${() => navigate('/approvals')}><span class="grow">Approvals</span><b class="tnum">${w.approvals}</b></div>
          <div class="list-row click" onClick=${() => navigate('/messages')}><span class="grow">Unread from clients</span><b class="tnum">${w.unread}</b></div>
          <div class="list-row click" onClick=${() => navigate('/calendar')}><span class="grow">Posts going out today</span><b class="tnum">${w.postsToday}</b></div>
          <div class="list-row click" onClick=${() => navigate('/notifications')}><span class="grow">Unread notifications</span><b class="tnum">${w.notices}</b></div>
        </div></div>
      </div>
    </div>
  </div>`;
}

function Tile({ tone, label, v, d, to }) {
  return html`<div class=${`panel kpi click hm-tile ${tone}`} onClick=${() => navigate(to)}><div class="eyebrow">${label}</div><div class="v">${v}</div><div class="d">${d}</div></div>`;
}

/** One reminder on Home or the calendar's list: Done, Snooze, open. */
export function ReminderRow({ x, reload }) {
  const done = (e) => { e.stopPropagation(); act(() => api.post(`/api/reminders/${x.id}/done`, { done: !x.done }), { sound: 'confirm' }).then(reload); };
  const snooze = async (e) => { e.stopPropagation(); const v = await promptDialog({ title: `Snooze "${x.title}"`, label: 'Minutes from now (10, 60, 1440 = tomorrow)', value: '60', confirm: 'Snooze' }); if (v != null && Number(v)) act(() => api.post(`/api/reminders/${x.id}/snooze`, { minutes: Number(v) }), { ok: `Rings again in ${Number(v)} min` }).then(reload); };
  return html`<div class=${'list-row click hm-rem' + (x.overdue ? ' overdue' : '') + (x.done ? ' done' : '')} onClick=${() => navigate(`/calendar?day=${x.date}&event=${x.id}`)}>
    <button class="hm-check" title=${x.done ? 'Not done' : 'Done'} onClick=${done}>${x.done ? html`<${Icon} name="check" size=${13} />` : null}</button>
    <span class="tnum muted" style="width:110px">${x.overdue ? `${x.date.slice(5).replace('-', '/')} ` : ''}${x.allDay ? 'Today' : hm12(x.time)}</span>
    <span class="grow ellipsis">${x.title}${x.overdue ? html` <span class="badge coral">Overdue</span>` : ''}</span>
    ${x.kind === 'reminder' ? html`<span class="badge gold"><${Icon} name="bell" size=${11} /> Reminder</span>` : html`<span class="faint"><${Icon} name="bell" size=${13} /></span>`}
    ${!x.done ? html`<${Button} size="sm" kind="ghost" icon="clock" title="Snooze" onClick=${snooze} />` : null}
  </div>`;
}
