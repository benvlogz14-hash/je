// One contact on a page of their own (/people/:id).

import { html } from '../../lib/html.js';
import { Page, Card } from '../../ui/index.js';
import { useCss } from '../../lib/css.js';
import { navigate, useRoute } from '../../lib/router.js';
import { PersonCard } from './card.js';

export default function PersonPage({ params }) {
  useCss('/css/pages/people.css');
  const route = useRoute();
  const id = (params && params.id) || route.params.id;
  return html`<${Page} title="Contact" back="/people" class="pp pp--one"><${Card}><${PersonCard} key=${id} id=${id} onGone=${() => navigate('/people')} /><//><//>`;
}
