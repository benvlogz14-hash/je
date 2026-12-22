// Field, a walk list on the phone (/field/canvass/:id): the team member's own list, in walking order, with the
// script, door results and the offline queue. Managers can open any list; others only the lists given to them.

import { html } from '../../lib/html.js';
import { useRoute } from '../../lib/router.js';
import { useSession } from '../../lib/store.js';
import { CanvassView } from './shared.js';

export default function CanvassPage() {
  const { params } = useRoute();
  const s = useSession();
  const id = params.id;
  return html`<${CanvassView} cacheKey=${id} path=${`/api/field/canvass/${id}`} sendPath=${`/api/field/canvass/${id}/results`}
    backHref=${s.can('edit_fundraising') ? `/field/lists/${id}` : '/field/mine'} />`;
}
