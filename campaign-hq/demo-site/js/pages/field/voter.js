// Field, one voter (/field/voters/:id): their registration, who else lives at the door, the elections they voted
// in, every door knock, what changed between voter file imports and, when they are also a donor or inbox contact,
// their whole timeline (gifts and knocks together). Team only.

import { html } from '../../lib/html.js';
import { Page, Card, Grid, Section, KeyValue, Badge, Button, Skeleton, EmptyState, List, ListRow, Timeline } from '../../ui/index.js';
import { useApi } from '../../lib/api.js';
import { useRoute } from '../../lib/router.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { date, money, num } from '../../lib/format.js';
import { PersonTimeline } from '../imports/timeline.js';
import { RESULT_TONE } from './shared.js';

const PARTY = { DEM: 'Democrat', UAF: 'Unaffiliated', REP: 'Republican', LIB: 'Libertarian', GRN: 'Green', OTH: 'Another party' };
const RESULT = { not_home: 'Not home', talked: 'Talked', refused: 'Refused', moved: 'Moved', inaccessible: 'Inaccessible', come_back: 'Come back later' };
const BACK = { href: '/field/voters', label: 'Voter file' };
const parse = (j) => { if (Array.isArray(j)) return j; try { return JSON.parse(j || '[]'); } catch { return []; } };

export default function Voter() {
  useCss('/css/pages/field.css');
  const { params } = useRoute();
  const s = useSession();
  const r = useApi(`/api/field/voters/${params.id}`, { live: ['field.*'] });
  if (r.error) return html`<${Page} title="Voter" back=${BACK}><${EmptyState} icon="user-round" title="We could not find that voter">${r.error.message}<//><//>`;
  if (!r.data) return html`<${Page} title="Voter" back=${BACK}><${Skeleton} lines=${8} /><//>`;
  const { voter: v, history, elections, knocks, changes, household, donor } = r.data;
  const name = [v.first_name, v.middle_name, v.last_name, v.suffix].filter(Boolean).join(' ') || 'Voter';
  const age = v.birth_year ? new Date().getFullYear() - v.birth_year : null;
  const voted = new Set(history.map((h) => h.date));
  return html`<${Page} title=${name} subtitle=${[v.address, v.city, v.zip].filter(Boolean).join(', ')} back=${BACK}>
    <div class="fld-page">
      ${v.removed_at && html`<p><${Badge} tone="slate">No longer on the voter list since the import on ${date(v.updated_at)}<//></p>`}
      <${Grid} cols=${2} min=${300}>
        <${Card} title="Registration">
          <${KeyValue} items=${[
            { label: 'Party', value: PARTY[v.party] || v.party }, { label: 'Age', value: age ? `${age} (born ${v.birth_year})` : null },
            { label: 'Voter ID', value: v.voter_id }, { label: 'Status', value: v.status },
            { label: 'Precinct', value: v.precinct }, { label: 'County', value: v.county },
            { label: 'House district', value: v.house_district }, { label: 'Senate district', value: v.senate_district },
            { label: 'Registered', value: v.reg_date }, { label: 'Phone', value: v.phone },
          ]} />
        <//>
        <${Card} title="Elections" subtitle=${history.length ? `Voted in ${num(history.length)} on file` : 'No vote history on file'}>
          <ul class="fld-votes">${elections.map((e) => html`<li key=${e.date}>
            <span>${e.description || e.kind || e.date}</span>
            ${voted.has(e.date) ? html`<${Badge} tone="mint">Voted${(history.find((h) => h.date === e.date) || {}).method ? `, ${history.find((h) => h.date === e.date).method}` : ''}<//>` : html`<${Badge} tone="slate">Did not vote<//>`}
          </li>`)}</ul>
        <//>
      <//>
      ${donor && html`<${Card} title="Also a donor" icon="hand-coins" iconTone="mint"
        action=${s.can('view_donors') && html`<${Button} size="sm" href=${`/fundraising/donors/${donor.id}`}>Open donor<//>`}>
        <p>${num(donor.gift_count)} gifts, ${money(donor.total_cents)} in all${donor.last_gift_at ? `, last on ${date(donor.last_gift_at)}` : ''}.</p>
      <//>`}
      ${household.length > 0 && html`<${Section} title="Also at this door">
        <${List}>${household.map((h) => html`<${ListRow} key=${h.id} href=${`/field/voters/${h.id}`} chevron
          title=${[h.first_name, h.last_name].filter(Boolean).join(' ')} subtitle=${[h.birth_year ? `Born ${h.birth_year}` : null, PARTY[h.party]].filter(Boolean).join(' · ')} />`)}<//>
      <//>`}
      <${Section} title="Door knocks">
        ${knocks.length === 0 ? html`<${Card}><p class="fld-muted">Nobody has knocked yet.</p><//>`
          : html`<${Card}><${Timeline} items=${knocks.map((k) => ({
            id: k.id, icon: 'door-open', tone: RESULT_TONE[k.result] || 'slate',
            title: `${RESULT[k.result] || k.result}${k.support ? `, support ${k.support} of 5` : ''}`,
            body: html`<span class="fld-wrap">${[k.by_name ? `By ${k.by_name}` : null, k.list_name, parse(k.issues).join(', '), k.notes].filter(Boolean).join('. ')}</span>
              <span class="fld-muted fld-small fld-block">${date(k.at)}</span>`,
          }))} /><//>`}
      <//>
      ${(v.donor_id || v.contact_id || v.person_id) && s.can('view_donors') && html`<${Section} title="Everything with this person" subtitle="Gifts, knocks, calls and messages from every source.">
        <${PersonTimeline} donorId=${v.donor_id} contactId=${v.contact_id} personId=${v.person_id} />
      <//>`}
      ${changes.length > 0 && html`<${Section} title="Changes between voter file imports">
        <${Card}><ul class="fld-changes">${changes.map((c, i) => html`<li key=${i}>
          <span class="fld-strong">${{ added: 'Added', changed: 'Changed', removed: 'No longer on the list', back: 'Back on the list' }[c.what] || c.what}</span>
          <span class="fld-muted fld-small"> ${date(c.at)}</span>
          ${c.after && html`<span class="fld-block fld-small fld-wrap">${Object.keys(c.after).map((k) => `${k.replace('_', ' ')}: ${c.before ? c.before[k] ?? 'empty' : ''} to ${c.after[k] ?? 'empty'}`).join('; ')}</span>`}
        </li>`)}</ul><//>
      <//>`}
    </div>
  <//>`;
}
