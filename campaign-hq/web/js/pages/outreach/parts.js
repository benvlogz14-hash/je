// Shared by Texts and Mass messages: what is connected, and the state words.

import { html, useState } from '/js/lib/html.js';
import { Callout, Button, IconButton, Badge, Icon, Sheet, Field, CopyButton } from '/js/ui/index.js';
import { useSession } from '/js/lib/store.js';

export function SetupStrip({ setup: x, channel, oneToOne }) {
  const s = useSession();
  if (!x) return null;
  if (x.practice) return html`<p class="pp-practice"><${Icon} name="flask-conical" size=${15} /><span><strong>Practice mode.</strong> Nothing really goes out while the sample data is on.</span></p>`;
  const sms = channel !== 'email' && !x.sms; const mail = channel !== 'sms' && !x.email;
  // Asking Twilio or SendGrid failed: say so, or replies and opt-outs just seem not to come.
  const stale = [channel !== 'email' && x.sms && x.texts && x.texts.last_error, channel !== 'sms' && x.email && x.email_stops && x.email_stops.last_error].filter(Boolean);
  const trouble = stale.map((why) => html`<${Callout} key=${why} tone="warn" icon="wifi-off" title="Replies and opt-outs are not updating">${why}<//>`);
  // Asked for at Send, so say it before anyone writes (mass messages only; the Texts page passes `oneToOne`).
  const paid = !oneToOne && !x.paid_for_by && html`<${Callout} tone="warn" title="Fill in who paid before you send">Mass messages must say who paid. ${s.can('manage_settings') ? html`<${Button} size="sm" href="/settings">Add it<//>` : 'An admin can add it in Settings, Campaign.'}<//>`;
  if (!sms && !mail) {
    if (channel === 'sms' || !x.email) return html`${trouble}${paid}`;
    return html`${trouble}${paid}${!x.online && html`<${Callout} tone="warn" icon="wifi-off" title="Mass email cannot go out yet">Campaign HQ has to be online with its own web address first, so the unsubscribe link works. You can write and save emails now.<//>`}
      ${!x.mailing_address && html`<${Callout} tone="warn" title="Mass email needs a mailing address">Add it in Settings, Connections, Instagram and Facebook, under Privacy pages.
        ${s.can('manage_connections') && html` <${Button} size="sm" href="/settings/connections/meta">Add it<//>`}<//>`}`;
  }
  return html`${paid}<${Callout} tone="warn" icon="plug" title=${sms && mail ? 'Texts and mass email are not connected yet' : sms ? 'Texting is not connected yet' : 'Mass email is not connected yet'}>
    ${sms ? 'Twilio sends the texts. ' : ''}${mail ? 'SendGrid sends the emails. ' : ''}${mail && !x.online ? 'Mass email also needs Campaign HQ to have its own web address. ' : ''}You can write and save messages now.
    ${s.can('manage_connections') ? html` <${Button} size="sm" href=${`/settings/connections#conn-${sms ? 'twilio' : 'sendgrid'}`}>Connect<//>` : ' An admin can connect it in Settings.'}<//>`;
}

export const STATUS = { draft: ['slate', 'Draft'], waiting: ['butter', 'Waiting for a yes'], scheduled: ['sky', 'Scheduled'], sending: ['peach', 'Sending'], paused: ['rose', 'Paused'], sent: ['mint', 'Sent'], cancelled: ['slate', 'Stopped'] };
export const StatusBadge = ({ b }) => { const [tone, label] = STATUS[b.status] || ['slate', b.status]; return html`<${Badge} tone=${tone} dot>${label}<//>`; };

/** Pictures in texts are fetched by the phone company from a web address, so say so before anything is written. */
export const noPictures = (x) => !!x && !x.practice && !x.online;
export const NO_PICTURES = 'Picture texts need Campaign HQ to be online with its own web address. Plain texts work now.';

/** For whoever sets it up: the addresses Twilio and SendGrid need, so replies and results come back here. */
export function SetupButton({ setup: x }) {
  const s = useSession();
  const [open, setOpen] = useState(false);
  if (!x || !s.can('manage_connections')) return null;
  const one = (label, url, hint) => html`<div><strong>${label}</strong><p>${hint}</p>${url ? html`<div class="pp-row"><code class="pp-code">${url}</code><${CopyButton} text=${url} /></div>` : html`<p class="pp-empty">This shows once Campaign HQ is online with its own web address.</p>`}</div>`;
  return html`<${IconButton} icon="settings-2" label="Texting and email setup" onClick=${() => setOpen(true)} />
    <${Sheet} open=${open} onClose=${() => setOpen(false)} title="Texting and email setup" footer=${html`<${Button} href="/settings/connections#conn-sendgrid">SendGrid<//><${Button} href="/settings/connections#conn-twilio" variant="primary">Twilio<//>`}>
      <div class="pp-form">${one('Replies to your texts', x.online && x.inbound_url, 'In Twilio, open your number and paste this under "A message comes in".')}
        ${one('Opened and clicked emails', x.online && x.sendgrid_url, 'In SendGrid, open Mail Settings, Event Webhook, and paste this.')}</div><//>`;
}
