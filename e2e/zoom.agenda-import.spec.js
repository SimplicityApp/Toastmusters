import { test, expect } from '@playwright/test';
import { skipProTour } from './support/proTour.js';
import { readFileSync } from 'node:fs';

// A Pro device here is not about the Pro tour: it never starts over these steps.
test.beforeEach(async ({ page }) => {
  await skipProTour(page);
});

// Agenda import (#111) in a plain browser, today's panel: one paste box for
// every format, and for Pro an AI read and an upload. The Worker's side is
// stubbed here and proven in worker/agenda-import.test.js; the real Zoom client
// (its file dialog, a real model) is e2e/zoom-client/agenda-import.md.

const EASYSPEAK = readFileSync(new URL('../demo-agenda-easyspeak.txt', import.meta.url), 'utf8');
const SIMPLE = readFileSync(new URL('../demo-agenda-simple.txt', import.meta.url), 'utf8');
// A schedule in no format the app reads: clock times and free wording.
const UNKNOWN_FORMAT = [
  '6:30 PM  Call to order, Sergeant at Arms: Mike',
  '6:40 PM  Speech 1: "My Journey" by John Smith, 5 to 7 minutes',
  '6:50 PM  Evaluation of speech 1 by Mary Jones',
].join('\n');

const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };
const FREE = { plan: 'free', entitled: false };
const AI_RELEASED = { pro: true, agenda_ai: true, new_look: false };
const AI_ITEMS = [
  { name: 'John Smith', role: 'Standard Speech', roleText: 'Speech 1' },
  { name: 'Mary Jones', role: 'Speech Evaluation', roleText: 'Evaluation' },
  { name: 'Raj Patel', role: null, roleText: 'Word of the day' },
];

const session = (page, entitlement, flags) =>
  page.route('**/api/zoom/session', (route) =>
    route.fulfill({ json: { identified: true, uid: 'e2e-agenda', entitlement, flags } })
  );

/** Stub POST /api/agenda/import and keep what the page sent. */
async function stubReader(page, answer = { json: { items: AI_ITEMS, via: 'ai', provider: 'workers-ai' } }) {
  const calls = [];
  await page.route('**/api/agenda/import', async (route) => {
    const request = route.request();
    calls.push({ contentType: request.headers()['content-type'] || '', body: request.postDataBuffer() });
    await route.fulfill(answer);
  });
  return calls;
}

async function openImport(page) {
  await page.goto('/zoom/');
  await page.getByRole('button', { name: /AGENDA/i }).click();
  await page.getByRole('button', { name: /Import Text/i }).click();
  return page.getByRole('dialog', { name: 'Import Speakers' });
}

const box = (page) => page.getByRole('textbox', { name: 'Agenda text' });
const agendaRows = (page) => page.locator('.cursor-pointer').filter({ has: page.getByRole('button', { name: /^Edit / }) });
const savedAgenda = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_agenda')));
const fileParts = (call) => call.body.toString('latin1').match(/name="file"; filename="[^"]*"/g) ?? [];

test('one box reads a table of roles and "Name (Role)" lines, with no format to pick', async ({ page }) => {
  const dialog = await openImport(page);
  await expect(dialog.getByRole('textbox')).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: 'EasySpeak Format' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Simple Format' })).toHaveCount(0);

  // Every timed row of this file. A role is matched by its own name, and no
  // default role is called "1st Speaker" or "Grammarian": each row asks for
  // one. The five rows for roles the timer does not time are left out, and
  // the line says so.
  const tableSpeakers = 9;
  await box(page).fill(EASYSPEAK);
  await expect(dialog.getByRole('status')).toHaveText(
    'Found 9 speakers. 9 need a role: you pick it after import. 5 left out: the timer does not time those roles.'
  );
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText('Imported 9 speaker(s). 9 need a role')).toBeVisible();
  await expect(agendaRows(page).locator('.font-medium')).toHaveText([
    'Priya Sharma',
    'Sarah Chen',
    'James Wilson',
    'Maria Garcia',
    'Emily Brown',
    'Alex Thompson',
    'Natalie Foster',
    'Michael Lee',
    'Jordan Blake',
  ]);
  // Each row says the role as the agenda words it: not a guess at a default role, nor at the speech's project.
  await expect(agendaRows(page).nth(1)).toContainText('(1st Speaker) is not one of your roles');
  await expect(agendaRows(page).nth(7)).toContainText('(General Evaluator) is not one of your roles');
  await expect(agendaRows(page).nth(8)).toContainText('(Ah Counter) is not one of your roles');
  await expect(page.locator('[data-needs-role]')).toHaveCount(tableSpeakers);

  // The same box and the same reader, another layout. These roles are the default roles' own names.
  await page.getByRole('button', { name: /Import Text/i }).click();
  await expect(box(page)).toHaveValue('');
  await box(page).fill(SIMPLE);
  await expect(dialog.getByRole('status')).toHaveText('Found 9 speakers.');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(agendaRows(page)).toHaveCount(tableSpeakers + 9);
  await expect(page.locator('[data-needs-role]')).toHaveCount(tableSpeakers);
});

test("a table of roles lands on the user's own roles of those names, and asks for the rows it has no role for", async ({ page }) => {
  // A club that removed every built-in role and made three of its own.
  await page.addInitScript(() => {
    const oneMinute = { green: 30, yellow: 45, red: 60, graceAfterRed: 15 };
    localStorage.setItem(
      'toastmaster_hidden_builtin_roles',
      JSON.stringify(['Short Roles', 'Table Topics Speech', 'Table Topics Evaluation', 'Standard Speech', 'Ice Breaker', 'Speech Evaluation', 'General Evaluation', 'Custom'])
    );
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Grammarian: oneMinute, 'Joke Master': oneMinute, '1min Role': oneMinute }));
    localStorage.setItem('toastmaster_role_order', JSON.stringify(['Grammarian', 'Joke Master', '1min Role']));
  });
  const dialog = await openImport(page);

  // The demo agenda, and a row for a role of the club's own.
  await box(page).fill(`${EASYSPEAK.trimEnd()}\nJoke Master\tSam Lee\n`);
  await expect(dialog.getByRole('status')).toHaveText(
    'Found 10 speakers. 8 need a role: you pick it after import. 5 left out: the timer does not time those roles.'
  );
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText('Imported 10 speaker(s). 8 need a role')).toBeVisible();

  // The Grammarian and the Joke Master are roles of theirs: those two rows are ready to time.
  expect((await savedAgenda(page)).map((item) => [item.name, item.role, Boolean(item.rules)])).toEqual([
    ['Priya Sharma', 'Grammarian', true],
    ['Sarah Chen', '1st Speaker', false],
    ['James Wilson', '2nd Speaker', false],
    ['Maria Garcia', '3rd Speaker', false],
    ['Emily Brown', '1st Evaluator', false],
    ['Alex Thompson', '2nd Evaluator', false],
    ['Natalie Foster', '3rd Evaluator', false],
    ['Michael Lee', 'General Evaluator', false],
    ['Jordan Blake', 'Ah Counter', false],
    ['Sam Lee', 'Joke Master', true],
  ]);
  // Every other row is red and says what the agenda called the role. None is timed as a guess.
  const red = page.locator('[data-needs-role]');
  await expect(red).toHaveCount(8);
  await expect(red.first()).toContainText('(1st Speaker) is not one of your roles');
  await expect(red.last()).toContainText('(Ah Counter) is not one of your roles');
  await expect(page.getByText('8 rows need a role')).toBeVisible();

  // Picked by hand, the row takes that role and its rules.
  await page.getByRole('combobox', { name: 'Pick a role for Jordan Blake' }).selectOption('1min Role');
  await expect(red).toHaveCount(7);
  expect((await savedAgenda(page))[8]).toMatchObject({ name: 'Jordan Blake', role: '1min Role', rules: { green: 30, yellow: 45, red: 60 } });
});

test('a role is matched however it is spelt and whatever sets it apart, and an untimed role is left out (IM-15)', async ({ page }) => {
  // The two roles IM-14 adds on the real device, beside the built-ins.
  await page.addInitScript(() => {
    localStorage.setItem(
      'toastmaster_role_rules',
      JSON.stringify({
        Grammarian: { green: 15, yellow: 30, red: 45, graceAfterRed: 10 },
        'Joke Master': { green: 60, yellow: 90, red: 120, graceAfterRed: 15 },
      })
    );
    localStorage.setItem('toastmaster_role_order', JSON.stringify(['Grammarian', 'Joke Master']));
  });
  const dialog = await openImport(page);

  // After a dash, before a colon, in brackets; lower case, run together, a plus sign between the words.
  await box(page).fill('Ana - grammarian\nJOKEMASTER: Ben\nCy (Joke+Master)\nRachel (Toastmaster)\nTimer: Sam');
  await expect(dialog.getByRole('status')).toHaveText('Found 3 speakers. 2 left out: the timer does not time those roles.');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();

  await expect(page.getByText('Imported 3 speaker(s)')).toBeVisible();
  // Each row on the device's own role, with that role's rules; no row for Rachel or Sam.
  await expect(agendaRows(page).locator('.font-medium')).toHaveText(['Ana', 'Ben', 'Cy']);
  await expect(page.locator('[data-needs-role]')).toHaveCount(0);
  expect((await savedAgenda(page)).map((item) => [item.name, item.role, item.rules?.green])).toEqual([
    ['Ana', 'Grammarian', 15],
    ['Ben', 'Joke Master', 60],
    ['Cy', 'Joke Master', 60],
  ]);
});

test('a format it does not know adds nothing, and each line can still be added', async ({ page }) => {
  const dialog = await openImport(page);
  await box(page).fill(UNKNOWN_FORMAT);

  await expect(dialog.getByRole('status')).toHaveText("We don't recognise this format.");
  await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
  // AI import is not released: nothing of it shows.
  await expect(dialog.getByRole('button', { name: /Upload a photo or file/ })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /Read with AI|See Pro/ })).toHaveCount(0);
  expect(await savedAgenda(page)).toBeNull();

  await dialog.getByRole('button', { name: 'Add each line as a speaker' }).click();
  await expect(page.getByText('Imported 3 speaker(s). 3 need a role')).toBeVisible();
  await expect(page.locator('[data-needs-role]')).toHaveCount(3);
});

test('Pro: a text no format matched recommends the AI read in a line, and the other way in a line under it', async ({ page }) => {
  await session(page, PRO, AI_RELEASED);
  await stubReader(page);
  const dialog = await openImport(page);
  await box(page).fill(UNKNOWN_FORMAT);

  const note = dialog.getByTestId('agenda-import-unrecognised');
  const recommended = note.locator('p').filter({ hasText: 'Recommended:' });
  const other = note.locator('p').filter({ hasText: 'Or add each line as a speaker' });
  await expect(recommended).toHaveText('Recommended: AI finds speakers and roles.');
  await expect(other).toHaveText('Or add each line as a speaker, headings too.');
  expect((await recommended.boundingBox()).y).toBeLessThan((await other.boundingBox()).y);
  // The recommended way is the main button, the only control named for it.
  await expect(dialog.getByRole('button', { name: /Read with AI/ })).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: 'Read with AI' })).toHaveClass(/bg-blue/);
  // A line each: short enough for a 360 px panel.
  for (const line of [recommended, other]) expect((await line.boundingBox()).height).toBeLessThan(40);
});

test('Pro: AI reads a text no format matched, and it is added only after the review', async ({ page }) => {
  await session(page, PRO, AI_RELEASED);
  const calls = await stubReader(page);
  const dialog = await openImport(page);
  await box(page).fill(UNKNOWN_FORMAT);

  await dialog.getByRole('button', { name: 'Read with AI' }).click();

  const found = dialog.getByRole('list', { name: 'Speakers found' });
  await expect(found.getByRole('listitem')).toHaveCount(3);
  await expect(dialog.getByText('AI found 3 speakers.', { exact: false })).toBeVisible();
  await expect(found.locator('[data-needs-role]')).toContainText('Word of the day: you pick the role after adding');
  expect(await savedAgenda(page)).toBeNull();

  const sent = JSON.parse(calls[0].body.toString('utf8'));
  expect(calls[0].contentType).toContain('application/json');
  expect(sent.text).toBe(UNKNOWN_FORMAT);
  expect(sent.roles).toContain('Standard Speech');
  expect(sent.roles).not.toContain('Custom');
  // Each role's green, yellow and red in seconds, for the model to choose a role by length.
  expect(sent.roleTimes['Standard Speech']).toEqual([300, 360, 420]);
  expect(Object.keys(sent.roleTimes).sort()).toEqual([...sent.roles].filter((role) => role !== 'Take a Break').sort());

  await dialog.getByRole('button', { name: 'Add 3 speakers' }).click();
  await expect(page.getByText('Imported 3 speaker(s). 1 needs a role')).toBeVisible();
  await expect(agendaRows(page)).toHaveCount(3);
  await expect(page.locator('[data-needs-role]')).toHaveCount(1);
  expect((await savedAgenda(page)).map((item) => [item.name, item.role])).toEqual([
    ['John Smith', 'Standard Speech'],
    ['Mary Jones', 'Speech Evaluation'],
    ['Raj Patel', 'Word of the day'],
  ]);
});

test('Pro: a failed read says why, adds nothing and keeps the text', async ({ page }) => {
  await session(page, PRO, AI_RELEASED);
  await stubReader(page, { status: 502, json: { error: 'unavailable' } });
  const dialog = await openImport(page);
  await box(page).fill(UNKNOWN_FORMAT);

  await dialog.getByRole('button', { name: 'Read with AI' }).click();

  await expect(dialog.getByRole('alert')).toContainText('The AI reader is not available right now');
  await expect(box(page)).toHaveValue(UNKNOWN_FORMAT);
  expect(await savedAgenda(page)).toBeNull();
  await expect(dialog.getByRole('button', { name: 'Add each line as a speaker' })).toBeVisible();
});

test('Pro: a document goes through the file dialog and is named in the review', async ({ page }) => {
  await session(page, PRO, AI_RELEASED);
  const calls = await stubReader(page, { json: { items: AI_ITEMS.slice(0, 2), via: 'reader', provider: null } });
  const dialog = await openImport(page);

  const chooserPromise = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Upload a photo or file' }).click();
  const chooser = await chooserPromise;
  const accept = await chooser.element().getAttribute('accept');
  expect(accept.split(',')).toEqual(expect.arrayContaining(['image/*', '.pdf', '.docx', '.xlsx']));
  await chooser.setFiles({ name: 'agenda.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 e2e agenda') });

  await expect(dialog.getByText('Found 2 speakers in agenda.pdf.', { exact: false })).toBeVisible();
  expect(calls[0].contentType).toContain('multipart/form-data');
  expect(fileParts(calls[0])).toEqual(['name="file"; filename="agenda.pdf"']);
  expect(calls[0].body.toString('latin1')).toContain('name="roles"');
  expect(calls[0].body.toString('latin1')).toContain('name="roleTimes"');

  await dialog.getByRole('button', { name: 'Add 2 speakers' }).click();
  await expect(agendaRows(page)).toHaveCount(2);
});

test('Pro: a file a format read can be read by AI instead, with the same file', async ({ page }) => {
  await session(page, PRO, AI_RELEASED);
  const calls = [];
  await page.route('**/api/agenda/import', async (route) => {
    const body = route.request().postDataBuffer().toString('latin1');
    calls.push(body);
    const asked = /name="mode"\r\n\r\nai/.test(body);
    await route.fulfill({
      json: asked
        ? { items: AI_ITEMS, via: 'ai', provider: 'workers-ai' }
        : { items: AI_ITEMS.slice(0, 1), via: 'reader', provider: null },
    });
  });
  const dialog = await openImport(page);
  const chooserPromise = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Upload a photo or file' }).click();
  await (await chooserPromise).setFiles({ name: 'agenda.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('PK\u0003\u0004 e2e') });
  await expect(dialog.getByText('Found 1 speaker in agenda.docx.', { exact: false })).toBeVisible();

  await dialog.getByRole('button', { name: 'Read it with AI' }).click();

  await expect(dialog.getByText('AI found 3 speakers in agenda.docx.', { exact: false })).toBeVisible();
  expect(calls).toHaveLength(2);
  expect(calls[0]).not.toContain('name="mode"');
  expect(calls[1]).toContain('filename="agenda.docx"');
  expect(await savedAgenda(page)).toBeNull();
});

test('a paste with nobody to time in it is not a dead end', async ({ page }) => {
  await session(page, PRO, AI_RELEASED);
  await stubReader(page);
  const dialog = await openImport(page);
  // Rows it can read, all for roles the timer does not time: nothing to add, and it says why.
  await box(page).fill('Toastmaster\tAlice\nTimer\tBob\nSergeant-at-Arms\tCarol');

  await expect(dialog.getByRole('status')).toHaveText('Nobody to time here. 3 left out: the timer does not time those roles.');
  await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Add each line as a speaker' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Read with AI' }).click();
  await expect(dialog.getByRole('list', { name: 'Speakers found' })).toBeVisible();
});

test('Pro: a tall photo is uploaded as two overlapping bands, and the review says to check the rows', async ({ page }) => {
  await session(page, PRO, AI_RELEASED);
  const calls = await stubReader(page);
  const dialog = await openImport(page);
  // A portrait picture, taken of the page itself: twice as tall as wide.
  const portrait = await page.screenshot({ clip: { x: 0, y: 0, width: 300, height: 600 } });

  const chooserPromise = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Upload a photo or file' }).click();
  await (await chooserPromise).setFiles({ name: 'IMG_0042.png', mimeType: 'image/png', buffer: portrait });

  await expect(dialog.getByText('Read from a picture: check that each name sits beside the right role.')).toBeVisible();
  expect(fileParts(calls[0])).toEqual([
    'name="file"; filename="agenda-1.jpg"',
    'name="file"; filename="agenda-2.jpg"',
  ]);
  // Each band left the page as a JPEG.
  expect(calls[0].body.toString('latin1').match(/Content-Type: image\/jpeg/g)).toHaveLength(2);
});

test('Pro: a screenshot pasted into the box is read as a picture', async ({ page }) => {
  await session(page, PRO, AI_RELEASED);
  const calls = await stubReader(page);
  const dialog = await openImport(page);

  await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 400, height: 300 });
    canvas.getContext('2d').fillRect(0, 0, 400, 300);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const clipboard = new DataTransfer();
    clipboard.items.add(new File([blob], 'image.png', { type: 'image/png' }));
    document
      .querySelector('textarea[aria-label="Agenda text"]')
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }));
  });

  await expect(dialog.getByRole('list', { name: 'Speakers found' })).toBeVisible();
  expect(fileParts(calls[0])).toHaveLength(1);
});

test('free plan, AI import released: the AI read and the upload are locked and open the upgrade', async ({ page }) => {
  await session(page, FREE, AI_RELEASED);
  const calls = await stubReader(page);
  const dialog = await openImport(page);
  await box(page).fill(UNKNOWN_FORMAT);

  await expect(dialog.getByRole('button', { name: 'Read with AI' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Upload a photo or file (Pro)' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Add each line as a speaker' })).toBeVisible();

  await expect(dialog.getByTestId('agenda-import-unrecognised')).toHaveText(
    'With Pro, AI finds speakers and roles. See ProOr add each line as a speaker, headings too.'
  );

  await dialog.getByRole('button', { name: 'See Pro' }).click();
  await expect(page.getByText("Every meeting saved to your club's archive")).toBeVisible();
  await expect(page.getByText('AI reads any agenda: paste it, or upload a photo or a file')).toBeVisible();
  expect(calls).toHaveLength(0);
});

for (const width of [360, 400]) {
  test(`the import dialog fits a ${width}px panel with the Pro controls showing`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    await session(page, PRO, AI_RELEASED);
    const dialog = await openImport(page);
    await box(page).fill(UNKNOWN_FORMAT);

    const upload = dialog.getByRole('button', { name: 'Upload a photo or file' });
    await expect(upload).toBeVisible();
    const viewport = await page.evaluate(() => document.documentElement.clientWidth);
    for (const control of [upload, dialog.getByRole('button', { name: 'Read with AI' }), dialog.getByRole('button', { name: 'add each line as a speaker' }), dialog.getByRole('button', { name: 'Cancel' })]) {
      const rect = await control.boundingBox();
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(viewport + 0.5);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}
