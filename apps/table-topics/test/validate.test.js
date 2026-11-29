import { describe, it, expect } from 'vitest';
import { validateBank, validateTags, nextId } from '../src/lib/validate.js';
import { normalizeText, tokenJaccard } from '../src/lib/normalize.js';

function q(slug, n, text, added = '2026-09-02') {
  return { id: `${slug}-${String(n).padStart(3, '0')}`, text, added };
}
function cat(slug, texts) {
  return {
    slug,
    name: slug.toUpperCase(),
    description: `Questions about ${slug}, long enough to pass.`,
    questions: texts.map((t, i) => q(slug, i + 1, t)),
  };
}
const distinct = (prefix, n) =>
  Array.from({ length: n }, (_, i) => `${prefix} number ${i} about topic ${String.fromCharCode(97 + i)} today?`);

const good = { version: 1, categories: [cat('alpha', distinct('Alpha question', 15)), cat('beta', distinct('Beta prompt', 15))] };

describe('validateBank', () => {
  it('accepts a clean bank', () => {
    expect(validateBank(good)).toEqual([]);
  });

  it('rejects a non-object bank', () => {
    expect(validateBank(null)).toEqual(['bank.categories must be an array']);
  });

  it.each([
    ['bad slug', (b) => { b.categories[0].slug = 'Alpha_1'; }, /slug invalid/],
    ['duplicate slug', (b) => { b.categories[1].slug = 'alpha'; }, /duplicate category slug/],
    ['short description', (b) => { b.categories[0].description = 'short'; }, /description/],
    ['too few questions', (b) => { b.categories[0].questions.pop(); }, /only 14 questions/],
    ['too many questions', (b) => { for (let i = 16; i <= 81; i++) b.categories[0].questions.push(q('alpha', i, `Alpha filler ${i} about ${['sun','moon','rain','wind','snow','fog'][i % 6]} number ${i * 7}?`)); }, /exceeds the ceiling of 80/],
    ['bad id shape', (b) => { b.categories[0].questions[0].id = 'alpha-1'; }, /must match alpha-NNN/],
    ['duplicate id', (b) => { b.categories[0].questions[1].id = 'alpha-001'; }, /duplicate id/],
    ['bad date', (b) => { b.categories[0].questions[0].added = '2026/09/02'; }, /added must be/],
    ['no question mark', (b) => { b.categories[0].questions[0].text = 'This has no question mark at all'; }, /must end with '\?'/],
    ['too long', (b) => { b.categories[0].questions[0].text = `${'x'.repeat(150)}?`; }, /longer than 140/],
    ['too short', (b) => { b.categories[0].questions[0].text = 'Why?'; }, /shorter than 10/],
    ['whitespace', (b) => { b.categories[0].questions[0].text = ' Padded question here?'; }, /leading\/trailing whitespace/],
    ['double space', (b) => { b.categories[0].questions[0].text = 'Double  space question here?'; }, /double spaces/],
    ['exact duplicate', (b) => { b.categories[1].questions[0].text = b.categories[0].questions[3].text.toUpperCase(); }, /duplicate of alpha-004/],
    ['near duplicate', (b) => { b.categories[1].questions[0].text = 'Alpha question number 0 about topic a today, please?'; }, /near-duplicate of alpha-001/],
  ])('flags %s', (_name, mutate, pattern) => {
    const bank = structuredClone(good);
    mutate(bank);
    const problems = validateBank(bank);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.some((p) => pattern.test(p))).toBe(true);
  });

  it('nextId continues after the current maximum', () => {
    expect(nextId(good.categories[0])).toBe('alpha-016');
    expect(nextId({ slug: 'z', questions: [] })).toBe('z-001');
  });
});

describe('normalize', () => {
  it('normalizes case, punctuation and accents', () => {
    expect(normalizeText('  Café,  "Great" — day?! ')).toBe('cafe great day');
  });
  it('tokenJaccard is 1 for identical and low for unrelated', () => {
    expect(tokenJaccard('What is your favorite food?', 'what is your favourite food')).toBeLessThan(1);
    expect(tokenJaccard('a b c', 'a b c')).toBe(1);
    expect(tokenJaccard('apple pear', 'car train')).toBe(0);
  });
});

describe('validateTags', () => {
  const ok = ['gratitude', 'first job', 'self-care', 'role model', 'joy'];
  const ids = good.categories.flatMap((c) => c.questions.map((x) => x.id));

  it('accepts well-formed tags and lists untagged and unknown ids', () => {
    const r = validateTags({ [ids[0]]: ok, 'gamma-001': ok }, good);
    expect(r.problems).toEqual([]);
    expect(r.untagged).toEqual(ids.slice(1));
    expect(r.unknown).toEqual(['gamma-001']);
  });

  it('every real question is tagged, and the real tags are well formed', async () => {
    const { readFileSync } = await import('node:fs');
    const real = JSON.parse(readFileSync(new URL('../content/questions.json', import.meta.url), 'utf8'));
    const tags = JSON.parse(readFileSync(new URL('../content/tags.json', import.meta.url), 'utf8'));
    const r = validateTags(tags, real);
    expect(r.problems).toEqual([]);
    expect(r.untagged).toEqual([]);
  });

  it('flags the wrong count, bad characters, long and duplicate tags', () => {
    const r = validateTags(
      {
        [ids[0]]: ['one', 'two'],
        [ids[1]]: ['Gratitude', 'joy!', 'ok tag', 'x'.repeat(31), 'a  b'],
        [ids[2]]: ['joy', 'joy', 'fun', 'smile', 'play'],
        [ids[3]]: 'gratitude',
      },
      good
    ).problems;
    expect(r).toEqual([
      `${ids[0]}: 2 tags, expected 5–8`,
      `${ids[1]}: bad tag "Gratitude" (lowercase letters, spaces, hyphens; at most 30 chars)`,
      `${ids[1]}: bad tag "joy!" (lowercase letters, spaces, hyphens; at most 30 chars)`,
      `${ids[1]}: bad tag "${'x'.repeat(31)}" (lowercase letters, spaces, hyphens; at most 30 chars)`,
      `${ids[1]}: bad tag "a  b" (lowercase letters, spaces, hyphens; at most 30 chars)`,
      `${ids[2]}: duplicate tag "joy"`,
      `${ids[3]}: tags must be an array`,
    ]);
  });

  it('rejects a file that is not an object of lists', () => {
    expect(validateTags([], good).problems).toEqual(['tags must be an object of id -> tag list']);
    expect(validateTags(null, good).problems).toEqual(['tags must be an object of id -> tag list']);
  });
});
