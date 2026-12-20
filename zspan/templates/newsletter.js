// The newsletter: /newsletter/ (sign up) and /newsletter/thanks/ (where the form lands without JavaScript).
// Sign-ups are collected by Netlify Forms (see README: "Newsletter").
const { esc, t, url } = require('../lib/h');
const { signupForm } = require('../lib/newsletter');

module.exports = function (site, layout) {
  const nl = site.newsletter || {};
  const name = nl.name || 'The Morning Span';
  const page = `<div class="wrap nl-page">
<section class="nl-hero">
  <p class="kicker">${t('Newsletter')}</p>
  <h1 class="nl-title">${esc(name)}</h1>
  <p class="nl-dek">${esc(nl.pitch || t('The news you need before your first class or shift. Five minutes, every weekday morning. Free.'))}</p>
  ${signupForm(site, { id: 'nl-page', big: true })}
</section>
<section class="nl-what">
  <h2 class="nl-h">${t('What you get')}</h2>
  <ul class="nl-list">
    ${(nl.points || [t('The five stories that matter today, each in a few lines.'), t('What changed overnight, with links to the full reporting.'), t('One thing explained properly.'), t('Nothing else. Unsubscribe with one click.')]).map((p) => `<li>${esc(p)}</li>`).join('')}
  </ul>
</section>
</div>`;
  const thanks = `<div class="wrap nl-page">
<section class="nl-hero">
  <p class="kicker">${t('Newsletter')}</p>
  <h1 class="nl-title">${t("You're on the list")}</h1>
  <p class="nl-dek">${esc(t('Thanks for signing up to {name}. Your first edition arrives on the next weekday morning.', { name }))}</p>
  <p><a class="btn" href="${url.home()}">${t('Back to the news')}</a></p>
</section>
</div>`;
  return [
    { path: 'newsletter/index.html', html: layout(site, { title: name, description: nl.pitch || t('Sign up for {name}, the {site} newsletter.', { name, site: site.name }), path: url.home() + 'newsletter/', body: page }) },
    { path: 'newsletter/thanks/index.html', html: layout(site, { title: t('Signed up'), path: url.home() + 'newsletter/thanks/', body: thanks, head: '<meta name="robots" content="noindex">' }) },
  ];
};
