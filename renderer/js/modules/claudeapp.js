// The Claude page: regular Claude, inside Euclidean (Ryan, Dec 28: "a page that's just like regular, completely regular
// Claude ... so I just never have to use the main app again"). Chats and projects on the left like the Claude app, one
// calm column for the conversation, and a composer with files, web search, "Think longer", the model and two switches:
// Euclidean's connector (on by default) and "Use this PC". It runs on Claude Code with the founders' Claude account
// (server/claude/terminal.js, mode 'plain'); chats in the older Euclidean / Full access modes open here too.
import { html, useState, useEffect, useRef, useMemo, useApi, useEvent, useStore, act as act0, toast, confirmDialog, promptDialog, openMenu } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { ago } from '../lib/format.js';
import { md, SetupNote, claudeSignIn } from './claude.js';

const act = (fn, opts) => act0(fn, opts).catch(() => null);
const ls = { get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* fine */ } } };
const IMG = /\.(png|jpe?g|gif|webp|bmp)$/i;
const fileName = (p) => String(p).split(/[\\/]/).pop().replace(/^\d{13}-/, '');
const fileUrl = (p) => api.url(`/api/claude/file?path=${encodeURIComponent(p)}`);
const MODELS = [['', 'Default'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']];
const hello = (name) => { const h = new Date().getHours(); const g = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; return name ? `${g}, ${name}` : g; };
const STARTERS = [
  { icon: 'edit', label: 'Write', text: 'Help me write ' },
  { icon: 'book', label: 'Learn', text: 'Explain to me how ' },
  { icon: 'type', label: 'Code', text: 'Write code that ' },
  { icon: 'globe', label: 'Search', text: 'Search the web and tell me ' },
  { icon: 'sparkle', label: 'Euclidean', text: 'In Euclidean, ' },
];

// Small drawn icons the shared set doesn't have.
const CopyIcon = () => html`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></svg>`;
const UpIcon = () => html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>`;
const Mark = ({ size = 22 }) => html`<svg class="ca-mark" width=${size} height=${size} viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2.5l1.6 6.2 5.6-3.2-3.2 5.6 6.2 1.6-6.2 1.6 3.2 5.6-5.6-3.2L12 21.5l-1.6-6.2-5.6 3.2 3.2-5.6-6.2-1.6 6.2-1.6-3.2-5.6 5.6 3.2z" /></svg>`;

export function ClaudePage() {
  const boot = useStore((s) => s.boot);
  const name = (boot?.user?.name || '').split(' ')[0];
  const { data: status, reload: reloadStatus } = useApi('/api/claude/status', []);
  const { data: allChats, reload: reloadChats } = useApi('/api/claude/chats', []);
  const { data: projects, reload: reloadProjects } = useApi('/api/claude/projects', []);
  const [view, setView] = useState(() => ls.get('eu.caView', { kind: 'new' })); // {kind:'new'|'chat'|'chats'|'projects'|'project', id}
  const [side, setSide] = useState(() => window.innerWidth >= 900 && ls.get('eu.caSide', true));
  // On a narrow window the chat list covers the page, so it closes once something is picked.
  const go = (v) => { setView(v); ls.set('eu.caView', v); if (window.innerWidth < 900) setSide(false); };
  useEvent('claude', (e) => {
    if (!e) return;
    if (e.kind === 'chats' || e.kind === 'busy') reloadChats();
    if (e.kind === 'projects') reloadProjects();
    if (e.kind === 'busy' && !e.busy) reloadStatus();
  }, []);
  // The Command center's own chat lives on its page.
  const chats = (allChats || []).filter((c) => !c.command);
  const current = view.kind === 'chat' ? chats.find((c) => c.id === view.id) : null;
  // A chat that was deleted (or a remembered one that's gone): back to a new chat. Only checked when the list itself
  // changes, so a chat just made isn't bounced before the list has caught up.
  useEffect(() => { if (view.kind === 'chat' && allChats && !current) go({ kind: 'new' }); }, [allChats]);
  const toggleSide = () => { setSide(!side); if (window.innerWidth >= 900) ls.set('eu.caSide', !side); };
  const ctx = { status, reloadStatus, chats, reloadChats, projects: projects || [], reloadProjects, go, name };
  const project = view.kind === 'project' ? (projects || []).find((p) => p.id === view.id) : current?.projectId ? (projects || []).find((p) => p.id === current.projectId) : null;

  return html`<div class=${'page ca' + (side ? '' : ' ca-noside')}>
    ${side ? html`<${Side} ...${ctx} view=${view} onHide=${toggleSide} />` : null}
    <main class="ca-main">
      ${!side ? html`<button type="button" class="ca-iconbtn ca-showside" title="Show chats" aria-label="Show chats" onClick=${toggleSide}><${Icon} name="sidebar" size=${17} /></button>` : null}
      ${view.kind === 'chats' ? html`<${AllChats} ...${ctx} />`
        : view.kind === 'projects' ? html`<${Projects} ...${ctx} />`
        : view.kind === 'project' && project ? html`<${ProjectView} ...${ctx} project=${project} />`
        : current ? html`<${Conversation} key=${current.id} ...${ctx} chat=${current} project=${project} />`
        : html`<${Landing} ...${ctx} projectId=${view.projectId || null} />`}
    </main>
  </div>`;
}

// ------------------------------------------------------------------ the left column
function Side({ chats, projects, view, go, onHide, reloadChats }) {
  const starred = chats.filter((c) => c.pinned);
  const recent = chats.filter((c) => !c.pinned).slice(0, 40);
  const Row = ({ c }) => html`<div class=${'ca-row' + (view.kind === 'chat' && view.id === c.id ? ' on' : '')} onContextMenu=${(e) => chatMenu(e, c, { go, reloadChats, projects, current: view.id })}>
    <button type="button" class="ca-row-b" onClick=${() => go({ kind: 'chat', id: c.id })} title=${c.title}>
      <span class="ca-row-t">${c.title}</span>
      ${c.busy ? html`<span class="ca-busy" title="Working" />` : null}
    </button>
    <button type="button" class="ca-row-more" aria-label="Chat options" title="Options" onClick=${(e) => chatMenu(e, c, { go, reloadChats, projects, current: view.id })}><${Icon} name="more" size=${15} /></button>
  </div>`;
  return html`<aside class="ca-side">
    <div class="ca-side-top">
      <span class="ca-brand"><${Mark} size=${18} /> Claude</span>
      <button type="button" class="ca-iconbtn" title="Hide chats" aria-label="Hide chats" onClick=${onHide}><${Icon} name="sidebar" size=${17} /></button>
    </div>
    <button type="button" class="ca-new" onClick=${() => go({ kind: 'new' })}><span class="ca-new-i"><${Icon} name="plus" size=${14} /></span>New chat</button>
    <nav class="ca-nav">
      <button type="button" class=${view.kind === 'chats' ? 'on' : ''} onClick=${() => go({ kind: 'chats' })}><${Icon} name="messages" size=${15} />Chats</button>
      <button type="button" class=${view.kind === 'projects' || view.kind === 'project' ? 'on' : ''} onClick=${() => go({ kind: 'projects' })}><${Icon} name="folder" size=${15} />Projects</button>
    </nav>
    <div class="ca-list">
      ${starred.length ? html`<div class="ca-lab">Starred</div>${starred.map((c) => html`<${Row} key=${c.id} c=${c} />`)}` : null}
      <div class="ca-lab">Recents</div>
      ${recent.map((c) => html`<${Row} key=${c.id} c=${c} />`)}
      ${!chats.length ? html`<div class="ca-none">Your chats show up here.</div>` : null}
      ${chats.length > recent.length + starred.length ? html`<button type="button" class="ca-all" onClick=${() => go({ kind: 'chats' })}>All chats</button>` : null}
    </div>
  </aside>`;
}

function chatMenu(e, c, { go, reloadChats, projects, current }) {
  e.preventDefault(); e.stopPropagation();
  const rename = async () => { const v = await promptDialog({ title: 'Rename chat', value: c.title, confirm: 'Save' }); if (v && v.trim()) act(() => api.patch(`/api/claude/chats/${c.id}`, { title: v.trim() })).then(reloadChats); };
  const del = async () => {
    if (!(await confirmDialog({ title: 'Delete this chat?', text: 'The conversation is removed for good. Nothing Claude made is undone.', confirm: 'Delete' }))) return;
    act(() => api.del(`/api/claude/chats/${c.id}`), { ok: 'Chat deleted' }).then(() => { reloadChats(); if (current === c.id) go({ kind: 'new' }); });
  };
  const move = (pid) => act(() => api.patch(`/api/claude/chats/${c.id}`, { projectId: pid }), { ok: pid ? 'Added to the project' : 'Taken out of the project' }).then(reloadChats);
  openMenu(e, [
    { label: c.pinned ? 'Unstar' : 'Star', icon: 'pin', onClick: () => act(() => api.patch(`/api/claude/chats/${c.id}`, { pinned: !c.pinned })).then(reloadChats) },
    { label: 'Rename', icon: 'edit', onClick: rename },
    ...projects.filter((p) => p.id !== c.projectId).slice(0, 8).map((p) => ({ label: `Add to ${p.name}`, icon: 'folder', onClick: () => move(p.id) })),
    ...(c.projectId ? [{ label: 'Take out of the project', icon: 'folder', onClick: () => move(null) }] : []),
    { label: 'Delete', icon: 'trash', danger: true, onClick: del },
  ]);
}

// ------------------------------------------------------------------ start a chat
function Landing({ status, reloadStatus, reloadChats, go, name, projects, projectId }) {
  const [opts, setOpts] = useState(() => ({ euclidean: true, pc: false, think: false, ...ls.get('eu.caOpts', {}), projectId }));
  useEffect(() => { setOpts((o) => ({ ...o, projectId })); }, [projectId]);
  const setOpt = (patch) => setOpts((o) => { const n = { ...o, ...patch }; const { projectId: _p, ...keep } = n; ls.set('eu.caOpts', keep); return n; });
  const comp = useRef(null);
  const start = async (text, files) => {
    const c = await act(() => api.post('/api/claude/chats', { mode: 'plain', euclidean: opts.euclidean, pc: opts.pc, think: opts.think, projectId: opts.projectId || null }));
    if (!c) return false;
    const r = await act(() => api.post(`/api/claude/chats/${c.id}/send`, { text, files }));
    if (!r) return false;
    reloadChats(); go({ kind: 'chat', id: c.id });
    return true;
  };
  const proj = projects.find((p) => p.id === opts.projectId);
  return html`<div class="ca-landing">
    <h1 class="ca-hello"><${Mark} size=${30} />${hello(name)}</h1>
    ${proj ? html`<div class="ca-inproj">In <b>${proj.name}</b> <button type="button" class="ca-link" onClick=${() => go({ kind: 'new' })}>Leave project</button></div>` : null}
    <${SetupNote} status=${status} reload=${reloadStatus} />
    <${Composer} fillRef=${comp} big status=${status} reloadStatus=${reloadStatus} opts=${opts} setOpt=${setOpt} projects=${projects} onSend=${start} placeholder="How can I help you today?" />
    <div class="ca-starters">
      ${STARTERS.map((s) => html`<button type="button" class="ca-starter" onClick=${() => comp.current?.fill(s.text)}><${Icon} name=${s.icon} size=${14} />${s.label}</button>`)}
    </div>
  </div>`;
}

// ------------------------------------------------------------------ the composer
// Shared by a new chat and an open one. opts: { euclidean, pc, think, projectId }; setOpt changes them.
function Composer({ big, status, reloadStatus, opts, setOpt, projects = [], onSend, onStop, busy, placeholder, mode, setMode, fillRef }) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState([]); // [{ path, name, preview }]
  const [up, setUp] = useState(false); const [drag, setDrag] = useState(false); const [sending, setSending] = useState(false);
  const box = useRef(null);
  if (fillRef) fillRef.current = { fill: (t) => { setText(t); setTimeout(() => { const b = box.current; if (b) { b.focus(); b.setSelectionRange(t.length, t.length); } }, 0); } };
  useEffect(() => { const t = box.current; if (t) { t.style.height = 'auto'; t.style.height = Math.min(big ? 320 : 260, t.scrollHeight) + 'px'; } }, [text]);
  useEffect(() => { box.current?.focus(); }, []);
  const addPaths = (list) => setFiles((f) => [...f, ...list].slice(0, 20));
  const upload = async (arr) => {
    arr = [...(arr || [])]; if (!arr.length) return;
    const local = arr.map((f) => window.euclidean?.pathForFile?.(f) || '');
    setUp(true);
    try {
      for (let i = 0; i < arr.length; i++) {
        const f = arr[i]; const preview = f.type?.startsWith('image/') ? URL.createObjectURL(f) : null;
        if (local[i]) { addPaths([{ path: local[i], name: f.name, preview }]); continue; }
        const res = await fetch(api.url('/api/claude/upload'), { method: 'POST', headers: { 'content-type': f.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name || 'pasted.png') }, body: f });
        const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || `Upload failed (${res.status})`);
        addPaths([{ path: j.path, name: f.name || j.name, preview }]);
      }
    } catch (e) { toast(e.message, { kind: 'error' }); }
    setUp(false);
  };
  const pick = async () => {
    if (status?.desktop) { const r = await act(() => api.post('/api/system/pick', { multi: true })); if (r?.paths) addPaths(r.paths.map((p) => ({ path: p, name: fileName(p) }))); return; }
    const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true; inp.onchange = () => upload(inp.files); inp.click();
  };
  const send = async () => {
    const body = text.trim(); if ((!body && !files.length) || up || sending) return;
    if (status && !status.installed) { toast('Install Claude Code first (the button above), then send.', { kind: 'error' }); return; }
    setSending(true);
    const keep = [text, files]; setText(''); setFiles([]);
    const ok = await onSend(body, keep[1].map((f) => f.path));
    setSending(false);
    if (ok === false) { setText(keep[0]); setFiles(keep[1]); }
  };
  const onKey = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } if (e.key === 'Escape' && busy && onStop) onStop(); };
  const onPaste = (e) => { const imgs = [...(e.clipboardData?.files || [])]; if (imgs.length) { e.preventDefault(); upload(imgs); } };
  const model = (m) => act(() => api.post('/api/claude/settings', { model: m }), { sound: 'tap' }).then(reloadStatus);
  const plus = (e) => {
    const items = [
      { label: 'Add files or photos', icon: 'paperclip', onClick: pick },
      { label: `${opts.euclidean !== false ? 'Turn off' : 'Turn on'} Euclidean connector`, icon: 'sparkle', onClick: () => setOpt({ euclidean: opts.euclidean === false }) },
      { label: `${opts.pc ? 'Stop using' : 'Use'} this PC (commands and files)`, icon: 'monitor', onClick: () => setOpt({ pc: !opts.pc }) },
    ];
    if (setMode && mode !== 'plain') items.push({ label: 'Make this a regular chat', icon: 'messages', onClick: () => setMode('plain') });
    if (!opts.chatOpen && projects.length) {
      items.push(...projects.filter((p) => p.id !== opts.projectId).slice(0, 6).map((p) => ({ label: `Use project: ${p.name}`, icon: 'folder', onClick: () => setOpt({ projectId: p.id }) })));
      if (opts.projectId) items.push({ label: 'No project', icon: 'folder', onClick: () => setOpt({ projectId: null }) });
    }
    openMenu(e, items);
  };
  const proj = projects.find((p) => p.id === opts.projectId);
  const can = (text.trim() || files.length) && !up && !sending;
  return html`<div class=${'ca-comp' + (big ? ' big' : '') + (drag ? ' drag' : '')} data-hal-avoid
      onDragOver=${(e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); setDrag(true); } }}
      onDragLeave=${(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrag(false); }}
      onDrop=${(e) => { e.preventDefault(); setDrag(false); upload(e.dataTransfer?.files); }}>
    ${files.length ? html`<div class="ca-files">${files.map((f, i) => html`<div class=${'ca-file' + (f.preview || IMG.test(f.path) ? ' img' : '')} title=${f.path}>
        ${f.preview ? html`<img src=${f.preview} alt="" />` : html`<span class="ca-file-i"><${Icon} name="paperclip" size=${13} /></span>`}
        <span class="ca-file-n">${f.name}</span>
        <button type="button" aria-label=${`Remove ${f.name}`} onClick=${() => setFiles(files.filter((_, j) => j !== i))}><${Icon} name="x" size=${12} /></button></div>`)}</div>` : null}
    <textarea ref=${box} id="cl-box" class="ca-box" rows=${big ? 2 : 1} value=${text} placeholder=${busy ? 'Claude is answering. Your next message waits its turn.' : placeholder || 'Reply to Claude'}
      onInput=${(e) => setText(e.target.value)} onKeyDown=${onKey} onPaste=${onPaste} aria-label="Message Claude" />
    <div class="ca-tools">
      <button type="button" class="ca-tool" title="Add files, connectors and settings" aria-label="Add files and settings" onClick=${plus}><${Icon} name="plus" size=${16} /></button>
      <button type="button" class=${'ca-tool' + (opts.think ? ' on' : '')} title="Think longer before answering (slower, better for hard questions)" aria-pressed=${!!opts.think} onClick=${() => setOpt({ think: !opts.think })}><${Icon} name="clock" size=${15} /><span>Think longer</span></button>
      ${opts.euclidean !== false ? html`<button type="button" class="ca-chip" title="Euclidean's connector is on: Claude can see and work in the app. Click to turn it off." onClick=${() => setOpt({ euclidean: false })}><${Icon} name="sparkle" size=${12} />Euclidean</button>` : null}
      ${opts.pc ? html`<button type="button" class="ca-chip warn" title="Claude can run commands and change files on this PC. Click to turn it off." onClick=${() => setOpt({ pc: false })}><${Icon} name="monitor" size=${12} />This PC</button>` : null}
      ${proj && !opts.chatOpen ? html`<button type="button" class="ca-chip" title="Click to start without the project" onClick=${() => setOpt({ projectId: null })}><${Icon} name="folder" size=${12} />${proj.name}</button>` : null}
      <span class="ca-grow" />
      ${up ? html`<span class="ca-upl">Uploading…</span>` : null}
      <select class="ca-model" value=${status?.model || ''} aria-label="Model" title="Which Claude answers" onChange=${(e) => model(e.target.value)}>${MODELS.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select>
      ${busy && onStop ? html`<button type="button" class="ca-send stop" title="Stop (Esc)" aria-label="Stop" onClick=${onStop}><span class="ca-stopsq" /></button>` : null}
      <button type="button" class="ca-send" disabled=${!can} title="Send (Enter)" aria-label="Send" onClick=${send}><${UpIcon} /></button>
    </div>
  </div>`;
}

// ------------------------------------------------------------------ an open chat
function Conversation({ chat, project, status, reloadStatus, reloadChats, go, projects }) {
  const [msgs, setMsgs] = useState(null);
  const [live, setLive] = useState('');
  const [busy, setBusy] = useState(!!chat.busy);
  const scroller = useRef(null); const stick = useRef(true);
  const load = () => api.get(`/api/claude/chats/${chat.id}`).then((d) => { setMsgs(d.messages); setBusy(!!d.chat.busy); }).catch((e) => { if (e.status === 404) go({ kind: 'new' }); });
  useEffect(() => { load(); }, [chat.id]);
  useEvent('claude', (e) => {
    if (!e || e.chatId !== chat.id) return;
    if (e.kind === 'live') setLive(e.text || '');
    if (e.kind === 'busy') { setBusy(!!e.busy); if (!e.busy) { setLive(''); load(); } }
    if (e.kind === 'message' && e.message) setMsgs((ms) => { const list = ms || []; const i = list.findIndex((m) => m.id === e.message.id); if (i < 0) return [...list, e.message]; const out = list.slice(); out[i] = { ...out[i], ...e.message }; return out; });
  }, [chat.id]);
  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [msgs, live, busy]);
  const plain = chat.mode === 'plain';
  const opts = { euclidean: plain ? chat.euclidean !== false : true, pc: plain ? !!chat.pc : chat.mode === 'full', think: !!chat.think, projectId: chat.projectId, chatOpen: true };
  const setOpt = (patch) => {
    const b = { ...patch };
    if (!plain && ('euclidean' in b || 'pc' in b)) { b.mode = 'plain'; b.euclidean = b.euclidean ?? true; b.pc = b.pc ?? chat.mode === 'full'; }
    act(() => api.patch(`/api/claude/chats/${chat.id}`, b), { sound: 'tap' }).then(reloadChats);
  };
  const setMode = (m) => act(() => api.patch(`/api/claude/chats/${chat.id}`, { mode: m, euclidean: true, pc: chat.mode === 'full' }), { ok: 'This is a regular chat now' }).then(reloadChats);
  const send = (text, files) => api.post(`/api/claude/chats/${chat.id}/send`, { text, files }).then(() => { stick.current = true; reloadChats(); return true; }).catch((e) => { toast(e.message, { kind: 'error' }); return false; });
  const stop = () => act(() => api.post(`/api/claude/chats/${chat.id}/stop`), { sound: 'tap' });
  const rename = async () => { const v = await promptDialog({ title: 'Rename chat', value: chat.title, confirm: 'Save' }); if (v && v.trim()) act(() => api.patch(`/api/claude/chats/${chat.id}`, { title: v.trim() })).then(reloadChats); };
  const terminal = () => act(() => api.post(`/api/claude/chats/${chat.id}/terminal`), { ok: (r) => (r?.resumed ? 'Opened in a terminal window, carrying on this chat' : 'Opened Claude in a terminal window') });

  const key = (m) => String(m.sortAt || m.at || m.createdAt || '');
  const sorted = (msgs || []).map((m, i) => [m, i]).sort((a, b) => key(a[0]).localeCompare(key(b[0])) || a[1] - b[1]).map((x) => x[0]);
  const shown = sorted.filter((m) => !m.queued); const waiting = sorted.filter((m) => m.queued);
  // Claude's tool steps between two messages fold into one quiet line ("Searched the web, read 2 pages").
  const items = useMemo(() => {
    const out = []; let run = null;
    for (const m of shown) {
      if (m.role === 'tool') { if (!run) { run = { kind: 'steps', id: `s-${m.id}`, steps: [] }; out.push(run); } run.steps.push(m); continue; }
      run = null; out.push(m);
    }
    return out;
  }, [shown]);
  const lastClaude = [...shown].reverse().find((m) => m.role === 'claude')?.id;
  const lastYou = [...shown].reverse().find((m) => m.role === 'you');
  const lastTool = [...shown].reverse().find((m) => m.role === 'tool' && m.status === 'running');
  const retry = () => { if (lastYou) act(() => api.post(`/api/claude/messages/${lastYou.id}/resend`), { sound: 'tap' }).then(() => { stick.current = true; }); };

  return html`<div class="ca-conv">
    <header class="ca-head">
      <div class="ca-head-t">
        ${project ? html`<button type="button" class="ca-crumb" onClick=${() => go({ kind: 'project', id: project.id })}>${project.name}</button><span class="ca-sep">/</span>` : null}
        <button type="button" class="ca-title" title="Rename" onClick=${rename}>${chat.title}</button>
        ${!plain ? html`<span class="ca-tag" title="An older Euclidean chat. The + button can make it a regular chat.">${chat.mode === 'full' ? 'Euclidean, full access' : 'Euclidean helper'}</span>` : null}
      </div>
      <button type="button" class="ca-iconbtn" aria-label="Chat options" title="Options" onClick=${(e) => openMenu(e, [
        { label: chat.pinned ? 'Unstar' : 'Star', icon: 'pin', onClick: () => act(() => api.patch(`/api/claude/chats/${chat.id}`, { pinned: !chat.pinned })).then(reloadChats) },
        { label: 'Rename', icon: 'edit', onClick: rename },
        { label: 'Open in a terminal window', icon: 'monitor', onClick: terminal },
        { label: 'More options', icon: 'more', onClick: (ev) => chatMenu(ev || e, chat, { go, reloadChats, projects, current: chat.id }) },
      ])}><${Icon} name="more" size=${16} /></button>
    </header>
    <div class="ca-scroll" ref=${scroller} onScroll=${(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      <div class="ca-msgs">
        ${msgs === null ? html`<div class="ca-loading">Loading…</div>` : null}
        ${items.map((m) => (m.kind === 'steps' ? html`<${Steps} key=${m.id} steps=${m.steps} />` : html`<${Message} key=${m.id} m=${m} last=${m.id === lastClaude && !busy} onRetry=${retry} />`))}
        ${busy ? html`<div class="ca-msg claude"><div class="ca-av"><${Mark} size=${16} /></div><div class="ca-body">${live ? html`<div class="ca-text live">${md(live)}</div>` : html`<div class="ca-thinking"><span class="ca-pulse" />${lastTool ? lastTool.label : chat.think ? 'Thinking it over' : 'Thinking'}…</div>`}</div></div>` : null}
        ${waiting.map((m) => html`<${Message} key=${m.id} m=${m} />`)}
      </div>
    </div>
    <div class="ca-dock">
      ${status && (!status.installed || status.login === 'needed') ? html`<${SetupNote} status=${status} reload=${reloadStatus} />` : null}
      <${Composer} status=${status} reloadStatus=${reloadStatus} opts=${opts} setOpt=${setOpt} projects=${projects} onSend=${send} onStop=${stop} busy=${busy} mode=${chat.mode} setMode=${setMode} />
      <div class="ca-foot">Claude can make mistakes. Check anything important.${chat.cost ? ` About $${chat.cost.toFixed(2)} of your plan used in this chat.` : ''}</div>
    </div>
  </div>`;
}

function Message({ m, last, onRetry }) {
  if (m.role === 'you') {
    return html`<div class="ca-msg you"><div class="ca-bubble">
      ${(m.files || []).length ? html`<div class="ca-att">${m.files.map((f) => (IMG.test(f) ? html`<a href=${fileUrl(f)} target="_blank" rel="noreferrer" class="ca-att-img" title=${f}><img src=${fileUrl(f)} alt=${fileName(f)} loading="lazy" /></a>` : html`<span class="ca-att-f" title=${f}><${Icon} name="paperclip" size=${12} />${fileName(f)}</span>`))}</div>` : null}
      ${m.text ? html`<div class="ca-you-t">${m.text}</div>` : null}
      ${m.by && m.by !== 'you' && !/^(ryan|ben|owner|user)/i.test(m.by) ? html`<div class="ca-by">from ${m.by}</div>` : null}
      ${m.queued ? html`<div class="ca-by">Waiting, goes next · <button type="button" class="ca-link" onClick=${() => act(() => api.del(`/api/claude/messages/${m.id}`), { sound: 'tap' })}>Cancel</button></div>` : null}
      ${m.dropped ? html`<div class="ca-by">Not sent (Stop was pressed) · <button type="button" class="ca-link" onClick=${() => act(() => api.post(`/api/claude/messages/${m.id}/resend`), { sound: 'tap' })}>Send again</button></div>` : null}
    </div></div>`;
  }
  if (m.role === 'error') return html`<div class="ca-note err"><${Icon} name="alert" size=${14} /><span>${m.text}</span>${m.login ? html`<button type="button" class="ca-btn" onClick=${claudeSignIn}>Sign in to Claude Code</button>` : null}</div>`;
  if (m.role === 'note') return html`<div class="ca-note">${m.text}</div>`;
  const copy = () => navigator.clipboard?.writeText(m.text || '').then(() => toast('Copied', { kind: 'ok' })).catch(() => {});
  return html`<div class="ca-msg claude"><div class="ca-av"><${Mark} size=${16} /></div><div class="ca-body">
    <div class="ca-text">${md(m.text)}</div>
    <div class=${'ca-acts' + (last ? ' show' : '')}>
      <button type="button" class="ca-act" title="Copy" aria-label="Copy" onClick=${copy}><${CopyIcon} /></button>
      ${last && onRetry ? html`<button type="button" class="ca-act" title="Ask again" aria-label="Ask again" onClick=${onRetry}><${Icon} name="refresh" size=${15} /></button>` : null}
    </div>
  </div></div>`;
}

function Steps({ steps }) {
  const [open, setOpen] = useState(false);
  const running = steps.some((s) => s.status === 'running');
  const web = steps.filter((s) => s.name === 'WebSearch').length; const pages = steps.filter((s) => s.name === 'WebFetch').length;
  const files = steps.filter((s) => ['Read', 'Glob', 'Grep'].includes(s.name)).length; const app = steps.filter((s) => String(s.name).startsWith('mcp__euclidean__')).length;
  const other = steps.length - web - pages - files - app;
  const bits = [web && `searched the web${web > 1 ? ` ${web} times` : ''}`, pages && `read ${pages} page${pages > 1 ? 's' : ''}`, files && `looked at ${files} file${files > 1 ? 's' : ''}`, app && `used Euclidean${app > 1 ? ` ${app} times` : ''}`, other && `${other} other step${other > 1 ? 's' : ''}`].filter(Boolean);
  const sum = bits.join(', '); const label = running ? (steps.find((s) => s.status === 'running')?.label || 'Working') : sum.charAt(0).toUpperCase() + sum.slice(1);
  return html`<div class="ca-steps">
    <button type="button" class="ca-steps-h" onClick=${() => setOpen(!open)} aria-expanded=${open}>
      ${running ? html`<span class="ca-pulse" />` : html`<${Icon} name="check" size=${13} />`}<span class="ca-steps-l">${label}</span><${Icon} name=${open ? 'chevronDown' : 'chevronRight'} size=${12} />
    </button>
    ${open ? html`<div class="ca-steps-b">${steps.map((s) => html`<${Step} key=${s.id} s=${s} />`)}</div>` : null}
  </div>`;
}
function Step({ s }) {
  const [open, setOpen] = useState(false);
  return html`<div class=${'ca-step ' + (s.status || '')}>
    <button type="button" onClick=${() => setOpen(!open)}><span class="ca-step-d" />${s.label || s.name}</button>
    ${open ? html`<pre>${s.input ? `Asked: ${s.input}\n\n` : ''}${s.result || (s.status === 'running' ? 'Working…' : 'Nothing came back.')}</pre>` : null}
  </div>`;
}

// ------------------------------------------------------------------ every chat, searchable
function AllChats({ chats, go, reloadChats, projects }) {
  const [q, setQ] = useState('');
  const list = chats.filter((c) => !q.trim() || c.title.toLowerCase().includes(q.trim().toLowerCase()));
  return html`<div class="ca-page">
    <div class="ca-page-h"><h2>Chats</h2><button type="button" class="ca-btn primary" onClick=${() => go({ kind: 'new' })}><${Icon} name="plus" size=${14} />New chat</button></div>
    <label class="ca-search"><${Icon} name="search" size=${15} /><input value=${q} placeholder="Search your chats" onInput=${(e) => setQ(e.target.value)} autofocus /></label>
    <div class="ca-count">${list.length} chat${list.length === 1 ? '' : 's'}</div>
    <div class="ca-table">
      ${list.map((c) => html`<div key=${c.id} class="ca-trow" onContextMenu=${(e) => chatMenu(e, c, { go, reloadChats, projects })}>
        <button type="button" class="ca-trow-b" onClick=${() => go({ kind: 'chat', id: c.id })}><span class="ca-trow-t">${c.title}</span><span class="ca-trow-m">${c.busy ? 'Working' : `Last message ${ago(c.updatedAt)}`}${c.projectId ? ` · ${projects.find((p) => p.id === c.projectId)?.name || ''}` : ''}</span></button>
        <button type="button" class="ca-iconbtn" aria-label="Chat options" onClick=${(e) => chatMenu(e, c, { go, reloadChats, projects })}><${Icon} name="more" size=${15} /></button>
      </div>`)}
      ${!list.length ? html`<div class="ca-none">${q ? 'No chats match that.' : 'No chats yet.'}</div>` : null}
    </div>
  </div>`;
}

// ------------------------------------------------------------------ projects
function Projects({ projects, go, reloadProjects }) {
  const make = async () => {
    const name = await promptDialog({ title: 'New project', label: 'What is it for? You can add instructions and files next.', placeholder: 'Client emails', confirm: 'Create' });
    if (!name || !name.trim()) return;
    const p = await act(() => api.post('/api/claude/projects', { name: name.trim() }));
    if (p) { reloadProjects(); go({ kind: 'project', id: p.id }); }
  };
  return html`<div class="ca-page">
    <div class="ca-page-h"><h2>Projects</h2><button type="button" class="ca-btn primary" onClick=${make}><${Icon} name="plus" size=${14} />New project</button></div>
    <p class="ca-sub">A project keeps chats together with instructions and files Claude reads in every chat in it, like projects in the Claude app.</p>
    <div class="ca-grid">
      ${projects.map((p) => html`<button type="button" key=${p.id} class="ca-pcard" onClick=${() => go({ kind: 'project', id: p.id })}>
        <span class="ca-pcard-t">${p.name}</span>
        <span class="ca-pcard-d">${p.description || (p.instructions ? p.instructions.slice(0, 120) : 'No instructions yet')}</span>
        <span class="ca-pcard-m">${p.chats} chat${p.chats === 1 ? '' : 's'} · ${(p.files || []).length} file${(p.files || []).length === 1 ? '' : 's'} · ${ago(p.updatedAt)}</span>
      </button>`)}
      ${!projects.length ? html`<div class="ca-none">No projects yet. Make one for anything you come back to: a client, the pitch deck, taxes.</div>` : null}
    </div>
  </div>`;
}

function ProjectView({ project, chats, go, reloadProjects, reloadChats, status, reloadStatus, projects }) {
  const [instr, setInstr] = useState(project.instructions || '');
  const [desc, setDesc] = useState(project.description || '');
  useEffect(() => { setInstr(project.instructions || ''); setDesc(project.description || ''); }, [project.id]);
  const save = (b, msg) => act(() => api.patch(`/api/claude/projects/${project.id}`, b), msg ? { ok: msg } : { quiet: true }).then(reloadProjects);
  const rename = async () => { const v = await promptDialog({ title: 'Rename project', value: project.name, confirm: 'Save' }); if (v && v.trim()) save({ name: v.trim() }); };
  const remove = async () => { if (await confirmDialog({ title: `Delete "${project.name}"?`, text: 'Its chats stay; they just leave the project.', confirm: 'Delete project' })) act(() => api.del(`/api/claude/projects/${project.id}`), { ok: 'Project deleted' }).then(() => { reloadProjects(); go({ kind: 'projects' }); }); };
  const addFiles = async () => {
    const add = (paths) => save({ files: [...(project.files || []), ...paths] }, 'Added to the project');
    if (status?.desktop) { const r = await act(() => api.post('/api/system/pick', { multi: true })); if (r?.paths?.length) add(r.paths); return; }
    const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true;
    inp.onchange = async () => {
      const out = [];
      for (const f of inp.files) {
        const res = await fetch(api.url('/api/claude/upload'), { method: 'POST', headers: { 'content-type': f.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name) }, body: f });
        const j = await res.json().catch(() => ({})); if (res.ok) out.push(j.path); else toast(j.error || 'Upload failed', { kind: 'error' });
      }
      if (out.length) add(out);
    };
    inp.click();
  };
  const inThis = chats.filter((c) => c.projectId === project.id);
  return html`<div class="ca-page ca-proj">
    <button type="button" class="ca-link ca-back" onClick=${() => go({ kind: 'projects' })}><${Icon} name="chevronLeft" size=${13} />All projects</button>
    <div class="ca-page-h"><h2><button type="button" class="ca-title" onClick=${rename} title="Rename">${project.name}</button></h2>
      <button type="button" class="ca-iconbtn" aria-label="Project options" onClick=${(e) => openMenu(e, [{ label: 'Rename', icon: 'edit', onClick: rename }, { label: 'Delete project', icon: 'trash', danger: true, onClick: remove }])}><${Icon} name="more" size=${16} /></button></div>
    <input class="ca-desc" value=${desc} placeholder="What's this project about? (optional)" onInput=${(e) => setDesc(e.target.value)} onBlur=${() => desc !== (project.description || '') && save({ description: desc })} />
    <div class="ca-proj-grid">
      <div>
        <button type="button" class="ca-btn primary ca-startin" onClick=${() => go({ kind: 'new', projectId: project.id })}><${Icon} name="plus" size=${14} />New chat in this project</button>
        <div class="ca-lab">Chats</div>
        <div class="ca-table">
          ${inThis.map((c) => html`<div key=${c.id} class="ca-trow"><button type="button" class="ca-trow-b" onClick=${() => go({ kind: 'chat', id: c.id })}><span class="ca-trow-t">${c.title}</span><span class="ca-trow-m">${ago(c.updatedAt)}</span></button></div>`)}
          ${!inThis.length ? html`<div class="ca-none">No chats in it yet.</div>` : null}
        </div>
      </div>
      <aside class="ca-knowledge">
        <div class="ca-lab">Instructions</div>
        <textarea class="ca-instr" rows="7" value=${instr} placeholder="How should Claude work in this project? For example: You're helping with Stringer Media's channel. Keep answers short, in our house style, no em dashes." onInput=${(e) => setInstr(e.target.value)} onBlur=${() => instr !== (project.instructions || '') && save({ instructions: instr }, 'Instructions saved')} />
        <div class="ca-lab ca-lab-row"><span>Files</span><button type="button" class="ca-link" onClick=${addFiles}><${Icon} name="plus" size=${12} />Add</button></div>
        <div class="ca-pfiles">
          ${(project.files || []).map((f) => html`<div class="ca-pfile" title=${f}><${Icon} name="paperclip" size=${12} /><span>${fileName(f)}</span><button type="button" aria-label=${`Remove ${fileName(f)}`} onClick=${() => save({ files: project.files.filter((x) => x !== f) })}><${Icon} name="x" size=${11} /></button></div>`)}
          ${!(project.files || []).length ? html`<div class="ca-none">Files Claude should know about: a brief, a price list, notes.</div>` : null}
        </div>
      </aside>
    </div>
  </div>`;
}
