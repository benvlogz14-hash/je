'use strict';
/** REST API for the desktop UI, computer-use agents, remote workers and the client portal. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const ctx = require('./core/ctx');
const paths = require('./core/paths');
const events = require('./core/events');
const audit = require('./core/audit');
const secrets = require('./core/secrets');
const { Router, send, serveFile, receiveUpload, parseBody } = require('./core/http');
const studioProxy = require('./video/proxy');
const { HttpError, now, id: makeId, monthKey } = require('./core/util');
const queue = require('./jobs/queue');
const ai = require('./integrations/ai');
const twilio = require('./integrations/twilio');
const email = require('./integrations/email');
const publishing = require('./integrations/publishing');
const pipeline = require('./automation/pipeline');
const messaging = require('./automation/messaging');
const resources = require('./automation/resources');
const health = require('./automation/health');
const finance = require('./automation/finance');
const handoff = require('./automation/handoff');
const commands = require('./commands');
const exporters = require('./video/exporters');
const ff = require('./video/ffmpeg');
const captions = require('./video/captions');

const r = new Router();
const OWNER = ['owner'];
const STAFF = ['owner', 'contractor'];
const AGENT = ['owner', 'agent'];
const WORKER = ['owner', 'worker'];

const must = (v, msg = 'Not found', code = 404) => { if (!v) throw new HttpError(code, msg); return v; };
const actorOf = (req) => req.user?.id || 'unknown';

// Secrets the UI may set. Values are write-only: the API never returns them.
const SECRET_KEYS = new Set([
  'global.anthropic.apiKey', 'global.openai.apiKey', 'global.xai.apiKey',
  ...Object.values(twilio.K), ...Object.values(email.K),
  'global.ayrshare.apiKey', 'global.google.clientId', 'global.google.clientSecret',
  ...Object.values(require('./political/sources').KEYS), require('./video/cutout').KEY, require('./political/images').PEXELS, require('./integrations/elevenlabs').KEY,
  require('./integrations/serper').KEY,
]);

// ------------------------------------------------------------ bootstrap & settings
function publicSettings() {
  const s = JSON.parse(JSON.stringify(ctx.store.settings));
  for (const k of Object.keys(s)) if (k.startsWith('_')) delete s[k];
  return s;
}
function connections() {
  return {
    ai: Object.fromEntries(Object.keys(ai.PROVIDERS).map((k) => [k, ai.connected(k)])),
    twilio: twilio.configured(), email: email.configured(), ayrshare: publishing.ayrConfigured(), google: publishing.ytConfigured(),
    secrets: secrets.status([...SECRET_KEYS]),
  };
}

r.get('/api/bootstrap', (req) => ({
  user: { id: req.user.id, name: req.user.name, role: req.user.role },
  version: ctx.version, build: (() => { try { return fs.readFileSync(path.join(__dirname, '..', 'BUILD.txt'), 'utf8').trim().slice(0, 40); } catch { return ''; } })(), sha: (() => { try { return fs.readFileSync(path.join(__dirname, '..', 'VERSION.sha'), 'utf8').trim().slice(0, 7); } catch { return ''; } })(), settings: publicSettings(), capabilities: ctx.capabilities, connections: connections(),
  queue: queue.stats(), resources: resources.last, health: health.last ? health.last.summary : null, paused: queue.paused,
  commands: commands.catalog(), platforms: publishing.PLATFORMS, captionPresets: Object.keys(captions.PRESETS), captionDefaults: captions.DEFAULT_STYLE,
  dataDir: paths.root, electron: !!ctx.electron, lan: ctx.lanAddress || null,
  emailPresets: email.PRESETS,
}), { roles: ['owner', 'contractor'] });

r.get('/api/settings', () => publicSettings(), { roles: OWNER });
r.patch('/api/settings', (req, body) => {
  const clean = { ...body }; for (const k of Object.keys(clean)) if (k.startsWith('_')) delete clean[k];
  if (clean.environment && !['test', 'production'].includes(clean.environment)) throw new HttpError(400, 'Invalid environment');
  // Values that would stop the engine (a time zone it can't read, a port it can't open) are refused with the fix.
  if (clean.agency?.timezone !== undefined) { const tz = String(clean.agency.timezone || '').trim(); try { if (!tz) throw new Error(); new Intl.DateTimeFormat('en-US', { timeZone: tz }); clean.agency = { ...clean.agency, timezone: tz }; } catch { throw new HttpError(400, `"${tz || 'empty'}" isn't a time zone this computer knows. Pick one from the list, like America/New_York.`); } }
  if (clean.messaging) { // 0 seconds checked the mailbox and Twilio non-stop; keep the numbers sensible
    const m = clean.messaging = { ...clean.messaging }; const num = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
    if (m.smsPollSeconds !== undefined) m.smsPollSeconds = num(m.smsPollSeconds, 10, 3600, 20);
    if (m.emailPollSeconds !== undefined) m.emailPollSeconds = num(m.emailPollSeconds, 20, 3600, 60);
    if (m.maxOutboundPerHour !== undefined) m.maxOutboundPerHour = num(m.maxOutboundPerHour, 0, 1000, 40);
    if (m.quietHours) m.quietHours = { ...m.quietHours, ...(m.quietHours.start !== undefined ? { start: num(m.quietHours.start, 0, 23, 21) } : {}), ...(m.quietHours.end !== undefined ? { end: num(m.quietHours.end, 0, 23, 8) } : {}) };
  }
  if (clean.server?.port !== undefined) { const port = Number(clean.server.port); if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new HttpError(400, 'The port has to be a whole number from 1024 to 65535 (the usual one is 4870).'); }
  ctx.store.setSettings(clean);
  if (clean.outreach) require('./outreach/autopilot').noteSettings(clean);
  if (clean.resources?.mode) resources.setMode(clean.resources.mode, actorOf(req));
  audit.log(actorOf(req), 'settings.updated', { keys: Object.keys(clean) });
  events.publish('settings', {});
  return publicSettings();
}, { roles: OWNER });

r.get('/api/secrets/status', () => connections(), { roles: OWNER });
r.post('/api/secrets', (req, body) => {
  const changed = [];
  for (const [k, v] of Object.entries(body || {})) {
    if (!SECRET_KEYS.has(k)) throw new HttpError(400, `Unknown credential ${k}`);
    secrets.set(k, typeof v === 'string' ? v.trim() : v); changed.push(k);
  }
  audit.log(actorOf(req), 'credentials.updated', { keys: changed });
  events.publish('connections', connections());
  return connections();
}, { roles: OWNER });

r.post('/api/connections/test/:name', async (req, b, p) => {
  const n = p.name;
  if (ai.PROVIDERS[n]) return ai.test(n);
  if (n === 'twilio') return twilio.test();
  if (n === 'email') return email.test();
  if (n === 'ayrshare') return publishing.ayrTest();
  if (n === 'elevenlabs') return require('./integrations/elevenlabs').test();
  if (n === 'serper') return require('./integrations/serper').test();
  throw new HttpError(404, 'Unknown connection');
}, { roles: OWNER });

// ------------------------------------------------------------ users / tokens
r.get('/api/users', () => ctx.store.all('users').map(({ token, ...u }) => ({ ...u, tokenHint: token.slice(-4) })), { roles: OWNER });
r.post('/api/users', (req, b) => {
  if (!['owner', 'contractor', 'agent', 'worker'].includes(b.role)) throw new HttpError(400, 'Role must be owner, contractor, agent or worker');
  const token = 'eu_' + crypto.randomBytes(24).toString('base64url');
  const u = ctx.store.insert('users', { id: makeId('u_'), name: String(b.name || 'User').slice(0, 60), role: b.role, token });
  audit.log(actorOf(req), 'user.created', { userId: u.id, role: u.role });
  return { ...u };
}, { roles: OWNER });
r.del('/api/users/:id', (req, b, p) => {
  const u = must(ctx.store.get('users', p.id));
  if (u.role === 'owner' && ctx.store.all('users', (x) => x.role === 'owner').length <= 1) throw new HttpError(400, 'Keep at least one owner');
  // The desktop app and Claude's connector sign in as this account, and revoking your own pass
  // signs you out on the spot with no way back in from this window.
  if (u.id === 'ryan') throw new HttpError(400, "This is the desktop app's own account (it and Claude's connector sign in with it), so it can't be revoked.");
  if (u.id === req.user?.id) throw new HttpError(400, "That's the account you're signed in with. Revoke it from another owner's login.");
  ctx.store.remove('users', p.id); audit.log(actorOf(req), 'user.revoked', { userId: p.id });
  return { ok: true };
}, { roles: OWNER });

// ------------------------------------------------------------ command center
r.get('/api/commands', () => commands.catalog());
// ------------------------------------------------------------ HAL (the assistant in the corner of every page; server/hal)
const HAL_KEEP = 300;
r.get('/api/hal/history', () => ctx.store.all('halMessages').slice(-80));
r.del('/api/hal/history', () => { for (const m of ctx.store.all('halMessages')) ctx.store.remove('halMessages', m.id); return { ok: true }; });
r.get('/api/hal/status', async () => {
  const ai = require('./integrations/ai'); await ai.pingOllama();
  return { brain: require('./hal/brain').mode(), local: !!ai.ollamaState.ok, grok: ai.connected('xai'), any: ai.anyConnected() };
});
r.post('/api/hal/brain', (req, b) => { const brain = b.brain === 'grok' ? 'grok' : 'local'; ctx.store.setSettings({ hal: { brain } }); return { brain }; });
r.post('/api/hal/chat', async (req, b) => {
  const text = String(b.text || '').trim().slice(0, 4000); if (!text) throw new HttpError(400, 'Say something first.');
  const claude = require('./hal/claude');
  const fromClaude = String(req.headers['x-euclidean-via'] || '').startsWith('claude');
  // "@claude ..." in HAL's panel goes to Claude (its reply lands in this chat), not to HAL.
  // "Talk it over with Claude": HAL gives his take, Claude answers him, HAL closes (all in this chat, as it happens).
  const duo = !fromClaude && /\b(?:talk (?:it|this|that) (?:over|through) with claude|(?:you|hal) and claude (?:discuss|talk|figure|work)|discuss (?:it |this |that )?with claude|get claude(?:'s take| in on (?:it|this))|what (?:do|would) you and claude think)\b/i.exec(text);
  if (duo) {
    ctx.store.insert('halMessages', { who: 'you', text, by: actorOf(req), context: b.context || null }); events.publish('hal', {});
    const topic = text.replace(duo[0], '').replace(/^[\s,:.-]+|[\s,:.-]+$/g, '') || text;
    claude.duo(topic, actorOf(req)).catch(() => {});
    return { text: '', claude: true, duo: true };
  }
  // Claude mode in HAL's panel: every message goes to Claude until it's switched off.
  const q = !fromClaude && (claude.forClaude(text) || (b.context?.toClaude ? text : null));
  if (q) {
    const r = await claude.ask(q, actorOf(req));
    if (!r.text) return { text: '', id: r.posted, claude: true, waiting: !!r.waiting };
    const m = ctx.store.insert('halMessages', { who: 'hal', text: r.text, by: 'HAL' }); events.publish('hal', { id: m.id });
    return { text: r.text, id: m.id, claude: 'queued' };
  }
  const history = ctx.store.all('halMessages').slice(-10);
  ctx.store.insert('halMessages', fromClaude ? { who: 'claude', text, by: 'Claude (the Claude app)' } : { who: 'you', text, by: actorOf(req), context: b.context || null });
  claude.learnFromChat(text, fromClaude ? 'Claude' : (actorOf(req)[0] || 'R').toUpperCase() + actorOf(req).slice(1)).catch(() => {}); // HAL keeps what's worth keeping
  // who is talking is set here, never taken from the page: HAL's instant commands only let a founder press buttons or change money
  const res = await require('./hal').handle(text, { history, context: { ...(b.context || {}), role: req.user?.role || null, fromClaude }, actor: actorOf(req) });
  const saved = ctx.store.insert('halMessages', { who: 'hal', text: res.text || '', by: res.by || (res.quick ? 'instant' : null), draft: res.draft || null, gmail: res.gmail || null, confirm: res.confirm || null, navigate: res.navigate || null, voice: !!b.context?.voice });
  const all = ctx.store.all('halMessages'); for (const m of all.slice(0, Math.max(0, all.length - HAL_KEEP))) ctx.store.remove('halMessages', m.id);
  events.publish('hal', { id: saved.id });
  return { ...res, id: saved.id };
});
// Claude's inbox in HAL's chat: Ryan's "@claude ..." messages not answered yet, and the recent chat (for the Claude app).
r.get('/api/hal/claude-inbox', () => require('./hal/claude').inbox());
// Claude answers in HAL's chat: { text, replyTo }. Shown as Claude; HAL's notebook keeps what's worth keeping.
r.post('/api/hal/claude-reply', (req, b) => require('./hal/claude').reply(b.text, b.replyTo || null, b.asked || null));
r.post('/api/hal/confirm', async (req, b) => {
  const res = await require('./hal').confirm(String(b.id || ''), actorOf(req));
  // the button is used up: the message no longer offers it
  for (const m of ctx.store.all('halMessages', (x) => x.confirm?.id === b.id)) ctx.store.update('halMessages', m.id, { confirm: { ...m.confirm, done: true } });
  const saved = ctx.store.insert('halMessages', { who: 'hal', text: res.text || 'Done.', navigate: res.navigate || null });
  events.publish('hal', { id: saved.id });
  return { ...res, id: saved.id };
});
// Talk to HAL: a recording from the panel's mic, turned into text by the same speech-to-text as footage (free Whisper).
r.post('/api/hal/listen', async (req) => {
  const dir = paths.tmp('hal'); const { files } = await receiveUpload(req, dir);
  const f = files[0]; if (!f) throw new HttpError(400, 'No recording came through.');
  const wav = path.join(dir, `${path.basename(f.path)}.wav`);
  try {
    await require('./video/ffmpeg').extractWav(f.path, wav);
    const info = { duration: Math.max(1, (fs.statSync(wav).size - 44) / 32000) }; // 16 kHz mono 16-bit: no second FFmpeg run
    const id = `hal${Date.now()}`;
    const intel = require('./video/intelligence');
    let quick = null; try { quick = await intel.quickText(wav); } catch { quick = null; } // the quick way (no word timing); else the usual
    const t = quick != null ? { text: quick } : await intel.transcribe({ id, path: wav, workDir: dir, info: { duration: info.duration || 10 }, clientId: null }, { fast: true });
    for (const x of fs.readdirSync(dir).filter((n) => n.startsWith(id))) { try { fs.unlinkSync(path.join(dir, x)); } catch { /* temp */ } }
    // Speech-to-text keeps hearing "Claude" as "cloud": in HAL's chat it's always Claude.
    const said = String(t.text || '').replace(/\[(?:BLANK_AUDIO|MUSIC|NOISE)[^\]]*\]/gi, '').replace(/\s+/g, ' ').trim()
      .replace(/\b(?:clouds?|claud|clod|clawed|klaud|klod|clode|cloude)\b/gi, 'Claude');
    return { text: said };
  } catch (e) {
    throw new HttpError(400, e.notConnected ? "Talking to me needs speech-to-text. Press Install free speech-to-text on the Production page, then try again." : `I couldn't make out the recording: ${e.message}`);
  } finally { for (const x of [f.path, wav]) { try { fs.unlinkSync(x); } catch { /* temp */ } } }
});
r.get('/api/hal/calendar', () => ctx.store.all('opsEvents').sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)));
r.del('/api/hal/calendar/:id', (req, b, p) => require('./automation/calendar').remove(p.id, actorOf(req)));
// The Calendar page (server/automation/calendar.js): our events, Google Calendar both ways, read-only calendar links.
// Events between two dates (Google is read again in the background when the last read is over a minute old).
r.get('/api/calendar/events', (req) => {
  const cal = require('./automation/calendar'); cal.sync().catch(() => {}); cal.readFeeds().catch(() => {});
  const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : '0000-01-01', to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : '9999-12-31';
  return cal.list(from, to);
});
// Add an event: { title, date, time ('' = all day), end, endDate, notes, location, color }.
r.post('/api/calendar/events', (req, b) => require('./automation/calendar').create(b, actorOf(req)));
// Change an event (move, resize, rename...).
r.patch('/api/calendar/events/:id', (req, b, p) => require('./automation/calendar').update(p.id, b, actorOf(req)));
// Delete an event (from Google Calendar too). Returns it as it was, for Undo.
r.del('/api/calendar/events/:id', (req, b, p) => require('./automation/calendar').remove(p.id, actorOf(req)));
// Add from a typed line: "Lunch with Ben Friday 1pm for 30 min".
r.post('/api/calendar/quick', (req, b) => require('./automation/calendar').quick(String(b.text || ''), actorOf(req)));
// Google Calendar: status, connect (opens Google's sign-in page), disconnect, which calendars to show and save to, sync now.
r.get('/api/calendar/google', () => require('./automation/calendar').status());
r.post('/api/calendar/google/connect', async () => { const url = await require('./automation/calendar').connect(); if (ctx.openExternal) ctx.openExternal(url); return { url }; }, { roles: OWNER });
r.post('/api/calendar/google/disconnect', () => require('./automation/calendar').disconnect(), { roles: OWNER });
r.post('/api/calendar/google/settings', (req, b) => require('./automation/calendar').setGoogle(b), { roles: OWNER });
r.post('/api/calendar/sync', async () => { const cal = require('./automation/calendar'); const r0 = await cal.sync({ force: true }); await cal.readFeeds(true); return { ...r0, ...cal.status() }; });
// Read-only calendar links (iCal addresses): add / remove.
r.post('/api/calendar/feeds', (req, b) => require('./automation/calendar').addFeed(b.url, b.name), { roles: OWNER });
r.del('/api/calendar/feeds/:i', (req, b, p) => require('./automation/calendar').removeFeed(p.i), { roles: OWNER });
// HAL's watch (live news and leads through the day) and the outreach guide's kits.
// HAL's Puzzle Vault (Arcade): he gets the puzzle (never the answer), thinks it through with his own brain and answers.
r.post('/api/hal/puzzle', async (req, b) => {
  if (!require('./integrations/ai').anyConnected()) return { offline: true };
  try {
    const r2 = await require('./hal/brain').think({ json: true, maxTokens: 350,
      system: 'You are HAL, playing a puzzle game for your own enjoyment while Ryan and Ben watch. Solve the puzzle. Think briefly and precisely, step by step, in 1 to 3 short sentences in your own dry voice, then give ONE final answer: a single word or number in capitals, nothing else. If earlier answers were wrong, do not repeat them. Return JSON {"thinking":"...","answer":"..."}.',
      messages: [{ role: 'user', content: `${b.title ? `${b.title}. ` : ''}${String(b.prompt || '').slice(0, 1200)}\nClue: ${String(b.clue || '').slice(0, 300)}${b.hint ? `\nHint: ${String(b.hint).slice(0, 300)}` : ''}${(b.tries || []).length ? `\nAlready tried (wrong): ${(b.tries || []).slice(0, 5).join(', ')}` : ''}` }] });
    const j = r2.json || {}; let answer = String(j.answer || '').trim();
    if (!answer) { const m = /answer\W*([A-Za-z0-9]+)/i.exec(r2.text || ''); answer = m ? m[1] : ''; }
    return { thinking: String(j.thinking || '').slice(0, 400), answer: answer.slice(0, 40), by: /ollama/.test(r2.by) ? 'local brain' : /xai/.test(r2.by) ? 'Grok' : String(r2.by || '').split(':')[0] };
  } catch { return { offline: true }; }
});
// HAL's notebook (Euclidean's memory, server/hal/memory.js): what the app has learned, newest first, or the notes most
// about ?q= / ?about= (a name). kind: fact, event, lesson, news, lookup, note.
r.get('/api/hal/memory', (req) => require('./hal/memory').list({ q: req.query.q || '', about: req.query.about || '', kind: req.query.kind || '', limit: Math.min(500, Number(req.query.limit) || 100) }));
// Add to the notebook (or correct a living note by its key): { text, about: [names], kind, link, key, ttlDays, pinned }. Claude adds what it learns here.
r.post('/api/hal/memory', (req, b) => {
  const via = String(req.headers['x-euclidean-via'] || '');
  const n = require('./hal/memory').add({ text: b.text, about: b.about, kind: ['fact', 'event', 'lesson', 'news', 'lookup', 'note'].includes(b.kind) ? b.kind : 'note', link: b.link || null, key: b.key || null, ttlDays: b.ttlDays || null, pinned: !!b.pinned, source: via.startsWith('claude') ? 'Claude' : actorOf(req), by: actorOf(req) });
  if (!n) throw new HttpError(400, 'Give the note some text.'); return n;
});
// Change a note (fix it, pin it, set when it expires): { text, about, kind, link, pinned, ttlDays }. The old text is kept in its history.
r.patch('/api/hal/memory/:id', (req, b, p) => { must(ctx.store.get('halNotes', p.id)); return require('./hal/memory').update(p.id, b); });
// Remove a note from the notebook.
r.del('/api/hal/memory/:id', (req, b, p) => ({ ok: require('./hal/memory').remove(p.id) }));
// What the notebook learned in the last ?hours= (default 24), grouped.
r.get('/api/hal/memory/digest', (req) => require('./hal/memory').digest(Number(req.query.hours) || 24) || { count: 0, text: '' });
r.get('/api/hal/watch', () => require('./hal/watch').status());
r.post('/api/hal/watch', (req, b) => { const w = {}; if (b.on != null) w.on = !!b.on; if (b.everyMin) w.everyMin = Math.max(15, Math.min(720, Number(b.everyMin) || 60)); if (b.topics != null) w.topics = String(b.topics).slice(0, 2000); if (b.useGrok != null) w.useGrok = !!b.useGrok; ctx.store.setSettings({ hal: { watch: w } }); return require('./hal/watch').status(); });
r.post('/api/hal/watch/run', async () => { const res = await require('./hal/watch').run({ force: true }); return { stories: res?.stories?.length || 0, leads: res?.leads?.length || 0, busy: !!res?.busy }; });
r.post('/api/prospects/:id/kit', (req, b, p) => { must(ctx.store.get('prospects', p.id)); return queue.enqueue('outreach.kits', { ids: [p.id], refresh: !!b.refresh }, { actor: actorOf(req), dedupeKey: `kit:${p.id}` }); });
r.post('/api/political/kits', (req, b) => { const ids = (Array.isArray(b.ids) ? b.ids : []).filter((id) => ctx.store.get('prospects', id)); if (!ids.length) throw new HttpError(400, 'Pick at least one politician.'); return queue.enqueue('outreach.kits', { ids }, { actor: actorOf(req), title: `Outreach drafts for ${ids.length} politicians` }); });
r.get('/api/political/kits/summary', () => require('./outreach/guide').summary(ctx.store.all('prospects', (x) => x.type === 'political' && x.kit)));
r.get('/api/political/kits.csv', (req, res) => send(res, 200, '\ufeff' + require('./outreach/guide').csv(ctx.store.all('prospects', (x) => x.type === 'political' && x.kit)), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="Outreach research cards.csv"' }), { stream: true });

r.post('/api/command', async (req, b) => {
  const text = String(b.text || '').trim();
  if (!text) throw new HttpError(400, 'Empty command');
  const conv = b.conversationId ? ctx.store.get('conversations', b.conversationId) : messaging.commandConversation();
  const isCommandThread = !conv || conv.kind === 'command';
  const thread = isCommandThread ? messaging.commandConversation() : conv;
  if (isCommandThread) messaging.addMessage(thread, { direction: 'out', channel: 'command', body: text, status: 'sent', createdBy: actorOf(req) });
  events.publish('typing', { conversationId: thread.id, on: true });
  let res;
  try { res = await commands.execute(text, { actor: actorOf(req), conversationId: thread.id, clientId: b.clientId || conv?.clientId || null }); }
  finally { events.publish('typing', { conversationId: thread.id, on: false }); }
  if (isCommandThread || !res.silent) {
    messaging.addMessage(thread, { direction: isCommandThread ? 'in' : 'internal', channel: isCommandThread ? 'system' : 'note', body: res.text, status: isCommandThread ? 'received' : 'note', card: res.card || null, navigate: res.navigate || null, error: !!res.error, agent: res.agent || null });
  }
  if (isCommandThread) ctx.store.update('conversations', thread.id, { unread: 0 });
  return res;
});

// ------------------------------------------------------------ conversations & messages
r.get('/api/conversations', (req) => {
  messaging.commandConversation();
  return ctx.store.all('conversations', (c) => !c.archived || req.query.archived).map((c) => {
    const contact = c.contactId ? ctx.store.get('contacts', c.contactId) : null;
    return { ...c, contact: contact ? { id: contact.id, name: contact.name, role: contact.role, phones: contact.phones, emails: contact.emails, clientId: contact.clientId, optedOut: contact.optedOut } : null, pendingApprovals: ctx.store.all('messages', (m) => m.conversationId === c.id && m.status === 'pending_approval').length };
  }).sort((a, b) => (b.pinned - a.pinned) || b.lastMessageAt.localeCompare(a.lastMessageAt));
});
r.get('/api/conversations/:id/messages', (req, b, p) => {
  must(ctx.store.get('conversations', p.id));
  const all = ctx.store.all('messages', (m) => m.conversationId === p.id);
  const before = req.query.before; const list = before ? all.filter((m) => m.createdAt < before) : all;
  return list.slice(-Number(req.query.limit || 150));
});
r.post('/api/conversations/:id/read', (req, b, p) => { const c = must(ctx.store.get('conversations', p.id)); ctx.store.update('conversations', c.id, { unread: 0 }); events.publish('conversation', ctx.store.get('conversations', c.id)); return { ok: true }; });
r.patch('/api/conversations/:id', (req, b, p) => { must(ctx.store.get('conversations', p.id)); const patch = {}; for (const k of ['pinned', 'archived', 'title']) if (b[k] !== undefined) patch[k] = b[k]; const c = ctx.store.update('conversations', p.id, patch); events.publish('conversation', c); return c; });
r.post('/api/conversations/:id/messages', (req, b, p) => {
  const conv = must(ctx.store.get('conversations', p.id));
  if (b.internal) return messaging.addMessage(conv, { direction: 'internal', channel: 'note', body: String(b.body || ''), status: 'note', createdBy: actorOf(req) });
  return messaging.createOutbound({ conversationId: conv.id, channel: b.channel, subject: b.subject, body: String(b.body || '').trim() || (() => { throw new HttpError(400, 'Message is empty'); })(), sendAt: b.sendAt, actor: actorOf(req) });
});
r.post('/api/conversations/:id/ai-draft', async (req, b, p) => {
  const conv = must(ctx.store.get('conversations', p.id)); const contact = must(ctx.store.get('contacts', conv.contactId));
  const history = ctx.store.all('messages', (m) => m.conversationId === conv.id && m.direction !== 'internal').slice(-14).map((m) => `${m.direction === 'in' ? contact.name : 'Agency'}: ${m.body}`).join('\n');
  const res = await ai.ask({ role: 'writing', clientId: contact.clientId, json: true, system: 'You draft replies for Euclidean Media founders: plain, warm, direct, short. Never invent prices, dates or promises.', prompt: `Thread with ${contact.name} (${contact.role}). ${b.instruction ? `Instruction: ${b.instruction}` : 'Write the best next reply.'}\n\n${history}\n\nReturn {"body":"..."}` });
  return { body: res.json.body, agent: `${res.provider}:${res.model}` };
});
r.post('/api/messages/:id/approve', (req, b, p) => { try { messaging.approveMessage(p.id, actorOf(req), b.body); } catch (e) { throw new HttpError(400, e.message); } return ctx.store.get('messages', p.id); }, { roles: OWNER });
r.post('/api/messages/:id/discard', (req, b, p) => { try { messaging.rejectMessage(p.id, actorOf(req)); } catch (e) { throw new HttpError(400, e.message); } return ctx.store.get('messages', p.id); });
// Try a message that wasn't delivered again (Try again in the thread); every safeguard is checked again at send time.
r.post('/api/messages/:id/retry', (req, b, p) => { try { return messaging.retryMessage(p.id, actorOf(req)); } catch (e) { throw new HttpError(400, e.message); } }, { roles: OWNER });
r.get('/api/search', (req) => {
  const q = String(req.query.q || '').toLowerCase().trim(); if (q.length < 2) return [];
  return ctx.store.all('messages', (m) => (m.body || '').toLowerCase().includes(q) || (m.subject || '').toLowerCase().includes(q)).slice(-40).reverse()
    .map((m) => ({ id: m.id, conversationId: m.conversationId, body: m.body.slice(0, 200), at: m.createdAt, title: ctx.store.get('conversations', m.conversationId)?.title }));
});

// ------------------------------------------------------------ contacts
r.get('/api/contacts', () => ctx.store.all('contacts'));
r.post('/api/contacts', (req, b) => {
  const phones = (b.phones || (b.phone ? [b.phone] : [])).map(twilio.normalize).filter(Boolean);
  const emails = (b.emails || (b.email ? [b.email] : [])).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
  if (!b.name) throw new HttpError(400, 'Name is required');
  const c = ctx.store.insert('contacts', { name: b.name, phones, emails, role: b.role || (b.clientId ? 'client' : 'other'), clientId: b.clientId || null, optedOut: {}, title: b.title || '', preferredChannel: b.preferredChannel || null, notes: b.notes || '' });
  if (c.clientId) ctx.store.update('clients', c.clientId, (cl) => ({ contactIds: [...new Set([...(cl.contactIds || []), c.id])], primaryContactId: cl.primaryContactId || c.id }));
  messaging.ensureConversation(c);
  events.publish('contacts', c);
  return c;
});
r.patch('/api/contacts/:id', (req, b, p) => {
  const prev = must(ctx.store.get('contacts', p.id)); const patch = {};
  for (const k of ['name', 'role', 'clientId', 'title', 'preferredChannel', 'notes', 'optedOut']) if (b[k] !== undefined) patch[k] = b[k];
  if (b.phones) patch.phones = b.phones.map(twilio.normalize).filter(Boolean);
  if (b.emails) patch.emails = b.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean);
  const c = ctx.store.update('contacts', p.id, patch);
  if (patch.clientId && patch.clientId !== prev.clientId) ctx.store.update('clients', patch.clientId, (cl) => ({ contactIds: [...new Set([...(cl.contactIds || []), c.id])], primaryContactId: cl.primaryContactId || c.id }));
  const conv = ctx.store.find('conversations', (x) => x.contactId === c.id); if (conv) ctx.store.update('conversations', conv.id, { title: c.name, clientId: c.clientId || null });
  events.publish('contacts', c);
  return c;
});
// Open (or make) the message thread with a contact, bringing an archived one back (client page → Messages, Contacts).
r.post('/api/contacts/:id/conversation', (req, b, p) => {
  const c = must(ctx.store.get('contacts', p.id)); let conv = messaging.ensureConversation(c);
  if (conv.archived || (c.clientId && conv.clientId !== c.clientId)) conv = ctx.store.update('conversations', conv.id, { archived: false, clientId: c.clientId || null });
  events.publish('conversation', conv); return conv;
});
// Remove a contact (client page → Contacts). Their message history is kept: the thread is archived, not deleted.
r.del('/api/contacts/:id', (req, b, p) => {
  const c = must(ctx.store.get('contacts', p.id));
  for (const cv of ctx.store.all('conversations', (x) => x.contactId === c.id)) ctx.store.update('conversations', cv.id, { archived: true });
  if (c.clientId) ctx.store.update('clients', c.clientId, (cl) => { const ids = (cl.contactIds || []).filter((x) => x !== c.id); const left = ctx.store.all('contacts', (x) => x.clientId === c.clientId && x.id !== c.id); return { contactIds: ids, primaryContactId: cl.primaryContactId === c.id ? (left[0]?.id || null) : cl.primaryContactId }; });
  ctx.store.remove('contacts', c.id); audit.log(actorOf(req), 'contact.removed', { clientId: c.clientId || null, name: c.name });
  events.publish('contacts', { id: c.id, removed: true }); if (c.clientId) events.publish('clients', { id: c.clientId });
  return { ok: true };
}, { roles: OWNER });

// ------------------------------------------------------------ clients
function clientView(c, full = false) {
  const v = { ...c, quota: c.status === 'active' ? pipeline.quotaStatus(c) : null, monthly: finance.monthly(c.retainer), plan: (() => { try { return require('./manage/plans').view(c); } catch { return null; } })(), portalUrl: pipeline.portalUrl(c), hasAyrshareProfile: secrets.has(`client.${c.id}.ayrshare.profileKey`), youtubeConnected: secrets.has(`client.${c.id}.youtube.token`) };
  if (!full) { delete v.portalToken; }
  return v;
}
r.get('/api/clients', () => ctx.store.all('clients').map((c) => clientView(c)));
// Remove a client: archive (status "archived", everything kept) or delete for good (the client and its records: footage list,
// clips, posts, approvals, contacts, memory). Files on disk stay in the client's folder either way.
r.del('/api/clients/:id', (req, b, p) => {
  const c = must(ctx.store.get('clients', p.id));
  if (req.query.mode !== 'delete') { const out = ctx.store.update('clients', c.id, { status: 'archived', archivedAt: now() }); audit.log(actorOf(req), 'client.archived', { clientId: c.id }); events.publish('clients', { id: c.id }); return out; }
  for (const j of ctx.store.all('jobs', (x) => x.clientId === c.id && ['queued', 'running'].includes(x.status))) { try { queue.cancel(j.id); } catch { /* finished */ } }
  const clipIds = new Set(ctx.store.all('clips', (x) => x.clientId === c.id).map((x) => x.id));
  // Their message threads are kept (archived) so the history isn't lost with the contacts.
  const contactIds = new Set(ctx.store.all('contacts', (y) => y.clientId === c.id).map((y) => y.id));
  for (const cv of ctx.store.all('conversations', (x) => x.clientId === c.id || contactIds.has(x.contactId))) ctx.store.update('conversations', cv.id, { archived: true, clientId: null });
  for (const col of ['assets', 'clips', 'posts', 'contacts', 'portalComments', 'clientLog']) for (const x of ctx.store.all(col, (y) => y.clientId === c.id)) ctx.store.remove(col, x.id);
  for (const a of ctx.store.all('approvals', (y) => y.clientId === c.id || clipIds.has(y.refId))) ctx.store.remove('approvals', a.id);
  ctx.store.remove('clients', c.id); audit.log(actorOf(req), 'client.deleted', { clientId: c.id, name: c.name });
  events.publish('clients', { id: c.id, removed: true });
  return { ok: true, deleted: c.name };
}, { roles: OWNER });
r.post('/api/clients', (req, b) => { const name = String(b.name || '').trim(); if (!name) throw new HttpError(400, 'Type the client\'s name.'); return clientView(pipeline.createClient({ ...b, name }, actorOf(req))); }, { roles: OWNER });
r.get('/api/clients/:id', (req, b, p) => {
  const c = must(ctx.store.get('clients', p.id));
  return { ...clientView(c, true), contacts: ctx.store.all('contacts', (x) => x.clientId === c.id), assets: ctx.store.all('assets', (a) => a.clientId === c.id).slice(-40).reverse(), upcomingSlots: pipeline.upcomingSlots(c, 2) };
});
// Video styles (Production → Video style): picking one copies its look and settings onto this client only.
r.get('/api/video-styles', () => Object.entries(require('./video/styles').PRESETS).map(([id, p]) => ({ id, label: p.label, blurb: p.blurb })));
r.post('/api/clients/:id/video-style', (req, b, p) => {
  const c = must(ctx.store.get('clients', p.id)); const st = require('./video/styles');
  const patch = st.patchFor(String(b?.style || 'custom'), c);
  if (patch.style) patch.style = { ...(c.style || {}), ...pipeline.sanitizeStyle(patch.style) };
  const out = ctx.store.update('clients', c.id, patch); events.publish('clients', { id: c.id });
  audit.log(actorOf(req), 'client.videoStyle', { clientId: c.id, style: b?.style });
  return out;
}, { roles: OWNER });
r.patch('/api/clients/:id', (req, b, p) => {
  const c = must(ctx.store.get('clients', p.id));
  const patch = {};
  for (const k of ['name', 'type', 'status', 'package', 'notes', 'primaryContactId']) if (b[k] !== undefined) patch[k] = b[k];
  for (const k of ['retainer', 'profile', 'production', 'schedule', 'approval']) if (b[k]) patch[k] = { ...(c[k] || {}), ...b[k] };
  if (b.style) patch.style = { ...(c.style || {}), ...pipeline.sanitizeStyle(b.style) };
  if (b.graphics) patch.graphics = captions.resolveGraphics({ ...(c.graphics || {}), ...b.graphics });
  if (b.sources) patch.sources = b.sources;
  if (patch.name !== undefined) { patch.name = String(patch.name).trim(); if (!patch.name) throw new HttpError(400, 'A client needs a name.'); }
  if (patch.status === 'churned' && c.status !== 'churned') patch.churnedAt = now();
  if (patch.status === 'archived' && c.status !== 'archived') patch.archivedAt = now();
  const u = ctx.store.update('clients', c.id, patch);
  // What they pay changed by hand: a plan step that already started follows it (else the forecast keeps the old amount).
  if (b.retainer && b.retainer.amount !== undefined) { try { require('./manage/plans').followPay(c.id, b.retainer.amount); } catch { /* plans optional */ } }
  // Dual video switched: clips still waiting to render follow it too (rendered ones keep "Also make full-frame" in their player).
  if (b.production && b.production.wide !== undefined) for (const x of ctx.store.all('clips', (k) => k.clientId === c.id && !k.kind && !(k.versions || []).length && ['queued', 'rendering'].includes(k.status))) ctx.store.update('clips', x.id, { wide: !!b.production.wide });
  pipeline.enforceApprovalPolicy(u);
  audit.log(actorOf(req), 'client.updated', { clientId: c.id, keys: Object.keys(patch) });
  events.publish('clients', { id: c.id });
  return clientView(ctx.store.get('clients', c.id), true);
}, { roles: OWNER });
r.post('/api/clients/:id/memory', (req, b, p) => { must(ctx.store.get('clients', p.id)); return pipeline.remember(p.id, [{ text: b.text, style: b.style ? pipeline.sanitizeStyle(b.style) : null }], { source: 'manual', actor: actorOf(req) }); });
r.patch('/api/clients/:id/memory/:mid', (req, b, p) => {
  ctx.store.update('clients', p.id, (c) => ({ memory: (c.memory || []).map((m) => (m.id === p.mid ? { ...m, active: b.active ?? m.active, text: b.text ?? m.text } : m)) }));
  return { ok: true };
});
r.del('/api/clients/:id/memory/:mid', (req, b, p) => { ctx.store.update('clients', p.id, (c) => ({ memory: (c.memory || []).filter((m) => m.id !== p.mid) })); audit.log(actorOf(req), 'client.memory_removed', { clientId: p.id }); return { ok: true }; });
r.post('/api/clients/:id/credentials', (req, b, p) => {
  must(ctx.store.get('clients', p.id));
  if (b.ayrshareProfileKey !== undefined) secrets.set(`client.${p.id}.ayrshare.profileKey`, b.ayrshareProfileKey);
  audit.log(actorOf(req), 'client.credentials_updated', { clientId: p.id });
  return { ok: true };
}, { roles: OWNER });
r.post('/api/clients/:id/youtube/connect', async (req, b, p) => { must(ctx.store.get('clients', p.id)); const url = await publishing.ytBeginAuth(p.id); if (ctx.openExternal) ctx.openExternal(url); return { url }; }, { roles: OWNER });
r.post('/api/clients/:id/upload', async (req, b, p) => {
  const c = must(ctx.store.get('clients', p.id));
  const { files, fields } = await receiveUpload(req, paths.clientDir(c.id, 'footage'));
  const out = [];
  for (const f of files) {
    if (fields.kind === 'logo') { ctx.store.update('clients', c.id, (x) => ({ production: { ...x.production, logoPath: f.path } })); out.push({ logo: f.path }); continue; }
    out.push(pipeline.addAsset({ clientId: c.id, filePath: f.path, source: 'upload', actor: actorOf(req) }));
    if (fields.autoProcess === 'true') { const j = ctx.store.find('jobs', (x) => x.dedupeKey === `ingest:${out[out.length - 1].id}`); if (j) ctx.store.update('jobs', j.id, (x) => ({ payload: { ...x.payload, autoProcess: true } })); }
  }
  return out;
}, { raw: true });
// The client's YouTube channel as a footage source (server/automation/channel.js) and the polish pass (video/polish.js).
r.get('/api/clients/:id/channel', async (req, b, p) => require('./automation/channel').status(must(ctx.store.get('clients', p.id)), { refresh: req.query.refresh === '1' }));
r.post('/api/clients/:id/channel', async (req, b, p) => {
  const c = must(ctx.store.get('clients', p.id)); const prod = { ...(c.production || {}) };
  if (b.url !== undefined) { const u = String(b.url || '').trim(); if (u && !/^https?:\/\/(www\.|m\.)?youtube\.com\/|^https?:\/\/youtube\.com\//i.test(u)) throw new HttpError(400, 'Paste the channel link from YouTube, e.g. https://www.youtube.com/@stringer'); if (u !== prod.channelUrl) { prod.channelUrl = u; delete prod._channel; delete prod._channelSince; delete prod._channelEmpty; } }
  if (b.on !== undefined) prod.channelOn = !!b.on;
  if (b.perDay !== undefined) prod.channelBackfillPerDay = Math.max(0, Math.min(10, Number(b.perDay) || 0));
  if (b.morning !== undefined) { const m = b.morning || {}; prod.morningPick = { ...(prod.morningPick || {}), ...(m.on !== undefined ? { on: !!m.on } : {}), ...(/^\d{2}:\d{2}$/.test(m.at || '') ? { at: m.at } : {}) }; }
  if (b.minMinutes !== undefined) prod.channelMinMinutes = Math.max(1, Math.min(120, Number(b.minMinutes) || 4));
  ctx.store.update('clients', c.id, { production: prod }); audit.log(actorOf(req), 'channel.set', { clientId: c.id, url: prod.channelUrl || null });
  return require('./automation/channel').status(ctx.store.get('clients', c.id), { refresh: true });
});
r.post('/api/clients/:id/channel/pull', async (req, b, p) => {
  const c = must(ctx.store.get('clients', p.id)); const ch = require('./automation/channel');
  const videos = await ch.list(c); const v = b.id ? videos.find((x) => x.id === b.id) : ch.nextOld(c, videos);
  if (!v) throw new HttpError(400, 'Every long video on the channel has been pulled already.');
  return { job: ch.pull(c, v, 'pulled by hand').id, title: v.title };
});
// Morning pick now (the same choice the scheduler makes each morning).
r.post('/api/clients/:id/channel/morning', async (req, b, p) => { const c = must(ctx.store.get('clients', p.id)); if (!c.production?.channelUrl) throw new HttpError(400, 'Add their YouTube channel first.'); const v = await require('./automation/channel').morning(c, { force: true }); if (!v) throw new HttpError(400, 'Every long video on their channel has been clipped already.'); return { title: v.title, why: v.why }; });
r.post('/api/clients/:id/polish', (req, b, p) => { must(ctx.store.get('clients', p.id)); return require('./video/polish').sweep(p.id); });
r.post('/api/clients/:id/autopilot-now', async (req, b, p) => {
  const c = must(ctx.store.get('clients', p.id));
  const h = await require('./setup/production').health(c.id);
  const block = h.issues.find((i) => i.level === 'error');
  if (block) throw new HttpError(400, block.text);
  const r = require('./automation/scheduler').feedClient(c);
  const importing = ctx.store.all('assets', (a) => a.clientId === c.id && a.status === 'importing').length;
  r.message = r.action === 'channel' ? r.message : r.action === 'transcribe' ? 'Turning the newest footage into text, then finding clips.' : r.action === 'discover' ? 'Finding new clips in your footage.' : r.waiting ? 'Already working on footage. Watch the Footage list.' : r.need === 0 ? 'Nothing to do: the next days are already filled with clips.' : importing ? `Waiting for ${importing} video${importing === 1 ? '' : 's'} to finish importing.` : 'Out of footage. Upload a video or paste a link first.';
  return r;
});

// ------------------------------------------------------------ assets (footage)
r.get('/api/assets', (req) => ctx.store.all('assets', (a) => !req.query.clientId || a.clientId === req.query.clientId).reverse());
r.post('/api/assets', (req, b) => {
  if (b.url) return queue.enqueue('ingest.url', { url: b.url, clientId: b.clientId, autoProcess: !!b.autoProcess }, { clientId: b.clientId, actor: actorOf(req) });
  const a = pipeline.addAsset({ clientId: b.clientId, filePath: b.path, source: 'local file', actor: actorOf(req) });
  if (b.autoProcess) { const j = ctx.store.find('jobs', (x) => x.dedupeKey === `ingest:${a.id}`); if (j) ctx.store.update('jobs', j.id, (x) => ({ payload: { ...x.payload, autoProcess: true } })); }
  return a;
});
// Your own Grok / Claude / ChatGPT accounts through the desktop app (no API keys).
// What the clip machine has learned for a client: approve/reject decisions and hand fixes made in Studio.
r.get('/api/clients/:id/learning', (req, b, p) => { const t = require('./video/taste'); const l = t.editLessons(p.id); return { ...t.summary(p.id), edits: l.edits || 0, fixed: l.changed || 0, endShift: l.pads?.endShift ?? null, startShift: l.pads?.startShift ?? null, linesCut: [...new Set(l.cutLines || [])].length, avoidStarts: l.avoidStarts || [] }; });
// Best shorts (winners.js): the formula the clip machine copies, and a library to add more top performers to.
r.get('/api/winners', () => require('./video/winners').list());
r.post('/api/winners/upload', async (req) => {
  const dir = path.join(paths.root, 'winners'); fs.mkdirSync(dir, { recursive: true });
  const { files, fields } = await receiveUpload(req, dir, { maxBytes: 2 * 1024 ** 3 });
  const W = require('./video/winners'); const out = [];
  for (const f of files) { const w = W.add({ file: f.path, title: files.length === 1 ? fields.title : null, views: files.length === 1 ? fields.views : null, by: actorOf(req) }); queue.enqueue('winners.measure', { id: w.id, file: f.path, title: w.title }, { actor: actorOf(req), title: `Measure ${w.title}` }); out.push(w); }
  events.publish('winners', {}); return out;
}, { raw: true });
r.patch('/api/winners/:id', (req, b, p) => { const W = require('./video/winners'); W.update(p.id, { ...(b.title != null ? { title: String(b.title).slice(0, 120) } : {}), ...(b.views != null ? { views: Number(b.views) || null } : {}) }); events.publish('winners', {}); return { ok: true }; });
r.del('/api/winners/:id', (req, b, p) => { require('./video/winners').remove(p.id); events.publish('winners', {}); return { ok: true }; });
// SEO lab: research files, stats and the title and description machine.
const seo = () => require('./seo');
r.get('/api/seo', () => seo().overview());
r.post('/api/seo/docs', (req, b) => { const files = Array.isArray(b.files) ? b.files : [b]; const out = files.map((f) => seo().addDoc({ name: f.name, text: f.text, actor: req.user?.name })); events.publish('seo', {}); return out; });
r.get('/api/seo/docs/:id', (req, b, p) => ({ ...must(ctx.store.get('seoDocs', p.id)), text: seo().docText(p.id) }));
r.del('/api/seo/docs/:id', (req, b, p) => { seo().removeDoc(p.id); events.publish('seo', {}); return { ok: true }; });
r.post('/api/seo/generate', async (req, b) => { const run = await seo().generate({ ...b, actor: req.user?.name }); events.publish('seo', {}); return run; });
r.post('/api/seo/score', (req, b) => seo().scoreTitle(String(b.title || ''), seo().patterns(), b.platform));
r.post('/api/seo/apply', (req, b) => { const c = seo().applyToClip(b); events.publish('clips', { id: c.id }); return c; });
r.del('/api/seo/runs/:id', (req, b, p) => { ctx.store.remove('seoRuns', p.id); events.publish('seo', {}); return { ok: true }; });
r.get('/api/bridge', () => require('./integrations/bridge').status());
r.get('/api/bridge/:site/history', (req, b, p) => require('./integrations/bridge').history(p.site));
r.post('/api/bridge/:site/open', (req, b, p) => { const br = require('./integrations/bridge'); if (!br.available()) throw new HttpError(400, 'This works in the Euclidean desktop app.'); return ctx.bridge.open(p.site); });
r.post('/api/bridge/:site/ask', async (req, b, p) => { const text = String(b.text || '').trim(); if (!text) throw new HttpError(400, 'Type a message first.'); try { return await require('./integrations/bridge').ask(p.site, text, { newChat: !!b.newChat, actor: actorOf(req) }); } catch (e) { throw new HttpError(400, e.message); } });
r.del('/api/bridge/:site/history', (req, b, p) => { const all = ctx.store.settings._bridgeChats || {}; delete all[p.site]; ctx.store.settings._bridgeChats = all; ctx.store.touch(); return { ok: true }; });
// New prospects: scouted leads wait here with a short blurb until a founder sends them on to packages (or skips them).
r.get('/api/outreach/:lane/new', (req, b, p) => ctx.store.all('prospects', (x) => (p.lane === 'political' ? x.type === 'political' : x.type !== 'political') && x.triage === 'pending').reverse().map((x) => ({ id: x.id, name: x.name, type: x.type, office: x.location || '', why: x.why || '', angle: x.angle || '', contact: x.publicContact || '', handle: x.handle || '', followers: x.followers || null, platforms: x.platforms || [], confidence: x.confidence || '', source: x.source || '', query: x.query || '', createdAt: x.createdAt })));
r.post('/api/outreach/:lane/new/approve', (req, b, p) => {
  let n = 0;
  for (const id of [].concat(b.ids || []).slice(0, 500)) {
    const x = ctx.store.get('prospects', id); if (!x || x.triage !== 'pending') continue;
    ctx.store.update('prospects', id, { triage: 'approved' });
    if (x.type === 'political') queue.enqueue('political.package', { prospectId: id, name: x.name }, { actor: actorOf(req), priority: 4, dedupeKey: `polpkg:${id}` });
    else queue.enqueue('creator.outreach', { prospectId: id, name: x.name }, { actor: actorOf(req), priority: 5, dedupeKey: `crout:${id}` });
    n++;
  }
  events.publish('prospects', {});
  return { ok: true, started: n };
});
// Small-business scout (Outreach → Local businesses): towns, kinds and what was found; POST starts a scout job.
r.get('/api/business', () => require('./outreach/business').overview());
r.post('/api/business/scout', (req, b) => {
  const towns = (Array.isArray(b.towns) ? b.towns : String(b.towns || '').split(',')).map((x) => String(x).trim()).filter(Boolean);
  if (towns.length) ctx.store.setSettings({ outreach: { business: { towns } } });
  return queue.enqueue('business.scout', { towns, kinds: b.kinds, radius: b.radius, max: b.max }, { actor: actorOf(req), dedupeKey: 'business.scout' });
});
r.post('/api/outreach/:lane/new/skip', (req, b, p) => {
  let n = 0;
  for (const id of [].concat(b.ids || []).slice(0, 500)) {
    const x = ctx.store.get('prospects', id); if (!x) continue;
    ctx.store.update('prospects', id, { triage: 'skipped', stage: 'lost', skippedAt: new Date().toISOString() });
    try { require('./outreach/learning').record('skipped', { lane: p.lane === 'political' ? 'political' : 'creators', prospectId: id, name: x.name, reason: String(b.reason || 'skipped at triage').slice(0, 200) }); } catch { /* best effort */ }
    n++;
  }
  events.publish('prospects', {});
  return { ok: true, skipped: n };
});
r.get('/api/production/health', (req) => require('./setup/production').health(req.query.clientId || null));
// Everything about one footage file: its steps, jobs, clips and any error.
r.get('/api/assets/:id/detail', (req, b, p) => {
  const a = must(ctx.store.get('assets', p.id));
  const jobs = ctx.store.all('jobs', (j) => j.payload?.assetId === a.id).slice(-12).map((j) => ({ id: j.id, type: j.type, title: j.title, status: j.status, progress: j.progress, note: j.note, error: j.error, at: j.finishedAt || j.startedAt || j.createdAt }));
  const clips = ctx.store.all('clips', (c) => c.assetId === a.id).map((c) => ({ id: c.id, title: c.title, status: c.status, start: c.start, end: c.end, keep: c.keep || null, currentVersion: c.currentVersion, versions: (c.versions || []).map((v) => ({ duration: v.duration })) }));
  const done = (t) => jobs.some((j) => j.type === t && j.status === 'done');
  const steps = [['Import', a.status !== 'importing' && !!a.info], ['Speech to text', !!a.transcript || done('transcribe')], ['Look through it', !!a.vision || done('analyze')], ['Find clips', clips.length > 0 || done('discover')], ['Make the shorts', clips.some((c) => !['draft', 'rendering', 'queued'].includes(c.status))]].map(([label, ok]) => ({ label, ok }));
  return { asset: { id: a.id, name: a.name, status: a.status, error: a.error || null, info: a.info, source: a.source, createdAt: a.createdAt, thumb: !!a.thumb, styleMix: a.styleMix || null, notes: a.notes || null }, steps, jobs, clips };
});
// Stop everything running for a footage file (optionally delete it).
r.post('/api/assets/:id/cancel', (req, b, p) => {
  const a = must(ctx.store.get('assets', p.id)); let n = 0;
  for (const j of ctx.store.all('jobs', (x) => x.payload?.assetId === a.id && ['queued', 'running'].includes(x.status))) { queue.cancel(j.id, actorOf(req)); n++; }
  if (b.remove) { ctx.store.remove('assets', a.id); audit.log(actorOf(req), 'footage.removed', { clientId: a.clientId, assetId: a.id }); }
  else ctx.store.update('assets', a.id, { error: 'Canceled' });
  events.publish('assets', { id: a.id });
  return { ok: true, canceled: n };
});
r.post('/api/clients/:id/broll', (req, b, p) => { const c = must(ctx.store.get('clients', p.id)); const count = (a) => ctx.store.all('clips', (x) => x.assetId === a.id && x.kind === 'broll').length; const a = ctx.store.all('assets', (x) => x.clientId === c.id && ['ready', 'waiting'].includes(x.status) && x.info?.hasVideo !== false).sort((x, y) => count(x) - count(y) || String(y.createdAt).localeCompare(String(x.createdAt)))[0]; if (!a) throw new HttpError(400, `${c.name} has no finished footage yet. Upload a video first.`); return require('./automation/pipeline').createBrollClip(a); });
r.post('/api/assets/:id/broll', (req, b, p) => { const a = must(ctx.store.get('assets', p.id)); if (!a.info?.hasVideo) throw new HttpError(400, 'This file has no picture to make a B-roll edit from.'); return require('./automation/pipeline').createBrollClip(a); });
// This video's own plan: { styleMix: { documentary: 2, story: 1 }, notes } (empty mix = the client's). Used when its clips are made.
function planOf(b) {
  const styles = require('./video/styles').PRESETS; const out = {};
  if (b.styleMix !== undefined) { const m = Object.fromEntries(Object.entries(b.styleMix || {}).map(([k, v]) => [k, Math.max(0, Math.min(10, Math.round(Number(v) || 0)))]).filter(([k, v]) => v > 0 && (styles[k] || k === 'custom'))); out.styleMix = Object.keys(m).length ? m : null; }
  if (b.notes !== undefined) out.notes = String(b.notes || '').trim().slice(0, 2000) || null;
  return out;
}
r.post('/api/assets/:id/plan', (req, b, p) => { must(ctx.store.get('assets', p.id)); const a = ctx.store.update('assets', p.id, planOf(b)); events.publish('assets', a); return a; });
// The footage inbox (server/automation/inbox.js): a Google Drive / Dropbox / OneDrive folder; videos dropped into a
// client's folder from the phone are imported to Production. GET = status; POST { folder, on, moveDone } (owner).
r.get('/api/inbox', () => require('./automation/inbox').status());
r.post('/api/inbox', (req, b) => {
  const set = {}; if (b.folder !== undefined) { const f = String(b.folder || '').trim(); if (f) { try { fs.mkdirSync(f, { recursive: true }); } catch { throw new HttpError(400, `Euclidean can't make or use ${f}. Choose another folder.`); } } set.folder = f; }
  if (b.on !== undefined) set.on = !!b.on; if (b.moveDone !== undefined) set.moveDone = !!b.moveDone;
  ctx.store.setSettings({ inbox: set }); const ib = require('./automation/inbox'); ib.ensureFolders(); return ib.status();
}, { roles: OWNER });
// Look through the inbox now (instead of within the minute).
r.post('/api/inbox/scan', async () => require('./automation/inbox').scan({ force: true }));
r.post('/api/assets/:id/process', (req, b, p) => {
  const a = must(ctx.store.get('assets', p.id));
  // Still importing/transcribing/analysing: mark it started, so clips are made the moment it's ready.
  if (!a.started && ctx.store.find('jobs', (j) => j.payload?.assetId === a.id && ['queued', 'running'].includes(j.status))) { ctx.store.update('assets', a.id, { started: true }); events.publish('assets', { id: a.id }); return { started: true, note: 'Clips will be made as soon as this video is ready' }; }
  // Stuck or failed import: run the import again, then transcription and clip finding.
  if (!a.info || a.status === 'importing') { ctx.store.update('assets', a.id, { error: null }); return queue.enqueue('ingest.file', { assetId: a.id, autoProcess: true }, { clientId: a.clientId, actor: actorOf(req), dedupeKey: `ingest:${a.id}:${Date.now()}`, priority: 6 }); }
  if (a.info && !a.info.hasVideo) throw new HttpError(400, 'This is an audio-only file, so there is no picture to make shorts from. Upload the video file (.mp4) instead.');
  // "Make clips" (or More clips): from now on this footage doesn't wait; clip length, count and AI tips are read now.
  // This video's own styles and notes can come along (the phone / the footage panel): saved on the footage first.
  if (b.styleMix || b.notes != null) ctx.store.update('assets', a.id, planOf(b));
  ctx.store.update('assets', a.id, { error: null, started: true, exhausted: false, ...(a.status === 'waiting' ? { status: 'ready' } : {}) });
  if (!a.transcript && a.info?.hasAudio) return queue.enqueue('transcribe', { assetId: a.id, thenDiscover: true }, { clientId: a.clientId, actor: actorOf(req), dedupeKey: `transcribe:${a.id}` });
  // fresh: Re-clip footage → "best moments, made again" (the old clips' moments can be picked again; the old clips stay).
  return queue.enqueue('discover', { assetId: a.id, count: b.count, fresh: !!b.fresh }, { clientId: a.clientId, actor: actorOf(req) });
});
r.get('/api/assets/:id/media', (req, res, p) => serveFile(req, res, must(ctx.store.get('assets', p.id)).path), { stream: true });
r.get('/api/assets/:id/thumb', (req, res, p) => { const a = must(ctx.store.get('assets', p.id)); return a.thumb ? serveFile(req, res, a.thumb, { cache: true }) : send(res, 404, {}); }, { stream: true });
r.get('/api/assets/:id/filmstrip', (req, res, p) => { const a = must(ctx.store.get('assets', p.id)); return a.filmstrip ? serveFile(req, res, a.filmstrip, { cache: true }) : send(res, 404, {}); }, { stream: true });
r.get('/api/assets/:id/waveform', (req, b, p) => { const a = must(ctx.store.get('assets', p.id)); const f = path.join(a.workDir, 'waveform.json'); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; });
r.get('/api/assets/:id/shots', (req, b, p) => { const a = must(ctx.store.get('assets', p.id)); const v = require('./video/vision').cached(a.path, a.workDir); return v ? { engine: v.engine, at: v.at, shots: v.shots.map(({ frame, ...x }, i) => ({ ...x, n: i + 1, hasFrame: !!frame && fs.existsSync(frame) })) } : { shots: [] }; });
r.get('/api/assets/:id/shot/:n', (req, res, p) => { const a = must(ctx.store.get('assets', p.id)); const v = require('./video/vision').cached(a.path, a.workDir); const f = v?.shots?.[Number(p.n) - 1]?.frame; return f && paths.inside(a.workDir, f) ? serveFile(req, res, f, { cache: true }) : send(res, 404, {}); }, { stream: true });
r.post('/api/assets/:id/look', (req, b, p) => { const a = must(ctx.store.get('assets', p.id)); return queue.enqueue('video.look', { assetId: a.id }, { actor: actorOf(req), dedupeKey: `look:${a.id}` }); });
// Full transcript as plain text or subtitles (.srt), to read, copy or download.
r.get('/api/assets/:id/transcript-file/:fmt', (req, res, p) => {
  const a = must(ctx.store.get('assets', p.id)); const t = require('./jobs/handlers').loadTranscript(a);
  if (!t) return send(res, 404, { error: 'No transcript yet. Press "Make transcript" on the video.' });
  const base = String(a.name).replace(/\.[^.]+$/, '').replace(/[^\w .()-]/g, '').slice(0, 80) || 'transcript';
  const stamp = (s) => { const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const x = Math.floor(s % 60); return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(x).padStart(2, '0')}`; };
  let body; let type;
  if (p.fmt === 'srt') { body = captions.buildSrt({ words: t.words || [], range: { start: 0, end: a.info?.duration || 1e9 }, style: { uppercase: false, punctuation: true, wordsPerLine: 8 } }); type = 'application/x-subrip'; }
  else { body = (t.segments || []).map((s) => `[${stamp(s.s)}] ${s.t}`).join('\n') || t.text || ''; type = 'text/plain; charset=utf-8'; }
  res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': `${req.query.download ? 'attachment' : 'inline'}; filename="${base}.${p.fmt === 'srt' ? 'srt' : 'txt'}"`, 'Cache-Control': 'no-store' });
  return res.end(body);
}, { stream: true });
r.post('/api/assets/:id/transcribe', (req, b, p) => { const a = must(ctx.store.get('assets', p.id)); if (a.info && !a.info.hasAudio) throw new HttpError(400, 'This video has no sound to transcribe.'); try { fs.unlinkSync(path.join(a.workDir, `${a.id}.transcript.json`)); } catch { /* none yet */ } /* a fresh transcript (new timing fixes) */ return queue.enqueue('transcribe', { assetId: a.id }, { clientId: a.clientId, actor: actorOf(req), dedupeKey: `transcribe:${a.id}:${Date.now()}` }); });
r.get('/api/assets/:id/transcript', (req, b, p) => { const a = must(ctx.store.get('assets', p.id)); const t = require('./jobs/handlers').loadTranscript(a); return t ? { ...t, wordsRaw: undefined, captionTiming: a.captionTiming === 'aligned' ? 'aligned' : 'raw' } : { words: [], segments: [], captionTiming: a.captionTiming === 'aligned' ? 'aligned' : 'raw' }; });
// Caption timing per video: 'raw' (exactly as Whisper heard it, precise word times; the default) or 'aligned' (also
// shifted to the loudness). Switching re-renders this video's clips that aren't published, to compare on real footage.
r.post('/api/assets/:id/caption-timing', (req, b, p) => {
  const a = must(ctx.store.get('assets', p.id)); const mode = b.mode === 'raw' ? 'raw' : 'aligned';
  ctx.store.update('assets', a.id, { captionTiming: mode });
  const clips = ctx.store.all('clips', (c) => c.assetId === a.id && !['published', 'rendering'].includes(c.status) && c.kind !== 'broll' && c.kind !== 'story' && !c.postId);
  for (const c of clips) pipeline.requestRender(c, { reason: 'caption timing' });
  events.publish('assets', { id: a.id }); events.publish('clips', {});
  return { ok: true, mode, rerendering: clips.length };
});
r.del('/api/assets/:id', (req, b, p) => { const a = must(ctx.store.get('assets', p.id)); ctx.store.remove('assets', a.id); audit.log(actorOf(req), 'footage.removed', { clientId: a.clientId, assetId: a.id }); return { ok: true }; }, { roles: OWNER });

// ------------------------------------------------------------ clips
function clipView(c) {
  const v = c.versions?.[c.currentVersion - 1];
  return { ...c, client: ctx.store.get('clients', c.clientId)?.name, asset: ctx.store.get('assets', c.assetId)?.name, current: v ? { n: v.n, duration: v.duration, qc: v.qc, renderedAt: v.renderedAt, captioned: v.captioned, encoder: v.encoder } : null, post: c.postId ? ctx.store.get('posts', c.postId) : null };
}
r.get('/api/clips', (req) => ctx.store.all('clips', (c) => (!req.query.clientId || c.clientId === req.query.clientId) && (!req.query.status || req.query.status.split(',').includes(c.status))).slice(-Number(req.query.limit || 200)).reverse().map(clipView));
r.get('/api/clips/:id', (req, b, p) => clipView(must(ctx.store.get('clips', p.id))));
r.patch('/api/clips/:id', (req, b, p) => {
  const c = must(ctx.store.get('clips', p.id)); const patch = {};
  for (const k of ['title', 'hook', 'caption', 'hashtags', 'start', 'end', 'reframe', 'focusX', 'silenceCut', 'retakeCut', 'punchIns', 'music']) if (b[k] !== undefined) patch[k] = b[k];
  if (b.style !== undefined) patch.style = b.style ? pipeline.sanitizeStyle(b.style) : null;
  if (b.voiceVol !== undefined) patch.voiceVol = Math.max(0, Math.min(2, Number(b.voiceVol) || 0));
  if (b.voiceClean !== undefined) patch.voiceClean = ['off', 'clean', 'isolate'].includes(b.voiceClean) ? b.voiceClean : null; // null = the client's setting
  if (b.musicVol !== undefined) patch.musicVol = b.musicVol === null ? null : Math.max(0, Math.min(1, Number(b.musicVol) || 0));
  if (b.musicTrack !== undefined) patch.musicTrack = b.musicTrack && /^(own|lib|gen)\/[a-z]+\/[^\\/]+$/.test(b.musicTrack) ? b.musicTrack : 'auto';
  if (b.visualCuts !== undefined) patch.visualCuts = !!b.visualCuts;
  if (b.wide !== undefined) patch.wide = !!b.wide;
  if (b.keywords !== undefined) patch.keywords = Array.isArray(b.keywords) ? [...new Set(b.keywords.map((w) => String(w).toLowerCase().replace(/[^a-z0-9$%']/g, '')).filter(Boolean))].slice(0, 300) : null;
  if (patch.music !== undefined) patch.music = ['auto', 'off', ...require('./video/music').CLIP_MOODS].includes(patch.music) ? patch.music : 'auto'; // this clip's own caption look (over the client's)
  const u = ctx.store.update('clips', c.id, patch);
  if (c.postId && (patch.title || patch.caption || patch.hashtags)) ctx.store.update('posts', c.postId, { title: u.title, caption: u.caption, hashtags: u.hashtags });
  events.publish('clips', { id: c.id });
  return clipView(u);
});
// Caption words for one clip, as editable lines; saving rewrites the footage transcript in that range (timing kept or spread evenly).
const transcriptFile = (a) => path.join(a.workDir, `${a.id}.transcript.json`);
r.get('/api/clips/:id/lines', (req, b, p) => {
  const c = must(ctx.store.get('clips', p.id)); const a = must(ctx.store.get('assets', c.assetId));
  let t = null; try { t = JSON.parse(fs.readFileSync(transcriptFile(a), 'utf8')); } catch { return { lines: [] }; }
  const words = (t.words || []).filter((w) => w.e > c.start && w.s < c.end);
  const lines = []; let cur = null;
  for (const w of words) { if (!cur || cur.n >= 9 || w.s - cur.e > 0.8) { if (cur) lines.push(cur); cur = { s: w.s, e: w.e, text: w.w, n: 1 }; } else { cur.e = w.e; cur.text += ` ${w.w}`; cur.n++; } if (/[.!?]$/.test(w.w)) { lines.push(cur); cur = null; } }
  if (cur) lines.push(cur);
  return { lines: lines.map((l) => ({ ...l, s: Math.round(l.s * 1000) / 1000, e: Math.round(l.e * 1000) / 1000 })) };
});
// Auto-picked highlight words for a clip (numbers, names, strong words).
// Keywords worth highlighting in any caption text (Studio's "Pick keywords for me").
r.post('/api/captions/keywords', (req, b) => ({ keywords: require('./video/captions').autoKeywords(String(b?.text || '').split(/\s+/).filter(Boolean).slice(0, 5000).map((w) => ({ w }))) }));
r.get('/api/clips/:id/keywords/auto', (req, b, p) => {
  const c = must(ctx.store.get('clips', p.id)); const a = must(ctx.store.get('assets', c.assetId));
  let t = null; try { t = JSON.parse(fs.readFileSync(transcriptFile(a), 'utf8')); } catch { return { keywords: [] }; }
  return { keywords: require('./video/captions').autoKeywords((t.words || []).filter((w) => w.e > c.start && w.s < c.end)) };
});
r.put('/api/clips/:id/lines', (req, b, p) => {
  const c = must(ctx.store.get('clips', p.id)); const a = must(ctx.store.get('assets', c.assetId));
  const f = transcriptFile(a); let t; try { t = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { throw new HttpError(400, 'This video has no transcript yet.'); }
  let words = t.words || []; let changed = 0;
  for (const l of (Array.isArray(b.lines) ? b.lines : []).slice(0, 400)) {
    const s = Number(l.s); const e = Number(l.e); if (!(e > s) || s < c.start - 1 || e > c.end + 1) continue;
    const idx = words.map((w, i) => (w.s >= s - 0.01 && w.e <= e + 0.01 ? i : -1)).filter((i) => i >= 0); if (!idx.length) continue;
    const old = idx.map((i) => words[i]); const toks = String(l.text || '').replace(/[{}\\]/g, '').split(/\s+/).filter(Boolean).slice(0, 60);
    if (toks.join(' ') === old.map((w) => w.w).join(' ')) continue;
    const fresh = toks.length === old.length ? toks.map((w, i) => ({ ...old[i], w })) : toks.map((w, i) => ({ w, s: s + ((e - s) * i) / toks.length, e: s + ((e - s) * (i + 1)) / toks.length }));
    words = [...words.slice(0, idx[0]), ...fresh, ...words.slice(idx[idx.length - 1] + 1)]; changed++;
  }
  if (changed) { t.words = words; t.text = words.map((w) => w.w).join(' '); fs.writeFileSync(f, JSON.stringify(t)); audit.log(actorOf(req), 'transcript.edited', { assetId: a.id, clipId: c.id, lines: changed }); }
  return { ok: true, changed };
});
// Delete a clip: stops its renders, removes its approvals, unpublished post and rendered files.
r.del('/api/clips/:id', (req, b, p) => {
  const c = must(ctx.store.get('clips', p.id));
  for (const j of ctx.store.all('jobs', (x) => x.payload?.clipId === c.id && ['queued', 'running'].includes(x.status))) queue.cancel(j.id, actorOf(req));
  for (const a of ctx.store.all('approvals', (x) => x.kind === 'clip' && x.refId === c.id)) ctx.store.remove('approvals', a.id);
  if (c.postId) { const post = ctx.store.get('posts', c.postId); if (post && post.status !== 'published') ctx.store.remove('posts', post.id); }
  try { fs.rmSync(paths.clientDir(c.clientId, 'renders', c.id), { recursive: true, force: true }); } catch { /* files already gone */ }
  ctx.store.remove('clips', c.id);
  audit.log(actorOf(req), 'clip.deleted', { clientId: c.clientId, clipId: c.id, title: c.title });
  events.publish('clips', { id: c.id }); events.publish('approvals', {}); events.publish('posts', {});
  return { ok: true };
});
// GrokBots by email: your bots, tasks sent to them and their answers.
r.get('/api/grokbots', () => ({ bots: require('./integrations/grokbots').bots(), budget: require('./integrations/grokbots').budget(), tasks: ctx.store.all('botTasks').slice(-50).reverse(), emailReady: require('./integrations/email').configured() }));
r.put('/api/grokbots', (req, b) => { const list = (Array.isArray(b.bots) ? b.bots : []).map((x) => ({ name: String(x.name || '').slice(0, 40) || 'GrokBot', email: String(x.email || '').trim().slice(0, 120), role: String(x.role || '').slice(0, 80) })).filter((x) => /.+@.+\..+/.test(x.email)).slice(0, 12); ctx.store.setSettings({ grokbots: { list, weeklyCap: b.weeklyCap != null ? Math.max(0, Math.min(500, Math.round(Number(b.weeklyCap) || 0))) : ctx.setting('grokbots.weeklyCap', 15) } }); return { bots: list, budget: require('./integrations/grokbots').budget() }; }, { roles: OWNER });
r.post('/api/grokbots/task', (req, b) => require('./integrations/grokbots').send({ bot: b.bot, task: String(b.task || '').trim() || (() => { throw new HttpError(400, 'Write the task first.'); })(), title: b.title, actor: actorOf(req) }));
r.del('/api/grokbots/task/:id', (req, b, p) => { ctx.store.remove('botTasks', p.id); return { ok: true }; });
// Music catalog: every track by mood, a preview, and a button to download more free music.
// How much bigger the subtitle renderer's size number is than the browser's for each font, so previews draw at the rendered size.
r.get('/api/fonts/scale', () => { const fn = require('./video/fontnames'); const HEAVY = require('./video/captions').HEAVY; return Object.fromEntries(Object.keys(fn.fonts()).map((f) => [f, Math.round(fn.emFit(f, HEAVY.has(f)).k * 1000) / 1000])); });
r.get('/api/music/catalog', () => ({ moods: require('./video/music').catalog() }));
r.get('/api/music/play', async (req, res) => { const f = await require('./video/music').resolve(req.query.id); return f ? serveFile(req, res, f) : send(res, 404, { error: 'Not found' }); }, { stream: true });
// Studio's music library: the file for a catalog track, so it can be added to a project like any other audio.
r.post('/api/music/file', async (req, b) => { const f = await require('./video/music').resolve(b?.id); if (!f) throw new HttpError(404, 'That track is gone. Press "Get more free music" or pick another.'); return { path: f }; });
r.post('/api/music/fill', (req) => queue.enqueue('music.fill', {}, { actor: actorOf(req), dedupeKey: 'music.fill' }));
r.post('/api/music/dark', (req) => queue.enqueue('music.dark', {}, { actor: actorOf(req), dedupeKey: 'music.dark' }));
/** Render one of the AI's trial openings (different hook and/or start) as the clip's next version. */
r.post('/api/clips/:id/trial', (req, b, p) => {
  const c = must(ctx.store.get('clips', p.id)); const t = (c.trials || [])[Number(b.i)]; if (!t) throw new HttpError(404, 'Trial not found');
  const prev = { hook: c.hook, start: c.start };
  ctx.store.update('clips', c.id, { hook: t.hook, start: t.start ?? c.start, trials: c.trials.map((x, j) => (j === Number(b.i) ? { ...prev, name: 'Original opening', test: 'The first version' } : x)) });
  events.publish('clips', { id: c.id });
  return pipeline.requestRender(ctx.store.get('clips', c.id), { reason: `trial: ${t.name}` });
});
r.post('/api/clips/:id/render', (req, b, p) => { const c = must(ctx.store.get('clips', p.id)); return pipeline.requestRender(c, { reason: 'manual' }); });
r.post('/api/clips/:id/decide', (req, b, p) => clipView(pipeline.decideClip(p.id, b.decision, { actor: actorOf(req), note: b.note || '', stage: b.stage })));
r.post('/api/clips/:id/version', (req, b, p) => { const c = must(ctx.store.get('clips', p.id)); const n = Number(b.n); if (!c.versions[n - 1]) throw new HttpError(400, 'No such version'); return clipView(ctx.store.update('clips', c.id, { currentVersion: n })); });
function versionFile(c, req, kind) {
  const n = Number(req.query.v || c.currentVersion); const v = must(c.versions?.[n - 1], 'Not rendered yet');
  return { mp4: v.path, wide: v.wide, thumb: v.thumb, srt: v.srt, velo: v.velo, xml: v.xml }[kind];
}
r.get('/api/clips/:id/video', (req, res, p) => serveFile(req, res, versionFile(must(ctx.store.get('clips', p.id)), req, 'mp4')), { stream: true });
r.get('/api/clips/:id/wide', (req, res, p) => serveFile(req, res, must(versionFile(must(ctx.store.get('clips', p.id)), req, 'wide'), 'No full-frame version yet')), { stream: true });
r.get('/api/clips/:id/thumb', (req, res, p) => serveFile(req, res, versionFile(must(ctx.store.get('clips', p.id)), req, 'thumb'), { cache: true }), { stream: true });
r.get('/api/clips/:id/download/:kind', (req, res, p) => { const c = must(ctx.store.get('clips', p.id)); const f = must(versionFile(c, req, p.kind), 'No such file'); return serveFile(req, res, f, { download: `${c.ref}-${path.basename(f)}` }); }, { stream: true });
r.post('/api/clips/:id/premiere', (req, b, p) => { const c = must(ctx.store.get('clips', p.id)); return queue.enqueue('premiere.handoff', { clipId: c.id, reason: 'manual' }, { clientId: c.clientId, actor: actorOf(req), title: `Premiere edit: ${c.title}` }); });
r.post('/api/clips/:id/open-velo', (req, b, p) => {
  const c = must(ctx.store.get('clips', p.id)); const f = versionFile(c, req, 'velo');
  const velo = ctx.setting('tools.veloPath', '');
  if (velo && fs.existsSync(velo)) { spawn(velo, [f], { detached: true, stdio: 'ignore' }).unref(); return { ok: true, opened: 'velo' }; }
  if (ctx.openPath) { ctx.openPath(f); return { ok: true, opened: 'default' }; }
  throw new HttpError(400, 'Set the Velo executable path in Settings → System to open projects in Velo');
});
r.post('/api/clips/:id/studio', async (req, b, p) => {
  const c = must(ctx.store.get('clips', p.id)); const a = must(ctx.store.get('assets', c.assetId), 'The footage for this clip is gone'); const client = ctx.store.get('clients', c.clientId);
  const v = c.versions?.[(c.currentVersion || c.versions?.length || 1) - 1];
  // Music files' lengths, so their clips can be trimmed and slid in Studio.
  const durOf = async (files) => Object.fromEntries(await Promise.all([...new Set(files.filter((f) => f && fs.existsSync(f)))].map(async (f) => [f, (await require('./video/ffmpeg').probe(f).catch(() => null))?.duration || 600])));
  let data;
  if ((c.kind === 'broll' || c.kind === 'story') && v?.broll?.segs?.length) {
    // A B-roll or Story edit opens as its real cut: its shots, its music on its own track, its text lines as titles.
    const file = v.broll.musicFile && fs.existsSync(v.broll.musicFile) ? v.broll.musicFile : null; const total = v.broll.total || v.duration;
    const music = file ? { volume: Number(c.musicVol ?? 0.9), cues: [{ file, start: 0, end: total, offset: v.broll.musicStart || 0, vol: 1 }], durations: await durOf([file]) } : null;
    data = exporters.toVeloEdit({ name: c.title, source: a.path, info: a.info, segs: v.broll.segs, cuts: v.broll.cuts, total, music, lines: v.story?.lines || [], when: v.story?.when || [], look: c.storyLook || null });
  } else {
    const words = require('./jobs/handlers').loadTranscript(a)?.words || [];
    // The clip's cut: saved with the render; for clips rendered before that, worked out the same way the render does
    // (kept lines, pauses and repeated takes cut), so Studio never opens a longer, less edited version.
    let segs = v?.segs || null;
    if (!segs) {
      const pauses = await require('./jobs/handlers').pausesFor(a).catch(() => null);
      try { segs = require('./video/render').cutSegments({ start: c.start, end: c.end, words, fps: a.info?.fps, plan: { keep: c.keep || [], silenceCut: c.silenceCut !== false, tight: !!c.tightCuts, silences: pauses || [], retakeCut: client?.production?.retakeCut !== false && c.retakeCut !== false } }); } catch { segs = c.keep?.length ? c.keep : null; }
    }
    // Clips rendered before the music file was saved: find their track in the music library by mood and name.
    const libFile = (x) => (x.mood && x.track ? path.join(paths.root, 'music', String(x.mood), path.basename(String(x.track))) : null);
    const cues = (v?.music?.cues || []).map((x) => ({ ...x, file: x.file || libFile(x) })).filter((x) => x.file && fs.existsSync(x.file));
    const music = cues.length ? { volume: v.music.volume ?? 0.3, cues, durations: await durOf(cues.map((x) => x.file)) } : null;
    data = exporters.toVelo({ name: c.title, source: a.path, info: a.info, range: { start: c.start, end: c.end }, words, style: { ...(client.style || {}), ...(c.style || {}) }, hook: c.hook, focusX: c.focusX, covers: v?.covers || [], keywords: c.keywords, music, segs, punchIns: c.punchIns || [] });
  }
  // The machine's own cut, kept so an export from Studio can be compared with it (what the editor fixed by hand).
  const origSegs = c.kind === 'broll' || c.kind === 'story' ? null : (data?.sequences?.[0] ? require('./video/taste').projectRanges(data) : null);
  return ctx.store.insert('projects', { name: `#${c.ref} ${c.title}`, clientId: c.clientId, clipId: c.id, origSegs, data, exports: [] });
});

// ------------------------------------------------------------ approvals
r.get('/api/approvals', (req) => {
  const status = req.query.status || 'pending';
  return ctx.store.all('approvals', (a) => status === 'all' || a.status === status).reverse().map((a) => {
    const ref = a.kind === 'clip' ? ctx.store.get('clips', a.refId) : a.kind === 'message' ? ctx.store.get('messages', a.refId) : null;
    const who = a.kind === 'message' && ref ? ctx.store.get('contacts', ref.contactId) : null;
    const extra = a.kind === 'message' && ref ? { contact: who?.name, contactRole: who?.role || null, channel: ref.channel, body: ref.body, subject: ref.subject } : {};
    return { ...a, client: a.clientId ? ctx.store.get('clients', a.clientId)?.name : null, ref: ref ? (a.kind === 'clip' ? clipView(ref) : ref) : null, ...extra };
  }).filter((a) => a.ref);
});

// ------------------------------------------------------------ posts
r.get('/api/posts', (req) => ctx.store.all('posts', (p) => (!req.query.clientId || p.clientId === req.query.clientId) && (!req.query.status || req.query.status.split(',').includes(p.status))).map((p) => ({ ...p, client: ctx.store.get('clients', p.clientId)?.name, ref: ctx.store.get('clips', p.clipId)?.ref })));
r.post('/api/posts/:id/unschedule', (req, b, p) => { pipeline.unschedule(p.id, actorOf(req)); return { ok: true }; });
r.post('/api/posts/:id/reschedule', (req, b, p) => {
  const post = must(ctx.store.get('posts', p.id)); if (!['scheduled', 'held'].includes(post.status)) throw new HttpError(400, `This post is ${post.status}, so it can't be moved.`);
  const at = new Date(b.at); if (isNaN(at) || at < new Date()) throw new HttpError(400, 'Pick a time that is still to come.');
  ctx.store.update('posts', post.id, { scheduledAt: at.toISOString(), platforms: b.platforms || post.platforms });
  // A post on hold (the Calendar lets you drag those too): with the hold still on it stays on hold at its new time;
  // with the hold off it goes back on the schedule.
  if (post.status === 'held') { const Y = require('./automation/youtube-posts'); if (!Y.onHold()) Y.schedule(ctx.store.update('posts', post.id, { status: 'scheduled', note: null })); }
  const job = ctx.store.find('jobs', (j) => j.dedupeKey === `publish:${post.id}` && j.status === 'queued');
  if (job) ctx.store.update('jobs', job.id, { runAt: new Date(at.getTime() - 15 * 60000).toISOString() });
  audit.log(actorOf(req), 'post.rescheduled', { postId: post.id, clientId: post.clientId, at: at.toISOString() });
  events.publish('posts', { id: post.id });
  return ctx.store.get('posts', post.id);
});
// YouTube posts from inside Euclidean (server/automation/youtube-posts.js): the safety hold, each post's channel, time,
// title, description, tags, privacy and thumbnail, and Studio → Send to Approved.
r.get('/api/publishing/hold', () => { const Y = require('./automation/youtube-posts'); return { hold: Y.onHold(), environment: ctx.setting('environment', 'test'), held: ctx.store.all('posts', (x) => x.status === 'held').length, channels: Y.channels() }; });
r.post('/api/publishing/hold', (req, b) => require('./automation/youtube-posts').setHold(b.on !== false, actorOf(req)), { roles: OWNER });
r.get('/api/youtube/channels', () => require('./automation/youtube-posts').channels());
r.post('/api/clips/:id/youtube', async (req, b, p) => { try { return await require('./automation/youtube-posts').save(p.id, b, actorOf(req)); } catch (e) { throw new HttpError(e.status || 400, e.message); } });
r.get('/api/clips/:id/frame', async (req, res, p) => { try { return serveFile(req, res, await require('./automation/youtube-posts').frame(p.id, Number(req.query.at) || 0), { cache: true }); } catch (e) { return send(res, e.status || 400, { error: e.message }); } }, { stream: true });
r.post('/api/clips/:id/youtube/thumb', async (req, b, p) => {
  const clip = must(ctx.store.get('clips', p.id));
  const { files } = await receiveUpload(req, paths.clientDir(clip.clientId, 'thumbnails'), { maxBytes: 2 * 1024 ** 2 });
  const f = files.find((x) => /\.(jpe?g|png)$/i.test(x.path)); if (!f) throw new HttpError(400, 'Pick a JPG or PNG image under 2 MB.');
  return require('./automation/youtube-posts').save(p.id, { thumbFile: f.path }, actorOf(req));
}, { raw: true });
r.get('/api/posts/:id/thumb', (req, res, p) => { const post = must(ctx.store.get('posts', p.id)); if (!post.yt?.thumb || !fs.existsSync(post.yt.thumb)) return send(res, 404, { error: 'No thumbnail' }); return serveFile(req, res, post.yt.thumb); }, { stream: true });
r.post('/api/posts/:id/publish-now', (req, b, p) => { try { return require('./automation/youtube-posts').publishNow(p.id, actorOf(req)); } catch (e) { throw new HttpError(e.status || 400, e.message); } }, { roles: OWNER });
r.get('/api/posts/:id/package', (req, res, p) => { const post = must(ctx.store.get('posts', p.id)); if (post.packagePath && ctx.revealFile) ctx.revealFile(post.packagePath); return send(res, 200, { path: post.packagePath || null }); }, { stream: true });

// ------------------------------------------------------------ jobs / queue
r.get('/api/jobs', (req) => ctx.store.all('jobs', (j) => (!req.query.status || req.query.status.split(',').includes(j.status)) && (!req.query.clientId || j.clientId === req.query.clientId)).slice(-Number(req.query.limit || 300)).reverse().map(queue.slim));
r.get('/api/jobs/:id', (req, b, p) => must(ctx.store.get('jobs', p.id)));
r.post('/api/jobs/:id/cancel', (req, b, p) => must(queue.cancel(p.id, actorOf(req))));
r.post('/api/jobs/:id/retry', (req, b, p) => must(queue.retry(p.id)));
r.post('/api/queue/pause', (req) => { queue.setPaused(true); ctx.store.setSettings({ _paused: true }); audit.log(actorOf(req), 'automation.paused', {}, 'warn'); return queue.stats(); });
r.post('/api/queue/resume', (req) => { queue.setPaused(false); ctx.store.setSettings({ _paused: false }); audit.log(actorOf(req), 'automation.resumed', {}); return queue.stats(); });
r.get('/api/queue/stats', () => queue.stats());

// ------------------------------------------------------------ computer-use agents (Astra)
function workOrder(job) {
  const clip = ctx.store.get('clips', job.payload.clipId); const asset = clip && ctx.store.get('assets', clip.assetId); const client = clip && ctx.store.get('clients', clip.clientId);
  if (!clip) return null;
  const dir = paths.clientDir(client.id, 'premiere', job.id);
  const words = require('./jobs/handlers').loadTranscript(asset)?.words || [];
  const range = { start: clip.start, end: clip.end };
  const xml = path.join(dir, 'sequence.xml'); const srt = path.join(dir, 'captions.srt'); const brief = path.join(dir, 'brief.txt');
  if (!fs.existsSync(xml)) {
    fs.writeFileSync(xml, exporters.toFcpXml({ name: `${client.name} #${clip.ref}`, source: asset.path, info: asset.info, range }));
    fs.writeFileSync(srt, captions.buildSrt({ words, range, style: client.style }));
    const mem = (client.memory || []).filter((m) => m.active !== false).map((m) => `- ${m.text}`).join('\n');
    fs.writeFileSync(brief, [`CLIENT: ${client.name} (${client.type})`, `CLIP #${clip.ref}: ${clip.title}`, `HOOK (on-screen, first 3s): ${clip.hook || '(none)'}`, `SOURCE: ${asset.path}`, `RANGE: ${range.start.toFixed(2)}s – ${range.end.toFixed(2)}s`, `FORMAT: 1080×1920, 30 fps, H.264, -14 LUFS`,
      `CAPTIONS: import captions.srt; style ${client.style.uppercase ? 'UPPERCASE' : 'sentence case'}, ${client.style.wordsPerLine} words/line, highlight ${client.style.highlight}`, `CLIENT PREFERENCES:\n${mem || '- none recorded'}`,
      clip.feedback?.length ? `LATEST FEEDBACK: ${clip.feedback[clip.feedback.length - 1].text}` : '', `EXPORT TO: ${path.join(dir, 'output.mp4')}`].filter(Boolean).join('\n'));
  }
  const files = ['sequence.xml', 'captions.srt', 'brief.txt'].map((n) => ({ name: n, path: path.join(dir, n), url: `/api/agent/jobs/${job.id}/files/${n}` }));
  return { jobId: job.id, clipId: clip.id, ref: clip.ref, client: client.name, title: clip.title, source: asset.path, range, files, outputPath: path.join(dir, 'output.mp4'), brief: fs.readFileSync(brief, 'utf8'), instructions: 'In Premiere Pro: File → Import sequence.xml, open the sequence, import captions.srt onto a caption track, apply the brief, then File → Export → Media (H.264, Match Source 1080×1920) to outputPath. Call /complete when the file is written.' };
}
r.get('/api/agent/next', (req) => {
  const cap = req.query.capability || 'premiere';
  handoff.touch(req.user.name, cap);
  const job = ctx.store.all('jobs', (j) => j.status === 'waiting_agent' && j.type === 'premiere.handoff').sort((a, b) => b.priority - a.priority || a.createdAt.localeCompare(b.createdAt))[0];
  if (!job) return { job: null };
  ctx.store.update('jobs', job.id, { status: 'running', workerId: `agent:${req.user.name}`, startedAt: now(), attempts: job.attempts + 1, note: `Claimed by ${req.user.name}` });
  queue.publish(ctx.store.get('jobs', job.id));
  audit.log(`agent:${req.user.name}`, 'agent.claimed', { jobId: job.id, clientId: job.clientId });
  return { job: workOrder(job) };
}, { roles: AGENT });
r.get('/api/agent/jobs/:id/files/:name', (req, res, p) => {
  const job = must(ctx.store.get('jobs', p.id)); const clip = ctx.store.get('clips', job.payload.clipId);
  const f = path.join(paths.clientDir(clip.clientId, 'premiere', job.id), path.basename(p.name));
  return serveFile(req, res, f, { download: path.basename(f) });
}, { roles: AGENT, stream: true });
r.post('/api/agent/jobs/:id/progress', (req, b, p) => { const j = must(ctx.store.get('jobs', p.id)); handoff.touch(req.user.name, 'premiere'); j.progress = Math.max(0, Math.min(1, Number(b.progress) || 0)); j.note = String(b.note || '').slice(0, 200); queue.publish(j); return { ok: true }; }, { roles: AGENT });
r.post('/api/agent/jobs/:id/complete', async (req, b, p) => {
  const job = must(ctx.store.get('jobs', p.id)); const clip = must(ctx.store.get('clips', job.payload.clipId));
  const out = b.outputPath; if (!out || !fs.existsSync(out)) throw new HttpError(400, `Output file not found: ${out}`);
  const qc = await ff.qualityCheck(out, { expectWidth: 1080, expectHeight: 1920, minSec: 3, maxSec: 180 });
  const dir = paths.clientDir(clip.clientId, 'renders', clip.id); const n = (clip.versions || []).length + 1;
  const dest = path.join(dir, `v${n}-premiere.mp4`); fs.copyFileSync(out, dest);
  const thumb = path.join(dir, `v${n}.jpg`); await ff.thumbnail(dest, thumb, 1.5, 405);
  const wo = path.join(paths.clientDir(clip.clientId, 'premiere', job.id));
  ctx.store.update('clips', clip.id, (c) => ({ versions: [...(c.versions || []), { n, path: dest, thumb, duration: qc.info.duration, renderedAt: now(), encoder: 'Adobe Premiere Pro', qc: { passed: qc.passed, issues: qc.issues }, srt: path.join(wo, 'captions.srt'), xml: path.join(wo, 'sequence.xml'), velo: null, editedBy: req.user.name, captioned: true }], currentVersion: n }));
  ctx.store.update('jobs', job.id, { status: 'done', progress: 1, finishedAt: now(), result: { outputPath: dest, qc: qc.passed }, note: 'Completed in Premiere' });
  queue.publish(ctx.store.get('jobs', job.id));
  audit.log(`agent:${req.user.name}`, 'agent.completed', { jobId: job.id, clientId: clip.clientId, clipId: clip.id });
  pipeline.afterQc(clip.id, qc);
  return { ok: true, qc };
}, { roles: AGENT });
r.post('/api/agent/jobs/:id/fail', (req, b, p) => {
  const job = must(ctx.store.get('jobs', p.id));
  const retry = job.attempts < job.maxAttempts;
  ctx.store.update('jobs', job.id, { status: retry ? 'waiting_agent' : 'failed', error: String(b.error || 'Agent reported failure'), note: retry ? 'Returned to the agent queue' : 'Failed', finishedAt: retry ? null : now() });
  if (!retry) { const clip = ctx.store.get('clips', job.payload.clipId); if (clip) { ctx.store.update('clips', clip.id, { status: 'review' }); } }
  queue.publish(ctx.store.get('jobs', job.id));
  audit.log(`agent:${req.user.name}`, 'agent.failed', { jobId: job.id, error: b.error }, 'warn');
  return { ok: true };
}, { roles: AGENT });
// Any agent can drive Euclidean with the same command list people use.
r.post('/api/agent/command', async (req, b) => { handoff.touch(req.user.name, 'command'); return commands.execute(String(b.text || ''), { actor: `agent:${req.user.name}`, viaAgent: true, clientId: b.clientId || null }); }, { roles: AGENT });
r.get('/api/agent/commands', () => commands.catalog(), { roles: AGENT });

// ------------------------------------------------------------ remote workers (editing desktop)
r.post('/api/workers/register', (req, b) => {
  const name = String(b.name || req.user.name).slice(0, 60);
  let w = ctx.store.find('workers', (x) => x.name === name);
  const data = { name, capabilities: b.capabilities || ['render.short'], specs: b.specs || {}, lastSeen: now(), userId: req.user.id };
  w = w ? ctx.store.update('workers', w.id, data) : ctx.store.insert('workers', data);
  return { workerId: w.id };
}, { roles: WORKER });
r.post('/api/workers/lease', (req, b) => {
  const w = must(ctx.store.get('workers', b.workerId), 'Unknown worker'); ctx.store.update('workers', w.id, { lastSeen: now(), resources: b.resources || null });
  const job = queue.lease(w.name, w.capabilities);
  if (!job) return { job: null };
  return { job: { id: job.id, type: job.type, spec: renderSpec(job) } };
}, { roles: WORKER });
function renderSpec(job) {
  const clip = ctx.store.get('clips', job.payload.clipId); const asset = ctx.store.get('assets', clip.assetId); const client = ctx.store.get('clients', clip.clientId);
  const t = require('./jobs/handlers').loadTranscript(asset);
  return { clipId: clip.id, title: clip.title, assetId: asset.id, sourceName: path.basename(asset.path), sourceSize: fs.statSync(asset.path).size, sourceUrl: `/api/workers/jobs/${job.id}/source`, info: asset.info, range: { start: clip.start, end: clip.end }, words: t?.words || [], style: client.style, hook: clip.hook, reframe: clip.reframe, focusX: clip.focusX, facePath: clip.faceTrack && clip.faceTrack.start === clip.start && clip.faceTrack.end === clip.end && clip.faceTrack.coverage >= 0.15 ? clip.faceTrack.path : null, graphics: client.graphics, plan: { silenceCut: clip.silenceCut && !!t, punchIns: clip.punchIns }, crf: ctx.setting('production.crf', 20), loudness: ctx.setting('production.loudnessLufs', -14) };
}
r.get('/api/workers/jobs/:id/source', (req, res, p) => { const job = must(ctx.store.get('jobs', p.id)); const clip = ctx.store.get('clips', job.payload.clipId); return serveFile(req, res, ctx.store.get('assets', clip.assetId).path); }, { roles: WORKER, stream: true });
r.post('/api/workers/jobs/:id/heartbeat', (req, b, p) => ({ ok: queue.heartbeat(p.id, b.worker, b.progress, b.note) }), { roles: WORKER });
r.post('/api/workers/jobs/:id/result', async (req, b, p) => {
  const job = must(ctx.store.get('jobs', p.id)); const clip = must(ctx.store.get('clips', job.payload.clipId));
  const dir = paths.clientDir(clip.clientId, 'renders', clip.id);
  const { files, fields } = await receiveUpload(req, dir);
  const mp4 = files.find((f) => f.name.endsWith('.mp4')); if (!mp4) throw new HttpError(400, 'No video uploaded');
  const n = (clip.versions || []).length + 1; const dest = path.join(dir, `v${n}-${fields.worker || 'worker'}.mp4`); fs.renameSync(mp4.path, dest);
  const srt = files.find((f) => f.name.endsWith('.srt'));
  const qc = await ff.qualityCheck(dest, { expectWidth: 1080, expectHeight: 1920, minSec: 5, maxSec: 180 });
  const thumb = path.join(dir, `v${n}.jpg`); await ff.thumbnail(dest, thumb, 1.5, 405);
  const asset = ctx.store.get('assets', clip.assetId); const client = ctx.store.get('clients', clip.clientId);
  const velo = path.join(dir, `v${n}.velo`); fs.writeFileSync(velo, JSON.stringify(exporters.toVelo({ name: clip.title, source: asset.path, info: asset.info, range: { start: clip.start, end: clip.end }, words: require('./jobs/handlers').loadTranscript(asset)?.words || [], style: client.style, hook: clip.hook, focusX: clip.focusX })));
  const xml = path.join(dir, `v${n}.premiere.xml`); fs.writeFileSync(xml, exporters.toFcpXml({ name: clip.title, source: asset.path, info: asset.info, range: { start: clip.start, end: clip.end } }));
  ctx.store.update('clips', clip.id, (c) => ({ versions: [...(c.versions || []), { n, path: dest, thumb, duration: qc.info.duration, renderedAt: now(), encoder: fields.encoder || 'worker', qc: { passed: qc.passed, issues: qc.issues }, srt: srt?.path || null, velo, xml, renderedBy: fields.worker, changes: c.pendingChanges || null, captioned: fields.captioned === 'true' }], currentVersion: n, pendingChanges: null }));
  ctx.store.update('jobs', job.id, { status: 'done', progress: 1, finishedAt: now(), result: { version: n, worker: fields.worker }, note: `Rendered on ${fields.worker}` });
  queue.publish(ctx.store.get('jobs', job.id));
  pipeline.afterQc(clip.id, qc);
  return { ok: true };
}, { roles: WORKER, raw: true });
r.post('/api/workers/jobs/:id/fail', (req, b, p) => {
  const job = must(ctx.store.get('jobs', p.id)); const retry = job.attempts < job.maxAttempts;
  ctx.store.update('jobs', job.id, { status: retry ? 'queued' : 'failed', error: b.error, workerId: null, leaseUntil: null, runAt: new Date(Date.now() + 30000).toISOString(), note: retry ? 'Worker failed; retrying' : 'Failed on worker' });
  queue.publish(ctx.store.get('jobs', job.id)); return { ok: true };
}, { roles: WORKER });
r.get('/api/workers', () => ctx.store.all('workers').map((w) => ({ ...w, online: Date.now() - new Date(w.lastSeen).getTime() < 120000 })), { roles: OWNER });

// ------------------------------------------------------------ prospects (growth)
r.get('/api/prospects', () => ctx.store.all('prospects').reverse());
r.post('/api/prospects', (req, b) => ctx.store.insert('prospects', { name: b.name, type: b.type || 'creator', location: String(b.location || '').slice(0, 120), handle: b.handle || '', platforms: b.platforms || [], why: b.why || '', angle: b.angle || '', publicContact: b.publicContact || '', stage: 'new', verified: true, source: 'manual' }));
r.patch('/api/prospects/:id', (req, b, p) => { must(ctx.store.get('prospects', p.id)); const patch = {}; for (const k of ['name', 'type', 'handle', 'stage', 'why', 'angle', 'publicContact', 'verified', 'notes', 'followers', 'location', 'footageLinks', 'videoLink', 'electionResult']) if (b[k] !== undefined) patch[k] = b[k]; events.publish('prospects', {}); return ctx.store.update('prospects', p.id, patch); });
r.del('/api/prospects/:id', (req, b, p) => ({ ok: ctx.store.remove('prospects', p.id) }));
r.post('/api/prospects/:id/audit', (req, b, p) => queue.enqueue('prospect.audit', { prospectId: must(ctx.store.get('prospects', p.id)).id }, { actor: actorOf(req) }));
r.post('/api/prospects/:id/outreach', async (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id));
  let contact = pr.contactId ? ctx.store.get('contacts', pr.contactId) : null;
  const emailAddr = b.email || (/@/.test(pr.publicContact || '') ? pr.publicContact.trim() : null);
  if (!contact) {
    if (!emailAddr && !b.phone) throw new HttpError(400, 'Add a public business email or phone for this prospect first');
    contact = ctx.store.insert('contacts', { name: pr.name, phones: b.phone ? [twilio.normalize(b.phone)] : [], emails: emailAddr ? [emailAddr.toLowerCase()] : [], role: 'prospect', clientId: null, optedOut: {}, source: 'prospecting' });
    ctx.store.update('prospects', pr.id, { contactId: contact.id });
  }
  const res = await ai.ask({ role: 'writing', json: true, maxTokens: 900, system: `You write first-touch outreach for Euclidean Media (founders Ryan Rosario and Ben Gingold), a short-form video agency for ${pr.type === 'political' ? 'political campaigns' : 'creators'}. Personal, specific, under 140 words, one clear ask (a 15-minute call). No hype, no fake familiarity, no invented results. Include a simple opt-out line.`, prompt: `Prospect: ${pr.name} (${pr.handle || ''}). Why they need us: ${pr.why || 'n/a'}. Angle: ${pr.angle || 'n/a'}.${pr.audit ? `\nAudit notes: ${pr.audit.slice(0, 1500)}` : ''}\nReturn {"subject":"...","body":"..."}` });
  const m = messaging.createOutbound({ contactId: contact.id, channel: contact.emails.length ? 'email' : 'sms', subject: res.json.subject, body: res.json.body, aiGenerated: true, agent: `${res.provider}:${res.model}`, category: 'prospecting', actor: actorOf(req) });
  ctx.store.update('prospects', pr.id, { stage: pr.stage === 'new' ? 'drafted' : pr.stage });
  return { message: m, conversationId: m.conversationId };
});
// ---- Political outreach packages: research → brief → videos → sheet → email draft (waits in Approvals)
const polPkg = require('./political/package');
r.post('/api/political/packages', (req, b) => {
  const names = (Array.isArray(b.names) ? b.names : String(b.names || '').split(/\r?\n|;/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 200);
  if (!names.length) throw new HttpError(400, 'Add at least one name, one per line.');
  const out = [];
  for (const line of names) {
    // "Name — office/state" or "Name, office" lines give the lookup a hint.
    const [name, ...rest] = line.split(/\s+[—–-]\s+|,\s*/); const hint = rest.join(', ');
    let pr = ctx.store.find('prospects', (x) => x.name.toLowerCase() === name.toLowerCase());
    if (!pr) pr = ctx.store.insert('prospects', { name, type: 'political', handle: '', platforms: [], why: '', angle: '', publicContact: '', location: hint, stage: 'new', verified: true, source: 'manual' });
    else if (pr.type !== 'political') pr = ctx.store.update('prospects', pr.id, { type: 'political' });
    queue.enqueue('political.package', { prospectId: pr.id, name: pr.name }, { actor: actorOf(req), priority: 4, dedupeKey: `polpkg:${pr.id}` });
    out.push(pr.id);
  }
  events.publish('prospects', {});
  audit.log(actorOf(req), 'political.packages_queued', { count: out.length });
  return { queued: out.length, ids: out };
});
r.post('/api/political/scout', (req, b) => {
  const query = String(b.query || '').trim(); if (query.length < 4) throw new HttpError(400, 'Describe who you want to find.');
  return queue.enqueue('political.scout', { query, count: Math.max(1, Math.min(100, Number(b.count) || 10)), autoPackage: !!b.autoPackage }, { actor: actorOf(req) });
});
// Add or fix a lead's email (a founder-entered address counts as confirmed), then remake the draft to it.
r.post('/api/prospects/:id/contact', (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id)); const email = String(b.email || '').trim().toLowerCase();
  const { isEmail, isGov } = require('./outreach/common');
  if (!isEmail(email)) throw new HttpError(400, 'That is not an email address. Use something like press@theircampaign.com.');
  if (isGov(email)) throw new HttpError(400, 'That is a government address; we never pitch those. Use their campaign or press email.');
  ctx.store.update('prospects', pr.id, { publicContact: email, contactVerified: true });
  if (pr.type === 'political') return queue.enqueue('political.package', { prospectId: pr.id, name: pr.name, only: 'email' }, { actor: actorOf(req), priority: 3, dedupeKey: `polpkg:${pr.id}:email:${Date.now()}` });
  return queue.enqueue('creator.outreach', { prospectId: pr.id, name: pr.name }, { actor: actorOf(req), priority: 3, dedupeKey: `crout:${pr.id}:${Date.now()}` });
});
r.post('/api/prospects/:id/package', (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id));
  const steps = polPkg.STEPS.map((s) => s[0]);
  if (b.from && !steps.includes(b.from)) throw new HttpError(400, 'Unknown step');
  if (b.only && !steps.includes(b.only)) throw new HttpError(400, 'Unknown step');
  return queue.enqueue('political.package', { prospectId: pr.id, name: pr.name, from: b.from || 'research', only: b.only || null }, { actor: actorOf(req), priority: 4, dedupeKey: `polpkg:${pr.id}` });
});
r.post('/api/political/approve', (req, b) => require('./outreach/autopilot').approve(b.ids, actorOf(req)), { roles: OWNER });
r.post('/api/political/reference', (req, b) => { const src = String(b.src || '').trim(); if (!src) throw new HttpError(400, 'Paste a link to an ad you like.'); return queue.enqueue('political.reference', { src }, { actor: actorOf(req) }); });
// Reverse-engineer any reel: study it, list recipes, apply one.
r.post('/api/reverse', (req, b) => { const src = String(b.src || '').trim(); if (!src) throw new HttpError(400, 'Paste a video link, or choose a file.'); return queue.enqueue('video.reverse', { src }, { actor: actorOf(req) }); });
r.post('/api/reverse/upload', async (req, res) => {
  const dir = path.join(paths.root, 'reverse', 'uploads'); fs.mkdirSync(dir, { recursive: true });
  const name = decodeURIComponent(String(req.headers['x-file-name'] || 'video.mp4')).replace(/[^\w .-]/g, '').slice(-80) || 'video.mp4';
  const file = path.join(dir, `${Date.now()}-${/\.\w{2,4}$/.test(name) ? name : `${name}.mp4`}`);
  try { await new Promise((ok, bad) => { const w = fs.createWriteStream(file); let n = 0; req.on('data', (c) => { n += c.length; if (n > 2e9) { req.destroy(); bad(new Error('That video is too big (2 GB max).')); } }); req.pipe(w); w.on('finish', ok); w.on('error', bad); }); }
  catch (e) { return send(res, 400, { error: e.message }); }
  return send(res, 200, queue.enqueue('video.reverse', { src: file }, { actor: actorOf(req) }));
}, { stream: true, raw: true });
r.get('/api/reverse', () => require('./video/reverse').list().map(({ grade, ...x }) => x));
r.get('/api/reverse/:id/sheet', (req, res, p) => { const x = require('./video/reverse').get(p.id); return x?.sheet && fs.existsSync(x.sheet) ? serveFile(req, res, x.sheet) : send(res, 404, { error: 'No sheet' }); }, { stream: true });
r.del('/api/reverse/:id', (req, b, p) => { require('./video/reverse').remove(p.id); events.publish('settings', {}); return { ok: true }; });
r.post('/api/reverse/:id/apply', async (req, b, p) => {
  const rv = require('./video/reverse'); const x = rv.get(p.id); if (!x) throw new HttpError(404, 'Recipe not found');
  const done = [];
  if (b.clientId) {
    const c = must(ctx.store.get('clients', b.clientId)); const style = rv.captionStyle(x);
    if (style) { ctx.store.update('clients', c.id, { style: { ...(c.style || {}), ...pipeline.sanitizeStyle(style) } }); done.push('caption style'); }
    pipeline.remember(c.id, [{ text: rv.notes(x) }], { source: 'reverse', actor: actorOf(req) }); done.push('editing notes');
    events.publish('clients', { id: c.id });
  }
  if (b.political) { ctx.store.setSettings({ political: { styleNotes: rv.notes(x), ...(x.avgShot ? { reference: { src: x.src, duration: x.duration, cuts: x.cuts, avgShot: x.avgShot, cutsPerMinute: x.cutsPerMinute, sheet: x.sheet, vertical: x.vertical, at: x.at } } : {}) } }); done.push('political ad style'); events.publish('settings', {}); }
  if (b.political) {
    // The pro ads get a look designed from the same study (colours, type, pacing words), as the default.
    try { const looks = require('./political/looks'); const r = await looks.fromPrompt(`Match this video's style: ${rv.notes(x)}`); ctx.store.setSettings({ political: { proLook: { look: looks.strip(r.look), name: r.look.name, prompt: `From a studied video: ${String(x.title || x.src || '').slice(0, 80)}`, preset: null, notes: '', by: r.by, at: now() } } }); done.push(`pro ad look "${r.look.name}"`); } catch { /* the look stays as it was */ }
  }
  if (!done.length) throw new HttpError(400, 'Choose a client or the political ads.');
  audit.log(actorOf(req), 'reverse.applied', { id: x.id, clientId: b.clientId || null, political: !!b.political });
  return { ok: true, applied: done };
});
r.del('/api/political/reference', () => { ctx.store.setSettings({ political: { reference: null } }); return { ok: true }; });
r.get('/api/political/reference/sheet', (req, res) => { const f = ctx.setting('political.reference', null)?.sheet; return f && fs.existsSync(f) ? serveFile(req, res, f) : send(res, 404, { error: 'No sheet' }); }, { stream: true });
// One place that lists everything the full process needs, and one-click fixes.
r.get('/api/setup/checklist', async () => ({ items: await require('./setup/checklist').build(), ollama: await require('./setup/ollama').status() }));
r.post('/api/setup/:action', (req, b, p) => {
  const job = { ollama: 'setup.ollama', rembg: 'setup.rembg', whisper: 'setup.whisper', vision: 'setup.vision', ffmpeg: 'setup.ffmpeg' }[p.action]; if (!job) throw new HttpError(404, 'Unknown setup action');
  return queue.enqueue(job, {}, { actor: actorOf(req), dedupeKey: job });
}, { roles: OWNER });
r.get('/api/political/steps', () => polPkg.STEPS.map(([key, label]) => ({ key, label })));
// The Claude app on this PC and Euclidean's connector (Settings → Connections → Claude app).
r.get('/api/claude/connect', () => require('./setup/claude-connect').status());
r.post('/api/claude/extension', () => { const f = require('./setup/claude-connect').bundle(); if (!f) throw Object.assign(new Error('The connector file is missing from this copy of Euclidean.'), { status: 404 }); if (ctx.revealFile) ctx.revealFile(f); return { path: f }; }, { roles: OWNER });
r.post('/api/claude/connect', () => ({ ...require('./setup/claude-connect').ensure(), status: require('./setup/claude-connect').status() }), { roles: OWNER });
// GrokBot's Oct 28 research packs (shipped with the app): how many there are, and Import (a founder presses it).
r.get('/api/political/grokbot', () => require('./outreach/leads').grokStatus());
r.post('/api/political/grokbot/import', (req) => require('./outreach/leads').importGrok(actorOf(req)), { roles: OWNER });
// What happened with this candidate's ad runs: the last few jobs (status, reason, last log lines), the steps, and
// anything holding a waiting job back, so the Ad machine can always say what's going on.
r.get('/api/prospects/:id/runs', (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id));
  const jobs = ctx.store.all('jobs', (j) => ['political.package', 'political.restyle'].includes(j.type) && j.payload?.prospectId === pr.id)
    .sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt))).slice(0, 4)
    .map((j) => ({ id: j.id, type: j.type, title: j.title, status: j.status, note: j.note || '', error: j.error || null, progress: j.progress || 0, createdAt: j.createdAt, startedAt: j.startedAt || null, finishedAt: j.finishedAt || null, runAt: j.runAt || null, log: (j.log || []).slice(-6).map((l) => l.msg) }));
  const active = jobs.find((j) => ['queued', 'running'].includes(j.status));
  let waiting = null;
  if (active && active.status === 'queued') {
    const heavy = ctx.store.all('jobs', (j) => j.status === 'running' && j.heavy && j.id !== active.id).map((j) => j.title);
    waiting = queue.paused ? 'The work queue is paused. Press Resume in the status bar at the bottom.'
      : ctx.setting('resources.mode', 'full') === 'lite' ? 'Euclidean is in Lite mode, so ad-making waits. Switch to Full at the top right.'
      : !ctx.setting('resources.runHeavyJobsLocally', true) ? 'This PC is set to leave heavy work to other computers (Settings → Resources).'
      : heavy.length ? `Waiting for this to finish first: ${heavy.slice(0, 2).join(', ')}`
      : active.note || 'Starting in a moment';
  }
  return { jobs, waiting, steps: polPkg.STEPS.map(([key, label]) => ({ key, label })), pkgSteps: pr.pkg?.steps || {}, noAds: pr.pkg?.noAds || null, error: pr.pkg?.error || null };
});
// Looks for the pro ads: presets, a look designed from a typed description, per lead or as the default.
r.get('/api/political/looks', () => { const looks = require('./political/looks'); return { presets: looks.list(), density: Object.entries(looks.DENSITY).map(([id, name]) => ({ id, name })), current: ctx.setting('political.proLook', null) }; });
r.post('/api/political/looks/design', async (req, b) => {
  const looks = require('./political/looks');
  if (b.preset && !looks.PRESETS[b.preset]) throw new HttpError(400, 'Unknown look');
  const r = b.prompt ? await looks.fromPrompt(String(b.prompt)) : { look: looks.preset(b.preset || 'bold'), notes: '', by: 'preset' };
  if (b.density) r.look = looks.withDensity(r.look, String(b.density));
  const out = { look: looks.strip(r.look), name: r.look.name, prompt: String(b.prompt || '').slice(0, 1500), preset: b.preset || null, notes: r.notes, by: r.by, at: now() };
  if (b.save) { ctx.store.setSettings({ political: { proLook: out } }); audit.log(actorOf(req), 'political.look_default', { look: out.name }); }
  return out;
});
// A still of a look: ?preset=<id>, ?prospect=<id> (that lead's own look) or ?default=1 (the saved default).
r.get('/api/political/looks/preview', async (req, res) => {
  const looks = require('./political/looks'); const q = req.query || {};
  let look = q.preset ? (looks.PRESETS[q.preset] ? looks.preset(q.preset) : null) : null;
  if (q.prospect) look = ctx.store.get('prospects', q.prospect)?.pkg?.proLook?.look || null;
  if (q.default) look = ctx.setting('political.proLook', null)?.look || looks.preset('bold');
  if (!look) return send(res, 404, { error: 'No look' });
  try { const f = await require('./political/adengine').previewStill(look, { vertical: q.wide ? false : true }); return serveFile(req, res, f); }
  catch (e) { return send(res, 503, { error: `Preview unavailable: ${String(e.message).slice(0, 160)}` }); }
}, { stream: true });
r.del('/api/political/looks/default', () => { ctx.store.setSettings({ political: { proLook: null } }); return { ok: true }; });
// The ad's story (Ad machine → The story): { mode: 'auto' | 'topic' | 'brief', topicId, brief }. Saved on the lead; the
// next Make the ads tells that story (only the lines are picked again when the same videos are ticked).
r.post('/api/prospects/:id/story', (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id));
  const mode = ['auto', 'topic', 'brief'].includes(b.mode) ? b.mode : 'auto';
  let story = { mode: 'auto' };
  if (mode === 'topic') { const t = (pr.pkg?.topics?.options || []).find((x) => x.id === b.topicId); if (!t) throw new HttpError(400, 'Find the 3 stories first, then pick one.'); story = { mode, topic: t }; }
  if (mode === 'brief') { const brief = String(b.brief || '').trim().slice(0, 2000); if (brief.length < 8) throw new HttpError(400, 'Write a sentence or two about the story you want.'); story = { mode, brief }; }
  ctx.store.update('prospects', pr.id, { story: { ...story, at: new Date().toISOString(), by: actorOf(req) } }); events.publish('prospects', { id: pr.id });
  return { ok: true, story };
});
// Three story options from the candidate's own words (reads their footage first when needed). Job political.topics.
r.post('/api/prospects/:id/topics', (req, b, p) => { const pr = must(ctx.store.get('prospects', p.id)); return queue.enqueue('political.topics', { prospectId: pr.id, name: pr.name }, { actor: actorOf(req), priority: 4, dedupeKey: `poltopics:${pr.id}` }); });
r.post('/api/prospects/:id/look', (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id));
  const looks = require('./political/looks');
  if (b.clear) { ctx.store.update('prospects', pr.id, (cur) => ({ pkg: { ...(cur.pkg || {}), proLook: null } })); events.publish('prospects', { id: pr.id }); return { ok: true }; }
  const density = looks.OPTIONS.density.includes(b.density) ? b.density : null; // how much graphics: full | light | minimal
  if (!b.prompt && !looks.PRESETS[b.preset] && !density) throw new HttpError(400, 'Pick a look or describe one.');
  return queue.enqueue('political.restyle', { prospectId: pr.id, name: pr.name, preset: b.prompt ? null : b.preset || null, prompt: String(b.prompt || '').slice(0, 1500), density }, { actor: actorOf(req), priority: 4, dedupeKey: `polpkg:${pr.id}` });
});
// The candidate's own footage, uploaded on the lead (used by the ad styles made from their footage; uploads come first).
r.post('/api/prospects/:id/footage/upload', async (req, res, p) => {
  const pr = ctx.store.get('prospects', p.id); if (!pr) return send(res, 404, { error: 'Not found' });
  const dir = path.join(paths.root, 'political', pr.id, 'uploads'); fs.mkdirSync(dir, { recursive: true });
  const name = decodeURIComponent(String(req.headers['x-file-name'] || 'video.mp4')).replace(/[^\w .()-]/g, '').slice(-90) || 'video.mp4';
  const file = path.join(dir, `${Date.now()}-${/\.\w{2,4}$/.test(name) ? name : `${name}.mp4`}`);
  try { await new Promise((ok, bad) => { const w = fs.createWriteStream(file); let n = 0; req.on('data', (c) => { n += c.length; if (n > 8e9) { req.destroy(); bad(new Error('That video is too big (8 GB max).')); } }); req.pipe(w); w.on('finish', ok); w.on('error', bad); req.on('error', bad); }); }
  catch (e) { try { fs.unlinkSync(file); } catch { /* none */ } return send(res, 400, { error: e.message }); }
  let info = null; try { info = await ff.probe(file); } catch { /* checked below */ }
  if (!info?.hasVideo) { try { fs.unlinkSync(file); } catch { /* none */ } return send(res, 400, { error: "That file isn't a video Euclidean can read." }); }
  const item = { id: `fu_${Date.now().toString(36)}`, file, name, size: fs.statSync(file).size, duration: info.duration || 0, hasAudio: !!info.hasAudio, at: now() };
  ctx.store.update('prospects', pr.id, (cur) => ({ footageUploads: [...(cur.footageUploads || []), item] }));
  audit.log(actorOf(req), 'prospect.footage_uploaded', { prospectId: pr.id, name, size: item.size });
  events.publish('prospects', { id: pr.id });
  const { file: _f, ...out } = item; return send(res, 200, out);
}, { stream: true, raw: true });
// The footage bank: a still and a playable copy of each upload, and which ones the ads may use.
const footageItem = (req, p) => { const pr = ctx.store.get('prospects', p.id); const it = (pr?.footageUploads || []).find((x) => x.id === p.fid); return it && it.file && paths.inside(path.join(paths.root, 'political'), it.file) && fs.existsSync(it.file) ? it : null; };
r.get('/api/prospects/:id/footage/:fid/thumb', async (req, res, p) => {
  const it = footageItem(req, p); if (!it) return send(res, 404, { error: 'Not found' });
  const thumb = `${it.file}.thumb.jpg`;
  if (!fs.existsSync(thumb)) { try { await ff.thumbnail(it.file, thumb, Math.min(2, Math.max(0, (it.duration || 3) / 3)), 360); } catch { return send(res, 404, { error: 'No picture' }); } }
  return serveFile(req, res, thumb);
}, { stream: true });
r.get('/api/prospects/:id/footage/:fid/media', (req, res, p) => { const it = footageItem(req, p); return it ? serveFile(req, res, it.file) : send(res, 404, { error: 'Not found' }); }, { stream: true });
r.patch('/api/prospects/:id/footage/:fid', (req, b, p) => {
  must(ctx.store.get('prospects', p.id));
  ctx.store.update('prospects', p.id, (cur) => ({ footageUploads: (cur.footageUploads || []).map((x) => (x.id === p.fid ? { ...x, ...(b.off != null ? { off: !!b.off } : {}), ...(b.who !== undefined ? { who: b.who && ['voter', 'opponent'].includes(b.who.kind) ? { kind: b.who.kind, label: String(b.who.label || '').slice(0, 40) } : null } : {}) } : x)) }));
  events.publish('prospects', { id: p.id }); return { ok: true };
});
r.post('/api/prospects/:id/footage/select', (req, b, p) => {
  must(ctx.store.get('prospects', p.id));
  ctx.store.update('prospects', p.id, (cur) => ({ footageUploads: (cur.footageUploads || []).map((x) => ({ ...x, off: !b.all })) }));
  events.publish('prospects', { id: p.id }); return { ok: true };
});
r.del('/api/prospects/:id/footage/:fid', (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id)); const it = (pr.footageUploads || []).find((x) => x.id === p.fid);
  if (!it) throw new HttpError(404, 'Not found');
  if (paths.inside(path.join(paths.root, 'political'), it.file)) { for (const f of [it.file, `${it.file}.thumb.jpg`]) { try { fs.unlinkSync(f); } catch { /* gone */ } } }
  ctx.store.update('prospects', pr.id, (cur) => ({ footageUploads: (cur.footageUploads || []).filter((x) => x.id !== p.fid) }));
  events.publish('prospects', { id: pr.id });
  return { ok: true };
});
r.get('/api/prospects/:id/file/:kind', (req, res, p) => {
  const pr = ctx.store.get('prospects', p.id); if (!pr) return send(res, 404, { error: 'Not found' });
  const f = p.kind === 'photo' ? pr.pkg?.profile?.photo : pr.pkg?.files?.[p.kind];
  if (!f || !paths.inside(path.join(paths.root, 'political'), f)) return send(res, 404, { error: 'Not made yet' });
  if (req.query.reveal && ctx.revealFile) { ctx.revealFile(f); return send(res, 200, { ok: true }); }
  return serveFile(req, res, f, { download: req.query.download ? path.basename(f) : null });
}, { stream: true });
// ---- Outreach lanes (creators + political): autopilot status, review queue, approve/skip, leads in/out
const autopilot = require('./outreach/autopilot');
const leads = require('./outreach/leads');
const laneOk = (l) => { if (!autopilot.LANES.includes(l)) throw new HttpError(400, 'Unknown lane'); return l; };
r.get('/api/outreach/status', () => autopilot.status());
const scoutChat = require('./outreach/chat');
const learningSvc = require('./outreach/learning');
r.get('/api/outreach/:lane/chat', (req, b, p) => scoutChat.history(laneOk(p.lane), 80));
r.post('/api/outreach/:lane/chat', async (req, b, p) => { try { return await scoutChat.send(laneOk(p.lane), b.text, actorOf(req)); } catch (e) { throw new HttpError(400, e.message); } });
r.get('/api/outreach/:lane/learning', (req, b, p) => ({ stats: learningSvc.stats(laneOk(p.lane)), lessons: ctx.setting(`outreach.${p.lane}.lessons`, ''), recent: ctx.store.all('outreachFeedback', (f) => f.lane === p.lane).slice(-30).reverse() }));
// Click-to-call (a person calls; Twilio rings your phone first) and voice notes attached to a draft.
r.post('/api/prospects/:id/call', async (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id));
  const me = String(b.me || ctx.setting('outreach.callerPhone', '') || '').trim();
  const to = String(b.to || pr.phone || pr.pkg?.profile?.officePhone || '').trim();
  if (!me) throw new HttpError(400, 'Add your own phone number in Autopilot → Settings (the number Twilio rings first).');
  if (!to) throw new HttpError(400, 'No phone number for this lead. Type one in.');
  try {
    const r = await twilio.bridgeCall({ me, to, name: pr.name });
    ctx.store.update('prospects', pr.id, (cur) => ({ calls: [...(cur.calls || []), { at: now(), to, by: actorOf(req), sid: r.callSid }] }));
    audit.log(actorOf(req), 'prospect.call_started', { prospectId: pr.id, to });
    return { ok: true, ...r };
  } catch (e) { throw new HttpError(400, e.message); }
});
r.post('/api/prospects/:id/call-outcome', (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id)); const outcome = String(b.outcome || '').slice(0, 200);
  const stage = { voicemail: 'contacted', talked: 'replied', meeting: 'meeting', no: 'lost' }[b.kind] || pr.stage;
  ctx.store.update('prospects', pr.id, (cur) => ({ stage, notes: `${cur.notes ? cur.notes + '\n' : ''}${new Date().toLocaleDateString()}: call, ${outcome || b.kind}` }));
  try { require('./outreach/learning').record(b.kind === 'no' ? 'skipped' : 'replied', { lane: pr.type === 'political' ? 'political' : 'creators', prospectId: pr.id, name: pr.name, reason: `call: ${outcome || b.kind}` }); } catch { /* best effort */ }
  events.publish('prospects', { id: pr.id });
  return { ok: true };
});
r.post('/api/prospects/:id/voicenote', async (req, res, p) => {
  const pr = ctx.store.get('prospects', p.id); if (!pr) return send(res, 404, { error: 'Not found' });
  const msgId = pr.type === 'political' ? pr.pkg?.messageId : pr.outreach?.messageId; const msg = msgId && ctx.store.get('messages', msgId);
  if (!msg || msg.status !== 'pending_approval') return send(res, 400, { error: 'There is no draft waiting for this lead.' });
  const dir = path.join(paths.root, 'outreach-voice', pr.id); fs.mkdirSync(dir, { recursive: true });
  const ext = /mp4|m4a/.test(req.headers['content-type'] || '') ? 'm4a' : /mpeg|mp3/.test(req.headers['content-type'] || '') ? 'mp3' : /wav/.test(req.headers['content-type'] || '') ? 'wav' : 'webm';
  const raw = path.join(dir, `raw.${ext}`);
  await new Promise((ok, bad) => { const w = fs.createWriteStream(raw); let n = 0; req.on('data', (c) => { n += c.length; if (n > 25e6) { req.destroy(); bad(new Error('Too long')); } }); req.pipe(w); w.on('finish', ok); w.on('error', bad); });
  // Normalise to a small MP3 that every mail client plays.
  let out;
  try { out = await require('./outreach/voicenote').attach(pr, raw); }
  catch (e) { return send(res, 400, { error: `Couldn't read that recording: ${e.message.slice(0, 120)}` }); }
  events.publish('prospects', { id: pr.id });
  return send(res, 200, { ok: true, name: path.basename(out) });
}, { stream: true, raw: true });
// Voice note in the founder's cloned voice (ElevenLabs), from the lead's voice-note script.
r.post('/api/prospects/:id/voicenote-ai', async (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id));
  const out = await require('./outreach/voicenote').fromScript(pr, String(b.text || '').trim() || undefined);
  events.publish('prospects', { id: pr.id });
  return { ok: true, name: path.basename(out) };
});
// Your voice: clone it, voice notes, and the callback assistant.
r.get('/api/voice', () => require('./integrations/elevenlabs').status(), { roles: OWNER });
r.post('/api/voice/clone', async (req, res) => {
  const dir = path.join(paths.root, 'voice-samples'); fs.mkdirSync(dir, { recursive: true });
  const ct = req.headers['content-type'] || ''; const ext = /mp4|m4a/.test(ct) ? 'm4a' : /mpeg|mp3/.test(ct) ? 'mp3' : /wav/.test(ct) ? 'wav' : 'webm';
  const raw = path.join(dir, `sample-${Date.now()}.${ext}`);
  try { await new Promise((ok, bad) => { const w = fs.createWriteStream(raw); let n = 0; req.on('data', (c) => { n += c.length; if (n > 50e6) { req.destroy(); bad(new Error('That recording is too big (50 MB max).')); } }); req.pipe(w); w.on('finish', ok); w.on('error', bad); }); }
  catch (e) { return send(res, 400, { error: e.message }); }
  const mp3 = raw.replace(/\.[^.]+$/, '.mp3');
  try {
    const info = await ff.probe(raw);
    if ((info.duration || 0) < 30) return send(res, 400, { error: 'Record at least 30 seconds (a minute or two of natural talking works best).' });
    await require('./core/util').run(ff.bin('ffmpeg'), ['-y', '-i', raw, '-vn', '-ac', '1', '-ar', '44100', '-b:a', '128k', mp3], { timeoutMs: 120000 });
    const id = await require('./integrations/elevenlabs').cloneVoice([mp3], String(req.headers['x-voice-name'] || '').slice(0, 60));
    return send(res, 200, { ok: true, voiceId: id });
  } catch (e) { return send(res, 400, { error: e.message }); }
}, { stream: true, raw: true, roles: OWNER });
r.post('/api/voice/callbacks', async (req, b) => {
  const el = require('./integrations/elevenlabs');
  return b.on ? el.enableCallbacks() : el.disableCallbacks();
}, { roles: OWNER });
r.post('/api/voice/preview', async (req, b) => {
  const out = path.join(paths.root, 'voice-samples', 'preview.mp3');
  await require('./integrations/elevenlabs').speak(String(b.text || 'Hey, it\'s me from Euclidean Media. Could you give us 20 minutes this week?').slice(0, 400), out);
  return { ok: true };
}, { roles: OWNER });
r.get('/api/voice/preview.mp3', (req, res) => serveFile(req, res, path.join(paths.root, 'voice-samples', 'preview.mp3')), { stream: true, roles: OWNER });
// Notes, revisions and versions for one lead.
r.post('/api/prospects/:id/revise', (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id)); const note = String(b.note || '').trim();
  if (!note) throw new HttpError(400, 'Write a note first, e.g. "punchier, lead with the school funding vote".');
  const lane = pr.type === 'political' ? 'political' : 'creators';
  if (b.remember) { const cur = String(ctx.setting(`outreach.${lane}.lessons`, '') || ''); ctx.store.setSettings({ outreach: { [lane]: { lessons: `${cur}${cur ? '\n' : ''}${note}` } } }); }
  return queue.enqueue('outreach.revise', { prospectId: pr.id, name: pr.name, lane, note, target: ['email', 'ads', 'all'].includes(b.target) ? b.target : 'all' }, { actor: actorOf(req), priority: 3 });
});
r.get('/api/prospects/:id/versions', (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id));
  const vs = pr.type === 'political' ? (pr.pkg?.versions || []).map((v) => ({ n: v.n, at: v.at, label: v.label, subject: v.creative?.email?.subject, body: v.creative?.email?.body, files: Object.keys(v.files || {}) })) : (pr.outreach?.versions || []).map((v) => ({ n: v.n, at: v.at, label: v.label, subject: v.email?.subject, body: v.email?.body, files: [] }));
  return { versions: vs.reverse(), notes: (pr.type === 'political' ? pr.pkg?.notes : pr.outreach?.notes) || [] };
});
r.get('/api/prospects/:id/version/:n/file/:kind', (req, res, p) => {
  const pr = ctx.store.get('prospects', p.id); const v = (pr?.pkg?.versions || []).find((x) => x.n === Number(p.n)); const f = v?.files?.[p.kind];
  if (!f || !paths.inside(path.join(paths.root, 'political'), f)) return send(res, 404, { error: 'Not found' });
  return serveFile(req, res, f);
}, { stream: true });
r.post('/api/prospects/:id/restore', (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id));
  if (pr.type === 'political') return polPkg.restore(pr.id, b.n, actorOf(req));
  const v = (pr.outreach?.versions || []).find((x) => x.n === Number(b.n)); if (!v) throw new HttpError(404, 'Version not found');
  const msg = pr.outreach?.messageId && ctx.store.get('messages', pr.outreach.messageId);
  if (msg?.status === 'pending_approval') ctx.store.update('messages', msg.id, { subject: v.email.subject, body: v.email.body });
  ctx.store.update('prospects', pr.id, (cur) => ({ outreach: { ...(cur.outreach || {}), email: v.email } })); events.publish('prospects', { id: pr.id });
  return { restored: v.n };
});
r.get('/api/outreach/:lane/review', (req, b, p) => autopilot.reviewQueue(laneOk(p.lane)));
r.post('/api/outreach/approve', (req, b) => autopilot.approve(b.ids, actorOf(req), b.edits || {}), { roles: OWNER });
r.post('/api/outreach/skip', (req, b) => autopilot.skip(b.ids, actorOf(req), b.reason));
r.post('/api/outreach/:lane/import', (req, b, p) => { try { return leads.importCsv({ lane: laneOk(p.lane), csv: b.csv, actor: actorOf(req) }); } catch (e) { throw new HttpError(400, e.message); } });
r.post('/api/outreach/:lane/start', (req, b, p) => {
  const lane = laneOk(p.lane); const ids = (b.ids && b.ids.length ? b.ids : ctx.store.all('prospects', (x) => autopilot.laneOf(x) === lane && (x.stage || 'new') === 'new' && !(lane === 'political' ? x.pkg : x.outreach)).map((x) => x.id)).slice(0, 500);
  for (const id of ids) { const pr = ctx.store.get('prospects', id); if (!pr) continue; queue.enqueue(lane === 'political' ? 'political.package' : 'creator.outreach', { prospectId: id, name: pr.name }, { actor: actorOf(req), priority: 5, dedupeKey: `${lane === 'political' ? 'polpkg' : 'crout'}:${id}` }); }
  return { started: ids.length };
});
r.post('/api/outreach/creators/scout', (req, b) => {
  const query = String(b.query || '').trim(); if (query.length < 4) throw new HttpError(400, 'Describe who you want to find.');
  return queue.enqueue('creator.scout', { query, count: Math.max(1, Math.min(100, Number(b.count) || 10)), autoPackage: b.autoPackage !== false }, { actor: actorOf(req) });
});
r.post('/api/prospects/:id/redo', (req, b, p) => { const pr = must(ctx.store.get('prospects', p.id)); return queue.enqueue(pr.type === 'political' ? 'political.package' : 'creator.outreach', { prospectId: pr.id, name: pr.name }, { actor: actorOf(req), dedupeKey: `${pr.type === 'political' ? 'polpkg' : 'crout'}:${pr.id}` }); });
r.get('/api/outreach/:lane/export.csv', (req, res, p) => {
  if (!autopilot.LANES.includes(p.lane)) return send(res, 404, { error: 'Unknown lane' });
  return send(res, 200, leads.exportCsv(p.lane), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${p.lane === 'political' ? 'Political' : 'Creator'} leads.csv"` });
}, { stream: true });

r.post('/api/prospects/:id/convert', (req, b, p) => {
  const pr = must(ctx.store.get('prospects', p.id));
  const c = pipeline.createClient({ name: pr.name, type: pr.type === 'political' ? 'political' : 'creator', profile: { about: pr.why || '' } }, actorOf(req));
  if (pr.contactId) { ctx.store.update('contacts', pr.contactId, { role: 'client', clientId: c.id }); ctx.store.update('clients', c.id, { contactIds: [pr.contactId], primaryContactId: pr.contactId }); }
  ctx.store.update('prospects', pr.id, { stage: 'won', clientId: c.id });
  return clientView(ctx.store.get('clients', c.id));
}, { roles: OWNER });

// ------------------------------------------------------------ finance, analytics
r.get('/api/finance', (req) => finance.summary(req.query.month || monthKey()), { roles: OWNER });
r.get('/api/invoices', () => ctx.store.all('invoices').reverse().map((i) => ({ ...i, client: ctx.store.get('clients', i.clientId)?.name })), { roles: OWNER });
r.post('/api/invoices/draft', (req) => finance.draftInvoices(actorOf(req)), { roles: OWNER });
r.post('/api/invoices', (req, b) => { const c = must(ctx.store.get('clients', b.clientId), 'Pick a client'); const seq = (ctx.store.settings._invoiceSeq || 1000) + 1; ctx.store.settings._invoiceSeq = seq; const month = (b.period || now().slice(0, 7)); if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, 'Pick the month this invoice is for.'); const out = ctx.store.insert('invoices', { clientId: c.id, number: `EM-${seq}`, amount: Number(b.amount) || 0, period: month, issuedAt: b.issuedAt || now().slice(0, 10), dueDate: b.dueDate || null, status: ['draft', 'sent', 'paid', 'void'].includes(b.status) ? b.status : 'draft', ...(b.status === 'paid' ? { paidAt: String(b.paidAt || now()).slice(0, 10) } : {}), notes: b.notes || '', createdBy: actorOf(req) }); events.publish('invoices', { id: out.id }); return out; }, { roles: OWNER });
r.del('/api/invoices/:id', (req, b, p) => { const inv = ctx.store.get('invoices', p.id); audit.log(actorOf(req), 'invoice.deleted', { invoiceId: p.id, clientId: inv?.clientId || null, number: inv?.number }); const ok = ctx.store.remove('invoices', p.id); events.publish('invoices', { id: p.id }); return { ok }; }, { roles: OWNER });
r.patch('/api/invoices/:id', (req, b, p) => { must(ctx.store.get('invoices', p.id)); const patch = {}; for (const k of ['status', 'amount', 'dueDate', 'notes', 'number', 'period', 'issuedAt', 'clientId']) if (b[k] !== undefined) patch[k] = k === 'amount' ? Number(b[k]) || 0 : b[k]; const was = ctx.store.get('invoices', p.id); if (patch.status === 'paid' && (was.status !== 'paid' || !was.paidAt)) patch.paidAt = now().slice(0, 10); if (patch.status && patch.status !== 'paid' && was.paidAt) patch.paidAt = null; if (b.paidAt) patch.paidAt = String(b.paidAt).slice(0, 10); if (patch.status && !['draft', 'sent', 'paid', 'void'].includes(patch.status)) throw new HttpError(400, 'Pick draft, sent, paid or cancelled.'); const inv0 = { ...ctx.store.get('invoices', p.id) }; const out = ctx.store.update('invoices', p.id, patch); audit.log(actorOf(req), 'invoice.updated', { invoiceId: p.id, clientId: out.clientId || inv0.clientId, ...patch }); if (patch.status === 'paid' && inv0.status !== 'paid') events.publish('notify', { title: `${ctx.store.get('clients', out.clientId)?.name || 'A client'} paid ${out.number}`, body: `$${Number(out.amount || 0).toLocaleString()} marked paid.`, kind: 'money', route: '/finance' }); events.publish('invoices', { id: p.id }); return out; }, { roles: OWNER });
r.get('/api/expenses', () => ctx.store.all('expenses').reverse(), { roles: OWNER });
r.post('/api/expenses', (req, b) => { if (!String(b.label || '').trim()) throw new HttpError(400, 'Say what the expense was for.'); const out = ctx.store.insert('expenses', { label: String(b.label).trim(), amount: Number(b.amount) || 0, category: b.category || 'other', date: b.date || now().slice(0, 10), recurring: !!b.recurring, clientId: b.clientId || null }); events.publish('finance', { expense: out.id }); return out; }, { roles: OWNER });
r.del('/api/expenses/:id', (req, b, p) => { const ok = ctx.store.remove('expenses', p.id); events.publish('finance', { expense: p.id }); return { ok }; }, { roles: OWNER });
r.patch('/api/expenses/:id', (req, b, p) => { must(ctx.store.get('expenses', p.id)); const patch = {}; for (const k of ['label', 'category', 'date', 'clientId']) if (b[k] !== undefined) patch[k] = b[k]; if (b.amount !== undefined) patch.amount = Number(b.amount) || 0; if (b.recurring !== undefined) patch.recurring = !!b.recurring; const out = ctx.store.update('expenses', p.id, patch); events.publish('finance', { expense: p.id }); return out; }, { roles: OWNER });
r.get('/api/timelogs', (req) => ctx.store.all('timelogs', (t) => !req.query.month || String(t.date || '').startsWith(req.query.month)).slice(-200).reverse(), { roles: OWNER });
r.patch('/api/timelogs/:id', (req, b, p) => { must(ctx.store.get('timelogs', p.id)); const patch = {}; if (b.minutes !== undefined) patch.minutes = Number(b.minutes) || 0; for (const k of ['note', 'date', 'clientId']) if (b[k] !== undefined) patch[k] = b[k]; return ctx.store.update('timelogs', p.id, patch); }, { roles: OWNER });
r.del('/api/timelogs/:id', (req, b, p) => ({ ok: ctx.store.remove('timelogs', p.id) }), { roles: OWNER });
r.post('/api/timelogs', (req, b) => ctx.store.insert('timelogs', { userId: actorOf(req), clientId: b.clientId || null, minutes: Number(b.minutes) || 0, note: b.note || '', date: b.date || now().slice(0, 10) }));
r.post('/api/analytics/sync', () => {
  // The free public refresh runs too (it covers shorts that have no connected channel or Ayrshare).
  queue.enqueue('analytics.public', { force: true }, { dedupeKey: `analytics-public:manual:${Math.floor(Date.now() / 60000)}` });
  return queue.enqueue('analytics.sync', {}, { dedupeKey: `analytics:manual:${Math.floor(Date.now() / 60000)}` });
});
// Data Bot's free refresh from the public pages: status, switch and how often, refresh now, paste a short's link.
r.get('/api/analytics/public', () => require('./automation/publicstats').status());
r.post('/api/analytics/public', (req, b) => {
  const cur = ctx.setting('analytics', {}) || {};
  const next = { ...cur };
  if (b.on !== undefined) next.publicStats = !!b.on;
  if (b.everyMin !== undefined) next.publicEveryMin = Math.max(30, Math.min(24 * 60, Number(b.everyMin) || 120));
  ctx.store.setSettings({ analytics: next });
  if (b.run) queue.enqueue('analytics.public', { force: true }, { dedupeKey: `analytics-public:manual:${Math.floor(Date.now() / 60000)}` });
  return require('./automation/publicstats').status();
}, { roles: STAFF });
r.post('/api/posts/:id/public-link', (req, b, p) => {
  const out = require('./automation/publicstats').setLink(p.id, b.url);
  queue.enqueue('analytics.public', { force: true }, { dedupeKey: `analytics-public:link:${p.id}:${Math.floor(Date.now() / 60000)}` });
  return out;
}, { roles: STAFF });
// ------------------------------------------------------------ tracked creators (Analytics → Creators)
const creatorsSvc = require('./integrations/creators');
const PLATFORMS_C = ['youtube', 'tiktok', 'instagram', 'x', 'facebook', 'twitch', 'other'];
// The list leaves out each creator's upload list (it can be thousands long) but includes the monthly breakdown.
r.get('/api/creators', () => {
  const list = ctx.store.all('creators').slice().sort((a, b) => (b.followers || 0) - (a.followers || 0));
  return list.map(({ videos, ...c }, i) => { const rep = creatorsSvc.report({ ...c, videos }); return { ...c, rank: c.followers != null ? i + 1 : null, stats: rep.summary, months: creatorsSvc.monthly(videos || [], c.history || []).map(({ top, ...m }) => m) }; });
});
r.get('/api/creators/search', async (req) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) throw new HttpError(400, 'Type at least 2 characters');
  const lc = q.toLowerCase();
  const tracked = ctx.store.all('creators');
  const isTracked = (x) => tracked.find((c) => (x.url && c.url === x.url) || (x.channelId && c.channelId === x.channelId) || (x.handle && c.handle && c.handle.toLowerCase() === x.handle.toLowerCase() && c.platform === x.platform));
  const results = []; const errors = [];
  const direct = creatorsSvc.classify(q);
  if (direct) results.push({ ...direct, name: direct.handle || q, verified: false, direct: true });
  // Clients and prospects you already have
  for (const c of ctx.store.all('clients', (x) => x.name.toLowerCase().includes(lc))) results.push({ platform: 'client', name: c.name, clientId: c.id, source: 'Your client', verified: true });
  for (const p of ctx.store.all('prospects', (x) => `${x.name} ${x.handle}`.toLowerCase().includes(lc))) results.push({ platform: (p.platforms || [])[0] || 'other', name: p.name, handle: p.handle || '', prospectId: p.id, source: 'Prospect', verified: true });
  if (!direct || direct.maybeOther) {
    try { results.push(...(await creatorsSvc.searchYouTube(q)).slice(0, 10)); } catch (e) { errors.push(`YouTube: ${e.message}`); }
  }
  if (req.query.ai === '1') { try { results.push(...await creatorsSvc.searchWithAI(q)); } catch (e) { errors.push(e.message); } }
  return { results: results.map((x) => ({ ...x, trackedId: isTracked(x)?.id || null })), errors };
});
r.get('/api/creators/:id', (req, b, p) => { const c = must(ctx.store.get('creators', p.id)); return { ...c, months: creatorsSvc.monthly(c.videos || [], c.history || []) }; });
/** CSV for spreadsheets: ?of=months (default) or ?of=uploads */
/** Social Blade-style report: daily and monthly gains, projections, grade, earnings estimates. ?format=csv&of=daily for spreadsheets. */
r.get('/api/creators/:id/report', (req, b, p) => { const c = must(ctx.store.get('creators', p.id)); return { creator: { id: c.id, name: c.name, platform: c.platform, handle: c.handle, url: c.url }, ...creatorsSvc.report(c) }; });
r.get('/api/creators/:id/export.csv', (req, res, p) => {
  const c = ctx.store.get('creators', p.id); if (!c) return send(res, 404, { error: 'Not found' });
  const q = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  let rows;
  if (req.query.of === 'daily') { const rep = creatorsSvc.report(c); rows = [['date', 'followers', 'followers_change', 'views_tracked_uploads', 'views_change', 'uploads_tracked', 'est_earnings_low_usd', 'est_earnings_high_usd'], ...rep.daily.map((d) => [d.date, d.followers, d.followersDelta, d.views, d.viewsDelta, d.uploads, d.earningsLow, d.earningsHigh])]; }
  else if (req.query.of === 'projections') { const rep = creatorsSvc.report(c); rows = [['in', 'date', 'followers', 'views'], ...rep.projections.map((x) => [x.label, x.date, x.followers, x.views])]; }
  else if (req.query.of === 'uploads') rows = [['date', 'date_estimated', 'type', 'title', 'views', 'likes', 'comments', 'shares', 'length_seconds', 'url'], ...(c.videos || []).map((v) => [v.date, v.dateApprox ? 'yes' : 'no', v.kind, v.title, v.views, v.likes, v.comments, v.shares, v.durationSec, v.url])];
  else rows = [['month', 'uploads', 'long_form', 'shorts', 'live', 'views_to_date', 'avg_views', 'median_views', 'likes', 'comments', 'shares', 'engagement_pct', 'avg_length_seconds', 'followers_end_of_month', 'followers_change', 'top_upload', 'top_upload_views'], ...creatorsSvc.monthly(c.videos || [], c.history || []).map((m) => [m.month, m.uploads, m.videos, m.shorts, m.lives, m.views, m.avgViews, m.medianViews, m.likes, m.comments, m.shares, m.engagementPct, m.avgDurationSec, m.followers, m.followersDelta, m.top?.title, m.top?.views])];
  const name = `${String(c.name).replace(/[^\w\- ]+/g, '').trim() || 'creator'} - ${{ uploads: 'uploads', daily: 'daily', projections: 'projections' }[req.query.of] || 'by month'}.csv`;
  return send(res, 200, '\ufeff' + rows.map((r) => r.map(q).join(',')).join('\r\n'), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` });
}, { stream: true });
r.post('/api/creators', (req, b) => {
  const platform = PLATFORMS_C.includes(b.platform) ? b.platform : 'other';
  if (!b.name && !b.handle && !b.url) throw new HttpError(400, 'Give the creator a name, handle or profile link');
  const h = String(b.handle || '').replace(/^@/, '');
  const fromHandle = h ? { youtube: `https://www.youtube.com/@${h}`, tiktok: `https://www.tiktok.com/@${h}`, instagram: `https://www.instagram.com/${h}/`, x: `https://x.com/${h}` }[platform] : null;
  const url = (b.url && /^https?:\/\//.test(b.url) ? b.url : null) || fromHandle || null;
  const dup = ctx.store.find('creators', (c) => (url && c.url === url) || (b.channelId && c.channelId === b.channelId));
  if (dup) return dup;
  const c = ctx.store.insert('creators', {
    platform, name: String(b.name || b.handle || url).slice(0, 80), handle: String(b.handle || '').slice(0, 60), url, channelId: b.channelId || null, avatar: b.avatar || null,
    about: String(b.about || '').slice(0, 300), followers: typeof b.followers === 'number' ? b.followers : null, followersSource: typeof b.followers === 'number' ? 'search' : null,
    clientId: b.clientId || null, prospectId: b.prospectId || null, tags: [], notes: '', verified: !!b.verified, videos: [], metrics: {}, history: typeof b.followers === 'number' ? [{ at: now(), followers: b.followers, avgViews: null }] : [], addedBy: actorOf(req),
  });
  audit.log(actorOf(req), 'creator.tracked', { creatorId: c.id, name: c.name, platform });
  if (url && ['youtube', 'tiktok'].includes(platform)) queue.enqueue('creator.sync', { creatorId: c.id, full: true }, { dedupeKey: `creator:${c.id}:full` });
  events.publish('creators', {});
  return c;
});
r.patch('/api/creators/:id', (req, b, p) => {
  must(ctx.store.get('creators', p.id)); const patch = {};
  for (const k of ['name', 'handle', 'url', 'notes', 'tags', 'about']) if (b[k] !== undefined) patch[k] = b[k];
  if (b.name !== undefined) patch.nameLocked = true;
  if (b.followers !== undefined) { patch.followers = b.followers === '' || b.followers == null ? null : Math.max(0, Math.round(Number(b.followers))); patch.followersSource = 'manual'; }
  const c = ctx.store.update('creators', p.id, patch);
  if (b.followers !== undefined) ctx.store.update('creators', p.id, (x) => ({ history: [...(x.history || []), { at: now(), followers: patch.followers, avgViews: x.metrics?.avgViews ?? null }].slice(-180) }));
  events.publish('creators', {});
  return c;
});
r.post('/api/creators/:id/sync', (req, b, p) => queue.enqueue('creator.sync', { creatorId: must(ctx.store.get('creators', p.id)).id, full: !!b.full }, { dedupeKey: `creator:${p.id}${b.full ? ':full' : ''}`, actor: actorOf(req), title: b.full ? 'Collect full upload history' : undefined }));
r.post('/api/creators/sync-all', (req) => ctx.store.all('creators').map((c) => queue.enqueue('creator.sync', { creatorId: c.id }, { dedupeKey: `creator:${c.id}`, actor: actorOf(req) }).id));
r.del('/api/creators/:id', (req, b, p) => { const c = must(ctx.store.get('creators', p.id)); ctx.store.remove('creators', c.id); audit.log(actorOf(req), 'creator.untracked', { creatorId: c.id, name: c.name }); events.publish('creators', {}); return { ok: true }; });
r.post('/api/creators/:id/prospect', (req, b, p) => {
  const c = must(ctx.store.get('creators', p.id));
  if (c.prospectId && ctx.store.get('prospects', c.prospectId)) return ctx.store.get('prospects', c.prospectId);
  const pr = ctx.store.insert('prospects', { name: c.name, type: 'creator', handle: c.handle || '', platforms: [c.platform], why: c.about || '', angle: '', publicContact: '', stage: 'new', verified: !!c.verified, source: 'analytics', followers: c.followers || null });
  ctx.store.update('creators', c.id, { prospectId: pr.id }); events.publish('prospects', {}); events.publish('creators', {});
  audit.log(actorOf(req), 'prospect.created', { prospectId: pr.id, from: 'creator' });
  return pr;
});

r.get('/api/analytics', () => {
  const posts = ctx.store.all('posts', (p) => p.status === 'published');
  const sum = (p) => Object.values(p.stats || {}).reduce((t, s) => ({ views: t.views + (s.views || 0), likes: t.likes + (s.likes || 0), comments: t.comments + (s.comments || 0), shares: t.shares + (s.shares || 0) }), { views: 0, likes: 0, comments: 0, shares: 0 });
  const byClient = {}; const byPlatform = {}; const byDay = {};
  for (const p of posts) {
    const s = sum(p); const c = ctx.store.get('clients', p.clientId)?.name || 'Unknown';
    byClient[c] = byClient[c] || { posts: 0, views: 0, likes: 0 }; byClient[c].posts++; byClient[c].views += s.views; byClient[c].likes += s.likes;
    for (const [plat, st] of Object.entries(p.stats || {})) { byPlatform[plat] = byPlatform[plat] || { views: 0, likes: 0, posts: 0 }; byPlatform[plat].views += st.views || 0; byPlatform[plat].likes += st.likes || 0; byPlatform[plat].posts++; }
    const d = (p.publishedAt || '').slice(0, 10); if (d) { byDay[d] = byDay[d] || { posts: 0, views: 0 }; byDay[d].posts++; byDay[d].views += s.views; }
  }
  // Each short's public link (for the Top shorts table), however it was found.
  const linkOf = (p) => { const k = require('./automation/publicstats').knownLinks(p); return Object.values(p.stats || {}).find((x) => x?.url)?.url || k.youtube || Object.values(k)[0] || null; };
  const top = posts.map((p) => ({ id: p.id, title: p.yt?.title || p.title, client: ctx.store.get('clients', p.clientId)?.name, publishedAt: p.publishedAt, ...sum(p), clipId: p.clipId, platforms: p.platforms || [], url: linkOf(p), hasStats: !!p.stats })).sort((a, b) => b.views - a.views).slice(0, 12);
  return { total: posts.length, tracked: posts.filter((p) => p.stats).length, byClient, byPlatform, byDay, top, lastSync: posts.map((p) => p.statsAt).filter(Boolean).sort().pop() || null };
});

// ------------------------------------------------------------ agents
r.get('/api/agents', () => ({ ...ai.agentStatus(), usage: ctx.store.all('usage', (u) => u.month === monthKey()).slice(-200).reverse() }));
r.post('/api/agents/test/:provider', (req, b, p) => ai.test(p.provider), { roles: OWNER });
r.post('/api/agents/ask', async (req, b) => { const res = await ai.ask({ role: b.role || 'operations', prompt: String(b.prompt || ''), provider: b.provider, maxTokens: 800 }); return res; }, { roles: OWNER });

// ------------------------------------------------------------ system
r.get('/api/health', () => health.check());
r.get('/api/resources', () => ({ current: resources.last, history: resources.history(), gate: resources.heavyGate() }));
r.post('/api/mode', (req, b) => ({ mode: resources.setMode(b.mode, actorOf(req)) }), { roles: STAFF });
r.get('/api/logs', (req) => audit.query({ q: req.query.q, level: req.query.level, clientId: req.query.clientId, limit: Number(req.query.limit || 300) }));
r.post('/api/backup', () => ({ file: ctx.store.backup(paths.backups()) }), { roles: OWNER });
r.get('/api/backups', () => fs.readdirSync(paths.backups()).filter((f) => f.endsWith('.json')).sort().reverse().map((f) => ({ name: f, size: fs.statSync(path.join(paths.backups(), f)).size })), { roles: OWNER });
r.post('/api/restore', (req, b) => {
  const f = path.join(paths.backups(), path.basename(String(b.name || '')));
  if (!fs.existsSync(f)) throw new HttpError(404, 'Backup not found');
  ctx.store.backup(paths.backups()); ctx.store.restore(f);
  audit.log(actorOf(req), 'backup.restored', { file: b.name }, 'warn');
  return { ok: true };
}, { roles: OWNER });
r.post('/api/system/redetect', async () => { Object.assign(ctx.capabilities, await ff.detect()); return ctx.capabilities; }, { roles: OWNER });
r.post('/api/system/open', (req, b) => {
  if (b.url && ctx.openExternal && /^https?:\/\//.test(b.url)) { ctx.openExternal(b.url); return { ok: true }; }
  if (b.path && fs.existsSync(b.path)) { if (b.reveal && ctx.revealFile) ctx.revealFile(b.path); else if (ctx.openPath) ctx.openPath(b.path); return { ok: true }; }
  throw new HttpError(400, ctx.electron ? 'Nothing to open' : 'Opening files is only available in the desktop app');
}, { roles: STAFF });
// ---- Use on your iPhone: the engine serves the app to the phone over Wi-Fi (or a public URL)
function phoneUser(owner, create) {
  let u = ctx.store.find('users', (x) => x.device === 'phone' && x.forUser === owner.id);
  if (!u && create) u = ctx.store.insert('users', { id: makeId('u_'), name: `${owner.name}'s phone`, role: owner.role, token: 'eu_' + crypto.randomBytes(24).toString('base64url'), device: 'phone', forUser: owner.id });
  return u;
}
r.get('/api/phone', async (req) => {
  const lanOn = !!ctx.setting('server.lan', false); const pub = String(ctx.setting('server.publicUrl', '') || '').replace(/\/$/, '');
  // Tailscale first (works at home and away), then this Wi-Fi's address. A public address set in Settings wins.
  const host = pub || (ctx.tailscaleAddress ? `http://${ctx.tailscaleAddress}:${ctx.port}` : ctx.lanAddress ? `http://${ctx.lanAddress}:${ctx.port}` : null);
  const u = phoneUser(req.user, false);
  const url = host && u ? `${host}/?token=${u.token}` : null;
  return { lanOn, lanActive: !!ctx.lanAddress, tailscale: ctx.tailscaleAddress || null, publicUrl: pub || null, host, url, qr: url ? await require('qrcode').toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) : null, canRestart: !!ctx.relaunch };
}, { roles: OWNER });
r.post('/api/phone/link', (req) => { const u = phoneUser(req.user, true); audit.log(actorOf(req), 'phone.linked', { userId: u.id }); return { ok: true }; }, { roles: OWNER });
r.post('/api/phone/unlink', (req) => { const u = phoneUser(req.user, false); if (u) ctx.store.remove('users', u.id); audit.log(actorOf(req), 'phone.unlinked', {}); return { ok: true }; }, { roles: OWNER });
r.post('/api/system/restart', (req) => { if (!ctx.relaunch) throw new HttpError(400, 'Restart Euclidean by closing it from the tray and opening it again.'); audit.log(actorOf(req), 'system.restart', {}); setTimeout(() => ctx.relaunch(), 300); return { ok: true }; }, { roles: OWNER });
r.post('/api/system/pick-folder', async (req, b) => { if (!ctx.pickFolder) throw new HttpError(400, 'Choosing a folder is only available in the desktop app'); return { path: await ctx.pickFolder(b) }; });
r.post('/api/system/pick', async (req, b) => { if (!ctx.pickFiles) throw new HttpError(400, 'File picker is only available in the desktop app'); return { paths: await ctx.pickFiles(b) }; });
r.post('/api/sandbox/simulate-inbound', (req, b) => {
  // Test environment only: lets you rehearse the inbound → triage → revision flow without a phone.
  if (ctx.setting('environment') === 'production') throw new HttpError(400, 'Only available in the test environment');
  const contact = must(ctx.store.get('contacts', b.contactId), 'Contact not found');
  const channel = b.channel || (contact.phones.length ? 'sms' : 'email');
  return messaging.receive({ channel, providerId: `sim-${Date.now()}`, from: channel === 'sms' ? contact.phones[0] : contact.emails[0], fromName: contact.name, subject: b.subject, body: String(b.body || ''), at: now() });
}, { roles: OWNER });

// ------------------------------------------------------------ Studio projects
r.get('/api/projects', (req) => ctx.store.all('projects', (p) => !req.query.clientId || p.clientId === req.query.clientId).map(({ data, ...p }) => ({ ...p, sequences: data?.sequences?.length || 0, media: data?.media?.length || 0 })).reverse());
r.post('/api/projects', (req, b) => ctx.store.insert('projects', { name: b.name || 'Untitled', clientId: b.clientId || null, data: b.data || emptyProject(b), exports: [] }));
function emptyProject(b) {
  const W = b.width || 1080, H = b.height || 1920;
  const track = (type, name) => ({ type, name, muted: false, locked: false, volume: { base: 1 }, clips: [] });
  return { app: 'velo', version: 1, media: [], sequences: [{ id: 's1', name: 'Sequence 1', width: W, height: H, fps: b.fps || 30, videoTracks: [track(0, 'V1'), track(0, 'V2'), track(0, 'V3')], audioTracks: [track(1, 'A1'), track(1, 'A2')] }], openTabs: ['s1'], activeSequence: 's1', nextClipId: '1' };
}
r.get('/api/projects/:id', (req, b, p) => must(ctx.store.get('projects', p.id)));
// B-roll bank (Studio → B-roll tab): the good cut-away shots of a client's footage (drone first), found by Look
// through, plus B-roll files you add yourself. Drag one onto the timeline and it goes in, picture only.
r.get('/api/broll/bank', (req) => {
  // Each video's B-roll stays with that video: only the footage this project is made from, one folder per video, plus
  // the files you added to this project.
  const proj = req.query.projectId ? ctx.store.get('projects', String(req.query.projectId)) : null;
  const vision = require('./video/vision'); const m = require('./video/montage');
  const hidden = new Set(ctx.store.settings.brollHidden || []);
  const clip = proj?.clipId ? ctx.store.get('clips', proj.clipId) : null;
  const paths_ = new Set((proj?.data?.media || []).map((x) => x.path));
  const assets = ctx.store.all('assets', (a) => a.path && fs.existsSync(a.path) && a.info?.hasVideo !== false && (a.id === clip?.assetId || paths_.has(a.path)));
  const folders = [];
  for (const a of assets) {
    let v = null; try { v = vision.cached(a.path, a.workDir); } catch { /* not looked through */ }
    const items = [];
    // Every shot from the footage's Shots list (Production → Footage → Shots), in the order they happen, so anything
    // there can be dragged in. Long shots give their middle 6 s (trim or stretch it on the timeline).
    for (const x of v?.shots || []) {
      if (x.e - x.s < 0.4) continue;
      const key = `${a.id}:${x.s.toFixed(1)}`; if (hidden.has(key)) continue;
      const len = x.e - x.s; const take = Math.min(len, 6); const mid = (x.s + x.e) / 2;
      const s0 = len <= 6 ? x.s : mid - take / 2;
      items.push({ key, path: a.path, assetId: a.id, from: a.name, s: Math.round(s0 * 100) / 100, e: Math.round((s0 + take) * 100) / 100, at: Math.round(x.s * 10) / 10, kind: m.isDrone(x) ? 'drone' : x.kind || 'shot', faces: x.faces || 0, dark: x.bright != null && x.bright < 40, what: x.what || '', score: Math.round(m.shotScore(x) * 100) + (m.isDrone(x) ? 30 : 0) });
    }
    items.sort((p, q) => p.at - q.at);
    folders.push({ id: a.id, name: String(a.name || 'Video').replace(/\.[^.]+$/, ''), looked: !!v, items: items.slice(0, 600) });
  }
  const own = (ctx.store.settings.brollBank || []).filter((x) => proj && x.projectId === proj.id && fs.existsSync(x.path)).map((x) => ({ key: `file:${x.path}`, path: x.path, from: 'Your B-roll', s: 0, e: null, kind: 'file', what: x.name || path.basename(x.path), score: 1000 }));
  if (own.length) folders.unshift({ id: 'mine', name: 'Your B-roll for this video', looked: true, items: own });
  return { folders, items: folders.flatMap((f) => f.items), footage: assets.length, looked: folders.filter((f) => f.id !== 'mine' && f.looked).length };
});
r.post('/api/broll/bank', (req, b) => {
  const list = (Array.isArray(b.paths) ? b.paths : []).map(String).filter((f) => fs.existsSync(f));
  if (!list.length) throw new HttpError(400, 'Pick one or more video files.');
  if (!b.projectId) throw new HttpError(400, 'Open a project first: B-roll you add belongs to that video.');
  const have = ctx.store.settings.brollBank || [];
  ctx.store.settings.brollBank = [...have, ...list.filter((f) => !have.some((x) => x.path === f && x.projectId === b.projectId)).map((f) => ({ path: f, name: path.basename(f), projectId: String(b.projectId), addedAt: new Date().toISOString() }))]; ctx.store.touch();
  return { ok: true, added: list.length };
});
r.post('/api/broll/bank/hide', (req, b) => {
  const key = String(b.key || ''); if (!key) throw new HttpError(400, 'Nothing to remove');
  if (key.startsWith('file:')) ctx.store.settings.brollBank = (ctx.store.settings.brollBank || []).filter((x) => `file:${x.path}` !== key);
  else ctx.store.settings.brollHidden = [...new Set([...(ctx.store.settings.brollHidden || []), key])].slice(-5000);
  ctx.store.touch(); return { ok: true };
});
// ---- AI editing (Studio's AI box, agents, and anything with an agent token)
const editOps = require('./video/edit-ops');
r.get('/api/projects/:id/summary', (req, b, p) => ({ text: editOps.summarize(must(ctx.store.get('projects', p.id))) }));
// Studio "Add from a link": a YouTube (or any yt-dlp) link -> its audio as an MP3 in <data>/studio/links, ready to import.
// The same link is only downloaded once.
r.post('/api/studio/link', async (req, b) => {
  const url = String(b?.url || '').trim();
  if (!/^https?:\/\/\S+$/i.test(url)) throw new HttpError(400, 'Paste a full link, like https://www.youtube.com/watch?v=...');
  const ff = require('./video/ffmpeg'); const { run } = require('./core/util');
  if (!ctx.capabilities.ytdlp) { await ff.detect().catch(() => {}); if (!ctx.capabilities.ytdlp) throw new HttpError(400, 'The YouTube downloader (yt-dlp) isn\'t installed yet. Open Production and press the fix button for FFmpeg and yt-dlp, then try again.'); }
  const dir = path.join(paths.root, 'studio', 'links'); fs.mkdirSync(dir, { recursive: true });
  const key = require('crypto').createHash('sha1').update(url.replace(/[&?](si|feature|pp)=[^&]*/g, '')).digest('hex').slice(0, 16);
  const meta = path.join(dir, `${key}.json`);
  try { const m = JSON.parse(fs.readFileSync(meta, 'utf8')); if (m.file && fs.existsSync(m.file) && fs.statSync(m.file).size > 1000) return { path: m.file, title: m.title }; } catch { /* not downloaded yet */ }
  let got = '', title = '';
  try {
    const r2 = await run(ff.ytdlpBin(), ['-f', 'bestaudio/best', '--no-playlist', '--max-filesize', '400M', '-o', path.join(dir, `${key}.src.%(ext)s`), '--print', 'after_move:%(filepath)s\t%(title)s', '--', url], { timeoutMs: 600000 });
    const line = r2.out.trim().split('\n').pop() || ''; [got, title] = line.split('\t');
  } catch (e) { throw new HttpError(400, `Couldn't get the audio from that link. Check it opens in a browser and isn't private. (${String(e.message || e).split('\n').pop().slice(0, 160)})`); }
  if (!got || !fs.existsSync(got)) got = fs.readdirSync(dir).filter((f) => f.startsWith(`${key}.src.`)).map((f) => path.join(dir, f))[0];
  if (!got) throw new HttpError(400, "Couldn't get the audio from that link.");
  // Named after the video's title, so it reads well in the Project panel.
  const nice = String(title || 'Audio from link').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Audio from link';
  const mp3 = path.join(dir, `${nice} ${key.slice(0, 6)}.mp3`);
  await run(ff.bin('ffmpeg'), ['-hide_banner', '-y', '-i', got, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', mp3], { timeoutMs: 600000 });
  try { fs.unlinkSync(got); } catch { /* keep */ }
  fs.writeFileSync(meta, JSON.stringify({ url, file: mp3, title: title || 'Audio from link', at: new Date().toISOString() }));
  return { path: mp3, title: title || 'Audio from link' };
});
// Studio "Add captions": caption pieces (with word timings) for the video clips on the timeline, from each video's
// transcript. Videos without one are listed in `missing`; /api/studio/transcribe makes them.
r.post('/api/studio/captions', async (req, b) => {
  const captions = require('./video/captions'); const st = { wordsPerLine: Math.max(1, Math.min(8, Number(b.wordsPerLine) || 3)), uppercase: b.uppercase !== false };
  const out = []; const missing = new Set(); const seen = new Map();
  for (const c of (b.clips || []).slice(0, 500)) {
    const file = String(c.path || '');
    if (!seen.has(file)) seen.set(file, await require('./jobs/handlers').studioTranscriptAligned(file));
    const t = seen.get(file); if (!t) { missing.add(c.path); continue; }
    const speed = Math.abs(Number(c.speed) || 1); const a = Number(c.in) || 0; const z = a + (Number(c.duration) || 0) * speed;
    for (const k of captions.captionChunks({ words: t.words || [], range: { start: a, end: z }, style: st })) {
      out.push({ start: Number(c.start) + k.start / speed, duration: Math.max(0.05, (k.end - k.start) / speed), text: k.text, words: k.words.map((w) => ({ ...w, s: w.s / speed, e: w.e / speed })) });
    }
  }
  // Pieces never overlap (two clips' transcripts can), so short lines don't stack on top of each other.
  out.sort((x, y) => x.start - y.start);
  for (let i = 0; i < out.length - 1; i++) out[i].duration = Math.max(0.05, Math.min(out[i].duration, out[i + 1].start - out[i].start));
  // Still transcribing: how far along, and whether it failed (so the Captions bar stops waiting and says why).
  const failed = []; let progress = null;
  for (const file of missing) {
    const a = ctx.store.find('assets', (x) => x.path === file);
    const jobs = ctx.store.all('jobs', (j) => (a ? j.type === 'transcribe' && j.payload?.assetId === a.id : j.type === 'studio.transcribe' && j.payload?.path === file));
    const last = jobs[jobs.length - 1];
    if (last?.status === 'failed') failed.push(String(last.error || 'the transcription job failed').slice(0, 200));
    else if (last && ['queued', 'running'].includes(last.status)) progress = Math.min(progress ?? 1, last.progress || 0);
  }
  return { captions: out, missing: [...missing], failed, progress };
});
r.post('/api/studio/transcribe', (req, b) => {
  const jobs = [];
  for (const file of [...new Set(b.paths || [])].slice(0, 20)) {
    if (!file || !fs.existsSync(file)) continue;
    const a = ctx.store.find('assets', (x) => x.path === file);
    jobs.push(a ? queue.enqueue('transcribe', { assetId: a.id }, { clientId: a.clientId, actor: actorOf(req), dedupeKey: `transcribe:${a.id}` }) : queue.enqueue('studio.transcribe', { path: file }, { actor: actorOf(req), dedupeKey: `studio.transcribe:${file}` }));
  }
  return { queued: jobs.length };
});
r.post('/api/projects/:id/ai-edit', async (req, b, p) => {
  let pr = must(ctx.store.get('projects', p.id));
  const instruction = String(b.instruction || '').trim(); if (!instruction) throw new HttpError(400, 'Tell the AI what to change.');
  if (b.data?.sequences) pr = ctx.store.update('projects', pr.id, { data: b.data }); // edit what's on screen, unsaved changes included
  const r = await editOps.aiEdit({ project: pr, instruction, actor: actorOf(req), provider: b.provider || undefined });
  return { done: r.done, errors: r.errors, say: r.say, provider: r.provider, changed: r.changed, data: ctx.store.get('projects', pr.id).data };
});
r.post('/api/projects/:id/ops', (req, b, p) => {
  let pr = must(ctx.store.get('projects', p.id));
  if (b.data?.sequences) pr = ctx.store.update('projects', pr.id, { data: b.data });
  const r = editOps.commit(pr, b.ops || [], { actor: actorOf(req), via: 'api' });
  return { done: r.done, errors: r.errors, changed: r.changed, data: ctx.store.get('projects', pr.id).data };
});
r.post('/api/projects/:id/ai-undo', (req, b, p) => ({ ...editOps.undo(must(ctx.store.get('projects', p.id)), actorOf(req)), data: ctx.store.get('projects', p.id).data }));
r.get('/api/projects/:id/ai-history', (req, b, p) => (must(ctx.store.get('projects', p.id)).aiHistory || []).map(({ before, ...h }) => h).reverse());
// Agents (Astra, external agents with a token) can edit Studio projects with the same operations.
r.get('/api/agent/projects', () => ctx.store.all('projects').map((x) => ({ id: x.id, name: x.name, clientId: x.clientId, updatedAt: x.updatedAt })), { roles: AGENT });
r.get('/api/agent/projects/:id/summary', (req, b, p) => ({ text: editOps.summarize(must(ctx.store.get('projects', p.id))), operations: editOps.OPS_DOC }), { roles: AGENT });
r.post('/api/agent/projects/:id/ops', (req, b, p) => { const r = editOps.commit(must(ctx.store.get('projects', p.id)), b.ops || [], { actor: `agent:${req.user.name}`, via: `agent:${req.user.agentId || req.user.name}` }); return { done: r.done, errors: r.errors, changed: r.changed }; }, { roles: AGENT });
r.post('/api/agent/projects/:id/edit', async (req, b, p) => { const r = await editOps.aiEdit({ project: must(ctx.store.get('projects', p.id)), instruction: String(b.instruction || ''), actor: `agent:${req.user.name}`, agent: req.user.agentId || req.user.name }); return { done: r.done, errors: r.errors, say: r.say }; }, { roles: AGENT });
r.put('/api/projects/:id', (req, b, p) => {
  const pr = must(ctx.store.get('projects', p.id));
  // Keep preview-proxy fields the engine filled in after the editor last loaded the project.
  const known = Object.fromEntries((pr.data?.media || []).map((m) => [m.id, m]));
  for (const m of b.data?.media || []) { const k = known[m.id]; if (k && k.proxy && !m.proxy) { m.proxy = k.proxy; m.proxyPending = false; } }
  // Only touch the name when one is sent (autosaves send data only; an undefined name used to wipe it).
  // A rename alone (no data) keeps the project's contents.
  return ctx.store.update('projects', p.id, { ...(b.data ? { data: b.data } : {}), ...(b.name ? { name: String(b.name).slice(0, 120) } : {}) });
});
r.del('/api/projects/:id', (req, b, p) => ({ ok: ctx.store.remove('projects', p.id) }));
// Serper (Google search, paid): searches used today / in total and the daily limit, for Settings → Connections → Web search.
// The compression engine (server/video/convert.js): the formats it can make.
r.get('/api/convert/formats', () => require('./video/convert').formats());
// Convert or compress a file already on this PC (a path, a footage id, a clip's latest render, or a Studio project's last export):
// { path | assetId | clipId | projectId, format, quality: high|balanced|small, targetMB (e.g. 20), height, name, outDir, reveal }.
r.post('/api/convert', (req, b) => {
  let input = b.path ? path.resolve(String(b.path)) : null;
  if (!input && b.assetId) input = must(ctx.store.get('assets', b.assetId), 'Footage not found').path;
  if (!input && b.clipId) { const c = must(ctx.store.get('clips', b.clipId), 'Clip not found'); const v = c.versions?.[(c.currentVersion || c.versions.length) - 1]; input = v?.path || v?.file; }
  if (!input && b.projectId) { const pr = must(ctx.store.get('projects', b.projectId), 'Project not found'); input = (pr.exports || []).slice(-1)[0]?.path; }
  if (!input || !fs.existsSync(input)) throw new HttpError(400, 'Pick a video first (or export the Studio project once).');
  return queue.enqueue('video.convert', convertPayload(input, b), { actor: actorOf(req), title: `${b.targetMB ? `Compress under ${b.targetMB} MB` : 'Convert'}: ${path.basename(input)}` });
});
// The same for a file sent from a browser or phone (multipart). Fields: format, quality, targetMB, height, name.
r.post('/api/convert/upload', async (req) => {
  const { files, fields } = await receiveUpload(req, paths.tmp('convert-in'), { maxBytes: 8 * 1024 ** 3 });
  if (!files.length) throw new HttpError(400, 'No file arrived. Try again.');
  return queue.enqueue('video.convert', { ...convertPayload(files[0].path, fields), upload: true }, { actor: actorOf(req) });
}, { raw: true });
// Download a finished conversion (the browser and phone).
r.get('/api/convert/:jobId/file', (req, res, p) => { const j = ctx.store.get('jobs', p.jobId); const f = j?.type === 'video.convert' ? j.result?.path : null; if (!f || !fs.existsSync(f)) return send(res, 404, { error: 'Not ready yet' }); res.setHeader('Content-Disposition', `attachment; filename="${path.basename(f).replace(/"/g, '')}"`); return serveFile(req, res, f); }, { stream: true });
function convertPayload(input, b) {
  const fmts = require('./video/convert').FORMATS;
  return { input, format: fmts[b.format] ? b.format : 'mp4', quality: ['high', 'balanced', 'small'].includes(b.quality) ? b.quality : 'balanced', targetMB: Math.max(0, Math.min(4000, Number(b.targetMB) || 0)), height: Number(b.height) || 0, fps: Number(b.fps) || 0, name: b.name ? String(b.name).slice(0, 120) : null, outDir: b.outDir ? path.resolve(String(b.outDir)) : null, reveal: !!b.reveal };
}
r.get('/api/projects/:id/export-defaults', (req, b, p) => {
  const pr = must(ctx.store.get('projects', p.id));
  const folder = ctx.setting('studio.exportFolder', '') || path.join(require('os').homedir(), 'Videos', 'Euclidean');
  return { folder, fileName: `${String(pr.name || '').replace(/[^\w\- ]+/g, '').trim() || 'Untitled edit'}.mp4`, desktop: !!ctx.pickFolder };
});
r.post('/api/projects/:id/export', (req, b, p) => {
  const pr = must(ctx.store.get('projects', p.id));
  let outDir = null; let fileName = null;
  if (b.folder) {
    outDir = path.resolve(String(b.folder));
    try { fs.mkdirSync(outDir, { recursive: true }); fs.accessSync(outDir, fs.constants.W_OK); } catch { throw new HttpError(400, `Euclidean can't save into ${outDir}. Choose another folder.`); }
    ctx.store.setSettings({ studio: { exportFolder: outDir } });
  }
  if (b.fileName) fileName = path.basename(String(b.fileName)).replace(/[<>:"/\\|?*]+/g, '').replace(/\.mp4$/i, '').trim().slice(0, 120) || null;
  // A clip fixed by hand in Studio teaches the clip machine how this editor cuts (server/video/taste.js learnEdit).
  if (pr.clipId && pr.origSegs) { try { const c = ctx.store.get('clips', pr.clipId); const a = c && ctx.store.get('assets', c.assetId); const words = a ? require('./jobs/handlers').loadTranscript(a)?.words : null; if (words) require('./video/taste').learnEdit({ project: pr, clip: c, words }); } catch { /* learning never blocks an export */ } }
  const fmts = require('./video/convert').FORMATS; const format = fmts[b.format] ? b.format : 'mp4';
  return queue.enqueue('studio.export', { projectId: pr.id, outDir, fileName, reveal: b.reveal !== false, format, quality: ['high', 'balanced', 'small'].includes(b.quality) ? b.quality : 'high', targetMB: Math.max(0, Math.min(4000, Number(b.targetMB) || 0)), height: [0, 2160, 1440, 1080, 720, 540, 480, 360].includes(Number(b.height)) ? Number(b.height) : 0 }, { clientId: pr.clientId, actor: actorOf(req), title: `Export ${pr.name}` });
});
// Studio → Send to Approved: export the edit, then make it the clip's newest version (or a new clip), approved and on the
// schedule (held while publishing is on hold), so nothing has to be uploaded to YouTube by hand.
r.post('/api/projects/:id/send-to-approved', (req, b, p) => {
  let pr = must(ctx.store.get('projects', p.id));
  if (!pr.clipId && !pr.clientId && b.clientId) { must(ctx.store.get('clients', b.clientId)); pr = ctx.store.update('projects', pr.id, { clientId: b.clientId }); }
  if (!pr.clipId && !pr.clientId) throw new HttpError(400, 'Pick which client this video is for.');
  if (pr.clipId && pr.origSegs) { try { const c = ctx.store.get('clips', pr.clipId); const a = c && ctx.store.get('assets', c.assetId); const words = a ? require('./jobs/handlers').loadTranscript(a)?.words : null; if (words) require('./video/taste').learnEdit({ project: pr, clip: c, words }); } catch { /* learning never blocks */ } }
  const clientId = pr.clientId || ctx.store.get('clips', pr.clipId)?.clientId;
  return queue.enqueue('studio.export', { projectId: pr.id, outDir: paths.clientDir(clientId, 'studio'), fileName: null, reveal: false, format: 'mp4', quality: 'high', targetMB: 0, height: 0, toApproved: true }, { clientId, actor: actorOf(req), title: `Send to Approved: ${pr.name}` });
});
r.get('/api/projects/:id/velo', (req, res, p) => { const pr = must(ctx.store.get('projects', p.id)); const f = path.join(paths.tmp('velo'), `${pr.id}.velo`); fs.writeFileSync(f, JSON.stringify(pr.data, null, 1)); return serveFile(req, res, f, { download: `${pr.name.replace(/[^\w\- ]/g, '')}.velo` }); }, { stream: true });
r.post('/api/projects/:id/open-velo', (req, b, p) => {
  const pr = must(ctx.store.get('projects', p.id)); const f = path.join(paths.tmp('velo'), `${pr.id}.velo`); fs.writeFileSync(f, JSON.stringify(pr.data, null, 1));
  const velo = ctx.setting('tools.veloPath', '');
  if (velo && fs.existsSync(velo)) { spawn(velo, [f], { detached: true, stdio: 'ignore' }).unref(); return { ok: true }; }
  throw new HttpError(400, 'Set the Velo executable path in Settings → System');
});
r.post('/api/projects/:id/import-velo', (req, b, p) => { must(ctx.store.get('projects', p.id)); const data = JSON.parse(fs.readFileSync(String(b.path), 'utf8')); if (data.app !== 'velo') throw new HttpError(400, 'Not a Velo project'); return ctx.store.update('projects', p.id, { data }); });
r.post('/api/projects/:id/media', async (req, b, p) => {
  const pr = must(ctx.store.get('projects', p.id));
  let files = [];
  // Uploads (browser) arrive as multipart; the desktop app sends the files' own paths so nothing is copied.
  if ((req.headers['content-type'] || '').startsWith('multipart/')) files = (await receiveUpload(req, pr.clientId ? paths.clientDir(pr.clientId, 'studio-media') : paths.tmp('studio-media'))).files.map((f) => f.path);
  else files = ((await parseBody(req))?.paths || []).map(String);
  const added = []; const problems = [];
  for (const f of files) {
    if (!fs.existsSync(f)) { problems.push(`${path.basename(f)}: file not found`); continue; }
    const ext = path.extname(f).toLowerCase();
    const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff'].includes(ext);
    let info;
    try { info = await ff.probe(f); } catch (e) { problems.push(`${path.basename(f)}: not a video, audio or image file FFmpeg can read`); continue; }
    if (!info.hasVideo && !info.hasAudio && !isImage && ext !== '.svg') { problems.push(`${path.basename(f)}: no video or audio inside`); continue; }
    const kind = isImage ? 2 : ext === '.svg' ? 3 : info.hasVideo ? 0 : 1;
    const m = { id: makeId('m'), path: f, name: path.basename(f), kind, duration: kind >= 2 ? 5 : info.duration, width: info.width, height: info.height, fps: info.fps, hasVideo: info.hasVideo && kind !== 1, hasAudio: info.hasAudio && kind < 2, vcodec: info.vcodec, srcIn: 0, srcOut: -1 };
    // Studio previews every video from a light copy (it always has: the codec check never saw the codec), which keeps
    // playback and scrubbing smooth; exports use the original.
    if (kind === 0) { m.proxy = null; m.proxyPending = true; studioProxy.make(pr.id, m); }
    added.push(m);
  }
  if (!added.length && problems.length) throw new HttpError(400, `Nothing imported. ${problems.join(' · ')}`);
  // Re-read the project: an autosave may have replaced its data while files were being probed.
  const cur = ctx.store.get('projects', pr.id);
  const data = cur.data; data.media = [...(data.media || []), ...added];
  ctx.store.update('projects', pr.id, { data });
  return problems.length ? { media: added, problems } : added;
}, { raw: true });
/** Studio → Isolate voices: cleaned copies of these files' sound, made in the background (job studio.isolate). */
r.post('/api/projects/:id/isolate', (req, b, p) => {
  const pr = must(ctx.store.get('projects', p.id));
  const ids = [...new Set((b.mediaIds || []).map(String))].filter((x) => (pr.data.media || []).some((m) => m.id === x && m.hasAudio));
  if (!ids.length) throw new HttpError(400, 'There\'s no voice on the timeline to clean (music, muted and silent clips are left alone).');
  const mode = b.mode === 'clean' ? 'clean' : 'isolate';
  return queue.enqueue('studio.isolate', { projectId: pr.id, mediaIds: ids, mode }, { clientId: pr.clientId, actor: actorOf(req), dedupeKey: `studio.isolate:${pr.id}:${mode}:${ids.join(',')}` });
});
/** Studio → right-click → Extract Audio: writes the clip's sound to its own file and adds it to the bin. */
r.post('/api/projects/:id/extract-audio', async (req, b, p) => {
  const pr = must(ctx.store.get('projects', p.id));
  const m = must((pr.data.media || []).find((x) => x.id === b.mediaId), 'That clip\'s media is not in this project');
  if (!m.hasAudio) throw new HttpError(400, `${m.name} has no audio to extract`);
  const dir = pr.clientId ? paths.clientDir(pr.clientId, 'studio-media') : paths.tmp('studio-media');
  let out = path.join(dir, `${path.basename(m.path, path.extname(m.path))} (audio).m4a`); let n = 2;
  while (fs.existsSync(out)) out = path.join(dir, `${path.basename(m.path, path.extname(m.path))} (audio ${n++}).m4a`);
  await require('./core/util').run(ff.bin('ffmpeg'), ['-hide_banner', '-y', '-i', m.path, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '256k', out], { timeoutMs: 3600000 });
  const info = await ff.probe(out);
  const item = { id: makeId('m'), path: out, name: path.basename(out), kind: 1, duration: info.duration, hasVideo: false, hasAudio: true, srcIn: 0, srcOut: -1, extractedFrom: m.id };
  const cur = ctx.store.get('projects', pr.id); const data = cur.data; data.media = [...(data.media || []), item];
  ctx.store.update('projects', pr.id, { data });
  return item;
});
/** Media preview for Studio: only files referenced by a project or an asset can be served. */
// Quick cut (server/video/clipper.js): open a video, pick a stretch, crop, export. Separate from the clip machine.
const clipper = () => require('./video/clipper');
/** After a video is opened in Quick cut: its smooth preview copy and its searchable transcript, in the background. */
function clipperFollowUps(e, req) {
  if (e.proxyPending) queue.enqueue('clipper.proxy', { id: e.id }, { actor: actorOf(req), title: `Preview copy: ${e.name}`, dedupeKey: `clipper.proxy:${e.id}`, priority: 8 });
  if (e.info?.hasAudio && e.tx?.status !== 'ready') queue.enqueue('clipper.transcribe', { id: e.id }, { actor: actorOf(req), title: `Transcript: ${e.name}`, dedupeKey: `clipper.tx:${e.id}`, priority: 6 });
}
r.get('/api/clipper', () => ({ files: clipper().list().filter((x) => fs.existsSync(x.path)), folder: ctx.setting('studio.exportFolder', '') || path.join(require('os').homedir(), 'Videos', 'Euclidean'), desktop: !!ctx.pickFiles, clients: ctx.store.all('clients', (c) => c.status !== 'archived').map((c) => ({ id: c.id, name: c.name })) }));
r.post('/api/clipper/open', async (req, b) => {
  let file = String(b.path || '');
  if (b.assetId) file = must(ctx.store.get('assets', String(b.assetId)), 'That footage is gone').path;
  const e = await clipper().open(file); clipperFollowUps(e, req);
  return e;
});
r.post('/api/clipper/upload', async (req) => {
  const { files } = await receiveUpload(req, clipper().dir());
  const out = [];
  for (const f of files) { const e = await clipper().open(f.path, { uploaded: true }); clipperFollowUps(e, req); out.push(e); }
  return out;
}, { raw: true });
r.get('/api/clipper/:id', (req, b, p) => must(clipper().get(p.id), 'Open the video again'));
r.post('/api/clipper/link', (req, b) => { const url = String(b.url || '').trim(); if (!/^https?:\/\/\S+$/i.test(url)) throw new HttpError(400, 'Paste a full link, like https://www.youtube.com/watch?v=...'); return queue.enqueue('clipper.link', { url }, { actor: actorOf(req), title: 'Quick cut: download from link', priority: 8 }); });
r.get('/api/clipper/:id/transcript', (req, b, p) => must(clipper().transcript(p.id), 'Open the video again'));
r.post('/api/clipper/:id/transcript', (req, b, p) => { const e = must(clipper().get(p.id), 'Open the video again'); return queue.enqueue('clipper.transcribe', { id: e.id }, { actor: actorOf(req), title: `Transcript: ${e.name}`, dedupeKey: `clipper.tx:${e.id}`, priority: 6 }); });
r.get('/api/clipper/:id/wave', async (req, b, p) => ({ peaks: await clipper().wave(p.id) }));
r.get('/api/clipper/:id/strip', async (req, res, p) => { let f = null; try { f = await clipper().strip(p.id); } catch { /* none */ } if (!f || !fs.existsSync(f)) return send(res, 404, {}); return serveFile(req, res, f, { cache: true }); }, { stream: true });
r.del('/api/clipper/:id', (req, b, p) => { clipper().forget(p.id); return { ok: true }; });
r.post('/api/clipper/:id/export', (req, b, p) => {
  const e = must(clipper().get(p.id), 'Open the video again');
  if (b.folder) { const d = path.resolve(String(b.folder)); try { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); } catch { throw new HttpError(400, `Euclidean can't save into ${d}. Choose another folder.`); } ctx.store.setSettings({ studio: { exportFolder: d } }); }
  return queue.enqueue('clipper.export', { id: e.id, start: Number(b.start), end: Number(b.end), crop: b.crop || null, aspect: ['9:16', '1:1', '4:5', '16:9'].includes(b.aspect) ? b.aspect : null, size: b.size || 'original', name: String(b.name || '').slice(0, 120), folder: b.folder ? path.resolve(String(b.folder)) : '', clientId: b.clientId || null, reveal: b.reveal !== false }, { actor: actorOf(req), title: `Quick cut: ${e.name}`, priority: 8 });
});
r.get('/api/media', (req, res) => {
  const f = String(req.query.path || '');
  const allowed = ctx.store.all('projects').some((p) => (p.data?.media || []).some((m) => m.path === f || m.proxy === f)) || ctx.store.find('assets', (a) => a.path === f) || require('./video/clipper').allowed(f);
  if (!allowed) return send(res, 403, { error: 'File is not part of any project' });
  return serveFile(req, res, f);
}, { stream: true });
r.get('/api/media/thumb', async (req, res) => {
  const f = String(req.query.path || ''); const still = /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(f); const t = still ? 0 : Number(req.query.t || 1);
  const allowed = ctx.store.all('projects').some((p) => (p.data?.media || []).some((m) => m.path === f)) || !!ctx.store.find('assets', (a) => a.path === f) || (ctx.store.settings.brollBank || []).some((x) => x.path === f) || require('./video/clipper').allowed(f);
  if (!allowed) return send(res, 403, {});
  const out = path.join(paths.tmp('thumbs'), crypto.createHash('md5').update(f + t).digest('hex') + '.jpg');
  if (!fs.existsSync(out)) { try { await ff.thumbnail(f, out, t, 240); } catch { /* retry from the first frame below */ } }
  if (!fs.existsSync(out)) { try { await ff.thumbnail(f, out, 0, 240); } catch { /* unreadable */ } }
  if (!fs.existsSync(out)) return send(res, 404, {});
  return serveFile(req, res, out, { cache: true });
}, { stream: true });

// Bots (sidebar "Bots", server/bots/): Euclidean's own team of AI bots with live web, a browser and a VM each.
const bots = () => require('./bots');
const botErr = (fn) => (...a) => { try { const r = fn(...a); return r && r.then ? r.catch((e) => { throw e instanceof HttpError ? e : new HttpError(400, e.message); }) : r; } catch (e) { throw e instanceof HttpError ? e : new HttpError(400, e.message); } };
r.get('/api/bots', () => ({ bots: bots().list().map((b) => bots().summary(b)), brains: Object.fromEntries(bots().BRAINS.map((k) => [k, { label: require('./bots/agent').brainLabel(k), ready: k === 'auto' ? ai.anyConnected() : ai.connected(k) }])), desktop: !!ctx.botBrowser, web: { searxng: !!ctx.setting('ai.searxngUrl', ''), localNetwork: ctx.setting('web.localNetwork', false) === true } }));
r.post('/api/bots', botErr((req, b) => bots().create(b, actorOf(req))), { roles: OWNER });
// A bot from a pasted master prompt or a template (New bot → From a master prompt).
// Bots' scheduled tasks and the auto-run switch (per bot, and all bots at once).
r.get('/api/bots/schedules', () => { const B = require('./bots'); return { autoRun: ctx.setting('bots.autoRun', true) !== false, bots: ctx.store.all('bots').map((b) => ({ id: b.id, name: b.name, autoRun: b.schedulesOn !== false, tasks: (b.routines || []).map((r) => ({ ...r, when: B.describe(r), next: r.on && B.autoRunOn(b) ? B.nextRun(r) : null })) })) }; });
r.post('/api/bots/schedules/autorun', (req, b) => { ctx.store.settings.bots = { ...(ctx.store.settings.bots || {}), autoRun: b.on !== false }; ctx.store.touch(); audit.log(actorOf(req), 'bots.autorun', { on: b.on !== false }); events.publish('bots', {}); return { autoRun: b.on !== false }; });
r.get('/api/bots/templates', () => Object.entries(bots().TEMPLATES).map(([k, t]) => ({ id: k, name: t.name, emoji: t.emoji, color: t.color, role: t.role, kind: t.kind })));
r.get('/api/bots/shot', (req, res) => {
  const f = path.resolve(String(req.query.file || '')); const base = path.join(paths.root, 'bots');
  if (!f.startsWith(base + path.sep) || !/\.png$/i.test(f) || !fs.existsSync(f)) return send(res, 404, {});
  return serveFile(req, res, f, { cache: true });
}, { stream: true });
r.get('/api/bots/:id', (req, b, p) => { const bot = must(bots().get(p.id), 'No such bot'); return { bot: bots().summary(bot), ...bots().thread(p.id) }; });
r.patch('/api/bots/:id', botErr((req, b, p) => bots().update(p.id, b, actorOf(req))), { roles: OWNER });
r.del('/api/bots/:id', (req, b, p) => bots().remove(p.id, actorOf(req)), { roles: OWNER });
r.post('/api/bots/:id/send', botErr((req, b, p) => bots().send(p.id, b.text, actorOf(req))));
r.del('/api/bots/:id/thread', (req, b, p) => bots().clear(p.id));
r.del('/api/bots/messages/:id', botErr((req, b, p) => bots().unqueue(p.id)));
r.post('/api/bots/runs/:id/decide', botErr((req, b, p) => bots().decide(p.id, b.allow === true, actorOf(req))));
r.post('/api/bots/runs/:id/stop', (req, b, p) => bots().stop(p.id, actorOf(req)));
// The bot's computer (Docker VM) and browser.
r.get('/api/bots/:id/computer', async (req, b, p) => { must(bots().get(p.id), 'No such bot'); const c = require('./bots/computer'); const st = await c.status(p.id, { force: req.query.force === '1' }); return { ...st, files: st.ready ? c.listFiles(p.id).slice(0, 200) : [] }; });
r.post('/api/bots/computer/setup', () => queue.enqueue('bots.computer.setup', {}, { title: "Set up the bots' computer", dedupeKey: 'bots.computer.setup' }), { roles: OWNER });
r.post('/api/bots/computer/install', () => queue.enqueue('bots.computer.install', {}, { title: 'Install Docker Desktop', dedupeKey: 'bots.computer.install' }), { roles: OWNER });
r.post('/api/bots/:id/computer/stop', botErr((req, b, p) => require('./bots/computer').stop(p.id)));
r.post('/api/bots/:id/computer/reset', botErr((req, b, p) => require('./bots/computer').reset(p.id, { wipe: !!b.wipe })), { roles: OWNER });
r.post('/api/bots/:id/computer/folder', (req, b, p) => { const d = require('./bots/computer').workDir(p.id); if (ctx.openPath) ctx.openPath(d); return { folder: d }; });
// The founders at the controls: the bot's own browser live, and their clicks/typing/keys sent into it (logins stay
// in the bot's session). And a terminal into the bot's own computer (VM): the person's commands run without a card.
r.get('/api/bots/:id/screen', async (req, b, p) => {
  if (!ctx.botBrowser?.screen) throw new HttpError(400, "Taking over a bot's browser works in the Euclidean desktop app.");
  must(ctx.store.get('bots', p.id), 'That bot is gone');
  const s = await ctx.botBrowser.screen(p.id, { peek: req.query.peek === '1' });
  if (s.none) return { img: null, none: true };
  return { img: s.jpg ? `data:image/jpeg;base64,${s.jpg.toString('base64')}` : null, url: s.url, title: s.title, width: s.width, height: s.height, loading: s.loading, canBack: s.canBack, canForward: s.canForward };
});
r.post('/api/bots/:id/screen', async (req, b, p) => {
  if (!ctx.botBrowser?.control) throw new HttpError(400, "Taking over a bot's browser works in the Euclidean desktop app.");
  const bot = must(ctx.store.get('bots', p.id), 'That bot is gone');
  try { await ctx.botBrowser.control(p.id, b || {}); } catch (e) { throw new HttpError(400, e.message); }
  if (b?.type === 'go') audit.log(actorOf(req), 'bot.browser.taken_over', { bot: bot.name, url: String(b.url || '').slice(0, 200) });
  return { ok: true };
}, { roles: OWNER });
r.post('/api/bots/:id/computer/run', async (req, b, p) => {
  const bot = must(ctx.store.get('bots', p.id), 'That bot is gone');
  const cmd = String(b.command || '').trim(); if (!cmd) throw new HttpError(400, 'Type a command.');
  audit.log(actorOf(req), 'bot.computer.person_ran', { bot: bot.name, command: cmd.slice(0, 200) });
  try { return await require('./bots/computer').exec(p.id, cmd, { timeout: 5 * 60000 }); } catch (e) { throw new HttpError(400, e.message); }
}, { roles: OWNER });
r.post('/api/bots/:id/browser/show', (req, b, p) => { if (!ctx.botBrowser) throw new HttpError(400, 'This works in the Euclidean desktop app.'); return ctx.botBrowser.show(p.id); });
r.post('/api/bots/:id/browser/clear', async (req, b, p) => { if (!ctx.botBrowser) throw new HttpError(400, 'This works in the Euclidean desktop app.'); return ctx.botBrowser.clearData(p.id); }, { roles: OWNER });
// The Data tab (server/data/index.js): lists, sheets, packs and pages read into tables and people.
const dataMod = () => require('./data');
r.get('/api/data', () => ({ datasets: dataMod().list() }));
r.get('/api/data/search', (req) => dataMod().search(String(req.query.q || ''), { id: req.query.id || null, limit: Math.min(50, Number(req.query.limit) || 20) }));
r.post('/api/data', botErr(async (req, b) => {
  if (b.url) return dataMod().addUrl(String(b.url), actorOf(req));
  const files = Array.isArray(b.files) ? b.files : b.text ? [{ name: b.name || 'Pasted text', text: b.text }] : [];
  if (!files.length) throw new HttpError(400, 'Drop a file, paste some text, or give a link.');
  return { added: files.slice(0, 20).map((f) => dataMod().add({ name: String(f.name || 'Data'), text: String(f.text || ''), source: f.name ? 'upload' : 'paste', by: actorOf(req) })) };
}));
// Documents (server/docs): playbooks, plans, briefs, call sheets and lists as PDF + Word, written by the AI, a bot,
// Claude or the call-list builder. Attaching one to an email draft never sends it (the draft still waits for approval).
const docsMod = () => require('./docs');
r.get('/api/docs', (req) => ({ docs: docsMod().list({ q: req.query.q || '' }), kinds: Object.entries(require('./docs/write').KINDS).map(([id, k]) => ({ id, label: k.label, look: k.look, sections: k.sections.map((s) => s.title) })) }));
r.post('/api/docs', botErr((req, b) => {
  if (b.spec) return docsMod().make({ spec: b.spec, kind: b.kind || 'custom', about: b.about || '', prospectId: b.prospectId || null, clientId: b.clientId || null, by: actorOf(req) });
  const w = b.write || b;
  if (!w.title && !w.about && !w.instructions) throw new HttpError(400, 'Say what the document is (a title or what it is about).');
  return require('./docs/write').start({ kind: w.kind, title: w.title, about: w.about, instructions: w.instructions, material: w.material, prospectId: w.prospectId, clientId: w.clientId, datasetIds: Array.isArray(w.datasetIds) ? w.datasetIds : [], research: w.research || false, fullSearch: !!w.fullSearch, look: w.look, purpose: w.purpose, date: w.date }, actorOf(req));
}));
r.get('/api/docs/:id', (req, b, p) => must(docsMod().full(p.id), 'That document is gone'));
r.patch('/api/docs/:id', botErr((req, b, p) => docsMod().edit(p.id, b, actorOf(req))));
r.del('/api/docs/:id', (req, b, p) => docsMod().remove(p.id, actorOf(req)));
r.post('/api/docs/:id/revise', botErr((req, b, p) => require('./docs/write').revise(p.id, b.note, actorOf(req))));
r.post('/api/docs/:id/resume', botErr((req, b, p) => require('./docs/write').resume(p.id, actorOf(req))));
r.post('/api/docs/:id/attach', botErr((req, b, p) => docsMod().attach(p.id, { messageId: b.messageId || null, to: b.to || '', format: b.format || 'pdf', by: actorOf(req) })));
r.get('/api/docs/:id/file/:fmt', (req, res, p) => {
  const f = docsMod().fileOf(p.id, p.fmt); if (!f) return send(res, 404, { error: 'Not made yet' });
  if (req.query.reveal && ctx.revealFile) { ctx.revealFile(f); return send(res, 200, { ok: true }); }
  return serveFile(req, res, f, { download: req.query.download ? path.basename(f) : null });
}, { stream: true });
// The mailbox (server/automation/mailbox.js) for the bots and Claude's connector: read, search, check, draft.
// Drafts always wait in Approvals; nothing here sends.
const mbox = () => require('./automation/mailbox');
r.get('/api/email/inbox', (req) => ({ messages: mbox().inbox({ query: req.query.q || '', days: Number(req.query.days) || 14, unread: req.query.unread === '1', direction: req.query.sent === '1' ? 'out' : req.query.all === '1' ? 'all' : 'in', limit: Number(req.query.limit) || 25 }) }));
r.get('/api/email/thread/:id', botErr((req, b, p) => mbox().thread(p.id)));
r.post('/api/email/check', botErr(() => mbox().check()));
r.post('/api/email/draft', botErr((req, b) => mbox().draft({ to: b.to, subject: b.subject, body: b.body, replyTo: b.replyTo || b.reply_to || null, attach: b.attach || null, by: actorOf(req), note: b.note || '' })));
// Call lists (server/outreach/calllist.js): who to call, picked by what the founders say, every number checked.
const callMod = () => require('./outreach/calllist');
r.get('/api/calllists', () => ({ lists: callMod().list() }));
r.post('/api/calllists', botErr((req, b) => callMod().start(b, actorOf(req))));
r.get('/api/calllists/:id', (req, b, p) => must(callMod().get(p.id), 'That call list is gone'));
r.post('/api/calllists/:id/resume', botErr((req, b, p) => callMod().resume(p.id, actorOf(req))));
r.del('/api/calllists/:id', (req, b, p) => callMod().remove(p.id, actorOf(req)));
r.get('/api/contact-book', botErr((req) => callMod().contactBook({ days: Number(req.query.days) || 14 })));
r.post('/api/contact-book', botErr((req, b) => callMod().contactBookDoc({ days: Number(b.days) || 14, by: actorOf(req) })));
// PDFs, Word files and big sheets come as a normal file upload (multipart), read in code.
r.post('/api/data/upload', async (req, res) => {
  const dir = path.join(paths.root, 'data', 'uploads'); fs.mkdirSync(dir, { recursive: true });
  let got; try { got = await receiveUpload(req, dir, { maxBytes: 60 * 1024 ** 2 }); } catch (e) { return send(res, 400, { error: e.message }); }
  const added = []; const failed = [];
  for (const f of got.files.slice(0, 20)) { try { added.push(dataMod().addFile(f.path, { name: f.name || path.basename(f.path), by: actorOf(req) })); } catch (e) { failed.push({ name: f.name, error: e.message }); } finally { try { fs.unlinkSync(f.path); } catch { /* kept */ } } }
  if (!added.length && failed.length) return send(res, 400, { error: failed.map((x) => x.error).join(' ') });
  return send(res, 200, { added, failed });
}, { stream: true, raw: true });
r.get('/api/data/:id', (req, b, p) => { const d = must(dataMod().full(p.id), 'That data is gone'); const { text, ...rest } = d; return { ...rest, textLength: (text || '').length, preview: (text || '').slice(0, 20000) }; });
r.patch('/api/data/:id', (req, b, p) => dataMod().rename(p.id, b.name));
r.del('/api/data/:id', (req, b, p) => dataMod().remove(p.id, actorOf(req)));
r.post('/api/data/:id/leads', botErr((req, b, p) => dataMod().toLeads(p.id, { only: Array.isArray(b.only) ? b.only : null, pending: !!b.pending, type: b.type || null, by: actorOf(req) })));
r.post('/api/data/:id/notebook', botErr((req, b, p) => dataMod().toNotebook(p.id, actorOf(req))));
r.get('/api/data/:id/csv', (req, res, p) => { try { const csv = dataMod().toCsv(p.id); res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="data-${p.id}.csv"` }); res.end(csv); } catch (e) { send(res, 404, { error: e.message }); } }, { stream: true });

// Google search through Serper (the "full inquiry" search; DuckDuckGo stays the free default), and finding a lead's videos.
r.get('/api/serper', () => require('./integrations/serper').status());
r.get('/api/web/google', botErr(async (req) => { const s = require('./integrations/serper'); const t = String(req.query.type || 'search'); const q = String(req.query.q || ''); return t === 'videos' ? s.videos(q, { recent: req.query.recent || null }) : t === 'news' ? { news: await s.news(q) } : s.web(q, { recent: req.query.recent || null, num: Math.min(100, Number(req.query.n) || 10) }); }));
// Video thumbnails from Google results, fetched by the engine (the app only shows its own images): pictures only, 2 MB max.
const thumbCache = new Map();
r.get('/api/web/image', async (req, res) => {
  const u = String(req.query.url || '');
  try {
    let hit = thumbCache.get(u);
    if (!hit) {
      const g = await require('./integrations/safefetch').get(u, { keepBuffer: true, maxBytes: 2 * 1024 * 1024, timeout: 10000, headers: { accept: 'image/*' } });
      if (g.status >= 400 || !/^image\//i.test(g.type)) return send(res, 404, {});
      hit = { type: g.type.split(';')[0], buf: g.buffer }; thumbCache.set(u, hit); if (thumbCache.size > 300) thumbCache.delete(thumbCache.keys().next().value);
    }
    res.writeHead(200, { 'content-type': hit.type, 'cache-control': 'private, max-age=86400' }); res.end(hit.buf);
  } catch { send(res, 404, {}); }
}, { stream: true });
r.post('/api/prospects/:id/videos/find', botErr((req, b, p) => require('./political/videofind').forLead(p.id, { actor: actorOf(req) })));
r.patch('/api/prospects/:id/videos', (req, b, p) => { const pr = must(ctx.store.get('prospects', p.id)); const list = (pr.footageFound || []).map((v) => (v.url === b.url ? { ...v, off: !!b.off } : v)); ctx.store.update('prospects', p.id, { footageFound: list }); events.publish('prospects', { id: p.id }); return { footageFound: list }; });
// Hands-off ads: for each lead, find their videos on Google (if nothing was uploaded) and make the whole package.
// ---- Batches of videos (Ad machine → Videos): baseline templates, typed orders, many politicians at once.
// The baselines ("About a topic", "Quick video", "Meet them"...), the styles and the graphics levels, for the order box.
r.get('/api/political/templates', () => { const looks = require('./political/looks'); return { templates: require('./political/templates').list(), styles: looks.list(), density: Object.entries(looks.DENSITY).map(([id, name]) => ({ id, name })), mix: require('./political/batch').MIX, basic: looks.BASIC, edits: Object.entries(looks.EDITS).map(([id, e]) => ({ id, name: e.name, about: e.about })), fonts: Object.keys(looks.FONTS), purpose: ctx.setting('political.purpose', 'social') }; });
// How a typed box of orders will be read (one video per line), before anything is made.
r.post('/api/political/orders/preview', (req, b) => { const looks = require('./political/looks'); const T = require('./political/templates'); return { orders: T.parseOrders(String(b.text || ''), looks).map((o) => ({ ...o, templateName: T.byId(o.template)?.name || o.template, styleName: o.style ? looks.PRESETS[o.style]?.name : null })) }; });
const batchOpts = (b) => { const looks = require('./political/looks'); return { text: String(b.text || '').slice(0, 6000), orders: Array.isArray(b.orders) ? b.orders.slice(0, 40).map(String) : null, count: Math.max(0, Math.min(40, Number(b.count) || 0)), styles: b.styles === 'mix' ? 'mix' : Array.isArray(b.styles) ? b.styles.filter((x) => x === 'mix' || looks.PRESETS[x]) : null, density: looks.OPTIONS.density.includes(b.density) ? b.density : null, wide: !!b.wide, prompt: String(b.prompt || '').slice(0, 1500), purpose: ['social', 'campaign'].includes(b.purpose) ? b.purpose : null, textStyle: b.textStyle && typeof b.textStyle === 'object' ? { font: String(b.textStyle.font || '').slice(0, 40), capFont: String(b.textStyle.capFont || '').slice(0, 40), size: Number(b.textStyle.size) || 1, ...(b.textStyle.outline != null ? { outline: !!b.textStyle.outline } : {}), ...(b.textStyle.upper != null ? { upper: !!b.textStyle.upper } : {}) } : null, edit: looks.cleanEdit(b.edit), lookPrompt: String(b.lookPrompt || '').slice(0, 1500), end: b.end && typeof b.end === 'object' ? { cta: String(b.end.cta || '').slice(0, 24), site: String(b.end.site || '').slice(0, 60), paidFor: String(b.end.paidFor || '').slice(0, 80) } : null, colors: b.colors && typeof b.colors === 'object' ? Object.fromEntries(['a', 'b', 'c', 'accent'].filter((k) => /^#[0-9a-f]{6}$/i.test(String(b.colors[k] || ''))).map((k) => [k, b.colors[k]])) : null }; };
// Make a batch of videos for one candidate from their footage (job political.batch). Nothing is sent or posted.
r.post('/api/prospects/:id/videos', (req, b, p) => { const pr = must(ctx.store.get('prospects', p.id)); return queue.enqueue('political.batch', { prospectId: pr.id, name: pr.name, ...batchOpts(b) }, { actor: actorOf(req), priority: 4, dedupeKey: `polpkg:${pr.id}`, title: `Videos for ${pr.name}` }); });
// The same for several politicians by name or id; a name not on the board is added as a political lead first.
r.post('/api/political/videos', botErr((req, b) => require('./political/batch').start({ ids: Array.isArray(b.ids) ? b.ids : [], names: Array.isArray(b.names) ? b.names.map(String) : [], actor: actorOf(req), ...batchOpts(b) })));
// Notifications: everything that chimed, and which kinds make a sound / show a pop-up.
r.get('/api/notifications', (req) => require('./automation/notices').list({ user: req.user?.id || null }));
r.post('/api/notifications/read', (req, b) => { const x = require('./automation/notices').markRead(Array.isArray(b.ids) ? b.ids : null, req.user?.id || null); events.publish('notification', {}); return x; });
r.del('/api/notifications', () => { const x = require('./automation/notices').clear(); events.publish('notification', {}); return x; });
r.post('/api/notifications/prefs', (req, b) => { const x = require('./automation/notices').setPref(b || {}); events.publish('settings', {}); return x; });
// Weekly client reports (drafts into Approvals, never sent without Approve): all clients now, one client, or a preview.
r.post('/api/reports/run', (req) => { const rep = require('./automation/reports'); const results = rep.runAll(actorOf(req)); events.publish('settings', {}); return { results, message: rep.summary(results) }; });
r.get('/api/clients/:id/report', (req, b, p) => must(require('./automation/reports').preview(p.id)));
r.post('/api/clients/:id/report', (req, b, p) => require('./automation/reports').draft(p.id, actorOf(req)));
// System → Automations: everything that runs by itself, with switches for the ones that stay inside the app.
r.get('/api/automations', () => ({ paused: require('./automation/hub').paused(), list: require('./automation/hub').list() }));
r.post('/api/automations/pause', (req, b) => require('./automation/hub').pause(!!b.paused, actorOf(req)));
r.post('/api/automations/:id', (req, b, p) => { try { return require('./automation/hub').toggle(p.id, !!b.on, actorOf(req)); } catch (e) { throw new HttpError(400, e.message); } });
// Ad machine autopilot for one politician: videos made by themselves when new footage arrives and / or every week.
r.get('/api/prospects/:id/auto', (req, b, p) => must(require('./political/auto').get(p.id)));
r.post('/api/prospects/:id/auto', (req, b, p) => { must(ctx.store.get('prospects', p.id)); const looks = require('./political/looks'); const o = b.opts && typeof b.opts === 'object' ? batchOpts(b.opts) : undefined; try { return require('./political/auto').set(p.id, { on: b.on, when: b.when, day: b.day, at: b.at, count: b.count, ...(o ? { opts: o } : {}) }, actorOf(req)); } catch (e) { throw new HttpError(400, e.message); } });
// Every politician with autopilot on, with what it does and what it last did.
r.get('/api/political/auto', () => ({ on: ctx.setting('political.autopilot', true) !== false, list: require('./political/auto').list() }));
// What's in a candidate's footage: topics, the best opening lines (the hook finder), closing lines, what was left out.
r.get('/api/prospects/:id/insight', (req, b, p) => { must(ctx.store.get('prospects', p.id)); const r = require('./political/batch').insight(p.id); if (r.ready && req.query.topic) r.hooks = require('./political/footage').hooks(JSON.parse(fs.readFileSync(path.join(require('./political/package').dirFor(ctx.store.get('prospects', p.id)), 'footage', 'sentences.json'), 'utf8')).sentences, 12, String(req.query.topic)); return r; });
// Read their footage now (find, transcribe, look through) without making anything.
r.post('/api/prospects/:id/insight', (req, b, p) => { const pr = must(ctx.store.get('prospects', p.id)); return queue.enqueue('political.read', { prospectId: pr.id, name: pr.name }, { actor: actorOf(req), priority: 4, dedupeKey: `polpkg:${pr.id}`, title: `Read ${pr.name}'s footage` }); });
// A candidate's finished batch videos, newest first, and the last batch's result (what was skipped and why).
r.get('/api/prospects/:id/videos', (req, b, p) => { must(ctx.store.get('prospects', p.id)); return require('./political/batch').list(p.id); });
r.get('/api/prospects/:id/videos/:vid/:what', (req, res, p) => {
  const pr = ctx.store.get('prospects', p.id); const v = (pr?.videos || []).find((x) => x.id === p.vid); if (!v) return send(res, 404, { error: 'Not found' });
  const f = p.what === 'poster' ? v.poster : p.what === 'wide' ? v.wideFile : v.file;
  if (!f || !fs.existsSync(f) || !paths.inside(path.join(paths.root, 'political'), f)) return send(res, 404, { error: 'Not made' });
  if (req.query.reveal && ctx.revealFile) { ctx.revealFile(f); return send(res, 200, { ok: true }); }
  return serveFile(req, res, f, { download: req.query.download ? path.basename(f) : null });
}, { stream: true });
// Make a finished video again with the same lines, in the look chosen now (a new video; the old one stays).
r.post('/api/prospects/:id/videos/:vid/remake', (req, b, p) => { const pr = must(ctx.store.get('prospects', p.id)); const v = (pr.videos || []).find((x) => x.id === p.vid); if (!v) throw new HttpError(404, 'That video is not in the list any more.'); if (!(v.cut || []).length) throw new HttpError(400, 'That video was made before lines were kept. Order it again from the Make tab.'); return queue.enqueue('political.batch', { prospectId: pr.id, name: pr.name, ...batchOpts(b), text: '', orders: null, count: 0, remake: v.id }, { actor: actorOf(req), priority: 4, dedupeKey: `polpkg:${pr.id}`, title: `Again: ${v.title}` }); });
// Open a batch video in the Studio as layers (their footage cut by cut, captions as titles, music on its own track).
r.post('/api/prospects/:id/videos/:vid/studio', async (req, b, p) => { must(ctx.store.get('prospects', p.id)); try { return await require('./political/batch').toStudio(p.id, p.vid); } catch (e) { throw new HttpError(400, e.message); } });
r.del('/api/prospects/:id/videos/:vid', (req, b, p) => ({ ok: require('./political/batch').remove(p.id, p.vid) }));
r.post('/api/political/autoads', botErr((req, b) => require('./political/autoads').start({ ids: Array.isArray(b.ids) ? b.ids : [], names: Array.isArray(b.names) ? b.names : [], actor: actorOf(req) })));
r.post('/api/data/:id/ads', botErr((req, b, p) => { const names = Array.isArray(b.only) ? b.only : []; if (!names.length) throw new HttpError(400, 'Tick the people to make ads for.'); dataMod().toLeads(p.id, { only: names, by: actorOf(req) }); return require('./political/autoads').start({ names, actor: actorOf(req) }); }));

// Live web for everyone (free, no key): search, read a page, or search-and-read.
r.get('/api/web/search', botErr((req) => require('./integrations/websearch').search(String(req.query.q || ''), Math.min(20, Number(req.query.n) || 8), { recent: req.query.recent || null })));
r.get('/api/web/read', botErr((req) => require('./integrations/websearch').read(String(req.query.url || ''))));
r.get('/api/web/research', botErr((req) => require('./integrations/websearch').research(String(req.query.q || ''), { pages: Math.min(5, Number(req.query.pages) || 3), recent: req.query.recent || null })));

// The Claude tab: talk to Claude (Claude Code on this PC with Euclidean's connector) from inside the app.
const claudeTab = () => require('./claude/terminal');
const notFromClaude = (req) => { if (String(req.headers['x-euclidean-via'] || '').startsWith('claude')) throw new HttpError(403, 'Claude can\'t message the Claude tab from inside itself.'); };
r.get('/api/claude/status', () => claudeTab().status(), { roles: OWNER });
r.get('/api/claude/chats', () => claudeTab().chats(), { roles: OWNER });
r.post('/api/claude/chats', (req, b) => { notFromClaude(req); return claudeTab().create(b); }, { roles: OWNER });
r.get('/api/claude/chats/:id', (req, b, p) => ({ chat: claudeTab().chats().find((c) => c.id === p.id) || claudeTab().chat(p.id), messages: claudeTab().messages(p.id) }), { roles: OWNER });
r.patch('/api/claude/chats/:id', (req, b, p) => claudeTab().update(p.id, b), { roles: OWNER });
r.del('/api/claude/chats/:id', (req, b, p) => claudeTab().remove(p.id), { roles: OWNER });
r.post('/api/claude/chats/:id/send', (req, b, p) => { notFromClaude(req); return claudeTab().send(p.id, { text: b.text, files: b.files, by: actorOf(req) }); }, { roles: OWNER });
r.post('/api/claude/chats/:id/stop', (req, b, p) => claudeTab().stop(p.id), { roles: OWNER });
r.post('/api/claude/chats/:id/terminal', (req, b, p) => claudeTab().openTerminal(p.id), { roles: OWNER });
r.post('/api/claude/terminal', () => claudeTab().openTerminal(null), { roles: OWNER });
r.del('/api/claude/messages/:id', (req, b, p) => claudeTab().unqueue(p.id), { roles: OWNER });
r.post('/api/claude/messages/:id/resend', (req, b, p) => { notFromClaude(req); return claudeTab().resend(p.id); }, { roles: OWNER });
// The Claude page's projects (like projects in the Claude app): a name, instructions every chat in it follows, and files.
r.get('/api/claude/projects', () => claudeTab().projects(), { roles: OWNER });
r.post('/api/claude/projects', (req, b) => { notFromClaude(req); return claudeTab().saveProject(null, b); }, { roles: OWNER });
r.patch('/api/claude/projects/:id', (req, b, p) => { notFromClaude(req); return claudeTab().saveProject(p.id, b); }, { roles: OWNER });
r.del('/api/claude/projects/:id', (req, b, p) => { notFromClaude(req); return claudeTab().removeProject(p.id); }, { roles: OWNER });
// A picture attached in a Claude chat or project, shown in the conversation (only files that are attached somewhere).
r.get('/api/claude/file', (req, res) => serveFile(req, res, claudeTab().attachedFile(req.query.path), { cache: true }), { stream: true, roles: OWNER });
// A file path in Claude's answer: show it in its folder (desktop app).
r.post('/api/claude/reveal', (req, b) => {
  const f = path.resolve(String(b.path || '').trim().replace(/^~(?=$|[\\/])/, require('os').homedir())); if (!b.path || !fs.existsSync(f)) throw new HttpError(404, "That file isn't there (it may have been moved or not made yet).");
  if (!ctx.revealFile) throw new HttpError(400, `Showing files works in the desktop app. It's at ${f}`);
  ctx.revealFile(f); return { ok: true };
}, { roles: OWNER });
r.post('/api/claude/settings', async (req, b) => {
  const patch = {};
  if (b.pickFolder) { if (!ctx.pickFolder) throw new HttpError(400, 'Choosing a folder works in the desktop app.'); const f = await ctx.pickFolder({ title: 'Folder Claude works in' }); if (f) patch.folder = Array.isArray(f) ? f[0] : f; }
  if (b.folder) {
    const f = path.resolve(String(b.folder).trim().replace(/^["']|["']$/g, '').replace(/^~(?=$|[\\/])/, require('os').homedir()));
    try { claudeTab().makeDir(f); } catch { throw new HttpError(400, `Claude can't work in that folder (${f}). Pick one you can save files in.`); }
    patch.folder = f;
  }
  if (b.model !== undefined) patch.model = ['', 'opus', 'sonnet', 'haiku'].includes(b.model) ? b.model : '';
  if (Object.keys(patch).length) ctx.store.setSettings({ claude: patch });
  return claudeTab().status();
}, { roles: OWNER });
// Files dropped into the chat from a browser (the desktop app passes the real path instead): kept in <data>/claude/uploads.
r.post('/api/claude/upload', async (req, res) => {
  const dir = path.join(paths.root, 'claude', 'uploads'); fs.mkdirSync(dir, { recursive: true });
  const name = decodeURIComponent(String(req.headers['x-file-name'] || 'file')).replace(/[^\w .()-]/g, '').slice(-100) || 'file';
  const file = path.join(dir, `${Date.now()}-${name}`);
  try { await new Promise((ok, bad) => { const w = fs.createWriteStream(file); let n = 0; req.on('data', (c) => { n += c.length; if (n > 4e9) { req.destroy(); bad(new Error('That file is too big (4 GB max).')); } }); req.pipe(w); w.on('finish', ok); w.on('error', bad); }); }
  catch (e) { return send(res, 400, { error: e.message }); }
  return send(res, 200, { path: file, name });
}, { stream: true, raw: true, roles: OWNER });

// The management side: Home, the founders' Team chat, Notes, the client log, reminders and client communication.
require('./manage/routes')(r);
require('./claude/command').routes(r);
// Settings → Agent Connections and the Agent Conversations panel (peer-to-peer agent messaging).
require('./agents/routes')(r);
// For Claude (the MCP connector): every feature, searchable, with how careful each one is (server/core/endpoints.js).
r.get('/api/_endpoints', (req) => require('./core/endpoints').list(r, req.query.q), { roles: OWNER });
// Show a page in the app window (Claude's show_in_app): the renderer navigates on the 'ui' event.
r.post('/api/ui/navigate', (req, b) => { const to = String(b.path || '/').slice(0, 300); if (!to.startsWith('/')) throw new HttpError(400, 'Pages start with /, like /growth or /studio'); events.publish('ui', { navigate: to }); if (ctx.focusWindow) try { ctx.focusWindow(); } catch { /* fine */ } return { ok: true, path: to }; }, { roles: OWNER });

module.exports = { router: r, SECRET_KEYS };
