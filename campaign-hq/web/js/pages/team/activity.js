// Team, Activity: every change anyone (or the app itself) made, newest first, with filters by part of the app,
// person, words and dates. Live: new lines appear at the top.

import { html, useState, useEffect, useMemo, useRef } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useLive } from '/js/lib/live.js';
import { useSession } from '/js/lib/store.js';
import { Link } from '/js/lib/router.js';
import { time as fmtTime, dateTime } from '/js/lib/format.js';
import { Page, Chip, SearchInput, Select, DateRange, Avatar, Tile, Badge, EmptyState, Skeleton, LoadMore, Button } from '/js/ui/index.js';
import { usePeople, dayHeading, dayKeyIn, refHref } from './shared.js';

const AREA_ICON = {
  team: 'users', settings: 'settings', mail: 'mail', actblue: 'hand-coins', fundraising: 'hand-coins', finance: 'landmark', inbox: 'messages-square',
  channels: 'instagram', flows: 'workflow', broadcasts: 'megaphone', growth: 'qr-code', schedule: 'calendar-days', ai: 'bot',
  home: 'house', data: 'database', automation: 'workflow', automations: 'workflow', sequences: 'repeat', approvals: 'shield-check',
  people: 'users', auth: 'users', core: 'zap', system: 'zap',
};
const AREA_TONE = {
  team: 'butter', settings: 'slate', mail: 'sky', actblue: 'mint', fundraising: 'mint', finance: 'sage', inbox: 'peach', channels: 'peach',
  flows: 'lavender', broadcasts: 'lavender', growth: 'lavender', schedule: 'rose', ai: 'lavender', home: 'sky', data: 'slate',
  automation: 'lavender', automations: 'lavender', sequences: 'lavender', approvals: 'butter', people: 'slate', auth: 'slate', core: 'slate', system: 'slate',
};

function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export default function ActivityPage() {
  useCss('/css/pages/team.css');
  const session = useSession();
  const tz = session.campaign && session.campaign.timezone;
  const [area, setArea] = useState('');
  const [actor, setActor] = useState('');
  const [q, setQ] = useState('');
  const [range, setRange] = useState({ preset: 'all', from: null, to: null });
  const query = useDebounced(q);
  const people = usePeople();
  const areas = useApi('/api/team/activity/areas', { live: ['team.activity.new'] });
  const [st, setSt] = useState({ items: [], next: null, loading: true, more: false, error: null });
  const seq = useRef(0);

  const params = { area: area || undefined, actor: actor || undefined, q: query.trim() || undefined, from: range.from || undefined, to: range.to || undefined, limit: 40 };
  const key = JSON.stringify(params);
  const load = async (quiet) => {
    const my = ++seq.current;
    try {
      const d = await api.get('/api/team/activity', params, { quiet });
      if (my === seq.current) setSt({ items: d.items, next: d.next, loading: false, more: false, error: null });
    } catch (e) {
      if (my === seq.current) setSt((s) => ({ ...s, loading: false, error: e }));
    }
  };
  useEffect(() => { setSt((s) => ({ ...s, loading: true })); load(false); }, [key]);
  useLive(['team.activity.new'], () => load(true));

  const more = async () => {
    setSt((s) => ({ ...s, more: true }));
    try {
      const d = await api.get('/api/team/activity', { ...params, cursor: st.next });
      setSt((s) => ({ ...s, items: [...s.items, ...d.items.filter((x) => !s.items.some((y) => y.id === x.id))], next: d.next, more: false }));
    } catch { setSt((s) => ({ ...s, more: false })); }
  };

  const days = useMemo(() => {
    const out = [];
    for (const it of st.items) {
      const k = dayKeyIn(it.at, tz);
      let g = out[out.length - 1];
      if (!g || g.key !== k) { g = { key: k, label: dayHeading(it.at, tz), rows: [] }; out.push(g); }
      g.rows.push(it);
    }
    return out;
  }, [st.items, tz]);

  const team = (people.data && people.data.items) || [];
  const areaList = (areas.data && areas.data.items) || [];
  const filtered = area || actor || query || range.from;
  const clear = () => { setArea(''); setActor(''); setQ(''); setRange({ preset: 'all', from: null, to: null }); };

  return html`<${Page} title="Activity" subtitle="Everything that changed, and who changed it">
    <div class="team-activity__tools">
      <${SearchInput} value=${q} onInput=${setQ} placeholder="Search the activity" />
      <${Select} value=${actor} onChange=${setActor} aria-label="Who"
        options=${[{ value: '', label: 'Anyone' }, { value: 'system', label: 'Campaign HQ itself' }, ...team.map((p) => ({ value: p.id, label: p.name }))]} />
      <${DateRange} value=${range} onChange=${setRange} presets=${['today', '7d', '30d', 'mtd', 'all', 'custom']} />
      ${filtered && html`<${Button} variant="ghost" icon="x" onClick=${clear}>Clear filters<//>`}
    </div>
    ${areaList.length > 1 && html`<div class="team-activity__chips" role="group" aria-label="Part of the app">
      <${Chip} selected=${!area} onClick=${() => setArea('')}>Everything<//>
      ${areaList.map((a) => html`<${Chip} key=${a.area} selected=${area === a.area} onClick=${() => setArea(area === a.area ? '' : a.area)}
        icon=${AREA_ICON[a.area] || 'circle-dot'} count=${a.count}>${a.label}<//>`)}
    </div>`}
    ${st.loading && !st.items.length ? html`<div class="team-feed" style=${{ padding: 16, display: 'grid', gap: 14 }}>${[0, 1, 2, 3, 4].map((i) => html`<${Skeleton} key=${i} h=${40} />`)}</div>`
      : st.error ? html`<${EmptyState} icon="circle-alert" title="The activity did not load" action=${html`<${Button} onClick=${() => load(false)}>Try again<//>`}>${st.error.message}<//>`
        : !st.items.length ? html`<${EmptyState} icon="history" title=${filtered ? 'Nothing matches' : 'Nothing has happened yet'}
            action=${filtered ? html`<${Button} onClick=${clear}>Clear filters<//>` : null}>
            ${filtered ? 'Try fewer filters or other words.' : 'Changes anyone makes, and what Campaign HQ does by itself, will be listed here.'}<//>`
          : html`${days.map((d) => html`<section key=${d.key} class="team-group" aria-label=${d.label}>
              <h2 class="team-group__title">${d.label}</h2>
              <ol class="team-feed">
                ${d.rows.map((it) => {
                  const href = refHref(it.target_type, it.target_id);
                  return html`<li key=${it.id} class="team-feed__item">
                    ${it.actor_name ? html`<${Avatar} name=${it.actor_name} tone=${it.actor_tone} size=${36} />`
                      : html`<${Tile} icon=${AREA_ICON[it.area] || 'zap'} tone=${AREA_TONE[it.area] || 'slate'} size=${36} />`}
                    <div class="team-feed__main">
                      <p class="team-feed__text">${it.summary}</p>
                      <div class="team-feed__meta">
                        <time class="team-feed__time" datetime=${it.at} title=${dateTime(it.at)}>${fmtTime(it.at)}</time>
                        <${Badge} tone=${AREA_TONE[it.area] || 'slate'}>${it.area_label}<//>
                        ${!it.actor_name && html`<span>Done by Campaign HQ</span>`}
                        ${href && html`<${Link} class="team-reflink" href=${href}>Open<//>`}
                      </div>
                    </div>
                  </li>`;
                })}
              </ol>
            </section>`)}
            <${LoadMore} onClick=${more} loading=${st.more} done=${!st.next} doneText="That is everything." />`}
  <//>`;
}
