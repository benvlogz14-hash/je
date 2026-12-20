// The sign-up form, used in the footer of every page and on /newsletter/.
// Netlify Forms picks it up at deploy time (data-netlify, the hidden form-name field and the honeypot).
// On the Spanish pages (zspañol) the form is called "newsletter-es", so Spanish sign-ups are listed on their own.
const { esc, t, href } = require('./h');
const i18n = require('./i18n');

function signupForm(site, { id = 'nl', big = false } = {}) {
  const nl = site.newsletter || {};
  const name = i18n.current() === 'es' ? 'newsletter-es' : 'newsletter';
  return `<form class="nl-form${big ? ' nl-form-big' : ''}" name="${name}" method="POST" action="${href('/newsletter/thanks/')}" data-netlify="true" netlify-honeypot="bot-field" data-newsletter>
<input type="hidden" name="form-name" value="${name}">
<p class="nl-hp" aria-hidden="true"><label>${t('Leave this empty')} <input name="bot-field" tabindex="-1" autocomplete="off"></label></p>
<label class="nl-label" for="${id}-email">${esc(nl.label || t('Your email'))}</label>
<div class="nl-row"><input class="nl-input" id="${id}-email" name="email" type="email" required autocomplete="email" inputmode="email" placeholder="${esc(t('you@example.com'))}"><button class="btn nl-btn" type="submit">${t('Sign up')}</button></div>
<p class="nl-note" data-newsletter-note role="status">${t('Free. One email each weekday morning. Unsubscribe any time.')}</p>
</form>`;
}

module.exports = { signupForm };
