// Field pieces shared by the pages: the offline queue for door results, and the phone canvassing view used by a
// team member's list (/field/canvass/:id) and a volunteer's share link (/walk/:token).
//
// Offline: the list is kept on the phone (localStorage) once opened, so it opens again with no signal. Each result is
// saved on the phone first with an id made there, then sent; the server saves each id once, so sending the same
// queue twice (no signal half way, or Sync pressed again) never doubles a knock. Everything from the server is shown
// as text, never as HTML.

import { html, useState, useEffect, useRef, useMemo } from '/js/lib/html.js';
import { Button, Badge, Chip, Callout, Textarea, Skeleton, EmptyState, Icon, toast } from '/js/ui/index.js';
import { api } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { num, plural, relTime } from '/js/lib/format.js';

export const RESULT_TONE = { talked: 'mint', not_home: 'slate', refused: 'rose', moved: 'butter', inaccessible: 'sand', come_back: 'sky' };
export const PARTY_TONE = { Democrat: 'sky', Unaffiliated: 'lavender', Republican: 'rose', Libertarian: 'butter', Green: 'sage' };
export const SUPPORT = [
  { value: 1, label: '1 Strong yes' }, { value: 2, label: '2 Leaning yes' }, { value: 3, label: '3 Undecided' },
  { value: 4, label: '4 Leaning no' }, { value: 5, label: '5 Strong no' },
];

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or private mode */ } },
};

export function newId() {
  const r = (crypto && crypto.getRandomValues) ? [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('') : String(Math.random()).slice(2);
  return `p${Date.now().toString(36)}${r}`.slice(0, 40);
}

/** Puts this page and its scripts on the phone, so it opens again with no signal even after only one visit. */
async function keepForOffline() {
  try {
    if (!('serviceWorker' in navigator)) return;
    await navigator.serviceWorker.ready;
    const name = (await caches.keys()).find((k) => k.startsWith('hq-shell-'));
    if (!name) return;
    const files = performance.getEntriesByType('resource').map((e) => e.name)
      .filter((u) => u.startsWith(`${location.origin}/`) && /\.(m?js|css)(\?|$)/.test(u));
    await (await caches.open(name)).addAll([location.href, ...new Set(files)]);
  } catch { /* no offline copy; the open page still works */ }
}

/** The phone's queue for one list. `key` is the list id or the share token. */
export function useQueue(key, sendPath, onSaved) {
  const qk = `hq.field.queue.${key}`;
  const [queue, setQueue] = useState(() => store.get(qk, []));
  const [sending, setSending] = useState(false);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const busy = useRef(false);
  const write = (q) => { store.set(qk, q); setQueue(q); };
  const add = (item) => write([...store.get(qk, []), item]);
  const flush = async () => {
    const q = store.get(qk, []);
    if (!q.length || busy.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    busy.current = true; setSending(true);
    try {
      // A weak signal can leave a request hanging for good: give up after a while and try again later.
      const signal = AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined;
      const r = await api.post(sendPath, { results: q }, { quiet: true, signal });
      const done = new Set([...(r.accepted || []), ...(r.refused || []).map((x) => x[0])]);
      const left = store.get(qk, []).filter((x) => !done.has(x.client_id));
      // Note them on the phone's copy of the list first, so a sent door never looks undone.
      const ok = new Set(r.accepted || []);
      if (onSaved) onSaved(q.filter((x) => ok.has(x.client_id)));
      write(left);
      if ((r.refused || []).length) toast(`${plural(r.refused.length, 'result')} could not be saved: ${r.refused[0][1]}`, { tone: 'warn' });
      setOnline(true);
    } catch (e) {
      if (e && e.status === 0) setOnline(false);
      else if (e && e.status === 404) toast(e.message || 'This walk list is no longer open.', { tone: 'bad' });
    } finally { busy.current = false; setSending(false); }
  };
  useEffect(() => {
    const on = () => { setOnline(true); flush(); };
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    const t = setInterval(flush, 15000);
    flush();
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); clearInterval(t); };
  }, [key]);
  return { queue, add, flush, sending, online };
}

/** Loads a list, keeping a copy on the phone for when there is no signal. */
export function useCachedList(key, path) {
  const ck = `hq.field.list.${key}`;
  const [st, setSt] = useState(() => ({ data: store.get(ck, null), error: null, cached: true }));
  const load = async () => {
    try {
      const data = await api.get(path, null, { quiet: true });
      store.set(ck, data);
      setSt({ data, error: null, cached: false });
    } catch (e) {
      setSt((s) => ({ ...s, error: e, cached: true }));
    }
  };
  useEffect(() => { load(); }, [path]);
  const saved = (items) => {
    const data = store.get(ck, null);
    if (!data || !items.length) return;
    const by = Object.fromEntries(items.map((x) => [x.door, x.result]));
    const next = { ...data, doors: (data.doors || []).map((d) => (by[d.key] ? { ...d, result: by[d.key] } : d)) };
    store.set(ck, next);
    setSt((s) => ({ ...s, data: next }));
  };
  return { ...st, reload: load, saved };
}

function SyncPill({ q }) {
  const n = q.queue.length;
  if (!n) return html`<span class="fld-sync is-ok" role="status"><${Icon} name="circle-check" size=${16} />${q.online ? 'All saved' : 'Offline, nothing waiting'}</span>`;
  return html`<span class="fld-sync is-waiting" role="status">
    <${Icon} name=${q.online ? 'cloud-upload' : 'wifi-off'} size=${16} />
    ${q.sending ? 'Sending…' : `${n} waiting to sync`}
    ${q.online && !q.sending && html`<button type="button" class="fld-sync__btn" onClick=${q.flush}>Sync now</button>`}
  </span>`;
}

function sideLabel(side) { return side === 'odd' ? 'odd side' : side === 'even' ? 'even side' : ''; }

/** The whole phone canvassing flow. */
export function CanvassView({ cacheKey, path, sendPath, volunteer, backHref }) {
  useCss('/css/pages/field.css');
  const list = useCachedList(cacheKey, path);
  const q = useQueue(cacheKey, sendPath, list.saved);
  const [open, setOpen] = useState(null); // door key
  const [showScript, setShowScript] = useState(true);
  const data = list.data;
  useEffect(() => { if (data) keepForOffline(); }, [!!data]);

  // Results waiting on the phone count as done here.
  const local = useMemo(() => {
    const m = {};
    for (const r of q.queue) m[r.door] = r.result;
    return m;
  }, [q.queue]);

  if (!data) {
    if (list.error) {
      return html`<div class="fld-phone"><${EmptyState} icon="door-open" title="This walk list could not open">
        ${list.error.status === 0 ? 'There is no signal and this list was never opened on this phone. Try again with a connection.' : list.error.message}
      <//></div>`;
    }
    return html`<div class="fld-phone"><${Skeleton} lines=${8} /></div>`;
  }
  const doors = data.doors || [];
  const resultOf = (d) => local[d.key] || d.result;
  const done = doors.filter((d) => resultOf(d)).length;
  const labelOf = (code) => ((data.results || []).find((r) => r.value === code) || {}).label || code;

  if (open) {
    const i = doors.findIndex((d) => d.key === open);
    const door = doors[i];
    const nextDoor = () => {
      const after = doors.slice(i + 1).find((d) => !resultOf(d)) || doors.find((d) => !resultOf(d) && d.key !== open);
      setOpen(after ? after.key : null);
      window.scrollTo(0, 0);
    };
    return html`<div class="fld-phone">
      <div class="fld-phone__bar">
        <button type="button" class="fld-back" onClick=${() => setOpen(null)}><${Icon} name="chevron-left" size=${20} />List</button>
        <${SyncPill} q=${q} />
      </div>
      <${DoorForm} key=${open} door=${door} data=${data} labelOf=${labelOf}
        onSave=${(r) => { q.add(r); q.flush(); toast(`Saved: ${door.address}`, { tone: 'good' }); nextDoor(); }}
        onSkip=${nextDoor} />
    </div>`;
  }

  let lastStreet = null;
  return html`<div class="fld-phone">
    <div class="fld-phone__bar">
      ${backHref ? html`<a class="fld-back" href=${backHref}><${Icon} name="chevron-left" size=${20} />Back</a>` : html`<span></span>`}
      <${SyncPill} q=${q} />
    </div>
    <header class="fld-phone__head">
      <h1 class="fld-phone__title">${data.list.name}</h1>
      <p class="fld-muted">${(volunteer || data.volunteer) ? `For ${volunteer || data.volunteer}. ` : ''}${data.campaign && data.share ? `${data.campaign}. ` : ''}${num(done)} of ${plural(doors.length, 'door')} done${list.cached && list.error ? '. Offline copy' : ''}</p>
      <div class="fld-meter" role="img" aria-label=${`${done} of ${doors.length} doors done`}><span style=${{ width: `${doors.length ? Math.round((done / doors.length) * 100) : 0}%` }}></span></div>
    </header>
    ${!q.online && html`<${Callout} tone="warn" icon="wifi-off" title="No signal">Keep knocking. Results stay on this phone and send when you are back online.<//>`}
    <section class="fld-script">
      <button type="button" class="fld-script__toggle" aria-expanded=${showScript} onClick=${() => setShowScript(!showScript)}>
        <${Icon} name="clipboard-list" size=${18} />What to say<${Icon} name=${showScript ? 'chevron-up' : 'chevron-down'} size=${18} />
      </button>
      ${showScript && html`<p class="fld-script__text">${data.script}</p>`}
    </section>
    ${doors.some((d) => !resultOf(d)) && html`<${Button} full size="lg" icon="door-open" onClick=${() => setOpen((doors.find((d) => !resultOf(d)) || doors[0]).key)}>
      ${done ? 'Next door' : 'Start at the first door'}
    <//>`}
    <ol class="fld-doors">
      ${doors.map((d) => {
        const r = resultOf(d);
        const head = d.street + d.side;
        const show = head !== lastStreet;
        lastStreet = head;
        return html`${show && html`<li class="fld-doors__street" key=${`h${d.seq}`}>${d.street}${sideLabel(d.side) ? `, ${sideLabel(d.side)}` : ''}</li>`}
          <li key=${d.key}>
            <button type="button" class=${`fld-door${r ? ' is-done' : ''}`} onClick=${() => { setOpen(d.key); window.scrollTo(0, 0); }}>
              <span class="fld-door__n">${d.seq}</span>
              <span class="fld-door__text">
                <span class="fld-door__addr">${d.address}</span>
                <span class="fld-door__who">${d.voters.map((v) => v.name).join(', ')}</span>
              </span>
              ${r ? html`<${Badge} tone=${RESULT_TONE[r]}>${local[d.key] ? `${labelOf(r)} (not sent)` : labelOf(r)}<//>` : html`<${Icon} name="chevron-right" size=${20} />`}
            </button>
          </li>`;
      })}
    </ol>
    ${done === doors.length && doors.length > 0 && html`<${Callout} tone="good" title="Every door on this list is done">Thank you! ${q.queue.length ? 'Stay on this page until everything has synced.' : 'All results are saved.'}<//>`}
  </div>`;
}

function DoorForm({ door, data, labelOf, onSave, onSkip }) {
  const [who, setWho] = useState(() => door.voters.map((v) => v.id));
  const [result, setResult] = useState(null);
  const [support, setSupport] = useState(null);
  const [issues, setIssues] = useState([]);
  const [follow, setFollow] = useState([]);
  const [notes, setNotes] = useState('');
  const toggle = (arr, set, v) => set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const talked = result === 'talked';
  const save = () => {
    if (!result) { toast('Pick what happened at the door.', { tone: 'warn' }); return; }
    onSave({
      client_id: newId(), door: door.key, voter_ids: who.length === door.voters.length ? [] : who, result,
      support: talked ? support : null, issues: talked ? issues : [], follow: talked ? follow : [], notes: notes.trim() || null,
      at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    });
  };
  return html`<div class="fld-form">
    <header>
      <p class="fld-muted fld-small">Door ${door.seq}${door.result ? `. Last time: ${labelOf(door.result)}` : ''}</p>
      <h1 class="fld-phone__title">${door.address}</h1>
      <p class="fld-muted">${[door.city, door.zip].filter(Boolean).join(' ')}</p>
    </header>
    <fieldset class="fld-who">
      <legend>Who lives here</legend>
      ${door.voters.map((v) => html`<label key=${v.id} class=${`fld-person${who.includes(v.id) ? ' is-on' : ''}`}>
        <input type="checkbox" checked=${who.includes(v.id)} onChange=${() => toggle(who, setWho, v.id)} />
        <span class="fld-person__name">${v.name}</span>
        <span class="fld-person__meta">${[v.age ? `${v.age}` : null, v.party].filter(Boolean).join(' · ')}</span>
        ${v.support && html`<${Badge} tone="mint">Support ${v.support}<//>`}
      </label>`)}
      <p class="fld-muted fld-small">Untick anyone this result is not about.</p>
    </fieldset>
    <fieldset>
      <legend>What happened</legend>
      <div class="fld-results">
        ${(data.results || []).map((r) => html`<button type="button" key=${r.value} aria-pressed=${result === r.value}
          class=${`fld-result${result === r.value ? ' is-on' : ''}`} data-tone=${RESULT_TONE[r.value]} onClick=${() => setResult(r.value)}>${r.label}</button>`)}
      </div>
    </fieldset>
    ${talked && html`<fieldset>
      <legend>Support</legend>
      <div class="fld-support">
        ${SUPPORT.map((s) => html`<button type="button" key=${s.value} aria-pressed=${support === s.value} class=${`fld-sup${support === s.value ? ' is-on' : ''}`}
          onClick=${() => setSupport(support === s.value ? null : s.value)}>${s.label}</button>`)}
      </div>
    </fieldset>
    <fieldset>
      <legend>What they care about</legend>
      <div class="fld-chips">${(data.issues || []).map((i) => html`<${Chip} key=${i} selected=${issues.includes(i)} onClick=${() => toggle(issues, setIssues, i)}>${i}<//>`)}</div>
    </fieldset>
    <fieldset>
      <legend>Follow up</legend>
      <div class="fld-chips">${(data.follows || []).map((f) => html`<${Chip} key=${f.value} selected=${follow.includes(f.value)} onClick=${() => toggle(follow, setFollow, f.value)}>${f.label}<//>`)}</div>
    </fieldset>`}
    <label class="fld-notes"><span>Notes (optional)</span>
      <${Textarea} rows=${3} value=${notes} onInput=${setNotes} maxLength=${1000} placeholder="Anything the next person should know" />
    </label>
    <div class="fld-form__actions">
      <${Button} full size="lg" icon="check" onClick=${save} disabled=${!result || (who.length === 0)}>Save and go to the next door<//>
      <${Button} full variant="secondary" onClick=${onSkip}>Skip this door for now<//>
    </div>
  </div>`;
}

export function ago(iso) { return iso ? relTime(iso) : 'Not yet'; }
