// The single list of areas, tabs and routes, as data. The shell draws navigation from AREAS, main.js uses
// resolve(path) to pick the page, Settings, Connections draws CONNECTIONS, and the phone tab bar uses PHONE_TABS.
//
// Each route: { path, file, perm, simple, full }. `perm` is a snake_case permission from ARCHITECTURE.md (null = anyone
// signed in); `simple` = shown in the candidate's simple view; `full` = full screen (no tabs under the title).
// A tab's `routes` are its own page first, then its detail pages (which keep the tab highlighted).

import { matchPath } from '/js/lib/router.js';

const P = (area, name) => `/js/pages/${area}/${name}.js`;
const tab = (id, label, path, file, perm, extra = {}) => ({
  id, label, path, perm, simple: !!extra.simple,
  routes: [{ path, file, perm, simple: !!extra.simple, full: false }, ...(extra.details || []).map((d) => ({ perm, simple: !!extra.simple, full: false, ...d }))],
});

export const AREAS = [
  {
    id: 'home', label: 'Home', short: 'Home', href: '/', tone: 'sky', icon: 'house',
    // Follow-ups open from call time and from Home; in the full view they also have a tab under Fundraising.
    tabs: [tab('home', 'Home', '/', P('home', 'home'), null, { simple: true, details: [{ path: '/followups', file: P('followups', 'followups'), perm: 'use_call_time' }] })],
  },
  {
    id: 'analytics', label: 'Analytics', short: 'Analytics', href: '/analytics', tone: 'lavender', icon: 'chart-column',
    tabs: [tab('analytics', 'Analytics', '/analytics', P('analytics', 'analytics'), 'view_money')],
  },
  {
    // Everyone in one place (crates/outreach): donors, social media, imports and people typed in.
    id: 'people', label: 'People', short: 'People', href: '/people', tone: 'sky', icon: 'contact',
    tabs: [tab('people', 'People', '/people', P('people', 'people'), 'view_donors', { details: [{ path: '/people/:id', file: P('people', 'person') }] })],
  },
  {
    id: 'lists', label: 'Lists', short: 'Lists', href: '/lists', tone: 'butter', icon: 'list-checks',
    tabs: [tab('lists', 'Lists', '/lists', P('people', 'lists'), 'view_donors')],
  },
  {
    id: 'pathways', label: 'Pathways', short: 'Pathways', href: '/pathways', tone: 'lavender', icon: 'kanban',
    tabs: [tab('pathways', 'Pathways', '/pathways', P('people', 'pathways'), 'view_donors', { details: [{ path: '/pathways/:id', file: P('people', 'pathway') }] })],
  },
  {
    // Everything from outside: texts first, then Instagram and Facebook, then messages to a whole list.
    id: 'inbox', label: 'Inbox', short: 'Inbox', href: '/inbox/texts', tone: 'peach', icon: 'messages-square',
    tabs: [
      tab('texts', 'Texts', '/inbox/texts', P('outreach', 'texts'), 'view_inbox'),
      tab('inbox', 'Instagram and Facebook', '/inbox', P('inbox', 'inbox'), 'view_inbox', {
        details: [{ path: '/inbox/:contactId', file: P('inbox', 'conversation') }],
      }),
      tab('mass', 'Mass messages', '/outreach', P('outreach', 'blasts'), 'view_inbox', {
        details: [{ path: '/outreach/:id', file: P('outreach', 'blast') }],
      }),
    ],
  },
  {
    // Your own email, private to you (crates/mail). '/inbox/email' wins over ':contactId' because fixed segments sort first.
    id: 'emails', label: 'Emails', short: 'Emails', href: '/inbox/email', tone: 'sky', icon: 'mail',
    tabs: [tab('email', 'Emails', '/inbox/email', P('mail', 'inbox'), 'use_team', { simple: true })],
  },
  {
    id: 'schedule', label: 'Calendar', short: 'Calendar', href: '/schedule', tone: 'rose', icon: 'calendar-days',
    tabs: [
      tab('calendar', 'Calendar', '/schedule', P('schedule', 'calendar'), null, { simple: true }),
      tab('requests', 'Requests', '/schedule/requests', P('schedule', 'requests'), null),
      tab('routines', 'Routines', '/schedule/routines', P('schedule', 'routines'), null),
      tab('automations', 'Automations', '/schedule/automations', P('schedule', 'automations'), 'edit_schedule'),
      // Not a place of its own in the simple view (seven at most): Calendar's Today has "Today's day sheet".
      tab('day', 'Day sheet', '/schedule/day', P('schedule', 'day'), null),
    ],
  },
  {
    id: 'fundraising', label: 'Fundraising', short: 'Fundraising', href: '/fundraising', tone: 'mint', icon: 'hand-coins',
    tabs: [
      tab('overview', 'Overview', '/fundraising', P('fundraising', 'overview'), 'view_money'),
      tab('refcodes', 'Link tags', '/fundraising/refcodes', P('fundraising', 'refcodes'), 'view_money'),
      tab('donors', 'Donors', '/fundraising/donors', P('fundraising', 'donors'), 'view_donors', {
        details: [{ path: '/fundraising/donors/:id', file: P('fundraising', 'donor') }],
      }),
      tab('recurring', 'Recurring', '/fundraising/recurring', P('fundraising', 'recurring'), 'view_donors'),
      tab('forms', 'Forms and tests', '/fundraising/forms', P('fundraising', 'forms'), 'view_money'),
      tab('map', 'Map', '/fundraising/map', P('fundraising', 'map'), 'view_money'),
      // Not in the simple view: there, Call time is the button under Home that opens ActBlue, so calls are logged in one place.
      tab('calltime', 'Call time', '/fundraising/calltime', P('fundraising', 'calltime'), 'use_call_time', {
        details: [{ path: '/fundraising/calltime/:id', file: P('fundraising', 'calltime-detail') }],
      }),
      tab('followups', 'Follow-ups', '/fundraising/followups', P('followups', 'followups'), 'use_call_time'),
      tab('data', 'ActBlue data', '/fundraising/data', P('fundraising', 'data'), 'edit_fundraising'),
      tab('field', 'Field and imports', '/fundraising/field', P('imports', 'field'), 'view_money'),
    ],
  },
  {
    // Field: the voter file, target lists, walk lists and door knocking on phones. Viewers see the dashboard's totals.
    id: 'field', label: 'Field', short: 'Field', href: '/field', tone: 'sand', icon: 'door-open',
    tabs: [
      // Not in the candidate's simple view (seven places at most): the morning brief carries the door counts.
      tab('dashboard', 'Dashboard', '/field', P('field', 'dashboard'), null),
      tab('mine', 'My lists', '/field/mine', P('field', 'mine'), 'use_team', {
        details: [{ path: '/field/canvass/:id', file: P('field', 'canvass'), full: true }],
      }),
      tab('lists', 'Walk lists', '/field/lists', P('field', 'lists'), 'edit_fundraising', {
        details: [{ path: '/field/lists/:id', file: P('field', 'list') }],
      }),
      tab('universe', 'Target lists', '/field/universe', P('field', 'universe'), 'edit_fundraising'),
      tab('voters', 'Voter file', '/field/voters', P('field', 'voters'), 'edit_fundraising', {
        details: [{ path: '/field/voters/:id', file: P('field', 'voter') }],
      }),
    ],
  },
  {
    id: 'finance', label: 'Finance', short: 'Finance', href: '/finance', tone: 'sage', icon: 'landmark',
    tabs: [
      tab('overview', 'Overview', '/finance', P('finance', 'overview'), 'view_money'),
      tab('ledger', 'Money in and out', '/finance/ledger', P('finance', 'ledger'), 'view_money'),
      tab('budget', 'Budget', '/finance/budget', P('finance', 'budget'), 'view_money'),
      tab('reports', 'Reports', '/finance/reports', P('finance', 'reports'), 'view_money'),
      tab('limits', 'Limits and rules', '/finance/limits', P('finance', 'limits'), 'view_money'),
      tab('compliance', 'Compliance', '/finance/compliance', P('finance', 'compliance'), 'view_money'),
      tab('forecast', 'Forecast', '/finance/forecast', P('finance', 'forecast'), 'view_money'),
    ],
  },
  {
    id: 'automations', label: 'Automations', short: 'Automations', href: '/automations', tone: 'lavender', icon: 'workflow',
    tabs: [
      tab('flows', 'Flows', '/automations', P('automations', 'flows'), 'view_inbox', {
        details: [{ path: '/automations/flows/:id', file: P('automations', 'flow-builder'), full: true }],
      }),
      tab('growth', 'Growth tools', '/automations/growth', P('automations', 'growth'), 'view_inbox'),
      tab('broadcasts', 'Broadcasts', '/automations/broadcasts', P('automations', 'broadcasts'), 'view_inbox', {
        details: [{ path: '/automations/broadcasts/:id', file: P('automations', 'broadcast') }],
      }),
      tab('sequences', 'Sequences', '/automations/sequences', P('automations', 'sequences'), 'view_inbox'),
      tab('people', 'Followers', '/automations/people', P('automations', 'people'), 'view_inbox', {
        details: [{ path: '/automations/people/:id', file: P('automations', 'person') }],
      }),
      tab('insights', 'Insights', '/automations/insights', P('automations', 'insights'), 'view_inbox'),
      tab('answers', 'AI and answers', '/automations/answers', P('automations', 'answers'), 'view_inbox'),
    ],
  },
  {
    id: 'team', label: 'Team', short: 'Team', href: '/team', tone: 'butter', icon: 'users',
    tabs: [
      tab('chat', 'Chat', '/team', P('team', 'chat'), 'use_team', { simple: true }),
      tab('tasks', 'Tasks', '/team/tasks', P('team', 'tasks'), 'use_team'),
      // Notes are open to everyone signed in (a viewer reads the notes shared with them), so a viewer's Team area is
      // just Notes and Stickies.
      tab('notes', 'Notes', '/team/notes', P('team', 'notes'), null, { simple: true }),
      tab('stickies', 'Stickies', '/team/stickies', P('team', 'stickies'), null),
      tab('approvals', 'Approvals', '/team/approvals', P('team', 'approvals'), 'use_team', { simple: true }),
      tab('activity', 'Activity', '/team/activity', P('team', 'activity'), 'use_team'),
    ],
  },
  {
    id: 'settings', label: 'Settings', short: 'Settings', href: '/settings', tone: 'slate', icon: 'settings',
    tabs: [
      tab('campaign', 'Campaign', '/settings', P('settings', 'campaign'), 'manage_settings'),
      tab('people', 'Team members', '/settings/people', P('settings', 'people'), 'manage_people'),
      tab('connections', 'Connections', '/settings/connections', P('settings', 'connections'), 'manage_connections', {
        details: [{ path: '/settings/connections/:id', file: P('settings', 'connection') }],
      }),
      tab('appearance', 'Appearance', '/settings/appearance', P('settings', 'appearance'), null),
      tab('data', 'Data', '/settings/data', P('settings', 'data'), 'manage_settings'),
    ],
  },
];

/** Pages outside the shell (no navigation around them). `public` = reachable without signing in. */
export const STANDALONE = [
  { id: 'login', path: '/login', file: P('auth', 'login'), perm: null, public: true },
  { id: 'setup', path: '/setup', file: P('auth', 'setup'), perm: null, public: true },
  { id: 'invite', path: '/invite/:token', file: P('auth', 'invite'), perm: null, public: true },
  { id: 'welcome', path: '/welcome', file: P('welcome', 'welcome'), perm: null, public: false },
  { id: 'simulator', path: '/simulator', file: P('simulator', 'simulator'), perm: null, public: false },
  // A share link for an outside volunteer: one walk list, no account (the token is the key).
  { id: 'walk', path: '/walk/:token', file: P('field', 'walk'), perm: null, public: true },
];

/** The connection cards on Settings, Connections. */
export const CONNECTIONS = [
  { id: 'actblue', label: 'ActBlue', tone: 'mint', icon: 'hand-coins', file: '/js/pages/settings/connections/actblue.js' },
  { id: 'meta', label: 'Instagram and Facebook', tone: 'peach', icon: 'instagram', file: '/js/pages/settings/connections/meta.js' },
  { id: 'google', label: 'Google Calendar', tone: 'rose', icon: 'calendar-days', file: '/js/pages/settings/connections/google.js' },
  { id: 'ai', label: 'Claude', tone: 'lavender', icon: 'bot', file: '/js/pages/settings/connections/ai.js' },
  { id: 'imports', label: 'Import files', tone: 'sky', icon: 'file-up', file: '/js/pages/imports/conn-imports.js' },
  { id: 'van', label: 'VAN (official connection)', tone: 'butter', icon: 'key-round', file: '/js/pages/imports/conn-van.js' },
  { id: 'signin', label: 'Sign-in and sync', tone: 'slate', icon: 'log-in', file: '/js/pages/imports/conn-signin.js' },
  { id: 'slack', label: 'Slack', tone: 'butter', icon: 'hash', file: '/js/pages/settings/connections/slack.js' },
  { id: 'email', label: 'Email', tone: 'peach', icon: 'mail', file: '/js/pages/mail/conn-email.js' },
];

/** The phone tab bar, in order. "More" opens the rest of the areas. */
export const PHONE_TABS = [
  { id: 'home', label: 'Home', href: '/', icon: 'house', tone: 'sky', area: 'home' },
  { id: 'fundraising', label: 'Fundraising', href: '/fundraising', icon: 'hand-coins', tone: 'mint', area: 'fundraising' },
  { id: 'inbox', label: 'Inbox', href: '/inbox/texts', icon: 'messages-square', tone: 'peach', area: 'inbox' },
  { id: 'schedule', label: 'Calendar', href: '/schedule', icon: 'calendar-days', tone: 'rose', area: 'schedule' },
  { id: 'more', label: 'More', href: null, icon: 'ellipsis', tone: 'slate', area: null },
];

// Every route, most specific first (fixed segments beat ":param" segments), for resolve().
const ALL = [];
for (const area of AREAS) for (const t of area.tabs) for (const r of t.routes) ALL.push({ ...r, area, tab: t });
for (const s of STANDALONE) ALL.push({ ...s, standalone: true, area: null, tab: null });
const score = (p) => p.split('/').filter(Boolean).map((s) => (s.startsWith(':') ? 1 : 2));
ALL.sort((a, b) => {
  const x = score(a.path); const y = score(b.path);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
  return 0;
});
export const ROUTES = ALL.map((r) => ({ path: r.path, file: r.file, perm: r.perm, simple: !!r.simple, full: !!r.full, standalone: !!r.standalone }));

const modules = new Map();
function loader(file) {
  return (bust) => {
    if (bust) modules.delete(file);
    if (!modules.has(file)) {
      const p = import(bust ? `${file}?retry=${Date.now()}` : file);
      p.catch(() => modules.delete(file));
      modules.set(file, p);
    }
    return modules.get(file);
  };
}

/**
 * resolve('/fundraising/donors/don_1') gives { area, tab, route, params, load, perm, standalone, public, full, simple }
 * where `load()` imports the page module (load(true) imports it again after a failure). Unknown paths give null.
 */
export function resolve(path) {
  const clean = String(path || '/').split(/[?#]/)[0];
  for (const r of ALL) {
    const params = matchPath(r.path, clean);
    if (params) {
      return {
        area: r.area, tab: r.tab, route: r.path, file: r.file, params, perm: r.perm || null, simple: !!r.simple, full: !!r.full,
        standalone: !!r.standalone, public: !!r.public, id: r.id || (r.tab && r.tab.id), load: loader(r.file),
      };
    }
  }
  return null;
}

/** Can a person with `can(perm)` open this resolved route? */
export function allowed(resolved, can) {
  return !!resolved && (!resolved.perm || can(resolved.perm));
}

/**
 * The areas and tabs this person may see, in order. In the simple view only the simple tabs stay.
 * Each area keeps its fields; `href` points at its first visible tab.
 */
export function visibleAreas(can, simple = false) {
  const out = [];
  for (const a of AREAS) {
    const tabs = a.tabs.filter((t) => (!t.perm || can(t.perm)) && (!simple || t.simple));
    if (!tabs.length) continue;
    out.push({ ...a, href: tabs[0].path, tabs });
  }
  return out;
}

/** The phone tab bar for this person (tabs whose area they cannot see are left out; "More" stays when anything is left). */
export function phoneTabs(can, simple = false) {
  const vis = visibleAreas(can, simple);
  const byId = new Map(vis.map((a) => [a.id, a]));
  const main = PHONE_TABS.filter((t) => t.area && byId.has(t.area)).map((t) => ({ ...t, href: byId.get(t.area).href }));
  const rest = vis.filter((a) => !main.some((t) => t.area === a.id));
  return rest.length ? [...main, { ...PHONE_TABS[PHONE_TABS.length - 1], areas: rest }] : main;
}
