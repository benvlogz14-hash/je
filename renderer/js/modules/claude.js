// The Claude tab: talk to Claude straight from Euclidean. Claude Code runs on this PC with Euclidean's own tools
// attached (server/claude/terminal.js), so anything in the app can be done by just asking. Each chat remembers the whole
// conversation, replies stream in as they're written, and the same chat can be opened in a real terminal window.
import { html, useState, useEffect, useRef, useApi, useEvent, Button, Seg, act as act0, toast, confirmDialog, promptDialog, navigate } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { ago } from '../lib/format.js';

// act() shows the error and then re-throws; here the toast is enough, so a failure never becomes an unhandled page error.
const act = (fn, opts) => act0(fn, opts).catch(() => null);

const IDEAS = [
  'What needs my attention in Euclidean today?',
  "What's waiting in Approvals? Summarize each one.",
  'Make clips from the newest video for Stringer Media.',
  'Show me how this week went for each client: clips made, posted and their views.',
  'Draft this month\'s invoices and tell me what each one is for.',
  'Find 5 newly elected NY Democrats we haven\'t pitched and draft their emails.',
];

export function ClaudeTab() {
  const { data: status, reload: reloadStatus } = useApi('/api/claude/status', []);
  const { data: chats, reload: reloadChats } = useApi('/api/claude/chats', []);
  const [id, setId] = useState(() => { try { return localStorage.getItem('eu.claudeChat') || null; } catch { return null; } });
  const pick = (x) => { setId(x); try { localStorage.setItem('eu.claudeChat', x || ''); } catch { /* fine */ } };
  useEvent('claude', (e) => { if (e?.kind === 'chats' || e?.kind === 'busy') reloadChats(); if (e?.kind === 'busy' && !e.busy) reloadStatus(); }, []);
  const current = (chats || []).find((c) => c.id === id) || (chats || [])[0] || null;
  const newChat = () => act(() => api.post('/api/claude/chats', {})).then((c) => { if (c) { pick(c.id); reloadChats(); } });
  return html`<div class="page cl-page">
    <aside class="cl-side">
      <div class="cl-side-head"><b class="grow">Claude</b><${Button} size="sm" kind="primary" icon="plus" onClick=${newChat}>New chat</${Button}></div>
      <div class="cl-chats">
        ${(chats || []).map((c) => html`<button key=${c.id} class=${'cl-chat' + (current?.id === c.id ? ' on' : '')} onClick=${() => pick(c.id)}>
          <span class="cl-chat-t">${c.title}</span>
          <span class="cl-chat-m">${c.busy ? html`<span class="cl-dot" /> Working${c.queued ? ` · ${c.queued} waiting` : ''}` : ago(c.updatedAt)}${c.mode === 'full' ? ' · Full access' : ''}</span></button>`)}
        ${chats && !chats.length ? html`<div class="faint cl-none">No chats yet.</div>` : null}
      </div>
    </aside>
    <section class="cl-main">
      ${current ? html`<${Chat} key=${current.id} chat=${current} status=${status} reloadChats=${reloadChats} reloadStatus=${reloadStatus} onGone=${() => pick(null)} />`
        : html`<${Welcome} status=${status} onStart=${newChat} reload=${reloadStatus} />`}
    </section>
  </div>`;
}

// The sign-in window (a terminal with Claude Code in it). Says plainly when it couldn't open.
export const claudeSignIn = () => act0(() => api.post('/api/agentnet/claude/code/login'), { quiet: true, sound: 'tap' })
  .then((r) => { if (r?.ok === false) toast(r.error || "The sign-in window couldn't open.", { kind: 'error' }); else toast(r?.message || 'A sign-in window opened', { kind: 'ok' }); return r; })
  .catch((e) => toast(e.message, { kind: 'error' }));

/** Install / sign in, only when needed: shown over the chat so it's never off screen. */
export function SetupNote({ status, reload }) {
  const [busy, setBusy] = useState(false);
  if (!status) return null;
  const install = async () => {
    setBusy(true);
    const r = await act(() => api.post('/api/agentnet/claude/code/install'), { quiet: true });
    setBusy(false);
    if (!r) toast("Claude Code couldn't be installed. Check the internet connection and try again.", { kind: 'error' });
    else if (r.ok === false) toast(r.needsNode ? 'Claude Code needs Node.js first. Run "Start Euclidean.bat" once (it installs Node), then try again.' : r.error || 'The install failed.', { kind: 'error' });
    else toast(r.message || 'Claude Code installed. Now sign in.', { kind: 'ok' });
    reload();
  };
  const login = () => claudeSignIn().then(reload);
  if (!status.installed) return html`<div class="cl-setup"><div class="grow"><b>Set up Claude on this PC</b><div>One click installs Claude Code, which runs Claude here with your own Claude account (no API key). It takes a minute or two. Then you sign in once.</div></div><${Button} size="sm" kind="primary" busy=${busy} onClick=${install}>${busy ? 'Installing…' : 'Install Claude Code'}</${Button}></div>`;
  if (status.login === 'needed') return html`<div class="cl-setup"><div class="grow"><b>Sign in once</b><div>A window opens: type /login, press Enter and sign in with your Claude account, then close it and send your message again.</div></div><${Button} size="sm" kind="primary" onClick=${login}>Sign in to Claude Code</${Button}></div>`;
  return null;
}

function Welcome({ status, onStart, reload }) {
  return html`<div class="cl-welcome">
    <div class="cl-mark"><${Icon} name="sparkle" size=${28} /></div>
    <h1>Talk to Claude</h1>
    <p>Ask for anything in Euclidean in plain words. Claude can see your clients, footage, clips, Studio, ads, leads, drafts and numbers, and does the work for you. Anything that sends or posts waits for your yes.</p>
    <${SetupNote} status=${status} reload=${reload} />
    <${Button} kind=${status && !status.installed ? 'ghost' : 'primary'} icon="plus" onClick=${onStart}>Start a chat</${Button}>
  </div>`;
}

export function Chat({ chat, status, reloadChats, reloadStatus, onGone }) {
  const [msgs, setMsgs] = useState(null);
  const [live, setLive] = useState('');
  const [busy, setBusy] = useState(!!chat.busy);
  const [text, setText] = useState(() => { try { return sessionStorage.getItem(`eu.claudeDraft.${chat.id}`) || ''; } catch { return ''; } });
  const [files, setFiles] = useState([]); const [uploading, setUploading] = useState(false); const [drag, setDrag] = useState(false);
  const scroller = useRef(null); const box = useRef(null); const stick = useRef(true);
  const load = () => api.get(`/api/claude/chats/${chat.id}`).then((d) => { setMsgs(d.messages); setBusy(!!d.chat.busy); }).catch((e) => { if (e.status === 404) onGone(); });
  useEffect(() => { load(); }, [chat.id]);
  useEvent('claude', (e) => {
    if (!e || e.chatId !== chat.id) return;
    if (e.kind === 'live') setLive(e.text || '');
    if (e.kind === 'busy') { setBusy(!!e.busy); if (!e.busy) { setLive(''); load(); } }
    if (e.kind === 'message' && e.message) setMsgs((ms) => { const list = ms || []; const i = list.findIndex((m) => m.id === e.message.id); if (i < 0) return [...list, e.message]; const out = list.slice(); out[i] = { ...out[i], ...e.message }; return out; });
    if (e.kind === 'chats') load();
  }, [chat.id]);
  // Keep the newest message in view unless they scrolled up to read.
  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [msgs, live, busy, status?.installed, status?.login, chat.mode]);
  useEffect(() => { try { sessionStorage.setItem(`eu.claudeDraft.${chat.id}`, text); } catch { /* fine */ } const t = box.current; if (t) { t.style.height = 'auto'; t.style.height = Math.min(220, t.scrollHeight) + 'px'; } }, [text]);
  useEffect(() => { box.current?.focus(); }, [chat.id]);

  const send = (override) => {
    const body = (override ?? text).trim(); if (!body && !files.length) return;
    const att = files.map((f) => f.path); setText(''); setFiles([]); stick.current = true;
    api.post(`/api/claude/chats/${chat.id}/send`, { text: body, files: att }).then(() => { reloadChats(); }).catch((e) => { toast(e.message, { kind: 'error' }); setText(body); });
  };
  const stop = () => act(() => api.post(`/api/claude/chats/${chat.id}/stop`), { sound: 'tap' });
  const setMode = (mode) => act(() => api.patch(`/api/claude/chats/${chat.id}`, { mode }), { ok: mode === 'full' ? 'Full access on: Claude can run commands and edit files on this PC' : 'Euclidean only' }).then(reloadChats);
  const rename = async () => { const v = await promptDialog({ title: 'Rename chat', value: chat.title, confirm: 'Save' }); if (v) act(() => api.patch(`/api/claude/chats/${chat.id}`, { title: v })).then(reloadChats); };
  const remove = async () => { if (await confirmDialog({ title: 'Delete this chat?', text: 'The conversation is removed from Euclidean. Nothing Claude made is undone.', confirm: 'Delete' })) act(() => api.del(`/api/claude/chats/${chat.id}`), { ok: 'Deleted' }).then((r) => { if (r) { onGone(); reloadChats(); } }); };
  const terminal = () => act(() => api.post(`/api/claude/chats/${chat.id}/terminal`), { ok: (r) => (r?.resumed ? 'Opened in a terminal window, carrying on this chat' : 'Opened Claude in a terminal window') });
  // The desktop app picks the folder in a window; in a browser (or on the phone) it's typed.
  const folder = async () => {
    if (status?.desktop) return act(() => api.post('/api/claude/settings', { pickFolder: true }), { ok: 'Folder saved' }).then(reloadStatus);
    const v = await promptDialog({ title: 'Folder Claude works in', label: 'A folder on the PC Euclidean runs on. Claude saves what it makes there.', value: status?.folder || '', confirm: 'Use this folder' });
    if (v && v.trim()) act(() => api.post('/api/claude/settings', { folder: v.trim() }), { ok: 'Folder saved' }).then(reloadStatus);
  };
  const model = (m) => act(() => api.post('/api/claude/settings', { model: m }), { sound: 'tap', ok: m ? `${m[0].toUpperCase()}${m.slice(1)} answers from the next message` : 'The default model answers from the next message' }).then(reloadStatus);

  const attachPaths = (paths) => setFiles((f) => [...f, ...paths.filter(Boolean).map((p) => ({ path: p, name: fileName(p) }))].slice(0, 20));
  const attachFiles = async (list) => {
    const arr = [...(list || [])]; if (!arr.length) return;
    const local = arr.map((f) => window.euclidean?.pathForFile?.(f) || '').filter(Boolean);
    if (local.length === arr.length) return attachPaths(local);
    setUploading(true);
    try {
      for (const f of arr) {
        const res = await fetch(api.url('/api/claude/upload'), { method: 'POST', headers: { 'content-type': f.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name) }, body: f });
        const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || `Upload failed (${res.status})`);
        attachPaths([j.path]);
      }
    } catch (e) { toast(e.message, { kind: 'error' }); }
    setUploading(false);
  };
  const pickFiles = async () => {
    if (status?.desktop) { const r = await act(() => api.post('/api/system/pick', { multi: true })); if (r?.paths) attachPaths(r.paths); return; }
    const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true; inp.onchange = () => attachFiles(inp.files); inp.click();
  };
  const onKey = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } if (e.key === 'Escape' && busy) stop(); };
  const lastTool = [...(msgs || [])].reverse().find((m) => m.role === 'tool' && m.status === 'running');
  // Shown in the order things happened; messages still waiting their turn go under Claude's current answer.
  const key = (m) => String(m.sortAt || m.at || m.createdAt || '');
  const sorted = (msgs || []).map((m, i) => [m, i]).sort((a, b) => key(a[0]).localeCompare(key(b[0])) || a[1] - b[1]).map((x) => x[0]);
  const shown = sorted.filter((m) => !m.queued); const waiting = sorted.filter((m) => m.queued);

  return html`<div class=${'cl-chatwrap' + (drag ? ' drag' : '')}
      onDragOver=${(e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); setDrag(true); } }}
      onDragLeave=${(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrag(false); }}
      onDrop=${(e) => { e.preventDefault(); setDrag(false); attachFiles(e.dataTransfer?.files); }}>
    <header class="cl-head">
      <button class="cl-title" title="Rename" onClick=${rename}>${chat.title}</button>
      <${Seg} value=${chat.mode || 'app'} onChange=${setMode} options=${[{ value: 'app', label: 'Euclidean' }, { value: 'full', label: 'Full access' }]} />
      <select class="select sm cl-model" value=${status?.model || ''} onChange=${(e) => model(e.target.value)} aria-label="Model" title="Which Claude answers"><option value="">Default model</option><option value="opus">Opus</option><option value="sonnet">Sonnet</option><option value="haiku">Haiku (fastest)</option></select>
      <span class="grow" />
      <${Button} size="sm" kind="ghost" icon="monitor" title="Carry on this same chat in a terminal window" onClick=${terminal}>Terminal</${Button}>
      <${Button} size="sm" kind="ghost" icon="trash" title="Delete this chat" onClick=${remove} />
    </header>
    ${chat.mode === 'full' ? html`<div class="cl-mode-note"><${Icon} name="alert" size=${13} /> Full access: Claude can run commands and change files on this PC, working in <button class="linkish" title="Change the folder" onClick=${folder}>${status?.folder || 'your folder'}</button>.</div>` : null}
    <div class="cl-scroll" ref=${scroller} onScroll=${(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      <div class="cl-msgs">
        ${msgs && !msgs.length && !busy ? html`<div class="cl-ideas"><div class="faint">Try one of these, or ask anything:</div>${IDEAS.map((t) => html`<button class="cl-idea" onClick=${() => send(t)}>${t}</button>`)}</div>` : null}
        ${shown.map((m, i) => html`<${Msg} key=${m.id} m=${m} prev=${shown[i - 1]} />`)}
        ${busy ? html`<div class="cl-msg claude">${live ? html`<div class="cl-text">${md(live)}<span class="cl-caret" /></div>` : html`<div class="cl-working"><span class="cl-dot" /> ${lastTool ? lastTool.label : 'Thinking'}…</div>`}</div>` : null}
        ${waiting.map((m) => html`<${Msg} key=${m.id} m=${m} />`)}
      </div>
    </div>
    ${status && (!status.installed || status.login === 'needed') ? html`<div class="cl-setup-bar" data-hal-avoid><${SetupNote} status=${status} reload=${reloadStatus || (() => {})} /></div>` : null}
    <footer class="cl-input" data-hal-avoid>
      ${files.length ? html`<div class="cl-files">${files.map((f, i) => html`<span class="cl-file" title=${f.path}><${Icon} name="paperclip" size=${12} />${f.name}<button aria-label="Remove" onClick=${() => setFiles(files.filter((_, j) => j !== i))}>×</button></span>`)}</div>` : null}
      <div class="cl-row">
        <${Button} kind="ghost" icon="paperclip" title="Attach files (or drop them anywhere here)" busy=${uploading} onClick=${pickFiles} />
        <textarea ref=${box} id="cl-box" class="cl-box" rows="1" placeholder=${status && !status.installed ? 'Install Claude Code first (just above), then ask anything.' : busy ? 'Claude is working. Type the next message; it goes next.' : 'Ask Claude anything about Euclidean…'} value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${onKey} />
        ${busy ? html`<${Button} kind="ghost" icon="stop" title="Stop (Esc)" onClick=${stop}>Stop</${Button}>` : null}
        <${Button} kind="primary" icon="send" disabled=${!text.trim() && !files.length} onClick=${() => send()}>${busy ? 'Queue' : 'Send'}</${Button}>
      </div>
      <div class="cl-foot faint">Enter sends · Shift+Enter new line · ${chat.cost ? `about $${chat.cost.toFixed(2)} of your plan's usage so far` : 'uses your Claude plan'}</div>
    </footer>
  </div>`;
}

export function Msg({ m, prev }) {
  const [open, setOpen] = useState(false);
  if (m.role === 'you') return html`<div class="cl-msg you"><div class="cl-bubble">${m.text}${(m.files || []).length ? html`<div class="cl-att">${m.files.map((f) => html`<span class="cl-file" title=${f}><${Icon} name="paperclip" size=${12} />${fileName(f)}</span>`)}</div>` : null}${m.by && m.by !== 'you' && !/^(ryan|ben|owner|user)$/i.test(m.by) ? html`<div class="cl-by">from ${m.by}${m.context ? ", with HAL's recent chat" : ''}</div>` : null}${m.queued ? html`<div class="cl-by">Waiting · goes next <button class="linkish" onClick=${() => act(() => api.del(`/api/claude/messages/${m.id}`), { sound: 'tap' })}>cancel</button></div>` : null}${m.dropped ? html`<div class="cl-by cl-dropped">Not sent (Stop was pressed) · <button class="linkish" onClick=${() => act(() => api.post(`/api/claude/messages/${m.id}/resend`), { sound: 'tap' })}>Send again</button> · <button class="linkish" onClick=${() => act(() => api.del(`/api/claude/messages/${m.id}`), { sound: 'tap' })}>remove</button></div>` : null}</div></div>`;
  if (m.role === 'tool') return html`<div class=${'cl-step ' + (m.status || '')}><button class="cl-step-h" onClick=${() => setOpen(!open)}><span class="cl-step-i">${m.status === 'running' ? html`<span class="cl-dot" />` : m.status === 'error' ? '!' : m.status === 'stopped' ? '–' : '✓'}</span><span class="grow ellipsis">${m.label || m.name}</span><${Icon} name=${open ? 'chevronDown' : 'chevronRight'} size=${12} /></button>
    ${open ? html`<pre class="cl-step-b">${m.input ? `Asked: ${m.input}\n\n` : ''}${m.result || (m.status === 'running' ? 'Working…' : '(nothing came back)')}</pre>` : null}</div>`;
  if (m.role === 'error') return html`<div class="cl-msg note err">${m.text}${m.login ? html` <${Button} size="sm" kind="primary" onClick=${claudeSignIn}>Sign in to Claude Code</${Button}>` : null}</div>`;
  if (m.role === 'note') return html`<div class="cl-msg note">${m.text}</div>`;
  return html`<div class="cl-msg claude${prev?.role === 'claude' || prev?.role === 'tool' ? ' cont' : ''}"><div class="cl-text">${md(m.text)}</div></div>`;
}

// ------------------------------------------------------------------ a small, safe Markdown reader (no HTML from text)
export function md(src) {
  // Code blocks first (with their language shown and a Copy button), then everything else.
  const out = []; const rx = /```([\w+#.-]*)[^\n]*\n?([\s\S]*?)(?:```|$)/g; let last = 0; let m;
  const text = String(src || '');
  while ((m = rx.exec(text))) {
    if (m.index > last) out.push(blocks(text.slice(last, m.index)));
    const code = m[2].replace(/\n$/, ''); const lang = m[1];
    out.push(html`<div class="cl-codewrap"><div class="cl-code-h"><span>${lang || 'code'}</span><button type="button" class="cl-copy" title="Copy" onClick=${(e) => { navigator.clipboard?.writeText(code).then(() => toast('Copied', { kind: 'ok' })).catch(() => {}); e.stopPropagation(); }}>Copy</button></div><pre class="cl-code">${code}</pre></div>`);
    last = m.index + m[0].length;
    if (m[0].length === 0) rx.lastIndex++;
  }
  if (last < text.length) out.push(blocks(text.slice(last)));
  return out;
}
const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
function blocks(text) {
  const out = []; let list = null; let para = []; let table = null; let quote = [];
  const flushPara = () => { if (para.length) { out.push(html`<p>${inline(para.join('\n'))}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(list.ordered ? html`<ol start=${list.start}>${list.items.map((x) => html`<li>${inline(x)}</li>`)}</ol>` : html`<ul>${list.items.map((x) => html`<li>${inline(x)}</li>`)}</ul>`); list = null; } };
  const flushQuote = () => { if (quote.length) { out.push(html`<blockquote>${inline(quote.join('\n'))}</blockquote>`); quote = []; } };
  const flushTable = () => {
    if (!table) return;
    const rows = table.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r)).map(cells);
    const [head, ...body] = rows;
    out.push(html`<div class="cl-table"><table><thead><tr>${(head || []).map((c) => html`<th>${inline(c)}</th>`)}</tr></thead><tbody>${body.map((r) => html`<tr>${r.map((c) => html`<td>${inline(c)}</td>`)}</tr>`)}</tbody></table></div>`);
    table = null;
  };
  const flushAll = () => { flushPara(); flushList(); flushTable(); flushQuote(); };
  for (const line of text.split('\n')) {
    const h = /^(#{1,4})\s+(.*)/.exec(line); const li = /^\s*[-*•]\s+(.*)/.exec(line); const ol = /^\s*(\d+)[.)]\s+(.*)/.exec(line);
    if (/^\s*\|.*\|\s*$/.test(line)) { flushPara(); flushList(); flushQuote(); (table = table || []).push(line); continue; }
    if (table) flushTable();
    if (/^\s*>\s?/.test(line)) { flushPara(); flushList(); quote.push(line.replace(/^\s*>\s?/, '')); continue; }
    if (quote.length) flushQuote();
    if (h) { flushPara(); flushList(); out.push(html`<div class=${`cl-h cl-h${h[1].length}`}>${inline(h[2])}</div>`); }
    else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flushPara(); flushList(); out.push(html`<hr class="cl-hr" />`); }
    else if (li || ol) { flushPara(); const ordered = !!ol; if (!list || list.ordered !== ordered) { flushList(); list = { ordered, items: [], start: ol ? Number(ol[1]) : 1 }; } list.items.push(li ? li[1] : ol[2]); }
    else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line); }
  }
  flushAll();
  return out;
}
const fileName = (p) => String(p).split(/[\\/]/).pop().replace(/^\d{13}-/, '');
// Inside `code` a path may have spaces ("C:\Users\Ryan Rosario\Videos\clip.mp4"); in plain text it can't.
const FILE = /^(?:[A-Za-z]:\\[^"'<>|*?\n]+|~?\/(?:[\w .()'-]+\/)+[\w .()'-]+)\.\w{2,4}$/;
// Desktop app: shows the file in its folder. In a browser that can't be done, so the path is copied instead.
const reveal = (p) => api.post('/api/claude/reveal', { path: p }).then(() => toast('Opened its folder', { kind: 'ok' })).catch((e) => {
  if (e.status === 400) navigator.clipboard?.writeText(p).then(() => toast(`Copied the path. ${e.message}`, { kind: 'ok' })).catch(() => toast(e.message, { kind: 'error' }));
  else toast(e.message, { kind: 'error' });
});
function inline(s) {
  const out = []; const rx = /(`[^`]+`)|(\*\*[^*]+\*\*)|(https?:\/\/[^\s)<>\]]+)|([A-Za-z]:\\[^\s"'<>|*?]+\.\w{2,4}|\/(?:[\w.()-]+\/)+[\w.()-]+\.\w{2,4})|(\/[a-z]+(?:\?[\w=&%-]+)?)(?=[\s.,)]|$)/g; let last = 0; let m;
  while ((m = rx.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    if (m[1]) { const c = m[1].slice(1, -1); out.push(FILE.test(c) ? html`<code class="cl-path" title="Show in its folder" onClick=${() => reveal(c)}>${c}</code>` : html`<code>${c}</code>`); }
    else if (m[2]) out.push(html`<b>${inline(m[2].slice(2, -2))}</b>`);
    else if (m[3]) { const u = m[3].replace(/[.,]+$/, ''); out.push(html`<a href=${u} target="_blank" rel="noreferrer">${u}</a>`); if (u.length < m[3].length) out.push(m[3].slice(u.length)); }
    else if (m[4]) { const f = m[4]; out.push(html`<a href="#" class="cl-path" title="Show in its folder" onClick=${(e) => { e.preventDefault(); reveal(f); }}>${f}</a>`); }
    else if (m[5] && PAGES.has(m[5].split('?')[0])) { const to = m[5]; out.push(html`<a href="#" onClick=${(e) => { e.preventDefault(); navigate(to); }}>${to}</a>`); }
    else out.push(m[0]);
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
const PAGES = new Set(['/home', '/claude', '/command', '/team', '/notes', '/stickies', '/messages', '/production', '/approvals', '/studio', '/clients', '/calendar', '/politics', '/growth', '/clipper', '/seo', '/bots', '/data', '/bridge', '/notifications', '/automations', '/analytics', '/finance', '/system', '/settings']);
