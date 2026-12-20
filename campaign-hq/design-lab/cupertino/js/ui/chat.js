// Messaging pieces: PhoneFrame (an iPhone drawn in CSS) and ChatBubble.
import { html } from '/js/lib/html.js';
import { Icon, Avatar, cx } from './base.js';

const BY = {
  flow: { icon: 'workflow', text: 'Sent automatically' },
  ai: { icon: 'sparkles', text: 'Written by the assistant' },
  broadcast: { icon: 'megaphone', text: 'Part of a broadcast' },
};

export function ChatBubble({ side = 'in', text, image, buttons, quickReplies, card, time, status, by, author, onButton, onQuickReply, class: c, style, ...rest }) {
  const auto = BY[by];
  return html`<div class=${cx('hq-bubble-row', `is-${side}`, auto && 'is-auto', c)} style=${style} ...${rest}>
    <div class="hq-bubble-col">
      ${(text || image) && html`<div class="hq-bubble">
        ${image && html`<img class="hq-bubble-img" src=${image} alt="" />`}
        ${text && html`<span>${text}</span>`}
      </div>`}
      ${card && html`<div class="hq-bubble-card">
        ${card.image && html`<div class="hq-bubble-card-img" style=${{ background: `var(--${card.tone || 'sky'}-soft)` }}>
          <${Icon} name=${card.icon || 'heart'} size=${28} /></div>`}
        <div class="hq-bubble-card-text"><strong>${card.title}</strong>${card.subtitle && html`<span>${card.subtitle}</span>`}</div>
        ${card.button && html`<button type="button" class="hq-bubble-card-btn" onClick=${() => onButton && onButton(card.button)}>${card.button}</button>`}
      </div>`}
      ${buttons && buttons.length > 0 && html`<div class="hq-bubble-buttons">
        ${buttons.map((b) => html`<button key=${b} type="button" onClick=${() => onButton && onButton(b)}>${b}</button>`)}</div>`}
      ${quickReplies && quickReplies.length > 0 && html`<div class="hq-quick">
        ${quickReplies.map((q) => html`<button key=${q} type="button" onClick=${() => onQuickReply && onQuickReply(q)}>${q}</button>`)}</div>`}
      ${(auto || by === 'agent' || time || status) && html`<div class="hq-bubble-meta">
        ${auto && html`<span class="hq-bubble-by"><${Icon} name=${auto.icon} size=${12} stroke=${2.4} />${auto.text}</span>`}
        ${by === 'agent' && author && html`<span class="hq-bubble-by">Sent by ${author}</span>`}
        ${time && html`<span>${time}</span>`}
        ${status && html`<span>${status}</span>`}
      </div>`}
    </div>
  </div>`;
}

export function PhoneFrame({ app = 'plain', title, subtitle, avatar, footer, children, class: c, style, ...rest }) {
  return html`<div class=${cx('hq-phone', `hq-phone-${app}`, c)} style=${style} ...${rest}>
    <div class="hq-phone-screen">
      <div class="hq-phone-status" aria-hidden="true">
        <span>9:41</span>
        <span class="hq-phone-island"></span>
        <span class="hq-phone-glyphs"><i class="b1"></i><i class="b2"></i><i class="b3"></i><i class="b4"></i><span class="hq-phone-batt"></span></span>
      </div>
      <div class="hq-phone-bar">
        <${Icon} name="chevron-left" size=${22} />
        ${avatar !== false && html`<${Avatar} name=${avatar || title || 'Campaign'} size=${30} />`}
        <div class="hq-phone-title"><strong>${title}</strong>${subtitle && html`<span>${subtitle}</span>`}</div>
        <${Icon} name=${app === 'messenger' ? 'phone' : 'info'} size=${20} />
      </div>
      <div class="hq-phone-body">${children}</div>
      <div class="hq-phone-foot">${footer || html`<div class="hq-phone-compose"><${Icon} name="camera" size=${18} /><span>Message</span><${Icon} name="smile" size=${18} /></div>`}</div>
      <div class="hq-phone-home" aria-hidden="true"></div>
    </div>
  </div>`;
}
