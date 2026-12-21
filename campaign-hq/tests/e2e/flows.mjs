// End-to-end check of the Flows engine's API through a real browser session (the visual builder comes later).
//
//   cd campaign-hq
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4316 HQ_DEMO=1 cargo run -p hq-flows --example flows-dev     # in another terminal
//   node tests/e2e/flows.mjs                                              # HQ_E2E_URL overrides the address
//
// Signs in through /dev/login as the owner, staff and a viewer, then: lists templates, makes the volunteer flow from
// its template, publishes it, comments VOLUNTEER as a made-up simulator supporter and follows the run through the
// quick replies and questions (ZIP, email) to the end, checks the per-flow and per-step numbers, the problem checker,
// optimistic saves (409), export and import, a test run of a draft, archiving, and that a viewer can read numbers but
// not runs or changes. Fails on any unexpected reply. Nothing here uses a real person's details.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4316').replace(/\/$/, '');
const failures = [];
const fail = (m) => { failures.push(m); console.log(`  FAIL ${m}`); };
const ok = (m) => console.log(`  ok   ${m}`);
const check = (cond, m) => (cond ? ok(m) : fail(m));

async function session(browser, role) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const res = await page.goto(`${BASE}/dev/login?as=${role}`);
  if (!res || res.status() >= 400) throw new Error(`could not sign in as ${role} (${res && res.status()})`);
  const call = async (method, path, body) => {
    const r = await ctx.request.fetch(`${BASE}${path}`, {
      method,
      headers: { 'X-HQ-Request': '1', 'content-type': 'application/json' },
      data: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await r.json(); } catch { json = null; }
    return { status: r.status(), json };
  };
  return { ctx, page, call };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const browser = await chromium.launch();
  try {
    const owner = await session(browser, 'owner');
    const staff = await session(browser, 'staff');
    const viewer = await session(browser, 'viewer');

    // Templates.
    let r = await owner.call('GET', '/api/flows/templates');
    check(r.status === 200 && r.json.items.length >= 16, `templates gallery has ${r.json && r.json.items.length} flows`);
    check(!JSON.stringify(r.json).includes('\u2014'), 'no em dashes in template copy');

    // Simulator first, so supporters exist.
    r = await owner.call('GET', '/api/channels/simulator');
    check(r.status === 200, 'phone simulator is there');

    // Make and publish the volunteer flow.
    r = await staff.call('POST', '/api/flows/from-template', { key: 'volunteer', name: 'E2E volunteer sign-up' });
    check(r.status === 200, 'made a flow from the volunteer template');
    const fid = r.json.id;
    check(r.json.triggers.length === 2, 'it came with its comment and keyword triggers');
    r = await staff.call('POST', `/api/flows/${fid}/publish`, { note: 'first go' });
    check(r.status === 200 && r.json.status === 'live' && r.json.version === 1, 'published as version 1');

    r = await owner.call('GET', '/api/flows');
    const listed = r.json.items.find((i) => i.id === fid);
    check(listed && listed.triggers.some((t) => t.kind === 'comment'), 'the list shows it with its triggers');

    // Comment as a sample supporter on the volunteer post.
    r = await owner.call('POST', '/api/channels/simulator/comment', { supporter: 'sim_u2', post: 'sim_post_volunteer', text: 'VOLUNTEER! count me in' });
    check(r.status === 200, 'commented VOLUNTEER as a sample supporter');
    await sleep(300);
    let thread = await owner.call('GET', '/api/channels/simulator/thread?supporter=sim_u2');
    const tjson = JSON.stringify(thread.json);
    check(tjson.includes('What sounds good to you?'), 'the private reply DM arrived');
    check(/Check your DMs|On its way|Just messaged you|Sent!/.test(tjson), 'a public reply went under the comment');

    // Find the run and tap "Knock doors".
    r = await staff.call('GET', `/api/flows/${fid}/runs?status=live`);
    check(r.status === 200 && r.json.items.length === 1, 'staff can see the run');
    const run = r.json.items[0];
    r = await owner.call('POST', '/api/channels/simulator/message', { supporter: 'sim_u2', kind: 'quick_reply', payload: `flow:${run.id}:hello:doors`, title: 'Knock doors' });
    check(r.status === 200, 'tapped Knock doors');
    await sleep(200);
    r = await owner.call('POST', '/api/channels/simulator/message', { supporter: 'sim_u2', text: '1234' });
    await sleep(200);
    thread = await owner.call('GET', '/api/channels/simulator/thread?supporter=sim_u2');
    check(JSON.stringify(thread.json).includes('ZIP'), 'a bad ZIP is asked again');
    await owner.call('POST', '/api/channels/simulator/message', { supporter: 'sim_u2', text: '06103' });
    await sleep(200);
    await owner.call('POST', '/api/channels/simulator/message', { supporter: 'sim_u2', text: 'sample.supporter@example.org' });
    await sleep(300);
    thread = await owner.call('GET', '/api/channels/simulator/thread?supporter=sim_u2');
    check(JSON.stringify(thread.json).includes('You are on the team'), 'the flow thanked them at the end');
    r = await staff.call('GET', `/api/flows/runs/${run.id}`);
    check(r.status === 200 && r.json.status === 'done', `the run finished (${r.json && r.json.status})`);
    check(r.json.events.some((e) => e.kind === 'goal'), 'the goal was counted');

    // Numbers.
    r = await viewer.call('GET', `/api/flows/${fid}/stats`);
    check(r.status === 200 && r.json.started === 1 && r.json.completed === 1, 'viewer sees the funnel numbers');
    check(!JSON.stringify(r.json).includes('example.org'), 'the numbers carry no personal details');
    r = await viewer.call('GET', `/api/flows/${fid}/stats/nodes`);
    check(r.status === 200 && r.json.nodes.hello && r.json.nodes.hello.outlets.doors === 1, 'per-step numbers count the Knock doors tap');
    r = await viewer.call('GET', `/api/flows/${fid}/runs`);
    check(r.status === 403, 'viewer cannot list who is in the flow');
    r = await viewer.call('POST', `/api/flows/${fid}/pause`, {});
    check(r.status === 403, 'viewer cannot pause it');

    // Problems, saves and conflicts.
    r = await owner.call('POST', '/api/flows/validate', { graph: { version: 1, start: 'a', nodes: [{ id: 'a', type: 'message', data: { parts: [{ kind: 'text', text: 'Hi' }], buttons: [{ id: 'b', title: 'Go' }] } }] } });
    check(r.status === 200 && r.json.ok === false && r.json.problems.length > 0, `problem checker found: ${r.json && r.json.problems.map((p) => p.message).join(' | ')}`);
    const detail = await owner.call('GET', `/api/flows/${fid}`);
    const rev = detail.json.draft_rev;
    r = await owner.call('PUT', `/api/flows/${fid}/graph`, { graph: detail.json.graph, base_rev: rev });
    check(r.status === 200 && r.json.draft_rev === rev + 1, 'saved the draft');
    r = await owner.call('PUT', `/api/flows/${fid}/graph`, { graph: detail.json.graph, base_rev: rev });
    check(r.status === 409, 'a stale save is refused with 409');

    // Export, import and a test run of the copy.
    r = await owner.call('GET', `/api/flows/${fid}/export`);
    check(r.status === 200 && r.json.format === 'campaign-hq-flow', 'exported');
    const file = { ...r.json, name: 'E2E imported' };
    r = await owner.call('POST', '/api/flows/import', file);
    check(r.status === 200 && r.json.status === 'draft' && r.json.triggers.every((t) => !t.enabled), 'imported as a draft with triggers off');
    const iid = r.json.id;
    await owner.call('POST', '/api/channels/simulator/message', { supporter: 'sim_u3', text: 'hello there' });
    r = await owner.call('POST', `/api/flows/${iid}/test`, { supporter: 'sim_u3' });
    check(r.status === 200 && r.json.run_id, 'test run of the draft for a sample supporter');

    // Archive.
    r = await owner.call('POST', `/api/flows/${iid}/archive`, {});
    check(r.status === 200 && r.json.status === 'archived', 'archived the copy');
    r = await owner.call('GET', '/api/flows');
    check(!r.json.items.some((i) => i.id === iid), 'archived flows leave the main list');

    // Signed out.
    const anon = await browser.newContext();
    const a = await anon.request.get(`${BASE}/api/flows`);
    check(a.status() === 401, 'signed out gets 401');
  } finally {
    await browser.close();
  }
  if (failures.length) {
    console.log(`\n${failures.length} failed`);
    process.exit(1);
  }
  console.log('\nall flows checks passed');
}

main().catch((e) => { console.error(e); process.exit(1); });
