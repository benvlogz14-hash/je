// zspañol, the Spanish edition: the words the site prints, in Spanish.
// Templates and scripts write their words in English and pass them through t(): English pages get exactly that
// English, Spanish pages (everything under /es/) get the Spanish below. A phrase with no Spanish yet stays in
// English, and `node build.js` lists it, so nothing ever breaks.
//   t('More coverage')                     -> "Más cobertura" on Spanish pages
//   t('Page {n} of {pages}', { n, pages }) -> words in {braces} are filled in
//   n(count, '{n} update', '{n} updates')  -> the right one for the number
//   t('Watch|heading')                     -> "Watch" in English; the words after | only tell two Spanish uses apart
// PAGES is used while the site is built. SCRIPTS is also sent to every Spanish page as data for the browser
// scripts (window.zspan.t in js/site.js), so keep it to what the scripts print.
// The stories themselves are translated in content/es/ (see README: "zspañol").

let lang = 'en';
const missing = new Set();

const PAGES = {
};

const SCRIPTS = {
};

// build.js calls use() before each edition is drawn (site: that edition's content, for the helpers that need it).
function use(l, site) { lang = l === 'es' ? 'es' : 'en'; module.exports.site = site || null; }
const current = () => lang;

function t(key, vars) {
  let s = String(key);
  const cut = s.indexOf('|');
  if (cut > -1) s = s.slice(0, cut);
  if (lang === 'es') {
    const es = PAGES[key] != null ? PAGES[key] : SCRIPTS[key];
    if (es != null) s = es; else missing.add(String(key));
  }
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m)) : s;
}
const n = (count, one, many, vars) => t(count === 1 ? one : many, Object.assign({ n: count }, vars));

const locale = () => (lang === 'es' ? 'es-US' : 'en-US');
const base = () => (lang === 'es' ? '/es' : '');
// The logo's word: zspan., or zspañol. on the Spanish pages.
const brand = () => (lang === 'es' ? 'zspañol' : 'zspan');

// A link to one of our pages, in the edition being built: "/story/x/" is "/es/story/x/" on the Spanish pages.
// Files every page shares (pictures, scripts, the live data, the editor) keep their one address.
const SHARED = /^\/(?:assets|js|data|admin|vault|tools)(?:\/|$)|^\/(?:site\.css|robots\.txt|sitemap\.xml)$/;
function localize(p) {
  if (typeof p !== 'string' || !/^\/(?!\/)/.test(p) || /^\/es(?:[/?#]|$)/.test(p) || SHARED.test(p)) return p;
  return '/es' + p;
}
const href = (p) => (lang === 'es' ? localize(p) : p);
// The same page in the other edition: "/es/story/x/" <-> "/story/x/".
const english = (p) => String(p || '/').replace(/^\/es(?=[/?#]|$)/, '') || '/';
const spanish = (p) => '/es' + english(p);

// The words the browser scripts need, as JSON for a Spanish page (nothing on English pages).
const forScripts = () => (lang === 'es' ? JSON.stringify(SCRIPTS).replace(/</g, '\\u003c') : '');

module.exports = { use, current, t, n, locale, base, brand, href, localize, english, spanish, forScripts, missing, PAGES, SCRIPTS, site: null };
