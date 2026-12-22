// Field, My lists (/field/mine): the walk lists given to me, as big cards for the phone. Someone who runs the field
// program and has none of their own sees the open lists instead, to walk one themselves.

import { html } from '../../lib/html.js';
import { Page, Card, Button, Badge, EmptyState, Skeleton, Progress, Callout } from '../../ui/index.js';
import { useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { date, num, plural } from '../../lib/format.js';

function Cards({ lists }) {
  return html`<div class="fld-cards">${lists.map((l) => html`<${Card} key=${l.id} href=${`/field/canvass/${l.id}`} title=${l.name}
    subtitle=${`${plural(l.doors, 'door')}${l.due_date ? `, due ${date(l.due_date)}` : ''}${l.assignee_name ? `. ${l.assignee_name}` : ''}`}>
    <${Progress} value=${l.knocked} max=${l.doors} label="Doors done" />
    <p class="fld-muted fld-small">${num(l.knocked)} done, ${num(l.talked)} talked to</p>
    ${l.status !== 'open' && html`<${Badge} tone="slate">${l.status}<//>`}
  <//>`)}</div>`;
}

export default function MyLists() {
  useCss('/css/pages/field.css');
  const s = useSession();
  const manage = s.can('edit_fundraising');
  const r = useApi('/api/field/mine', { live: ['field.*'] });
  const lists = (r.data && r.data.lists) || [];
  const all = useApi('/api/field/lists', { params: { status: 'open' }, live: ['field.*'], skip: !manage || !r.data || lists.length > 0 });
  const open = (all.data && all.data.lists) || [];
  let body;
  if (!r.data) body = html`<${Skeleton} lines=${4} />`;
  else if (lists.length) body = html`<${Cards} lists=${lists} />`;
  else if (manage && !all.data) body = html`<${Skeleton} lines=${4} />`;
  else if (manage && open.length) {
    body = html`<div class="fld-page">
      <${Callout} icon="info">None are given to you. Here are the open walk lists; open one to knock it yourself.<//>
      <${Cards} lists=${open} />
    </div>`;
  } else {
    body = html`<${EmptyState} icon="door-open" title="No walk lists for you yet"
      action=${manage && html`<${Button} href="/field/universe" icon="funnel">Make walk lists<//>`}>When someone gives you a list it shows here.<//>`;
  }
  return html`<${Page} title="My walk lists" subtitle="Open one on your phone to start knocking. It keeps working with no signal.">${body}<//>`;
}
