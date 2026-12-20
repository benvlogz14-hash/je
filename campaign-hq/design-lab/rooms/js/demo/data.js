// Sample data for "Jane Doe for State Senate". Every number here is made up.
// Money is in cents. "Today" is fixed so screenshots match: Dec 20, 2026, 8:40 AM.
export const NOW = new Date('2026-12-20T08:40:00');
const iso = (d) => d.toISOString().slice(0, 10);
const ago = (min) => new Date(NOW.getTime() - min * 60000).toISOString();

// A small seeded random so the chart looks the same on every load.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function days(n) {
  const r = rng(42);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(NOW); d.setDate(d.getDate() - i);
    const dow = d.getDay();
    let v = 1150 + r() * 1350 + (dow === 0 || dow === 6 ? -380 : 0) + (n - i) * 4;
    const key = iso(d);
    if (key === '2026-12-12') v = 3940;            // the email_dec12 send
    if (key === '2026-12-13') v = 3120;
    if (key === '2026-11-18') v = 3460;            // the text launch
    if (key === '2026-12-01') v = 2980;            // first of the month
    out.push({ x: key, y: Math.round(v) * 100 });
  }
  return out;
}
const ALL = days(90);
export const RANGES = {
  '7d': ALL.slice(-7),
  '30d': ALL.slice(-30),
  'qtd': ALL,
};
export const GOAL = { name: 'End of quarter goal', goal: 7500000, raised: 4821000, daysLeft: 11 };
export const PACE = Math.round((GOAL.goal - GOAL.raised) / GOAL.daysLeft); // cents per day needed

export const STATS = {
  raised: { value: 4821000, delta: 0.18, trend: ALL.slice(-30).map((p) => p.y) },
  donors: { value: 1284, delta: 0.09, trend: [38, 41, 36, 44, 40, 47, 43, 49, 46, 52, 48, 55] },
  avg: { value: 3754, delta: -0.03, trend: [39.9, 39.1, 38.8, 39.4, 38.6, 38.1, 38.4, 37.9, 37.6, 37.54] },
  recurring: { value: 642000, delta: 0.12, trend: [52, 53, 55, 55, 57, 58, 60, 61, 62, 64.2] },
  bank: { value: 11230000 },
};

export const REFCODES = [
  { label: 'ig_bio', value: 1240000, channel: 'Instagram' },
  { label: 'email_dec12', value: 985000, channel: 'Email' },
  { label: 'dm_donate', value: 731000, channel: 'Instagram' },
  { label: 'sms_launch', value: 512000, channel: 'Text' },
  { label: 'door_qr', value: 296000, channel: 'Door knocking' },
  { label: 'No ref code', value: 1057000, channel: 'No ref code', other: true },
];
export const CHANNELS = (() => {
  const m = new Map();
  for (const r of REFCODES) m.set(r.channel, (m.get(r.channel) || 0) + r.value);
  const tone = { Instagram: 'var(--series-1)', Email: 'var(--series-2)', Text: 'var(--series-3)', 'Door knocking': 'var(--series-5)', 'No ref code': 'var(--series-other)' };
  return [...m].map(([label, value]) => ({ label, value, color: tone[label] }));
})();

export const DONATIONS = [
  { id: 1, name: 'Priya N.', amount: 2500, kind: 'One-time', ref: 'dm_donate', at: ago(12), zip: '06511', gifts: 1 },
  { id: 2, name: 'Marcus T.', amount: 1000, kind: 'Monthly', ref: 'ig_bio', at: ago(34), zip: '06510', gifts: 6 },
  { id: 3, name: 'Elena R.', amount: 10000, kind: 'One-time', ref: 'email_dec12', at: ago(71), zip: '06405', gifts: 3 },
  { id: 4, name: 'James O.', amount: 2700, kind: 'One-time', ref: 'No ref code', at: ago(126), zip: '06520', gifts: 1 },
  { id: 5, name: 'Hannah W.', amount: 500, kind: 'Monthly', ref: 'sms_launch', at: ago(190), zip: '06513', gifts: 4 },
  { id: 6, name: 'Andre B.', amount: 5000, kind: 'One-time', ref: 'door_qr', at: ago(255), zip: '06511', gifts: 2 },
];

export const NEEDS = [
  { id: 'b', icon: 'megaphone', title: "Approve Thursday's broadcast", sub: 'Instagram story and DM to 2,140 followers', detail: 'Hi friend, Jane is at the library forum Thursday at 6 PM. Bring a question. Reply YES and we will save you a seat.' },
  { id: 'm', icon: 'calendar-check', title: "Confirm Saturday's meet and greet", sub: 'Rosa Park Cafe, 2:00 to 3:30 PM, 40 RSVPs', detail: 'The cafe needs a final head count by Friday noon. 40 people said yes, 12 said maybe.' },
  { id: 'p', icon: 'square-parking', title: 'Review the new auto-reply about parking', sub: 'Answers "where do I park" for every event', detail: 'Free parking is behind the library on Elm Street. The lot fills by 5:45, so street parking on Grove is the backup.' },
];

export const TODAY = [
  { time: '9:00 AM', title: 'Call time', sub: '90 minutes, 24 people on the list', icon: 'phone-call' },
  { time: '12:30 PM', title: "Lunch with the teachers' union", sub: 'Union hall, 55 Orange Street', icon: 'utensils' },
  { time: '6:00 PM', title: 'Candidate forum at the library', sub: 'Main branch, doors at 5:30', icon: 'mic' },
];

export const TEAM = [
  { name: 'Ryan Rosario', presence: 'online' },
  { name: 'Ben Gingold', presence: 'online' },
  { name: 'Maya Chen', presence: 'away' },
];

export const CONVERSATIONS = [
  { id: 'c1', name: 'Maria Lopez', handle: '@marialopez.ct', app: 'instagram', last: 'Saturday works for me!', at: ago(2), unread: true, tag: 'Volunteer', tone: 'mint', mine: true, open: true },
  { id: 'c2', name: 'Devon Carter', handle: 'Devon Carter', app: 'messenger', last: 'Where do I find my polling place?', at: ago(14), unread: true, tag: 'Voter question', tone: 'sky', mine: false, open: true },
  { id: 'c3', name: 'Aisha Rahman', handle: '@aisha.r', app: 'instagram', last: 'Is the meet and greet open to kids?', at: ago(38), tag: 'Event', tone: 'rose', mine: true, open: true },
  { id: 'c4', name: 'Tom Becker', handle: 'Tom Becker', app: 'messenger', last: 'Thanks, that answers my parking question.', at: ago(64), tag: 'Parking', tone: 'slate', mine: false, open: true },
  { id: 'c5', name: 'Priya Nair', handle: '@priyanair', app: 'instagram', last: 'Just chipped in $25!', at: ago(130), tag: 'Donor', tone: 'butter', mine: true, open: true },
  { id: 'c6', name: 'Luis Ortega', handle: '@luis.ortega', app: 'instagram', last: 'Can I get a yard sign for my corner?', at: ago(190), unread: true, tag: 'Yard sign', tone: 'sage', mine: false, open: true },
  { id: 'c7', name: 'Grace Kim', handle: 'Grace Kim', app: 'messenger', last: "What is Jane's plan for the bus routes?", at: ago(300), tag: 'Policy', tone: 'lavender', mine: false, open: true },
  { id: 'c8', name: 'Sam Whitfield', handle: '@samw', app: 'instagram', last: 'STOP', at: ago(1500), tag: 'Opted out', tone: 'sand', mine: false, open: false },
];

export const THREAD = [
  { kind: 'event', text: 'Maria commented VOLUNTEER on your post "Doors this weekend"', at: ago(26) },
  { side: 'out', by: 'flow', text: 'Hi Maria! Thank you for wanting to help Jane win. Which of these sounds most like you?', quick: ['Knock doors', 'Make calls', 'Host a house party'], time: '8:14 AM' },
  { side: 'in', text: 'Knock doors', time: '8:15 AM' },
  { side: 'out', by: 'flow', text: 'Amazing. Our next door knock is Saturday at 10 AM, starting from the library on Main Street. Can we count you in?', time: '8:15 AM' },
  { side: 'in', text: 'Yes! Can I bring my sister?', time: '8:21 AM' },
  { side: 'out', by: 'flow', card: { icon: 'heart', title: 'Chip in $10', body: 'Every $10 prints 200 door hangers for Saturday.', button: 'Chip in $10' }, time: '8:21 AM' },
  { side: 'out', by: 'agent', author: 'Ryan', text: "Of course, bring her! I've put you both down. Look for the blue tent.", time: '8:30 AM' },
  { side: 'in', text: 'Saturday works for me!', time: '8:38 AM' },
];

export const PERSON = {
  name: 'Maria Lopez', handle: '@marialopez.ct', follows: true, tags: ['Volunteer', 'Donor'],
  email: 'maria.lopez@example.com', zip: '06511',
  gifts: [{ date: 'Nov 30', amount: 2500, ref: 'ig_bio' }, { date: 'Dec 12', amount: 3500, ref: 'dm_donate' }],
  assigned: 'Ryan Rosario',
  note: 'Wants to knock doors with her sister. Speaks Spanish, happy to take the Fair Haven turf.',
};
