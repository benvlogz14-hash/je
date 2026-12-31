// Follow-ups (/followups, and Fundraising, Follow-ups): the messages written after a call time. Look them over, fix or
// skip any, press Send all. Below: people there is no way to write to, and what has gone. The team also sets the words
// here, and which kinds may go by themselves. Data: /api/followups (crates/followups).

import { html, useState, useEffect, useMemo } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useSession } from '/js/lib/store.js';
import { useLeaveGuard } from '/js/lib/router.js';
import { money, moneyCompact, plural, time, dateTime, relTime, phone as phoneText } from '/js/lib/format.js';
import {
  Page, Card, Section, Button, Icon, Badge, Banner, EmptyState, Skeleton, Sheet, Field, Input, Textarea, Toggle, Segmented, Select, Stat, Grid, toast,
} from '/js/ui/index.js';
import { OUTCOMES, outcomeOf, said } from './shared.js';

const KIND = { promised: 'thank-yous for a promise', voicemail: 'messages after a voicemail', callback: 'messages before a call back', talked: 'thank-yous after a talk', declined: 'messages after a no', gave: 'thank-yous for a gift' };
const address = (x) => (x.channel === 'sms' ? phoneText(x.address) : x.address);
const ready = (x) => x.status === 'waiting' || x.status === 'failed';

export default function FollowupsPage() {
  useCss('/css/pages/followups.css');
  const session = useSession();
  const q = useApi('/api/followups', { live: ['followups.changed', 'mail.inbox.changed'] });
  const d = q.data;
  const [setup, setSetup] = useState(false);
  const [busy, setBusy] = useState('');
  const [edit, setEdit] = useState(null); // the one being changed, and its words: { id, subject, body }
  // "queued" times pass on their own.
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) q.reload(); }, 20000); return () => clearInterval(t); }, [q.reload]);
  const items = (d && d.items) || [];
  const editing = edit && items.some((x) => x.id === edit.id && !['sending', 'writing'].includes(x.status));
  useLeaveGuard(!!(editing && items.some((x) => x.id === edit.id && (edit.body !== x.body || edit.subject !== (x.subject || '')))));
  const waiting = items.filter(ready);
  const writing = items.filter((x) => x.status === 'writing');
  const unsure = items.filter((x) => x.status === 'check');
  const soon = items.filter((x) => x.status === 'queued' && x.auto);
  const going = items.filter((x) => x.status === 'sending' || (x.status === 'queued' && !x.auto));
  const later = going.filter((x) => x.send_at && Date.parse(x.send_at) - Date.now() > 60000);
  const needMail = d && !d.practice && d.why_no_email && waiting.some((x) => x.channel === 'email');

  const act = async (what, fn) => { setBusy(what); try { await fn(); await q.reload(); } catch { /* toast */ } setBusy(''); };
  const sendAll = () => act('send', async () => {
    const r = await api.post('/api/followups/send', { items: waiting.map((x) => ({ id: x.id, seen: x.rev })) });
    if (r.changed) toast(`${plural(r.changed, 'message')} changed while you were looking, so ${r.changed === 1 ? 'it was' : 'they were'} not sent.`, { tone: 'warn' });
  });
  const stop = () => act('stop', async () => { const r = await api.post('/api/followups/stop', {}); toast(r.stopped ? `Stopped. ${plural(r.stopped, 'message')} did not go.` : 'They had already gone.', { tone: r.stopped ? 'good' : 'warn' }); });
  const skip = (x) => act(x.id, async () => {
    await api.post(`/api/followups/drafts/${x.id}/skip`, {});
    toast(`Nothing will go to ${x.name}`, { action: { label: 'Undo', onClick: () => api.post(`/api/followups/drafts/${x.id}/back`, {}).then(q.reload, () => {}) } });
  });
  // One that would go by itself is held first, so the old words can't leave while the new ones are typed.
  const change = (x) => act(x.id, async () => {
    if (x.status === 'queued') await api.post(`/api/followups/drafts/${x.id}/back`, {});
    setEdit({ id: x.id, subject: x.subject || '', body: x.body });
  });
  const write = () => act('write', async () => { const r = await api.post('/api/followups/write', {}); if (!r.written) toast('There was nothing new to write.'); });

  const card = (x) => html`<${Message} key=${x.id} x=${x} busy=${busy === x.id} edit=${editing && edit.id === x.id ? edit : null} setEdit=${setEdit} onChange=${() => change(x)} onSkip=${() => skip(x)} reload=${q.reload} />`;
  return html`<${Page} title="After your calls" subtitle=${waiting.length ? 'Look these over, then press Send all.' : 'A message is written for each person you call.'} class="fu-page"
      actions=${d && d.can_edit && html`<${Button} icon="settings" onClick=${() => setSetup(true)}>${session.simple ? 'Settings' : 'Words and settings'}<//>`}>
    ${!d && !q.error && html`<${Skeleton} h=${180} /><${Skeleton} h=${180} />`}
    ${!d && q.error && html`<${EmptyState} icon="circle-alert" title="This did not open" action=${html`<${Button} variant="primary" onClick=${q.reload}>Try again<//>`}>Check the internet connection, then try again.<//>`}
    ${d && html`<div class="fu-list">
      ${d.practice && html`<${Banner} tone="info" title="Practice">These people are made up, so nothing really goes out.<//>`}
      ${needMail && html`<${Banner} tone="warn" title="Your email is not ready" action=${html`<${Button} variant="primary" href="/inbox/email">Open Emails<//>`}>${d.why_no_email}<//>`}
      ${!d.donate_link && waiting.some((x) => x.outcome === 'promised') && html`<${Banner} tone="warn" title="There is no donate link yet">
        ${session.simple ? 'Ask your team to add the ActBlue page, so people who promised can give in one press.' : 'Add your ActBlue page in Settings, Campaign, so people who promised can give in one press.'}<//>`}
      ${d.suggest && html`<${Suggest} kind=${d.suggest} reload=${q.reload} />`}
      ${d.unwritten > 0 && html`<${Banner} tone="info" title=${`${plural(d.unwritten, 'call')} written down, with no message yet`}
        action=${html`<${Button} variant="primary" loading=${busy === 'write'} onClick=${write}>Write them now<//>`}>Finished calling? Press the button.<//>`}
      ${going.length > 0 && html`<div class="fu-going" data-tone="mint" role="status">
        <span class="fu-going__dot" aria-hidden="true"></span>
        <div><strong>${later.length === going.length ? `${plural(later.length, 'text')} will go at ${dateTime(later[0].send_at)}` : `Sending ${plural(going.length, 'message')}`}</strong>
          <span>${later.length === going.length ? 'Texts only go between 9 AM and 8 PM.' : 'You can keep working.'}</span></div>
        ${going.some((x) => x.status === 'queued') && html`<${Button} loading=${busy === 'stop'} onClick=${stop}>Stop<//>`}
      </div>`}
      ${soon.length > 0 && html`<${Section} title="Going by themselves" action=${html`<${Button} size="sm" loading=${busy === 'stop'} onClick=${stop}>Stop these<//>`}>
        <div class="fu-list">${soon.map(card)}</div><//>`}
      ${unsure.length > 0 && html`<${Section} title="Did these go?" subtitle="Look in your Sent mail first, so nobody gets the same message twice."><div class="fu-list">${unsure.map(card)}</div><//>`}
      ${writing.length > 0 && html`<p class="fu-writing" role="status">Adding what you noted to ${plural(writing.length, 'message')}...</p>`}
      ${writing.map(card)}
      ${waiting.map(card)}
      ${items.length === 0 && html`<${EmptyState} icon="check" tone="mint" title=${d.sent.some((x) => x.status === 'sent') ? 'All done' : 'Nothing here yet'}>
        ${d.sent.some((x) => x.status === 'sent') ? 'Everything after your calls has gone.' : 'During call time, tap what happened on each call. When you press Finish calls, the messages are here.'}<//>`}
      ${d.none.length > 0 && html`<${Section} title="No message for these"><div class="fu-list">${d.none.map((x) => html`<${NoWay} key=${x.id} x=${x} reload=${q.reload} />`)}</div><//>`}
      ${d.sent.some((x) => x.status === 'sent') && html`<details class="fu-sent"><summary>${plural(d.sent.filter((x) => x.status === 'sent').length, 'message')} sent this week</summary>
        <ul>${d.sent.map((x) => html`<${Sent} key=${x.id} x=${x} />`)}</ul></details>`}
      ${!session.simple && html`<${Week} />`}
    </div>
    ${waiting.length > 0 && !editing && html`<div class="fu-bar"><${Button} size="lg" variant="primary" icon="send" loading=${busy === 'send'} disabled=${needMail} onClick=${sendAll}>
      ${waiting.length === 1 ? 'Send it' : `Send all ${waiting.length}`}<//>
      ${d.from && !d.practice && waiting.some((x) => x.channel === 'email') && html`<span class="fu-bar__from">From ${d.from.address}</span>`}</div>`}`}
    ${setup && d && html`<${Setup} d=${d} simple=${session.simple} onClose=${() => { setSetup(false); q.reload(); }} />`}
  <//>`;
}

function Message({ x, busy, edit, setEdit, onChange, onSkip, reload }) {
  const o = outcomeOf(x.outcome);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try { await api.patch(`/api/followups/drafts/${x.id}`, { subject: x.channel === 'email' ? edit.subject : undefined, body: edit.body }); setEdit(null); await reload(); } catch { /* toast */ }
    setSaving(false);
  };
  const locked = x.status === 'sending' || x.status === 'writing';
  return html`<article class=${`fu-card${edit ? ' is-open' : ''}`} data-tone=${o.tone} aria-label=${`Message to ${x.name}`}>
    <header class="fu-card__top">
      <span class="hq-tile" aria-hidden="true"><${Icon} name=${o.icon} size=${20} /></span>
      <div><h3>${x.name}</h3><p>${said(x)}. ${x.channel === 'sms' ? 'Text to' : 'Email to'} ${address(x)}</p></div>
      ${x.status === 'queued' && x.auto && html`<${Badge} tone="butter">Goes at ${time(x.send_at)}<//>`}
    </header>
    ${x.error && html`<p class="fu-card__warn" role="alert"><${Icon} name="circle-alert" size=${18} />${x.error}</p>`}
    ${x.hold && !x.error && html`<p class="fu-card__hold">Waiting for you: ${x.hold.charAt(0).toLowerCase()}${x.hold.slice(1)}</p>`}
    ${edit ? html`<div class="fu-card__edit">
      ${x.channel === 'email' && html`<${Field} label="Subject"><${Input} value=${edit.subject} onInput=${(subject) => setEdit((e) => ({ ...e, subject }))} maxlength="200" /><//>`}
      <${Field} label="Message"><${Textarea} value=${edit.body} onInput=${(body) => setEdit((e) => ({ ...e, body }))} rows=${x.channel === 'email' ? 12 : 5} maxLength=${x.channel === 'email' ? 5000 : 1000} /><//>
      <div class="fu-card__acts"><${Button} variant="primary" icon="check" loading=${saving} onClick=${save}>Save<//><${Button} onClick=${() => setEdit(null)}>Cancel<//></div>
    </div>` : html`
      ${x.channel === 'email' && html`<p class="fu-card__subject">${x.subject}</p>`}
      <div class="fu-card__body">${x.body}</div>
      ${x.note && html`<p class="fu-card__note"><strong>Your note, not sent:</strong> ${x.note}</p>`}
      ${!locked && html`<div class="fu-card__acts">
        <${Button} icon="pencil" onClick=${onChange}>Change<//>
        <${Button} variant="ghost" loading=${busy} onClick=${onSkip}>Don't send<//>
        ${x.status === 'check' && html`<${Button} variant="ghost" icon="send" onClick=${async () => { try { await api.post('/api/followups/send', { items: [{ id: x.id, seen: x.rev }] }); reload(); } catch { /* toast */ } }}>It did not go. Send it<//>`}
      </div>`}`}
  </article>`;
}

/** No email and no OK to text: one box to put that right. */
function NoWay({ x, reload }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const can = !x.email && !x.leave_alone;
  const save = async (e) => {
    e.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    try { await api.patch(`/api/followups/results/${x.id}`, { email: email.trim() }); await reload(); } catch { /* toast */ }
    setBusy(false);
  };
  return html`<div class="fu-none"><div><strong>${x.name}</strong><span>${said(x)}. ${x.why_none}</span></div>
    ${can && html`<form onSubmit=${save}><${Input} type="email" value=${email} onInput=${setEmail} placeholder="Their email" aria-label=${`Email for ${x.name}`} />
      <${Button} type="submit" loading=${busy} disabled=${!email.trim()}>Write<//></form>`}</div>`;
}

function Sent({ x }) {
  const [open, setOpen] = useState(false);
  return html`<li><button type="button" aria-expanded=${open} onClick=${() => setOpen(!open)}>
      <span><strong>${x.name}</strong>${x.status === 'skipped' ? 'Not sent' : `${x.channel === 'sms' ? 'Text' : 'Email'}, ${relTime(x.sent_at)}${x.auto ? ', by itself' : ''}`}</span>
      <${Icon} name=${open ? 'chevron-up' : 'chevron-down'} size=${18} /></button>
    ${open && html`<div class="fu-card__body">${x.subject ? `${x.subject}\n\n` : ''}${x.body}</div>`}</li>`;
}

/** Ten in a row went without a word changed. */
function Suggest({ kind, reload }) {
  const [gone, setGone] = useState(() => { try { return localStorage.getItem(`hq.fu.no.${kind}`) === '1'; } catch { return false; } });
  if (gone) return null;
  const yes = async () => { try { await api.patch('/api/followups/settings', { kind, auto: true }); toast('Done. You can stop any of them for ten minutes after your calls.', { tone: 'good' }); reload(); } catch { /* toast */ } };
  const no = () => { try { localStorage.setItem(`hq.fu.no.${kind}`, '1'); } catch { /* not remembered */ } setGone(true); };
  return html`<${Banner} tone="info" title="Want these to go by themselves?" action=${html`<${Button} variant="primary" onClick=${yes}>Yes<//><${Button} variant="ghost" onClick=${no}>No<//>`}>
    You sent the last ten ${KIND[kind]} without changing a word. Anything unusual would still wait for you.<//>`;
}

/** Seven days in numbers, for the team. */
function Week() {
  const { data } = useApi('/api/followups/team', { quiet: true, live: ['followups.changed'] });
  if (!data || !data.people.length) return null;
  const sum = (k) => data.people.reduce((a, p) => a + (p[k] || 0), 0);
  return html`<${Section} title="The last 7 days" subtitle="Everyone's calls that were written down">
    <${Grid} min=${160} cols=${4}>
      <${Stat} label="Calls" icon="phone-call" tone="lavender" value=${String(sum('calls'))} />
      <${Stat} label="Promised" icon="handshake" tone="butter" value=${moneyCompact(sum('cents'))} sub=${plural(sum('promised'), 'promise')} />
      <${Stat} label="Messages sent" icon="send" tone="sky" value=${String(sum('sent'))} sub=${sum('waiting') ? `${sum('waiting')} waiting` : 'None waiting'} />
      <${Stat} label="Given from these" icon="hand-coins" tone="mint" value=${money(data.raised_cents)} sub=${`${plural(data.gifts, 'gift')} in all`} />
    <//>
    ${data.people.length > 1 && html`<${Card} flush><ul class="fu-who-list">${data.people.map((p) => html`<li key=${p.name}><strong>${p.name}</strong><span>${plural(p.calls, 'call')}, ${p.sent} sent${p.waiting ? `, ${p.waiting} waiting` : ''}</span></li>`)}</ul><//>`}
  <//>`;
}

function Setup({ d, simple, onClose }) {
  const { data, reload } = useApi('/api/followups/settings');
  const [edit, setEdit] = useState(null);
  const change = async (x) => { try { await api.patch('/api/followups/settings', x); await reload(); } catch { await reload(); } };
  const kinds = (data && data.kinds) || [];
  const kind = edit && kinds.find((k) => k.id === edit);
  if (kind) return html`<${Words} k=${kind} onClose=${() => setEdit(null)} onSaved=${async () => { await reload(); setEdit(null); }} />`;
  return html`<${Sheet} open onClose=${onClose} size="lg" title="Messages after calls" subtitle="What is written, how it goes, and whether you look first" footer=${html`<${Button} variant="primary" onClick=${onClose}>Done<//>`}>
    ${!data ? html`<${Skeleton} h=${300} />` : html`<div class="fu-set">
      ${d.boxes.length > 1 && html`<${Field} label="Emails go from"><${Select} value=${d.from ? d.from.id : ''} options=${d.boxes.map((b) => ({ value: b.id, label: b.address }))}
        onChange=${async (id) => { try { await api.post('/api/followups/from', { id }); toast('Saved', { tone: 'good' }); } catch { /* toast */ } }} /><//>`}
      ${kinds.map((k) => { const o = outcomeOf(k.id); return html`<section key=${k.id} class="fu-kind" data-tone=${o.tone}>
        <${Toggle} checked=${k.on} label=${html`<span class="fu-kind__name"><${Icon} name=${o.icon} size=${18} />${o.label}</span>`} onChange=${(on) => change({ kind: k.id, on })} />
        ${k.on && html`<div class="fu-kind__rows">
          <${Toggle} checked=${k.auto} disabled=${!data.can_auto && !k.auto} label="Send by itself" onChange=${(auto) => change({ kind: k.id, auto })}
            hint=${k.auto ? 'Ten minutes after your calls. Notes, big promises and new addresses still wait for you.' : data.can_auto ? 'Off: you look first, then press Send all.' : 'An owner, an admin or the candidate can switch this on.'} />
          ${!simple && html`<div class="fu-kind__way"><${Segmented} label=${`How to write after: ${o.label}`} value=${k.via} onChange=${(via) => change({ kind: k.id, via })}
              options=${[{ value: 'email', label: 'Email first' }, { value: 'text', label: 'Text first' }, { value: 'both', label: 'Both' }]} />
            <${Button} icon="pencil" onClick=${() => setEdit(k.id)}>Change the words<//></div>`}
        </div>`}
      </section>`; })}
      ${!simple && html`<${Big} cents=${data.look_over_cents} onSave=${(look_over_cents) => change({ look_over_cents })} />`}
      <p class="fu-small">Texts go only to people who said OK to texts. Anyone who asked us to stop gets nothing.${d.texting ? '' : ' Texting is not connected yet.'}</p>
    </div>`}
  <//>`;
}

function Big({ cents, onSave }) {
  const [v, setV] = useState(String(cents / 100));
  const n = Math.round(Number(v.replace(/[$,\s]/g, '')) * 100);
  return html`<${Field} label="Always look at promises of this much or more"><div class="fu-kind__way"><${Input} value=${v} onInput=${setV} prefix="$" inputmode="decimal" />
    ${n !== cents && html`<${Button} variant="primary" disabled=${!(n >= 100)} onClick=${() => onSave(n)}>Save<//>`}</div><//>`;
}

const BLANKS = [['{first_name}', 'their first name'], ['{amount}', 'what they promised'], ['{link}', 'the donate link'], ['{day}', 'the call back day'], ['{personal}', "a line from the caller's note"], ['{me}', "the caller's name"]];

function Words({ k, onClose, onSaved }) {
  const [f, setF] = useState({ subject: k.subject, body: k.body, text: k.text });
  const [seen, setSeen] = useState(null);
  const [busy, setBusy] = useState(false);
  const key = useMemo(() => JSON.stringify(f), [f]);
  useEffect(() => { const t = setTimeout(() => api.post('/api/followups/preview', f, { quiet: true }).then(setSeen, () => {}), 250); return () => clearTimeout(t); }, [key]);
  const set = (n) => (v) => setF((x) => ({ ...x, [n]: v }));
  const save = async () => { setBusy(true); try { await api.patch('/api/followups/settings', { kind: k.id, ...f }); toast('Saved', { tone: 'good' }); await onSaved(); } catch { /* toast */ } setBusy(false); };
  return html`<${Sheet} open onClose=${onClose} size="lg" title=${`Words: ${outcomeOf(k.id).label}`} footer=${html`
      <${Button} variant="ghost" onClick=${() => setF({ ...k.usual })}>Use the usual words<//><${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//>`}>
    <div class="fu-words"><div>
      <${Field} label="Email subject"><${Input} value=${f.subject} onInput=${set('subject')} maxlength="150" /><//>
      <${Field} label="Email"><${Textarea} value=${f.body} onInput=${set('body')} rows=${11} maxLength=${4000} /><//>
      <${Field} label="Text message"><${Textarea} value=${f.text} onInput=${set('text')} rows=${4} maxLength=${600} /><//>
      <dl class="fu-blanks">${BLANKS.map(([b, w]) => html`<div key=${b}><dt>${b}</dt><dd>${w}</dd></div>`)}</dl>
    </div><aside aria-label="How it reads"><h3>How it reads</h3>
      ${seen && html`<p class="fu-card__subject">${seen.subject}</p><div class="fu-card__body">${seen.body}</div><h3>As a text</h3><div class="fu-card__body">${seen.text}</div>`}</aside></div>
  <//>`;
}

/** On Home: messages waiting to be looked at. Nothing when there are none. */
export function FollowupsCard() {
  useCss('/css/pages/followups.css');
  const ok = useSession().can('use_call_time');
  const { data } = useApi(ok ? '/api/followups' : null, { quiet: true, skip: !ok, live: ['followups.changed'] });
  const n = data ? data.items.filter((x) => ['waiting', 'failed', 'check'].includes(x.status)).length : 0;
  const soon = data ? data.items.filter((x) => x.status === 'queued').length : 0;
  const day = Date.now() - 86400000;
  const none = data ? data.none.filter((x) => !x.email && !x.leave_alone && Date.parse(x.called_at) > day).length : 0;
  const [title, sub] = n ? [`${plural(n, 'message')} ready after your calls`, 'Look them over, then press Send all']
    : soon ? [`${plural(soon, 'message')} going out soon`, 'Open this to look or to stop them']
      : none ? [`${plural(none, 'person', 'people')} you called ${none === 1 ? 'has' : 'have'} no email yet`, 'Add it and a message is written'] : [];
  if (!title) return null;
  return html`<a class="home-note fu-home" href="/followups" data-tone="mint">
    <span class="hq-tile" data-tone="mint"><${Icon} name="send" size=${18} /></span>
    <span class="home-note__text"><strong>${title}</strong><span>${sub}</span></span>
    <${Icon} name="chevron-right" size=${18} /></a>`;
}
