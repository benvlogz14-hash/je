// Messaging pieces: an iPhone drawn in CSS and chat bubbles.
import { html } from '/js/lib/html.js';
import { Icon, Avatar, cx } from './base.js';

const BY = {
  flow: { label: 'Sent automatically', icon: 'workflow' },
  ai: { label: 'Written by the assistant', icon: 'sparkles' },
  agent: { label: 'Sent by a teammate', icon: 'user-round' },
  broadcast: { label: 'Part of a broadcast', icon: 'megaphone' },
};

export function ChatBubble({ side = 'in', text, image, buttons, quickReplies, card, time, status, by, byName, class: cls, ...rest }) {
  const b = by && BY[by];
  const label = by === 'agent' && byName ? `Sent by ${byName}` : b && b.label;
  return html`<div class=${cx('hq-bubble-row', `is-${side}`, by && `by-${by}`, cls)} ...${rest}>
    <div class="hq-bubble-col">
      ${image && html`<img class="hq-bubble__image" src=${image} alt="" />`}
      ${text && html`<div class="hq-bubble">${text}
        ${buttons && buttons.length > 0 && html`<div class="hq-bubble__buttons">
          ${buttons.map((bt) => html`<button type="button" class="hq-bubble__btn" onClick=${bt.onClick}>${bt.label}</button>`)}
        </div>`}
      </div>`}
      ${card && html`<div class="hq-bubble-card">
        ${card.image ? html`<img src=${card.image} alt="" class="hq-bubble-card__img" />`
          : card.tone && html`<div class=${cx('hq-bubble-card__art', `hq-tone-${card.tone}`)}><${Icon} name=${card.icon || 'heart'} size=${28} /></div>`}
        <div class="hq-bubble-card__body">
          <div class="hq-bubble-card__title">${card.title}</div>
          ${card.text && html`<div class="hq-bubble-card__text">${card.text}</div>`}
        </div>
        ${card.button && html`<button type="button" class="hq-bubble-card__btn" onClick=${card.button.onClick}>${card.button.label}</button>`}
      </div>`}
      ${quickReplies && quickReplies.length > 0 && html`<div class="hq-quick">
        ${quickReplies.map((q) => {
          const o = typeof q === 'string' ? { label: q } : q;
          return html`<button type="button" class=${cx('hq-quick__btn', o.picked && 'is-picked')} onClick=${o.onClick}>${o.label}</button>`;
        })}
      </div>`}
      ${(label || time || status) && html`<div class="hq-bubble__meta">
        ${b && html`<${Icon} name=${b.icon} size=${12} stroke=${2.4} />`}
        ${label && html`<span>${label}</span>`}
        ${time && html`<span class="hq-bubble__time">${time}</span>`}
        ${status && html`<span>${status}</span>`}
      </div>`}
    </div>
  </div>`;
}

export function PhoneFrame({ app = 'plain', title, subtitle, avatar, footer, children, class: cls, ...rest }) {
  return html`<div class=${cx('hq-phone', `is-${app}`, cls)} role="img" aria-label=${`Preview on a phone${title ? `: ${title}` : ''}`} ...${rest}>
    <div class="hq-phone__screen">
      <div class="hq-phone__status" aria-hidden="true">
        <span>9:41</span>
        <span class="hq-phone__island"></span>
        <span class="hq-phone__bars"><i></i><i></i><i></i><i></i></span>
      </div>
      <div class="hq-phone__appbar">
        <${Icon} name="chevron-left" size=${22} />
        ${(title || avatar) && html`<${Avatar} name=${avatar || title} size=${30} />`}
        <div class="hq-phone__who">
          <div class="hq-phone__title">${title}</div>
          ${subtitle && html`<div class="hq-phone__subtitle">${subtitle}</div>`}
        </div>
        <${Icon} name=${app === 'messenger' ? 'phone' : app === 'instagram' ? 'instagram' : 'info'} size=${20} />
      </div>
      <div class="hq-phone__content">${children}</div>
      <div class="hq-phone__foot">${footer || html`<div class="hq-phone__composer"><span>Message...</span><${Icon} name="smile" size=${18} /></div>`}</div>
      <span class="hq-phone__home" aria-hidden="true"></span>
    </div>
  </div>`;
}
