// Home: the page Euclidean opens on. Numbers that count up and charts you can click and drag: the projection (revenue,
// profit, take-home after tax or ARR, 6-24 months ahead, with "what if we grow / win a client every N months"
// sliders that move it live), the schedule (today as a timeline and the next six days), what needs you (with buttons
// that do it), activity over 14 days, who pays you, the client messages that run by themselves (switch them here),
// taxes, clients and the Team chat. The notepad opens on top from here and from every page.
import { html, useState, useEffect, useRef, useStore, useApi, Button, Seg, Toggle, Sparkline, act, toast, navigate, promptDialog, confirmDialog } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { ClientEdit } from './clientedit.js';
import { Editable } from '../lib/editable.js';
import { Icon } from '../lib/icons.js';
import { money, ago } from '../lib/format.js';
import * as teamMod from './team.js';
import { PostVideo } from './postvideo.js';
import { QuickClient } from './quickclient.js';
import { Donut, colorOf, short } from '../lib/charts.js';
import { TaxPanel } from './taxes.js';
import { openNotepad } from './notepad.js';

const hello = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const longDate = () => new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const hm12 = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h >= 12 ? 'pm' : 'am'}`; };
const mins = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
const niceDay = (d) => { const x = new Date(`${d}T12:00`); if (isNaN(x)) return d || ''; const t = new Date(); const diff = Math.round((new Date(x.toDateString()) - new Date(t.toDateString())) / 864e5); return diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : diff === -1 ? 'yesterday' : x.toLocaleDateString(undefined, { weekday: diff > 0 && diff < 7 ? 'short' : undefined, month: 'short', day: 'numeric' }); };
const calm = () => document.documentElement.hasAttribute('data-reduce-motion');

/** A number that counts to its new value. */
function Count({ value, fmt = money }) {
  const [v, setV] = useState(calm() ? value : 0); const from = useRef(calm() ? value : 0);
  useEffect(() => {
    if (calm()) { setV(value); from.current = value; return undefined; }
    const a = from.current, t0 = performance.now(); let raf;
    const step = (t) => { const k = Math.min(1, (t - t0) / 700); setV(a + (value - a) * (1 - (1 - k) ** 3)); if (k < 1) raf = requestAnimationFrame(step); else from.current = value; };
    raf = requestAnimationFrame(step); return () => { cancelAnimationFrame(raf); from.current = value; };
  }, [value]);
  return fmt(v);
}

export function Home() {
  const boot = useStore((s) => s.boot);
  const owner = boot?.user?.role === 'owner';
  const { data: h, reload } = useApi('/api/home', ['calendar', 'team', 'clients', 'invoices', 'posts', 'approval', 'message', 'conversation', 'assets', 'notification', 'finance']);
  const { data: b } = useApi(owner ? '/api/finance/board?back=12&ahead=24' : null, ['finance', 'invoices', 'clients', 'settings']);
  const { data: tx } = useApi(owner ? '/api/finance/taxes' : null, ['finance', 'settings']);
  const [text, setText] = useState(''); const [modal, setModal] = useState(null); const [metric, setMetric] = useState('revenue');
  // The one-line box: "remind me ..." becomes a reminder that rings, anything else an event. The pop-up opens it on the calendar.
  const quick = () => {
    const t = text.trim(); if (!t) return; setText('');
    act(() => api.post(/^\s*(\/?remind|reminder)/i.test(t) ? '/api/reminders' : '/api/calendar/quick', { text: t }))
      .then((r) => { toast(`${r.kind === 'reminder' ? 'Reminder' : 'On the calendar'}: ${r.title} · ${niceDay(r.date)}${r.time ? ` ${hm12(r.time)}` : ''}. Click to open it.`, { kind: 'ok', route: `/calendar?day=${r.date}&event=${r.id}` }); reload(); })
      .catch(() => setText(t)); // keep what they typed so they can fix it
  };
  const toBen = async () => { const v = await promptDialog({ title: 'Message the Team', label: 'Anything, or idea: …, handoff: @ben …, todo: …', confirm: 'Send' }); if (v && v.trim()) act(() => api.post('/api/team/messages', { text: v.trim() }), { ok: 'Sent to the Team chat' }).then(reload).catch(() => {}); };
  const doAction = async (a) => {
    if (a.route) return navigate(a.route);
    if (a.event === 'post-video') return setModal({ kind: 'post', clientId: a.clientId });
    if (a.confirm && !(await confirmDialog({ title: a.confirm, confirm: a.label, kind: 'moss', text: a.preview ? html`<div class="h2-preview">${a.preview.subject ? html`<b>${a.preview.subject}</b>` : null}<div>${a.preview.body}</div></div>` : '' }))) return;
    act(() => (a.patch ? api.patch(a.patch, a.body || {}) : api.post(a.post, a.body || {})), { ok: (r) => a.ok || r?.message || 'Done', sound: 'confirm' }).then(reload).catch(() => reload());
  };
  if (!h) return html`<div class="page"><div class="hm-head"><h1>${hello()}</h1></div></div>`;
  const name = (boot?.user?.name || '').split(' ')[0];
  const w = h.waiting; const Team = teamMod.TeamWidget;
  const chips = [['Need you', h.todo.length + h.reminders.length, 'coral', null], ['From clients', w.unread, 'teal', '/messages'], ['Team', w.team, 'lav', '/team'], ['To review', w.approvals, 'gold', '/approvals'], ['Posting today', w.postsToday, 'sky', '/calendar'], ['Notifications', w.notices, 'slate', '/notifications']];
  return html`<div class="page hm h2">
    <div class="h2-hero">
      <div class="grow" style="min-width:0"><h1>${hello()}${name ? `, ${name}` : ''}</h1><div class="sub">${longDate()}</div>
        <div class="h2-chips">${chips.map(([l, n, tone, r]) => html`<button class=${'h2-chip ' + tone + (n ? '' : ' zero')} onClick=${() => (r ? navigate(r) : document.getElementById('h2-needs')?.scrollIntoView({ behavior: 'smooth' }))}><b>${n}</b>${l}</button>`)}</div></div>
      <div class="col" style="gap:8px;min-width:min(440px,100%)">
        <div class="hm-quick"><${Icon} name="plus" size=${15} /><input class="input" placeholder="Remind me tomorrow 9am to invoice Oliver · Call with Ben Friday 1pm" value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && quick()} aria-label="Add a reminder or event" /><${Button} size="sm" kind="primary" disabled=${!text.trim()} onClick=${quick}>Add</${Button}></div>
        <div class="h2-acts">
          ${owner ? html`<button onClick=${() => setModal({ kind: 'client' })}><${Icon} name="clients" size=${15} />New client</button>` : null}
          ${owner ? html`<button onClick=${() => setModal({ kind: 'post' })}><${Icon} name="send" size=${15} />Post a video</button>` : null}
          <button onClick=${() => openNotepad()}><${Icon} name="pin" size=${15} />Sticky note</button>
          <button onClick=${toBen}><${Icon} name="user" size=${15} />Team</button>
          <button onClick=${() => navigate('/claude')}><${Icon} name="sparkle" size=${15} />Ask Claude</button>
        </div>
      </div>
    </div>
    ${owner && b ? html`<${Kpis} h=${h} b=${b} tx=${tx} metric=${metric} setMetric=${setMetric} />` : html`<${StaffKpis} h=${h} />`}
    ${owner && b ? html`<${Projection} b=${b} rate=${tx?.rate || 0} metric=${metric} setMetric=${setMetric} />` : null}
    <${Schedule} week=${h.week} reload=${reload} />
    <div class="h2-grid">
      <${Needs} todo=${h.todo} reminders=${h.reminders} doAction=${doAction} reload=${reload} />
      <${Activity} pulse=${h.pulse} />
    </div>
    <div class="h2-grid three">
      ${owner && b ? html`<${WhoPays} b=${b} />` : null}
      ${owner ? html`<${AutoMessages} />` : null}
      ${owner ? html`<${TaxPanel} compact=${true} />` : null}
    </div>
    <div class="h2-grid">
      <div class="panel"><div class="panel-head"><h4 class="grow">Clients</h4>${owner ? html`<${Button} size="sm" kind="ghost" icon="plus" onClick=${() => setModal({ kind: 'client' })}>New client</${Button}>` : null}<a href="#/clients">All</a></div>
        <div class="list">${h.clients.map((c) => html`<div class="list-row click h2-client" key=${c.id} title=${owner ? `Click to change ${c.name}'s details` : `Open ${c.name}'s page`} onClick=${() => (owner ? setModal({ kind: 'edit', id: c.id }) : navigate(`/clients/${c.id}`))}>
          <span class="h2-av" style=${{ background: colorOf(h.clients.indexOf(c)) }}>${c.name.slice(0, 1)}</span>
          <div class="grow" style="min-width:0"><button type="button" class="linkish ellipsis" style="font-weight:700;text-decoration:none" title=${`Open ${c.name}'s page`} onClick=${(e) => { e.stopPropagation(); navigate(`/clients/${c.id}`); }}>${c.name}</button><div class="row wrap" style="gap:4px;margin-top:2px">${c.flags.length ? c.flags.slice(0, 3).map((f) => html`<span class=${'badge ' + f.tone}>${f.text}</span>`) : html`<span class="badge moss">All good</span>`}</div></div>
          <div class="col h2-cnum">${owner ? html`<b class="tnum" onClick=${(e) => e.stopPropagation()}><${Editable} type="money" value=${c.monthly} title="What they pay a month: click to change" onSave=${(v) => api.patch(`/api/clients/${c.id}`, { retainer: { amount: v || 0 } }).then(reload)} /></b>` : html`<b class="tnum">${c.scheduled} scheduled</b>`}<span class="faint">${c.weekViews ? `${short(c.weekViews).replace('$', '')} views` : c.lastPost ? `posted ${ago(c.lastPost)}` : 'no posts yet'}</span></div></div>`)}
          ${!h.clients.length ? html`<div class="list-row faint">No clients yet. <a href="#" onClick=${(e) => { e.preventDefault(); setModal({ kind: 'client' }); }}>Add the first one.</a></div>` : null}</div></div>
      ${Team ? html`<div class="panel"><div class="panel-head"><h4 class="grow">Team chat</h4><a href="#/team">Open</a></div><div class="pad"><${Team} /></div></div>` : null}
    </div>
    ${modal?.kind === 'edit' ? html`<${ClientEdit} id=${modal.id} onClose=${() => { setModal(null); reload(); }} />` : null}
    ${modal?.kind === 'post' ? html`<${PostVideo} clientId=${modal.clientId || ''} onClose=${() => { setModal(null); reload(); }} />` : null}
    ${modal?.kind === 'client' ? html`<${QuickClient} onClose=${(c) => { setModal(null); reload(); if (c?.id) navigate(`/clients/${c.id}`); }} />` : null}
  </div>`;
}

/* ---------- the number tiles ---------- */
function Kpis({ h, b, tx, metric, setMetric }) {
  const hidden = new Set(b.hidden || []); const on = b.clients.filter((c) => !hidden.has(c.id));
  const sum = (m, k) => on.reduce((t, c) => t + (m.clients[c.id]?.[k] || 0), 0);
  const past = b.months.filter((m) => m.month <= b.current);
  const cur = past[past.length - 1] || { clients: {}, overhead: 0 };
  const ahead12 = b.months.filter((m) => m.month > b.current)[11] || cur;
  const profit = (m) => sum(m, 'rev') - sum(m, 'cost') - m.overhead;
  const views = h.pulse.map((d) => d.views);
  const tiles = [
    { id: 'revenue', l: 'Coming in each month', v: sum(cur, 'mrr'), d: `${on.filter((c) => cur.clients[c.id]?.mrr).length} paying clients`, sp: past.slice(-12).map((m) => sum(m, 'mrr')), c: 'var(--teal)' },
    { id: 'arr', l: 'ARR in 12 months', v: sum(ahead12, 'mrr') * 12, d: `now ${short(sum(cur, 'mrr') * 12)}`, sp: b.months.filter((m) => m.month >= b.current).slice(0, 13).map((m) => sum(m, 'mrr') * 12), c: 'var(--lav)' },
    { id: 'profit', l: 'Profit this month', v: profit(cur), d: `${short(past.slice(-12).reduce((t, m) => t + profit(m), 0))} in 12 months`, sp: past.slice(-12).map(profit), c: 'var(--moss)' },
    { id: 'takehome', l: 'After taxes this month', v: profit(cur) * (1 - (tx?.rate || 0)), d: tx ? `${short(past.slice(-12).reduce((t, m) => t + profit(m), 0) * (1 - tx.rate))} in 12 months · after ${Math.round(tx.rate * 100)}% tax` : 'working out the tax…', sp: past.slice(-12).map((m) => profit(m) * (1 - (tx?.rate || 0))), c: 'var(--teal)' },
    { id: 'taxes', l: 'Taxes this year', v: tx?.total || 0, d: tx ? `${Math.round(tx.rate * 100)}% real rate · ${short(tx.monthly)}/mo` : 'working it out…', sp: null, c: 'var(--gold)', go: '/finance?taxes=1' },
    { id: 'owed', l: 'Owed to us', v: on.reduce((t, c) => t + c.owed, 0), d: on.reduce((t, c) => t + c.overdue, 0) ? `${on.reduce((t, c) => t + c.overdue, 0)} overdue` : 'nothing overdue', sp: null, c: 'var(--coral)', go: '/finance' },
    { id: 'views', l: 'Views, 14 days', v: views.reduce((t, x) => t + x, 0), d: `${h.pulse.reduce((t, x) => t + x.posts, 0)} videos posted`, sp: views, c: 'var(--sky)', fmt: (x) => Math.round(x).toLocaleString(), go: '/analytics' },
  ];
  return html`<div class="h2-kpis">${tiles.map((t) => html`<button class=${'h2-kpi' + (metric === t.id ? ' on' : '')} style=${{ '--c': t.c }} onClick=${() => (t.go ? navigate(t.go) : setMetric(t.id))} title=${t.go ? 'Open' : 'Show this on the projection'}>
    <span class="l">${t.l}</span><b class="v tnum"><${Count} value=${t.v} fmt=${t.fmt || money} /></b><span class="d">${t.d}</span>
    ${t.sp && new Set(t.sp.map((x) => Math.round(x))).size > 1 ? html`<span class="sp"><${Sparkline} values=${t.sp} width=${120} height=${30} color=${t.c} /></span>` : null}</button>`)}</div>`;
}
function StaffKpis({ h }) {
  const v = h.pulse.reduce((t, x) => t + x.views, 0);
  return html`<div class="h2-kpis">${[['Views, 14 days', v, 'var(--sky)'], ['Videos posted', h.pulse.reduce((t, x) => t + x.posts, 0), 'var(--teal)'], ['Messages sent', h.pulse.reduce((t, x) => t + x.sent, 0), 'var(--lav)'], ['Reminders today', h.reminders.length, 'var(--gold)']].map(([l, n, c]) => html`<div class="h2-kpi" style=${{ '--c': c }}><span class="l">${l}</span><b class="v tnum"><${Count} value=${n} fmt=${(x) => Math.round(x).toLocaleString()} /></b></div>`)}</div>`;
}

/* ---------- the projection: drag the sliders and it moves ---------- */
const METRICS = [{ value: 'revenue', label: 'Revenue' }, { value: 'profit', label: 'Profit' }, { value: 'takehome', label: 'Take-home' }, { value: 'arr', label: 'ARR' }];
function Projection({ b, rate, metric, setMetric }) {
  const saved = (() => { try { return JSON.parse(localStorage.getItem('eu.proj') || '{}'); } catch { return {}; } })();
  const [horizon, setHorizon] = useState(saved.horizon || 12); const [growth, setGrowth] = useState(saved.growth ?? 0);
  const [every, setEvery] = useState(saved.every ?? 0); const [amt, setAmt] = useState(saved.amt || 0); const [pin, setPin] = useState(null);
  useEffect(() => { try { localStorage.setItem('eu.proj', JSON.stringify({ horizon, growth, every, amt })); } catch {} }, [horizon, growth, every, amt]);
  const m = METRICS.some((x) => x.value === metric) ? metric : 'revenue';
  const hidden = new Set(b.hidden || []); const on = b.clients.filter((c) => !hidden.has(c.id));
  const sum = (mo, k) => on.reduce((t, c) => t + (mo.clients[c.id]?.[k] || 0), 0);
  const pastM = b.months.filter((x) => x.month <= b.current).slice(-6);
  const futM = b.months.filter((x) => x.month > b.current).slice(0, horizon);
  const avgCost = pastM.slice(-3).reduce((t, x) => t + sum(x, 'cost') + x.overhead, 0) / Math.max(1, pastM.slice(-3).length);
  const avgRet = on.filter((c) => c.mrr).reduce((t, c) => t + c.mrr, 0) / Math.max(1, on.filter((c) => c.mrr).length);
  const ticket = amt || Math.round(avgRet / 50) * 50 || 1500;
  const val = (rev, mrr, cost) => (m === 'revenue' ? rev : m === 'profit' ? rev - cost : m === 'takehome' ? (rev - cost) * (1 - rate) : mrr * 12);
  const pts = [
    ...pastM.map((x) => { const rev = sum(x, 'rev'), cost = sum(x, 'cost') + x.overhead; return { label: x.label, month: x.month, rev, cost, mrr: sum(x, 'mrr'), v: val(rev, sum(x, 'mrr'), cost), fut: false }; }),
    ...futM.map((x, i) => { const wins = every ? Math.floor(i / every) + 1 : 0; const g = (1 + growth / 100) ** (i + 1); const mrr = sum(x, 'mrr') * g + wins * ticket; return { label: x.label, month: x.month, rev: mrr, cost: avgCost, mrr, wins, v: val(mrr, mrr, avgCost), fut: true }; }),
  ];
  const W = 1000, H = 260, L = 64, R = 18, T = 18, B = 30;
  const max = Math.max(100, ...pts.map((p) => p.v)) * 1.12; // at least $100 tall, so an empty chart doesn't label $0, $0, $1, $1
  const empty = pts.every((q) => !q.v); const min = Math.min(0, ...pts.map((p) => p.v));
  const x = (i) => L + (i * (W - L - R)) / Math.max(1, pts.length - 1);
  const y = (v) => T + (H - T - B) * (1 - (v - min) / (max - min));
  const line = (a, z) => pts.slice(a, z).map((p, i) => `${i ? 'L' : 'M'}${x(a + i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const split = pastM.length - 1;
  const area = (a, z) => `${line(a, z)} L${x(z - 1).toFixed(1)},${y(Math.max(0, min)).toFixed(1)} L${x(a).toFixed(1)},${y(Math.max(0, min)).toFixed(1)} Z`;
  const last = pts[pts.length - 1] || { v: 0 }; const now = pts[split] || { v: 0 };
  const up = now.v ? Math.round(((last.v - now.v) / Math.abs(now.v)) * 100) : 0;
  const p = pin != null ? pts[pin] : null;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((k) => min + k * (max - min));
  const lab = METRICS.find((x) => x.value === m).label;
  const yr = (q) => (q?.month && q.month.slice(0, 4) !== String(new Date().getFullYear()) ? ` ${q.month.slice(0, 4)}` : '');
  return html`<div class="panel h2-proj">
    <div class="panel-head"><h4 class="grow">Where it's heading</h4><${Seg} value=${m} onChange=${(v) => { setMetric(v); setPin(null); }} options=${METRICS} /><${Seg} value=${horizon} onChange=${(v) => { setHorizon(v); setPin(null); }} options=${[{ value: 6, label: '6 mo' }, { value: 12, label: '1 yr' }, { value: 24, label: '2 yrs' }]} /></div>
    <div class="h2-proj-body">
      <div class="h2-proj-chart" onMouseLeave=${() => setPin(null)}>
        <svg viewBox=${`0 0 ${W} ${H}`} preserveAspectRatio="none">
          <defs><linearGradient id="h2g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--teal)" stop-opacity="0.35" /><stop offset="1" stop-color="var(--teal)" stop-opacity="0.02" /></linearGradient>
            <linearGradient id="h2f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--lav)" stop-opacity="0.35" /><stop offset="1" stop-color="var(--lav)" stop-opacity="0.02" /></linearGradient></defs>
          ${ticks.map((t) => html`<line x1=${L} x2=${W - R} y1=${y(t)} y2=${y(t)} class="ch-grid" />`)}
          <path class="h2-anim" d=${area(0, split + 1)} fill="url(#h2g)" />
          <path class="h2-anim" d=${area(split, pts.length)} fill="url(#h2f)" />
          <path class="h2-anim" d=${line(0, split + 1)} fill="none" stroke="var(--teal)" stroke-width="3" vector-effect="non-scaling-stroke" />
          <path class="h2-anim" d=${line(split, pts.length)} fill="none" stroke="var(--lav)" stroke-width="3" stroke-dasharray="8 6" vector-effect="non-scaling-stroke" />
          <line x1=${x(split)} x2=${x(split)} y1=${T} y2=${H - B} stroke="var(--rose)" stroke-dasharray="3 4" vector-effect="non-scaling-stroke" />
          ${pts.map((q, i) => html`<rect x=${x(i) - (W - L - R) / pts.length / 2} y=${T} width=${(W - L - R) / pts.length} height=${H - T - B} fill="transparent" style="cursor:pointer" onMouseEnter=${() => setPin(i)} onClick=${() => setPin(i)} />`)}
          ${p ? html`<line x1=${x(pin)} x2=${x(pin)} y1=${T} y2=${H - B} class="ch-grid" />` : null}
        </svg>
        ${pts.map((q, i) => html`<i class=${'h2-dot' + (q.fut ? ' fut' : '') + (pin === i ? ' on' : '')} style=${{ left: `${(x(i) / W) * 100}%`, top: `${y(q.v)}px` }} />`)}
        <span class="h2-today" style=${{ left: `${(x(split) / W) * 100}%` }}>today</span>
        <div class="ch-ylab">${ticks.map((t) => html`<span style=${{ top: `${y(t)}px` }}>${short(t)}</span>`)}</div>
        <div class="ch-xlab">${pts.map((q, i) => (pts.length <= 13 || i % 3 === 0 ? html`<span style=${{ left: `${(x(i) / W) * 100}%` }} class=${q.fut ? 'fut' : ''}>${q.label}</span>` : null))}</div>
        ${empty ? html`<div class="h2-proj-empty"><b>Nothing to project yet</b><span>Set what each client pays a month (click a client below, or New client) and this line fills in, with what their plans say ahead.</span></div>` : null}
        ${p ? html`<div class="ch-tip" style=${{ left: `${(x(pin) / W) * 100}%` }}><b>${p.label}${yr(p)}${p.fut ? ' · projected' : ''}</b><span>${lab}: ${money(p.v)}</span><span class="faint">Revenue ${money(p.rev)} · costs ${money(p.cost)}</span>${p.wins ? html`<span class="faint">incl. ${p.wins} new client${p.wins > 1 ? 's' : ''}</span>` : null}</div>` : null}
      </div>
      <div class="h2-proj-side">
        <div class="h2-big"><span class="l">${lab}, ${last.label || ''}${yr(last)}</span><b class="tnum"><${Count} value=${last.v} /></b><span class=${'d ' + (up >= 0 ? 'good' : 'bad')}>${up >= 0 ? '▲' : '▼'} ${Math.abs(up)}% vs now ${m === 'arr' ? '' : '(a month)'}</span></div>
        <label class="h2-slider"><span>Each client grows <b>${growth > 0 ? '+' : ''}${growth}%</b> a month</span><input type="range" min="-5" max="15" step="1" value=${growth} onInput=${(e) => setGrowth(Number(e.target.value))} /></label>
        <label class="h2-slider"><span>Win a new client ${every ? html`every <b>${every} month${every > 1 ? 's' : ''}</b>` : html`<b>(off)</b>`}</span><input type="range" min="0" max="6" step="1" value=${every} onInput=${(e) => setEvery(Number(e.target.value))} /></label>
        ${every ? html`<label class="h2-slider"><span>…paying <b>${money(ticket)}</b> a month</span><input type="range" min="500" max="10000" step="250" value=${ticket} onInput=${(e) => setAmt(Number(e.target.value))} /></label>` : null}
        <div class="faint" style="font-size:var(--fs-xs)">Solid: what happened. Dashed: what the plans${growth || every ? ' and your what-ifs' : ''} say. Take-home is after the real tax rate (${Math.round(rate * 100)}%). Costs ahead use the last 3 months.</div>
        ${growth || every ? html`<button class="tx-more" onClick=${() => { setGrowth(0); setEvery(0); setAmt(0); }}>Back to the plan only</button>` : null}
      </div>
    </div></div>`;
}

/* ---------- the schedule: today as a timeline, then the next six days ---------- */
const KIND = { event: 'var(--teal)', reminder: 'var(--gold)', post: 'var(--lav)' };
function Schedule({ week, reload }) {
  const today = week[0]; const timed = today.items.filter((x) => x.time);
  const s0 = Math.min(8 * 60, ...timed.map((x) => mins(x.time))); const s1 = Math.max(21 * 60, ...timed.map((x) => mins(x.end || x.time) + 60));
  const minDur = (s1 - s0) / 6; // wide enough to read the title; lanes keep them from overlapping
  const lanes = []; const blocks = timed.map((it) => { const end = it.end ? mins(it.end) : mins(it.time) + 60; const a = Math.max(s0, Math.min(mins(it.time), s1 - minDur)), z = Math.min(s1, Math.max(a + minDur, end)); /* late ones are moved in so they stay on the line */ let lane = lanes.findIndex((e) => e <= a); if (lane < 0) { lane = lanes.length; lanes.push(z); } else lanes[lane] = z; return { it, a, z, lane }; });
  const pct = (v) => `${((v - s0) / (s1 - s0)) * 100}%`;
  const nowM = new Date().getHours() * 60 + new Date().getMinutes();
  const hours = []; for (let t = Math.ceil((s0 + 30) / 60) * 60; t < s1 - 30; t += 120) hours.push(t);
  const open = (d, it) => navigate(it && it.kind !== 'post' ? `/calendar?day=${d}&event=${it.id}` : `/calendar?day=${d}`);
  const add = async (d) => {
    const v = await promptDialog({ title: `Add to ${new Date(`${d}T12:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}`, label: 'What, and a time if it has one ("Call Oliver 3pm")', confirm: 'Add' });
    if (!v) return; const tm = v.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
    const time = tm ? `${String((Number(tm[1]) % 12) + (tm[3].toLowerCase() === 'pm' ? 12 : 0)).padStart(2, '0')}:${tm[2] || '00'}` : '';
    act(() => api.post('/api/calendar/events', { title: v.replace(tm?.[0] || '', '').replace(/\s+(at|@)\s*$/i, '').trim() || v, date: d, time }), { ok: 'Added' }).then(reload);
  };
  return html`<div class="panel h2-sched">
    <div class="panel-head"><h4 class="grow">Schedule</h4><span class="h2-key"><i style="background:var(--teal)" />Events<i style="background:var(--gold)" />Reminders<i style="background:var(--lav)" />Posts</span><a href="#/calendar">Calendar</a></div>
    <div class="pad col" style="gap:12px">
      <div class="h2-today-row"><b>Today</b>${today.items.filter((x) => !x.time).map((it) => html`<button class="h2-allday" style=${{ '--c': KIND[it.kind] }} onClick=${() => open(today.date, it)}>${it.title}</button>`)}<button class="h2-addd" onClick=${() => add(today.date)}>+ Add</button></div>
      <div class="h2-line" style=${{ height: `${Math.max(1, lanes.length) * 34 + 26}px` }}>
        ${hours.map((t) => html`<span class="h2-hr" style=${{ left: pct(t) }}>${hm12(`${Math.floor(t / 60)}:00`)}</span>`)}
        ${blocks.map(({ it, a, z, lane }) => html`<button class=${'h2-blk' + ((it.end ? mins(it.end) : mins(it.time) + 60) < nowM ? ' past' : '')} style=${{ left: pct(a), width: `calc(${pct(z)} - ${pct(a)} - 3px)`, top: `${lane * 34 + 22}px`, '--c': KIND[it.kind] }} title=${`${hm12(it.time)} ${it.title}`} onClick=${() => open(today.date, it)}><b>${hm12(it.time)}</b> ${it.title}</button>`)}
        ${nowM >= s0 && nowM <= s1 ? html`<i class="h2-now" style=${{ left: pct(nowM) }} />` : null}
        ${!timed.length ? html`<div class="faint h2-empty">Nothing with a time today. Type one in the box up top, or + Add.</div>` : null}
      </div>
      <div class="h2-days">${week.slice(1).map((d) => html`<div class="h2-dcol" key=${d.date}>
        <button class="h2-dh" onClick=${() => open(d.date)}><span>${d.dow}</span><b>${new Date(`${d.date}T12:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</b></button>
        ${d.items.slice(0, 4).map((it) => html`<button class="h2-it" style=${{ '--c': KIND[it.kind] }} onClick=${() => open(d.date, it)} title=${it.title}><span class="tnum">${it.time ? hm12(it.time) : 'all day'}</span>${it.title}</button>`)}
        ${d.items.length > 4 ? html`<button class="h2-more" onClick=${() => open(d.date)}>+${d.items.length - 4} more</button>` : null}
        ${!d.items.length ? html`<span class="h2-free">Free</span>` : null}
        <button class="h2-addd" onClick=${() => add(d.date)}>+</button></div>`)}</div>
    </div></div>`;
}

/* ---------- what needs you ---------- */
function Needs({ todo, reminders, doAction, reload }) {
  const [all, setAll] = useState(false);
  const list = all ? todo : todo.slice(0, 5);
  const [allRem, setAllRem] = useState(false);
  const rems = allRem ? reminders : reminders.slice(0, 4);
  const done = (e, x) => { e.stopPropagation(); act(() => api.post(`/api/reminders/${x.id}/done`, { done: true }), { ok: `Done: ${x.title}`, sound: 'confirm' }).then(reload).catch(() => {}); };
  const snooze = async (e, x) => {
    e.stopPropagation();
    const v = await promptDialog({ title: `Snooze "${x.title}"`, label: 'Ring again in how many minutes? (60 = an hour, 1440 = tomorrow)', value: '60', confirm: 'Snooze' });
    const n = Math.round(Number(v)); if (v == null || !(n > 0)) return;
    act(() => api.post(`/api/reminders/${x.id}/snooze`, { minutes: n }), { ok: `Rings again ${n >= 1440 ? 'tomorrow' : n >= 60 ? `in ${Math.round(n / 6) / 10} h` : `in ${n} min`}` }).then(reload).catch(() => {});
  };
  const when = (x) => (x.overdue ? `Overdue since ${niceDay(x.date)}${x.allDay ? '' : ` ${hm12(x.time)}`}` : x.allDay ? 'Today' : `Today ${hm12(x.time)}`);
  return html`<div class="panel" id="h2-needs"><div class="panel-head"><h4 class="grow">Needs you</h4><span class="faint" style="font-size:var(--fs-xs)">the buttons do it right here</span></div>
    <div class="list">
      ${rems.map((x) => html`<div class=${'list-row click h2-need' + (x.overdue ? ' overdue' : '')} key=${x.id} title="Open it on the calendar" onClick=${() => navigate(`/calendar?day=${x.date}&event=${x.id}`)}><button class="hm-check" title="Done" aria-label=${`Mark "${x.title}" done`} onClick=${(e) => done(e, x)} /><div class="grow" style="min-width:0"><b class="ellipsis">${x.title}</b><div class=${x.overdue ? 'h2-late' : 'faint'} style="font-size:var(--fs-xs)">${when(x)}</div></div><span class="badge gold"><${Icon} name="bell" size=${11} /> Reminder</span><${Button} size="sm" kind="ghost" icon="clock" title="Snooze" aria-label="Snooze" onClick=${(e) => snooze(e, x)} /></div>`)}
      ${reminders.length > 4 ? html`<button class="list-row h2-showall" onClick=${() => setAllRem(!allRem)}>${allRem ? 'Fewer reminders' : `All ${reminders.length} reminders`}</button>` : null}
      ${list.map((t) => html`<div class="list-row h2-need" key=${t.id}><span class=${'hm-ic ' + t.tone}><${Icon} name=${t.icon} size=${14} /></span><div class="grow" style="min-width:0"><b class="ellipsis">${t.title}</b><div class="faint ellipsis" style="font-size:var(--fs-xs)">${t.sub}</div></div><div class="row" style="gap:4px;flex:none">${t.actions.slice(0, 2).map((a) => html`<${Button} size="sm" kind=${a.tone === 'moss' ? 'moss' : a.tone === 'primary' ? 'primary' : 'ghost'} onClick=${() => doAction(a)}>${a.label}</${Button}>`)}</div></div>`)}
      ${todo.length > 5 ? html`<button class="list-row h2-showall" onClick=${() => setAll(!all)}>${all ? 'Show fewer' : `Show all ${todo.length}`}</button>` : null}
      ${!todo.length && !reminders.length ? html`<div class="list-row h2-clear"><${Icon} name="check" size=${16} /><span>All caught up. Reminders due today, overdue invoices, client messages, hand-offs and drafts show up here.</span></div>` : null}
    </div></div>`;
}

/* ---------- 14 days of activity ---------- */
function Activity({ pulse }) {
  const [k, setK] = useState('views'); const [hov, setHov] = useState(null);
  const opts = [{ value: 'views', label: 'Views' }, { value: 'posts', label: 'Posts' }, { value: 'msgs', label: 'Messages' }, { value: 'paid', label: 'Money in' }];
  const v = (d) => (k === 'msgs' ? d.sent + d.received : d[k]);
  const max = Math.max(1, ...pulse.map(v)); const tot = pulse.reduce((t, d) => t + v(d), 0);
  const fmt = (n) => (k === 'paid' ? money(n) : Math.round(n).toLocaleString());
  const d = hov != null ? pulse[hov] : null;
  return html`<div class="panel"><div class="panel-head"><h4 class="grow">Last 14 days</h4><${Seg} value=${k} onChange=${setK} options=${opts} /></div>
    <div class="pad col" style="gap:8px">
      ${!tot ? html`<div class="faint" style="font-size:var(--fs-xs)">Nothing yet in the last 14 days. Views come in as posts go out (Analytics refreshes them).</div>` : null}
      <div class="row" style="align-items:baseline;gap:8px"><b class="tx-big tnum"><${Count} value=${d ? v(d) : tot} fmt=${fmt} /></b><span class="muted">${d ? d.label : 'in total'}${k === 'msgs' && d ? ` · ${d.sent} sent, ${d.received} in` : ''}</span></div>
      <div class="h2-bars" onMouseLeave=${() => setHov(null)}>${pulse.map((x, i) => html`<div class=${'h2-bar' + (hov === i ? ' on' : '')} onMouseEnter=${() => setHov(i)}><i style=${{ height: `${(v(x) / max) * 100}%`, background: { views: 'var(--sky)', posts: 'var(--teal)', msgs: 'var(--lav)', paid: 'var(--moss)' }[k] }} /><span>${i % 2 === 1 ? x.label.split(' ')[1] : ''}</span></div>`)}</div>
    </div></div>`;
}

/* ---------- who pays: click a client ---------- */
function WhoPays({ b }) {
  const hidden = new Set(b.hidden || []); const on = b.clients.filter((c) => !hidden.has(c.id) && c.mrr);
  const [pick, setPick] = useState(null); const c = on.find((x) => x.id === pick);
  const next = c?.plan?.steps?.find((s) => !s.past);
  if (!on.length) return html`<div class="panel"><div class="panel-head"><h4 class="grow">Who pays you</h4><a href="#/finance">Money</a></div>
    <div class="pad col" style="gap:8px"><b>No one is paying yet</b><span class="faint" style="font-size:var(--fs-sm)">Clients show up here once they have a monthly amount. Click a client's amount on their row below (or in Clients) to set it.</span><div><${Button} size="sm" kind="ghost" icon="clients" onClick=${() => navigate('/clients')}>Open Clients</${Button}></div></div></div>`;
  return html`<div class="panel"><div class="panel-head"><h4 class="grow">Who pays you</h4><a href="#/finance">Money</a></div>
    <div class="pad col" style="gap:10px">
      <${Donut} slices=${on.map((x) => ({ name: x.name, value: x.mrr, color: colorOf(b.clients.indexOf(x)), id: x.id }))} size=${150} center=${{ value: short(on.reduce((t, x) => t + x.mrr, 0)), label: 'a month' }} onPick=${(s) => setPick(s.id === pick ? null : s.id)} />
      ${c ? html`<div class="h2-pick"><b>${c.name}</b><span>${money(c.mrr)}/mo · ${money(c.mrr * 12)} a year</span><span class="faint">${money(c.lifetime)} paid so far${c.owed ? ` · owes ${money(c.owed)}` : ''}${next ? ` · ${money(next.amount)}/mo from ${next.label}` : ''}</span><${Button} size="sm" kind="ghost" onClick=${() => navigate(`/clients/${c.id}`)}>Open</${Button}></div>` : html`<div class="faint" style="font-size:var(--fs-xs)">Click a client for their numbers.</div>`}
    </div></div>`;
}

/* ---------- client messages that run by themselves ---------- */
function AutoMessages() {
  const { data: d, reload } = useApi('/api/comms/templates', ['settings']);
  if (!d) return html`<div class="panel pad faint">Loading messages…</div>`;
  const patch = (id, body, ok = 'Saved') => act(() => api.patch(`/api/comms/templates/${id}`, body), { ok }).then(reload).catch(() => {});
  // "Sends itself" means no one checks it first, so ask; with Drafts only on it still waits in Review, and the label says so.
  const mode = async (t) => {
    if (!t.auto && !d.draftsOnly && !(await confirmDialog({ title: `Let "${t.name}" send by itself?`, text: 'It will go to the client without waiting in Review. You can switch it back here any time.', confirm: 'Send by itself', kind: 'moss' }))) return;
    patch(t.id, { auto: !t.auto }, !t.auto ? (d.draftsOnly ? 'Saved. Drafts only is on, so it still waits in Review for now.' : 'It sends by itself now') : 'It waits in Review first now');
  };
  return html`<div class="panel"><div class="panel-head"><h4 class="grow">Client messages on autopilot</h4><${Toggle} on=${d.on} onChange=${(v) => act(() => api.post('/api/comms/on', { on: v }), { ok: v ? 'Client messages on autopilot: on' : 'Client messages on autopilot: off. Nothing is written by itself.' }).then(reload).catch(() => {})} /></div>
    <div class="list h2-auto">${d.templates.map((t) => html`<div class=${'list-row' + (d.on ? '' : ' dim')} key=${t.id}>
      <div class="grow" style="min-width:0"><b class="ellipsis">${t.name}</b><div class="faint ellipsis" style="font-size:var(--fs-xs)">${String(t.when || '').replace('{{days}}', t.days ?? 'N').replace('{{weeks}}', t.weeks ?? 'N')}${t.channel === 'sms' ? ' · text' : ' · email'}</div></div>
      ${t.on ? html`<button class=${'h2-mode' + (t.auto ? (d.draftsOnly ? ' held' : ' auto') : '')} title=${t.auto && d.draftsOnly ? 'Set to send by itself, but Drafts only is on, so it waits in Review. Click to switch back to Draft first.' : 'Click to switch between Draft first and Sends itself'} onClick=${() => mode(t)}>${t.auto ? (d.draftsOnly ? 'Sends itself (held)' : 'Sends itself') : 'Draft first'}</button>` : null}
      <${Toggle} on=${t.on} onChange=${(v) => patch(t.id, { on: v }, v ? `${t.name}: on` : `${t.name}: off`)} /></div>`)}</div>
    <div class="h2-auto-foot">${d.draftsOnly ? html`<span>Drafts only is on, so every one waits in Review for a yes.</span>` : html`<span>"Sends itself" ones go out without asking.</span>`}<a href="#/automations">Edit the words</a></div></div>`;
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
