// Page stylesheets: loadCss(href) adds a <link rel="stylesheet"> once and resolves when it has loaded;
// useCss(href) does the same from a component and tells you when it is ready.

import { useState, useEffect } from './html.js';

const loads = new Map(); // absolute href -> Promise

// Demo: "/css/..." is read from the site's own folder.
const SITE = new URL('../../', import.meta.url);
function abs(href) { return new URL(String(href).replace(/^\/(?!\/)/, ''), SITE).href; }

/** Add the stylesheet once. Resolves with the <link> when it has loaded; rejects (and forgets it) if it fails. */
export function loadCss(href) {
  const key = abs(href);
  if (loads.has(key)) return loads.get(key);
  const existing = [...document.querySelectorAll('link[rel="stylesheet"]')].find((l) => l.href === key);
  const p = new Promise((resolve, reject) => {
    const link = existing || document.createElement('link');
    if (existing && existing.sheet) { resolve(existing); return; }
    link.addEventListener('load', () => resolve(link), { once: true });
    link.addEventListener('error', () => {
      loads.delete(key);
      if (!existing) link.remove();
      reject(new Error('A stylesheet did not load: ' + href));
    }, { once: true });
    if (!existing) {
      link.rel = 'stylesheet';
      link.href = key;
      link.dataset.hqCss = '';
      document.head.appendChild(link);
    }
  });
  loads.set(key, p);
  return p;
}

/** Load a stylesheet from a component. Gives true once it has loaded (or failed, so the page still shows). */
export function useCss(href) {
  const [ready, setReady] = useState(() => !href);
  useEffect(() => {
    if (!href) { setReady(true); return undefined; }
    let live = true;
    loadCss(href).then(() => live && setReady(true), (e) => { console.warn(e.message); if (live) setReady(true); });
    return () => { live = false; };
  }, [href]);
  return ready;
}
