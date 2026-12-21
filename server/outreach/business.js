'use strict';
/**
 * Small-business scout (Dec 21, Ryan: "scout small businesses in East Rockaway, Oceanside, Lynbrook, Franklin Square").
 * Free first: the town is found with the free geocoder (Open-Meteo), then OpenStreetMap's Overpass API lists the named
 * shops, restaurants, salons, gyms, offices and trades around it (name, kind, phone, website, email, address).
 * With a Serper key, Google Maps (places) adds the ones OpenStreetMap is missing. Finds become prospects
 * (type 'business', triage 'pending') in Outreach → New prospects; nothing is contacted.
 */
const ctx = require('../core/ctx');
const events = require('../core/events');
const audit = require('../core/audit');
const safefetch = require('../integrations/safefetch');

const OVERPASS = process.env.EUCLIDEAN_OVERPASS_URL || 'https://overpass-api.de/api/interpreter';
const TOWNS = ['East Rockaway', 'Oceanside', 'Lynbrook', 'Franklin Square'];
const KINDS = {
  food: { label: 'Restaurants and cafes', osm: '["amenity"~"^(restaurant|cafe|fast_food|bar|pub|ice_cream)$"]', google: 'restaurants' },
  beauty: { label: 'Salons, barbers, spas', osm: '["shop"~"^(hairdresser|beauty|cosmetics|tattoo|massage)$"]', google: 'hair salon barber spa' },
  fitness: { label: 'Gyms and studios', osm: '["leisure"~"^(fitness_centre|sports_centre|dance)$"]', google: 'gym fitness studio' },
  health: { label: 'Dentists, doctors, vets', osm: '["amenity"~"^(dentist|doctors|clinic|veterinary)$"]', google: 'dentist chiropractor' },
  shops: { label: 'Shops and boutiques', osm: '["shop"]["shop"!~"^(hairdresser|beauty|supermarket|convenience|car_repair|gas)$"]', google: 'boutique shop' },
  trades: { label: 'Contractors and trades', osm: '["craft"]', google: 'contractor plumber landscaping' },
  services: { label: 'Offices and services', osm: '["office"~"^(estate_agent|lawyer|insurance|accountant|financial|company)$"]', google: 'real estate agent law firm insurance' },
  auto: { label: 'Auto', osm: '["shop"~"^(car_repair|car|tyres)$"]', google: 'auto repair car dealer' },
};
const CHAINS = /\b(mcdonald|starbucks|dunkin|subway|burger king|wendy|taco bell|7-eleven|cvs|walgreens|rite aid|chase|td bank|bank of america|citibank|wells fargo|stop & shop|king kullen|target|walmart|home depot|lowe|best buy|gamestop|pizza hut|domino|papa john|kfc|popeyes|chipotle|panera|planet fitness|t-mobile|verizon|at&t|sprint|petco|petsmart|ups store|fedex|h&r block|jackson hewitt|sally beauty|great clips|supercuts|applebee|ihop|denny|shell|exxon|mobil|bp|sunoco|gulf|speedway|citgo)\b/i;

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

async function overpass(town, kinds, radius) {
  const geo = await require('../integrations/weather').locate(`${town}, New York`);
  if (!geo) throw new Error(`Couldn't find ${town} on the map.`);
  const parts = kinds.map((k) => `nwr(around:${radius},${geo.lat},${geo.lon})["name"]${KINDS[k].osm};`).join('');
  const q = `[out:json][timeout:40];(${parts});out center tags 500;`;
  const r = await safefetch.get(OVERPASS, { method: 'POST', body: `data=${encodeURIComponent(q)}`, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, timeout: 60000 });
  if (r.status >= 400) throw new Error(`OpenStreetMap's business list answered ${r.status}. Try again in a minute.`);
  const j = JSON.parse(r.text || '{}');
  return (j.elements || []).map((e) => {
    const t = e.tags || {};
    const kind = kinds.find((k) => matches(k, t)) || kinds[0];
    const addr = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
    return {
      name: t.name, kind, category: (t.amenity || t.shop || t.craft || t.office || t.leisure || '').replace(/_/g, ' '),
      phone: t.phone || t['contact:phone'] || '', website: t.website || t['contact:website'] || '', email: t.email || t['contact:email'] || '',
      instagram: t['contact:instagram'] || '', facebook: t['contact:facebook'] || '',
      address: [addr, t['addr:city'] || town].filter(Boolean).join(', '), town, source: 'OpenStreetMap',
    };
  });
}
function matches(k, t) {
  if (k === 'food') return /^(restaurant|cafe|fast_food|bar|pub|ice_cream)$/.test(t.amenity || '');
  if (k === 'beauty') return /^(hairdresser|beauty|cosmetics|tattoo|massage)$/.test(t.shop || '');
  if (k === 'fitness') return /^(fitness_centre|sports_centre|dance)$/.test(t.leisure || '');
  if (k === 'health') return /^(dentist|doctors|clinic|veterinary)$/.test(t.amenity || '');
  if (k === 'trades') return !!t.craft;
  if (k === 'services') return !!t.office;
  if (k === 'auto') return /^(car_repair|car|tyres)$/.test(t.shop || '');
  return !!t.shop;
}

async function google(town, kinds) {
  const serper = require('../integrations/serper');
  if (serper.blocked()) return [];
  const out = [];
  for (const k of kinds) {
    try {
      const d = await serper.query('places', `${KINDS[k].google} in ${town}, NY`);
      for (const p of d.places || []) out.push({ name: p.title, kind: k, category: p.category || '', phone: p.phoneNumber || '', website: p.website || '', email: '', address: p.address || town, town, rating: p.rating || null, reviews: p.ratingCount || null, source: 'Google Maps' });
    } catch { break; }
  }
  return out;
}

/** Job body. payload: { towns[], kinds[], radius (m), max } */
async function scout(payload = {}, h = { progress() {}, log() {} }) {
  const towns = (payload.towns || TOWNS).map((x) => String(x).trim()).filter(Boolean).slice(0, 12);
  const kinds = (payload.kinds || Object.keys(KINDS)).filter((k) => KINDS[k]);
  if (!kinds.length) throw new Error('Pick at least one kind of business.');
  const radius = Math.max(500, Math.min(5000, Number(payload.radius) || 2000));
  const max = Math.max(5, Math.min(400, Number(payload.max) || 150));
  const have = new Set(ctx.store.all('prospects').map((p) => norm(p.name) + '|' + norm(p.location)));
  let added = 0; const skipped = { chain: 0, known: 0 }; const errors = [];
  for (let i = 0; i < towns.length; i++) {
    const town = towns[i];
    h.progress(i / towns.length, `Looking around ${town}`);
    let found = [];
    try { found = await overpass(town, kinds, radius); } catch (e) { errors.push(`${town}: ${e.message}`); h.log(`${town}: ${e.message}`); }
    found.push(...await google(town, kinds));
    const seenHere = new Set();
    for (const b of found) {
      if (added >= max) break;
      const key = norm(b.name) + '|' + norm(town);
      if (!b.name || seenHere.has(norm(b.name))) continue; seenHere.add(norm(b.name));
      if (CHAINS.test(b.name)) { skipped.chain++; continue; }
      if (have.has(key)) { skipped.known++; continue; }
      have.add(key);
      ctx.store.insert('prospects', {
        name: b.name, type: 'business', location: town, address: b.address, category: b.category, bizKind: b.kind,
        phone: b.phone, website: b.website, publicContact: b.email || '', social: [b.instagram, b.facebook].filter(Boolean).join(' '),
        rating: b.rating || null, reviews: b.reviews || null,
        why: `${b.category ? b.category[0].toUpperCase() + b.category.slice(1) : KINDS[b.kind].label} in ${town}${b.address && b.address !== town ? ` (${b.address})` : ''}. Found on ${b.source}.`,
        stage: 'new', triage: 'pending', source: 'business-scout', query: `${KINDS[b.kind].label} in ${town}`,
        platforms: [], handle: '', verified: false,
      });
      added++;
    }
  }
  audit.log('system', 'business.scout', { towns, kinds, added, ...skipped });
  events.publish('prospects', {});
  if (added) events.publish('notify', { kind: 'leads', title: `${added} local businesses found`, body: towns.join(', '), route: '/growth' });
  const text = `Found ${added} local businesses in ${towns.join(', ')}${skipped.chain ? `, left out ${skipped.chain} chains` : ''}${skipped.known ? ` and ${skipped.known} already on the list` : ''}. They're waiting in Outreach → New prospects.${errors.length && !added ? ` Problem: ${errors[0]}` : ''}`;
  h.progress(1, text);
  return { added, skipped, errors, text };
}

/** What the page needs: towns, kinds, and the businesses found so far. */
function overview() {
  const list = ctx.store.all('prospects', (p) => p.type === 'business').slice(-600).reverse();
  return {
    towns: ctx.setting('outreach.business.towns', TOWNS),
    kinds: Object.entries(KINDS).map(([id, k]) => ({ id, label: k.label })),
    google: !require('../integrations/serper').blocked(),
    found: list.map((p) => ({ id: p.id, name: p.name, town: p.location, category: p.category, kind: p.bizKind, phone: p.phone, website: p.website, email: p.publicContact, address: p.address, rating: p.rating, reviews: p.reviews, stage: p.stage, triage: p.triage })),
  };
}

module.exports = { scout, overview, TOWNS, KINDS };
