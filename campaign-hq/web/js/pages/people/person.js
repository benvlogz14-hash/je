// One contact on a page of their own (/people/:id).

import { html } from '/js/lib/html.js';
import { Page, Card } from '/js/ui/index.js';
import { useCss } from '/js/lib/css.js';
import { navigate, useRoute } from '/js/lib/router.js';
import { PersonCard } from './card.js';

export default function PersonPage({ params }) {
  useCss('/css/pages/people.css');
  const route = useRoute();
  const id = (params && params.id) || route.params.id;
  return html`<${Page} title="Contact" back="/people" class="pp pp--one"><${Card}><${PersonCard} key=${id} id=${id} onGone=${() => navigate('/people')} /><//><//>`;
}
