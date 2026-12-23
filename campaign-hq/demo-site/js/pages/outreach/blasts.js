// Mass messages (/outreach): texts, picture texts and emails to a whole list, and how each one did.
// `?new=sms|email&list=` starts one for a list.

import { html, useState, useEffect, useRef } from '../../lib/html.js';
import { Page, Button, IconButton, Icon, Segmented, EmptyState, Skeleton, usePhone } from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { useRoute, navigate, Link } from '../../lib/router.js';
import { num, money, pct, dateTime, relTime } from '../../lib/format.js';
import { SetupStrip, StatusBadge } from './parts.js';

export default function OutreachPage() {
  useCss('/css/pages/people.css');
  const s = useSession();
  const { query: q = {} } = useRoute();
  const r = useApi('/api/outreach/blasts', { live: ['outreach.*'] });
  const setup = useApi('/api/outreach/setup');
  const [show, setShow] = useState('all');
  const small = usePhone();
  const making = useRef(false);
  const can = s.can('send_broadcasts');
  const make = async (channel, list) => {
    if (making.current) return;
    making.current = true;
    try { const x = await api.post('/api/outreach/blasts', { channel, name: channel === 'sms' ? 'New text' : 'New email', filter: list ? { list } : {} }); navigate(`/outreach/${x.id}`, { replace: !!list }); } catch { /* shown */ } finally { making.current = false; }
  };
  useEffect(() => { if (q.new && can) make(q.new === 'email' ? 'email' : 'sms', q.list); }, []);
  const items = ((r.data && r.data.items) || []).filter((b) => show === 'all' || b.channel === show);
  return html`<${Page} title="Mass messages" subtitle="Texts, pictures and emails to a whole list" wide class="pp" actions=${can && html`${small ? html`<${IconButton} icon="mail" label="New email" onClick=${() => make('email')} />` : html`<${Button} icon="mail" onClick=${() => make('email')}>New email<//>`}<${Button} variant="primary" icon="message-square-plus" onClick=${() => make('sms')}>New text<//>`}>
    <${SetupStrip} setup=${setup.data} />
    <div class="pp-bar"><${Segmented} size="sm" label="Show" value=${show} onChange=${setShow} options=${[{ value: 'all', label: 'All' }, { value: 'sms', label: 'Texts' }, { value: 'email', label: 'Emails' }]} /></div>
    ${!r.data ? html`<${Skeleton} lines=${6} />` : !items.length ? html`<${EmptyState} icon="megaphone" title="Nothing here yet">Write a text or an email, pick a list, try it on yourself, then send.<//>`
      : html`<ul class="bl">${items.map((b) => { const st = b.stats; const sent = st.sent || 0; const good = b.channel === 'sms' ? st.replies : st.opened;
        return html`<li key=${b.id} data-tone=${b.channel === 'sms' ? 'peach' : 'sky'}><${Link} href=${`/outreach/${b.id}`}>
          <span class="bl-icon"><${Icon} name=${b.channel === 'email' ? 'mail' : b.image_url ? 'image' : 'message-square'} size=${18} /></span>
          <span class="bl-what"><strong>${b.name}</strong><small>${b.channel === 'email' ? b.subject : b.body}</small></span>
          <span class="bl-when"><${StatusBadge} b=${b} /><small>${b.status === 'scheduled' && b.send_at ? dateTime(b.send_at) : relTime(b.started_at || b.created_at)}</small></span>
          <span class="bl-num"><strong>${st.raised_cents > 0 ? money(st.raised_cents) : ''}</strong><small>${st.raised_cents > 0 ? 'raised' : ''}</small></span>
          <span class="bl-num"><strong>${b.started_at ? num(sent) : ''}</strong><small>${b.started_at ? 'sent' : ''}</small></span>
          <span class="bl-num"><strong>${b.started_at && sent ? pct(good / sent) : ''}</strong><small>${b.started_at ? (b.channel === 'sms' ? 'replied' : 'opened') : ''}</small></span><//></li>`; })}</ul>`}
  <//>`;
}
