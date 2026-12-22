// Shared by Texts and Mass messages: what is connected, and the state words.

import { html } from '/js/lib/html.js';
import { Callout, Button, Badge, Icon } from '/js/ui/index.js';
import { useSession } from '/js/lib/store.js';

export function SetupStrip({ setup: x, channel }) {
  const s = useSession();
  if (!x) return null;
  if (x.practice) return html`<p class="pp-practice"><${Icon} name="flask-conical" size=${15} /><span><strong>Practice mode.</strong> Nothing really goes out while the sample data is on.</span></p>`;
  const sms = channel !== 'email' && !x.sms; const mail = channel !== 'sms' && !x.email;
  if (!sms && !mail) {
    return channel !== 'sms' && x.email && !x.mailing_address ? html`<${Callout} tone="warn" title="Mass email needs a mailing address">Add it in Settings, Connections, Instagram and Facebook.<//>` : null;
  }
  return html`<${Callout} tone="warn" icon="plug" title=${sms && mail ? 'Texts and mass email are not connected yet' : sms ? 'Texting is not connected yet' : 'Mass email is not connected yet'}>
    ${sms ? 'Twilio sends the texts. ' : ''}${mail ? 'SendGrid sends the emails. ' : ''}You can write and save messages now.
    ${s.can('manage_connections') ? html` <${Button} size="sm" href=${`/settings/connections/${sms ? 'twilio' : 'sendgrid'}`}>Connect<//>` : ' An admin can connect it in Settings.'}<//>`;
}

export const STATUS = { draft: ['slate', 'Draft'], waiting: ['butter', 'Waiting for a yes'], scheduled: ['sky', 'Scheduled'], sending: ['peach', 'Sending'], paused: ['rose', 'Paused'], sent: ['mint', 'Sent'], cancelled: ['slate', 'Stopped'] };
export const StatusBadge = ({ b }) => { const [tone, label] = STATUS[b.status] || ['slate', b.status]; return html`<${Badge} tone=${tone} dot>${label}<//>`; };
