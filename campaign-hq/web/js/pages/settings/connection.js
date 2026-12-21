// Settings, Connections, one connection (/settings/connections/:id): loads the card named in the CONNECTIONS registry
// (`file`) and shows its page. An unknown id gets a plain message and a way back.

import { html, useState, useEffect } from '/js/lib/html.js';
import { Page, EmptyState, Button, Skeleton } from '/js/ui/index.js';
import { CONNECTIONS } from '/js/pages/registry.js';

const BACK = { label: 'Connections', href: '/settings/connections' };

export default function ConnectionPage({ route }) {
  const id = (route && route.params && route.params.id) || '';
  const conn = CONNECTIONS.find((c) => c.id === id);
  const [state, setState] = useState({ mod: null, error: null, id: null });

  useEffect(() => {
    if (!conn) return undefined;
    let live = true;
    setState({ mod: null, error: null, id: conn.id });
    import(conn.file).then(
      (mod) => { if (live) setState({ mod, error: null, id: conn.id }); },
      (error) => { if (live) setState({ mod: null, error, id: conn.id }); },
    );
    return () => { live = false; };
  }, [conn && conn.file]);

  if (!conn) {
    return html`<${Page} title="Connection not found" back=${BACK}>
      <${EmptyState} icon="plug" title="We could not find that connection"
        action=${html`<${Button} href="/settings/connections">See all connections<//>`}>
        It may have been renamed. Pick it from the list instead.
      <//>
    <//>`;
  }
  if (state.error && state.id === conn.id) {
    return html`<${Page} title=${conn.label} back=${BACK}>
      <${EmptyState} icon="wifi-off" title="This page did not load"
        action=${html`<${Button} onClick=${() => location.reload()}>Try again<//>`}>
        Check the connection to Campaign HQ, then try again.
      <//>
    <//>`;
  }
  const Card = state.mod && state.id === conn.id ? state.mod.default : null;
  if (!Card) return html`<${Page} title=${conn.label} back=${BACK}><${Skeleton} h=${240} /><//>`;
  return html`<${Card} route=${route} />`;
}
