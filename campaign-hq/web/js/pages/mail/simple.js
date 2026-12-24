// The candidate's Emails: a list to read from the top down, then the email, with a big Reply and a big Delete.
// Everything else is behind one "More" button. No filters or settings on screen, so there is nowhere to get lost.
// Staff have the full screen (inbox.js).

import { html, useState } from '/js/lib/html.js';
import { useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery } from '/js/lib/router.js';
import { relTime, dateTime, plural } from '/js/lib/format.js';
import { Page, Button, Callout, EmptyState, Icon, Menu, SearchInput, Sheet, Skeleton, Spinner, cx, usePhone } from '/js/ui/index.js';
import { AddAddress, ConnectEmail, ConnectedEmail } from './connect.js';
import { BoxTag, Boxes, Files, LinkedText, Refresh, linked, markNew, putAway, shortName, troubled, useCheckNow, useDeepSearch, useRefresh } from './parts.js';
import { NewEmail, SimpleReply, toPass } from './write.js';

const LIVE = ['mail.inbox.changed', 'mail.shared.changed'];
const STEP = 25;

/** `sheets`: the windows shared with the full screen (sharing, to-do, schedule). */
export function SimpleEmail({ sheets }) {
  useCss('/css/pages/mail.css');
  useCheckNow();
  const q = useRoute().query || {};
  const phone = usePhone();
  const acct = useApi('/api/mail/account', { live: LIVE });
  const [win, setWin] = useState(null); // 'new' | 'add' | 'manage' | { again: address }
  const [box, setBox] = useState(''); // one of the addresses, or all
  const [look, setLook] = useState('inbox'); // inbox | find | sent
  const [words, setWords] = useState('');
  const [asked, setAsked] = useState('');
  const [n, setN] = useState(STEP);
  const a = acct.data;
  const finding = look === 'find';
  const inBox = !finding && a?.mailboxes?.some((b) => b.id === box) ? box : '';
  const list = useApi(a && a.connected ? '/api/mail/threads' : null, {
    params: { q: finding ? asked || undefined : undefined, show: look === 'sent' ? 'sent' : undefined, mailbox: inBox || undefined }, live: LIVE, skip: !(a && a.connected) || (finding && !asked),
  });
  const deep = useDeepSearch(asked, '');
  const changed = () => { list.reload(); acct.reload(); };
  const refresh = useRefresh(changed);
  const leave = () => setQuery({ thread: null, shared: null });

  if (!a) return html`<${Page} title="Emails"><${Skeleton} h=${320} /><//>`;
  const boxes = a.mailboxes || [];
  if (q.shared) return html`<${Shared} id=${q.shared} onBack=${leave} />`;
  if (!a.connected) {
    return html`<${Page} title="Emails">
      ${q.error && html`<${Callout} tone="warn" icon="circle-alert" title="Google sign-in did not finish">${q.error}<//>`}
      <div class="smail-connect"><${ConnectEmail} plain acct=${a} onDone=${changed} /></div>
    <//>`;
  }
  const canWrite = boxes.some((b) => b.can_send);
  const windows = html`
    ${win === 'new' && html`<${NewEmail} simple boxes=${boxes} onClose=${() => setWin(null)} onSent=${changed} />`}
    ${(win === 'add' || win?.again) && html`<${AddAddress} plain again=${win.again} acct=${a} onClose=${() => setWin(null)} onDone=${changed} />`}
    ${win === 'manage' && html`<${Sheet} open onClose=${() => setWin(null)} title="Your email addresses">
      <${ConnectedEmail} acct=${a} onDone=${() => { changed(); if (boxes.length < 2) setWin(null); }} onAgain=${(again) => setWin({ again })} />
      ${boxes.length < a.max_mailboxes && html`<${Button} size="lg" icon="plus" onClick=${() => setWin('add')}>Add another email<//>`}
    <//>`}`;
  if (q.thread) return html`<${Reading} key=${q.thread} k=${q.thread} boxes=${boxes} onBack=${leave} onChanged=${changed} sheets=${sheets} />`;

  const items = (finding && !asked ? [] : list.data?.items) || [];
  const extra = finding ? (deep.items || []).filter((t) => !items.some((x) => x.key === t.key)) : [];
  const shown = [...items, ...extra];
  const bad = troubled(boxes, refresh);
  const many = boxes.length > 1;
  const first = boxes.some((b) => (!inBox || b.id === inBox) && b.getting);
  const goTo = (v) => { setLook(v); setN(STEP); setWords(''); setAsked(''); };
  const openOne = (t) => setQuery({ thread: t.key }, { replace: false });
  const buttons = html`${look !== 'inbox' && html`<${Button} size="lg" icon="arrow-left" onClick=${() => goTo('inbox')}>All emails<//>`}
    ${look === 'inbox' && canWrite && html`<${Button} size="lg" variant="primary" icon="square-pen" onClick=${() => setWin('new')}>Write an email<//>`}
    ${look === 'inbox' && html`<${Menu} align="end" label="More" trigger=${html`<${Button} size="lg" icon="ellipsis">More<//>`} items=${[
      { label: 'Find an email', icon: 'search', onClick: () => goTo('find') },
      { label: 'Emails you sent', icon: 'send', onClick: () => goTo('sent') },
      { label: 'Your email addresses', icon: 'settings', onClick: () => setWin('manage') },
    ]} />`}`;
  return html`<${Page} title=${look === 'sent' ? 'Emails you sent' : finding ? 'Find an email' : 'Emails'} actions=${phone ? null : buttons}>
    <div class="smail">
      ${phone && html`<div class="smail-top">${buttons}</div>`}
      ${!finding && html`<${Refresh} r=${refresh} big point=${bad.length > 0 || boxes.some((b) => b.last_error) || (!!list.data && !shown.length && !first)} />
        <${Boxes} big boxes=${boxes} value=${inBox} unread=${a.unread} onChange=${(id) => { setBox(id); setN(STEP); }}>
          ${boxes.length < a.max_mailboxes && html`<button type="button" class="mail-who__b mail-who__add" onClick=${() => setWin('add')}><${Icon} name="plus" size=${22} /> <b>Add another email</b></button>`}
        <//>
        ${bad.map((b) => html`<${Callout} key=${b.id} tone="warn" icon="circle-alert" title=${`${many ? shortName(b) : 'Your email'} is not updating`}>${linked(b.why)}
          ${b.sign_in && html`<div class="smail-fix"><${Button} size="lg" onClick=${() => setWin({ again: b.address })}>Sign in to it again<//></div>`}<//>`)}`}
      ${finding && html`<form class="smail-find" onSubmit=${(e) => { e.preventDefault(); setAsked(words.trim()); }}>
        <${SearchInput} value=${words} onInput=${setWords} placeholder="A name or a word" autofocus /><${Button} size="lg" variant="primary" type="submit" disabled=${words.trim().length < 2}>Find<//>
      </form>`}
      ${finding && !asked ? html`<p class="smail-soft">Type a name, or a word that is in the email.</p>`
        : !list.data ? (list.error ? html`<${EmptyState} icon="circle-alert" title="Your email did not load" action=${html`<${Button} size="lg" variant="primary" onClick=${list.reload}>Try again<//>`}>It is still safe. This is usually the internet connection.<//>` : html`<${Skeleton} lines=${8} />`)
        : html`${!shown.length ? html`<${EmptyState} icon="inbox" title=${finding ? 'Nothing in your newest email' : first ? 'Getting your email' : look === 'sent' ? 'Nothing sent yet' : 'No email'}>
              ${finding ? 'It may be older. Press the button below.' : first ? 'The newest shows up first. The first time can take a few minutes.' : inBox ? 'New email to this address shows up here by itself.' : 'New email shows up here by itself.'}<//>`
            : html`<ul class="smail-list">${shown.slice(0, n).map((t) => html`<${One} key=${t.key} t=${t} many=${many} onOpen=${() => openOne(t)} />`)}</ul>`}
          ${shown.length > n && html`<${Button} size="lg" class="smail-wide" onClick=${() => setN(n + STEP)}>Show older emails<//>`}
          ${finding && html`<${Deep} deep=${deep} />`}`}
    </div>
    ${windows}
  <//>`;
}

/** The button that looks in the mailbox itself, and how it went. */
export function Deep({ deep, size = 'lg' }) {
  return html`<div class="mail-deep">
    ${deep.busy ? html`<p class="mail-muted mail-wait" role="status"><${Spinner} size=${16} /> Looking through all of your email. This can take a minute.</p>`
      : !deep.items ? html`<${Button} size=${size} icon="search" onClick=${deep.go}>Search all of my email<//>`
      : html`<p class="mail-muted" role="status">${deep.items.length ? `Found ${plural(deep.items.length, 'conversation')} in all of your email.` : 'Nothing else in all of your email.'}</p>`}
    ${deep.failed && deep.failed.length > 0 && html`<p class="mail-muted">${deep.failed.join(', ')} did not answer, so it was not searched.</p>`}
    ${deep.error && html`<p class="mail-attach__err" role="alert">${deep.error}</p>`}
  </div>`;
}

function One({ t, many, onOpen }) {
  const name = (t.people || []).join(', ') || t.from_name || t.from_addr || 'Unknown sender';
  return html`<li><button type="button" class=${cx('smail-row', t.unread && 'is-new')} data-mailc=${many ? t.mailbox_color : undefined} onClick=${onOpen}>
    <span class="smail-row__top"><b>${name}</b><time datetime=${t.last_at}>${relTime(t.last_at)}</time></span>
    <span class="smail-row__subj">${t.unread ? html`<i>New</i> ` : ''}${t.subject || '(no subject)'}${t.files ? html` <${Icon} name="paperclip" size=${18} label="Has an attachment" />` : ''}</span>
    ${many && html`<${BoxTag} color=${t.mailbox_color} name=${t.mailbox_label || t.mailbox_address} title=${t.mailbox_address} />`}
  </button></li>`;
}

function Words({ m, own }) {
  return html`<article class="smail-msg">
    <p class="smail-msg__from"><b>${m.sent ? 'You wrote' : m.from_name || m.from_addr || 'Unknown sender'}</b> <time datetime=${m.received_at}>${dateTime(m.received_at)}</time></p>
    ${!m.sent && m.from_name && m.from_addr && html`<p class="smail-soft">${m.from_addr}</p>`}
    <${LinkedText} text=${m.body} />
    <${Files} m=${m} own=${own} />
  </article>`;
}

function Reading({ k, boxes, onBack, onChanged, sheets }) {
  const r = useApi(`/api/mail/threads/${k}`, { live: LIVE, quiet: true });
  const [win, setWin] = useState(null); // 'reply' | 'share' | 'todo' | 'schedule' | { m, files, subject }
  const t = r.data;
  const backButton = html`<${Button} size="lg" icon="arrow-left" onClick=${onBack}>All emails<//>`;
  if (r.error && !t) return html`<${Page} title="Emails" actions=${backButton}><${EmptyState} icon="mail" title="This email is not here any more">It may have been deleted.<//><//>`;
  if (!t) return html`<${Page} title="Emails" actions=${backButton}><${Skeleton} lines=${8} /><//>`;
  const act = (what) => putAway(what, k, { leave: onBack, changed: onChanged });
  const pass = async () => { try { setWin(await toPass(t)); } catch { /* already said why */ } };
  const more = [
    t.can_send && { label: 'Forward to someone', icon: 'forward', onClick: pass },
    t.can_change && { label: 'Mark as new', icon: 'mail', onClick: () => markNew(k, { leave: onBack, changed: onChanged }) },
    t.can_change && t.in_inbox && { label: 'Archive', hint: 'Out of the way, not deleted', icon: 'archive', onClick: () => act('archive') },
    'divider',
    { label: t.share ? 'Shared with your team' : 'Share with your team', icon: 'share-2', disabled: !!t.share, onClick: () => setWin('share') },
    { label: 'Make a to-do', icon: 'list-checks', onClick: () => setWin('todo') },
    { label: 'Put it on my calendar', icon: 'calendar-plus', onClick: () => setWin('schedule') },
  ].filter(Boolean);
  const Win = typeof win === 'string' && sheets[win];
  const many = boxes.length > 1;
  // Newest first: what just came in is what she opened it for.
  const msgs = [...t.messages].reverse();
  return html`<${Page} title="Emails" actions=${backButton} class="smail-page">
    <div class="smail smail-open" data-mailb=${many ? t.mailbox_color : undefined}>
      ${many && html`<p class="mail-from" data-mailc=${t.mailbox_color}>Came to <b>${t.mailbox_label ? `${t.mailbox_label} (${t.mailbox_address})` : t.mailbox_address}</b></p>`}
      <h2>${t.subject || '(no subject)'}</h2>
      <div class="smail-bar">
        ${t.can_send && (t.reply?.to || []).length > 0 && html`<${Button} size="lg" variant="primary" icon="reply" onClick=${() => setWin('reply')}>Reply<//>`}
        ${t.can_change && html`<${Button} size="lg" icon="trash-2" onClick=${() => act('delete')}>Delete<//>`}
        <${Menu} align="end" label="More" trigger=${html`<${Button} size="lg" icon="ellipsis">More<//>`} items=${more} />
      </div>
      ${!t.can_send && html`<p class="smail-soft">${t.why_not_send}</p>`}
      ${msgs.map((m) => html`<${Words} key=${m.id} m=${m} own />`)}
    </div>
    ${win === 'reply' && html`<${SimpleReply} t=${t} many=${many} onClose=${() => setWin(null)} onSent=${() => { r.reload(); onChanged(); }} />`}
    ${win && win.m && html`<${NewEmail} simple boxes=${boxes} from=${t.mailbox_id} pass=${win} onClose=${() => setWin(null)} onSent=${onChanged} />`}
    ${Win && html`<${Win} open onClose=${() => setWin(null)} thread=${t} onDone=${() => { r.reload(); onChanged(); }} />`}
  <//>`;
}

function Shared({ id, onBack }) {
  const r = useApi(`/api/mail/shared/${id}`, { live: LIVE, quiet: true });
  const t = r.data;
  return html`<${Page} title="Emails" actions=${html`<${Button} size="lg" icon="arrow-left" onClick=${onBack}>All emails<//>`}>
    ${r.error ? html`<${EmptyState} icon="lock" title="This is not shared with you any more" />` : !t ? html`<${Skeleton} lines=${8} />` : html`<div class="smail smail-open">
      <h2>${t.subject || '(no subject)'}</h2>
      <p class="smail-soft">${t.owner_name || 'A teammate'} shared this with you.${t.note ? ` "${t.note}"` : ''}</p>
      ${[...t.messages].reverse().map((m) => html`<${Words} key=${m.id} m=${{ ...m, sent: false }} />`)}
    </div>`}
  <//>`;
}
