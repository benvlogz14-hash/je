// Settings, Connections (/settings/connections): one card per outside service in the CONNECTIONS registry, each
// with where it stands right now and a link to its own page (/settings/connections/<id>), which connection.js loads.
// Owners and admins only (manage_connections).

import { html } from '/js/lib/html.js';
import { Page, Grid, Card, Badge, EmptyState, Skeleton } from '/js/ui/index.js';
import { useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { CONNECTIONS } from '/js/pages/registry.js';

const ABOUT = {
  actblue: 'Every gift, donor and monthly pledge, brought in from the campaign\'s ActBlue account.',
  meta: 'Instagram and Facebook messages and comments, answered from the Inbox and the automations.',
  google: 'The candidate\'s Google Calendar, kept in step with the Schedule both ways.',
  ai: 'Claude drafts replies from your approved answers and writes summaries, within a monthly budget.',
  imports: 'Exports from NGP, VAN, Switchboard and Scale to Win: door knocks, calls, texts and gifts on each person\'s timeline.',
  van: 'Optional: VAN\'s own connection, with a key from your VAN administrator. Read only.',
  signin: 'For a tool with no export: sign in once and Campaign HQ reads its table every day. Not for VAN or NGP.',
  email: 'Your own email, read only and private to you. Each person connects their own on Inbox, Email.',
};

// Where each connection stands, read from the module that owns it. Returns { tone, label } or null while loading.
const STATUS = {
  actblue: {
    path: '/api/actblue/connection',
    read: (d) => {
      const api = !!(d && d.api && d.api.connected);
      const hook = !!(d && d.webhook && d.webhook.configured);
      if (api && hook) return { tone: 'good', label: 'Connected both ways' };
      if (api || hook) return { tone: 'warn', label: 'Half connected' };
      return { tone: 'neutral', label: 'Not connected' };
    },
  },
  meta: {
    path: '/api/channels',
    read: (d) => {
      const list = Array.isArray(d) ? d : (d && (d.items || d.channels)) || [];
      const real = list.filter((c) => c.kind !== 'simulator' && (c.status || 'connected') === 'connected');
      if (real.length) return { tone: 'good', label: `${real.length} connected` };
      if (list.some((c) => c.kind === 'simulator')) return { tone: 'info', label: 'Phone simulator only' };
      return { tone: 'neutral', label: 'Not connected' };
    },
  },
  google: {
    path: '/api/schedule/google',
    read: (d) => {
      const s = d && (d.status || (d.connection && d.connection.status));
      if (s === 'needs_reconnect') return { tone: 'warn', label: 'Needs reconnecting' };
      if (s === 'connected' || (d && d.connected)) return { tone: 'good', label: 'Connected' };
      return { tone: 'neutral', label: 'Not connected' };
    },
  },
  imports: {
    path: '/api/imports/folder',
    read: (d) => (d && d.on ? { tone: 'good', label: 'Picking up exports' } : { tone: 'neutral', label: 'Drop files any time' }),
  },
  van: {
    path: '/api/imports/van',
    read: (d) => {
      if (!d || !d.has_key) return { tone: 'neutral', label: 'Not connected' };
      if (d.last_test && d.last_test.ok) return { tone: 'good', label: 'Connected' };
      return { tone: 'warn', label: d.last_test ? 'Needs a look' : 'Not tested' };
    },
  },
  signin: {
    path: '/api/imports/signin',
    read: (d) => {
      const items = (d && d.items) || [];
      if (!items.length) return { tone: 'neutral', label: 'No sources' };
      const bad = items.filter((x) => x.status !== 'ready').length;
      return bad ? { tone: 'warn', label: `${bad} need${bad === 1 ? 's' : ''} a look` } : { tone: 'good', label: `${items.length} ready` };
    },
  },
  email: {
    path: '/api/mail/account',
    read: (d) => {
      if (!d || !d.connected) return { tone: 'neutral', label: 'Not connected' };
      if (d.account && d.account.status === 'error') return { tone: 'warn', label: 'Needs a look' };
      return { tone: 'good', label: d.account && d.account.sample ? 'Sample mailbox' : 'Connected' };
    },
  },
  ai: {
    path: '/api/ai/status',
    read: (d) => {
      if (d && d.over_budget) return { tone: 'warn', label: 'Over this month\'s budget' };
      if (d && (d.connected || d.ready)) return { tone: 'good', label: 'Connected' };
      return { tone: 'neutral', label: 'Not connected' };
    },
  },
};

function StatusBadge({ id }) {
  const s = STATUS[id];
  const r = useApi(s ? s.path : null, { skip: !s, quiet: true });
  if (!s) return null;
  if (r.error) return html`<${Badge} tone="neutral">Open to check<//>`;
  if (!r.data) return html`<${Skeleton} w=${90} h=${22} />`;
  const st = s.read(r.data);
  return html`<${Badge} tone=${st.tone} dot>${st.label}<//>`;
}

export default function ConnectionsPage() {
  useCss('/css/pages/settings.css');
  const session = useSession();
  if (!session.can('manage_connections')) {
    return html`<${Page} title="Connections">
      <${EmptyState} icon="lock" title="Only an owner or admin can change connections">Ask one of them if something needs connecting.<//>
    <//>`;
  }
  return html`<${Page} title="Connections" subtitle="The outside services Campaign HQ works with. Open one to connect it or change it.">
    <${Grid} min=${300} gap=${4}>
      ${CONNECTIONS.map((c) => html`<${Card} key=${c.id} tone=${c.tone} icon=${c.icon} title=${c.label}
        href=${`/settings/connections/${c.id}`} footer=${html`<${StatusBadge} id=${c.id} />`}>
        <p>${ABOUT[c.id] || ''}</p>
      <//>`)}
    <//>
  <//>`;
}
