import { test, expect } from '@playwright/test';

// Create these roles (#241) in the web app: the same panel as the Zoom app
// (e2e/zoom.create-roles.spec.js has its steps), on the web app's own Agenda
// tab, its own modal and its own copy of the agenda logic. Signed out: no AI,
// no Worker.

const AGENDA = ['Sarah Chen (Standard Speech)', 'Priya Sharma (Grammarian, 2-3 min)', 'Jordan Blake (Ah Counter)'].join('\n');

const savedAgenda = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_agenda')));

test('creates roles from the import and from the banner, and gives the rows those roles', async ({ page }) => {
  const reads = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/agenda/import')) reads.push(request.url());
  });
  await page.goto('/timer/app');
  await page.getByRole('button', { name: /AGENDA/i }).click();
  await page.getByRole('button', { name: /Import Text/i }).click();
  await page.getByRole('textbox', { name: 'Agenda text' }).fill(AGENDA);

  await page.getByRole('button', { name: 'Create these roles (2)' }).click();
  const create = page.getByRole('dialog', { name: 'Create roles' });
  await expect(create.getByRole('textbox', { name: 'Yellow for Grammarian' })).toHaveValue('2:30');
  // Wide enough here that a role's times sit on its name's line.
  const name = await create.getByRole('textbox', { name: 'Name for Grammarian' }).boundingBox();
  const red = await create.getByRole('textbox', { name: 'Red for Grammarian' }).boundingBox();
  expect(Math.abs(name.y - red.y)).toBeLessThan(4);
  await create.getByRole('checkbox', { name: 'Create Grammarian' }).check();
  await create.getByRole('button', { name: 'Create 1 role' }).click();
  await expect(page.getByText('Created Grammarian')).toBeVisible();

  const dialog = page.getByRole('dialog', { name: 'Import Speakers' });
  await expect(dialog.getByRole('status')).toHaveText('Found 3 speakers. 1 needs a role: you pick it after import.');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();

  await expect(page.getByText('1 row needs a role')).toBeVisible();
  await page.getByRole('button', { name: 'Create this role' }).click();
  await page.getByRole('checkbox', { name: 'Create Ah Counter' }).check();
  await page.getByRole('button', { name: 'Create 1 role' }).click();
  await expect(page.getByText('Created Ah Counter')).toBeVisible();

  expect((await savedAgenda(page)).map((item) => [item.name, item.role, item.rules?.green])).toEqual([
    ['Sarah Chen', 'Standard Speech', 300],
    ['Priya Sharma', 'Grammarian', 120],
    ['Jordan Blake', 'Ah Counter', 30],
  ]);
  await expect(page.getByText(/rows? needs? a role/)).toHaveCount(0);
  expect(reads).toEqual([]);
});
