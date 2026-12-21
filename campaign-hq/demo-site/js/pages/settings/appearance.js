// Settings, Appearance: light or dark, text size, the simple view, and your own profile (name, title, colour,
// password). Everyone can open this page; the choices are saved for you only.

import { html, useState, useEffect } from '../../lib/html.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { useSession, setAppearance, setSimple, loadSession } from '../../lib/store.js';
import {
  Page, Card, Toggle, Field, Input, TonePicker, Avatar, Button, Sheet, Skeleton, toast, cx,
} from '../../ui/index.js';
import { roleLabel } from '../team/shared.js';

const THEMES = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'auto', label: 'Same as this device' },
];
const SIZES = [
  { value: 'small', step: -1, label: 'Smaller', px: 15 },
  { value: 'default', step: 0, label: 'Standard', px: 17 },
  { value: 'large', step: 1, label: 'Large', px: 19 },
  { value: 'larger', step: 2, label: 'Larger', px: 22 },
  { value: 'largest', step: 3, label: 'Largest', px: 25 },
];

export default function AppearanceSettings() {
  useCss('/css/pages/settings.css');
  const session = useSession();
  const ap = useApi('/api/settings/appearance');
  const [theme, setTheme] = useState(null);
  const [size, setSize] = useState(null);

  useEffect(() => {
    if (!ap.data) return;
    setTheme(ap.data.theme || 'auto');
    setSize(ap.data.text_size || 'default');
  }, [ap.data]);

  const save = async (patch) => {
    try { await api.patch('/api/settings/appearance', patch); } catch { ap.reload(); }
  };
  const pickTheme = (t) => { setTheme(t); setAppearance({ theme: t }); save({ theme: t }); };
  const pickSize = (s) => { setSize(s.value); setAppearance({ textSize: s.step }); save({ text_size: s.value }); };
  const toggleSimple = (on) => setSimple(on).then(() => toast(on ? 'Simple view is on' : 'Simple view is off'), () => {});

  return html`<${Page} title="Appearance" subtitle="How Campaign HQ looks for you. Your teammates keep their own choices.">
    <div class="set-page">
      <${Card} title="Light or dark" icon="sun">
        ${theme === null ? html`<${Skeleton} h=${120} />` : html`<div class="set-themes" role="radiogroup" aria-label="Light or dark">
          ${THEMES.map((t) => html`<button key=${t.value} type="button" role="radio" aria-checked=${theme === t.value}
            class=${cx('set-theme', theme === t.value && 'is-on')} onClick=${() => pickTheme(t.value)}>
            <span class=${`set-theme__pic set-theme__pic--${t.value}`} aria-hidden="true"><span class="set-theme__bar"></span><span class="set-theme__card"></span></span>
            <span class="set-theme__label">${t.label}</span>
          </button>`)}
        </div>`}
      <//>
      <${Card} title="Text size" icon="type" subtitle="Makes every page bigger or smaller.">
        ${size === null ? html`<${Skeleton} h=${84} />` : html`<div class="set-sizes" role="radiogroup" aria-label="Text size">
          ${SIZES.map((s) => html`<button key=${s.value} type="button" role="radio" aria-checked=${size === s.value}
            class=${cx('set-size', size === s.value && 'is-on')} onClick=${() => pickSize(s)}>
            <span class="set-size__aa" style=${{ fontSize: `${s.px + 6}px` }} aria-hidden="true">Aa</span>
            <span class="set-size__label">${s.label}</span>
          </button>`)}
        </div>
        <p class="set-sample">This is how text will look. You raised $4,250 from 61 people this week.</p>`}
      <//>
      <${Card} title="Simple view" icon="eye">
        <${Toggle} checked=${session.simple} onChange=${toggleSimple} label="Show only what matters most"
          hint="Home, the schedule, approvals, team chat and call time, with bigger text. The candidate starts with this on. Turn it off any time to see everything." />
      <//>
      <${ProfileCard} />
    </div>
  <//>`;
}

function ProfileCard() {
  const me = useApi('/api/team/me', { live: ['team.people.*'] });
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState(false);
  useEffect(() => { if (me.data) setF({ name: me.data.name, title: me.data.title || '', tone: me.data.tone }); }, [me.data]);
  if (!f) return html`<${Card} title="Your profile" icon="user"><${Skeleton} lines=${3} /><//>`;
  const d = me.data;
  const dirty = f.name !== d.name || f.title !== (d.title || '') || f.tone !== d.tone;
  const save = async () => {
    setBusy(true);
    try {
      await api.patch('/api/team/me', { name: f.name, title: f.title, tone: f.tone });
      toast('Saved', { tone: 'good' });
      me.reload();
      loadSession({ redirect: false });
    } catch { /* toast shown */ } finally { setBusy(false); }
  };
  return html`<${Card} title="Your profile" icon="user" subtitle=${`${d.email}. You are ${['admin', 'owner'].includes(d.role) ? 'an' : 'a'} ${roleLabel(d.role).toLowerCase()} on this campaign.`}
      footer=${html`<div style=${{ display: 'flex', gap: 12, flexWrap: 'wrap', justifyContent: 'space-between', width: '100%' }}>
        <${Button} icon="lock" onClick=${() => setPw(true)}>${d.has_password ? 'Change your password' : 'Set a password'}<//>
        <${Button} variant="primary" disabled=${!dirty || !f.name.trim()} loading=${busy} onClick=${save}>Save profile<//>
      </div>`}>
    <div class="set-profile">
      <${Avatar} name=${f.name || d.name} tone=${f.tone} size=${72} />
      <div class="set-profile__fields">
        <${Field} label="Your name"><${Input} value=${f.name} onInput=${(v) => setF({ ...f, name: v })} maxLength="80" /><//>
        <${Field} label="Your title" optional hint="Shown to the team, like Finance director"><${Input} value=${f.title} onInput=${(v) => setF({ ...f, title: v })} maxLength="60" /><//>
        <${Field} label="Your colour" class="is-wide" hint="Used for your picture in chat and lists."><${TonePicker} value=${f.tone} onChange=${(t) => setF({ ...f, tone: t })} label="Your colour" /><//>
      </div>
    </div>
    <${PasswordSheet} open=${pw} hasPassword=${!!d.has_password} onClose=${() => setPw(false)} onDone=${() => { setPw(false); me.reload(); }} />
  <//>`;
}

function PasswordSheet({ open, hasPassword, onClose, onDone }) {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { if (!open) { setCur(''); setNext(''); setAgain(''); setErr(''); } }, [open]);
  const go = async () => {
    setErr('');
    if (next.length < 8) { setErr('Please use at least 8 characters.'); return; }
    if (next !== again) { setErr('The two new passwords are not the same.'); return; }
    setBusy(true);
    try {
      await api.post('/api/auth/password', { current_password: hasPassword ? cur : undefined, new_password: next }, { quiet: true });
      toast('Password changed. Other devices were signed out.', { tone: 'good' });
      onDone();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} size="sm" title=${hasPassword ? 'Change your password' : 'Set a password'}
      subtitle="Any other phone or computer you are signed in on will be signed out."
      footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${go}>Save password<//>`}>
    <form style=${{ display: 'grid', gap: 16 }} onSubmit=${(e) => { e.preventDefault(); go(); }}>
      ${hasPassword && html`<${Field} label="Your password now"><${Input} type="password" value=${cur} onInput=${setCur} autocomplete="current-password" autofocus /><//>`}
      <${Field} label="New password" hint="At least 8 characters. A short sentence is easy to remember."><${Input} type="password" value=${next} onInput=${setNext} autocomplete="new-password" autofocus=${!hasPassword} /><//>
      <${Field} label="New password again" error=${err || null}><${Input} type="password" value=${again} onInput=${setAgain} autocomplete="new-password" onEnter=${go} /><//>
    </form>
  <//>`;
}
