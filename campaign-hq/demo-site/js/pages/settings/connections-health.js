// The Home banner for owners and admins when a campaign connection needs attention (from GET
// /api/connections/health, which the daily check and each card feed). Links to the card on Settings, Connections.
// Shows nothing for anyone else, or when everything is fine.

import { html } from '../../lib/html.js';
import { Banner, Button } from '../../ui/index.js';
import { useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';

export function ConnectionsHealth() {
  useCss('/css/pages/connections.css');
  const session = useSession();
  const allowed = session.can('manage_connections');
  const r = useApi(allowed ? '/api/connections/health' : null, { skip: !allowed, quiet: true, live: ['connections.changed'] });
  const items = (r.data && r.data.items) || [];
  if (!allowed || !items.length) return null;
  const first = items[0];
  const title = items.length === 1 ? `${first.name} needs attention` : `${items.length} connections need attention`;
  return html`<${Banner} tone="warn" icon="plug-zap" class="conn-health" title=${title}
      action=${html`<${Button} size="sm" href=${`/settings/connections#conn-${first.id}`}>Open Connections<//>`}>
    ${items.length === 1
      ? `${first.summary}${first.sample ? ' (sample)' : ''}`
      : html`<ul>${items.map((it) => html`<li key=${it.id}>${it.name}: ${it.summary}${it.sample ? ' (sample)' : ''}</li>`)}</ul>`}
  <//>`;
}
