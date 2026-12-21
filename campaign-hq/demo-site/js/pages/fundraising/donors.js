// Fundraising, Donors (/fundraising/donors): everyone who gave, with search, filters (state, monthly, size, link tag,
// tag, last gift, do not contact), sorting and a CSV download for people allowed to export. Data from
// /api/fundraising/donors (crates/fundraising). Needs view_donors.

import { html, useState, useEffect } from '../../lib/html.js';
import {
  Page, Card, Button, Badge, Tag, EmptyState, Skeleton, Table, List, ListRow, LoadMore, SearchInput, Select, Chip, Stat, Grid,
  Avatar, usePhone,
} from '../../ui/index.js';
import { api, useApi, queryString } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { navigate, useRoute, setQuery } from '../../lib/router.js';
import { money, num, plural, date } from '../../lib/format.js';
import { LIVE, Ago, LoadError, headBits } from './shared.js';

const STATES = ['AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'];
const SORTS = [
  { value: 'total', label: 'Most given' }, { value: 'last_gift', label: 'Gave most recently' }, { value: 'first_gift', label: 'Newest donors' },
  { value: 'gifts', label: 'Most gifts' }, { value: 'largest', label: 'Largest single gift' }, { value: 'monthly', label: 'Biggest monthly gift' },
  { value: 'name', label: 'Name, A to Z' }, { value: 'state', label: 'State' },
];
const SIZES = [{ value: '', label: 'Any amount' }, { value: '20000', label: '$200 or more' }, { value: '100000', label: '$1,000 or more' }, { value: '250000', label: '$2,500 or more' }];
const LAPSED = [{ value: '', label: 'Any last gift' }, { value: '90', label: 'No gift in 3 months' }, { value: '180', label: 'No gift in 6 months' }, { value: '365', label: 'No gift in a year' }];

function daysAgo(n) {
  const d = new Date(Date.now() - n * 86400000);
  return d.toISOString().slice(0, 10);
}

export default function DonorsPage() {
  useCss('/css/pages/fundraising.css');
  const s = useSession();
  const route = useRoute();
  const phone = usePhone();
  const qy = route.query || {};
  const [text, setText] = useState(qy.q || '');
  useEffect(() => { const t = setTimeout(() => { if ((qy.q || '') !== text) setQuery({ q: text || null }); }, 300); return () => clearTimeout(t); }, [text]);
  const filters = {
    q: qy.q || undefined, state: qy.state || undefined, min_cents: qy.min || undefined, recurring: qy.monthly === '1' ? 1 : undefined,
    refcode: qy.refcode || undefined, tag: qy.tag || undefined, do_not_contact: qy.dnc === '1' ? 1 : undefined,
    last_before: qy.lapsed ? daysAgo(Number(qy.lapsed)) : undefined,
    sort: qy.sort || 'total', dir: qy.sort === 'name' || qy.sort === 'state' ? 'asc' : 'desc',
  };
  const [pages, setPages] = useState([]);
  const [more, setMore] = useState(false);
  const first = useApi('/api/fundraising/donors', { params: { ...filters, limit: 50 }, live: LIVE });
  useEffect(() => { setPages([]); }, [JSON.stringify(filters)]);
  const tags = useApi('/api/fundraising/donors/tags');
  const codes = useApi('/api/fundraising/refcodes', { params: { from: '2015-01-01' } });
  const rows = first.data ? [...first.data.items, ...pages.flatMap((p) => p.items)] : [];
  const next = pages.length ? pages[pages.length - 1].next : first.data && first.data.next;
  const loadMore = async () => {
    setMore(true);
    try { const r = await api.get('/api/fundraising/donors', { ...filters, limit: 50, cursor: next }); setPages((p) => [...p, r]); }
    finally { setMore(false); }
  };
  const qs = queryString({ ...filters });
  const csv = `/api/fundraising/donors.csv${qs ? `?${qs}` : ''}`;
  const active = ['state', 'min', 'monthly', 'refcode', 'tag', 'dnc', 'lapsed', 'q'].filter((k) => qy[k]).length;
  const columns = [
    { key: 'name', label: 'Name', render: (d) => html`<span class="fr-cell2"><strong>${d.name}</strong><span>${d.email || d.phone || ''}</span></span>` },
    { key: 'place', label: 'Where', render: (d) => [d.city, d.state].filter(Boolean).join(', ') || html`<span class="fr-muted">\u2013</span>` },
    { key: 'total_cents', label: 'Given in all', num: true, render: (d) => html`<strong>${money(d.total_cents)}</strong>` },
    { key: 'gift_count', label: 'Gifts', num: true, render: (d) => num(d.gift_count) },
    { key: 'last_gift_at', label: 'Last gift', render: (d) => html`<${Ago} at=${d.last_gift_at} />` },
    { key: 'flags', label: '', render: (d) => html`<span class="fr-tags">
      ${d.recurring_active && html`<${Badge} tone="lavender">${money(d.recurring_cents)} a month<//>`}
      ${d.do_not_contact && html`<${Badge} tone="rose">Do not contact<//>`}
      ${(d.tags || []).slice(0, 2).map((t) => html`<${Tag} key=${t}>${t}<//>`)}</span>` },
  ];
  const tagOptions = [{ value: '', label: 'Any tag' }, ...((tags.data && tags.data.items) || []).map((t) => ({ value: t.tag, label: `${t.tag} (${t.donors})` }))];
  const codeOptions = [{ value: '', label: 'Any link tag' }, { value: 'none', label: 'No link tag' }, ...((codes.data && codes.data.items) || []).filter((r) => r.code).map((r) => ({ value: r.code, label: r.has_label ? r.label : r.code }))];

  return html`<${Page} title="Donors" subtitle="Everyone who gave through ActBlue" wide
    ...${headBits(phone, s.can('export_data') && html`<a class="hq-btn hq-btn--secondary hq-btn--md" href=${csv} download="donors.csv">
      <span class="hq-btn__label">Download a list</span></a>`)}>
    <div class="fr-page">
      <${Grid} cols=${3} min=${180}>
        <${Stat} filled tone="mint" label=${active ? 'People who match' : 'People who gave'} value=${first.data ? num(first.data.total) : null} loading=${!first.data} />
        <${Stat} label="Given by them" value=${first.data ? money(first.data.total_cents) : null} loading=${!first.data} icon="hand-coins" tone="mint" />
        <${Stat} label="Monthly donors among them" value=${first.data ? num(first.data.monthly_donors) : null} loading=${!first.data} icon="repeat" tone="lavender" />
      <//>
      <div class="fr-toolbar" role="search">
        <${SearchInput} value=${text} onInput=${setText} placeholder="Search by name, email, city, employer or phone" />
        <${Select} aria-label="Sort" value=${qy.sort || 'total'} onChange=${(v) => setQuery({ sort: v === 'total' ? null : v })} options=${SORTS} />
      </div>
      <div class="fr-toolbar" aria-label="Filters">
        <${Chip} selected=${qy.monthly === '1'} icon="repeat" onClick=${() => setQuery({ monthly: qy.monthly === '1' ? null : '1' })}>Monthly donors<//>
        <${Chip} selected=${qy.dnc === '1'} icon="ban" onClick=${() => setQuery({ dnc: qy.dnc === '1' ? null : '1' })}>Do not contact<//>
        <${Select} aria-label="State" value=${qy.state || ''} onChange=${(v) => setQuery({ state: v || null })} options=${[{ value: '', label: 'Any state' }, ...STATES.map((x) => ({ value: x, label: x }))]} />
        <${Select} aria-label="Amount given" value=${qy.min || ''} onChange=${(v) => setQuery({ min: v || null })} options=${SIZES} />
        <${Select} aria-label="Last gift" value=${qy.lapsed || ''} onChange=${(v) => setQuery({ lapsed: v || null })} options=${LAPSED} />
        <${Select} aria-label="Link tag" value=${qy.refcode || ''} onChange=${(v) => setQuery({ refcode: v || null })} options=${codeOptions} />
        ${tagOptions.length > 1 && html`<${Select} aria-label="Tag" value=${qy.tag || ''} onChange=${(v) => setQuery({ tag: v || null })} options=${tagOptions} />`}
        ${active > 0 && html`<${Button} size="sm" variant="ghost" icon="filter-x" onClick=${() => { setText(''); navigate('/fundraising/donors', { replace: true }); }}>Clear filters<//>`}
      </div>
      <${Card} flush>
        ${first.error && !first.data ? html`<${LoadError} error=${first.error} reload=${first.reload} what="donors" />`
          : phone ? html`<${List} inset=${false}>
              ${first.loading && !first.data ? html`<div class="fr-pad"><${Skeleton} lines=${8} /></div>` : rows.length === 0 ? html`<${Empty} active=${active} />`
                : rows.map((d) => html`<${ListRow} key=${d.id} leading=${html`<${Avatar} name=${d.name} size=${36} />`} title=${d.name}
                    subtitle=${`${plural(d.gift_count, 'gift')} · last ${d.last_gift_at ? date(d.last_gift_at) : 'never'}${d.recurring_active ? ' · monthly' : ''}`}
                    value=${money(d.total_cents)} chevron href=${`/fundraising/donors/${d.id}`} />`)}
            <//>`
          : html`<${Table} columns=${columns} rows=${rows} loading=${first.loading && !first.data} caption="Donors"
              onRowClick=${(d) => navigate(`/fundraising/donors/${d.id}`)} empty=${html`<${Empty} active=${active} />`} />`}
      <//>
      ${rows.length > 0 && html`<${LoadMore} onClick=${loadMore} loading=${more} done=${!next} doneText=${`That is all ${plural(first.data.total, 'person', 'people')}.`} />`}
    </div>
  <//>`;
}

function Empty({ active }) {
  return active
    ? html`<${EmptyState} icon="search" title="Nobody matches">Try fewer filters or a different search.<//>`
    : html`<${EmptyState} icon="users" title="No donors yet">People show up here after their first gift through ActBlue.<//>`;
}
