// Automations, Growth tools: the ways people start a conversation with the campaign. Each tool owns its own flow,
// trigger and tracked link: comment-to-DM, keywords, story replies, the welcome message, chat links and QR codes,
// starter questions, the menu, and a public link-in-bio page.

import { html, useEffect, useMemo, useState } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useSession } from '/js/lib/store.js';
import { num, money, relTime, plural } from '/js/lib/format.js';
import {
  Page, Grid, Stat, Card, Button, Badge, Sheet, Field, Input, Select, EmptyState, Toggle, Callout, IconButton, Chip, Stepper,
  PhoneFrame, ChatBubble, CopyButton, Skeleton, Tile, Segmented, Textarea, toast, confirm, usePhone, Menu,
} from '/js/ui/index.js';
import { MessageEditor, channelOptions, contentProblem, fillSample, useChannels } from './bc-parts.js';

export const KINDS = {
  comment_to_dm: { title: 'Comment to message', icon: 'message-circle', desc: 'Someone comments a word on your post and gets a private message.', channel: true },
  keyword: { title: 'Keyword', icon: 'hash', desc: 'Someone sends a word like VOLUNTEER and gets an answer.', channel: false },
  story_reply: { title: 'Story reply', icon: 'image', desc: 'Answers people who reply to your stories.', channel: true },
  welcome: { title: 'Welcome message', icon: 'smile', desc: 'Greets people the first time they message.', channel: false },
  qr_code: { title: 'QR code', icon: 'qr-code', desc: 'Print it on door hangers or signs. A scan opens a chat.', channel: true },
  ref_link: { title: 'Chat link', icon: 'link', desc: 'A link that opens a chat with you, for posts, emails and texts.', channel: true },
  bio_page: { title: 'Link in bio page', icon: 'globe', desc: 'A simple page with donate, volunteer, events and message buttons.', channel: false },
  ice_breakers: { title: 'Starter questions', icon: 'circle-help', desc: 'Up to 4 questions people can tap to start a chat.', channel: true },
  menu: { title: 'Menu', icon: 'menu', desc: 'Buttons that stay in every chat, like Donate and Volunteer.', channel: true },
};
const ORDER = ['comment_to_dm', 'keyword', 'qr_code', 'ref_link', 'bio_page', 'story_reply', 'welcome', 'ice_breakers', 'menu'];

// ---- one-button messages (the growth tools' shape) ----

const toEd = (m) => ({
  text: (m && m.text) || '',
  buttons: m && m.button && m.button.title ? [{ kind: m.button.kind === 'donate' ? 'donate' : 'link', title: m.button.title, url: m.button.url || '' }] : [],
});
const fromEd = (e) => ({
  text: e.text,
  button: e.buttons[0] ? { kind: e.buttons[0].kind === 'donate' ? 'donate' : 'url', title: e.buttons[0].title.trim(), url: e.buttons[0].url.trim() } : null,
});
const words = (s) => String(s || '').split(',').map((w) => w.trim()).filter(Boolean);

/** The editor's starting values for a kind, from a tool's stored settings (sample tools have older shapes). */
function initial(kind, tool, canGive) {
  const c = (tool && tool.config) || {};
  // No donate page yet means no donate button to start with: it could never be sent.
  const chip = canGive ? { button: { kind: 'donate', title: 'Chip in' } } : {};
  const base = { name: tool ? tool.name : KINDS[kind].title, channel: (tool && tool.channel_id) || '', enabled: tool ? !!tool.enabled : true };
  switch (kind) {
    case 'comment_to_dm': {
      const posts = Array.isArray(c.posts) ? c.posts : c.post_external_id ? [c.post_external_id] : [];
      return { ...base, posts, keywords: (c.keywords || []).join(', '), replies: c.public_replies && c.public_replies.length ? c.public_replies : ['Check your messages!'], once: c.once_per_person !== false, msg: toEd(c.message || { text: 'Thanks for commenting, {{first_name}}! Here it is.', ...chip }) };
    }
    case 'story_reply': return { ...base, keywords: (c.keywords || []).join(', '), msg: toEd(c.message || { text: 'Thanks for replying to the story, {{first_name}}!' }) };
    case 'keyword': return { ...base, keywords: (c.keywords || []).join(', '), match: c.match || 'contains', msg: toEd(c.message || { text: '' }) };
    case 'welcome': return { ...base, msg: toEd(c.message || { text: 'Hi {{first_name}}, thanks for writing to the campaign! How can we help?' }) };
    case 'ref_link':
    case 'qr_code': return { ...base, ref: c.ref || '', label: c.label || '', msg: toEd(c.message || { text: 'Thanks for scanning, {{first_name}}! What would you like to do?', ...chip }) };
    case 'bio_page': {
      const list = c.buttons || (c.links || []).map((l) => ({ label: l.label, kind: /donate/i.test(l.label) ? 'link' : 'link', url: l.url }));
      return { ...base, slug: c.slug || '', title: c.title || '', subtitle: c.subtitle || '', photo: c.photo_url || '',
        buttons: list.length ? list : [...(canGive ? [{ label: 'Donate', kind: 'donate', url: '' }] : []), { label: 'Message us', kind: 'message', url: '' }] };
    }
    case 'ice_breakers': return { ...base, questions: (c.questions || ['How can I volunteer?']).map((q) => (typeof q === 'string' ? { question: q, msg: toEd({ text: '' }) } : { question: q.question, msg: toEd(q.answer) })) };
    case 'menu': return { ...base, items: (c.items && c.items.length ? c.items : [{ title: 'Donate', url: '' }]).map((it) => ({ title: it.title || '', kind: it.answer ? 'answer' : 'link', url: it.url || '', msg: toEd(it.answer || { text: '' }) })) };
    default: return base;
  }
}

/** What the server is sent. */
function configOf(kind, f) {
  switch (kind) {
    case 'comment_to_dm': return { posts: f.posts.length ? f.posts : 'any', keywords: words(f.keywords), public_replies: f.replies.map((r) => r.trim()).filter(Boolean), once_per_person: f.once, message: fromEd(f.msg) };
    case 'story_reply': return { keywords: words(f.keywords), message: fromEd(f.msg) };
    case 'keyword': return { keywords: words(f.keywords), match: f.match, message: fromEd(f.msg) };
    case 'welcome': return { message: fromEd(f.msg) };
    case 'ref_link':
    case 'qr_code': return { ref: f.ref.trim().toLowerCase(), label: f.label.trim() || null, message: fromEd(f.msg) };
    case 'bio_page': return { slug: f.slug.trim().toLowerCase(), title: f.title.trim(), subtitle: f.subtitle.trim(), photo_url: f.photo.trim(), buttons: f.buttons.map((b) => ({ label: b.label.trim(), kind: b.kind, url: b.url.trim() })) };
    case 'ice_breakers': return { questions: f.questions.map((q) => ({ question: q.question.trim(), answer: fromEd(q.msg) })) };
    case 'menu': return { items: f.items.map((it) => (it.kind === 'link' ? { title: it.title.trim(), url: it.url.trim() } : { title: it.title.trim(), answer: fromEd(it.msg) })) };
    default: return {};
  }
}

function problemOf(kind, f, channels) {
  if (!f.name.trim()) return 'Give the tool a name.';
  if (KINDS[kind].channel && !f.channel) return channels.length ? 'Pick the account.' : 'Connect Instagram or Facebook first, on Settings, Connections.';
  const msgProblem = (m, where) => { const p = contentProblem(m); return p ? `${where ? `${where}: ` : ''}${p}` : null; };
  switch (kind) {
    case 'comment_to_dm': return msgProblem(f.msg);
    case 'keyword': return !words(f.keywords).length ? 'Add at least one word people can send.' : msgProblem(f.msg);
    case 'story_reply':
    case 'welcome': return msgProblem(f.msg);
    case 'ref_link':
    case 'qr_code': return !/^[a-z0-9_-]{1,40}$/.test(f.ref.trim().toLowerCase()) ? 'The link word may use letters, numbers, dashes and underscores.' : msgProblem(f.msg);
    case 'bio_page':
      if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(f.slug.trim().toLowerCase())) return 'The page address needs 3 to 40 letters, numbers or dashes.';
      if (!f.buttons.length) return 'Add at least one button.';
      return f.buttons.map((b) => (!b.label.trim() ? 'Each button needs a label.' : ['link', 'volunteer', 'events'].includes(b.kind) && !/^https?:\/\//.test(b.url.trim()) ? `The button "${b.label}" needs a web address.` : null)).find(Boolean) || null;
    case 'ice_breakers': return f.questions.map((q, i) => (!q.question.trim() ? `Question ${i + 1} needs some words.` : q.question.length > 80 ? `Question ${i + 1} is over 80 characters.` : msgProblem(q.msg, `Answer ${i + 1}`))).find(Boolean) || null;
    case 'menu': return f.items.map((it, i) => (!it.title.trim() ? `Item ${i + 1} needs a title.` : it.title.length > 30 ? `Item ${i + 1} is over 30 characters.` : it.kind === 'link' ? (!/^https?:\/\//.test(it.url.trim()) ? `Item ${i + 1} needs a web address.` : null) : msgProblem(it.msg, `Item ${i + 1}`))).find(Boolean) || null;
    default: return null;
  }
}

// ---- previews ----

function Preview({ kind, f, channels }) {
  const session = useSession();
  const camp = session.campaign || {};
  const ch = channels.find((c) => c.id === f.channel);
  const app = ch && ch.platform === 'messenger' ? 'messenger' : 'instagram';
  const out = (m) => (m && m.text ? html`<${ChatBubble} side="out" by="flow" text=${fillSample(m.text, camp)} buttons=${m.buttons.filter((b) => b.title).map((b) => ({ title: b.title }))} />` : null);
  if (kind === 'bio_page') return html`<${BioPreview} f=${f} camp=${camp} />`;
  let incoming = null; let body = null;
  if (kind === 'comment_to_dm') {
    const w = words(f.keywords)[0];
    return html`<div class="gr-previews">
      <div class="gr-post" aria-label="The comment and your public reply">
        <div class="gr-post__img"><span>Your post</span></div>
        <p class="gr-cmt"><strong>sam.rivera</strong> ${w || 'Love this!'}</p>
        ${f.replies[0] && html`<p class="gr-cmt gr-cmt--reply"><strong>${(ch && ch.username) || 'you'}</strong> ${f.replies[0]}</p>`}
      </div>
      <${PhoneFrame} app=${app} title=${camp.name || 'Your campaign'} subtitle="The private message they get">${out(f.msg)}<//>
    </div>`;
  }
  if (kind === 'keyword') incoming = (words(f.keywords)[0] || 'VOLUNTEER').toUpperCase();
  if (kind === 'story_reply') incoming = 'Replied to your story';
  if (kind === 'welcome') incoming = 'Hi!';
  if (kind === 'ref_link' || kind === 'qr_code') incoming = 'Opened the chat from your link';
  if (kind === 'ice_breakers') {
    const q = f.questions[0];
    body = html`<div class="gr-starters">${f.questions.map((x, i) => html`<span key=${i} class="gr-starter">${x.question || 'A question'}</span>`)}</div>
      ${q && q.question && html`<${ChatBubble} side="in" text=${q.question} />`}${q && out(q.msg)}`;
  } else if (kind === 'menu') {
    const a = f.items.find((it) => it.kind === 'answer');
    body = html`<div class="gr-menu">${f.items.map((it, i) => html`<span key=${i}>${it.title || 'Item'}</span>`)}</div>${a && html`<${ChatBubble} side="in" text=${a.title} />`}${a && out(a.msg)}`;
  } else body = html`${incoming && html`<${ChatBubble} side="in" text=${incoming} />`}${out(f.msg)}`;
  return html`<${PhoneFrame} app=${app} title=${camp.name || 'Your campaign'} subtitle="Preview with a sample supporter">${body}<//>`;
}

function BioPreview({ f, camp }) {
  const title = f.title || camp.name || 'Your campaign';
  return html`<div class="gr-bio" aria-label="How the page looks">
    ${/^https:\/\//.test(f.photo) ? html`<img class="gr-bio__photo" src=${f.photo} alt="" />` : html`<div class="gr-bio__mono">${(title.match(/[A-Za-z0-9]/) || ['J'])[0].toUpperCase()}</div>`}
    <h3>${title}</h3>${f.subtitle && html`<p>${f.subtitle}</p>`}
    ${f.buttons.map((b, i) => html`<span key=${i} class=${`gr-bio__btn${b.kind === 'donate' ? ' is-donate' : ''}`}>${b.label || 'Button'}</span>`)}
    ${camp.paid_for_by && html`<small class="gr-bio__paid">Paid for by ${camp.paid_for_by.replace(/^paid for by /i, '')}</small>`}
  </div>`;
}

// ---- form parts ----

function MsgField({ value, onChange, label }) {
  return html`<${MessageEditor} value=${value} onChange=${onChange} maxButtons=${1} label=${label || 'The message they get'} />`;
}

function PostPicker({ channelId, value, onChange }) {
  const posts = useApi(channelId ? `/api/channels/${channelId}/posts` : null, { skip: !channelId, quiet: true });
  const items = (posts.data && posts.data.items) || [];
  const any = value.length === 0;
  return html`<div class="gr-posts">
    <${Segmented} value=${any ? 'any' : 'one'} label="Which posts" onChange=${(v) => onChange(v === 'any' ? [] : items[0] ? [items[0].external_id] : [])}
      options=${[{ value: 'any', label: 'Any post' }, { value: 'one', label: 'One post' }]} />
    ${!any && (posts.loading && !posts.data ? html`<${Skeleton} h=${120} />`
      : items.length === 0 ? html`<${Callout} icon="image" title="No posts found">Post something on the account, then come back.<//>`
        : html`<div class="gr-postgrid" role="radiogroup" aria-label="Pick the post">${items.slice(0, 18).map((p) => html`<button type="button" key=${p.external_id} role="radio" aria-checked=${value.includes(p.external_id)}
            class=${`gr-postpick${value.includes(p.external_id) ? ' is-on' : ''}`} onClick=${() => onChange([p.external_id])}>
            ${p.thumb_url ? html`<img src=${p.thumb_url} alt="" loading="lazy" />` : html`<span class="gr-postpick__ph"><${Tile} icon="image" size="sm" /></span>`}
            <span class="gr-postpick__cap">${p.caption || 'A post with no caption'}</span></button>`)}</div>`)}
    ${posts.data && posts.data.warning && html`<p class="bc-muted">${posts.data.warning}</p>`}
  </div>`;
}

function ListEditor({ items, onChange, max, placeholder, maxLength, addLabel }) {
  return html`<div class="gr-list">
    ${items.map((it, i) => html`<div class="gr-listrow" key=${i}>
      <${Input} value=${it} onInput=${(v) => onChange(items.map((x, j) => (j === i ? v : x)))} placeholder=${placeholder} maxLength=${maxLength} aria-label=${`${placeholder} ${i + 1}`} />
      <${IconButton} icon="x" label="Remove" onClick=${() => onChange(items.filter((_, j) => j !== i))} /></div>`)}
    ${items.length < max && html`<${Button} size="sm" variant="ghost" icon="plus" onClick=${() => onChange([...items, ''])}>${addLabel}<//>`}
  </div>`;
}

function SlugField({ value, onChange, toolId }) {
  const s = value.trim().toLowerCase();
  const ok = /^[a-z0-9][a-z0-9-]{2,39}$/.test(s);
  const check = useApi('/api/growth/slug-free', { params: { slug: s, except: toolId || '' }, skip: !ok, quiet: true });
  const hint = !s ? 'Like alex or alex-rivera. This is the address people visit.' : !ok ? 'Use 3 to 40 lower-case letters, numbers or dashes.'
    : check.data ? (check.data.free ? `${location.origin}/p/${s} is free.` : 'Another page already uses this address.') : 'Checking…';
  return html`<${Field} label="Page address" hint=${hint} error=${ok && check.data && !check.data.free ? 'Pick another address.' : null}>
    <${Input} value=${value} onInput=${(v) => onChange(v.toLowerCase().replace(/[^a-z0-9-]/g, ''))} prefix="/p/" maxLength=${40} /><//>`;
}

function KindForm({ kind, f, set, channels, tool, step }) {
  const chanField = KINDS[kind].channel && html`<${Field} label="Account">
    <${Select} value=${f.channel} onChange=${(v) => set({ channel: v })} placeholder="Pick the account" options=${channelOptions(channels, null)} /><//>`;
  const name = html`<${Field} label="Name" hint="Only your team sees this."><${Input} value=${f.name} onInput=${(v) => set({ name: v })} maxLength=${80} /><//>`;
  switch (kind) {
    case 'comment_to_dm': {
      const parts = [
        html`${name}${chanField}<${Field} label="Which post"><${PostPicker} channelId=${f.channel} value=${f.posts} onChange=${(v) => set({ posts: v })} /><//>`,
        html`<${Field} label="Words in the comment" optional hint="Separate words with commas. Leave it empty to answer every comment.">
            <${Input} value=${f.keywords} onInput=${(v) => set({ keywords: v })} placeholder="PLAN, SCHOOLS" /><//>
          <${Toggle} checked=${f.once} onChange=${(v) => set({ once: v })} label="Only once per person" hint="Someone who comments twice gets one message." />`,
        html`<${Field} label="Public replies" hint="One is picked at random each time, so the replies do not look automated. Up to 10.">
            <${ListEditor} items=${f.replies} onChange=${(v) => set({ replies: v })} max=${10} placeholder="Check your messages!" maxLength=${200} addLabel="Add a reply" /><//>`,
        html`<${MsgField} value=${f.msg} onChange=${(v) => set({ msg: v })} />`,
        html`<${Callout} icon="info" title="Before you turn it on">Meta allows one private message per comment, within 7 days of it. Their reply opens the normal 24 hour window.<//>
          <${Toggle} checked=${f.enabled} onChange=${(v) => set({ enabled: v })} label="Turn it on when I save" />`,
      ];
      return parts[step] || parts[0];
    }
    case 'keyword': return html`${name}
      <${Field} label="Words people send" hint="Separate words with commas, like VOLUNTEER, HELP."><${Input} value=${f.keywords} onInput=${(v) => set({ keywords: v })} placeholder="VOLUNTEER" /><//>
      <${Field} label="How to match"><${Select} value=${f.match} onChange=${(v) => set({ match: v })} options=${[{ value: 'contains', label: 'The message contains the word' }, { value: 'is', label: 'The message is exactly the word' }, { value: 'starts_with', label: 'The message starts with the word' }]} /><//>
      <${MsgField} value=${f.msg} onChange=${(v) => set({ msg: v })} label="The answer" />`;
    case 'story_reply': return html`${name}${chanField}
      <${Field} label="Only replies that say" optional hint="Leave it empty to answer every story reply."><${Input} value=${f.keywords} onInput=${(v) => set({ keywords: v })} placeholder="YES" /><//>
      <${MsgField} value=${f.msg} onChange=${(v) => set({ msg: v })} label="The answer" />`;
    case 'welcome': return html`${name}<${MsgField} value=${f.msg} onChange=${(v) => set({ msg: v })} label="The welcome message" />`;
    case 'ref_link':
    case 'qr_code': return html`${name}${chanField}
      <${Field} label="Link word" hint="A short word that tells you where people came from, like doors or rally. Gifts are counted under it too.">
        <${Input} value=${f.ref} onInput=${(v) => set({ ref: v.toLowerCase().replace(/[^a-z0-9_-]/g, '') })} placeholder="doors" maxLength=${40} /><//>
      ${kind === 'qr_code' && html`<${Field} label="Words under the code" optional><${Input} value=${f.label} onInput=${(v) => set({ label: v })} placeholder="Scan to message the campaign" maxLength=${80} /><//>`}
      <${MsgField} value=${f.msg} onChange=${(v) => set({ msg: v })} label="The first message they get" />
      <${Callout} icon="info" title="Good to know">Instagram chat links open in the Instagram app on phones. People new to the account see your starter questions first, so set those up too.<//>`;
    case 'bio_page': return html`${name}
      <${SlugField} value=${f.slug} onChange=${(v) => set({ slug: v })} toolId=${tool && tool.id} />
      <${Field} label="Big name at the top" optional hint="Leave empty to use the campaign's name."><${Input} value=${f.title} onInput=${(v) => set({ title: v })} maxLength=${80} /><//>
      <${Field} label="A line under it" optional><${Input} value=${f.subtitle} onInput=${(v) => set({ subtitle: v })} placeholder="For City Council" maxLength=${200} /><//>
      <${Field} label="Photo address" optional hint="A picture's web address, starting with https://."><${Input} value=${f.photo} onInput=${(v) => set({ photo: v })} placeholder="https://" /><//>
      ${f.buttons.some((b) => b.kind === 'message') && html`<${Field} label="Account for Message us"><${Select} value=${f.channel} onChange=${(v) => set({ channel: v })} placeholder="Pick the account" options=${channelOptions(channels, null)} /><//>`}
      <div class="gr-bbtns">
        ${f.buttons.map((b, i) => html`<div class="gr-bbtn" key=${i}>
          <${Select} value=${b.kind} onChange=${(v) => set({ buttons: f.buttons.map((x, j) => (j === i ? { ...x, kind: v } : x)) })} aria-label="Button kind"
            options=${[{ value: 'donate', label: 'Donate' }, { value: 'volunteer', label: 'Volunteer' }, { value: 'events', label: 'Events' }, { value: 'message', label: 'Message us' }, { value: 'link', label: 'Any link' }]} />
          <${Input} value=${b.label} onInput=${(v) => set({ buttons: f.buttons.map((x, j) => (j === i ? { ...x, label: v } : x)) })} placeholder="Label" maxLength=${40} aria-label="Button label" />
          <${Input} value=${b.url} onInput=${(v) => set({ buttons: f.buttons.map((x, j) => (j === i ? { ...x, url: v } : x)) })} aria-label="Web address"
            placeholder=${b.kind === 'donate' ? 'Your ActBlue page' : b.kind === 'message' ? 'Opens a chat' : 'https://'} />
          <${IconButton} icon="x" label="Remove this button" onClick=${() => set({ buttons: f.buttons.filter((_, j) => j !== i) })} />
        </div>`)}
        ${f.buttons.length < 8 && html`<${Button} size="sm" variant="ghost" icon="plus" onClick=${() => set({ buttons: [...f.buttons, { label: '', kind: 'link', url: '' }] })}>Add a button<//>`}
        <p class="bc-muted">Every button is a tracked link, so you see how many people tap each one. Donate opens your ActBlue page with the bio link tag.</p>
      </div>`;
    case 'ice_breakers': return html`${name}${chanField}
      ${f.questions.map((q, i) => html`<div class="gr-qa" key=${i}>
        <div class="gr-qa__head"><strong>Question ${i + 1}</strong><${IconButton} icon="x" label=${`Remove question ${i + 1}`} onClick=${() => set({ questions: f.questions.filter((_, j) => j !== i) })} /></div>
        <${Input} value=${q.question} onInput=${(v) => set({ questions: f.questions.map((x, j) => (j === i ? { ...x, question: v } : x)) })} placeholder="How can I volunteer?" maxLength=${80} aria-label=${`Question ${i + 1}`} />
        <${MsgField} value=${q.msg} onChange=${(v) => set({ questions: f.questions.map((x, j) => (j === i ? { ...x, msg: v } : x)) })} label="The answer" />
      </div>`)}
      ${f.questions.length < 4 && html`<${Button} size="sm" icon="plus" onClick=${() => set({ questions: [...f.questions, { question: '', msg: { text: '', buttons: [] } }] })}>Add a question<//>`}`;
    case 'menu': return html`${name}${chanField}
      ${f.items.map((it, i) => html`<div class="gr-qa" key=${i}>
        <div class="gr-qa__head"><strong>Item ${i + 1}</strong><${IconButton} icon="x" label=${`Remove item ${i + 1}`} onClick=${() => set({ items: f.items.filter((_, j) => j !== i) })} /></div>
        <${Input} value=${it.title} onInput=${(v) => set({ items: f.items.map((x, j) => (j === i ? { ...x, title: v } : x)) })} placeholder="Donate" maxLength=${30} aria-label=${`Item ${i + 1} title`} />
        <${Segmented} size="sm" value=${it.kind} label="What it does" onChange=${(v) => set({ items: f.items.map((x, j) => (j === i ? { ...x, kind: v } : x)) })}
          options=${[{ value: 'link', label: 'Opens a link' }, { value: 'answer', label: 'Sends an answer' }]} />
        ${it.kind === 'link' ? html`<${Input} value=${it.url} onInput=${(v) => set({ items: f.items.map((x, j) => (j === i ? { ...x, url: v } : x)) })} placeholder="https://" aria-label=${`Item ${i + 1} address`} />`
          : html`<${MsgField} value=${it.msg} onChange=${(v) => set({ items: f.items.map((x, j) => (j === i ? { ...x, msg: v } : x)) })} label="The answer" />`}
      </div>`)}
      ${f.items.length < 20 && html`<${Button} size="sm" icon="plus" onClick=${() => set({ items: [...f.items, { title: '', kind: 'answer', url: '', msg: { text: '', buttons: [] } }] })}>Add an item<//>`}`;
    default: return name;
  }
}

/** "Keyword" → "keyword", but "QR code" stays "QR code". */
const lowerFirst = (t) => (/^[A-Z]{2}/.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1));

const WIZ = ['The post', 'Words', 'Public replies', 'The message', 'Turn it on'];

function ToolEditor({ open, onClose, kind, tool, onSaved }) {
  const channels = useChannels();
  const canGive = !!(useSession().campaign || {}).donate_url;
  const phone = usePhone();
  const [f, setF] = useState(null);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState('edit');
  useEffect(() => {
    if (!open || !kind) return;
    const v = initial(kind, tool, canGive);
    if (!v.channel && channels.length === 1) v.channel = channels[0].id;
    v._for = `${kind}:${tool ? tool.id : ''}`;
    setF(v); setStep(0); setView('edit');
  }, [open, kind, tool && tool.id]);
  useEffect(() => { if (f && !f.channel && channels.length === 1) setF({ ...f, channel: channels[0].id }); }, [channels.length]);
  // Until the form for this kind is set up, draw nothing (the last tool's fields do not fit this one).
  if (!open || !kind || !f || f._for !== `${kind}:${tool ? tool.id : ''}`) return null;
  const set = (p) => setF({ ...f, ...p });
  const problem = problemOf(kind, f, channels);
  const wizard = kind === 'comment_to_dm' && !tool;
  const save = async () => {
    setBusy(true);
    try {
      const body = { name: f.name.trim(), channel_id: f.channel || null, config: configOf(kind, f), enabled: f.enabled };
      const out = tool ? await api.patch(`/api/growth/tools/${tool.id}`, body) : await api.post('/api/growth/tools', { kind, ...body });
      if ((kind === 'ice_breakers' || kind === 'menu') && out.channel_id && out.channel_items && out.enabled) {
        try {
          await api.post(`/api/channels/${out.channel_id}/${kind === 'menu' ? 'menu' : 'ice-breakers'}`, { items: out.channel_items }, { quiet: true });
          toast(kind === 'menu' ? 'Saved and put on the account.' : 'Saved and put on the account. People new to you see them first.', { tone: 'good' });
        } catch (e) {
          toast(`Saved here, but the account did not take it: ${e.message}`, { tone: 'warn' });
        }
      } else toast(out.enabled ? 'Saved. It is on.' : 'Saved. It is off until you turn it on.', { tone: 'good' });
      onSaved(out); onClose();
    } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  const last = !wizard || step === WIZ.length - 1;
  const footer = html`<span class="bc-foot-note">${last ? problem || '' : ''}</span>
    <${Button} onClick=${wizard && step > 0 ? () => setStep(step - 1) : onClose}>${wizard && step > 0 ? 'Back' : 'Cancel'}<//>
    ${last ? html`<${Button} variant="primary" loading=${busy} disabled=${!!problem} onClick=${save}>${tool ? 'Save' : f.enabled ? 'Save and turn on' : 'Save'}<//>`
      : html`<${Button} variant="primary" disabled=${step === 0 && !f.channel} onClick=${() => setStep(step + 1)}>Next<//>`}`;
  const form = html`<div class="bc-form">
    ${wizard && html`<${Stepper} steps=${WIZ} current=${step} onStep=${setStep} />`}
    <${KindForm} kind=${kind} f=${f} set=${set} channels=${channels} tool=${tool} step=${wizard ? step : 'all'} />
    ${kind === 'comment_to_dm' && !wizard && html`${[1, 2, 3].map((s) => html`<${KindForm} key=${s} kind=${kind} f=${f} set=${set} channels=${channels} tool=${tool} step=${s} />`)}`}
  </div>`;
  return html`<${Sheet} open=${open} onClose=${onClose} size="full" class="bc-sheet" title=${tool ? `Edit ${tool.name}` : `New ${lowerFirst(KINDS[kind].title)}`} subtitle=${KINDS[kind].desc} footer=${footer}>
    ${phone ? html`<${Segmented} full value=${view} onChange=${setView} label="Show" options=${[{ value: 'edit', label: 'Set up' }, { value: 'look', label: 'Preview' }]} />
        ${view === 'edit' ? form : html`<div class="bc-side"><${Preview} kind=${kind} f=${f} channels=${channels} /></div>`}`
      : html`<div class="bc-compose">${form}<aside class="bc-side"><${Preview} kind=${kind} f=${f} channels=${channels} /></aside></div>`}
  <//>`;
}

// ---- QR codes ----

function printSheet(tool) {
  const w = window.open('', '_blank');
  if (!w) { toast('Your browser blocked the print window. Allow pop-ups for Campaign HQ and try again.', { tone: 'warn' }); return; }
  const d = w.document;
  d.title = `${tool.name} QR codes`;
  const link = d.createElement('link'); link.rel = 'stylesheet'; link.href = '/css/pages/growth.css'; d.head.appendChild(link);
  d.body.className = 'gr-printsheet';
  const label = (tool.config && tool.config.label) || 'Scan to message the campaign';
  for (let i = 0; i < 6; i += 1) {
    const cell = d.createElement('div'); cell.className = 'gr-printcell';
    const img = d.createElement('img'); img.src = `/api/growth/tools/${encodeURIComponent(tool.id)}/qr.svg?size=600`; img.alt = 'QR code';
    const p = d.createElement('p'); p.textContent = label;
    cell.append(img, p); d.body.appendChild(cell);
  }
  let waited = 0;
  const go = () => { const imgs = [...d.images]; if (imgs.every((x) => x.complete) || waited > 40) { w.focus(); w.print(); } else { waited += 1; setTimeout(go, 100); } };
  setTimeout(go, 200);
}

function QrSheet({ tool, onClose }) {
  if (!tool) return null;
  const src = `/api/growth/tools/${encodeURIComponent(tool.id)}`;
  const target = tool.short_url || tool.target_url;
  return html`<${Sheet} open=${!!tool} onClose=${onClose} title=${`QR code for ${tool.name}`} subtitle="Scans are counted, then open the chat or page."
    footer=${html`<${Button} onClick=${onClose}>Close<//><${Button} variant="primary" icon="printer" onClick=${() => printSheet(tool)}>Print a sheet of 6<//>`}>
    <div class="gr-qr">
      <img class="gr-qr__img" src=${`${src}/qr.svg?size=480`} alt=${`QR code that opens ${tool.target_url || 'the chat'}`} width="240" height="240" />
      <div class="gr-qr__side">
        <${Field} label="It opens"><div class="gr-url"><span>${target}</span><${CopyButton} text=${target} label="Copy" /></div><//>
        ${tool.target_url && tool.target_url !== target && html`<p class="bc-muted">Then goes on to ${tool.target_url}</p>`}
        <div class="bc-actions">
          <${Button} icon="download" href=${`${src}/qr.png?size=1200&download=1`} download>Picture (PNG)<//>
          <${Button} icon="download" href=${`${src}/qr.svg?size=1200&download=1`} download>For printers (SVG)<//>
        </div>
        <p class="bc-muted">Print it at least 2 cm wide. Test a scan before printing many.</p>
      </div>
    </div>
  <//>`;
}

// ---- the list ----

function ToolCard({ t, onEdit, onQr, onChanged }) {
  const session = useSession();
  const canEdit = session.can('edit_automations');
  const k = KINDS[t.kind] || { title: t.kind, icon: 'zap' };
  const [busy, setBusy] = useState(false);
  const flip = async (on) => {
    setBusy(true);
    try {
      const out = await api.patch(`/api/growth/tools/${t.id}`, { enabled: on });
      if (on && (t.kind === 'ice_breakers' || t.kind === 'menu') && out.channel_id && out.channel_items) {
        await api.post(`/api/channels/${out.channel_id}/${t.kind === 'menu' ? 'menu' : 'ice-breakers'}`, { items: out.channel_items }, { quiet: true }).catch(() => {});
      }
      toast(on ? `${t.name} is on.` : `${t.name} is off.`); onChanged();
    } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!(await confirm({ title: `Delete ${t.name}?`, body: t.owns_flow ? 'Its own flow goes too. Flows people already went through are archived so the numbers stay.' : 'The flow it used stays; its trigger is switched off.', confirmLabel: 'Delete', danger: true }))) return;
    try { await api.del(`/api/growth/tools/${t.id}`); toast('Deleted.'); onChanged(); } catch (_) { /* toast */ }
  };
  const stats = [
    ['Started', t.trigger_hits || t.runs || 0],
    ...(t.short_url || t.kind === 'bio_page' ? [['Taps', t.clicks || 0]] : []),
    ...(session.can('view_money') ? [['Raised', null, t.raised_cents || 0]] : []),
  ];
  // People who can edit see the switch, so the badge is only for people who can't.
  return html`<${Card} class=${`gr-tool${t.enabled ? '' : ' is-off'}`} icon=${k.icon} title=${t.name} subtitle=${t.summary || k.title}
    action=${!canEdit && html`<${Badge} tone=${t.enabled ? 'mint' : 'slate'} dot>${t.enabled ? 'On' : 'Off'}<//>`}>
    <div class="gr-tool__nums">${stats.map(([label, n, cents]) => html`<span key=${label}><strong>${cents !== undefined ? money(cents) : num(n)}</strong>${label}</span>`)}</div>
    ${t.page_url && html`<div class="gr-url"><span>${t.page_url}</span><${CopyButton} text=${t.page_url} label="Copy" /></div>`}
    ${!t.page_url && t.target_url && html`<div class="gr-url"><span>${t.short_url || t.target_url}</span><${CopyButton} text=${t.short_url || t.target_url} label="Copy" /></div>`}
    <div class="bc-actions">
      ${canEdit && html`<${Toggle} checked=${!!t.enabled} disabled=${busy} onChange=${flip} label=${t.enabled ? 'On' : 'Off'} />`}
      <span class="bc-spacer"></span>
      ${t.has_qr && html`<${IconButton} icon="qr-code" label=${`QR code for ${t.name}`} onClick=${onQr} />`}
      ${t.page_url && html`<${IconButton} icon="external-link" label=${`Open ${t.name}`} href=${t.page_url} target="_blank" rel="noopener" />`}
      ${canEdit && html`<${Button} size="sm" icon="pencil" onClick=${onEdit}>Edit<//>`}
      ${canEdit && html`<${IconButton} icon="trash-2" label=${`Delete ${t.name}`} onClick=${remove} />`}
    </div>
  <//>`;
}

export default function GrowthPage() {
  useCss('/css/pages/broadcasts.css');
  useCss('/css/pages/growth.css');
  const session = useSession();
  const canEdit = session.can('edit_automations');
  const phone = usePhone();
  const list = useApi('/api/growth/tools', { live: ['growth.*', 'flows.*'] });
  const [edit, setEdit] = useState(null);
  const [qr, setQr] = useState(null);
  const [filter, setFilter] = useState('all');
  const items = (list.data && list.data.items) || [];
  const loading = list.loading && !list.data;
  const shown = filter === 'all' ? items : items.filter((t) => (filter === 'on' ? t.enabled : !t.enabled));
  const total = (k) => items.reduce((s, t) => s + (t[k] || 0), 0);
  const start = (kind) => setEdit({ kind, tool: null });
  const newMenu = canEdit && html`<${Menu} align="end" label="Make a growth tool"
    trigger=${html`<${Button} variant="primary" icon="plus">New growth tool<//>`}
    items=${ORDER.map((k) => ({ label: KINDS[k].title, icon: KINDS[k].icon, onClick: () => start(k) }))} />`;
  return html`<${Page} title="Growth tools" subtitle="Ways people start a conversation with the campaign, each with its own automatic answer." actions=${!phone && newMenu}>
    <${Grid} min=${150} cols=${3}>
      <${Stat} filled size="lg" tone="lavender" icon="messages-square" label="Conversations started by growth tools" value=${num(total('trigger_hits'))} loading=${loading}
        sub=${`${plural(items.filter((t) => t.enabled).length, 'tool')} on`} style=${{ gridColumn: '1 / -1' }} />
      <${Stat} icon="mouse-pointer-click" label="Link and QR taps" value=${num(total('clicks'))} loading=${loading} />
      <${Stat} icon="workflow" label="Flows they started" value=${num(total('runs'))} loading=${loading} />
      ${session.can('view_money') ? html`<${Stat} icon="hand-coins" label="Raised through them" value=${money(total('raised_cents'))} loading=${loading} />`
        : html`<${Stat} icon="zap" label="Tools" value=${num(items.length)} loading=${loading} />`}
    <//>
    <div class="bc-bar"><${Segmented} value=${filter} onChange=${setFilter} label="Show" options=${[{ value: 'all', label: 'All' }, { value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} /></div>
    ${loading ? html`<${Grid} min=${300}><${Skeleton} h=${180} /><${Skeleton} h=${180} /><${Skeleton} h=${180} /><//>`
      : shown.length === 0 ? html`<${EmptyState} icon="message-circle" title=${items.length ? 'Nothing here' : 'No growth tools yet'}
          action=${canEdit && !items.length && html`<${Button} variant="primary" icon="plus" onClick=${() => start('comment_to_dm')}>Make a comment to message<//>`}>
          ${items.length ? 'No tools match.' : 'Start with a comment to message: people comment a word on your post and get your message with a donate button.'}<//>`
        : html`<${Grid} min=${320} cols=${3}>${shown.map((t) => html`<${ToolCard} key=${t.id} t=${t} onChanged=${() => list.reload()}
            onEdit=${() => api.get(`/api/growth/tools/${t.id}`).then((full) => setEdit({ kind: t.kind, tool: full }), () => {})} onQr=${() => setQr(t)} />`)}<//>`}
    ${canEdit && html`<${Card} title=${items.length ? 'Add another growth tool' : 'Add a growth tool'} subtitle="Pick what you want people to do.">
      <div class="gr-kinds">${ORDER.map((k) => html`<button type="button" key=${k} class="gr-kind" onClick=${() => start(k)}>
        <${Tile} icon=${KINDS[k].icon} /><span><strong>${KINDS[k].title}</strong><small>${KINDS[k].desc}</small></span></button>`)}</div>
    <//>`}
    <${ToolEditor} open=${!!edit} kind=${edit && edit.kind} tool=${edit && edit.tool} onClose=${() => setEdit(null)} onSaved=${() => list.reload()} />
    <${QrSheet} tool=${qr} onClose=${() => setQr(null)} />
  <//>`;
}
