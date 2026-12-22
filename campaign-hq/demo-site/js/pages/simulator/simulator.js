// The phone simulator (/simulator, a page of its own): a pretend Instagram account. Pick a made-up supporter,
// comment on a sample post, reply to the story or message the account, tap the quick replies and buttons that come
// back, and see on the side exactly what the automation did and why. Everything goes through the same rules as a
// real account (the 24 hour window, STOP, one private reply per comment); only the last step, talking to Meta, is
// skipped. Data: /api/channels/simulator and /api/channels/simulator/thread.

import { html, useState, useEffect, useRef } from '../../lib/html.js';
import {
  PhoneFrame, ChatBubble, Button, IconButton, Segmented, Badge, Skeleton, EmptyState, Avatar, Icon, Toggle, Input, Card, toast, confirm, usePhone,
} from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { Link } from '../../lib/router.js';
import { relTime, time as fmtTime, dateTime } from '../../lib/format.js';

const LIVE = ['inbox.message.new', 'inbox.conversation.changed'];
const TONES = ['peach', 'sky', 'mint', 'lavender'];
const POST_TONES = { post: 'peach', reel: 'lavender', story: 'sky', live: 'rose' };

/** Only plain web links become tappable; anything else stays as text. */
const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null);

export default function SimulatorPage() {
  useCss('/css/pages/channels.css');
  const session = useSession();
  const canSee = session.can('view_inbox');
  const canAct = session.can('reply_inbox');
  const phone = usePhone();
  const ov = useApi(canSee ? '/api/channels/simulator' : null, { live: LIVE, skip: !canSee });
  const [who, setWho] = useState(() => sessionStorage.getItem('chn.sim.who') || 'sim_u1');
  const [view, setView] = useState('posts');
  const [pane, setPane] = useState('phone');
  useEffect(() => { sessionStorage.setItem('chn.sim.who', who); }, [who]);
  const th = useApi(canSee ? '/api/channels/simulator/thread' : null, { params: { supporter: who }, live: LIVE, skip: !canSee });

  useEffect(() => { document.title = 'Phone simulator, Campaign HQ'; }, []);

  if (!canSee) {
    return html`<div class="chn-sim chn-sim--locked">
      <${Top} />
      <${EmptyState} icon="lock" title="The simulator is for the messaging team">Ask an owner or admin for access to the inbox.<//>
    </div>`;
  }

  const o = ov.data;
  const t = th.data;
  const me = o ? o.supporters.find((s) => s.id === who) || o.supporters[0] : null;
  const reload = () => { ov.reload(); th.reload(); };

  const show = (v) => { setView(v); if (phone) setPane('phone'); };
  const left = html`<${Controls} o=${o} me=${me} who=${who} setWho=${setWho} canAct=${canAct} reload=${reload} show=${show} />`;
  const center = html`<${Phone} o=${o} t=${t} me=${me} view=${view} setView=${setView} canAct=${canAct} reload=${reload} />`;
  const right = html`<${Activity} t=${t} me=${me} loading=${!t && th.loading} />`;

  return html`<div class="chn-sim">
    <${Top} canReset=${session.can('edit_automations')} reload=${reload} />
    ${o && !o.automations_ready && html`<p class="chn-sim__note" role="status"><${Icon} name="info" size=${16} />Nothing has been answered automatically here yet. When no automation matches, a message waits for the team in the Inbox. Automations are built under Automations, Flows.</p>`}
    ${phone
      ? html`<div class="chn-sim__phonebar"><${Segmented} full label="Show" value=${pane} onChange=${setPane}
          options=${[{ value: 'phone', label: 'Phone' }, { value: 'try', label: 'Be someone' }, { value: 'log', label: 'What happened' }]} /></div>
        <div class="chn-sim__one">${pane === 'phone' ? center : pane === 'try' ? left : right}</div>`
      : html`<div class="chn-sim__grid">
          <div class="chn-sim__col chn-sim__col--left">${left}</div>
          <div class="chn-sim__col chn-sim__col--center">${center}</div>
          <div class="chn-sim__col chn-sim__col--right">${right}</div>
        </div>`}
  </div>`;
}

function Top({ canReset, reload }) {
  const reset = async () => {
    if (!(await confirm({ title: 'Start the simulator over?', body: 'Every pretend message, comment and supporter in the simulator is cleared. Nothing else in Campaign HQ changes.', confirmLabel: 'Start over' }))) return;
    await api.post('/api/channels/simulator/reset');
    toast('The simulator is empty again', { tone: 'good' });
    if (reload) reload();
  };
  return html`<header class="chn-sim__top">
    <${Link} href="/" class="chn-sim__back"><${Icon} name="chevron-left" size=${20} />Campaign HQ<//>
    <div class="chn-sim__title">
      <h1>Phone simulator</h1>
      <p>A pretend Instagram account with made-up supporters. Nothing here reaches Instagram or Facebook.</p>
    </div>
    <div class="chn-sim__actions">
      <${Badge} tone="lavender">Sample people<//>
      ${canReset && html`<${Button} size="sm" variant="ghost" icon="rotate-ccw" onClick=${reset}>Start over<//>`}
    </div>
  </header>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Left: who you are and what you do

function Controls({ o, me, who, setWho, canAct, reload, show }) {
  const [story, setStory] = useState('');
  const [busy, setBusy] = useState('');
  if (!o) return html`<div class="chn-stack"><${Skeleton} h=${220} /><${Skeleton} h=${160} /></div>`;
  const act = async (what, path, body, after) => {
    setBusy(what);
    try { await api.post(path, { supporter: who, ...body }); if (after) after(); reload(); } catch (e) { /* the toast says why */ }
    setBusy('');
  };
  return html`<div class="chn-stack">
    <${Card} title="Be a supporter" subtitle="Made-up people, so you can try things safely." flush>
      <ul class="chn-people" role="radiogroup" aria-label="Supporter">
        ${o.supporters.map((s, i) => html`<li key=${s.id}>
          <button type="button" role="radio" aria-checked=${s.id === who} class=${`chn-person${s.id === who ? ' is-on' : ''}`} onClick=${() => setWho(s.id)}>
            <${Avatar} name=${s.name} tone=${TONES[i % 4]} size=${36} />
            <span class="chn-person__text">
              <strong>${s.name}</strong>
              <span>${s.opted_out ? 'Said STOP' : s.paused_until ? 'Talking to the team' : s.last_message_text ? s.last_message_text : `@${s.username}`}</span>
            </span>
            ${s.opted_out && html`<${Badge} tone="bad">Stopped<//>`}
          </button>
        </li>`)}
      </ul>
    <//>
    ${me && html`<${Card} title=${`Things ${me.name.split(' ')[0]} can do`}>
      <div class="chn-stack">
        <${Toggle} checked=${me.is_follower} disabled=${!canAct} label="Follows the account" hint="Some automations only send links to followers."
          onChange=${(v) => act('follow', '/api/channels/simulator/follow', { following: v })} />
        <div class="chn-inline">
          <${Input} value=${story} onInput=${setStory} placeholder="Reply to the story" disabled=${!canAct} aria-label="Reply to the story"
            onEnter=${() => story.trim() && act('story', '/api/channels/simulator/story-reply', { text: story }, () => setStory(''))} />
          <${Button} size="sm" disabled=${!canAct || !story.trim()} loading=${busy === 'story'}
            onClick=${() => act('story', '/api/channels/simulator/story-reply', { text: story }, () => setStory(''))}>Send<//>
        </div>
        <${Button} size="sm" icon="at-sign" disabled=${!canAct} loading=${busy === 'mention'} onClick=${() => act('mention', '/api/channels/simulator/story-mention', {})}>Mention the account in a story<//>
        <p class="chn-small">Write STOP in the conversation to see what happens when someone opts out, or HUMAN to ask for a person.</p>
      </div>
    <//>`}
    ${me && html`<${TryWords} o=${o} me=${me} canAct=${canAct} busy=${busy} act=${act} show=${show} />`}
    ${me && me.contact_id && html`<${TeamReply} who=${who} canAct=${canAct} reload=${reload} />`}
  </div>`;
}

/** One tap sends a word that a live automation listens for, as the chosen supporter. */
function TryWords({ o, me, canAct, busy, act, show }) {
  const words = o.try || [];
  const first = me.name.split(' ')[0];
  const send = (w) => {
    const key = `try:${w.kind}:${w.word}`;
    if (w.kind === 'comment') act(key, '/api/channels/simulator/comment', { post: w.post, text: w.word }, () => show('posts'));
    else act(key, '/api/channels/simulator/message', { text: w.word }, () => show('messages'));
  };
  return html`<${Card} title="Words to try" subtitle=${words.length ? `Each one starts a live automation. Tap one to send it as ${first}.` : 'Words that start an automation show here.'}>
    ${words.length === 0
      ? html`<div class="chn-stack">
          <p class="chn-small">No live flow listens for a word yet, so messages here wait for the team in the Inbox.</p>
          <${Button} size="sm" icon="workflow" href="/automations">Make a flow<//>
        </div>`
      : html`<ul class="chn-try" aria-label="Words to try">
          ${words.map((w) => html`<li key=${`${w.kind}${w.word}`}>
            <button type="button" class="chn-try__b" disabled=${!canAct || !!busy} onClick=${() => send(w)}
              aria-label=${`${w.kind === 'comment' ? 'Comment' : 'Send'} ${w.word}, starts ${w.flow}`}>
              <${Icon} name=${w.kind === 'comment' ? 'message-square' : 'send'} size=${14} />
              <span class="chn-try__text"><strong>${w.word}</strong><span>${w.kind === 'comment' ? 'As a comment' : 'As a message'}, starts ${w.flow}</span></span>
              ${busy === `try:${w.kind}:${w.word}` && html`<span class="chn-small">Sending</span>`}
            </button>
          </li>`)}
        </ul>`}
  <//>`;
}

function TeamReply({ who, canAct, reload }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState(null);
  const send = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const r = await api.post('/api/channels/simulator/team-reply', { supporter: who, text });
      setLast(r); if (r.status === 'sent') setText('');
      reload();
    } catch (e) { /* the toast says why */ }
    setBusy(false);
  };
  return html`<${Card} title="Answer as the campaign" subtitle="Goes through the same rules as a real reply.">
    <div class="chn-stack">
      <div class="chn-inline">
        <${Input} value=${text} onInput=${setText} placeholder="Type a reply" disabled=${!canAct} onEnter=${send} aria-label="Reply as the campaign" />
        <${Button} size="sm" variant="primary" onClick=${send} loading=${busy} disabled=${!canAct || !text.trim()}>Send<//>
      </div>
      ${last && last.status !== 'sent' && html`<p class="chn-err" role="alert">${last.reason}</p>`}
    </div>
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Center: the phone

function Phone({ o, t, me, view, setView, canAct, reload }) {
  if (!o || !me) return html`<div class="chn-phone-wrap"><${Skeleton} h=${640} w=${340} round /></div>`;
  return html`<div class="chn-phone-wrap">
    <${Segmented} label="Screen" value=${view} onChange=${setView} options=${[{ value: 'posts', label: 'Posts' }, { value: 'messages', label: 'Messages' }]} />
    ${view === 'posts'
      ? html`<${Feed} o=${o} t=${t} me=${me} canAct=${canAct} reload=${reload} />`
      : html`<${Thread} o=${o} t=${t} me=${me} canAct=${canAct} reload=${reload} />`}
  </div>`;
}

function Feed({ o, t, me, canAct, reload }) {
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState('');
  const comments = (t && t.comments) || [];
  const send = async (post) => {
    const text = (drafts[post] || '').trim();
    if (!text) return;
    setBusy(post);
    try {
      await api.post('/api/channels/simulator/comment', { supporter: me.id, post, text });
      setDrafts({ ...drafts, [post]: '' });
      reload();
    } catch (e) { /* the toast says why */ }
    setBusy('');
  };
  const account = o.channel.username || 'campaign.sample';
  const owner = (useSession().campaign || {}).candidate_name || account;
  return html`<${PhoneFrame} app="instagram" title=${account} subtitle="Sample account" footer=${html`<div class="chn-feedfoot">Commenting as <strong>${me.name}</strong></div>`}>
    <div class="chn-feed">
      ${o.posts.length === 0 && html`<p class="chn-small">No sample posts.</p>`}
      ${o.posts.map((p) => {
        const mine = comments.filter((c) => c.post_external_id === p.external_id);
        return html`<article key=${p.external_id} class="chn-post">
          <div class="chn-post__head"><${Avatar} name=${owner} size=${26} tone="peach" /><strong>${account}</strong><span class="chn-small">${p.kind === 'reel' ? 'Reel' : 'Post'}</span></div>
          <div class=${`chn-post__art chn-tone-${POST_TONES[p.kind] || 'peach'}`} aria-hidden="true"><${Icon} name=${p.kind === 'reel' ? 'video' : 'image'} size=${30} /></div>
          <p class="chn-post__caption"><strong>${account}</strong> ${p.caption}</p>
          <p class="chn-small">${p.comments} ${p.comments === 1 ? 'comment' : 'comments'}, <time datetime=${p.posted_at} title=${dateTime(p.posted_at)}>${relTime(p.posted_at)}</time></p>
          ${mine.map((c) => html`<div key=${c.comment_id} class="chn-comment">
            <p><strong>${me.username}</strong> ${c.text}</p>
            ${c.public_reply && html`<p class="chn-comment__reply"><strong>${account}</strong> ${c.public_reply}</p>`}
            ${c.private_reply_at && html`<p class="chn-small"><${Icon} name="send" size=${12} /> Sent a private message</p>`}
          </div>`)}
          <div class="chn-inline">
            <${Input} value=${drafts[p.external_id] || ''} onInput=${(v) => setDrafts({ ...drafts, [p.external_id]: v })} placeholder="Add a comment..."
              disabled=${!canAct} aria-label=${`Comment on the ${p.kind}`} onEnter=${() => send(p.external_id)} />
            <${Button} size="sm" variant="ghost" onClick=${() => send(p.external_id)} loading=${busy === p.external_id} disabled=${!canAct || !(drafts[p.external_id] || '').trim()}>Post<//>
          </div>
        </article>`;
      })}
    </div>
  <//>`;
}

const BY = { flow: 'flow', sequence: 'flow', system: 'flow', ai: 'ai', agent: 'agent', broadcast: 'broadcast' };

function Thread({ o, t, me, canAct, reload }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  const msgs = (t && t.messages) || [];
  useEffect(() => { if (end.current) end.current.scrollIntoView({ block: 'end' }); }, [msgs.length]);
  const post = async (body) => {
    setBusy(true);
    try { await api.post('/api/channels/simulator/message', { supporter: me.id, ...body }); reload(); return true; } catch (e) { return false; } finally { setBusy(false); }
  };
  const send = async () => { if (text.trim() && (await post({ text }))) setText(''); };
  const lastOut = [...msgs].reverse().find((m) => m.direction === 'out' && m.status !== 'blocked' && m.status !== 'failed');
  const lastIsOut = msgs.length > 0 && msgs[msgs.length - 1] === lastOut;

  const footer = html`<div class="chn-compose">
    <${Input} value=${text} onInput=${setText} placeholder=${canAct ? 'Message...' : 'Only the messaging team can write here'} disabled=${!canAct || busy}
      onEnter=${send} aria-label=${`Message as ${me.name}`} />
    <${IconButton} icon="send" label="Send" variant="primary" onClick=${send} disabled=${!canAct || !text.trim()} />
  </div>`;

  return html`<${PhoneFrame} app="instagram" title=${o.channel.username || 'campaign.sample'} subtitle=${`You are ${me.name}`} footer=${footer}>
    ${!t ? html`<${Skeleton} lines=${4} />`
      : msgs.length === 0 ? html`<div class="chn-thread-empty"><${Icon} name="message-circle" size=${28} /><p>Say hi, or comment on a post to start a conversation.</p></div>`
      : msgs.map((m) => {
        if (m.direction === 'in') {
          return html`<${ChatBubble} key=${m.id} side="out" text=${inboundText(m)} time=${m.at} />`;
        }
        const c = m.content || {};
        const isLast = m === lastOut && lastIsOut && canAct;
        const qrs = c.type === 'text' && c.quick_replies && c.quick_replies.length
          ? c.quick_replies.map((q) => ({ title: q.title, onClick: isLast ? () => post({ kind: 'quick_reply', payload: q.payload, title: q.title }) : undefined }))
          : undefined;
        const buttons = buttonsOf(c, (b) => (b.type === 'postback' && canAct ? () => post({ kind: 'postback', payload: b.payload, title: b.title }) : undefined));
        const card = c.type === 'card' ? { title: c.card.title, subtitle: c.card.subtitle, image_url: safeUrl(c.card.image_url) }
          : c.type === 'cards' && c.cards[0] ? { title: c.cards[0].title, subtitle: c.cards.length > 1 ? `${c.cards[0].subtitle || ''} (and ${c.cards.length - 1} more)` : c.cards[0].subtitle, image_url: safeUrl(c.cards[0].image_url) }
          : undefined;
        const stopped = m.status === 'blocked' || m.status === 'failed';
        const bubble = html`<${ChatBubble} key=${m.id} side="in"
          text=${c.type === 'text' ? c.text : c.type === 'image' ? c.caption : m.text}
          image=${c.type === 'image' ? safeUrl(c.url) : undefined}
          card=${card} buttons=${buttons} quickReplies=${qrs}
          time=${m.at} status=${m.status === 'sent' || m.status === 'received' || stopped ? undefined : m.status} by=${BY[m.origin] || 'flow'} />`;
        if (!stopped) return bubble;
        return html`<div key=${m.id} class="chn-stopped">${bubble}
          <p class="chn-err">${m.status === 'blocked' ? 'Not sent: ' : 'Could not send: '}${m.error || 'no reason was given.'}</p></div>`;
      })}
    <div ref=${end}></div>
  <//>`;
}

function inboundText(m) {
  if (m.kind === 'story_mention') return 'Mentioned you in their story';
  if (m.kind === 'story_reply') return `Replied to your story: ${m.text || ''}`;
  if (m.kind === 'comment') return `Commented: ${m.text || ''}`;
  return m.text || 'Sent something';
}

function buttonsOf(c, onPostback) {
  const raw = c.type === 'text' ? c.buttons : c.type === 'card' ? c.card.buttons : c.type === 'cards' && c.cards[0] ? c.cards[0].buttons : [];
  if (!raw || !raw.length) return undefined;
  return raw.slice(0, 3).map((b) => (b.type === 'url'
    ? (safeUrl(b.url) ? { title: b.title, url: safeUrl(b.url) } : { title: b.title })
    : { title: b.title, onClick: onPostback(b) }));
}

// ---------------------------------------------------------------------------------------------------------------
// Right: what the automation did

const STEP = {
  inbound: { icon: 'message-circle', tone: 'sky' },
  handled: { icon: 'workflow', tone: 'lavender' },
  unhandled: { icon: 'user', tone: 'peach' },
  send: { icon: 'send', tone: 'mint' },
  echo: { icon: 'user', tone: 'sky' },
  deleted: { icon: 'trash-2', tone: 'slate' },
  profile: { icon: 'user', tone: 'slate' },
  private_reply: { icon: 'send', tone: 'mint' },
  public_reply: { icon: 'message-square', tone: 'mint' },
  blocked: { icon: 'circle-x', tone: 'rose' },
  failed: { icon: 'circle-alert', tone: 'rose' },
  opt_out: { icon: 'user-x', tone: 'rose' },
  opt_in: { icon: 'user-check', tone: 'mint' },
  human: { icon: 'user', tone: 'butter' },
};

function Activity({ t, me, loading }) {
  if (loading || !me) return html`<div class="chn-stack"><${Skeleton} h=${300} /></div>`;
  const log = (t && t.log) || [];
  return html`<${Card} title="What happened" subtitle=${`Every step for ${me.name}, newest first.`}>
    <div class="chn-activity" aria-live="polite">
      ${me.told_automated && html`<p class="chn-small"><${Icon} name="info" size=${14} /> ${me.name.split(' ')[0]} has been told the replies are automated.</p>`}
      ${log.length === 0
        ? html`<${EmptyState} icon="list-checks" title="Nothing yet">Comment on a post or send a message, and each step shows here: what arrived, which automation picked it up, what was sent, and anything the rules stopped.<//>`
        : html`<ol class="chn-steps">
          ${log.map((l) => {
            const key = l.status === 'blocked' ? 'blocked' : l.status === 'failed' ? 'failed' : l.kind;
            const st = STEP[key] || STEP[l.kind] || { icon: 'circle-dot', tone: 'slate' };
            return html`<li key=${l.id} class="chn-step">
              <span class=${`chn-step__dot chn-tone-${st.tone}`} aria-hidden="true"><${Icon} name=${st.icon} size=${14} /></span>
              <div class="chn-step__text">
                <p>${l.summary}</p>
                <span class="chn-small"><time datetime=${l.at} title=${dateTime(l.at)}>${fmtTime(l.at)}</time>${l.status && l.status !== 'ok' ? `, ${statusWord(l.status).toLowerCase()}` : ''}</span>
              </div>
            </li>`;
          })}
        </ol>`}
    </div>
  <//>`;
}

function statusWord(s) {
  return { sent: 'Sent', blocked: 'Stopped by the rules', failed: 'Not sent', queued: 'Waiting to send', skipped: 'Skipped', received: 'Arrived' }[s] || s;
}
