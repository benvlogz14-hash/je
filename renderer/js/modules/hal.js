// HAL: the assistant in the bottom-right corner of every page (server/hal). Type or talk to him; he knows which page
// and which clip you're on ("re-edit this video..."), runs the app for you, looks things up on the web, and anything
// that sends, posts or approves waits for your click (Approvals, or the Confirm button on his reply).
import { html, useState, useEffect, useRef, useApi, useRoute, navigate, Button, Seg, act, toast } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { play } from '../lib/sound.js';
import { openArcade, halMood, moodWord } from './arcade.js';
import { VoiceMode, sayAloud, shush } from './halvoice.js';

const PREF = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const SAVE = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } };

/** Text with links you can click (URLs HAL puts on their own line). */
function Rich({ text }) {
  const parts = String(text || '').split(/(https?:\/\/[^\s)>\]]+)/g);
  return html`<span>${parts.map((p, i) => (i % 2 ? html`<a href=${p} target="_blank" rel="noreferrer" class="hal-link">${p.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60)}${p.length > 70 ? '…' : ''}</a>` : p))}</span>`;
}

/** "Good morning" / "Good afternoon" / "Good evening" by the PC's clock. */
const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
// Things to try on an empty chat (the ones ending in ... are put in the box to finish).
const TRY = ["What's today?", 'Who owes us?', 'Go to Finance', 'Remind me tomorrow at 9 to ...', 'Tell Ben ...', 'Note: ...', 'Sticky: ...', "Let's play pong"];

/** Read a reply out loud (Windows' own voices), without the links. */
function speak(text, who = 'hal') { sayAloud(text, { who }); }

/** What HAL can see of the page you're on: the open clip (Production / Approvals) or prospect. */
function useContext() {
  const route = useRoute();
  const clipId = route?.query?.clip || null;
  const { data: clip } = useApi(clipId ? `/api/clips/${clipId}` : null, []);
  return { context: { route: route?.path || '', clipId, prospectId: route?.query?.prospect || null }, label: clip ? `Clip #${clip.ref}: ${clip.title}` : null };
}

export function HalDock() {
  const [open, setOpen] = useState(() => PREF('eu.halOpen', false));
  // The button can be dragged anywhere (some pages have their own buttons in the corner); it remembers the spot.
  const [pos, setPos] = useState(() => PREF('eu.halPos', { right: 18, bottom: 92 }));
  const drag = useRef(null);
  // Pages can mark controls HAL must never cover (data-hal-avoid: Quick cut's trim bar, where the end handle sat under
  // this button). While one is showing under the button, it's lifted just above it; it goes back when that page closes.
  const [lift, setLift] = useState(0);
  useEffect(() => {
    const chk = () => {
      const W = window.innerWidth, H = window.innerHeight, sz = 46; const f = { l: W - pos.right - sz, r: W - pos.right, t: H - pos.bottom - sz, b: H - pos.bottom };
      let need = 0;
      for (const el of document.querySelectorAll('.screen.on [data-hal-avoid]')) { const r = el.getBoundingClientRect(); if (r.width && r.height && r.left < f.r && r.right > f.l && r.top < f.b + 4 && r.bottom > f.t - 4) need = Math.max(need, H - r.top + 10 - pos.bottom); }
      setLift((x) => (x === need ? x : need));
    };
    chk(); const t = setInterval(chk, 600); window.addEventListener('resize', chk);
    return () => { clearInterval(t); window.removeEventListener('resize', chk); };
  }, [pos.right, pos.bottom]);
  const down = (e) => { drag.current = { x: e.clientX, y: e.clientY, right: pos.right, bottom: pos.bottom, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); };
  const move = (e) => {
    const d = drag.current; if (!d) return; const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 5) return; d.moved = true;
    setPos({ right: Math.max(6, Math.min(window.innerWidth - 56, d.right - dx)), bottom: Math.max(28, Math.min(window.innerHeight - 60, d.bottom - dy)) });
  };
  const up = () => { const d = drag.current; drag.current = null; if (d?.moved) SAVE('eu.halPos', pos); else toggle(); };
  const [voice, setVoice] = useState(() => PREF('eu.halSpeak', false));
  const [notes, setNotes] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [rec, setRec] = useState(null);
  const [talk, setTalk] = useState(false);
  const [toClaude, setToClaude] = useState(() => PREF('eu.halToClaude', false));
  // The voice card has the same HAL | Claude switch: keep the two in step.
  useEffect(() => { const f = (e) => setToClaude(!!e.detail); window.addEventListener('eu:hal-claude', f); return () => window.removeEventListener('eu:hal-claude', f); }, []);
  const { data: history, reload, setData } = useApi('/api/hal/history', ['hal']);
  const { data: status, reload: reStatus } = useApi(open ? '/api/hal/status' : null, []);
  const { data: watch, reload: reWatch } = useApi(open ? '/api/hal/watch' : null, ['hal']);
  const { context, label } = useContext();
  const list = useRef(null); const input = useRef(null);
  const toggle = (v = !open) => { setOpen(v); SAVE('eu.halOpen', v); if (v) { play('open'); setTimeout(() => input.current?.focus(), 60); } };
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; }, [history?.length, open, busy]);
  // The chat box changes size after it opens (the "brain isn't running" note, the clip line): stay on the newest
  // message unless you've scrolled up to read.
  useEffect(() => {
    const el = list.current; if (!el || !window.ResizeObserver) return undefined;
    let atEnd = true; const onScroll = () => { atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40; };
    const ro = new ResizeObserver(() => { if (atEnd) el.scrollTop = el.scrollHeight; });
    el.addEventListener('scroll', onScroll); ro.observe(el);
    return () => { el.removeEventListener('scroll', onScroll); ro.disconnect(); };
  }, [open]);
  useEffect(() => { const k = (e) => { if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'h') { e.preventDefault(); toggle(); } if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === 'Space' || e.key === ' ')) { e.preventDefault(); setTalk((v) => !v); } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [open]);
  // Read Claude's answers out loud too when read-aloud is on (they arrive later than HAL's).
  const heardRef = useRef(null);
  useEffect(() => { const last = (history || [])[history?.length - 1]; if (!last) return; if (heardRef.current && last.id !== heardRef.current && last.who === 'claude' && voice && !talk) speak(last.text, 'claude'); heardRef.current = last.id; }, [history?.length]);

  const send = async (msg = text) => {
    const t = String(msg || '').trim(); if (!t || busy) return;
    setText(''); setBusy(true); setNotes(false);
    setData([...(history || []), { id: `tmp${Date.now()}`, who: 'you', text: t }]);
    try {
      const r = await api.post('/api/hal/chat', { text: t, context: { ...context, mood: halMood(), toClaude } });
      if (voice && r.text) speak(r.text);
      if (r.navigate) navigate(r.navigate);
      if (r.arcade) openArcade(r.arcade);
      play('receive');
    } catch (e) { toast(e.message, { kind: 'warn' }); }
    setBusy(false); reload();
  };
  const ok = async (m) => {
    try { const r = await api.post('/api/hal/confirm', { id: m.confirm.id }); if (voice && r.text) speak(r.text); if (r.navigate) navigate(r.navigate); play('success'); } catch (e) { toast(e.message, { kind: 'warn' }); }
    reload();
  };
  const setWatch = (on) => act(() => api.post('/api/hal/watch', { on }), { ok: on ? `HAL reads the web every ${watch?.everyMin || 60} min while the app is open` : 'HAL stopped watching the web', sound: 'tap' }).then(reWatch);
  const setBrain = (b) => act(() => api.post('/api/hal/brain', { brain: b }), { ok: b === 'grok' ? 'HAL is using Grok' : 'HAL is using the local brain on this PC', sound: 'tap' }).then(reStatus);

  // Talk to HAL: the mic opens voice mode (record, he answers out loud, back and forth).
  const mic = () => setTalk(true);
  const offline = status && ((status.brain === 'local' && !status.local) || (status.brain === 'grok' && !status.grok));
  return html`
    <button type="button" class=${'hal-fab' + (open ? ' on' : '') + (busy ? ' busy' : '')} style=${{ right: `${pos.right}px`, bottom: `${pos.bottom + lift}px` }} title="HAL (Ctrl+Shift+H). Drag to move." aria-label="Open HAL" onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onKeyDown=${(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}><span class="hal-eye" /></button>
    <button type="button" class=${'hal-rec' + (talk ? ' on' : '')} style=${{ right: `${pos.right + 52}px`, bottom: `${pos.bottom + lift + 8}px` }} title="Talk to HAL out loud (Ctrl+Shift+Space)" aria-label="Talk to HAL" onClick=${() => setTalk(!talk)}><span /></button>
    ${talk ? html`<${VoiceMode} context=${context} onClose=${() => setTalk(false)} onSent=${reload} />` : null}
    ${open ? html`<section class="hal-panel" role="dialog" aria-label="HAL" style=${{ right: `${Math.min(pos.right, Math.max(6, window.innerWidth - 440))}px`, bottom: `${Math.min(pos.bottom + 54, Math.max(10, window.innerHeight - 640))}px` }}>
      <header class="hal-head"><span class="hal-eye sm" /><b class="grow">HAL</b>
        <button type="button" class=${'hal-ico' + (notes ? ' on' : '')} title="HAL's notebook: what Euclidean has learned" onClick=${() => setNotes(!notes)}><${Icon} name="book" size=${15} /></button>
        <button type="button" class="hal-ico" title=${`Play a game with HAL (he's ${moodWord(halMood())})`} onClick=${() => openArcade()}><${Icon} name="gamepad" size=${15} /></button>
        <button type="button" class=${'hal-ico watch' + (watch?.on ? ' on' : '')} title=${watch?.on ? `Watching the web for news and leads every ${watch.everyMin} min${watch.grok ? ', live through your Grok login (JEV link)' : ''}${watch.last?.at ? `. Last look ${new Date(watch.last.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}. Click to stop.` : 'Not watching. Click and HAL reads the news and looks for leads through the day.'} onClick=${() => setWatch(!watch?.on)}><${Icon} name="globe" size=${15} /></button>
        <${Seg} value=${status?.brain || 'local'} onChange=${setBrain} options=${[{ value: 'local', label: 'Local' }, { value: 'grok', label: 'Grok' }]} />
        <button type="button" class=${'hal-ico claude-mode' + (toClaude ? ' on' : '')} title=${toClaude ? 'Claude mode: everything you type or say goes to Claude. Click to talk to HAL again.' : 'Claude mode: send everything to Claude (it answers here)'} onClick=${() => { const v = !toClaude; setToClaude(v); SAVE('eu.halToClaude', v); window.dispatchEvent(new CustomEvent('eu:hal-claude', { detail: v })); }}><${Icon} name="sparkle" size=${15} /></button>
        <button type="button" class=${'hal-ico' + (voice ? ' on' : '')} title=${voice ? 'Reading replies out loud' : 'Read replies out loud'} onClick=${() => { const v = !voice; setVoice(v); SAVE('eu.halSpeak', v); if (!v) shush(); }}><${Icon} name=${voice ? 'volume' : 'mute'} size=${15} /></button>
        <button type="button" class="hal-ico" title="Clear the conversation" onClick=${() => act(() => api.del('/api/hal/history'), { ok: 'Cleared', sound: 'tap' }).then(reload)}><${Icon} name="trash" size=${15} /></button>
        <button type="button" class="hal-ico" title="Close" onClick=${() => toggle(false)}><${Icon} name="x" size=${16} /></button></header>
      ${offline ? html`<div class="hal-note">${status.brain === 'local' ? "My local brain (Llama) isn't running. Open Ollama, or switch me to Grok." : 'Grok needs your xAI key in Settings → Connections, or switch me to Local.'}${status.any ? ' Until then I use whatever AI is connected.' : ' The instant things still work: pages, notes, reminders, Team messages and client money.'}</div>` : null}
      ${label ? html`<div class="hal-ctx"><${Icon} name="eye" size=${12} /> Looking at ${label}</div>` : null}
      ${notes ? html`<div class="hal-note" style="display:flex;gap:8px;align-items:center"><span class="grow">This is HAL's notebook, not the chat.</span><button type="button" class="btn sm" onClick=${() => setNotes(false)}>Back to chat</button></div><${Notebook} />` : null}
      <div class="hal-list" ref=${list} style=${notes ? { display: 'none' } : null}>
        ${!(history || []).length ? html`<div class="hal-empty"><span class="hal-eye lg" /><p>${greeting()}. Tell me what to do and I do it on the spot, or ask me anything. Some things I do instantly:</p>
          <div class="hal-try">${TRY.map((q) => html`<button type="button" class="chip" onClick=${() => (/\.\.\.$/.test(q) ? (setText(q.replace(/\.\.\.$/, '')), input.current?.focus()) : send(q))}>${q}</button>`)}</div>
          <p class="faint">I also read the web while the app is open, draft outreach (a person sends it), and hand jobs to the bots and Claude. Anything that sends, posts or approves waits for your Confirm.</p></div>` : null}
        ${(history || []).map((m) => html`<div key=${m.id} class=${'hal-msg ' + (m.who === 'hal' ? 'hal' : m.who === 'claude' ? 'hal claude' : m.who === 'bot' ? 'you bot' : 'you') + (m.watch ? ' watch' : '')}>
          ${m.who === 'bot' ? html`<div class="hal-who you">${m.bot} (bot)${m.toClaude ? ` · to Claude${m.answered ? '' : ' · waiting'}` : ''}</div>` : m.who === 'claude' ? html`<div class="hal-who">Claude${m.by === 'Claude (your login)' ? ' · your login' : ''}${m.forBot ? ` · to ${m.forBot}` : ''}${m.toHal ? ' · to HAL' : ''}</div>` : m.who === 'hal' && (m.forClaude || m.toClaudeDuo) ? html`<div class="hal-who">HAL · to Claude</div>` : m.toClaude ? html`<div class="hal-who you">to Claude${m.answered ? '' : ' · waiting'}</div>` : m.inClaudeApp ? html`<div class="hal-who you">You · in the Claude app</div>` : null}
          <div class="hal-bubble"><${Rich} text=${m.text} /></div>
          ${m.draft ? html`<div class="hal-draft"><pre>${m.draft}</pre><div class="row gap-s"><${Button} size="sm" kind="ghost" icon="paperclip" onClick=${() => { navigator.clipboard?.writeText(m.draft); toast('Copied', { kind: 'success' }); }}>Copy</${Button}>${m.gmail ? html`<${Button} size="sm" kind="ghost" icon="mail" onClick=${() => window.open(m.gmail, '_blank')}>Open in Gmail</${Button}>` : null}</div></div>` : null}
          ${m.confirm ? html`<div class="hal-confirm">${m.confirm.done ? html`<span class="faint">Done</span>` : html`<${Button} size="sm" kind="primary" icon="check" onClick=${() => ok(m)}>Confirm: ${m.confirm.label}</${Button}>`}</div>` : null}
          ${m.who === 'hal' && m.by ? html`<div class="hal-by">${m.by === 'watch' ? `from my watch · ${new Date(m.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : m.by === 'guide' ? 'outreach guide' : m.by === 'instant' ? 'instant' : /ollama/.test(m.by) ? 'local brain' : /xai/.test(m.by) ? 'Grok' : m.by.split(':')[0]}</div>` : null}
        </div>`)}
        ${busy ? html`<div class="hal-msg hal"><div class="hal-bubble hal-dots"><i /><i /><i /></div></div>` : null}
      </div>
      <div class="hal-chips">${[["What's today?", "what's today"], ['Who owes us?', 'who owes us'], ["What did you find?", 'what did you find'], ["What's in the news?", "what's in the news today"], ['Queue', '/queue']].map(([l, q]) => html`<button type="button" class="chip" onClick=${() => send(q)}>${l}</button>`)}<button type="button" class="chip" title="Start a message to Claude: it answers here" onClick=${() => { setText('@claude '); input.current?.focus(); }}>Ask Claude</button><button type="button" class="chip" title="HAL gives his take, Claude answers him, HAL closes" onClick=${() => { setText('Talk it over with Claude: '); input.current?.focus(); }}>HAL + Claude</button></div>
      <div class="hal-input">
        <textarea ref=${input} rows="1" placeholder=${toClaude ? 'Talking to Claude (sparkle button switches back to HAL)' : rec ? 'Listening… click the mic again when you are done' : label ? 'Tell HAL what to change in this clip, or ask anything' : 'Ask HAL anything, or tell him what to do'} value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button type="button" class=${'hal-ico mic' + (rec ? ' rec' : '')} title="Talk out loud (Ctrl+Shift+Space): he answers out loud and listens again" onClick=${mic}><${Icon} name="mic" size=${17} /></button>
        <button type="button" class="hal-ico send" title="Send (Enter)" disabled=${!text.trim() || busy} onClick=${() => send()}><${Icon} name="send" size=${16} /></button>
      </div>
    </section>` : null}`;
}

/** HAL's notebook: what Euclidean has learned (server/hal/memory.js), searchable; teach him something, pin or forget a note. */
const KIND = { fact: 'Fact', event: 'Happened', lesson: 'Lesson', news: 'News', lookup: 'Looked up', note: 'Note' };
function Notebook() {
  const [q, setQ] = useState(''); const [teach, setTeach] = useState('');
  const [debounced, setD] = useState('');
  useEffect(() => { const t = setTimeout(() => setD(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const { data, reload } = useApi(`/api/hal/memory?limit=150${debounced ? `&q=${encodeURIComponent(debounced)}` : ''}`, ['hal-memory']);
  const add = () => { const t = teach.trim(); if (!t) return; act(() => api.post('/api/hal/memory', { text: t, kind: 'note' }), { ok: 'HAL will remember that', sound: 'tap' }).then(() => { setTeach(''); reload(); }); };
  const pin = (n) => act(() => api.patch(`/api/hal/memory/${n.id}`, { pinned: !n.pinned }), { sound: 'tap' }).then(reload);
  const forget = (n) => act(() => api.del(`/api/hal/memory/${n.id}`), { ok: 'Forgotten', sound: 'tap' }).then(reload);
  const list = data || [];
  return html`<div class="hal-list hal-notes">
    <div class="hal-note" style="margin:0">Everything Euclidean learns lands here: leads and scouts, replies, ads, clip decisions, news, and what you or Claude tell it. HAL uses it when he answers.</div>
    <input class="input" placeholder="Search the notebook (a name, a topic)" value=${q} onInput=${(e) => setQ(e.target.value)} />
    <div class="row gap-s"><input class="input grow" placeholder="Teach HAL something" value=${teach} onInput=${(e) => setTeach(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter') add(); }} /><${Button} size="sm" kind="primary" disabled=${!teach.trim()} onClick=${add}>Remember</${Button}></div>
    ${!list.length ? html`<div class="faint" style="font-size:var(--fs-sm)">${debounced ? `Nothing about "${debounced}" yet.` : 'Empty so far. It fills as the app works.'}</div>` : null}
    ${list.map((n) => html`<div key=${n.id} class="hal-msg hal"><div class="hal-bubble" style="width:100%">
      <div class="row gap-s" style="font-size:var(--fs-xs);margin-bottom:3px"><span class="badge">${KIND[n.kind] || n.kind}</span><span class="faint grow">${new Date(n.at || n.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}${n.source ? ` · ${n.source}` : ''}</span>
        <button type="button" class=${'hal-ico' + (n.pinned ? ' on' : '')} title=${n.pinned ? 'Pinned: kept forever' : 'Pin: keep forever'} onClick=${() => pin(n)}><${Icon} name="pin" size=${12} /></button>
        <button type="button" class="hal-ico" title="Forget this" onClick=${() => forget(n)}><${Icon} name="x" size=${12} /></button></div>
      <div style="font-size:var(--fs-sm)">${n.text}${n.link ? html` <a href=${n.link} target="_blank" rel="noreferrer">source</a>` : null}</div></div></div>`)}
  </div>`;
}
