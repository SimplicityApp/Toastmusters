import { test, expect } from '@playwright/test';
import { skipProTour } from './support/proTour.js';
import { chooseNewLook } from './support/newLook.js';

// Create these roles (#241, AC-21 to AC-26) in a plain browser, today's panel
// and the new look: an imported agenda that names roles the user does not
// have offers to create them, first in the import and then in the Agenda
// tab's "rows need a role" banner. Every role starts unticked; creating them
// matches the rows to them. Nothing here needs the AI or the Worker. The real
// Zoom client is e2e/zoom-client/agenda-import.md (IM-16 to IM-19), and new-look NL-32.

test.beforeEach(async ({ page }) => {
  await skipProTour(page);
});

const AGENDA = [
  'Sarah Chen (Standard Speech)',
  'Priya Sharma (Grammarian, 2-3 min)',
  'Jordan Blake (Ah Counter, 1-2 min)',
  'Li Wei (Word of the Day)',
  'Ana Costa (Ah Counter)',
].join('\n');

const FREE = { plan: 'free', entitled: false };
const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };

/** The session, and every request the page makes to the Worker's agenda reader. */
async function session(page, { entitlement = FREE, flags = { pro: true, agenda_ai: true, new_look: false } } = {}) {
  if (flags.new_look) await chooseNewLook(page);
  await page.route('**/api/zoom/session', (route) =>
    route.fulfill({ json: { identified: true, uid: 'e2e-create-roles', entitlement, flags } })
  );
  const reads = [];
  await page.route('**/api/agenda/import', (route) => {
    reads.push(route.request().url());
    return route.fulfill({
      json: {
        via: 'ai',
        provider: 'workers-ai',
        items: [
          { name: 'Sarah Chen', role: 'Standard Speech', roleText: 'Speech 1' },
          { name: 'Priya Sharma', role: null, roleText: 'Grammarian', slotLength: { min: 120, max: 180 } },
          { name: 'Jordan Blake', role: null, roleText: 'Ah Counter' },
        ],
      },
    });
  });
  return reads;
}

const box = (page) => page.getByRole('textbox', { name: 'Agenda text' });
const panel = (page) => page.getByTestId('create-roles-panel');
const savedAgenda = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_agenda')));
const savedRules = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_role_rules') || '{}'));

async function openImport(page) {
  await page.goto('/zoom/');
  await page.getByRole('button', { name: /AGENDA/i }).click();
  await page.getByRole('button', { name: /Import Text/i }).click();
}

test('free plan: the import offers the roles the agenda names, each unticked, with the agenda\'s times (AC-21 to AC-23, AC-26)', async ({ page }) => {
  const reads = await session(page);
  await openImport(page);
  await box(page).fill(AGENDA);

  const dialog = page.getByRole('dialog', { name: 'Import Speakers' });
  await expect(dialog.getByRole('status')).toHaveText('Found 5 speakers. 4 need a role: you pick it after import.');
  // Three role names among four rows: Ah Counter twice is one role.
  await expect(dialog.getByTestId('create-roles-offer')).toHaveText(/3 roles aren't in your list: Grammarian, Ah Counter, Word of the Day\./);
  await dialog.getByRole('button', { name: 'Create these roles (3)' }).click();

  const create = page.getByRole('dialog', { name: 'Create roles' });
  await expect(create.getByText('0 of 3 ticked')).toBeVisible();
  for (const checkbox of await create.getByRole('checkbox').all()) await expect(checkbox).not.toBeChecked();
  await expect(create.getByRole('textbox', { name: 'Green for Grammarian' })).toHaveValue('2:00');
  await expect(create.getByRole('textbox', { name: 'Red for Grammarian' })).toHaveValue('3:00');
  await expect(create.getByText('From the agenda: 2–3 min')).toBeVisible();
  await expect(create.getByText('From the agenda: 1–2 min')).toBeVisible();
  await expect(create.getByText('2 rows')).toBeVisible();
  await expect(create.getByText('Check the times: the agenda gives no length')).toBeVisible();
  await expect(create.getByRole('textbox', { name: 'Green for Word of the Day' })).toHaveValue('0:30');
  await expect(create.getByRole('button', { name: 'Create roles' })).toBeDisabled();

  await create.getByRole('button', { name: 'Select all' }).click();
  await expect(create.getByRole('button', { name: 'Create 3 roles' })).toBeEnabled();
  await create.getByRole('button', { name: 'Clear all' }).click();
  await expect(create.getByRole('button', { name: 'Create roles' })).toBeDisabled();
  // No AI, no Worker: the names come from the paste.
  expect(reads).toEqual([]);
});

test('Create stays off while a ticked role fails Save\'s checks, and Back leaves everything as it was (AC-23, AC-24)', async ({ page }) => {
  await session(page);
  await openImport(page);
  await box(page).fill(AGENDA);
  await page.getByRole('button', { name: 'Create these roles (3)' }).click();
  const create = page.getByRole('dialog', { name: 'Create roles' });

  await create.getByRole('checkbox', { name: 'Create Grammarian' }).check();
  await create.getByRole('textbox', { name: 'Name for Grammarian' }).fill('Standard Speech');
  await expect(create.getByText('You already have a role with this name.')).toBeVisible();
  await expect(create.getByRole('button', { name: 'Create 1 role' })).toBeDisabled();
  await create.getByRole('textbox', { name: 'Name for Grammarian' }).fill('Grammarian');
  await create.getByRole('textbox', { name: 'Yellow for Grammarian' }).fill('1:00');
  await expect(create.getByText('Yellow must be after green.')).toBeVisible();
  await expect(create.getByRole('button', { name: 'Create 1 role' })).toBeDisabled();

  await create.getByRole('button', { name: 'Back' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import Speakers' });
  await expect(box(page)).toHaveValue(AGENDA);
  await expect(dialog.getByRole('status')).toHaveText('Found 5 speakers. 4 need a role: you pick it after import.');
  expect(await savedRules(page)).not.toHaveProperty('Grammarian');
  expect(await savedAgenda(page)).toBeNull();
});

test('created roles are matched to their rows before the import adds anything (AC-25)', async ({ page }) => {
  await session(page);
  await openImport(page);
  await box(page).fill(AGENDA);
  await page.getByRole('button', { name: 'Create these roles (3)' }).click();
  const create = page.getByRole('dialog', { name: 'Create roles' });
  await create.getByRole('checkbox', { name: 'Create Grammarian' }).check();
  await create.getByRole('checkbox', { name: 'Create Ah Counter' }).check();
  await create.getByRole('button', { name: 'Create 2 roles' }).click();

  await expect(page.getByText('Created 2 roles: Grammarian, Ah Counter')).toBeVisible();
  expect(await savedRules(page)).toMatchObject({ Grammarian: { green: 120, yellow: 150, red: 180 }, 'Ah Counter': { green: 60, yellow: 90, red: 120 } });
  expect(await savedAgenda(page)).toBeNull();

  const dialog = page.getByRole('dialog', { name: 'Import Speakers' });
  await expect(dialog.getByRole('status')).toHaveText('Found 5 speakers. 1 needs a role: you pick it after import.');
  await expect(dialog.getByRole('button', { name: 'Create this role' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();

  expect((await savedAgenda(page)).map((item) => [item.name, item.role, item.rules?.green ?? null])).toEqual([
    ['Sarah Chen', 'Standard Speech', 300],
    ['Priya Sharma', 'Grammarian', 120],
    ['Jordan Blake', 'Ah Counter', 60],
    ['Li Wei', 'Word of the Day', null],
    ['Ana Costa', 'Ah Counter', 60],
  ]);
  await expect(page.locator('[data-needs-role]')).toHaveCount(1);
  // The role list offers them like any other.
  await expect(page.getByRole('combobox', { name: 'Pick a role for Li Wei' }).locator('option', { hasText: 'Grammarian' })).toHaveCount(1);
});

test('the "rows need a role" banner offers the same, for an agenda already imported', async ({ page }) => {
  await session(page);
  await openImport(page);
  await box(page).fill(AGENDA);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText('4 rows need a role')).toBeVisible();

  await page.getByRole('button', { name: 'Create these roles (3)' }).click();
  const create = page.getByRole('dialog', { name: 'Create roles' });
  await expect(create.getByText('From the agenda: 2–3 min')).toBeVisible();
  await create.getByRole('checkbox', { name: 'Create Ah Counter' }).check();
  await create.getByRole('textbox', { name: 'Name for Ah Counter' }).fill('Ah-Counter Report');
  await create.getByRole('button', { name: 'Create 1 role' }).click();

  await expect(page.getByText('Created Ah-Counter Report')).toBeVisible();
  await expect(page.getByText('2 rows need a role')).toBeVisible();
  const rows = await savedAgenda(page);
  expect(rows.filter((item) => item.role === 'Ah-Counter Report').map((item) => item.name)).toEqual(['Jordan Blake', 'Ana Costa']);
  expect(rows[2].rules).toMatchObject({ green: 60, yellow: 90, red: 120 });
});

test('new look, Pro: the AI review offers the roles it read, and the rows take them (AC-21, AC-25)', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  const reads = await session(page, { entitlement: PRO, flags: { pro: true, agenda_ai: true, new_look: true } });
  await page.goto('/zoom/');
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /Agenda/ }).click();
  await page.getByRole('button', { name: 'Paste your agenda' }).click();
  await box(page).fill('7:05 Speech by Sarah Chen');
  await page.getByRole('button', { name: 'Read with AI' }).click();

  const sheet = page.getByRole('dialog', { name: 'Paste agenda' });
  await expect(sheet.getByTestId('agenda-import-review')).toBeVisible();
  await expect(sheet.getByTestId('create-roles-offer')).toHaveText(/2 roles aren't in your list: Grammarian, Ah Counter\./);
  await sheet.getByRole('button', { name: 'Create these roles (2)' }).click();

  const create = page.getByRole('dialog', { name: 'Create roles' });
  await expect(create.getByRole('textbox', { name: 'Green for Grammarian' })).toHaveValue('2:00');
  await create.getByRole('checkbox', { name: 'Create Grammarian' }).check();
  await create.getByRole('button', { name: 'Create 1 role' }).click();
  await expect(page.getByText('Created Grammarian')).toBeVisible();

  const review = page.getByTestId('agenda-import-review');
  await expect(review.getByText('Ah Counter: you pick the role after adding')).toBeVisible();
  await expect(review.getByText('Grammarian: you pick the role after adding')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add 3 speakers' }).click();
  expect((await savedAgenda(page)).map((item) => item.role)).toEqual(['Standard Speech', 'Grammarian', 'Ah Counter']);
  // One read, for the review; creating asked the Worker nothing.
  expect(reads).toHaveLength(1);
});

for (const width of [360, 400]) {
  test(`the Create roles panel fits a ${width}px panel`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    await session(page);
    await openImport(page);
    await box(page).fill(AGENDA);
    await page.getByRole('button', { name: 'Create these roles (3)' }).click();
    const create = page.getByRole('dialog', { name: 'Create roles' });
    const viewport = await page.evaluate(() => document.documentElement.clientWidth);
    for (const control of [
      create.getByRole('textbox', { name: 'Red for Word of the Day' }),
      create.getByRole('textbox', { name: 'Name for Word of the Day' }),
      create.getByRole('button', { name: 'Back' }),
      create.getByRole('button', { name: 'Select all' }),
    ]) {
      const rect = await control.boundingBox();
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(viewport + 0.5);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}
