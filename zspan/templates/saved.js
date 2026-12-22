// Saved stories and the reader's own groups. Everything on it is drawn by js/saved.js from this browser's storage:
// the site never sees what anyone saves. Kept out of search engines.
const { esc, t, url, href } = require('../lib/h');
module.exports = (site, layout) => ({
  path: 'saved/index.html',
  html: layout(site, {
    title: t('Saved stories'), path: href('/saved/'), scripts: ['cite.js'], head: '<meta name="robots" content="noindex">',
    description: t('Stories you saved, in your own groups.'),
    body: `<div class="wrap pg sav-page">
  <header class="tr-head"><h1 class="tr-title">${t('Saved|page')}</h1><p class="tr-dek">${t('Your saved stories stay in this browser, on this device. Clearing your browsing data clears them too.')}</p></header>
  <div data-saved-page data-site-url="${esc(site.url)}"></div>
  <noscript><p>${t('Saving stories needs JavaScript switched on.')} <a href="${url.home()}">${t('Front page')}</a></p></noscript>
</div>`,
  }),
});
