// Inbox, one conversation: the thread (messages and team notes in order, older pages on request), the reply window,
// the "automation is paused" strip, and the composer (saved replies with "/", emoji, a picture, quick replies, notes
// with @mentions). The route /inbox/:contactId draws the whole inbox with this conversation open.

import { html, useEffect, useMemo, useRef, useState } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { date, time, relTime } from '/js/lib/format.js';
import {
  Avatar, Banner, Button, ChatBubble, EmptyState, Icon, IconButton, Menu, Popover, Skeleton, Textarea,
  Tabs, Chip, Input, toast, prompt, cx,
} from '/js/ui/index.js';
import { InboxView } from './inbox.js';

/** Only addresses we are happy to load or link: http(s) and our own files. */
export const safeUrl = (u) => (typeof u === 'string' && /^(https?:\/\/|\/files\/)/i.test(u) ? u : null);

const BY = { flow: 'flow', sequence: 'flow', system: 'flow', ai: 'ai', agent: 'agent', broadcast: 'broadcast' };
const CHANNEL = { instagram: 'Instagram', messenger: 'Messenger', facebook: 'Facebook', simulator: 'Phone simulator' };
export const channelName = (k) => CHANNEL[k] || 'Messages';

/** "6 days", "19 hours", "1 hour 20 minutes", "12 minutes": how long is left, in plain words. */
export function left(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  const p = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (m < 60) return p(Math.max(m, 1), 'minute');
  const h = Math.floor(m / 60);
  if (h >= 48) return p(Math.round(h / 24), 'day');
  if (h >= 24) return `${p(1, 'day')}${h > 24 ? ` ${p(h - 24, 'hour')}` : ''}`;
  if (h >= 5) return p(h, 'hour');
  return m % 60 ? `${p(h, 'hour')} ${p(m % 60, 'minute')}` : p(h, 'hour');
}

/** Ticks every 30 seconds so countdowns move. */
function useNow(every = 30000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), every); return () => clearInterval(t); }, [every]);
  return now;
}

const EMOJI = ['😀', '😂', '🙂', '😍', '🙏', '👍', '👏', '🙌', '💪', '🎉', '❤️', '💙', '🔥', '✅', '⭐', '📣', '🗳️', '🇺🇸', '📍', '📅', '☕', '👋', '🤝', '✨'];

function fill(body, person, me) {
  const first = (person && (person.display_name || '').split(/\s+/)[0]) || 'there';
  return String(body || '')
    .replace(/\{\{\s*first_name\s*\}\}/g, first)
    .replace(/\{\{\s*name\s*\}\}/g, (person && person.display_name) || first)
    .replace(/\{\{\s*my_name\s*\}\}/g, (me && me.name ? me.name.split(/\s+/)[0] : ''));
}

// ---- the composer ----

function Composer({ convo, online, canReply, windowOpen, windowReason, onSent }) {
  // A real account can only be sent a picture that Instagram or Facebook can fetch from the web.
  const noPictures = convo.channel_kind !== 'simulator' && !online;
  const session = useSession();
  const [mode, setMode] = useState('reply');
  const [text, setText] = useState('');
  const [image, setImage] = useState(null); // { url, name }
  const [quick, setQuick] = useState([]);
  const [quickOpen, setQuickOpen] = useState(false);
  const [qrText, setQrText] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pick, setPick] = useState(0);
  const fileRef = useRef(null);
  const boxRef = useRef(null);
  const replies = useApi('/api/inbox/replies', { quiet: true });
  const team = useApi('/api/inbox/teammates', { quiet: true });
  const saved = (replies.data && replies.data.items) || [];
  const mates = ((team.data && team.data.items) || []).filter((u) => u.id !== (session.user && session.user.id));

  useEffect(() => { setText(''); setImage(null); setQuick([]); setQuickOpen(false); }, [convo.id]);

  // "/word" at the start: saved replies. "@word" at the end in a note: teammates.
  const slash = mode === 'reply' && /^\/(\S*)$/.exec(text);
  const slashList = slash
    ? saved.filter((r) => { const k = slash[1].toLowerCase(); return !k || (r.shortcut || '').startsWith(k) || r.title.toLowerCase().includes(k); }).slice(0, 8)
    : [];
  const at = mode === 'note' && /(?:^|\s)@([^\s@]*)$/.exec(text);
  const atList = at ? mates.filter((u) => u.name.toLowerCase().startsWith(at[1].toLowerCase()) || u.name.toLowerCase().includes(` ${at[1].toLowerCase()}`)).slice(0, 6) : [];
  const suggestions = slash ? slashList.map((r) => ({ key: r.id, label: r.title, hint: r.shortcut ? `/${r.shortcut}` : '', run: () => setText(fill(r.body, convo, session.user)) }))
    : at ? atList.map((u) => ({ key: u.id, label: u.name, hint: u.role, run: () => setText(text.replace(/@([^\s@]*)$/, `@${u.name} `)) })) : [];
  useEffect(() => setPick(0), [suggestions.length, mode]);

  const focus = () => setTimeout(() => { const el = boxRef.current && boxRef.current.querySelector('textarea'); if (el) el.focus(); }, 10);
  const useSuggestion = (s) => { s.run(); focus(); };

  const attach = async (file) => {
    if (!file) return;
    if (!/^image\/(jpeg|png|gif|webp)$/.test(file.type)) { toast('Pick a picture. Use a JPG, PNG, GIF or WebP picture.', { tone: 'warn' }); return; }
    if (file.size > 8 * 1024 * 1024) { toast('That picture is too big. Pictures can be up to 8 MB.', { tone: 'warn' }); return; }
    setUploading(true);
    try {
      const f = await api.upload('/api/files', file, { fields: { purpose: 'flow_image' } });
      const url = safeUrl(f && (f.public_url || f.url));
      if (!url) throw new Error('no address');
      setImage({ url, name: file.name });
    } catch (e) {
      if (e && e.message === 'no address') toast('That picture could not be used. Try another picture.', { tone: 'bad' });
    } finally { setUploading(false); if (fileRef.current) fileRef.current.value = ''; }
  };

  const send = async () => {
    const body = text.trim();
    if (busy) return;
    if (mode === 'note') {
      if (!body) return;
      setBusy(true);
      try {
        const mentions = mates.filter((u) => body.includes(`@${u.name}`)).map((u) => u.id);
        const r = await api.post(`/api/inbox/conversations/${convo.id}/notes`, { text: body, mentions });
        setText('');
        if (r && r.mentioned && r.mentioned.length) toast(`Note saved, ${r.mentioned.map((m) => m.name).join(' and ')} will see it`, { tone: 'good' });
        onSent && onSent();
      } catch (_) { /* the toast says why */ } finally { setBusy(false); }
      return;
    }
    if (!body && !image) return;
    setBusy(true);
    try {
      await api.post(`/api/inbox/conversations/${convo.id}/reply`, { text: body, image_url: image ? image.url : null, quick_replies: quick });
      setText(''); setImage(null); setQuick([]); setQuickOpen(false);
      onSent && onSent();
    } catch (_) { /* the toast says why */ } finally { setBusy(false); }
  };

  const onKeyDown = (e) => {
    if (suggestions.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setPick((pick + 1) % suggestions.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setPick((pick - 1 + suggestions.length) % suggestions.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); useSuggestion(suggestions[pick] || suggestions[0]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setText(text + ' '); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  };

  const addQuick = () => {
    const t = qrText.trim().slice(0, 20);
    if (!t) return;
    if (quick.length >= 13) { toast('At most 13 quick replies', { tone: 'warn' }); return; }
    if (!quick.includes(t)) setQuick([...quick, t]);
    setQrText('');
  };

  const replyBlocked = mode === 'reply' && (!canReply || !windowOpen);
  const placeholder = mode === 'note' ? 'Write a note only the team can see. Type @ to mention someone.'
    : !canReply ? 'You can read this conversation but not reply.'
      : !windowOpen ? 'Replies are closed for this person right now.'
        : 'Write a reply. Type / for saved replies.';

  return html`<div class=${cx('inb-composer', mode === 'note' && 'is-note')} ref=${boxRef}>
    <div class="inb-composer__top">
      <${Tabs} label="Write a" value=${mode} onChange=${(v) => { setMode(v); focus(); }}
        tabs=${[{ id: 'reply', label: 'Reply' }, { id: 'note', label: 'Team note' }]} />
      ${mode === 'reply' && !windowOpen && html`<span class="inb-composer__why">${windowReason}</span>`}
    </div>
    ${suggestions.length > 0 && html`<ul class="inb-suggest" role="listbox" aria-label=${slash ? 'Saved replies' : 'Teammates'}>
      ${suggestions.map((s, i) => html`<li key=${s.key} role="option" aria-selected=${i === pick ? 'true' : 'false'}>
        <button type="button" class=${cx('inb-suggest__item', i === pick && 'is-active')} onMouseDown=${(e) => { e.preventDefault(); useSuggestion(s); }}>
          <span class="inb-suggest__label">${s.label}</span>${s.hint && html`<span class="inb-suggest__hint">${s.hint}</span>`}
        </button>
      </li>`)}
    </ul>`}
    ${slash && slashList.length === 0 && html`<p class="inb-suggest__none">No saved replies match. Add them on People, Saved replies.</p>`}
    ${image && mode === 'reply' && html`<div class="inb-attach">
      <img src=${image.url} alt="Picture to send" />
      <span class="inb-attach__name">${image.name}</span>
      <${IconButton} icon="x" label="Remove the picture" size="sm" onClick=${() => setImage(null)} />
    </div>`}
    ${quickOpen && mode === 'reply' && html`<div class="inb-quick">
      <div class="inb-quick__chips">
        ${quick.map((q) => html`<${Chip} key=${q} onRemove=${() => setQuick(quick.filter((x) => x !== q))}>${q}<//>`)}
        ${quick.length === 0 && html`<span class="inb-muted">Buttons they can tap to answer, up to 13.</span>`}
      </div>
      <div class="inb-quick__add">
        <${Input} value=${qrText} onInput=${setQrText} placeholder="Button text, like Yes" maxLength=${20} onEnter=${addQuick} aria-label="Quick reply text" />
        <${Button} size="sm" onClick=${addQuick} disabled=${!qrText.trim()}>Add<//>
      </div>
    </div>`}
    <${Textarea} value=${text} onInput=${setText} rows=${2} autosize maxLength=${1000} placeholder=${placeholder}
      disabled=${mode === 'reply' && !canReply} onKeyDown=${onKeyDown} aria-label=${mode === 'note' ? 'Team note' : 'Reply'} />
    ${noPictures && mode === 'reply' && !replyBlocked && html`<p class="inb-nopic">Words only for now. Pictures need Campaign HQ to be online with its own web address.</p>`}
    <div class="inb-composer__bar">
      <div class="inb-composer__tools">
        ${mode === 'reply' && html`
          <${Menu} label="Saved replies" align="start" width=${300}
            trigger=${html`<${IconButton} icon="bookmark" label="Saved replies" disabled=${replyBlocked} />`}
            items=${saved.length ? saved.map((r) => ({ label: r.title, hint: r.shortcut ? `/${r.shortcut}` : r.body.slice(0, 40), onClick: () => { setText(fill(r.body, convo, session.user)); focus(); } }))
              : [{ label: 'No saved replies yet', hint: 'Add them on People, Saved replies', href: '/automations/people?tab=replies' }]} />
          <${IconButton} icon="image" label=${uploading ? 'Uploading the picture' : noPictures ? 'Pictures need Campaign HQ to be online with its own web address' : 'Add a picture'} disabled=${replyBlocked || uploading || noPictures}
            onClick=${() => fileRef.current && fileRef.current.click()} />
          <input ref=${fileRef} type="file" accept="image/jpeg,image/png,image/gif,image/webp" class="inb-hidden" tabindex="-1" aria-hidden="true"
            onChange=${(e) => attach(e.currentTarget.files && e.currentTarget.files[0])} />
          <${IconButton} icon="list-checks" label="Quick reply buttons" active=${quickOpen} disabled=${replyBlocked} onClick=${() => setQuickOpen(!quickOpen)} />`}
        <${Popover} label="Emoji" trigger=${html`<${IconButton} icon="smile" label="Emoji" disabled=${replyBlocked} />`}>
          <div class="inb-emoji">${EMOJI.map((em) => html`<button key=${em} type="button" class="inb-emoji__b" aria-label=${`Add ${em}`}
            onClick=${() => { setText(text + em); focus(); }}>${em}</button>`)}</div>
        <//>
      </div>
      <span class="inb-composer__count" aria-live="polite">${text.length > 800 ? `${1000 - text.length} left` : ''}</span>
      <${Button} variant="primary" icon=${mode === 'note' ? 'sticky-note' : 'send'} loading=${busy} onClick=${send}
        disabled=${mode === 'note' ? !text.trim() : replyBlocked || (!text.trim() && !image)}>${mode === 'note' ? 'Save note' : 'Send'}<//>
    </div>
  </div>`;
}

// ---- the thread ----

function Note({ m }) {
  return html`<div class="inb-note" role="note">
    <p class="inb-note__head"><${Icon} name="sticky-note" size=${14} /> Team note by ${m.user_name || 'a teammate'}, <time datetime=${m.at}>${time(m.at)}</time></p>
    <p class="inb-note__text">${m.text}</p>
  </div>`;
}

function Bubble({ m }) {
  if (m.direction === 'note') return html`<${Note} m=${m} />`;
  const c = m.content || {};
  const qr = Array.isArray(c.quick_replies) ? c.quick_replies.map((q) => ({ title: typeof q === 'string' ? q : q.title })) : null;
  const buttons = Array.isArray(c.buttons) ? c.buttons.map((b) => ({ title: b.title, url: safeUrl(b.url) || undefined })) : null;
  const card = c.type === 'card' && c.card ? { title: c.card.title, subtitle: c.card.subtitle, image_url: safeUrl(c.card.image_url) } : null;
  const out = m.direction === 'out';
  const label = out && m.origin === 'agent' && m.user_name ? `${m.user_name}` : null;
  const text = m.kind === 'image' ? (c.caption || '') : (c.text != null ? c.text : m.text);
  return html`<div class=${cx('inb-msg', out ? 'is-out' : 'is-in')}>
    <${ChatBubble} side=${out ? 'out' : 'in'} text=${text || (m.image_url ? '' : m.text || '')} image=${safeUrl(m.image_url)}
      buttons=${buttons} quickReplies=${qr} card=${card} time=${m.at} status=${out ? m.status : undefined} by=${out ? BY[m.origin] : undefined} />
    ${(label || m.flow_name || m.broadcast_name || m.error) && html`<p class="inb-msg__src">
      ${label && html`<span>${label}</span>`}
      ${m.flow_name && html`<span>From the flow ${m.flow_name}</span>`}
      ${m.broadcast_name && html`<span>From the broadcast ${m.broadcast_name}</span>`}
      ${m.error && html`<span class="inb-bad">${m.error}</span>`}
    </p>`}
  </div>`;
}

function snoozeTimes() {
  const now = new Date();
  const at = (d, h) => { const x = new Date(now); x.setDate(x.getDate() + d); x.setHours(h, 0, 0, 0); return x; };
  const nextMon = (() => { const x = at(1, 9); while (x.getDay() !== 1) x.setDate(x.getDate() + 1); return x; })();
  return [
    { label: 'For 1 hour', hours: 1 },
    { label: 'For 3 hours', hours: 3 },
    { label: 'Until tomorrow morning', until: at(1, 9) },
    { label: 'Until next Monday', until: nextMon },
  ];
}

export function Thread({ id, onBack, onPerson, personOpen }) {
  const session = useSession();
  const now = useNow();
  const t = useApi(`/api/inbox/conversations/${id}`, { live: ['inbox.message.new', 'inbox.conversation.changed'] });
  const team = useApi('/api/inbox/teammates', { quiet: true });
  const [older, setOlder] = useState({ items: [], next: undefined, busy: false });
  const scroller = useRef(null);
  const lastCount = useRef(0);

  useEffect(() => { setOlder({ items: [], next: undefined, busy: false }); lastCount.current = 0; }, [id]);
  const d = t.data;
  const convo = d && d.conversation;
  const items = useMemo(() => [...older.items, ...((d && d.items) || [])], [older.items, d]);
  const next = older.next !== undefined ? older.next : d && d.next;

  // Mark read when opened and whenever new messages arrive while it is open.
  useEffect(() => {
    if (convo && convo.unread > 0) api.post(`/api/inbox/conversations/${id}/read`, {}, { quiet: true }).catch(() => {});
  }, [id, convo && convo.unread]);

  // Keep the newest message in view when something new arrives.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !d) return;
    const n = (d.items || []).length;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (lastCount.current === 0 || near) el.scrollTop = el.scrollHeight;
    lastCount.current = n;
  }, [d]);

  const loadOlder = async () => {
    if (!next || older.busy) return;
    setOlder({ ...older, busy: true });
    try {
      const r = await api.get(`/api/inbox/conversations/${id}`, { before: next, limit: 50 });
      setOlder({ items: [...(r.items || []), ...older.items], next: r.next || null, busy: false });
    } catch (_) { setOlder({ ...older, busy: false }); }
  };

  if (t.error && !d) {
    return html`<div class="inb-thread"><${EmptyState} icon="message-circle" title="This conversation could not be opened">
      ${t.error.status === 404 ? 'It may have been merged into another person or removed.' : t.error.message}
      ${onBack && html`<div class="inb-gap"><${Button} onClick=${onBack} icon="arrow-left">Back to the inbox<//></div>`}
    <//></div>`;
  }
  if (!d) {
    return html`<div class="inb-thread" aria-busy="true">
      <div class="inb-thread__head"><${Skeleton} h=${40} w="60%" /></div>
      <div class="inb-thread__scroll">${[60, 40, 70, 50].map((w, i) => html`<div key=${i} class=${cx('inb-skelmsg', i % 2 && 'is-out')}><${Skeleton} h=${44} w=${`${w}%`} /></div>`)}</div>
    </div>`;
  }

  const canReply = session.can('reply_inbox');
  const hw = d.human_window || {};
  const win = d.window || {};
  const closesAt = hw.closes_at ? new Date(hw.closes_at).getTime() : null;
  const stdAt = win.closes_at ? new Date(win.closes_at).getTime() : null;
  const windowOpen = !!hw.open && (!closesAt || closesAt > now);
  const paused = convo.automation_paused;
  const pausedForever = paused && convo.automation_paused_until && convo.automation_paused_until.startsWith('9999');
  const mates = (team.data && team.data.items) || [];
  const me = session.user && session.user.id;

  const act = (path, body, done) => api.post(`/api/inbox/conversations/${id}/${path}`, body).then((r) => { if (done) toast(done, { tone: 'good' }); return r; }).catch(() => {});
  const pause = () => act('automation', { paused: true }, 'Automation is paused for this person');
  const resume = () => act('automation', { paused: false }, 'Automation is back on for this person');
  const customSnooze = async () => {
    const v = await prompt({ title: 'Snooze for how many hours?', label: 'Hours', value: '24', confirmLabel: 'Snooze' });
    const h = Number(v);
    if (v == null) return;
    if (!Number.isFinite(h) || h <= 0) { toast('Type a number of hours, like 24', { tone: 'warn' }); return; }
    act('snooze', { hours: Math.round(h) }, 'Snoozed');
  };

  // Day separators.
  let lastDay = '';
  const rows = [];
  for (const m of items) {
    const day = date(m.at);
    if (day !== lastDay) { rows.push(html`<p key=${`d${m.at}`} class="inb-day">${day}</p>`); lastDay = day; }
    rows.push(html`<${Bubble} key=${m.id} m=${m} />`);
  }

  return html`<section class="inb-thread" aria-label=${`Conversation with ${convo.display_name}`}>
    <header class="inb-thread__head">
      ${onBack && html`<${IconButton} icon="arrow-left" label="Back to the inbox" onClick=${onBack} />`}
      <button type="button" class="inb-thread__who" onClick=${onPerson} aria-label=${`About ${convo.display_name}`}>
        <${Avatar} name=${convo.display_name} src=${safeUrl(convo.avatar_url)} size=${40} />
        <span class="inb-thread__names">
          <span class="inb-thread__name">${convo.display_name}</span>
          <span class="inb-thread__sub">${convo.username ? `@${convo.username} on ` : ''}${channelName(convo.channel_kind)}${convo.assigned_name ? `, with ${convo.assigned_name}` : ''}</span>
        </span>
      </button>
      <div class="inb-thread__actions">
        <${Menu} label="Give this conversation to" align="end" width=${260}
          trigger=${html`<${Button} size="sm" icon="user-check">${convo.assigned_to === me ? 'Yours' : convo.assigned_name ? convo.assigned_name.split(' ')[0] : 'Assign'}<//>`}
          items=${[
            ...(convo.assigned_to !== me ? [{ label: 'Take it myself', icon: 'hand', onClick: () => act('assign', { user_id: me }, 'It is yours now') }] : []),
            ...mates.filter((u) => u.id !== me).map((u) => ({ label: u.name, hint: u.role, checked: convo.assigned_to === u.id, onClick: () => act('assign', { user_id: u.id }, `Given to ${u.name}`) })),
            ...(convo.assigned_to ? [{ label: 'Nobody', icon: 'user-x', onClick: () => act('assign', { user_id: null }, 'Nobody has it now') }] : []),
          ]} />
        ${convo.status === 'closed'
          ? html`<${Button} size="sm" icon="rotate-ccw" onClick=${() => act('status', { status: 'open' }, 'Opened again')}>Reopen<//>`
          : html`<${Button} size="sm" icon="check" variant="primary" onClick=${() => act('status', { status: 'closed' }, 'Closed')}>Close<//>`}
        <${Menu} label="More" align="end" width=${260} trigger=${html`<${IconButton} icon="ellipsis" label="More" />`}
          items=${[
            ...snoozeTimes().map((s) => ({ label: `Snooze ${s.label.toLowerCase()}`, icon: 'alarm-clock', onClick: () => act('snooze', s.hours ? { hours: s.hours } : { until: s.until.toISOString() }, 'Snoozed') })),
            { label: 'Snooze for a number of hours', icon: 'alarm-clock', onClick: customSnooze },
            paused ? { label: 'Resume automation', icon: 'play', onClick: resume } : { label: 'Pause automation for this person', icon: 'pause', onClick: pause },
            { label: 'Open their profile', icon: 'user', href: `/automations/people/${id}` },
            ...(session.can('edit_schedule') ? [{ label: 'Follow up on the schedule', icon: 'calendar-plus', onClick: () => api.post('/api/schedule/push', { kind: 'conversation', id }).then((r) => toast(`Follow-up on the schedule for ${r.event.start_date}, ${r.event.start_time}`, { tone: 'good' })) }] : []),
          ]} />
        ${onPerson && !personOpen && !onBack && html`<${IconButton} icon="panel-left" label="About this person" onClick=${onPerson} />`}
      </div>
    </header>

    ${convo.status === 'snoozed' && convo.snoozed_until && html`<div class="inb-strip is-snoozed"><${Icon} name="alarm-clock" size=${16} />
      <span>Snoozed until ${date(convo.snoozed_until)} at ${time(convo.snoozed_until)}. It comes back by itself.</span>
      <${Button} size="sm" variant="ghost" onClick=${() => act('status', { status: 'open' }, 'Opened again')}>Wake it now<//></div>`}
    ${paused && html`<div class="inb-strip is-paused" role="status"><${Icon} name="circle-pause" size=${18} />
      <span><strong>Automation is paused for this person.</strong> ${pausedForever ? 'Flows and broadcasts will not message them until you resume.' : `It starts again ${relTime(convo.automation_paused_until)}.`}</span>
      <${Button} size="sm" icon="play" onClick=${resume}>Resume<//></div>`}
    ${convo.opted_out && html`<${Banner} tone="warning" icon="ban" title="They asked us to stop messaging them">Nobody can message them, by hand or by automation.<//>`}

    <div class="inb-thread__scroll" ref=${scroller} aria-live="polite" aria-relevant="additions">
      ${next && html`<div class="inb-older"><${Button} size="sm" variant="ghost" loading=${older.busy} onClick=${loadOlder}>Show earlier messages<//></div>`}
      ${items.length === 0 ? html`<${EmptyState} icon="messages-square" title="No messages yet">${convo.display_name} has not written to us yet, so we cannot message them first.<//>` : rows}
    </div>

    <div class=${cx('inb-window', windowOpen ? 'is-open' : 'is-closed')}>
      <${Icon} name=${windowOpen ? 'clock' : 'lock'} size=${15} />
      ${windowOpen
        ? html`<span>You can reply for ${left(closesAt - now)}.${stdAt && stdAt > now ? ` Automations can message them for ${left(stdAt - now)}.` : ' Automations have to wait until they write again; a person can still reply.'}</span>`
        : html`<span>${hw.reason || 'Replies are closed for this person right now.'} The window opens again when they write to us.</span>`}
    </div>

    <${Composer} convo=${convo} online=${d.online !== false} canReply=${canReply && !convo.opted_out} windowOpen=${windowOpen} windowReason=${hw.reason || ''} onSent=${() => t.reload()} />
  </section>`;
}

export default function ConversationPage({ route }) {
  return html`<${InboxView} selected=${route.params.contactId} />`;
}

