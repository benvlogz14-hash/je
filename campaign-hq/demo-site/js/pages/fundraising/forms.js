// Fundraising, Forms and tests (/fundraising/forms): how each ActBlue donate page did (money, gifts, typical gift,
// monthly share, phones, Express Lane) and the A/B tests run on them, with the variant ahead so far.
// Data from /api/fundraising/forms (crates/fundraising). Everyone signed in (view_money).

import { html } from '../../lib/html.js';
import { Page, Section, Grid, Card, Stat, Badge, EmptyState, Skeleton, Table, List, ListRow, Callout, DateRange, usePhone } from '../../ui/index.js';
import { useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { money, num, pct, plural, date } from '../../lib/format.js';
import { LIVE, useRange, Ago, LoadError, headBits } from './shared.js';

export default function FormsPage() {
  useCss('/css/pages/fundraising.css');
  const phone = usePhone();
  const { range, setRange, params } = useRange();
  const q = useApi('/api/fundraising/forms', { params, live: LIVE });
  const d = q.data;
  const forms = d ? d.forms : [];
  const best = forms.filter((f) => f.gifts >= 5).sort((a, b) => b.avg_cents - a.avg_cents)[0];
  return html`<${Page} title="Forms and tests" subtitle="How each donate page did, and which version of a test is ahead" wide
    ...${headBits(phone, null, html`<${DateRange} value=${range} onChange=${setRange} />`)}>
    <div class="fr-page">
      ${q.error && !d ? html`<${LoadError} error=${q.error} reload=${q.reload} what="the donate pages" />` : html`
      <${Grid} cols=${3} min=${200}>
        <${Stat} filled tone="mint" label="Donate pages with gifts" value=${d ? num(forms.filter((f) => f.gifts > 0).length) : null} loading=${!d} />
        <${Stat} label="Biggest average gift" value=${best ? money(best.avg_cents) : d ? 'None' : null} loading=${!d} icon="trophy" tone="butter" sub=${best ? best.name : 'Shows once a page has 5 gifts'} />
        <${Stat} label="A/B tests in these dates" value=${d ? num(d.tests.length) : null} loading=${!d} icon="flask-conical" tone="lavender" />
      <//>
      <${Card} flush title="Donate pages" subtitle="Express Lane gifts are one-tap gifts from people who saved their card with ActBlue">
        ${!d ? html`<div class="fr-pad"><${Skeleton} lines=${5} /></div>` : forms.length === 0 ? html`<${EmptyState} icon="file-text" title="No donate pages yet">They show up after the first gift.<//>`
          : phone ? html`<${List} inset=${false}>${forms.map((f) => html`<${ListRow} key=${f.name} title=${f.name}
              subtitle=${`${plural(f.gifts, 'gift')}, average ${money(f.avg_cents)}, ${pct(f.mobile_share)} on phones`} value=${money(f.raised_cents)} />`)}<//>`
          : html`<${Table} caption="Donate pages" rowKey="name" rows=${forms} columns=${[
              { key: 'name', label: 'Page', render: (f) => html`<span class="fr-cell2"><strong>${f.name}${f.is_default ? html` <${Badge} tone="mint">Main page<//>` : null}</strong>
                ${f.url && html`<span><a class="fr-extlink" href=${f.url} target="_blank" rel="noopener noreferrer" onClick=${(e) => e.stopPropagation()}>Open on ActBlue</a></span>`}</span>` },
              { key: 'raised_cents', label: 'Money raised', num: true, render: (f) => html`<strong>${money(f.raised_cents)}</strong>` },
              { key: 'gifts', label: 'Gifts', num: true, render: (f) => num(f.gifts) },
              { key: 'avg_cents', label: 'Average gift', num: true, render: (f) => money(f.avg_cents) },
              { key: 'recurring_share', label: 'Monthly', num: true, render: (f) => pct(f.recurring_share) },
              { key: 'mobile_share', label: 'On phones', num: true, render: (f) => pct(f.mobile_share) },
              { key: 'express_gifts', label: 'Express Lane gifts', num: true, render: (f) => num(f.express_gifts) },
              { key: 'last_gift_at', label: 'Last gift', render: (f) => html`<${Ago} at=${f.last_gift_at} />` },
            ]} />`}
      <//>
      <${Section} title="A/B tests" subtitle="ActBlue shows different versions of a page to different people. Here is how each did.">
        ${!d ? html`<${Skeleton} h=${160} />` : d.tests.length === 0 ? html`<${EmptyState} icon="flask-conical" title="No tests in these dates">Set up an A/B test on a page in ActBlue, and the results show here.<//>`
          : html`<${Grid} cols=${2} min=${320}>${d.tests.map((t) => html`<${Test} key=${t.name} t=${t} />`)}<//>`}
      <//>`}
    </div>
  <//>`;
}

function Test({ t }) {
  const max = Math.max(...t.variants.map((v) => v.avg_cents), 1);
  return html`<${Card} title=${t.name} subtitle=${`${plural(t.gifts, 'gift')}, ${money(t.raised_cents)} in all`}>
    <div class="fr-test">
      ${t.variants.map((v) => html`<div key=${v.variation} class="fr-variant">
        <span class="fr-cell2"><strong>${v.variation || 'No version'}</strong><span>${plural(v.gifts, 'gift')}, ${money(v.raised_cents)}, ${pct(v.recurring_share)} monthly</span></span>
        <span class="fr-row"><span class="fr-cell2 fr-right"><strong class="fr-num">${money(v.avg_cents)}</strong><span>average gift</span></span>${v.leader && html`<${Badge} tone="good">Ahead<//>`}</span>
        <span class="fr-variant__bar" aria-hidden="true"><span style=${{ width: `${(v.avg_cents / max) * 100}%` }}></span></span>
      </div>`)}
      ${!t.enough_data && html`<${Callout} tone="info">Too early to call: wait for about 100 gifts before picking a winner.<//>`}
    </div>
  <//>`;
}
