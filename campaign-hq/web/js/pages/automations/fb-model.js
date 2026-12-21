// The flow builder's model: what each kind of step is called, how it looks on the canvas, where it can go next
// (its outlets), plain-English summaries, and small graph helpers (new ids, copy and paste, order for the phone list).
// The graph format is the contract in ARCHITECTURE.md, "Flow graph"; the engine in crates/flows reads the same thing.

export const TEXT_MAX = 1000;
export const TEXT_MAX_WITH_BUTTONS = 640;
export const BUTTON_TITLE_MAX = 20;
export const QUICK_TITLE_MAX = 20;
export const CARD_TITLE_MAX = 80;
export const MAX_BUTTONS = 3;
export const MAX_QUICK = 13;
export const NODE_W = 264;

/** Every kind of step, in the order the "add a step" menu shows them. */
export const TYPES = [
  { type: 'message', label: 'Send a message', short: 'Message', icon: 'message-circle', tone: 'sky', hint: 'Text, a picture or a card, with buttons or quick replies.' },
  { type: 'ask', label: 'Ask a question', short: 'Question', icon: 'text-cursor-input', tone: 'mint', hint: 'Ask for an email, phone, ZIP or anything else and save the answer.' },
  { type: 'condition', label: 'Check something', short: 'Check', icon: 'git-branch', tone: 'butter', hint: 'Go one way or another depending on who the person is.' },
  { type: 'split', label: 'Split test', short: 'Split', icon: 'shuffle', tone: 'peach', hint: 'Send people down different paths by percentage to compare them.' },
  { type: 'delay', label: 'Wait', short: 'Wait', icon: 'timer', tone: 'slate', hint: 'Pause for a while, or until a time of day.' },
  { type: 'action', label: 'Do something', short: 'Action', icon: 'zap', tone: 'lavender', hint: 'Add a tag, save a field, tell the team, create a task.' },
  { type: 'ai', label: 'Let the assistant answer', short: 'Assistant', icon: 'sparkles', tone: 'lavender', hint: 'The AI answers from your approved answers only.' },
  { type: 'follow_gate', label: 'Check they follow', short: 'Follow check', icon: 'instagram', tone: 'rose', hint: 'Instagram only: ask them to follow before going on.' },
  { type: 'comment_reply', label: 'Reply to the comment', short: 'Comment reply', icon: 'message-circle', tone: 'peach', hint: 'A public reply under the comment that started this.' },
  { type: 'handoff', label: 'Hand to the team', short: 'Handoff', icon: 'users', tone: 'rose', hint: 'Stop the automation and open the conversation for a person.' },
  { type: 'start_flow', label: 'Start another flow', short: 'Another flow', icon: 'workflow', tone: 'sky', hint: 'Jump into a different flow.' },
  { type: 'end', label: 'End the flow', short: 'End', icon: 'flag', tone: 'slate', hint: 'Nothing more happens.' },
];
export const TYPE = Object.fromEntries(TYPES.map((t) => [t.type, t]));
export const typeInfo = (type) => TYPE[type] || { type, label: type, short: type, icon: 'circle-help', tone: 'slate', hint: '' };

export const VALIDATE = [
  { value: 'text', label: 'Any text' },
  { value: 'email', label: 'An email address' },
  { value: 'phone', label: 'A phone number' },
  { value: 'zip', label: 'A ZIP code' },
  { value: 'number', label: 'A number' },
  { value: 'date', label: 'A date' },
  { value: 'yes_no', label: 'Yes or no' },
];
export const BUILTIN_FIELDS = [
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'zip', label: 'ZIP code' },
  { value: 'name', label: 'Name' },
];

export const ACTIONS = [
  { kind: 'add_tag', label: 'Add a tag' },
  { kind: 'remove_tag', label: 'Remove a tag' },
  { kind: 'set_field', label: 'Save a field' },
  { kind: 'notify_team', label: 'Tell the team' },
  { kind: 'assign', label: 'Assign to a teammate' },
  { kind: 'open_conversation', label: 'Open the conversation' },
  { kind: 'close_conversation', label: 'Close the conversation' },
  { kind: 'subscribe', label: 'Add to a sequence' },
  { kind: 'unsubscribe', label: 'Take out of a sequence' },
  { kind: 'create_task', label: 'Create a task' },
  { kind: 'webhook', label: 'Tell another app (webhook)' },
  { kind: 'goal', label: 'Count a goal' },
  { kind: 'opt_out', label: 'Opt them out' },
];
export const ACTION = Object.fromEntries(ACTIONS.map((a) => [a.kind, a]));

export const TRIGGERS = [
  { kind: 'comment', label: 'Comment on a post', icon: 'message-circle', hint: 'Someone comments a word on your post and gets a DM.' },
  { kind: 'keyword', label: 'Keyword in a DM', icon: 'at-sign', hint: 'Someone sends you a message with a word.' },
  { kind: 'story_reply', label: 'Reply to a story', icon: 'image', hint: 'Someone replies to one of your stories.' },
  { kind: 'story_mention', label: 'Story mention', icon: 'at-sign', hint: 'Someone mentions you in their story.' },
  { kind: 'live_comment', label: 'Comment on a live video', icon: 'play', hint: 'Someone comments during a live video.' },
  { kind: 'ref_link', label: 'Link or QR code', icon: 'qr-code', hint: 'Someone opens your m.me or ig.me link or scans a QR code.' },
  { kind: 'welcome', label: 'First message', icon: 'smile', hint: 'Someone new messages you for the first time.' },
  { kind: 'default_reply', label: 'Default reply', icon: 'message-circle', hint: 'Any message that nothing else answered.' },
  { kind: 'ice_breaker', label: 'Starter question', icon: 'circle-help', hint: 'A question people can tap when they open a chat.' },
  { kind: 'menu', label: 'Menu item', icon: 'list-checks', hint: 'An item in the chat menu.' },
];
export const TRIGGER = Object.fromEntries(TRIGGERS.map((t) => [t.kind, t]));

const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ---- ids ----

let seq = 0;
export function newId(prefix = 'n', taken = new Set()) {
  for (;;) {
    seq += 1;
    const id = `${prefix}${Date.now().toString(36).slice(-4)}${seq.toString(36)}`;
    if (!taken.has(id)) return id;
  }
}
const shortId = (p) => `${p}${Math.random().toString(36).slice(2, 7)}`;

// ---- defaults for a new step ----

export function defaultData(type, ctx = {}) {
  switch (type) {
    case 'message': return { parts: [{ kind: 'text', text: '' }], buttons: [], quick_replies: [], next: null };
    case 'ask': return { prompt: 'What is your email address?', save_to: 'email', validate: 'email', retry_text: 'That does not look like an email address. Could you try again?', max_tries: 2, suggestions: [], next: null, fail_next: null };
    case 'condition': return { rules: { mode: 'all', rules: [{ field: 'tag', op: 'has', value: '' }] }, then: null, else: null };
    case 'split': return { branches: [{ id: shortId('b'), label: 'A', weight: 50, next: null }, { id: shortId('b'), label: 'B', weight: 50, next: null }] };
    case 'delay': return { seconds: 3600, next: null };
    case 'action': return { actions: [{ kind: 'add_tag', tag: '' }], next: null };
    case 'ai': return { instructions: 'Answer questions about the campaign using our approved answers. Keep it short and friendly.', use_answers: true, max_turns: 3, next: null, handoff_next: null };
    case 'follow_gate': return { prompt: 'Follow us first and then tap the button below.', button_title: 'I followed', not_yet_text: 'It does not look like you follow us yet. Follow and tap again.', next: null, else_next: null };
    case 'comment_reply': return { variants: ['Sent you a DM!', 'Check your messages!', 'Just messaged you!'], next: null };
    case 'handoff': return { message: 'Thanks! Someone from the team will reply here soon.', note: '', assign_to: null };
    case 'start_flow': return { flow_id: ctx.flowId || '' };
    case 'end': return {};
    default: return {};
  }
}

export function newNode(type, x, y, taken, ctx) {
  return { id: newId('n', taken), type, x: Math.round(x), y: Math.round(y), title: '', data: defaultData(type, ctx) };
}

// ---- outlets: where a step can go next ----

const waitsForTap = (d) => (d.buttons || []).some((b) => (b.action || 'next') === 'next') || (d.quick_replies || []).length > 0;

/**
 * The outlets of a node, in the order they are drawn: { key, label, target, kind } plus `set(data, target)` which
 * returns new data with that connection changed. `kind` is used for the row's look (button, quick, yes, no, branch).
 */
export function outlets(node) {
  const d = node.data || {};
  const out = [];
  const simple = (key, field, label, kind) => out.push({ key, label, kind, target: d[field] || null, set: (data, t) => ({ ...data, [field]: t }) });
  switch (node.type) {
    case 'message': {
      (d.buttons || []).forEach((b) => {
        if ((b.action || 'next') !== 'next') return;
        out.push({ key: `button:${b.id}`, stat: b.id, label: b.title || 'Button', kind: 'button', target: b.next || null,
          set: (data, t) => ({ ...data, buttons: (data.buttons || []).map((x) => (x.id === b.id ? { ...x, next: t } : x)) }) });
      });
      (d.quick_replies || []).forEach((q) => {
        out.push({ key: `quick_reply:${q.id}`, stat: q.id, label: q.title || 'Quick reply', kind: 'quick', target: q.next || null,
          set: (data, t) => ({ ...data, quick_replies: (data.quick_replies || []).map((x) => (x.id === q.id ? { ...x, next: t } : x)) }) });
      });
      const tap = waitsForTap(d);
      if (!tap) simple('next', 'next', 'Next', 'next');
      else {
        if (d.wait_minutes || d.next) simple('next', 'next', d.wait_minutes ? `No tap after ${waitWords(d.wait_minutes)}` : 'If nothing is tapped', 'other');
        simple('other_reply', 'other_reply_next', 'If they type instead', 'other');
      }
      break;
    }
    case 'ask':
      simple('next', 'next', 'Answered', 'yes');
      simple('fail', 'fail_next', 'Could not answer', 'no');
      if (d.wait_minutes || d.timeout_next) simple('timeout', 'timeout_next', d.wait_minutes ? `No answer after ${waitWords(d.wait_minutes)}` : 'No answer', 'other');
      break;
    case 'condition':
      simple('then', 'then', 'Yes', 'yes');
      simple('else', 'else', 'No', 'no');
      break;
    case 'split':
      (d.branches || []).forEach((b) => {
        out.push({ key: `branch:${b.id}`, stat: b.id, label: `${b.label || 'Path'} (${Math.round(Number(b.weight) || 0)}%)`, kind: 'branch', target: b.next || null,
          set: (data, t) => ({ ...data, branches: (data.branches || []).map((x) => (x.id === b.id ? { ...x, next: t } : x)) }) });
      });
      break;
    case 'delay': case 'action': case 'comment_reply':
      simple('next', 'next', 'Then', 'next');
      break;
    case 'ai':
      simple('next', 'next', 'After the chat', 'yes');
      simple('handoff', 'handoff_next', 'Needs a person', 'no');
      break;
    case 'follow_gate':
      simple('next', 'next', 'They follow', 'yes');
      simple('else', 'else_next', 'They do not follow', 'no');
      break;
    default: break;
  }
  return out;
}

/** Every connection in the graph: { from, key, to }. */
export function edges(graph) {
  const ids = new Set(graph.nodes.map((n) => n.id));
  const out = [];
  for (const n of graph.nodes) for (const o of outlets(n)) if (o.target && ids.has(o.target)) out.push({ from: n.id, key: o.key, to: o.target, kind: o.kind });
  return out;
}

/** Sets one outlet's target, returning a new node. */
export function connect(node, key, target) {
  const o = outlets(node).find((x) => x.key === key);
  if (!o) return node;
  return { ...node, data: o.set(node.data || {}, target || null) };
}

/** Removes every connection pointing at any of `ids` (used when steps are deleted). */
export function unlinkTo(node, ids) {
  let n = node;
  for (const o of outlets(node)) if (o.target && ids.has(o.target)) n = connect(n, o.key, null);
  return n;
}

// ---- words ----

export function waitWords(minutes) {
  const m = Number(minutes) || 0;
  if (m >= 1440 && m % 1440 === 0) return plural(m / 1440, 'day');
  if (m >= 60 && m % 60 === 0) return plural(m / 60, 'hour');
  return plural(m, 'minute');
}
export function secondsWords(s) {
  const n = Number(s) || 0;
  if (n >= 86400 && n % 86400 === 0) return plural(n / 86400, 'day');
  if (n >= 3600 && n % 3600 === 0) return plural(n / 3600, 'hour');
  if (n >= 60 && n % 60 === 0) return plural(n / 60, 'minute');
  return plural(n, 'second');
}
function plural(n, w) { return `${n} ${w}${n === 1 ? '' : 's'}`; }

export function timeWords(hhmm) {
  const [h, m] = String(hhmm || '09:00').split(':').map((x) => parseInt(x, 10) || 0);
  const hr = ((h + 11) % 12) + 1;
  return `${hr}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}
export function daysWords(days) {
  const d = [...new Set((days || []).map(Number))].sort();
  if (!d.length || d.length === 7) return 'any day';
  if (d.join() === '1,2,3,4,5') return 'weekdays';
  if (d.join() === '0,6') return 'weekends';
  return d.map((x) => WEEK[x] || '').filter(Boolean).join(', ');
}
export function delayWords(d) {
  if (d && d.until && d.until.time) return `Wait until ${timeWords(d.until.time)} on ${daysWords(d.until.days)}`;
  return `Wait ${secondsWords(d && d.seconds != null ? d.seconds : 0)}`;
}

const FIELD_NAMES = {
  tag: 'tag', channel: 'channel', status: 'conversation status', opted_out: 'opted out', is_follower: 'follows us',
  has_email: 'has an email', has_phone: 'has a phone number', is_donor: 'has given', donated_cents: 'has given in total',
  last_inbound_days: 'last wrote (days ago)', can_message_now: 'can be messaged now', first_seen_days: 'first seen (days ago)',
  source: 'came from', assigned_to: 'is assigned to', zip: 'ZIP code',
};
export const RULE_FIELDS = [
  { value: 'tag', label: 'Tag', kind: 'tag' },
  { value: 'is_follower', label: 'Follows us', kind: 'bool' },
  { value: 'is_donor', label: 'Has given money', kind: 'bool' },
  { value: 'donated_cents', label: 'Total given', kind: 'money' },
  { value: 'has_email', label: 'Has an email', kind: 'bool' },
  { value: 'has_phone', label: 'Has a phone number', kind: 'bool' },
  { value: 'zip', label: 'ZIP code', kind: 'text' },
  { value: 'source', label: 'Came from', kind: 'text' },
  { value: 'channel', label: 'Channel', kind: 'channel' },
  { value: 'last_inbound_days', label: 'Days since they last wrote', kind: 'number' },
  { value: 'first_seen_days', label: 'Days since we first heard from them', kind: 'number' },
  { value: 'can_message_now', label: 'Can be messaged now', kind: 'bool' },
];
export const OPS = {
  tag: [{ value: 'has', label: 'has' }, { value: 'has_not', label: 'does not have' }],
  bool: [{ value: 'is', label: 'is' }],
  money: [{ value: 'gte', label: 'at least' }, { value: 'gt', label: 'more than' }, { value: 'lt', label: 'less than' }],
  number: [{ value: 'lte', label: 'at most' }, { value: 'gte', label: 'at least' }, { value: 'lt', label: 'less than' }, { value: 'gt', label: 'more than' }],
  text: [{ value: 'is', label: 'is' }, { value: 'is_not', label: 'is not' }, { value: 'contains', label: 'contains' }, { value: 'is_set', label: 'is filled in' }, { value: 'is_not_set', label: 'is empty' }],
  channel: [{ value: 'is', label: 'is' }, { value: 'is_not', label: 'is not' }],
};
const OP_WORDS = { is: 'is', is_not: 'is not', has: 'has', has_not: 'does not have', contains: 'contains', gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most', is_set: 'is filled in', is_not_set: 'is empty' };

export function ruleKind(field) {
  if (field && field.startsWith('field.')) return 'text';
  if (field && field.startsWith('var.')) return 'text';
  const f = RULE_FIELDS.find((x) => x.value === field);
  return f ? f.kind : 'text';
}

// How a rule reads after "If": each one carries its own subject so the sentence stays grammatical
// ("If they have the tag", "If their ZIP code is"), not "If they has".
const THEIR = {
  channel: 'their channel', status: 'the conversation status', donated_cents: 'their total given', zip: 'their ZIP code',
  source: 'where they came from', assigned_to: 'the person they are assigned to', last_inbound_days: 'the days since they last wrote',
  first_seen_days: 'the days since we first heard from them',
};
const BOOL_WORDS = {
  is_follower: ['they follow us', 'they do not follow us'],
  is_donor: ['they have given money', 'they have not given money'],
  opted_out: ['they opted out', 'they have not opted out'],
  has_email: ['they have an email', 'they do not have an email'],
  has_phone: ['they have a phone number', 'they do not have a phone number'],
  can_message_now: ['we can message them now', 'we cannot message them now'],
};

export function ruleWords(r, lookups) {
  if (!r || !r.field) return 'a rule with nothing picked';
  const v = r.value;
  if (r.field === 'tag') return `they ${r.op === 'has_not' ? 'do not have' : 'have'} the tag ${v ? `"${v}"` : '(none picked)'}`;
  const k = ruleKind(r.field);
  if (k === 'bool') {
    const yes = v === true || v === 'true' || v === 1;
    const words = BOOL_WORDS[r.field];
    if (words) return words[yes ? 0 : 1];
    const base = FIELD_NAMES[r.field] || r.field;
    return yes ? `they ${base}` : `not: ${base}`;
  }
  let name = THEIR[r.field] || FIELD_NAMES[r.field] || r.field;
  if (r.field.startsWith('field.')) {
    const key = r.field.slice(6);
    const f = lookups && (lookups.fields || []).find((x) => x.key === key);
    name = `their ${f ? f.label : key.replace(/_/g, ' ')}`;
  } else if (r.field.startsWith('var.')) name = `the saved answer "${r.field.slice(4).replace(/_/g, ' ')}"`;
  if (r.op === 'is_set' || r.op === 'is_not_set') return `${name} ${OP_WORDS[r.op]}`;
  let val = v;
  if (k === 'money') val = `$${Math.round((Number(v) || 0) / 100).toLocaleString('en-US')}`;
  if (k === 'channel') {
    const c = lookups && (lookups.channels || []).find((x) => x.id === v || x.kind === v);
    val = c ? c.name : v;
  }
  return `${name} ${OP_WORDS[r.op] || r.op} ${val === '' || val == null ? '(empty)' : `"${val}"`}`;
}

export function rulesWords(rs, lookups) {
  const list = (rs && rs.rules) || [];
  if (!list.length) return 'Everyone (no rules yet)';
  const join = rs.mode === 'any' ? ' or ' : ' and ';
  return `If ${list.map((r) => ruleWords(r, lookups)).join(join)}`;
}

export function actionWords(a, lookups) {
  const person = (id) => { const u = lookups && (lookups.teammates || []).find((x) => x.id === id); return u ? u.name : 'a teammate'; };
  const seqName = (id) => { const s = lookups && (lookups.sequences || []).find((x) => x.id === id); return s ? `"${s.name}"` : 'a sequence'; };
  switch (a.kind) {
    case 'add_tag': return `Add the tag ${a.tag ? `"${a.tag}"` : '(none picked)'}`;
    case 'remove_tag': return `Remove the tag ${a.tag ? `"${a.tag}"` : '(none picked)'}`;
    case 'set_field': return `Save ${a.key ? `"${a.value ?? ''}" to ${a.key.replace(/_/g, ' ')}` : 'a field (none picked)'}`;
    case 'notify_team': return 'Tell the team';
    case 'assign': return `Assign to ${person(a.user_id)}`;
    case 'open_conversation': return 'Open the conversation';
    case 'close_conversation': return 'Close the conversation';
    case 'subscribe': return `Add to ${seqName(a.sequence_id)}`;
    case 'unsubscribe': return `Take out of ${seqName(a.sequence_id)}`;
    case 'create_task': return `Create a task${a.title ? `: ${a.title}` : ''}`;
    case 'webhook': return 'Tell another app';
    case 'goal': return `Count the goal ${a.name ? `"${a.name}"` : ''}`.trim();
    case 'opt_out': return 'Opt them out of messages';
    default: return a.kind || 'Do something';
  }
}

/** The first line of text a step shows, for search and the phone list. */
export function summary(node, lookups) {
  const d = node.data || {};
  switch (node.type) {
    case 'message': {
      const t = (d.parts || []).find((p) => p.kind === 'text' && p.text);
      if (t) return t.text;
      if ((d.parts || []).some((p) => p.kind === 'card')) return 'A card';
      if ((d.parts || []).some((p) => p.kind === 'image')) return 'A picture';
      return 'Nothing written yet';
    }
    case 'ask': return d.prompt || 'No question yet';
    case 'condition': return rulesWords(d.rules, lookups);
    case 'split': return (d.branches || []).map((b) => `${b.label || 'Path'} ${Math.round(Number(b.weight) || 0)}%`).join(', ');
    case 'delay': return delayWords(d);
    case 'action': return (d.actions || []).map((a) => actionWords(a, lookups)).join(', ') || 'Nothing to do yet';
    case 'ai': return d.instructions || 'No instructions yet';
    case 'follow_gate': return d.prompt || 'Ask them to follow';
    case 'comment_reply': return (d.variants || [])[0] || 'No reply written yet';
    case 'handoff': return d.message || 'Hand the conversation to the team';
    case 'start_flow': {
      const f = lookups && (lookups.flows || []).find((x) => x.id === d.flow_id);
      return f ? `Start "${f.name}"` : 'Pick a flow to start';
    }
    case 'end': return 'Nothing more happens';
    default: return '';
  }
}

export const nodeTitle = (node) => (node.title && node.title.trim()) || typeInfo(node.type).short;

// ---- graph helpers ----

export function cloneGraph(g) { return JSON.parse(JSON.stringify(g)); }

/** The steps in the order a person would meet them (start first, breadth first), then anything unreachable. */
export function orderNodes(graph) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const seen = new Set();
  const out = [];
  const q = graph.start && byId.has(graph.start) ? [graph.start] : [];
  while (q.length) {
    const id = q.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    const n = byId.get(id);
    if (!n) continue;
    out.push(n);
    for (const o of outlets(n)) if (o.target && !seen.has(o.target)) q.push(o.target);
  }
  const rest = graph.nodes.filter((n) => !seen.has(n.id)).sort((a, b) => a.y - b.y || a.x - b.x);
  return { reachable: out, unreachable: rest };
}

/** Copies nodes with new ids; connections inside the copy are kept, the rest are cleared. */
export function copyNodes(nodes, taken, dx = 40, dy = 40) {
  const map = new Map();
  const all = new Set(taken);
  for (const n of nodes) { const id = newId('n', all); all.add(id); map.set(n.id, id); }
  const fresh = (id) => (id && map.has(id) ? map.get(id) : null);
  return nodes.map((n) => {
    const copy = cloneGraph(n);
    copy.id = map.get(n.id);
    copy.x = Math.round(n.x + dx); copy.y = Math.round(n.y + dy);
    let c = copy;
    for (const o of outlets(copy)) c = connect(c, o.key, fresh(o.target));
    // New ids for buttons, quick replies and branches so taps never clash with the original.
    if (c.type === 'message') {
      c = connectFix(c);
    } else if (c.type === 'split') {
      c.data.branches = (c.data.branches || []).map((b) => ({ ...b, id: shortId('b') }));
    }
    return c;
  });
}
function connectFix(n) {
  const d = n.data || {};
  return { ...n, data: { ...d, buttons: (d.buttons || []).map((b) => ({ ...b, id: shortId('b') })), quick_replies: (d.quick_replies || []).map((q) => ({ ...q, id: shortId('q') })) } };
}

export { shortId };

/** Text length limit for a message's text part, which is shorter with buttons. */
export function textLimit(data) {
  return (data.buttons || []).length ? TEXT_MAX_WITH_BUTTONS : TEXT_MAX;
}

/** Problems grouped by node id. */
export function problemsByNode(problems) {
  const m = new Map();
  for (const p of (problems && problems.problems) || []) {
    const k = p.node_id || '';
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(p);
  }
  return m;
}

export const MERGE_SAMPLE = {
  first_name: 'Sam', name: 'Sam Rivera', username: 'sam.rivera.sample',
};

/** Fills merge tags for the preview with made-up sample values. */
export function previewText(text, lookups) {
  const camp = (lookups && lookups.campaign) || {};
  return String(text || '').replace(/\{\{\s*([a-z0-9_.]+)\s*\}\}/gi, (_, k) => {
    if (k === 'first_name') return MERGE_SAMPLE.first_name;
    if (k === 'name') return MERGE_SAMPLE.name;
    if (k === 'username') return MERGE_SAMPLE.username;
    if (k === 'candidate') return camp.candidate || 'the candidate';
    if (k === 'campaign') return camp.name || 'the campaign';
    if (k.startsWith('field.')) return `[${k.slice(6).replace(/_/g, ' ')}]`;
    if (k.startsWith('var.')) return `[${k.slice(4).replace(/_/g, ' ')}]`;
    return '';
  });
}
