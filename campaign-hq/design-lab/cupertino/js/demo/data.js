// Sample data for the demo. "Jane Doe for State Senate" is a placeholder campaign; every number is made up.

export const TODAY = '2026-12-20';
export const NOW = new Date('2026-12-20T10:24:00').getTime();

export const AREAS = [
  { id: 'home', label: 'Home', icon: 'house', tone: 'sky' },
  { id: 'fundraising', label: 'Fundraising', icon: 'hand-coins', tone: 'mint' },
  { id: 'finance', label: 'Finance', icon: 'wallet', tone: 'sage' },
  { id: 'inbox', label: 'Inbox', icon: 'messages-square', tone: 'peach', count: 7 },
  { id: 'automations', label: 'Automations', icon: 'workflow', tone: 'lavender' },
  { id: 'schedule', label: 'Schedule', icon: 'calendar-days', tone: 'rose' },
  { id: 'team', label: 'Team', icon: 'users', tone: 'butter' },
];
export const SIMPLE_AREAS = [
  { id: 'home', label: 'Home', icon: 'house', tone: 'sky' },
  { id: 'schedule', label: 'Schedule', icon: 'calendar-days', tone: 'rose' },
  { id: 'approvals', label: 'Approvals', icon: 'list-checks', tone: 'lavender', count: 3 },
  { id: 'team', label: 'Team chat', icon: 'message-circle', tone: 'butter' },
  { id: 'calltime', label: 'Call time', icon: 'phone', tone: 'mint' },
];
export const EXTRA = [
  { id: 'settings', label: 'Settings', icon: 'settings', tone: 'slate' },
  { id: 'gallery', label: 'Kit gallery', icon: 'swatch-book', tone: 'lavender' },
];
export const PHONE_TABS = [
  { id: 'home', label: 'Home', icon: 'house' },
  { id: 'fundraising', label: 'Money', icon: 'hand-coins' },
  { id: 'inbox', label: 'Inbox', icon: 'messages-square' },
  { id: 'schedule', label: 'Schedule', icon: 'calendar-days' },
];

/* Raised per day, Oct 1 to Dec 20 (81 days), in dollars. December 1 to 20 adds up to $48,210. */
function buildDaily() {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const start = new Date('2026-10-01T12:00:00');
  const days = [];
  for (let i = 0; i < 81; i++) {
    const d = new Date(start.getTime() + i * 86400000);
    const iso = d.toISOString().slice(0, 10);
    const dow = d.getDay();
    let v = 820 + i * 15 + (rnd() - 0.5) * 520;
    if (dow === 0 || dow === 6) v *= 0.78;
    if (dow === 2) v *= 1.12;
    days.push({ x: iso, y: v });
  }
  const spike = (iso, k) => { const p = days.find((d) => d.x === iso); if (p) p.y *= k; };
  spike('2026-10-15', 1.9); spike('2026-10-31', 1.6); spike('2026-11-04', 2.1); spike('2026-11-30', 1.7);
  spike('2026-12-02', 1.5); spike('2026-12-12', 2.4); spike('2026-12-13', 1.45); spike('2026-12-17', 1.3);
  const dec = days.filter((d) => d.x >= '2026-12-01');
  const sum = dec.reduce((a, d) => a + d.y, 0);
  const k = 48210 / sum;
  dec.forEach((d) => { d.y *= k; });
  days.forEach((d) => { d.y = Math.round(d.y); });
  const diff = 48210 - dec.reduce((a, d) => a + d.y, 0);
  dec[dec.length - 1].y += diff;
  return days;
}
export const DAILY = buildDaily();

export const GOAL = { name: 'End of quarter goal', goal: 7500000, raised: 4821000, daysLeft: 11 };
export const PACE = Math.round((GOAL.goal - GOAL.raised) / 100 / GOAL.daysLeft); // dollars a day

export const REF_CODES = [
  { label: 'ig_bio', value: 1240000, tone: 'sky' },
  { label: 'email_dec12', value: 985000, tone: 'mint' },
  { label: 'dm_donate', value: 731000, tone: 'peach' },
  { label: 'sms_launch', value: 512000, tone: 'lavender' },
  { label: 'door_qr', value: 296000, tone: 'butter' },
  { label: 'No ref code', value: 1057000, tone: 'slate' },
];

export const GIVE_TYPES = [
  { label: 'One-time', value: 4179000, tone: 'sky' },
  { label: 'Monthly', value: 642000, tone: 'mint' },
];

export const DONATIONS = [
  { id: 'd1', name: 'Maria G.', amount: 5000, type: 'Monthly', ref: 'ig_bio', at: '2026-12-20T10:20:00', zip: '06511', email: 'maria.g@example.com' },
  { id: 'd2', name: 'Devon R.', amount: 2500, type: 'One-time', ref: 'dm_donate', at: '2026-12-20T10:06:00', zip: '06510', email: 'devon.r@example.com' },
  { id: 'd3', name: 'Priya S.', amount: 10000, type: 'One-time', ref: 'email_dec12', at: '2026-12-20T09:42:00', zip: '06515', email: 'priya.s@example.com' },
  { id: 'd4', name: 'Tom H.', amount: 1000, type: 'Monthly', ref: 'sms_launch', at: '2026-12-20T09:18:00', zip: '06473', email: 'tom.h@example.com' },
  { id: 'd5', name: 'Alicia M.', amount: 25000, type: 'One-time', ref: null, at: '2026-12-20T08:10:00', zip: '06511', email: 'alicia.m@example.com' },
  { id: 'd6', name: 'Sam K.', amount: 3500, type: 'One-time', ref: 'door_qr', at: '2026-12-20T07:31:00', zip: '06519', email: 'sam.k@example.com' },
];

export const NEEDS = [
  { id: 'n1', icon: 'megaphone', tone: 'lavender', title: "Approve Thursday's broadcast", sub: 'Instagram and Messenger, 2,140 people, Thursday 6:00 PM',
    detail: 'A reminder about the canvass on Saturday with a link to sign up. Ryan wrote it; it goes to everyone who opted in to updates.',
    preview: 'Hi {first name}! Saturday is our biggest canvass yet. We start at 10 AM at the New Haven office. Can you come for two hours?', done: 'Approved. The broadcast goes out Thursday at 6:00 PM.' },
  { id: 'n2', icon: 'calendar-check', tone: 'rose', title: "Confirm Saturday's meet and greet", sub: 'Saturday 2:00 PM at Maple Street Coffee, hosted by the Patels',
    detail: 'The hosts expect about 30 neighbours. Confirming adds it to your calendar and tells the hosts you are coming.',
    preview: null, done: "Confirmed. Saturday's meet and greet is on your calendar." },
  { id: 'n3', icon: 'bot', tone: 'peach', title: 'Review the new auto-reply about parking', sub: 'Sends when someone asks where to park for an event',
    detail: 'People asked about parking 14 times this week. This reply answers them right away, any time of day.',
    preview: 'Free parking is in the library lot on Elm Street. The lot behind the office is for staff only. See you there!', done: 'Approved. The parking auto-reply is on.' },
];

export const EVENTS = [
  { id: 'e1', time: '9:00 AM', length: '90 minutes', title: 'Call time', place: 'Campaign office, room 2', note: '24 donors on the list. Start with the people who gave in October.' },
  { id: 'e2', time: '12:30 PM', length: '1 hour', title: "Lunch with the teachers' union", place: 'Luna Bistro, Chapel Street', note: 'Talking points on the school budget vote are in the shared folder.' },
  { id: 'e3', time: '6:00 PM', length: '2 hours', title: 'Candidate forum at the library', place: 'Main library, community room', note: 'Doors open at 5:30 PM. You speak third, 3 minutes opening.' },
];

export const TEAM = [
  { name: 'Ryan Brooks', role: 'Campaign manager', presence: 'online' },
  { name: 'Maya Chen', role: 'Digital director', presence: 'online' },
  { name: 'Luis Ortiz', role: 'Field lead', presence: 'online' },
  { name: 'Ana Silva', role: 'Finance', presence: 'away' },
];

export const CONVERSATIONS = [
  { id: 'alex', name: 'Alex Rivera', handle: '@alexrivera.nyc', platform: 'instagram', last: 'You: I will send you the Saturday sign-up link.', time: '9:31 AM', unread: false, tag: { label: 'Volunteer', tone: 'mint' }, mine: true, open: true },
  { id: 'brianna', name: 'Brianna Cole', handle: 'Brianna Cole', platform: 'messenger', last: 'Where can I park for the forum tonight?', time: '9:24 AM', unread: true, tag: { label: 'Event', tone: 'rose' }, mine: true, open: true },
  { id: 'marcus', name: 'Marcus Lee', handle: '@marcus_lee', platform: 'instagram', last: 'Just chipped in $25. Go Jane!', time: '9:02 AM', unread: true, tag: { label: 'Donor', tone: 'sky' }, mine: false, open: true },
  { id: 'hannah', name: 'Hannah Park', handle: '@hannahpark', platform: 'instagram', last: 'Is Jane voting yes on the school budget?', time: '8:40 AM', unread: true, tag: { label: 'Question', tone: 'lavender' }, mine: false, open: true },
  { id: 'luis', name: 'Luis Ortega', handle: 'Luis Ortega', platform: 'messenger', last: 'Thanks for the yard sign, it looks great.', time: '8:05 AM', unread: false, tag: { label: 'Supporter', tone: 'sage' }, mine: true, open: true },
  { id: 'grace', name: 'Grace Kim', handle: '@gracekim_ct', platform: 'instagram', last: 'Could Jane speak at our PTA in January?', time: 'Yesterday', unread: false, tag: { label: 'Event', tone: 'rose' }, mine: false, open: true },
  { id: 'nadia', name: 'Nadia Hassan', handle: '@nadia.h', platform: 'instagram', last: 'Sent you my ZIP code: 06511', time: 'Yesterday', unread: false, tag: { label: 'Volunteer', tone: 'mint' }, mine: false, open: true },
  { id: 'owen', name: 'Owen Walsh', handle: 'Owen Walsh', platform: 'messenger', last: 'Please take me off the list.', time: 'Tuesday', unread: false, tag: { label: 'Opted out', tone: 'slate' }, mine: false, open: false },
];

export const THREAD_ALEX = [
  { kind: 'event', text: 'Alex commented VOLUNTEER on your post "Saturday canvass kickoff"', time: '9:12 AM' },
  { side: 'out', by: 'flow', text: 'Hi Alex! Thanks for raising your hand. Jane is so glad you want to help. Can you join us this weekend?', quickReplies: ['Yes, sign me up', 'Tell me more'], time: '9:12 AM' },
  { side: 'in', text: 'Yes, sign me up', time: '9:13 AM' },
  { side: 'out', by: 'flow', text: 'Great. What is your ZIP code? We will find a shift near you.', time: '9:13 AM' },
  { side: 'in', text: '06510', time: '9:14 AM' },
  { side: 'out', by: 'flow', text: 'You are close to the New Haven office. Saturday shifts start at 10 AM. While you are here, would you chip in to keep the doors open?',
    card: { image: true, icon: 'heart', tone: 'mint', title: 'Help Jane reach every door', subtitle: 'A secure gift through ActBlue', button: 'Chip in $10' }, time: '9:14 AM' },
  { side: 'in', text: 'Count me in! What do I do next?', time: '9:20 AM' },
  { side: 'out', by: 'agent', author: 'Ryan', text: 'Hi Alex, Ryan here from the team. I will send you the Saturday sign-up link. See you at 10!', time: '9:31 AM', status: 'Seen' },
];

export const PERSON_ALEX = {
  name: 'Alex Rivera', handle: '@alexrivera.nyc', follows: true, tags: [{ label: 'Volunteer', tone: 'mint' }, { label: 'Donor', tone: 'sky' }],
  email: 'alex.rivera@example.com', zip: '06510', gifts: 2, total: 6000, assigned: 'Ryan Brooks',
  note: 'Wants weekend shifts. Has a truck and offered to help with yard sign drops.',
};
