import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flattenQuestions } from '../src/lib/picker.js';
import {
  SHORTLIST_SIZE,
  THEME_MAX_LENGTH,
  themeStem,
  themeTokens,
  cleanThemeInput,
  keywordThemeMatch,
  buildThemeQueue,
  themeMatchCount,
  nextThemeQuestion,
  moreThemeMatches,
  replaceThemeQuestion,
} from '../src/lib/themeMatch.js';
import { fixtureBank } from './fixtures.js';

const here = dirname(fileURLToPath(import.meta.url));
const realBank = JSON.parse(readFileSync(join(here, '../content/questions.json'), 'utf8'));
const realTags = JSON.parse(readFileSync(join(here, '../content/tags.json'), 'utf8'));
const real = flattenQuestions(realBank.categories);
const fixture = flattenQuestions(fixtureBank().categories);

describe('tokens', () => {
  it('stems plurals, verb forms and a few derivations', () => {
    expect(themeStem('jobs')).toBe('job');
    expect(themeStem('stories')).toBe('story');
    expect(themeStem('friendship')).toBe('friend');
    expect(themeStem('grateful')).toBe('gratitude');
    expect(themeStem('traveling')).toBe('travel');
  });
  it('drops stop words, including "theme" itself', () => {
    expect(themeTokens('The theme of the day: first Jobs!')).toEqual(['first', 'job']);
  });
  it('cleanThemeInput collapses whitespace and caps the length', () => {
    expect(cleanThemeInput('  travel \n disasters ')).toBe('travel disasters');
    expect(cleanThemeInput('x'.repeat(100))).toHaveLength(THEME_MAX_LENGTH);
    expect(cleanThemeInput(null)).toBe('');
  });
});

describe('keywordThemeMatch on the real bank', () => {
  const top = (theme, n = 3) => keywordThemeMatch(real, theme).slice(0, n).map((m) => m.q.text);

  it('finds the obvious first-job question first', () => {
    expect(top('first jobs', 1)[0]).toMatch(/first job/i);
  });
  it('reaches synonyms: an ocean theme finds the sea, but not any mention of water', () => {
    const texts = keywordThemeMatch(real, 'the ocean').map((m) => m.q.text);
    expect(texts.some((t) => /\bsea\b/i.test(t))).toBe(true);
    expect(texts.some((t) => /hot water/i.test(t))).toBe(false);
  });
  it('matches gratitude through "thanked" and "grateful"', () => {
    const texts = keywordThemeMatch(real, 'gratitude').map((m) => m.q.text);
    expect(texts.some((t) => /grateful/i.test(t))).toBe(true);
    expect(texts.some((t) => /thanked/i.test(t))).toBe(true);
  });
  it('explains each match with the theme word it hit', () => {
    const [first] = keywordThemeMatch(real, 'first jobs');
    expect(first.words).toEqual(expect.arrayContaining(['first', 'job']));
  });
  it('returns nothing for a theme the bank never mentions', () => {
    expect(keywordThemeMatch(real, 'zombies')).toEqual([]);
    expect(keywordThemeMatch(real, 'the of and')).toEqual([]);
  });
});

describe('quick match with theme tags', () => {
  const shortlist = (theme, tags = realTags) => buildThemeQueue(real, theme, [], 1, tags).slice(0, SHORTLIST_SIZE);

  it('finds abstract themes the text rarely names: a full list for gratitude and second chances', () => {
    expect(shortlist('gratitude', {}).filter((q) => q.source !== 'general').length).toBeLessThan(SHORTLIST_SIZE);
    expect(shortlist('gratitude').every((q) => q.source === 'tag')).toBe(true);
    // The wording may name "second chance" in a question or two, but never enough to fill a list.
    const byText = shortlist('second chances', {}).filter((q) => q.source !== 'general');
    expect(byText.length).toBeLessThan(SHORTLIST_SIZE);
    expect(shortlist('second chances').filter((q) => q.source === 'tag').length).toBeGreaterThan(byText.length);
    expect(shortlist('second chances').filter((q) => q.source === 'tag').length).toBeGreaterThanOrEqual(5);
  });

  it('says which tag matched', () => {
    const [first] = shortlist('courage');
    expect(first.source).toBe('tag');
    expect(first.why).toBe('about “courage”');
    expect(realTags[first.id]).toContain('courage');
  });

  it('ranks a tag that is exactly the typed phrase first', () => {
    const [m] = keywordThemeMatch(real, 'first job', realTags);
    expect(m.tag).toBe('first job');
  });

  it('mixes categories: no more than 3 from one category while others match', () => {
    const counts = {};
    for (const q of shortlist('friendship')) counts[q.category] = (counts[q.category] || 0) + 1;
    expect(Math.max(...Object.values(counts))).toBeLessThanOrEqual(3);
  });

  it('a theme the tags never mention still falls back to general questions', () => {
    expect(shortlist('zombies').every((q) => q.source === 'general')).toBe(true);
  });

  it('ignores tags for ids that are not in the pool, and a missing tag list', () => {
    expect(() => buildThemeQueue(real, 'gratitude', [], 1, { 'nope-001': ['gratitude'], [real[0].id]: null })).not.toThrow();
  });
});

describe('buildThemeQueue', () => {
  it('puts the AI picks first, in order, with their reasons, and skips unknown ids', () => {
    const picks = [
      { id: real[5].id, why: 'reason five' },
      { id: 'no-such-question-999', why: 'ghost' },
      { id: real[2].id, why: 'reason two' },
    ];
    const queue = buildThemeQueue(real, 'gratitude', picks, 7);
    expect(queue.slice(0, 2).map((q) => [q.id, q.why, q.source])).toEqual([
      [real[5].id, 'reason five', 'ai'],
      [real[2].id, 'reason two', 'ai'],
    ]);
    expect(queue.some((q) => q.id === 'no-such-question-999')).toBe(false);
  });

  it('gives an AI pick without a reason a neutral one, never "General pick"', () => {
    const [first] = buildThemeQueue(real, 'gratitude', [{ id: real[5].id, why: '' }], 7);
    expect([first.id, first.why, first.source]).toEqual([real[5].id, 'Fits the theme', 'ai']);
  });

  it('follows with keyword matches, then general picks, and holds every question exactly once', () => {
    const queue = buildThemeQueue(real, 'first jobs', [], 7);
    expect(queue[0].source).toBe('keyword');
    expect(queue[0].why).toMatch(/^mentions “/);
    const sources = queue.map((q) => q.source);
    expect(sources.indexOf('general')).toBeGreaterThan(sources.lastIndexOf('keyword'));
    expect(new Set(queue.map((q) => q.id)).size).toBe(real.length);
    expect(queue).toHaveLength(real.length);
  });

  it('never leaves the shortlist empty: a theme with no match falls back to general questions', () => {
    const queue = buildThemeQueue(real, 'zombies', [], 3);
    expect(themeMatchCount(queue)).toBe(0);
    expect(queue.slice(0, SHORTLIST_SIZE)).toHaveLength(SHORTLIST_SIZE);
    expect(queue.slice(0, SHORTLIST_SIZE).every((q) => q.source === 'general' && q.why === 'General pick')).toBe(true);
    // Broad categories come first.
    expect(['contest-style', 'icebreakers', 'storytelling']).toContain(queue[0].category);
  });

  it('starts the general picks with the category the matches came from', () => {
    const queue = buildThemeQueue(real, 'first jobs', [], 9);
    const firstGeneral = queue.find((q) => q.source === 'general');
    expect(firstGeneral.category).toBe(queue[0].category);
  });

  it('is deterministic for a seed and varies across seeds', () => {
    const a = buildThemeQueue(real, 'zombies', [], 1).slice(0, 8).map((q) => q.id);
    expect(buildThemeQueue(real, 'zombies', [], 1).slice(0, 8).map((q) => q.id)).toEqual(a);
    expect(buildThemeQueue(real, 'zombies', [], 2).slice(0, 8).map((q) => q.id)).not.toEqual(a);
  });

  it('works on an empty bank without throwing', () => {
    expect(buildThemeQueue([], 'gratitude', [{ id: 'x', why: 'y' }])).toEqual([]);
  });
});

describe('replace and more', () => {
  const queue = buildThemeQueue(fixture, 'habit', [], 4);
  const first = () => queue.slice(0, 4);

  it('nextThemeQuestion skips excluded ids', () => {
    expect(nextThemeQuestion(queue, new Set([queue[0].id])).id).toBe(queue[1].id);
    expect(nextThemeQuestion([], new Set())).toBeNull();
  });

  it('replace swaps one entry for the next unused one', () => {
    const shown = first();
    const used = new Set(shown.map((q) => q.id));
    const next = replaceThemeQuestion(queue, shown, 1, used);
    expect(next[0]).toBe(shown[0]);
    expect(next[1].id).toBe(queue[4].id);
    expect(next[2]).toBe(shown[2]);
    expect(used.has(queue[4].id)).toBe(true);
  });

  it('more keeps picked entries in place and refreshes the rest', () => {
    const shown = first();
    const used = new Set(shown.map((q) => q.id));
    const picked = new Set([shown[2].id]);
    const { shown: next, cycled } = moreThemeMatches(queue, shown, picked, used);
    expect(cycled).toBe(false);
    expect(next[2]).toBe(shown[2]);
    expect(next.map((q) => q.id)).toEqual([queue[4].id, queue[5].id, shown[2].id, queue[6].id]);
  });

  it('more starts over when the queue runs dry, without repeating what is on screen', () => {
    const small = queue.slice(0, 5);
    const shown = small.slice(0, 4);
    const used = new Set(shown.map((q) => q.id));
    const { shown: next, cycled } = moreThemeMatches(small, shown, new Set(), used);
    expect(cycled).toBe(true);
    expect(next).toHaveLength(4);
    expect(new Set(next.map((q) => q.id)).size).toBe(4);
  });

  it('a list as long as the queue cannot be refreshed and stays as it is', () => {
    const tiny = queue.slice(0, 2);
    const { shown: next } = moreThemeMatches(tiny, tiny, new Set(), new Set(tiny.map((q) => q.id)));
    expect(next.map((q) => q.id)).toEqual(tiny.map((q) => q.id));
    expect(replaceThemeQuestion(tiny, tiny, 0, new Set())).toEqual(tiny);
  });
});
