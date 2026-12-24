// Fundraising, Map (/fundraising/map): where the money comes from. Money raised by state on a tile map, the share from
// the campaign's home state, and the top ZIP codes. Data from /api/fundraising/map (crates/fundraising). view_money.

import { html, useState } from '/js/lib/html.js';
import { Page, Grid, Card, Stat, EmptyState, Skeleton, Table, List, ListRow, DateRange, Button, usePhone } from '/js/ui/index.js';
import { StateTiles, BarList } from '/js/lib/charts.js';
import { useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { navigate } from '/js/lib/router.js';
import { money, num, pct, plural } from '/js/lib/format.js';
import { LIVE, useRange, LoadError, headBits, stateName, stateCode } from './shared.js';

export default function MapPage() {
  useCss('/css/pages/fundraising.css');
  const s = useSession();
  const phone = usePhone();
  const { range, setRange, params } = useRange();
  const [picked, setPicked] = useState(null);
  const q = useApi('/api/fundraising/map', { params, live: LIVE });
  const d = q.data;
  const values = d ? Object.fromEntries(d.states.map((x) => [x.state, x.raised_cents])) : {};
  const sel = picked && d ? d.states.find((x) => x.state === picked) : null;
  const zips = d ? d.zips.filter((z) => !picked || z.state === picked) : [];
  const outside = d ? d.states.filter((x) => x.state !== d.home_state).length : 0;
  return html`<${Page} title="Map" subtitle="Where the money comes from" wide ...${headBits(phone, null, html`<${DateRange} value=${range} onChange=${setRange} />`)}>
    <div class="fr-page">
      ${q.error && !d ? html`<${LoadError} error=${q.error} reload=${q.reload} what="the map" />` : html`
      <${Grid} cols=${3} min=${200}>
        <${Stat} filled tone="mint" label=${d && d.home_state ? `From ${stateName(d.home_state)}` : 'From your state'} value=${d ? (d.home_state ? pct(d.home_share) : 'None') : null} loading=${!d}
          sub=${d && !d.home_state ? 'Set the campaign state in Settings to see this' : 'Share of the money raised'} />
        <${Stat} label="States with gifts" value=${d ? num(d.states.length) : null} loading=${!d} icon="map" tone="sky" sub=${d ? `${plural(outside, 'state')} outside ${d.home_state ? stateName(d.home_state) : 'your state'}` : ''} />
        <${Stat} label="Top ZIP code" value=${d && d.zips[0] ? d.zips[0].zip : d ? 'None' : null} loading=${!d} icon="map-pin" tone="peach"
          sub=${d && d.zips[0] ? `${d.zips[0].city || ''}, ${money(d.zips[0].raised_cents)}` : ''} />
      <//>
      <div class="fr-map">
        <${Card} title="Money raised by state" subtitle="ActBlue gifts, after refunds. Tap a state to see its ZIP codes"
          action=${picked && html`<${Button} size="sm" variant="ghost" icon="x" onClick=${() => setPicked(null)}>Show every state<//>`}>
          ${!d ? html`<${Skeleton} h=${320} />` : d.states.length === 0 ? html`<${EmptyState} icon="map" title="No gifts in these dates" />`
            : html`<${StateTiles} values=${values} format=${money} tone="mint" selected=${picked} onState=${(st) => setPicked(picked === st ? null : st)} label="Money raised by state" />`}
          ${sel && html`<p class="fr-small"><strong>${stateName(sel.state)}</strong>: ${money(sel.raised_cents)} from ${plural(sel.donors, 'person', 'people')} (${plural(sel.gifts, 'gift')}).</p>`}
        <//>
        <${Card} title="Top states">
          ${!d ? html`<${Skeleton} lines=${6} />` : html`<${BarList} data=${d.states.slice(0, 10).map((x) => ({ label: stateName(x.state), value: x.raised_cents }))} format=${money}
            selected=${picked ? stateName(picked) : null} onSelect=${(n) => setPicked(n ? stateCode(n) : null)} label="Top states by money raised" />`}
          ${d && d.unknown_cents > 0 && html`<p class="fr-small">${money(d.unknown_cents)} came with no state.</p>`}
        <//>
      </div>
      <${Card} flush title=${picked ? `Top ZIP codes in ${stateName(picked)}` : 'Top ZIP codes'}>
        ${!d ? html`<div class="fr-pad"><${Skeleton} lines=${6} /></div>` : zips.length === 0 ? html`<${EmptyState} icon="map-pin" title="No ZIP codes to show" />`
          : phone ? html`<${List} inset=${false}>${zips.map((z) => html`<${ListRow} key=${z.zip} title=${`${z.zip}${z.city ? `, ${z.city}` : ''}`}
              subtitle=${`${z.state}, ${plural(z.donors, 'person', 'people')}`} value=${money(z.raised_cents)}
              href=${s.can('view_donors') ? `/fundraising/donors?q=${encodeURIComponent(z.city || '')}` : undefined} />`)}<//>`
          : html`<${Table} caption="Top ZIP codes" rowKey="zip" rows=${zips} columns=${[
              { key: 'zip', label: 'ZIP code', render: (z) => html`<strong>${z.zip}</strong>` },
              { key: 'city', label: 'Town', render: (z) => z.city || 'None' },
              { key: 'state', label: 'State' },
              { key: 'raised_cents', label: 'Money raised', num: true, render: (z) => money(z.raised_cents) },
              { key: 'donors', label: 'People', num: true, render: (z) => num(z.donors) },
              { key: 'gifts', label: 'Gifts', num: true, render: (z) => num(z.gifts) },
            ]} onRowClick=${s.can('view_donors') ? (z) => navigate(`/fundraising/donors?state=${z.state}&q=${encodeURIComponent(z.city || '')}`) : undefined} />`}
      <//>`}
    </div>
  <//>`;
}
