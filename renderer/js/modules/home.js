// Home: the page Euclidean opens on. Quick actions, a "Do now" list where every row has buttons that do the thing,
// the week ahead, today's reminders and events, the money board (ARR, plans, where it comes from, client toggles),
// every client's health, the Team chat and what's waiting.
import { html, useState, useStore, useApi, Button, act, toast, navigate, promptDialog, confirmDialog } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { money, ago } from '../lib/format.js';
import * as teamMod from './team.js';
import { MoneyBoard } from './moneyboard.js';
import { PostVideo } from './postvideo.js';
import { QuickClient } from './quickclient.js';

const hello = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const longDate = () => new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const hm12 = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'}`; };

export function Home() {
  const boot = useStore((s) => s.boot);
  const owner = boot?.user?.role === 'owner';
  const { data: h, reload } = useApi('/api/home', ['calendar', 'team', 'clients', 'invoices', 'posts', 'approval', 'message', 'conversation', 'assets', 'notification', 'finance']);
  const [text, setText] = useState(''); const [modal, setModal] = useState(null);
  const quick = () => { const t = text.trim(); if (!t) return; setText(''); act(() => api.post(/^\s*(\/?remind|reminder)/i.test(t) ? '/api/reminders' : '/api/calendar/quick', { text: t }), { ok: (r) => `${r.kind === 'reminder' ? 'Reminder' : 'On the calendar'}: ${r.title} · ${r.date}${r.time ? ` ${hm12(r.time)}` : ''}` }).then(reload); };
  const note = async () => { const v = await promptDialog({ title: 'Quick note', label: 'It goes in Notes → Inbox', confirm: 'Save', multiline: true }); if (v) act(() => api.post('/api/notes', { title: v.split('\n')[0].slice(0, 80), body: v }), { ok: 'Saved to Notes' }); };
  const toBen = async () => { const v = await promptDialog({ title: 'Message the Team', label: 'idea: …, handoff: @ben …, or anything', confirm: 'Send' }); if (v) act(() => api.post('/api/team/messages', { text: v }), { ok: 'Sent' }).then(reload); };
  const doAction = async (a) => {
    if (a.route) return navigate(a.route);
    if (a.event === 'post-video') return setModal({ kind: 'post', clientId: a.clientId });
    if (a.confirm && !(await confirmDialog({ title: a.confirm, confirm: a.label, kind: 'moss' }))) return;
    act(() => (a.patch ? api.patch(a.patch, a.body || {}) : api.post(a.post, a.body || {})), { ok: (r) => r?.message || a.ok || 'Done', sound: 'confirm' }).then(reload);
  };
  if (!h) return html`<div class="page"><div class="hm-head"><h1>${hello()}</h1></div></div>`;
  const name = (boot?.user?.name || '').split(' ')[0];
  const w = h.waiting; const Team = teamMod.TeamWidget;
  return html`<div class="page hm">
    <div class="hm-head">
      <div class="grow"><h1>${hello()}${name ? `, ${name}` : ''}</h1><div class="sub">${longDate()} · ${h.todo.length ? `${h.todo.length} thing${h.todo.length > 1 ? 's' : ''} to do` : 'nothing urgent'} · ${h.reminders.length} reminder${h.reminders.length === 1 ? '' : 's'} · ${h.events.length} on the calendar</div></div>
      <div class="hm-quick"><${Icon} name="plus" size=${15} /><input class="input" placeholder="Remind me tomorrow 9am to invoice Oliver · Call with Ben Friday 1pm" value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && quick()} aria-label="Add a reminder or event" /><${Button} size="sm" kind="primary" disabled=${!text.trim()} onClick=${quick}>Add</${Button}></div>
    </div>
    <div class="hm-actions">
      ${owner ? html`<button class="hm-act" onClick=${() => setModal({ kind: 'client' })}><${Icon} name="clients" size=${18} /><span>New client</span></button>` : null}
      <button class="hm-act" onClick=${() => setModal({ kind: 'post' })}><${Icon} name="send" size=${18} /><span>Post a video</span></button>
      <button class="hm-act" onClick=${() => navigate('/calendar')}><${Icon} name="calendar" size=${18} /><span>Calendar</span></button>
      <button class="hm-act" onClick=${note}><${Icon} name="book" size=${18} /><span>Quick note</span></button>
      <button class="hm-act" onClick=${toBen}><${Icon} name="user" size=${18} /><span>Message the Team</span></button>
      ${owner ? html`<button class="hm-act" onClick=${() => navigate('/finance')}><${Icon} name="finance" size=${18} /><span>Invoices</span></button>` : null}
      <button class="hm-act" onClick=${() => navigate('/claude')}><${Icon} name="sparkle" size=${18} /><span>Ask Claude</span></button>
    </div>
    <div class="hm-week">${h.week.map((d, i) => html`<button class=${'hm-day' + (i === 0 ? ' today' : '')} key=${d.date} onClick=${() => navigate(`/calendar?day=${d.date}`)} title=${d.first.join(' · ') || 'Nothing yet'}>
      <span class="dow">${i === 0 ? 'Today' : d.dow}</span><b>${d.day}</b>
      <span class="dots">${d.reminders ? html`<i class="r" title="Reminders">${d.reminders}</i>` : null}${d.events ? html`<i class="e" title="Events">${d.events}</i>` : null}${d.posts ? html`<i class="p" title="Posts">${d.posts}</i>` : null}</span>
      <span class="first ellipsis">${d.first[0] || ''}</span></button>`)}</div>
    <div class="hm-cols">
      <div class="col" style="gap:14px;min-width:0">
        <div class="panel"><div class="panel-head"><h4 class="grow">Do now</h4><span class="faint" style="font-size:var(--fs-xs)">the buttons do it right here</span></div>
          <div class="list">${h.todo.map((t) => html`<div class="list-row hm-todo" key=${t.id}><span class=${'hm-ic ' + t.tone}><${Icon} name=${t.icon} size=${14} /></span><div class="grow" style="min-width:0"><div class="ellipsis"><b>${t.title}</b></div><div class="faint ellipsis" style="font-size:var(--fs-xs)">${t.sub}</div></div><div class="row" style="gap:4px;flex:none">${t.actions.map((a) => html`<${Button} size="sm" kind=${a.tone === 'moss' ? 'moss' : a.tone === 'primary' ? 'primary' : 'ghost'} onClick=${() => doAction(a)}>${a.label}</${Button}>`)}</div></div>`)}
            ${!h.todo.length ? html`<div class="list-row faint">All caught up. Overdue invoices, unread messages, hand-offs, drafts and clients that need something show up here.</div>` : null}</div></div>
        <div class="panel"><div class="panel-head"><h4 class="grow">Today</h4><a href="#/calendar">Calendar</a></div>
          <div class="list">
            ${h.reminders.map((x) => html`<${ReminderRow} key=${x.id} x=${x} reload=${reload} />`)}
            ${h.events.map((e) => html`<div class="list-row click" key=${e.id} onClick=${() => navigate(`/calendar?day=${e.date}&event=${e.id}`)}><span class=${`hm-dot ${e.color}`} /><span class="tnum muted" style="width:110px">${e.allDay ? 'All day' : hm12(e.time)}</span><span class="grow ellipsis">${e.title}</span>${e.remind != null ? html`<span class="faint"><${Icon} name="bell" size=${13} /></span>` : null}</div>`)}
            ${!h.reminders.length && !h.events.length ? html`<div class="list-row faint">Nothing today. Type a reminder above.</div>` : null}
          </div></div>
        ${owner ? html`<${MoneyBoard} compact=${true} />` : null}
        <div class="panel"><div class="panel-head"><h4 class="grow">Clients</h4>${owner ? html`<${Button} size="sm" kind="ghost" icon="plus" onClick=${() => setModal({ kind: 'client' })}>New client</${Button}>` : null}<a href="#/clients">All clients</a></div>
          <div class="table-wrap"><table class="table hm-clients"><thead><tr><th>Client</th><th>Needs</th><th class="num">Pays</th><th class="num">Owed</th><th class="num">Posts 7d</th><th class="num">Views 7d</th><th>Last post</th></tr></thead><tbody>
            ${h.clients.map((c) => html`<tr class="click" key=${c.id} onClick=${() => navigate(`/clients/${c.id}`)}><td><b>${c.name}</b>${c.status !== 'active' ? html` <span class="badge">${c.status}</span>` : ''}</td><td>${c.flags.length ? c.flags.map((f) => html`<span class=${'badge ' + f.tone} style="margin-right:4px">${f.text}</span>`) : html`<span class="badge moss">All good</span>`}</td><td class="num tnum">${money(c.monthly)}</td><td class=${'num tnum' + (c.overdue ? ' hm-bad' : '')}>${c.outstanding ? money(c.outstanding) : '—'}</td><td class="num tnum">${c.publishedWeek}</td><td class="num tnum">${c.weekViews ? c.weekViews.toLocaleString() : '—'}</td><td class="faint">${c.lastPost ? ago(c.lastPost) : 'never'}</td></tr>`)}
            ${!h.clients.length ? html`<tr><td colspan="7" class="faint">No clients yet. <a href="#" onClick=${(e) => { e.preventDefault(); setModal({ kind: 'client' }); }}>Add the first one.</a></td></tr>` : null}
          </tbody></table></div></div>
      </div>
      <div class="col" style="gap:14px;min-width:0">
        ${Team ? html`<${Team} />` : null}
        ${h.upcoming.length ? html`<div class="panel"><div class="panel-head"><h4 class="grow">Coming up</h4></div><div class="list">${h.upcoming.map((x) => html`<div class="list-row click" key=${x.id} onClick=${() => navigate(`/calendar?day=${x.date}&event=${x.id}`)}><span class="tnum muted" style="width:120px">${x.date.slice(5).replace('-', '/')} ${x.allDay ? '' : hm12(x.time)}</span><span class="grow ellipsis">${x.title}</span><span class="faint"><${Icon} name="bell" size=${13} /></span></div>`)}</div></div>` : null}
        <div class="panel"><div class="panel-head"><h4 class="grow">Waiting</h4></div><div class="list">
          <div class="list-row click" onClick=${() => navigate('/messages')}><span class="grow">Unread from clients</span><b class="tnum">${w.unread}</b></div>
          <div class="list-row click" onClick=${() => navigate('/team')}><span class="grow">Unread in Team</span><b class="tnum">${w.team}</b></div>
          <div class="list-row click" onClick=${() => navigate('/approvals')}><span class="grow">Drafts and videos to review</span><b class="tnum">${w.approvals}</b></div>
          <div class="list-row click" onClick=${() => navigate('/calendar')}><span class="grow">Posts going out today</span><b class="tnum">${w.postsToday}</b></div>
          <div class="list-row click" onClick=${() => navigate('/notifications')}><span class="grow">Unread notifications</span><b class="tnum">${w.notices}</b></div>
        </div></div>
      </div>
    </div>
    ${modal?.kind === 'post' ? html`<${PostVideo} clientId=${modal.clientId || ''} onClose=${() => { setModal(null); reload(); }} />` : null}
    ${modal?.kind === 'client' ? html`<${QuickClient} onClose=${(c) => { setModal(null); reload(); if (c?.id) navigate(`/clients/${c.id}`); }} />` : null}
  </div>`;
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
