/**
 * Theme of the day (#166): the offline half.
 *
 * The page asks the Worker (POST /tabletopics/api/match) to rank the bank
 * against a theme with a free LLM. Everything here runs in the browser without
 * it: a quick match on each question's theme tags (content/tags.json) and text
 * for when the Worker cannot answer, and the queue that "Replace" and "More
 * matches" draw from, which ends in general questions so the shortlist is
 * never empty while the bank has questions.
 *
 * The build inlines this file into generator.js with imports and `export`
 * stripped, next to rng.js, picker.js and links.js, so every top-level name
 * here must be unique across those files.
 */
import { mulberry32, hashSeed, shuffle } from './rng.js';

export const THEME_MIN_LENGTH = 2;
export const THEME_MAX_LENGTH = 60;
export const SHORTLIST_SIZE = 8;

// Categories whose questions suit almost any theme: the last resort.
export const GENERAL_CATEGORIES = ['contest-style', 'icebreakers', 'storytelling'];

const THEME_STOPWORDS = new Set(
  ('a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my of on or our so ' +
    'than that the their them then there these they this to up was we were what when where which who whom why will with would you ' +
    'your yours about after all also am any because before being both each few more most other over same should some such too under ' +
    'until very just own off out again further once here only while during against between through above below now ever never one ' +
    'day theme themes topic topics meeting')
    .split(' ')
);

// A theme word also matches its group, at a lower weight.
const THEME_SYNONYMS = [
  ['disaster', 'mishap', 'wrong', 'fiasco', 'mistake', 'fail', 'failure'],
  ['ocean', 'sea', 'beach', 'coast', 'wave', 'island', 'shore'],
  ['job', 'work', 'career', 'boss', 'colleague', 'office'],
  ['friend', 'friendship', 'companion'],
  ['travel', 'trip', 'journey', 'vacation', 'holiday'],
  ['gratitude', 'thank', 'thankful', 'grateful', 'appreciate', 'appreciation'],
  ['family', 'parent', 'mother', 'father', 'sibling', 'grandparent'],
  ['child', 'childhood', 'kid', 'young', 'grow'],
  ['fear', 'afraid', 'scared', 'brave', 'courage', 'nervous'],
  ['change', 'new', 'begin', 'beginning', 'start', 'fresh'],
  ['food', 'meal', 'cook', 'dish', 'eat', 'kitchen', 'recipe'],
  ['music', 'song', 'sing'],
  ['book', 'read', 'story'],
  ['animal', 'pet', 'dog', 'cat'],
  ['money', 'spend', 'save', 'buy'],
  ['teacher', 'mentor', 'teach', 'taught', 'coach'],
  ['home', 'house'],
];

/** Light stemmer: joins plurals, -ing/-ed forms and a few derivations. */
export function themeStem(word) {
  const special = { children: 'child', people: 'person', taught: 'teach', grateful: 'gratitude', thankful: 'thank', thanks: 'thank', disasters: 'disaster', disastrous: 'disaster' };
  if (special[word]) return special[word];
  if (word.length <= 3) return word;
  for (const [suffix, repl] of [['ship', ''], ['ies', 'y'], ['sses', 'ss'], ['ness', ''], ['ing', ''], ['ed', ''], ['ly', ''], ['es', ''], ['s', '']]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) return word.slice(0, -suffix.length) + repl;
  }
  return word;
}

export function themeTokens(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, ' ')
    .split(/[\s'-]+/)
    .filter((t) => t && !THEME_STOPWORDS.has(t))
    .map(themeStem);
}

const THEME_SYNONYM_MAP = new Map();
for (const group of THEME_SYNONYMS) {
  const stems = [...new Set(group.map(themeStem))];
  for (const s of stems) THEME_SYNONYM_MAP.set(s, [...(THEME_SYNONYM_MAP.get(s) || []), ...stems.filter((o) => o !== s)]);
}

/** What the user typed, tidied: whitespace collapsed, trimmed, at most THEME_MAX_LENGTH characters. */
export function cleanThemeInput(raw) {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, THEME_MAX_LENGTH);
}

// Quick-match weights. A tag hit counts more than a word in the text: tags name
// what the question is about, the text only what it happens to say.
const TAG_WEIGHT = 1.3;
const SYNONYM_WEIGHT = 0.7;
const CATEGORY_WEIGHT = 0.8;
const PHRASE_BONUS = 2; // a tag that is exactly the typed theme
// At most this many quick matches per category before the others get a turn,
// so a shortlist mixes categories.
const MATCHES_PER_CATEGORY = 3;

function bm25Term(tf, len, avgLen, idf) {
  return (idf * (tf * 2.2)) / (tf + 1.2 * (0.5 + 0.5 * (len / avgLen)));
}

/**
 * Quick match of `theme` against each question's theme tags, text and
 * category name, with no network. `tags` maps question id -> tag list
 * (content/tags.json); without it only the text and category count.
 * Returns [{ q, score, words, tag }] best first, only questions that match:
 * `words` are the theme words it matched, `tag` the tag that matched (or null).
 */
export function keywordThemeMatch(pool, theme, tags = {}) {
  const base = [...new Set(themeTokens(theme))];
  if (!base.length || !pool.length) return [];
  const viaSynonym = new Map();
  for (const t of base) for (const s of THEME_SYNONYM_MAP.get(t) || []) if (!base.includes(s) && !viaSynonym.has(s)) viaSynonym.set(s, t);
  const terms = [...base, ...viaSynonym.keys()];
  const phrase = base.join(' ');

  const docs = pool.map((q) => {
    const qTags = Array.isArray(tags && tags[q.id]) ? tags[q.id] : [];
    const tagTokens = qTags.map((g) => themeTokens(g));
    return { q, tokens: themeTokens(q.text), catTokens: themeTokens(q.categoryName || ''), qTags, tagTokens, tagFlat: tagTokens.flat() };
  });
  const df = new Map();
  for (const d of docs) for (const t of new Set([...d.tokens, ...d.tagFlat])) df.set(t, (df.get(t) || 0) + 1);
  const N = docs.length;
  const avgLen = docs.reduce((n, d) => n + d.tokens.length, 0) / N || 1;
  const avgTagLen = docs.reduce((n, d) => n + d.tagFlat.length, 0) / N || 1;

  const scored = [];
  for (const d of docs) {
    let score = 0;
    const words = new Set();
    const tagHits = new Set();
    for (const t of terms) {
      const tf = d.tokens.filter((x) => x === t).length;
      const tfTag = d.tagFlat.filter((x) => x === t).length;
      const inCategory = d.catTokens.includes(t);
      if (!tf && !tfTag && !inCategory) continue;
      const weight = viaSynonym.has(t) ? SYNONYM_WEIGHT : 1;
      const idf = Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
      if (tf) score += weight * bm25Term(tf, d.tokens.length, avgLen, idf);
      if (tfTag) {
        score += weight * TAG_WEIGHT * bm25Term(tfTag, d.tagFlat.length, avgTagLen, idf);
        tagHits.add(t);
      }
      if (inCategory) score += weight * CATEGORY_WEIGHT;
      words.add(viaSynonym.get(t) || t);
    }
    if (!score) continue;
    if (base.length > 1) score *= words.size === base.length ? 1.5 : 0.5;
    const exact = d.qTags.find((g, i) => d.tagTokens[i].join(' ') === phrase);
    if (exact) score += PHRASE_BONUS;
    // The tag to show as the reason: the exact one, else one with a theme word, else one with a synonym.
    const tag =
      exact ||
      d.qTags.find((g, i) => d.tagTokens[i].some((t) => tagHits.has(t) && !viaSynonym.has(t))) ||
      d.qTags.find((g, i) => d.tagTokens[i].some((t) => tagHits.has(t))) ||
      null;
    scored.push({ q: d.q, score, words: [...words], tag });
  }
  scored.sort((a, b) => b.score - a.score || (a.q.id < b.q.id ? -1 : 1));
  // Drop the weak tail: a partial match far below the best one is noise.
  const floor = scored.length ? scored[0].score * 0.25 : 0;
  return spreadCategories(scored.filter((s) => s.score >= floor));
}

/** Keep the order, but let no category take more than MATCHES_PER_CATEGORY places before the others have had theirs. */
function spreadCategories(matches) {
  const first = [];
  const later = [];
  const perCategory = new Map();
  for (const m of matches) {
    const n = perCategory.get(m.q.category) || 0;
    perCategory.set(m.q.category, n + 1);
    (n < MATCHES_PER_CATEGORY ? first : later).push(m);
  }
  return [...first, ...later];
}

/**
 * The ordered list the shortlist draws from: the LLM's picks, then quick
 * matches (tags and text), then general questions (the category the best
 * matches come from first, then GENERAL_CATEGORIES, then everything),
 * shuffled with `seed`. Each entry is { ...question, why, source } with
 * source 'ai' | 'tag' | 'keyword' | 'general'.
 */
export function buildThemeQueue(pool, theme, aiPicks = [], seed = 1, tags = {}) {
  const byId = new Map(pool.map((q) => [q.id, q]));
  const out = [];
  const used = new Set();
  const push = (q, why, source) => {
    if (!q || used.has(q.id)) return;
    used.add(q.id);
    out.push({ ...q, why, source });
  };
  // Free models leave a reason out now and then; the card must not call such a pick "General pick".
  for (const p of aiPicks) push(byId.get(p.id), p.why || 'Fits the theme', 'ai');
  for (const m of keywordThemeMatch(pool, theme, tags)) {
    if (m.tag) push(m.q, `about “${m.tag}”`, 'tag');
    else push(m.q, `mentions “${m.words.join(', ')}”`, 'keyword');
  }

  const rng = mulberry32(typeof seed === 'number' ? seed : hashSeed(String(seed)));
  const lead = out[0]?.category;
  const order = [...new Set([lead, ...GENERAL_CATEGORIES].filter(Boolean))];
  for (const slug of order) for (const q of shuffle(pool.filter((x) => x.category === slug), rng)) push(q, 'General pick', 'general');
  for (const q of shuffle(pool, rng)) push(q, 'General pick', 'general');
  return out;
}

/** How many entries at the head of the queue actually match the theme. */
export function themeMatchCount(queue) {
  return queue.filter((q) => q.source !== 'general').length;
}

/** First queue entry whose id is not in `excluded`, or null. */
export function nextThemeQuestion(queue, excluded) {
  return queue.find((q) => !excluded.has(q.id)) || null;
}

/**
 * "More matches": keep the picked questions where they are and replace every
 * other one with the next unused entries. When the queue runs dry it starts
 * over (skipping what is on screen), so the list always stays full.
 * Returns { shown, cycled }.
 */
export function moreThemeMatches(queue, shown, picked, used) {
  const onScreen = new Set(shown.map((q) => q.id));
  let cycled = false;
  const next = shown.map((q) => {
    if (picked.has(q.id)) return q;
    let n = nextThemeQuestion(queue, new Set([...used, ...onScreen]));
    if (!n) {
      cycled = true;
      used.clear();
      n = nextThemeQuestion(queue, onScreen);
    }
    if (!n) return q;
    used.add(n.id);
    onScreen.add(n.id);
    return n;
  });
  return { shown: next, cycled };
}

/** "Replace": swap the question at `index` for the next unused entry. Returns the new shown list. */
export function replaceThemeQuestion(queue, shown, index, used) {
  const onScreen = new Set(shown.map((q) => q.id));
  let n = nextThemeQuestion(queue, new Set([...used, ...onScreen]));
  if (!n) {
    used.clear();
    n = nextThemeQuestion(queue, onScreen);
  }
  if (!n) return shown;
  used.add(n.id);
  return shown.map((q, i) => (i === index ? n : q));
}
