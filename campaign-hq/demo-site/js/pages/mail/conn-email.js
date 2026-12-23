// Settings, Connections, Email (/settings/connections/email): connect your own email addresses. Each person's
// email is private to them, so this connects the signed-in person's own; everyone can also do it on the Emails page.

import { html } from '../../lib/html.js';
import { Page, Skeleton, Callout } from '../../ui/index.js';
import { useApi } from '../../lib/api.js';
import { Link } from '../../lib/router.js';
import { EmailConnectionCard } from './connect.js';

export default function EmailConnectionPage() {
  const r = useApi('/api/mail/account', { live: ['mail.inbox.changed'] });
  return html`<${Page} title="Email" subtitle="Your own addresses, in one list. Nobody else can read it unless you share a conversation."
      back=${{ label: 'Connections', href: '/settings/connections' }}>
    ${!r.data ? html`<${Skeleton} h=${260} />` : html`<${EmailConnectionCard} acct=${r.data} onDone=${r.reload} />`}
    <${Callout} tone="info" icon="users" style=${{ marginTop: 16 }}>
      This connects your own addresses only. Everyone on the team, the candidate too, connects theirs on <${Link} href="/inbox/email">Emails<//>.
      There is no way for an owner or admin to connect or read someone else's email.
    <//>
  <//>`;
}
