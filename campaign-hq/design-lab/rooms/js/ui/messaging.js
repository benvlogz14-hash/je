// Messaging pieces: an iPhone drawn in CSS and chat bubbles.
import { html, cx } from '/js/lib/html.js';
import { Icon, Avatar } from './core.js';

const BY = { flow: 'Sent automatically', ai: 'Written by the assistant', agent: 'Sent by a teammate', broadcast: 'Broadcast' };

export function PhoneFrame({ app = 'plain', title, subtitle, avatar, footer, children, class: c, style }) {
  return html`<div class=${cx('hq-phone', 'hq-phone--' + app, c)} style=${style} role="figure" aria-label=${'Phone preview' + (title ? ': ' + title : '')}>
    <div class="hq-phone__screen">
      <div class="hq-phone__status" aria-hidden="true">
        <span class="hq-num">9:41</span><span class="hq-phone__island"></span>
        <span class="hq-phone__sig"><i></i><i></i><i></i><i></i><b></b></span>
      </div>
      ${title ? html`<div class="hq-phone__head">
        <${Icon} name="chevron-left" size=${22} stroke=${2.4} />
        ${avatar !== false ? html`<${Avatar} name=${avatar || title} size=${32} />` : null}
        <div class="hq-phone__titles"><strong>${title}</strong>${subtitle ? html`<span>${subtitle}</span>` : null}</div>
        <${Icon} name=${app === 'messenger' ? 'phone' : 'info'} size=${20} />
      </div>` : null}
      <div class="hq-phone__body">${children}</div>
      ${footer !== undefined ? html`<div class="hq-phone__foot">${footer}</div>` : html`<div class="hq-phone__foot">
        <span class="hq-phone__composer">Message...</span></div>`}
      <span class="hq-phone__home" aria-hidden="true"></span>
    </div>
  </div>`;
}

/*
  ChatBubble. Inbound bubbles sit on a calm grey-tinted fill. Outbound replies a person typed
  are the room's solid mark colour; messages a flow sent are the room's soft fill with a
  small label underneath, so you can always tell people from automation.
*/
export function ChatBubble({ side = 'in', text, image, buttons, quickReplies, card, time, status, by, author, onQuickReply, class: c, style }) {
  const auto = by && by !== 'agent';
  return html`<div class=${cx('hq-bubble-row', 'is-' + side, auto && 'is-auto', c)} style=${style}>
    ${image ? html`<img class="hq-bubble__img" src=${image} alt="" />` : null}
    ${text ? html`<div class="hq-bubble">${text}</div>` : null}
    ${buttons && buttons.length ? html`<div class="hq-bubble__buttons">
      ${buttons.map((b) => html`<button type="button" class="hq-bubble__btn" onClick=${b.onClick}>${b.label}</button>`)}</div>` : null}
    ${card ? html`<div class="hq-bubble__card">
      ${card.image ? html`<img src=${card.image} alt="" />` : card.icon ? html`<div class="hq-bubble__cardart"><${Icon} name=${card.icon} size=${30} /></div>` : null}
      <div class="hq-bubble__cardtext"><strong>${card.title}</strong>${card.body ? html`<span>${card.body}</span>` : null}</div>
      ${card.button ? html`<button type="button" class="hq-bubble__cardbtn" onClick=${card.button.onClick}>${card.button.label}</button>` : null}
    </div>` : null}
    ${quickReplies && quickReplies.length ? html`<div class="hq-bubble__quick">
      ${quickReplies.map((q) => html`<button type="button" class="hq-bubble__qr" onClick=${() => onQuickReply && onQuickReply(q)}>${q}</button>`)}</div>` : null}
    ${auto || time || status || author ? html`<div class="hq-bubble__meta">
      ${auto ? html`<span class="hq-bubble__by"><${Icon} name=${by === 'ai' ? 'sparkles' : by === 'broadcast' ? 'megaphone' : 'zap'} size=${12} stroke=${2.4} />${BY[by]}</span>` : null}
      ${author ? html`<span>${author}</span>` : null}
      ${time ? html`<span class="hq-num">${time}</span>` : null}
      ${status ? html`<span>${status}</span>` : null}
    </div>` : null}
  </div>`;
}
