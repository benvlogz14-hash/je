// Sample data for "Jane Doe for State Senate". Every number here is made up.
export const CAMPAIGN = 'Jane Doe for State Senate';
export const ME = { name: 'Jane Doe', tone: 'sky' };
export const ONLINE = [
  { name: 'Ryan Rosario', tone: 'peach', presence: 'online' },
  { name: 'Ben Gingold', tone: 'mint', presence: 'online' },
  { name: 'Maya Torres', tone: 'lavender', presence: 'away' },
];

export const AREAS = [
  { id: 'home', label: 'Home', icon: 'house', tone: 'sky' },
  { id: 'fundraising', label: 'Fundraising', short: 'Money', icon: 'hand-coins', tone: 'mint' },
  { id: 'finance', label: 'Finance', icon: 'wallet', tone: 'sage' },
  { id: 'inbox', label: 'Inbox', icon: 'messages-square', tone: 'peach', badge: 3 },
  { id: 'automations', label: 'Automations', short: 'Flows', icon: 'workflow', tone: 'lavender' },
  { id: 'schedule', label: 'Schedule', icon: 'calendar-days', tone: 'rose' },
  { id: 'team', label: 'Team', icon: 'users', tone: 'butter', badge: 2 },
  { id: 'settings', label: 'Settings', icon: 'settings', tone: 'slate' },
];
export const EXTRA = [{ id: 'kit', label: 'Kit gallery', short: 'Kit', icon: 'swatch-book', tone: 'sand' }];
export const PHONE_TABS = ['home', 'fundraising', 'inbox', 'schedule'];

/* ---------- money ---------- */
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const TODAY = new Date('2026-12-20T12:00:00');
function iso(d) { return d.toISOString().slice(0, 10); }

function buildDays() {
  const r = rng(42);
  const days = [];
  for (let i = 89; i >= 0; i--) {
    const d = new Date(TODAY); d.setDate(d.getDate() - i);
    const dow = d.getDay();
    let v = 900 + r() * 700 + (89 - i) * 6;
    if (dow === 2) v *= 1.35;               // Tuesday emails
    if (dow === 0) v *= 0.8;
    if (iso(d) === '2026-12-12') v *= 3.1;  // the Dec 12 email
    if (iso(d) === '2026-12-01') v *= 2.2;  // the text launch
    days.push({ x: iso(d), y: v });
  }
  // the last 30 days add up to exactly $48,210
  const last = days.slice(-30);
  const sum = last.reduce((a, p) => a + p.y, 0);
  const k = 48210 / sum;
  days.forEach((p) => { p.y = Math.round(p.y * k); });
  const fix = 48210 - days.slice(-30).reduce((a, p) => a + p.y, 0);
  days[days.length - 1].y += fix;
  return days;
}
export const DAYS = buildDays();
export const GOAL = { name: 'End of quarter goal', goal: 7500000, raised: 4821000, daysLeft: 11 };
export const PACE = Math.round((GOAL.goal - GOAL.raised) / GOAL.daysLeft / 100); // dollars per day

export const STATS = {
  raised: { value: 4821000, delta: 0.18, trend: DAYS.slice(-30).map((d) => d.y) },
  donors: { value: 1284, delta: 0.09, trend: [40, 38, 44, 41, 47, 45, 52, 49, 55, 58, 54, 61] },
  average: { value: 3754, delta: -0.03, trend: [39, 38.5, 38.9, 38.1, 37.9, 38.3, 37.6, 37.54] },
  recurring: { value: 642000, delta: 0.12, trend: [52, 53, 55, 56, 57, 59, 61, 62, 64] },
  bank: { value: 11230000 },
};

export const REFCODES = [
  { label: 'ig_bio', value: 1240000, tone: 'mint' },
  { label: 'email_dec12', value: 985000, tone: 'sky' },
  { label: 'dm_donate', value: 731000, tone: 'peach' },
  { label: 'sms_launch', value: 512000, tone: 'lavender' },
  { label: 'door_qr', value: 296000, tone: 'butter' },
  { label: 'No ref code', value: 1057000, tone: 'slate' },
];

export const DONATIONS = [
  { id: 'd1', name: 'Maria G.', amount: 2500, monthly: true, ref: 'ig_bio', ago: '4 min ago' },
  { id: 'd2', name: 'Darnell W.', amount: 10000, monthly: false, ref: 'email_dec12', ago: '18 min ago' },
  { id: 'd3', name: 'Priya S.', amount: 1000, monthly: true, ref: 'dm_donate', ago: '42 min ago' },
  { id: 'd4', name: 'Tom R.', amount: 5000, monthly: false, ref: 'sms_launch', ago: '1 hr ago' },
  { id: 'd5', name: 'Alicia M.', amount: 2700, monthly: false, ref: 'door_qr', ago: '2 hr ago' },
  { id: 'd6', name: 'Kevin O.', amount: 25000, monthly: false, ref: null, ago: '3 hr ago' },
];

export const NEEDS = [
  { id: 'n1', title: "Approve Thursday's broadcast", body: 'Goes to 3,420 followers on Instagram at 6:00 PM.', icon: 'megaphone', tone: 'lavender',
    detail: 'Hi friend, the forum at the library is tonight at 6. Jane will take questions on the school budget and the new bus routes. Reply YES and we will save you a seat.' },
  { id: 'n2', title: "Confirm Saturday's meet and greet", body: 'Riverside Diner, 2:00 PM. Hosted by Carla Diaz.', icon: 'calendar-check', tone: 'rose',
    detail: 'Carla expects about 40 neighbours. Ryan will bring sign-up sheets and yard signs. The diner asks for a final head count by Friday noon.' },
  { id: 'n3', title: 'Review the new auto-reply about parking', body: 'Answers people who ask where to park for events.', icon: 'workflow', tone: 'peach',
    detail: 'Thanks for asking! Free parking is behind the library on Oak Street, and the lot on 3rd Avenue is open after 5 PM.' },
];

export const TODAY_EVENTS = [
  { id: 'e1', time: '9:00 AM', title: 'Call time', where: '90 minutes, from home', tone: 'mint' },
  { id: 'e2', time: '12:30 PM', title: "Lunch with the teachers' union", where: 'Rosa\u2019s Kitchen, Main Street', tone: 'butter' },
  { id: 'e3', time: '6:00 PM', title: 'Candidate forum at the library', where: 'Central Library, Room B', tone: 'rose' },
];

/* ---------- inbox ---------- */
export const CONVOS = [
  { id: 'c1', name: 'Marcus Bell', handle: '@marcus.bell', channel: 'instagram', last: 'Absolutely, bring her along! I will add her\u2026', time: '9:41 AM', unread: true, tag: 'Volunteer', tagTone: 'mint', open: true, mine: false },
  { id: 'c2', name: 'Sofia Ramirez', handle: 'Sofia Ramirez', channel: 'messenger', last: 'Is the forum tonight open to everyone?', time: '9:20 AM', unread: true, tag: 'Event', tagTone: 'rose', open: true, mine: true },
  { id: 'c3', name: 'Dana Whitfield', handle: '@danawhit', channel: 'instagram', last: 'Where do I park for the meet and greet?', time: '8:55 AM', unread: true, tag: 'Question', tagTone: 'sky', open: true, mine: false },
  { id: 'c4', name: 'Leo Chen', handle: '@leochen_', channel: 'instagram', last: 'Just chipped in $25! Go Jane', time: '8:31 AM', unread: false, tag: 'Donor', tagTone: 'mint', open: true, mine: true },
  { id: 'c5', name: 'Grace Okafor', handle: 'Grace Okafor', channel: 'messenger', last: 'Can I get a yard sign for my street?', time: 'Yesterday', unread: false, tag: 'Yard sign', tagTone: 'butter', open: true, mine: false },
  { id: 'c6', name: 'Ben Alvarez', handle: '@benalvarez', channel: 'instagram', last: 'What is Jane\u2019s plan for the school budget?', time: 'Yesterday', unread: false, tag: 'Policy', tagTone: 'lavender', open: true, mine: false },
  { id: 'c7', name: 'Hannah Price', handle: 'Hannah Price', channel: 'messenger', last: 'Thanks so much, see you Saturday!', time: 'Tue', unread: false, tag: 'Volunteer', tagTone: 'mint', open: true, mine: false },
  { id: 'c8', name: 'Omar Haddad', handle: '@omar.h', channel: 'instagram', last: 'Mentioned you in a story', time: 'Mon', unread: false, tag: 'Supporter', tagTone: 'peach', open: false, mine: false },
];

export const THREAD = [
  { id: 'm0', kind: 'event', text: 'Marcus commented VOLUNTEER on your post \u201cSaturday canvass in Ward 3\u201d', time: '9:12 AM' },
  { id: 'm1', side: 'out', by: 'flow', time: '9:12 AM', text: 'Hi Marcus, thank you for raising your hand! Want to join a canvass this Saturday or help from home?',
    quick: [{ label: 'Canvass Saturday', picked: true }, { label: 'Help from home' }] },
  { id: 'm2', side: 'in', time: '9:14 AM', text: 'Canvass Saturday' },
  { id: 'm3', side: 'out', by: 'flow', time: '9:14 AM', text: 'Wonderful. We meet at 10 AM at the Elm Street office. Grab a spot so we save you a clipboard.',
    buttons: ['Sign up for Saturday'] },
  { id: 'm4', side: 'out', by: 'flow', time: '9:14 AM', card: { title: 'Keep the doors open', text: 'Every $10 prints 40 door hangers for Ward 3.', tone: 'mint', icon: 'heart', button: 'Chip in $10' } },
  { id: 'm5', side: 'in', time: '9:38 AM', text: 'Signed up! Can I bring my sister?' },
  { id: 'm6', side: 'out', by: 'agent', byName: 'Ryan', time: '9:41 AM', text: 'Absolutely, bring her along! I will add her to the list. See you Saturday, Marcus.' },
];
