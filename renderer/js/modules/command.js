// Command center: one main agent (Claude, or one of the bots) the founders give orders to, with the team under it.
// Org chart on top (main agent, then every team member with an on/off switch and what they're doing now), the chat
// with the main agent on the left, and a live feed of every hand-off on the right. Server: server/claude/command.js.
import { html, useState, useEffect, useRef, useApi, useEvent, Button, Toggle, act, toast, navigate } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { ago } from '../lib/format.js';
import { Chat, md } from './claude.js';

const ORDERS = [
  'Get me a full picture of this week: every client, money in, what needs me.',
  'Have Scout find 10 local businesses in Lynbrook we could pitch, and Juno draft the first emails.',
  'Research the top 5 urban exploration YouTubers who could use a shorts editor, and draft a pitch to each.',
  'Ask Llama and Grok for 10 video ideas for Stringer, then pick the best 3 and tell me why.',
];

export function Command() {
  const { data, reload } = useApi('/api/command', ['command', 'bots', 'claude', 'agents']);
  const [picking, setPicking] = useState(false);
  if (!data) return html`<div class="page cc-page"><div class="faint">Loading the team…</div></div>`;
  const { main, team, activity, choices, claude } = data;
  const onTeam = team.filter((t) => t.on).length;
  const setMain = (id) => { setPicking(false); act(() => api.post('/api/command/main', { id }), { ok: 'Main agent changed' }).then(reload); };
  const toggle = (t, on) => act(() => api.post('/api/command/member', { id: t.id, on }), { sound: 'tap' }).then(reload);
  const working = team.filter((t) => t.busy).length + (main.chat?.busy || main.busy ? 1 : 0);

  return html`<div class="page cc-page">
    <header class="cc-head">
      <div><h1>Command center</h1><p class="faint">Give orders to one main agent. It splits the job and hands the parts to its team.</p></div>
      <div class="cc-stats">
        <span class="cc-stat"><b>${onTeam}</b> on the team</span>
        <span class=${'cc-stat' + (working ? ' live' : '')}><span class="cc-pulse" /><b>${working}</b> working now</span>
      </div>
    </header>

    <section class="cc-org">
      <div class="cc-main-wrap">
        <div class=${'cc-node main' + (main.chat?.busy || main.busy ? ' busy' : '')}>
          <div class="cc-av big">${main.emoji}</div>
          <div class="cc-node-b">
            <div class="cc-node-t"><b>${main.name}</b><span class="cc-tag">Main agent</span></div>
            <div class="cc-node-j">${main.job}</div>
            <div class="cc-node-s">${main.why ? html`<span class="cc-warn">${main.why}</span>` : main.chat?.busy || main.busy ? html`<span class="cc-dot on" />Working` : html`<span class="cc-dot" />Ready for orders`}</div>
          </div>
          <div class="cc-pick">
            <${Button} size="sm" kind="ghost" icon="refresh" onClick=${() => setPicking(!picking)}>Change</${Button}>
            ${picking ? html`<div class="cc-menu">${choices.map((c) => html`<button class=${c.id === main.id ? 'on' : ''} onClick=${() => setMain(c.id)}><span>${c.name}</span><small>${c.note}</small></button>`)}</div>` : null}
          </div>
        </div>
      </div>
      <div class="cc-trunk" />
      <div class="cc-team">
        ${team.map((t) => html`<div key=${t.id} class=${'cc-node' + (t.on ? '' : ' off') + (t.busy ? ' busy' : '')}>
          <div class="cc-av" style=${t.color ? `background:${t.color}22` : ''}>${t.emoji}</div>
          <div class="cc-node-b">
            <div class="cc-node-t"><button class="cc-name" title="Open" onClick=${() => navigate(t.page)}>${t.name}</button></div>
            <div class="cc-node-j" title=${t.job}>${t.job}</div>
            <div class="cc-node-s">${!t.ready ? html`<span class="cc-warn">${t.why}</span>` : t.busy ? html`<span class="cc-dot on" />${t.busy}` : t.on ? html`<span class="cc-dot" />Idle${t.queued ? ` · ${t.queued} waiting` : ''}` : html`<span class="faint">Off the team</span>`}</div>
          </div>
          <${Toggle} on=${t.on} disabled=${!t.ready} onChange=${(v) => toggle(t, v)} />
        </div>`)}
      </div>
    </section>

    <section class="cc-work">
      <div class="cc-chat card">
        ${main.kind === 'claude'
          ? main.chat ? html`<${Chat} key=${main.chat.id} chat=${main.chat} status=${claude} reloadChats=${reload} reloadStatus=${reload} onGone=${reload} />`
            : html`<div class="cc-empty">Claude Code isn't installed on this PC yet. Set it up on the <button class="linkish" onClick=${() => navigate('/claude')}>Claude</button> page, or change the main agent to one of the bots.</div>`
          : html`<${BotMain} main=${main} />`}
      </div>
      <aside class="cc-feed card">
        <div class="cc-feed-h"><b>Hand-offs</b><span class="faint">live</span></div>
        <div class="cc-feed-list">
          ${activity.length ? [...activity].reverse().map((a) => html`<${Hand} key=${a.id} a=${a} />`) : html`<div class="cc-feed-none faint">When the main agent hands work to the team, it shows here as it happens.${html`<div class="cc-ideas">${ORDERS.map((o) => html`<button class="cl-idea" onClick=${() => act(() => api.post('/api/command/send', { text: o }), { ok: 'Order sent' }).then(reload)}>${o}</button>`)}</div>`}</div>`}
        </div>
      </aside>
    </section>
  </div>`;
}

const KIND_LABEL = { bot: 'Handed to', hal: 'Asked', agents: 'Asked', web: 'Searched', work: 'Started', run: '' };
function Hand({ a }) {
  const [open, setOpen] = useState(false);
  const st = ['running', 'working', 'waiting'].includes(a.status) ? 'run' : ['error', 'failed', 'stopped'].includes(a.status) ? 'bad' : 'ok';
  return html`<button class=${'cc-hand ' + st} onClick=${() => setOpen(!open)}>
    <div class="cc-hand-t"><span class=${'cc-dot ' + (st === 'run' ? 'on' : st)} /><b>${a.kind === 'run' ? `${a.who} ${st === 'run' ? 'is working' : st === 'bad' ? 'stopped' : 'finished'}` : `${KIND_LABEL[a.kind]} ${a.who}`}</b><span class="grow" /><span class="faint">${ago(a.at)}</span></div>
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
      ${!msgs.length ? html`<div class="cl-ideas"><div class="faint">Give ${main.name} an order:</div>${ORDERS.map((o) => html`<button class="cl-idea" onClick=${() => send(o)}>${o}</button>`)}</div>` : null}
      ${msgs.map((m) => html`<div key=${m.id} class=${'cl-msg ' + (m.role === 'you' ? 'you' : 'claude')}><div class="cl-text">${m.role === 'you' ? m.text : md(m.text)}</div>${m.queued ? html`<div class="faint">Waiting · goes next</div>` : null}</div>`)}
      ${busy ? html`<div class="cl-msg claude"><div class="cl-working"><span class="cl-dot" /> ${run?.note || busy.note || 'Working'}…</div></div>` : null}
    </div></div>
    <footer class="cl-input" data-hal-avoid><div class="cl-row">
      <textarea class="cl-box" rows="1" placeholder=${`Give ${main.name} an order…`} value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
      ${busy ? html`<${Button} kind="ghost" icon="stop" onClick=${stop}>Stop</${Button}>` : null}
      <${Button} kind="primary" icon="send" disabled=${!text.trim()} onClick=${() => send()}>${busy ? 'Queue' : 'Send'}</${Button}>
    </div></footer>
  </div>`;
}
