// A share link for an outside volunteer (/walk/:token): one walk list, no account. The server shows the least it can
// (first name and last initial, age, party, address) and the link expires or can be turned off.

import { html } from '../../lib/html.js';
import { useRoute } from '../../lib/router.js';
import { useCss } from '../../lib/css.js';
import { CanvassView } from './shared.js';

export default function WalkPage() {
  useCss('/css/pages/field.css');
  const { params } = useRoute();
  const token = params.token;
  return html`<main class="fld-walk">
    <${CanvassView} cacheKey=${`share-${token.slice(0, 16)}`} path=${`/api/walk/${token}`} sendPath=${`/api/walk/${token}/results`} />
    <p class="fld-muted fld-small fld-walk__foot">Thank you for volunteering. Please keep what you see here to yourself; it is only for this walk.</p>
  </main>`;
}
