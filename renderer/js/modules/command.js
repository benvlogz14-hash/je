// Command center: the founders' manager. One main agent (Claude, or one of the bots) they give orders to, with the team
// under it. Top: Brief me and the setup notice when the main agent can't run. Then the org chart (main agent, every team
// member with an on/off switch and what it's doing; click one for what it did lately), quick orders, the chat with the
// main agent, and beside it the task board (Needs you / Working / Done), the standing orders and the hand-off feed.
// Server: server/claude/command.js.
import { html, useState, useEffect, useRef, useApi, useEvent, Button, Toggle, act, toast, navigate, confirmDialog } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { ago } from '../lib/format.js';
import { Chat, md } from './claude.js';

const ORDERS = [
  { label: 'What needs me today?', text: 'What needs me today? Check reminders, the calendar, overdue invoices, unanswered client messages and drafts waiting for us, and list them in the order I should do them.' },
  { label: 'Check every client', text: 'Check every active client and tell me who needs attention and why (owes money, nothing scheduled, no new footage, renews soon, waiting on us).' },
  { label: 'Plan my week', text: 'Plan my week from the calendar, reminders and what each client needs. Put it in a short list by day.' },
  { label: 'Chase late invoices', text: 'Find every overdue invoice and draft a short, friendly reminder for each one (drafts only, nothing sent). Tell me what you drafted.' },
  { label: 'Find local businesses', text: 'Have Scout find 10 local businesses in Lynbrook or Oceanside we could pitch, and Juno draft a first email to each (drafts only).' },
  { label: 'Video ideas for a client', text: 'Ask Llama and Grok for 10 short video ideas for our biggest client, then pick the best 3 and tell me why.' },
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EVERY = [
  { value: 'weekday', label: 'Every weekday' }, { value: 'day', label: 'Every day' }, { value: 'week', label: 'Once a week' },
  { value: 'times', label: 'Several times a day' }, { value: 'hours', label: 'Every few hours' },
];
// Bot colours are a hex or one of the theme's colour names (teal, gold...): a soft background either way.
const tint = (c) => (!c ? '' : /^#[0-9a-f]{3,8}$/i.test(c) ? `background:${c}22` : /^[a-z]+$/.test(c) ? `background:var(--${c}-soft, var(--surface-2))` : '');
const whenAt = (iso) => (iso ? new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const loadTab = () => { try { return localStorage.getItem('eu.ccTab') || 'tasks'; } catch { return 'tasks'; } };

export function Command() {
  const { data, error, reload } = useApi('/api/command', ['command', 'bots', 'agents', 'settings']);
  // Claude's chat sends a 'claude' event for every few words it writes: only the ones that change the board count.
  const t = useRef(null);
  useEvent('claude', (e) => { if (e?.kind === 'live' || t.current) return; t.current = setTimeout(() => { t.current = null; reload(); }, 400); }, [reload]);
  useEffect(() => () => clearTimeout(t.current), []);
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState(null);
  const [tab, setTabRaw] = useState(loadTab);
  const setTab = (v) => { setTabRaw(v); try { localStorage.setItem('eu.ccTab', v); } catch { /* fine */ } };
  if (!data) return html`<div class="page cc-page">${error ? html`<div class="cc-empty card"><b>The Command center couldn't load.</b><div class="faint">${error.message}</div><${Button} size="sm" kind="primary" icon="refresh" onClick=${reload}>Try again</${Button}></div>` : html`<div class="faint">Loading the team…</div>`}</div>`;
  const { main, team, activity, choices, claude, board, standing = [], presets = [], standingOn, paused, fallback } = data;
  const onTeam = team.filter((x) => x.on).length;
  const setMain = (id) => { setPicking(false); act(() => api.post('/api/command/main', { id }), { ok: 'Main agent changed' }).then(reload); };
  const toggle = (m, on) => act(() => api.post('/api/command/member', { id: m.id, on }), { sound: 'tap' }).then(reload);
  const mainBusy = !!(main.chat?.busy || main.busy);
  const working = team.filter((x) => x.busy).length + (mainBusy ? 1 : 0);
  const order = (text, kind = 'quick') => act(() => api.post('/api/command/send', { text, order: kind }), { ok: mainBusy ? 'Order queued: it goes next' : 'Order sent' }).then(() => { setTab('tasks'); reload(); });
  const brief = () => act(() => api.post('/api/command/brief'), { ok: mainBusy ? 'Brief queued: it goes next' : 'Asked for a brief' }).then(() => { setTab('tasks'); reload(); });
  const member = team.find((x) => x.id === open);
  const needs = board?.needs?.length || 0;

  return html`<div class="page cc-page">
    <header class="cc-head">
      <div><h1>Command center</h1><p class="faint">Give orders to one main agent. It splits the job, hands the parts to its team and reports back.</p></div>
      <div class="cc-head-r">
        <div class="cc-stats">
          <span class="cc-stat"><b>${onTeam}</b> on the team</span>
          <span class=${'cc-stat' + (working ? ' live' : '')}><span class="cc-pulse" /><b>${working}</b> working now</span>
          ${needs ? html`<button class="cc-stat warn" onClick=${() => setTab('tasks')}><b>${needs}</b> need${needs === 1 ? 's' : ''} you</button>` : null}
        </div>
        <${Button} kind="primary" icon="sparkle" disabled=${!main.ready} title=${main.ready ? 'A short status report across clients, money, the calendar and drafts' : main.why} onClick=${brief}>Brief me</${Button}>
      </div>
    </header>

    ${main.setup ? html`<${SetupCard} setup=${main.setup} fallback=${fallback} onUse=${setMain} reload=${reload} />` : null}

    <section class="cc-org">
      <div class="cc-main-wrap">
        <div class=${'cc-node main' + (mainBusy ? ' busy' : '')}>
          <div class="cc-av big">${main.emoji}</div>
          <div class="cc-node-b">
            <div class="cc-node-t"><b>${main.name}</b><span class="cc-tag">Main agent</span></div>
            <div class="cc-node-j">${main.job}</div>
            <div class="cc-node-s">${main.why ? html`<span class="cc-warn">${main.why}</span>` : mainBusy ? html`<span class="cc-dot on" />Working` : html`<span class="cc-dot" />Ready for orders`}</div>
          </div>
          <div class="cc-pick">
            <${Button} size="sm" kind="ghost" icon="refresh" onClick=${() => setPicking(!picking)}>Change</${Button}>
            ${picking ? html`<div class="cc-menu" role="menu">${choices.map((c) => html`<button role="menuitem" class=${c.id === main.id ? 'on' : ''} onClick=${() => setMain(c.id)}><span>${c.name}</span><small>${c.note}</small></button>`)}</div>` : null}
          </div>
        </div>
      </div>
      <div class="cc-trunk" />
      <div class="cc-team">
        ${team.map((m) => html`<div key=${m.id} class=${'cc-node' + (m.on ? '' : ' off') + (m.busy ? ' busy' : '') + (open === m.id ? ' open' : '')}>
          <button class="cc-node-hit" title="What it did lately" aria-expanded=${open === m.id} onClick=${() => setOpen(open === m.id ? null : m.id)}>
            <div class="cc-av" style=${tint(m.color)}>${m.emoji}</div>
            <div class="cc-node-b">
              <div class="cc-node-t"><b class="cc-name">${m.name}</b>${m.recent?.length ? html`<span class="cc-count">${m.recent.length}</span>` : null}</div>
              <div class="cc-node-j" title=${m.job}>${m.job}</div>
              <div class="cc-node-s">${!m.ready ? html`<span class="cc-warn">${m.why}</span>` : m.busy ? html`<span class=${'cc-dot ' + (m.waiting ? 'needs' : 'on')} />${m.busy}` : m.on ? html`<span class="cc-dot" />Idle${m.queued ? ` · ${m.queued} waiting` : ''}` : html`<span class="faint">Off the team</span>`}</div>
            </div>
          </button>
          <${Toggle} on=${m.on} disabled=${!m.ready} label=${`${m.name} on the team`} onChange=${(v) => toggle(m, v)} />
        </div>`)}
      </div>
      ${member ? html`<${MemberPanel} m=${member} onClose=${() => setOpen(null)} />` : null}
    </section>

    <section class="cc-quick">
      <span class="faint">Quick orders</span>
      ${ORDERS.map((o) => html`<button class="cc-chip" disabled=${!main.ready} title=${o.text} onClick=${() => order(o.text)}>${o.label}</button>`)}
    </section>

    <section class="cc-work">
      <div class="cc-chat card">
        ${main.kind === 'claude'
          ? main.chat ? html`<${Chat} key=${main.chat.id} chat=${main.chat} status=${claude} reloadChats=${reload} reloadStatus=${reload} onGone=${reload} />`
            : html`<div class="cc-empty">Claude's chat isn't ready yet. Set Claude Code up above, or change the main agent to one of the bots.</div>`
          : html`<${BotMain} main=${main} />`}
      </div>
      <aside class="cc-side card">
        <div class="cc-tabs" role="tablist">
          ${[['tasks', 'Tasks', needs], ['standing', 'Standing orders', standing.filter((s) => s.on).length], ['feed', 'Hand-offs', 0]].map(([v, l, n]) => html`<button role="tab" aria-selected=${tab === v} class=${tab === v ? 'on' : ''} onClick=${() => setTab(v)}>${l}${n ? html`<span class=${'cc-badge' + (v === 'tasks' ? ' warn' : '')}>${n}</span>` : null}</button>`)}
        </div>
        <div class="cc-side-b">
          ${tab === 'tasks' ? html`<${Board} board=${board} reload=${reload} onOrder=${order} ready=${main.ready} />`
            : tab === 'standing' ? html`<${Standing} list=${standing} presets=${presets} on=${standingOn} paused=${paused} ready=${main.ready} reload=${reload} />`
            : html`<${Feed} activity=${activity} />`}
        </div>
      </aside>
    </section>
  </div>`;
}

/** The main agent can't run: say why in plain words, with the button that fixes it. */
function SetupCard({ setup, fallback, onUse, reload }) {
  const [busy, setBusy] = useState('');
  const run = (k, path) => async () => {
    setBusy(k);
    try { const r = await api.post(path); if (r?.ok === false) toast(r.needsNode ? 'Installing needs Node.js. Run Start Euclidean.bat once (it installs it), then try again.' : r.error || 'That didn\'t work. Try again.', { kind: 'error' }); else toast(r?.message || 'Done', { kind: 'success' }); }
    catch (e) { toast(e.message, { kind: 'error' }); }
    setBusy(''); reload();
  };
  return html`<div class="cc-setup card" role="status">
    <div class="cc-setup-i">!</div>
    <div class="cc-setup-b"><b>${setup.title}</b><div>${setup.text}</div></div>
    <div class="cc-setup-a">
      ${setup.need === 'brain' ? html`<${Button} size="sm" kind="primary" icon="sparkle" onClick=${() => navigate('/settings?tab=ai')}>Set up the free AI</${Button}><${Button} size="sm" kind="ghost" icon="external" onClick=${() => navigate(`/bots?bot=${setup.botId}`)}>Change its brain</${Button}>` : html`
      ${setup.need === 'install' ? html`<${Button} size="sm" kind="primary" icon="download" busy=${busy === 'i'} onClick=${run('i', '/api/agentnet/claude/code/install')}>Install Claude Code</${Button}>` : null}
      <${Button} size="sm" kind=${setup.need === 'install' ? 'ghost' : 'primary'} icon="key" busy=${busy === 'l'} onClick=${run('l', '/api/agentnet/claude/code/login')}>Sign in to Claude Code</${Button}>
      ${fallback ? html`<${Button} size="sm" kind="ghost" onClick=${() => onUse(fallback.id)}>Use ${fallback.name} instead</${Button}>` : null}`}
    </div>
  </div>`;
}

/** Click a team member: the last few things it did, with results. */
function MemberPanel({ m, onClose }) {
  return html`<div class="cc-member card">
    <div class="cc-member-h">
      <span class="cc-av">${m.emoji}</span>
      <div class="grow"><b>${m.name}</b><div class="faint">${m.job}</div></div>
      <${Button} size="sm" kind="ghost" icon="external" onClick=${() => navigate(m.page)}>Open</${Button}>
      <button class="cc-x" aria-label="Close" onClick=${onClose}>×</button>
    </div>
    ${m.busy ? html`<div class=${'cc-member-now' + (m.waiting ? ' needs' : '')}><span class=${'cc-dot ' + (m.waiting ? 'needs' : 'on')} />Now: ${m.busy}${m.waiting ? html` · <button class="linkish" onClick=${() => navigate(m.page)}>answer it on the Bots page</button>` : null}</div>` : null}
    ${m.recent?.length ? html`<div class="cc-member-list">${m.recent.map((r, i) => html`<${Recent} key=${i} r=${r} />`)}</div>`
      : html`<div class="faint cc-member-none">${m.ready ? `${m.name} hasn't done anything yet. Give the main agent an order that needs ${m.kind === 'hal' ? 'the app' : m.kind === 'bot' ? 'research or a draft' : 'a second opinion'}, or talk to ${m.name} directly.` : `${m.name} isn't set up yet: ${m.why}. Set it up on the System page under Agents.`}</div>`}
  </div>`;
}
function Recent({ r }) {
  const [more, setMore] = useState(false);
  const st = stCls(r.status);
  return html`<div class=${'cc-recent ' + st}>
    <div class="cc-recent-t"><span class=${'cc-dot ' + st} /><span class="grow">${r.what || 'A task'}</span><span class="faint">${ago(r.at)}</span></div>
    ${r.result ? html`<div class=${'cc-recent-r' + (more ? ' all' : '')} onClick=${() => setMore(!more)}>${r.result}</div>` : null}
  </div>`;
}
const stCls = (s) => (['running', 'working', 'queued'].includes(s) ? 'on' : ['needs', 'waiting'].includes(s) ? 'needs' : ['error', 'failed', 'stopped'].includes(s) ? 'bad' : 'ok');

/** Needs you / Working / Done. */
function Board({ board, reload, onOrder, ready }) {
  if (!board) return null;
  const { needs = [], working = [], done = [] } = board;
  const none = !needs.length && !working.length && !done.length;
  if (none) {
    return html`<div class="cc-none">
      <b>No tasks yet</b>
      <div class="faint">Every order you give, everything the team picks up and anything that needs your OK shows here, split into Needs you, Working and Done.</div>
      ${ready ? html`<div class="cc-ideas">${ORDERS.slice(0, 3).map((o) => html`<button class="cl-idea" onClick=${() => onOrder(o.text)}>${o.label}</button>`)}</div>` : null}
    </div>`;
  }
  return html`<div class="cc-board">
    <${Lane} title="Needs you" cls="needs" items=${needs} empty="Nothing needs you right now." reload=${reload} />
    <${Lane} title="Working" cls="on" items=${working} empty="Nobody is working on anything right now." reload=${reload} />
    <${Lane} title="Done" cls="ok" items=${done} empty="Finished work shows here with its answer." reload=${reload} />
  </div>`;
}
function Lane({ title, cls, items, empty, reload }) {
  return html`<div class=${'cc-lane ' + cls}>
    <div class="cc-lane-h"><span class=${'cc-dot ' + cls} /><b>${title}</b><span class="faint">${items.length}</span></div>
    ${items.length ? items.map((i) => html`<${Task} key=${i.id} i=${i} reload=${reload} />`) : html`<div class="cc-lane-none faint">${empty}</div>`}
  </div>`;
}
const KIND = { order: 'Order', team: 'Team', approval: 'Agent conversation', thread: 'Agent conversation' };
function Task({ i, reload }) {
  const [open, setOpen] = useState(i.status === 'needs');
  const st = stCls(i.status);
  const hands = (i.steps || []).filter((s) => s.handoff);
  const retry = () => act(() => api.post(`/api/command/orders/${i.id}/retry`), { ok: 'Sent again' }).then(reload);
  const dismiss = () => act(() => api.post(`/api/command/board/${i.id}/dismiss`), { sound: 'tap' }).then(reload);
  const login = () => act(() => api.post('/api/agentnet/claude/code/login'), { ok: (r) => r?.message || 'A sign-in window opened' }).then(reload);
  return html`<div class=${'cc-task ' + st}>
    <button class="cc-task-hit" aria-expanded=${open} onClick=${() => setOpen(!open)}>
      <div class="cc-task-m"><span class="cc-task-who">${i.emoji ? `${i.emoji} ` : ''}${i.who}</span><span class="faint">· ${i.source || KIND[i.kind] || ''}${i.kind === 'team' && i.by ? `, asked by ${i.by}` : ''}</span><span class="grow" /><span class="faint">${ago(i.at)}</span></div>
      <div class="cc-task-t">${i.title}</div>
      <div class="cc-task-s"><span class=${'cc-pill ' + st}>${i.statusLabel}</span>${hands.length ? html`<span class="faint">${hands.length} hand-off${hands.length === 1 ? '' : 's'}</span>` : null}</div>
    </button>
    ${open ? html`<div class="cc-task-d">
      ${i.ask ? html`<div class="cc-task-ask"><b>It asks:</b> ${i.ask}</div>` : null}
      ${i.error ? html`<div class="cc-task-err">${i.error}</div>` : null}
      ${(i.steps || []).length ? html`<div class="cc-steps">${i.steps.map((s) => html`<div key=${s.id} class=${'cc-step ' + stCls(s.status)}><span class=${'cc-dot ' + stCls(s.status)} /><div class="grow"><b>${s.label}</b>${s.what ? html`<div class="faint">${s.what}</div>` : null}${s.result ? html`<div class="cc-step-r">${s.result}</div>` : null}</div></div>`)}</div>` : null}
      ${i.result ? html`<div class="cc-task-r">${md(i.result)}</div>` : i.status === 'done' && !i.error ? html`<div class="faint">Finished with no written answer.</div>` : null}
      <div class="cc-task-a">
        ${i.status === 'needs' && i.link ? html`<${Button} size="sm" kind="primary" icon="external" onClick=${() => navigate(i.link)}>${i.kind === 'team' ? 'Answer it on the Bots page' : i.kind === 'approval' ? 'Open the conversation' : 'Open it'}</${Button}>` : null}
        ${i.login ? html`<${Button} size="sm" kind="primary" icon="key" onClick=${login}>Sign in to Claude Code</${Button}>` : null}
        ${i.kind === 'order' && ['failed', 'stopped'].includes(i.status) ? html`<${Button} size="sm" kind=${i.login ? 'ghost' : 'primary'} icon="refresh" onClick=${retry}>Send again</${Button}>` : null}
        ${['failed', 'stopped'].includes(i.status) ? html`<${Button} size="sm" kind="ghost" onClick=${dismiss}>Clear</${Button}>` : null}
        ${i.kind !== 'order' && i.status !== 'needs' && i.link ? html`<${Button} size="sm" kind="ghost" icon="external" onClick=${() => navigate(i.link)}>Open</${Button}>` : null}
      </div>
    </div>` : null}
  </div>`;
}

/** Standing orders: recurring orders for the main agent. */
function Standing({ list, presets, on, paused, ready, reload }) {
  const [edit, setEdit] = useState(null); // null | 'new' | id
  const master = (v) => act(() => api.post('/api/command/standing/on', { on: v }), { sound: 'tap' }).then(reload);
  const flip = (s, v) => act(() => api.patch(`/api/command/standing/${s.id}`, { on: v }), { sound: 'tap' }).then(reload);
  const runNow = (s) => act(() => api.post(`/api/command/standing/${s.id}/run`), { ok: 'Sent to the main agent' }).then(reload);
  const remove = async (s) => { if (await confirmDialog({ title: 'Remove this standing order?', text: s.task, confirm: 'Remove' })) act(() => api.del(`/api/command/standing/${s.id}`), { ok: 'Removed' }).then(reload); };
  const saved = () => { setEdit(null); reload(); };
  return html`<div class="cc-standing">
    <div class="cc-st-top">
      <div class="grow"><b>Standing orders</b><div class="faint">Orders the main agent gets by itself on a schedule, while Euclidean is open.</div></div>
      ${list.length ? html`<${Toggle} on=${on} label="All standing orders" onChange=${master} />` : null}
    </div>
    ${paused && list.length ? html`<div class="cc-st-note">Automations are paused, so standing orders won't run. <button class="linkish" onClick=${() => navigate('/automations')}>Resume on Automations</button></div>` : null}
    ${!on && list.length ? html`<div class="cc-st-note">Standing orders are switched off. Switch them on above.</div>` : null}
    ${!ready && list.length ? html`<div class="cc-st-note">The main agent can't take orders right now (see the notice at the top), so these will wait.</div>` : null}
    ${list.map((s) => edit === s.id ? html`<${StandingForm} key=${s.id} s=${s} presets=${[]} onDone=${saved} onCancel=${() => setEdit(null)} />` : html`<div key=${s.id} class=${'cc-st' + (s.on ? '' : ' off')}>
      <div class="cc-st-h"><b class="grow">${s.name || s.task.split(/[.:!?]/)[0].slice(0, 60)}</b><${Toggle} on=${s.on} label="On" onChange=${(v) => flip(s, v)} /></div>
      <div class="cc-st-task">${s.task}</div>
      <div class="cc-st-when"><span>${cap(s.when)}</span>${s.next ? html`<span class="faint">· next ${whenAt(s.next)}</span>` : s.on ? null : html`<span class="faint">· off</span>`}</div>
      ${s.lastError ? html`<div class="cc-st-err">Last time it couldn't run: ${s.lastError}</div>` : s.last ? html`<div class="cc-st-last"><span class=${'cc-dot ' + stCls(s.last.status)} /><span class="cc-st-lt">Last run ${since(s.lastRun || s.last.at)}: ${s.last.statusLabel}${s.last.result ? html`<span class="faint"> · ${s.last.result.slice(0, 160)}</span>` : null}</span></div>` : s.lastRun ? html`<div class="cc-st-last faint">Last run ${since(s.lastRun)}</div>` : null}
      <div class="cc-st-a">
        <${Button} size="sm" kind="ghost" icon="play" disabled=${!ready} onClick=${() => runNow(s)}>Run now</${Button}>
        <${Button} size="sm" kind="ghost" icon="edit" onClick=${() => setEdit(s.id)}>Change</${Button}>
        <${Button} size="sm" kind="ghost" icon="trash" onClick=${() => remove(s)}>Remove</${Button}>
      </div>
    </div>`)}
    ${edit === 'new' ? html`<${StandingForm} presets=${presets} onDone=${saved} onCancel=${() => setEdit(null)} />`
      : html`<div class="cc-st-add">
        ${!list.length ? html`<div class="faint">Start from one of these, or write your own:</div><div class="cc-ideas">${presets.map((p) => html`<button class="cl-idea" onClick=${() => act(() => api.post('/api/command/standing', p), { ok: `Added: ${p.name}` }).then(reload)}><b>${p.name}</b><span class="faint"> · ${p.every === 'weekday' ? `weekdays at ${p.at}` : p.every === 'week' ? `${DAYS[p.day]}s at ${p.at}` : p.at}</span></button>`)}</div>` : null}
        <${Button} size="sm" kind=${list.length ? 'ghost' : 'primary'} icon="plus" onClick=${() => setEdit('new')}>Add a standing order</${Button}>
      </div>`}
  </div>`;
}
const since = (t) => { const a = ago(t); return a === 'now' ? 'just now' : /^\d+[mh]$/.test(a) ? `${a} ago` : `on ${a}`; };
const cap = (s) => String(s || '').replace(/^./, (c) => c.toUpperCase());

function StandingForm({ s = null, presets = [], onDone, onCancel }) {
  const [f, setF] = useState(() => ({ task: s?.task || '', name: s?.name || '', every: s?.every && EVERY.some((e) => e.value === s.every) ? s.every : 'weekday', at: s?.at || '08:30', day: s?.day ?? 1, hours: s?.hours || 3, times: (s?.times || ['09:00', '15:00']).join(', ') }));
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    if (!f.task.trim()) { toast('Write what the main agent should do each time.', { kind: 'error' }); return; }
    const body = { task: f.task, name: f.name, every: f.every, at: f.at, day: Number(f.day), ...(f.every === 'hours' ? { hours: Number(f.hours) } : {}), ...(f.every === 'times' ? { times: f.times.split(/[,\s]+/).filter(Boolean) } : {}) };
    if (f.every === 'times' && !body.times.some((x) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(x))) { toast('Write the times like 09:00, 15:00.', { kind: 'error' }); return; }
    setBusy(true);
    try { if (s) await api.patch(`/api/command/standing/${s.id}`, body); else await api.post('/api/command/standing', body); toast(s ? 'Saved' : 'Standing order added', { kind: 'success' }); onDone(); }
    catch (e) { toast(e.message, { kind: 'error' }); }
    setBusy(false);
  };
  return html`<div class="cc-st-form">
    ${presets.length ? html`<div class="cc-st-presets">${presets.map((p) => html`<button class="cc-chip" onClick=${() => setF({ ...f, task: p.task, name: p.name, every: p.every, at: p.at, day: p.day ?? f.day })}>${p.name}</button>`)}</div>` : null}
    <label class="cc-lbl">What should it do each time?<textarea rows="3" value=${f.task} onInput=${set('task')} placeholder="For example: give me today's plan from the calendar, reminders and what each client needs." /></label>
    <label class="cc-lbl">Short name (optional)<input value=${f.name} onInput=${set('name')} placeholder="Plan for the day" maxlength="60" /></label>
    <div class="cc-st-row">
      <label class="cc-lbl">How often<select value=${f.every} onChange=${set('every')}>${EVERY.map((e) => html`<option value=${e.value}>${e.label}</option>`)}</select></label>
      ${f.every === 'week' ? html`<label class="cc-lbl">On<select value=${f.day} onChange=${set('day')}>${DAYS.map((d, i) => html`<option value=${i}>${d}</option>`)}</select></label>` : null}
      ${f.every === 'hours' ? html`<label class="cc-lbl">Every<select value=${f.hours} onChange=${set('hours')}>${[1, 2, 3, 4, 6, 8, 12].map((h) => html`<option value=${h}>${h} hour${h === 1 ? '' : 's'}</option>`)}</select></label>` : null}
      ${f.every === 'times' ? html`<label class="cc-lbl">At these times<input value=${f.times} onInput=${set('times')} placeholder="09:00, 13:00, 17:00" /></label>` : html`<label class="cc-lbl">${f.every === 'hours' ? 'Starting at' : 'At'}<input type="time" value=${f.at} onInput=${set('at')} /></label>`}
    </div>
    <div class="cc-st-a"><${Button} size="sm" kind="primary" icon="check" busy=${busy} onClick=${save}>${s ? 'Save' : 'Add it'}</${Button}><${Button} size="sm" kind="ghost" onClick=${onCancel}>Cancel</${Button}></div>
  </div>`;
}

const KIND_LABEL = { bot: 'Handed to', hal: 'Asked', agents: 'Asked', web: 'Searched', work: 'Started', run: '' };
function Feed({ activity }) {
  if (!activity.length) return html`<div class="cc-none faint">When the main agent hands work to the team, or a bot picks something up, it shows here as it happens.</div>`;
  return html`<div class="cc-feed-list">${[...activity].reverse().map((a) => html`<${Hand} key=${a.id} a=${a} />`)}</div>`;
}
function Hand({ a }) {
  const [open, setOpen] = useState(false);
  const st = stCls(a.status);
  return html`<button class=${'cc-hand ' + st} onClick=${() => setOpen(!open)}>
    <div class="cc-hand-t"><span class=${'cc-dot ' + st} /><b>${a.kind === 'run' ? `${a.who} ${st === 'on' ? 'is working' : st === 'needs' ? 'is waiting for your OK' : st === 'bad' ? 'stopped' : 'finished'}` : `${KIND_LABEL[a.kind]} ${a.who}`}</b><span class="grow" /><span class="faint">${ago(a.at)}</span></div>
    <div class="cc-hand-w">${a.what}</div>
    ${open && a.result ? html`<div class="cc-hand-r">${a.result}</div>` : null}
  </button>`;
}

/** The main agent is one of the bots: its thread, and orders go through the Command center. */
function BotMain({ main }) {
  const { data, reload } = useApi(`/api/bots/${main.botId}`, ['bots']);
  const [text, setText] = useState('');
  const scroller = useRef(null);
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [data]);
  const busy = data?.bot?.busy;
  const send = (o) => { const t = (o ?? text).trim(); if (!t) return; setText(''); api.post('/api/command/send', { text: t }).then(reload).catch((e) => { toast(e.message, { kind: 'error' }); setText(t); }); };
  const stop = () => act(() => api.post('/api/command/stop'), { sound: 'tap' }).then(reload);
  const msgs = (data?.messages || []).filter((m) => m.text);
  const run = busy ? data?.runs?.[busy.runId] : null;
  return html`<div class="cl-chatwrap">
    <header class="cl-head"><b class="cl-title">${main.emoji} ${main.name}</b><span class="grow" /><${Button} size="sm" kind="ghost" icon="external" onClick=${() => navigate(`/bots?bot=${main.botId}`)}>Open in Bots</${Button}></header>
    <div class="cl-scroll" ref=${scroller}><div class="cl-msgs">
      ${!msgs.length ? html`<div class="cl-ideas"><div class="faint">Give ${main.name} an order:</div>${ORDERS.slice(0, 4).map((o) => html`<button class="cl-idea" onClick=${() => send(o.text)}>${o.label}</button>`)}</div>` : null}
      ${msgs.map((m) => html`<div key=${m.id} class=${'cl-msg ' + (m.role === 'you' ? 'you' : 'claude')}>${m.role === 'you' ? html`<div class="cl-bubble">${m.text}${m.by === 'routine' ? html`<div class="cl-by">from a standing order</div>` : null}${m.queued ? html`<div class="cl-by">Waiting · goes next</div>` : null}</div>` : html`<div class="cl-text">${md(m.text)}</div>`}</div>`)}
      ${busy ? html`<div class="cl-msg claude"><div class="cl-working"><span class="cl-dot" /> ${busy.status === 'waiting' ? html`Waiting for your OK · <button class="linkish" onClick=${() => navigate(`/bots?bot=${main.botId}`)}>answer it</button>` : `${run?.note || busy.note || 'Working'}…`}</div></div>` : null}
    </div></div>
    <footer class="cl-input" data-hal-avoid><div class="cl-row">
      <textarea class="cl-box" rows="1" placeholder=${`Give ${main.name} an order…`} value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
      ${busy ? html`<${Button} kind="ghost" icon="stop" onClick=${stop}>Stop</${Button}>` : null}
      <${Button} kind="primary" icon="send" disabled=${!text.trim()} onClick=${() => send()}>${busy ? 'Queue' : 'Send'}</${Button}>
    </div></footer>
  </div>`;
}
