// How long a story takes to read, worked out from its own text when the site is built (build.js).
// Nobody types a reading time: write or change a story and the count and the minutes follow.
//
// What counts: the words a reader reads in the story itself: the summary under the headline, "What to know",
// the body (paragraphs, subheads, quotes and who said them, lists, picture and video captions) and "What we
// don't know yet". The headline, the sources list, "How we reported this" and corrections are left out.
// Speed: 238 words a minute for English and 218 for Spanish, the average silent reading speeds of adults for
// non-fiction (Brysbaert, 2019, a review of 190 studies). Each picture adds 10 seconds (looking at it and its
// caption). Videos add nothing: they are watched as well as read, and their length is shown on them.
// The result is rounded to the nearest minute, and never under 1 minute.

const WPM = { en: 238, es: 218 };
const PICTURE_SECONDS = 10;

// A word: letters or numbers, held together by an apostrophe, a hyphen or a point inside it
// ("don't", "self-driving", "3.5", "U.S." count once). Stray dashes and symbols are not words.
const WORD = /[\p{L}\p{N}]+(?:['’.\-][\p{L}\p{N}]+)*/gu;
const countWords = (text) => (String(text || '').match(WORD) || []).length;

const strings = (x) => (Array.isArray(x) ? x.map((i) => (typeof i === 'string' ? i : i && (i.text || i.point)) || '') : []);

const lib = require('./parts');
const { plain } = require('./rich'); // the words without their formatting marks

function storyText(a) {
  const parts = [a.dek, ...strings(a.keyPoints), ...strings(a.unknowns)];
  let pictures = a.image ? 1 : 0;
  const body = Array.isArray(a.body) ? a.body : typeof a.body === 'string' ? a.body.split(/\n\s*\n/) : [];
  for (const b of body) {
    if (typeof b === 'string') { parts.push(b); continue; }
    if (!b || typeof b !== 'object') continue;
    if (lib.is(b)) { parts.push(...lib.words(b)); pictures += lib.pictures(b); continue; }
    parts.push(b.text, b.p, b.h, b.quote, b.by, b.caption, ...strings(b.list || b.items));
    if (b.image || b.type === 'image') pictures++;
  }
  return { text: parts.filter((p) => typeof p === 'string' && p.trim()).map(plain).join('\n'), pictures };
}

// { words, seconds, minutes } for a story. lang: the language its words are in ('en' or 'es').
function readingTime(a, lang = 'en') {
  const { text, pictures } = storyText(a || {});
  const words = countWords(text);
  const seconds = Math.round((words / (WPM[lang] || WPM.en)) * 60 + pictures * PICTURE_SECONDS);
  return { words, seconds, minutes: Math.max(1, Math.round(seconds / 60)) };
}

module.exports = { readingTime, countWords, WPM, PICTURE_SECONDS };
