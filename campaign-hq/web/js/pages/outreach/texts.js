// Texts (/inbox/texts): one-to-one texting. Everyone who wrote to us or was written to alone, newest first, and the
// talk beside it. `?person=` opens one (also someone nobody texted yet).

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { Page, Button, IconButton, Icon, Avatar, SearchInput, Segmented, Textarea, EmptyState, Skeleton, Callout, ChatBubble, usePhone, toast } from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery, Link } from '/js/lib/router.js';
import { phone as fmtPhone, relTime, dateTime, num } from '/js/lib/format.js';
import { PickPerson } from '../people/shared.js';
import { SetupStrip, SetupButton, noPictures, NO_PICTURES } from './parts.js';

export default function TextsPage() {
  useCss('/css/pages/people.css');
  const s = useSession();
  const small = usePhone();
  const { query: q = {} } = useRoute();
  const [find, setFind] = useState('');
  const [show, setShow] = useState('all');
  const [pick, setPick] = useState(false);
  const r = useApi('/api/outreach/threads', { params: { q: find || undefined, show: show === 'unread' ? 'unread' : undefined }, live: ['outreach.*'] });
  const setup = useApi('/api/outreach/setup');
  const items = (r.data && r.data.items) || [];
  const [looking, setLooking] = useState(false);
  const look = async () => {
    setLooking(true);
    try { const x = await api.post('/api/outreach/texts/refresh', {}); await Promise.all([r.reload(), setup.reload()]); if (!x.last_error) toast('Checked for new texts'); } catch { /* shown */ } finally { setLooking(false); }
  };
  const id = q.person || (!small && items[0] && items[0].id) || null;
  return html`<${Page} title="Texts" subtitle="One to one, from the campaign's number" wide class="pp" actions=${html`${setup.data && setup.data.sms && !setup.data.practice && html`<${IconButton} icon="refresh-cw" label="Check for new texts" disabled=${looking} onClick=${look} />`}<${SetupButton} setup=${setup.data} />${s.can('reply_inbox') && html`<${Button} variant="primary" icon="square-pen" onClick=${() => setPick(true)}>New text<//>`}`}>
    <${SetupStrip} setup=${setup.data} channel="sms" oneToOne />
    <div class=${`tx${id ? ' has-open' : ''}`}>
      <aside class="tx-list"><div class="tx-tools"><${SearchInput} value=${find} onInput=${setFind} placeholder="Search" />
          <${Segmented} size="sm" full label="Show" value=${show} onChange=${setShow} options=${[{ value: 'all', label: 'All' }, { value: 'unread', label: r.data && r.data.unread ? `Unread (${num(r.data.unread)})` : 'Unread' }]} /></div>
        ${!r.data ? html`<${Skeleton} lines=${6} />` : items.length ? html`<ul>${items.map((t) => html`<li key=${t.id}><button type="button" aria-current=${t.id === id ? 'true' : undefined} class=${t.unread ? 'is-new' : ''} onClick=${() => setQuery({ person: t.id })}>
            <${Avatar} name=${t.name} size=${36} /><span><strong>${t.name.startsWith('+') ? fmtPhone(t.name) : t.name}</strong><small>${t.last_way === 'out' ? 'You: ' : ''}${t.last}</small></span><time>${relTime(t.at)}</time></button></li>`)}</ul>`
          : html`<p class="pp-empty">${show === 'unread' ? 'All read.' : 'No texts yet.'}</p>`}</aside>
      <section class="tx-talk">${id ? html`<${Talk} key=${id} id=${id} canSend=${s.can('reply_inbox')} setup=${setup.data} small=${small} />` : html`<${EmptyState} icon="message-square" title="Pick someone">Their texts show here.<//>`}</section>
    </div>
    <${PickPerson} open=${pick} kind="person" title="Who do you want to text?" onClose=${() => setPick(false)} onPick=${(p) => { setPick(false); setQuery({ person: p.id }); }} />
  <//>`;
}

function Talk({ id, canSend, setup, small }) {
  const r = useApi(`/api/outreach/threads/${id}`, { live: ['outreach.*'] });
  const [text, setText] = useState('');
  const [img, setImg] = useState(null);
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  const file = useRef(null);
  const t = r.data;
  const n = t ? t.messages.length : 0;
  useEffect(() => { if (end.current) end.current.scrollTop = end.current.scrollHeight; }, [n]);
  if (r.error && !t) return html`<p class="pp-empty">${r.error.message}</p>`;
  if (!t) return html`<${Skeleton} lines=${6} />`;
  const send = async () => {
    if (busy || (!text.trim() && !img)) return;
    setBusy(true);
    try { const x = await api.post(`/api/outreach/threads/${id}`, { body: text, image_id: img ? img.id : undefined }); setText(''); setImg(null); if (x.practice) toast('Practice: this text did not really go out'); r.reload(); } catch { r.reload(); } finally { setBusy(false); }
  };
  const attach = async (f) => { if (!f) return; try { const u = await api.upload('/api/files', f, { fields: { purpose: 'flow_image' } }); setImg({ id: u.id, url: u.public_url || u.url }); } catch { /* shown */ } finally { file.current.value = ''; } };
  return html`<header>${small && html`<${IconButton} icon="chevron-left" label="Back to all texts" onClick=${() => setQuery({ person: null })} />`}<${Avatar} name=${t.name} size=${34} /><div><${Link} href=${`/people/${t.id}`}><strong>${t.name}</strong><//><small>${fmtPhone(t.phone)}${t.city ? `, ${t.city}` : ''}</small></div></header>
    <div class="tx-lines" ref=${end}>${t.messages.map((m) => html`<${ChatBubble} key=${m.id} side=${m.direction === 'in' ? 'in' : 'out'} text=${m.body} image=${m.image_url} time=${dateTime(m.at)} status=${m.direction === 'in' ? undefined : m.status} by=${m.blast ? 'broadcast' : undefined} />${m.error && html`<p class="tx-err">${m.error}</p>`}`)}
      ${!n && html`<p class="pp-empty">No texts with them yet.</p>`}</div>
    ${t.stopped ? html`<${Callout} tone="warn" icon="ban" title="They asked for no more texts">Only they can turn texts back on, by texting START.<//>`
      : !t.phone ? html`<${Callout} tone="info" title="No phone number">Add one on their contact page.<//>`
      : canSend && html`${!t.sms_ok && !t.messages.some((m) => m.direction === 'in') && html`<p class="tx-warn" role="status"><${Icon} name="info" size=${14} /> They never agreed to texts. Write only if they would expect it, like someone you met.</p>`}
        ${noPictures(setup) && html`<p class="tx-warn">${NO_PICTURES}</p>`}
        ${t.line_type === 'landline' && html`<${Callout} tone="warn" icon="phone-off" title="This number is a landline">A text will not reach it. Call them instead.<//>`}<form class="tx-box" onSubmit=${(e) => { e.preventDefault(); send(); }}>
        <input ref=${file} type="file" accept="image/png,image/jpeg,image/gif" hidden onChange=${(e) => attach(e.target.files[0])} />
        <${IconButton} icon="image" label="Add a picture" disabled=${noPictures(setup)} onClick=${() => file.current.click()} />
        <div>${img && html`<span class="tx-pic"><img src=${img.url} alt="" /><${IconButton} size="sm" icon="x" label="Remove picture" onClick=${() => setImg(null)} /></span>`}
          <${Textarea} rows=${1} autosize value=${text} onInput=${setText} placeholder="Text message" aria-label="Text message" maxLength=${1500} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey && !small) { e.preventDefault(); send(); } }} /></div>
        <${Button} type="submit" variant="primary" icon="send" loading=${busy} disabled=${(!text.trim() && !img) || (setup && !setup.sms && !setup.practice)} aria-label="Send">Send<//></form>`}`;
}
