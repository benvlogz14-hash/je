// The newsletter: /newsletter/ (sign up) and /newsletter/thanks/ (where the form lands without JavaScript).
// Sign-ups are collected by Netlify Forms (see README: "Newsletter").
const { esc } = require('../lib/h');
const { signupForm } = require('../lib/newsletter');

module.exports = function (site, layout) {
  const nl = site.newsletter || {};
  const name = nl.name || 'The Morning Span';
  const page = `<div class="wrap nl-page">
<section class="nl-hero">
  <p class="kicker">Newsletter</p>
  <h1 class="nl-title">${esc(name)}</h1>
  <p class="nl-dek">${esc(nl.pitch || 'The news you need before your first class or shift. Five minutes, every weekday morning. Free.')}</p>
  ${signupForm(site, { id: 'nl-page', big: true })}
</section>
<section class="nl-what">
  <h2 class="nl-h">What you get</h2>
  <ul class="nl-list">
    ${(nl.points || ['The five stories that matter today, each in a few lines.', 'What changed overnight, with links to the full reporting.', 'One thing explained properly.', 'Nothing else. Unsubscribe with one click.']).map((p) => `<li>${esc(p)}</li>`).join('')}
  </ul>
</section>
</div>`;
  const thanks = `<div class="wrap nl-page">
<section class="nl-hero">
  <p class="kicker">Newsletter</p>
  <h1 class="nl-title">You're on the list</h1>
  <p class="nl-dek">Thanks for signing up to ${esc(name)}. Your first edition arrives on the next weekday morning.</p>
  <p><a class="btn" href="/">Back to the news</a></p>
</section>
</div>`;
  return [
    { path: 'newsletter/index.html', html: layout(site, { title: name, description: nl.pitch || `Sign up for ${name}, the ${site.name} newsletter.`, path: '/newsletter/', body: page }) },
    { path: 'newsletter/thanks/index.html', html: layout(site, { title: 'Signed up', path: '/newsletter/thanks/', body: thanks, head: '<meta name="robots" content="noindex">' }) },
  ];
};
