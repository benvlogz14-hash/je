// Team: Ryan and Ben's own chat inside Euclidean. Bubbles like a messaging app, ideas and hand-offs as tagged messages,
// a Board on the right (pinned ideas, open hand-offs, decisions), and "Put on the calendar". New messages ring the
// other founder's window (server/manage/team.js). Messages only count as read while this page is the one showing.
import { html, useState, useEffect, useRef, useApi, useEvent, useStore, Button, Modal, Field, act, toast, confirmDialog, promptDialog, navigate, openMenu, Avatar } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { ago, time as fmtTime } from '../lib/format.js';

const KIND_LABEL = { idea: 'Idea', handoff: 'Hand-off', decision: 'Decision', system: 'Euclidean' };
const REACTS = ['👍', '❤️', '✅'];
const PAGE = 200;
const dayKey = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
const dayLabel = (iso) => { const d = new Date(iso); const t = new Date(); const y = new Date(t); y.setDate(t.getDate() - 1); if (d.toDateString() === t.toDateString()) return 'Today'; if (d.toDateString() === y.toDateString()) return 'Yesterday'; return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', ...(d.getFullYear() !== t.getFullYear() ? { year: 'numeric' } : {}) }); };
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const tomorrow9 = () => { const d = new Date(); d.setDate(d.getDate() + 1); return { date: localDay(d), time: '09:00' }; };
const dueLabel = (v) => { if (!v) return ''; const t = localDay(new Date()); const d = new Date(`${v}T12:00:00`); const tm = new Date(); tm.setDate(tm.getDate() + 1); if (v === t) return 'today'; if (v === localDay(tm)) return 'tomorrow'; return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); };
const overdue = (m) => m.kind === 'handoff' && !m.done && m.due && m.due < localDay(new Date());
const firstLine = (t, n = 120) => String(t || '').split('\n')[0].slice(0, n);
// "/remind ...", "reminder: ...", "remind me ..." (the same rule as the server's readShortcuts).
const isRemind = (t, people = []) => {
  if (/^\/remind\b|^remind(er)?\s*:/i.test(t)) return true;
  const w = /^remind\s+@?(\w+)\b/i.exec(t); const who = String(w?.[1] || '').toLowerCase();
  return !!who && (['me', 'us', 'everyone'].includes(who) || people.some((p) => p.id === who || String(p.name || '').toLowerCase().split(' ')[0] === who));
};

/** Shared state: messages, people, live updates, earlier pages. */
function useTeam() {
  const [msgs, setMsgs] = useState(null); const [more, setMore] = useState(false); const [failed, setFailed] = useState(null);
  const { data: who } = useApi('/api/team/people', []);
  const load = () => api.get(`/api/team/messages?limit=${PAGE}`).then((list) => { setFailed(null); setMore(list.length >= PAGE); setMsgs((old) => { if (!old || old.length <= list.length) return list; const keep = old.filter((m) => list[0] && m.at < list[0].at); return [...keep, ...list]; }); }).catch((e) => { setFailed(e.message || 'The chat could not be loaded.'); setMsgs((m) => m || []); });
  const earlier = async () => { const first = (msgs || [])[0]; if (!first) return; const list = await api.get(`/api/team/messages?limit=${PAGE}&before=${encodeURIComponent(first.at)}`); setMore(list.length >= PAGE); setMsgs((ms) => [...list, ...(ms || [])]); };
  useEffect(() => { load(); }, []);
  useEvent('team', (e) => {
    if (!e) return;
    if (e.removed) setMsgs((ms) => (ms || []).filter((m) => m.id !== e.removed));
    if (e.message) setMsgs((ms) => { const list = ms || []; const i = list.findIndex((m) => m.id === e.message.id); if (e.message.deleted) return list.filter((m) => m.id !== e.message.id); if (i < 0) return [...list, e.message]; const out = list.slice(); out[i] = e.message; return out; });
    if (e.read) load();
  }, []);
  // Back online after the engine restarted or the PC slept: catch up on anything missed.
  useEvent('connection', (c) => { if (c?.online) load(); }, []);
  return { msgs, who, more, earlier, failed, reload: load };
}

const nameFrom = (who, me) => (id) => (id === me ? 'you' : (who?.people || []).find((p) => p.id === id)?.name?.split(' ')[0] || (id === 'system' ? 'Euclidean' : id || 'someone'));

export function Team() {
  const boot = useStore((s) => s.boot); const me = boot?.user?.id;
  const route = useStore((s) => s.route); const shown = String(route?.path || '').startsWith('/team');
  const { msgs, who, more, earlier, failed, reload } = useTeam();
  const [board, setBoard] = useState(() => { try { return localStorage.getItem('eu.teamBoard') !== '0'; } catch { return true; } });
  const [sheet, setSheet] = useState(false); const [newFrom, setNewFrom] = useState(null); const [older, setOlder] = useState(false);
  const toggleBoard = () => { const v = !board; setBoard(v); try { localStorage.setItem('eu.teamBoard', v ? '1' : '0'); } catch { /* fine */ } };
  const scroller = useRef(null); const stick = useRef(true);
  const unreadList = (msgs || []).filter((m) => m.from !== me && m.from !== 'system' && !(m.readBy || []).includes(me));
  const unread = unreadList.length;
  // Mark read only while this page is the one on screen (it stays open in the background after a tab switch, and used
  // to mark every new message read there, so the Team badge never showed). The first unread gets a "New" line.
  const [vis, setVis] = useState(!document.hidden);
  useEffect(() => { const f = () => setVis(!document.hidden); document.addEventListener('visibilitychange', f); window.addEventListener('focus', f); return () => { document.removeEventListener('visibilitychange', f); window.removeEventListener('focus', f); }; }, []);
  const wasShown = useRef(false);
  useEffect(() => {
    if (!msgs) return;
    const now = shown && vis;
    if (now && !wasShown.current && unread) setNewFrom(unreadList[0].id); // just opened: mark where the new ones start
    wasShown.current = now;
    if (now && unread) api.post('/api/team/read').catch(() => {});
  }, [msgs?.length, unread, shown, vis]);
  useEffect(() => { if (!shown) setNewFrom(null); }, [shown]);
  useEffect(() => { const el = scroller.current; if (el && stick.current && !older) el.scrollTop = el.scrollHeight; setOlder(false); }, [msgs, shown]);
  const loadEarlier = async () => { const el = scroller.current; const h = el?.scrollHeight || 0; setOlder(true); try { await earlier(); } catch (e) { toast(e.message, { kind: 'error' }); } requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - h; }); };
  const jump = (id) => { const el = document.getElementById(`tm-${id}`); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('tm-flash'); setTimeout(() => el.classList.remove('tm-flash'), 1600); } else toast('That message is older than what is shown here. Use Show earlier messages.', { kind: 'info' }); setSheet(false); };
  const names = (who?.people || []).map((p) => p.name.split(' ')[0]);
  return html`<div class=${'page tm-page' + (board ? ' with-board' : '')}>
    <section class="tm-main">
      <header class="tm-head">
        <div class="tm-title"><b>Team</b><span class="faint">${names.join(' and ') || 'Ryan and Ben'}</span>${unread ? html`<span class="badge coral">${unread} new</span>` : null}</div>
        <span class="grow" />
        <${Button} size="sm" kind="ghost" icon="pin" class="tm-board-btn" title="Pinned ideas, open hand-offs and decisions" onClick=${() => { if (innerWidth < 760) setSheet(!sheet); else toggleBoard(); }}>${board && innerWidth >= 760 ? 'Hide board' : 'Board'}</${Button}>
      </header>
      <div class="tm-scroll" ref=${scroller} onScroll=${(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        <div class="tm-list">
          ${failed ? html`<div class="tm-fail"><${Icon} name="info" size=${14} /> ${failed} <button class="tm-link" onClick=${reload}>Try again</button></div>` : null}
          ${msgs === null ? html`<div class="faint tm-loading">Loading the chat…</div>` : null}
          ${more ? html`<div class="tm-more"><button class="tm-link" onClick=${loadEarlier}>Show earlier messages</button></div>` : null}
          ${msgs && !msgs.length && !failed ? html`<div class="tm-empty"><div class="tm-empty-mark"><${Icon} name="user" size=${26} /></div><b>Just the two of you.</b><p>Bounce ideas, hand each other work, write down what you decided. Start a line with <code>idea:</code>, <code>handoff:</code> or <code>decided:</code>, or type <code>/remind tomorrow 9am call Stringer</code> to put a reminder that rings on the calendar.</p></div>` : null}
          ${(msgs || []).map((m, i) => html`${i === 0 || dayKey(m.at) !== dayKey(msgs[i - 1].at) ? html`<div class="tm-day"><span>${dayLabel(m.at)}</span></div>` : null}${m.id === newFrom ? html`<div class="tm-new"><span>New</span></div>` : null}<${Msg} key=${m.id} m=${m} me=${me} who=${who} all=${msgs} onJump=${jump} />`)}
        </div>
      </div>
      <${Composer} me=${me} who=${who} onSent=${() => { stick.current = true; setNewFrom(null); }} />
    </section>
    ${board ? html`<aside class="tm-board"><${Board} me=${me} who=${who} onJump=${jump} /></aside>` : null}
    ${sheet ? html`<div class="tm-sheet-back" onClick=${() => setSheet(false)}><aside class="tm-sheet" onClick=${(e) => e.stopPropagation()}><div class="row" style="padding:10px 14px"><b class="grow">Board</b><button class="tm-x" aria-label="Close" onClick=${() => setSheet(false)}>×</button></div><${Board} me=${me} who=${who} onJump=${jump} /></aside></div>` : null}
  </div>`;
}

/** One message bubble with its tools. */
function Msg({ m, me, who, all, onJump }) {
  const mine = m.from === me; const [cal, setCal] = useState(false);
  const name = nameFrom(who, null);
  const patch = (b, ok) => act(() => api.patch(`/api/team/messages/${m.id}`, b), ok ? { ok } : { sound: 'tap' });
  const del = async () => { if (await confirmDialog({ title: 'Delete this message?', text: 'It goes for both of you. This can\'t be undone.', confirm: 'Delete' })) act(() => api.del(`/api/team/messages/${m.id}`), { ok: 'Deleted' }); };
  const edit = async () => { const v = await promptDialog({ title: 'Edit message', value: m.text, confirm: 'Save', multiline: true }); if (v == null) return; if (!v.trim()) { toast('A message can\'t be empty. Use Delete instead.', { kind: 'warn' }); return; } if (v.trim() !== m.text) patch({ text: v }, 'Saved'); };
  const reply = () => window.dispatchEvent(new CustomEvent('eu:team-reply', { detail: m }));
  const setDue = async () => { const v = await promptDialog({ title: 'When is it due?', label: 'A date like 2027-01-08, or leave it empty for no date', value: m.due || tomorrow9().date, confirm: 'Save' }); if (v == null) return; const d = v.trim(); if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) { toast('Write the date like 2027-01-08.', { kind: 'warn' }); return; } patch({ due: d || null }, d ? `Due ${dueLabel(d)}` : 'No due date'); };
  const copy = () => { try { navigator.clipboard.writeText(m.text); toast('Copied', { kind: 'ok' }); } catch { toast('Could not copy here.', { kind: 'warn' }); } };
  const people = who?.people || [];
  const menu = (e) => openMenu(e, [
    { label: 'Reply', icon: 'messages', onClick: reply },
    { label: m.pinned ? 'Unpin from the board' : 'Pin to the board', icon: 'pin', onClick: () => patch({ pinned: !m.pinned }, m.pinned ? 'Unpinned' : 'Pinned to the board') },
    { label: 'Put on the calendar', icon: 'calendar', onClick: () => setCal(true) },
    m.kind === 'handoff' ? { label: m.done ? 'Mark not done' : 'Mark done', icon: 'check', onClick: () => patch({ done: !m.done }) } : null,
    m.kind === 'handoff' ? { label: m.due ? `Change the due date (${dueLabel(m.due)})` : 'Set a due date', icon: 'calendar', onClick: setDue } : null,
    ...(m.kind === 'handoff' ? people.filter((p) => p.id !== m.assignee).map((p) => ({ label: `Hand it to ${p.id === me ? 'me' : p.name.split(' ')[0]}`, icon: 'user', onClick: () => patch({ assignee: p.id }, `Now for ${p.id === me ? 'you' : p.name.split(' ')[0]}`) })) : []),
    m.kind === 'message' ? { label: 'Make it a hand-off', icon: 'check', onClick: () => patch({ kind: 'handoff' }, 'Now a hand-off') } : null,
    { label: 'Copy the text', icon: 'edit', onClick: copy },
    mine ? 'sep' : null, mine ? { label: 'Edit', icon: 'edit', onClick: edit } : null, mine ? { label: 'Delete', icon: 'trash', danger: true, onClick: del } : null,
  ]);
  const quoted = m.replyTo ? (all || []).find((x) => x.id === m.replyTo) : null;
  if (m.kind === 'system') return html`<div class="tm-sys" id=${`tm-${m.id}`}><${Icon} name="info" size=${13} /><span>${rich(m.text)}</span><span class="faint">${fmtTime(m.at)}</span></div>`;
  return html`<div class=${'tm-msg' + (mine ? ' mine' : '') + (m.kind !== 'message' ? ` k-${m.kind}` : '') + (m.done ? ' done' : '')} id=${`tm-${m.id}`} onContextMenu=${menu}>
    ${!mine ? html`<${Avatar} name=${m.fromName || m.from} size="sm" />` : null}
    <div class="tm-col">
      <div class="tm-meta"><b>${mine ? 'You' : m.fromName || name(m.from)}</b><span>${fmtTime(m.at)}</span>${m.via === 'claude' ? html`<span class="tm-via" title="Claude wrote this for them">via Claude</span>` : null}${m.editedAt ? html`<span>edited</span>` : null}${m.kind !== 'message' ? html`<span class=${'tm-kind ' + m.kind}>${KIND_LABEL[m.kind]}</span>` : null}${m.pinned ? html`<span class="tm-pinned" title="On the board"><${Icon} name="pin" size=${11} /></span>` : null}</div>
      <div class="tm-bubble">
        ${m.replyTo ? html`<button class="tm-quote" onClick=${() => quoted && onJump(quoted.id)} title=${quoted ? 'Show that message' : ''}>${quoted ? html`<b>${quoted.from === me ? 'You' : quoted.fromName || name(quoted.from)}</b> ${firstLine(quoted.text, 140)}` : html`<i>An earlier message</i>`}</button>` : null}
        ${m.kind === 'handoff' ? html`<label class="tm-handoff"><input type="checkbox" checked=${!!m.done} onChange=${(e) => patch({ done: e.target.checked }, e.target.checked ? 'Done' : 'Not done yet')} title=${m.done ? 'Mark not done' : 'Mark done'} /><span class="tm-text">${rich(m.text)}</span></label>` : html`<div class="tm-text">${rich(m.text)}</div>`}
        ${m.kind === 'handoff' ? html`<div class="tm-sub">For <b>${m.assignee === me ? 'you' : name(m.assignee)}</b>${m.due ? html` · <span class=${overdue(m) ? 'tm-late' : ''}>${overdue(m) ? 'was due' : 'due'} ${dueLabel(m.due)}</span>` : null}${m.done ? html` · done by ${m.doneBy === me ? 'you' : name(m.doneBy)}` : null}</div>` : null}
        ${m.eventId ? html`<button class="tm-link" onClick=${() => navigate(m.due ? `/calendar?day=${m.due}&event=${m.eventId}` : '/calendar')}><${Icon} name="calendar" size=${12} /> On the calendar${m.due ? ` · ${dueLabel(m.due)}` : ''}</button>` : null}
      </div>
      <div class="tm-foot">
        ${Object.entries(m.reactions || {}).filter(([, ids]) => ids.length).map(([e, ids]) => html`<button class=${'tm-react' + (ids.includes(me) ? ' on' : '')} title=${ids.map((id) => (id === me ? 'You' : name(id))).join(', ')} onClick=${() => patch({ react: e })}>${e} ${ids.length}</button>`)}
        <span class="tm-tools">${REACTS.map((e) => html`<button class="tm-react ghost" title=${`React ${e}`} aria-label=${`React ${e}`} onClick=${() => patch({ react: e })}>${e}</button>`)}<button class="tm-react ghost" title="Reply" aria-label="Reply" onClick=${reply}><${Icon} name="messages" size=${13} /></button><button class="tm-react ghost" title="More" aria-label="More" onClick=${menu}><${Icon} name="more" size=${13} /></button></span>
      </div>
    </div>
    ${cal ? html`<${CalendarPop} m=${m} who=${who} me=${me} onClose=${() => setCal(false)} />` : null}
  </div>`;
}

/** Date + time popover: "Put on the calendar", as an event or a reminder that rings at the time. */
function CalendarPop({ m, who, me, onClose }) {
  const d = tomorrow9(); const [f, setF] = useState({ date: m.due || d.date, time: d.time, title: firstLine(m.text), reminder: m.kind === 'handoff', for: 'all' });
  const [busy, setBusy] = useState(false);
  const people = who?.people || [];
  const save = async () => {
    if (!f.date) { toast('Pick a date.', { kind: 'warn' }); return; }
    setBusy(true);
    const r = await act(() => api.post(`/api/team/messages/${m.id}/calendar`, { ...f, for: f.for === 'all' ? null : [f.for] }), { ok: f.reminder ? 'Reminder set' : 'On the calendar' });
    setBusy(false); if (r) onClose();
  };
  return html`<${Modal} title="Put on the calendar" icon="calendar" onClose=${onClose} footer=${html`<${Button} kind="ghost" onClick=${onClose}>Cancel</${Button}><${Button} kind="primary" busy=${busy} onClick=${save}>Add</${Button}>`}>
    <div class="form-grid">
      <${Field} label="What" id="tc-t"><input id="tc-t" class="input" value=${f.title} onInput=${(e) => setF({ ...f, title: e.target.value })} /></${Field}>
      <${Field} label="Date" id="tc-d"><input id="tc-d" class="input" type="date" value=${f.date} onInput=${(e) => setF({ ...f, date: e.target.value })} /></${Field}>
      <${Field} label="Time" id="tc-h"><input id="tc-h" class="input" type="time" value=${f.time} onInput=${(e) => setF({ ...f, time: e.target.value })} /></${Field}>
      <${Field} label="It rings for" id="tc-w"><select id="tc-w" class="input" value=${f.for} onChange=${(e) => setF({ ...f, for: e.target.value })}><option value="all">Both of you</option>${people.map((p) => html`<option value=${p.id}>${p.id === me ? 'Just me' : `Just ${p.name.split(' ')[0]}`}</option>`)}</select></${Field}>
    </div>
    <label class="row" style="gap:8px;margin-top:10px;cursor:pointer"><input type="checkbox" checked=${f.reminder} onChange=${(e) => setF({ ...f, reminder: e.target.checked })} /><span>A reminder (a to-do that rings at that time)</span></label>
    <div class="faint" style="font-size:var(--fs-xs);margin-top:6px">${f.reminder ? 'It rings at that time until someone clicks it.' : f.time ? 'It rings 15 minutes before, like any timed event.' : 'With no time it goes on the calendar as an all-day event.'}</div>
  </${Modal}>`;
}

/** The box: Enter sends, Shift+Enter a new line, @ suggests a founder, prefixes pick the kind, Reply shows above it. */
function Composer({ me, who, onSent, compact }) {
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [sug, setSug] = useState(null); const [replyTo, setReplyTo] = useState(null); const box = useRef(null);
  const people = (who?.people || []).filter((p) => p.id !== me);
  useEffect(() => {
    if (compact) return undefined;
    const on = (e) => { setReplyTo(e.detail || null); setTimeout(() => box.current?.focus(), 0); };
    window.addEventListener('eu:team-reply', on); return () => window.removeEventListener('eu:team-reply', on);
  }, [compact]);
  const kind = /^idea:/i.test(text) ? 'idea' : /^(handoff|hand-off|todo|to-do):/i.test(text) || /^@\w+\s+(do|can you|could you|please|handle|take)\b/i.test(text) ? 'handoff' : /^(decided|decision):/i.test(text) ? 'decision' : isRemind(text, who?.people || []) ? 'remind' : null;
  const resize = () => { const t = box.current; if (t) { t.style.height = 'auto'; t.style.height = Math.min(160, t.scrollHeight) + 'px'; } };
  const send = () => {
    const t = text.trim(); if (!t || busy) return; setBusy(true);
    api.post('/api/team/messages', { text: t, replyTo: replyTo?.id || null })
      .then(() => { setText(''); setReplyTo(null); setSug(null); requestAnimationFrame(resize); onSent?.(); })
      .catch((e) => toast(e.message || 'That did not send. Check the engine is running and try again.', { kind: 'error' }))
      .finally(() => { setBusy(false); box.current?.focus(); });
  };
  const onInput = (e) => { const v = e.target.value; setText(v); const m = /(?:^|\s)@(\w*)$/.exec(v.slice(0, e.target.selectionStart)); setSug(m ? people.filter((p) => p.name.toLowerCase().startsWith(m[1].toLowerCase()) || p.id.startsWith(m[1].toLowerCase())) : null); resize(); };
  const pick = (p) => { const t = box.current; const at = t ? t.selectionStart : text.length; const head = text.slice(0, at).replace(/@(\w*)$/, `@${p.name.split(' ')[0].toLowerCase()} `); setText(head + text.slice(at)); setSug(null); setTimeout(() => { if (t) { t.focus(); t.selectionStart = t.selectionEnd = head.length; } }, 0); };
  const onKey = (e) => { if (sug && sug.length && (e.key === 'Tab' || e.key === 'Enter')) { e.preventDefault(); pick(sug[0]); return; } if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } if (e.key === 'Escape') { if (sug) setSug(null); else if (replyTo) setReplyTo(null); } };
  const chip = (t, label) => html`<button class="tm-chip" onClick=${() => { setText(t); setTimeout(() => { const b = box.current; if (b) { b.focus(); b.selectionStart = b.selectionEnd = t.length; } }, 0); }}>${label || t.replace(/:\s*$/, '')}</button>`;
  const placeholder = compact ? `Message ${people.map((p) => p.name.split(' ')[0]).join(' and ') || 'the team'}…` : innerWidth < 560 ? 'Write to the team…' : 'Write to the team… (idea:, handoff:, decided:, /remind …)';
  return html`<footer class=${'tm-input' + (compact ? ' compact' : '')} data-hal-avoid=${compact ? undefined : ''}>
    ${sug && sug.length ? html`<div class="tm-sug">${sug.map((p) => html`<button onClick=${() => pick(p)}><${Avatar} name=${p.name} size="sm" />${p.name}</button>`)}</div>` : null}
    ${replyTo ? html`<div class="tm-replying"><${Icon} name="messages" size=${13} /><span class="grow">Replying to <b>${replyTo.from === me ? 'yourself' : replyTo.fromName?.split(' ')[0] || 'them'}</b>: ${firstLine(replyTo.text, 100)}</span><button class="tm-x sm" aria-label="Stop replying" title="Stop replying (Esc)" onClick=${() => setReplyTo(null)}>×</button></div>` : null}
    <div class="tm-row">
      <textarea id=${compact ? 'tm-box-mini' : 'tm-box'} ref=${box} class="tm-box" rows="1" maxlength="4000" placeholder=${placeholder} aria-label="Message" value=${text} onInput=${onInput} onKeyDown=${onKey} />
      <${Button} kind="primary" icon="send" busy=${busy} disabled=${!text.trim()} onClick=${send}>${kind === 'remind' ? 'Remind' : 'Send'}</${Button}>
    </div>
    ${!compact ? html`<div class="tm-hints">${kind ? html`<span class=${'tm-kind ' + (kind === 'remind' ? 'decision' : kind)}>${kind === 'remind' ? 'A reminder that rings, on the calendar' : kind === 'idea' ? 'Idea: pinned to the board' : kind === 'handoff' ? 'Hand-off: with a done box (add "by friday" for a due date)' : 'Decision: kept on the board'}</span>` : html`${chip('idea: ')}${chip('handoff: ')}${chip('decided: ')}${chip('/remind tomorrow 9am ', '/remind')}`}<span class="grow" /><span class="faint tm-keys">Enter sends · Shift+Enter new line · @ mentions</span></div>` : null}
  </footer>`;
}

/** Pinned ideas, open hand-offs and decisions. */
function Board({ me, who, onJump }) {
  const { data: b, reload, error } = useApi('/api/team/board', ['team']);
  const patch = (m, body, ok) => act(() => api.patch(`/api/team/messages/${m.id}`, body), ok ? { ok } : { sound: 'tap' }).then(reload);
  const name = nameFrom(who, me);
  const item = (m, sub) => html`<button class="tm-bitem" onClick=${() => onJump(m.id)}><div class="tm-btext">${firstLine(m.text, 110)}</div><div class="faint">${sub}</div></button>`;
  const due = (m) => (m.due ? html` · <span class=${overdue(m) ? 'tm-late' : ''}>${overdue(m) ? 'was due' : 'due'} ${dueLabel(m.due)}</span>` : '');
  const mine = (b?.handoffs || []).filter((m) => m.assignee === me); const theirs = (b?.handoffs || []).filter((m) => m.assignee !== me);
  if (error && !b) return html`<div class="tm-boardin"><div class="faint tm-none">The board could not be loaded. <button class="tm-link" onClick=${reload}>Try again</button></div></div>`;
  return html`<div class="tm-boardin">
    <div class="tm-bsec"><div class="eyebrow">Pinned <span class="faint">${(b?.ideas || []).length}</span></div>${(b?.ideas || []).length ? b.ideas.map((m) => html`<div class="tm-brow" key=${m.id}>${item(m, html`${name(m.from) === 'you' ? 'You' : name(m.from)} · ${ago(m.at)}`)}<button class="tm-react ghost" title="Unpin" aria-label="Unpin" onClick=${() => patch(m, { pinned: false }, 'Unpinned')}>×</button></div>`) : html`<div class="faint tm-none">Start a message with <code>idea:</code>, or pin any message, and it lands here.</div>`}</div>
    <div class="tm-bsec"><div class="eyebrow">Hand-offs for you <span class="faint">${mine.length}</span></div>${mine.length ? mine.map((m) => html`<div class="tm-brow" key=${m.id}><input type="checkbox" checked=${false} onChange=${() => patch(m, { done: true }, 'Done')} title="Mark done" aria-label="Mark done" />${item(m, html`from ${name(m.from)}${due(m)}`)}</div>`) : html`<div class="faint tm-none">Nothing waiting on you.</div>`}</div>
    <div class="tm-bsec"><div class="eyebrow">Hand-offs for ${(who?.people || []).filter((p) => p.id !== me).map((p) => p.name.split(' ')[0]).join(' and ') || 'them'} <span class="faint">${theirs.length}</span></div>${theirs.length ? theirs.map((m) => html`<div class="tm-brow" key=${m.id}>${item(m, html`for ${name(m.assignee)}${due(m)}`)}</div>`) : html`<div class="faint tm-none">Type <code>handoff: …</code> or <code>@${(who?.people || []).find((p) => p.id !== me)?.name?.split(' ')[0]?.toLowerCase() || 'ben'} do …</code></div>`}</div>
    <div class="tm-bsec"><div class="eyebrow">Decisions <span class="faint">${(b?.decisions || []).length}</span></div>${(b?.decisions || []).length ? b.decisions.map((m) => html`<div class="tm-brow" key=${m.id}>${item(m, html`${name(m.from) === 'you' ? 'You' : name(m.from)} · ${ago(m.at)}`)}</div>`) : html`<div class="faint tm-none">Start with <code>decided:</code> to keep one.</div>`}</div>
    ${(b?.done || []).length ? html`<div class="tm-bsec"><div class="eyebrow">Recently done</div>${b.done.slice(0, 5).map((m) => html`<div class="tm-brow done" key=${m.id}><input type="checkbox" checked=${true} onChange=${() => patch(m, { done: false }, 'Back on the list')} title="Mark not done" aria-label="Mark not done" />${item(m, html`done by ${name(m.doneBy)}`)}</div>`)}</div>` : null}
  </div>`;
}

/** For the Home page: the last few messages and a box. */
export function TeamWidget() {
  const boot = useStore((s) => s.boot); const me = boot?.user?.id;
  const { msgs, who } = useTeam();
  const last = (msgs || []).slice(-6);
  return html`<div class="tm-widget">
    <div class="tm-wlist">${last.length ? last.map((m) => html`<button class=${'tm-wrow' + (m.from === me ? ' mine' : '')} key=${m.id} onClick=${() => navigate('/team')} title="Open the Team chat"><${Avatar} name=${m.fromName || m.from} size="sm" /><div class="grow" style="min-width:0"><div class="tm-meta"><b>${m.from === me ? 'You' : m.fromName?.split(' ')[0]}</b><span>${ago(m.at)}</span>${m.kind !== 'message' ? html`<span class=${'tm-kind ' + m.kind}>${KIND_LABEL[m.kind]}</span>` : null}</div><div class="tm-wtext">${firstLine(m.text, 160)}</div></div></button>`) : html`<div class="faint" style="padding:8px 0">${msgs === null ? 'Loading…' : 'Nothing yet. Say hi.'}</div>`}</div>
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
