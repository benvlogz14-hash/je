// One person's timeline: every gift, promise, call, door knock, text, email, inbox message and note, newest first,
// each with where it came from ("From VAN export, Dec 21"). Used on a donor's page. Needs view_donors (the server
// refuses others). Every line is shown as text.

import { html, useState } from '../../lib/html.js';
import { Card, Timeline, Chip, Stack, Skeleton, EmptyState, Button } from '../../ui/index.js';
import { useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { date } from '../../lib/format.js';

const FILTERS = [
  { id: 'all', label: 'Everything' },
  { id: 'money', label: 'Gifts and promises', kinds: ['gift', 'donation', 'promise', 'pledge'] },
  { id: 'field', label: 'Doors and calls', kinds: ['door', 'call', 'other', 'list'] },
  { id: 'messages', label: 'Texts, emails and messages', kinds: ['text', 'email', 'dm'] },
  { id: 'notes', label: 'Notes', kinds: ['note'] },
];

export function PersonTimeline({ donorId, contactId, personId }) {
  useCss('/css/pages/imports.css');
  const [filter, setFilter] = useState('all');
  const [more, setMore] = useState(false);
  const params = { donor_id: donorId, contact_id: contactId, person_id: personId };
  const r = useApi('/api/imports/timeline', { params, live: ['imports.events.*', 'actblue.contributions.*', 'fundraising.*', 'inbox.*'] });
  if (r.error) return null;
  if (!r.data) return html`<${Card}><${Skeleton} lines=${5} /><//>`;
  const f = FILTERS.find((x) => x.id === filter);
  const all = (r.data.items || []).filter((i) => !f.kinds || f.kinds.includes(i.kind));
  const shown = more ? all : all.slice(0, 25);
  const items = shown.map((i, n) => ({
    id: n, icon: i.icon, tone: i.tone, title: i.title,
    body: html`${i.body && html`<span class="imp-tl__body">${i.body}</span>`}
      <span class="imp-tl__meta">${date(i.at)} · ${i.source}</span>`,
  }));
  return html`<${Card} class="imp-tl">
    <${Stack} row gap=${2} wrap class="imp-tl__filters">
      ${FILTERS.map((x) => html`<${Chip} key=${x.id} selected=${filter === x.id} onClick=${() => setFilter(x.id)}>${x.label}<//>`)}
    <//>
    ${items.length === 0
      ? html`<${EmptyState} icon="clock" title="Nothing here yet">Imports from VAN, NGP and texting tools add lines here.<//>`
      : html`<${Timeline} items=${items} />`}
    ${!more && all.length > 25 && html`<div class="imp-center"><${Button} variant="ghost" onClick=${() => setMore(true)}>Show all ${all.length}<//></div>`}
  <//>`;
}
