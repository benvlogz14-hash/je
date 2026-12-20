#!/usr/bin/env node
// Gets the content ready for the browser editor (Decap CMS at /admin/). Safe to run more than once.
//
//   node scripts/migrate-to-folders.js            live updates and story/live-coverage bodies
//   node scripts/migrate-to-folders.js --videos   the same, plus videos
//   node scripts/migrate-to-folders.js --dry-run  only say what would change
//   CONTENT=some/folder node scripts/migrate-to-folders.js   work on another content folder
//
// What it does:
//  1. content/briefs.json (one list) becomes one file per update in content/briefs/, named like the
//     editor names new ones: 2026-12-20-0812-first-words-of-the-update.json. Each update keeps its id,
//     so links to it keep working. content/briefs.json is removed once every file is written.
//  2. Story bodies (content/articles/*.json) and live coverage updates (content/events/*.json) are
//     rewritten from the short form ("A paragraph.", { "h": "..." }, { "quote": "...", "by": "..." })
//     to typed blocks ({ "type": "paragraph", "text": "..." }), the only form the editor can show.
//     build.js reads both, so the pages come out the same. Key points and other lists stay plain lists.
//  3. With --videos: content/videos.json becomes one file per video in content/videos/<id>.json
//     (the file name is the video's id, which stories and pages use), then videos.json is removed.
// Nothing is overwritten: if a file it would write already exists with different content, it stops and says so.
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const content = path.resolve(root, process.env.CONTENT || 'content');
const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry-run') || args.has('-n');
const VIDEOS = args.has('--videos');
if (args.has('--help') || args.has('-h')) { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 20).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(0); }

const rel = (f) => path.relative(root, f) || f;
const say = (...a) => console.log(...a);
const json = (data) => JSON.stringify(data, null, 2) + '\n';
let changed = 0;
let problems = 0;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    problems++;
    say(`  ! Could not read ${rel(file)}: ${e.message}. It was left as it is.`);
    return undefined;
  }
}
// Write a file, unless it already holds exactly this. Returns false (and says why) when a different file is in the way.
function writeNew(file, data) {
  const text = json(data);
  if (fs.existsSync(file)) {
    if (fs.readFileSync(file, 'utf8') === text) return true;
    problems++;
    say(`  ! ${rel(file)} already exists with different content, so it was not overwritten.`);
    return false;
  }
  if (!DRY) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }
  changed++;
  return true;
}
// Replace a file in place: written next to it first, then renamed over it, so it is never left half written.
function rewrite(file, data) {
  if (DRY) { changed++; return; }
  const tmp = file + '.tmp-migrate';
  fs.writeFileSync(tmp, json(data));
  fs.renameSync(tmp, file);
  changed++;
}

// The same rules the editor uses for file names (lower case, ASCII, dashes, at most 60 characters of text).
function slugify(text, max = 60) {
  let s = String(text == null ? '' : text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  if (s.length > max) s = s.slice(0, max);
  return s.toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
const pad = (n) => String(n).padStart(2, '0');
function stamp(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}
function listOf(raw, key) {
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw[key])) return raw[key];
  return null;
}

// ---------------------------------------------------------------- 1. Live updates
function briefs() {
  const file = path.join(content, 'briefs.json');
  if (!fs.existsSync(file)) { say('Live updates: already one file per update (no content/briefs.json).'); return; }
  const raw = readJson(file);
  const items = listOf(raw, 'briefs');
  if (!items) { if (raw !== undefined) { problems++; say(`  ! ${rel(file)} is not a list of updates, so it was left as it is.`); } return; }
  const dir = path.join(content, 'briefs');
  const taken = new Set(fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => f.replace(/\.json$/, '')) : []);
  const mine = new Set();
  let ok = true, n = 0;
  for (const b of items) {
    if (!b || typeof b !== 'object') { problems++; ok = false; say(`  ! An entry in ${rel(file)} is not an update: ${JSON.stringify(b)}`); continue; }
    const { time, section, text, link, breaking, id, ...rest } = b;
    const data = { time, section, text };
    if (link !== undefined) data.link = link;
    if (breaking !== undefined) data.breaking = breaking;
    Object.assign(data, rest);
    if (id !== undefined && id !== null && id !== '') data.id = id; // keeps links like /latest/#b-b4 working
    for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
    const base = [stamp(time), slugify(text)].filter(Boolean).join('-') || `update-${slugify(id) || n + 1}`;
    // The same update already moved on an earlier run: leave it.
    const same = [...taken].find((name) => { try { return fs.readFileSync(path.join(dir, name + '.json'), 'utf8') === json(data); } catch (e) { return false; } });
    if (same) { mine.add(same); n++; continue; }
    let name = base;
    for (let i = 1; taken.has(name) || mine.has(name); i++) name = `${base}-${i}`;
    mine.add(name);
    if (!writeNew(path.join(dir, name + '.json'), data)) ok = false;
    n++;
  }
  if (!ok) { say(`Live updates: stopped. ${rel(file)} was kept, because not every update could be moved safely.`); return; }
  if (!DRY) fs.unlinkSync(file);
  changed++;
  say(`Live updates: ${n} moved into ${rel(dir)}/, and ${rel(file)} ${DRY ? 'would be' : 'was'} removed.`);
}

// ---------------------------------------------------------------- 2. Bodies
// What build.js keeps of each typed block (see block() in build.js). A short-form block with anything
// more than this would lose it once typed, so it is left in the short form instead (the page still shows it).
const KEEPS = {
  h: ['h'], quote: ['quote', 'by'], youtube: ['youtube', 'caption'], vimeo: ['vimeo', 'caption'],
  embed: ['embed', 'caption'], video: ['video'], list: ['list'], image: ['image', 'alt', 'credit', 'caption'],
};
const has = (v) => (typeof v === 'string' ? v.trim() !== '' : v != null && v !== false);
// The order the templates check a block in (templates/story.js block()), so a block means the same thing.
function kindOf(b) {
  if (has(b.h)) return 'h';
  if (has(b.quote)) return 'quote';
  if (has(b.youtube)) return 'youtube';
  if (has(b.vimeo)) return 'vimeo';
  if (has(b.embed)) return 'embed';
  if (has(b.video)) return 'video';
  if (Array.isArray(b.list)) return 'list';
  if (has(b.image)) return 'image';
  return '';
}
const extra = (o, keep) => { const r = {}; for (const [k, v] of Object.entries(o)) if (!keep.includes(k) && v !== undefined) r[k] = v; return r; };
const opt = (o, key, v) => { if (has(v)) o[key] = v; return o; };
function typed(b, where, notes) {
  if (typeof b === 'string') return { type: 'paragraph', text: b };
  if (!b || typeof b !== 'object' || Array.isArray(b) || b.type) return b; // already typed, or something we leave alone
  const kind = kindOf(b);
  const left = kind ? extra(b, KEEPS[kind]) : b;
  if (!kind || Object.keys(left).length) {
    notes.push(`${where}: a block with ${Object.keys(left).map((k) => `"${k}"`).join(', ') || 'nothing the editor knows'} was left as it is (the page still shows it; the editor cannot).`);
    return b;
  }
  switch (kind) {
    case 'h': return { type: 'subhead', text: b.h };
    case 'quote': return opt({ type: 'quote', text: b.quote }, 'by', b.by);
    case 'youtube': return opt({ type: 'youtube', id: b.youtube }, 'caption', b.caption);
    case 'vimeo': return opt({ type: 'vimeo', id: String(b.vimeo) }, 'caption', b.caption);
    case 'embed': return opt({ type: 'embed', url: b.embed }, 'caption', b.caption);
    case 'video': return { type: 'video', id: b.video };
    case 'list': return { type: 'list', items: b.list };
    case 'image': return opt(opt(opt({ type: 'image', src: b.image }, 'alt', b.alt), 'caption', b.caption), 'credit', b.credit);
    default: return b;
  }
}
function body(list, where, notes) {
  if (typeof list === 'string') list = list.split(/\n\s*\n/); // a body written as one block of text
  if (!Array.isArray(list)) return list;
  return list.map((b, i) => typed(b, `${where}, part ${i + 1}`, notes));
}
// Each file is read again right before it is changed, in case someone else is editing it.
function bodies(folder, label, convert) {
  const dir = path.join(content, folder);
  if (!fs.existsSync(dir)) return;
  let n = 0;
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const file = path.join(dir, f);
    const before = fs.readFileSync(file, 'utf8');
    let data;
    try { data = JSON.parse(before); } catch (e) { problems++; say(`  ! Could not read ${rel(file)}: ${e.message}. It was left as it is.`); continue; }
    const notes = [];
    const after = convert(data, rel(file), notes);
    notes.forEach((m) => say('  - ' + m));
    if (JSON.stringify(after) === JSON.stringify(data)) continue; // already typed: nothing to change
    if (fs.readFileSync(file, 'utf8') !== before) { problems++; say(`  ! ${rel(file)} changed while it was being converted, so it was left alone. Run this again.`); continue; }
    rewrite(file, after);
    n++;
  }
  say(`${label}: ${n} file${n === 1 ? '' : 's'} ${DRY ? 'would be converted' : 'converted'} to typed blocks.`);
}
const storyBody = (a, where, notes) => (a && 'body' in a ? { ...a, body: body(a.body, where, notes) } : a);
const eventBodies = (e, where, notes) => (e && Array.isArray(e.entries)
  ? { ...e, entries: e.entries.map((x, i) => (x && typeof x === 'object' && 'body' in x ? { ...x, body: body(x.body, `${where}, update ${x.id || i + 1}`, notes) } : x)) }
  : e);

// ---------------------------------------------------------------- 3. Videos (only with --videos)
function videos() {
  const file = path.join(content, 'videos.json');
  if (!fs.existsSync(file)) { say('Videos: already one file per video (no content/videos.json).'); return; }
  const raw = readJson(file);
  const items = listOf(raw, 'videos');
  if (!items) { if (raw !== undefined) { problems++; say(`  ! ${rel(file)} is not a list of videos, so it was left as it is.`); } return; }
  const dir = path.join(content, 'videos');
  const seen = new Set();
  let ok = true;
  for (const v of items) {
    const id = v && v.id != null ? String(v.id) : '';
    if (!id) { problems++; ok = false; say(`  ! A video in ${rel(file)} has no id: ${JSON.stringify(v).slice(0, 80)}`); continue; }
    if (seen.has(id)) { problems++; ok = false; say(`  ! Two videos in ${rel(file)} have the id "${id}".`); continue; }
    seen.add(id);
    const { id: _id, ...rest } = v;
    // The file name is the id. An id that cannot be a file name keeps its id inside the file instead.
    const safe = /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id);
    const name = safe ? id : slugify(id, 80) || 'video';
    const data = safe ? rest : { ...rest, id };
    if (!safe) say(`  - The video id "${id}" cannot be a file name, so it is saved as ${name}.json with its id inside.`);
    if (!writeNew(path.join(dir, name + '.json'), data)) ok = false;
  }
  if (!ok) { say(`Videos: stopped. ${rel(file)} was kept, because not every video could be moved safely.`); return; }
  if (!DRY) fs.unlinkSync(file);
  changed++;
  say(`Videos: ${seen.size} moved into ${rel(dir)}/, and ${rel(file)} ${DRY ? 'would be' : 'was'} removed.`);
}

say(`${DRY ? 'Trying (nothing is written)' : 'Working'} on ${rel(content)}/`);
briefs();
if (VIDEOS) videos();
bodies('articles', 'Stories', storyBody);
bodies('events', 'Live coverage', eventBodies); // last: someone else may be editing these
say(problems ? `Done, with ${problems} thing${problems === 1 ? '' : 's'} to look at (marked with !).` : changed ? (DRY ? 'Done. Run it again without --dry-run to make these changes.' : 'Done.') : 'Done. Nothing needed changing.');
process.exitCode = problems ? 1 : 0;
