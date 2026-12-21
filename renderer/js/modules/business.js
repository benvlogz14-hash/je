// Local businesses: scout small businesses in nearby towns (East Rockaway, Oceanside, Lynbrook, Franklin Square...).
// Free OpenStreetMap list, plus Google Maps when the Serper key is set. Finds wait in New prospects; nothing is contacted.
import { html, useState, useApi, Button, Empty, act } from '../lib/ui.js';
import { api } from '../lib/api.js';

export function LocalBusinesses() {
  const { data, reload } = useApi('/api/business', ['prospects', 'jobs']);
  const [towns, setTowns] = useState(null); const [kinds, setKinds] = useState(null); const [q, setQ] = useState(''); const [town, setTown] = useState('all');
  if (!data) return null;
  const T = towns ?? data.towns; const K = kinds ?? data.kinds.map((k) => k.id);
  const toggleK = (id) => setKinds(K.includes(id) ? K.filter((x) => x !== id) : [...K, id]);
  const addTown = () => { const v = q.trim(); if (v && !T.includes(v)) setTowns([...T, v]); setQ(''); };
  const run = () => act(() => api.post('/api/business/scout', { towns: T, kinds: K }), { ok: 'Scouting local businesses. They land in New prospects as they come in.' }).then(reload);
  const list = data.found.filter((b) => town === 'all' || b.town === town);
  return html`<section class="card" style="padding:18px">
    <div class="row" style="align-items:baseline;gap:10px"><h3 class="grow" style="margin:0">Local businesses</h3><span class="muted">${data.found.length} found${data.google ? ' · OpenStreetMap + Google Maps' : ' · OpenStreetMap (free)'}</span></div>
    <p class="muted" style="margin:6px 0 12px">Finds small, local businesses (chains left out) with their phone and website. They wait in New prospects; nothing is sent.</p>
    <div class="row wrap" style="gap:6px;margin-bottom:8px">${T.map((t) => html`<button type="button" class="chip on" title="Remove" onClick=${() => setTowns(T.filter((x) => x !== t))}>${t} ×</button>`)}
      <input class="input" style="width:170px" placeholder="Add a town" value=${q} onInput=${(e) => setQ(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter') addTown(); }} /></div>
    <div class="row wrap" style="gap:6px;margin-bottom:12px">${data.kinds.map((k) => html`<button type="button" class=${'chip' + (K.includes(k.id) ? ' on' : '')} onClick=${() => toggleK(k.id)}>${k.label}</button>`)}</div>
    <${Button} kind="primary" disabled=${!T.length || !K.length} onClick=${run}>Scout ${T.length} town${T.length === 1 ? '' : 's'}<//>
    ${data.found.length ? html`<div class="row wrap" style="gap:6px;margin:16px 0 8px"><button type="button" class=${'chip' + (town === 'all' ? ' on' : '')} onClick=${() => setTown('all')}>All</button>${[...new Set(data.found.map((b) => b.town))].map((t) => html`<button type="button" class=${'chip' + (town === t ? ' on' : '')} onClick=${() => setTown(t)}>${t} (${data.found.filter((b) => b.town === t).length})</button>`)}</div>
      <div class="col" style="gap:4px;max-height:420px;overflow:auto">${list.slice(0, 200).map((b) => html`<div key=${b.id} class="row" style="gap:10px;padding:6px 0;border-bottom:1px solid var(--line,#eee);flex-wrap:wrap">
        <b style="min-width:180px">${b.name}</b><span class="muted grow">${b.category || ''}${b.address ? ` · ${b.address}` : ''}${b.rating ? ` · ★${b.rating}${b.reviews ? ` (${b.reviews})` : ''}` : ''}</span>
        ${b.phone ? html`<a href=${`tel:${b.phone}`}>${b.phone}</a>` : null}${b.website ? html`<a href=${b.website} target="_blank" rel="noopener">Website</a>` : null}
        <span class="badge">${b.triage === 'pending' ? 'New' : b.stage}</span></div>`)}</div>`
    : html`<${Empty} title="No businesses yet">Pick towns and kinds, then Scout.<//>`}
  </section>`;
}
