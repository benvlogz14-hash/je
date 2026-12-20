// Messaging pieces: an iPhone drawn in CSS (for previews of DMs and the phone simulator) and chat bubbles with buttons,
// quick replies, cards and a small label under automated messages.

import { html } from '/js/lib/html.js';
import { time as fmtTime } from '/js/lib/format.js';
import { cx, Icon } from './base.js';
import { Avatar } from './data.js';

const APPS = {
  instagram: { label: 'Instagram', icon: 'instagram' },
  messenger: { label: 'Messenger', icon: 'facebook' },
  plain: { label: 'Messages', icon: 'message-circle' },
};

/** app: instagram | messenger | plain. children are the messages; footer replaces the message box. */
export function PhoneFrame({ app = 'plain', title, subtitle, avatar, footer, children, class: klass, ...rest }) {
  const a = APPS[app] || APPS.plain;
  return html`<div class=${cx('hq-phone', `hq-phone--${app}`, klass)} role="group" aria-label=${`${a.label} preview${title ? ` with ${title}` : ''}`} ...${rest}>
    <div class="hq-phone__screen">
      <div class="hq-phone__status" aria-hidden="true"><span>9:41</span><span class="hq-phone__island"></span><span class="hq-phone__bars"><i></i><i></i><i></i></span></div>
      <div class="hq-phone__bar">
        <${Icon} name="chevron-left" size=${22} class="hq-phone__back" />
        ${avatar !== false && html`<${Avatar} name=${title || a.label} src=${typeof avatar === 'string' ? avatar : undefined} size=${32} />`}
        <div class="hq-phone__who">
          <span class="hq-phone__title">${title || a.label}</span>
          ${subtitle && html`<span class="hq-phone__sub">${subtitle}</span>`}
        </div>
        <${Icon} name=${a.icon} size=${18} class="hq-phone__app" label=${a.label} />
      </div>
      <div class="hq-phone__thread">${children}</div>
      <div class="hq-phone__foot">${footer || html`<div class="hq-phone__box" aria-hidden="true"><span>Message...</span><${Icon} name="send" size=${18} /></div>`}</div>
    </div>
  </div>`;
}

const BY = { flow: 'Automated', ai: 'Written by AI', agent: 'Sent by the team', broadcast: 'Broadcast' };
const BY_ICON = { flow: 'workflow', ai: 'sparkles', agent: 'user', broadcast: 'megaphone' };

/**
 * side: in | out. buttons: [{ title, url, onClick }] (up to 3). quickReplies: [{ title, onClick }]. card: { title, subtitle,
 * image_url }. status: sent | delivered | read | failed | blocked. by: flow | ai | agent | broadcast.
 */
export function ChatBubble({ side = 'in', text, image, buttons, quickReplies, card, time, status, by, class: klass, ...rest }) {
  const out = side === 'out';
  const stat = { sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Not sent', blocked: 'Blocked by the 24 hour rule' }[status];
  return html`<div class=${cx('hq-chat', out ? 'hq-chat--out' : 'hq-chat--in', out && by && by !== 'agent' && 'is-auto', klass)} ...${rest}>
    <div class="hq-chat__stack">
      ${image && html`<img class="hq-chat__img" src=${image} alt="Picture in the message" loading="lazy" />`}
      ${card && html`<div class="hq-chat__card">
        ${card.image_url && html`<img src=${card.image_url} alt="" loading="lazy" />`}
        <div class="hq-chat__cardtext"><strong>${card.title}</strong>${card.subtitle && html`<span>${card.subtitle}</span>`}</div>
      </div>`}
      ${text && html`<p class="hq-chat__bubble">${text}</p>`}
      ${buttons && buttons.length > 0 && html`<div class="hq-chat__buttons">
        ${buttons.slice(0, 3).map((b, i) => (b.url
          ? html`<a key=${i} class="hq-chat__button" href=${b.url} target="_blank" rel="noopener noreferrer">${b.title}</a>`
          : html`<button key=${i} type="button" class="hq-chat__button" onClick=${b.onClick} disabled=${!b.onClick}>${b.title}</button>`))}
      </div>`}
      ${(by || time || stat) && html`<p class="hq-chat__meta">
        ${by && html`<span class="hq-chat__by"><${Icon} name=${BY_ICON[by] || 'bot'} size=${12} />${BY[by] || by}</span>`}
        ${time && html`<time datetime=${time}>${/^\d{4}-/.test(time) ? fmtTime(time) : time}</time>`}
        ${stat && html`<span class=${cx('hq-chat__status', (status === 'failed' || status === 'blocked') && 'is-bad')}>${stat}</span>`}
      </p>`}
    </div>
    ${quickReplies && quickReplies.length > 0 && html`<div class="hq-chat__quick" role="group" aria-label="Quick replies">
      ${quickReplies.slice(0, 13).map((q, i) => html`<button key=${i} type="button" class="hq-chat__qr" onClick=${q.onClick} disabled=${!q.onClick}>${q.title}</button>`)}
    </div>`}
  </div>`;
}
