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
const running = new Map(); // chatId -> { child, live, startedAt }
let loginNeededAt = 0;

function bin() { return tools.findExecutable(['claude'], { preferred: ctx.setting('claude.bin', '') || undefined }); }
function folder() {
  const f = ctx.setting('claude.folder', '') || path.join(os.homedir(), 'Videos', 'Euclidean');
  try { fs.mkdirSync(f, { recursive: true }); } catch { /* shown as a problem when it runs */ }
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
function settingsFile(allowed) {
  const file = path.join(workDir(), 'euclidean-settings.json');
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

// ------------------------------------------------------------------ records
const chatView = (c) => ({ ...c, busy: running.has(c.id), queued: ctx.store.all(MSGS, (m) => m.chatId === c.id && m.queued).length });
function chats() { return ctx.store.all(CHATS).slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).map(chatView); }
function chat(id) { const c = ctx.store.get(CHATS, id); if (!c) throw Object.assign(new Error('That chat is gone.'), { status: 404 }); return c; }
function messages(id) { return ctx.store.all(MSGS, (m) => m.chatId === id); }
function create({ title, mode } = {}) {
  // "New chat" twice doesn't pile up empty chats: an untouched one is reused.
  const empty = !title && ctx.store.find(CHATS, (c) => c.title === 'New chat' && !ctx.store.find(MSGS, (m) => m.chatId === c.id));
  if (empty) return chatView(ctx.store.update(CHATS, empty.id, { updatedAt: now() }));
  const c = ctx.store.insert(CHATS, { title: String(title || '').slice(0, 80) || 'New chat', mode: mode === 'full' ? 'full' : ctx.setting('claude.mode', 'app'), sessionId: null, cost: 0, updatedAt: now() });
  events.publish('claude', { chatId: c.id, kind: 'chats' });
  return chatView(c);
}
function update(id, b = {}) {
  const c = chat(id); const patch = {};
  if (b.title != null) patch.title = String(b.title).slice(0, 80) || c.title;
  if (b.mode != null) { patch.mode = b.mode === 'full' ? 'full' : 'app'; ctx.store.setSettings({ claude: { mode: patch.mode } }); }
  const u = ctx.store.update(CHATS, c.id, patch); events.publish('claude', { chatId: c.id, kind: 'chats' });
  return chatView(u);
}
function remove(id) {
  stop(id);
  for (const m of messages(id)) ctx.store.remove(MSGS, m.id);
  ctx.store.remove(CHATS, id); events.publish('claude', { chatId: id, kind: 'chats' });
  return { ok: true };
}
function addMsg(chatId, m) {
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
    const hint = input.path || input.name || input.lead || input.search || input.query || input.text || input.id || input.page || '';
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
function send(chatId, { text, files = [], by = 'you' } = {}) {
  const c = chat(chatId);
  const body = String(text || '').trim(); const list = [].concat(files || []).map(String).filter(Boolean).slice(0, 20);
  if (!body && !list.length) throw Object.assign(new Error('Write a message.'), { status: 400 });
  if (!bin()) throw Object.assign(new Error('Claude Code is not installed on this PC yet. Click "Install Claude Code" first.'), { status: 400 });
  if (c.title === 'New chat' && body) ctx.store.update(CHATS, c.id, { title: body.replace(/\s+/g, ' ').slice(0, 60) });
  const m = addMsg(c.id, { role: 'you', text: body, files: list, by, queued: running.has(c.id) });
  if (!running.has(c.id)) start(c.id, m);
  return { id: m.id, queued: !!m.queued };
}

function start(chatId, msg) {
  const c = chat(chatId);
  const prompt = `${msg.text}${msg.files?.length ? `\n\n[Files attached on this PC:\n${msg.files.join('\n')}]` : ''}`;
  const allowed = allowList(c.mode);
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--mcp-config', mcpConfig(),
    '--settings', settingsFile(allowed), '--append-system-prompt', systemNote(c.mode, c.title === HAL_CHAT) + (c.command ? `\n\n${require('./command').teamNoteSync()}` : ''), '--allowedTools', allowed.join(',')];
  if (c.mode === 'full') args.push('--permission-mode', 'acceptEdits', '--add-dir', folder());
  const model = ctx.setting('claude.model', ''); if (model) args.push('--model', model);
  if (c.sessionId) args.push('--resume', c.sessionId);
  const spec = tools.launchSpec(bin(), args);
  let child;
  try {
    child = spawn(spec.cmd, spec.args, { cwd: folder(), windowsHide: true, windowsVerbatimArguments: !!spec.verbatim, env: cleanEnv(spec.env) });
  } catch (e) { addMsg(chatId, { role: 'error', text: `Claude Code couldn't start: ${e.message}` }); return; }
  const st = { child, live: '', liveAt: 0, tools: {}, got: false, text: '', startedAt: Date.now(), stopped: false, err: '' };
  running.set(chatId, st);
  events.publish('claude', { chatId, kind: 'busy', busy: true });
  ctx.store.update(CHATS, chatId, { updatedAt: now() });

  const flushLive = (force) => {
    if (!force && Date.now() - st.liveAt < 120) return;
    st.liveAt = Date.now(); events.publish('claude', { chatId, kind: 'live', text: st.live }, { coalesceKey: `claude-live:${chatId}` });
  };
  const onLine = (line) => {
    let e; try { e = JSON.parse(line); } catch { return; }
    if (e.session_id && e.session_id !== chat(chatId).sessionId) ctx.store.update(CHATS, chatId, { sessionId: e.session_id });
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
          st.tools[b.id] = t.id;
        }
      }
      return;
    }
    if (e.type === 'user' && !e.parent_tool_use_id) {
      for (const b of e.message?.content || []) {
        if (b.type !== 'tool_result' || !st.tools[b.tool_use_id]) continue;
        const u = ctx.store.update(MSGS, st.tools[b.tool_use_id], { status: b.is_error ? 'error' : 'done', result: short(b.content, 3000) });
        events.publish('claude', { chatId, kind: 'message', message: u });
      }
      return;
    }
    if (e.type === 'result' || (e.total_cost_usd != null && e.duration_ms != null)) {
      const text = String(e.result || '');
      if (e.is_error || (LOGIN.test(text.slice(0, 300)) && text.length < 400)) {
        if (LOGIN.test(text)) { loginNeededAt = Date.now(); addMsg(chatId, { role: 'error', login: true, text: 'Claude Code needs you to sign in with your Claude account once. Click "Sign in to Claude Code" above, then send your message again.' }); }
        else addMsg(chatId, { role: 'error', text: text || `Claude stopped (${e.subtype || 'error'}).` });
      } else if (!st.got && text.trim()) { st.got = true; addMsg(chatId, { role: 'claude', text }); }
      if (!e.is_error) loginNeededAt = 0;
      ctx.store.update(CHATS, chatId, { cost: Math.round(((chat(chatId).cost || 0) + Number(e.total_cost_usd || 0)) * 10000) / 10000, lastTurnMs: e.duration_ms || null });
      st.done = true;
    }
  };
  let buf = '';
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) onLine(l); } });
  child.stderr.on('data', (d) => { st.err = (st.err + d).slice(-4000); });
  child.on('error', (e) => { st.err += e.message; });
  child.stdin.on('error', () => {}); child.stdin.end(prompt);
  child.on('close', (code) => {
    if (buf.trim()) onLine(buf.trim());
    running.delete(chatId);
    if (st.live.trim() && !st.got) addMsg(chatId, { role: 'claude', text: st.live });
    if (st.stopped) addMsg(chatId, { role: 'note', text: 'Stopped.' });
    else if (!st.done) {
      const why = st.err.replace(/\x1b\[[0-9;]*m/g, '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
      if (LOGIN.test(why)) { loginNeededAt = Date.now(); addMsg(chatId, { role: 'error', login: true, text: 'Claude Code needs you to sign in with your Claude account once. Click "Sign in to Claude Code" above.' }); }
      else addMsg(chatId, { role: 'error', text: `Claude Code stopped${why ? `: ${why.slice(0, 400)}` : ` (code ${code})`}.` });
    }
    events.publish('claude', { chatId, kind: 'busy', busy: false });
    for (const w of st.waiters || []) w(st.text);
    // The next message that waited its turn.
    const next = ctx.store.all(MSGS, (m) => m.chatId === chatId && m.queued)[0];
    if (next && ctx.store.get(CHATS, chatId)) { ctx.store.update(MSGS, next.id, { queued: false }); events.publish('claude', { chatId, kind: 'message', message: { ...next, queued: false } }); start(chatId, next); }
  });
  audit.log('claude-tab', 'claude.chat', { chatId, mode: c.mode });
}

function stop(chatId) {
  const st = running.get(chatId); if (!st) return { ok: true };
  st.stopped = true;
  for (const m of ctx.store.all(MSGS, (x) => x.chatId === chatId && x.queued)) ctx.store.update(MSGS, m.id, { queued: false, dropped: true });
  try { if (process.platform === 'win32') spawn('taskkill', ['/pid', String(st.child.pid), '/T', '/F'], { windowsHide: true }); else st.child.kill('SIGTERM'); } catch { /* gone */ }
  return { ok: true };
}
function unqueue(msgId) { const m = ctx.store.get(MSGS, msgId); if (m?.queued) ctx.store.remove(MSGS, m.id); events.publish('claude', { chatId: m?.chatId, kind: 'chats' }); return { ok: true }; }

/** Ask and wait for Claude's answer (HAL's "@claude ..."): goes into the "From HAL's chat" chat in the Claude tab. */
const HAL_CHAT = "From HAL's chat";
function ask(text, { title = HAL_CHAT, by = 'HAL' } = {}) {
  let c = ctx.store.find(CHATS, (x) => x.title === title) || create({ title });
  c = chat(c.id);
  return new Promise((resolve) => {
    const r = send(c.id, { text, by });
    const hook = () => { const st = running.get(c.id); if (st) (st.waiters = st.waiters || []).push(resolve); else setTimeout(hook, 500); };
    if (r.queued) {
      const wait = setInterval(() => { const m = ctx.store.get(MSGS, r.id); if (!m || !m.queued) { clearInterval(wait); hook(); } }, 500);
    } else hook();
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

module.exports = { status, signedIn, chats, chat, messages, create, update, remove, send, stop, unqueue, ask, openTerminal, folder, label, shutdown, CHATS, MSGS };
