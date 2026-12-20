// Team: Ryan and Ben's own chat inside Euclidean. Bubbles like a messaging app, ideas and hand-offs as tagged messages,
// a Board on the right (pinned ideas, open hand-offs, decisions), and "Put on the calendar". New messages ring the
// other founder's window (server/manage/team.js).
import { html, useState, useEffect, useRef, useApi, useEvent, useStore, Button, Modal, Field, act, toast, confirmDialog, promptDialog, navigate, openMenu, Avatar } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { ago, time as fmtTime } from '../lib/format.js';

const KIND_LABEL = { idea: 'Idea', handoff: 'Hand-off', decision: 'Decision', system: 'Euclidean' };
const REACTS = ['👍', '❤️', '✅'];
const dayKey = (iso) => String(iso || '').slice(0, 10);
const dayLabel = (iso) => { const d = new Date(iso); const t = new Date(); const y = new Date(t); y.setDate(t.getDate() - 1); if (d.toDateString() === t.toDateString()) return 'Today'; if (d.toDateString() === y.toDateString()) return 'Yesterday'; return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }); };
const tomorrow9 = () => { const d = new Date(); d.setDate(d.getDate() + 1); return { date: d.toISOString().slice(0, 10), time: '09:00' }; };

/** Shared state: messages, people, live updates. */
function useTeam() {
  const [msgs, setMsgs] = useState(null);
  const { data: who } = useApi('/api/team/people', []);
  const load = () => api.get('/api/team/messages?limit=300').then(setMsgs).catch(() => setMsgs([]));
  useEffect(() => { load(); }, []);
  useEvent('team', (e) => {
    if (!e) return;
    if (e.message) setMsgs((ms) => { const list = ms || []; const i = list.findIndex((m) => m.id === e.message.id); if (e.message.deleted) return list.filter((m) => m.id !== e.message.id); if (i < 0) return [...list, e.message]; const out = list.slice(); out[i] = e.message; return out; });
    if (e.read) load();
  }, []);
  return { msgs, who, setMsgs, reload: load };
}

export function Team() {
  const boot = useStore((s) => s.boot); const me = boot?.user?.id;
  const { msgs, who } = useTeam();
  const [board, setBoard] = useState(() => { try { return localStorage.getItem('eu.teamBoard') !== '0'; } catch { return true; } });
  const [sheet, setSheet] = useState(false);
  const toggleBoard = () => { const v = !board; setBoard(v); try { localStorage.setItem('eu.teamBoard', v ? '1' : '0'); } catch { /* fine */ } };
  const scroller = useRef(null); const stick = useRef(true);
  const unread = (msgs || []).filter((m) => m.from !== me && m.from !== 'system' && !(m.readBy || []).includes(me)).length;
  // Mark read when the page shows and when new messages arrive while it shows.
  useEffect(() => { if (!msgs) return; if (unread && !document.hidden) api.post('/api/team/read').catch(() => {}); }, [msgs?.length, unread]);
  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [msgs]);
  const jump = (id) => { const el = document.getElementById(`tm-${id}`); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('tm-flash'); setTimeout(() => el.classList.remove('tm-flash'), 1600); } setSheet(false); };
  const others = (who?.people || []).filter((p) => p.id !== me).map((p) => p.name.split(' ')[0]);
  return html`<div class=${'page tm-page' + (board ? ' with-board' : '')}>
    <section class="tm-main">
      <header class="tm-head">
        <div class="tm-title"><b>Team</b><span class="faint">${(who?.people || []).map((p) => p.name.split(' ')[0]).join(' and ') || 'Ryan and Ben'}</span>${unread ? html`<span class="badge coral">${unread} new</span>` : null}</div>
        <span class="grow" />
        <${Button} size="sm" kind="ghost" icon="pin" class="tm-board-btn" title="Pinned ideas, open hand-offs and decisions" onClick=${() => { if (innerWidth < 760) setSheet(!sheet); else toggleBoard(); }}>Board</${Button}>
      </header>
      <div class="tm-scroll" ref=${scroller} onScroll=${(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        <div class="tm-list">
          ${msgs && !msgs.length ? html`<div class="tm-empty"><div class="tm-empty-mark"><${Icon} name="user" size=${26} /></div><b>Just the two of you.</b><p>Bounce ideas, hand each other work, write down what you decided. Start a line with <code>idea:</code>, <code>handoff:</code> or <code>decided:</code>, or type <code>/remind tomorrow 9am call Stringer</code> to put it on the calendar.</p></div>` : null}
          ${(msgs || []).map((m, i) => html`${i === 0 || dayKey(m.at) !== dayKey(msgs[i - 1].at) ? html`<div class="tm-day"><span>${dayLabel(m.at)}</span></div>` : null}<${Msg} key=${m.id} m=${m} me=${me} who=${who} all=${msgs} onJump=${jump} />`)}
        </div>
      </div>
      <${Composer} me=${me} who=${who} onSent=${() => { stick.current = true; }} />
    </section>
    ${board ? html`<aside class="tm-board"><${Board} me=${me} onJump=${jump} /></aside>` : null}
    ${sheet ? html`<div class="tm-sheet-back" onClick=${() => setSheet(false)}><aside class="tm-sheet" onClick=${(e) => e.stopPropagation()}><div class="row" style="padding:10px 14px"><b class="grow">Board</b><button class="tm-x" aria-label="Close" onClick=${() => setSheet(false)}>×</button></div><${Board} me=${me} onJump=${jump} /></aside></div>` : null}
  </div>`;
}

/** One message bubble with its tools. */
function Msg({ m, me, who, all, onJump }) {
  const mine = m.from === me; const [editing, setEditing] = useState(false); const [cal, setCal] = useState(false);
  const name = (id) => (who?.people || []).find((p) => p.id === id)?.name?.split(' ')[0] || id;
  const patch = (b, ok) => act(() => api.patch(`/api/team/messages/${m.id}`, b), ok ? { ok } : { sound: 'tap' });
  const del = async () => { if (await confirmDialog({ title: 'Delete this message?', confirm: 'Delete' })) act(() => api.del(`/api/team/messages/${m.id}`), { ok: 'Deleted' }); };
  const edit = async () => { const v = await promptDialog({ title: 'Edit message', value: m.text, confirm: 'Save', multiline: true }); if (v != null && v.trim()) patch({ text: v }); };
  const reply = () => { const box = document.getElementById('tm-box'); if (box) { box.value = `> ${m.text.split('\n')[0].slice(0, 120)}\n`; box.dispatchEvent(new Event('input', { bubbles: true })); box.dataset.replyTo = m.id; box.focus(); } };
  const menu = (e) => openMenu(e, [
    { label: 'Reply', icon: 'messages', onClick: reply },
    { label: m.pinned ? 'Unpin from the board' : 'Pin to the board', icon: 'pin', onClick: () => patch({ pinned: !m.pinned }, m.pinned ? 'Unpinned' : 'Pinned to the board') },
    { label: 'Put on the calendar', icon: 'calendar', onClick: () => setCal(true) },
    m.kind === 'handoff' ? { label: m.done ? 'Mark not done' : 'Mark done', icon: 'check', onClick: () => patch({ done: !m.done }) } : null,
    mine ? 'sep' : null, mine ? { label: 'Edit', icon: 'edit', onClick: edit } : null, mine ? { label: 'Delete', icon: 'trash', danger: true, onClick: del } : null,
  ]);
  const quote = m.replyTo ? (all || []).find((x) => x.id === m.replyTo) : null;
  const sys = m.kind === 'system';
  if (sys) return html`<div class="tm-sys" id=${`tm-${m.id}`}><${Icon} name="info" size=${13} />${m.text}<span class="faint">${fmtTime(m.at)}</span></div>`;
  return html`<div class=${'tm-msg' + (mine ? ' mine' : '') + (m.kind !== 'message' ? ` k-${m.kind}` : '') + (m.done ? ' done' : '')} id=${`tm-${m.id}`} onContextMenu=${menu}>
    ${!mine ? html`<${Avatar} name=${m.fromName || m.from} size="sm" />` : null}
    <div class="tm-col">
      <div class="tm-meta"><b>${mine ? 'You' : m.fromName || name(m.from)}</b><span>${fmtTime(m.at)}</span>${m.editedAt ? html`<span>edited</span>` : null}${m.kind !== 'message' ? html`<span class=${'tm-kind ' + m.kind}>${KIND_LABEL[m.kind]}</span>` : null}${m.pinned ? html`<span class="tm-pinned" title="On the board"><${Icon} name="pin" size=${11} /></span>` : null}</div>
      <div class="tm-bubble">
        ${quote ? html`<div class="tm-quote"><b>${quote.fromName || name(quote.from)}</b> ${quote.text.split('\n')[0].slice(0, 140)}</div>` : null}
        ${m.kind === 'handoff' ? html`<label class="tm-handoff"><input type="checkbox" checked=${!!m.done} onChange=${(e) => patch({ done: e.target.checked }, e.target.checked ? 'Done' : null)} /><span class="tm-text">${rich(m.text)}</span></label>` : html`<div class="tm-text">${rich(m.text)}</div>`}
        ${m.kind === 'handoff' ? html`<div class="tm-sub">For <b>${m.assignee === me ? 'you' : name(m.assignee)}</b>${m.due ? html` · due ${m.due}` : null}${m.done ? html` · done by ${name(m.doneBy)}` : null}</div>` : null}
        ${m.eventId ? html`<button class="tm-link" onClick=${() => navigate('/calendar')}><${Icon} name="calendar" size=${12} /> On the calendar${m.due ? ` · ${m.due}` : ''}</button>` : null}
      </div>
      <div class="tm-foot">
        ${Object.entries(m.reactions || {}).filter(([, ids]) => ids.length).map(([e, ids]) => html`<button class=${'tm-react' + (ids.includes(me) ? ' on' : '')} title=${ids.map(name).join(', ')} onClick=${() => patch({ react: e })}>${e} ${ids.length}</button>`)}
        <span class="tm-tools">${REACTS.map((e) => html`<button class="tm-react ghost" title=${`React ${e}`} onClick=${() => patch({ react: e })}>${e}</button>`)}<button class="tm-react ghost" title="Reply" onClick=${reply}><${Icon} name="messages" size=${13} /></button><button class="tm-react ghost" title="More" onClick=${menu}><${Icon} name="more" size=${13} /></button></span>
      </div>
    </div>
    ${cal ? html`<${CalendarPop} m=${m} onClose=${() => setCal(false)} />` : null}
  </div>`;
}

/** Date + time popover: "Put on the calendar". */
function CalendarPop({ m, onClose }) {
  const d = tomorrow9(); const [f, setF] = useState({ date: m.due || d.date, time: d.time, title: m.text.split('\n')[0].slice(0, 120) });
  const save = () => act(() => api.post(`/api/team/messages/${m.id}/calendar`, f), { ok: 'On the calendar' }).then(onClose);
  return html`<${Modal} title="Put on the calendar" icon="calendar" onClose=${onClose} footer=${html`<${Button} kind="ghost" onClick=${onClose}>Cancel</${Button}><${Button} kind="primary" onClick=${save}>Add</${Button}>`}>
    <div class="form-grid">
      <${Field} label="What" id="tc-t"><input id="tc-t" class="input" value=${f.title} onInput=${(e) => setF({ ...f, title: e.target.value })} /></${Field}>
      <${Field} label="Date" id="tc-d"><input id="tc-d" class="input" type="date" value=${f.date} onInput=${(e) => setF({ ...f, date: e.target.value })} /></${Field}>
      <${Field} label="Time" id="tc-h"><input id="tc-h" class="input" type="time" value=${f.time} onInput=${(e) => setF({ ...f, time: e.target.value })} /></${Field}>
    </div>
    <div class="faint" style="font-size:var(--fs-xs);margin-top:8px">It rings 15 minutes before, like any timed event.</div>
  </${Modal}>`;
}

/** The box: Enter sends, Shift+Enter a new line, @ suggests a founder, prefixes pick the kind. */
function Composer({ me, who, onSent, compact }) {
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [sug, setSug] = useState(null); const box = useRef(null);
  const people = (who?.people || []).filter((p) => p.id !== me);
  const kind = /^idea:/i.test(text) ? 'idea' : /^(handoff|hand-off|todo|to-do):/i.test(text) || /^@\w+\s+(do|can you|could you|please|handle|take)\b/i.test(text) ? 'handoff' : /^(decided|decision):/i.test(text) ? 'decision' : /^\/?remind\b/i.test(text) ? 'remind' : null;
  const send = () => {
    const t = text.trim(); if (!t || busy) return; setBusy(true);
    const replyTo = box.current?.dataset.replyTo || null; if (box.current) delete box.current.dataset.replyTo;
    api.post('/api/team/messages', { text: t.replace(/^> .*\n/, ''), replyTo }).then(() => { setText(''); onSent?.(); }).catch((e) => toast(e.message, { kind: 'error' })).finally(() => setBusy(false));
  };
  const onInput = (e) => { const v = e.target.value; setText(v); const m = /(?:^|\s)@(\w*)$/.exec(v.slice(0, e.target.selectionStart)); setSug(m ? people.filter((p) => p.name.toLowerCase().startsWith(m[1].toLowerCase()) || p.id.startsWith(m[1].toLowerCase())) : null); const t = e.target; t.style.height = 'auto'; t.style.height = Math.min(160, t.scrollHeight) + 'px'; };
  const pick = (p) => { setText(text.replace(/@(\w*)$/, `@${p.name.split(' ')[0].toLowerCase()} `)); setSug(null); box.current?.focus(); };
  const onKey = (e) => { if (sug && sug.length && (e.key === 'Tab' || e.key === 'Enter')) { e.preventDefault(); pick(sug[0]); return; } if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } if (e.key === 'Escape') setSug(null); };
  const chip = (t) => html`<button class="tm-chip" onClick=${() => { setText(t); box.current?.focus(); }}>${t.replace(/:$/, '')}</button>`;
  return html`<footer class=${'tm-input' + (compact ? ' compact' : '')}>
    ${sug && sug.length ? html`<div class="tm-sug">${sug.map((p) => html`<button onClick=${() => pick(p)}><${Avatar} name=${p.name} size="sm" />${p.name}</button>`)}</div>` : null}
    <div class="tm-row">
      <textarea id=${compact ? 'tm-box-mini' : 'tm-box'} ref=${box} class="tm-box" rows="1" placeholder=${compact ? `Message ${people.map((p) => p.name.split(' ')[0]).join(' and ') || 'the team'}…` : 'Write to the team… (idea:, handoff:, decided:, /remind …)'} value=${text} onInput=${onInput} onKeyDown=${onKey} />
      <${Button} kind="primary" icon="send" busy=${busy} disabled=${!text.trim()} onClick=${send}>${kind === 'remind' ? 'Remind' : 'Send'}</${Button}>
    </div>
    ${!compact ? html`<div class="tm-hints">${kind ? html`<span class=${'tm-kind ' + (kind === 'remind' ? 'decision' : kind)}>${kind === 'remind' ? 'Goes on the calendar too' : KIND_LABEL[kind]}</span>` : html`${chip('idea:')}${chip('handoff:')}${chip('decided:')}${chip('/remind tomorrow 9am ')}`}<span class="grow" /><span class="faint">Enter sends · Shift+Enter new line · @ mentions</span></div>` : null}
  </footer>`;
}

/** Pinned ideas, open hand-offs and decisions. */
function Board({ me, onJump }) {
  const { data: b, reload } = useApi('/api/team/board', ['team']);
  const patch = (m, body) => act(() => api.patch(`/api/team/messages/${m.id}`, body), { sound: 'tap' }).then(reload);
  const name = (id) => (id === me ? 'you' : id === 'ben' ? 'Ben' : id === 'ryan' ? 'Ryan' : id || '');
  const row = (m, extra) => html`<div class="tm-brow" key=${m.id}><button class="tm-bitem" onClick=${() => onJump(m.id)}><div class="tm-btext">${m.text.split('\n')[0].slice(0, 110)}</div><div class="faint">${m.fromName?.split(' ')[0]} · ${ago(m.at)}${extra || ''}</div></button></div>`;
  const mine = (b?.handoffs || []).filter((m) => m.assignee === me); const theirs = (b?.handoffs || []).filter((m) => m.assignee !== me);
  return html`<div class="tm-boardin">
    <div class="tm-bsec"><div class="eyebrow">Pinned ideas <span class="faint">${(b?.ideas || []).length}</span></div>${(b?.ideas || []).length ? b.ideas.map((m) => html`<div class="tm-brow" key=${m.id}><button class="tm-bitem" onClick=${() => onJump(m.id)}><div class="tm-btext">${m.text.split('\n')[0].slice(0, 110)}</div><div class="faint">${m.fromName?.split(' ')[0]} · ${ago(m.at)}</div></button><button class="tm-react ghost" title="Unpin" onClick=${() => patch(m, { pinned: false })}>×</button></div>`) : html`<div class="faint tm-none">Start a message with <code>idea:</code> and it lands here.</div>`}</div>
    <div class="tm-bsec"><div class="eyebrow">Hand-offs for you <span class="faint">${mine.length}</span></div>${mine.length ? mine.map((m) => html`<div class="tm-brow" key=${m.id}><input type="checkbox" checked=${false} onChange=${() => patch(m, { done: true })} title="Done" /><button class="tm-bitem" onClick=${() => onJump(m.id)}><div class="tm-btext">${m.text.split('\n')[0].slice(0, 110)}</div><div class="faint">from ${m.fromName?.split(' ')[0]}${m.due ? ` · due ${m.due}` : ''}</div></button></div>`) : html`<div class="faint tm-none">Nothing waiting on you.</div>`}</div>
    <div class="tm-bsec"><div class="eyebrow">Hand-offs for them <span class="faint">${theirs.length}</span></div>${theirs.length ? theirs.map((m) => row(m, m.due ? ` · due ${m.due}` : ` · for ${name(m.assignee)}`)) : html`<div class="faint tm-none">Type <code>handoff: …</code> or <code>@ben do …</code></div>`}</div>
    <div class="tm-bsec"><div class="eyebrow">Decisions <span class="faint">${(b?.decisions || []).length}</span></div>${(b?.decisions || []).length ? b.decisions.map((m) => row(m)) : html`<div class="faint tm-none">Start with <code>decided:</code> to keep one.</div>`}</div>
    ${(b?.done || []).length ? html`<div class="tm-bsec"><div class="eyebrow">Recently done</div>${b.done.slice(0, 5).map((m) => html`<div class="tm-brow done" key=${m.id}><button class="tm-bitem" onClick=${() => onJump(m.id)}><div class="tm-btext">${m.text.split('\n')[0].slice(0, 110)}</div><div class="faint">done by ${name(m.doneBy)}</div></button></div>`)}</div>` : null}
  </div>`;
}

/** For the Home page: the last few messages and a box. */
export function TeamWidget() {
  const boot = useStore((s) => s.boot); const me = boot?.user?.id;
  const { msgs, who } = useTeam();
  const last = (msgs || []).slice(-6);
  return html`<div class="tm-widget">
    <div class="tm-wlist">${last.length ? last.map((m) => html`<div class=${'tm-wrow' + (m.from === me ? ' mine' : '')} key=${m.id}><${Avatar} name=${m.fromName || m.from} size="sm" /><div class="grow" style="min-width:0"><div class="tm-meta"><b>${m.from === me ? 'You' : m.fromName?.split(' ')[0]}</b><span>${ago(m.at)}</span>${m.kind !== 'message' ? html`<span class=${'tm-kind ' + m.kind}>${KIND_LABEL[m.kind]}</span>` : null}</div><div class="tm-wtext">${m.text.split('\n')[0].slice(0, 160)}</div></div></div>`) : html`<div class="faint" style="padding:8px 0">Nothing yet. Say hi.</div>`}</div>
    <${Composer} me=${me} who=${who} compact=${true} />
    <div class="row" style="margin-top:6px"><span class="grow" /><${Button} size="sm" kind="ghost" iconRight="chevronRight" onClick=${() => navigate('/team')}>Open Team</${Button}></div>
  </div>`;
}

/** Plain text with links clickable and @names highlighted; never HTML from the text. */
function rich(text) {
  const out = []; const rx = /(https?:\/\/[^\s<>)]+)|(@\w+)/g; let last = 0; let m; const s = String(text || '');
  while ((m = rx.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    if (m[1]) out.push(html`<a href=${m[1]} target="_blank" rel="noreferrer">${m[1]}</a>`); else out.push(html`<span class="tm-at">${m[2]}</span>`);
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
