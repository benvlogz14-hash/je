// Command center: the founders' manager, built like a native three-pane window (source list, list or content, detail or
// inspector). The team works on its own in "rooms" (conversations the main agent leads and hands parts of to the bots,
// HAL, Llama and the outside AIs), routines start rooms on a schedule (the Daily brief and Daily tasks are built in),
// and anything that needs a founder lands in Needs you. The main agent's own chat stays one row away (Conversations →
// Direct chat). Server: server/claude/command.js (the page, orders, team) and server/claude/autonomy.js (rooms,
// routines, the brief). Styles: renderer/css/command.css, everything scoped under .cc.
import { html, useState, useEffect, useRef, useApi, useEvent, useRoute, act as act0, toast, navigate, confirmDialog } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { play } from '../lib/sound.js';
import { Chat, md } from './claude.js';

// act() shows the error then re-throws; the toast is enough here, so a failure never becomes an unhandled page error.
const act = (fn, opts) => act0(fn, opts).catch(() => null);

const SOURCES = [
  { id: 'overview', label: 'Overview', icon: 'home', layout: 'doc' },
  { id: 'brief', label: "Today's brief", icon: 'book', layout: 'doc' },
  { id: 'rooms', label: 'Conversations', icon: 'messages', layout: 'list' },
  { id: 'routines', label: 'Routines', icon: 'clock', layout: 'list' },
  { id: 'team', label: 'Team', icon: 'clients', layout: 'list' },
  { id: 'activity', label: 'Activity', icon: 'layers', layout: 'list' },
];
const OLD_TAB = { tasks: 'overview', standing: 'routines', feed: 'activity' };
const ORDERS = [
  { label: 'What needs me today?', text: 'What needs me today? Check reminders, the calendar, overdue invoices, unanswered client messages and drafts waiting for us, and list them in the order I should do them.' },
  { label: 'Check every client', text: 'Check every active client and tell me who needs attention and why (owes money, nothing scheduled, no new footage, renews soon, waiting on us).' },
  { label: 'Plan my week', text: 'Plan my week from the calendar, reminders and what each client needs. Put it in a short list by day.' },
  { label: 'Chase late invoices', text: 'Find every overdue invoice and draft a short, friendly reminder for each one (drafts only, nothing sent). Tell me what you drafted.' },
  { label: 'Find local businesses', text: 'Have Scout find 10 local businesses in Lynbrook or Oceanside we could pitch, and Juno draft a first email to each (drafts only).' },
  { label: 'Video ideas for a client', text: 'Ask Llama and Grok for 10 short video ideas for our biggest client, then pick the best 3 and tell me why.' },
];
const TOPICS = [
  'Plan a welcome video for our newest client and draft a short note to them.',
  'Look over every client and agree on the three who need us most this week.',
  'Find five local businesses we could pitch and draft a first email to each (drafts only).',
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EVERY = [
  { value: 'weekday', label: 'Weekdays' }, { value: 'day', label: 'Every day' }, { value: 'week', label: 'Weekly' },
  { value: 'times', label: 'Times a day' }, { value: 'hours', label: 'Every few hours' },
];
const KINDS = [
  { value: 'task', label: 'Team task', note: 'The main agent leads a conversation and hands the parts to the team.' },
  { value: 'brief', label: 'Brief', note: 'The team writes a short report from the app\'s own numbers.' },
  { value: 'order', label: 'Order', note: 'Sent straight to the main agent\'s chat, like typing it yourself.' },
];
const KIND_WORD = { bot: 'Bot', hal: 'Assistant', agent: 'AI model', claude: 'Main agent' };

// ------------------------------------------------------------------ small helpers
const LS = (k, d = null) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const setLS = (k, v) => { try { localStorage.setItem(k, v); } catch { /* fine */ } };
const ms = (t) => new Date(t || 0).getTime() || 0;
// Names and jobs come from the server, where bots may carry emojis; the page shows plain words only.
const plain = (s) => String(s || '').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u2733\u25CE\uFE0F\u200D]/gu, '').replace(/\s{2,}/g, ' ').trim();
const initial = (n) => (plain(n)[0] || '?').toUpperCase();
const firstLine = (t) => String(t || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
// A bot run started by a conversation carries the whole group-chat prompt as its question; show what it was instead.
const GROUP = /^You are [^,]{1,40}, in a group chat/;
const taskLabel = (t) => (GROUP.test(String(t || '')) ? 'Answered the team in a conversation' : plain(t));
const cap = (s) => String(s || '').replace(/^./, (c) => c.toUpperCase());
const timeOf = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
const sameDay = (a, b) => a.toDateString() === b.toDateString();
/** Mail-style time: today → 8:31 AM, yesterday → Yesterday, this week → Mon, older → Dec 3. */
function when(iso) {
  if (!iso) return '';
  const d = new Date(iso); const now = new Date();
  if (sameDay(d, now)) return timeOf(iso);
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return 'Yesterday';
  if (Math.abs(now - d) < 6 * 864e5) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
/** A time ahead, for routines: today 8:30 AM, tomorrow 8:30 AM, Mon 8:30 AM. */
function ahead(iso) {
  if (!iso) return '';
  const d = new Date(iso); const now = new Date();
  const t = timeOf(iso);
  if (sameDay(d, now)) return `today ${t}`;
  const tm = new Date(now); tm.setDate(now.getDate() + 1);
  if (sameDay(d, tm)) return `tomorrow ${t}`;
  return `${d.toLocaleDateString([], { weekday: 'short' })} ${t}`;
}
const longDay = (iso) => new Date(iso).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
const shortDate = (iso) => new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/** Any status word from the server → one of the page's six. */
const stKey = (s) => (['running', 'working', 'queued', 'next', 'closing', 'live'].includes(s) ? 'working'
  : ['needs', 'waiting', 'held'].includes(s) ? 'waiting' : ['error', 'failed'].includes(s) ? 'failed' : s === 'stopped' ? 'stopped'
    : ['idle', 'off', 'notset'].includes(s) ? 'idle' : 'done');
const ST_WORD = { working: 'Working', waiting: 'Waiting for you', failed: 'Failed', stopped: 'Stopped', done: 'Done', idle: 'Idle' };
const openHal = () => { const b = document.querySelector('.hal-fab:not(.on)'); if (b) b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); };

// ------------------------------------------------------------------ controls (page-local, so global styles never reach them)
function Dot({ s }) { return html`<i class=${'cc-dot ' + stKey(s)} aria-hidden="true" />`; }
function Status({ s, word }) { return html`<span class="cc-status"><${Dot} s=${s} />${word || ST_WORD[stKey(s)]}</span>`; }
function Spin() { return html`<span class="cc-spin" aria-hidden="true" />`; }
function Av({ name, size = '' }) { return html`<span class=${'cc-av' + (size ? ' ' + size : '')} aria-hidden="true">${initial(name)}</span>`; }

/** A button. kind: '' (bordered) | plain | primary | danger. A promise from onClick shows the spinner until it settles. */
function Btn({ kind = '', sm, icon, label, children, onClick, disabled, busy, title, tb, type = 'button', ...rest }) {
  const [pending, setPending] = useState(false);
  const text = children ?? label;
  const click = async (e) => {
    if (disabled || pending) return;
    play('tap');
    const r = onClick?.(e);
    if (r && typeof r.then === 'function') { setPending(true); try { await r; } finally { setPending(false); } }
  };
  const isBusy = busy || pending;
  return html`<button type=${type} class=${`cc-btn ${kind}${sm ? ' sm' : ''}${tb ? ' tb' : ''}${text ? '' : ' icon'}`} disabled=${disabled} aria-busy=${isBusy ? 'true' : null}
    title=${title || (typeof text === 'string' ? undefined : label)} aria-label=${tb || !text ? (label || title) : null} onClick=${click} ...${rest}>
    ${isBusy ? html`<${Spin} />` : icon ? html`<${Icon} name=${icon} size=${14} stroke=${1.5} />` : null}${text ? html`<span class="cc-bt">${text}</span>` : null}</button>`;
}
function IconBtn({ icon, label, onClick, cls = '', disabled }) {
  return html`<button type="button" class=${'cc-icon-btn ' + cls} aria-label=${label} title=${label} disabled=${disabled} onClick=${(e) => { play('tap'); onClick?.(e); }}><${Icon} name=${icon} size=${16} /></button>`;
}
function Link({ children, onClick, href }) {
  return html`<button type="button" class="cc-link" onClick=${(e) => { e.stopPropagation(); if (href) navigate(href); else onClick?.(e); }}>${children}</button>`;
}
function Switch({ on, onChange, label, disabled }) {
  return html`<button type="button" role="switch" class="cc-switch" aria-checked=${on ? 'true' : 'false'} aria-label=${label} title=${label} disabled=${disabled}
    onClick=${(e) => { e.stopPropagation(); play('toggle'); onChange(!on); }}><i /></button>`;
}
function Seg({ value, options, onChange, label, disabled, cls = '' }) {
  return html`<div class=${'cc-seg ' + cls} role="radiogroup" aria-label=${label}>${options.map((o) => html`<button type="button" role="radio" aria-checked=${value === o.value ? 'true' : 'false'} disabled=${disabled}
    class=${value === o.value ? 'on' : ''} onClick=${() => { if (value !== o.value) { play('tap'); onChange(o.value); } }}>${o.label}</button>`)}</div>`;
}
function Sel({ value, onChange, options, label, cls = '' }) {
  return html`<span class=${'cc-select ' + cls}><select class="cc-field" value=${value} aria-label=${label} onChange=${(e) => onChange(e.target.value)}>
    ${options.map((o) => html`<option value=${o.value}>${o.label}</option>`)}</select><${Icon} name="chevronDown" size=${14} /></span>`;
}

/** A popover menu on a button. items: [{ label, note, current, onSelect, danger }] or a function returning them. */
function Menu({ label, icon = null, chevron = true, items, align = 'right', up = false, btnClass = 'cc-btn plain tb', trigger = null, title }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef(null); const btn = useRef(null); const list = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const off = (e) => { if (wrap.current && !wrap.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', off, true);
    setTimeout(() => list.current?.querySelector('.cc-mi')?.focus(), 0);
    return () => document.removeEventListener('pointerdown', off, true);
  }, [open]);
  const keys = (e) => {
    const all = [...(list.current?.querySelectorAll('.cc-mi:not(:disabled)') || [])]; const i = all.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); btn.current?.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); all[(i + 1) % all.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); all[(i - 1 + all.length) % all.length]?.focus(); }
    else if (e.key === 'Tab') setOpen(false);
  };
  const list_ = open ? (typeof items === 'function' ? items() : items) : [];
  return html`<span class="cc-menuwrap" ref=${wrap} onKeyDown=${keys}>
    <button type="button" ref=${btn} class=${btnClass} aria-haspopup="menu" aria-expanded=${open ? 'true' : 'false'} aria-label=${title || label} title=${title || label} onClick=${() => { play('tap'); setOpen(!open); }}>
      ${trigger || html`${icon ? html`<${Icon} name=${icon} size=${14} stroke=${1.5} />` : null}${label ? html`<span class="cc-bt">${label}</span>` : null}${chevron ? html`<${Icon} name="chevronDown" size=${14} stroke=${1.5} />` : null}`}
    </button>
    ${open ? html`<div class=${`cc-menu ${align}${up ? ' up' : ''}`} role="menu" ref=${list}>
      ${list_.map((it) => (it.sep ? html`<div class="cc-msep" role="separator" />` : html`<button type="button" role="menuitem" class=${'cc-mi' + (it.note ? ' two' : '') + (it.danger ? ' danger' : '')} disabled=${it.disabled}
        onClick=${() => { setOpen(false); play('tap'); it.onSelect?.(); }}>
        <span class="cc-mi-t"><span>${it.label}</span>${it.note ? html`<small>${it.note}</small>` : null}</span>${it.current ? html`<${Icon} name="check" size=${14} />` : null}</button>`))}
    </div>` : null}
  </span>`;
}

/** Toolbar. back: shown at narrow widths only (CSS). */
function Bar({ title, meta, children, back, onBack }) {
  return html`<div class="cc-bar">
    ${back ? html`<button type="button" class="cc-icon-btn cc-back" aria-label="Back" title="Back" onClick=${onBack}><${Icon} name="chevronLeft" size=${16} /></button>` : null}
    <div class="cc-bar-t"><b>${title}</b>${meta ? html`<span class="cc-bar-m">${meta}</span>` : null}</div>
    <span class="cc-grow" />
    ${children}
  </div>`;
}
function Empty({ text, children }) { return html`<div class="cc-empty"><p>${text}</p>${children || null}</div>`; }
function Sec({ title, right, children }) {
  return html`<section class="cc-section"><div class="cc-sec"><span>${title}</span>${right || null}</div>${children}</section>`;
}
/** List keyboard: ↑/↓ move between rows (and select them), Enter opens. */
function listKeys(onPick) {
  return (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...e.currentTarget.querySelectorAll('[data-row]')]; if (!rows.length) return;
    e.preventDefault();
    const i = rows.indexOf(document.activeElement);
    const next = rows[e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i < 0 ? 0 : i - 1)];
    next.focus(); next.scrollIntoView({ block: 'nearest' });
    onPick?.(next.dataset.row);
  };
}

// ------------------------------------------------------------------ the page
export function Command() {
  const route = useRoute(); const q = route?.query || {};
  const { data, error, reload } = useApi('/api/command', ['command', 'bots', 'agents', 'settings']);
  // Claude's chat sends a 'claude' event for every few words it writes: only the ones that change the page count.
  const t = useRef(null);
  useEvent('claude', (e) => { if (e?.kind === 'live' || t.current) return; t.current = setTimeout(() => { t.current = null; reload(); }, 400); }, [reload]);
  useEffect(() => () => clearTimeout(t.current), []);
  const [src, setSrcRaw] = useState(() => { const v = LS('eu.ccSource') || OLD_TAB[LS('eu.ccTab')] || 'overview'; return SOURCES.some((s) => s.id === v) ? v : 'overview'; });
  const [sel, setSel] = useState({ rooms: null, routines: null, team: null, activity: null });
  const [pane, setPane] = useState('list');
  const [insp, setInsp] = useState(false);
  const setSrc = (v) => { setSrcRaw(v); setLS('eu.ccSource', v); setPane('list'); setInsp(false); };
  const open = (source, id) => { if (source !== src) setSrc(source); setSel((s) => ({ ...s, [source]: id })); setPane('detail'); };
  const pick = (source) => (id) => setSel((s) => ({ ...s, [source]: id }));
  // Deep links: /command?view=routines, /command?room=<id> (from notifications and needs-you lines).
  useEffect(() => { if (q.view && SOURCES.some((s) => s.id === q.view)) setSrc(q.view); }, [q.view]);
  useEffect(() => { if (q.room) open('rooms', q.room); }, [q.room]);
  const [briefSeen, setBriefSeen] = useState(() => LS('eu.ccBriefSeen', ''));
  useEffect(() => { if (src === 'brief' && data?.brief?.at && data.brief.at !== briefSeen) { setLS('eu.ccBriefSeen', data.brief.at); setBriefSeen(data.brief.at); } }, [src, data?.brief?.at]);
  useEffect(() => { if (!insp) return undefined; const k = (e) => { if (e.key === 'Escape') setInsp(false); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [insp]);

  if (!data) {
    return html`<div class="page cc"><div class="cc-win cc-loading">${error
      ? html`<${Empty} text=${`The Command center couldn't load. ${error.message || ''}`}><${Btn} icon="refresh" onClick=${reload}>Try again</${Btn}></${Empty}>`
      : html`<div class="cc-empty"><p><${Spin} /> Loading the team…</p></div>`}</div></div>`;
  }
  const S = { data, reload, open, pick, setSrc, src, sel, insp, setInsp, briefSeen, back: () => setPane('list') };
  const layout = SOURCES.find((s) => s.id === src).layout;
  const body = src === 'overview' ? html`<${Overview} S=${S} />` : src === 'brief' ? html`<${BriefView} S=${S} />`
    : src === 'rooms' ? html`<${Rooms} S=${S} />` : src === 'routines' ? html`<${Routines} S=${S} />` : src === 'team' ? html`<${Team} S=${S} />` : html`<${Activity} S=${S} />`;
  return html`<div class="page cc">
    <div class="cc-win" data-layout=${layout} data-source=${src} data-pane=${pane} data-insp=${insp ? 'open' : null}>
      <${SourceList} S=${S} />
      ${body}
      ${insp ? html`<div class="cc-scrim" onClick=${() => setInsp(false)} />` : null}
    </div>
  </div>`;
}

/** Everything that needs a founder: what rooms left (drafts, bot cards, HAL buttons...) and main-agent orders waiting. */
function needsOf(data) {
  const board = (data.board?.needs || []).map((i) => ({ key: `b:${i.id}`, id: i.id, from: 'board', text: `${plain(i.who)}: ${i.ask || taskLabel(i.title)}`, link: i.link, at: i.at, login: i.login, kind: i.kind }));
  const rooms = (data.needsYou || []).map((x) => ({ key: `n:${x.id}`, id: x.id, from: 'room', text: x.text, link: x.link, hal: x.open === 'hal', at: x.at, roomId: x.roomId, kind: x.kind }));
  return [...board, ...rooms];
}
const liveRooms = (data) => (data.rooms || []).filter((r) => ['running', 'closing'].includes(r.status));
function activityOf(data) {
  const verb = { bot: 'Handed to', hal: 'Asked', agents: 'Asked', web: 'Searched', work: 'Started' };
  const items = (data.activity || []).map((a) => ({
    id: `a:${a.id}`, at: a.at, group: a.kind === 'run' ? 'runs' : 'hand', status: a.status, who: plain(a.who),
    title: a.kind === 'run' ? `${plain(a.who)} ${stKey(a.status) === 'working' ? 'is working' : stKey(a.status) === 'waiting' ? 'is waiting for you' : stKey(a.status) === 'failed' ? 'stopped' : 'finished'}`
      : a.kind === 'web' ? 'Searched the web' : a.kind === 'work' ? `Started work in Euclidean` : `${verb[a.kind] || 'Asked'} ${plain(a.who)}`,
    what: GROUP.test(a.what || '') ? '' : a.what, sub: taskLabel(a.what), result: a.result,
  }));
  for (const r of data.rooms || []) {
    items.push({ id: `r:${r.id}`, at: r.endedAt || r.startedAt, group: 'runs', status: r.status, who: r.lead.name, room: r.id,
      title: r.status === 'running' || r.status === 'closing' ? `${r.routineName || 'A conversation'} is running` : `${r.routineName || 'A conversation'} ${r.status === 'done' ? 'finished' : r.status === 'failed' ? "didn't finish" : 'stopped'}`,
      what: r.title, sub: r.title, result: r.result?.summary || r.reason || '' });
  }
  return items.sort((a, b) => ms(b.at) - ms(a.at)).slice(0, 80);
}

/** The source list: six places, with counts, and the main agent at the bottom. */
function SourceList({ S }) {
  const { data, src, setSrc } = S;
  const needs = needsOf(data).length;
  const counts = {
    overview: needs || '', brief: data.brief?.isToday && data.brief.at !== S.briefSeen && src !== 'brief' ? 'New' : '',
    rooms: liveRooms(data).length || '', routines: (data.routines || []).filter((r) => r.on).length || '',
    team: (data.team || []).filter((m) => m.on).length || '', activity: activityOf(data).filter((a) => Date.now() - ms(a.at) < 6 * 3600e3).length || '',
  };
  const keys = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault(); const el = e.currentTarget;
    const i = SOURCES.findIndex((s) => s.id === src); const d = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
    const n = SOURCES[(i + d + SOURCES.length) % SOURCES.length];
    setSrc(n.id); setTimeout(() => el?.querySelector(`[data-src="${n.id}"]`)?.focus(), 0);
  };
  return html`<nav class="cc-src" aria-label="Command center">
    <div class="cc-src-list" role="tablist" aria-orientation="vertical" onKeyDown=${keys}>
      ${SOURCES.map((s) => html`<button type="button" role="tab" data-src=${s.id} aria-selected=${src === s.id ? 'true' : 'false'} tabIndex=${src === s.id ? 0 : -1}
        class=${'cc-src-row' + (src === s.id ? ' on' : '')} title=${s.label} onClick=${() => { if (src !== s.id) { play('tap'); setSrc(s.id); } }}>
        <${Icon} name=${s.icon} size=${16} /><span class="cc-src-l">${s.label}</span>
        ${counts[s.id] ? html`<span class=${'cc-src-n' + (s.id === 'overview' ? ' hot' : '')}>${counts[s.id]}</span>` : null}
      </button>`)}
    </div>
    <${MainAgentBlock} S=${S} />
  </nav>`;
}
function mainStatus(main) {
  if (main.why && !main.ready) return ['idle', 'Not set up'];
  if (main.busy) return ['working', 'Working'];
  if (main.setup) return ['waiting', 'Needs setup'];
  return ['idle', 'Ready'];
}
function useMainMenu(S) {
  const { data, reload } = S;
  const setMain = (id) => act(() => api.post('/api/command/main', { id }), { ok: 'Main agent changed' }).then(reload);
  return () => (data.choices || []).map((c) => ({ label: plain(c.name), note: c.note, current: c.id === data.main.id, onSelect: () => { if (c.id !== data.main.id) setMain(c.id); } }));
}
function MainAgentBlock({ S }) {
  const m = S.data.main; const [st, word] = mainStatus(m);
  const items = useMainMenu(S);
  return html`<div class="cc-agent">
    <${Menu} items=${items} align="left" up=${true} chevron=${false} btnClass="cc-agent-btn" title=${`Main agent: ${plain(m.name)}. Change it`}
      trigger=${html`<${Av} name=${m.name} size="sm" /><span class="cc-agent-t"><b>${plain(m.name)}</b><${Status} s=${st} word=${word} /></span>`} />
  </div>`;
}

/** The inspector column in doc layouts: always there when wide, a slide-over when the page is narrow. */
function Inspector({ S, title, children }) {
  return html`<section class="cc-end cc-insp" aria-label=${title}>
    <${Bar} title=${title}><${IconBtn} icon="x" label="Close" cls="cc-insp-x" onClick=${() => S.setInsp(false)} /></${Bar}>
    <div class="cc-scroll">${children}</div>
  </section>`;
}
const InspToggle = ({ S }) => html`<${IconBtn} icon="sidebar" label=${S.insp ? 'Hide the side panel' : 'Show the side panel'} cls="cc-insp-btn" onClick=${() => S.setInsp(!S.insp)} />`;

// ------------------------------------------------------------------ Overview
function autoSentence(auto, routines) {
  const sched = routines.filter((r) => r.on && r.kind !== 'order');
  const list = sched.slice(0, 3).map((r) => `${r.name} ${r.when}`);
  const join = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0] || '');
  const more = sched.length > 3 ? `, plus ${sched.length - 3} more` : '';
  if (auto.why) return `Paused. ${auto.why} Nothing starts until it's resumed.`;
  if (auto.on) return sched.length ? `On. ${cap(join(list))}${more}. The team can research, write notes and draft messages; nothing is sent or posted without you.` : 'On, but every routine is switched off. Switch one on under Routines.';
  return sched.length ? `Off. Routines only run when you press Run now. Switched on, it runs ${join(list)}${more}.` : 'Off. Routines only run when you press Run now.';
}
function Overview({ S }) {
  const { data, reload, open, setSrc } = S;
  const { auto, main, routines = [], brief } = data;
  const needs = needsOf(data); const live = liveRooms(data);
  const briefR = routines.find((r) => r.builtIn === 'brief');
  const setAuto = (on) => act(() => api.post('/api/command/auto', { on }), { ok: on ? 'Automation is on' : 'Automation is off' }).then(reload);
  const setPause = (paused) => act(() => api.post('/api/command/pause', { paused }), { ok: paused ? 'Paused. Running conversations were stopped.' : 'Resumed' }).then(reload);
  const runBrief = () => briefR && act(() => api.post(`/api/command/routines/${briefR.id}/run`), { ok: 'The team is writing the brief' }).then(reload);
  const [st, word] = mainStatus(main);
  const coming = routines.filter((r) => r.on).sort((a, b) => (ms(a.nextRun) || 9e15) - (ms(b.nextRun) || 9e15)).slice(0, 5);
  const items = useMainMenu(S);
  const recent = (data.rooms || []).filter((r) => !['running', 'closing'].includes(r.status) && r.result).slice(0, 5);
  return html`
    <section class="cc-mid">
      <${Bar} title="Overview">
        <${Btn} kind="plain" tb icon="plus" label="New conversation" onClick=${() => open('rooms', 'new')} />
        <${Btn} kind="plain" tb icon="book" label="Brief me" disabled=${!briefR || !!briefR.running || !!auto.why} title=${auto.why || (briefR?.running ? 'The brief is being written now' : 'Have the team write today\'s brief now')} onClick=${runBrief} />
        <${InspToggle} S=${S} />
      </${Bar}>
      ${main.setup ? html`<${SetupBanner} S=${S} />` : null}
      <div class="cc-scroll"><div class="cc-doc cc-ov">
        <${Sec} title="Automation">
          <div class="cc-prop">
            <p class="cc-prop-t">${autoSentence(auto, routines)}</p>
            <${Switch} on=${auto.on} label="Run routines on their schedule" disabled=${!!auto.automationPaused} onChange=${setAuto} />
          </div>
          <div class="cc-prop sub">
            <p class="cc-meta">${auto.running ? `${auto.running} conversation${auto.running === 1 ? '' : 's'} running. ` : ''}At most ${auto.maxRooms} at once and ${auto.maxTurns} turns each; a conversation with nothing new for ${auto.idleMin} minutes closes.</p>
            ${auto.automationPaused ? html`<${Link} href="/automations">Open Automations</${Link}>`
              : html`<${Btn} sm kind="plain" icon=${auto.paused ? 'play' : 'pause'} onClick=${() => setPause(!auto.paused)}>${auto.paused ? 'Resume' : 'Pause everything'}</${Btn}>`}
          </div>
        </${Sec}>

        <${Sec} title="Main agent">
          <div class="cc-prop">
            <${Av} name=${main.name} />
            <div class="cc-prop-b"><b>${plain(main.name)}</b><span class="cc-meta">${main.job}</span></div>
            <${Status} s=${st} word=${word} />
            <${Menu} label="Change" items=${items} btnClass="cc-btn sm" chevron=${true} title="Change the main agent" />
          </div>
          <div class="cc-prop sub"><p class="cc-meta">It leads every conversation and hands the parts to the team.</p><${Link} onClick=${() => open('rooms', 'direct')}>Open the direct chat</${Link}></div>
        </${Sec}>

        <${Sec} title="Today's brief" right=${brief ? html`<${Link} onClick=${() => setSrc('brief')}>Read it</${Link}>` : null}>
          ${briefR?.running ? html`<p class="cc-line"><${Spin} /> Writing today's brief…</p>`
            : brief ? html`<div class="cc-brief-peek" onClick=${() => setSrc('brief')}>
                <div class="cc-meta">${brief.isToday ? 'Today' : longDay(brief.at)} at ${timeOf(brief.at)}${brief.fallback ? ' · written from the app\'s numbers' : ''}</div>
                <p>${brief.summary || firstLine(brief.text)}</p>
              </div>`
              : html`<div class="cc-prop"><p class="cc-prop-t cc-ink2">No brief yet today.</p><${Btn} sm disabled=${!briefR || !!auto.why} onClick=${runBrief}>Brief me</${Btn}></div>`}
        </${Sec}>

        <${Sec} title="Needs you" right=${needs.length ? html`<span class="cc-n">${needs.length}</span>` : null}>
          ${needs.length ? html`<div class="cc-rows">${needs.slice(0, 8).map((n) => html`<${NeedRow} key=${n.key} n=${n} S=${S} />`)}</div>`
            : html`<p class="cc-line cc-ink3">Nothing needs you.</p>`}
          ${needs.length > 8 ? html`<p class="cc-line"><${Link} onClick=${() => setSrc('brief')}>Show all ${needs.length}</${Link}></p>` : null}
        </${Sec}>

        <${Sec} title="Conversations now" right=${html`<${Link} onClick=${() => open('rooms', 'new')}>Start one</${Link}>`}>
          ${live.length ? html`<div class="cc-rows">${live.map((r) => html`<button type="button" key=${r.id} class="cc-row" onClick=${() => open('rooms', r.id)}>
              <${Dot} s="working" /><span class="cc-row-b"><b>${r.title}</b><span>${roomWho(r)} · turn ${r.turns} of ${r.maxTurns}${r.working.length ? ` · ${r.working.join(', ')} working` : ''}</span></span><time>${when(r.lastAt || r.startedAt)}</time></button>`)}</div>`
            : html`<p class="cc-line cc-ink3">No conversations running.</p>`}
        </${Sec}>

        <${Sec} title="Coming up">
          ${coming.length ? html`<div class="cc-rows">${coming.map((r) => html`<button type="button" key=${r.id} class="cc-row" onClick=${() => open('routines', r.id)}>
              <${Icon} name="clock" size=${14} stroke=${1.5} /><span class="cc-row-b"><b>${r.name}</b><span>${cap(r.when)}${r.why && r.on && auto.on && !auto.why ? ` · ${r.why.replace(/\.$/, '').split('. ')[0]}` : ''}</span></span>
              <time>${r.running ? 'Running' : r.nextRun ? ahead(r.nextRun) : ''}</time></button>`)}</div>`
            : html`<p class="cc-line cc-ink3">No routines are switched on.</p>`}
        </${Sec}>
      </div></div>
    </section>
    <${Inspector} S=${S} title="Lately">
      <${BoardSec} S=${S} title="Working now" items=${data.board?.working || []} />
      <${Sec} title="Finished conversations">
        ${recent.length ? html`<div class="cc-rows inset">${recent.map((r) => html`<button type="button" key=${r.id} class="cc-row" onClick=${() => open('rooms', r.id)}>
            <${Dot} s=${r.status} /><span class="cc-row-b"><b>${r.title}</b><span>${r.result.summary}</span></span><time>${when(r.endedAt)}</time></button>`)}</div>`
          : html`<p class="cc-line cc-ink3">None yet.</p>`}
      </${Sec}>
      <${BoardSec} S=${S} title="Orders done" items=${(data.board?.done || []).filter((i) => i.kind === 'order').slice(0, 5)} more=${(data.board?.done || []).filter((i) => i.kind === 'order').length > 5} />
    </${Inspector}>`;
}
const roomWho = (r) => [r.lead.name, ...r.members.map((m) => m.name)].join(', ');

function NeedRow({ n, S, quiet }) {
  const dismiss = () => act(() => api.post(n.from === 'board' ? `/api/command/board/${n.id}/dismiss` : `/api/command/needs/${encodeURIComponent(n.id)}/dismiss`), { sound: 'tap' }).then(S.reload);
  const login = () => act(() => api.post('/api/agentnet/claude/code/login'), { ok: (r) => r?.message || 'A sign-in window opened' }).then(S.reload);
  return html`<div class="cc-row need">
    <${Dot} s="waiting" />
    <span class="cc-row-b"><b class="wrap">${n.text}</b>${n.roomId && !quiet ? html`<span><${Link} onClick=${() => S.open('rooms', n.roomId)}>From a conversation</${Link}>${n.at ? ` · ${when(n.at)}` : ''}</span>` : null}</span>
    <span class="cc-row-a">
      ${n.login ? html`<${Btn} sm icon="key" onClick=${login}>Sign in</${Btn}>` : null}
      ${n.hal ? html`<${Link} onClick=${openHal}>Open HAL</${Link}>` : n.link ? html`<${Link} href=${n.link}>Open</${Link}>` : null}
      <${IconBtn} icon="x" label="Take it off the list" onClick=${dismiss} />
    </span>
  </div>`;
}

/** Board items (orders to the main agent, and work the team picked up) as rows that open in place. */
function BoardSec({ S, title, items, more }) {
  if (!items.length) return null;
  return html`<${Sec} title=${title} right=${more ? html`<${Link} onClick=${() => S.setSrc('activity')}>Show all</${Link}>` : null}>
    <div class="cc-rows inset">${items.map((i) => html`<${Task} key=${i.id} i=${i} S=${S} />`)}</div>
  </${Sec}>`;
}
function Task({ i, S }) {
  const [open, setOpen] = useState(i.status === 'needs');
  const retry = () => act(() => api.post(`/api/command/orders/${i.id}/retry`), { ok: 'Sent again' }).then(S.reload);
  const dismiss = () => act(() => api.post(`/api/command/board/${i.id}/dismiss`), { sound: 'tap' }).then(S.reload);
  const login = () => act(() => api.post('/api/agentnet/claude/code/login'), { ok: (r) => r?.message || 'A sign-in window opened' }).then(S.reload);
  return html`<div class=${'cc-task' + (open ? ' open' : '')}>
    <button type="button" class="cc-row" aria-expanded=${open ? 'true' : 'false'} onClick=${() => setOpen(!open)}>
      <${Dot} s=${i.status} /><span class="cc-row-b"><b>${taskLabel(i.title)}</b><span>${plain(i.who)}${i.source ? ` · ${i.source}` : ''} · ${i.statusLabel}</span></span><time>${when(i.at)}</time>
    </button>
    ${open ? html`<div class="cc-task-d">
      ${i.ask ? html`<p><b>It asks:</b> ${i.ask}</p>` : null}
      ${i.error ? html`<p class="cc-bad-t">${i.error}</p>` : null}
      ${(i.steps || []).map((s) => html`<div key=${s.id} class="cc-step"><${Dot} s=${s.status} /><span><b>${s.label}</b>${s.what ? ` · ${s.what}` : ''}</span></div>`)}
      ${i.result ? html`<div class="cc-result">${md(i.result)}</div>` : null}
      <div class="cc-acts">
        ${i.status === 'needs' && i.link ? html`<${Link} href=${i.link}>${i.kind === 'team' ? 'Answer it on the Bots page' : 'Open it'}</${Link}>` : null}
        ${i.login ? html`<${Link} onClick=${login}>Sign in to Claude Code</${Link}>` : null}
        ${i.kind === 'order' && ['failed', 'stopped'].includes(i.status) ? html`<${Link} onClick=${retry}>Send again</${Link}>` : null}
        ${['failed', 'stopped'].includes(i.status) ? html`<${Link} onClick=${dismiss}>Clear</${Link}>` : null}
        ${i.kind !== 'order' && i.status !== 'needs' && i.link ? html`<${Link} href=${i.link}>Open</${Link}>` : null}
      </div>
    </div>` : null}
  </div>`;
}

/** The main agent can't run: say why in plain words, with the button that fixes it. */
function SetupBanner({ S }) {
  const { data, reload } = S; const setup = data.main.setup; const fb = data.fallback;
  const run = (path) => act(() => api.post(path)).then((r) => { if (r?.ok === false) toast(r.needsNode ? 'Installing needs Node.js. Run Start Euclidean.bat once (it installs it), then try again.' : r.error || 'That didn\'t work. Try again.', { kind: 'error' }); else if (r) toast(r.message || 'Done', { kind: 'ok' }); reload(); });
  const useFb = () => act(() => api.post('/api/command/main', { id: fb.id }), { ok: 'Main agent changed' }).then(reload);
  return html`<div class="cc-banner" role="status">
    <${Icon} name="alert" size=${16} />
    <div class="cc-banner-t"><b>${setup.title}</b><span>${setup.text}</span></div>
    <div class="cc-banner-a">
      ${setup.need === 'brain' ? html`<${Btn} kind="primary" sm onClick=${() => navigate('/settings?tab=ai')}>Set up the free AI</${Btn}><${Btn} kind="plain" sm onClick=${() => navigate(`/bots?bot=${setup.botId}`)}>Change its brain</${Btn}>`
        : html`${setup.need === 'install' ? html`<${Btn} kind="primary" sm icon="download" onClick=${() => run('/api/agentnet/claude/code/install')}>Install Claude Code</${Btn}>` : null}
          <${Btn} kind=${setup.need === 'install' ? 'plain' : 'primary'} sm icon="key" onClick=${() => run('/api/agentnet/claude/code/login')}>Sign in to Claude Code</${Btn}>
          ${fb ? html`<${Btn} kind="plain" sm onClick=${useFb}>Use ${plain(fb.name)} instead</${Btn}>` : null}`}
    </div>
  </div>`;
}

// ------------------------------------------------------------------ Today's brief
function BriefView({ S }) {
  const { data, reload, open } = S;
  const { brief, routines = [], auto } = data;
  const briefR = routines.find((r) => r.builtIn === 'brief');
  const { data: hist } = useApi('/api/command/rooms?limit=100', ['command']);
  const [pickId, setPickId] = useState(null);
  const past = (hist?.rooms || []).filter((r) => r.kind === 'brief' && r.result && !['running', 'closing'].includes(r.status));
  const run = () => briefR && act(() => api.post(`/api/command/routines/${briefR.id}/run`), { ok: 'The team is writing the brief' }).then(reload);
  // The brief shown: one picked from Earlier briefs, else the latest (kept by the server with its live needs-you list).
  const room = pickId ? past.find((r) => r.id === pickId) : null;
  const doc = room ? { at: room.endedAt, roomId: room.id, title: room.title, summary: room.result.summary, text: room.result.text, needsYou: room.result.needsYou || [], fallback: room.result.fallback, lead: room.lead.name }
    : brief ? { ...brief, lead: past.find((r) => r.id === brief.roomId)?.lead.name || plain(data.main.name) } : null;
  const needs = room ? doc.needsYou.map((x) => ({ key: x.id, id: x.id, from: 'room', text: x.text, link: x.link, hal: x.open === 'hal' })) : needsOf(data);
  const running = briefR?.running;
  return html`
    <section class="cc-mid">
      <${Bar} title="Today's brief" meta=${doc ? shortDate(doc.at) : null}>
        <${Btn} kind="primary" tb icon="refresh" label=${doc ? 'Brief me again' : 'Brief me'} disabled=${!briefR || !!running || !!auto.why} title=${auto.why || (running ? 'The brief is being written now' : undefined)} onClick=${run} />
        <${InspToggle} S=${S} />
      </${Bar}>
      <div class="cc-scroll">
        ${running ? html`<p class="cc-line cc-pad"><${Spin} /> Writing today's brief… <${Link} onClick=${() => open('rooms', running)}>Watch the team</${Link}></p>` : null}
        ${!doc ? (running ? null : html`<${Empty} text="No brief yet today."><${Btn} kind="primary" disabled=${!briefR || !!auto.why} onClick=${run}>Brief me</${Btn}></${Empty}>`)
          : html`<article class="cc-doc">
            <h1>${longDay(doc.at)}</h1>
            <p class="cc-meta">Written by ${doc.lead} at ${timeOf(doc.at)}${doc.fallback ? ' · from the app\'s own numbers, because the team didn\'t finish one' : ''}${doc.roomId ? html` · <${Link} onClick=${() => open('rooms', doc.roomId)}>See how the team wrote it</${Link}>` : null}</p>
            ${room ? html`<p class="cc-meta">An earlier brief. <${Link} onClick=${() => setPickId(null)}>Back to the latest</${Link}></p>` : null}
            <h2>Needs you</h2>
            ${needs.length ? html`<div class="cc-rows flat">${needs.map((n) => html`<${NeedRow} key=${n.key} n=${n} S=${S} quiet=${true} />`)}</div>` : html`<p class="cc-ink3">Nothing needs you.</p>`}
            ${doc.summary ? html`<h2>In short</h2><p>${doc.summary}</p>` : null}
            ${doc.text && doc.text.trim() !== (doc.summary || '').trim() ? html`<h2>The brief</h2><div class="cc-md">${md(doc.text)}</div>` : null}
            ${!room && doc.digest && doc.digest.trim() !== (doc.text || '').trim() ? html`<h2>From the app's numbers</h2><div class="cc-md">${md(doc.digest)}</div>` : null}
          </article>`}
      </div>
    </section>
    <${Inspector} S=${S} title="Earlier briefs">
      ${past.length ? html`<div class="cc-rows inset">${past.map((r) => html`<button type="button" key=${r.id} class=${'cc-row' + ((pickId ? pickId === r.id : brief?.roomId === r.id) ? ' on' : '')} onClick=${() => { setPickId(brief?.roomId === r.id ? null : r.id); S.setInsp(false); }}>
          <span class="cc-row-b"><b>${longDay(r.endedAt)}</b><span>${r.result.summary || firstLine(r.result.text)}</span></span><time>${timeOf(r.endedAt)}</time></button>`)}</div>`
        : html`<p class="cc-line cc-ink3">${hist ? 'Briefs the team writes show here.' : 'Loading…'}</p>`}
    </${Inspector}>`;
}

// ------------------------------------------------------------------ Conversations
function Rooms({ S }) {
  const { data, sel, open, pick, back } = S;
  const rooms = data.rooms || []; const id = sel.rooms; const m = data.main;
  const mainBusy = !!(m.chat?.busy || m.busy);
  return html`
    <section class="cc-mid">
      <${Bar} title="Conversations"><${Btn} kind="plain" tb icon="plus" label="New" title="Start a new conversation" onClick=${() => open('rooms', 'new')} /></${Bar}>
      <div class="cc-scroll" onKeyDown=${listKeys(pick('rooms'))}>
        <div class="cc-list">
          <button type="button" data-row="direct" class=${'cc-row' + (id === 'direct' ? ' on' : '')} onClick=${() => open('rooms', 'direct')}>
            <${Av} name=${m.name} /><span class="cc-row-b"><b>Direct chat with ${plain(m.name)}</b><span>${mainBusy ? 'Working on an order' : 'Give the main agent an order yourself'}</span></span>
            ${mainBusy ? html`<${Dot} s="working" />` : null}
          </button>
          ${rooms.map((r) => html`<button type="button" key=${r.id} data-row=${r.id} class=${'cc-row' + (id === r.id ? ' on' : '')} onClick=${() => open('rooms', r.id)}>
            ${['running', 'closing'].includes(r.status) ? html`<${Dot} s="working" />` : html`<i class="cc-dot none" />`}
            <span class="cc-row-b"><b>${r.title}</b><span>${['running', 'closing'].includes(r.status) ? '' : `${r.statusLabel} · `}${roomWho(r)}</span></span>
            <time>${when(r.lastAt || r.startedAt)}</time>
          </button>`)}
        </div>
        ${!rooms.length ? html`<${Empty} text="No conversations yet."><${Btn} onClick=${() => open('rooms', 'new')}>New conversation</${Btn}></${Empty}>` : null}
      </div>
    </section>
    <section class="cc-end">
      ${id === 'new' ? html`<${NewRoom} S=${S} />` : id === 'direct' ? html`<${DirectChat} S=${S} />`
        : id ? html`<${RoomView} key=${id} id=${id} S=${S} />`
          : html`<${Bar} title="" back onBack=${back} /><${Empty} text="Select a conversation." />`}
    </section>`;
}

function NewRoom({ S }) {
  const { data, reload, open, back } = S;
  const people = (data.team || []).filter((x) => x.ready !== false);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState(() => new Set(people.filter((x) => x.on).map((x) => x.id)));
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  useEffect(() => { box.current?.focus(); }, []);
  const flip = (id) => { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); };
  const blocked = data.auto.why || (data.auto.running >= data.auto.maxRooms ? `${data.auto.running} conversations are already running (the most at once is ${data.auto.maxRooms}). Wait for one to finish or stop one.` : null);
  const start = async () => {
    const t = text.trim(); if (!t) { toast('Write what the team should talk about.', { kind: 'error' }); return; }
    const on = people.filter((x) => x.on && picked.has(x.id)).map((x) => x.id);
    setBusy(true);
    const r = await act(() => api.post('/api/command/rooms', { text: t, members: on.length ? on : 'all' }), { sound: 'success' });
    setBusy(false);
    if (r?.room) { reload(); open('rooms', r.room.id); }
  };
  return html`
    <${Bar} title="New conversation" back onBack=${back} />
    ${blocked ? html`<div class="cc-notice"><${Icon} name="alert" size=${14} /><span>${blocked}</span></div>` : null}
    <div class="cc-scroll"><div class="cc-form">
      <label class="cc-label">What should the team work on?
        <textarea ref=${box} class="cc-field" rows="5" value=${text} onInput=${(e) => setText(e.target.value)} placeholder="For example: plan a welcome video for Stringer and draft a short note to him."
          onKeyDown=${(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); start(); } }} />
      </label>
      <div class="cc-hint">Ideas: ${TOPICS.map((tp, i) => html`${i ? ' · ' : ''}<${Link} onClick=${() => setText(tp)}>${tp.split(' ').slice(0, 5).join(' ')}…</${Link}>`)}</div>
      <div class="cc-label">Who joins<span class="cc-hint">${plain(data.main.name)} leads and hands the parts out. Only the people picked here can be asked.</span></div>
      <div class="cc-checks">
        ${people.map((p) => html`<label key=${p.id} class=${'cc-check' + (p.on ? '' : ' off')}>
          <input type="checkbox" checked=${p.on && picked.has(p.id)} disabled=${!p.on} onChange=${() => flip(p.id)} />
          <span class="cc-check-b"><b>${plain(p.name)}</b><span>${p.on ? p.job : 'Switched off on the Team page'}</span></span>
        </label>`)}
      </div>
      <p class="cc-hint">Nobody sends, posts or approves anything. Drafts wait in Approvals for you.</p>
    </div></div>
    <div class="cc-foot" data-hal-avoid><span class="cc-grow" /><${Btn} kind="plain" onClick=${back}>Cancel</${Btn}><${Btn} kind="primary" icon="send" busy=${busy} disabled=${!!blocked || !text.trim()} onClick=${start}>Start</${Btn}></div>`;
}

/** Split an agent message into who it hands work to (@Name lines) for the quiet hand-off line. */
function handLine(m) {
  const to = m.mentions.length ? m.mentions.map((x) => x.name) : m.to.filter((x) => x !== 'Everyone');
  const task = firstLine(String(m.text || '').split('\n').filter((l) => /@[A-Za-z]/.test(l)).join(' ').replace(/(^|\s)@[A-Za-z][\w.\/-]*:?/g, ' ')) || firstLine(m.text);
  return { to: to.join(', '), task: task.replace(/\s{2,}/g, ' ').trim() };
}
function Transcript({ msgs, room }) {
  const out = []; let prev = null;
  const hasResult = msgs.some((x) => x.role === 'result') && room?.result;
  const lastResult = [...msgs].reverse().find((x) => x.role === 'result');
  for (let k = 0; k < msgs.length; k++) {
    let m = msgs[k];
    // The lead's "DONE: ..." is shown as the Result block below it, so it isn't shown twice.
    if (hasResult && m.role === 'lead' && /^\s*DONE:/i.test(m.text || '')) continue;
    // "@Scout do this" lines are shown as the quiet hand-off lines that follow, so they come out of the message itself.
    if (!m.handoff && msgs[k + 1]?.handoff && msgs[k + 1].who.name === m.who.name) {
      const rest = String(m.text || '').split('\n').filter((l) => !/^\s*@[A-Za-z]/.test(l)).join('\n').trim();
      if (!rest) continue;
      m = { ...m, text: rest };
    }
    if (m.role === 'result' && room?.result && m === lastResult) { out.push(html`<${ResultBlock} key=${m.id} r=${room.result} room=${room} />`); prev = null; continue; }
    if (m.role === 'result') { out.push(html`<${OldResult} key=${m.id} m=${m} />`); prev = null; continue; }
    if (m.role === 'system' || m.role === 'nudge' || m.role === 'result') { out.push(html`<${SysLine} key=${m.id} m=${m} />`); prev = null; continue; }
    if (m.handoff) { out.push(html`<${HandLine} key=${m.id} m=${m} />`); prev = null; continue; }
    const cont = prev && prev.who.name === m.who.name && ms(m.time) - ms(prev.time) < 180000;
    out.push(html`<${MsgRow} key=${m.id} m=${m} cont=${cont} />`); prev = m;
  }
  return out;
}
function MsgRow({ m, cont }) {
  const name = m.role === 'founder' ? 'You' : m.role === 'command' ? 'Command center' : plain(m.who.name);
  const failed = m.deliveries.filter((d) => d.status === 'failed' || d.error);
  return html`<div class=${'cc-msg' + (cont ? ' cont' : '')}>
    ${cont ? html`<span />` : html`<${Av} name=${name} />`}
    <div class="cc-msg-b">
      ${cont ? null : html`<div class="cc-msg-h"><b>${name}</b><time>${timeOf(m.time)}</time>${m.to.length && m.role !== 'lead' ? html`<span class="cc-meta">to ${m.to.join(', ')}</span>` : null}</div>`}
      <div class="cc-msg-t">${rich(m.text)}</div>
      ${failed.length ? html`<div class="cc-meta cc-bad-t">${failed.map((d) => `${d.name} couldn't answer${d.error ? `: ${d.error}` : ''}`).join('. ')}</div>` : null}
    </div>
  </div>`;
}
/** @Name in ink, links in the accent, the rest as typed. */
function rich(text) {
  const parts = String(text || '').split(/(@[A-Za-z][\w.\/-]{0,30}|https?:\/\/[^\s)]+)/g);
  return parts.map((p, i) => (i % 2 === 0 ? p : p.startsWith('@') ? html`<b>${p}</b>` : html`<a href=${p} target="_blank" rel="noopener noreferrer">${p}</a>`));
}
function HandLine({ m }) {
  const [open, setOpen] = useState(false);
  const { to, task } = handLine(m);
  return html`<div class="cc-sys-w"><button type="button" class="cc-sys" aria-expanded=${open ? 'true' : 'false'} onClick=${() => setOpen(!open)}>
    <${Icon} name=${open ? 'chevronDown' : 'chevronRight'} size=${12} /><span><b>${plain(m.who.name)}</b> asked <b>${to || 'the team'}</b>: ${task}</span><time>${timeOf(m.time)}</time></button>
    ${open ? html`<div class="cc-sys-r">${rich(m.text)}</div>` : null}</div>`;
}
function SysLine({ m }) {
  const [open, setOpen] = useState(false);
  // The Command center's nudge to the lead is an instruction meant for the AI: a short line, its words behind the chevron.
  const nudge = m.role === 'nudge';
  const long = nudge || String(m.text || '').length > 140 || String(m.text || '').includes('\n');
  return html`<div class="cc-sys-w"><button type="button" class="cc-sys" disabled=${!long} aria-expanded=${long ? (open ? 'true' : 'false') : null} onClick=${() => setOpen(!open)}>
    <${Icon} name=${long ? (open ? 'chevronDown' : 'chevronRight') : 'info'} size=${12} /><span>${nudge ? html`<b>Command center</b> nudged the lead` : firstLine(m.text)}</span><time>${timeOf(m.time)}</time></button>
    ${open ? html`<div class="cc-sys-r">${m.text}</div>` : null}</div>`;
}
/** A result from an earlier round of a conversation that was carried on (the room keeps only the newest as data). */
function OldResult({ m }) {
  return html`<div class="cc-msg result"><span class="cc-av" aria-hidden="true"><${Icon} name="check" size=${12} /></span><div class="cc-msg-b">
    <div class="cc-msg-h"><b>Result</b><time>${timeOf(m.time)}</time><span class="cc-meta">earlier round</span></div><div class="cc-msg-t pre">${m.text}</div></div></div>`;
}
function ResultBlock({ r, room }) {
  const list = (title, a) => (a?.length ? html`<h3>${title}</h3><ul>${a.map((x, i) => html`<li key=${i}>${typeof x === 'string' ? x : x.link ? html`${x.text} <${Link} href=${x.link}>Open</${Link}>` : x.text}</li>`)}</ul>` : null);
  return html`<div class="cc-msg result">
    <span class="cc-av" aria-hidden="true"><${Icon} name="check" size=${12} /></span>
    <div class="cc-msg-b">
      <div class="cc-msg-h"><b>Result</b><time>${timeOf(room.endedAt)}</time>${r.fallback ? html`<span class="cc-meta">written from what was said</span>` : null}</div>
      <div class="cc-msg-t">
        <p>${r.summary}</p>
        ${list('Decided', r.decided)}${list('Done', r.done)}${list('Made', r.made)}
        <h3>Needs you</h3>${r.needsYou?.length ? html`<ul>${r.needsYou.map((x) => html`<li key=${x.id}>${x.text}${x.open === 'hal' ? html` <${Link} onClick=${openHal}>Open HAL</${Link}>` : x.link ? html` <${Link} href=${x.link}>Open</${Link}>` : null}</li>`)}</ul>` : html`<p class="cc-ink3">Nothing.</p>`}
      </div>
    </div>
  </div>`;
}

function RoomView({ id, S }) {
  const { data: d, error, reload } = useApi(`/api/command/rooms/${id}`, ['command', 'agents']);
  const scroller = useRef(null); const stick = useRef(true);
  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [d]);
  if (error) return html`<${Bar} title="Conversation" back onBack=${S.back} /><${Empty} text=${error.status === 404 ? 'This conversation is gone.' : `It couldn't load. ${error.message}`} />`;
  if (!d) return html`<${Bar} title="" back onBack=${S.back} /><div class="cc-empty"><p><${Spin} /> Loading…</p></div>`;
  const { room, messages } = d; const live = ['running', 'closing'].includes(room.status);
  const stop = () => act(() => api.post(`/api/command/rooms/${id}/stop`), { sound: 'tap' }).then(() => { reload(); S.reload(); });
  const say = (text) => act(() => api.post(`/api/command/rooms/${id}/say`, { text }), { sound: 'tap' }).then((r) => { if (r) { stick.current = true; reload(); S.reload(); } return r; });
  const names = [room.lead.name, ...room.members.map((x) => x.name)];
  return html`
    <${Bar} title=${room.title} meta=${html`<${Status} s=${room.status === 'running' ? 'working' : room.status} word=${room.status === 'running' ? 'Live' : room.statusLabel} />`} back onBack=${S.back}>
      ${live ? html`<${Btn} kind="plain" tb icon="stop" label="Stop" title="Stop this conversation" onClick=${stop} />` : null}
      <${Menu} icon="more" chevron=${false} btnClass="cc-icon-btn" title="More" items=${[
        { label: 'Open in Agent conversations', note: 'System page, with every setting', onSelect: () => navigate('/system?tab=conversations') },
        ...(room.routineId ? [{ label: `Open the routine "${room.routineName || 'routine'}"`, onSelect: () => S.open('routines', room.routineId) }] : []),
      ]} />
    </${Bar}>
    <div class="cc-scroll" ref=${scroller} onScroll=${(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      <div class="cc-tx">
        <p class="cc-tx-h">${room.lead.name} leads${room.members.length ? ` with ${room.members.map((x) => x.name).join(', ')}` : ''}. ${room.routineName ? `Started by the routine "${room.routineName}"` : room.startedBy ? `Started by ${room.startedBy}` : 'Started'} ${shortDate(room.startedAt)}. Turn ${room.turns} of ${room.maxTurns}.</p>
        <${Transcript} msgs=${messages} room=${room} />
        ${live && (room.working.length || room.waitingOn.length) ? html`<p class="cc-working"><${Spin} />${room.working.length ? `${room.working.join(', ')} ${room.working.length === 1 ? 'is' : 'are'} working` : ''}${room.working.length && room.waitingOn.length ? ' · ' : ''}${room.waitingOn.length ? `waiting on ${room.waitingOn.join(', ')}` : ''}</p>` : null}
        ${!live && room.reason && room.status !== 'done' ? html`<p class="cc-tx-h">${room.reason}</p>` : null}
      </div>
    </div>
    <${Composer} names=${names} onSend=${say} disabled=${S.data.auto.why} placeholder=${live ? 'Join in. Start with @Name to ask one of them.' : 'Write to carry the conversation on.'} />`;
}

/** The composer: grows with the text, Enter sends, @ suggests the people in the conversation. */
function Composer({ names, onSend, disabled, placeholder, busy, onStop, sendLabel = 'Send' }) {
  const [text, setText] = useState(''); const box = useRef(null);
  const [sug, setSug] = useState(null); // { q, i }
  useEffect(() => { const t = box.current; if (t) { t.style.height = 'auto'; t.style.height = Math.min(160, t.scrollHeight) + 'px'; } }, [text]);
  const matches = sug ? names.filter((n) => n.toLowerCase().startsWith(sug.q.toLowerCase())).slice(0, 6) : [];
  const onInput = (e) => { const v = e.target.value; setText(v); const m = /(?:^|\s)@([\w.-]*)$/.exec(v.slice(0, e.target.selectionStart)); setSug(m ? { q: m[1], i: 0 } : null); };
  const choose = (n) => { setText(text.replace(/@([\w.-]*)$/, `@${n.split(' ')[0]} `)); setSug(null); box.current?.focus(); };
  const send = async () => { const t = text.trim(); if (!t || disabled) return; setText(''); setSug(null); const r = await onSend(t); if (r === null) setText(t); };
  const keys = (e) => {
    if (matches.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setSug({ ...sug, i: (sug.i + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length }); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(matches[sug.i] || matches[0]); return; }
      if (e.key === 'Escape') { setSug(null); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  };
  return html`<footer class="cc-composer" data-hal-avoid>
    ${matches.length ? html`<div class="cc-menu left up cc-sug" role="listbox">${matches.map((n, i) => html`<button type="button" role="option" aria-selected=${i === sug.i ? 'true' : 'false'} class=${'cc-mi' + (i === sug.i ? ' on' : '')} onMouseDown=${(e) => { e.preventDefault(); choose(n); }}><span class="cc-mi-t"><span>${n}</span></span></button>`)}</div>` : null}
    <div class="cc-comp-row">
      <textarea ref=${box} class="cc-field cc-comp-box" rows="1" value=${text} aria-label="Message" placeholder=${disabled ? `${disabled} Resume it to carry on.` : placeholder} disabled=${!!disabled} onInput=${onInput} onKeyDown=${keys} />
      ${onStop && busy ? html`<${Btn} kind="plain" icon="stop" label="Stop" onClick=${onStop} />` : null}
      <${Btn} kind="primary" icon="send" disabled=${!text.trim() || !!disabled} onClick=${send}>${busy ? 'Queue' : sendLabel}</${Btn}>
    </div>
    <div class="cc-comp-hint">Enter to send, Shift+Enter for a new line</div>
  </footer>`;
}

/** The main agent's own chat: Claude's Claude-tab chat, or the bot's thread. Orders menu on top. */
function DirectChat({ S }) {
  const { data, reload, back } = S; const m = data.main;
  const busy = !!(m.chat?.busy || m.busy);
  const order = (text, kind = 'quick') => act(() => api.post('/api/command/send', { text, order: kind }), { ok: busy ? 'Order queued: it goes next' : 'Order sent' }).then(reload);
  const stop = () => act(() => api.post('/api/command/stop'), { sound: 'tap' }).then(reload);
  const [st, word] = mainStatus(m);
  return html`
    <${Bar} title=${`Direct chat with ${plain(m.name)}`} meta=${html`<${Status} s=${st} word=${word} />`} back onBack=${back}>
      <${Menu} label="Orders" items=${ORDERS.map((o) => ({ label: o.label, note: o.text, onSelect: () => order(o.text), disabled: !m.ready }))} title="Send a ready-made order" />
      ${busy ? html`<${Btn} kind="plain" tb icon="stop" label="Stop" onClick=${stop} />` : null}
    </${Bar}>
    ${m.setup ? html`<${SetupBanner} S=${S} />` : null}
    <div class="cc-chat">
      ${m.kind === 'claude'
        ? m.chat ? html`<${Chat} key=${m.chat.id} chat=${m.chat} status=${data.claude} reloadChats=${reload} reloadStatus=${reload} onGone=${reload} />`
          : html`<${Empty} text="Claude's chat isn't ready yet. Set Claude Code up above, or make one of the bots the main agent." />`
        : html`<${BotMain} main=${m} />`}
    </div>`;
}

/** The main agent is one of the bots: its thread; orders go through the Command center (with the team note). */
function BotMain({ main }) {
  const { data, reload } = useApi(`/api/bots/${main.botId}`, ['bots']);
  const scroller = useRef(null);
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [data]);
  const busy = data?.bot?.busy;
  const send = (t) => api.post('/api/command/send', { text: t }).then(() => { reload(); return true; }).catch((e) => { toast(e.message, { kind: 'error' }); return null; });
  const stop = () => act(() => api.post('/api/command/stop'), { sound: 'tap' }).then(reload);
  const msgs = (data?.messages || []).filter((x) => x.text);
  const run = busy ? data?.runs?.[busy.runId] : null;
  let prev = null;
  return html`<div class="cc-botchat">
    <div class="cc-scroll" ref=${scroller}><div class="cc-tx">
      ${data && !msgs.length ? html`<${Empty} text=${`Give ${plain(main.name)} an order, or pick one from Orders.`} />` : null}
      ${msgs.map((x) => {
        const you = x.role === 'you'; const name = you ? 'You' : plain(main.name);
        const cont = prev && prev.role === x.role && ms(x.createdAt || x.at) - ms(prev.createdAt || prev.at) < 180000; prev = x;
        return html`<div key=${x.id} class=${'cc-msg' + (cont ? ' cont' : '')}>${cont ? html`<span />` : html`<${Av} name=${name} />`}<div class="cc-msg-b">
          ${cont ? null : html`<div class="cc-msg-h"><b>${name}</b><time>${timeOf(x.createdAt || x.at)}</time></div>`}
          <div class="cc-msg-t">${you ? x.text : html`<div class="cc-md">${md(x.text)}</div>`}</div>
          ${x.by === 'routine' ? html`<div class="cc-meta">From a routine</div>` : null}${x.queued ? html`<div class="cc-meta">Waiting, goes next</div>` : null}
        </div></div>`;
      })}
      ${busy ? html`<p class="cc-working"><${Spin} />${busy.status === 'waiting' ? html`Waiting for your OK. <${Link} href=${`/bots?bot=${main.botId}`}>Answer it</${Link}>` : `${plain(main.name)} is working · ${run?.note || busy.note || 'thinking'}`}</p>` : null}
    </div></div>
    <${Composer} names=${[]} busy=${!!busy} onStop=${stop} onSend=${send} placeholder=${`Give ${plain(main.name)} an order…`} />
  </div>`;
}

// ------------------------------------------------------------------ Routines
function Routines({ S }) {
  const { data, reload, sel, open, pick, back } = S;
  const list = data.routines || []; const id = sel.routines; const auto = data.auto;
  const setAuto = (on) => act(() => api.post('/api/command/auto', { on }), { ok: on ? 'Routines run on their schedule' : 'Routines only run when you press Run now' }).then(reload);
  const flip = (r, on) => act(() => api.patch(`/api/command/routines/${r.id}`, { on }), { sound: 'tap' }).then(reload);
  const cur = list.find((r) => r.id === id);
  const notice = auto.why ? html`${auto.why} ${auto.automationPaused ? html`<${Link} href="/automations">Open Automations</${Link}>` : html`<${Link} onClick=${() => act(() => api.post('/api/command/pause', { paused: false }), { ok: 'Resumed' }).then(reload)}>Resume</${Link}>`}`
    : !auto.on ? html`Automation is off, so routines only run when you press Run now. <${Link} onClick=${() => setAuto(true)}>Turn it on</${Link}>` : null;
  return html`
    <section class="cc-mid">
      <${Bar} title="Routines">
        <span class="cc-bar-sw"><span class="cc-bar-swl">On schedule</span><${Switch} on=${auto.on} label="Run routines on their schedule" disabled=${!!auto.automationPaused} onChange=${setAuto} /></span>
        <${Btn} kind="plain" tb icon="plus" label="New" title="New routine" onClick=${() => open('routines', 'new')} />
      </${Bar}>
      ${notice ? html`<div class="cc-notice"><${Icon} name="alert" size=${14} /><span>${notice}</span></div>` : null}
      <div class="cc-scroll" onKeyDown=${listKeys(pick('routines'))}>
        <div class="cc-list">${list.map((r) => html`<div key=${r.id} class=${'cc-row-w' + (id === r.id ? ' on' : '')}>
          <button type="button" data-row=${r.id} class=${'cc-row' + (id === r.id ? ' on' : '') + (r.on ? '' : ' dim')} onClick=${() => open('routines', r.id)}>
            ${r.running ? html`<${Dot} s="working" />` : r.lastResult ? html`<${Dot} s=${r.lastResult.status === 'sent' ? 'done' : r.lastResult.status} />` : html`<i class="cc-dot none" />`}
            <span class="cc-row-b"><b>${r.name}</b><span>${r.running ? 'Running now' : cap(r.when)}${!r.running && r.nextRun ? ` · next ${ahead(r.nextRun)}` : !r.on ? ' · off' : ''}</span></span>
          </button>
          <${Switch} on=${r.on} label=${`${r.name} on`} onChange=${(v) => flip(r, v)} />
        </div>`)}</div>
        ${!list.length ? html`<${Empty} text="No routines yet."><${Btn} onClick=${() => open('routines', 'new')}>New routine</${Btn}></${Empty}>` : null}
      </div>
    </section>
    <section class="cc-end">
      ${id === 'new' ? html`<${RoutineEditor} key="new" S=${S} />` : cur ? html`<${RoutineEditor} key=${cur.id} r=${cur} S=${S} />`
        : html`<${Bar} title="" back onBack=${back} /><${Empty} text="Select a routine." />`}
    </section>`;
}

const pad2 = (s) => String(s || '').replace(/^(\d):/, '0$1:');
function RoutineEditor({ r = null, S }) {
  const { data, reload, open, back } = S;
  const sch = r?.schedule || {};
  const blank = { name: '', kind: 'task', instructions: '', every: 'weekday', at: '09:00', day: 1, hours: 3, times: '09:00, 15:00', on: true, members: 'all' };
  const fromR = r ? { name: r.name, kind: r.kind, instructions: r.instructions, every: EVERY.some((e) => e.value === sch.every) ? sch.every : 'day', at: pad2(sch.at || '09:00'), day: sch.day ?? 1, hours: sch.hours || 3, times: (sch.times || ['09:00', '15:00']).join(', '), on: r.on, members: r.members || 'all' } : blank;
  const [f, setF] = useState(fromR);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const dirty = JSON.stringify(f) !== JSON.stringify(fromR);
  const team = (data.team || []).filter((x) => x.ready !== false);
  const everyone = f.members === 'all';
  const memberSet = new Set(Array.isArray(f.members) ? f.members.map((x) => String(x).toLowerCase()) : []);
  const isIn = (p) => everyone || memberSet.has(p.id.toLowerCase()) || memberSet.has(plain(p.name).toLowerCase());
  const flipMember = (p) => {
    const cur = everyone ? team.filter((x) => x.on).map((x) => x.id) : team.filter(isIn).map((x) => x.id);
    const next = cur.includes(p.id) ? cur.filter((x) => x !== p.id) : [...cur, p.id];
    set('members', next.length ? next : 'all');
  };
  const body = () => {
    const b = { name: f.name.trim(), instructions: f.instructions.trim(), on: f.on, members: f.kind === 'order' ? 'all' : f.members, schedule: { every: f.every, at: f.at, ...(f.every === 'week' ? { day: Number(f.day) } : {}), ...(f.every === 'hours' ? { hours: Number(f.hours) } : {}), ...(f.every === 'times' ? { times: f.times.split(/[,\s]+/).filter(Boolean) } : {}) } };
    if (!r || !r.builtIn) b.kind = f.kind;
    return b;
  };
  const save = async () => {
    if (!f.instructions.trim()) { toast('Write what the team should do each time.', { kind: 'error' }); return; }
    if (f.every === 'times' && !f.times.split(/[,\s]+/).some((x) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(x))) { toast('Write the times like 09:00, 15:00.', { kind: 'error' }); return; }
    setBusy(true);
    const res = await act(() => (r ? api.patch(`/api/command/routines/${r.id}`, body()) : api.post('/api/command/routines', body())), { ok: r ? 'Saved' : 'Routine added' });
    setBusy(false);
    if (res) { reload(); if (!r && res.id) open('routines', res.id); }
  };
  const remove = async () => { if (await confirmDialog({ title: 'Delete this routine?', text: r.name, confirm: 'Delete' })) act(() => api.del(`/api/command/routines/${r.id}`), { ok: 'Deleted' }).then((x) => { if (x) { reload(); open('routines', null); } }); };
  const runNow = () => act(() => api.post(`/api/command/routines/${r.id}/run`), { ok: r.kind === 'order' ? 'Sent to the main agent' : 'Started' }).then((x) => { reload(); if (x?.room?.id) open('rooms', x.room.id); });
  const presets = (data.presets || []).map((p) => ({ label: p.name, note: p.every === 'weekday' ? `Weekdays at ${p.at}` : p.every === 'week' ? `${DAYS[p.day ?? 1]}s at ${p.at}` : `Every day at ${p.at}`,
    onSelect: () => setF((x) => ({ ...x, name: p.name, instructions: p.task, every: p.every, at: p.at, day: p.day ?? x.day })) }));
  const lr = r?.lastResult;
  return html`
    <${Bar} title=${r ? r.name : 'New routine'} meta=${r?.builtIn ? 'Built in' : null} back onBack=${back}>
      ${!r && presets.length ? html`<${Menu} label="Start from" items=${presets} title="Start from a ready-made routine" />` : null}
    </${Bar}>
    <div class="cc-scroll"><div class="cc-form">
      <label class="cc-label">Name<input class="cc-field" value=${f.name} maxlength="60" placeholder="Morning plan" onInput=${(e) => set('name', e.target.value)} /></label>
      <div class="cc-label">What it does
        <${Seg} label="What it does" value=${f.kind} disabled=${!!r?.builtIn} options=${KINDS} onChange=${(v) => set('kind', v)} />
        <span class="cc-hint">${KINDS.find((k) => k.value === f.kind)?.note}${r?.builtIn ? ' Built-in routines keep their kind.' : ''}</span>
      </div>
      <div class="cc-label">When
        <${Seg} label="How often" cls="cc-wide" value=${f.every} options=${EVERY} onChange=${(v) => set('every', v)} />
        <div class="cc-inline">
          <${Sel} label="How often" cls="cc-narrow" value=${f.every} onChange=${(v) => set('every', v)} options=${EVERY} />
          ${f.every === 'week' ? html`<${Sel} label="Day" value=${String(f.day)} onChange=${(v) => set('day', Number(v))} options=${DAYS.map((d, i) => ({ value: String(i), label: d }))} />` : null}
          ${f.every === 'hours' ? html`<${Sel} label="Every" value=${String(f.hours)} onChange=${(v) => set('hours', Number(v))} options=${[1, 2, 3, 4, 6, 8, 12].map((h) => ({ value: String(h), label: `Every ${h} hour${h === 1 ? '' : 's'}` }))} />` : null}
          ${f.every === 'times' ? html`<input class="cc-field" aria-label="Times" value=${f.times} placeholder="09:00, 13:00, 17:00" onInput=${(e) => set('times', e.target.value)} />`
            : html`<span class="cc-inl-l">${f.every === 'hours' ? 'starting at' : 'at'}</span><input class="cc-field cc-time" type="time" aria-label="Time" value=${f.at} onInput=${(e) => set('at', e.target.value)} />`}
        </div>
        <span class="cc-hint">${r && !dirty ? (r.running ? 'Running now.' : r.nextRun ? `Next run: ${shortDate(r.nextRun)}` : r.why || '') : 'Save to see the next run.'}</span>
      </div>
      <div class="cc-label">Who
        ${f.kind === 'order' ? html`<span class="cc-ro">Goes to the main agent, ${plain(data.main.name)}</span>`
          : html`<span class="cc-hint">${plain(data.main.name)} leads. ${everyone ? 'Everyone switched on can be asked.' : 'Only the people ticked can be asked.'}</span>
          <div class="cc-checks">${team.map((p) => html`<label key=${p.id} class=${'cc-check' + (p.on ? '' : ' off')}><input type="checkbox" checked=${p.on && isIn(p)} disabled=${!p.on} onChange=${() => flipMember(p)} /><span class="cc-check-b"><b>${plain(p.name)}</b><span>${p.on ? p.job : 'Switched off on the Team page'}</span></span></label>`)}</div>
          ${!everyone ? html`<${Link} onClick=${() => set('members', 'all')}>Use everyone again</${Link}>` : null}`}
      </div>
      <label class="cc-label">Instructions<textarea class="cc-field" rows="6" value=${f.instructions} placeholder="Give me today's plan from the calendar, reminders and what each client needs." onInput=${(e) => set('instructions', e.target.value)} /></label>
      <div class="cc-prop flat"><span class="cc-prop-t">Run on schedule</span><${Switch} on=${f.on} label="Run on schedule" onChange=${(v) => set('on', v)} /></div>
      ${r ? html`<div class="cc-label">Last run
        ${r.running ? html`<p class="cc-line"><${Spin} /> Running now. <${Link} onClick=${() => open('rooms', r.running)}>Watch it</${Link}></p>`
          : lr ? html`<div class="cc-last"><${Status} s=${lr.status === 'sent' ? 'done' : lr.status} word=${lr.status === 'sent' ? 'Sent' : null} /><span class="cc-meta">${shortDate(lr.at || r.lastRun)}</span>
              <p class=${lr.status === 'failed' ? 'cc-bad-t' : ''}>${lr.text}</p>
              ${lr.roomId || r.lastRoomId ? html`<${Link} onClick=${() => open('rooms', lr.roomId || r.lastRoomId)}>Open the conversation</${Link}>` : null}</div>`
            : r.lastError ? html`<p class="cc-bad-t">${r.lastError}</p>` : html`<p class="cc-ink3">It hasn't run yet.</p>`}
      </div>` : null}
    </div></div>
    <div class="cc-foot" data-hal-avoid>
      ${r && !r.builtIn ? html`<${Btn} kind="plain danger" icon="trash" onClick=${remove}>Delete</${Btn}>` : null}
      ${r ? html`<${Btn} kind="plain" icon="play" disabled=${!!r.running || !!data.auto.why} title=${data.auto.why || undefined} onClick=${runNow}>Run now</${Btn}>` : null}
      <span class="cc-grow" />
      ${dirty || !r ? html`<${Btn} kind="plain" onClick=${() => (r ? setF(fromR) : back())}>Cancel</${Btn}>` : null}
      <${Btn} kind="primary" busy=${busy} disabled=${r && !dirty} onClick=${save}>Save</${Btn}>
    </div>`;
}

// ------------------------------------------------------------------ Team
function memberStatus(x) {
  if (x.ready === false) return ['idle', 'Not set up'];
  if (!x.on) return ['idle', 'Off'];
  if (x.waiting) return ['waiting', 'Waiting for you'];
  if (x.busy) return ['working', 'Working'];
  return ['idle', 'Idle'];
}
function Team({ S }) {
  const { data, reload, sel, open, pick, back } = S;
  const id = sel.team; const m = data.main;
  const flip = (x, on) => act(() => api.post('/api/command/member', { id: x.id, on }), { sound: 'tap' }).then(reload);
  const [mst, mword] = mainStatus(m);
  const cur = id === 'main' ? null : (data.team || []).find((x) => x.id === id);
  return html`
    <section class="cc-mid">
      <${Bar} title="Team" meta=${`${(data.team || []).filter((x) => x.on).length} on the team`} />
      <div class="cc-scroll" onKeyDown=${listKeys(pick('team'))}>
        <div class="cc-list">
          <div class=${'cc-row-w' + (id === 'main' ? ' on' : '')}>
            <button type="button" data-row="main" class=${'cc-row' + (id === 'main' ? ' on' : '')} onClick=${() => open('team', 'main')}>
              <${Av} name=${m.name} /><span class="cc-row-b"><b>${plain(m.name)}</b><span>Main agent</span></span><${Status} s=${mst} word=${mword} />
            </button>
          </div>
          ${(data.team || []).map((x) => { const [st, w] = memberStatus(x); return html`<div key=${x.id} class=${'cc-row-w' + (id === x.id ? ' on' : '')}>
            <button type="button" data-row=${x.id} class=${'cc-row' + (id === x.id ? ' on' : '') + (x.on ? '' : ' dim')} onClick=${() => open('team', x.id)}>
              <${Av} name=${x.name} /><span class="cc-row-b"><b>${plain(x.name)}</b><span>${x.job}</span></span>${['Idle', 'Off'].includes(w) ? html`<span />` : html`<${Status} s=${st} word=${w} />`}
            </button>
            <${Switch} on=${x.on} disabled=${x.ready === false} label=${`${plain(x.name)} on the team`} onChange=${(v) => flip(x, v)} />
          </div>`; })}
        </div>
      </div>
    </section>
    <section class="cc-end">
      ${id === 'main' ? html`<${MainDetail} S=${S} />` : cur ? html`<${MemberDetail} key=${cur.id} x=${cur} S=${S} />` : html`<${Bar} title="" back onBack=${back} /><${Empty} text="Select a team member." />`}
    </section>`;
}
function MainDetail({ S }) {
  const { data, back, open } = S; const m = data.main; const [st, word] = mainStatus(m);
  const items = useMainMenu(S);
  const rooms = (data.rooms || []).slice(0, 6);
  return html`
    <${Bar} title=${plain(m.name)} meta="Main agent" back onBack=${back}><${Menu} label="Change main agent" items=${items} btnClass="cc-btn sm" title="Change the main agent" /></${Bar}>
    ${m.setup ? html`<${SetupBanner} S=${S} />` : null}
    <div class="cc-scroll"><div class="cc-detail">
      <div class="cc-who"><${Av} name=${m.name} size="lg" /><div><b>${plain(m.name)}</b><span class="cc-meta">${m.kind === 'claude' ? 'Claude Code on this PC' : 'Bot'} · main agent</span></div></div>
      <p>${m.job}</p>
      <dl class="cc-props">
        <dt>Status</dt><dd><${Status} s=${st} word=${word} /></dd>
        <dt>Leads</dt><dd>Every conversation and routine. It hands the parts to the team with @Name.</dd>
        <dt>Direct chat</dt><dd><${Link} onClick=${() => open('rooms', 'direct')}>Open</${Link}></dd>
      </dl>
      <${Sec} title="Conversations it led">
        ${rooms.length ? html`<div class="cc-rows inset">${rooms.map((r) => html`<button type="button" key=${r.id} class="cc-row" onClick=${() => open('rooms', r.id)}><${Dot} s=${r.status} /><span class="cc-row-b"><b>${r.title}</b><span>${r.result?.summary || r.statusLabel}</span></span><time>${when(r.lastAt || r.startedAt)}</time></button>`)}</div>`
          : html`<p class="cc-line cc-ink3">None yet.</p>`}
      </${Sec}>
    </div></div>`;
}
function MemberDetail({ x, S }) {
  const { data, reload, back, open } = S; const [st, word] = memberStatus(x);
  const flip = (on) => act(() => api.post('/api/command/member', { id: x.id, on }), { sound: 'tap' }).then(reload);
  const rooms = (data.rooms || []).filter((r) => r.members.some((mm) => mm.id === x.id)).slice(0, 5);
  return html`
    <${Bar} title=${plain(x.name)} meta=${KIND_WORD[x.kind] || ''} back onBack=${back}>${x.page ? html`<${Btn} kind="plain" tb icon="external" label="Open" title=${`Open ${plain(x.name)}'s page`} onClick=${() => navigate(x.page)} />` : null}</${Bar}>
    <div class="cc-scroll"><div class="cc-detail">
      <div class="cc-who"><${Av} name=${x.name} size="lg" /><div><b>${plain(x.name)}</b><span class="cc-meta">${KIND_WORD[x.kind] || 'Team member'}</span></div></div>
      ${x.job ? html`<p>${x.job}</p>` : null}
      <dl class="cc-props">
        <dt>Status</dt><dd><${Status} s=${st} word=${word} />${x.busy && x.on ? html`<span class="cc-meta"> ${x.busy}</span>` : null}${x.queued ? html`<span class="cc-meta"> · ${x.queued} waiting</span>` : null}</dd>
        <dt>On the team</dt><dd><${Switch} on=${x.on} disabled=${x.ready === false} label=${`${plain(x.name)} on the team`} onChange=${flip} /></dd>
        ${x.ready === false ? html`<dt>Setup</dt><dd>${x.why || 'Not set up yet'}. <${Link} href="/system?tab=agents">Set it up</${Link}></dd>` : null}
        ${x.waiting ? html`<dt>Needs you</dt><dd><${Link} href=${x.page}>Answer it on the Bots page</${Link}></dd>` : null}
      </dl>
      <${Sec} title="Recent work">
        ${(x.recent || []).length ? html`<div class="cc-rows inset">${x.recent.map((w, i) => html`<${Recent} key=${i} w=${w} />`)}</div>`
          : html`<p class="cc-line cc-ink3">${x.ready === false ? 'Nothing yet. Set it up first.' : `${plain(x.name)} hasn't done anything yet.`}</p>`}
      </${Sec}>
      ${rooms.length ? html`<${Sec} title="Conversations">
        <div class="cc-rows inset">${rooms.map((r) => html`<button type="button" key=${r.id} class="cc-row" onClick=${() => open('rooms', r.id)}><${Dot} s=${r.status} /><span class="cc-row-b"><b>${r.title}</b><span>${r.statusLabel}</span></span><time>${when(r.lastAt || r.startedAt)}</time></button>`)}</div>
      </${Sec}>` : null}
    </div></div>`;
}
function Recent({ w }) {
  const [open, setOpen] = useState(false);
  return html`<div class=${'cc-task' + (open ? ' open' : '')}>
    <button type="button" class="cc-row" aria-expanded=${open ? 'true' : 'false'} disabled=${!w.result} onClick=${() => setOpen(!open)}>
      <${Dot} s=${w.status} /><span class="cc-row-b"><b>${taskLabel(w.what) || 'A task'}</b>${w.result && !open ? html`<span>${firstLine(w.result)}</span>` : null}</span><time>${when(w.at)}</time></button>
    ${open ? html`<div class="cc-task-d"><div class="cc-result pre">${w.result}</div></div>` : null}
  </div>`;
}

// ------------------------------------------------------------------ Activity
function Activity({ S }) {
  const { data, sel, open, pick, back } = S;
  const [show, setShow] = useState(() => LS('eu.ccActShow', 'all'));
  const all = activityOf(data);
  const list = all.filter((a) => show === 'all' || (show === 'hand' ? a.group === 'hand' : a.group === 'runs'));
  const cur = all.find((a) => a.id === sel.activity);
  return html`
    <section class="cc-mid">
      <${Bar} title="Activity"><${Seg} label="Show" value=${show} onChange=${(v) => { setShow(v); setLS('eu.ccActShow', v); }} options=${[{ value: 'all', label: 'All' }, { value: 'hand', label: 'Hand-offs' }, { value: 'runs', label: 'Runs' }]} /></${Bar}>
      <div class="cc-scroll" onKeyDown=${listKeys(pick('activity'))}>
        <div class="cc-list">${list.map((a) => html`<button type="button" key=${a.id} data-row=${a.id} class=${'cc-row' + (sel.activity === a.id ? ' on' : '')} onClick=${() => open('activity', a.id)}>
          <${Dot} s=${a.status} /><span class="cc-row-b"><b>${a.title}</b><span>${a.sub || a.what || ''}</span></span><time>${when(a.at)}</time></button>`)}</div>
        ${!list.length ? html`<${Empty} text="Nothing has been handed off yet." />` : null}
      </div>
    </section>
    <section class="cc-end">
      ${cur ? html`
        <${Bar} title=${cur.title} meta=${when(cur.at)} back onBack=${back}>${cur.room ? html`<${Btn} kind="plain" tb icon="messages" label="Open the conversation" onClick=${() => open('rooms', cur.room)} />` : null}</${Bar}>
        <div class="cc-scroll"><div class="cc-detail">
          <dl class="cc-props">
            <dt>Who</dt><dd>${cur.who || 'The team'}</dd>
            <dt>When</dt><dd>${shortDate(cur.at)}</dd>
            <dt>Status</dt><dd><${Status} s=${cur.status} /></dd>
          </dl>
          ${cur.what ? html`<h3 class="cc-h3">${cur.room ? 'Conversation' : 'Asked'}</h3><p class="cc-pre">${cur.what}</p>` : null}
          ${cur.result ? html`<h3 class="cc-h3">Result</h3><p class="cc-pre">${cur.result}</p>` : null}
        </div></div>`
        : html`<${Bar} title="" back onBack=${back} /><${Empty} text="Select an item." />`}
    </section>`;
}
