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
    team,
  };
}

function routes(r) {
  r.get('/api/home/counts', (req) => counts(req.user?.id), { roles: STAFF });
  r.get('/api/home', (req) => home(req.user?.id), { roles: STAFF });
  r.get('/api/home/clients', () => clientHealth(), { roles: STAFF });
}
module.exports = { routes, counts, home, clientHealth };
