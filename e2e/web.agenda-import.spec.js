import { test, expect } from '@playwright/test';

// Agenda import (#111) in the web app: the same one paste box as the Zoom app,
// and for a signed-in Pro account the AI read. The dialog's steps are covered
// in e2e/zoom.agenda-import.spec.js; here it is the web app's wiring: its own
// session (a cookie, no bearer) and its own way to the upgrade.

const UNKNOWN_FORMAT = [
  '6:30 PM  Call to order, Sergeant at Arms: Mike',
  '6:40 PM  Speech 1: "My Journey" by John Smith, 5 to 7 minutes',
  '6:50 PM  Evaluation of speech 1 by Mary Jones',
].join('\n');

const AI_ITEMS = [
  { name: 'John Smith', role: 'Standard Speech', roleText: 'Speech 1' },
  { name: 'Mary Jones', role: null, roleText: 'Evaluation' },
];

/** A signed-in account as GET /api/me answers it, and a stub for the reader. */
async function signedIn(page, entitlement, calls = []) {
  await page.route('**/api/**', (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === '/api/me') {
      return route.fulfill({ json: { uid: 'e2e-agenda', entitlement, flags: { pro: true, agenda_ai: true } } });
    }
    if (pathname === '/api/agenda/import') {
      calls.push({ headers: request.headers(), body: request.postData() });
      return route.fulfill({ json: { items: AI_ITEMS, via: 'ai', provider: 'workers-ai' } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  return calls;
}

async function openImport(page) {
  await page.goto('/timer/app');
  await page.getByRole('button', { name: /AGENDA/i }).click();
  await page.getByRole('button', { name: /Import Text/i }).click();
  return page.getByRole('dialog', { name: 'Import Speakers' });
}

test('one box reads a table of roles and names, with no format to pick', async ({ page }) => {
  const dialog = await openImport(page);
  await expect(dialog.getByRole('textbox')).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: 'Simple Format' })).toHaveCount(0);

  // A role is matched by its own name, in any spelling: "ICE-BREAKER" is the default Ice Breaker,
  // "1st Evaluator" is no role of this user's, and the Timer's row is left out.
  await dialog.getByRole('textbox', { name: 'Agenda text' }).fill('Timer\tRachel Adams\nICE-BREAKER\tSarah Chen\n1st Evaluator\tEmily Brown\nstandardspeech\tPriya Sharma');
  await expect(dialog.getByRole('status')).toHaveText(
    'Found 3 speakers. 1 needs a role: you pick it after import. 1 left out: the timer does not time that role.'
  );
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();

  await expect(page.getByText('Imported 3 speaker(s). 1 needs a role')).toBeVisible();
  await expect(page.getByText('(1st Evaluator) is not one of your roles')).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_agenda')));
  expect(saved.map((item) => [item.name, item.role, Boolean(item.rules)])).toEqual([
    ['Sarah Chen', 'Ice Breaker', true],
    ['Emily Brown', '1st Evaluator', false],
    ['Priya Sharma', 'Standard Speech', true],
  ]);
});

test('one box reads a role set off by a dash, a colon or a bar', async ({ page }) => {
  const dialog = await openImport(page);
  await dialog.getByRole('textbox', { name: 'Agenda text' }).fill('Ana - Ice Breaker\nStandard Speech: Ben\nCy | Speech Evaluation\nDee');
  await expect(dialog.getByRole('status')).toHaveText('Found 4 speakers. 1 needs a role: you pick it after import.');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_agenda')));
  expect(saved.map((item) => [item.name, item.role])).toEqual([
    ['Ana', 'Ice Breaker'],
    ['Ben', 'Standard Speech'],
    ['Cy', 'Speech Evaluation'],
    ['Dee', ''],
  ]);
});

test("a table of roles lands on the user's own roles of those names, and asks for the rows it has no role for", async ({ page }) => {
  // A club that removed every built-in role and made two of its own.
  await page.addInitScript(() => {
    const oneMinute = { green: 30, yellow: 45, red: 60, graceAfterRed: 15 };
    localStorage.setItem(
      'toastmaster_hidden_builtin_roles',
      JSON.stringify(['Short Roles', 'Table Topics Speech', 'Table Topics Evaluation', 'Standard Speech', 'Ice Breaker', 'Speech Evaluation', 'General Evaluation', 'Custom'])
    );
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Grammarian: oneMinute, 'Joke Master': oneMinute }));
    localStorage.setItem('toastmaster_role_order', JSON.stringify(['Grammarian', 'Joke Master']));
  });
  const dialog = await openImport(page);

  await dialog
    .getByRole('textbox', { name: 'Agenda text' })
    .fill('1st Speaker\tSarah Chen\nGrammarian\tPriya Sharma\nGeneral Evaluator\tMichael Lee\nJoke Master\tSam Lee');
  await expect(dialog.getByRole('status')).toHaveText('Found 4 speakers. 2 need a role: you pick it after import.');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();

  await expect(page.getByText('Imported 4 speaker(s). 2 need a role')).toBeVisible();
  await expect(page.getByText('(1st Speaker) is not one of your roles')).toBeVisible();
  await expect(page.getByText('(General Evaluator) is not one of your roles')).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_agenda')));
  expect(saved.map((item) => [item.name, item.role, Boolean(item.rules)])).toEqual([
    ['Sarah Chen', '1st Speaker', false],
    ['Priya Sharma', 'Grammarian', true],
    ['Michael Lee', 'General Evaluator', false],
    ['Sam Lee', 'Joke Master', true],
  ]);
});

test('a format it does not know adds nothing, and each line can still be added', async ({ page }) => {
  const dialog = await openImport(page);
  await dialog.getByRole('textbox', { name: 'Agenda text' }).fill(UNKNOWN_FORMAT);

  await expect(dialog.getByRole('status')).toHaveText("We don't recognise this format.");
  await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: /Upload a photo or file/ })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Add all 3 lines as they are' }).click();
  await expect(page.getByText('Imported 3 speaker(s). 3 need a role')).toBeVisible();
});

test('Pro: AI reads a text the reader cannot, on the cookie session', async ({ page }) => {
  const calls = await signedIn(page, { plan: 'pro', status: 'active', entitled: true, source: 'subscription' });
  const dialog = await openImport(page);
  await dialog.getByRole('textbox', { name: 'Agenda text' }).fill(UNKNOWN_FORMAT);

  await dialog.getByRole('button', { name: 'Read with AI' }).click();
  await expect(dialog.getByRole('list', { name: 'Speakers found' }).getByRole('listitem')).toHaveCount(2);
  // The web session is a cookie: no bearer goes with the read.
  expect(calls[0].headers.authorization).toBeUndefined();
  expect(JSON.parse(calls[0].body).text).toBe(UNKNOWN_FORMAT);
  // The web app sends each role's times with the role list, as the Zoom app does.
  expect(JSON.parse(calls[0].body).roleTimes['Standard Speech']).toEqual([300, 360, 420]);

  await dialog.getByRole('button', { name: 'Add 2 speakers' }).click();
  await expect(page.getByText('Imported 2 speaker(s). 1 needs a role')).toBeVisible();
  await expect(page.locator('[data-needs-role]')).toHaveCount(1);
});

test('free plan: the locked upload opens the account page in a new tab and leaves the timer where it was', async ({ page }) => {
  await signedIn(page, { plan: 'free', entitled: false });
  const dialog = await openImport(page);
  await dialog.getByRole('textbox', { name: 'Agenda text' }).fill(UNKNOWN_FORMAT);

  const popupPromise = page.waitForEvent('popup');
  await dialog.getByRole('button', { name: 'Upload a photo or file (Pro)' }).click();
  const popup = await popupPromise;

  await expect(popup).toHaveURL(/\/account$/);
  // Going to /account in this tab would have unmounted the timer and the dialog.
  await expect(page).toHaveURL(/\/timer\/app$/);
  await expect(dialog.getByRole('textbox', { name: 'Agenda text' })).toHaveValue(UNKNOWN_FORMAT);
});
