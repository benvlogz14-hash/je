// One chat conversation: the messages (day headings, replies, files, edits), live updates, read marks, and the
// composer with @mentions and attachments. Used by Team, Chat and by the thread panel other pages open.

import { html, useState, useEffect, useRef, useMemo, useCallback } from '/js/lib/html.js';
import { api } from '/js/lib/api.js';
import { useLive, onReconnect } from '/js/lib/live.js';
import { useSession } from '/js/lib/store.js';
import { time as fmtTime, dateTime, bytes as fmtBytes } from '/js/lib/format.js';
import {
  Avatar, Button, IconButton, Icon, Menu, Skeleton, EmptyState, Tile, Badge, toast, confirm, cx, inSimple,
} from '/js/ui/index.js';
import { richText, dayHeading, dayKeyIn, refIcon, roleLabel, usePeople } from './shared.js';
import { isSlack, roomPath, messagePath, slackText, SlackMark, Reactions, REACTIONS, react } from './slack.js';

// A Slack message that did not get an answer keeps its own id, so sending the same words again cannot post twice.
const tries = new Map();
const byTime = (a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function merge(list, incoming) {
  const map = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) map.set(m.id, m);
  return [...map.values()].sort(byTime);
}

/**
 * `room`: 'general' | 'dm:<a>:<b>' | 'thread:<type>:<id>'. `title` and `href` describe a thread (saved with its first
 * message). `compact` leaves out the header (the thread panel has its own). `onRead` runs after messages are marked read.
 */
export function Conversation({ room, title, href, compact = false, onRead, onBack, header }) {
  const session = useSession();
  const tz = session.campaign && session.campaign.timezone;
  const peopleApi = usePeople();
  const people = (peopleApi.data && peopleApi.data.items) || [];
  const [st, setSt] = useState({ items: [], next: null, meta: null, loading: true, error: null });
  const [older, setOlder] = useState(false);
  const [replyTo, setReplyTo] = useState(null);
  const [editing, setEditing] = useState(null);
  const list = useRef(null);
  const stick = useRef(true);
  const seq = useRef(0);

  const markRead = useCallback(() => {
    if (document.visibilityState === 'hidden') return;
    api.post(`${roomPath(room)}/read`, {}, { quiet: true }).then(() => onRead && onRead(room), () => {});
  }, [room, onRead]);

  const load = useCallback(async (first) => {
    const my = ++seq.current;
    try {
      const d = await api.get(`${roomPath(room)}/messages`, { limit: 50 }, { quiet: !first });
      if (my !== seq.current) return;
      setSt((s) => ({
        items: first ? d.items : merge(s.items, d.items),
        next: first ? d.next : (s.next ?? d.next),
        meta: { title: d.title, href: d.href, user: d.user, sample: d.sample, error: d.error, leadsOnly: d.leads_only },
        loading: false,
        error: null,
      }));
      markRead();
    } catch (e) {
      if (my !== seq.current) return;
      setSt((s) => ({ ...s, loading: false, error: s.items.length ? null : e }));
    }
  }, [room, markRead]);

  useEffect(() => {
    setSt({ items: [], next: null, meta: null, loading: true, error: null });
    setReplyTo(null); setEditing(null); stick.current = true;
    load(true);
  }, [room]);
  useLive(['team.chat.*'], (ev) => { if (ev.data && (ev.data.room === room || (ev.data.room === 'slack:' && isSlack(room)))) load(false); });
  useEffect(() => onReconnect(() => load(false)), [load]);
  useEffect(() => {
    const on = () => { if (document.visibilityState === 'visible') markRead(); };
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, [markRead]);

  // Keep the newest message in view while the person is at the bottom.
  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [st.items.length, st.loading]);
  // The box changing size (the window, the text box growing, a picture arriving) must not hide the newest message.
  useEffect(() => {
    const el = list.current;
    if (!el || !window.ResizeObserver) return undefined;
    const ro = new ResizeObserver(() => { if (stick.current) el.scrollTop = el.scrollHeight; });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const onScroll = () => {
    const el = list.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const loadOlder = async () => {
    if (!st.next) return;
    setOlder(true);
    const el = list.current;
    const before = el ? el.scrollHeight - el.scrollTop : 0;
    try {
      const d = await api.get(`${roomPath(room)}/messages`, { limit: 50, before: st.next });
      stick.current = false;
      setSt((s) => ({ ...s, items: merge(s.items, d.items), next: d.next }));
      requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - before; });
    } finally { setOlder(false); }
  };

  const send = async ({ body, mentions, attachments }) => {
    const payload = { body, mentions, attachments: attachments.map((a) => a.id), reply_to: replyTo ? replyTo.id : undefined };
    if (room.startsWith('thread:')) { payload.title = title; payload.href = href; }
    const key = `${room}\n${body}`;
    if (isSlack(room)) {
      payload.client_id = tries.get(key) || crypto.randomUUID();
      tries.set(key, payload.client_id);
    }
    const m = await api.post(`${roomPath(room)}/messages`, payload);
    tries.delete(key);
    stick.current = true;
    setSt((s) => ({ ...s, items: merge(s.items, [m]) }));
    return m;
  };

  const save = async (m, body) => {
    const updated = await api.patch(messagePath(room, m.id), { body });
    setSt((s) => ({ ...s, items: merge(s.items, [updated]) }));
    setEditing(null);
  };
  const remove = async (m) => {
    const ok = await confirm({ title: 'Delete this message?', body: 'Everyone will see that a message was deleted, but not what it said.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    await api.del(messagePath(room, m.id));
    // A message that never reached Slack is gone altogether.
    if (isSlack(room)) setSt((s) => ({ ...s, items: s.items.filter((x) => x.id !== m.id) }));
    load(false);
  };
  const retry = async (m) => {
    const updated = await api.post(`${messagePath(room, m.id)}/retry`, {});
    setSt((s) => ({ ...s, items: merge(s.items, [updated]) }));
  };
  const jumpTo = (id) => {
    const el = list.current && list.current.querySelector(`[data-msg="${CSS.escape(id)}"]`);
    if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('is-flash'); setTimeout(() => el.classList.remove('is-flash'), 1200); }
  };

  const meta = st.meta || {};
  const canModerate = session.can('manage_people');
  const rows = useMemo(() => {
    const out = [];
    let lastDay = ''; let prev = null;
    for (const m of st.items) {
      const day = dayKeyIn(m.at, tz);
      if (day !== lastDay) { out.push({ kind: 'day', key: `d${day}`, label: dayHeading(m.at, tz) }); lastDay = day; prev = null; }
      const grouped = prev && prev.user_id === m.user_id && prev.user_name === m.user_name && !m.reply && (new Date(m.at) - new Date(prev.at)) < 5 * 60000;
      out.push({ kind: 'msg', key: m.id, m, grouped });
      prev = m;
    }
    return out;
  }, [st.items, tz]);

  const emptyText = room === 'general'
    ? 'Say hello to the whole team. Everyone on the campaign can read this room.'
    : room.startsWith('dm:') ? `Only you and ${meta.title || 'them'} can read this conversation.`
      : isSlack(room) ? 'Nothing here yet. What you write appears in the Slack channel.'
        : 'Start the discussion. Everyone on the team can read and reply.';

  return html`<section class=${cx('team-convo', compact && 'team-convo--compact')} aria-label=${meta.title || title || 'Conversation'}>
    ${!compact && html`<${ConvoHeader} room=${room} meta=${meta} fallbackTitle=${title} fallbackHref=${href} onBack=${onBack} extra=${header} />`}
    ${isSlack(room) && meta.sample && html`<p class="team-convo__note">Sample channel. You can write here to practise; nothing is sent to Slack.</p>`}
    ${isSlack(room) && meta.error && html`<p class="team-convo__note team-convo__note--bad">${meta.error}</p>`}
    <div class="team-convo__list" ref=${list} onScroll=${onScroll} role="log" aria-live="polite" aria-relevant="additions">
      ${st.loading && html`<div class="team-convo__loading"><${Skeleton} h=${44} w="60%" /><${Skeleton} h=${44} w="45%" style=${{ alignSelf: 'flex-end' }} /><${Skeleton} h=${64} w="70%" /></div>`}
      ${!st.loading && st.error && html`<${EmptyState} icon="circle-alert" title="This conversation did not load">
        ${st.error.message}<div style=${{ marginTop: 12 }}><${Button} onClick=${() => load(true)}>Try again<//></div><//>`}
      ${!st.loading && !st.error && st.next && html`<div class="team-convo__older"><${Button} size="sm" variant="ghost" loading=${older} onClick=${loadOlder}>Show earlier messages<//></div>`}
      ${!st.loading && !st.error && !st.items.length && html`<div class="team-convo__empty">
        <${Tile} icon="message-circle" size=${48} />
        <p class="team-convo__empty-title">No messages yet</p>
        <p class="team-convo__empty-text">${emptyText}</p>
      </div>`}
      ${rows.map((r) => (r.kind === 'day'
        ? html`<div key=${r.key} class="team-day" role="separator"><span>${r.label}</span></div>`
        : html`<${Message} key=${r.key} m=${r.m} grouped=${r.grouped} people=${people} editing=${editing === r.m.id}
            canModerate=${canModerate}
            onReply=${() => setReplyTo(r.m)} onEdit=${() => setEditing(r.m.id)} onCancelEdit=${() => setEditing(null)}
            onSave=${(body) => save(r.m, body)} onDelete=${() => remove(r.m)} onJump=${jumpTo}
            onRetry=${() => retry(r.m)} onReacted=${() => load(false)} />`))}
    </div>
    <${Composer} key=${room} room=${room} people=${people} me=${session.user} replyTo=${replyTo} onCancelReply=${() => setReplyTo(null)}
      onSend=${send} noFiles=${isSlack(room)} placeholder=${compact && session.simple ? 'Write here' : room === 'general' ? 'Message everyone' : isSlack(room) ? `Message ${meta.title || 'the channel'}` : room.startsWith('dm:') ? `Message ${meta.title || ''}`.trim() : 'Add to the discussion'} />
  </section>`;
}

function ConvoHeader({ room, meta, fallbackTitle, fallbackHref, onBack, extra }) {
  const titleText = meta.title || fallbackTitle || 'Conversation';
  const link = meta.href || fallbackHref;
  const simple = !!useSession().simple;
  let lead; let sub;
  if (room === 'general') { lead = html`<${Tile} icon="users" size=${40} />`; sub = 'Everyone on the team'; }
  else if (room.startsWith('dm:')) {
    const u = meta.user || {};
    lead = html`<${Avatar} name=${u.name || titleText} tone=${u.tone} size=${40} />`;
    sub = [u.title || roleLabel(u.role), 'Only the two of you'].filter(Boolean).join('. ');
  } else if (isSlack(room)) {
    lead = html`<${Tile} icon="hash" size=${40} tone="lavender" />`;
    sub = meta.leadsOnly ? 'Only owners, admins and staff' : 'Shared with Slack';
  } else {
    const type = room.split(':')[1];
    lead = html`<${Tile} icon=${refIcon(type)} size=${40} />`;
    sub = 'A discussion the whole team can see';
  }
  return html`<header class="team-convo__head">
    ${onBack && html`<${IconButton} icon="chevron-left" label="All conversations" onClick=${onBack} class="team-convo__back" />`}
    ${lead}
    <div class="team-convo__titles">
      <h2 class="team-convo__title">${titleText} ${isSlack(room) && html`<${SlackMark} />`}</h2>
      <p class="team-convo__sub">${sub}</p>
    </div>
    ${link && (!simple || inSimple(link)) && html`<${Button} size="sm" href=${link} icon="external-link">Open<//>`}
    ${extra}
  </header>`;
}

function Attachment({ a }) {
  const isImage = /^image\/(png|jpeg|gif|webp)$/.test(a.mime || '');
  if (isImage) {
    return html`<a class="team-file team-file--image" href=${a.url} target="_blank" rel="noopener">
      <img src=${a.url} alt=${a.name} loading="lazy" />
    </a>`;
  }
  return html`<a class="team-file" href=${a.url} target="_blank" rel="noopener" download=${a.name}>
    <${Icon} name="file-text" size=${18} /><span class="team-file__name">${a.name}</span><span class="team-file__size">${fmtBytes(a.size)}</span>
  </a>`;
}

function Message({ m, grouped, people, editing, canModerate, onReply, onEdit, onCancelEdit, onSave, onDelete, onJump, onRetry, onReacted }) {
  const [draft, setDraft] = useState(m.body);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (editing) setDraft(m.body); }, [editing]);
  const mine = !!m.mine;
  // Slack messages say what may be done with them; the team chat's own go by who wrote them.
  const mayEdit = m.slack ? m.can_edit : mine && !!m.body;
  const mayDelete = m.slack ? m.can_delete : mine || canModerate;
  const notSent = m.slack && m.status !== 'ok';
  // "Sending" that has sat for over a minute was interrupted.
  const stuck = notSent && (m.status === 'failed' || Date.now() - new Date(m.at) > 60000);
  const items = [
    !notSent && { label: 'Reply', icon: 'reply', onClick: onReply },
    m.body && { label: 'Copy text', icon: 'copy', onClick: () => navigator.clipboard.writeText(m.body).then(() => toast('Copied'), () => toast('Your browser did not allow copying', { tone: 'bad' })) },
    mayEdit && { label: 'Edit', icon: 'pencil', onClick: onEdit },
    ...(m.slack && !notSent ? ['divider', ...REACTIONS.map(([name, emoji, label]) => ({ label: `${emoji}  ${label}`, onClick: () => react(m.id, name, true).then(onReacted, () => {}) }))] : []),
    mayDelete && 'divider',
    mayDelete && { label: 'Delete', icon: 'trash-2', danger: true, onClick: onDelete },
  ].filter(Boolean);
  const doSave = async () => {
    if (!draft.trim()) return;
    setBusy(true);
    try { await onSave(draft.trim()); } finally { setBusy(false); }
  };
  return html`<div class=${cx('team-msg', mine && 'is-mine', grouped && 'is-grouped', m.deleted && 'is-deleted')} data-msg=${m.id}>
    <div class="team-msg__avatar">${!grouped && !mine && html`<${Avatar} name=${m.user_name || 'Campaign HQ'} tone=${m.user_tone} size=${34} />`}</div>
    <div class="team-msg__main">
      ${!grouped && html`<div class="team-msg__meta">
        <span class="team-msg__name">${mine ? 'You' : (m.user_name || 'Campaign HQ')}</span>
        <time class="team-msg__time" datetime=${m.at} title=${dateTime(m.at)}>${fmtTime(m.at)}</time>
      </div>`}
      <div class="team-msg__bubble-row">
        <div class="team-msg__bubble">
          ${m.reply && html`<button type="button" class="team-quote" onClick=${() => onJump(m.reply.id)}>
            <span class="team-quote__name">${m.reply.user_name}</span><span class="team-quote__text">${m.reply.text}</span>
          </button>`}
          ${m.deleted ? html`<p class="team-msg__text team-msg__text--deleted">This message was deleted</p>`
            : editing ? html`<div class="team-msg__edit">
                <textarea class="team-msg__editbox" value=${draft} rows="3" aria-label="Edit your message"
                  onInput=${(e) => setDraft(e.currentTarget.value)}
                  onKeyDown=${(e) => { if (e.key === 'Escape') onCancelEdit(); if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); doSave(); } }}></textarea>
                <div class="team-msg__editbar"><${Button} size="sm" variant="ghost" onClick=${onCancelEdit}>Cancel<//><${Button} size="sm" variant="primary" loading=${busy} onClick=${doSave}>Save<//></div>
              </div>`
              : m.body && html`<p class="team-msg__text">${m.slack ? slackText(m.parts) : richText(m.body, people)}</p>`}
          ${!m.deleted && m.attachments && m.attachments.length > 0 && html`<div class="team-msg__files">${m.attachments.map((a) => html`<${Attachment} key=${a.id} a=${a} />`)}</div>`}
          ${m.edited_at && !m.deleted && html`<span class="team-msg__edited" title=${`Edited ${dateTime(m.edited_at)}`}>Edited</span>`}
        </div>
        ${!m.deleted && !editing && html`<div class="team-msg__actions">
          <${Menu} label="Message options" align=${mine ? 'end' : 'start'} items=${items}
            trigger=${html`<${IconButton} icon="ellipsis" label="Message options" size="sm" />`} />
        </div>`}
      </div>
      ${m.slack && !m.deleted && html`<${Reactions} m=${m} onChange=${onReacted} />`}
      ${notSent && html`<div class=${cx('team-msg__state', stuck && 'is-bad')} role=${stuck ? 'alert' : 'status'}>
        <span>${stuck ? `Not sent to Slack. ${m.error || ''}` : 'Sending'}</span>
        ${stuck && mine && html`<${Button} size="sm" onClick=${onRetry}>Try again<//>`}
        ${stuck && mayDelete && html`<${Button} size="sm" variant="ghost" onClick=${onDelete}>Delete<//>`}
      </div>`}
      ${grouped && html`<time class="team-msg__time team-msg__time--grouped" datetime=${m.at}>${fmtTime(m.at)}</time>`}
    </div>
  </div>`;
}

// Typed but not sent yet, per room, so moving to another room and back does not lose it.
const unsent = new Map();

/** The text box: Enter sends, Shift+Enter adds a line, @ suggests teammates, the clip attaches files. */
export function Composer({ room, people, me, replyTo, onCancelReply, onSend, placeholder, noFiles = false }) {
  const [text, setText] = useState(() => unsent.get(room) || '');
  const [mentions, setMentions] = useState([]);
  const [files, setFiles] = useState([]);
  const queue = useRef(Promise.resolve());
  const [uploading, setUploading] = useState(0);
  const [busy, setBusy] = useState(false);
  const [suggest, setSuggest] = useState(null); // { q, start, index }
  const box = useRef(null);
  const fileInput = useRef(null);

  useEffect(() => { if (replyTo && box.current) box.current.focus(); }, [replyTo]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  // Viewers cannot open team chat (or see donors), so they are never offered for an @mention.
  const others = people.filter((p) => (!me || p.id !== me.id) && p.role !== 'viewer');
  const dmIds = room.startsWith('dm:') ? room.split(':').slice(1) : null;
  const choices = suggest
    ? others.filter((p) => (!dmIds || dmIds.includes(p.id)) && p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(suggest.q.toLowerCase()))).slice(0, 6)
    : [];

  const readSuggest = (value, caret) => {
    const upto = value.slice(0, caret);
    const m = /(^|\s)@([\p{L}\p{N}'-]{0,20})$/u.exec(upto);
    if (m) setSuggest((s) => ({ q: m[2], start: caret - m[2].length - 1, index: s && s.q === m[2] ? s.index : 0 }));
    else setSuggest(null);
  };
  const pick = (p) => {
    const el = box.current;
    const caret = el ? el.selectionStart : text.length;
    const before = text.slice(0, suggest.start);
    const after = text.slice(caret);
    const insert = `@${p.name} `;
    const next = before + insert + after;
    const pos = before.length + insert.length;
    // Put the text and the caret in place right now, so a fast typist's next letter lands after the name.
    if (el) { el.value = next; el.focus(); el.setSelectionRange(pos, pos); }
    setText(next);
    setMentions((list) => (list.includes(p.id) ? list : [...list, p.id]));
    setSuggest(null);
  };

  const attach = async (list) => {
    for (const f of list) {
      if (f.size > 25 * 1024 * 1024) { toast(`${f.name} is bigger than 25 MB.`, { tone: 'bad' }); continue; }
      setUploading((n) => n + 1);
      try {
        const up = await api.upload('/api/files', f);
        setFiles((fs) => [...fs, up]);
      } catch { /* the toast already explained */ } finally { setUploading((n) => n - 1); }
    }
  };

  useEffect(() => { if (text) unsent.set(room, text); else unsent.delete(room); }, [text]);

  // The box empties the moment Send is pressed, so what is typed while it is on its way is never wiped. Messages go
  // one after another in the order they were written; one that could not be sent comes back into the box.
  const submit = () => {
    const body = text.trim();
    if ((!body && !files.length) || uploading) return;
    const sent = { body, mentions: mentions.filter((id) => people.some((p) => p.id === id && body.includes(`@${p.name}`))), attachments: files };
    const send = onSend;
    const el = box.current;
    if (el) { el.value = ''; el.focus(); }
    if (replyTo) onCancelReply();
    setText(''); setMentions([]); setFiles([]); setSuggest(null);
    setBusy(true);
    const mine = queue.current.then(() => send(sent)).catch(() => {
      // toast shown by the api client
      setText((now) => (now ? `${sent.body}\n${now}` : sent.body));
      setMentions((list) => [...new Set([...list, ...sent.mentions])]);
      setFiles((list) => [...sent.attachments, ...list]);
      unsent.set(room, unsent.has(room) && unsent.get(room) !== sent.body ? `${sent.body}\n${unsent.get(room)}` : sent.body);
    }).then(() => { if (queue.current === mine) setBusy(false); });
    queue.current = mine;
  };

  const onKeyDown = (e) => {
    if (suggest && choices.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSuggest({ ...suggest, index: (suggest.index + 1) % choices.length }); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSuggest({ ...suggest, index: (suggest.index - 1 + choices.length) % choices.length }); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(choices[suggest.index] || choices[0]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setSuggest(null); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
    if (e.key === 'Escape' && replyTo) onCancelReply();
  };

  return html`<div class="team-composer">
    ${replyTo && html`<div class="team-composer__reply">
      <${Icon} name="reply" size=${16} />
      <span class="team-composer__reply-text">Replying to <strong>${replyTo.mine ? 'yourself' : replyTo.user_name}</strong>: ${String(replyTo.body || 'a file').slice(0, 90)}</span>
      <${IconButton} icon="x" label="Stop replying" size="sm" onClick=${onCancelReply} />
    </div>`}
    ${(files.length > 0 || uploading > 0) && html`<div class="team-composer__files">
      ${files.map((f) => html`<span key=${f.id} class="team-composer__file"><${Icon} name=${/^image\//.test(f.mime) ? 'image' : 'file-text'} size=${15} />
        <span class="team-composer__file-name">${f.name}</span>
        <button type="button" class="team-composer__file-x" aria-label=${`Remove ${f.name}`} onClick=${() => setFiles((fs) => fs.filter((x) => x.id !== f.id))}><${Icon} name="x" size=${14} /></button></span>`)}
      ${uploading > 0 && html`<${Badge}>Uploading ${uploading === 1 ? 'a file' : `${uploading} files`}<//>`}
    </div>`}
    ${suggest && choices.length > 0 && html`<ul class="team-suggest" role="listbox" aria-label="Mention someone">
      ${choices.map((p, i) => html`<li key=${p.id} role="option" aria-selected=${i === suggest.index}
        class=${cx('team-suggest__item', i === suggest.index && 'is-active')}
        onMouseDown=${(e) => { e.preventDefault(); pick(p); }}>
        <${Avatar} name=${p.name} tone=${p.tone} size=${26} presence=${p.online ? 'online' : undefined} />
        <span class="team-suggest__name">${p.name}</span><span class="team-suggest__role">${p.title || roleLabel(p.role)}</span>
      </li>`)}
    </ul>`}
    <div class="team-composer__row">
      ${!noFiles && html`<input type="file" multiple ref=${fileInput} class="team-sr" tabindex="-1" aria-hidden="true"
        onChange=${(e) => { attach([...e.currentTarget.files]); e.currentTarget.value = ''; }} />
      <${IconButton} icon="paperclip" label="Attach a file" onClick=${() => fileInput.current && fileInput.current.click()} class="team-composer__attach" />`}
      <textarea ref=${box} class="team-composer__box" rows="1" value=${text} placeholder=${placeholder || 'Write a message'}
        aria-label=${placeholder || 'Write a message'} maxlength="4000"
        onInput=${(e) => { setText(e.currentTarget.value); readSuggest(e.currentTarget.value, e.currentTarget.selectionStart); }}
        onClick=${(e) => readSuggest(e.currentTarget.value, e.currentTarget.selectionStart)}
        onBlur=${() => setTimeout(() => setSuggest(null), 150)}
        onKeyDown=${onKeyDown}></textarea>
      <${Button} variant="primary" icon="send" loading=${busy && !text.trim() && !files.length} disabled=${(!text.trim() && !files.length) || uploading > 0}
        onClick=${submit} class="team-composer__send" aria-label="Send">Send<//>
    </div>
    <p class="team-composer__hint">${useSession().simple ? 'Press Enter to send.' : 'Press Enter to send, Shift and Enter for a new line. Type @ to mention someone.'}</p>
  </div>`;
}

