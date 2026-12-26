// Field, Target lists (/field/universe): pick who to knock on in plain words (party, how often they vote, age,
// place, streets, whether we reached them before) with a live count, then cut the doors into walk lists of about N
// doors each, in walking order.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { Page, Card, Section, Grid, Chip, Field, Input, Select, Segmented, Toggle, Button, Skeleton, EmptyState, SearchInput, Callout, toast } from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { navigate } from '/js/lib/router.js';
import { useCss } from '/js/lib/css.js';
import { num, plural } from '/js/lib/format.js';

const EMPTY = { parties: [], voted_min: 0, voted_of: 0, age_min: null, age_max: null, precincts: [], cities: [], zips: [], districts: [], streets: [], contact: 'any', skip_listed: true, include_inactive: false };
const VOTED = [
  { value: '0', label: 'Anyone, voted or not' },
  { value: '1-4', label: 'At least 1 of the last 4 elections' },
  { value: '2-4', label: 'At least 2 of the last 4' },
  { value: '3-4', label: 'At least 3 of the last 4' },
  { value: '4-4', label: 'All of the last 4' },
  { value: '1-2', label: 'At least 1 of the last 2' },
  { value: '2-2', label: 'Both of the last 2' },
];

function Chips({ options, value, onChange, max = 30, labelOf = (o) => o.value }) {
  const [all, setAll] = useState(false);
  const shown = all ? options : options.slice(0, max);
  const toggle = (v) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  return html`<div class="fld-chips">
    ${shown.map((o) => html`<${Chip} key=${o.value} selected=${value.includes(o.value)} count=${num(o.n)} onClick=${() => toggle(o.value)}>${labelOf(o)}<//>`)}
    ${options.length > max && html`<${Button} size="sm" variant="ghost" onClick=${() => setAll(!all)}>${all ? 'Show fewer' : `Show all ${options.length}`}<//>`}
  </div>`;
}

// Streets are kept whole, so the number of lists can only be estimated.
const cutLabel = (doors, per) => {
  const n = Math.max(1, Math.round(doors / Math.max(5, Number(per) || 50)));
  return n === 1 ? 'Cut into walk lists' : `Cut into about ${num(n)} walk lists`;
};

export default function Universe() {
  useCss('/css/pages/field.css');
  const opts = useApi('/api/field/options', { live: ['field.voters.*'] });
  const [f, setF] = useState(EMPTY);
  const [count, setCount] = useState(null);
  const [per, setPer] = useState('50');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [street, setStreet] = useState('');
  const streets = useApi(street.trim().length >= 2 ? '/api/field/streets' : null, { params: { q: street.trim() } });
  const seq = useRef(0);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    const n = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const r = await api.post('/api/field/universe/count', { filters: f }, { quiet: true });
        if (n === seq.current) setCount(r);
      } catch { /* shown on the next try */ }
    }, 250);
    return () => clearTimeout(t);
  }, [JSON.stringify(f)]);

  const o = opts.data;
  if (!o) return html`<${Page} title="Target lists"><${Skeleton} lines=${8} /><//>`;
  if (!o.parties.length) {
    return html`<${Page} title="Target lists"><${EmptyState} icon="vote" title="Import the voter file first"
      action=${html`<${Button} href="/field/voters" icon="upload">Import the voter file<//>`}>Target lists are made from the voter file.<//><//>`;
  }
  const voted = f.voted_of ? `${f.voted_min}-${f.voted_of}` : '0';
  const cut = async () => {
    setBusy(true);
    try {
      const r = await api.post('/api/field/lists/cut', { filters: f, per: Number(per) || 50, name: name.trim() || null });
      toast(`Made ${plural(r.ids.length, 'walk list')}. Give each one to someone.`, { tone: 'good' });
      navigate('/field/lists');
    } catch { /* toast shown */ } finally { setBusy(false); }
  };
  const lastElections = (o.elections || []).slice(0, 4).map((e) => e.description || e.date).join(', ');
  return html`<${Page} title="Target lists" subtitle="Pick who to knock on. The count updates as you go.">
    <div class="fld-universe">
      <div class="fld-universe__filters">
        <${Card} title="Party">
          <${Chips} options=${o.parties} value=${f.parties} onChange=${(v) => set('parties', v)} labelOf=${(p) => p.label} />
        <//>
        <${Card} title="How often they vote" subtitle=${lastElections ? `The last elections on file: ${lastElections}` : 'Import the vote history to use this'}>
          <${Field} label="Voted in"><${Select} value=${voted} options=${VOTED} onChange=${(v) => {
            if (v === '0') setF((x) => ({ ...x, voted_min: 0, voted_of: 0 }));
            else { const [a, b] = v.split('-').map(Number); setF((x) => ({ ...x, voted_min: a, voted_of: b })); }
          }} /><//>
        <//>
        <${Card} title="Age">
          <${Grid} cols=${2} min=${120}>
            <${Field} label="From" optional><${Input} type="number" inputmode="numeric" value=${f.age_min ?? ''} placeholder="18" onInput=${(v) => set('age_min', v === '' ? null : Number(v))} /><//>
            <${Field} label="To" optional><${Input} type="number" inputmode="numeric" value=${f.age_max ?? ''} placeholder="Any" onInput=${(v) => set('age_max', v === '' ? null : Number(v))} /><//>
          <//>
        <//>
        <${Card} title="Where">
          <div class="fld-stack">
            <${Field} label="Towns"><${Chips} options=${o.cities} value=${f.cities} onChange=${(v) => set('cities', v)} /><//>
            <${Field} label="ZIP codes"><${Chips} options=${o.zips} value=${f.zips} onChange=${(v) => set('zips', v)} max=${16} /><//>
            ${o.precincts.length > 0 && html`<${Field} label="Precincts"><${Chips} options=${o.precincts} value=${f.precincts} onChange=${(v) => set('precincts', v)} max=${16} /><//>`}
            ${o.districts.length > 1 && html`<${Field} label="State house districts"><${Chips} options=${o.districts} value=${f.districts} onChange=${(v) => set('districts', v)} /><//>`}
            <${Field} label="Streets" hint="Type two letters of a street name and pick it.">
              <${SearchInput} value=${street} onInput=${setStreet} placeholder="Street name" />
            <//>
            ${street.trim().length >= 2 && streets.data && html`<div class="fld-chips">
              ${streets.data.streets.length === 0 ? html`<span class="fld-muted fld-small">No street starts with that.</span>`
                : streets.data.streets.map((s) => html`<${Chip} key=${s.value} icon="plus" count=${num(s.doors)}
                  onClick=${() => { if (!f.streets.includes(s.value)) set('streets', [...f.streets, s.value]); setStreet(''); }}>${s.label}${s.city ? `, ${s.city}` : ''}<//>`)}
            </div>`}
            ${f.streets.length > 0 && html`<div class="fld-chips">${f.streets.map((s) => html`<${Chip} key=${s} selected onRemove=${() => set('streets', f.streets.filter((x) => x !== s))}>${s}<//>`)}</div>`}
          </div>
        <//>
        <${Card} title="Reached before">
          <${Segmented} label="Reached before" value=${f.contact} onChange=${(v) => set('contact', v)} options=${[
            { value: 'any', label: 'Anyone' }, { value: 'never', label: 'Never knocked' }, { value: 'not_home', label: 'Not home last time' }, { value: 'talked', label: 'Talked before' },
          ]} />
          <div class="fld-stack fld-gap-top">
            <${Toggle} checked=${f.skip_listed} onChange=${(v) => set('skip_listed', v)} label="Leave out doors already on an open walk list" />
            <${Toggle} checked=${f.include_inactive} onChange=${(v) => set('include_inactive', v)} label="Include voters the state marks inactive" />
          </div>
        <//>
      </div>
      <aside class="fld-universe__count">
        <${Card} title="Who this reaches">
          <p class="fld-big" aria-live="polite">${count ? num(count.voters) : '…'} <span>voters</span></p>
          <p class="fld-muted">${count ? `At ${plural(count.doors, 'door')}` : ''}</p>
          <p class="fld-small">${count ? count.described : ''}</p>
          <div class="fld-stack fld-gap-top">
            <${Field} label="Doors per walk list" hint="About 50 doors is two to three hours of knocking.">
              <${Input} type="number" inputmode="numeric" value=${per} onInput=${setPer} />
            <//>
            <${Field} label="Name the lists" optional hint="Each list also gets a number and its first street.">
              <${Input} value=${name} onInput=${setName} placeholder="For example Saturday canvass" />
            <//>
            <${Button} variant="primary" full icon="scissors" loading=${busy} disabled=${!count || count.doors === 0} onClick=${cut}>
              ${count && count.doors ? cutLabel(count.doors, per) : 'Cut into walk lists'}
            <//>
          </div>
        <//>
        <${Callout} icon="map-pin">Lists keep each street together: odd numbers up one side, even numbers back down the other. Everyone at one address is one door.<//>
      </aside>
    </div>
  <//>`;
}
