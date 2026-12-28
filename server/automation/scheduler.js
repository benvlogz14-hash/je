'use strict';
/**
 * Autopilot. Once a minute it keeps every client on autopilot fed to their
 * daily quota (e.g. Stringer Media: 6 shorts/day to every platform):
 *   open slots in the next N days − (in review + in production + approved)
 *   = clips to make now → discover from unused footage → render → review.
 * It schedules approved clips into free slots, asks for footage when a
 * client runs dry, posts a daily digest, and runs periodic maintenance.
 */
const ctx = require('../core/ctx');
const events = require('../core/events');
const audit = require('../core/audit');
const queue = require('../jobs/queue');
const pipeline = require('./pipeline');
const messaging = require('./messaging');
const { now } = require('../core/util');

let timer = null;
const lastRun = {};
const every = (key, ms) => { if (Date.now() - (lastRun[key] || 0) < ms) return false; lastRun[key] = Date.now(); return true; };
const activeJob = (pred) => ctx.store.find('jobs', (j) => ['queued', 'running'].includes(j.status) && pred(j));

function feedClient(client) {
  // Schedule anything approved but not yet slotted.
  for (const c of ctx.store.all('clips', (x) => x.clientId === client.id && x.status === 'approved' && !x.postId)) pipeline.scheduleClip(c.id);
  const q = pipeline.quotaStatus(client);
  const pipelineCount = q.inReview + q.inProduction + q.approvedUnscheduled;
  const need = q.open - pipelineCount;
  if (need <= 0) return { client: client.name, need: 0 };
  if (activeJob((j) => j.clientId === client.id && ['discover', 'transcribe', 'analyze', 'ingest.file', 'ingest.url'].includes(j.type))) return { client: client.name, need, waiting: 'intake in progress' };
  const assets = ctx.store.all('assets', (a) => a.clientId === client.id && a.status === 'ready' && !a.exhausted && a.info?.hasVideo !== false).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const untranscribed = assets.find((a) => a.info?.hasAudio && !a.transcript);
  if (untranscribed) {
    queue.enqueue('transcribe', { assetId: untranscribed.id, thenDiscover: true }, { clientId: client.id, dedupeKey: `transcribe:${untranscribed.id}`, title: `Transcribe ${untranscribed.name}` });
    return { client: client.name, need, action: 'transcribe' };
  }
  const asset = assets[0];
  if (asset) {
    queue.enqueue('discover', { assetId: asset.id, count: Math.min(need + 1, 8) }, { clientId: client.id, dedupeKey: `discover:${asset.id}:${Math.floor(Date.now() / 600000)}`, title: `Find ${Math.min(need + 1, 8)} clips for ${client.name}` });
    return { client: client.name, need, action: 'discover' };
  }
  // Out of footage: the next older video from the client's own YouTube channel when one is set (channel.js).
  const channel = require('./channel');
  if (channel.canBackfill(client)) {
    channel.backfill(client).catch((e) => audit.log('system', 'channel.error', { clientId: client.id, error: e.message }, 'warn'));
    return { client: client.name, need, action: 'channel', message: 'Downloading the next video from their channel.' };
  }
  // Out of footage: alert once a day and prepare (not send) a footage request for approval.
  const key = `dry:${client.id}`;
  if (every(key, 24 * 3600000)) {
    events.publish('alert', { level: 'warn', title: `${client.name} needs footage`, text: `${q.open} open posting slots in the next ${client.schedule.bufferDays || 2} days and no unused footage.` });
    audit.log('system', 'autopilot.out_of_footage', { clientId: client.id, open: q.open }, 'warn');
    const contact = ctx.store.get('contacts', client.primaryContactId || (client.contactIds || [])[0]);
    if (contact) {
      try {
        messaging.createOutbound({ contactId: contact.id, body: `Hi ${contact.name.split(' ')[0]}, we're almost through the footage we have for your next round of shorts. Could you send over any new long-form videos, streams or raw clips? A link or upload to your portal works: ${pipeline.portalUrl(client)}`, aiGenerated: true, agent: 'autopilot', category: 'routine', actor: 'system' });
      } catch (e) { audit.log('system', 'autopilot.footage_request_failed', { clientId: client.id, error: e.message }, 'warn'); }
    }
  }
  return { client: client.name, need, action: 'needs footage' };
}

function digest() {
  const clients = ctx.store.all('clients', (c) => c.status === 'active');
  const rows = clients.map((c) => ({ id: c.id, name: c.name, ...pipeline.quotaStatus(c) }));
  const pendingApprovals = ctx.store.all('approvals', (a) => a.status === 'pending').length;
  const failed = ctx.store.all('jobs', (j) => j.status === 'failed' && (j.finishedAt || '') > new Date(Date.now() - 864e5).toISOString()).length;
  const conv = messaging.commandConversation();
  messaging.addMessage(conv, { direction: 'in', channel: 'system', status: 'received', body: `Good morning. ${pendingApprovals} item${pendingApprovals === 1 ? '' : 's'} waiting for approval${failed ? `, ${failed} failed job${failed === 1 ? '' : 's'} to look at` : ''}.`, card: { type: 'digest', data: { rows, pendingApprovals, failed } } });
}

/** One B-roll edit per day per client: from the footage with the fewest B-roll edits so far (newest first on a tie). */
function dailyBroll(client) {
  const tz = ctx.setting('agency.timezone', 'America/New_York'); const day = pipeline.localDate(new Date(), tz);
  if ((client.production || {})._brollDay === day) return;
  const assets = ctx.store.all('assets', (a) => a.clientId === client.id && ['ready', 'waiting'].includes(a.status) && a.info?.hasVideo !== false && a.info?.duration > 20);
  if (!assets.length) return;
  const count = (a) => ctx.store.all('clips', (c) => c.assetId === a.id && c.kind === 'broll').length;
  const a = assets.sort((x, y) => count(x) - count(y) || String(y.createdAt).localeCompare(String(x.createdAt)))[0];
  ctx.store.update('clients', client.id, (c) => ({ production: { ...(c.production || {}), _brollDay: day } }));
  pipeline.createBrollClip(a);
  audit.log('system', 'broll.daily', { clientId: client.id, assetId: a.id });
}

function tick() {
  // Reminders ring whatever else is paused: they're not automation, they're the founders' own alarms.
  try { require('../manage/reminders').tick(); } catch (e) { audit.log('system', 'reminder.error', { error: e.message }, 'warn'); }
  try { require('../manage/plans').tick(); } catch { /* plan steps: once a day */ }
  try { require('../manage/review').tick(); } catch { /* Drive review folders: about every minute */ }
  if (queue.paused) return;
  const lite = ctx.setting('resources.mode', 'full') === 'lite';
  // System → Automations → Pause all: nothing starts by itself (jobs already running carry on; backups and the digest still run).
  const held = ctx.setting('automation.paused', false) === true;
  for (const client of held ? [] : ctx.store.all('clients', (c) => c.status === 'active' && c.schedule?.autopilot)) {
    try { feedClient(client); } catch (e) { audit.log('system', 'autopilot.error', { clientId: client.id, error: e.message }, 'error'); }
    // New uploads on their channel are pulled as they come out (listed every few hours; channel.js).
    if (client.production?.channelUrl) require('./channel').tick(client).catch((e) => { if (every(`chanerr:${client.id}`, 6 * 3600000)) audit.log('system', 'channel.error', { clientId: client.id, error: e.message }, 'warn'); });
  }
  // Morning pick: one standout video from the channel, not clipped before, downloaded with Make clips pressed (channel.js).
  for (const client of held ? [] : ctx.store.all('clients', (c) => c.status === 'active' && c.production?.morningPick?.on && c.production?.channelUrl)) {
    require('./channel').morning(client).catch((e) => { if (every(`mornerr:${client.id}`, 6 * 3600000)) audit.log('system', 'channel.error', { clientId: client.id, error: e.message }, 'warn'); });
  }
  // B-roll edit of the day: clients with "one per day" get a fresh one from their footage (it goes to review like any clip).
  for (const client of held ? [] : ctx.store.all('clients', (c) => c.status === 'active' && c.production?.brollDaily)) {
    try { dailyBroll(client); } catch (e) { audit.log('system', 'broll.daily_error', { clientId: client.id, error: e.message }, 'error'); }
  }
  require('../integrations/elevenlabs').pollCalls().catch(() => {});
  // The Calendar page: Google Calendar read every 5 minutes, calendar links every 15 (only when set up).
  try { require('./calendar').tick(); } catch { /* calendar */ }
  // Keep the database small (it's saved whole): finished jobs over a week old go, beyond the newest 400; finished jobs
  // over a day old keep only their last few log lines. Months of production used to pile up thousands of job logs.
  if (every('prune', 3600000)) {
    try {
      const done = ctx.store.all('jobs', (j) => ['done', 'failed', 'canceled'].includes(j.status)).sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
      const week = Date.now() - 7 * 864e5, day = Date.now() - 864e5; let trimmed = 0, removed = 0;
      done.forEach((j, i) => {
        const at = Date.parse(j.updatedAt || j.createdAt) || 0;
        if (i >= 400 && at < week) { ctx.store.remove('jobs', j.id); removed++; return; }
        if (at < day && (j.log || []).length > 5) { j.log = j.log.slice(-5); trimmed++; }
      });
      if (trimmed) ctx.store.touch();
      if (removed || trimmed) audit.log('system', 'store.pruned', { removed, trimmed });
    } catch (e) { audit.log('system', 'store.prune_error', { error: e.message }, 'warn'); }
  }
  if (!held) try { require('../hal/watch').tick(); } catch { /* HAL's watch is best-effort */ }
  try { require('../hal/memory').sweep(); } catch { /* the notebook is best-effort */ }
  if (!held) try { require('../bots').routinesTick(); } catch { /* bot routines are best-effort */ }
  // The Command center's routines and rooms: it checks Pause all itself (nothing starts, running rooms are stopped).
  try { require('../claude/command').tick().catch(() => {}); } catch { /* the Command center is best-effort */ }
  if (!held) try { require('./inbox').tick(); } catch { /* the Drive inbox is best-effort */ }
  if (!held) try { require('./reports').tick(); } catch (e) { audit.log('system', 'report.error', { error: e.message }, 'warn'); }
  if (!held && every('comms', 10 * 60000)) try { require('../manage/comms').tick(); } catch (e) { audit.log('system', 'comms.error', { error: e.message }, 'warn'); } // client messages (drafts first)
  if (!held) try { require('../political/auto').tick(); } catch { /* the Ad machine's autopilot is best-effort */ }
  if (!held) try { require('../outreach/autopilot').tick(); } catch (e) { audit.log('system', 'outreach.autopilot_error', { error: e.message }, 'error'); }
  const tz = ctx.setting('agency.timezone', 'America/New_York');
  const hour = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(new Date()));
  const day = pipeline.localDate(new Date(), tz);
  if (hour === ctx.setting('schedule.dailyDigestHour', 8) && ctx.store.settings._digestDay !== day) { ctx.store.settings._digestDay = day; ctx.store.touch(); digest(); }
  if (hour === 3 && ctx.store.settings._backupDay !== day) { ctx.store.settings._backupDay = day; ctx.store.touch(); queue.enqueue('backup', {}, { dedupeKey: `backup:${day}` }); }
  if (!lite && !held && every('sources', 30 * 60000) && ctx.store.all('clients', (c) => (c.sources || []).some((s) => s.auto)).length) queue.enqueue('source.check', {}, { dedupeKey: `sources:${Math.floor(Date.now() / 1800000)}` });
  // Data Bot keeps the posted shorts' numbers fresh from their public pages (free), every couple of hours while open.
  { const a = ctx.setting('analytics', {}) || {}; const ms = Math.max(30, Number(a.publicEveryMin || 120)) * 60000;
    if (!lite && !held && a.publicStats !== false && every('analyticsPublic', ms) && ctx.store.all('posts', (p) => p.status === 'published').length) queue.enqueue('analytics.public', {}, { dedupeKey: `analytics-public:${Math.floor(Date.now() / ms)}` }); }
  if (!lite && every('analytics', 6 * 3600000) && ctx.store.all('posts', (p) => p.status === 'published').length) queue.enqueue('analytics.sync', {}, { dedupeKey: `analytics:${Math.floor(Date.now() / 21600000)}` });
  if (every('renewals', 12 * 3600000)) {
    const soon = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
    for (const c of ctx.store.all('clients', (x) => x.status === 'active' && x.retainer?.renewalDate && x.retainer.renewalDate <= soon && x.retainer.renewalDate >= now().slice(0, 10))) {
      events.publish('alert', { level: 'info', title: `${c.name} renews ${c.retainer.renewalDate}`, text: 'Contract renewal within 7 days.' });
    }
  }
}

function start() { try { require('../hal/memory').start(); } catch { /* notebook */ } timer = setInterval(tick, 60000); setTimeout(tick, 5000); }
function stop() { clearInterval(timer); }

module.exports = { start, stop, tick, feedClient, digest };
