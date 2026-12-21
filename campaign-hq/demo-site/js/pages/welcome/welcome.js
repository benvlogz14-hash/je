// The welcome tour: a short walk through Campaign HQ like a product page. A laptop and a phone stay in place
// while the steps scroll past, and the screens inside them change beneath the glass: the money, the inbox,
// an automation and the schedule. One plain sentence per step, then buttons into the app.
// Motion: CSS scroll-driven animations where the browser has them (animation-timeline: view() / scroll()), an
// IntersectionObserver picks the step showing on the screens either way, and reduced motion keeps it all still.

import { html, useState, useEffect, useRef } from '../../lib/html.js';
import { useCss } from '../../lib/css.js';
import { navigate } from '../../lib/router.js';
import { useSession } from '../../lib/store.js';
import { Button, Icon } from '../../ui/index.js';

const STEPS = [
  { id: 'money', tone: 'mint', icon: 'hand-coins', title: 'See every dollar as it lands.',
    text: 'Gifts show up the moment they come in, with where they came from and how close you are to the goal.' },
  { id: 'inbox', tone: 'peach', icon: 'messages-square', title: 'One inbox for every message.',
    text: 'Instagram, Facebook, texts and email arrive in one place, and the team can answer from any of them.' },
  { id: 'flow', tone: 'lavender', icon: 'workflow', title: 'Let the routine replies run themselves.',
    text: 'Set up a flow once and it thanks donors and answers common questions, waiting for a person when it should.' },
  { id: 'schedule', tone: 'rose', icon: 'calendar-days', title: 'Know where the candidate needs to be.',
    text: 'The day is laid out in one calendar, and new requests wait until someone says yes.' },
];

export default function WelcomePage() {
  const ready = useCss('/css/pages/home.css');
  const session = useSession();
  const [on, setOn] = useState(0);
  const stepRefs = useRef([]);

  // Which step is in the middle of the screen. Works in every browser, so the screens change even where the
  // scroll-driven CSS is not supported.
  useEffect(() => {
    if (!ready) return undefined;
    const els = stepRefs.current.filter(Boolean);
    if (!('IntersectionObserver' in window)) return undefined;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) setOn(Number(e.target.dataset.step));
      }
    }, { rootMargin: '-45% 0px -45% 0px', threshold: 0 });
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [ready]);

  // Escape leaves the tour, like the Skip button.
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) navigate('/'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const prev = document.title;
    document.title = 'Welcome to Campaign HQ';
    return () => { document.title = prev; };
  }, []);

  if (!ready) return html`<div class="hq-boot" aria-busy="true"></div>`;

  const campaign = (session && session.campaign) || {};
  const name = campaign.candidate_name || campaign.name || 'your campaign';
  const first = session && session.user && session.user.name ? String(session.user.name).split(' ')[0] : '';

  const goTo = (i) => {
    const el = stepRefs.current[i];
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.hasAttribute('data-reduce-motion');
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
  };

  return html`<div class="home-tour">
    <header class="home-tour__bar">
      <span class="home-tour__brand"><${Icon} name="flag" size=${20} /> Campaign HQ</span>
      <${Button} variant="ghost" size="sm" iconRight="arrow-right" onClick=${() => navigate('/')}>Skip to Home<//>
    </header>

    <section class="home-tour__hero">
      <span class="home-tour__eyebrow"><${Icon} name="flag" size=${14} /> A quick tour</span>
      <h1 class="home-tour__title">${first ? `Welcome, ${first}.` : 'Welcome.'} Here is how ${name} runs in one place.</h1>
      <p class="home-tour__lede">Money, messages, automations and the schedule, side by side on your laptop and your phone. The screens below are examples with round numbers; your own figures are on Home.</p>
      <p class="home-tour__hint"><${Icon} name="arrow-down" size=${16} /> Scroll to begin</p>
    </section>

    <div class="home-tour__stage">
      <div class="home-tour__steps">
        ${STEPS.map((s, i) => html`<section key=${s.id} class="home-tour__step" data-step=${i} ref=${(el) => { stepRefs.current[i] = el; }}
            aria-labelledby=${`home-step-${s.id}`}>
          <span class="hq-tile" data-tone=${s.tone} style=${{ background: 'var(--room-soft)', color: 'var(--room-ink)', borderRadius: 'var(--r-md)', display: 'grid', placeItems: 'center' }}>
            <${Icon} name=${s.icon} size=${22} />
          </span>
          <span class="home-tour__num">Step ${i + 1} of ${STEPS.length}</span>
          <h2 id=${`home-step-${s.id}`}>${s.title}</h2>
          <p>${s.text}</p>
        </section>`)}
      </div>

      <div class="home-tour__devices" aria-hidden="true">
        <span class="home-tour__example">Example screens, not your numbers</span>
        <div class="home-tour__laptop">
          <div class="home-tour__screen">
            <div class="home-tour__glassbar"><${Icon} name=${STEPS[on].icon} size=${13} /> ${['Fundraising', 'Inbox', 'Automations', 'Schedule'][on]}</div>
            ${STEPS.map((s, i) => html`<div key=${s.id} class=${`home-tour__slide${i === on ? ' is-on' : i < on ? ' is-past' : ''}`}>
              ${LAPTOP[s.id]()}
            </div>`)}
            <div class="home-tour__glass"></div>
          </div>
        </div>
        <div class="home-tour__phone">
          <div class="home-tour__screen">
            <span class="home-tour__notch"></span>
            ${STEPS.map((s, i) => html`<div key=${s.id} class=${`home-tour__slide${i === on ? ' is-on' : i < on ? ' is-past' : ''}`}>
              ${PHONE[s.id]()}
            </div>`)}
            <div class="home-tour__glassbar">
              ${STEPS.map((s, i) => html`<${Icon} key=${s.id} name=${s.icon} size=${15} style=${{ opacity: i === on ? 1 : 0.45 }} />`)}
            </div>
            <div class="home-tour__glass"></div>
          </div>
        </div>
      </div>
    </div>

    <nav class="home-tour__dots" aria-label="Tour steps">
      ${STEPS.map((s, i) => html`<button key=${s.id} type="button" class=${i === on ? 'is-on' : ''} aria-label=${`Step ${i + 1}: ${s.title}`}
        aria-current=${i === on ? 'step' : undefined} onClick=${() => goTo(i)}></button>`)}
    </nav>

    <section class="home-tour__end">
      <h2>You are ready.</h2>
      <p>Start with today's numbers, or jump straight to the part you use most.</p>
      <div class="home-tour__actions">
        <${Button} variant="primary" size="lg" icon="house" onClick=${() => navigate('/')}>Go to Home<//>
        ${session.can && session.can('view_money') && html`<${Button} size="lg" icon="hand-coins" onClick=${() => navigate('/fundraising')}>See the money<//>`}
        ${session.can && session.can('view_inbox') && html`<${Button} size="lg" icon="messages-square" onClick=${() => navigate('/inbox')}>Open the inbox<//>`}
        <${Button} size="lg" icon="calendar-days" onClick=${() => navigate('/schedule')}>See the schedule<//>
      </div>
    </section>
  </div>`;
}

// ------------------------------------------------------------------------------------------- Screen contents
// Round example figures for the tour only, labelled "Example" on the screens. Nothing here comes from the
// campaign's own records, so the numbers are plainly not real ones.

const BARS = [38, 52, 44, 61, 57, 72, 66, 84, 78, 92];

const LAPTOP = {
  money: () => html`
    <div class="home-tour__mrow">
      <div class="home-tour__mcard" data-tone="sky"><span class="home-tour__mlabel">Raised this month</span><span class="home-tour__mbig">$10,000</span></div>
      <div class="home-tour__mcard"><span class="home-tour__mlabel">Goal</span><span class="home-tour__mmid">50% of $20,000</span></div>
    </div>
    <div class="home-tour__mcard"><span class="home-tour__mlabel">Raised per day</span>
      <div class="home-tour__bars">${BARS.map((h, i) => html`<span key=${i} style=${{ height: `${h}%` }}></span>`)}</div>
    </div>
    <div class="home-tour__mrow">
      <div class="home-tour__mcard"><span class="home-tour__mlabel">Donors</span><span class="home-tour__mmid">200</span></div>
      <div class="home-tour__mcard"><span class="home-tour__mlabel">Average gift</span><span class="home-tour__mmid">$50</span></div>
      <div class="home-tour__mcard"><span class="home-tour__mlabel">Monthly</span><span class="home-tour__mmid">$1,000</span></div>
    </div>`,
  inbox: () => html`
    ${[['IG', 'peach', 'Can I volunteer this weekend?'], ['FB', 'sky', 'Where is the next town hall?'], ['SMS', 'mint', 'Thanks for the call today'],
      ['Mail', 'lavender', 'Question about the school budget']].map(([c, t, m]) => html`<div key=${m} class="home-tour__line">
        <span class="home-tour__chip" data-tone=${t}>${c}</span><span>${m}</span></div>`)}
    <div class="home-tour__mcard" data-tone="peach"><span class="home-tour__mlabel">This week</span><span class="home-tour__mmid">Example: most answered within an hour</span></div>`,
  flow: () => html`
    <div class="home-tour__node" data-tone="lavender"><${Icon} name="zap" size=${13} /> When someone gives</div>
    <div class="home-tour__wire"></div>
    <div class="home-tour__node"><${Icon} name="clock" size=${13} /> Wait 10 minutes</div>
    <div class="home-tour__wire"></div>
    <div class="home-tour__node"><${Icon} name="mail" size=${13} /> Send a thank you note</div>
    <div class="home-tour__wire"></div>
    <div class="home-tour__node" data-tone="butter"><${Icon} name="user-check" size=${13} /> Over $500: ask a person first</div>`,
  schedule: () => html`
    ${[['9:00', 'rose', 'Coffee with volunteers'], ['11:30', 'sky', 'Radio interview'], ['2:00', 'mint', 'Call time'], ['6:30', 'butter', 'Town hall at the library']]
      .map(([t, tone, w]) => html`<div key=${w} class="home-tour__line"><span class="home-tour__chip" data-tone=${tone}>${t}</span><span>${w}</span></div>`)}
    <div class="home-tour__mcard" data-tone="rose"><span class="home-tour__mlabel">Waiting for a yes</span><span class="home-tour__mmid">Visit to the senior center</span></div>`,
};

const PHONE = {
  money: () => html`
    <div class="home-tour__mcard" data-tone="mint"><span class="home-tour__mlabel">New gift</span><span class="home-tour__mbig">$50</span><span class="home-tour__mlabel">from the Instagram link</span></div>
    <div class="home-tour__mcard"><span class="home-tour__mlabel">Today</span><span class="home-tour__mmid">$1,000</span></div>`,
  inbox: () => html`
    <div class="home-tour__msg">Can I volunteer this weekend?<small>Instagram</small></div>
    <div class="home-tour__msg is-out">Yes! Saturday at 10. We will text you the address.<small>Sent by the team</small></div>`,
  flow: () => html`
    <div class="home-tour__msg">Just gave $25!</div>
    <div class="home-tour__msg is-out">Thank you so much. It means a lot to the whole team.<small>Sent by a flow</small></div>`,
  schedule: () => html`
    <div class="home-tour__mcard" data-tone="rose"><span class="home-tour__mlabel">Next</span><span class="home-tour__mmid">Town hall</span><span class="home-tour__mlabel">6:30 pm, at the library</span></div>
    <div class="home-tour__line"><span class="home-tour__chip" data-tone="sky">11:30</span><span>Radio</span></div>`,
};
