// Table Topics: theme of the day (#166). The static site (with its theme tags,
// /tabletopics/tags.json) is built and served by e2e/serve-tabletopics.mjs; the
// Worker's /tabletopics/api/match is mocked here, and answers 503 (not
// configured) when a test does not mock it.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const bank = JSON.parse(readFileSync(new URL('../apps/table-topics/content/questions.json', import.meta.url), 'utf8'));
const all = bank.categories.flatMap((c) => c.questions.map((q) => ({ ...q, category: c.slug })));
const byText = (re) => all.find((q) => re.test(q.text));
const FIRST_JOB = byText(/very first job/i);
const FIRST_BOSS = byText(/very first boss/i);
const NEW_JOB = byText(/first week at a brand-new job/i);

const HOME = '/tabletopics/';
const items = (page) => page.locator('[data-tt-set] [data-tt-item]');

async function mockMatch(page, picks, calls = []) {
  await page.route('**/tabletopics/api/match', async (route) => {
    calls.push(JSON.parse(route.request().postData() || '{}'));
    await route.fulfill({ json: { theme: 'first jobs', picks, model: 'test/model:free', cached: false } });
  });
  return calls;
}

async function search(page, theme) {
  await page.getByLabel('Theme of the day').fill(theme);
  await page.getByRole('button', { name: 'Find questions' }).click();
}

test.describe('theme of the day', () => {
  test('shows the ranked AI picks first, each with its reason', async ({ page }) => {
    const calls = await mockMatch(page, [
      { id: FIRST_JOB.id, why: 'your first job' },
      { id: FIRST_BOSS.id, why: 'your first boss' },
      { id: NEW_JOB.id, why: 'starting a new job' },
    ]);
    await page.goto(HOME);
    await search(page, '  First   jobs ');

    await expect(page.locator('[data-tt-kicker]')).toHaveText('Best matches for “First jobs”');
    await expect(items(page)).toHaveCount(8);
    await expect(items(page).nth(0).locator('[data-tt-text]')).toHaveText(FIRST_JOB.text);
    await expect(items(page).nth(0).locator('[data-tt-why]')).toHaveText('your first job');
    await expect(items(page).nth(1).locator('[data-tt-text]')).toHaveText(FIRST_BOSS.text);
    await expect(items(page).nth(2).locator('[data-tt-why]')).toHaveText('starting a new job');
    // After the AI picks, quick matches (tags, then text) and general picks fill the list.
    await expect(items(page).nth(3).locator('[data-tt-why]')).toHaveText(/^(about “|mentions “|General pick)/);
    expect(calls).toEqual([{ theme: 'First jobs' }]);
    await expect(page).toHaveURL(/[?&]theme=First\+jobs/);
    await expect(page.getByRole('button', { name: 'More matches' })).toBeVisible();
  });

  test('pick, replace and more matches: picks stay, the rest change', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await mockMatch(page, [{ id: FIRST_JOB.id, why: 'your first job' }]);
    await page.goto(HOME);
    await search(page, 'first jobs');
    await expect(items(page)).toHaveCount(8);

    // Pick the first question.
    const first = items(page).nth(0);
    await first.getByRole('button', { name: 'Pick' }).click();
    await expect(items(page).nth(0).getByRole('button', { name: 'Picked ✓' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-tt-status]')).toContainText('1 picked');

    // Replace the second one.
    const secondBefore = await items(page).nth(1).getAttribute('data-tt-id');
    await page.getByRole('button', { name: 'Replace question 2' }).click();
    const secondAfter = await items(page).nth(1).getAttribute('data-tt-id');
    expect(secondAfter).not.toBe(secondBefore);

    // More matches keeps the pick and replaces the other seven.
    const before = await items(page).evaluateAll((els) => els.map((e) => e.dataset.ttId));
    await page.getByRole('button', { name: 'More matches' }).click();
    const after = await items(page).evaluateAll((els) => els.map((e) => e.dataset.ttId));
    expect(after[0]).toBe(FIRST_JOB.id);
    expect(after.slice(1).filter((id) => before.includes(id))).toEqual([]);

    // Copy all copies only the picks.
    await page.getByRole('button', { name: 'Copy all' }).click();
    await expect(page.locator('[data-tt-status]')).toHaveText('1 question copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`1. ${FIRST_JOB.text}`);
    await expect(page).toHaveURL(new RegExp(`[?&]q=${FIRST_JOB.id}(&|$)`));
  });

  test('falls back to the quick match on theme tags when smart matching is unavailable', async ({ page }) => {
    // Not mocked: the e2e server answers 503, like a Worker without a key.
    const tagRequests = [];
    page.on('request', (r) => r.url().endsWith('/tabletopics/tags.json') && tagRequests.push(r.url()));
    await page.goto(HOME);
    expect(tagRequests).toEqual([]); // loaded only when someone searches
    await search(page, 'gratitude');
    await expect(items(page)).toHaveCount(8);
    await expect(items(page).locator('[data-tt-why]')).toHaveText(Array(8).fill(/^about “/));
    await expect(page.locator('[data-tt-theme-note]')).toHaveText('Quick match: smart matching is not available right now.');
    expect(tagRequests).toHaveLength(1);
  });

  test('without the tags file the quick match still uses the question text', async ({ page }) => {
    await page.route('**/tabletopics/tags.json', (route) => route.fulfill({ status: 404, body: 'Not found' }));
    await page.goto(HOME);
    await search(page, 'first jobs');
    await expect(items(page)).toHaveCount(8);
    await expect(items(page).nth(0).locator('[data-tt-text]')).toHaveText(/first job/i);
    await expect(items(page).nth(0).locator('[data-tt-why]')).toHaveText(/^mentions “/);
    await expect(page.locator('[data-tt-theme-note]')).toBeVisible();
  });

  test('a theme with no match still fills the list, and says so', async ({ page }) => {
    await page.route('**/tabletopics/api/match', (route) => route.fulfill({ status: 502, json: { error: 'No usable answer' } }));
    await page.goto(HOME);
    await search(page, 'zombies');
    await expect(items(page)).toHaveCount(8);
    await expect(page.locator('[data-tt-theme-note]')).toHaveText('No close matches for “zombies”. Here are versatile questions you can tie to the theme.');
    await expect(items(page).locator('[data-tt-why]')).toHaveText(Array(8).fill('General pick'));
  });

  test('a shared link with ?theme= runs the search on load, shared questions first', async ({ page }) => {
    const calls = await mockMatch(page, [{ id: FIRST_JOB.id, why: 'your first job' }]);
    await page.goto(`${HOME}?theme=first%20jobs&q=${NEW_JOB.id}`);
    await expect(page.getByLabel('Theme of the day')).toHaveValue('first jobs');
    await expect(items(page)).toHaveCount(8);
    await expect(items(page).nth(0)).toHaveAttribute('data-tt-id', NEW_JOB.id);
    await expect(items(page).nth(1)).toHaveAttribute('data-tt-id', FIRST_JOB.id);
    expect(calls).toEqual([{ theme: 'first jobs' }]);
  });

  test('clear theme and the category chips go back to browsing', async ({ page }) => {
    await mockMatch(page, [{ id: FIRST_JOB.id, why: 'your first job' }]);
    await page.goto(HOME);
    await search(page, 'first jobs');
    await expect(items(page)).toHaveCount(8);

    await page.getByRole('button', { name: 'Clear theme' }).click();
    await expect(items(page)).toHaveCount(3);
    await expect(page.locator('[data-tt-kicker]')).toHaveText('Your set of 3');
    await expect(page.getByRole('button', { name: 'New set' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Clear theme' })).toBeHidden();
    await expect(page).not.toHaveURL(/theme=/);

    await search(page, 'first jobs');
    await expect(items(page)).toHaveCount(8);
    await page.getByRole('button', { name: 'Leadership', exact: true }).click();
    await expect(items(page)).toHaveCount(3);
    await expect(page.getByLabel('Theme of the day')).toHaveValue('');
    for (const href of await items(page).locator('[data-tt-category-link]').evaluateAll((els) => els.map((e) => e.getAttribute('href')))) {
      expect(href).toBe('/tabletopics/topics/leadership/');
    }
  });

  test('asks for a longer theme instead of searching on one letter', async ({ page }) => {
    const calls = await mockMatch(page, []);
    await page.goto(HOME);
    await page.getByLabel('Theme of the day').fill('a');
    await page.getByRole('button', { name: 'Find questions' }).click();
    // The input's minlength stops the submit natively; nothing is sent either way.
    await expect(items(page)).toHaveCount(3);
    expect(calls).toEqual([]);
  });
});
