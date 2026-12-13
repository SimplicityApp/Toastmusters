import { test, expect } from '@playwright/test';

// Bulk edit roles (#241) in the web app's Edit Timing Rules: the same dialog
// as the Zoom app, over the web app's own copy of the rules editor. The
// dialog's steps are covered in e2e/zoom.roles-bulk-edit.spec.js; here it is
// the web app's wiring: its editor and Save, its own session (a cookie, no
// bearer) and its own way to the upgrade (the account page, in a new tab).

// What the box opens with when nothing is saved (AC-2). Custom's grace (15 s)
// is not the default a role of that name would get (30 s), so its line writes it.
const DEFAULT_PREFILL = [
  'Short Roles: 0:30 / 0:45 / 1:00',
  'Table Topics Speech: 1:00 / 1:30 / 2:00',
  'Table Topics Evaluation: 0:30 / 0:45 / 1:00',
  'Standard Speech: 5:00 / 6:00 / 7:00',
  'Ice Breaker: 4:00 / 5:00 / 6:00',
  'Speech Evaluation: 2:00 / 2:30 / 3:00',
  'General Evaluation: 3:00 / 4:00 / 5:00',
  'Custom: 0:30 / 0:45 / 1:00 + 0:15',
  '',
].join('\n');

const MEETING_GUIDE = [
  'Our meeting roles',
  'The Ah Counter speaks for 1 to 2 minutes at the end.',
  'Our Grammarian introduces the word of the day.',
  'Prepared speeches run 4 to 6 minutes.',
].join('\n');

const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };
const FREE = { plan: 'free', entitled: false };
const AI_RELEASED = { pro: true, roles_ai: true };
const AI_ROLES = [
  { name: 'Ah Counter', green: 60, yellow: 90, red: 120 },
  { name: 'Grammarian', green: null, yellow: null, red: null },
  { name: 'Standard Speech', green: 240, yellow: 300, red: 360 },
];

/**
 * GET /api/me as the Worker answers it (signed out when there is no
 * entitlement), a stub for the roles reader, and a 404 for any other API call.
 * Returns what the page sent to the reader.
 */
async function stubApi(page, { entitlement = null, flags = AI_RELEASED } = {}) {
  const calls = [];
  await page.route('**/api/**', (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith('/api/')) return route.fallback();
    if (pathname === '/api/me') {
      return entitlement
        ? route.fulfill({ json: { uid: 'e2e-roles', entitlement, flags } })
        : route.fulfill({ status: 401, json: { uid: null, flags } });
    }
    if (pathname === '/api/roles/import') {
      calls.push({ headers: request.headers(), body: request.postData() });
      return route.fulfill({ json: { via: 'ai', roles: AI_ROLES, provider: 'workers-ai', model: 'e2e', ms: 5 } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  return calls;
}

async function openRules(page) {
  await page.goto('/timer/app');
  await page.getByRole('link', { name: 'Edit timing rules' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Timing Rules' })).toBeVisible();
}

async function openBulkEdit(page) {
  await page.getByRole('button', { name: 'Bulk edit roles' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bulk edit roles' });
  await expect(dialog).toBeVisible();
  return dialog;
}

const box = (dialog) => dialog.getByRole('textbox', { name: 'Roles as text' });
const review = (dialog) => dialog.getByTestId('roles-bulk-review');
const stored = (page, key) => page.evaluate((name) => JSON.parse(localStorage.getItem(name)), key);
const STORED_KEYS = ['toastmaster_role_rules', 'toastmaster_role_order', 'toastmaster_hidden_builtin_roles'];

test('Bulk edit roles sits beside Add role, opens on the roles the editor lists, and the same text back changes nothing (AC-1, AC-2, AC-3)', async ({ page }) => {
  const calls = await stubApi(page, { flags: { pro: false, roles_ai: false } });
  await openRules(page);
  const before = await Promise.all(STORED_KEYS.map((key) => stored(page, key)));

  const [add, bulk] = await Promise.all([
    page.getByRole('button', { name: 'Add role', exact: true }).boundingBox(),
    page.getByRole('button', { name: 'Bulk edit roles' }).boundingBox(),
  ]);
  expect(Math.abs(add.y + add.height / 2 - (bulk.y + bulk.height / 2))).toBeLessThanOrEqual(2);
  expect(bulk.x).toBeGreaterThan(add.x);

  const dialog = await openBulkEdit(page);
  await expect(box(dialog)).toHaveValue(DEFAULT_PREFILL);
  await expect(dialog.getByRole('status')).toHaveText('8 roles in the format.');

  await dialog.getByRole('button', { name: 'Review changes' }).click();
  await expect(review(dialog).getByTestId('roles-bulk-summary')).toHaveText('No changes');
  await review(dialog).getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Timing Rules' })).toBeHidden();
  expect(await Promise.all(STORED_KEYS.map((key) => stored(page, key)))).toEqual(before);
  expect(calls).toHaveLength(0);
});

test('with AI not released, a simple-format edit is read in the browser, applied as unsaved rows and stored only by Save (AC-4, AC-7, AC-14, AC-17)', async ({ page }) => {
  const calls = await stubApi(page, { entitlement: PRO, flags: { pro: true, roles_ai: false } });
  await openRules(page);
  const dialog = await openBulkEdit(page);
  await expect(dialog.getByRole('button', { name: /Upload a photo or file|Read with AI|Read it with AI/ })).toHaveCount(0);

  // One time changed, one role added with a range, one role left out.
  await box(dialog).fill(
    `${DEFAULT_PREFILL.replace('Standard Speech: 5:00', 'Standard Speech: 4:30').replace('Ice Breaker: 4:00 / 5:00 / 6:00\n', '')}Ah Counter: 1-2 min\n`
  );
  await expect(dialog.getByRole('status')).toHaveText('8 roles in the format.');
  await dialog.getByRole('button', { name: 'Review changes' }).click();

  const found = review(dialog);
  await expect(found.getByTestId('roles-bulk-summary')).toHaveText('1 added · 1 changed · 1 removed · 6 unchanged');
  await expect(found.getByRole('list', { name: 'Added' })).toContainText('1:00 / 1:30 / 2:00 · grace 0:30');
  await expect(found.getByRole('list', { name: 'Changed' })).toContainText('5:00 / 6:00 / 7:00 → 4:30 / 6:00 / 7:00');
  await expect(found.getByRole('checkbox', { name: 'Remove Ice Breaker' })).not.toBeChecked();
  await found.getByRole('checkbox', { name: 'Remove Ice Breaker' }).check();
  await found.getByRole('button', { name: 'Apply 3 changes' }).click();
  await expect(dialog).toHaveCount(0);

  // In the editor's draft, as if done by hand; nothing stored yet.
  await expect(page.getByPlaceholder('Role name')).toHaveValue('Ah Counter');
  await expect(page.getByRole('heading', { name: 'Ice Breaker', exact: true })).toHaveCount(0);
  expect((await stored(page, 'toastmaster_role_rules')) ?? {}).not.toHaveProperty('Ah Counter');
  expect(await stored(page, 'toastmaster_hidden_builtin_roles')).toBeNull();

  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Timing Rules' })).toBeHidden();
  const rules = await stored(page, 'toastmaster_role_rules');
  expect(rules['Ah Counter']).toMatchObject({ green: 60, yellow: 90, red: 120 });
  expect(rules['Standard Speech']).toMatchObject({ green: 270, yellow: 360, red: 420 });
  expect(await stored(page, 'toastmaster_hidden_builtin_roles')).toEqual(['Ice Breaker']);
  expect(calls).toHaveLength(0);
});

test('Pro: AI reads a meeting guide on the cookie session, and its roles go to the review (AC-8, AC-9)', async ({ page }) => {
  const calls = await stubApi(page, { entitlement: PRO });
  await openRules(page);
  const dialog = await openBulkEdit(page);
  await box(dialog).fill(MEETING_GUIDE);

  await dialog.getByRole('button', { name: 'Read with AI' }).click();

  const found = review(dialog);
  await expect(found.getByTestId('roles-bulk-summary')).toHaveText('2 added · 1 changed · 7 unchanged');
  await expect(found.locator('[data-check-times="true"]')).toContainText('Grammarian');
  await expect(found.getByRole('list', { name: 'Removed' })).toHaveCount(0);
  // The web session is a cookie: no bearer goes with the read.
  expect(calls).toHaveLength(1);
  expect(calls[0].headers.authorization).toBeUndefined();
  const sent = JSON.parse(calls[0].body);
  expect(sent.text).toBe(MEETING_GUIDE);
  expect(sent.roles).toContain('Standard Speech');
  expect(sent.roles).not.toContain('Custom');

  await found.getByRole('button', { name: 'Apply 3 changes' }).click();
  await expect(page.getByPlaceholder('Role name')).toHaveCount(2);
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Timing Rules' })).toBeHidden();
  const rules = await stored(page, 'toastmaster_role_rules');
  expect(rules['Ah Counter']).toMatchObject({ green: 60, yellow: 90, red: 120 });
  expect(rules.Grammarian).toMatchObject({ green: 30, yellow: 45, red: 60 });
  expect(rules['Standard Speech']).toMatchObject({ green: 240, yellow: 300, red: 360 });
});

test('free plan: the locked AI controls open the account page in a new tab and leave the dialog as it was (AC-16)', async ({ page }) => {
  const calls = await stubApi(page, { entitlement: FREE });
  await openRules(page);
  const dialog = await openBulkEdit(page);
  await box(dialog).fill(MEETING_GUIDE);

  await expect(dialog.getByRole('button', { name: 'Read with AI' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Review changes' })).toBeDisabled();
  await expect(dialog.getByTestId('roles-bulk-unrecognised')).toContainText('With Pro, AI reads a meeting guide, agenda or timing card.');

  for (const control of [
    dialog.getByRole('button', { name: 'See Pro' }),
    dialog.getByRole('button', { name: 'Upload a photo or file (Pro)' }),
  ]) {
    const popupPromise = page.waitForEvent('popup');
    await control.click();
    const popup = await popupPromise;
    await expect(popup).toHaveURL(/\/account$/);
    await popup.close();
    // Going to /account in this tab would have unmounted the editor and its draft.
    await expect(page).toHaveURL(/\/timer\/app$/);
    await expect(box(dialog)).toHaveValue(MEETING_GUIDE);
  }
  expect(calls).toHaveLength(0);
});
