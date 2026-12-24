// Pieces the two Emails screens share (the full one and the candidate's plain one): the words of an email with its
// attachments, attaching files, suggesting people while an address is typed, and Delete / Archive with Undo.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { bytes, plural } from '/js/lib/format.js';
import { Button, Icon, IconButton, Input, Sheet, Spinner, Tooltip, cx, toast } from '/js/ui/index.js';

// Plain text with http(s) and mailto links made clickable; everything else stays text.
const LINK = /\b(https?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?]|mailto:[^\s<>()"']+)/g;
export function linked(text) {
  const s = String(text || '');
  const out = [];
  let last = 0;
  for (const m of s.matchAll(LINK)) {
    if (m.index > last) out.push(s.slice(last, m.index));
    out.push(html`<a href=${m[0]} target="_blank" rel="noopener noreferrer nofollow">${m[0].replace(/^mailto:/, '')}</a>`);
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
export function LinkedText({ text }) { return html`<div class="mail-body">${linked(text)}</div>`; }

// ---- attachments on an email ----

/** Downloads a file. Fetched first, so a problem is said here instead of saving a file that is not one. */
async function download(url, name) {
  const r = await fetch(url, { headers: { 'X-HQ-Request': '1' } }).catch(() => null);
  if (!r || !r.ok) {
    const v = r ? await r.json().catch(() => null) : null;
    throw new Error(v?.error?.message || v?.message || 'The file did not come through. Check your connection and try again.');
  }
  const link = URL.createObjectURL(await r.blob());
  const a = document.createElement('a');
  a.href = link;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(link), 60000);
}

function OneFile({ m, f, onLook }) {
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState(false);
  const url = `/api/mail/messages/${m.id}/files/${f.index}`;
  const get = async () => {
    setBusy(true);
    try { await download(url, f.name); toast(`"${f.name}" downloaded`, { tone: 'good' }); } catch (e) { toast(e.message, { tone: 'bad' }); } finally { setBusy(false); }
  };
  const look = f.picture && m.can_open && !bad;
  return html`<li class="mail-file">
    ${look ? html`<button type="button" class="mail-file__pic" aria-label=${`Look at ${f.name}`} onClick=${() => onLook(f)}><img src=${`${url}?view=1`} alt="" loading="lazy" onError=${() => setBad(true)} /></button>`
      : html`<span class="mail-file__pic"><${Icon} name=${f.picture ? 'image' : 'file'} size=${22} /></span>`}
    <span class="mail-file__what"><b>${f.name}</b><span>${bytes(f.size)}${f.program ? '. This is a program, so it is not opened here.' : ''}</span></span>
    ${m.can_open && !f.program && html`<${Button} size="sm" icon="download" loading=${busy} aria-label=${`Download ${f.name}`} onClick=${get}>Download<//>`}
  </li>`;
}

/** What is attached to an email. `own`: it is the person's own, so the files can be opened. */
export function Files({ m, own }) {
  const load = own && !m.files_known;
  const r = useApi(load ? `/api/mail/messages/${m.id}/files` : null, { skip: !load, quiet: true });
  const [look, setLook] = useState(null);
  const files = r.data ? r.data.items : m.files || [];
  if (load && !r.data) {
    if (!m.attachments) return null; // a long email: its files (if any) show once it has been read
    return r.error ? html`<p class="mail-muted">The attachments did not load. <button type="button" class="mail-linkbtn" onClick=${r.reload}>Try again</button></p>`
      : html`<p class="mail-muted mail-wait" role="status"><${Spinner} size=${16} /> Getting the attachments</p>`;
  }
  if (!files.length) return null;
  return html`<ul class="mail-files" aria-label="Attachments">
    ${files.map((f) => html`<${OneFile} key=${f.index} m=${own ? m : { ...m, can_open: false }} f=${f} onLook=${setLook} />`)}
    ${!own && html`<li class="mail-muted">The files stay with the person who shared this. Ask them to forward it.</li>`}
    ${look && html`<${Sheet} open size="lg" onClose=${() => setLook(null)} title=${look.name}>
      <img class="mail-look" src=${`/api/mail/messages/${m.id}/files/${look.index}?view=1`} alt=${look.name} />
    <//>`}
  </ul>`;
}

// ---- attaching files ----

export const MAX_BYTES = 18.5e6;

/** Files chosen to go with an email: `{ list, add, remove, clear, error, pack }`. */
export function useAttached() {
  const [list, setList] = useState([]);
  const [error, setError] = useState('');
  const total = list.reduce((n, f) => n + f.size, 0);
  const add = (files) => {
    const next = [...list];
    let why = '';
    for (const f of files) {
      if (!f.size) why = `"${f.name}" is empty, so it was not attached.`;
      else if (next.length >= 20) why = 'That is more than 20 files. Send the rest in another email.';
      else if (next.reduce((n, x) => n + x.size, 0) + f.size > MAX_BYTES) why = `"${f.name}" makes this email too big. Email can carry about 18 MB. Share a big file with a link instead.`;
      else next.push(f);
    }
    setError(why);
    setList(next);
  };
  const pack = () => Promise.all(list.map((f) => new Promise((done, stop) => {
    const r = new FileReader();
    r.onload = () => done({ name: f.name, data: String(r.result).split(',')[1] || '' });
    r.onerror = () => stop(new Error(`"${f.name}" could not be read. Attach it again.`));
    r.readAsDataURL(f);
  })));
  return { list, total, error, add, pack, remove: (i) => { setError(''); setList(list.filter((_, n) => n !== i)); }, clear: () => { setError(''); setList([]); } };
}

/** The Attach button and the files chosen so far. */
export function Attach({ files, size, children }) {
  const input = useRef(null);
  return html`<div class="mail-attach">
    <input ref=${input} type="file" multiple class="hq-sr" tabindex="-1" aria-label="Files to attach"
      onChange=${(e) => { files.add([...e.currentTarget.files]); e.currentTarget.value = ''; }} />
    <${Button} icon="paperclip" size=${size} onClick=${() => input.current.click()}>Attach a file<//>
    ${children}
    ${files.list.length > 0 && html`<ul class="mail-chosen" aria-label="Files going with this email">
      ${files.list.map((f, i) => html`<li key=${`${f.name}${i}`}><${Icon} name="file" size=${16} /><span>${f.name}</span><i>${bytes(f.size)}</i><${IconButton} size="sm" icon="x" label=${`Take ${f.name} off`} onClick=${() => files.remove(i)} /></li>`)}
    </ul>`}
    ${files.error && html`<p class="mail-attach__err" role="alert">${files.error}</p>`}
  </div>`;
}

// ---- people while typing an address ----

/** The To box: suggests people from the person's own email. Commas go between several. */
export function PeopleInput({ value, onInput, autofocus, placeholder = 'name@example.com', ...rest }) {
  const known = useApi('/api/mail/contacts', { quiet: true });
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  const cut = value.lastIndexOf(',') + 1;
  const word = value.slice(cut).trim().toLowerCase();
  const there = value.slice(0, cut).toLowerCase();
  const hits = !on || !word ? [] : (known.data?.items || []).filter((p) => p.address !== word && !there.includes(p.address)
    && (p.address.startsWith(word) || ` ${p.name} ${p.address}`.toLowerCase().includes(` ${word}`))).slice(0, 5);
  useEffect(() => { setAt(0); }, [word]);
  const pick = (p) => { onInput(`${cut ? `${value.slice(0, cut)} ` : ''}${p.address}, `); setOn(false); };
  const key = (e) => {
    if (!hits.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length); }
    else if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); pick(hits[at] || hits[0]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOn(false); }
  };
  return html`<div class="mail-people">
    <${Input} ...${rest} value=${value} onInput=${(v) => { onInput(v); setOn(true); }} onKeyDown=${key} onBlur=${() => setTimeout(() => setOn(false), 150)}
      placeholder=${placeholder} autocomplete="off" inputmode="email" autofocus=${autofocus} role="combobox" aria-expanded=${hits.length > 0} />
    ${hits.length > 0 && html`<ul class="mail-people__list" role="listbox" aria-label="People you write with">
      ${hits.map((p, i) => html`<li key=${p.address} role="option" aria-selected=${i === at} class=${cx(i === at && 'is-on')} onMouseDown=${(e) => e.preventDefault()} onClick=${() => pick(p)}>
        <b>${p.name || p.address}</b>${p.name && html`<span>${p.address}</span>`}</li>`)}
    </ul>`}
  </div>`;
}

// ---- Delete and Archive ----

const DONE = { delete: 'Deleted', archive: 'Archived. It is out of your inbox, and still in your mailbox.' };

/** Moves a conversation to the Trash, or out of the inbox, and offers Undo. It is closed first; if the mailbox refuses,
 *  the reason is said and it is still in the list. */
export async function putAway(what, key, { leave, changed }) {
  await leave();
  let v;
  try { v = await api.post(`/api/mail/threads/${key}/${what}`, {}); } catch { return; }
  changed();
  toast(DONE[what], { duration: 10000, action: { label: 'Undo', onClick: async () => {
    try { await api.post('/api/mail/undo', { undo: v.undo }); toast('It is back', { tone: 'good' }); } catch { /* already said why */ }
    changed();
  } } });
}

/** Marks a conversation as new again. It is closed first: an open one counts as read. */
export async function markNew(key, { leave, changed }) {
  await leave();
  try { await api.patch(`/api/mail/threads/${key}`, { unread: true }); } catch { return; }
  toast('Marked as new', { tone: 'good' });
  changed();
}

/** Looks for new email when the page opens (the server does not look again if it just did). */
export function useCheckNow() {
  useEffect(() => { api.post('/api/mail/account/sync?quiet=1', {}, { quiet: true }).catch(() => {}); }, []);
}

// ---- several addresses, each with its own color ----

/** The colors an address can have (the server has the same list). */
export const COLORS = ['blue', 'red', 'green', 'yellow', 'purple', 'orange', 'teal', 'pink', 'brown', 'gray'];
export const shortName = (b) => b.label || b.address;

/** "Campaign" on the color of that address. */
export function BoxTag({ color, name, title }) {
  return html`<span class="mail-tag" data-mailc=${color} title=${title}>${name}</span>`;
}

/** All, then one big button per address in its color, with how many are unread. One that stopped updating says so on
 *  its own button. Nothing with a single address. `children`: what comes after them. */
export function Boxes({ boxes, value, onChange, unread, big, children }) {
  const n = (c) => (c ? html`<span class="mail-who__n" aria-label=${`${c} unread`}>${c}</span>` : null);
  if (boxes.length < 2 && !children) return null;
  return html`<div class=${cx('mail-who', big && 'is-big')} role="group" aria-label="Which address">
    ${boxes.length > 1 && html`<button type="button" class="mail-who__b" aria-pressed=${!value} onClick=${() => onChange('')}><b>All</b>${n(unread)}</button>
      ${boxes.map((b) => html`<button type="button" key=${b.id} class="mail-who__b" data-mailc=${b.color} aria-pressed=${value === b.id} title=${b.address} onClick=${() => onChange(b.id)}>
        <b>${shortName(b)}</b>${n(b.unread)}
        ${b.last_error ? html`<span class="mail-who__bad"><${Icon} name="circle-alert" size=${16} /> Not updating</span>` : b.getting ? html`<span class="mail-who__bad">Getting your email</span>` : ''}
      </button>`)}`}
    ${children}
  </div>`;
}

/** What a check found, in plain words: `{ good, text, errors: [{ id, address, error }] }`. */
function found(v) {
  const errors = v.results.filter((r) => r.error);
  const more = v.results.some((r) => r.more || r.checking);
  const some = errors.length < v.results.length;
  const text = v.new ? `${plural(v.new, 'new email')}.${more ? ' More is on the way.' : ''}`
    : !some ? '' : more ? 'Still checking. Your email shows up here by itself.'
    : errors.length ? 'Nothing new in your other email. Checked just now.' : 'Nothing new. Checked just now.';
  return { text, errors };
}

/** Looks in every address right now (or only `mailbox`), and says what came of it. */
export function useRefresh(done, mailbox) {
  const [r, setR] = useState({});
  const busy = useRef(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const go = async () => {
    if (busy.current) return;
    busy.current = true;
    clearTimeout(timer.current);
    setR({ busy: true });
    let next;
    try { next = found(await api.post(`/api/mail/account/sync${mailbox ? `?mailbox=${encodeURIComponent(mailbox)}` : ''}`, {}, { quiet: true })); } catch (e) { next = { text: e.message, bad: true, errors: [] }; }
    busy.current = false;
    setR(next);
    // "Just now" is only true for a while.
    timer.current = setTimeout(() => setR((x) => ({ ...x, text: '' })), 90000);
    done();
  };
  return { ...r, go };
}

const HINT = 'Emails not showing? Press Refresh';

/** The green Refresh button. `big`: the candidate's, with its words beside it; `point`: an arrow to it, for when there
 *  is nothing to see or the last check failed. */
export function Refresh({ r, big, point }) {
  return html`<div class=${cx('mail-refresh', big && 'is-big')}>
    <${Tooltip} text=${HINT}><button type="button" class=${cx('mail-refresh__btn', r.busy && 'is-busy')} aria-busy=${r.busy ? 'true' : undefined} onClick=${r.go}>
      <${Icon} name="refresh-cw" size=${big ? 26 : 18} /> ${r.busy ? 'Checking your email...' : 'Refresh'}</button><//>
    ${big && !r.busy && !r.text && html`<span class=${cx('mail-refresh__hint', point && 'is-pointing')}>${point && html`<${Icon} name="arrow-left" size=${28} />`}${HINT}</span>`}
    <span class=${cx('mail-refresh__said', r.bad && 'is-bad')} role="status">${!r.busy && r.text}</span>
  </div>`;
}

/** The addresses that have something to say after a check, or stopped updating by themselves. */
export function troubled(boxes, r) {
  return boxes.map((b) => ({ ...b, why: r.errors?.find((e) => e.id === b.id && b.last_error)?.error || (b.status === 'error' ? b.last_error : '') })).filter((b) => b.why);
}

/** Search in the mailboxes themselves, for email older than what is kept here. */
export function useDeepSearch(words, mailbox) {
  const [r, setR] = useState({});
  const key = `${words}|${mailbox || ''}`;
  const now = useRef(key);
  now.current = key;
  const mine = r.key === key ? r : {};
  const go = async () => {
    setR({ key, busy: true });
    let next;
    try { next = { key, ...(await api.post('/api/mail/search', { q: words, mailbox: mailbox || undefined }, { quiet: true })) }; } catch (e) { next = { key, error: e.message }; }
    if (now.current === key) setR(next);
  };
  return { ...mine, go };
}
