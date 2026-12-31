import { expect, test } from '@playwright/test';
import { addContact, getClub, mergeClubs, upsertClub } from '../scripts/lib/outreach/ledger.mjs';
import { listen, pageServer } from '../scripts/lib/outreach/page.mjs';
import { coldClub, NOW, referenceClub, testLedger } from '../scripts/lib/outreach/test-ledger.mjs';

// The owner's page for prospect clubs (`npm run outreach -- page`, docs/OUTREACH.md). It has its
// own small server, started here on a ledger in memory with made-up clubs.

let db;
let server;
let ids;

test.beforeEach(async ({ page }) => {
  db = testLedger();
  ids = {
    reference: referenceClub(db),
    near: coldClub(db, 'Riverbend Speakers', { club_number: '900015' }),
    next: coldClub(db, 'Lakeside Orators', { district: '61', division: 'B', area: '2' }),
    far: coldClub(db, 'Southern Star', { city: 'Perth', country: 'AU', district: '17', division: 'A', area: '1', verified_on: null }, { basis: null }),
  };
  server = pageServer(db, { clock: () => NOW });
  await page.goto(await listen(server, 0));
  await expect(page.getByText('4 clubs, kept on this computer only.')).toBeVisible();
});
test.afterEach(() => {
  server.close();
  server.closeAllConnections();
});

const rows = (page) => page.locator('#clubs tr td:first-child a');
const list = (page, name) => page.getByRole('navigation', { name: 'Lists' }).getByRole('button', { name });
const panel = (page) => page.getByRole('complementary', { name: 'The chosen club' });

test('lists the clubs to approach, closest to a club with the timer first', async ({ page }) => {
  await expect(rows(page)).toHaveText(['Riverbend Speakers', 'Lakeside Orators', 'Southern Star']);
  await expect(page.locator('#clubs tr').first()).toContainText('Harbour Lights Toastmasters');
  await expect(list(page, 'To approach')).toHaveText('To approach3');

  await list(page, 'Have the timer').click();
  await expect(rows(page)).toHaveText(['Harbour Lights Toastmasters']);
  await list(page, 'All').click();
  await expect(rows(page)).toHaveCount(4);
});

test('narrows the list by words, neighbour, country and what nobody has looked at', async ({ page }) => {
  await page.getByLabel('Search').fill('900015');
  await expect(rows(page)).toHaveText(['Riverbend Speakers']);
  await page.getByLabel('Search').fill('perth star');
  await expect(rows(page)).toHaveText(['Southern Star']);
  await page.getByLabel('Search').fill('nowhere');
  await expect(page.getByText('No club here with these filters.')).toBeVisible();
  await page.getByLabel('Search').fill('');

  await page.getByLabel('Near').selectOption({ label: 'Harbour Lights Toastmasters (2)' });
  await expect(rows(page)).toHaveText(['Riverbend Speakers', 'Lakeside Orators']);
  await page.getByLabel('Near').selectOption('');
  await page.getByLabel('Country').selectOption({ label: 'Australia (1)' });
  await expect(rows(page)).toHaveText(['Southern Star']);
  await page.getByLabel('Country').selectOption('');
  await page.getByLabel('Not looked at yet').check();
  await expect(rows(page)).toHaveText(['Southern Star']);
});

test('records a visit and sets a day to follow up', async ({ page }) => {
  await page.getByRole('link', { name: 'Riverbend Speakers' }).click();
  await expect(panel(page).getByRole('heading', { name: 'Riverbend Speakers' })).toBeFocused();
  await expect(panel(page)).toContainText('Near Harbour Lights Toastmasters: same area');

  await panel(page).getByLabel('In a few words').fill('Sat in as a guest');
  await panel(page).getByRole('button', { name: 'Record' }).click();
  await expect(page.getByRole('status')).toHaveText('Recorded.');
  await expect(panel(page)).toContainText('Sat in as a guest');
  await expect(panel(page).getByLabel('In a few words')).toHaveValue('');
  await expect(list(page, 'In touch')).toHaveText('In touch1');

  await panel(page).getByLabel('Follow up on').fill('2026-12-22');
  await panel(page).getByRole('button', { name: 'Save' }).first().click();
  await expect(list(page, 'Follow up')).toHaveText('Follow up1');
  await list(page, 'Follow up').click();
  await expect(rows(page)).toHaveText(['Riverbend Speakers']);
  expect(getClub(db, ids.near)).toMatchObject({ status: 'contacted', follow_up_on: '2026-12-22' });
});

test('writes "I looked at it today" to what happened, with the old and the new date', async ({ page }) => {
  await page.goto(`${page.url()}#${ids.near}`);
  await panel(page).getByRole('button', { name: 'I looked at it today' }).click();
  await expect(panel(page).getByText('Last looked at on 2026-12-22.')).toBeVisible();
  await expect(panel(page).getByRole('heading', { name: 'What happened' })).toBeVisible();
  await expect(panel(page)).toContainText('changed on the outreach page: last looked at 2026-12-17 -> 2026-12-22');
});

test('keeps what was typed for one club while another is looked at', async ({ page }) => {
  await page.getByRole('link', { name: 'Riverbend Speakers' }).click();
  await panel(page).getByLabel('Notes').fill('Ask for Ro');
  await page.getByRole('link', { name: 'Lakeside Orators' }).click();
  await expect(panel(page).getByLabel('Notes')).toHaveValue('');
  await page.goBack();
  await expect(panel(page).getByLabel('Notes')).toHaveValue('Ask for Ro');
  await expect(panel(page)).toContainText('not saved yet');
  await panel(page).getByRole('button', { name: 'Back to the list' }).click();
  await expect(panel(page)).toBeHidden();
  await expect(page.getByRole('link', { name: 'Riverbend Speakers' })).toBeFocused();
});

test('asks which address when an email came back', async ({ page }) => {
  await page.goto(`${page.url()}#${ids.near}`);
  await expect(panel(page).getByLabel('Which address')).toBeHidden();
  await panel(page).getByRole('combobox', { name: 'What' }).selectOption('An email came back');
  await panel(page).getByLabel('Which address').selectOption('info@riverbend-speakers.example');
  await panel(page).getByRole('button', { name: 'Record' }).click();
  await expect(page.getByRole('status')).toHaveText('Recorded.');
});

test('leaves a club alone for good only after a yes, and says who else that stops', async ({ page }) => {
  addContact(db, ids.next, { kind: 'club_inbox', address: 'info@riverbend-speakers.example', source: 'https://lakeside.example' }, NOW);
  await page.goto(`${page.url()}#${ids.near}`);
  await panel(page).getByText('Leave this club alone').click();
  await panel(page).getByLabel('Why').fill('Told us no at the contest');

  const asked = [];
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.dismiss(); });
  await panel(page).getByRole('button', { name: 'Never contact it again' }).click();
  expect(asked[0]).toContain('Lakeside Orators');
  expect(getClub(db, ids.near).status).not.toBe('do_not_contact');

  page.once('dialog', (dialog) => dialog.accept());
  await panel(page).getByRole('button', { name: 'Never contact it again' }).click();
  await expect(list(page, 'Closed or left alone')).toHaveText('Closed or left alone2');
  expect(getClub(db, ids.near).status).toBe('do_not_contact');
});

test('left open across a merge, stops no other club and shows where the merged one went', async ({ page }) => {
  await page.goto(`${page.url()}#${ids.far}`);
  await panel(page).getByText('Leave this club alone').click();
  await panel(page).getByLabel('Why').fill('Told us no at the contest');
  // Meanwhile, in the terminal: the last row is merged away, and another club comes in.
  db.prepare("UPDATE clubs SET country = 'CA' WHERE id = ?").run(ids.far);
  mergeClubs(db, ids.far, ids.near, NOW);
  const { id: newest } = upsertClub(db, { name: 'Unrelated Hilltop', city: 'Laval', country: 'CA' }, { now: NOW });

  page.once('dialog', (dialog) => dialog.accept());
  await panel(page).getByRole('button', { name: 'Never contact it again' }).click();
  await expect(page.getByRole('status')).toHaveText('Nothing was changed: Southern Star was merged into Riverbend Speakers after this page was loaded. Do it there if it still holds.');
  await expect(panel(page).getByRole('heading', { name: 'Riverbend Speakers' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`#${ids.near}$`));
  await panel(page).getByText('How we know it').click();
  await expect(panel(page)).toContainText('Merged into this one: Southern Star.');
  for (const id of [ids.near, newest]) expect(getClub(db, id).do_not_contact_on).toBeNull();
});

test('adds a club, and asks first when it may be here already', async ({ page }) => {
  await page.getByRole('button', { name: 'Add a club' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Riverbend Speaker Club');
  await dialog.getByLabel('Town').fill('Laval');
  await dialog.getByLabel('Country').fill('Canada');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('This may be Riverbend Speakers in Laval');
  await dialog.getByRole('button', { name: 'It is another club, add it' }).click();

  await expect(page.getByRole('status')).toHaveText('Riverbend Speaker Club added.');
  await expect(panel(page).getByRole('heading', { name: 'Riverbend Speaker Club' })).toBeVisible();
  await expect(page.getByText('5 clubs, kept on this computer only.')).toBeVisible();
});

test('shows names from other people\'s lists as text, and only web addresses as links', async ({ page }) => {
  const { id } = upsertClub(db, { name: '<img src=x onerror=alert(1)> Speakers', city: 'Laval', country: 'CA', website: 'javascript:alert(1)' }, { now: NOW });
  await page.reload();
  await page.goto(`${page.url()}#${id}`);
  await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('<img src=x onerror=alert(1)> Speakers');
  await expect(page.locator('img')).toHaveCount(0);
  await expect(panel(page)).toContainText('javascript:alert(1)');
  await expect(panel(page).locator('a[href^="javascript:"]')).toHaveCount(0);
});

test('fits a phone: the club covers the list, and closing brings the list back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole('link', { name: 'Riverbend Speakers' }).click();
  expect((await panel(page).boundingBox()).width).toBe(390);
  await panel(page).getByRole('button', { name: 'Back to the list' }).click();
  await expect(page.getByRole('link', { name: 'Riverbend Speakers' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
