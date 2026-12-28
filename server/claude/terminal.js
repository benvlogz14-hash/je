'use strict';
/**
 * The Claude tab: talk to Claude straight from inside Euclidean.
 *
 * Runs Claude Code (Anthropic's command-line Claude, signed in with the founders' Claude account: no API key) on this
 * PC with Euclidean's own connector attached, so Claude sees and does everything the app can (clients, footage, clips,
 * Studio, ads, leads, the Data tab, drafts, HAL, the bots). Each chat is one Claude Code session: every message
 * resumes it (--resume), so Claude remembers the whole conversation, and the same session can be opened in a real
 * terminal window and carried on there.
 *
 * Replies stream in as they're written (stream-json with partial messages) and go out on the 'claude' event; every
 * tool Claude uses shows as a step with its result. Two modes:
 *  - app: Euclidean's tools plus reading files and the web. Sending, approving, posting and deleting still need the
 *    person's yes in the chat (the engine refuses them otherwise).
 *  - full: also runs commands and edits files on this PC (FFmpeg included), in the chosen working folder.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const ctx = require('../core/ctx');
const paths = require('../core/paths');
const events = require('../core/events');
const audit = require('../core/audit');
const tools = require('../agents/tools');
const { now } = require('../core/util');

const CHATS = 'claudeChats';
const MSGS = 'claudeMsgs';
const LOGIN = /not (logged|signed) in|login required|please (log|sign) ?in|run \/login|invalid api key|oauth token|authenticat/i;
const running = new Map(); // chatId -> { child, live, startedAt, msgId }
const waiters = new Map(); // message id -> [resolve]: ask() waits for the answer to its own message, however fast it comes
function settle(msgId, text = '') { const list = waiters.get(msgId); if (!list) return; waiters.delete(msgId); for (const w of list) { try { w(text); } catch { /* fine */ } } }
let loginNeededAt = 0;

function bin() { return tools.findExecutable(['claude'], { preferred: ctx.setting('claude.bin', '') || undefined }); }
/** Make a folder and any missing parents one level at a time (Node's own recursive mkdir can spin forever on some
 *  special folders, which froze the whole engine). Throws when it can't be made or written to. */
function makeDir(f) {
  const missing = []; let d = path.resolve(f);
  while (!fs.existsSync(d)) { missing.unshift(d); const up = path.dirname(d); if (up === d) break; d = up; }
  for (const m of missing) { try { fs.mkdirSync(m); } catch (e) { if (e.code !== 'EEXIST') throw e; } }
  if (!fs.statSync(f).isDirectory()) throw new Error('That is a file, not a folder.');
  fs.accessSync(f, fs.constants.W_OK);
  return f;
}
function folder() {
  const f = ctx.setting('claude.folder', '') || path.join(os.homedir(), 'Videos', 'Euclidean');
  try { makeDir(f); } catch { /* shown as a problem when it runs */ }
  return f;
}
function workDir() { const d = path.join(paths.root, 'claude'); fs.mkdirSync(d, { recursive: true }); return d; }

/** Euclidean's connector, as an MCP config file for Claude Code. */
// Which tools Claude may use without asking. Every Euclidean tool is listed by its own name as well as by the server
// name and a wildcard: some Claude Code versions only honour one of these forms in -p mode, and a tool missing from the
// list is refused with "this chat doesn't have permission" (Ryan's screenshot, Dec 21: money and find_features blocked).
// The engine itself still refuses anything that sends, posts or deletes without the person's OK (send_or_publish).
function euclideanTools() {
  try {
    const src = fs.readFileSync(require('../setup/claude-connect').SCRIPT || path.join(__dirname, '..', '..', 'mcp', 'euclidean-mcp.js'), 'utf8');
    return [...new Set([...src.matchAll(/\{ name: '([a-z_]+)', description:/g)].map((m) => `mcp__euclidean__${m[1]}`))];
  } catch { return []; }
}
function allowList(mode) {
  const out = ['mcp__euclidean', 'mcp__euclidean__*', ...euclideanTools(), 'Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'TodoWrite', 'Task'];
  if (mode === 'full') out.push('Bash', 'Edit', 'Write', 'NotebookEdit');
  return out;
}
/** The same list as a settings file (permissions.allow), the other way Claude Code reads what it may use. */
function settingsFile(allowed, kind = '') {
  const file = path.join(workDir(), kind ? `euclidean-settings-${kind}.json` : 'euclidean-settings.json');
  try { fs.writeFileSync(file, JSON.stringify({ permissions: { allow: allowed } }, null, 1)); } catch { /* best effort */ }
  return file;
}

function mcpConfig() {
  const e = require('../setup/claude-connect').entry();
  const file = path.join(workDir(), 'euclidean-mcp.json');
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { euclidean: { command: e.command, args: e.args, env: { ...(e.env || {}), EUCLIDEAN_DATA: paths.root } } } }, null, 1));
  return file;
}

/** This PC's environment for Claude Code, minus the marker a Claude Code parent (if Euclidean was started from one) leaves. */
function cleanEnv(extra = {}) { const env = { ...process.env, ...extra }; delete env.CLAUDECODE; return env; }

function ffmpegPath() { try { return require('../video/ffmpeg').bin('ffmpeg'); } catch { return 'ffmpeg'; } }

function systemNote(mode, fromHal = false) {
  return [
    "You're Claude, working with the founders of Euclidean Media (Ryan Rosario and Ben Gingold, a full-service media agency for creators, businesses and political campaigns) from the Claude tab inside their Euclidean app. They talk to you here instead of using the app's pages, so you are their way of running it.",
    "Euclidean's connector is attached (tools named mcp__euclidean__*). The app is first a place to run the business: today (how things stand), client (one client's details, money, history and notes; it also logs a line), money (the agency's finances), reminder (an alarm that rings out loud in the app), team_chat (Ryan and Ben's chat), notes (the notebooks), post_video (schedule a video to any platform, ask first). Then the video tools: footage, clips and captions, Studio, Quick cut, the ad machine, leads, outreach, the Data tab, documents, HAL and the bots. find_features finds any feature; look reads, use_feature does it. Read before you change, and say what you did.",
    "Anything that sends, approves, posts, calls or deletes: tell them exactly what will happen and wait for their yes in this chat, then use send_or_publish with their words. Political emails are always sent by a person. You don't need reply_in_hal here: this chat is already saved in Euclidean.",
    mode === 'full'
      ? `Full access is on: you can run commands and edit files on this PC in ${folder()}. FFmpeg is at "${ffmpegPath()}" for any video or audio work. Never delete their footage or exports without asking.`
      : "You're in Euclidean mode: the app's tools, reading files and the web. If a job needs running commands or editing files on this PC (for example cutting a video with FFmpeg yourself), say they can switch on Full access at the top of the chat.",
    ...(fromHal ? ["This chat is HAL's chat: Ryan and HAL (the app's own assistant, a dry, precise voice) talk to you from the panel in the corner of every page, often by voice, and your answer is shown there and may be read out loud, so keep it short and speakable (no tables). HAL can do things in the app too: to hand HAL a job or ask him something, end your reply with a line that starts \"@hal \" and what you want; he answers in the same chat and you'll get his answer back."] : []),
    "When they attach files, the paths are in their message. Write plainly and briefly, no jargon, like talking to a busy founder. Show links and file paths in full so they can click them.",
  ].join('\n\n');
}

// ------------------------------------------------------------------ regular Claude (the Claude page)
// Ryan, Dec 28: "a page that's just like regular, completely regular Claude ... so I just never have to use the main
// app again." A plain chat replaces Claude Code's own coding-agent prompt with one like the Claude app's, keeps web
// search, reading pages and reading attached files, leaves the PC alone unless "Use this PC" is on, and has Euclidean's
// connector only when its switch is on (like a connector in the Claude app).
const PROJECTS = 'claudeProjects';
function plainNote(c) {
  const d = new Date();
  const p = c.projectId ? ctx.store.get(PROJECTS, c.projectId) : null;
  const pFiles = (p?.files || []).filter(Boolean);
  return [
    "You are Claude, an AI assistant made by Anthropic. You're chatting in the Claude page of Euclidean, the desktop app of Euclidean Media's founders (Ryan Rosario and Ben Gingold). Treat it exactly like a normal conversation in the Claude app: help with anything at all (writing, questions, ideas, planning, code, maths, life stuff), not only the business.",
    `Today is ${d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}.`,
    "Be warm, direct and genuinely helpful. Match the length to the question: short answers for simple things, fuller ones when it's needed. Use Markdown (headings, lists, tables, code blocks with the language) when it helps reading. Don't mention tools, prompts or how you work unless asked.",
    "You can search the web and read web pages: use them for anything recent, prices, news, facts you're unsure of, and cite the links you used. When files are attached, their paths are in the message: read them (pictures too) before answering.",
    c.euclidean !== false
      ? "Euclidean's connector is switched on (tools named mcp__euclidean__*): use it only when they ask about their agency, clients, money, calendar, notes, videos or the app. Anything that sends, approves, posts, calls or deletes: say exactly what will happen and wait for their yes, then use send_or_publish with their words."
      : "Euclidean's connector is off in this chat, so you can't see or change anything in their app. If they ask about it, say they can switch it on from the + button.",
    c.pc ? `"Use this PC" is on: you can run commands and create or change files on their computer, working in ${folder()}. FFmpeg is at "${ffmpegPath()}". Ask before deleting anything.` : "You can't run commands or change files on their computer in this chat. If something needs that, say they can switch on \"Use this PC\" from the + button.",
    ...(p ? [`This chat is in the project "${p.name}".${p.instructions ? ` The project's instructions, follow them:\n${p.instructions}` : ''}${pFiles.length ? `\nThe project's files (read them when they matter):\n${pFiles.join('\n')}` : ''}`] : []),
  ].join('\n\n');
}
function plainTools(c) {
  const out = ['WebSearch', 'WebFetch', 'Read', 'Glob', 'Grep', 'TodoWrite'];
  if (c.euclidean !== false) out.push('mcp__euclidean', 'mcp__euclidean__*', ...euclideanTools());
  if (c.pc) out.push('Bash', 'Edit', 'Write', 'NotebookEdit');
  return out;
}
// Whether this Claude Code knows --effort (newer versions); older ones would refuse to start with it.
let effortOk = null;
function knowsEffort() {
  if (effortOk !== null) return effortOk;
  try { const b = bin(); const spec = tools.launchSpec(b, ['--help']); const r = require('child_process').spawnSync(spec.cmd, spec.args, { encoding: 'utf8', timeout: 8000, windowsHide: true, windowsVerbatimArguments: !!spec.verbatim, env: cleanEnv(spec.env) }); effortOk = /--effort\b/.test(`${r.stdout}${r.stderr}`); } catch { effortOk = false; }
  return effortOk;
}
function projects() {
  return ctx.store.all(PROJECTS).slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .map((p) => ({ ...p, chats: ctx.store.all(CHATS, (c) => c.projectId === p.id).length }));
}
function project(id) { const p = ctx.store.get(PROJECTS, id); if (!p) throw Object.assign(new Error('That project is gone.'), { status: 404 }); return p; }
function saveProject(id, b = {}) {
  const patch = {};
  if (b.name != null) patch.name = String(b.name).trim().slice(0, 80) || 'Untitled project';
  if (b.description != null) patch.description = String(b.description).slice(0, 300);
  if (b.instructions != null) patch.instructions = String(b.instructions).slice(0, 20000);
  if (b.files != null) patch.files = [].concat(b.files).map(String).filter(Boolean).slice(0, 50);
  patch.updatedAt = now();
  const p = id ? ctx.store.update(PROJECTS, project(id).id, patch) : ctx.store.insert(PROJECTS, { name: 'Untitled project', description: '', instructions: '', files: [], ...patch });
  events.publish('claude', { kind: 'projects' });
  return p;
}
function removeProject(id) {
  project(id);
  for (const c of ctx.store.all(CHATS, (x) => x.projectId === id)) ctx.store.update(CHATS, c.id, { projectId: null });
  ctx.store.remove(PROJECTS, id); events.publish('claude', { kind: 'projects' }); events.publish('claude', { kind: 'chats' });
  return { ok: true };
}
/** A file shown in the chat (a picture someone attached): only files that are attached to a message or a project. */
function attachedFile(p) {
  const f = String(p || '');
  const known = ctx.store.find(MSGS, (m) => (m.files || []).includes(f)) || ctx.store.find(PROJECTS, (x) => (x.files || []).includes(f));
  if (!known || !fs.existsSync(f)) throw Object.assign(new Error('That file is not here.'), { status: 404 });
  return f;
}

// ------------------------------------------------------------------ records
const chatView = (c) => ({ ...c, busy: running.has(c.id), queued: ctx.store.all(MSGS, (m) => m.chatId === c.id && m.queued).length });
function chats() { return ctx.store.all(CHATS).slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).map(chatView); }
function chat(id) { const c = ctx.store.get(CHATS, id); if (!c) throw Object.assign(new Error('That chat is gone.'), { status: 404 }); return c; }
// In the order things happened: a message that waited its turn sits where Claude started on it, not where it was typed.
const order = (m) => String(m.sortAt || m.at || m.createdAt || '');
// A time just after everything already in the chat (Claude's answer and the waiting message's start can share a millisecond).
function after(id) {
  const last = ctx.store.all(MSGS, (m) => m.chatId === id && !m.queued).reduce((mx, m) => (order(m) > mx ? order(m) : mx), '');
  const t = now(); if (!last || t > last) return t;
  const ms = Date.parse(last); return Number.isFinite(ms) ? new Date(ms + 1).toISOString() : t;
}
function messages(id) { return ctx.store.all(MSGS, (m) => m.chatId === id).map((m, i) => [m, i]).sort((a, b) => order(a[0]).localeCompare(order(b[0])) || a[1] - b[1]).map((x) => x[0]); }
function create({ title, mode, projectId = null, euclidean, pc, think } = {}) {
  const md = mode === 'plain' ? 'plain' : mode === 'full' ? 'full' : mode === 'app' ? 'app' : ctx.setting('claude.mode', 'app');
  if (projectId) project(projectId);
  const extra = md === 'plain' ? { euclidean: euclidean !== false, pc: !!pc, think: !!think } : {};
  // "New chat" twice doesn't pile up empty chats: an untouched one is reused (and takes this chat's settings).
  const empty = !title && ctx.store.find(CHATS, (c) => c.title === 'New chat' && (c.mode === 'plain') === (md === 'plain') && !ctx.store.find(MSGS, (m) => m.chatId === c.id));
  if (empty) return chatView(ctx.store.update(CHATS, empty.id, { updatedAt: now(), projectId: projectId || null, mode: md, ...extra }));
  const c = ctx.store.insert(CHATS, { title: String(title || '').slice(0, 80) || 'New chat', mode: md, projectId: projectId || null, ...extra, sessionId: null, cost: 0, updatedAt: now() });
  events.publish('claude', { chatId: c.id, kind: 'chats' });
  return chatView(c);
}
function update(id, b = {}) {
  const c = chat(id); const patch = {};
  if (b.title != null) patch.title = String(b.title).slice(0, 80) || c.title;
  if (b.mode != null) {
    patch.mode = b.mode === 'plain' ? 'plain' : b.mode === 'full' ? 'full' : 'app';
    // Only the Euclidean modes are remembered as the default (HAL's and the Command center's chats use it).
    if (patch.mode !== 'plain') ctx.store.setSettings({ claude: { mode: patch.mode } });
  }
  if (b.projectId !== undefined) { if (b.projectId) project(b.projectId); patch.projectId = b.projectId || null; }
  for (const k of ['euclidean', 'pc', 'think', 'pinned']) if (b[k] !== undefined) patch[k] = !!b[k];
  const u = ctx.store.update(CHATS, c.id, patch); events.publish('claude', { chatId: c.id, kind: 'chats' });
  return chatView(u);
}
function remove(id) {
  chat(id); stop(id);
  for (const m of messages(id)) { settle(m.id, ''); ctx.store.remove(MSGS, m.id); }
  ctx.store.remove(CHATS, id); events.publish('claude', { chatId: id, kind: 'chats' });
  return { ok: true };
}
function addMsg(chatId, m) {
  if (!ctx.store.get(CHATS, chatId)) return null; // the chat was deleted while Claude was still answering
  const x = ctx.store.insert(MSGS, { chatId, at: now(), ...m });
  const all = messages(chatId); if (all.length > 800) for (const o of all.slice(0, all.length - 800)) ctx.store.remove(MSGS, o.id);
  ctx.store.update(CHATS, chatId, { updatedAt: now() });
  events.publish('claude', { chatId, kind: 'message', message: x });
  return x;
}

// ------------------------------------------------------------------ status and setup
function status() {
  const b = bin();
  return {
    installed: !!b, bin: b, folder: folder(), desktop: !!ctx.pickFolder, mode: ctx.setting('claude.mode', 'app'), model: ctx.setting('claude.model', ''),
    login: loginNeededAt && Date.now() - loginNeededAt < 30 * 60000 ? 'needed' : 'ok', running: [...running.keys()],
  };
}
function signedIn() { loginNeededAt = 0; }

/** Steps get a plain label: "Euclidean: list clips", "Ran a command: ffmpeg ...", "Read C:\...". */
function label(name, input = {}) {
  const s = (x, n = 140) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, n);
  if (name.startsWith('mcp__euclidean__')) {
    const t = name.slice(16).replace(/_/g, ' ');
    const hint = input.bot ? `${input.bot}${input.message ? `: ${input.message}` : ''}` : input.path || input.name || input.client || input.lead || input.search || input.query || input.q || input.text || input.message || input.id || input.page || '';
    return `Euclidean: ${t}${hint ? ` (${s(hint, 80)})` : ''}`;
  }
  if (name.startsWith('mcp__')) return `${name.split('__')[1]}: ${name.split('__').slice(2).join(' ').replace(/_/g, ' ')}`;
  return {
    Bash: () => `Ran a command: ${s(input.command)}`, Read: () => `Read ${s(input.file_path)}`, Write: () => `Wrote ${s(input.file_path)}`,
    Edit: () => `Changed ${s(input.file_path)}`, Glob: () => `Looked for files: ${s(input.pattern)}`, Grep: () => `Searched files for "${s(input.pattern, 60)}"`,
    WebSearch: () => `Searched the web: ${s(input.query)}`, WebFetch: () => `Read ${s(input.url)}`, TodoWrite: () => 'Made a to-do list', Task: () => `Sent a helper: ${s(input.description)}`,
  }[name]?.() || name;
}
const short = (v, n) => { const t = typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : x?.text || '')).join('\n') : JSON.stringify(v ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };

// ------------------------------------------------------------------ talking
/**
 * Send a message. While Claude is still working on this chat, it waits and goes next (queued).
 * files: paths on this PC to show Claude.
 */
function send(chatId, { text, files = [], by = 'you', context = '' } = {}) {
  const c = chat(chatId);
  const body = String(text || '').trim(); const list = [].concat(files || []).map(String).filter(Boolean).slice(0, 20);
  if (!body && !list.length) throw Object.assign(new Error('Write a message.'), { status: 400 });
  if (!bin()) throw Object.assign(new Error('Claude Code is not installed on this PC yet. Click "Install Claude Code" first.'), { status: 400 });
  if (c.title === 'New chat' && body) ctx.store.update(CHATS, c.id, { title: body.replace(/\s+/g, ' ').slice(0, 60) });
  // context: extra words only Claude sees (HAL's recent chat), so the bubble shows just what was asked.
  const m = addMsg(c.id, { role: 'you', text: body, files: list, by, queued: running.has(c.id), ...(context ? { context: String(context).slice(0, 20000) } : {}) });
  if (!running.has(c.id)) start(c.id, m);
  else events.publish('claude', { chatId: c.id, kind: 'chats' }); // the list shows how many wait
  return { id: m.id, queued: !!m.queued };
}

function start(chatId, msg) {
  const c = chat(chatId);
  const prompt = `${msg.text}${msg.files?.length ? `\n\n[Files attached on this PC:\n${msg.files.join('\n')}]` : ''}${msg.context ? `\n\n${msg.context}` : ''}` || 'Please look at the attached files.';
  const plain = c.mode === 'plain';
  const allowed = plain ? plainTools(c) : allowList(c.mode);
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
  if (plain) {
    // Only Euclidean's connector (when its switch is on), not whatever else is set up for Claude Code on this PC.
    if (c.euclidean !== false) args.push('--mcp-config', mcpConfig());
    args.push('--strict-mcp-config', '--settings', settingsFile(allowed, 'plain'), '--system-prompt', plainNote(c), '--allowedTools', allowed.join(','));
    if (!c.pc) args.push('--disallowedTools', 'Bash,Edit,Write,NotebookEdit,Task');
    if (c.think && knowsEffort()) args.push('--effort', 'high');
  } else {
    args.push('--mcp-config', mcpConfig(), '--settings', settingsFile(allowed), '--append-system-prompt', systemNote(c.mode, !!c.hal || c.title === HAL_CHAT) + (c.command ? `\n\n${require('./command').teamNoteSync()}` : ''), '--allowedTools', allowed.join(','));
  }
  // The work folder; if it can't be used (a drive that's gone, no permission) Claude still answers, from Euclidean's own folder.
  // A plain chat that can't touch the PC works in a scratch folder of its own.
  let cwd; try { cwd = plain && !c.pc ? makeDir(path.join(workDir(), 'chats')) : makeDir(folder()); } catch { cwd = workDir(); }
  if (c.mode === 'full' || (plain && c.pc)) args.push('--permission-mode', 'acceptEdits', '--add-dir', cwd);
  const model = ctx.setting('claude.model', ''); if (model) args.push('--model', model);
  if (c.sessionId) args.push('--resume', c.sessionId);
  const spec = tools.launchSpec(bin(), args);
  let child;
  try {
    // Its own process group on Mac/Linux, so Stop also ends whatever it started (a long FFmpeg command, its helpers).
    child = spawn(spec.cmd, spec.args, { cwd, windowsHide: true, windowsVerbatimArguments: !!spec.verbatim, env: cleanEnv(spec.env), detached: process.platform !== 'win32' });
  } catch (e) { addMsg(chatId, { role: 'error', text: `Claude Code couldn't start: ${e.message}` }); settle(msg.id, ''); return; }
  const st = { child, live: '', liveAt: 0, tools: {}, got: false, text: '', startedAt: Date.now(), stopped: false, err: '', msgId: msg.id };
  running.set(chatId, st);
  events.publish('claude', { chatId, kind: 'busy', busy: true });
  ctx.store.update(CHATS, chatId, { updatedAt: now() });

  const flushLive = (force) => {
    if (!force && Date.now() - st.liveAt < 120) return;
    st.liveAt = Date.now(); events.publish('claude', { chatId, kind: 'live', text: st.live }, { coalesceKey: `claude-live:${chatId}` });
  };
  const onLine = (line) => {
    let e; try { e = JSON.parse(line); } catch { return; }
    const c0 = ctx.store.get(CHATS, chatId); if (!c0) return; // deleted while it ran
    if (e.session_id && e.session_id !== c0.sessionId) ctx.store.update(CHATS, chatId, { sessionId: e.session_id });
    if (e.type === 'stream_event') {
      const ev = e.event || {};
      if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && !e.parent_tool_use_id) { st.live += ev.delta.text; flushLive(); }
      return;
    }
    if (e.type === 'assistant' && !e.parent_tool_use_id) {
      for (const b of e.message?.content || []) {
        if (b.type === 'text' && b.text.trim()) { st.got = true; st.text = b.text; addMsg(chatId, { role: 'claude', text: b.text }); st.live = ''; flushLive(true); }
        if (b.type === 'tool_use' && b.name !== 'ToolSearch') {
          const t = addMsg(chatId, { role: 'tool', name: b.name, label: label(b.name, b.input), input: short(b.input, 1500), status: 'running', toolId: b.id });
          if (t) st.tools[b.id] = t.id;
        }
      }
      return;
    }
    if (e.type === 'user' && !e.parent_tool_use_id) {
      for (const b of e.message?.content || []) {
        if (b.type !== 'tool_result' || !st.tools[b.tool_use_id]) continue;
        const u = ctx.store.update(MSGS, st.tools[b.tool_use_id], { status: b.is_error ? 'error' : 'done', result: short(b.content, 3000) });
        if (u) events.publish('claude', { chatId, kind: 'message', message: u });
      }
      return;
    }
    if (e.type === 'result' || (e.total_cost_usd != null && e.duration_ms != null)) {
      const text = String(e.result || '');
      // Words it was still writing go first, so an error lands after them, not before.
      if (st.live.trim() && !st.got && (e.is_error || !text.trim())) { addMsg(chatId, { role: 'claude', text: st.live }); st.got = true; }
      st.live = '';
      if (e.is_error || (LOGIN.test(text.slice(0, 300)) && text.length < 400)) {
        if (LOGIN.test(text)) { loginNeededAt = Date.now(); addMsg(chatId, { role: 'error', login: true, text: 'Claude Code needs you to sign in with your Claude account once. Click "Sign in to Claude Code", sign in in the window that opens, then send your message again.' }); }
        else addMsg(chatId, { role: 'error', text: text || `Claude stopped (${e.subtype || 'error'}).` });
      } else if (!st.got && text.trim()) { st.got = true; addMsg(chatId, { role: 'claude', text }); }
      if (!e.is_error) loginNeededAt = 0;
      ctx.store.update(CHATS, chatId, { cost: Math.round(((c0.cost || 0) + Number(e.total_cost_usd || 0)) * 10000) / 10000, lastTurnMs: e.duration_ms || null });
      st.done = true;
    }
  };
  let buf = '';
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) { try { onLine(l); } catch (err) { st.err += `\n${err.message}`; } } } });
  child.stderr.on('data', (d) => { st.err = (st.err + d).slice(-4000); });
  child.on('error', (e) => { st.err += e.message; });
  child.stdin.on('error', () => {}); child.stdin.end(prompt);
  child.on('close', (code) => {
    clearTimeout(st.killTimer);
    try { if (buf.trim()) onLine(buf.trim()); } catch { /* a broken last line */ }
    running.delete(chatId);
    // Steps that never got a result (stopped, or it ended early) don't stay "working" forever.
    for (const id of Object.values(st.tools)) {
      const t = ctx.store.get(MSGS, id); if (!t || t.status !== 'running') continue;
      const u = ctx.store.update(MSGS, id, { status: 'stopped', result: t.result || (st.stopped ? 'Stopped before this step finished.' : 'This step never finished.') });
      if (u) events.publish('claude', { chatId, kind: 'message', message: u });
    }
    if (st.live.trim() && !st.got) addMsg(chatId, { role: 'claude', text: st.stopped ? `${st.live.trim()} …` : st.live });
    if (st.stopped) {
      addMsg(chatId, { role: 'note', text: 'Stopped.' });
      // The messages that didn't go sit under "Stopped.", where their Send again button makes sense.
      for (const id of st.dropped || []) { const u = ctx.store.get(MSGS, id) && ctx.store.update(MSGS, id, { sortAt: after(chatId) }); if (u) events.publish('claude', { chatId, kind: 'message', message: u }); }
    }
    else if (!st.done) {
      const why = st.err.replace(/\x1b\[[0-9;]*m/g, '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
      if (LOGIN.test(why)) { loginNeededAt = Date.now(); addMsg(chatId, { role: 'error', login: true, text: 'Claude Code needs you to sign in with your Claude account once. Click "Sign in to Claude Code", sign in in the window that opens, then send your message again.' }); }
      else if (/ENOENT|EACCES/.test(why)) addMsg(chatId, { role: 'error', text: "Claude Code couldn't be started on this PC (it may have been moved or removed). Install it again from the Claude tab, then send your message again." });
      else addMsg(chatId, { role: 'error', text: `Claude Code stopped${why ? `: ${why.slice(0, 400)}` : ` before answering (code ${code})`}. Send your message again; if it keeps happening, try "Terminal" to see what Claude Code says.` });
    }
    events.publish('claude', { chatId, kind: 'busy', busy: false });
    settle(st.msgId, st.text);
    // The next message that waited its turn.
    const next = ctx.store.all(MSGS, (m) => m.chatId === chatId && m.queued)[0];
    if (next && ctx.store.get(CHATS, chatId)) { const u = ctx.store.update(MSGS, next.id, { queued: false, sortAt: after(chatId) }); events.publish('claude', { chatId, kind: 'message', message: u }); start(chatId, u); }
  });
  audit.log('claude-tab', 'claude.chat', { chatId, mode: c.mode });
}

function stop(chatId) {
  const st = running.get(chatId); if (!st) return { ok: true };
  if (st.stopped) return { ok: true };
  st.stopped = true;
  // Messages that were waiting their turn aren't sent: they show "Not sent" with a Send again button.
  for (const m of ctx.store.all(MSGS, (x) => x.chatId === chatId && x.queued)) {
    const u = ctx.store.update(MSGS, m.id, { queued: false, dropped: true }); (st.dropped = st.dropped || []).push(m.id);
    events.publish('claude', { chatId, kind: 'message', message: u }); settle(m.id, '');
  }
  const pid = st.child.pid;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    else { try { process.kill(-pid, 'SIGTERM'); } catch { st.child.kill('SIGTERM'); } }
  } catch { /* gone */ }
  // Still there after 4 s: end it for good.
  st.killTimer = setTimeout(() => { if (running.get(chatId) !== st) return; try { if (process.platform === 'win32') st.child.kill(); else { try { process.kill(-pid, 'SIGKILL'); } catch { st.child.kill('SIGKILL'); } } } catch { /* gone */ } }, 4000);
  return { ok: true };
}
function unqueue(msgId) {
  const m = ctx.store.get(MSGS, msgId);
  if (m && (m.queued || m.dropped)) { ctx.store.remove(MSGS, m.id); settle(m.id, ''); }
  if (m) events.publish('claude', { chatId: m.chatId, kind: 'chats' });
  return { ok: true };
}
/** A message that didn't go (Stop pressed while it waited): send it again, as a new message. */
function resend(msgId) {
  const m = ctx.store.get(MSGS, msgId); if (!m || m.role !== 'you') throw Object.assign(new Error('That message is gone.'), { status: 404 });
  const { chatId, text, files, by, context } = m;
  if (m.dropped) { ctx.store.remove(MSGS, m.id); events.publish('claude', { chatId, kind: 'chats' }); }
  return send(chatId, { text, files, by, context });
}

/** Ask and wait for Claude's answer (HAL's "@claude ..."): goes into the "From HAL's chat" chat in the Claude tab. */
const HAL_CHAT = "From HAL's chat";
// Resolves with Claude's answer to this one message ('' when it failed, was stopped or the chat was deleted).
function ask(text, { title = HAL_CHAT, by = 'HAL', context = '' } = {}) {
  // HAL's chat is found by its mark, so renaming it in the Claude tab doesn't start a new one.
  let c = ctx.store.find(CHATS, (x) => (title === HAL_CHAT ? x.hal || x.title === title : x.title === title)) || create({ title });
  if (title === HAL_CHAT && !c.hal) c = ctx.store.update(CHATS, c.id, { hal: true });
  return new Promise((resolve, reject) => {
    let r;
    try { r = send(c.id, { text, by, context }); } catch (e) { return reject(e); }
    const m = ctx.store.get(MSGS, r.id);
    // Already answered (a run can finish before this line in theory) or failed to start: nothing to wait for.
    const st = running.get(c.id);
    if (!m || (!m.queued && (!st || st.msgId !== r.id))) return resolve('');
    (waiters.get(r.id) || waiters.set(r.id, []).get(r.id)).push(resolve);
  });
}

// ------------------------------------------------------------------ a real terminal window, same conversation
function openTerminal(chatId) {
  const b = bin(); if (!b) throw Object.assign(new Error('Install Claude Code first.'), { status: 400 });
  const c = chatId ? chat(chatId) : null; const cfg = mcpConfig(); const dir = folder();
  const resume = c?.sessionId ? ` --resume ${c.sessionId}` : '';
  if (process.platform === 'win32') {
    const file = path.join(workDir(), 'Open Claude.cmd');
    fs.writeFileSync(file, ['@echo off', 'title Claude (Euclidean)', `cd /d "${dir}"`, `call "${b}" --mcp-config "${cfg}"${resume}`, 'pause', ''].join('\r\n'));
    spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"start "Claude" "${file}""`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'darwin') {
    const file = path.join(workDir(), 'Open Claude.command');
    fs.writeFileSync(file, `#!/bin/bash\ncd "${dir}"\n"${b}" --mcp-config "${cfg}"${resume}\n`); fs.chmodSync(file, 0o755);
    spawn('open', ['-a', 'Terminal', file], { detached: true, stdio: 'ignore' }).unref();
  } else {
    const file = path.join(workDir(), 'open-claude.sh');
    fs.writeFileSync(file, `#!/bin/bash\ncd "${dir}"\n"${b}" --mcp-config "${cfg}"${resume}\nexec bash\n`); fs.chmodSync(file, 0o755);
    const term = tools.findExecutable(['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm']);
    if (!term) throw Object.assign(new Error(`No terminal program found. Run this yourself: ${file}`), { status: 400 });
    spawn(term, /gnome-terminal/.test(term) ? ['--', 'bash', file] : ['-e', `bash ${file}`], { detached: true, stdio: 'ignore' }).unref();
  }
  return { ok: true, resumed: !!resume };
}

/** Stop everything at shutdown; a chat left "busy" isn't possible since state is in memory. */
function shutdown() { for (const id of running.keys()) stop(id); }

module.exports = { status, signedIn, chats, chat, messages, create, update, remove, send, stop, unqueue, resend, ask, openTerminal, folder, makeDir, label, shutdown, projects, project, saveProject, removeProject, attachedFile, CHATS, MSGS, PROJECTS };
