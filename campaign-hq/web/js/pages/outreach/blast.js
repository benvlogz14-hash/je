// One mass message (/outreach/:id): write it on the left, see it as they will on the right, and once it is out, how it
// is doing. Person to person: the texts are lined up and someone presses Send for each.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { Page, Card, Button, IconButton, Input, Textarea, Field, Segmented, Callout, Skeleton, EmptyState, PhoneFrame, ChatBubble, DateInput, TimeInput, List, ListRow, Badge, confirm, prompt, toast } from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, navigate, Link } from '/js/lib/router.js';
import { num, money, pct, plural, phone as fmtPhone, dateTime, todayKey } from '/js/lib/format.js';
import { localToIso } from '../automations/bc-parts.js';
import { Filters, tidy } from '../people/shared.js';
import { SetupStrip, StatusBadge, noPictures, NO_PICTURES } from './parts.js';

export default function BlastPage({ params }) {
  useCss('/css/pages/people.css');
  const s = useSession();
  const route = useRoute();
  const id = (params && params.id) || route.params.id;
  const r = useApi(`/api/outreach/blasts/${id}`, { live: ['outreach.*'] });
  const setup = useApi('/api/outreach/setup');
  const b = r.data;
  if (!b) return html`<${Page} title="Message" back="/outreach" class="pp">${r.error ? html`<${EmptyState} icon="megaphone" title="This message is gone">${r.error.message}<//>` : html`<${Skeleton} lines=${8} />`}<//>`;
  const can = s.can('send_broadcasts');
  return b.status === 'draft' && can ? html`<${Write} key=${id} b=${b} setup=${setup.data} reload=${r.reload} />` : html`<${Result} b=${b} setup=${setup.data} can=${can} reload=${r.reload} />`;
}

const FIELDS = ['name', 'subject', 'body', 'link_label', 'link_url', 'mode'];

function Write({ b, setup, reload }) {
  const sms = b.channel === 'sms';
  const [f, setF] = useState(() => ({ name: b.name, subject: b.subject || '', body: b.body, link_label: b.link_label || '', link_url: b.link_url || '', mode: b.mode, filter: b.filter || {} }));
  const [img, setImg] = useState(b.image_url);
  const [saved, setSaved] = useState(true);
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState({ date: todayKey(), time: '17:00' });
  const [busy, setBusy] = useState('');
  const box = useRef(null);
  const file = useRef(null);
  const last = useRef(JSON.stringify(f));
  const facets = useApi('/api/people/facets');
  const lists = useApi('/api/people/lists', { live: ['people.list.*'] });
  const [who, setWho] = useState(null);
  const shot = useApi(`/api/outreach/blasts/${b.id}/preview`);
  const up = (k) => (v) => setF((o) => ({ ...o, [k]: v }));
  const save = async (now = f) => {
    const t = JSON.stringify(now);
    if (t === last.current) return true;
    try { await api.patch(`/api/outreach/blasts/${b.id}`, { ...Object.fromEntries(FIELDS.map((k) => [k, now[k]])), filter: tidy(now.filter) }); last.current = t; setSaved(true); shot.reload(); return true; } catch { return false; }
  };
  useEffect(() => { if (JSON.stringify(f) === last.current) return undefined; setSaved(false); const t = setTimeout(() => save(f), 700); return () => clearTimeout(t); }, [f]);
  const fkey = JSON.stringify(tidy(f.filter));
  useEffect(() => { let on = true; api.post('/api/outreach/audience', { channel: b.channel, filter: JSON.parse(fkey) }).then((x) => on && setWho(x)).catch(() => {}); return () => { on = false; }; }, [fkey]);

  const put = (word) => { const el = box.current && box.current.querySelector('textarea'); const at = el ? el.selectionStart : f.body.length; up('body')(f.body.slice(0, at) + word + f.body.slice(el ? el.selectionEnd : at)); };
  const attach = async (x) => { if (!x) return; setBusy('pic'); try { const u = await api.upload('/api/files', x, { fields: { purpose: 'flow_image' } }); await api.patch(`/api/outreach/blasts/${b.id}`, { image_id: u.id }); setImg(u.public_url || u.url); } catch { /* shown */ } finally { setBusy(''); file.current.value = ''; } };
  const test = async () => {
    if (!(await save())) return;
    const to = await prompt({ title: 'Send a test', label: sms ? 'Your phone number' : 'Your email address', confirmLabel: 'Send test' });
    if (!to) return;
    try { const x = await api.post(`/api/outreach/blasts/${b.id}/test`, { to }); toast(x.practice ? 'Practice mode: a real test needs the sample data off' : 'Test sent'); } catch { /* shown */ }
  };
  const go = async () => {
    if (!(await save())) return;
    const at = later ? localToIso(when.date, when.time) : null;
    const yes = await confirm({ title: `${setup && setup.approval ? 'Ask for a yes to send' : 'Send'} this to ${plural(who.reach, 'person', 'people')}?`, body: `${later ? `It goes out ${dateTime(at)}. ` : ''}${setup && setup.approval ? 'The candidate or an admin says yes first.' : ''}${setup && setup.practice ? ' Practice: nothing really goes out.' : ''}`, confirmLabel: setup && setup.approval ? 'Ask' : 'Send' });
    if (!yes) return;
    setBusy('send');
    try { await api.post(`/api/outreach/blasts/${b.id}/send`, { send_at: at }); reload(); } catch { /* shown */ } finally { setBusy(''); }
  };
  const drop = async () => { if (await confirm({ title: 'Delete this draft?', confirmLabel: 'Delete', danger: true })) { try { await api.del(`/api/outreach/blasts/${b.id}`); navigate('/outreach'); } catch { /* shown */ } } };
  const p = shot.data;
  const texts = who && p && sms ? who.reach * p.segments : 0;

  return html`<${Page} title=${sms ? 'New text' : 'New email'} subtitle=${saved ? 'Saved' : 'Saving'} back="/outreach" wide class="pp" actions=${html`<${IconButton} icon="trash-2" label="Delete draft" onClick=${drop} /><${Button} icon="send" onClick=${test}>Send a test<//>`}>
    <${SetupStrip} setup=${setup} channel=${b.channel} />
    ${b.note && html`<${Callout} tone="warn" title=${b.note} />`}
    <div class="wr"><div class="wr-form">
      <${Card}><div class="pp-form"><${Field} label="Name" hint="Only your team sees this."><${Input} value=${f.name} onInput=${up('name')} /><//>
        <div><h3>Who gets it</h3><div class="pp-bar pp-bar--in"><${Filters} value=${f.filter} set=${(x) => setF((o) => ({ ...o, filter: tidy({ ...o.filter, ...x }) }))} facets=${facets.data} lists=${lists.data} /></div>
          <${Who} who=${who} sms=${sms} /></div></div><//>
      <${Card}><div class="pp-form">
        ${!sms && html`<${Field} label="Subject"><${Input} value=${f.subject} onInput=${up('subject')} maxLength=${200} /><//>`}
        <div ref=${box}><${Field} label="Message"><${Textarea} rows=${sms ? 4 : 9} autosize value=${f.body} onInput=${up('body')} maxLength=${sms ? 1500 : 50000} /><//></div>
        <div class="pp-row"><${Button} size="sm" icon="user" onClick=${() => put('{first_name}')}>First name<//>
          <input ref=${file} type="file" accept="image/png,image/jpeg,image/gif" hidden onChange=${(e) => attach(e.target.files[0])} />
          <${Button} size="sm" icon="image" loading=${busy === 'pic'} disabled=${sms && noPictures(setup)} onClick=${() => file.current.click()}>${img ? 'Change picture' : 'Add a picture'}<//>
          ${img && html`<${Button} size="sm" variant="ghost" onClick=${async () => { try { await api.patch(`/api/outreach/blasts/${b.id}`, { image_id: '' }); setImg(null); } catch { /* shown */ } }}>Remove picture<//>`}</div>
        ${sms && noPictures(setup) && html`<p class="pp-empty">${NO_PICTURES}</p>`}
        <div class="pp-two"><${Field} label="Link" optional hint="Use your ActBlue link and gifts from this message are counted here."><${Input} value=${f.link_url} onInput=${up('link_url')} placeholder="https://" /><//>
          ${!sms && html`<${Field} label="Button words" optional><${Input} value=${f.link_label} onInput=${up('link_label')} placeholder="Chip in" /><//>`}</div></div><//>
      <${Card}><div class="pp-form">
        ${sms && html`<div><${Segmented} full label="How to send" value=${f.mode} onChange=${up('mode')} options=${[{ value: 'all', label: 'All at once' }, { value: 'one', label: 'Person to person' }]} />
          <p class="pp-empty">${f.mode === 'one' ? 'The texts are lined up and someone on your team presses Send for each one.' : `About one a second, only between ${setup ? setup.hours.from : 9} AM and ${setup ? setup.hours.to - 12 : 8} PM.`}${setup && setup.practice ? ' Practice sends go at any hour, because nothing really goes out.' : ''}</p></div>`}
        <div class="pp-row"><${Segmented} size="sm" label="When" value=${later ? 'later' : 'now'} onChange=${(v) => setLater(v === 'later')} options=${[{ value: 'now', label: 'Now' }, { value: 'later', label: 'Later' }]} />
          ${later && html`<${DateInput} value=${when.date} min=${todayKey()} onChange=${(v) => setWhen((o) => ({ ...o, date: v }))} aria-label="Day" /><${TimeInput} value=${when.time} onChange=${(v) => setWhen((o) => ({ ...o, time: v }))} aria-label="Time" />`}</div>
        <${Button} full size="lg" variant="primary" icon="send" loading=${busy === 'send'} disabled=${!who || !who.reach || (!f.body.trim() && !img)} onClick=${go}>${setup && setup.approval ? 'Ask for a yes' : later ? 'Schedule it' : 'Send it'}<//></div><//>
    </div>
    <aside class="wr-see"><${Shot} b=${b} p=${p} img=${img} />
      ${sms && p && html`<p>${plural(p.segments, 'text')} each${texts ? `, ${num(texts)} in all, about $${(texts * (img ? 0.032 : 0.0128)).toFixed(2)}` : ''}</p>`}<p class="pp-empty">Who paid and how to opt out are added for you. Prices are a guide; Twilio's own list decides.</p></aside></div>
  <//>`;
}

function Who({ who, sms }) {
  const left = who ? [[who.landlines, who.landlines === 1 ? 'landline' : 'landlines'], [who.not_agreed, 'who never agreed to texts'], [who.stopped, 'who opted out'], [who.no_address, sms ? 'with no number' : 'with no email']].filter(([n]) => n > 0) : [];
  return html`<p class="wr-who"><strong>${who ? num(who.reach) : '…'}</strong> will get it${left.length ? html`<span>. Left out: ${left.map(([n, t]) => `${num(n)} ${t}`).join(', ')}</span>` : ''}${who && who.matched === 0 && html`<span>. No contacts match yet. <${Link} href="/people">Add or import people<//> first, or change the choices above.</span>`}</p>`;
}

function Shot({ b, p, img }) {
  if (!p) return html`<${Skeleton} h=${300} />`;
  if (b.channel === 'sms') return html`<${PhoneFrame} title="Campaign"><${ChatBubble} side="in" text=${p.text} image=${img} /><//>`;
  return html`<div class="wr-mail"><strong>${p.subject || 'No subject yet'}</strong>${img && html`<img src=${img} alt="" />`}<p>${p.text}</p></div>`;
}

function Result({ b, setup, can, reload }) {
  const sms = b.channel === 'sms';
  const st = b.stats;
  const shot = useApi(`/api/outreach/blasts/${b.id}/preview`);
  const act = async (what, ask) => { if (ask && !(await confirm(ask))) return; try { await api.post(`/api/outreach/blasts/${b.id}/${what}`, {}); reload(); } catch { /* shown */ } };
  const copy = async () => { try { const x = await api.post('/api/outreach/blasts', { channel: b.channel, mode: b.mode, name: `${b.name} (copy)`, subject: b.subject || '', body: b.body, image_id: b.image_id || '', link_label: b.link_label || '', link_url: b.link_url || '', filter: b.filter }); navigate(`/outreach/${x.id}`); } catch { /* shown */ } };
  const total = Math.max(1, st.total);
  // Before it goes out there are no results yet, so say who it is for.
  const [who, setWho] = useState(null);
  const ahead = can && ['waiting', 'scheduled'].includes(b.status);
  useEffect(() => { if (ahead) api.post('/api/outreach/audience', { channel: b.channel, filter: b.filter || {} }).then(setWho).catch(() => {}); }, [ahead]);
  const tiles = [['sky', 'Sent', st.sent, st.sent / total], ['mint', 'Delivered', st.delivered, st.delivered / Math.max(1, st.sent)], ...(sms ? [['peach', 'Replied', st.replies, st.replies / Math.max(1, st.sent)]] : [['lavender', 'Opened', st.opened, st.opened / Math.max(1, st.sent)], ['butter', 'Clicked', st.clicked, st.clicked / Math.max(1, st.sent)]]), ...(st.raised_cents != null ? [['mint', 'Raised', money(st.raised_cents), null, plural(st.gifts, 'gift')]] : []), ['rose', 'Opted out', st.opt_outs, st.opt_outs / Math.max(1, st.sent)], ['slate', 'Not delivered', st.failed, st.failed / total]];
  const live = ['sending', 'paused'].includes(b.status);
  return html`<${Page} title=${b.name} subtitle=${b.send_at && !b.started_at ? `Goes out ${dateTime(b.send_at)}` : b.started_at ? `Started ${dateTime(b.started_at)}` : sms ? 'Text' : 'Email'} back="/outreach" wide class="pp" actions=${can && html`
      ${b.status === 'sending' && html`<${Button} icon="pause" onClick=${() => act('pause')}>Pause<//>`}${b.status === 'paused' && html`<${Button} variant="primary" icon="play" onClick=${() => act('resume')}>Resume<//>`}
      ${['waiting', 'scheduled', 'sending', 'paused'].includes(b.status) && html`<${Button} variant="danger" onClick=${() => act('cancel', { title: b.started_at ? 'Stop this for good?' : 'Take it back to a draft?', body: b.started_at ? 'What already went out stays out.' : '', confirmLabel: b.started_at ? 'Stop it' : 'Back to draft', danger: true })}>${b.started_at ? 'Stop' : 'Cancel'}<//>`}
      <${Button} icon="copy" onClick=${copy}>Make a copy<//>`}>
    ${b.practice && html`<${Callout} tone="info" icon="flask-conical" title="Practice: nothing really went out">${sms && b.mode !== 'one' ? 'Practice sends go at any hour. Real texts only go between 9 AM and 8 PM.' : ''}<//>`}
    ${b.note && html`<${Callout} tone="warn" title=${b.note} />`}
    <div class="wr"><div class="wr-form">
      <div class="pp-row"><${StatusBadge} b=${b} />${live && html`<span>${num(st.waiting)} left of ${num(st.total)}</span>`}</div>
      ${ahead && who && html`<${Who} who=${who} sms=${sms} />`}
      ${b.status === 'waiting' && html`<p>Nothing goes out until the candidate or an admin says yes under <${Link} href="/team/approvals">Team, Approvals<//>.</p>`}
      ${live && html`<div class="ls-meter" data-tone="peach"><i style=${{ width: `${100 - (100 * st.waiting) / total}%` }}></i></div>`}
      ${b.mode === 'one' && b.status === 'sending' && can && html`<${OneByOne} b=${b} />`}
      ${b.started_at && html`<div class="rs">${tiles.map(([t, l, n, part, note]) => html`<div key=${l} data-tone=${t}><span>${l}</span><strong>${note ? n : num(n)}</strong>${!note && html`<i><u style=${{ width: `${Math.min(100, part * 100)}%` }}></u></i>`}<small>${note || pct(part, part > 0 && part < 0.01 ? 1 : 0)}</small></div>`)}</div>`}
      ${b.recipients && b.recipients.length > 0 && html`<${Card} title="Who got it" flush><${List} inset=${false}>${b.recipients.slice(0, 60).map((x) => html`<${ListRow} key=${x.id} title=${x.name || x.address} subtitle=${x.error || (sms ? fmtPhone(x.address) : x.address)} trailing=${html`<${Badge} tone=${{ failed: 'rose', blocked: 'slate', opened: 'lavender', clicked: 'butter', delivered: 'mint' }[x.status] || 'sky'}>${{ queued: 'Waiting', sending: 'Sending', sent: 'Sent', delivered: 'Delivered', opened: 'Opened', clicked: 'Clicked', failed: 'Not delivered', blocked: 'Left out' }[x.status]}<//>`} href=${x.person_id ? `/people/${x.person_id}` : undefined} />`)}<//><//>`}
    </div><aside class="wr-see"><${Shot} b=${b} p=${shot.data} img=${b.image_url} /></aside></div>
  <//>`;
}

function OneByOne({ b }) {
  const r = useApi(`/api/outreach/blasts/${b.id}/next`, { live: ['outreach.*'] });
  const [busy, setBusy] = useState(false);
  const n = r.data && r.data.next;
  if (!n) return null;
  const go = async (skip) => { setBusy(true); try { await api.post(`/api/outreach/blasts/${b.id}/next`, { message_id: n.message_id, skip }); } catch { /* shown */ } finally { await r.reload(); setBusy(false); } };
  return html`<${Card} tone="peach"><div class="p2p"><p>${num(r.data.left)} left</p><h2>${n.name}</h2><small>${fmtPhone(n.address)}</small><blockquote>${n.text}</blockquote>
    <div class="pp-row"><${Button} onClick=${() => go(true)} disabled=${busy}>Skip<//><${Button} size="lg" variant="primary" icon="send" loading=${busy} onClick=${() => go(false)}>Send to ${n.name.split(' ')[0]}<//></div></div><//>`;
}
