'use strict';
/**
 * Home: the page Euclidean opens on. One screen with everything that needs the founders today: reminders due and
 * overdue, today's calendar, the Team chat, money (recurring revenue, what's outstanding and overdue, what was paid
 * this month, renewals), every active client's health, and what's waiting (approvals, unread messages, notifications).
 * Also the sidebar's badge counts.
 */
const ctx = require('../core/ctx');
const finance = require('../automation/finance');
const OWNER = ['owner'];
const STAFF = ['owner', 'contractor'];

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function safe(m, fn, d) { try { return fn(require(`./${m}`)); } catch { return d; } }
function counts(userId) {
  return { team: safe('team', (t) => t.unreadFor(userId), 0), due: safe('reminders', (x) => x.dueCount(userId), 0) };
}

/** Each active client's state at a glance. */
function clientHealth() {
  const s = ctx.store; const today = ymd(new Date()); const d7 = ymd(new Date(Date.now() - 7 * 864e5));
  return s.all('clients', (c) => c.status === 'active' || c.status === 'paused').map((c) => {
    const posts = s.all('posts', (p) => p.clientId === c.id);
    const published = posts.filter((p) => p.status === 'published').sort((a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')));
    const scheduled = posts.filter((p) => ['scheduled', 'held'].includes(p.status));
    const assets = s.all('assets', (a) => a.clientId === c.id).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const clips = s.all('clips', (x) => x.clientId === c.id);
    const inReview = clips.filter((x) => x.status === 'review').length;
    const invoices = s.all('invoices', (i) => i.clientId === c.id);
    const open = invoices.filter((i) => i.status === 'sent'); const overdue = open.filter((i) => (i.dueDate || '9999') < today);
    const lastMsg = s.all('messages', (m) => m.clientId === c.id && m.status === 'sent').slice(-1)[0];
    const lastIn = s.all('messages', (m) => m.clientId === c.id && m.direction === 'in').slice(-1)[0];
    const weekViews = published.filter((p) => String(p.publishedAt || '') >= d7).reduce((t, p) => t + Object.values(p.stats || {}).reduce((u, st) => u + Number(st?.views || 0), 0), 0);
    const flags = [];
    if (overdue.length) flags.push({ tone: 'coral', text: `${overdue.length} overdue invoice${overdue.length > 1 ? 's' : ''}` });
    if (c.status === 'active' && !scheduled.length) flags.push({ tone: 'gold', text: 'Nothing scheduled' });
    if (c.status === 'active' && assets.length && String(assets[0].createdAt || '') < d7 && !assets.some((a) => a.status === 'waiting' || a.status === 'ready')) flags.push({ tone: 'gold', text: 'No new footage this week' });
    if (inReview) flags.push({ tone: 'sky', text: `${inReview} in review` });
    if (c.retainer?.renewalDate && c.retainer.renewalDate >= today && c.retainer.renewalDate <= ymd(new Date(Date.now() + 30 * 864e5))) flags.push({ tone: 'lav', text: `Renews ${c.retainer.renewalDate}` });
    return { id: c.id, name: c.name, type: c.type, status: c.status, monthly: finance.monthly(c.retainer), scheduled: scheduled.length, inReview, publishedWeek: published.filter((p) => String(p.publishedAt || '') >= d7).length, weekViews, lastPost: published[0]?.publishedAt || null, lastFootage: assets[0]?.createdAt || null, lastMessage: lastMsg?.sentAt || null, lastReply: lastIn?.createdAt || null, outstanding: open.reduce((t, i) => t + Number(i.amount || 0), 0), overdue: overdue.length, flags };
  }).sort((a, b) => b.flags.length - a.flags.length || b.monthly - a.monthly);
}

/**
 * Things to do now, each with buttons that do it right there: overdue invoices (remind / paid), approvals waiting,
 * unread client messages, hand-offs for me in the Team chat, clients with nothing scheduled or out of footage,
 * renewals and plan steps coming up, drafts of client messages to check.
 * An action is { label, post|patch: path, body, route, tone, confirm }.
 */
function todo(userId) {
  const s = ctx.store; const today = ymd(new Date()); const out = [];
  const money = (v) => `$${Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  for (const i of s.all('invoices', (x) => x.status === 'sent' && (x.dueDate || '9999') < today)) {
    const c = s.get('clients', i.clientId); const late = Math.round((Date.now() - new Date(`${i.dueDate}T12:00`)) / 864e5);
    out.push({ id: `inv:${i.id}`, kind: 'money', tone: 'coral', icon: 'finance', title: `${c?.name || 'A client'} owes ${money(i.amount)}`, sub: `${i.number} · ${late} day${late === 1 ? '' : 's'} late`, rank: 100 + late, actions: [{ label: 'Paid', patch: `/api/invoices/${i.id}`, body: { status: 'paid' }, tone: 'moss', ok: 'Marked paid' }, { label: 'Remind them', post: `/api/invoices/${i.id}/remind`, ok: 'Reminder drafted (Approvals)' }, { label: 'Open', route: `/clients/${i.clientId}` }] });
  }
  const team = (() => { try { return require('./team').board(); } catch { return null; } })();
  for (const m of (team?.handoffs || []).filter((x) => x.assignee === userId).slice(0, 6)) out.push({ id: `ho:${m.id}`, kind: 'team', tone: 'lav', icon: 'user', title: m.text.slice(0, 90), sub: `Hand-off from ${m.fromName || 'Team'}${m.due ? ` · due ${m.due}` : ''}`, rank: m.due && m.due <= today ? 90 : 60, actions: [{ label: 'Done', patch: `/api/team/messages/${m.id}`, body: { done: true }, tone: 'moss', ok: 'Done' }, { label: 'Open', route: '/team' }] });
  const conv = s.all('conversations', (c) => c.kind === 'contact' && c.unread > 0);
  for (const c of conv.slice(0, 6)) out.push({ id: `msg:${c.id}`, kind: 'message', tone: 'teal', icon: 'messages', title: `${c.title} wrote`, sub: String(c.preview || '').slice(0, 90), rank: 80, actions: [{ label: 'Reply', route: `/messages/${c.id}`, tone: 'primary' }, { label: 'Mark read', post: `/api/conversations/${c.id}/read`, ok: 'Marked read' }] });
  const ap = s.all('approvals', (a) => a.status === 'pending');
  const drafts = ap.filter((a) => a.kind === 'message'); const clips = ap.filter((a) => a.kind === 'clip');
  for (const a of drafts.slice(0, 5)) { const m = s.get('messages', a.refId); if (!m) continue; out.push({ id: `ap:${a.id}`, kind: 'draft', tone: 'gold', icon: 'mail', title: a.title, sub: String(m.subject || m.body || '').slice(0, 90), rank: 70, actions: [{ label: 'Send', post: `/api/messages/${m.id}/approve`, tone: 'moss', ok: 'Sent', confirm: `Send this ${m.channel === 'sms' ? 'text' : 'email'} now?` }, { label: 'Discard', post: `/api/messages/${m.id}/discard`, ok: 'Discarded' }, { label: 'Read it', route: '/approvals' }] }); }
  if (clips.length) out.push({ id: 'ap:clips', kind: 'review', tone: 'sky', icon: 'film', title: `${clips.length} video${clips.length > 1 ? 's' : ''} to review`, sub: clips.slice(0, 3).map((a) => a.title).join(' · ').slice(0, 90), rank: 50, actions: [{ label: 'Review', route: '/approvals', tone: 'primary' }] });
  for (const c of s.all('clients', (x) => x.status === 'active')) {
    const sched = s.all('posts', (p) => p.clientId === c.id && ['scheduled', 'held'].includes(p.status)).length;
    if (!sched && (c.schedule?.shortsPerDay || 0) > 0) out.push({ id: `sch:${c.id}`, kind: 'client', tone: 'gold', icon: 'calendar', title: `Nothing scheduled for ${c.name}`, sub: 'Post a video or make some clips', rank: 40, actions: [{ label: 'Post a video', event: 'post-video', clientId: c.id, tone: 'primary' }, { label: 'Open', route: `/clients/${c.id}` }] });
    const ren = c.retainer?.renewalDate; if (ren && ren >= today && ren <= ymd(new Date(Date.now() + 21 * 864e5))) out.push({ id: `ren:${c.id}`, kind: 'money', tone: 'lav', icon: 'finance', title: `${c.name} renews ${ren}`, sub: `${money(finance.monthly(c.retainer))} a month`, rank: 45, actions: [{ label: 'Draft renewal note', post: `/api/clients/${c.id}/comms/renewal`, ok: 'Drafted (Approvals)' }, { label: 'Open', route: `/clients/${c.id}` }] });
    for (const st of (c.retainer?.plan || []).filter((x) => !x.applied && x.from <= ymd(new Date(Date.now() + 35 * 864e5)).slice(0, 7))) out.push({ id: `plan:${st.id}`, kind: 'money', tone: 'moss', icon: 'growth', title: `${c.name} goes to ${money(st.amount)} a month in ${st.from}`, sub: st.note || 'Planned expansion: check the next invoice', rank: 30, actions: [{ label: 'Open', route: `/clients/${c.id}` }] });
  }
  return out.sort((a, b) => b.rank - a.rank).slice(0, 14);
}

/** The next 7 days: events, reminders and posts per day, with each day's items in time order (the schedule preview). */
function week() {
  const cal = require('../automation/calendar'); const days = [];
  for (let i = 0; i < 7; i++) { const d = new Date(Date.now() + i * 864e5); days.push(ymd(d)); }
  const evs = cal.list(days[0], days[6]); const posts = ctx.store.all('posts', (p) => ['scheduled', 'held'].includes(p.status));
  const hhmm = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  return days.map((d) => {
    const items = [
      ...evs.filter((e) => e.date === d && !(e.kind === 'reminder' && e.done)).map((e) => ({ id: e.id, kind: e.kind === 'reminder' ? 'reminder' : 'event', title: e.title, time: e.time || '', end: e.end || '', color: e.color || '', allDay: !e.time })),
      ...posts.filter((p) => p.scheduledAt && ymd(new Date(p.scheduledAt)) === d).map((p) => ({ id: p.id, kind: 'post', title: `${ctx.store.get('clients', p.clientId)?.name || 'Post'}: ${p.yt?.title || p.title || 'video'}`, time: hhmm(p.scheduledAt), held: p.status === 'held' })),
    ].sort((a, b) => (a.time || '00:00').localeCompare(b.time || '00:00'));
    return { date: d, dow: new Date(`${d}T12:00`).toLocaleDateString('en-US', { weekday: 'short' }), day: Number(d.slice(8)), events: items.filter((x) => x.kind === 'event').length, reminders: items.filter((x) => x.kind === 'reminder').length, posts: items.filter((x) => x.kind === 'post').length, first: items.slice(0, 2).map((e) => e.title), items: items.slice(0, 12) };
  });
}

/** The last 14 days, day by day: videos posted, their views, messages in and out, money paid in. */
function pulse() {
  const s = ctx.store; const out = [];
  const posts = s.all('posts', (p) => p.status === 'published' && p.publishedAt);
  const msgs = s.all('messages', (m) => m.createdAt && m.createdAt >= ymd(new Date(Date.now() - 15 * 864e5)));
  const paid = s.all('invoices', (i) => i.status === 'paid' && i.paidAt);
  for (let i = 13; i >= 0; i--) {
    const d = ymd(new Date(Date.now() - i * 864e5));
    const ps = posts.filter((p) => String(p.publishedAt).startsWith(d));
    out.push({ date: d, label: new Date(`${d}T12:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), posts: ps.length, views: ps.reduce((t, p) => t + Object.values(p.stats || {}).reduce((u, st) => u + Number(st?.views || 0), 0), 0), sent: msgs.filter((m) => m.direction === 'out' && m.status === 'sent' && String(m.sentAt || m.createdAt).startsWith(d)).length, received: msgs.filter((m) => m.direction === 'in' && String(m.createdAt).startsWith(d)).length, paid: Math.round(paid.filter((x) => String(x.paidAt).startsWith(d)).reduce((t, x) => t + Number(x.amount || 0), 0)) });
  }
  return out;
}

function home(userId) {
  const s = ctx.store; const today = ymd(new Date()); const tomorrow = ymd(new Date(Date.now() + 864e5));
  const cal = require('../automation/calendar');
  const rem = safe('reminders', (x) => x.list({ days: 7, userId }), []);
  const todayEvents = cal.list(today, tomorrow).filter((e) => e.kind !== 'reminder');
  const fin = finance.summary();
  const paidMonth = s.all('invoices', (i) => i.status === 'paid' && String(i.paidAt || '').startsWith(today.slice(0, 7))).reduce((t, i) => t + Number(i.amount || 0), 0);
  const approvals = s.all('approvals', (a) => a.status === 'pending').length;
  const unread = s.all('conversations', (c) => c.kind === 'contact').reduce((t, c) => t + (c.unread || 0), 0);
  const postsToday = s.all('posts', (p) => ['scheduled', 'held', 'published'].includes(p.status) && String(p.scheduledAt || p.publishedAt || '').startsWith(today)).length;
  const team = safe('team', (t) => ({ recent: t.recent ? t.recent(6) : [], unread: t.unreadFor(userId), board: t.board ? t.board() : null }), { recent: [], unread: 0, board: null });
  return {
    today, user: userId,
    reminders: rem.filter((x) => !x.done && (x.overdue || x.date === today)).slice(0, 12), upcoming: rem.filter((x) => !x.done && !x.overdue && x.date > today).slice(0, 8),
    events: todayEvents.slice(0, 10),
    money: { mrr: fin.mrr, arr: fin.arr, outstanding: fin.outstandingTotal, overdue: fin.outstanding.filter((i) => i.overdue), open: fin.outstanding.filter((i) => !i.overdue).slice(0, 6), paidMonth: Math.round(paidMonth * 100) / 100, profit: fin.profit, renewals: fin.renewals, month: fin.month },
    clients: clientHealth(),
    waiting: { approvals, unread, postsToday, notices: s.all('notifications', (n) => !n.read).length, team: team.unread },
    team, todo: todo(userId), week: week(), pulse: pulse(),
  };
}

function routes(r) {
  r.get('/api/home/counts', (req) => counts(req.user?.id), { roles: STAFF });
  r.get('/api/home', (req) => home(req.user?.id), { roles: STAFF });
  r.get('/api/home/clients', () => clientHealth(), { roles: STAFF });
}
module.exports = { routes, counts, home, clientHealth };
