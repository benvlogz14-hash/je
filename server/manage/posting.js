'use strict';
/**
 * Post a video (Dec 20, Ryan: "automatically upload videos to YouTube through Euclidean ... schedule videos to post by
 * linking a YouTube channel directly ... cross post any platform"). Any video file, not only clips the machine made:
 * pick the client, the platforms, the time, title, description and tags; it goes on the calendar and is uploaded at
 * that time by the usual publish job: YouTube straight from Euclidean when the client's channel is connected, every
 * other platform through Ayrshare when it's connected, otherwise a ready-to-post pack. The publishing hold still
 * applies (on by default: nothing goes out until it's switched off) and Test mode only packs files.
 * Also: what each client has connected, so the page can say exactly where a post will go.
 */
const fs = require('fs');
const path = require('path');
const ctx = require('../core/ctx');
const paths = require('../core/paths');
const audit = require('../core/audit');
const events = require('../core/events');
const secrets = require('../core/secrets');
const { HttpError, now } = require('../core/util');
const OWNER = ['owner'];

const PLATFORMS = ['youtube', 'tiktok', 'instagram', 'facebook', 'twitter', 'threads', 'linkedin'];
const yp = () => require('../automation/youtube-posts');

/** Where a post for this client can go and how. */
function connections(clientId) {
  const c = ctx.store.get('clients', clientId); if (!c) throw new HttpError(404, 'No such client');
  const pub = require('../integrations/publishing');
  const yt = secrets.has(`client.${c.id}.youtube.token`); const ayr = pub.ayrConfigured(); const prof = secrets.has(`client.${c.id}.ayrshare.profileKey`);
  const env = ctx.setting('environment', 'test'); const provider = ctx.setting('publishing.provider', 'manual');
  const how = (p) => {
    if (env !== 'production') return { way: 'pack', note: 'Test mode: packed as files, nothing posted' };
    if (p === 'youtube' && yt) return { way: 'youtube', note: `Straight to ${c.accounts?.youtube?.name || 'their channel'}` };
    if (ayr && provider === 'ayrshare') return { way: 'ayrshare', note: prof ? 'Through Ayrshare (their linked accounts)' : 'Through Ayrshare (the agency profile: link their accounts on the client page)' };
    return { way: 'pack', note: 'Packed as files to post by hand (connect YouTube or Ayrshare to post automatically)' };
  };
  return { clientId: c.id, youtubeConnected: yt, youtubeName: c.accounts?.youtube?.name || null, ayrshare: ayr, ayrshareProfile: prof, provider, environment: env, hold: yp().onHold(), googleReady: pub.ytConfigured(),
    platforms: PLATFORMS.map((p) => ({ id: p, label: pub.PLATFORMS[p]?.label || p, ...how(p) })), defaultPlatforms: (c.schedule?.platforms || []).filter((p) => PLATFORMS.includes(p)) };
}

const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi|mpe?g|wmv|3gp)$/i;
const uploadsDir = () => path.join(paths.root, 'uploads', 'posts');
/** The file's own name, without the time stamp an upload got on its way in. */
const niceName = (f) => path.basename(f).replace(/^\d{12,14}-/, '');
const when = (d) => d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/** True when a time sent back by the form is the post's own time (left as it was). */
const sameTime = (a, b) => b && Math.abs(new Date(a) - new Date(b)) < 60000;

/** Schedule a video from a file. b: { clientId, file (path on this PC), at, platforms, title, description, tags, privacy } */
function create(b, actor) {
  const c = ctx.store.get('clients', b.clientId); if (!c) throw new HttpError(400, 'Pick the client this video is for.');
  if (c.status === 'archived') throw new HttpError(400, `${c.name} is archived. Make them active again on their page first.`);
  const file = path.resolve(String(b.file || '')); if (!b.file || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(400, 'Choose the video file first.');
  if (!VIDEO.test(file)) throw new HttpError(400, "That file isn't a video. Pick an MP4, MOV, WebM, MKV or AVI file.");
  const platforms = [...new Set([].concat(b.platforms || []).filter((p) => PLATFORMS.includes(p)))]; if (!platforms.length) throw new HttpError(400, 'Pick at least one platform.');
  let at = b.at ? new Date(b.at) : null; if (!at || isNaN(at)) throw new HttpError(400, 'Pick when it should go up.');
  if (at < new Date(Date.now() + 60000)) throw new HttpError(400, 'Pick a time at least a minute from now.');
  // A copy in the client's folder, so moving or deleting the original doesn't break the post. A file the browser just
  // uploaded (uploads/posts) is moved there instead of copied, so it isn't kept twice.
  const dir = paths.clientDir(c.id, 'posts'); fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${Date.now()}-${niceName(file).replace(/[^\w .()-]/g, '_')}`);
  let videoPath = file;
  if (path.dirname(file) !== dir) {
    if (path.dirname(file) === uploadsDir()) { try { fs.renameSync(file, dest); } catch { fs.copyFileSync(file, dest); } }
    else fs.copyFileSync(file, dest);
    videoPath = dest;
  }
  const title = String(b.title || niceName(file).replace(/\.\w+$/, '').replace(/[_-]+/g, ' ')).trim().slice(0, 100);
  const tags = cleanTags(b.tags);
  const yt = platforms.includes('youtube') ? { channelClientId: secrets.has(`client.${c.id}.youtube.token`) ? c.id : null, title, description: String(b.description || '').slice(0, 5000), tags, privacy: ['public', 'unlisted', 'private'].includes(b.privacy) ? b.privacy : 'public' } : null;
  const post = ctx.store.insert('posts', { clientId: c.id, clipId: null, kind: 'upload', title, caption: String(b.description || '').slice(0, 5000), hashtags: tags, platforms, scheduledAt: at.toISOString(), status: yp().onHold() ? 'held' : 'scheduled', videoPath, sourceName: niceName(b.fileName || file), results: {}, ...(yt ? { yt } : {}), createdBy: actor });
  if (post.status === 'scheduled') yp().schedule(post);
  if (b.reviewId && ctx.store.get('reviews', b.reviewId)) { ctx.store.update('reviews', b.reviewId, { status: 'scheduled', postId: post.id }); events.publish('reviews', { id: b.reviewId }); }
  audit.log(actor, 'post.scheduled', { postId: post.id, clientId: c.id, title, at: post.scheduledAt, platforms, hold: yp().onHold() });
  events.publish('posts', { id: post.id });
  return { post, hold: yp().onHold(), message: yp().onHold() ? `On the calendar for ${when(at)}. The publishing hold is on, so it waits there until you switch the hold off.` : `Scheduled for ${when(at)}.` };
}

const cleanTags = (t) => [].concat(t || []).flatMap((x) => String(x).split(',')).map((x) => x.replace(/^#/, '').trim()).filter(Boolean).slice(0, 30);

/** Change a scheduled upload: time, title, description, tags, platforms, YouTube privacy. */
function update(id, b, actor) {
  const p = ctx.store.get('posts', id); if (!p) throw new HttpError(404, 'That post is gone.');
  if (p.status === 'published') throw new HttpError(400, 'Already posted.');
  if (p.status === 'publishing') throw new HttpError(400, "It's uploading right now, so it can't be changed.");
  if (p.status === 'canceled') throw new HttpError(400, 'This post was taken off the calendar. Post the video again to schedule it.');
  const patch = {};
  // The form always sends the time back: only check it when it was changed (a held post whose time has passed can
  // still have its title fixed before Publish now).
  if (b.at && !sameTime(b.at, p.scheduledAt)) { const at = new Date(b.at); if (isNaN(at) || at < new Date(Date.now() + 60000)) throw new HttpError(400, 'Pick a time at least a minute from now.'); patch.scheduledAt = at.toISOString(); }
  if (b.platforms) { const pl = [...new Set([].concat(b.platforms).filter((x) => PLATFORMS.includes(x)))]; if (!pl.length) throw new HttpError(400, 'Pick at least one platform.'); patch.platforms = pl; }
  const platforms = patch.platforms || p.platforms || [];
  const yt = { ...(p.yt || {}) };
  if (b.title !== undefined) { patch.title = String(b.title).trim().slice(0, 100) || p.title; yt.title = patch.title; }
  if (b.description !== undefined) { patch.caption = String(b.description).slice(0, 5000); yt.description = patch.caption; }
  if (b.tags !== undefined) { patch.hashtags = cleanTags(b.tags); yt.tags = patch.hashtags; }
  if (['public', 'unlisted', 'private'].includes(b.privacy)) yt.privacy = b.privacy;
  if (platforms.includes('youtube')) {
    // YouTube newly ticked: fill in what it needs from the post itself.
    patch.yt = { channelClientId: secrets.has(`client.${p.clientId}.youtube.token`) ? p.clientId : null, title: p.title, description: p.caption || '', tags: p.hashtags || [], privacy: 'public', ...yt };
  }
  // With the hold off, a held post given a time still to come goes back on the schedule.
  const at = patch.scheduledAt || p.scheduledAt;
  if (p.status === 'held' && !yp().onHold() && new Date(at) > new Date(Date.now() + 60000)) { patch.status = 'scheduled'; patch.note = null; }
  const u = ctx.store.update('posts', id, patch);
  if (u.status === 'scheduled') yp().schedule(u);
  audit.log(actor, 'post.rescheduled', { postId: id, clientId: u.clientId, at: u.scheduledAt });
  events.publish('posts', { id });
  const gone = new Date(u.scheduledAt) < new Date(Date.now() + 60000);
  const message = u.status !== 'held' ? `Saved. It goes up ${when(new Date(u.scheduledAt))}.`
    : gone ? (yp().onHold() ? 'Saved. Its time has passed and the hold is on: pick a new time, or switch the hold off and press Publish now.' : 'Saved. Its time has passed: press Publish now to send it, or pick a new time.')
      : 'Saved. The publishing hold is on, so it waits on the calendar.';
  return { ...u, message };
}

function cancel(id, actor) {
  const p = ctx.store.get('posts', id); if (!p) return { ok: true };
  if (p.status === 'published') throw new HttpError(400, 'Already posted: remove it on the platform itself.');
  if (p.status === 'publishing') throw new HttpError(400, "It's uploading right now. Wait for it to finish, then remove it on the platform if you need to.");
  for (const j of ctx.store.all('jobs', (x) => x.dedupeKey === `publish:${id}` && x.status === 'queued')) { try { require('../jobs/queue').cancel(j.id); } catch { /* gone */ } }
  ctx.store.update('posts', id, { status: 'canceled' });
  if (p.clipId) { const c = ctx.store.get('clips', p.clipId); if (c && c.status === 'scheduled') ctx.store.update('clips', c.id, { status: 'approved', postId: null }); }
  audit.log(actor, 'post.unscheduled', { postId: id, clientId: p.clientId });
  events.publish('posts', { id });
  return { ok: true };
}

function routes(r) {
  r.get('/api/clients/:id/connections', (req, b, p) => connections(p.id), { roles: OWNER });
  r.post('/api/posting', (req, b) => create(b, req.user.id), { roles: OWNER });
  r.patch('/api/posting/:id', (req, b, p) => update(p.id, b, req.user.id), { roles: OWNER });
  r.del('/api/posting/:id', (req, b, p) => cancel(p.id, req.user.id), { roles: OWNER });
  // A browser (no desktop picker) sends the file here first; the desktop app passes the real path instead.
  r.post('/api/posting/upload', async (req, res) => {
    const dir = path.join(paths.root, 'uploads', 'posts'); fs.mkdirSync(dir, { recursive: true });
    let name = 'video.mp4'; try { name = decodeURIComponent(String(req.headers['x-file-name'] || 'video.mp4')); } catch { /* odd name */ }
    name = name.replace(/[^\w .()-]/g, '').slice(-100) || 'video.mp4';
    if (!VIDEO.test(name)) { req.resume(); res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: "That file isn't a video. Pick an MP4, MOV, WebM, MKV or AVI file." })); }
    const file = path.join(dir, `${Date.now()}-${name}`);
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    try { await new Promise((ok, bad) => { const w = fs.createWriteStream(file); let n = 0; req.on('data', (c) => { n += c.length; if (n > 8e9) { req.destroy(); bad(new Error('That file is too big (8 GB max).')); } }); req.pipe(w); w.on('finish', ok); w.on('error', bad); }); }
    catch (e) { fs.rm(file, { force: true }, () => {}); return send(400, { error: e.message }); }
    return send(200, { path: file, name });
  }, { stream: true, raw: true, roles: OWNER });
}

module.exports = { routes, connections, create, update, cancel, PLATFORMS };
