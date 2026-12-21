// The live phone preview of one step, and Play mode: walking the flow like a supporter would, inside a drawn phone.
// Nothing is sent: Play runs in the browser on the draft. Merge tags are filled with a made-up sample person.

import { html, useEffect, useRef, useState } from '../../lib/html.js';
import { PhoneFrame, ChatBubble, Button, Icon, Chip, cx } from '../../ui/index.js';
import { previewText, rulesWords, delayWords, actionWords, typeInfo, nodeTitle } from './fb-model.js';

const app = (ctx) => ((ctx.lookups.channels || []).some((c) => c.kind === 'instagram') ? 'instagram' : (ctx.lookups.channels || []).some((c) => c.kind === 'messenger') ? 'messenger' : 'instagram');
const who = (ctx) => (ctx.lookups.campaign && ctx.lookups.campaign.name) || 'Your campaign';

function Note({ icon = 'info', children }) {
  return html`<p class="fb-pnote"><${Icon} name=${icon} size=${13} />${children}</p>`;
}

/** The bubbles a step shows (what the supporter sees), with tap handlers when `onTap` is given. */
export function bubblesFor(node, ctx, onTap) {
  const d = node.data || {};
  const t = (s) => previewText(s, ctx.lookups);
  const out = [];
  const tap = (key, label) => (onTap ? () => onTap(key, label) : undefined);
  switch (node.type) {
    case 'message': {
      const parts = d.parts || [];
      const btns = (d.buttons || []).map((b) => ({
        title: b.title || 'Button',
        onClick: (b.action || 'next') === 'next' ? tap(`button:${b.id}`, b.title) : onTap ? () => onTap(null, b.title, b.action === 'donate' ? 'Opens your donate page (their own tracked link).' : `Opens ${b.url || 'a page'}.`) : undefined,
      }));
      parts.forEach((p, i) => {
        const last = i === parts.length - 1;
        if (p.kind === 'text') out.push(html`<${ChatBubble} key=${`p${i}`} side="out" by=${last ? 'flow' : undefined} text=${t(p.text) || ' '} buttons=${last ? btns : undefined} />`);
        else if (p.kind === 'image') out.push(p.url ? html`<${ChatBubble} key=${`p${i}`} side="out" image=${p.url} buttons=${last ? btns : undefined} />` : html`<${Note} key=${`p${i}`} icon="image">A picture goes here</${Note}>`);
        else out.push(html`<${ChatBubble} key=${`p${i}`} side="out" card=${{ title: t(p.title) || 'Card title', subtitle: t(p.subtitle || ''), image_url: p.image_url || undefined }} buttons=${last ? btns : undefined} />`);
      });
      if (!parts.length && btns.length) out.push(html`<${ChatBubble} key="b" side="out" text=" " buttons=${btns} />`);
      if ((d.quick_replies || []).length) {
        out.push(html`<${ChatBubble} key="q" side="out" quickReplies=${d.quick_replies.map((q) => ({ title: q.title || 'Reply', onClick: tap(`quick_reply:${q.id}`, q.title) }))} />`);
      }
      break;
    }
    case 'ask': {
      const sugg = (d.suggestions || []).map((s) => (typeof s === 'string' ? s : s.title)).filter(Boolean);
      if (d.skip_label) sugg.push(d.skip_label);
      out.push(html`<${ChatBubble} key="a" side="out" by="flow" text=${t(d.prompt) || 'Your question'}
        quickReplies=${sugg.length ? sugg.map((s) => ({ title: s, onClick: onTap ? () => onTap('__answer', s) : undefined })) : undefined} />`);
      break;
    }
    case 'follow_gate':
      out.push(html`<${ChatBubble} key="f" side="out" by="flow" text=${t(d.prompt)} buttons=${[{ title: d.button_title || 'I followed', onClick: onTap ? () => onTap('__follow', d.button_title || 'I followed') : undefined }]} />`);
      break;
    case 'handoff':
      if (d.message) out.push(html`<${ChatBubble} key="h" side="out" by="flow" text=${t(d.message)} />`);
      out.push(html`<${Note} key="hn" icon="users">The team takes over from here${d.note ? `: "${t(d.note)}"` : ''}.</${Note}>`);
      break;
    case 'comment_reply':
      out.push(html`<${Note} key="c" icon="message-circle">Posted publicly under their comment: "${t((d.variants || [])[0] || '')}"</${Note}>`);
      break;
    case 'condition':
      out.push(html`<${Note} key="c" icon="git-branch">${rulesWords(d.rules, ctx.lookups)}, they go down Yes. Otherwise No.</${Note}>`);
      break;
    case 'split':
      out.push(html`<${Note} key="s" icon="shuffle">People are shared out: ${(d.branches || []).map((b) => `${b.label} ${Math.round(Number(b.weight) || 0)}%`).join(', ')}.</${Note}>`);
      break;
    case 'delay':
      out.push(html`<${Note} key="d" icon="timer">${delayWords(d)}.</${Note}>`);
      break;
    case 'action':
      out.push(html`<${Note} key="a" icon="zap">${(d.actions || []).map((a) => actionWords(a, ctx.lookups)).join('. ') || 'Nothing happens yet'}. The person sees nothing.</${Note}>`);
      break;
    case 'ai':
      out.push(html`<${Note} key="ai" icon="sparkles">The assistant answers their questions${d.use_answers !== false ? ' from your approved answers' : ''}, up to ${d.max_turns || 3} replies.</${Note}>`);
      break;
    case 'start_flow': {
      const f = (ctx.lookups.flows || []).find((x) => x.id === (d.flow_id || ''));
      out.push(html`<${Note} key="sf" icon="workflow">Carries on in ${f ? `"${f.name}"` : 'another flow'}.</${Note}>`);
      break;
    }
    case 'end':
      out.push(html`<${Note} key="e" icon="flag">The flow ends here.</${Note}>`);
      break;
    default: break;
  }
  return out;
}

/** The selected step in a phone. */
export function NodePreview({ node, ctx }) {
  return html`<div class="fb-preview">
    <${PhoneFrame} app=${app(ctx)} title=${who(ctx)} subtitle="Preview with a sample person">
      ${node ? bubblesFor(node, ctx, null) : html`<${Note}>Pick a step to see it here.</${Note}>`}
    <//>
  </div>`;
}

const CHECKS = {
  email: (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s),
  phone: (s) => s.replace(/\D/g, '').length >= 10,
  zip: (s) => /^\d{5}(-\d{4})?$/.test(s.trim()),
  number: (s) => s.trim() !== '' && !Number.isNaN(Number(s.replace(/[$,]/g, ''))),
  date: (s) => !Number.isNaN(Date.parse(s)),
  yes_no: (s) => /^(y|yes|yeah|yep|sure|n|no|nope)$/i.test(s.trim()),
  text: (s) => s.trim().length > 0,
};

/**
 * Play mode. Walks from the first step; messages appear, taps follow their connection, questions take typed answers
 * (checked the same way the engine checks them), and checks, splits and waits ask the tester or explain what happens.
 * `onAt(nodeId)` lets the canvas highlight where the walk is.
 */
export function Play({ graph, ctx, onAt }) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const [log, setLog] = useState([]);
  const [at, setAt] = useState(null);
  const [tries, setTries] = useState(0);
  const [text, setText] = useState('');
  const [steps, setSteps] = useState(0);
  const end = useRef(null);
  const nextOf = (node, key) => {
    const d = node.data || {};
    if (key === 'next') return d.next || null;
    if (key === 'fail') return d.fail_next || null;
    if (key === 'timeout') return d.timeout_next || null;
    if (key === 'then') return d.then || null;
    if (key === 'else') return node.type === 'follow_gate' ? d.else_next || null : d.else || null;
    if (key === 'handoff') return d.handoff_next || null;
    if (key === 'other_reply') return d.other_reply_next || null;
    const [kind, id] = key.split(':');
    if (kind === 'button') return ((d.buttons || []).find((b) => b.id === id) || {}).next || null;
    if (kind === 'quick_reply') return ((d.quick_replies || []).find((q) => q.id === id) || {}).next || null;
    if (kind === 'branch') return ((d.branches || []).find((b) => b.id === id) || {}).next || null;
    return null;
  };

  const add = (items) => setLog((l) => [...l, ...items]);

  const go = (id, count = 0) => {
    if (count > 60) { add([{ note: 'Stopped: this walk went round in a loop. Add a wait or a question to the loop.' }]); setAt(null); return; }
    if (!id) { add([{ note: 'Nothing is connected here, so the flow stops.', icon: 'flag' }]); setAt(null); if (onAt) onAt(null); return; }
    const n = byId.get(id);
    if (!n) { add([{ note: 'This connection points at a step that no longer exists.' }]); setAt(null); return; }
    setSteps((s) => s + 1);
    if (onAt) onAt(n.id);
    const d = n.data || {};
    const item = { node: n };
    switch (n.type) {
      case 'message': {
        const waits = (d.buttons || []).some((b) => (b.action || 'next') === 'next') || (d.quick_replies || []).length > 0;
        add([item]);
        if (waits) { setAt({ node: n, mode: 'tap' }); return; }
        go(d.next, count + 1); return;
      }
      case 'ask': add([item]); setTries(0); setAt({ node: n, mode: 'answer' }); return;
      case 'follow_gate': add([item]); setAt({ node: n, mode: 'follow' }); return;
      case 'condition': add([{ node: n, silent: true }]); setAt({ node: n, mode: 'choose', options: [{ key: 'then', label: 'Yes, they match' }, { key: 'else', label: 'No' }], question: `${rulesWords(d.rules, ctx.lookups)}?` }); return;
      case 'ai': add([item]); setAt({ node: n, mode: 'choose', options: [{ key: 'next', label: 'The assistant answered' }, { key: 'handoff', label: 'It needed a person' }], question: 'How did the chat with the assistant go?' }); return;
      case 'split': {
        const br = (d.branches || []).filter((b) => Number(b.weight) > 0);
        const total = br.reduce((s, b) => s + Number(b.weight), 0);
        let r = Math.random() * total; let pick = br[0];
        for (const b of br) { r -= Number(b.weight); if (r <= 0) { pick = b; break; } }
        add([{ note: pick ? `Split test: this person went down ${pick.label} (${Math.round(Number(pick.weight))}% of people do).` : 'Split test with no paths.', icon: 'shuffle' }]);
        go(pick ? pick.next : null, count + 1); return;
      }
      case 'delay': add([{ note: `${delayWords(d)}. Play skips the wait.`, icon: 'timer' }]); go(d.next, count + 1); return;
      case 'action': add([item]); go(d.next, count + 1); return;
      case 'comment_reply': add([item]); go(d.next, count + 1); return;
      case 'handoff': add([item]); setAt(null); if (onAt) onAt(null); return;
      case 'start_flow': add([item]); setAt(null); return;
      case 'end': add([item]); setAt(null); if (onAt) onAt(null); return;
      default: add([{ note: `A ${typeInfo(n.type).short} step.` }]); go(d.next, count + 1);
    }
  };

  const restart = () => { setLog([]); setAt(null); setSteps(0); setText(''); setTimeout(() => go(graph.start), 0); };
  useEffect(() => { restart(); return () => { if (onAt) onAt(null); }; }, []);
  useEffect(() => { if (end.current) end.current.scrollIntoView({ block: 'end' }); }, [log.length, at]);

  const onTap = (key, label, note) => {
    if (!at || at.mode !== 'tap') return;
    if (key === null) { add([{ me: label }, { note }]); return; }
    add([{ me: label }]);
    const n = at.node; setAt(null); go(nextOf(n, key));
  };
  const answer = (value) => {
    const v = String(value || '').trim();
    if (!at || !v) return;
    const n = at.node; const d = n.data || {};
    add([{ me: v }]); setText('');
    if (d.skip_label && v === d.skip_label) { setAt(null); go(d.next); return; }
    const ok = (CHECKS[d.validate || 'text'] || CHECKS.text)(v);
    if (ok) { add([{ note: d.save_to ? `Saved to ${d.save_to.replace(/_/g, ' ')}.` : 'Answer accepted.', icon: 'check' }]); setAt(null); go(d.next); return; }
    const t = tries + 1; setTries(t);
    if (t >= (d.max_tries || 2)) { add([{ note: 'That still did not fit, so they go down "Could not answer".', icon: 'circle-alert' }]); setAt(null); go(d.fail_next); return; }
    add([{ bubble: previewText(d.retry_text || 'Sorry, could you try that again?', ctx.lookups) }]);
  };
  const typeInstead = () => {
    const v = text.trim(); if (!v || !at) return;
    const n = at.node; setText(''); add([{ me: v }]);
    const nx = (n.data || {}).other_reply_next;
    if (nx) { setAt(null); go(nx); } else add([{ note: 'Typing instead of tapping does nothing here yet. Connect "If they type instead" to handle it.' }]);
  };

  const tapHandler = (node) => (at && at.node && at.node.id === node.id && (at.mode === 'tap' || at.mode === 'answer' || at.mode === 'follow')
    ? (key, label, note) => {
      if (at.mode === 'answer') return answer(label);
      if (at.mode === 'follow') { add([{ me: label }]); setAt({ node, mode: 'choose', options: [{ key: 'next', label: 'They follow' }, { key: 'else', label: 'They do not follow' }], question: 'Does this person follow you?' }); return undefined; }
      return onTap(key, label, note);
    } : null);

  const footer = at && (at.mode === 'answer' || at.mode === 'tap')
    ? html`<form class="fb-play__box" onSubmit=${(e) => { e.preventDefault(); if (at.mode === 'answer') answer(text); else typeInstead(); }}>
        <input value=${text} onInput=${(e) => setText(e.currentTarget.value)} placeholder=${at.mode === 'answer' ? 'Type an answer' : 'Type a message'} aria-label="Type as the supporter" />
        <button type="submit" aria-label="Send" disabled=${!text.trim()}><${Icon} name="send" size=${17} /></button>
      </form>`
    : html`<div class="fb-play__box is-off"><span>${at ? 'Choose below' : 'The walk has finished'}</span></div>`;

  return html`<div class="fb-play">
    <${PhoneFrame} app=${app(ctx)} title=${who(ctx)} subtitle="Play: nothing is sent" footer=${footer}>
      ${log.map((it, i) => (it.me ? html`<${ChatBubble} key=${i} side="in" text=${it.me} />`
        : it.bubble ? html`<${ChatBubble} key=${i} side="out" by="flow" text=${it.bubble} />`
        : it.note ? html`<${Note} key=${i} icon=${it.icon}>${it.note}</${Note}>`
        : it.silent ? null
        : html`<div key=${i} class="fb-play__node">${bubblesFor(it.node, ctx, tapHandler(it.node))}</div>`))}
      <div ref=${end}></div>
    <//>
    <div class="fb-play__ctl">
      ${at && at.mode === 'choose' && html`<div class="fb-play__choose" role="group" aria-label="Choose what happens">
        <p>${at.question}</p>
        <div class="fb-chips">${at.options.map((o) => html`<${Chip} key=${o.key} onClick=${() => { const n = at.node; add([{ note: `You picked: ${o.label}.`, icon: 'check' }]); setAt(null); go(nextOf(n, o.key)); }}>${o.label}<//>`)}</div>
      </div>`}
      <div class="fb-play__meta">
        <span>${steps} ${steps === 1 ? 'step' : 'steps'} so far${at && at.node ? `, now at "${nodeTitle(at.node)}"` : ''}</span>
        <${Button} size="sm" icon="refresh-cw" onClick=${restart}>Start again<//>
      </div>
    </div>
  </div>`;
}
